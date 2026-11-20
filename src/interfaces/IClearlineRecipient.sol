// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title IClearlineRecipient
/// @notice Called by the destination spoke right after paying `amount`, with the standing order's
///         payout data. Capped gas; on revert the recipient keeps the tokens and the payout stands.
interface IClearlineRecipient {
    function onClearlinePayout(bytes32 orderId, uint256 amount, bytes calldata data) external;
}
