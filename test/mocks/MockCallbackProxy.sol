// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Stand-in for a destination chain's callback proxy. Like the real proxy it keeps part
///         of the requested gas for its own accounting and reports a failed call as
///         CallbackFailure instead of reverting.
contract MockCallbackProxy {
    /// @dev Approximates the proxy's reserved _extraGas + _maxChargeGas.
    uint256 public constant OVERHEAD = 150_000;

    event CallbackDelivered(address indexed recipient, uint256 gasUsed);
    event CallbackFailure(address indexed recipient, bytes reason);

    receive() external payable {}

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    function deliver(address recipient, uint64 gasLimit, bytes calldata payload) external returns (bool ok) {
        if (gasLimit <= OVERHEAD) {
            emit CallbackFailure(recipient, "InsufficientGas");
            return false;
        }
        uint256 start = gasleft();
        bytes memory ret;
        (ok, ret) = recipient.call{gas: gasLimit - OVERHEAD}(payload);
        if (ok) emit CallbackDelivered(recipient, start - gasleft());
        else emit CallbackFailure(recipient, ret);
    }
}
