// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {IClearlineSpoke} from "./interfaces/IClearlineSpoke.sol";
import {OrderLib} from "./libraries/OrderLib.sol";

/// @title ClearlineHubBase
/// @notice The hub's state, types and events, and the helpers both halves use. ClearlineHub and
///         ClearlineHubModule inherit it, so they share one storage layout: the module's code runs
///         on the hub's storage through delegatecall.
abstract contract ClearlineHubBase is AbstractReactive, Ownable {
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
    uint64 internal constant GAS_DELIVER = 800_000;
    uint64 internal constant GAS_EXPIRE = 800_000;
    uint64 internal constant GAS_SETTLE = 800_000;
    uint64 internal constant GAS_REFUND = 300_000;
    uint64 internal constant GAS_PAY_LP = 800_000;
    uint64 internal constant GAS_SET_FEE = 200_000;
    uint64 internal constant GAS_CONFIRM = 200_000;
    /// @notice Waiting withdrawals looked at, and approved, per `_serveWaiting` call (gas bound).
    uint256 internal constant MAX_LP_STEPS = 8;
    uint256 internal constant MAX_LP_APPROVALS = 1; // each payout landing serves the next
    /// @notice Deadline for a released part; unpaid, it returns to its standing order.
    uint64 public constant RELEASE_WINDOW = 5 minutes;
    /// @notice Gas cap on calls to a condition contract.
    uint256 internal constant CONDITION_GAS = 250_000;

    /// @notice A chain holding exactly its even share of the pool's free liquidity has ratio 10_000.
    uint256 internal constant BALANCED = 10_000;
    /// @notice Hysteresis on tier changes, so a pool on a boundary does not requote every order.
    uint256 internal constant TIER_HYSTERESIS = 500;
    uint8 internal constant BASE_TIER = 1;

    /// @notice Live items serviced per cron tick (gas bound).
    uint256 internal constant MAX_SWEEP = 6;
    /// @notice Slack after an order's deadline before the hub asks the destination to expire it.
    uint64 internal constant EXPIRY_GRACE = 5 seconds;
    /// @notice Queued payouts are re-sent every NUDGE_FACTOR * retryAfter; nudges are not attempts.
    uint64 internal constant NUDGE_FACTOR = 3;
    /// @notice An approved LP payout still queued after this is cancelled and its shares returned.
    uint64 internal constant LP_QUEUE_TIMEOUT = 10 minutes;

    // ---------------------------------------------------------------------- config
    uint256 internal _cronTopic;
    bool internal _cronActive;
    uint64 internal _finalityDelay;
    uint64 internal _retryAfter;
    uint8 internal _maxAttempts;

    mapping(uint256 chainId => address spoke) internal _spokeOf;
    uint256[] internal _chains;
    mapping(uint256 dstChainId => Bucket) internal _budgets;
    /// @notice Set when a deposit from this chain turned out not to exist after it was paid for.
    ///         While set, every order from the chain waits `finalityDelay`.
    mapping(uint256 originChainId => bool) internal _instantHalted;

    /// @notice Fee in bps per tier, from "destination holds far more than its share" (cheapest)
    ///         to "destination nearly empty" (dearest). Tier 1 is the balanced, base fee.
    uint16[5] internal _feeSchedule;
    bool internal _repricing;
    uint64 internal _feeEpoch;
    /// @dev Tier last quoted for origin -> destination, stored as tier + 1 (0 = never quoted).
    mapping(uint256 originChainId => mapping(uint256 dstChainId => uint8)) internal _routeTier;

    // ---------------------------------------------------------------------- orders
    mapping(bytes32 orderId => Track) internal _tracks;
    mapping(bytes32 key => LpRequest) internal _lpRequests;
    bytes32[] internal _live;
    mapping(bytes32 key => uint256) internal _livePos; // index + 1
    uint256 internal _sweepCursor;

    // ------------------------------------------------------------------ LP ledger
    mapping(address lp => uint256) internal _sharesOf;
    uint256 internal _totalShares;
    /// @notice Free liquidity per chain as last reported by that chain's spoke.
    mapping(uint256 chainId => uint256) internal _inventory;
    /// @notice Payouts reported before the credit that funded them, as after missed events. The
    ///         next credit to the chain repays it first.
    mapping(uint256 chainId => uint256) internal _inventoryShortfall;
    uint256 internal _totalShortfall;
    /// @notice Deposits already seen; a spoke may announce one again.
    mapping(uint256 chainId => mapping(uint256 depositId => bool)) internal _depositCredited;
    /// @notice amountOut owed by each chain to orders that are open but not yet paid or expired.
    mapping(uint256 chainId => uint256) internal _committed;
    /// @notice Approved LP withdrawals not yet paid out.
    mapping(uint256 chainId => uint256) internal _lpReserved;
    uint256 internal _totalInventory;
    uint256 internal _totalLpReserved;
    mapping(bytes32 key => PendingDeposit) internal _pendingDeposits; // by depositKey()
    uint256 internal _totalPendingDeposits; // excluded from totalAssets
    mapping(uint256 chainId => bytes32[]) internal _waitingLp; // oldest first
    mapping(uint256 chainId => uint256) internal _waitingHead;
    mapping(uint256 chainId => uint256) internal _waitingCount;
    uint256 internal _lpSweepTurn;
    /// @notice Escrow owed to the pool by origin spokes for orders already paid on the destination.
    uint256 internal _pendingCredit;

    // -------------------------------------------------------------- standing orders
    mapping(bytes32 standingId => StandingTrack) internal _standings;
    /// @notice For an order released from a standing order: which one.
    mapping(bytes32 orderId => bytes32 standingId) internal _standingOf;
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
    /// @notice The condition ended the order; `refundTotal` goes back to the owner.
    event StandingReturned(bytes32 indexed standingId, uint256 refundTotal);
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

    // =====================================================================================
    //                                    Shared helpers
    // =====================================================================================

    function _callback(uint256 chainId, bytes memory payload, uint64 gasLimit) internal {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: chainId, recipient: _spokeOf[chainId], gasLimit: gasLimit, payload: payload
            })
        );
    }

    /// @dev Stage change without a callback (Delayed, Queued, terminal stages, Stuck).
    function _setStage(bytes32 orderId, Track storage t, Stage next) internal {
        if (t.stage != next) t.attempts = 0;
        t.stage = next;
        t.lastActionAt = uint64(block.timestamp);
        emit StageChanged(orderId, next, t.attempts);
    }

    /// @dev Requotes every route whose destination changed inventory tier.
    function _reprice() internal {
        if (!_repricing) return;
        uint256 total = _totalAvailable();
        if (total == 0) return;
        uint256 n = _chains.length;
        for (uint256 i; i < n; ++i) {
            uint256 dst = _chains[i];
            uint256 ratio = _ratioOf(dst, total);
            for (uint256 j; j < n; ++j) {
                if (j != i) _requote(_chains[j], dst, ratio);
            }
        }
    }

    function _totalAvailable() internal view returns (uint256 total) {
        for (uint256 i; i < _chains.length; ++i) {
            total += _available(_chains[i]);
        }
    }

    /// @dev BALANCED (10_000) when the chain holds exactly its even share of the free liquidity.
    function _ratioOf(uint256 chainId, uint256 total) internal view returns (uint256) {
        return (_available(chainId) * _chains.length * BALANCED) / total;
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
        uint16 fee = _feeSchedule[tier];
        emit RouteRepriced(origin, dst, fee, ratio);
        _callback(
            origin,
            abi.encodeCall(IClearlineSpoke.setRouteFee, (address(0), dst, fee, ++_feeEpoch)),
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
        if (_cronActive) return;
        _cronActive = true;
        SYSTEM.subscribe(
            block.chainid, CRON_SOURCE, _cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        emit CronSubscribed(true);
    }

    function _stopCron() internal {
        if (!_cronActive) return;
        _cronActive = false;
        SYSTEM.unsubscribe(
            block.chainid, CRON_SOURCE, _cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        emit CronSubscribed(false);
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

    function _setTiming(uint64 finalityDelay_, uint64 retryAfter_, uint8 maxAttempts_) internal {
        if (retryAfter_ == 0 || maxAttempts_ == 0) revert BadTiming();
        _finalityDelay = finalityDelay_;
        _retryAfter = retryAfter_;
        _maxAttempts = maxAttempts_;
        emit TimingSet(finalityDelay_, retryAfter_, maxAttempts_);
    }

    function _bucketLevel(Bucket storage b) internal view returns (uint256) {
        uint256 refill = (block.timestamp - b.updatedAt) * b.refillPerSecond;
        uint256 level = uint256(b.level) + refill;
        return level > b.capacity ? b.capacity : level;
    }

    function _quoteWithdrawal(uint256 chainId, uint256 shares)
        internal
        view
        returns (uint256 amount, uint256 fee, uint16 feeBps)
    {
        if (_totalShares == 0) return (0, 0, 0);
        uint256 gross = (shares * _totalAssets()) / _totalShares;
        feeBps = shares == _totalShares ? 0 : _withdrawalFeeBps(chainId); // no LP left to keep it
        fee = (gross * feeBps) / 10_000;
        amount = gross - fee;
    }

    /// @notice Inventory plus escrow owed for paid orders, less reserved withdrawals, shortfall
    ///         and unconfirmed deposits.
    function _totalAssets() internal view returns (uint256) {
        uint256 held = _totalInventory + _pendingCredit;
        uint256 owed = _totalLpReserved + _totalShortfall + _totalPendingDeposits;
        return held > owed ? held - owed : 0;
    }

    /// @notice Liquidity on `chainId` that is not promised to pending orders or withdrawals.
    function _available(uint256 chainId) internal view returns (uint256) {
        uint256 busy = _committed[chainId] + _lpReserved[chainId];
        uint256 inv = _inventory[chainId];
        return inv > busy ? inv - busy : 0;
    }

    /// @notice Fee on an LP withdrawal paid on `chainId`: what a transfer into it pays now.
    function _withdrawalFeeBps(uint256 chainId) internal view returns (uint16) {
        uint8 tier = BASE_TIER;
        for (uint256 i; i < _chains.length; ++i) {
            uint8 stored = _routeTier[_chains[i]][chainId]; // the tier transfers into it are quoted
            if (stored != 0 && stored - 1 > tier) tier = stored - 1;
        }
        return _feeSchedule[tier];
    }

    function _depositKey(uint256 chainId, uint256 depositId) internal pure returns (bytes32) {
        return keccak256(abi.encode("clearline.deposit", chainId, depositId));
    }

    function _lpRequestKey(uint256 chainId, uint256 requestId) internal pure returns (bytes32) {
        return keccak256(abi.encode("clearline.lp", chainId, requestId));
    }
}
