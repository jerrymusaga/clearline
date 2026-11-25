// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {console} from "forge-std/Test.sol";

import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../src/ClearlineHubBase.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {IMorphoBlue, MarketParams} from "../src/rescue/IMorphoBlue.sol";
import {RescueGuard} from "../src/rescue/RescueGuard.sol";
import {RescueReceiver} from "../src/rescue/RescueReceiver.sol";
import {MockAggregator, MockChainlinkOracle, MockWETH} from "./mocks/MockChainlink.sol";
import {MockMorpho} from "./mocks/MockMorpho.sol";
import {ReactiveSim} from "./utils/ReactiveSim.sol";

/// @notice Rescue end to end on the simulated network: a Morpho loan on Base, protected by a
///         Clearline standing order on Unichain that names RescueGuard as its condition. A
///         Chainlink update puts the loan under its line; in that same reaction the guard has
///         Clearline release the reserve, and Base's pool pays RescueReceiver, which repays the
///         loan inside the payout's transaction.
contract RescueTest is ReactiveSim {
    uint256 internal constant CRON1 = 0xf02d6ea5c22a71cffe930a4523fcb4f129be6c804db50e4202fb4e0b07ccb514;
    uint256 internal constant CRON10 = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 internal constant CRON1000 = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;
    uint256 internal constant CRON10000 = 0xd214e1d84db704ed42d37f538ea9bf71e44ba28bc1cc088b2f5deca654677a56;
    uint256 internal constant LLTV = 0.86e18;
    /// @dev 10^(36 + 6 - 18 - 8): Chainlink's 8-decimal ETH/USD to Morpho's price for USDC per WETH.
    uint256 internal constant PRICE_SCALE = 1e16;
    uint32 internal constant TRIGGER = 12_000; // act below health 1.20
    uint32 internal constant TARGET = 14_000; //  restore 1.40

    MockMorpho internal morpho;
    MockAggregator internal feed;
    MockWETH internal weth;
    MarketParams internal params;
    bytes32 internal marketId;

    RescueGuard internal guard;
    RescueReceiver internal receiver;

    address internal borrower = makeAddr("borrower");
    address internal lender = makeAddr("lender");
    address internal liquidator = makeAddr("liquidator");
    address internal lp = makeAddr("lp");
    mapping(address => bytes32) internal standingOfBorrower;

    function setUp() public {
        _deploy();
        _deposit(BASE, lp, 5_000e6); // Clearline's pool on the loan's chain
        _deposit(UNI, lp, 5_000e6);
        _finalize();

        // Base: a Morpho market lending USDC against WETH, priced by Chainlink's ETH/USD.
        vm.chainId(BASE);
        weth = new MockWETH();
        feed = new MockAggregator(1800e8);
        morpho = new MockMorpho();
        params = MarketParams({
            loanToken: address(usdcBase),
            collateralToken: address(weth),
            oracle: address(new MockChainlinkOracle(feed, PRICE_SCALE)),
            irm: address(0),
            lltv: LLTV
        });
        marketId = keccak256(abi.encode(params));
        receiver = new RescueReceiver(IMorphoBlue(address(morpho)), params, address(spokeBase));

        // Lasna: the guard, a condition contract for Clearline's standing orders.
        vm.chainId(LASNA);
        guard = new RescueGuard{value: 10 ether}(address(hub), BASE, CRON1, CRON1000, CRON10000, 1_000e6);
        guard.configure(
            RescueGuard.Config({
                morpho: address(morpho),
                marketId: marketId,
                lltv: LLTV,
                priceScale: PRICE_SCALE,
                feed: address(feed),
                receiver: address(receiver)
            })
        );
        chainOfEmitter[address(morpho)] = BASE;
        chainOfEmitter[address(feed)] = BASE;
        otherReactors.push(address(guard));
        vm.label(address(guard), "guard");
        vm.label(address(receiver), "receiver");
        vm.label(address(morpho), "morpho");

        vm.chainId(BASE);
        morpho.createMarket(params);
        usdcBase.mint(lender, 100_000e6);
        vm.startPrank(lender);
        usdcBase.approve(address(morpho), type(uint256).max);
        morpho.supply(params, 100_000e6, 0, lender, "");
        vm.stopPrank();
        feed.push(1800e8); // the next Chainlink round; the guard was not listening for the first
        _pump();
    }

    // =====================================================================================
    //                                        Helpers
    // =====================================================================================

    /// @dev `collateral` WETH at $1,800 with `debt` USDC borrowed (1 WETH borrows at most 1,548).
    function _borrow(address who, uint256 collateral, uint256 debt) internal {
        vm.chainId(BASE);
        weth.mint(who, collateral);
        vm.startPrank(who);
        weth.approve(address(morpho), collateral);
        morpho.supplyCollateral(params, collateral, who, "");
        morpho.borrow(params, debt, 0, who, who);
        vm.stopPrank();
        _pump();
    }

    /// @dev The borrower's reserve: a Clearline standing order on Unichain, final once the
    ///      finality delay has passed.
    function _protect(address who, uint256 reserve) internal returns (bytes32 id) {
        id = _openPlan(who, reserve, address(receiver), abi.encode(who, TRIGGER, TARGET), abi.encode(who));
        _finalize();
    }

    function _openPlan(
        address who,
        uint256 reserve,
        address to,
        bytes memory conditionData,
        bytes memory payoutData
    ) internal returns (bytes32 id) {
        vm.chainId(UNI);
        usdcUni.mint(who, reserve);
        vm.startPrank(who);
        usdcUni.approve(address(spokeUni), reserve);
        id = spokeUni.openStanding(BASE, to, reserve, address(guard), conditionData, payoutData, 0);
        vm.stopPrank();
        standingOfBorrower[who] = id;
        _pump();
    }

    function _price(int256 usd) internal {
        vm.chainId(BASE);
        feed.push(usd * 1e8);
    }

    function _health(address who) internal view returns (uint256) {
        uint256 debt = morpho.debtOf(params, who);
        if (debt == 0) return type(uint256).max;
        (,, uint128 collateral) = morpho.position(marketId, who);
        uint256 maxBorrow =
            ((uint256(collateral) * (uint256(feed.latestAnswer()) * PRICE_SCALE)) / 1e36) * LLTV / 1e18;
        return (maxBorrow * 10_000) / debt;
    }

    function _reserve(address who) internal view returns (uint256 remaining) {
        (,, remaining,,,,) = hub.standing(standingOfBorrower[who]);
    }

    function _inFlight(address who) internal view returns (bool) {
        (bytes32 orderId,) = guard.rescues(who);
        return orderId != bytes32(0);
    }

    function _settled() internal view {
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
        _assertHubMatchesSpokes();
    }

    // =====================================================================================
    //                                      The rescue
    // =====================================================================================

    function test_PriceDropRepaysTheLoanFromTheOtherChainInOneLoop() public {
        _borrow(borrower, 1e18, 1_200e6); // health 1.29
        _protect(borrower, 500e6);
        uint256 debtBefore = morpho.debtOf(params, borrower);

        uint256 t0 = vm.getBlockTimestamp();
        _price(1650); // health 1.1825: under the 1.20 line, not yet liquidatable
        assertLt(_health(borrower), TRIGGER);
        _pump();

        uint256 debtAfter = morpho.debtOf(params, borrower);
        assertEq(
            deliveredAt[lastDelivered] - t0, 2 * hopDelay, "repaid one Reactive loop after the price update"
        );
        assertGe(_health(borrower), TARGET, "health restored to the target");
        assertLt(_health(borrower), TARGET + 10, "and no more than needed");
        assertEq(usdcBase.balanceOf(address(receiver)), 0, "nothing left in the receiver");
        uint256 spent = 500e6 - _reserve(borrower);
        assertLe(debtBefore - debtAfter, spent, "repaid no more than the reserve released");
        assertEq(
            debtBefore - debtAfter, spent - (spent * 5) / 10_000, "exactly the release less Clearline's fee"
        );
        assertFalse(_inFlight(borrower), "rescue closed");
        (, uint256 guardDebt,) = guard.healthOf(borrower);
        assertEq(guardDebt, debtAfter, "the guard's books match Morpho's");
        assertFalse(guard.cronActive(), "no cron when nothing waits");
        _settled();
        console.log("price update to loan repaid, simulated seconds:", deliveredAt[lastDelivered] - t0);
        console.log("repaid USDC (6 decimals):", debtBefore - debtAfter);
    }

    function test_WithoutRescueTheSameDropEndsInLiquidation() public {
        _borrow(borrower, 1e18, 1_200e6);
        _price(1500); // health 1.075: same direction, no protection
        _price(1380); // health 0.989: liquidatable
        _pump();
        assertLt(_health(borrower), 10_000);

        vm.chainId(BASE);
        (, uint128 shares,) = morpho.position(marketId, borrower);
        usdcBase.mint(liquidator, 2_000e6);
        vm.startPrank(liquidator);
        usdcBase.approve(address(morpho), type(uint256).max);
        (uint256 seized, uint256 repaid) = morpho.liquidate(params, borrower, 0, shares, "");
        vm.stopPrank();

        // The liquidator takes collateral worth more than the debt it repays; at an 86% LLTV
        // Morpho's incentive is 1 / (1 - 0.3 x 0.14) = 1.0438, so the borrower loses 4.38%.
        uint256 seizedUsd = (seized * 1380e8 * PRICE_SCALE) / 1e36;
        uint256 penaltyBps = ((seizedUsd - repaid) * 10_000) / repaid;
        assertApproxEqAbs(penaltyBps, 438, 2);
        console.log("liquidation penalty without Rescue, bps of the debt:", penaltyBps);
    }

    function test_KeepsRescuingWhileThePriceKeepsFalling() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 1_000e6);
        _price(1650);
        _pump();
        uint256 afterFirst = morpho.debtOf(params, borrower);
        assertGe(_health(borrower), TARGET);

        _price(1500); // 1.27: above the line, nothing happens
        _pump();
        assertEq(morpho.debtOf(params, borrower), afterFirst);

        _price(1300); // 1.10: second rescue
        _pump();
        assertLt(morpho.debtOf(params, borrower), afterFirst);
        assertGe(_health(borrower), TARGET);
        _settled();
    }

    function test_BorrowingPastTheLineTriggersARescue() public {
        _borrow(borrower, 1e18, 1_000e6); // 1.548
        _protect(borrower, 500e6);
        vm.chainId(BASE);
        vm.prank(borrower);
        morpho.borrow(params, 320e6, 0, borrower, borrower); // 1.1727
        _pump();
        assertGe(_health(borrower), TARGET);
    }

    function test_ReserveSmallerThanNeededIsAllSent() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 50e6);
        _price(1650);
        _pump();
        assertEq(_reserve(borrower), 0, "the whole reserve went");
        assertEq(morpho.debtOf(params, borrower), 1_200e6 - (50e6 - (50e6 * 5) / 10_000));
        assertFalse(_inFlight(borrower));
        _price(1640); // still under the line, but nothing left to send
        _pump();
        assertFalse(_inFlight(borrower));
    }

    function test_HealthyLoanIsLeftAlone() public {
        _borrow(borrower, 1e18, 1_000e6);
        _protect(borrower, 500e6);
        _price(1700);
        _price(1600); // 1.376
        _pump();
        assertEq(morpho.debtOf(params, borrower), 1_000e6);
        assertEq(_reserve(borrower), 500e6);
    }

    function test_InterestMorphoBooksIsCounted() public {
        _borrow(borrower, 1e18, 1_270e6); // 1.2189: just above the line
        _protect(borrower, 500e6);
        vm.chainId(BASE);
        morpho.setPendingInterest(params, 40e6); // the only borrower: all of it is theirs
        morpho.accrueInterest(params); // 1.1817 once booked
        _pump();
        (, uint256 guardDebt,) = guard.healthOf(borrower);
        assertEq(guardDebt, morpho.debtOf(params, borrower), "the guard counts booked interest");
        assertGe(_health(borrower), TARGET, "and rescued the loan it pushed under the line");
    }

    function test_OtherBorrowersInTheMarketDoNotConfuseTheBooks() public {
        address other = makeAddr("other");
        _borrow(other, 3e18, 2_000e6);
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 500e6);
        vm.chainId(BASE);
        morpho.setPendingInterest(params, 64e6);
        morpho.accrueInterest(params);
        _price(1700);
        _pump();
        (, uint256 guardDebt,) = guard.healthOf(borrower);
        assertEq(guardDebt, morpho.debtOf(params, borrower));
        (, uint256 otherDebt,) = guard.healthOf(other);
        assertEq(otherDebt, morpho.debtOf(params, other));
    }

    // =====================================================================================
    //                                 What a plan must look like
    // =====================================================================================

    function test_APlanThatWouldNotRepayTheLoanIsIgnored() public {
        _borrow(borrower, 1e18, 1_200e6);
        address elsewhere = makeAddr("elsewhere");
        // Names the guard, but pays somewhere other than the receiver.
        _openPlan(borrower, 500e6, elsewhere, abi.encode(borrower, TRIGGER, TARGET), abi.encode(borrower));
        // Payout data naming someone other than the borrower.
        _openPlan(
            borrower, 500e6, address(receiver), abi.encode(borrower, TRIGGER, TARGET), abi.encode(elsewhere)
        );
        _finalize();
        _price(1650);
        _pump();
        assertEq(morpho.debtOf(params, borrower), 1_200e6, "neither was used");
        assertEq(usdcBase.balanceOf(elsewhere), 0);
    }

    function test_AStrangersPlanForTheLoanIsIgnored() public {
        _borrow(borrower, 1e18, 1_200e6); // health 1.29
        bytes32 own = _protect(borrower, 500e6);
        // a stranger opens a small plan for the same loan, then cancels it
        address stranger = makeAddr("stranger");
        bytes32 theirs = _openPlan(
            stranger, 1e6, address(receiver), abi.encode(borrower, TRIGGER, TARGET), abi.encode(borrower)
        );
        _finalize();
        vm.chainId(UNI);
        vm.prank(stranger);
        spokeUni.cancelStanding(theirs);
        _pump();
        (bytes32 plan,,,,,,) = guard.plans(borrower);
        assertEq(plan, own, "the borrower's own plan stands");

        _price(1650); // under the 1.20 line
        _pump();
        assertGe(_health(borrower), TARGET, "rescued from the borrower's own reserve");
        assertEq(usdcUni.balanceOf(stranger), 1e6, "the stranger got their money back");
    }

    function test_ABorrowersNewerPlanReplacesTheirOld() public {
        _borrow(borrower, 1e18, 1_200e6);
        bytes32 first = _protect(borrower, 500e6);
        bytes32 second = _openPlan(
            borrower,
            300e6,
            address(receiver),
            abi.encode(borrower, uint32(12_500), uint32(15_000)),
            abi.encode(borrower)
        );
        _finalize();
        (bytes32 plan, uint128 remaining, uint32 triggerBps,,,,) = guard.plans(borrower);
        assertEq(plan, second, "the newer plan is the one watched");
        assertEq(remaining, 300e6);
        assertEq(triggerBps, 12_500);
        // Cancelling the old one leaves the new one in force.
        vm.chainId(UNI);
        vm.prank(borrower);
        spokeUni.cancelStanding(first);
        _pump();
        _price(1700); // health about 1.22: under the new 1.25 line, over the old 1.20
        _pump();
        assertGe(_health(borrower), 15_000, "rescued to the new target");
    }

    function test_ACancelledPlanFreesItsPlace() public {
        uint256 n = guard.MAX_BORROWERS();
        bytes32 first;
        for (uint256 i; i < n; ++i) {
            address who = address(uint160(0xB0B0 + i));
            _borrow(who, 1e18, 1_000e6); // health 1.55: far from a 1.20 line
            bytes32 id = _protect(who, 100e6);
            if (i == 0) first = id;
        }
        assertEq(guard.borrowerCount(), n);
        // full: a newcomer's plan is ignored
        address late = makeAddr("late");
        _borrow(late, 1e18, 1_200e6);
        _protect(late, 500e6);
        (,,,,, bool active,) = guard.plans(late);
        assertFalse(active, "no place left");
        // one cancels; the newcomer's next plan takes the place
        vm.chainId(UNI);
        vm.prank(address(uint160(0xB0B0)));
        spokeUni.cancelStanding(first);
        _pump();
        assertEq(guard.borrowerCount(), n - 1, "the cancelled plan's place is free");
        _protect(late, 500e6);
        (,,,,, active,) = guard.plans(late);
        assertTrue(active, "the newcomer is protected");
        _price(1650); // only the newcomer is under the 1.20 line
        _pump();
        assertGe(_health(late), TARGET, "and rescued");
    }

    function test_AUsedUpPlanFreesItsPlace() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 50e6); // less than the rescue needs
        assertEq(guard.borrowerCount(), 1);
        _price(1650);
        _pump();
        assertEq(_reserve(borrower), 0, "all of it was sent");
        assertEq(guard.borrowerCount(), 0, "the place is free again");
    }

    function test_OnlyTheOwnerTakesBackTheGuardsReact() public {
        vm.chainId(LASNA);
        address operator = makeAddr("operator");
        guard.transferOwnership(operator);
        vm.prank(operator);
        guard.withdrawReact(1 ether);
        assertEq(operator.balance, 1 ether);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        guard.withdrawReact(1 ether);
    }

    function _repayAll(address who) internal {
        vm.chainId(BASE);
        (, uint128 shares,) = morpho.position(marketId, who);
        uint256 debt = morpho.debtOf(params, who);
        usdcBase.mint(who, debt);
        vm.startPrank(who);
        usdcBase.approve(address(morpho), debt);
        morpho.repay(params, 0, shares, who, "");
        vm.stopPrank();
    }

    function test_APlanWithoutALoanTakesNoPlaceUntilItBorrows() public {
        _protect(borrower, 500e6);
        assertEq(guard.borrowerCount(), 0);
        _borrow(borrower, 1e18, 1_200e6); // health 1.29
        assertEq(guard.borrowerCount(), 1, "listed on its first borrow");
        _price(1650);
        _pump();
        assertGe(_health(borrower), TARGET);
    }

    function test_RepayingInFullFreesThePlace() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 500e6);
        assertEq(guard.borrowerCount(), 1);
        _repayAll(borrower);
        _pump();
        assertEq(guard.borrowerCount(), 0, "no loan, no place");
        (,,,,, bool active,) = guard.plans(borrower);
        assertTrue(active, "the plan stays for the next loan");
    }

    function test_ABorrowerWhoBorrowsAgainWhileTheGuardIsFullIsToldAndCanProtectAgain() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 500e6);
        _repayAll(borrower);
        _pump();
        uint256 n = guard.MAX_BORROWERS();
        bytes32 first;
        for (uint256 i; i < n; ++i) {
            address who = address(uint160(0xB0B0 + i));
            _borrow(who, 1e18, 1_000e6);
            bytes32 id = _protect(who, 100e6);
            if (i == 0) first = id;
        }
        _borrow(borrower, 0, 1_200e6); // borrows again: no place free
        (,,,,, bool active, bool listed) = guard.plans(borrower);
        assertFalse(active, "switched off, with PlanIgnored(full): not shown as protected");
        assertFalse(listed);

        vm.chainId(UNI);
        vm.prank(address(uint160(0xB0B0)));
        spokeUni.cancelStanding(first);
        _pump();
        _protect(borrower, 500e6); // a place is free: protect again
        (,,,,, active, listed) = guard.plans(borrower);
        assertTrue(active && listed);
        _price(1650);
        _pump();
        assertGe(_health(borrower), TARGET, "and rescued");
    }

    function test_AConfirmedReserveRescuesALoanAlreadyUnderItsLine() public {
        _borrow(borrower, 1e18, 1_200e6); // health 1.29, under a 1.35 line
        _openPlan(
            borrower,
            500e6,
            address(receiver),
            abi.encode(borrower, uint32(13_500), uint32(15_000)),
            abi.encode(borrower)
        );
        _price(1800); // before confirmation the release is refused and the borrower paused
        _pump();
        assertGt(guard.pausedUntil(borrower), vm.getBlockTimestamp());
        _finalize(); // confirmed: the guard is told, and starts the rescue on the next block
        _tickAll(1, CRON1);
        assertGe(_health(borrower), 15_000, "rescued without waiting out the pause");
    }

    function test_RescueUsdcTheBorrowerCannotReceiveIsHeldForThem() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 500e6);
        _price(1650);
        _relayLogs(); // released; the payout is on its way
        _repayAll(borrower); // so there is nothing left to repay when it lands
        usdcBase.setBlocked(borrower, true);
        _pump();
        uint256 owed = receiver.owed(borrower);
        assertGt(owed, 0, "held for the borrower");
        assertEq(usdcBase.balanceOf(address(receiver)), owed);

        address elsewhere = makeAddr("elsewhere");
        vm.prank(borrower);
        receiver.claim(elsewhere);
        assertEq(usdcBase.balanceOf(elsewhere), owed);
        assertEq(receiver.owed(borrower), 0);
    }

    function test_CancellingThePlanStopsRescues() public {
        _borrow(borrower, 1e18, 1_200e6);
        bytes32 id = _protect(borrower, 500e6);
        vm.chainId(UNI);
        vm.prank(borrower);
        spokeUni.cancelStanding(id);
        _pump();
        assertEq(usdcUni.balanceOf(borrower), 500e6, "reserve back on Unichain");
        _price(1650);
        _pump();
        assertEq(morpho.debtOf(params, borrower), 1_200e6);
    }

    function test_OnlyTheGuardReleasesAndOnlyClearlinePaysTheReceiver() public {
        bytes32 id = _protect(borrower, 500e6);
        vm.chainId(LASNA);
        vm.prank(borrower);
        vm.expectRevert(ClearlineHubBase.NotCondition.selector);
        hub.release(id, 100e6);

        vm.chainId(BASE);
        vm.expectRevert(RescueReceiver.NotClearline.selector);
        receiver.onClearlinePayout(bytes32(0), 1, abi.encode(borrower));

        vm.chainId(LASNA);
        vm.expectRevert(RescueGuard.NotHub.selector);
        guard.onReleaseClosed(id, bytes32(0), true, 0);
    }

    // =====================================================================================
    //                                   When things go wrong
    // =====================================================================================

    function test_APriceDropBeforeTheReserveIsFinalWaitsThenRescues() public {
        _borrow(borrower, 1e18, 1_200e6);
        _openPlan(
            borrower, 500e6, address(receiver), abi.encode(borrower, TRIGGER, TARGET), abi.encode(borrower)
        );
        _price(1650); // seconds after the reserve was opened: Clearline will not release it yet
        _pump();
        assertEq(morpho.debtOf(params, borrower), 1_200e6);
        assertGt(guard.pausedUntil(borrower), vm.getBlockTimestamp());

        _finalize(); // Clearline confirms the reserve with Unichain
        vm.warp(vm.getBlockTimestamp() + guard.PAUSE());
        _price(1649);
        _pump();
        assertGe(_health(borrower), TARGET);
    }

    function test_ALostPayoutCallbackIsSentAgainByClearline() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 500e6);
        dropNextCallbacks = 1; // the payout to Base never arrives
        _price(1650);
        _pump();
        assertTrue(_inFlight(borrower));
        assertEq(morpho.debtOf(params, borrower), 1_200e6);

        _tickAll(25, CRON10); // Clearline's hub re-sends unanswered callbacks
        assertGe(_health(borrower), TARGET, "rescued on the retry");
        assertFalse(_inFlight(borrower));
        _settled();
    }

    function test_AShortPoolQueuesTheRescueAndRepaysWhenLiquidityReturns() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 500e6);
        _drainBase();
        _price(1650);
        _pump();
        assertEq(morpho.debtOf(params, borrower), 1_200e6, "nothing to pay with yet");

        _deposit(BASE, lp, 5_000e6); // the queued payout is paid, and the loan repaid, in this transaction
        _pump();
        assertGe(_health(borrower), TARGET);
        assertFalse(_inFlight(borrower));
    }

    function test_ARescueThatCannotBePaidReturnsToTheReserveAndIsTriedAgain() public {
        _borrow(borrower, 1e18, 1_200e6);
        _protect(borrower, 500e6);
        _drainBase();
        _price(1650);
        _pump();
        _ticks(8, hub.RELEASE_WINDOW() / 4); // never paid: Base expires it
        _ticks(3, 30);
        assertEq(_reserve(borrower), 500e6, "back in the reserve, nothing left Unichain");
        assertFalse(_inFlight(borrower));

        _deposit(BASE, lp, 5_000e6);
        vm.warp(vm.getBlockTimestamp() + guard.PAUSE());
        _price(1648);
        _pump();
        assertGe(_health(borrower), TARGET);
    }

    function test_TransfersByOthersCostTheGuardNothing() public {
        uint256 guardBefore = otherReactions;
        address someone = makeAddr("someone");
        _open(UNI, someone, someone, 100e6, 120);
        _pump();
        assertEq(otherReactions, guardBefore, "the guard is not subscribed to Clearline at all");
    }

    function test_ACrashUnderManyLoansRescuesOnePerBlock() public {
        uint256 n = guard.MAX_BORROWERS();
        for (uint256 i; i < n; ++i) {
            address who = address(uint160(0xB0B0 + i));
            _borrow(who, 1e18, 1_200e6);
            _protect(who, 500e6);
        }
        maxReactGas = 0;
        _price(1650); // all sixteen under the line in one update
        _pump();
        assertTrue(guard.cronActive(), "the rest wait for the next blocks");
        for (uint256 k; k < n && guard.cronActive(); ++k) {
            _tickAll(1, CRON1);
        }
        assertFalse(guard.cronActive());
        for (uint256 i; i < n; ++i) {
            assertGe(_health(address(uint160(0xB0B0 + i))), TARGET);
        }
        assertLt(maxReactGas, 900_000);
        console.log("worst react() gas during the crash:", maxReactGas);
        _settled();
    }

    // =====================================================================================
    //                               Watching only when it matters
    // =====================================================================================

    function test_RestsWhenEveryLoanIsFarFromItsLine() public {
        _borrow(borrower, 1e18, 1_000e6); // 1.548, far above 1.20 x 1.10
        _protect(borrower, 500e6);
        _price(1790);
        _pump();
        assertFalse(guard.watching(), "stopped listening to every price");
        uint256 before = otherReactions;
        _price(1780);
        _price(1770);
        _pump();
        assertEq(otherReactions, before, "price updates while resting cost the guard nothing");
    }

    function test_TheSlowCronWakesItAndADropIsThenRescued() public {
        _borrow(borrower, 1e18, 1_100e6); // 1.407: far
        _protect(borrower, 500e6);
        _price(1795);
        _pump();
        assertFalse(guard.watching());
        assertEq(guard.restTopic(), CRON1000, "within 25% of its line: looks again in ~18 minutes");
        _price(1500); // unheard while resting
        _pump();
        assertEq(morpho.debtOf(params, borrower), 1_100e6);
        _tickAll(1, CRON1000); // the slow cron: listen again
        assertTrue(guard.watching());
        _price(1499); // the next update is heard: 1.172, under the line
        _pump();
        assertGe(_health(borrower), TARGET);
    }

    function test_KeepsListeningWhileALoanIsNearItsLine() public {
        _borrow(borrower, 1e18, 1_220e6); // 1.269: within 10% of the 1.20 line
        _protect(borrower, 500e6);
        _price(1801);
        _pump();
        assertTrue(guard.watching());
        _price(1700); // 1.198: heard at once
        _pump();
        assertGe(_health(borrower), TARGET);
    }

    function test_ABorrowNearTheLineWakesItAtOnce() public {
        _borrow(borrower, 1e18, 1_000e6);
        _protect(borrower, 500e6);
        _price(1795);
        _pump();
        assertFalse(guard.watching());
        vm.chainId(BASE);
        vm.prank(borrower);
        morpho.borrow(params, 290e6, 0, borrower, borrower); // 1.197: under the line
        _pump();
        assertTrue(guard.watching());
        assertGe(_health(borrower), TARGET, "rescued on the borrow itself");
    }

    function test_ANewPlanWakesIt() public {
        _price(1795);
        _pump();
        assertFalse(guard.watching(), "nothing to protect yet");
        assertEq(guard.restTopic(), CRON10000, "nothing to protect: the slowest look");
        _borrow(borrower, 1e18, 1_220e6);
        _protect(borrower, 500e6);
        assertTrue(guard.watching());
    }

    function test_RestsOnTheThreeHourCronWhenEveryLoanIsFar() public {
        _borrow(borrower, 1e18, 1_000e6); // 1.548 at $1,800: more than 25% above 1.20
        _protect(borrower, 500e6);
        _price(1790);
        _pump();
        assertFalse(guard.watching());
        assertEq(guard.restTopic(), CRON10000);

        uint256 before = otherReactions;
        _tickAll(1, CRON1000); // the 18-minute cron no longer reaches it
        assertFalse(guard.watching());
        assertEq(otherReactions, before);

        _tickAll(1, CRON10000); // the 3-hour cron: look at the next price
        assertTrue(guard.watching());
        _price(1785); // 1.535: still far, back to resting
        _pump();
        assertFalse(guard.watching());
        assertEq(guard.restTopic(), CRON10000);
        assertEq(otherReactions, before + 2, "one look every ~3 hours costs two reactions");
    }

    function test_ABorrowIntoTheMiddleBandWakesAFarGuard() public {
        _borrow(borrower, 1e18, 1_000e6);
        _protect(borrower, 500e6);
        _price(1795); // 1.544: far
        _pump();
        assertEq(guard.restTopic(), CRON10000);
        vm.chainId(BASE);
        vm.prank(borrower);
        morpho.borrow(params, 100e6, 0, borrower, borrower); // 1.403: within 25% of the line
        _pump();
        assertTrue(guard.watching(), "a 3-hour look is too slow for it now");
        _price(1794);
        _pump();
        assertFalse(guard.watching());
        assertEq(guard.restTopic(), CRON1000, "rests on the 18-minute cron instead");
    }

    function test_ALoanEventThatMovesAwayLeavesItResting() public {
        _borrow(borrower, 1e18, 1_000e6);
        _protect(borrower, 500e6);
        _price(1795);
        _pump();
        assertEq(guard.restTopic(), CRON10000);
        vm.chainId(BASE);
        vm.startPrank(borrower);
        usdcBase.approve(address(morpho), 100e6);
        morpho.repay(params, 100e6, 0, borrower, ""); // further from the line
        vm.stopPrank();
        _pump();
        assertFalse(guard.watching());
        assertEq(guard.restTopic(), CRON10000);
    }

    function _drainBase() internal {
        vm.chainId(BASE);
        uint256 shares = (hub.sharesOf(lp) * 4_990) / 10_000; // nearly all of Base's 5,000
        vm.prank(lp);
        spokeBase.requestWithdrawal(shares, 10_000);
        _pump();
        assertLt(spokeBase.liquidity(), 100e6);
    }
}
