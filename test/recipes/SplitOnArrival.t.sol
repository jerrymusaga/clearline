// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IClearlineRecipient} from "../../src/interfaces/IClearlineRecipient.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";

/// Recipe (docs/BUILD.md): do something when a Clearline payment arrives. The vault pays this contract,
/// then calls it with the standing order's payout data, in the same transaction. Here: split the
/// payment between two addresses. Payout data: abi.encode(address a, address b, uint16 bpsToA).
contract SplitOnArrival is IClearlineRecipient {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    address public immutable vault; // Clearline's vault on this chain: the only caller

    constructor(IERC20 usdc_, address vault_) {
        usdc = usdc_;
        vault = vault_;
    }

    function onClearlinePayout(bytes32, uint256 amount, bytes calldata data) external {
        require(msg.sender == vault, "only Clearline's vault");
        (address a, address b, uint16 bpsToA) = abi.decode(data, (address, address, uint16));
        uint256 toA = (amount * bpsToA) / 10_000;
        usdc.safeTransfer(a, toA);
        usdc.safeTransfer(b, amount - toA);
    }
}

contract SplitOnArrivalTest is Test {
    MockUSDC usdc = new MockUSDC();
    address vault = makeAddr("vault");
    address me = makeAddr("me");
    address designer = makeAddr("designer");
    SplitOnArrival split = new SplitOnArrival(IERC20(address(usdc)), vault);

    function test_splitsAPaymentOnArrival() public {
        usdc.mint(address(split), 50e6); // the vault pays the recipient contract...
        vm.prank(vault); // ...then calls it, in the same transaction
        split.onClearlinePayout(bytes32(0), 50e6, abi.encode(me, designer, uint16(8_000)));
        assertEq(usdc.balanceOf(me), 40e6);
        assertEq(usdc.balanceOf(designer), 10e6);
        assertEq(usdc.balanceOf(address(split)), 0);
    }

    function test_onlyTheVaultCanCallIt() public {
        vm.expectRevert(bytes("only Clearline's vault"));
        split.onClearlinePayout(bytes32(0), 1, abi.encode(me, designer, uint16(8_000)));
    }
}
