// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IClearlineSpoke} from "./interfaces/IClearlineSpoke.sol";
import {ClearlineHubBase} from "./ClearlineHubBase.sol";

/// @title ClearlineHubModule
/// @notice The hub's owner functions and reads. ClearlineHub runs this code with delegatecall, so it
///         acts on the hub's storage and its events come from the hub. Called directly, it only
///         touches its own, unused storage.
contract ClearlineHubModule is ClearlineHubBase {
    constructor() Ownable(msg.sender) {}

    /// @dev Never reached through the hub, which defines its own react().
    function react(LogRecord calldata) external pure {
        revert();
    }

    // =====================================================================================
    //                                        Admin
    // =====================================================================================

    /// @notice Register a spoke and subscribe to every event it emits.
    function registerSpoke(uint256 chainId, address spoke) external onlyOwner {
        if (spoke == address(0)) revert ZeroAddress();
        if (_spokeOf[chainId] != address(0)) revert AlreadyRegistered(chainId);
        _spokeOf[chainId] = spoke;
        _chains.push(chainId);
        SYSTEM.subscribe(chainId, spoke, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit SpokeRegistered(chainId, spoke);
    }

    /// @notice Instant-delivery allowance into `dstChainId`: up to `capacity` at once, refilling
    ///         at `refillPerSecond`. Orders above the remaining allowance wait `finalityDelay`.
    function setBudget(uint256 dstChainId, uint128 capacity, uint128 refillPerSecond) external onlyOwner {
        _budgets[dstChainId] = Bucket({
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
        if (_cronActive) revert CronActive();
        _cronTopic = topic;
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
        } else if (_pendingDeposits[key].open) {
            if (_livePos[key] != 0) revert NotStuck(key);
            _pendingDeposits[key].attempts = 0;
        } else if (_standings[key].owner != address(0)) {
            StandingTrack storage st = _standings[key];
            if (st.confirmed || st.cancelled || _livePos[key] != 0) revert NotStuck(key);
            st.attempts = 0;
        } else {
            LpRequest storage r = _lpRequests[key];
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
        _pendingCredit -= amount;
        _setStage(orderId, t, Stage.WrittenOff);
        emit OrderWrittenOff(orderId, amount);
    }

    /// @notice Turn instant delivery back on for deposits from `originChainId` after a halt.
    function resumeInstant(uint256 originChainId) external onlyOwner {
        _instantHalted[originChainId] = false;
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
        _feeSchedule = feeBps;
        _repricing = true;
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
        return _lpRequests[key];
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
        return _chains.length;
    }

    /// @notice What `shares` would pay out on `chainId` now, and the fee taken.
    function previewWithdraw(uint256 chainId, uint256 shares)
        external
        view
        returns (uint256 amount, uint256 fee)
    {
        (amount, fee,) = _quoteWithdrawal(chainId, shares);
    }

    function previewRedeem(uint256 shares) external view returns (uint256) {
        return _totalShares == 0 ? 0 : (shares * _totalAssets()) / _totalShares;
    }

    function budgetLevel(uint256 dstChainId) external view returns (uint256) {
        return _bucketLevel(_budgets[dstChainId]);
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

    function cronTopic() external view returns (uint256) {
        return _cronTopic;
    }

    function cronActive() external view returns (bool) {
        return _cronActive;
    }

    function finalityDelay() external view returns (uint64) {
        return _finalityDelay;
    }

    function retryAfter() external view returns (uint64) {
        return _retryAfter;
    }

    function maxAttempts() external view returns (uint8) {
        return _maxAttempts;
    }

    function spokeOf(uint256 chainId) external view returns (address) {
        return _spokeOf[chainId];
    }

    function chains(uint256 i) external view returns (uint256) {
        return _chains[i];
    }

    function budgets(uint256 dstChainId)
        external
        view
        returns (uint128 capacity, uint128 refillPerSecond, uint128 level, uint64 updatedAt)
    {
        Bucket storage b = _budgets[dstChainId];
        return (b.capacity, b.refillPerSecond, b.level, b.updatedAt);
    }

    function instantHalted(uint256 originChainId) external view returns (bool) {
        return _instantHalted[originChainId];
    }

    function feeSchedule(uint256 tier) external view returns (uint16) {
        return _feeSchedule[tier];
    }

    function repricing() external view returns (bool) {
        return _repricing;
    }

    function feeEpoch() external view returns (uint64) {
        return _feeEpoch;
    }

    function sweepCursor() external view returns (uint256) {
        return _sweepCursor;
    }

    function sharesOf(address lp) external view returns (uint256) {
        return _sharesOf[lp];
    }

    function totalShares() external view returns (uint256) {
        return _totalShares;
    }

    function inventory(uint256 chainId) external view returns (uint256) {
        return _inventory[chainId];
    }

    function inventoryShortfall(uint256 chainId) external view returns (uint256) {
        return _inventoryShortfall[chainId];
    }

    function totalShortfall() external view returns (uint256) {
        return _totalShortfall;
    }

    function depositCredited(uint256 chainId, uint256 depositId) external view returns (bool) {
        return _depositCredited[chainId][depositId];
    }

    function committed(uint256 chainId) external view returns (uint256) {
        return _committed[chainId];
    }

    function lpReserved(uint256 chainId) external view returns (uint256) {
        return _lpReserved[chainId];
    }

    function totalInventory() external view returns (uint256) {
        return _totalInventory;
    }

    function totalLpReserved() external view returns (uint256) {
        return _totalLpReserved;
    }

    function pendingDeposits(bytes32 key)
        external
        view
        returns (
            uint256 chainId,
            address lp,
            uint256 depositId,
            uint256 amount,
            uint64 seenAt,
            uint64 lastActionAt,
            uint8 attempts,
            bool open
        )
    {
        PendingDeposit storage d = _pendingDeposits[key];
        return (d.chainId, d.lp, d.depositId, d.amount, d.seenAt, d.lastActionAt, d.attempts, d.open);
    }

    function totalPendingDeposits() external view returns (uint256) {
        return _totalPendingDeposits;
    }

    function waitingHead(uint256 chainId) external view returns (uint256) {
        return _waitingHead[chainId];
    }

    function waitingCount(uint256 chainId) external view returns (uint256) {
        return _waitingCount[chainId];
    }

    function pendingCredit() external view returns (uint256) {
        return _pendingCredit;
    }

    function standingOf(bytes32 orderId) external view returns (bytes32) {
        return _standingOf[orderId];
    }

    function totalAssets() external view returns (uint256) {
        return _totalAssets();
    }

    function available(uint256 chainId) external view returns (uint256) {
        return _available(chainId);
    }

    function withdrawalFeeBps(uint256 chainId) external view returns (uint16) {
        return _withdrawalFeeBps(chainId);
    }

    function depositKey(uint256 chainId, uint256 depositId) external pure returns (bytes32) {
        return _depositKey(chainId, depositId);
    }

    function lpRequestKey(uint256 chainId, uint256 requestId) external pure returns (bytes32) {
        return _lpRequestKey(chainId, requestId);
    }
}
