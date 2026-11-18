// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title IClearlineRecipient
/// @notice A contract paid by Clearline can act on the payment in the same transaction: the
///         destination spoke transfers `amount`, then calls this with the standing order's payout
///         data (for example, which loan to repay). It runs under a gas cap; if it reverts, the
///         recipient keeps the tokens and the payout still counts as paid.
interface IClearlineRecipient {
    function onClearlinePayout(bytes32 orderId, uint256 amount, bytes calldata data) external;
}
