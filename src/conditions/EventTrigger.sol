// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IClearlineCondition} from "../interfaces/IClearlineCondition.sol";
import {OrderLib} from "../libraries/OrderLib.sol";

interface IClearlineHubActions {
    function release(bytes32 standingId, uint256 amount) external returns (bytes32 orderId);
    function refundRest(bytes32 standingId) external;
}

/// @title EventTrigger
/// @notice A condition any standing order can name: when a given contract emits a given event, pay
///         the whole order to the recipient, or refund it to the owner, by testing one value in it.
/// @dev conditionData is abi.encode(Rule). See docs/EVENT-TRIGGER.md.
contract EventTrigger is AbstractReactive, IClearlineCondition {
    struct Rule {
        uint256 chainId;
        address emitter;
        uint256 topic0;
        uint256 topic1; // ANY for any value
        uint8 field; // 1-3: topic1-3; 4 + i: data word i
        uint8 op;
        uint256 value;
        bool refundOtherwise; // false: an event that fails the test is ignored
        uint48 fromBlock; // events in earlier blocks of `chainId` are ignored
    }

    enum Status {
        None,
        Listening,
        Pay,
        Refund,
        Released,
        Done
    }

    struct Plan {
        uint128 remaining;
        uint48 fromBlock;
        uint32 index;
        uint8 field;
        uint8 op;
        Status status;
        bool refundOtherwise;
        bool confirmed;
        bytes32 filter;
        uint256 value;
    }

    struct Filter {
        uint32 length;
        bool subscribed;
    }

    uint256 public constant ANY = REACTIVE_IGNORE;
    uint8 public constant EQ = 0;
    uint8 public constant NE = 1;
    uint8 public constant LT = 2;
    uint8 public constant GT = 3;
    uint8 public constant SLT = 4; // signed, for values such as a Chainlink answer
    uint8 public constant SGT = 5;

    uint256 public constant MAX_WAITING = 8; // per filter; bounds the work one event can cause
    uint256 public constant RULE_LENGTH = 9 * 32;
    uint8 public constant REFUSED_MALFORMED = 1;
    uint8 public constant REFUSED_FULL = 2;

    uint256 internal constant RELEASE_GAS = 550_000; // hub.release measured at about 386k
    uint256 internal constant REFUND_GAS = 300_000;
    uint256 internal constant KEEP_GAS = 60_000; // left for the bookkeeping after a call
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;

    address public immutable hub;
    uint256 public immutable cronTopic;

    mapping(bytes32 standingId => Plan) public plans;
    mapping(bytes32 filter => Filter) public filters;
    mapping(bytes32 filter => mapping(uint256 => bytes32)) internal _waiting;
    mapping(uint256 => bytes32) internal _due;
    uint256 public dueCount;
    bool public cronActive;

    event Listening(bytes32 indexed standingId, bytes32 indexed filter);
    event Refused(bytes32 indexed standingId, uint8 reason);
    event Decided(bytes32 indexed standingId, bool pay, uint256 observed);

    error NotHub();

    modifier onlyHub() {
        if (msg.sender != hub) revert NotHub();
        _;
    }

    /// @param cronTopic_ A frequent cron (Cron1), used only while decided orders wait to be sent.
    constructor(address hub_, uint256 cronTopic_) payable {
        hub = hub_;
        cronTopic = cronTopic_;
    }

    function filterKey(uint256 chainId, address emitter, uint256 topic0, uint256 topic1)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(chainId, emitter, topic0, topic1));
    }

    function waitingAt(bytes32 filter, uint256 i) external view returns (bytes32) {
        return i < filters[filter].length ? _waiting[filter][i] : bytes32(0);
    }

    // =====================================================================================
    //                                  Calls from the hub
    // =====================================================================================

    function onArmed(bytes32 standingId, OrderLib.Standing calldata s) external onlyHub {
        Plan storage p = plans[standingId];
        if (p.status != Status.None) return;
        p.remaining = uint128(s.amount);
        (bool ok, Rule memory r) = parse(s.conditionData);
        if (!ok) {
            _refuse(p, standingId, REFUSED_MALFORMED);
            return;
        }

        bytes32 f = filterKey(r.chainId, r.emitter, r.topic0, r.topic1);
        Filter storage fl = filters[f];
        if (fl.length >= MAX_WAITING) {
            _refuse(p, standingId, REFUSED_FULL);
            return;
        }

        p.fromBlock = r.fromBlock;
        p.field = r.field;
        p.op = r.op;
        p.refundOtherwise = r.refundOtherwise;
        p.value = r.value;
        p.filter = f;
        p.index = fl.length;
        p.status = Status.Listening;
        _waiting[f][fl.length] = standingId;
        fl.length++;
        if (!fl.subscribed) {
            fl.subscribed = true;
            SYSTEM.subscribe(r.chainId, r.emitter, r.topic0, r.topic1, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
        emit Listening(standingId, f);
    }

    function onConfirmed(bytes32 standingId) external onlyHub {
        Plan storage p = plans[standingId];
        if (p.status == Status.None) return;
        p.confirmed = true;
        if (p.status == Status.Pay || p.status == Status.Refund) {
            _due[dueCount++] = standingId;
            _ensureCron();
        }
    }

    /// @dev A part the destination did not pay comes back to the order and is sent again.
    function onReleaseClosed(bytes32 standingId, bytes32, bool, uint256 remaining) external onlyHub {
        Plan storage p = plans[standingId];
        if (p.status != Status.Released) return;
        p.remaining = uint128(remaining);
        if (remaining == 0) {
            p.status = Status.Done;
            return;
        }
        p.status = Status.Pay;
        _due[dueCount++] = standingId;
        _ensureCron();
    }

    function onDisarmed(bytes32 standingId) external onlyHub {
        Plan storage p = plans[standingId];
        Status st = p.status;
        if (st == Status.None || st == Status.Done) return;
        if (st == Status.Listening) _leave(p);
        p.status = Status.Done;
    }

    // =====================================================================================
    //                                       Reactions
    // =====================================================================================

    function react(LogRecord calldata log) external onlySystem {
        if (log.contractAddress != CRON_SOURCE || log.topic0 != cronTopic) {
            _onEvent(log, log.topic1);
            if (log.topic1 != REACTIVE_IGNORE) _onEvent(log, REACTIVE_IGNORE);
        }
        _drain();
        if (dueCount == 0) _stopCron();
        else _ensureCron();
    }

    function _onEvent(LogRecord calldata log, uint256 topic1) internal {
        bytes32 f = filterKey(log.chainId, log.contractAddress, log.topic0, topic1);
        Filter storage fl = filters[f];
        if (!fl.subscribed) return;
        // backwards, so a removal only moves an entry that was already seen
        for (uint256 i = fl.length; i > 0;) {
            --i;
            _evaluate(_waiting[f][i], log);
        }
        if (fl.length == 0) {
            fl.subscribed = false;
            SYSTEM.unsubscribe(
                log.chainId, log.contractAddress, log.topic0, topic1, REACTIVE_IGNORE, REACTIVE_IGNORE
            );
        }
    }

    function _evaluate(bytes32 standingId, LogRecord calldata log) internal {
        Plan storage p = plans[standingId];
        if (log.blockNumber < p.fromBlock) return;
        (bool ok, uint256 v) = _read(log, p.field);
        if (!ok) return;
        bool pay = _test(p.op, v, p.value);
        if (!pay && !p.refundOtherwise) return;
        _leave(p);
        p.status = pay ? Status.Pay : Status.Refund;
        emit Decided(standingId, pay, v);
        if (p.confirmed) _due[dueCount++] = standingId;
    }

    /// @dev Sends decided orders, newest first, while a full call still fits.
    function _drain() internal {
        while (dueCount > 0) {
            bytes32 sid = _due[dueCount - 1];
            Plan storage p = plans[sid];
            Status st = p.status;
            if (st == Status.Pay) {
                if (gasleft() < RELEASE_GAS + KEEP_GAS) return;
                try IClearlineHubActions(hub).release{gas: RELEASE_GAS}(sid, p.remaining) {
                    p.status = Status.Released;
                } catch (bytes memory reason) {
                    if (reason.length == 0) return; // out of gas: tried again next tick
                    p.status = Status.Done; // cancelled by the owner meanwhile
                }
            } else if (st == Status.Refund) {
                if (gasleft() < REFUND_GAS + KEEP_GAS) return;
                p.status = Status.Done; // set first: refundRest calls onDisarmed back
                try IClearlineHubActions(hub).refundRest{gas: REFUND_GAS}(sid) {}
                catch (bytes memory reason) {
                    if (reason.length == 0) {
                        p.status = Status.Refund;
                        return;
                    }
                }
            }
            dueCount--;
        }
    }

    // =====================================================================================
    //                                        Helpers
    // =====================================================================================

    /// @notice Decodes and checks conditionData without reverting.
    function parse(bytes calldata data) public view returns (bool ok, Rule memory r) {
        if (data.length != RULE_LENGTH) return (false, r);
        (
            uint256 chainId,
            uint256 emitter,
            uint256 topic0,
            uint256 topic1,
            uint256 field,
            uint256 op,
            uint256 value,
            uint256 refundOtherwise,
            uint256 fromBlock
        ) = abi.decode(data, (uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256));
        if (
            chainId == 0 || emitter == 0 || emitter > type(uint160).max || topic0 == 0
                || topic0 == REACTIVE_IGNORE || field == 0 || field > type(uint8).max || op > SGT
                || refundOtherwise > 1 || fromBlock > type(uint48).max
                || (emitter == uint160(CRON_SOURCE) && topic0 == cronTopic) // our own timer, not an event
        ) return (false, r);
        r = Rule({
            chainId: chainId,
            emitter: address(uint160(emitter)),
            topic0: topic0,
            topic1: topic1,
            field: uint8(field),
            op: uint8(op),
            value: value,
            refundOtherwise: refundOtherwise == 1,
            fromBlock: uint48(fromBlock)
        });
        return (true, r);
    }

    function _read(LogRecord calldata log, uint8 field) internal pure returns (bool, uint256) {
        if (field == 1) return (true, log.topic1);
        if (field == 2) return (true, log.topic2);
        if (field == 3) return (true, log.topic3);
        uint256 at = uint256(field - 4) * 32;
        if (log.data.length < at + 32) return (false, 0);
        return (true, uint256(bytes32(log.data[at:at + 32])));
    }

    function _test(uint8 op, uint256 v, uint256 x) internal pure returns (bool) {
        if (op == EQ) return v == x;
        if (op == NE) return v != x;
        if (op == LT) return v < x;
        if (op == GT) return v > x;
        if (op == SLT) return int256(v) < int256(x);
        return int256(v) > int256(x);
    }

    function _refuse(Plan storage p, bytes32 standingId, uint8 reason) internal {
        p.status = Status.Refund;
        emit Refused(standingId, reason);
    }

    /// @dev Swap-and-pop; the vacated slot keeps its old value, so reusing it is a cheap write.
    function _leave(Plan storage p) internal {
        bytes32 f = p.filter;
        Filter storage fl = filters[f];
        uint32 last = fl.length - 1;
        if (p.index != last) {
            bytes32 moved = _waiting[f][last];
            _waiting[f][p.index] = moved;
            plans[moved].index = p.index;
        }
        fl.length = last;
    }

    function _ensureCron() internal {
        if (cronActive) return;
        cronActive = true;
        SYSTEM.subscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    function _stopCron() internal {
        if (!cronActive) return;
        cronActive = false;
        SYSTEM.unsubscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }
}
