// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IClearlineCondition} from "../interfaces/IClearlineCondition.sol";
import {OrderLib} from "../libraries/OrderLib.sol";
import {IChainlinkAggregator, IMorphoBlue, MorphoShares} from "./IMorphoBlue.sol";

interface IClearlineHubRelease {
    function release(bytes32 standingId, uint256 amount) external returns (bytes32 orderId);
}

/// @title RescueGuard
/// @notice Condition for Rescue: releases a borrower's standing order to RescueReceiver when their
///         Morpho Blue loan falls under the plan's health line.
/// @dev Mirrors one Morpho market and the Chainlink answer its oracle reads, and computes health
///      as Morpho does. A release uses ~320k gas, so one starts per reaction; others that are due
///      start one per block on a cron.
contract RescueGuard is AbstractReactive, Ownable, IClearlineCondition {
    struct Loan {
        uint128 borrowShares;
        uint128 collateral;
    }

    struct Plan {
        bytes32 standingId;
        uint128 remaining; // what the standing order can still release
        uint32 triggerBps; // act below this health (10_000 = Morpho's liquidation line)
        uint32 targetBps; //  restore this health
        uint16 feeBps; //     Clearline's fee on each release, fixed when the order was opened
        bool active;
        bool listed;
    }

    struct Rescue {
        bytes32 orderId; // zero when none is in flight
        uint64 startedAt;
    }

    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;

    uint256 public constant MAX_BORROWERS = 16;
    /// @notice After this, an unreported rescue no longer blocks the next.
    uint64 public constant RESCUE_TIMEOUT = 10 minutes;
    /// @notice Wait after a release is refused or comes back unpaid.
    uint64 public constant PAUSE = 2 minutes;
    /// @notice Under line × 1.10 the guard follows every price update; under line × 1.25 it
    ///         checks on `nearSampleTopic`; otherwise on `farSampleTopic`. Loan events always wake it.
    uint256 public constant WATCH_MARGIN_BPS = 1000;
    uint256 public constant FAR_MARGIN_BPS = 2500;

    uint8 internal constant WATCH = 0;
    uint8 internal constant NEAR = 1;
    uint8 internal constant FAR = 2;

    address public immutable hub;
    uint256 public immutable loanChainId;
    uint256 public immutable cronTopic; // per-block, while rescues are due
    uint256 public immutable nearSampleTopic; // Cron1000
    uint256 public immutable farSampleTopic; // Cron10000

    // ------------------------------------------------------------------ configuration
    address public morpho;
    bytes32 public marketId;
    uint256 public lltv;
    /// @notice Chainlink answer × priceScale = Morpho's oracle price (1e36-scaled).
    uint256 public priceScale;
    address public feed;
    address public receiver;
    uint128 public maxRescue; // per rescue

    // -------------------------------------------------------------- what it has seen
    int256 public answer;
    uint256 public totalBorrowAssets;
    uint256 public totalBorrowShares;
    mapping(address borrower => Loan) public loans;
    mapping(address borrower => Plan) public plans;
    mapping(address borrower => Rescue) public rescues;
    mapping(address borrower => uint64) public pausedUntil;
    mapping(bytes32 standingId => address borrower) public borrowerOf;
    address[] public borrowers;
    uint256 public rotation;
    bool public checkPending;
    bool public cronActive;
    bool public watching; // subscribed to every price update
    uint256 public restTopic; // cron it waits on while not watching

    event Watching(address morpho, bytes32 marketId, address feed, address receiver);
    event FeedChanged(address feed);
    event PlanArmed(
        address indexed borrower,
        bytes32 indexed standingId,
        uint256 amount,
        uint256 triggerBps,
        uint256 targetBps
    );
    event PlanIgnored(bytes32 indexed standingId, uint8 reason);
    event RescueStarted(
        address indexed borrower, bytes32 indexed orderId, uint256 amount, uint256 healthBps, uint256 debt
    );
    event RescueClosed(address indexed borrower, bytes32 indexed orderId, bool paid);
    event RescueRefused(address indexed borrower, uint256 amount);
    event PlanEnded(address indexed borrower);
    event CronSubscribed(bool active);
    event WatchingChanged(bool watching);

    error AlreadyConfigured();
    error NotHub();
    error WithdrawFailed();

    uint8 internal constant IGNORED_SHAPE = 1;
    uint8 internal constant IGNORED_FULL = 2;
    uint8 internal constant IGNORED_NOT_BORROWER = 3;

    constructor(
        address hub_,
        uint256 loanChainId_,
        uint256 cronTopic_,
        uint256 nearSampleTopic_,
        uint256 farSampleTopic_,
        uint128 maxRescue_
    ) payable Ownable(msg.sender) {
        hub = hub_;
        loanChainId = loanChainId_;
        cronTopic = cronTopic_;
        nearSampleTopic = nearSampleTopic_;
        farSampleTopic = farSampleTopic_;
        maxRescue = maxRescue_;
    }

    // =====================================================================================
    //                                         Admin
    // =====================================================================================

    struct Config {
        address morpho;
        bytes32 marketId;
        uint256 lltv;
        uint256 priceScale;
        address feed;
        address receiver;
    }

    /// @notice One-time setup. Must run before anyone borrows in the market: the guard only knows
    ///         loans from events it has seen.
    function configure(Config calldata c) external onlyOwner {
        if (morpho != address(0)) revert AlreadyConfigured();
        morpho = c.morpho;
        marketId = c.marketId;
        lltv = c.lltv;
        priceScale = c.priceScale;
        receiver = c.receiver;
        // topic1 of every Morpho event is the market id
        SYSTEM.subscribe(
            loanChainId, c.morpho, REACTIVE_IGNORE, uint256(c.marketId), REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        feed = c.feed;
        _watch();
        emit Watching(c.morpho, c.marketId, c.feed, c.receiver);
    }

    /// @notice For when Chainlink replaces the aggregator behind the feed.
    function setFeed(address feed_) external onlyOwner {
        if (watching) {
            _feedSubscription(false);
            feed = feed_;
            _feedSubscription(true);
        } else {
            feed = feed_;
        }
        emit FeedChanged(feed_);
    }

    function setMaxRescue(uint128 maxRescue_) external onlyOwner {
        maxRescue = maxRescue_;
    }

    /// @notice Withdraw the guard's own lREACT balance (not system-contract reserves).
    function withdrawReact(uint256 amount) external onlyOwner {
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert WithdrawFailed();
    }

    function _feedSubscription(bool on) internal {
        uint256 topic = uint256(IChainlinkAggregator.AnswerUpdated.selector);
        if (on) {
            SYSTEM.subscribe(loanChainId, feed, topic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        } else {
            SYSTEM.unsubscribe(loanChainId, feed, topic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
    }

    // =====================================================================================
    //                          What Clearline tells it (IClearlineCondition)
    // =====================================================================================

    /// @inheritdoc IClearlineCondition
    /// @dev Only the borrower's own order is accepted: a newer plan replaces the old one, so a
    ///      stranger's could otherwise switch off their protection.
    function onArmed(bytes32 standingId, OrderLib.Standing calldata s) external {
        if (msg.sender != hub) revert NotHub();
        if (s.conditionData.length != 96 || s.dstChainId != loanChainId || s.recipient != receiver) {
            emit PlanIgnored(standingId, IGNORED_SHAPE);
            return;
        }
        (address borrower, uint32 triggerBps, uint32 targetBps) =
            abi.decode(s.conditionData, (address, uint32, uint32));
        if (
            borrower == address(0) || triggerBps <= 10_000 || targetBps <= triggerBps
                || keccak256(s.payoutData) != keccak256(abi.encode(borrower))
        ) {
            emit PlanIgnored(standingId, IGNORED_SHAPE);
            return;
        }
        if (s.owner != borrower) {
            emit PlanIgnored(standingId, IGNORED_NOT_BORROWER);
            return;
        }
        Plan storage p = plans[borrower];
        p.standingId = standingId;
        p.remaining = uint128(s.amount);
        p.triggerBps = triggerBps;
        p.targetBps = targetBps;
        p.feeBps = s.feeBps;
        p.active = true;
        borrowerOf[standingId] = borrower;
        delete pausedUntil[borrower];
        emit PlanArmed(borrower, standingId, s.amount, triggerBps, targetBps);
        // A plan takes one of the places only while its borrower has a loan.
        if (loans[borrower].borrowShares != 0 && !_list(borrower)) return;
        _watch(); // the hub refuses releases inside this call; the next price update checks it
    }

    /// @inheritdoc IClearlineCondition
    function onConfirmed(bytes32 standingId) external {
        if (msg.sender != hub) revert NotHub();
        address borrower = borrowerOf[standingId];
        if (borrower == address(0) || plans[borrower].standingId != standingId) return;
        delete pausedUntil[borrower]; // a release refused before confirmation paused it
        if (_due(borrower)) {
            checkPending = true; // started on the next block's cron tick
            _ensureCron();
        }
    }

    /// @inheritdoc IClearlineCondition
    function onReleaseClosed(bytes32 standingId, bytes32 orderId, bool paid, uint256 remaining) external {
        if (msg.sender != hub) revert NotHub();
        address borrower = borrowerOf[standingId];
        if (borrower == address(0)) return;
        Plan storage p = plans[borrower];
        if (p.standingId == standingId) p.remaining = uint128(remaining);
        Rescue storage r = rescues[borrower];
        if (r.orderId == orderId) delete rescues[borrower];
        if (!paid) pausedUntil[borrower] = uint64(block.timestamp) + PAUSE;
        emit RescueClosed(borrower, orderId, paid);
        _unlistIfDone(borrower);
    }

    /// @inheritdoc IClearlineCondition
    function onDisarmed(bytes32 standingId) external {
        if (msg.sender != hub) revert NotHub();
        address borrower = borrowerOf[standingId];
        if (borrower != address(0) && plans[borrower].standingId == standingId) {
            plans[borrower].active = false;
            _unlistIfDone(borrower);
        }
    }

    /// @dev Ends the plan once it can release nothing and no rescue is in flight.
    function _unlistIfDone(address borrower) internal {
        Plan storage p = plans[borrower];
        if (!p.active && !p.listed) return;
        if ((p.active && p.remaining != 0) || rescues[borrower].orderId != bytes32(0)) return;
        p.active = false;
        _unlist(borrower);
        emit PlanEnded(borrower);
    }

    /// @dev Takes a place for the borrower if one is free.
    function _list(address borrower) internal returns (bool) {
        Plan storage p = plans[borrower];
        if (p.listed) return true;
        if (borrowers.length >= MAX_BORROWERS && !_reclaimPlace()) {
            p.active = false; // the borrower is told, and can open the plan again later
            emit PlanIgnored(p.standingId, IGNORED_FULL);
            return false;
        }
        p.listed = true;
        borrowers.push(borrower);
        return true;
    }

    /// @dev Frees a place held by an ended plan whose last rescue was never reported.
    function _reclaimPlace() internal returns (bool) {
        for (uint256 i; i < borrowers.length; ++i) {
            address b = borrowers[i];
            Rescue storage r = rescues[b];
            if (plans[b].active || block.timestamp < r.startedAt + RESCUE_TIMEOUT) continue;
            delete rescues[b];
            _unlist(b);
            return true;
        }
        return false;
    }

    function _unlist(address borrower) internal {
        Plan storage p = plans[borrower];
        if (!p.listed) return;
        p.listed = false;
        uint256 n = borrowers.length;
        for (uint256 i; i < n; ++i) {
            if (borrowers[i] == borrower) {
                borrowers[i] = borrowers[n - 1];
                borrowers.pop();
                break;
            }
        }
    }

    // =====================================================================================
    //                                    Reactive entry
    // =====================================================================================

    function react(LogRecord calldata log) external onlySystem {
        address from = log.contractAddress;
        bytes32 topic0 = bytes32(log.topic0);
        if (from == CRON_SOURCE) {
            if (log.chainId != block.chainid) return;
            if (log.topic0 == cronTopic) _checkAll();
            else if (restTopic != 0 && log.topic0 == restTopic) _watch();
        } else if (log.chainId == loanChainId && from == feed) {
            if (topic0 == IChainlinkAggregator.AnswerUpdated.selector) {
                answer = int256(log.topic1);
                _checkAll();
                uint8 tier = _tier();
                if (tier != WATCH) _rest(tier == FAR ? farSampleTopic : nearSampleTopic);
            }
        } else if (log.chainId == loanChainId && from == morpho && bytes32(log.topic1) == marketId) {
            _onMorpho(topic0, log);
            // a borrow or withdrawal can move a loan into a closer band than the one resting
            if (!watching) {
                uint8 tier = _tier();
                if (tier == WATCH || (tier == NEAR && restTopic == farSampleTopic)) _watch();
            }
        }
    }

    /// @dev Mirrors Morpho Blue's accounting for one market (morpho-blue src/Morpho.sol).
    function _onMorpho(bytes32 topic0, LogRecord calldata log) internal {
        if (topic0 == IMorphoBlue.Borrow.selector) {
            address onBehalf = _addr(log.topic2);
            (, uint256 assets, uint256 shares) = abi.decode(log.data, (address, uint256, uint256));
            totalBorrowAssets += assets;
            totalBorrowShares += shares;
            loans[onBehalf].borrowShares += uint128(shares);
            if (plans[onBehalf].active) _list(onBehalf);
            _checkOne(onBehalf);
        } else if (topic0 == IMorphoBlue.Repay.selector) {
            address onBehalf = _addr(log.topic3);
            (uint256 assets, uint256 shares) = abi.decode(log.data, (uint256, uint256));
            totalBorrowAssets = _floorSub(totalBorrowAssets, assets);
            totalBorrowShares = _floorSub(totalBorrowShares, shares);
            Loan storage l = loans[onBehalf];
            l.borrowShares = uint128(_floorSub(l.borrowShares, shares));
            if (l.borrowShares == 0) _unlist(onBehalf); // its place is free until it borrows again
        } else if (topic0 == IMorphoBlue.SupplyCollateral.selector) {
            address onBehalf = _addr(log.topic3);
            loans[onBehalf].collateral += uint128(abi.decode(log.data, (uint256)));
        } else if (topic0 == IMorphoBlue.WithdrawCollateral.selector) {
            address onBehalf = _addr(log.topic2);
            (, uint256 assets) = abi.decode(log.data, (address, uint256));
            Loan storage l = loans[onBehalf];
            l.collateral = uint128(_floorSub(l.collateral, assets));
            _checkOne(onBehalf);
        } else if (topic0 == IMorphoBlue.Liquidate.selector) {
            address borrower = _addr(log.topic3);
            (
                uint256 repaidAssets,
                uint256 repaidShares,
                uint256 seized,
                uint256 badAssets,
                uint256 badShares
            ) = abi.decode(log.data, (uint256, uint256, uint256, uint256, uint256));
            totalBorrowAssets = _floorSub(totalBorrowAssets, repaidAssets + badAssets);
            totalBorrowShares = _floorSub(totalBorrowShares, repaidShares + badShares);
            Loan storage l = loans[borrower];
            l.borrowShares = uint128(_floorSub(l.borrowShares, repaidShares + badShares));
            l.collateral = uint128(_floorSub(l.collateral, seized));
            if (l.borrowShares == 0) _unlist(borrower);
        } else if (topic0 == IMorphoBlue.AccrueInterest.selector) {
            (, uint256 interest,) = abi.decode(log.data, (uint256, uint256, uint256));
            if (interest > 0) {
                totalBorrowAssets += interest;
                _checkAll();
            }
        }
    }

    // =====================================================================================
    //                                       Rescues
    // =====================================================================================

    /// @dev Starts one due rescue; if more are due, runs the per-block cron. Order rotates.
    function _checkAll() internal {
        uint256 n = borrowers.length;
        bool started;
        for (uint256 i; i < n; ++i) {
            address borrower = borrowers[(rotation + i) % n];
            if (!_due(borrower)) continue;
            if (started) {
                checkPending = true;
                _ensureCron();
                return;
            }
            started = _start(borrower);
        }
        if (started) rotation++;
        checkPending = false;
        _stopCron();
    }

    function _checkOne(address borrower) internal {
        if (_due(borrower)) {
            if (!_start(borrower)) return;
        }
    }

    /// @dev True if the borrower's loan is under their line and a rescue may start now.
    function _due(address borrower) internal view returns (bool) {
        Plan storage p = plans[borrower];
        if (!p.active || p.remaining == 0 || answer <= 0 || block.timestamp < pausedUntil[borrower]) {
            return false;
        }
        Rescue storage r = rescues[borrower];
        if (r.orderId != bytes32(0) && block.timestamp < r.startedAt + RESCUE_TIMEOUT) return false;
        (uint256 health, uint256 debt,) = _health(loans[borrower]);
        return debt != 0 && health < p.triggerBps;
    }

    /// @dev Releases what restores the target health.
    function _start(address borrower) internal returns (bool) {
        Plan storage p = plans[borrower];
        (uint256 health, uint256 debt, uint256 maxBorrow) = _health(loans[borrower]);
        uint256 safeDebt = (maxBorrow * 10_000) / p.targetBps;
        // grossed up for the fee
        uint256 amount = ((debt - safeDebt) * 10_000) / (10_000 - p.feeBps) + 1;
        if (amount > p.remaining) amount = p.remaining;
        if (amount > maxRescue) amount = maxRescue;
        try IClearlineHubRelease(hub).release(p.standingId, amount) returns (bytes32 orderId) {
            rescues[borrower] = Rescue({orderId: orderId, startedAt: uint64(block.timestamp)});
            p.remaining -= uint128(amount);
            emit RescueStarted(borrower, orderId, amount, health, debt);
            return true;
        } catch {
            // not confirmed yet, or cancelled
            pausedUntil[borrower] = uint64(block.timestamp) + PAUSE;
            emit RescueRefused(borrower, amount);
            return false;
        }
    }

    // =====================================================================================
    //                                       Plumbing
    // =====================================================================================

    function _ensureCron() internal {
        if (cronActive) return;
        cronActive = true;
        SYSTEM.subscribe(
            block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        emit CronSubscribed(true);
    }

    function _stopCron() internal {
        if (!cronActive) return;
        cronActive = false;
        SYSTEM.unsubscribe(
            block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        emit CronSubscribed(false);
    }

    function _watch() internal {
        if (watching) return;
        watching = true;
        _feedSubscription(true);
        uint256 topic = restTopic;
        if (topic != 0) {
            restTopic = 0;
            SYSTEM.unsubscribe(
                block.chainid, CRON_SOURCE, topic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
            );
        }
        emit WatchingChanged(true);
    }

    /// @dev Stops following prices until `topic` fires.
    function _rest(uint256 topic) internal {
        if (!watching) return;
        watching = false;
        _feedSubscription(false);
        restTopic = topic;
        SYSTEM.subscribe(block.chainid, CRON_SOURCE, topic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit WatchingChanged(false);
    }

    /// @dev WATCH if a loan is under line × 1.10, a rescue is pending or no price is known yet;
    ///      NEAR under line × 1.25; otherwise FAR.
    function _tier() internal view returns (uint8 tier) {
        if (checkPending || answer <= 0) return WATCH;
        tier = FAR;
        for (uint256 i; i < borrowers.length; ++i) {
            address borrower = borrowers[i];
            Plan storage p = plans[borrower];
            if (!p.active || p.remaining == 0) continue;
            if (rescues[borrower].orderId != bytes32(0)) return WATCH;
            (uint256 health, uint256 debt,) = _health(loans[borrower]);
            if (debt == 0) continue;
            uint256 line = uint256(p.triggerBps);
            if (health * 10_000 < line * (10_000 + WATCH_MARGIN_BPS)) return WATCH;
            if (health * 10_000 < line * (10_000 + FAR_MARGIN_BPS)) tier = NEAR;
        }
    }

    function _addr(uint256 topic) internal pure returns (address) {
        return address(uint160(topic));
    }

    function _floorSub(uint256 a, uint256 b) internal pure returns (uint256) {
        return a > b ? a - b : 0;
    }

    // =====================================================================================
    //                                         Views
    // =====================================================================================

    /// @dev 10_000 = Morpho's liquidation line. Excludes interest Morpho has not booked.
    function _health(Loan memory l) internal view returns (uint256 health, uint256 debt, uint256 maxBorrow) {
        debt = MorphoShares.toAssetsUp(l.borrowShares, totalBorrowAssets, totalBorrowShares);
        uint256 price = answer > 0 ? uint256(answer) * priceScale : 0;
        maxBorrow = (((uint256(l.collateral) * price) / 1e36) * lltv) / 1e18;
        health = debt == 0 ? type(uint256).max : (maxBorrow * 10_000) / debt;
    }

    function healthOf(address borrower)
        external
        view
        returns (uint256 health, uint256 debt, uint256 maxBorrow)
    {
        return _health(loans[borrower]);
    }

    function borrowerCount() external view returns (uint256) {
        return borrowers.length;
    }
}
