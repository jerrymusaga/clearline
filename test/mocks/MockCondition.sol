// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {OrderLib} from "../../src/libraries/OrderLib.sol";

interface IReleaser {
    function release(bytes32 standingId, uint256 amount) external returns (bytes32 orderId);
    function refundRest(bytes32 standingId) external;
}

/// @notice A condition contract for tests: releases when the test tells it to, and records what
///         the hub told it. It can misbehave on request (revert, or try to release re-entrantly).
contract MockCondition {
    IReleaser public immutable hub;

    bytes32 public armedId;
    uint256 public armedAmount;
    address public armedOwner;
    bytes public armedConditionData;
    uint256 public closedCount;
    bool public lastPaid;
    uint256 public lastRemaining;
    bool public disarmed;
    bool public reentered;

    bool public revertOnNotify;
    bool public reenterOnClose;

    constructor(IReleaser hub_) {
        hub = hub_;
    }

    function setRevertOnNotify(bool v) external {
        revertOnNotify = v;
    }

    function setReenterOnClose(bool v) external {
        reenterOnClose = v;
    }

    function fire(bytes32 standingId, uint256 amount) external returns (bytes32) {
        return hub.release(standingId, amount);
    }

    function refund(bytes32 standingId) external {
        hub.refundRest(standingId);
    }

    function onArmed(bytes32 standingId, OrderLib.Standing calldata s) external {
        if (revertOnNotify) revert("condition down");
        armedId = standingId;
        armedAmount = s.amount;
        armedOwner = s.owner;
        armedConditionData = s.conditionData;
    }

    function onReleaseClosed(bytes32 standingId, bytes32, bool paid, uint256 remaining) external {
        if (revertOnNotify) revert("condition down");
        closedCount++;
        lastPaid = paid;
        lastRemaining = remaining;
        if (reenterOnClose) {
            try hub.release(standingId, 1e6) {
                reentered = true;
            } catch {}
            try hub.refundRest(standingId) {
                reentered = true;
            } catch {}
        }
    }

    uint256 public disarmedCount;

    function onDisarmed(bytes32) external {
        disarmed = true;
        disarmedCount++;
    }
}

/// @notice A recipient for tests that records the payout data it is handed, or misbehaves.
contract MockPayoutRecipient {
    bytes32 public lastOrder;
    uint256 public lastAmount;
    bytes public lastData;
    uint256 public calls;
    bool public shouldRevert;
    bool public burnGas;

    function setShouldRevert(bool v) external {
        shouldRevert = v;
    }

    function setBurnGas(bool v) external {
        burnGas = v;
    }

    function onClearlinePayout(bytes32 orderId, uint256 amount, bytes calldata data) external {
        if (shouldRevert) revert("recipient refuses");
        if (burnGas) {
            while (gasleft() > 2_000) {}
        }
        calls++;
        lastOrder = orderId;
        lastAmount = amount;
        lastData = data;
    }
}
