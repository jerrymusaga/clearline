// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IClearlineCondition} from "../interfaces/IClearlineCondition.sol";
import {OrderLib} from "../libraries/OrderLib.sol";

interface IClearlineRelease {
    function release(bytes32 standingId, uint256 amount) external returns (bytes32 orderId);
}

/// @title ScheduledPayout
/// @notice An example condition: pays a standing order out in equal parts, one part every `every`
///         seconds, to the recipient on the other chain (payroll, vesting, recurring payments).
/// @dev conditionData is abi.encode(uint128 part, uint64 every). Starts once the escrow is confirmed.
contract ScheduledPayout is AbstractReactive, IClearlineCondition {
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint256 public constant MAX_PLANS = 32; // bounds the work of one tick

    struct Plan {
        uint128 part;
        uint128 left;
        uint64 every;
        uint64 next;
        bool live;
    }

    address public immutable hub;
    uint256 public immutable cronTopic;
    mapping(bytes32 standingId => Plan) public plans;
    /// @notice Plans with something left to pay.
    bytes32[] public due;
    mapping(bytes32 standingId => uint256) internal _slot; // index in `due` + 1
    bool public listening;

    event Full(bytes32 indexed standingId);

    error NotHub();

    modifier onlyHub() {
        if (msg.sender != hub) revert NotHub();
        _;
    }

    constructor(address hub_, uint256 cronTopic_) payable {
        hub = hub_;
        cronTopic = cronTopic_;
    }

    function dueCount() external view returns (uint256) {
        return due.length;
    }

    function onArmed(bytes32 standingId, OrderLib.Standing calldata s) external onlyHub {
        if (s.conditionData.length != 64) return;
        (uint128 part, uint64 every) = abi.decode(s.conditionData, (uint128, uint64));
        if (part == 0 || every == 0) return;
        plans[standingId] = Plan(part, uint128(s.amount), every, 0, false);
    }

    function onConfirmed(bytes32 standingId) external onlyHub {
        Plan storage p = plans[standingId];
        if (p.part == 0) return;
        p.live = true;
        p.next = uint64(block.timestamp);
        _add(standingId);
    }

    /// @dev A part the destination did not pay comes back to the order, so it can be paid again.
    function onReleaseClosed(bytes32 standingId, bytes32, bool, uint256 remaining) external onlyHub {
        Plan storage p = plans[standingId];
        p.left = uint128(remaining);
        if (remaining == 0) _remove(standingId);
        else if (p.live) _add(standingId);
    }

    function onDisarmed(bytes32 standingId) external onlyHub {
        plans[standingId].live = false;
        _remove(standingId);
    }

    /// @notice On each cron tick, releases the first part that is due: one release per reaction.
    function react(LogRecord calldata log) external onlySystem {
        if (log.contractAddress != CRON_SOURCE || log.topic0 != cronTopic) return;
        for (uint256 i; i < due.length; ++i) {
            bytes32 id = due[i];
            Plan storage p = plans[id];
            if (block.timestamp < p.next) continue;
            uint256 amount = p.part < p.left ? p.part : p.left;
            p.next += p.every;
            try IClearlineRelease(hub).release(id, amount) {
                p.left -= uint128(amount);
                if (p.left == 0) _remove(id);
            } catch {} // refused (say, cancelled): tried again at the next slot
            return;
        }
    }

    function _add(bytes32 id) internal {
        if (_slot[id] != 0) return;
        if (due.length >= MAX_PLANS) {
            emit Full(id);
            return;
        }
        due.push(id);
        _slot[id] = due.length;
        if (!listening) {
            listening = true;
            SYSTEM.subscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
    }

    function _remove(bytes32 id) internal {
        uint256 slot = _slot[id];
        if (slot == 0) return;
        bytes32 last = due[due.length - 1];
        due[slot - 1] = last;
        _slot[last] = slot;
        due.pop();
        delete _slot[id];
        if (due.length == 0 && listening) {
            listening = false;
            SYSTEM.unsubscribe(block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
    }
}
