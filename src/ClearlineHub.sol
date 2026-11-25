// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IClearlineCondition} from "./interfaces/IClearlineCondition.sol";
import {IClearlineSpoke} from "./interfaces/IClearlineSpoke.sol";
import {OrderLib} from "./libraries/OrderLib.sol";
import {ClearlineHubBase} from "./ClearlineHubBase.sol";

/// @title ClearlineHub
/// @notice Reactive contract that drives every spoke: pays orders on their destination, settles or
///         refunds them on their origin, keeps the LP share ledger and releases standing orders.
/// @dev Order stages:
///        within the instant budget  Delivering -> Settling -> Settled
///        over it                    Delayed -> Confirming -> Delivering -> ...
///        unpaid by the deadline     Expiring -> Refunding -> Refunded
///      A cron runs while anything is in flight, to retry callbacks and move timed stages.
///      Owner functions and reads are in ClearlineHubModule, reached through `fallback`, which
///      keeps this contract under the 24,576-byte limit.
contract ClearlineHub is ClearlineHubBase {
    /// @notice Admin functions and reads: see ClearlineHubModule.
    address public immutable module;

    constructor(
        uint64 finalityDelay_,
        uint64 retryAfter_,
        uint8 maxAttempts_,
        uint256 cronTopic_,
        address module_
    ) payable Ownable(msg.sender) {
        if (module_ == address(0)) revert ZeroAddress();
        module = module_;
        _setTiming(finalityDelay_, retryAfter_, maxAttempts_);
        _cronTopic = cronTopic_;
    }

    /// @dev Everything not defined here (owner functions and reads) runs in the module, on this
    ///      contract's storage.
    fallback() external {
        address m = module;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            calldatacopy(ptr, 0, calldatasize())
            let ok := delegatecall(gas(), m, ptr, calldatasize(), 0, 0)
            returndatacopy(ptr, 0, returndatasize())
            if iszero(ok) { revert(ptr, returndatasize()) }
            return(ptr, returndatasize())
        }
    }

    // =====================================================================================
    //                                    Reactive entry
    // =====================================================================================

    /// @notice Called by the Reactive Network system contract for every matching log.
    function react(LogRecord calldata log) external onlySystem {
        if (log.contractAddress == CRON_SOURCE) {
            if (log.chainId == block.chainid && log.topic0 == _cronTopic) _sweep();
            return;
        }
        uint256 chainId = log.chainId;
        if (log.contractAddress == address(0) || _spokeOf[chainId] != log.contractAddress) return;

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
            order.originChainId != chainId || order.originSpoke != _spokeOf[chainId]
                || order.dstChainId == chainId || _spokeOf[order.dstChainId] == address(0)
                || OrderLib.id(order) != orderId
        ) {
            emit LogRejected(chainId, orderId, REJECT_MALFORMED);
            return;
        }
        Track storage t = _tracks[orderId];
        if (t.stage != Stage.None && t.stage != Stage.Dropped) return; // duplicate log

        if (t.stage == Stage.Dropped) delete _tracks[orderId]; // escrow included again: start over
        t.order = order;
        t.openedAt = uint64(block.timestamp);
        _committed[order.dstChainId] += order.amountOut;
        _addLive(orderId);

        bool instant = !_instantHalted[chainId] && _takeBudget(order.dstChainId, order.amountOut);
        t.instant = instant;
        emit OrderTracked(orderId, chainId, order.dstChainId, order.amountOut, instant);

        if (instant) {
            _advance(orderId, t, Stage.Delivering);
        } else {
            t.releaseAt = uint64(block.timestamp) + _finalityDelay;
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

        _committed[chainId] -= t.order.amountOut;
        if (filler == address(0)) {
            _debitInventory(chainId, t.order.amountOut);
            _pendingCredit += t.order.amount;
        } else {
            // the solver's money: inventory unchanged, the escrow repays the solver
            t.filler = filler;
        }
        _advance(orderId, t, Stage.Settling);
        if (filler != address(0)) {
            _reprice();
            _serveWaiting(chainId, MAX_LP_APPROVALS); // the liquidity promised to it is free
        }
        bytes32 sid = _standingOf[orderId];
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

        _committed[chainId] -= t.order.amountOut;
        bytes32 sid = _standingOf[orderId];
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
            if (!writtenOff) _pendingCredit -= t.order.amount;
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
        _pendingCredit -= amount;
        _setStage(orderId, t, Stage.WrittenOff);
        _removeLive(orderId);
        emit OrderWrittenOff(orderId, amount);
        if (!_instantHalted[chainId]) {
            _instantHalted[chainId] = true;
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
        _committed[t.order.dstChainId] -= t.order.amountOut;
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
            s.originChainId != chainId || s.originSpoke != _spokeOf[chainId] || s.dstChainId == chainId
                || _spokeOf[s.dstChainId] == address(0) || s.condition == address(0)
                || OrderLib.id(s) != standingId
        ) {
            emit LogRejected(chainId, standingId, REJECT_MALFORMED);
            return;
        }
        StandingTrack storage st = _standings[standingId];
        if (st.owner != address(0)) {
            // announced again: re-send a refund the origin has not confirmed
            if (st.cancelled) _sendStandingRefund(standingId, st);
            return;
        }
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
            originSpoke: _spokeOf[st.originChainId],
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
        _standingOf[orderId] = standingId;

        Track storage t = _tracks[orderId];
        t.order = o;
        t.openedAt = uint64(block.timestamp);
        t.instant = true;
        _committed[o.dstChainId] += o.amountOut;
        _addLive(orderId);
        emit OrderTracked(orderId, o.originChainId, o.dstChainId, o.amountOut, true);
        emit StandingReleased(standingId, orderId, amount, o.amountOut);
        _advance(orderId, t, Stage.Delivering);
        _ensureCron();
        _reprice();
    }

    /// @notice Called by the standing order's condition from its react(): end the order and
    ///         refund everything not released to the owner on the origin. Released parts still pay.
    function refundRest(bytes32 standingId) external {
        StandingTrack storage st = _standings[standingId];
        if (msg.sender != st.condition || msg.sender == address(0)) revert NotCondition();
        if (_notifying || st.cancelled || !st.confirmed) revert NotReleasable();
        st.cancelled = true;
        st.refundTotal += st.remaining;
        st.remaining = 0;
        emit StandingReturned(standingId, st.refundTotal);
        _sendStandingRefund(standingId, st);
        _notify(st.condition, abi.encodeCall(IClearlineCondition.onDisarmed, (standingId)));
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

    // =====================================================================================
    //                                     LP handlers
    // =====================================================================================

    function _onLiquidityDeposited(uint256 chainId, address lp, uint256 depositId, uint256 amount) internal {
        if (_depositCredited[chainId][depositId]) return; // announced again
        _depositCredited[chainId][depositId] = true;
        bytes32 key = _depositKey(chainId, depositId);
        _pendingDeposits[key] = PendingDeposit({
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
        _totalPendingDeposits += amount;
        _addLive(key);
        _ensureCron();
        emit DepositSeen(lp, chainId, depositId, amount);
        _reprice();
        _serveWaiting(chainId, MAX_LP_APPROVALS);
    }

    function _onDepositConfirmed(uint256 chainId, uint256 depositId, bool exists, address lp, uint256 amount)
        internal
    {
        bytes32 key = _depositKey(chainId, depositId);
        PendingDeposit storage d = _pendingDeposits[key];
        if (!d.open) return;
        d.open = false;
        _removeLive(key);
        if (!exists) {
            _totalPendingDeposits -= d.amount;
            _debitInventory(chainId, d.amount);
            _depositCredited[chainId][depositId] = false; // can be announced again if it reappears
            emit DepositDropped(d.lp, chainId, depositId, d.amount);
            _reprice();
            return;
        }
        // priced before it leaves totalPendingDeposits; the chain's lp and amount win
        uint256 shares = _toShares(amount);
        _totalPendingDeposits -= d.amount;
        if (amount > d.amount) _creditInventory(chainId, amount - d.amount);
        else if (amount < d.amount) _debitInventory(chainId, d.amount - amount);
        _sharesOf[lp] += shares;
        _totalShares += shares;
        emit SharesMinted(lp, chainId, amount, shares);
        if (amount != d.amount) _reprice(); // otherwise available did not change
        if (amount > d.amount) _serveWaiting(chainId, MAX_LP_APPROVALS);
    }

    function _onWithdrawalRequested(
        uint256 chainId,
        address lp,
        uint256 requestId,
        uint256 shares,
        uint16 maxFeeBps
    ) internal {
        bytes32 key = _lpRequestKey(chainId, requestId);
        if (_lpRequests[key].lp != address(0)) return; // duplicate log
        // sharesOf <= totalShares, so the division below cannot be by zero
        if (shares == 0 || _sharesOf[lp] < shares || (shares * _totalAssets()) / _totalShares == 0) {
            emit WithdrawalRejected(lp, chainId, requestId, REJECT_SHARES);
            return;
        }
        _sharesOf[lp] -= shares;
        LpRequest storage r = _lpRequests[key];
        r.chainId = chainId;
        r.lp = lp;
        r.requestId = requestId;
        r.shares = shares;
        r.maxFeeBps = maxFeeBps;
        r.open = true;
        r.waiting = true;
        // approved on the spot only if nobody is already waiting on this chain
        if (_waitingCount[chainId] == 0) {
            uint8 result = _approveLp(key, r);
            if (result == APPROVED) _reprice();
            if (result != NO_ROOM) return;
        }
        _waitingLp[chainId].push(key);
        _waitingCount[chainId]++;
        emit WithdrawalWaiting(lp, chainId, requestId, shares);
    }

    uint8 internal constant NO_ROOM = 0;
    uint8 internal constant APPROVED = 1;
    uint8 internal constant RETURNED = 2; // fee above the LP's limit, or worth nothing now

    /// @dev If `available` covers the amount before the fee: burns the shares, reserves that amount
    ///      and sends `payLp`. If the fee is above the LP's limit, cancels and returns the shares.
    function _approveLp(bytes32 key, LpRequest storage r) internal returns (uint8) {
        (uint256 amount, uint256 fee, uint16 feeBps) = _quoteWithdrawal(r.chainId, r.shares);
        uint256 gross = amount + fee;
        if (amount == 0 || feeBps > r.maxFeeBps) {
            _returnWaiting(r);
            return RETURNED;
        }
        if (gross > _available(r.chainId)) return NO_ROOM;
        _totalShares -= r.shares;
        r.amount = amount;
        r.fee = fee;
        r.waiting = false;
        r.attempts = 1;
        r.lastActionAt = uint64(block.timestamp);
        _lpReserved[r.chainId] += gross;
        _totalLpReserved += gross;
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

    /// @dev Approves waiting withdrawals first come, first served, until one does not fit.
    ///      Called wherever `available(chainId)` can rise, and by the sweep.
    function _serveWaiting(uint256 chainId, uint256 maxApprovals) internal returns (uint256 approved) {
        if (_waitingCount[chainId] == 0) return 0;
        bytes32[] storage line = _waitingLp[chainId];
        uint256 head = _waitingHead[chainId];
        uint256 end = line.length;
        for (uint256 steps; head < end && steps < MAX_LP_STEPS && approved < maxApprovals; ++steps) {
            LpRequest storage r = _lpRequests[line[head]];
            if (r.waiting) {
                uint8 result = _approveLp(line[head], r);
                if (result == NO_ROOM) break; // first come, first served
                _waitingCount[chainId]--;
                if (result == APPROVED) ++approved;
            }
            ++head;
        }
        _waitingHead[chainId] = head;
        if (approved != 0) _reprice();
    }

    function _returnWaiting(LpRequest storage r) internal {
        r.waiting = false;
        r.open = false;
        _sharesOf[r.lp] += r.shares;
        emit WithdrawalCancelled(r.lp, r.chainId, r.requestId, r.shares);
    }

    function _onWithdrawalCancel(uint256 chainId, address lp, uint256 requestId) internal {
        LpRequest storage r = _lpRequests[_lpRequestKey(chainId, requestId)];
        if (!r.waiting || r.lp != lp) return; // approved already: it is paid as usual
        _waitingCount[chainId]--;
        _returnWaiting(r);
    }

    function _onLpPaid(uint256 chainId, uint256 requestId) internal {
        bytes32 key = _lpRequestKey(chainId, requestId);
        LpRequest storage r = _lpRequests[key];
        if (!r.open || r.waiting) return;
        r.open = false;
        uint256 gross = r.amount + r.fee;
        _debitInventory(chainId, r.amount);
        _lpReserved[chainId] -= gross;
        _totalLpReserved -= gross;
        _removeLive(key);
        emit WithdrawalClosed(r.lp, chainId, requestId, true);
        if (r.fee != 0) _reprice(); // the fee stayed in this chain's liquidity
        _serveWaiting(chainId, MAX_LP_APPROVALS);
    }

    function _onLpQueued(uint256 chainId, uint256 requestId) internal {
        LpRequest storage r = _lpRequests[_lpRequestKey(chainId, requestId)];
        if (!r.open || r.waiting || r.acked) return;
        r.acked = true;
        r.queuedAt = uint64(block.timestamp);
    }

    function _onLpPayoutFailed(uint256 chainId, uint256 requestId) internal {
        bytes32 key = _lpRequestKey(chainId, requestId);
        LpRequest storage r = _lpRequests[key];
        if (!r.open || r.waiting) return;
        r.open = false;
        uint256 gross = r.amount + r.fee; // nothing was paid, so the fee is not kept either
        uint256 shares = _toShares(gross); // priced while it is still excluded from totalAssets
        _lpReserved[chainId] -= gross;
        _totalLpReserved -= gross;
        _sharesOf[r.lp] += shares;
        _totalShares += shares;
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
        uint256 approved =
            _chains.length == 0 ? 0 : _serveWaiting(_chains[_lpSweepTurn++ % _chains.length], 1);
        uint256 n = _live.length;
        if (n == 0) {
            _stopCron();
            return;
        }
        uint256 cursor = _sweepCursor % n;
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
        _sweepCursor = cursor;
    }

    /// @return removed True if the item left the live set.
    function _service(bytes32 key) internal returns (bool removed) {
        Track storage t = _tracks[key];
        uint64 nowTs = uint64(block.timestamp);
        if (t.stage == Stage.None) {
            if (_lpRequests[key].open) return _serviceLp(key, nowTs);
            if (_pendingDeposits[key].open) return _serviceDeposit(key, nowTs);
            if (_standings[key].owner != address(0)) return _serviceStanding(key, nowTs);
            _removeLive(key);
            return true;
        }

        Stage s = t.stage;
        bool stale = nowTs >= t.lastActionAt + _retryAfter;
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
            else if (nowTs >= t.lastActionAt + NUDGE_FACTOR * _retryAfter) _nudge(key, t);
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
        LpRequest storage r = _lpRequests[key];
        if (!r.open) return false;
        if (r.cancelling) {
            if (nowTs >= r.lastActionAt + _retryAfter) _sendCancelLp(r, nowTs);
            return false;
        }
        if (r.acked) {
            if (nowTs >= r.queuedAt + LP_QUEUE_TIMEOUT) {
                r.cancelling = true;
                _sendCancelLp(r, nowTs);
            } else if (nowTs >= r.lastActionAt + NUDGE_FACTOR * _retryAfter) {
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
        if (nowTs < r.lastActionAt + _retryAfter) return false;
        if (r.attempts >= _maxAttempts) {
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
        PendingDeposit storage d = _pendingDeposits[key];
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
        if (nowTs < seenAt + _finalityDelay) return CONFIRM_WAIT;
        if (attempts != 0 && nowTs < lastActionAt + _retryAfter) return CONFIRM_WAIT;
        return attempts >= _maxAttempts ? CONFIRM_GIVE_UP : CONFIRM_ASK;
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
        bytes32 sid = _standingOf[orderId];
        if (sid != bytes32(0)) {
            bytes memory data = _standings[sid].payoutData;
            if (data.length != 0) {
                return abi.encodeCall(IClearlineSpoke.deliverWithData, (address(0), o, data));
            }
        }
        return abi.encodeCall(IClearlineSpoke.deliver, (address(0), o));
    }

    function _retry(bytes32 orderId, Track storage t) internal returns (bool removed) {
        if (t.attempts >= _maxAttempts) {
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
            bytes32 sid = _standingOf[orderId];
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

    // =====================================================================================
    //                                   Budget and cron
    // =====================================================================================

    function _takeBudget(uint256 dstChainId, uint256 amount) internal returns (bool) {
        Bucket storage b = _budgets[dstChainId];
        uint256 level = _bucketLevel(b);
        b.updatedAt = uint64(block.timestamp);
        if (amount > level) {
            b.level = uint128(level);
            return false;
        }
        b.level = uint128(level - amount);
        return true;
    }

    // =====================================================================================
    //                                    Bookkeeping
    // =====================================================================================

    function _creditInventory(uint256 chainId, uint256 amount) internal {
        uint256 owed = _inventoryShortfall[chainId];
        if (owed != 0) {
            uint256 repay = amount > owed ? owed : amount;
            _inventoryShortfall[chainId] = owed - repay;
            _totalShortfall -= repay;
            amount -= repay;
        }
        _inventory[chainId] += amount;
        _totalInventory += amount;
    }

    /// @dev Saturating: the spoke is the source of truth, the hub's figure is an estimate.
    function _debitInventory(uint256 chainId, uint256 amount) internal {
        uint256 have = _inventory[chainId];
        uint256 take = amount > have ? have : amount;
        if (take != amount) {
            _inventoryShortfall[chainId] += amount - take;
            _totalShortfall += amount - take;
        }
        _inventory[chainId] = have - take;
        _totalInventory -= take;
    }

    function _toShares(uint256 amount) internal view returns (uint256) {
        uint256 assets = _totalAssets();
        if (_totalShares == 0 || assets == 0) return amount;
        return (amount * _totalShares) / assets;
    }

    function _addr(uint256 topic) internal pure returns (address) {
        return address(uint160(topic));
    }

    // =====================================================================================
    //                                        Admin
    // =====================================================================================

    // =====================================================================================
    //                                        Views
    // =====================================================================================
}
