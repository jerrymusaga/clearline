// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {console} from "forge-std/Test.sol";
import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../src/ClearlineHubBase.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {OrderLib} from "../src/libraries/OrderLib.sol";
import {MockCondition, MockPayoutRecipient, IReleaser} from "./mocks/MockCondition.sol";
import {ReactiveSim} from "./utils/ReactiveSim.sol";

/// @notice Standing orders: escrowed on Unichain, released to Base by a condition contract on
///         Reactive Network, paid by Base's pool in the callback of the releasing transaction.
contract ClearlineStandingTest is ReactiveSim {
    MockCondition internal cond;
    MockPayoutRecipient internal rcpt;
    address internal owner = makeAddr("owner");
    address internal lp = makeAddr("lp");
    bytes internal constant PAYOUT_DATA = abi.encode(address(0xB0B));

    function setUp() public {
        _deploy();
        _deposit(BASE, lp, 10_000e6);
        _deposit(UNI, lp, 10_000e6);
        _finalize();
        vm.chainId(LASNA);
        cond = new MockCondition(IReleaser(address(hub)));
        vm.chainId(BASE);
        rcpt = new MockPayoutRecipient();
    }

    // =====================================================================================
    //                                        Helpers
    // =====================================================================================

    function _standing(uint256 amount, bytes memory payoutData)
        internal
        returns (bytes32 id, OrderLib.Standing memory s)
    {
        vm.chainId(UNI);
        usdcUni.mint(owner, amount);
        vm.startPrank(owner);
        usdcUni.approve(address(spokeUni), amount);
        uint256 nonceBefore = spokeUni.nonce();
        id = spokeUni.openStanding(
            BASE, address(rcpt), amount, address(cond), abi.encode("which loan"), payoutData
        );
        vm.stopPrank();
        s = OrderLib.Standing({
            originChainId: UNI,
            originSpoke: address(spokeUni),
            dstChainId: BASE,
            nonce: nonceBefore + 1,
            owner: owner,
            recipient: address(rcpt),
            amount: amount,
            feeBps: spokeUni.feeFor(BASE),
            condition: address(cond),
            conditionData: abi.encode("which loan"),
            payoutData: payoutData
        });
        _pump();
    }

    /// @dev The condition releases, as it would from its own react(); the hub's callback goes out
    ///      in the same transaction and is delivered one hop later.
    function _release(bytes32 id, uint256 amount) internal returns (bytes32 orderId) {
        vm.chainId(LASNA);
        orderId = cond.fire(id, amount);
        _collectCallbacks();
    }

    function _armed(bytes32) internal {
        _finalize(); // the origin confirms the escrow
    }

    function _held(bytes32 id) internal view returns (uint256 held) {
        (,,, held,) = spokeUni.standingEscrows(id);
    }

    function _remaining(bytes32 id) internal view returns (uint256 remaining) {
        (,, remaining,,,,) = hub.standing(id);
    }

    function _settled() internal view {
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    // =====================================================================================
    //                                       The path
    // =====================================================================================

    function test_openArmsTheConditionWithTheWholeOrder() public {
        (bytes32 id, OrderLib.Standing memory s) = _standing(500e6, PAYOUT_DATA);
        assertEq(id, OrderLib.id(s), "the id commits to every field");
        assertEq(cond.armedId(), id);
        assertEq(cond.armedAmount(), 500e6);
        assertEq(cond.armedOwner(), owner);
        assertEq(cond.armedConditionData(), abi.encode("which loan"));
        assertEq(_remaining(id), 500e6);
        assertEq(_held(id), 500e6);
        assertEq(spokeUni.escrowed(), 500e6, "held like any escrow");
        _assertSpokeSolvent(UNI);
    }

    function test_releasePaysTheRecipientWithItsDataInOneHop() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);

        uint256 releasedAt = vm.getBlockTimestamp();
        bytes32 orderId = _release(id, 200e6);
        _pump();

        uint256 out = 200e6 - (200e6 * 5) / 10_000;
        assertEq(usdcBase.balanceOf(address(rcpt)), out, "paid by Base's pool");
        assertEq(deliveredAt[orderId] - releasedAt, hopDelay, "in the callback of the releasing transaction");
        assertEq(rcpt.calls(), 1, "the recipient was called in the payout's transaction");
        assertEq(rcpt.lastOrder(), orderId);
        assertEq(rcpt.lastAmount(), out);
        assertEq(rcpt.lastData(), PAYOUT_DATA);

        assertEq(_remaining(id), 300e6);
        assertEq(_held(id), 300e6, "the released part settled into Unichain's pool");
        assertEq(uint8(_stage(orderId)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(cond.closedCount(), 1);
        assertTrue(cond.lastPaid());
        assertEq(cond.lastRemaining(), 300e6);
        _settled();
    }

    function test_manyPartsUntilEmpty() public {
        (bytes32 id,) = _standing(300e6, PAYOUT_DATA);
        _armed(id);
        _release(id, 100e6);
        _release(id, 100e6);
        _pump();
        _release(id, 100e6);
        _pump();
        assertEq(_remaining(id), 0);
        assertEq(_held(id), 0);
        assertEq(rcpt.calls(), 3);
        assertEq(usdcBase.balanceOf(address(rcpt)), 3 * (100e6 - (100e6 * 5) / 10_000));
        vm.chainId(LASNA);
        vm.expectRevert(ClearlineHubBase.NotReleasable.selector);
        cond.fire(id, 1);
        _settled();
    }

    function test_withoutPayoutDataItIsAPlainTransfer() public {
        (bytes32 id,) = _standing(100e6, "");
        _armed(id);
        _release(id, 100e6);
        _pump();
        assertEq(usdcBase.balanceOf(address(rcpt)), 100e6 - (100e6 * 5) / 10_000);
        assertEq(rcpt.calls(), 0, "nothing to call it with");
        _settled();
    }

    // =====================================================================================
    //                                  Who may release, when
    // =====================================================================================

    function test_onlyTheConditionReleases() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        vm.chainId(LASNA);
        vm.expectRevert(ClearlineHubBase.NotCondition.selector);
        hub.release(id, 100e6);
        vm.prank(owner);
        vm.expectRevert(ClearlineHubBase.NotCondition.selector);
        hub.release(id, 100e6);
    }

    function test_nothingIsReleasedBeforeTheEscrowIsFinal() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        vm.chainId(LASNA);
        vm.expectRevert(ClearlineHubBase.NotReleasable.selector);
        cond.fire(id, 100e6);
        _armed(id);
        cond.fire(id, 100e6); // now it can
    }

    function test_noMoreThanRemains() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        vm.chainId(LASNA);
        vm.expectRevert(ClearlineHubBase.NotReleasable.selector);
        cond.fire(id, 500e6 + 1);
        vm.expectRevert(ClearlineHubBase.NotReleasable.selector);
        cond.fire(id, 0);
    }

    function test_solversCannotFillAReleasedPart() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        dropNextCallbacks = 1; // hold the payout so a solver could try first
        bytes32 orderId = _release(id, 100e6);
        _pump();
        OrderLib.Order memory o = hub.trackOf(orderId).order;
        assertTrue(OrderLib.isRelease(o));
        vm.chainId(BASE);
        address solver = makeAddr("solver");
        usdcBase.mint(solver, 1_000e6);
        vm.startPrank(solver);
        usdcBase.approve(address(spokeBase), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.NotFillable.selector, orderId));
        spokeBase.fill(o, solver);
        vm.stopPrank();
    }

    // =====================================================================================
    //                                 Recipients and conditions
    // =====================================================================================

    function test_aRecipientThatRevertsCannotUndoThePayout() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        vm.chainId(BASE);
        rcpt.setShouldRevert(true);
        bytes32 orderId = _release(id, 100e6);
        _pump();
        assertEq(usdcBase.balanceOf(address(rcpt)), 100e6 - (100e6 * 5) / 10_000, "paid all the same");
        assertEq(uint8(_payout(BASE, orderId)), uint8(ClearlineSpoke.PayoutStatus.Paid));
        assertEq(uint8(_stage(orderId)), uint8(ClearlineHubBase.Stage.Settled));
        _settled();
    }

    function test_aRecipientThatBurnsGasCostsNoMoreThanTheCap() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        vm.chainId(BASE);
        rcpt.setBurnGas(true);
        bytes32 orderId = _release(id, 100e6);
        _pump();
        assertEq(
            uint8(_payout(BASE, orderId)), uint8(ClearlineSpoke.PayoutStatus.Paid), "the callback survived"
        );
        _settled();
    }

    function test_aConditionThatRevertsCannotStopTheHub() public {
        vm.chainId(LASNA);
        cond.setRevertOnNotify(true);
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        assertEq(_remaining(id), 500e6, "armed even though the condition reverted");
        _armed(id);
        _release(id, 100e6);
        _pump();
        assertEq(rcpt.calls(), 1);
        _settled();
    }

    function test_aConditionCannotReleaseWhileBeingNotified() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        vm.chainId(LASNA);
        cond.setReenterOnClose(true);
        _release(id, 100e6);
        _pump();
        assertFalse(cond.reentered(), "release from inside a notification is refused");
        assertEq(_remaining(id), 400e6);
        _settled();
    }

    // =====================================================================================
    //                                 When the pool is short
    // =====================================================================================

    function test_shortPoolQueuesThePartAndHandsTheDataOverWhenPaid() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        _drainBase();
        bytes32 orderId = _release(id, 200e6);
        _pump();
        assertEq(uint8(_payout(BASE, orderId)), uint8(ClearlineSpoke.PayoutStatus.Queued));
        assertEq(rcpt.calls(), 0);

        _deposit(BASE, lp, 5_000e6); // liquidity returns; the queue drains in this transaction
        _pump();
        assertEq(uint8(_payout(BASE, orderId)), uint8(ClearlineSpoke.PayoutStatus.Paid));
        assertEq(rcpt.calls(), 1, "the data reached the recipient when it was paid");
        assertEq(rcpt.lastData(), PAYOUT_DATA);
        _finalize();
        _settled();
    }

    function test_anUnpaidPartReturnsToTheStandingOrder() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        _drainBase();
        bytes32 orderId = _release(id, 200e6);
        _pump();
        _ticks(8, hub.RELEASE_WINDOW() / 4); // the window passes; Base expires the part
        _ticks(3, 30);
        assertEq(uint8(_stage(orderId)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(_remaining(id), 500e6, "back in full: nothing left Unichain");
        assertEq(_held(id), 500e6);
        assertEq(cond.closedCount(), 1);
        assertFalse(cond.lastPaid());
        assertEq(hub.committed(BASE), 0);
    }

    // =====================================================================================
    //                                       Cancelling
    // =====================================================================================

    function test_cancelRefundsWhatWasNotReleased() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        _release(id, 200e6);
        _pump();
        vm.chainId(UNI);
        vm.prank(owner);
        spokeUni.cancelStanding(id);
        _pump();
        assertEq(usdcUni.balanceOf(owner), 300e6, "the unreleased 300 back to the owner");
        assertEq(_held(id), 0);
        assertTrue(cond.disarmed());
        vm.chainId(LASNA);
        vm.expectRevert(ClearlineHubBase.NotReleasable.selector);
        cond.fire(id, 1);
        _settled();
    }

    function test_cancelWhileAPartIsInFlightRefundsItTooIfItComesBack() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        _drainBase();
        _release(id, 200e6); // will queue, then expire
        _pump();
        vm.chainId(UNI);
        vm.prank(owner);
        spokeUni.cancelStanding(id);
        _pump();
        assertEq(usdcUni.balanceOf(owner), 300e6);
        _ticks(8, hub.RELEASE_WINDOW() / 4);
        _ticks(3, 30);
        assertEq(usdcUni.balanceOf(owner), 500e6, "the returned part followed");
        assertEq(_held(id), 0);
    }

    function test_onlyTheOwnerCancels() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        vm.chainId(UNI);
        vm.expectRevert(ClearlineSpoke.NotOwner.selector);
        spokeUni.cancelStanding(id);
    }

    // =====================================================================================
    //                                  A hub that went quiet
    // =====================================================================================

    function test_aStandingOrderTheHubMissedIsAnnouncedAgain() public {
        _putHubInDebt();
        (bytes32 id, OrderLib.Standing memory s) = _standing(500e6, PAYOUT_DATA);
        assertEq(_remaining(id), 0, "missed");
        _coverHubDebt();
        vm.chainId(UNI);
        vm.warp(vm.getBlockTimestamp() + spokeUni.ANNOUNCE_COOLDOWN());
        spokeUni.announceStanding(s);
        _pump();
        assertEq(_remaining(id), 500e6);
        assertEq(cond.armedId(), id);
    }

    function test_releaseCost() public {
        (bytes32 id,) = _standing(500e6, PAYOUT_DATA);
        _armed(id);
        vm.chainId(LASNA);
        uint256 before = gasleft();
        cond.fire(id, 100e6);
        console.log("gas for the first release (subscribes to cron):", before - gasleft());
        before = gasleft();
        cond.fire(id, 100e6);
        console.log("gas for a release while cron runs:", before - gasleft());
    }

    function _drainBase() internal {
        vm.chainId(BASE);
        uint256 shares = (hub.sharesOf(lp) * 4_990) / 10_000; // nearly all of Base's 10,000
        vm.prank(lp);
        spokeBase.requestWithdrawal(shares, 10_000);
        _pump();
        assertLt(spokeBase.liquidity(), 100e6);
    }
}
