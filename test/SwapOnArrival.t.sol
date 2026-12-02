// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SwapOnArrival} from "../src/receivers/SwapOnArrival.sol";
import {IPoolManager, PoolKey} from "../src/receivers/IUniswapV4.sol";

struct ModifyLiquidityParams {
    int24 tickLower;
    int24 tickUpper;
    int256 liquidityDelta;
    bytes32 salt;
}

interface IPoolManagerInit {
    function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24 tick);
}

/// Uniswap's own liquidity router on Base Sepolia (v4-core's PoolModifyLiquidityTest).
interface IModifyLiquidityRouter {
    function modifyLiquidity(PoolKey memory key, ModifyLiquidityParams memory params, bytes memory hookData)
        external
        payable
        returns (int256 delta);
}

/// A recipient that cannot take ETH.
contract NoEth {}

/// SwapOnArrival against Uniswap v4's deployed PoolManager, on a fork of Base Sepolia. Skipped when
/// BASE_SEPOLIA_RPC is not set (as in CI); run with it set: `forge test --mc SwapOnArrivalForkTest`.
contract SwapOnArrivalForkTest is Test {
    IPoolManager constant MANAGER = IPoolManager(0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408);
    IModifyLiquidityRouter constant LIQUIDITY =
        IModifyLiquidityRouter(0x37429cD17Cb1454C34E7F50b09725202Fd533039);
    IERC20 constant USDC = IERC20(0x036CbD53842c5426634e7929541eC2318f3dCF7e);
    uint160 constant ETH_AT_3000 = 4339505179874779662909440; // sqrt(3000e6 / 1e18) * 2^96
    uint256 constant VAULT_CALL_GAS = 300_000; // what the vault gives onClearlinePayout

    bool forked;
    SwapOnArrival receiver;
    PoolKey key;
    // unique to this test: a common name like "alice" already holds ETH on the forked chain
    address alice = makeAddr("clearline swap-on-arrival recipient");

    /// The liquidity router refunds the ETH the pool did not need.
    receive() external payable {}

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;
        receiver = new SwapOnArrival(MANAGER, USDC, address(this)); // this test plays the vault
        // a pool of our own, native ETH and USDC at $3,000. Its fee is one no one uses: 3333 was the first
        // choice until the harness made its live benchmark pool with it (npm run uniswap -- setup).
        key = PoolKey({
            currency0: address(0), currency1: address(USDC), fee: 4441, tickSpacing: 60, hooks: address(0)
        });
        IPoolManagerInit(address(MANAGER)).initialize(key, ETH_AT_3000);
        deal(address(USDC), address(this), 100_000e6);
        vm.deal(address(this), 100 ether);
        USDC.approve(address(LIQUIDITY), type(uint256).max);
        LIQUIDITY.modifyLiquidity{value: 50 ether}(
            key,
            ModifyLiquidityParams({tickLower: -887220, tickUpper: 887220, liquidityDelta: 1e14, salt: 0}),
            ""
        );
    }

    /// The vault pays USDC to the receiver, then calls it with capped gas, as ClearlineSpoke does.
    function _payout(uint256 amount, bytes memory data) internal returns (bool ok, uint256 gasUsed) {
        USDC.transfer(address(receiver), amount);
        uint256 before = gasleft();
        (ok,) = address(receiver).call{gas: VAULT_CALL_GAS}(
            abi.encodeCall(SwapOnArrival.onClearlinePayout, (bytes32(uint256(1)), amount, data))
        );
        gasUsed = before - gasleft();
    }

    function test_paymentArrivesAsEth() public {
        if (!forked) return;
        (bool ok, uint256 gasUsed) = _payout(30e6, abi.encode(key, alice, uint256(0)));
        assertTrue(ok, "payout call");
        // 30 USDC at about $3,000, less the 0.4441% fee and a little price impact
        assertGt(alice.balance, 0.0098 ether, "ETH arrived");
        assertLt(alice.balance, 0.01 ether);
        assertEq(USDC.balanceOf(address(receiver)), 0, "nothing left behind");
        assertEq(USDC.balanceOf(alice), 0);
        assertLt(gasUsed, VAULT_CALL_GAS, "fits the vault's gas");
        emit log_named_uint("gas for the swap on arrival", gasUsed);
    }

    function test_minimumNotMet_paysUsdc() public {
        if (!forked) return;
        (bool ok,) = _payout(30e6, abi.encode(key, alice, uint256(1 ether)));
        assertTrue(ok);
        assertEq(alice.balance, 0);
        assertEq(USDC.balanceOf(alice), 30e6, "the USDC, untouched");
    }

    function test_recipientRejectsEth_paysUsdc() public {
        if (!forked) return;
        address noEth = address(new NoEth());
        (bool ok,) = _payout(30e6, abi.encode(key, noEth, uint256(0)));
        assertTrue(ok);
        assertEq(USDC.balanceOf(noEth), 30e6);
        assertEq(USDC.balanceOf(address(receiver)), 0);
    }

    function test_poolWithoutUsdc_paysUsdc() public {
        if (!forked) return;
        PoolKey memory other = key;
        other.currency1 = address(0x4200000000000000000000000000000000000006); // WETH, no USDC
        (bool ok,) = _payout(30e6, abi.encode(other, alice, uint256(0)));
        assertTrue(ok);
        assertEq(USDC.balanceOf(alice), 30e6);
    }

    function test_onlyTheVaultThePoolManagerAndItself() public {
        if (!forked) return;
        vm.prank(alice);
        vm.expectRevert(SwapOnArrival.NotClearline.selector);
        receiver.onClearlinePayout(bytes32(0), 1, abi.encode(key, alice, uint256(0)));
        vm.expectRevert(SwapOnArrival.NotPoolManager.selector);
        receiver.unlockCallback("");
        vm.expectRevert(SwapOnArrival.NotThis.selector);
        receiver.swapAndSend(key, alice, 1, 0);
    }
}
