// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {OrderLib} from "../libraries/OrderLib.sol";

/// @title IClearlineCondition
/// @notice A Reactive Network contract that releases standing orders by calling
///         `ClearlineHub.release`, or ends them with `ClearlineHub.refundRest`, from its own react().
/// @dev The hub calls these with capped gas and ignores reverts; `release` and `refundRest` are
///      refused inside them.
interface IClearlineCondition {
    /// @notice A standing order naming this condition was seen. Check its recipient, destination
    ///         and payout data before acting on it.
    function onArmed(bytes32 standingId, OrderLib.Standing calldata standing) external;

    /// @notice A released part was paid, or came back unpaid. `remaining` can still be released.
    function onReleaseClosed(bytes32 standingId, bytes32 orderId, bool paid, uint256 remaining) external;

    /// @notice The origin confirmed the escrow; releases are accepted from now on.
    function onConfirmed(bytes32 standingId) external;

    /// @notice The owner cancelled, or the condition called `refundRest`; nothing more can be released.
    function onDisarmed(bytes32 standingId) external;
}
