// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {console} from "forge-std/Test.sol";
import {ReactiveSim} from "./utils/ReactiveSim.sol";
import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {IClearlineSpoke} from "../src/interfaces/IClearlineSpoke.sol";

/// @notice Route fees that follow the pool's inventory, quoted by the hub.
contract ClearlineFeesTest is ReactiveSim {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal lp1 = makeAddr("lp1");

    // far above share, balanced, getting low, low, nearly empty
    uint16[5] internal schedule = [uint16(1), 5, 10, 20, 40];

    function setUp() public {
        _deploy();
        vm.chainId(LASNA);
        hub.setFeeSchedule(schedule); // pool is empty: nothing to quote yet
    }

    function _fee(uint256 origin) internal view returns (uint16) {
        return _spoke(origin).feeFor(_other(origin));
    }

    function test_balancedPool_keepsTheBaseFee() public {
        _deposit(BASE, lp1, 1000e6);
        _deposit(UNI, lp1, 1000e6);
        _pump();
        assertEq(_fee(BASE), 5);
        assertEq(_fee(UNI), 5);
        assertEq(hub.routeTier(BASE, UNI), 1);
    }

    function test_scarceDestinationCostsMore_andRefillingItCostsLess() public {
        _deposit(BASE, lp1, 1000e6);
        _deposit(UNI, lp1, 200e6);
        _pump();
        // Unichain holds a third of its even share; Base holds far more than its own.
        assertEq(_fee(BASE), 20, "Base -> Unichain drains the scarce side");
        assertEq(_fee(UNI), 1, "Unichain -> Base refills it");

        uint256 before = usdcUni.balanceOf(bob);
        _open(BASE, alice, bob, 100e6, 600);
        _pump();
        assertEq(usdcUni.balanceOf(bob) - before, 100e6 - (100e6 * 20) / 10_000, "charged the quoted fee");
    }

    function test_feeReturnsToBaseWhenLiquidityComesBack() public {
        _deposit(BASE, lp1, 1000e6);
        _deposit(UNI, lp1, 200e6);
        _pump();
        assertEq(_fee(BASE), 20);

        _deposit(UNI, lp1, 800e6);
        _pump();
        assertEq(_fee(BASE), 5);
        assertEq(_fee(UNI), 5);
    }

    function test_feeReactsToAnOrderBeforeItIsEvenPaid() public {
        _deposit(BASE, lp1, 1000e6);
        _deposit(UNI, lp1, 1000e6);
        _pump();

        _open(BASE, alice, bob, 700e6, 600); // commits most of Unichain's liquidity
        _relayLogs(); // the hub has only seen OrderOpened
        assertEq(hub.routeTier(BASE, UNI), 2, "repriced on the open, from committed liquidity");
        _relayCallbacks();
        assertEq(_fee(BASE), 10);
    }

    function test_noRequoteInsideTheHysteresisBand() public {
        _deposit(BASE, lp1, 1000e6);
        _deposit(UNI, lp1, 1000e6);
        _pump();
        uint64 epoch = hub.feeEpoch();

        // Leaves Unichain at ~79% of its share: past the 80% boundary, inside the 5% band.
        _open(BASE, alice, bob, 350e6, 600);
        _relayLogs();
        assertEq(hub.routeTier(BASE, UNI), 1);
        assertEq(hub.feeEpoch(), epoch, "no callback paid for");
    }

    function test_requoteOncePastTheBand() public {
        _deposit(BASE, lp1, 1000e6);
        _deposit(UNI, lp1, 1000e6);
        _pump();

        _open(BASE, alice, bob, 430e6, 600); // ~73% of its share
        _relayLogs();
        assertEq(hub.routeTier(BASE, UNI), 2);
    }

    function test_openAtLeast_protectsAgainstARequote() public {
        _deposit(BASE, lp1, 1000e6);
        _deposit(UNI, lp1, 1000e6);
        _pump();
        (uint256 quoted,) = spokeBase.quote(UNI, 100e6);

        _open(BASE, bob, bob, 700e6, 600); // someone else moves the fee first
        _pump();
        assertGt(_fee(BASE), 5);

        vm.chainId(BASE);
        usdcBase.mint(alice, 100e6);
        vm.startPrank(alice);
        usdcBase.approve(address(spokeBase), 100e6);
        (uint256 nowOut,) = spokeBase.quote(UNI, 100e6);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.BelowMinimum.selector, nowOut, quoted));
        spokeBase.openAtLeast(UNI, alice, 100e6, uint64(vm.getBlockTimestamp()) + 600, quoted);
        spokeBase.openAtLeast(UNI, alice, 100e6, uint64(vm.getBlockTimestamp()) + 600, nowOut);
        vm.stopPrank();
    }

    function test_setRouteFee_ignoresAStaleQuote_capsTheFee_andOnlyTheHubMayCall() public {
        vm.chainId(BASE);
        bytes memory fresh = abi.encodeCall(IClearlineSpoke.setRouteFee, (address(hub), UNI, 10, 7));
        bytes memory stale = abi.encodeCall(IClearlineSpoke.setRouteFee, (address(hub), UNI, 40, 3));
        bytes memory huge = abi.encodeCall(IClearlineSpoke.setRouteFee, (address(hub), UNI, 5000, 8));
        bytes memory forged = abi.encodeCall(IClearlineSpoke.setRouteFee, (address(this), UNI, 0, 9));

        assertTrue(proxyBase.deliver(address(spokeBase), 200_000, fresh));
        assertEq(spokeBase.feeFor(UNI), 10);
        assertTrue(proxyBase.deliver(address(spokeBase), 200_000, stale));
        assertEq(spokeBase.feeFor(UNI), 10, "older quote arrived late");
        assertTrue(proxyBase.deliver(address(spokeBase), 200_000, huge));
        assertEq(spokeBase.feeFor(UNI), spokeBase.MAX_FEE_BPS());
        assertFalse(proxyBase.deliver(address(spokeBase), 200_000, forged), "not from the hub");

        vm.expectRevert();
        spokeBase.setRouteFee(address(hub), UNI, 0, 10); // not through the callback proxy
    }

    function test_feeSchedule_mustNotFallWithScarcity_andIsOwnerOnly() public {
        vm.chainId(LASNA);
        uint16[5] memory bad = [uint16(5), 5, 10, 8, 40];
        vm.expectRevert(ClearlineHub.BadSchedule.selector);
        hub.setFeeSchedule(bad);

        vm.prank(alice);
        vm.expectRevert();
        hub.setFeeSchedule(schedule);
    }

    function test_reactWithRepricing_staysUnderTheGasCap() public {
        _deposit(BASE, lp1, 10_000e6);
        _deposit(UNI, lp1, 3000e6);
        _pump();
        dropNextCallbacks = 1000; // every callback lost: sweeps re-send for all live items
        for (uint256 i; i < 10; ++i) {
            _open(BASE, alice, bob, 250e6, 1 days); // walks Unichain down through every tier
        }
        _pump();
        _ticks(10, 20);
        emit log_named_uint("max react() gas", maxReactGas);
        assertLt(maxReactGas, 600_000, "keep a 1/3 margin under the 900k cap");
    }

    function test_withoutASchedule_nothingIsRequoted() public {
        ClearlineFeesOffTest off = new ClearlineFeesOffTest();
        off.run();
    }

    function test_lpWithdrawalPaysTheFeeOfATransferIntoThatChain() public {
        _deposit(BASE, lp1, 3000e6);
        _deposit(UNI, lp1, 1000e6);
        _finalize();
        // Unichain holds half its share (ratio 5000, tier 2); Base 1.5 times it (tier 0).
        assertEq(hub.withdrawalFeeBps(UNI), 10);
        assertEq(hub.withdrawalFeeBps(BASE), 1);

        uint256 assetsBefore = hub.totalAssets();
        _requestWithdrawal(UNI, lp1, 500e6);
        _pump();
        uint256 fee = (500e6 * 10) / 10_000;
        assertEq(usdcUni.balanceOf(lp1), 500e6 - fee);
        assertEq(hub.totalAssets(), assetsBefore - (500e6 - fee), "the fee stays in the pool");
        assertEq(hub.previewRedeem(hub.sharesOf(lp1)), 3500e6 + fee);
    }

    function test_servingWaitingWithdrawalsStaysUnderTheGasCap() public {
        _deposit(BASE, lp1, 3000e6);
        _finalize();
        for (uint256 i; i < 3; ++i) {
            _requestWithdrawal(UNI, lp1, 100e6); // Unichain is empty: all three wait
        }
        _pump();
        assertEq(hub.waitingCount(UNI), 3);
        maxReactGas = 0;
        _deposit(UNI, makeAddr("lp2"), 1000e6); // approves two; the first payout landing, the third
        _pump();
        assertEq(hub.waitingCount(UNI), 0);
        // the later two pay the next tier (20 bps), plus a little from the earlier fees
        assertApproxEqAbs(
            usdcUni.balanceOf(lp1),
            3 * 100e6 - (100e6 * 10 + 2 * 100e6 * 20) / 10_000,
            0.02e6,
            "all three paid"
        );
        assertLt(maxReactGas, 900_000);
        console.log("max react() gas, two waiting withdrawals approved:", maxReactGas);
    }

    function test_withdrawalWaitsWhileTheFeeIsAboveTheLpsLimit() public {
        _deposit(BASE, lp1, 3000e6);
        _deposit(UNI, lp1, 1000e6);
        _finalize();
        assertEq(hub.withdrawalFeeBps(UNI), 10);
        vm.chainId(UNI);
        vm.prank(lp1);
        uint256 id = spokeUni.requestWithdrawal(500e6, 5); // pays at most 5 bps
        _pump();
        assertTrue(
            hub.lpRequestOf(hub.lpRequestKey(UNI, id)).waiting, "the liquidity is there, the fee is too high"
        );

        _deposit(UNI, makeAddr("lp2"), 2000e6); // Unichain back to its share: 5 bps
        _pump();
        assertFalse(hub.lpRequestOf(hub.lpRequestKey(UNI, id)).waiting);
        assertEq(usdcUni.balanceOf(lp1), 500e6 - (500e6 * 5) / 10_000);
    }

    function test_theLastLpOutPaysNoFee() public {
        _deposit(BASE, lp1, 2000e6);
        _finalize();
        assertGt(hub.withdrawalFeeBps(BASE), 0);
        _requestWithdrawal(BASE, lp1, 2000e6);
        _pump();
        assertEq(usdcBase.balanceOf(lp1), 2000e6, "no LP is left to keep a fee");
        assertEq(hub.totalShares(), 0);
    }

    function test_aFailedLpPayoutGivesTheFeeBackToo() public {
        _deposit(BASE, lp1, 3000e6);
        _deposit(UNI, makeAddr("lp2"), 1000e6);
        _finalize();
        uint256 before = hub.previewRedeem(hub.sharesOf(lp1));
        usdcUni.setBlocked(lp1, true); // the payout to lp1 fails on Unichain
        _requestWithdrawal(UNI, lp1, 500e6);
        _pump();
        assertEq(usdcUni.balanceOf(lp1), 0);
        assertApproxEqAbs(hub.previewRedeem(hub.sharesOf(lp1)), before, 1, "shares back, fee included");
    }
}

/// @dev A second deployment with inventory pricing left off.
contract ClearlineFeesOffTest is ReactiveSim {
    function run() external {
        _deploy();
        _deposit(BASE, makeAddr("lp"), 1000e6);
        _deposit(UNI, makeAddr("lp"), 10e6);
        _pump();
        require(hub.feeEpoch() == 0, "requoted without a schedule");
        require(spokeBase.feeFor(UNI) == FEE_BPS, "base fee changed");
    }
}
