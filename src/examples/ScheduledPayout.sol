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
    bytes32[] public ids;
    bool internal listening;

    error NotHub();

    modifier onlyHub() {
        if (msg.sender != hub) revert NotHub();
        _;
    }

    constructor(address hub_, uint256 cronTopic_) payable {
        hub = hub_;
        cronTopic = cronTopic_;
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
        ids.push(standingId);
        if (!listening) {
            listening = true;
            SYSTEM.subscribe(
                block.chainid, CRON_SOURCE, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
            );
        }
    }

    /// @dev A part the destination did not pay comes back to the order, so it can be paid again.
    function onReleaseClosed(bytes32 standingId, bytes32, bool, uint256 remaining) external onlyHub {
        plans[standingId].left = uint128(remaining);
    }

    function onDisarmed(bytes32 standingId) external onlyHub {
        plans[standingId].live = false;
    }

    /// @notice On each cron tick, releases the first part that is due: one release per reaction.
    function react(LogRecord calldata log) external onlySystem {
        if (log.contractAddress != CRON_SOURCE || log.topic0 != cronTopic) return;
        for (uint256 i; i < ids.length; ++i) {
            Plan storage p = plans[ids[i]];
            if (!p.live || p.left == 0 || block.timestamp < p.next) continue;
            uint256 amount = p.part < p.left ? p.part : p.left;
            p.next += p.every;
            try IClearlineRelease(hub).release(ids[i], amount) {
                p.left -= uint128(amount);
            } catch {} // refused (say, not confirmed yet): tried again at the next slot
            return;
        }
    }
}
