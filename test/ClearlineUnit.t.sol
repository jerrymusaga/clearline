// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReactiveSim} from "./utils/ReactiveSim.sol";
import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../src/ClearlineHubBase.sol";
import {ClearlineHubModule} from "../src/ClearlineHubModule.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";

/// @notice Input validation, admin controls and access checks on each contract.
contract ClearlineUnitTest is ReactiveSim {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal mallory = makeAddr("mallory");

    function setUp() public {
        _deploy();
        vm.chainId(BASE);
        usdcBase.mint(alice, 1_000_000e6);
        vm.prank(alice);
        usdcBase.approve(address(spokeBase), type(uint256).max);
    }

    // ----------------------------------------------------------------------- open()

    function test_open_rejectsUnsupportedRoute() public {
        vm.chainId(BASE);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.UnsupportedRoute.selector, 10));
        spokeBase.open(10, bob, 100e6, uint64(vm.getBlockTimestamp() + 300));
    }

    function test_open_rejectsOwnChain() public {
        vm.chainId(BASE);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.UnsupportedRoute.selector, BASE));
        spokeBase.open(BASE, bob, 100e6, uint64(vm.getBlockTimestamp() + 300));
    }

    function test_open_rejectsZeroRecipient() public {
        vm.chainId(BASE);
        vm.prank(alice);
        vm.expectRevert(ClearlineSpoke.ZeroAddress.selector);
        spokeBase.open(UNI, address(0), 100e6, uint64(vm.getBlockTimestamp() + 300));
    }

    function test_open_rejectsDeadlineOutsideWindow() public {
        vm.chainId(BASE);
        uint64 tooSoon = uint64(vm.getBlockTimestamp() + 29);
        uint64 tooFar = uint64(vm.getBlockTimestamp() + 1 days + 1);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.BadDeadline.selector, tooSoon));
        spokeBase.open(UNI, bob, 100e6, tooSoon);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.BadDeadline.selector, tooFar));
        spokeBase.open(UNI, bob, 100e6, tooFar);
        vm.stopPrank();
    }

    function test_open_rejectsDustAndBelowMinimum() public {
        vm.chainId(BASE);
        spokeBase.setMinAmount(10e6);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.AmountTooSmall.selector, 9e6, 10e6));
        spokeBase.open(UNI, bob, 9e6, uint64(vm.getBlockTimestamp() + 300));
    }

    function test_open_whenPaused_reverts_butInFlightOrdersFinish() public {
        _deposit(UNI, bob, 1000e6);
        vm.chainId(BASE);
        vm.prank(alice);
        bytes32 id = spokeBase.open(UNI, bob, 100e6, uint64(vm.getBlockTimestamp() + 300));

        vm.chainId(BASE);
        spokeBase.setPaused(true);
        vm.prank(alice);
        vm.expectRevert(ClearlineSpoke.Paused.selector);
        spokeBase.open(UNI, bob, 100e6, uint64(vm.getBlockTimestamp() + 300));

        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled), "pausing never strands an order");
    }

    function test_open_recordsEscrowAndFee() public {
        vm.chainId(BASE);
        vm.prank(alice);
        bytes32 id = spokeBase.open(UNI, bob, 10_000e6, uint64(vm.getBlockTimestamp() + 300));
        (address sender,,, ClearlineSpoke.EscrowStatus status, uint256 amount) = spokeBase.escrows(id);
        assertEq(sender, alice);
        assertEq(uint8(status), uint8(ClearlineSpoke.EscrowStatus.Open));
        assertEq(amount, 10_000e6);
        assertEq(spokeBase.escrowed(), 10_000e6);
        _pump();
        assertEq(hub.trackOf(id).order.amountOut, 10_000e6 - 5e6, "5 bps fee");
    }

    // ----------------------------------------------------------------------- admin

    function test_admin_onlyOwner() public {
        vm.chainId(BASE);
        vm.startPrank(mallory);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, mallory));
        spokeBase.setRoute(UNI, false);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, mallory));
        spokeBase.setFeeBps(1);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, mallory));
        spokeBase.setPaused(true);
        vm.stopPrank();

        vm.chainId(LASNA);
        vm.startPrank(mallory);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, mallory));
        hub.registerSpoke(10, mallory);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, mallory));
        hub.setBudget(UNI, 1, 1);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, mallory));
        hub.kick(bytes32(0));
        vm.stopPrank();
    }

    function test_feeIsCapped() public {
        vm.chainId(BASE);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.FeeTooHigh.selector, 101));
        spokeBase.setFeeBps(101);
    }

    function test_fillWindowsValidated() public {
        vm.chainId(BASE);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.BadWindows.selector, 100, 50));
        spokeBase.setFillWindows(100, 50);
    }

    function test_hub_registerSpokeOnce() public {
        vm.chainId(LASNA);
        vm.expectRevert(abi.encodeWithSelector(ClearlineHubBase.AlreadyRegistered.selector, BASE));
        hub.registerSpoke(BASE, mallory);
        assertEq(hub.chainCount(), 2);
        assertEq(sys.subscriptionCount(address(hub)), 2, "one wildcard subscription per spoke");
    }

    function test_hub_timingValidated() public {
        vm.chainId(LASNA);
        vm.expectRevert(ClearlineHubBase.BadTiming.selector);
        hub.setTiming(60, 0, 5);
        vm.expectRevert(ClearlineHubBase.BadTiming.selector);
        hub.setTiming(60, 20, 0);
    }

    function test_hub_cronTopicLockedWhileActive() public {
        _deposit(UNI, bob, 1000e6);
        vm.chainId(BASE);
        vm.prank(alice);
        spokeBase.open(UNI, bob, 100e6, uint64(vm.getBlockTimestamp() + 300));
        _pump();
        assertTrue(hub.cronActive());
        vm.chainId(LASNA);
        uint256 cron1 = hub.CRON1_TOPIC();
        vm.expectRevert(ClearlineHubBase.CronActive.selector);
        hub.setCronTopic(cron1);
    }

    function test_hub_withdrawReact_ownerOnly() public {
        vm.chainId(LASNA);
        address payable owner = payable(makeAddr("new owner"));
        hub.transferOwnership(owner);
        uint256 before = address(hub).balance;
        vm.prank(owner);
        hub.withdrawReact(1 ether);
        assertEq(owner.balance, 1 ether);
        assertEq(address(hub).balance, before - 1 ether);

        vm.expectRevert();
        hub.withdrawReact(1 ether); // this test contract is no longer the owner
    }

    function test_moduleActsOnTheHubOnlyThroughTheHub() public {
        vm.chainId(LASNA);
        ClearlineHubModule module = ClearlineHubModule(payable(hub.module()));
        module.setBudget(BASE, 1, 1); // called directly it changes its own, unused storage
        (uint128 capacity,,,) = hub.budgets(BASE);
        assertEq(capacity, BUDGET_CAP, "the hub's budget is untouched");

        hub.setBudget(BASE, 7e6, 1e6); // through the hub, on the hub's storage
        (capacity,,,) = hub.budgets(BASE);
        assertEq(capacity, 7e6);

        (bool ok,) = address(hub).call(abi.encodeWithSignature("noSuchFunction()"));
        assertFalse(ok, "a function neither contract has reverts");
    }

    function test_hub_kickRejectsHealthyKeys() public {
        vm.chainId(LASNA);
        vm.expectRevert(abi.encodeWithSelector(ClearlineHubBase.NotStuck.selector, bytes32(uint256(7))));
        hub.kick(bytes32(uint256(7)));
    }

    function test_hub_budgetRefillsLinearlyAndCaps() public {
        vm.chainId(LASNA);
        hub.setBudget(UNI, 1000e6, 10e6);
        assertEq(hub.budgetLevel(UNI), 1000e6);
        _deposit(UNI, bob, 5000e6);
        vm.chainId(BASE);
        vm.prank(alice);
        spokeBase.open(UNI, bob, 800e6, uint64(vm.getBlockTimestamp() + 300));
        _relayLogs(); // the hub consumes budget when it sees the order
        uint256 after_ = hub.budgetLevel(UNI);
        assertEq(after_, 1000e6 - (800e6 - 0.4e6));
        vm.warp(vm.getBlockTimestamp() + 5);
        assertEq(hub.budgetLevel(UNI), after_ + 50e6);
        vm.warp(vm.getBlockTimestamp() + 1000);
        assertEq(hub.budgetLevel(UNI), 1000e6, "capped");
    }

    // ----------------------------------------------------------------------- claim

    function test_claim_requiresBalance() public {
        vm.chainId(BASE);
        vm.prank(alice);
        vm.expectRevert(ClearlineSpoke.ZeroAmount.selector);
        spokeBase.claim(alice);
    }

    function test_drainIsBoundedInline_andPermissionless() public {
        _deposit(BASE, bob, 10_000e6);
        _pump();
        bytes32[7] memory ids;
        for (uint256 i; i < 7; ++i) {
            vm.chainId(BASE);
            vm.prank(alice);
            ids[i] = spokeBase.open(UNI, bob, 100e6, uint64(vm.getBlockTimestamp() + 600));
            _pump();
            assertEq(uint8(_payout(UNI, ids[i])), uint8(ClearlineSpoke.PayoutStatus.Queued));
        }

        // A deposit pays at most MAX_INLINE_DRAIN queued payouts in its own transaction...
        _deposit(UNI, bob, 1000e6);
        for (uint256 i; i < 5; ++i) {
            assertEq(uint8(_payout(UNI, ids[i])), uint8(ClearlineSpoke.PayoutStatus.Paid));
        }
        assertEq(uint8(_payout(UNI, ids[5])), uint8(ClearlineSpoke.PayoutStatus.Queued));

        // ...and anyone can push the rest.
        vm.chainId(UNI);
        vm.prank(mallory);
        spokeUni.drainQueue(10);
        assertEq(uint8(_payout(UNI, ids[5])), uint8(ClearlineSpoke.PayoutStatus.Paid));
        assertEq(uint8(_payout(UNI, ids[6])), uint8(ClearlineSpoke.PayoutStatus.Paid));
        _pump();
        _finalize();
        _assertHubMatchesSpokes();
    }
}
