// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {AbstractPayer} from "@reactive/src/base/AbstractPayer.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";

import {ReactiveSim} from "./utils/ReactiveSim.sol";
import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../src/ClearlineHubBase.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {IClearlineSpoke} from "../src/interfaces/IClearlineSpoke.sol";
import {OrderLib} from "../src/libraries/OrderLib.sol";

/// @notice End-to-end flows across Base Sepolia, Lasna and Unichain Sepolia, simulated.
contract ClearlineE2ETest is ReactiveSim {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal lp1 = makeAddr("lp1");
    address internal lp2 = makeAddr("lp2");

    function setUp() public {
        _deploy();
    }

    function _seed(uint256 baseLiquidity, uint256 uniLiquidity) internal {
        if (baseLiquidity > 0) _deposit(BASE, lp1, baseLiquidity);
        if (uniLiquidity > 0) _deposit(UNI, lp1, uniLiquidity);
        _finalize();
    }

    // =====================================================================================
    //                                    Happy paths
    // =====================================================================================

    function test_instantDelivery_baseToUnichain() public {
        _seed(10_000e6, 10_000e6);
        uint256 openedAt = vm.getBlockTimestamp();
        bytes32 id = _open(BASE, alice, bob, 100e6, 300);
        _pump();

        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6), "recipient paid");
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(uint8(_escrowStatus(BASE, id)), uint8(ClearlineSpoke.EscrowStatus.Settled));
        assertEq(uint8(_payout(UNI, id)), uint8(ClearlineSpoke.PayoutStatus.Paid));
        // The user-felt loop is two hops: origin block -> Lasna block -> destination block.
        assertEq(deliveredAt[id] - openedAt, 2 * hopDelay);
        // The pool kept the fee.
        assertEq(hub.totalAssets(), 20_000e6 + 100e6 - _amountOut(100e6));
        assertEq(hub.committed(UNI), 0);
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    function test_instantDelivery_unichainToBase() public {
        _seed(10_000e6, 10_000e6);
        bytes32 id = _open(UNI, alice, bob, 250e6, 300);
        _pump();
        assertEq(usdcBase.balanceOf(bob), _amountOut(250e6));
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        _assertHubMatchesSpokes();
    }

    function test_manyOrdersBothDirections() public {
        _seed(10_000e6, 10_000e6);
        for (uint256 i; i < 10; ++i) {
            _open(i % 2 == 0 ? BASE : UNI, alice, bob, 50e6 + i * 1e6, 600);
        }
        _pump();
        uint256 paidOnUni;
        uint256 paidOnBase;
        for (uint256 i; i < 10; ++i) {
            if (i % 2 == 0) paidOnUni += _amountOut(50e6 + i * 1e6);
            else paidOnBase += _amountOut(50e6 + i * 1e6);
        }
        assertEq(usdcUni.balanceOf(bob), paidOnUni);
        assertEq(usdcBase.balanceOf(bob), paidOnBase);
        assertEq(hub.liveCount(), 0);
        _assertHubMatchesSpokes();
    }

    // =====================================================================================
    //                              Instant budget / finality
    // =====================================================================================

    function test_orderOverBudget_waitsForFinalityDelay() public {
        _seed(10_000e6, 10_000e6);
        bytes32 id = _open(BASE, alice, bob, 1500e6, 600); // budget cap is 1000
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Delayed));
        assertEq(usdcUni.balanceOf(bob), 0, "not paid before finality delay");

        _tick(30);
        assertEq(usdcUni.balanceOf(bob), 0, "still waiting at +30s");

        _ticks(4, 10); // past the 60s finality delay
        assertEq(usdcUni.balanceOf(bob), _amountOut(1500e6));
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        _assertHubMatchesSpokes();
    }

    function test_budgetIsConsumedAndRefills() public {
        _seed(10_000e6, 10_000e6);
        bytes32 a = _open(BASE, alice, bob, 900e6, 600);
        _pump();
        assertEq(uint8(_stage(a)), uint8(ClearlineHubBase.Stage.Settled), "first fits the budget");

        bytes32 b = _open(BASE, alice, bob, 900e6, 600);
        _pump();
        assertEq(uint8(_stage(b)), uint8(ClearlineHubBase.Stage.Delayed), "second exceeds what is left");

        _ticks(8, 10); // finality delay passes; budget refills meanwhile
        assertEq(uint8(_stage(b)), uint8(ClearlineHubBase.Stage.Settled));

        bytes32 c = _open(BASE, alice, bob, 900e6, 600);
        _pump();
        assertEq(
            uint8(_stage(c)), uint8(ClearlineHubBase.Stage.Settled), "refilled budget allows instant again"
        );
    }

    // =====================================================================================
    //                                 Queue and expiry
    // =====================================================================================

    function test_queuesWhenDestinationIsShort_thenPaysWhenLiquidityArrives() public {
        _seed(1000e6, 50e6);
        bytes32 id = _open(BASE, alice, bob, 100e6, 600);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Queued));
        assertEq(uint8(_payout(UNI, id)), uint8(ClearlineSpoke.PayoutStatus.Queued));
        assertEq(spokeUni.queuedTotal(), _amountOut(100e6));

        _deposit(UNI, lp2, 100e6); // liquidity returns -> paid in the same transaction
        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6));
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(spokeUni.queuedTotal(), 0);
        _finalize();
        _assertHubMatchesSpokes();
    }

    function test_reverseFlowSettlementDrainsQueue() public {
        _seed(1000e6, 0);
        bytes32 waiting = _open(BASE, alice, bob, 100e6, 600);
        _pump();
        assertEq(uint8(_stage(waiting)), uint8(ClearlineHubBase.Stage.Queued));

        // Carol goes the other way: her escrow on Unichain becomes liquidity when it settles.
        _open(UNI, carol, carol, 200e6, 600);
        _pump();
        assertEq(usdcBase.balanceOf(carol), _amountOut(200e6));
        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6), "queued order paid by the reverse flow");
        assertEq(uint8(_stage(waiting)), uint8(ClearlineHubBase.Stage.Settled));
        _assertHubMatchesSpokes();
    }

    function test_queuedOrderExpires_andIsRefundedOnOrigin() public {
        _seed(1000e6, 0);
        bytes32 id = _open(BASE, alice, bob, 100e6, 60);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Queued));
        assertEq(usdcBase.balanceOf(alice), 0);

        _ticks(8, 10);
        assertEq(uint8(_payout(UNI, id)), uint8(ClearlineSpoke.PayoutStatus.Expired));
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(usdcBase.balanceOf(alice), 100e6, "full refund, fee included");
        assertEq(usdcUni.balanceOf(bob), 0);
        assertEq(spokeUni.queuedTotal(), 0);
        assertEq(hub.committed(UNI), 0);

        _tick(10);
        assertFalse(_cronSubscribed(), "cron released when nothing is in flight");
        _assertHubMatchesSpokes();
    }

    function test_lateDelivery_expiresInsteadOfPaying() public {
        _seed(1000e6, 1000e6);
        hopDelay = 40; // a very slow network: the deliver callback lands after the deadline
        bytes32 id = _open(BASE, alice, bob, 100e6, 31);
        _pump();
        assertEq(usdcUni.balanceOf(bob), 0);
        assertEq(uint8(_payout(UNI, id)), uint8(ClearlineSpoke.PayoutStatus.Expired));
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(usdcBase.balanceOf(alice), 100e6);
    }

    function test_drainExpiresStaleEntriesWithoutTheHub() public {
        _seed(1000e6, 0);
        bytes32 id = _open(BASE, alice, bob, 100e6, 60);
        _pump();
        vm.warp(vm.getBlockTimestamp() + 120); // deadline passed, hub has not ticked yet
        _deposit(UNI, lp2, 500e6); // drain finds the stale head and expires it
        assertEq(uint8(_payout(UNI, id)), uint8(ClearlineSpoke.PayoutStatus.Expired));
        assertEq(usdcUni.balanceOf(bob), 0);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(usdcBase.balanceOf(alice), 100e6);
    }

    // =====================================================================================
    //                                Retries and recovery
    // =====================================================================================

    function test_droppedCallbackIsRetried() public {
        _seed(1000e6, 1000e6);
        dropNextCallbacks = 1;
        bytes32 id = _open(BASE, alice, bob, 100e6, 600);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Delivering));
        assertEq(usdcUni.balanceOf(bob), 0);

        _ticks(3, 10); // retryAfter = 20s
        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6));
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(callbacksDropped, 1);
    }

    function test_droppedSettleIsRetried() public {
        _seed(1000e6, 1000e6);
        bytes32 id = _open(BASE, alice, bob, 100e6, 600);
        // Let the deliver go through, then drop the settle.
        _relayLogs(); // hub sees OrderOpened, requests deliver
        _relayCallbacks(); // deliver lands on Unichain
        dropNextCallbacks = 1;
        _pump(); // hub sees Delivered, requests settle -> dropped
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settling));
        assertEq(hub.pendingCredit(), 100e6);

        _ticks(3, 10);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        _assertHubMatchesSpokes();
    }

    function test_stuckAfterMaxAttempts_thenKick() public {
        _seed(1000e6, 1000e6);
        dropNextCallbacks = 1000;
        bytes32 id = _open(BASE, alice, bob, 100e6, 1 days);
        _pump();
        _ticks(15, 20);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Stuck));
        assertEq(hub.liveCount(), 0);
        _tick(10);
        assertFalse(_cronSubscribed(), "no cron while nothing is live");

        dropNextCallbacks = 0;
        vm.chainId(LASNA);
        hub.kick(id);
        _tick(10);
        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6));
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
    }

    function test_replayedCallbackIsIdempotent() public {
        _seed(1000e6, 1000e6);
        bytes32 id = _open(BASE, alice, bob, 100e6, 600);
        _pump();
        OrderLib.Order memory order = hub.trackOf(id).order;

        vm.chainId(UNI);
        bytes memory payload = abi.encodeCall(IClearlineSpoke.deliver, (address(hub), order));
        assertTrue(proxyUni.deliver(address(spokeUni), 500_000, payload));
        vm.chainId(BASE);
        assertTrue(
            proxyBase.deliver(
                address(spokeBase),
                800_000,
                abi.encodeCall(IClearlineSpoke.settle, (address(hub), id, address(0)))
            )
        );
        _pump();

        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6), "paid exactly once");
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    // =====================================================================================
    //                                   Failure cases
    // =====================================================================================

    function test_blockedRecipient_expiresAndRefunds() public {
        _seed(1000e6, 1000e6);
        usdcUni.setBlocked(bob, true);
        bytes32 id = _open(BASE, alice, bob, 100e6, 600);
        _pump();
        assertEq(uint8(_payout(UNI, id)), uint8(ClearlineSpoke.PayoutStatus.Expired));
        assertEq(
            uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunding), "waits for the deadline to refund"
        );

        _ticks(62, 10);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(usdcBase.balanceOf(alice), 100e6);
        assertEq(spokeUni.liquidity(), 1000e6, "liquidity untouched");
    }

    function test_refundToBlockedSender_isClaimable() public {
        _seed(1000e6, 0);
        bytes32 id = _open(BASE, alice, bob, 100e6, 60);
        _pump();
        usdcBase.setBlocked(alice, true);
        _ticks(8, 10);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(spokeBase.unclaimed(alice), 100e6);
        _assertSpokeSolvent(BASE);

        vm.chainId(BASE);
        vm.prank(alice);
        spokeBase.claim(carol);
        assertEq(usdcBase.balanceOf(carol), 100e6);
        _assertSpokeSolvent(BASE);
    }

    // =====================================================================================
    //                                      Security
    // =====================================================================================

    function test_forgedCallbacks_areRejected() public {
        _seed(1000e6, 1000e6);
        OrderLib.Order memory fake = OrderLib.Order({
            originChainId: BASE,
            originSpoke: address(spokeBase),
            dstChainId: UNI,
            nonce: 999,
            sender: carol,
            recipient: carol,
            amount: 500e6,
            amountOut: 500e6,
            fillDeadline: uint64(vm.getBlockTimestamp() + 600)
        });

        vm.chainId(UNI);
        // 1. Not the callback proxy.
        vm.prank(carol);
        vm.expectRevert(
            abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, carol, address(proxyUni))
        );
        spokeUni.deliver(address(hub), fake);

        // 2. Through the proxy, but requested by some other reactive contract.
        address attackerRc = makeAddr("attackerReactive");
        bytes memory payload = abi.encodeCall(IClearlineSpoke.deliver, (attackerRc, fake));
        assertFalse(proxyUni.deliver(address(spokeUni), 500_000, payload));
        assertEq(usdcUni.balanceOf(carol), 0);

        // 3. Same for settle on the origin.
        vm.chainId(BASE);
        vm.prank(carol);
        vm.expectRevert(
            abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, carol, address(proxyBase))
        );
        spokeBase.settle(address(hub), bytes32(uint256(1)), address(0));
    }

    function test_reactIsOnlyCallableBySystem() public {
        IReactive.LogRecord memory rec;
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, carol, SYSTEM));
        hub.react(rec);
    }

    function test_hubIgnoresLogsFromUnknownContracts() public {
        _seed(1000e6, 1000e6);
        OrderLib.Order memory o = OrderLib.Order({
            originChainId: BASE,
            originSpoke: carol,
            dstChainId: UNI,
            nonce: 1,
            sender: carol,
            recipient: carol,
            amount: 500e6,
            amountOut: 500e6,
            fillDeadline: uint64(vm.getBlockTimestamp() + 600)
        });
        bytes32 id = OrderLib.id(o);
        IReactive.LogRecord memory rec;
        rec.chainId = BASE;
        rec.contractAddress = carol; // not a registered spoke
        rec.topic0 = uint256(IClearlineSpoke.OrderOpened.selector);
        rec.topic1 = uint256(id);
        rec.data = abi.encode(o);
        rec.opCode = 2;
        _react(rec);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.None));
        assertEq(usdcUni.balanceOf(carol), 0);
    }

    function test_hubRejectsOrderWhoseIdDoesNotMatch() public {
        _seed(1000e6, 1000e6);
        OrderLib.Order memory o = OrderLib.Order({
            originChainId: BASE,
            originSpoke: address(spokeBase),
            dstChainId: UNI,
            nonce: 1,
            sender: carol,
            recipient: carol,
            amount: 1e6,
            amountOut: 500e6, // inflated
            fillDeadline: uint64(vm.getBlockTimestamp() + 600)
        });
        IReactive.LogRecord memory rec;
        rec.chainId = BASE;
        rec.contractAddress = address(spokeBase);
        rec.topic0 = uint256(IClearlineSpoke.OrderOpened.selector);
        rec.topic1 = uint256(keccak256("some other id"));
        rec.data = abi.encode(o);
        rec.opCode = 2;
        vm.expectEmit(true, true, false, true, address(hub));
        emit ClearlineHubBase.LogRejected(BASE, bytes32(rec.topic1), 1);
        _react(rec);
        _pump();
        assertEq(usdcUni.balanceOf(carol), 0);
    }

    // =====================================================================================
    //                                    Cron lifecycle
    // =====================================================================================

    function test_cronIsSubscribedOnlyWhileOrdersAreInFlight() public {
        _seed(1000e6, 1000e6);
        assertFalse(_cronSubscribed());
        _open(BASE, alice, bob, 100e6, 600);
        _pump();
        assertTrue(_cronSubscribed(), "subscribed when the order opened");
        _tick(10); // nothing live -> unsubscribes
        assertFalse(_cronSubscribed());
    }

    // =====================================================================================
    //                                Liquidity providers
    // =====================================================================================

    function test_lpEarnsFees_andWithdraws() public {
        _seed(10_000e6, 10_000e6);
        assertEq(hub.sharesOf(lp1), 20_000e6);
        for (uint256 i; i < 10; ++i) {
            _open(i % 2 == 0 ? BASE : UNI, alice, bob, 1000e6, 600);
            _pump();
            vm.warp(vm.getBlockTimestamp() + 100); // let the instant budget refill
        }
        uint256 fees = 10 * (1000e6 - _amountOut(1000e6));
        assertEq(hub.totalAssets(), 20_000e6 + fees);

        uint256 requestId = _requestWithdrawal(BASE, lp1, 1000e6);
        _pump();
        uint256 expected = (1000e6 * (20_000e6 + fees)) / 20_000e6;
        assertEq(usdcBase.balanceOf(lp1), expected, "redeemed with accrued fees");
        assertEq(hub.sharesOf(lp1), 19_000e6);
        assertFalse(hub.lpRequestOf(hub.lpRequestKey(BASE, requestId)).open);
        _assertHubMatchesSpokes();
    }

    function test_lateLpGetsFairShares() public {
        _seed(10_000e6, 10_000e6);
        for (uint256 i; i < 4; ++i) {
            _open(BASE, alice, bob, 1000e6, 600);
            _pump();
            vm.warp(vm.getBlockTimestamp() + 100);
        }
        uint256 assetsBefore = hub.totalAssets();
        assertGt(assetsBefore, 20_000e6, "fees accrued");
        _deposit(UNI, lp2, 1000e6);
        _finalize();
        // Minted at the pre-deposit price, so lp2 cannot capture fees earned before joining.
        assertEq(hub.sharesOf(lp2), (1000e6 * 20_000e6) / assetsBefore);
        assertLt(hub.sharesOf(lp2), 1000e6);
        assertApproxEqAbs(hub.previewRedeem(hub.sharesOf(lp2)), 1000e6, 1);
    }

    function test_withdrawalWaitsForCommittedLiquidity_andIsPaidWhenLiquidityArrives() public {
        _seed(10_000e6, 1000e6);
        dropNextCallbacks = 1; // keep the order in flight so its payout stays committed
        _open(BASE, alice, bob, 900e6, 600);
        _pump();
        assertEq(hub.committed(UNI), _amountOut(900e6));

        uint256 big = _requestWithdrawal(UNI, lp1, 500e6); // about 100 is free on Unichain
        _pump();
        assertTrue(hub.lpRequestOf(hub.lpRequestKey(UNI, big)).waiting);
        assertEq(hub.sharesOf(lp1), 11_000e6 - 500e6, "set aside while it waits");

        _requestWithdrawal(UNI, lp1, 50e6); // would fit, but does not jump the line
        _pump();
        assertEq(usdcUni.balanceOf(lp1), 0);
        assertEq(hub.waitingCount(UNI), 2);

        _deposit(UNI, lp2, 500e6);
        _pump();
        assertEq(usdcUni.balanceOf(lp1), 550e6, "both paid once liquidity arrived");
        assertEq(hub.waitingCount(UNI), 0);
        assertEq(hub.committed(UNI), _amountOut(900e6), "the order's payout was never touched");
    }

    function test_waitingWithdrawalCanBeCancelled_andItsSharesComeBack() public {
        _seed(10_000e6, 100e6);
        uint256 id = _requestWithdrawal(UNI, lp1, 500e6);
        _pump();
        assertTrue(hub.lpRequestOf(hub.lpRequestKey(UNI, id)).waiting);

        vm.prank(lp2);
        vm.expectRevert(ClearlineSpoke.NotOwner.selector);
        spokeUni.cancelWithdrawal(id);

        vm.prank(lp1);
        spokeUni.cancelWithdrawal(id);
        _pump();
        assertEq(hub.sharesOf(lp1), 10_100e6, "shares returned");
        assertFalse(hub.lpRequestOf(hub.lpRequestKey(UNI, id)).open);

        _deposit(UNI, lp2, 1000e6);
        _finalize();
        assertEq(usdcUni.balanceOf(lp1), 0, "a cancelled withdrawal is never paid");
        _assertHubMatchesSpokes();
    }

    function test_cancellingAgainWaitsOutTheCooldown() public {
        _seed(10_000e6, 100e6);
        uint256 id = _requestWithdrawal(UNI, lp1, 500e6);
        _pump();
        vm.chainId(UNI);
        vm.startPrank(lp1);
        spokeUni.cancelWithdrawal(id);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClearlineSpoke.AnnouncedRecently.selector,
                vm.getBlockTimestamp() + spokeUni.ANNOUNCE_COOLDOWN()
            )
        );
        spokeUni.cancelWithdrawal(id); // each one costs the hub a reaction
        vm.stopPrank();
    }

    function test_withdrawalWorthNothingIsRejected() public {
        _seed(1000e6, 1000e6);
        _reportPhantomOrder(100e6); // paid, then written off: a share is now worth under one unit
        _pump();
        assertLt(hub.totalAssets(), hub.totalShares());
        uint256 id = _requestWithdrawal(UNI, lp1, 1);
        _pump();
        assertEq(hub.lpRequestOf(hub.lpRequestKey(UNI, id)).lp, address(0), "rejected");
        assertEq(hub.waitingCount(UNI), 0, "not left in the line");
    }

    function test_depositBecomesSharesOnlyOnceItsChainConfirmsIt() public {
        _deposit(BASE, lp1, 1000e6);
        _pump();
        assertEq(hub.sharesOf(lp1), 0, "no shares before confirmation");
        assertEq(hub.inventory(BASE), 1000e6, "but the liquidity is usable on its own chain");
        assertEq(hub.totalAssets(), 0);

        _finalize();
        assertEq(hub.sharesOf(lp1), 1000e6);
        assertEq(hub.totalAssets(), 1000e6);
        _assertHubMatchesSpokes();
    }

    function test_depositGoneByConfirmationNeverBecomesShares() public {
        _seed(1000e6, 1000e6);
        uint256 phantom = _reportPhantomDeposit(lp2, 500e6); // seen by the hub, not on Unichain
        _pump();
        assertEq(hub.inventory(UNI), 1500e6);
        assertEq(hub.totalAssets(), 2000e6, "unconfirmed: not in the share price");

        _finalize();
        assertEq(hub.sharesOf(lp2), 0);
        assertEq(hub.inventory(UNI), 1000e6, "taken back out");
        assertFalse(hub.depositCredited(UNI, phantom), "can be announced again if it ever appears");
        _assertHubMatchesSpokes();
    }

    function test_heldOrderWhoseDepositIsGoneIsDropped_notPaid() public {
        _seed(10_000e6, 10_000e6);
        bytes32 id = _reportPhantomOrderOver(1500e6); // over the 1000 USDC instant budget
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Delayed));

        _finalize();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Dropped));
        assertEq(usdcUni.balanceOf(bob), 0, "nothing paid for a deposit that is gone");
        assertEq(hub.committed(UNI), 0);
        assertEq(hub.totalAssets(), 20_000e6, "the pool lost nothing");
        _assertHubMatchesSpokes();
    }

    /// @notice Regression for a liveness bug found by the invariant suite: an approved LP payout
    ///         that ends up queued behind an order which later expires must still be paid.
    function test_lpPayoutQueuedBehindExpiringOrder_isPaid() public {
        _seed(5000e6, 500e6);
        dropNextCallbacks = 1;
        uint256 requestId = _requestWithdrawal(UNI, lp1, 400e6);
        _pump(); // approved against 500 free on Unichain; the payLp callback is lost

        bytes32 id = _open(BASE, alice, bob, 1000e6, 60);
        _pump(); // 999.5 > 500 -> queued on Unichain
        assertEq(uint8(_payout(UNI, id)), uint8(ClearlineSpoke.PayoutStatus.Queued));

        _tick(20); // payLp retried; it queues behind the order (FIFO)
        assertEq(
            uint8(spokeUni.payoutStatus(spokeUni.lpKey(requestId))), uint8(ClearlineSpoke.PayoutStatus.Queued)
        );
        assertEq(usdcUni.balanceOf(lp1), 0);

        _ticks(6, 10); // the order expires and is refunded; its expiry unblocks the queue
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(usdcBase.balanceOf(alice), 1000e6);
        assertEq(usdcUni.balanceOf(lp1), 400e6, "LP paid once the blocker expired");
        _tick(10);
        assertEq(hub.liveCount(), 0);
        _assertHubMatchesSpokes();
    }

    /// @notice Inline drains are bounded, so payable entries can be left behind. The hub's
    ///         periodic nudge gets them paid without anyone calling drainQueue.
    function test_hubNudgePaysEntriesLeftByBoundedDrain() public {
        _seed(10_000e6, 0);
        bytes32[7] memory ids;
        for (uint256 i; i < 7; ++i) {
            ids[i] = _open(BASE, alice, bob, 100e6, 600);
            _pump();
        }
        _deposit(UNI, lp2, 1000e6); // pays five inline, leaves two payable
        _pump();
        assertEq(uint8(_stage(ids[5])), uint8(ClearlineHubBase.Stage.Queued));
        assertEq(uint8(_stage(ids[6])), uint8(ClearlineHubBase.Stage.Queued));

        _ticks(7, 10); // nudge after 3 * retryAfter
        assertEq(uint8(_stage(ids[5])), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(uint8(_stage(ids[6])), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(usdcUni.balanceOf(bob), 7 * _amountOut(100e6));
        _assertHubMatchesSpokes();
    }

    /// @notice Regression for a priority race found by the invariant suite: user payouts may use
    ///         liquidity the hub had approved for an LP. The LP payout is then cancelled after
    ///         LP_QUEUE_TIMEOUT and the shares returned, instead of waiting forever.
    function test_lpPayoutOvertakenByUsers_isCancelledAndSharesReturned() public {
        _seed(5000e6, 2000e6);
        uint256 sharesBefore = hub.sharesOf(lp1);
        dropNextCallbacks = 1;
        uint256 requestId = _requestWithdrawal(UNI, lp1, 1500e6);
        _pump(); // approved against 2000 free on Unichain; payLp lost

        _open(BASE, alice, bob, 1000e6, 600);
        _pump(); // the user is paid from the same liquidity (users first)
        assertEq(usdcUni.balanceOf(bob), _amountOut(1000e6));

        _tick(20); // payLp retried: only ~1000 left, it queues
        bytes32 key = hub.lpRequestKey(UNI, requestId);
        assertTrue(hub.lpRequestOf(key).acked);

        _ticks(70, 10); // past LP_QUEUE_TIMEOUT
        assertFalse(hub.lpRequestOf(key).open);
        assertEq(
            uint8(spokeUni.payoutStatus(spokeUni.lpKey(requestId))), uint8(ClearlineSpoke.PayoutStatus.Failed)
        );
        assertEq(usdcUni.balanceOf(lp1), 0);
        assertApproxEqAbs(hub.sharesOf(lp1), sharesBefore, 1e6, "shares returned at the current price");
        assertEq(hub.totalLpReserved(), 0);
        assertEq(spokeUni.queuedTotal(), 0);

        // The LP can exit on the chain that has the liquidity instead.
        _requestWithdrawal(BASE, lp1, 1500e6);
        _pump();
        assertGt(usdcBase.balanceOf(lp1), 1500e6);
        _tick(10);
        assertEq(hub.liveCount(), 0);
        _assertHubMatchesSpokes();
    }

    function test_rejectedWithdrawalForMissingShares() public {
        _seed(1000e6, 1000e6);
        uint256 requestId = _requestWithdrawal(BASE, carol, 10e6);
        _pump();
        assertEq(hub.lpRequestOf(hub.lpRequestKey(BASE, requestId)).lp, address(0));
        assertEq(usdcBase.balanceOf(carol), 0);
    }

    function test_failedLpPayout_restoresShares() public {
        _seed(1000e6, 1000e6);
        usdcBase.setBlocked(lp1, true);
        _requestWithdrawal(BASE, lp1, 100e6);
        _pump();
        assertEq(hub.sharesOf(lp1), 2000e6, "shares restored");
        assertEq(hub.totalLpReserved(), 0);
        _assertHubMatchesSpokes();
    }

    // =====================================================================================
    //                                    Gas headroom
    // =====================================================================================

    /// @notice Every react() must fit Reactive Network's 900k gas cap with room to spare,
    ///         including a full cron sweep that re-sends a callback for every item it visits.
    function test_reactStaysWellUnderTheGasCap() public {
        _seed(10_000e6, 0);
        dropNextCallbacks = 1000; // every callback lost: each sweep re-sends for all MAX_SWEEP items
        for (uint256 i; i < 10; ++i) {
            _open(BASE, alice, bob, 100e6, 1 days);
        }
        _pump();
        _ticks(10, 20);
        emit log_named_uint("max react() gas", maxReactGas);
        assertLt(maxReactGas, 600_000, "keep a 1/3 margin under the 900k cap");
    }

    // =====================================================================================
    //                                       Fuzz
    // =====================================================================================

    /// @notice Random orders in both directions with random dropped callbacks and partial
    ///         liquidity. Every order must end Settled or Refunded, never both paid and refunded,
    ///         no token is created or lost, and the hub's books match the spokes.
    function testFuzz_everyOrderResolvesExactlyOnce(
        uint64[6] memory amounts,
        uint8 directions,
        uint8 drops,
        uint32 uniLiquidity
    ) public {
        _seed(5000e6, bound(uint256(uniLiquidity), 0, 5000e6));
        bytes32[6] memory ids;
        uint256[6] memory origins;
        for (uint256 i; i < 6; ++i) {
            uint256 amount = bound(uint256(amounts[i]), 1e6, 2000e6);
            origins[i] = (directions >> i) & 1 == 0 ? BASE : UNI;
            if ((drops >> i) & 1 == 1) dropNextCallbacks = 1;
            ids[i] = _open(origins[i], alice, bob, amount, 120);
            _pump();
        }
        _ticks(40, 10);

        for (uint256 i; i < 6; ++i) {
            ClearlineHubBase.Stage s = _stage(ids[i]);
            assertTrue(
                s == ClearlineHubBase.Stage.Settled || s == ClearlineHubBase.Stage.Refunded, "resolved"
            );
            uint256 dst = _other(origins[i]);
            bool paid = _payout(dst, ids[i]) == ClearlineSpoke.PayoutStatus.Paid;
            ClearlineSpoke.EscrowStatus e = _escrowStatus(origins[i], ids[i]);
            if (paid) assertEq(uint8(e), uint8(ClearlineSpoke.EscrowStatus.Settled), "paid => settled");
            else assertEq(uint8(e), uint8(ClearlineSpoke.EscrowStatus.Refunded), "not paid => refunded");
        }
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
        assertEq(hub.liveCount(), 0);
    }

    // =====================================================================================
    //                                       Permit
    // =====================================================================================

    bytes32 internal constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    function _signPermit(uint256 key, address spender, uint256 value, uint256 deadline)
        internal
        view
        returns (ClearlineSpoke.Permit memory)
    {
        address owner = vm.addr(key);
        bytes32 structHash =
            keccak256(abi.encode(PERMIT_TYPEHASH, owner, spender, value, usdcBase.nonces(owner), deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdcBase.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return ClearlineSpoke.Permit({deadline: deadline, v: v, r: r, s: s});
    }

    function test_openWithPermit_needsNoApproval() public {
        _seed(1000e6, 1000e6);
        (address dave, uint256 daveKey) = makeAddrAndKey("dave");
        vm.chainId(BASE);
        usdcBase.mint(dave, 100e6);
        ClearlineSpoke.Permit memory permit =
            _signPermit(daveKey, address(spokeBase), 100e6, vm.getBlockTimestamp() + 600);

        assertEq(usdcBase.allowance(dave, address(spokeBase)), 0);
        vm.prank(dave);
        bytes32 id =
            spokeBase.openWithPermit(UNI, bob, 100e6, uint64(vm.getBlockTimestamp()) + 300, 0, permit);
        _pump();

        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6));
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(usdcBase.allowance(dave, address(spokeBase)), 0, "allowance fully used");
    }

    function test_openWithPermit_worksWhenThePermitWasSubmittedFirst() public {
        _seed(1000e6, 1000e6);
        (address dave, uint256 daveKey) = makeAddrAndKey("dave");
        vm.chainId(BASE);
        usdcBase.mint(dave, 100e6);
        uint256 deadline = vm.getBlockTimestamp() + 600;
        ClearlineSpoke.Permit memory permit = _signPermit(daveKey, address(spokeBase), 100e6, deadline);

        // Someone copies the signature out of the mempool and submits it themselves.
        vm.prank(carol);
        usdcBase.permit(dave, address(spokeBase), 100e6, deadline, permit.v, permit.r, permit.s);

        vm.prank(dave);
        bytes32 id =
            spokeBase.openWithPermit(UNI, bob, 100e6, uint64(vm.getBlockTimestamp()) + 300, 0, permit);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
    }

    function test_openWithPermit_badSignatureAndNoAllowance_reverts() public {
        _seed(1000e6, 1000e6);
        (address dave,) = makeAddrAndKey("dave");
        (, uint256 otherKey) = makeAddrAndKey("someone else");
        vm.chainId(BASE);
        usdcBase.mint(dave, 100e6);
        ClearlineSpoke.Permit memory permit =
            _signPermit(otherKey, address(spokeBase), 100e6, vm.getBlockTimestamp() + 600);

        vm.prank(dave);
        vm.expectRevert();
        spokeBase.openWithPermit(UNI, bob, 100e6, uint64(vm.getBlockTimestamp()) + 300, 0, permit);
    }

    // =====================================================================================
    //                              Reorganized origin deposit
    // =====================================================================================

    /// @dev What a reorg looks like from the hub: an OrderOpened log was reported, the payout
    ///      went out, and the escrow it should settle against does not exist on the origin.
    function _reportPhantomOrder(uint256 amount) internal returns (bytes32) {
        return _reportOrder(
            OrderLib.Order({
                originChainId: BASE,
                originSpoke: address(spokeBase),
                dstChainId: UNI,
                nonce: 777,
                sender: alice,
                recipient: bob,
                amount: amount,
                amountOut: _amountOut(amount),
                fillDeadline: uint64(vm.getBlockTimestamp()) + 1 days
            })
        );
    }

    /// @dev An order over the instant budget that Base never recorded.
    function _reportPhantomOrderOver(uint256 amount) internal returns (bytes32) {
        assertGt(_amountOut(amount), BUDGET_CAP);
        return _reportPhantomOrder(amount);
    }

    /// @dev A LiquidityDeposited log for a deposit Unichain never recorded.
    function _reportPhantomDeposit(address lp, uint256 amount) internal returns (uint256 depositId) {
        depositId = 999;
        IReactive.LogRecord memory rec;
        rec.chainId = UNI;
        rec.contractAddress = address(spokeUni);
        rec.topic0 = uint256(IClearlineSpoke.LiquidityDeposited.selector);
        rec.topic1 = uint256(uint160(lp));
        rec.topic2 = depositId;
        rec.opCode = 3;
        rec.data = abi.encode(amount);
        _react(rec);
    }

    function test_reorgedDeposit_isWrittenOffAtOnce_andEveryLpSharesTheLoss() public {
        _deposit(BASE, lp1, 600e6);
        _deposit(UNI, lp2, 400e6);
        _finalize();

        bytes32 id = _reportPhantomOrder(100e6);
        _pump(); // paid on Unichain, settle rejected on Base, hub writes it off: no cron tick needed
        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6), "paid within the instant budget");
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.WrittenOff));
        assertEq(hub.liveCount(), 0);

        uint256 loss = _amountOut(100e6);
        assertEq(hub.totalAssets(), 1000e6 - loss);
        // 60/40 pool: both LPs carry the loss in proportion, not just whoever leaves last.
        assertEq(hub.previewRedeem(hub.sharesOf(lp1)), 600e6 - (loss * 6) / 10);
        assertEq(hub.previewRedeem(hub.sharesOf(lp2)), 400e6 - (loss * 4) / 10);
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
    }

    function test_reorgedDeposit_haltsInstantDeliveryFromThatChainOnly() public {
        _seed(1000e6, 1000e6);
        _reportPhantomOrder(100e6);
        _pump();
        assertTrue(hub.instantHalted(BASE));
        assertFalse(hub.instantHalted(UNI));

        bytes32 fromBase = _open(BASE, alice, bob, 50e6, 600);
        bytes32 fromUni = _open(UNI, alice, carol, 50e6, 600);
        _pump();
        assertEq(uint8(_stage(fromBase)), uint8(ClearlineHubBase.Stage.Delayed), "Base deposits now wait");
        assertEq(uint8(_stage(fromUni)), uint8(ClearlineHubBase.Stage.Settled), "Unichain is unaffected");

        _ticks(8, 10);
        assertEq(
            uint8(_stage(fromBase)), uint8(ClearlineHubBase.Stage.Settled), "still delivered, after the delay"
        );

        vm.chainId(LASNA);
        hub.resumeInstant(BASE);
        bytes32 again = _open(BASE, alice, bob, 50e6, 600);
        _pump();
        assertEq(uint8(_stage(again)), uint8(ClearlineHubBase.Stage.Settled));
    }

    function test_retrySettle_recoversADepositThatWasIncludedAgain() public {
        _seed(1000e6, 1000e6);
        // The hub is shown a deposit, pays it, and the origin has no such escrow.
        uint64 deadline = uint64(vm.getBlockTimestamp()) + 1 days;
        OrderLib.Order memory order = OrderLib.Order({
            originChainId: BASE,
            originSpoke: address(spokeBase),
            dstChainId: UNI,
            nonce: spokeBase.nonce() + 1,
            sender: alice,
            recipient: bob,
            amount: 100e6,
            amountOut: _amountOut(100e6),
            fillDeadline: deadline
        });
        bytes32 id = _reportOrder(order);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.WrittenOff));

        // After the reorg the same transaction lands again and creates the same order.
        vm.chainId(BASE);
        usdcBase.mint(alice, 100e6);
        vm.startPrank(alice);
        usdcBase.approve(address(spokeBase), 100e6);
        assertEq(spokeBase.open(UNI, bob, 100e6, deadline), id);
        vm.stopPrank();
        _pump();
        assertEq(usdcUni.balanceOf(bob), _amountOut(100e6), "not paid a second time");

        vm.chainId(LASNA);
        hub.retrySettle(id);
        _collectCallbacks();
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(hub.totalAssets(), 2000e6 + 100e6 - _amountOut(100e6), "loss reversed, fee kept");
        _assertHubMatchesSpokes();
    }

    function test_writeOff_onlyForOrdersStuckInSettlement() public {
        _seed(1000e6, 1000e6);
        bytes32 id = _open(BASE, alice, bob, 100e6, 600);
        _pump();
        vm.chainId(LASNA);
        vm.expectRevert(abi.encodeWithSelector(ClearlineHubBase.NotStuck.selector, id));
        hub.writeOff(id);

        vm.prank(alice);
        vm.expectRevert();
        hub.writeOff(id);
    }

    function test_writtenOffOrder_isRecoveredIfItsEscrowSettlesAfterAll() public {
        _seed(1000e6, 1000e6);
        bytes32 id = _open(BASE, alice, bob, 100e6, 1 days);
        _relayLogs(); // hub sees the order
        _relayCallbacks(); // destination pays
        _relayLogs(); // hub sees Delivered and asks the origin to settle
        dropNextCallbacks = 1000;
        _ticks(8, 20);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Stuck));

        vm.chainId(LASNA);
        hub.writeOff(id);
        assertEq(hub.totalAssets(), 2000e6 - _amountOut(100e6));

        dropNextCallbacks = 0;
        vm.chainId(BASE);
        assertTrue(
            proxyBase.deliver(
                address(spokeBase),
                800_000,
                abi.encodeCall(IClearlineSpoke.settle, (address(hub), id, address(0)))
            )
        );
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(hub.totalAssets(), 2000e6 + 100e6 - _amountOut(100e6), "fee kept, nothing lost");
        _assertHubMatchesSpokes();
    }
}
