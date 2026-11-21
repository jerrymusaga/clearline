// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ReactiveSim} from "./utils/ReactiveSim.sol";
import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../src/ClearlineHubBase.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {OrderLib} from "../src/libraries/OrderLib.sol";

/// @notice Orders the pool does not pay at once are open to any solver, who is repaid the
///         escrow on the origin by the hub.
contract ClearlineSolverTest is ReactiveSim {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal lp1 = makeAddr("lp1");
    address internal solver = makeAddr("solver");
    address internal treasury = makeAddr("solver treasury");

    function setUp() public {
        _deploy();
    }

    function _seed(uint256 baseLiquidity, uint256 uniLiquidity) internal {
        if (baseLiquidity > 0) _deposit(BASE, lp1, baseLiquidity);
        if (uniLiquidity > 0) _deposit(UNI, lp1, uniLiquidity);
        _finalize();
    }

    function test_solverFillsAnOrderHeldForFinality_andIsRepaidTwoHopsLater() public {
        _seed(10_000e6, 10_000e6);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 1500e6, 600);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Delayed), "over the instant budget");

        _fill(solver, order, treasury);
        uint256 filledAt = vm.getBlockTimestamp();
        assertEq(usdcUni.balanceOf(bob), order.amountOut, "recipient paid without waiting for finality");

        _relayLogs(); // destination block -> Lasna: the hub sees the fill
        _relayCallbacks(); // Lasna -> origin block: the escrow is released
        assertEq(usdcBase.balanceOf(treasury), 1500e6, "repaid the escrow, fee included");
        assertEq(vm.getBlockTimestamp() - filledAt, 2 * hopDelay);

        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(spokeUni.liquidity(), 10_000e6, "the pool's money did not move");
        assertEq(spokeBase.liquidity(), 10_000e6);
        assertEq(hub.committed(UNI), 0);
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    function test_solverCanFillAHeldOrderWhoseConfirmationIsStuck() public {
        _seed(10_000e6, 10_000e6);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 1500e6, 3600);
        _pump();
        dropNextCallbacks = MAX_ATTEMPTS; // every confirm request is lost
        _tick(FINALITY_DELAY);
        for (uint256 i; i < MAX_ATTEMPTS; ++i) {
            _tick(RETRY_AFTER);
        }
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Stuck));

        _fill(solver, order, treasury);
        _pump();
        assertEq(usdcBase.balanceOf(treasury), 1500e6, "the solver is repaid");
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
    }

    function test_solverFillsAnOrderThePoolCannotCover() public {
        _seed(1000e6, 50e6);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Queued));

        _fill(solver, order, solver);
        assertEq(usdcUni.balanceOf(bob), order.amountOut);
        assertEq(spokeUni.queuedTotal(), 0);
        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(usdcBase.balanceOf(solver), 100e6);

        _deposit(UNI, lp1, 500e6); // liquidity returns; the stale queue entry must not pay again
        _finalize();
        assertEq(usdcUni.balanceOf(bob), order.amountOut, "paid exactly once");
        assertEq(spokeUni.queueLength(), 0);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    function test_solverFillsBeforeTheHubHasEvenDelivered() public {
        _seed(1000e6, 1000e6);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        _fill(solver, order, solver); // lands before the hub's own payout
        _pump();

        assertEq(usdcUni.balanceOf(bob), order.amountOut, "the pool did not pay on top");
        assertEq(usdcBase.balanceOf(solver), 100e6);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        assertEq(spokeUni.liquidity(), 1000e6);
        _assertHubMatchesSpokes();
    }

    function test_poolPaidFirst_fillReverts() public {
        _seed(1000e6, 1000e6);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        _pump();

        vm.chainId(UNI);
        usdcUni.mint(solver, order.amountOut);
        vm.startPrank(solver);
        usdcUni.approve(address(spokeUni), order.amountOut);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.AlreadyResolved.selector, id));
        spokeUni.fill(order, solver);
        vm.stopPrank();
    }

    function test_fillAfterTheDeadline_reverts_soAnOrderIsNeverPaidAndRefunded() public {
        _seed(1000e6, 50e6);
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 60);
        _pump();
        vm.warp(vm.getBlockTimestamp() + 61);

        vm.chainId(UNI);
        usdcUni.mint(solver, order.amountOut);
        vm.startPrank(solver);
        usdcUni.approve(address(spokeUni), order.amountOut);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.DeadlinePassed.selector, id));
        spokeUni.fill(order, solver);
        vm.stopPrank();

        _ticks(6, 10);
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Refunded));
        assertEq(usdcBase.balanceOf(alice), 100e6);

        vm.chainId(UNI);
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.AlreadyResolved.selector, id));
        spokeUni.fill(order, solver);
    }

    function test_solverNotThePool_carriesAReorgedDeposit() public {
        _seed(10_000e6, 10_000e6);
        OrderLib.Order memory order = OrderLib.Order({
            originChainId: BASE,
            originSpoke: address(spokeBase),
            dstChainId: UNI,
            nonce: 777,
            sender: alice,
            recipient: bob,
            amount: 1500e6,
            amountOut: _amountOut(1500e6),
            fillDeadline: uint64(vm.getBlockTimestamp()) + 600
        });
        bytes32 id = _reportOrder(order); // the hub was shown a deposit that is not on the origin
        _fill(solver, order, solver);
        _pump();

        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.WrittenOff));
        assertEq(hub.totalAssets(), 20_000e6, "LPs lost nothing");
        assertEq(usdcBase.balanceOf(solver), 0, "the solver did");
        assertTrue(hub.instantHalted(BASE), "and the hub still learned the chain reorganized");
        _assertHubMatchesSpokes();
    }

    function test_repaymentToAnAddressThatCannotReceive_isClaimable() public {
        _seed(10_000e6, 10_000e6);
        (, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 1500e6, 600);
        _pump();
        usdcBase.setBlocked(treasury, true);
        _fill(solver, order, treasury);
        _pump();
        assertEq(spokeBase.unclaimed(treasury), 1500e6);
        _assertSpokeSolvent(BASE);

        vm.chainId(BASE);
        usdcBase.setBlocked(treasury, false);
        vm.prank(treasury);
        spokeBase.claim(treasury);
        assertEq(usdcBase.balanceOf(treasury), 1500e6);
    }

    function test_fillingAnOrderThatWasNeverOpened_costsThePoolNothing() public {
        _seed(1000e6, 1000e6);
        OrderLib.Order memory fake = OrderLib.Order({
            originChainId: BASE,
            originSpoke: address(spokeBase),
            dstChainId: UNI,
            nonce: 4242,
            sender: alice,
            recipient: bob,
            amount: 100e6,
            amountOut: _amountOut(100e6),
            fillDeadline: uint64(vm.getBlockTimestamp()) + 600
        });
        _fill(solver, fake, solver);
        _pump();
        assertEq(uint8(_stage(OrderLib.id(fake))), uint8(ClearlineHubBase.Stage.None));
        assertEq(hub.totalAssets(), 2000e6);
        assertEq(hub.liveCount(), 0);
        assertEq(usdcBase.balanceOf(solver), 0, "nothing to repay from");
        _assertHubMatchesSpokes();
    }

    function test_fill_rejectsAnotherChainsOrder_andAZeroRepayAddress() public {
        _seed(1000e6, 1000e6);
        (, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);

        vm.chainId(BASE); // the origin, not the destination
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.WrongChain.selector, BASE, UNI));
        spokeBase.fill(order, solver);

        vm.chainId(UNI);
        vm.expectRevert(ClearlineSpoke.ZeroAddress.selector);
        spokeUni.fill(order, address(0));
    }

    /// @notice Random orders, some filled by a solver at a random moment, with dropped callbacks.
    function testFuzz_solverAndPoolNeverBothPay(uint64[4] memory amounts, uint8 fills, uint8 drops) public {
        _seed(3000e6, 3000e6);
        bytes32[4] memory ids;
        OrderLib.Order[4] memory orders;
        uint256 expectedRecipient;
        for (uint256 i; i < 4; ++i) {
            uint256 amount = bound(amounts[i], 1e6, 2500e6);
            (ids[i], orders[i]) = _openOrder(i % 2 == 0 ? BASE : UNI, alice, bob, amount, 600);
            if ((fills >> i) & 1 == 1) _fill(solver, orders[i], solver);
            if ((drops >> i) & 1 == 1) dropNextCallbacks = 1;
            _pump();
            if ((fills >> (i + 4)) & 1 == 1) {
                ClearlineSpoke.PayoutStatus st = _payout(orders[i].dstChainId, ids[i]);
                if (st == ClearlineSpoke.PayoutStatus.None || st == ClearlineSpoke.PayoutStatus.Queued) {
                    _fill(solver, orders[i], solver);
                    _pump();
                }
            }
        }
        dropNextCallbacks = 0;
        _ticks(40, 20);

        for (uint256 i; i < 4; ++i) {
            ClearlineHubBase.Stage s = _stage(ids[i]);
            assertTrue(
                s == ClearlineHubBase.Stage.Settled || s == ClearlineHubBase.Stage.Refunded, "resolved"
            );
            if (s == ClearlineHubBase.Stage.Settled) expectedRecipient += orders[i].amountOut;
        }
        assertEq(usdcBase.balanceOf(bob) + usdcUni.balanceOf(bob), expectedRecipient, "each paid once");
        assertEq(hub.liveCount(), 0);
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }
}
