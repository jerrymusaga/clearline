// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {IClearlineCondition} from "./interfaces/IClearlineCondition.sol";
import {IClearlineSpoke} from "./interfaces/IClearlineSpoke.sol";
import {OrderLib} from "./libraries/OrderLib.sol";

/// @title ClearlineHub
/// @notice Reactive contract that drives every spoke: pays orders on their destination, settles or
///         refunds them on their origin, keeps the LP share ledger and releases standing orders.
/// @dev Order stages:
///        within the instant budget  Delivering -> Settling -> Settled
///        over it                    Delayed -> Confirming -> Delivering -> ...
///        unpaid by the deadline     Expiring -> Refunding -> Refunded
///      A cron runs while anything is in flight, to retry callbacks and move timed stages.
contract ClearlineHub is AbstractReactive, Ownable {
    enum Stage {
        None,
        Delayed,
        Delivering,
        Queued,
        Expiring,
        Settling,
        Refunding,
        Settled,
        Refunded,
        Stuck,
        WrittenOff,
        Confirming, // held order: asking the origin if its escrow still exists
        Dropped // escrow gone when asked; nothing was paid
    }

    struct Track {
        OrderLib.Order order;
        Stage stage;
        Stage stuckFrom;
        uint8 attempts;
        bool instant;
        uint64 openedAt;
        uint64 lastActionAt;
        uint64 releaseAt;
        address filler; // set if a solver paid; repaid from the escrow
    }

    struct LpRequest {
        uint256 chainId;
        address lp;
        uint256 requestId;
        uint256 shares; // taken from the LP's balance on request, burned on approval
        uint256 amount; // paid; set on approval
        uint256 fee; // set on approval; stays in the pool once the payout lands
        uint16 maxFeeBps;
        uint64 lastActionAt;
        uint64 queuedAt;
        uint8 attempts;
        bool acked;
        bool cancelling;
        bool open;
        bool waiting; // in its chain's _waitingLp line
    }

    /// @notice An unconfirmed deposit: counted in inventory, not in totalAssets, no shares yet.
    struct PendingDeposit {
        uint256 chainId;
        address lp;
        uint256 depositId;
        uint256 amount;
        uint64 seenAt;
        uint64 lastActionAt;
        uint8 attempts;
        bool open;
    }

    /// @notice A standing order: escrowed on its origin, released part by part by its condition.
    struct StandingTrack {
        uint256 originChainId;
        uint256 dstChainId;
        address owner;
        address recipient;
        address condition;
        uint16 feeBps;
        bool cancelled;
        bool confirmed; // origin confirmed the escrow; required to release
        uint8 attempts;
        uint64 lastActionAt;
        uint64 armedAt; // when the hub first saw it
        uint32 releases;
        uint128 remaining; //   may still be released
        uint128 refundTotal; // owed back to the owner since it was cancelled
        uint128 refundAcked; // confirmed refunded by the origin
        bytes payoutData;
    }

    /// @notice Token bucket limiting how much may be delivered before the origin deposit is final.
    struct Bucket {
        uint128 capacity;
        uint128 refillPerSecond;
        uint128 level;
        uint64 updatedAt;
    }

    // ------------------------------------------------------------------- constants
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint256 public constant CRON1_TOPIC = 0xf02d6ea5c22a71cffe930a4523fcb4f129be6c804db50e4202fb4e0b07ccb514;
    uint256 public constant CRON10_TOPIC = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;

    // Billed on gas used, not the limit; most callbacks may also drain queued payouts.
    uint64 public constant GAS_DELIVER = 800_000;
    uint64 public constant GAS_EXPIRE = 800_000;
    uint64 public constant GAS_SETTLE = 800_000;
    uint64 public constant GAS_REFUND = 300_000;
    uint64 public constant GAS_PAY_LP = 800_000;
    uint64 public constant GAS_SET_FEE = 200_000;
    uint64 public constant GAS_CONFIRM = 200_000;
    /// @notice Waiting withdrawals looked at, and approved, per `_serveWaiting` call (gas bound).
    uint256 public constant MAX_LP_STEPS = 8;
    uint256 public constant MAX_LP_APPROVALS = 1; // each payout landing serves the next
    /// @notice Deadline for a released part; unpaid, it returns to its standing order.
    uint64 public constant RELEASE_WINDOW = 5 minutes;
    /// @notice Gas cap on calls to a condition contract.
    uint256 public constant CONDITION_GAS = 250_000;

    /// @notice A chain holding exactly its even share of the pool's free liquidity has ratio 10_000.
    uint256 public constant BALANCED = 10_000;
    /// @notice Hysteresis on tier changes, so a pool on a boundary does not requote every order.
    uint256 public constant TIER_HYSTERESIS = 500;
    uint8 internal constant BASE_TIER = 1;

    /// @notice Live items serviced per cron tick (gas bound).
    uint256 public constant MAX_SWEEP = 6;
    /// @notice Slack after an order's deadline before the hub asks the destination to expire it.
    uint64 public constant EXPIRY_GRACE = 5 seconds;
    /// @notice Queued payouts are re-sent every NUDGE_FACTOR * retryAfter; nudges are not attempts.
    uint64 public constant NUDGE_FACTOR = 3;
    /// @notice An approved LP payout still queued after this is cancelled and its shares returned.
    uint64 public constant LP_QUEUE_TIMEOUT = 10 minutes;

    // ---------------------------------------------------------------------- config
    uint256 public cronTopic;
    bool public cronActive;
    uint64 public finalityDelay;
    uint64 public retryAfter;
    uint8 public maxAttempts;

    mapping(uint256 chainId => address spoke) public spokeOf;
    uint256[] public chains;
    mapping(uint256 dstChainId => Bucket) public budgets;
    /// @notice Set when a deposit from this chain turned out not to exist after it was paid for.
    ///         While set, every order from the chain waits `finalityDelay`.
    mapping(uint256 originChainId => bool) public instantHalted;

    /// @notice Fee in bps per tier, from "destination holds far more than its share" (cheapest)
    ///         to "destination nearly empty" (dearest). Tier 1 is the balanced, base fee.
    uint16[5] public feeSchedule;
    bool public repricing;
    uint64 public feeEpoch;
    /// @dev Tier last quoted for origin -> destination, stored as tier + 1 (0 = never quoted).
    mapping(uint256 originChainId => mapping(uint256 dstChainId => uint8)) internal _routeTier;

    // ---------------------------------------------------------------------- orders
    mapping(bytes32 orderId => Track) internal _tracks;
    mapping(bytes32 key => LpRequest) public lpRequests;
    bytes32[] internal _live;
    mapping(bytes32 key => uint256) internal _livePos; // index + 1
    uint256 public sweepCursor;

    // ------------------------------------------------------------------ LP ledger
    mapping(address lp => uint256) public sharesOf;
    uint256 public totalShares;
    /// @notice Free liquidity per chain as last reported by that chain's spoke.
    mapping(uint256 chainId => uint256) public inventory;
    /// @notice Payouts reported before the credit that funded them, as after missed events. The
    ///         next credit to the chain repays it first.
    mapping(uint256 chainId => uint256) public inventoryShortfall;
    uint256 public totalShortfall;
    /// @notice Deposits already seen; a spoke may announce one again.
    mapping(uint256 chainId => mapping(uint256 depositId => bool)) public depositCredited;
    /// @notice amountOut owed by each chain to orders that are open but not yet paid or expired.
    mapping(uint256 chainId => uint256) public committed;
    /// @notice Approved LP withdrawals not yet paid out.
    mapping(uint256 chainId => uint256) public lpReserved;
    uint256 public totalInventory;
    uint256 public totalLpReserved;
    mapping(bytes32 key => PendingDeposit) public pendingDeposits; // by depositKey()
    uint256 public totalPendingDeposits; // excluded from totalAssets
    mapping(uint256 chainId => bytes32[]) internal _waitingLp; // oldest first
    mapping(uint256 chainId => uint256) public waitingHead;
    mapping(uint256 chainId => uint256) public waitingCount;
    uint256 internal _lpSweepTurn;
    /// @notice Escrow owed to the pool by origin spokes for orders already paid on the destination.
    uint256 public pendingCredit;

    // -------------------------------------------------------------- standing orders
    mapping(bytes32 standingId => StandingTrack) internal _standings;
    /// @notice For an order released from a standing order: which one.
    mapping(bytes32 orderId => bytes32 standingId) public standingOf;
    /// @dev Set while a condition contract is being told something; it may not release then.
    bool internal _notifying;

    // ---------------------------------------------------------------------- events
    event SpokeRegistered(uint256 indexed chainId, address spoke);
    event BudgetSet(uint256 indexed dstChainId, uint128 capacity, uint128 refillPerSecond);
    event TimingSet(uint64 finalityDelay, uint64 retryAfter, uint8 maxAttempts);
    event CronSubscribed(bool active);
    event OrderTracked(
        bytes32 indexed orderId,
        uint256 indexed originChainId,
        uint256 indexed dstChainId,
        uint256 amountOut,
        bool instant
    );
    event StageChanged(bytes32 indexed orderId, Stage stage, uint8 attempt);
    event OrderStuck(bytes32 indexed orderId, Stage stage);
    event LogRejected(uint256 indexed chainId, bytes32 indexed orderId, uint8 reason);
    event SharesMinted(address indexed lp, uint256 indexed chainId, uint256 amount, uint256 shares);
    event DepositSeen(address indexed lp, uint256 indexed chainId, uint256 indexed depositId, uint256 amount);
    event DepositDropped(
        address indexed lp, uint256 indexed chainId, uint256 indexed depositId, uint256 amount
    );
    event WithdrawalWaiting(
        address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares
    );
    /// @param fee Kept by the pool.
    event WithdrawalApproved(
        address indexed lp,
        uint256 indexed chainId,
        uint256 indexed requestId,
        uint256 shares,
        uint256 amount,
        uint256 fee
    );
    event WithdrawalCancelled(
        address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares
    );
    /// @notice A confirmation ran out of retries; `kick` resumes it.
    event ConfirmStuck(bytes32 indexed key);
    event StandingConfirmed(bytes32 indexed standingId);
    event StandingDropped(bytes32 indexed standingId);
    event WithdrawalRejected(
        address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint8 reason
    );
    event WithdrawalClosed(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, bool paid);
    event LpRequestStuck(bytes32 indexed key);
    event OrderWrittenOff(bytes32 indexed orderId, uint256 amount);
    event InstantHalted(uint256 indexed originChainId, bytes32 indexed orderId);
    event InstantResumed(uint256 indexed originChainId);
    event FeeScheduleSet(uint16[5] feeBps);
    event StandingArmed(bytes32 indexed standingId, address indexed condition, address owner, uint256 amount);
    event StandingReleased(
        bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut
    );
    event StandingCancelled(bytes32 indexed standingId, uint256 refundTotal);
    event RouteRepriced(
        uint256 indexed originChainId, uint256 indexed dstChainId, uint16 feeBps, uint256 dstRatio
    );

    // ---------------------------------------------------------------------- errors
    error ZeroAddress();
    error AlreadyRegistered(uint256 chainId);
    error CronActive();
    error BadTiming();
    error NotStuck(bytes32 key);
    error BadSchedule();
    error WithdrawFailed();
    error NotCondition();
    error NotReleasable();

    uint8 internal constant REJECT_MALFORMED = 1;
    uint8 internal constant REJECT_SHARES = 2;

    constructor(uint64 finalityDelay_, uint64 retryAfter_, uint8 maxAttempts_, uint256 cronTopic_)
        payable
        Ownable(msg.sender)
    {
        _setTiming(finalityDelay_, retryAfter_, maxAttempts_);
        cronTopic = cronTopic_;
    }

    // =====================================================================================
    //                                    Reactive entry
    // =====================================================================================

    /// @notice Called by the Reactive Network system contract for every matching log.
    function react(LogRecord calldata log) external onlySystem {
        if (log.contractAddress == CRON_SOURCE) {
            if (log.chainId == block.chainid && log.topic0 == cronTopic) _sweep();
            return;
        }
        uint256 chainId = log.chainId;
        if (log.contractAddress == address(0) || spokeOf[chainId] != log.contractAddress) return;

        bytes32 topic0 = bytes32(log.topic0);
        bytes32 key = bytes32(log.topic1);
        if (topic0 == IClearlineSpoke.OrderOpened.selector) {
            _onOpened(chainId, key, log.data);
        } else if (topic0 == IClearlineSpoke.Delivered.selector) {
            _onDelivered(chainId, key, log.data);
        } else if (topic0 == IClearlineSpoke.Queued.selector) {
            _onQueued(chainId, key);
        } else if (topic0 == IClearlineSpoke.Expired.selector) {
            _onExpired(chainId, key);
        } else if (topic0 == IClearlineSpoke.Settled.selector) {
            _onSettled(chainId, key);
        } else if (topic0 == IClearlineSpoke.SettleRejected.selector) {
            _onSettleRejected(chainId, key);
        } else if (topic0 == IClearlineSpoke.Refunded.selector) {
            _onRefunded(chainId, key);
        } else if (topic0 == IClearlineSpoke.LiquidityDeposited.selector) {
            _onLiquidityDeposited(chainId, _addr(log.topic1), log.topic2, abi.decode(log.data, (uint256)));
        } else if (topic0 == IClearlineSpoke.WithdrawalRequested.selector) {
            (uint256 shares, uint16 maxFeeBps) = abi.decode(log.data, (uint256, uint16));
            _onWithdrawalRequested(chainId, _addr(log.topic1), log.topic2, shares, maxFeeBps);
        } else if (topic0 == IClearlineSpoke.WithdrawalCancelRequested.selector) {
            _onWithdrawalCancel(chainId, _addr(log.topic1), log.topic2);
        } else if (topic0 == IClearlineSpoke.Confirmed.selector) {
            (bool exists, address lp, uint256 amount) = abi.decode(log.data, (bool, address, uint256));
            uint8 kind = uint8(log.topic2);
            if (kind == OrderLib.CONFIRM_ORDER) {
                _onOrderConfirmed(chainId, key, exists);
            } else if (kind == OrderLib.CONFIRM_STANDING) {
                _onStandingConfirmed(chainId, key, exists);
            } else if (kind == OrderLib.CONFIRM_DEPOSIT) {
                _onDepositConfirmed(chainId, uint256(key), exists, lp, amount);
            }
        } else if (topic0 == IClearlineSpoke.LpPaid.selector) {
            _onLpPaid(chainId, log.topic2);
        } else if (topic0 == IClearlineSpoke.LpQueued.selector) {
            _onLpQueued(chainId, log.topic2);
        } else if (topic0 == IClearlineSpoke.LpPayoutFailed.selector) {
            _onLpPayoutFailed(chainId, log.topic2);
        } else if (topic0 == IClearlineSpoke.StandingOpened.selector) {
            _onStandingOpened(chainId, key, log.data);
        } else if (topic0 == IClearlineSpoke.StandingCancelRequested.selector) {
            _onStandingCancel(chainId, key);
        } else if (topic0 == IClearlineSpoke.StandingRefunded.selector) {
            (, uint256 total) = abi.decode(log.data, (uint256, uint256));
            StandingTrack storage st = _standings[key];
            if (st.originChainId == chainId && total > st.refundAcked) st.refundAcked = uint128(total);
        }
        // Anything else (admin events) falls through.
    }

    // =====================================================================================
    //                                   Order handlers
    // =====================================================================================

    function _onOpened(uint256 chainId, bytes32 orderId, bytes calldata data) internal {
        OrderLib.Order memory order = abi.decode(data, (OrderLib.Order));
        if (
            order.originChainId != chainId || order.originSpoke != spokeOf[chainId]
                || order.dstChainId == chainId || spokeOf[order.dstChainId] == address(0)
                || OrderLib.id(order) != orderId
        ) {
            emit LogRejected(chainId, orderId, REJECT_MALFORMED);
            return;
        }
        Track storage t = _tracks[orderId];
        if (t.stage != Stage.None && t.stage != Stage.Dropped) return; // duplicate log

        if (t.stage == Stage.Dropped) {
            // its escrow was included again after it was dropped: track it from scratch
            t.filler = address(0);
            t.stuckFrom = Stage.None;
            t.attempts = 0;
        }
        t.order = order;
        t.openedAt = uint64(block.timestamp);
        committed[order.dstChainId] += order.amountOut;
        _addLive(orderId);

        bool instant = !instantHalted[chainId] && _takeBudget(order.dstChainId, order.amountOut);
        t.instant = instant;
        emit OrderTracked(orderId, chainId, order.dstChainId, order.amountOut, instant);

        if (instant) {
            _advance(orderId, t, Stage.Delivering);
        } else {
            t.releaseAt = uint64(block.timestamp) + finalityDelay;
            _setStage(orderId, t, Stage.Delayed);
        }
        _ensureCron();
        _reprice();
    }

    function _onDelivered(uint256 chainId, bytes32 orderId, bytes calldata data) internal {
        Track storage t = _tracks[orderId];
        Stage s = t.stage;
        if (t.order.dstChainId != chainId) return;
        (, address filler) = abi.decode(data, (uint256, address));
        Stage e = s == Stage.Stuck ? t.stuckFrom : s; // where a stuck order stopped
        bool held = e == Stage.Delayed || e == Stage.Confirming;
        if (held && filler == address(0)) return; // only a solver can fill a held order
        if (!held && e != Stage.Delivering && e != Stage.Queued && e != Stage.Expiring) return;
        if (s == Stage.Stuck) _addLive(orderId);

        committed[chainId] -= t.order.amountOut;
        if (filler == address(0)) {
            _debitInventory(chainId, t.order.amountOut);
            pendingCredit += t.order.amount;
        } else {
            // the solver's money: inventory unchanged, the escrow repays the solver
            t.filler = filler;
        }
        _advance(orderId, t, Stage.Settling);
        if (filler != address(0)) {
            _reprice();
            _serveWaiting(chainId, MAX_LP_APPROVALS); // the liquidity promised to it is free
        }
        bytes32 sid = standingOf[orderId];
        if (sid != bytes32(0)) {
            StandingTrack storage st = _standings[sid];
            _notify(
                st.condition,
                abi.encodeCall(IClearlineCondition.onReleaseClosed, (sid, orderId, true, st.remaining))
            );
        }
    }

    function _onQueued(uint256 chainId, bytes32 orderId) internal {
        Track storage t = _tracks[orderId];
        if (t.order.dstChainId != chainId || t.stage != Stage.Delivering) return;
        _setStage(orderId, t, Stage.Queued);
    }

    function _onExpired(uint256 chainId, bytes32 orderId) internal {
        Track storage t = _tracks[orderId];
        Stage s = t.stage;
        if (t.order.dstChainId != chainId) return;
        if (s != Stage.Delivering && s != Stage.Queued && s != Stage.Expiring && s != Stage.Stuck) return;
        if (s == Stage.Stuck && t.stuckFrom != Stage.Delivering && t.stuckFrom != Stage.Expiring) return;
        if (s == Stage.Stuck) _addLive(orderId);

        committed[chainId] -= t.order.amountOut;
        bytes32 sid = standingOf[orderId];
        if (sid != bytes32(0)) {
            _returnRelease(orderId, t, sid);
        } else if (_pastDeadline(t)) {
            // expired early: the origin refunds only after the deadline, so the sweep sends it then
            _advance(orderId, t, Stage.Refunding);
        } else {
            _setStage(orderId, t, Stage.Refunding);
        }
        _reprice();
        _serveWaiting(chainId, MAX_LP_APPROVALS);
    }

    function _onSettled(uint256 chainId, bytes32 orderId) internal {
        Track storage t = _tracks[orderId];
        if (t.order.originChainId != chainId) return;
        bool writtenOff = t.stage == Stage.WrittenOff;
        if (
            t.stage != Stage.Settling && !(t.stage == Stage.Stuck && t.stuckFrom == Stage.Settling)
                && !writtenOff
        ) return;
        if (t.filler == address(0)) {
            _creditInventory(chainId, t.order.amount);
            // a written-off order already left pendingCredit
            if (!writtenOff) pendingCredit -= t.order.amount;
        }
        _setStage(orderId, t, Stage.Settled);
        _removeLive(orderId);
        _reprice();
        if (t.filler == address(0)) _serveWaiting(chainId, MAX_LP_APPROVALS);
    }

    /// @dev A paid order's escrow is missing: its deposit was reorganized away. The loss is
    ///      written off across all shares and instant payouts from that chain stop.
    function _onSettleRejected(uint256 chainId, bytes32 orderId) internal {
        Track storage t = _tracks[orderId];
        if (t.order.originChainId != chainId) return;
        if (t.stage != Stage.Settling && !(t.stage == Stage.Stuck && t.stuckFrom == Stage.Settling)) return;
        uint256 amount = t.filler == address(0) ? t.order.amount : 0; // a solver's loss is not the pool's
        pendingCredit -= amount;
        _setStage(orderId, t, Stage.WrittenOff);
        _removeLive(orderId);
        emit OrderWrittenOff(orderId, amount);
        if (!instantHalted[chainId]) {
            instantHalted[chainId] = true;
            emit InstantHalted(chainId, orderId);
        }
    }

    /// @dev A held order is paid only if its origin confirms the escrow.
    function _onOrderConfirmed(uint256 chainId, bytes32 orderId, bool exists) internal {
        Track storage t = _tracks[orderId];
        if (t.order.originChainId != chainId) return;
        bool stuck = t.stage == Stage.Stuck && t.stuckFrom == Stage.Confirming;
        if (t.stage != Stage.Confirming && !stuck) return;
        if (stuck) _addLive(orderId);
        if (exists) {
            _advance(orderId, t, Stage.Delivering);
            return;
        }
        committed[t.order.dstChainId] -= t.order.amountOut;
        _setStage(orderId, t, Stage.Dropped);
        _removeLive(orderId);
        _reprice();
        _serveWaiting(t.order.dstChainId, MAX_LP_APPROVALS);
    }

    function _onRefunded(uint256 chainId, bytes32 orderId) internal {
        Track storage t = _tracks[orderId];
        if (t.order.originChainId != chainId) return;
        if (t.stage != Stage.Refunding && !(t.stage == Stage.Stuck && t.stuckFrom == Stage.Refunding)) {
            return;
        }
        _setStage(orderId, t, Stage.Refunded);
        _removeLive(orderId);
    }

    // =====================================================================================
    //                                   Standing orders
    // =====================================================================================
    //
    // Escrowed on one chain and released to the other, in parts, by the condition contract the
    // owner named. Each release becomes an ordinary order.

    function _onStandingOpened(uint256 chainId, bytes32 standingId, bytes calldata data) internal {
        OrderLib.Standing memory s = abi.decode(data, (OrderLib.Standing));
        if (
            s.originChainId != chainId || s.originSpoke != spokeOf[chainId] || s.dstChainId == chainId
                || spokeOf[s.dstChainId] == address(0) || s.condition == address(0)
                || OrderLib.id(s) != standingId
        ) {
            emit LogRejected(chainId, standingId, REJECT_MALFORMED);
            return;
        }
        StandingTrack storage st = _standings[standingId];
        if (st.owner != address(0)) return; // announced again
        st.originChainId = chainId;
        st.dstChainId = s.dstChainId;
        st.owner = s.owner;
        st.recipient = s.recipient;
        st.condition = s.condition;
        st.feeBps = s.feeBps;
        st.armedAt = uint64(block.timestamp);
        st.remaining = uint128(s.amount);
        st.payoutData = s.payoutData;
        emit StandingArmed(standingId, s.condition, s.owner, s.amount);
        _notify(s.condition, abi.encodeCall(IClearlineCondition.onArmed, (standingId, s)));
        _addLive(standingId); // the sweep confirms it after finalityDelay
        _ensureCron();
    }

    /// @notice Called by the standing order's condition from its react(): pay `amount` to the
    ///         recipient. Reverts until the origin has confirmed the escrow.
    /// @return orderId The order this part travels as.
    function release(bytes32 standingId, uint256 amount) external returns (bytes32 orderId) {
        StandingTrack storage st = _standings[standingId];
        if (msg.sender != st.condition || msg.sender == address(0)) revert NotCondition();
        if (_notifying || st.cancelled || !st.confirmed || amount == 0 || amount > st.remaining) {
            revert NotReleasable();
        }

        OrderLib.Order memory o = OrderLib.Order({
            originChainId: st.originChainId,
            originSpoke: spokeOf[st.originChainId],
            dstChainId: st.dstChainId,
            nonce: OrderLib.releaseNonce(standingId, ++st.releases),
            sender: st.owner,
            recipient: st.recipient,
            amount: amount,
            amountOut: amount - (amount * st.feeBps) / 10_000,
            fillDeadline: uint64(block.timestamp) + RELEASE_WINDOW
        });
        orderId = OrderLib.id(o);
        st.remaining -= uint128(amount);
        standingOf[orderId] = standingId;

        Track storage t = _tracks[orderId];
        t.order = o;
        t.openedAt = uint64(block.timestamp);
        t.instant = true;
        committed[o.dstChainId] += o.amountOut;
        _addLive(orderId);
        emit OrderTracked(orderId, o.originChainId, o.dstChainId, o.amountOut, true);
        emit StandingReleased(standingId, orderId, amount, o.amountOut);
        _advance(orderId, t, Stage.Delivering);
        _ensureCron();
        _reprice();
    }

    /// @dev An unpaid part returns to the standing order, or to the owner if it was cancelled.
    function _returnRelease(bytes32 orderId, Track storage t, bytes32 sid) internal {
        StandingTrack storage st = _standings[sid];
        if (st.cancelled) {
            st.refundTotal += uint128(t.order.amount);
            _sendStandingRefund(sid, st);
        } else {
            st.remaining += uint128(t.order.amount);
        }
        _setStage(orderId, t, Stage.Refunded);
        _removeLive(orderId);
        _notify(
            st.condition,
            abi.encodeCall(IClearlineCondition.onReleaseClosed, (sid, orderId, false, st.remaining))
        );
    }

    function _onStandingCancel(uint256 chainId, bytes32 sid) internal {
        StandingTrack storage st = _standings[sid];
        if (st.originChainId != chainId || st.owner == address(0)) return;
        if (!st.cancelled) {
            st.cancelled = true;
            st.refundTotal += st.remaining;
            st.remaining = 0;
            emit StandingCancelled(sid, st.refundTotal);
            _notify(st.condition, abi.encodeCall(IClearlineCondition.onDisarmed, (sid)));
        }
        // a repeated request re-sends a lost refund
        _sendStandingRefund(sid, st);
    }

    function _sendStandingRefund(bytes32 sid, StandingTrack storage st) internal {
        if (st.refundAcked >= st.refundTotal) return;
        _callback(
            st.originChainId,
            abi.encodeCall(IClearlineSpoke.refundStanding, (address(0), sid, st.refundTotal)),
            GAS_REFUND
        );
    }

    /// @dev Capped gas, revert ignored; `release` is refused during the call.
    function _notify(address condition, bytes memory call_) internal {
        _notifying = true;
        uint256 gasCap = CONDITION_GAS;
        assembly ("memory-safe") {
            pop(call(gasCap, condition, 0, add(call_, 0x20), mload(call_), 0, 0))
        }
        _notifying = false;
    }

    function _onStandingConfirmed(uint256 chainId, bytes32 sid, bool exists) internal {
        StandingTrack storage st = _standings[sid];
        if (st.originChainId != chainId || st.confirmed || st.cancelled) return;
        _removeLive(sid);
        if (exists) {
            st.confirmed = true;
            emit StandingConfirmed(sid);
            _notify(st.condition, abi.encodeCall(IClearlineCondition.onConfirmed, (sid)));
            return;
        }
        // owed back, in case the escrow is included again and the owner cancels
        st.cancelled = true;
        st.refundTotal += st.remaining;
        st.remaining = 0;
        emit StandingDropped(sid);
        _notify(st.condition, abi.encodeCall(IClearlineCondition.onDisarmed, (sid)));
    }

    function standing(bytes32 standingId)
        external
        view
        returns (
            address owner,
            address condition,
            uint256 remaining,
            bool cancelled,
            uint64 armedAt,
            uint32 releases,
            bool confirmed
        )
    {
        StandingTrack storage st = _standings[standingId];
        return (st.owner, st.condition, st.remaining, st.cancelled, st.armedAt, st.releases, st.confirmed);
    }

    // =====================================================================================
    //                                     LP handlers
    // =====================================================================================

    function _onLiquidityDeposited(uint256 chainId, address lp, uint256 depositId, uint256 amount) internal {
        if (depositCredited[chainId][depositId]) return; // announced again
        depositCredited[chainId][depositId] = true;
        bytes32 key = depositKey(chainId, depositId);
        pendingDeposits[key] = PendingDeposit({
            chainId: chainId,
            lp: lp,
            depositId: depositId,
            amount: amount,
            seenAt: uint64(block.timestamp),
            lastActionAt: 0,
            attempts: 0,
            open: true
        });
        // usable for payouts on its own chain now; shares only after confirmation
        _creditInventory(chainId, amount);
        totalPendingDeposits += amount;
        _addLive(key);
        _ensureCron();
        emit DepositSeen(lp, chainId, depositId, amount);
        _reprice();
        _serveWaiting(chainId, MAX_LP_APPROVALS);
    }

    function _onDepositConfirmed(uint256 chainId, uint256 depositId, bool exists, address lp, uint256 amount)
        internal
    {
        bytes32 key = depositKey(chainId, depositId);
        PendingDeposit storage d = pendingDeposits[key];
        if (!d.open) return;
        d.open = false;
        _removeLive(key);
        if (!exists) {
            totalPendingDeposits -= d.amount;
            _debitInventory(chainId, d.amount);
            depositCredited[chainId][depositId] = false; // can be announced again if it reappears
            emit DepositDropped(d.lp, chainId, depositId, d.amount);
            _reprice();
            return;
        }
        // priced before it leaves totalPendingDeposits; the chain's lp and amount win
        uint256 shares = _toShares(amount);
        totalPendingDeposits -= d.amount;
        if (amount > d.amount) _creditInventory(chainId, amount - d.amount);
        else if (amount < d.amount) _debitInventory(chainId, d.amount - amount);
        sharesOf[lp] += shares;
        totalShares += shares;
        emit SharesMinted(lp, chainId, amount, shares);
        _reprice();
        if (amount > d.amount) _serveWaiting(chainId, MAX_LP_APPROVALS);
    }

    function _onWithdrawalRequested(
        uint256 chainId,
        address lp,
        uint256 requestId,
        uint256 shares,
        uint16 maxFeeBps
    ) internal {
        bytes32 key = lpRequestKey(chainId, requestId);
        if (lpRequests[key].lp != address(0)) return; // duplicate log
        // sharesOf <= totalShares, so the division below cannot be by zero
        if (shares == 0 || sharesOf[lp] < shares || (shares * totalAssets()) / totalShares == 0) {
            emit WithdrawalRejected(lp, chainId, requestId, REJECT_SHARES);
            return;
        }
        sharesOf[lp] -= shares;
        LpRequest storage r = lpRequests[key];
        r.chainId = chainId;
        r.lp = lp;
        r.requestId = requestId;
        r.shares = shares;
        r.maxFeeBps = maxFeeBps;
        r.open = true;
        r.waiting = true;
        // approved on the spot only if nobody is already waiting on this chain
        if (waitingCount[chainId] == 0) {
            uint8 result = _approveLp(key, r);
            if (result == APPROVED) _reprice();
            if (result != NO_ROOM) return;
        }
        _waitingLp[chainId].push(key);
        waitingCount[chainId]++;
        emit WithdrawalWaiting(lp, chainId, requestId, shares);
    }

    uint8 internal constant NO_ROOM = 0;
    uint8 internal constant APPROVED = 1;
    uint8 internal constant FEE_TOO_HIGH = 2;

    /// @dev If `available` covers the amount before the fee: burns the shares, reserves that amount
    ///      and sends `payLp`. If the fee is above the LP's limit, cancels and returns the shares.
    function _approveLp(bytes32 key, LpRequest storage r) internal returns (uint8) {
        (uint256 amount, uint256 fee, uint16 feeBps) = _quoteWithdrawal(r.chainId, r.shares);
        uint256 gross = amount + fee;
        if (amount == 0 || gross > available(r.chainId)) return NO_ROOM;
        if (feeBps > r.maxFeeBps) {
            r.waiting = false;
            r.open = false;
            sharesOf[r.lp] += r.shares;
            emit WithdrawalCancelled(r.lp, r.chainId, r.requestId, r.shares);
            return FEE_TOO_HIGH;
        }
        totalShares -= r.shares;
        r.amount = amount;
        r.fee = fee;
        r.waiting = false;
        r.attempts = 1;
        r.lastActionAt = uint64(block.timestamp);
        lpReserved[r.chainId] += gross;
        totalLpReserved += gross;
        _addLive(key);
        emit WithdrawalApproved(r.lp, r.chainId, r.requestId, r.shares, amount, fee);
        _callback(
            r.chainId,
            abi.encodeCall(IClearlineSpoke.payLp, (address(0), r.lp, r.requestId, amount)),
            GAS_PAY_LP
        );
        _ensureCron();
        return APPROVED;
    }

    /// @dev Approves waiting withdrawals that fit, oldest first; one that does not fit does not
    ///      hold up the rest. Called wherever `available(chainId)` can rise, and by the sweep.
    function _serveWaiting(uint256 chainId, uint256 maxApprovals) internal returns (uint256 approved) {
        if (waitingCount[chainId] == 0) return 0;
        bytes32[] storage line = _waitingLp[chainId];
        uint256 head = waitingHead[chainId];
        uint256 end = line.length;
        uint256 steps;
        while (head < end && steps < MAX_LP_STEPS && !lpRequests[line[head]].waiting) {
            ++head;
            ++steps;
        }
        waitingHead[chainId] = head;
        uint256 closed;
        for (uint256 i = head; i < end && steps < MAX_LP_STEPS && approved < maxApprovals; ++i) {
            ++steps;
            bytes32 key = line[i];
            LpRequest storage r = lpRequests[key];
            if (!r.waiting) continue;
            uint8 result = _approveLp(key, r);
            if (result == APPROVED) ++approved;
            if (result != NO_ROOM) ++closed;
        }
        waitingCount[chainId] -= closed;
        if (approved != 0) _reprice();
    }

    function _onWithdrawalCancel(uint256 chainId, address lp, uint256 requestId) internal {
        LpRequest storage r = lpRequests[lpRequestKey(chainId, requestId)];
        if (!r.waiting || r.lp != lp) return; // approved already: it is paid as usual
        r.waiting = false;
        r.open = false;
        waitingCount[chainId]--;
        sharesOf[lp] += r.shares;
        emit WithdrawalCancelled(lp, chainId, requestId, r.shares);
    }

    function _quoteWithdrawal(uint256 chainId, uint256 shares)
        internal
        view
        returns (uint256 amount, uint256 fee, uint16 feeBps)
    {
        if (totalShares == 0) return (0, 0, 0);
        uint256 gross = (shares * totalAssets()) / totalShares;
        feeBps = shares == totalShares ? 0 : withdrawalFeeBps(chainId); // no LP left to keep it
        fee = (gross * feeBps) / 10_000;
        amount = gross - fee;
    }

    function _onLpPaid(uint256 chainId, uint256 requestId) internal {
        bytes32 key = lpRequestKey(chainId, requestId);
        LpRequest storage r = lpRequests[key];
        if (!r.open || r.waiting) return;
        r.open = false;
        uint256 gross = r.amount + r.fee;
        _debitInventory(chainId, r.amount);
        lpReserved[chainId] -= gross;
        totalLpReserved -= gross;
        _removeLive(key);
        emit WithdrawalClosed(r.lp, chainId, requestId, true);
        _serveWaiting(chainId, MAX_LP_APPROVALS); // the fee stayed
    }

    function _onLpQueued(uint256 chainId, uint256 requestId) internal {
        LpRequest storage r = lpRequests[lpRequestKey(chainId, requestId)];
        if (!r.open || r.waiting || r.acked) return;
        r.acked = true;
        r.queuedAt = uint64(block.timestamp);
    }

    function _onLpPayoutFailed(uint256 chainId, uint256 requestId) internal {
        bytes32 key = lpRequestKey(chainId, requestId);
        LpRequest storage r = lpRequests[key];
        if (!r.open || r.waiting) return;
        r.open = false;
        uint256 gross = r.amount + r.fee; // nothing was paid, so the fee is not kept either
        uint256 shares = _toShares(gross); // priced while it is still excluded from totalAssets
        lpReserved[chainId] -= gross;
        totalLpReserved -= gross;
        sharesOf[r.lp] += shares;
        totalShares += shares;
        _removeLive(key);
        emit WithdrawalClosed(r.lp, chainId, requestId, false);
        _reprice();
        _serveWaiting(chainId, MAX_LP_APPROVALS);
    }

    // =====================================================================================
    //                                       Sweeper
    // =====================================================================================

    /// @dev One cron tick: service up to MAX_SWEEP live items, round-robin.
    function _sweep() internal {
        uint256 approved = chains.length == 0 ? 0 : _serveWaiting(chains[_lpSweepTurn++ % chains.length], 1);
        uint256 n = _live.length;
        if (n == 0) {
            _stopCron();
            return;
        }
        uint256 cursor = sweepCursor % n;
        uint256 budget = approved == 0 ? MAX_SWEEP : MAX_SWEEP - 2; // an approval costs about two items
        uint256 steps = n < budget ? n : budget;
        for (uint256 i; i < steps; ++i) {
            if (_live.length == 0) break;
            bytes32 key = _live[cursor];
            bool removed = _service(key);
            uint256 len = _live.length;
            if (len == 0) break;
            if (!removed) cursor = (cursor + 1) % len;
            else if (cursor >= len) cursor = 0;
        }
        sweepCursor = cursor;
    }

    /// @return removed True if the item left the live set.
    function _service(bytes32 key) internal returns (bool removed) {
        Track storage t = _tracks[key];
        uint64 nowTs = uint64(block.timestamp);
        if (t.stage == Stage.None) {
            if (lpRequests[key].open) return _serviceLp(key, nowTs);
            if (pendingDeposits[key].open) return _serviceDeposit(key, nowTs);
            if (_standings[key].owner != address(0)) return _serviceStanding(key, nowTs);
            _removeLive(key);
            return true;
        }

        Stage s = t.stage;
        bool stale = nowTs >= t.lastActionAt + retryAfter;
        bool pastDeadline = _pastDeadline(t);

        if (s == Stage.Delayed) {
            if (pastDeadline) _advance(key, t, Stage.Expiring);
            else if (nowTs >= t.releaseAt) _advance(key, t, Stage.Confirming);
        } else if (s == Stage.Confirming) {
            if (pastDeadline) _advance(key, t, Stage.Expiring);
            else if (stale) return _retry(key, t);
        } else if (s == Stage.Delivering) {
            if (pastDeadline) _advance(key, t, Stage.Expiring);
            else if (stale) return _retry(key, t);
        } else if (s == Stage.Queued) {
            if (pastDeadline) _advance(key, t, Stage.Expiring);
            else if (nowTs >= t.lastActionAt + NUDGE_FACTOR * retryAfter) _nudge(key, t);
        } else if (s == Stage.Refunding) {
            if (!pastDeadline) return false; // parked until the origin will accept the refund
            if (t.attempts == 0) _advance(key, t, Stage.Refunding);
            else if (stale) return _retry(key, t);
        } else if (s == Stage.Expiring || s == Stage.Settling) {
            if (stale) return _retry(key, t);
        }
        return false;
    }

    function _pastDeadline(Track storage t) internal view returns (bool) {
        return block.timestamp > uint256(t.order.fillDeadline) + EXPIRY_GRACE;
    }

    function _serviceLp(bytes32 key, uint64 nowTs) internal returns (bool) {
        LpRequest storage r = lpRequests[key];
        if (!r.open) return false;
        if (r.cancelling) {
            if (nowTs >= r.lastActionAt + retryAfter) _sendCancelLp(r, nowTs);
            return false;
        }
        if (r.acked) {
            if (nowTs >= r.queuedAt + LP_QUEUE_TIMEOUT) {
                r.cancelling = true;
                _sendCancelLp(r, nowTs);
            } else if (nowTs >= r.lastActionAt + NUDGE_FACTOR * retryAfter) {
                // queued on the spoke: nudge it
                r.lastActionAt = nowTs;
                _callback(
                    r.chainId,
                    abi.encodeCall(IClearlineSpoke.payLp, (address(0), r.lp, r.requestId, r.amount)),
                    GAS_PAY_LP
                );
            }
            return false;
        }
        if (nowTs < r.lastActionAt + retryAfter) return false;
        if (r.attempts >= maxAttempts) {
            _removeLive(key);
            emit LpRequestStuck(key);
            return true;
        }
        r.attempts++;
        r.lastActionAt = nowTs;
        _callback(
            r.chainId,
            abi.encodeCall(IClearlineSpoke.payLp, (address(0), r.lp, r.requestId, r.amount)),
            GAS_PAY_LP
        );
        return false;
    }

    /// @dev After `finalityDelay`, asks the deposit's chain to confirm it.
    function _serviceDeposit(bytes32 key, uint64 nowTs) internal returns (bool removed) {
        PendingDeposit storage d = pendingDeposits[key];
        uint8 step = _confirmStep(d.seenAt, d.attempts, d.lastActionAt, nowTs);
        if (step == CONFIRM_GIVE_UP) return _giveUpConfirm(key);
        if (step == CONFIRM_ASK) {
            d.attempts++;
            d.lastActionAt = nowTs;
            _askToConfirm(d.chainId, bytes32(d.depositId), OrderLib.CONFIRM_DEPOSIT);
        }
        return false;
    }

    /// @dev After `finalityDelay`, asks the origin to confirm the standing escrow.
    function _serviceStanding(bytes32 sid, uint64 nowTs) internal returns (bool removed) {
        StandingTrack storage st = _standings[sid];
        if (st.confirmed || st.cancelled) {
            _removeLive(sid);
            return true;
        }
        uint8 step = _confirmStep(st.armedAt, st.attempts, st.lastActionAt, nowTs);
        if (step == CONFIRM_GIVE_UP) return _giveUpConfirm(sid);
        if (step == CONFIRM_ASK) {
            st.attempts++;
            st.lastActionAt = nowTs;
            _askToConfirm(st.originChainId, sid, OrderLib.CONFIRM_STANDING);
        }
        return false;
    }

    uint8 internal constant CONFIRM_WAIT = 0;
    uint8 internal constant CONFIRM_ASK = 1;
    uint8 internal constant CONFIRM_GIVE_UP = 2;

    function _confirmStep(uint64 seenAt, uint8 attempts, uint64 lastActionAt, uint64 nowTs)
        internal
        view
        returns (uint8)
    {
        if (nowTs < seenAt + finalityDelay) return CONFIRM_WAIT;
        if (attempts != 0 && nowTs < lastActionAt + retryAfter) return CONFIRM_WAIT;
        return attempts >= maxAttempts ? CONFIRM_GIVE_UP : CONFIRM_ASK;
    }

    function _askToConfirm(uint256 chainId, bytes32 key, uint8 kind) internal {
        _callback(chainId, abi.encodeCall(IClearlineSpoke.confirm, (address(0), key, kind)), GAS_CONFIRM);
    }

    function _giveUpConfirm(bytes32 key) internal returns (bool removed) {
        _removeLive(key);
        emit ConfirmStuck(key);
        return true;
    }

    function _sendCancelLp(LpRequest storage r, uint64 nowTs) internal {
        r.lastActionAt = nowTs;
        _callback(
            r.chainId,
            abi.encodeCall(IClearlineSpoke.cancelLp, (address(0), r.lp, r.requestId, r.amount)),
            GAS_PAY_LP
        );
    }

    /// @dev Re-send deliver for a queued order without touching its attempt count.
    function _nudge(bytes32 orderId, Track storage t) internal {
        t.lastActionAt = uint64(block.timestamp);
        OrderLib.Order memory o = t.order;
        _callback(o.dstChainId, _deliverCall(orderId, o), GAS_DELIVER);
    }

    /// @dev `deliver`, or `deliverWithData` for a part of a standing order that carries payout data.
    function _deliverCall(bytes32 orderId, OrderLib.Order memory o) internal view returns (bytes memory) {
        bytes32 sid = standingOf[orderId];
        if (sid != bytes32(0)) {
            bytes memory data = _standings[sid].payoutData;
            if (data.length != 0) {
                return abi.encodeCall(IClearlineSpoke.deliverWithData, (address(0), o, data));
            }
        }
        return abi.encodeCall(IClearlineSpoke.deliver, (address(0), o));
    }

    function _retry(bytes32 orderId, Track storage t) internal returns (bool removed) {
        if (t.attempts >= maxAttempts) {
            t.stuckFrom = t.stage;
            _setStage(orderId, t, Stage.Stuck);
            _removeLive(orderId);
            emit OrderStuck(orderId, t.stuckFrom);
            return true;
        }
        _advance(orderId, t, t.stage);
        return false;
    }

    // =====================================================================================
    //                                 Stage transitions
    // =====================================================================================

    /// @dev Moves to `next` (resetting attempts if the stage changed) and sends its callback.
    function _advance(bytes32 orderId, Track storage t, Stage next) internal {
        if (t.stage != next) t.attempts = 0;
        t.attempts++;
        t.lastActionAt = uint64(block.timestamp);
        if (t.stage != next) t.stage = next;
        emit StageChanged(orderId, next, t.attempts);

        OrderLib.Order memory o = t.order;
        if (next == Stage.Delivering) {
            _callback(o.dstChainId, _deliverCall(orderId, o), GAS_DELIVER);
        } else if (next == Stage.Confirming) {
            _askToConfirm(o.originChainId, orderId, OrderLib.CONFIRM_ORDER);
        } else if (next == Stage.Expiring) {
            _callback(o.dstChainId, abi.encodeCall(IClearlineSpoke.expire, (address(0), o)), GAS_EXPIRE);
        } else if (next == Stage.Settling) {
            bytes32 sid = standingOf[orderId];
            _callback(
                o.originChainId,
                sid == bytes32(0)
                    ? abi.encodeCall(IClearlineSpoke.settle, (address(0), orderId, t.filler))
                    : abi.encodeCall(IClearlineSpoke.settleRelease, (address(0), sid, orderId, o.amount)),
                GAS_SETTLE
            );
        } else if (next == Stage.Refunding) {
            _callback(
                o.originChainId, abi.encodeCall(IClearlineSpoke.refund, (address(0), orderId)), GAS_REFUND
            );
        }
    }

    /// @dev Stage change without a callback (Delayed, Queued, terminal stages, Stuck).
    function _setStage(bytes32 orderId, Track storage t, Stage next) internal {
        if (t.stage != next) t.attempts = 0;
        t.stage = next;
        t.lastActionAt = uint64(block.timestamp);
        emit StageChanged(orderId, next, t.attempts);
    }

    function _callback(uint256 chainId, bytes memory payload, uint64 gasLimit) internal {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: chainId, recipient: spokeOf[chainId], gasLimit: gasLimit, payload: payload
            })
        );
    }

    // =====================================================================================
    //                                   Budget and cron
    // =====================================================================================

    function _takeBudget(uint256 dstChainId, uint256 amount) internal returns (bool) {
        Bucket storage b = budgets[dstChainId];
        uint256 level = _bucketLevel(b);
        b.updatedAt = uint64(block.timestamp);
        if (amount > level) {
            b.level = uint128(level);
            return false;
        }
        b.level = uint128(level - amount);
        return true;
    }

    function _bucketLevel(Bucket storage b) internal view returns (uint256) {
        uint256 refill = (block.timestamp - b.updatedAt) * b.refillPerSecond;
        uint256 level = uint256(b.level) + refill;
        return level > b.capacity ? b.capacity : level;
    }

    /// @dev Requotes every route whose destination changed inventory tier.
    function _reprice() internal {
        if (!repricing) return;
        uint256 total = _totalAvailable();
        if (total == 0) return;
        uint256 n = chains.length;
        for (uint256 i; i < n; ++i) {
            uint256 dst = chains[i];
            uint256 ratio = _ratioOf(dst, total);
            for (uint256 j; j < n; ++j) {
                if (j != i) _requote(chains[j], dst, ratio);
            }
        }
    }

    function _totalAvailable() internal view returns (uint256 total) {
        for (uint256 i; i < chains.length; ++i) {
            total += available(chains[i]);
        }
    }

    /// @dev BALANCED (10_000) when the chain holds exactly its even share of the free liquidity.
    function _ratioOf(uint256 chainId, uint256 total) internal view returns (uint256) {
        return (available(chainId) * chains.length * BALANCED) / total;
    }

    function _requote(uint256 origin, uint256 dst, uint256 ratio) internal {
        uint8 stored = _routeTier[origin][dst];
        uint8 current = stored == 0 ? BASE_TIER : stored - 1;
        uint8 tier = _tierOf(ratio);
        if (tier == current) return;
        // Only move once the ratio is clearly inside the new tier.
        if (tier > current) {
            tier = _tierOf(ratio + TIER_HYSTERESIS);
            if (tier <= current) return;
        } else {
            tier = _tierOf(ratio > TIER_HYSTERESIS ? ratio - TIER_HYSTERESIS : 0);
            if (tier >= current) return;
        }
        _routeTier[origin][dst] = tier + 1;
        uint16 fee = feeSchedule[tier];
        emit RouteRepriced(origin, dst, fee, ratio);
        _callback(
            origin,
            abi.encodeCall(IClearlineSpoke.setRouteFee, (address(0), dst, fee, ++feeEpoch)),
            GAS_SET_FEE
        );
    }

    /// @dev Tier 0: destination holds 1.5x its share or more. Tier 4: under a quarter of it.
    function _tierOf(uint256 ratio) internal pure returns (uint8) {
        if (ratio >= 15_000) return 0;
        if (ratio >= 8000) return 1;
        if (ratio >= 5000) return 2;
        if (ratio >= 2500) return 3;
        return 4;
    }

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

    // =====================================================================================
    //                                    Bookkeeping
    // =====================================================================================

    function _creditInventory(uint256 chainId, uint256 amount) internal {
        uint256 owed = inventoryShortfall[chainId];
        if (owed != 0) {
            uint256 repay = amount > owed ? owed : amount;
            inventoryShortfall[chainId] = owed - repay;
            totalShortfall -= repay;
            amount -= repay;
        }
        inventory[chainId] += amount;
        totalInventory += amount;
    }

    /// @dev Saturating: the spoke is the source of truth, the hub's figure is an estimate.
    function _debitInventory(uint256 chainId, uint256 amount) internal {
        uint256 have = inventory[chainId];
        uint256 take = amount > have ? have : amount;
        if (take != amount) {
            inventoryShortfall[chainId] += amount - take;
            totalShortfall += amount - take;
        }
        inventory[chainId] = have - take;
        totalInventory -= take;
    }

    function _toShares(uint256 amount) internal view returns (uint256) {
        uint256 assets = totalAssets();
        if (totalShares == 0 || assets == 0) return amount;
        return (amount * totalShares) / assets;
    }

    function _addLive(bytes32 key) internal {
        if (_livePos[key] != 0) return;
        _live.push(key);
        _livePos[key] = _live.length;
    }

    function _removeLive(bytes32 key) internal {
        uint256 pos = _livePos[key];
        if (pos == 0) return;
        uint256 last = _live.length;
        if (pos != last) {
            bytes32 moved = _live[last - 1];
            _live[pos - 1] = moved;
            _livePos[moved] = pos;
        }
        _live.pop();
        delete _livePos[key];
    }

    function _addr(uint256 topic) internal pure returns (address) {
        return address(uint160(topic));
    }

    function _setTiming(uint64 finalityDelay_, uint64 retryAfter_, uint8 maxAttempts_) internal {
        if (retryAfter_ == 0 || maxAttempts_ == 0) revert BadTiming();
        finalityDelay = finalityDelay_;
        retryAfter = retryAfter_;
        maxAttempts = maxAttempts_;
        emit TimingSet(finalityDelay_, retryAfter_, maxAttempts_);
    }

    // =====================================================================================
    //                                        Admin
    // =====================================================================================

    /// @notice Register a spoke and subscribe to every event it emits.
    function registerSpoke(uint256 chainId, address spoke) external onlyOwner {
        if (spoke == address(0)) revert ZeroAddress();
        if (spokeOf[chainId] != address(0)) revert AlreadyRegistered(chainId);
        spokeOf[chainId] = spoke;
        chains.push(chainId);
        SYSTEM.subscribe(chainId, spoke, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit SpokeRegistered(chainId, spoke);
    }

    /// @notice Instant-delivery allowance into `dstChainId`: up to `capacity` at once, refilling
    ///         at `refillPerSecond`. Orders above the remaining allowance wait `finalityDelay`.
    function setBudget(uint256 dstChainId, uint128 capacity, uint128 refillPerSecond) external onlyOwner {
        budgets[dstChainId] = Bucket({
            capacity: capacity,
            refillPerSecond: refillPerSecond,
            level: capacity,
            updatedAt: uint64(block.timestamp)
        });
        emit BudgetSet(dstChainId, capacity, refillPerSecond);
    }

    function setTiming(uint64 finalityDelay_, uint64 retryAfter_, uint8 maxAttempts_) external onlyOwner {
        _setTiming(finalityDelay_, retryAfter_, maxAttempts_);
    }

    function setCronTopic(uint256 topic) external onlyOwner {
        if (cronActive) revert CronActive();
        cronTopic = topic;
    }

    /// @notice Resume an order or LP payout that ran out of retries.
    function kick(bytes32 key) external onlyOwner {
        Track storage t = _tracks[key];
        if (t.stage == Stage.Stuck) {
            Stage resumeAt = t.stuckFrom;
            t.stage = resumeAt;
            t.attempts = 0;
            t.lastActionAt = 0; // retried on the next tick
            emit StageChanged(key, resumeAt, 0);
        } else if (pendingDeposits[key].open) {
            if (_livePos[key] != 0) revert NotStuck(key);
            pendingDeposits[key].attempts = 0;
        } else if (_standings[key].owner != address(0)) {
            StandingTrack storage st = _standings[key];
            if (st.confirmed || st.cancelled || _livePos[key] != 0) revert NotStuck(key);
            st.attempts = 0;
        } else {
            LpRequest storage r = lpRequests[key];
            if (!r.open || r.waiting || _livePos[key] != 0) revert NotStuck(key);
            r.attempts = 0;
            r.lastActionAt = 0;
        }
        _addLive(key);
        _ensureCron();
    }

    /// @notice Write off a paid order whose settlement ran out of retries (its deposit was
    ///         reorganized away), spreading the loss across all shares.
    function writeOff(bytes32 orderId) external onlyOwner {
        Track storage t = _tracks[orderId];
        if (t.stage != Stage.Stuck || t.stuckFrom != Stage.Settling) revert NotStuck(orderId);
        uint256 amount = t.filler == address(0) ? t.order.amount : 0; // a solver's loss is not the pool's
        pendingCredit -= amount;
        _setStage(orderId, t, Stage.WrittenOff);
        emit OrderWrittenOff(orderId, amount);
    }

    /// @notice Turn instant delivery back on for deposits from `originChainId` after a halt.
    function resumeInstant(uint256 originChainId) external onlyOwner {
        instantHalted[originChainId] = false;
        emit InstantResumed(originChainId);
    }

    /// @notice Ask the origin again to settle a written-off order, in case its deposit was re-included.
    function retrySettle(bytes32 orderId) external onlyOwner {
        Track storage t = _tracks[orderId];
        if (t.stage != Stage.WrittenOff) revert NotStuck(orderId);
        _callback(
            t.order.originChainId,
            abi.encodeCall(IClearlineSpoke.settle, (address(0), orderId, t.filler)),
            GAS_SETTLE
        );
    }

    /// @notice Turn on inventory pricing. `feeBps[1]` is the balanced fee; fees may not fall
    ///         as tiers get scarcer.
    function setFeeSchedule(uint16[5] calldata feeBps) external onlyOwner {
        for (uint256 i = 1; i < 5; ++i) {
            if (feeBps[i] < feeBps[i - 1]) revert BadSchedule();
        }
        feeSchedule = feeBps;
        repricing = true;
        emit FeeScheduleSet(feeBps);
        _reprice();
    }

    /// @notice Withdraw the hub's own lREACT; it never holds user or LP tokens.
    function withdrawReact(uint256 amount) external onlyOwner {
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert WithdrawFailed();
    }

    /// @notice Settle any debt with the system contract. Anyone may restart the hub.
    function coverDebt() external {
        _coverDebt();
    }

    // =====================================================================================
    //                                        Views
    // =====================================================================================

    function trackOf(bytes32 orderId) external view returns (Track memory) {
        return _tracks[orderId];
    }

    function lpRequestOf(bytes32 key) external view returns (LpRequest memory) {
        return lpRequests[key];
    }

    function stageOf(bytes32 orderId) external view returns (Stage) {
        return _tracks[orderId].stage;
    }

    /// @notice Fee tier last quoted for orders from `originChainId` to `dstChainId` (1 = balanced).
    function routeTier(uint256 originChainId, uint256 dstChainId) external view returns (uint8) {
        uint8 stored = _routeTier[originChainId][dstChainId];
        return stored == 0 ? BASE_TIER : stored - 1;
    }

    function liveCount() external view returns (uint256) {
        return _live.length;
    }

    function chainCount() external view returns (uint256) {
        return chains.length;
    }

    /// @notice Inventory plus escrow owed for paid orders, less reserved withdrawals, shortfall
    ///         and unconfirmed deposits.
    function totalAssets() public view returns (uint256) {
        uint256 held = totalInventory + pendingCredit;
        uint256 owed = totalLpReserved + totalShortfall + totalPendingDeposits;
        return held > owed ? held - owed : 0;
    }

    /// @notice Fee on an LP withdrawal paid on `chainId`: what a transfer into it pays now.
    function withdrawalFeeBps(uint256 chainId) public view returns (uint16) {
        uint8 tier = BASE_TIER;
        for (uint256 i; i < chains.length; ++i) {
            uint8 stored = _routeTier[chains[i]][chainId]; // the tier transfers into it are quoted
            if (stored != 0 && stored - 1 > tier) tier = stored - 1;
        }
        return feeSchedule[tier];
    }

    /// @notice What `shares` would pay out on `chainId` now, and the fee taken.
    function previewWithdraw(uint256 chainId, uint256 shares)
        external
        view
        returns (uint256 amount, uint256 fee)
    {
        (amount, fee,) = _quoteWithdrawal(chainId, shares);
    }

    function depositKey(uint256 chainId, uint256 depositId) public pure returns (bytes32) {
        return keccak256(abi.encode("clearline.deposit", chainId, depositId));
    }

    /// @notice Liquidity on `chainId` that is not promised to pending orders or withdrawals.
    function available(uint256 chainId) public view returns (uint256) {
        uint256 busy = committed[chainId] + lpReserved[chainId];
        uint256 inv = inventory[chainId];
        return inv > busy ? inv - busy : 0;
    }

    function previewRedeem(uint256 shares) external view returns (uint256) {
        return totalShares == 0 ? 0 : (shares * totalAssets()) / totalShares;
    }

    function budgetLevel(uint256 dstChainId) external view returns (uint256) {
        return _bucketLevel(budgets[dstChainId]);
    }

    function lpRequestKey(uint256 chainId, uint256 requestId) public pure returns (bytes32) {
        return keccak256(abi.encode("clearline.lp", chainId, requestId));
    }
}
