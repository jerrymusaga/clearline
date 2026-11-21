// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ReactiveSim} from "./utils/ReactiveSim.sol";
import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../src/ClearlineHubBase.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {OrderLib} from "../src/libraries/OrderLib.sol";

/// @notice The hub can miss events. Reactive Network delivers nothing to a contract that owes it
///         fees, and does not deliver what that contract missed once the debt is paid. These
///         tests lose events and check that every order and deposit still ends where it should.
contract ClearlineRecoveryTest is ReactiveSim {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal lp1 = makeAddr("lp1");
    address internal lp2 = makeAddr("lp2");
    address internal solver = makeAddr("solver");

    function setUp() public {
        _deploy();
    }

    function _seed(uint256 baseLiquidity, uint256 uniLiquidity) internal {
        if (baseLiquidity > 0) _deposit(BASE, lp1, baseLiquidity);
        if (uniLiquidity > 0) _deposit(UNI, lp1, uniLiquidity);
        _finalize();
    }

    // =====================================================================================
    //                          An order the hub never saw
    // =====================================================================================

    function test_orderOpenedWhileTheHubIsInDebt_isPaidOnceAnnounced() public {
        _seed(1000e6, 1000e6);
        _putHubInDebt();
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        _ticks(3, 10);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.None), "the hub never saw it");
        assertEq(usdcUni.balanceOf(bob), 0);
        assertGt(logsLost, 0);

        vm.chainId(LASNA);
        vm.prank(carol); // paying the hub's debt from its own balance is open to anyone
        hub.coverDebt();
        _ticks(3, 10);
        assertEq(
            uint8(_stage(id)),
            uint8(ClearlineHubBase.Stage.None),
            "paying the debt does not bring the event back"
        );

        vm.prank(carol); // and so is announcing the order again
        _announce(order);
        _pump();
        assertEq(usdcUni.balanceOf(bob), order.amountOut);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    function test_orderTheHubMissed_isRefundedIfAnnouncedAfterItsDeadline() public {
        _seed(1000e6, 1000e6);
        _putHubInDebt();
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 60);
        _pump();
        vm.warp(vm.getBlockTimestamp() + 2 minutes);
        _coverHubDebt();

        _announce(order);
        _pump();
        _ticks(6, 10);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(usdcBase.balanceOf(alice), 100e6, "refunded in full");
        assertEq(usdcUni.balanceOf(bob), 0, "never paid after its deadline");
        _assertSpokeSolvent(BASE);
        _assertHubMatchesSpokes();
    }

    function test_orderTheHubMissed_thenFilledByASolver_repaysTheSolverOnceAnnounced() public {
        _seed(1000e6, 1000e6);
        _putHubInDebt();
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        _fill(solver, order, solver);
        _pump();
        assertEq(usdcUni.balanceOf(bob), order.amountOut);
        assertEq(usdcBase.balanceOf(solver), 0, "nothing repays the solver while the hub is unaware");

        _coverHubDebt();
        _announce(order);
        _pump();
        assertEq(usdcBase.balanceOf(solver), 100e6, "the escrow, fee included");
        assertEq(usdcUni.balanceOf(bob), order.amountOut, "not paid a second time by the pool");
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(spokeUni.liquidity(), 1000e6, "the pool's money did not move");
        _assertHubMatchesSpokes();
    }

    function test_announce_changesNothingForAnOrderTheHubAlreadyTracks() public {
        _seed(10_000e6, 10_000e6);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 1500e6, 600);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Delayed), "over the instant budget");
        uint256 committed = hub.committed(UNI);
        uint256 live = hub.liveCount();

        _announce(order);
        _relayLogs(); // the hub is handed OrderOpened a second time
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Delayed));
        assertEq(hub.committed(UNI), committed, "not committed twice");
        assertEq(hub.liveCount(), live);

        _ticks(8, 10);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(usdcUni.balanceOf(bob), order.amountOut, "paid once");
        _assertHubMatchesSpokes();
    }

    function test_announce_needsAnOpenEscrow_andWaitsOutTheCooldown() public {
        _seed(1000e6, 1000e6);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        uint256 cooldown = spokeBase.ANNOUNCE_COOLDOWN();

        vm.chainId(BASE);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClearlineSpoke.AnnouncedRecently.selector, vm.getBlockTimestamp() + cooldown
            )
        );
        spokeBase.announce(order);

        // An order nobody opened here: its id matches no escrow.
        OrderLib.Order memory forged = OrderLib.Order({
            originChainId: order.originChainId,
            originSpoke: order.originSpoke,
            dstChainId: order.dstChainId,
            nonce: order.nonce,
            sender: order.sender,
            recipient: order.recipient,
            amount: order.amount,
            amountOut: order.amount, // no fee
            fillDeadline: order.fillDeadline
        });
        vm.expectRevert(
            abi.encodeWithSelector(
                ClearlineSpoke.InvalidResolution.selector,
                OrderLib.id(forged),
                ClearlineSpoke.EscrowStatus.None
            )
        );
        spokeBase.announce(forged);

        // Each announcement starts the cooldown again.
        _putHubInDebt();
        _announce(order);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClearlineSpoke.AnnouncedRecently.selector, vm.getBlockTimestamp() + cooldown
            )
        );
        spokeBase.announce(order);

        // Once the escrow has settled there is nothing left to announce.
        _coverHubDebt();
        _announce(order);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        vm.chainId(BASE);
        vm.warp(vm.getBlockTimestamp() + cooldown);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClearlineSpoke.InvalidResolution.selector, id, ClearlineSpoke.EscrowStatus.Settled
            )
        );
        spokeBase.announce(order);
    }

    function test_announce_worksWhileTheSpokeIsPaused() public {
        _seed(1000e6, 1000e6);
        _putHubInDebt();
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        _pump();
        vm.chainId(BASE);
        spokeBase.setPaused(true); // the operator stops new orders until the hub is funded
        _coverHubDebt();

        _announce(order);
        _pump();
        assertEq(
            uint8(_stage(id)),
            uint8(ClearlineHubBase.Stage.Settled),
            "an order already in escrow still completes"
        );
    }

    // =====================================================================================
    //                          A deposit the hub never saw
    // =====================================================================================

    function test_depositTheHubMissed_isCreditedOnceAnnounced_andOnlyOnce() public {
        _seed(1000e6, 1000e6);
        _putHubInDebt();
        _deposit(UNI, lp2, 500e6);
        _pump();
        uint256 depositId = spokeUni.depositNonce();
        assertEq(hub.sharesOf(lp2), 0, "no shares for a deposit the hub has not heard of");
        assertEq(hub.inventory(UNI), 1000e6);
        assertEq(spokeUni.liquidity(), 1500e6);

        _coverHubDebt();
        vm.prank(carol);
        _announceDeposit(UNI, depositId);
        _pump();
        _finalize();
        assertEq(hub.sharesOf(lp2), 500e6);
        assertTrue(hub.depositCredited(UNI, depositId));

        uint256 totalShares = hub.totalShares();
        _announceDeposit(UNI, depositId);
        _pump();
        assertEq(hub.totalShares(), totalShares, "not minted twice");
        assertEq(hub.sharesOf(lp2), 500e6);
        _assertHubMatchesSpokes();
    }

    function test_announceDeposit_needsARealDeposit_andWaitsOutTheCooldown() public {
        _deposit(BASE, lp1, 1000e6);
        uint256 cooldown = spokeBase.ANNOUNCE_COOLDOWN();
        vm.chainId(BASE);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.UnknownDeposit.selector, 2));
        spokeBase.announceDeposit(2);

        (, uint40 depositedAt,) = spokeBase.lpDeposits(1);
        vm.expectRevert(
            abi.encodeWithSelector(ClearlineSpoke.AnnouncedRecently.selector, depositedAt + cooldown)
        );
        spokeBase.announceDeposit(1);

        _finalize();
        uint256 shares = hub.sharesOf(lp1);
        assertEq(shares, 1000e6);
        _announceDeposit(BASE, 1); // already credited
        _pump();
        assertEq(hub.sharesOf(lp1), shares);
    }

    /// @notice The spoke used a deposit to pay a queued order before the hub had heard of the
    ///         deposit. The hub records the payout as a shortfall and the deposit pays it off, so
    ///         its books match the spoke exactly and the late depositor is neither diluted nor paid.
    function test_payoutFundedByADepositTheHubMissed_keepsTheBooksExact() public {
        _seed(1000e6, 0);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Queued), "Unichain holds nothing");

        _putHubInDebt();
        _deposit(UNI, lp2, 500e6); // this transaction also pays the queued order
        _pump();
        assertEq(usdcUni.balanceOf(bob), order.amountOut);
        assertEq(spokeUni.liquidity(), 500e6 - order.amountOut);

        _coverHubDebt();
        _ticks(8, 20); // the hub asks again, the spoke repeats Delivered, the order settles
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(hub.inventory(UNI), 0);
        assertEq(hub.inventoryShortfall(UNI), order.amountOut, "paid from liquidity the hub has not heard of");
        assertEq(
            hub.totalAssets(), 1000e6 + (100e6 - order.amountOut), "the pool earned the fee, nothing else"
        );

        _announceDeposit(UNI, spokeUni.depositNonce());
        _pump();
        _finalize();
        assertEq(hub.inventoryShortfall(UNI), 0);
        assertEq(hub.inventory(UNI), spokeUni.liquidity());
        assertApproxEqAbs(
            hub.previewRedeem(hub.sharesOf(lp2)), 500e6, 1, "the deposit bought shares at the fair price"
        );
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    // =====================================================================================
    //                    Events lost after the hub knows the order
    // =====================================================================================

    /// @notice Random orders in both directions, with spoke events lost at random once each order
    ///         has been seen. Nobody announces anything: a lost event only delays an order,
    ///         because the hub asks again and the spoke answers again.
    function testFuzz_eventsLostAfterTheOpenOnlyDelayAnOrder(
        uint64[5] memory amounts,
        uint8 directions,
        uint16 losses
    ) public {
        _seed(2000e6, 600e6);
        bytes32[5] memory ids;
        OrderLib.Order[5] memory orders;
        for (uint256 i; i < 5; ++i) {
            uint256 amount = bound(amounts[i], 1e6, 900e6);
            uint256 origin = (directions >> i) & 1 == 0 ? BASE : UNI;
            dropNextLogs = 0;
            (ids[i], orders[i]) = _openOrder(origin, alice, bob, amount, 300);
            _relayLogs(); // the hub sees the order
            dropNextLogs = (losses >> (3 * i)) & 7; // then loses up to seven of the events that follow
            _pump();
        }
        dropNextLogs = 0;
        _ticks(60, 20);

        uint256 owedToBob;
        for (uint256 i; i < 5; ++i) {
            ClearlineHubBase.Stage s = _stage(ids[i]);
            assertTrue(
                s == ClearlineHubBase.Stage.Settled || s == ClearlineHubBase.Stage.Refunded, "resolved"
            );
            if (s == ClearlineHubBase.Stage.Settled) owedToBob += orders[i].amountOut;
        }
        assertEq(usdcBase.balanceOf(bob) + usdcUni.balanceOf(bob), owedToBob, "each paid exactly once");
        assertEq(hub.liveCount(), 0);
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    /// @notice The same, but the hub is in debt for a stretch in the middle, so it misses whole
    ///         orders and a deposit too. Once it is funded and everything still in escrow has been
    ///         announced, the result is the same as if nothing had been lost.
    function testFuzz_aHubThatWasInDebtCatchesUpOnceEverythingIsAnnounced(
        uint64[5] memory amounts,
        uint8 directions,
        uint8 deafFrom,
        uint8 deafFor
    ) public {
        _seed(2000e6, 600e6);
        uint256 from = bound(deafFrom, 0, 4);
        uint256 until = from + bound(deafFor, 1, 5);
        bytes32[5] memory ids;
        OrderLib.Order[5] memory orders;
        for (uint256 i; i < 5; ++i) {
            if (i == from) {
                _putHubInDebt();
                _deposit(UNI, lp2, 300e6); // a deposit the hub misses as well
            }
            if (i == until) _coverHubDebt();
            uint256 amount = bound(amounts[i], 1e6, 900e6);
            uint256 origin = (directions >> i) & 1 == 0 ? BASE : UNI;
            (ids[i], orders[i]) = _openOrder(origin, alice, bob, amount, 300);
            _pump();
            _tick(7);
        }
        if (_hubInDebt()) _coverHubDebt();
        for (uint256 i; i < 5; ++i) {
            if (_escrowStatus(orders[i].originChainId, ids[i]) == ClearlineSpoke.EscrowStatus.Open) {
                _announce(orders[i]);
            }
        }
        _announceDeposit(UNI, spokeUni.depositNonce());
        _pump();
        _ticks(60, 20);

        uint256 owedToBob;
        for (uint256 i; i < 5; ++i) {
            ClearlineHubBase.Stage s = _stage(ids[i]);
            assertTrue(
                s == ClearlineHubBase.Stage.Settled || s == ClearlineHubBase.Stage.Refunded, "resolved"
            );
            if (s == ClearlineHubBase.Stage.Settled) owedToBob += orders[i].amountOut;
        }
        assertEq(usdcBase.balanceOf(bob) + usdcUni.balanceOf(bob), owedToBob, "each paid exactly once");
        assertGt(hub.sharesOf(lp2), 0, "the missed deposit got its shares");
        assertEq(hub.liveCount(), 0);
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }
}
