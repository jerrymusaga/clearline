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
/// @notice Rescue protects a Morpho Blue loan on one chain with USDC held on another. The
///         borrower opens a Clearline standing order on the other chain that names this contract
///         as its condition and RescueReceiver as its recipient. From then on:
///
///           Chainlink AnswerUpdated ──► this react() ──► ClearlineHub.release() ──► payout callback
///           (or a Morpho event)          health under      (same transaction)        Base: USDC paid to
///                                        the line?                                   RescueReceiver,
///                                                                                    loan repaid
///
///         One Reactive loop from the price update to the repayment, with the money coming from
///         the other chain. It keeps its own copy of the loan from Morpho's events (shares,
///         collateral, the market's totals including booked interest) and of the price Morpho's
///         Chainlink oracle reads, so it computes health the way Morpho does.
///
///         A release costs about 320k of a reaction's 900k gas, so one reaction starts one
///         rescue. If more loans are under their lines, a cron subscription that ticks every
///         block starts the rest, one per block, and ends when none is left.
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
    /// @notice A rescue Clearline has not reported on after this long no longer blocks the next.
    uint64 public constant RESCUE_TIMEOUT = 10 minutes;
    /// @notice After a release is refused or returned unpaid, wait this long before trying again
    ///         (a top-up of the plan lifts it).
    uint64 public constant PAUSE = 2 minutes;
    /// @notice How closely the guard follows the price, by how far the closest loan is from its
    ///         line. Every update it hears costs a reaction, and the feed can update dozens of
    ///         times an hour, so it pays for each one only when a loan is close:
    ///
    ///           under the line x 1.10   every price update
    ///           under the line x 1.25   rests, and looks again on `nearSampleTopic` (Cron1000, ~18 min)
    ///           further away            rests, and looks again on `farSampleTopic` (Cron10000, ~3 h)
    ///
    ///         A loan event (a borrow, a collateral withdrawal) is heard at once at every speed,
    ///         so only price moves wait for the next look: from the far band a loan reaches its
    ///         line only if the price falls about 20% between two looks, from the middle band
    ///         about 9% within 18 minutes.
    uint256 public constant WATCH_MARGIN_BPS = 1000;
    uint256 public constant FAR_MARGIN_BPS = 2500;

    uint8 internal constant WATCH = 0;
    uint8 internal constant NEAR = 1;
    uint8 internal constant FAR = 2;

    address public immutable hub;
    uint256 public immutable loanChainId;
    uint256 public immutable cronTopic;
    /// @notice The cron that wakes a guard resting while some loan is in the middle band.
    uint256 public immutable nearSampleTopic;
    /// @notice The cron that wakes a guard resting while every loan is far from its line.
    uint256 public immutable farSampleTopic;

    // ------------------------------------------------------------------ configuration
    address public morpho;
    bytes32 public marketId;
    uint256 public lltv;
    /// @notice Turns a Chainlink answer into Morpho's oracle price (scaled by 1e36 and adjusted
    ///         for decimals), the factor Morpho's Chainlink oracle applies.
    uint256 public priceScale;
    address public feed;
    address public receiver;
    /// @notice Largest single rescue.
    uint128 public maxRescue;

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
    /// @notice True while subscribed to every price update; false while resting on a cron.
    bool public watching;
    /// @notice The cron a resting guard waits for; zero while watching.
    uint256 public restTopic;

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
    /// @notice The borrower's plan can release nothing more; their place is free for another.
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

    /// @notice Point the guard at one Morpho market, the Chainlink aggregator its oracle reads,
    ///         and the receiver, and subscribe. Configure it before anyone borrows in the market,
    ///         so it sees every event.
    function configure(Config calldata c) external onlyOwner {
        if (morpho != address(0)) revert AlreadyConfigured();
        morpho = c.morpho;
        marketId = c.marketId;
        lltv = c.lltv;
        priceScale = c.priceScale;
        receiver = c.receiver;
        // Every event of this market (its id is the first topic of each), nothing else of Morpho's.
        SYSTEM.subscribe(
            loanChainId, c.morpho, REACTIVE_IGNORE, uint256(c.marketId), REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        feed = c.feed;
        _watch();
        emit Watching(c.morpho, c.marketId, c.feed, c.receiver);
    }

    /// @notice Chainlink replaces the aggregator behind a feed from time to time; follow it.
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

    /// @notice Take back lREACT the guard holds for its own reactions, for example when it is
    ///         replaced. Draining it stops it reacting until anyone funds it again. Reserves
    ///         deposited on the system contract stay there.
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
    /// @dev Accepts a plan only if every payout will repay the borrower's loan on the loan's chain
    ///      (paid to the receiver there, with the borrower as payout data), and only if the
    ///      borrower opened it. A borrower has one plan and a newer one replaces it, so a plan
    ///      opened by anyone else could replace theirs with a smaller one, or be cancelled to
    ///      leave their loan unprotected while their reserve sits unused.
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
        if (!p.listed) {
            if (borrowers.length >= MAX_BORROWERS) {
                emit PlanIgnored(standingId, IGNORED_FULL);
                return;
            }
            p.listed = true;
            borrowers.push(borrower);
        }
        // The borrower's newer standing order replaces their plan; they can cancel the old one.
        p.standingId = standingId;
        p.remaining = uint128(s.amount);
        p.triggerBps = triggerBps;
        p.targetBps = targetBps;
        p.feeBps = s.feeBps;
        p.active = true;
        borrowerOf[standingId] = borrower;
        delete pausedUntil[borrower];
        emit PlanArmed(borrower, standingId, s.amount, triggerBps, targetBps);
        // A new plan may sit close to its line: listen to the price from now on.
        _watch();
        // No check here: Clearline accepts no release from inside this call, and the escrow is
        // not final yet. The next price update or loan event checks it.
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

    /// @dev Free a borrower's place once their plan can release nothing more and no rescue of
    ///      theirs is in flight, so the guard's places are reused rather than used up. A new plan
    ///      of theirs takes a place again.
    function _unlistIfDone(address borrower) internal {
        Plan storage p = plans[borrower];
        if (!p.listed || (p.active && p.remaining != 0) || rescues[borrower].orderId != bytes32(0)) return;
        p.listed = false;
        p.active = false;
        uint256 n = borrowers.length;
        for (uint256 i; i < n; ++i) {
            if (borrowers[i] == borrower) {
                borrowers[i] = borrowers[n - 1];
                borrowers.pop();
                break;
            }
        }
        emit PlanEnded(borrower);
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
            else if (restTopic != 0 && log.topic0 == restTopic) _watch(); // listen to the next price again
        } else if (log.chainId == loanChainId && from == feed) {
            if (topic0 == IChainlinkAggregator.AnswerUpdated.selector) {
                answer = int256(log.topic1);
                _checkAll();
                uint8 tier = _tier();
                if (tier != WATCH) _rest(tier == FAR ? farSampleTopic : nearSampleTopic);
            }
        } else if (log.chainId == loanChainId && from == morpho && bytes32(log.topic1) == marketId) {
            _onMorpho(topic0, log);
            // A loan event can bring a loan closer to its line while the guard rests: if it now
            // needs a closer look than the cron it rests on, listen to the next price.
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
            _checkOne(onBehalf);
        } else if (topic0 == IMorphoBlue.Repay.selector) {
            address onBehalf = _addr(log.topic3);
            (uint256 assets, uint256 shares) = abi.decode(log.data, (uint256, uint256));
            totalBorrowAssets = _floorSub(totalBorrowAssets, assets);
            totalBorrowShares = _floorSub(totalBorrowShares, shares);
            Loan storage l = loans[onBehalf];
            l.borrowShares = uint128(_floorSub(l.borrowShares, shares));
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

    /// @dev Start at most one rescue; if another loan is also under its line, tick every block
    ///      until all are under way. Who goes first rotates.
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

    /// @dev A loan event for one borrower: check that one, without scanning everyone.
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

    /// @dev Ask Clearline to pay what brings the loan back to its target health. The payout goes
    ///      out in this same transaction.
    function _start(address borrower) internal returns (bool) {
        Plan storage p = plans[borrower];
        (uint256 health, uint256 debt, uint256 maxBorrow) = _health(loans[borrower]);
        uint256 safeDebt = (maxBorrow * 10_000) / p.targetBps;
        // Gross up for Clearline's fee so what arrives is what the loan needs.
        uint256 amount = ((debt - safeDebt) * 10_000) / (10_000 - p.feeBps) + 1;
        if (amount > p.remaining) amount = p.remaining;
        if (amount > maxRescue) amount = maxRescue;
        try IClearlineHubRelease(hub).release(p.standingId, amount) returns (bytes32 orderId) {
            rescues[borrower] = Rescue({orderId: orderId, startedAt: uint64(block.timestamp)});
            p.remaining -= uint128(amount);
            emit RescueStarted(borrower, orderId, amount, health, debt);
            return true;
        } catch {
            // Not final yet, or cancelled: try again later.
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

    /// @dev Listen to every price update; stop the cron it rested on.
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

    /// @dev No loan is near its line: stop paying for each price update and look again on `topic`.
    function _rest(uint256 topic) internal {
        if (!watching) return;
        watching = false;
        _feedSubscription(false);
        restTopic = topic;
        SYSTEM.subscribe(block.chainid, CRON_SOURCE, topic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit WatchingChanged(false);
    }

    /// @dev How closely to follow the price (see WATCH_MARGIN_BPS). WATCH while anything needs
    ///      every update: a loan within WATCH_MARGIN_BPS of its line, a rescue in flight or
    ///      waiting, or no price known yet. NEAR while a loan is within FAR_MARGIN_BPS. FAR
    ///      otherwise, including when there is nothing to protect.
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

    /// @dev Health in bps as Morpho would compute it from what the guard has seen: 10_000 is the
    ///      liquidation line. Interest Morpho has not booked yet is not included.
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
