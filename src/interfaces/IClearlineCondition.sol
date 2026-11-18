// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {OrderLib} from "../libraries/OrderLib.sol";

/// @title IClearlineCondition
/// @notice A contract on Reactive Network that decides when a standing order pays out. It watches
///         whatever it likes (prices, loans, any chain's events) and, from its own `react()`, calls
///         `ClearlineHub.release(standingId, amount)`. The hub pays the part on the destination in
///         the same transaction's callback: one Reactive loop from the event to the payout.
///
///         The hub tells it what happened through these calls. Each runs under a gas cap and the
///         hub carries on if it reverts. A condition must not call `release` from inside them.
interface IClearlineCondition {
    /// @notice A standing order naming this contract is now tracked by the hub. A condition should
    ///         check what it relies on (recipient, destination, payout data) before acting on it.
    function onArmed(bytes32 standingId, OrderLib.Standing calldata standing) external;

    /// @notice A released part was paid on the destination (`paid`), or came back unpaid and is
    ///         available to release again. `remaining` is what can still be released.
    function onReleaseClosed(bytes32 standingId, bytes32 orderId, bool paid, uint256 remaining) external;

    /// @notice The owner cancelled; nothing more can be released.
    function onDisarmed(bytes32 standingId) external;
}
