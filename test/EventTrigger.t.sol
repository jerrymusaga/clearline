// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {console} from "forge-std/Test.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {EventTrigger} from "../src/conditions/EventTrigger.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {IClearlineSpoke} from "../src/interfaces/IClearlineSpoke.sol";
import {OrderLib} from "../src/libraries/OrderLib.sol";
import {MockMarket, MockAnswerFeed} from "./mocks/MockEmitters.sol";
import {ReactiveSim} from "./utils/ReactiveSim.sol";

contract EventTriggerHarness is EventTrigger {
    constructor(address hub_, uint256 cronTopic_) payable EventTrigger(hub_, cronTopic_) {}

    function compare(uint8 op, uint256 v, uint256 x) external pure returns (bool) {
        return _test(op, v, x);
    }
}

/// @notice Standing orders on Unichain paid to Base, or refunded, when an event on Base says so.
contract EventTriggerTest is ReactiveSim {
    uint256 internal constant CRON1 = 0xf02d6ea5c22a71cffe930a4523fcb4f129be6c804db50e4202fb4e0b07ccb514;
    uint256 internal constant YES = 1;
    uint256 internal constant NO = 2;
    uint256 internal constant MARKET_ID = 7;

    EventTrigger internal trigger;
    MockMarket internal market;
    MockAnswerFeed internal feed;
    address internal owner = makeAddr("owner");
    address internal bob = makeAddr("bob");
    address internal lp = makeAddr("lp");
    uint256 internal any;

    function setUp() public {
        _deploy();
        _deposit(BASE, lp, 10_000e6);
        _deposit(UNI, lp, 10_000e6);
        _finalize();
        vm.chainId(LASNA);
        trigger = new EventTriggerHarness{value: 1 ether}(address(hub), CRON1);
        otherReactors.push(address(trigger));
        any = trigger.ANY();
        vm.chainId(BASE);
        market = new MockMarket();
        feed = new MockAnswerFeed();
        chainOfEmitter[address(market)] = BASE;
        chainOfEmitter[address(feed)] = BASE;
    }

    // =====================================================================================
    //                                        Helpers
    // =====================================================================================

    /// @dev Pays bob if market MARKET_ID resolves YES, refunds the owner if it resolves otherwise.
    function _marketRule() internal view returns (EventTrigger.Rule memory) {
        return EventTrigger.Rule({
            chainId: BASE,
            emitter: address(market),
            topic0: uint256(MockMarket.Resolved.selector),
            topic1: MARKET_ID,
            field: 4, // data word 0: the outcome
            op: trigger.EQ(),
            value: YES,
            refundOtherwise: true,
            fromBlock: uint48(block.number)
        });
    }

    function _open(uint256 amount, bytes memory conditionData, uint64 lockedUntil)
        internal
        returns (bytes32 id)
    {
        vm.chainId(UNI);
        usdcUni.mint(owner, amount);
        vm.startPrank(owner);
        usdcUni.approve(address(spokeUni), amount);
        id = spokeUni.openStanding(BASE, bob, amount, address(trigger), conditionData, "", lockedUntil);
        vm.stopPrank();
        _pump();
    }

    function _bet(uint256 amount) internal returns (bytes32 id) {
        id = _open(amount, abi.encode(_marketRule()), uint64(block.timestamp + 1 days));
    }

    function _resolve(uint256 marketId, uint256 outcome) internal {
        vm.chainId(BASE);
        market.resolve(marketId, outcome);
        _pump();
    }

    function _paid(uint256 amount) internal view returns (uint256) {
        return amount - (amount * uint256(spokeUni.feeFor(BASE))) / 10_000;
    }

    function _status(bytes32 id) internal view returns (EventTrigger.Status s) {
        (,,,,, s,,,,) = trigger.plans(id);
    }

    function _settled() internal view {
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    // =====================================================================================
    //                                    Pay or refund
    // =====================================================================================

    function test_paysTheRecipientWhenTheEventPassesTheTest() public {
        bytes32 id = _bet(100e6);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Listening));
        _finalize();
        _resolve(MARKET_ID, YES);
        assertEq(usdcBase.balanceOf(bob), _paid(100e6), "paid on Base in the reaction to the event");
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Done));
        _settled();
    }

    function test_refundsTheOwnerWhenTheEventFailsTheTest() public {
        bytes32 id = _bet(100e6);
        _finalize();
        _resolve(MARKET_ID, NO);
        assertEq(usdcBase.balanceOf(bob), 0);
        assertEq(usdcUni.balanceOf(owner), 100e6, "the whole amount back, no fee");
        (,,,, uint128 held,) = spokeUni.standingEscrows(id);
        assertEq(held, 0);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Done));
        _settled();
    }

    function test_theLockKeepsTheOwnerFromPullingOutBeforeTheResult() public {
        uint64 lock = uint64(block.timestamp + 1 days);
        bytes32 id = _open(100e6, abi.encode(_marketRule()), lock);
        _finalize();
        vm.chainId(UNI);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(ClearlineSpoke.Locked.selector, lock));
        spokeUni.cancelStanding(id);
        _resolve(MARKET_ID, YES);
        assertEq(usdcBase.balanceOf(bob), _paid(100e6));
    }

    function test_withNothingByTheLockTheOwnerTakesItBack() public {
        bytes32 id = _bet(100e6);
        _finalize();
        vm.warp(block.timestamp + 1 days);
        vm.chainId(UNI);
        vm.prank(owner);
        spokeUni.cancelStanding(id);
        _pump();
        assertEq(usdcUni.balanceOf(owner), 100e6);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Done));
        (uint32 waiting, bool subscribed) = trigger.filters(_filter());
        assertEq(waiting, 0);
        assertTrue(subscribed, "dropped when its event next arrives");
        _resolve(MARKET_ID, YES);
        (, subscribed) = trigger.filters(_filter());
        assertFalse(subscribed);
        assertEq(sys.subscriptionCount(address(trigger)), 0);
        assertEq(usdcBase.balanceOf(bob), 0);
    }

    function test_aResultBeforeTheEscrowIsConfirmedIsActedOnOnceItIs() public {
        bytes32 id = _bet(100e6);
        _resolve(MARKET_ID, YES);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Pay));
        assertEq(usdcBase.balanceOf(bob), 0, "nothing before the origin confirms the escrow");
        _finalize();
        _tickAll(1, CRON1);
        assertEq(usdcBase.balanceOf(bob), _paid(100e6));
        assertFalse(trigger.cronActive(), "cron only while something waits to be sent");
        assertEq(sys.subscriptionCount(address(trigger)), 0);
    }

    // =====================================================================================
    //                                  Which events count
    // =====================================================================================

    function test_otherMarketsAreIgnored() public {
        bytes32 id = _bet(100e6);
        _finalize();
        _resolve(MARKET_ID + 1, YES);
        _resolve(MARKET_ID + 1, NO);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Listening));
        assertEq(usdcBase.balanceOf(bob) + usdcUni.balanceOf(owner), 0);
    }

    function test_theSameEventFromAnotherContractIsIgnored() public {
        bytes32 id = _bet(100e6);
        _finalize();
        vm.chainId(BASE);
        MockMarket fake = new MockMarket();
        chainOfEmitter[address(fake)] = BASE;
        fake.resolve(MARKET_ID, NO);
        _pump();
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Listening));
        assertEq(usdcUni.balanceOf(owner), 0);
    }

    function test_eventsFromBeforeFromBlockAreIgnored() public {
        EventTrigger.Rule memory r = _marketRule();
        r.fromBlock = uint48(block.number + 10);
        bytes32 id = _open(100e6, abi.encode(r), uint64(block.timestamp + 1 days));
        _finalize();
        _resolve(MARKET_ID, NO);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Listening));
        vm.roll(block.number + 10);
        _resolve(MARKET_ID, YES);
        assertEq(usdcBase.balanceOf(bob), _paid(100e6));
    }

    function test_aPriceBelowTheLinePaysAndPricesAboveAreIgnored() public {
        EventTrigger.Rule memory r = EventTrigger.Rule({
            chainId: BASE,
            emitter: address(feed),
            topic0: uint256(MockAnswerFeed.AnswerUpdated.selector),
            topic1: any,
            field: 1, // the answer, an indexed int256
            op: trigger.SLT(),
            value: 2_000e8,
            refundOtherwise: false,
            fromBlock: 0
        });
        bytes32 id = _open(100e6, abi.encode(r), 0);
        _finalize();
        vm.chainId(BASE);
        feed.push(2_500e8);
        feed.push(2_000e8);
        _pump();
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Listening));
        vm.chainId(BASE);
        feed.push(1_999e8);
        _pump();
        assertEq(usdcBase.balanceOf(bob), _paid(100e6));
    }

    function test_aNegativeAnswerComparesAsSigned() public {
        EventTrigger.Rule memory r = EventTrigger.Rule({
            chainId: BASE,
            emitter: address(feed),
            topic0: uint256(MockAnswerFeed.AnswerUpdated.selector),
            topic1: any,
            field: 1,
            op: trigger.SLT(),
            value: 0,
            refundOtherwise: false,
            fromBlock: 0
        });
        _open(100e6, abi.encode(r), 0);
        _finalize();
        vm.chainId(BASE);
        feed.push(-1);
        _pump();
        assertEq(usdcBase.balanceOf(bob), _paid(100e6));
    }

    function test_aTooShortEventIsIgnoredNotRefunded() public {
        EventTrigger.Rule memory r = _marketRule();
        r.field = 5; // data word 1: Resolved has only one
        bytes32 id = _open(100e6, abi.encode(r), uint64(block.timestamp + 1 days));
        _finalize();
        _resolve(MARKET_ID, YES);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Listening));
        assertEq(usdcUni.balanceOf(owner), 0);
    }

    // =====================================================================================
    //                                   Bad or too many
    // =====================================================================================

    function test_aMalformedRuleIsRefundedOnceConfirmedEvenIfLocked() public {
        bytes32 id = _open(100e6, abi.encode(uint256(1)), uint64(block.timestamp + 1 days));
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Refund));
        _finalize();
        _tickAll(1, CRON1);
        assertEq(usdcUni.balanceOf(owner), 100e6);
        _settled();
    }

    function test_parseRefusesWhatItCannotListenFor() public view {
        EventTrigger.Rule memory r = _marketRule();
        (bool ok,) = trigger.parse(abi.encode(r));
        assertTrue(ok);
        bytes memory good = abi.encode(r);

        assertFalse(_parses(good, 0, 0), "chain 0");
        assertFalse(_parses(good, 1, 0), "emitter 0");
        assertFalse(_parses(good, 1, 1 << 160), "emitter past 160 bits");
        assertFalse(_parses(good, 2, 0), "no event");
        assertFalse(_parses(good, 2, any), "any event");
        assertFalse(_parses(good, 4, 0), "field 0");
        assertFalse(_parses(good, 4, 256), "field past 8 bits");
        assertFalse(_parses(good, 5, 6), "no such op");
        assertFalse(_parses(good, 7, 2), "refundOtherwise not a bool");
        assertFalse(_parses(good, 8, 1 << 48), "fromBlock past 48 bits");
        (ok,) = trigger.parse(bytes.concat(good, bytes32(0)));
        assertFalse(ok, "longer than a rule");
        EventTrigger.Rule memory ownCron = r;
        ownCron.chainId = LASNA;
        ownCron.emitter = CRON_SOURCE;
        ownCron.topic0 = CRON1;
        (ok,) = trigger.parse(abi.encode(ownCron));
        assertFalse(ok, "the trigger's own cron");
        ownCron.topic0 = uint256(keccak256("Cron1000(uint256)"));
        (ok,) = trigger.parse(abi.encode(ownCron));
        assertTrue(ok, "another cron is an event like any other");
    }

    function _parses(bytes memory data, uint256 word, uint256 v) internal view returns (bool ok) {
        bytes memory d = bytes.concat(data);
        assembly {
            mstore(add(add(d, 32), mul(word, 32)), v)
        }
        (ok,) = trigger.parse(d);
    }

    function test_eightWaitOnOneEventAndTheNinthIsRefunded() public {
        bytes32[8] memory ids;
        for (uint256 i; i < 8; ++i) {
            ids[i] = _bet(100e6);
        }
        bytes32 ninth = _bet(100e6);
        assertEq(uint8(_status(ninth)), uint8(EventTrigger.Status.Refund), "the filter is full");
        _finalize();
        _tickAll(1, CRON1);
        assertEq(usdcUni.balanceOf(owner), 100e6, "the ninth refunded");

        maxReactGas = 0;
        _resolve(MARKET_ID, YES);
        console.log("gas for the reaction deciding eight orders:", maxReactGas);
        assertLt(maxReactGas, REACT_GAS_CAP);
        for (uint256 i; i < 8 && trigger.dueCount() > 0; ++i) {
            _tickAll(1, CRON1);
        }
        assertEq(usdcBase.balanceOf(bob), 8 * _paid(100e6), "all eight paid");
        for (uint256 i; i < 8; ++i) {
            assertEq(uint8(_status(ids[i])), uint8(EventTrigger.Status.Done));
        }
        assertEq(sys.subscriptionCount(address(trigger)), 0, "nothing left to listen to");
        _settled();
    }

    /// @dev One payment's arrival releases the next: Clearline's own Delivered event is the trigger.
    ///      Unichain -> Base when the market resolves YES, then Base -> Unichain when Base pays bob.
    function test_onePaymentArrivingReleasesTheNext() public {
        bytes32 first = _bet(100e6); // pays bob on Base if market 7 resolves YES

        address carol = makeAddr("carol");
        EventTrigger.Rule memory whenBobIsPaid = EventTrigger.Rule({
            chainId: BASE,
            emitter: address(spokeBase),
            topic0: uint256(IClearlineSpoke.Delivered.selector),
            topic1: any,
            field: 2, // the recipient
            op: trigger.EQ(),
            value: uint256(uint160(bob)),
            refundOtherwise: false,
            fromBlock: 0
        });
        vm.chainId(BASE);
        usdcBase.mint(owner, 50e6);
        vm.startPrank(owner);
        usdcBase.approve(address(spokeBase), 50e6);
        bytes32 second = spokeBase.openStanding(
            UNI,
            carol,
            50e6,
            address(trigger),
            abi.encode(whenBobIsPaid),
            "",
            uint64(block.timestamp + 1 days)
        );
        vm.stopPrank();
        _pump();
        _finalize();

        _resolve(MARKET_ID, YES);
        assertEq(usdcBase.balanceOf(bob), _paid(100e6), "the first payment, on Base");
        assertEq(
            usdcUni.balanceOf(carol),
            50e6 - (50e6 * uint256(spokeBase.feeFor(UNI))) / 10_000,
            "the second, on Unichain"
        );
        assertEq(uint8(_status(first)), uint8(EventTrigger.Status.Done));
        assertEq(uint8(_status(second)), uint8(EventTrigger.Status.Done));
        assertEq(sys.subscriptionCount(address(trigger)), 0, "both filters dropped");
        _settled();
    }

    /// @dev The most one event can decide: a full filter on its topic1 and a full filter on ANY.
    function test_oneEventDecidingTwoFullFiltersFitsOneReaction() public {
        EventTrigger.Rule memory anyMarket = _marketRule();
        anyMarket.topic1 = any;
        for (uint256 i; i < 8; ++i) {
            _bet(100e6);
            _open(100e6, abi.encode(anyMarket), uint64(block.timestamp + 1 days));
        }
        _finalize();
        maxReactGas = 0;
        _resolve(MARKET_ID, YES);
        console.log("gas for the reaction deciding sixteen orders:", maxReactGas);
        assertLt(maxReactGas, REACT_GAS_CAP);
        for (uint256 i; i < 20 && trigger.dueCount() > 0; ++i) {
            _tickAll(1, CRON1);
        }
        assertEq(usdcBase.balanceOf(bob), 16 * _paid(100e6), "all sixteen paid");
        assertEq(sys.subscriptionCount(address(trigger)), 0);
        _settled();
    }

    function test_aSlotFreedByAResultTakesTheNextOrder() public {
        for (uint256 i; i < 8; ++i) {
            _bet(100e6);
        }
        _finalize();
        _resolve(MARKET_ID, NO);
        for (uint256 i; i < 8 && trigger.dueCount() > 0; ++i) {
            _tickAll(1, CRON1);
        }
        bytes32 next = _bet(100e6);
        assertEq(uint8(_status(next)), uint8(EventTrigger.Status.Listening));
        assertEq(sys.subscriptionCount(address(trigger)), 1, "subscribed again");
    }

    // =====================================================================================
    //                                   When paying fails
    // =====================================================================================

    function test_aPayoutBaseCouldNotMakeIsSentAgain() public {
        bytes32 id = _bet(100e6);
        _finalize();
        vm.chainId(BASE);
        uint256 shares = (hub.sharesOf(lp) * 4_999) / 10_000;
        vm.prank(lp);
        spokeBase.requestWithdrawal(shares, 10_000);
        _pump();
        assertLt(spokeBase.liquidity(), 100e6);

        _resolve(MARKET_ID, YES);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Released));
        assertEq(usdcBase.balanceOf(bob), 0, "queued on Base");
        _ticks(8, hub.RELEASE_WINDOW() / 4); // Base expires the part; it returns to the order
        _ticks(3, 30);
        _deposit(BASE, lp, 1_000e6);
        _finalize();
        for (uint256 i; i < 4 && usdcBase.balanceOf(bob) == 0; ++i) {
            _tickAll(1, CRON1);
        }
        assertEq(usdcBase.balanceOf(bob), _paid(100e6), "sent again and paid");
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Done));
        _settled();
    }

    function test_theOwnerCancellingAfterTheLockStopsAPendingPayout() public {
        bytes32 id = _bet(100e6);
        _resolve(MARKET_ID, YES); // decided before the escrow is confirmed
        vm.warp(block.timestamp + 1 days);
        vm.chainId(UNI);
        vm.prank(owner);
        spokeUni.cancelStanding(id);
        _pump();
        _finalize();
        _tickAll(1, CRON1);
        assertEq(usdcBase.balanceOf(bob), 0);
        assertEq(usdcUni.balanceOf(owner), 100e6);
        assertEq(uint8(_status(id)), uint8(EventTrigger.Status.Done));
    }

    // =====================================================================================
    //                                         Access
    // =====================================================================================

    function test_onlyTheHubNotifiesIt() public {
        vm.chainId(LASNA);
        OrderLib.Standing memory s;
        vm.expectRevert(EventTrigger.NotHub.selector);
        trigger.onArmed(bytes32(uint256(1)), s);
        vm.expectRevert(EventTrigger.NotHub.selector);
        trigger.onConfirmed(bytes32(uint256(1)));
        vm.expectRevert(EventTrigger.NotHub.selector);
        trigger.onReleaseClosed(bytes32(uint256(1)), bytes32(0), true, 0);
        vm.expectRevert(EventTrigger.NotHub.selector);
        trigger.onDisarmed(bytes32(uint256(1)));
    }

    function test_onlyTheNetworkReacts() public {
        vm.chainId(LASNA);
        IReactive.LogRecord memory rec;
        vm.expectRevert();
        trigger.react(rec);
    }

    function testFuzz_compare(uint256 v, uint256 x) public view {
        EventTriggerHarness h = EventTriggerHarness(payable(address(trigger)));
        assertEq(h.compare(0, v, x), v == x);
        assertEq(h.compare(1, v, x), v != x);
        assertEq(h.compare(2, v, x), v < x);
        assertEq(h.compare(3, v, x), v > x);
        assertEq(h.compare(4, v, x), int256(v) < int256(x));
        assertEq(h.compare(5, v, x), int256(v) > int256(x));
    }

    /// @dev The hub gives each call to a condition 250,000 gas; arming the first order on a new
    ///      filter is the costliest call (it subscribes).
    function test_armingFitsTheHubsGasCap() public {
        vm.chainId(UNI);
        OrderLib.Standing memory s;
        s.amount = 100e6;
        s.conditionData = abi.encode(_marketRule());
        vm.chainId(LASNA);
        vm.prank(address(hub));
        uint256 before = gasleft();
        trigger.onArmed(bytes32(uint256(1)), s);
        uint256 first = before - gasleft();
        vm.prank(address(hub));
        before = gasleft();
        trigger.onArmed(bytes32(uint256(2)), s);
        uint256 second = before - gasleft();
        vm.prank(address(hub));
        before = gasleft();
        trigger.onConfirmed(bytes32(uint256(1)));
        uint256 confirm = before - gasleft();
        console.log("onArmed, new filter:", first);
        console.log("onArmed, same filter:", second);
        console.log("onConfirmed:", confirm);
        // the simulator's subscribe costs about 44k; Lasna's costs about 10k
        assertLt(first, 200_000, "under the hub's 250,000 with room");
    }

    function test_releaseAndRefundFitTheirGas() public {
        bytes32 a = _bet(100e6);
        bytes32 b = _bet(100e6);
        _finalize();
        vm.chainId(LASNA);
        vm.startPrank(address(trigger));
        uint256 before = gasleft();
        hub.release(a, 100e6);
        uint256 rel = before - gasleft();
        before = gasleft();
        hub.refundRest(b);
        uint256 ref = before - gasleft();
        vm.stopPrank();
        console.log("hub.release:", rel);
        console.log("hub.refundRest:", ref);
        assertLt(rel, 450_000, "RELEASE_GAS is 550,000");
        assertLt(ref, 200_000, "REFUND_GAS is 300,000");
    }

    function _filter() internal view returns (bytes32) {
        return trigger.filterKey(BASE, address(market), uint256(MockMarket.Resolved.selector), MARKET_ID);
    }
}
