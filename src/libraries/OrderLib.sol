// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title OrderLib
/// @notice The cross-chain order shared by origin spokes, destination spokes and the hub.
/// @dev Every field is committed to by the order id, so the destination can check that the
///      payload it receives from the hub is exactly the order the user opened on the origin.
library OrderLib {
    struct Order {
        uint256 originChainId; // chain where the user escrowed `amount`
        address originSpoke; //   spoke holding the escrow
        uint256 dstChainId; //    chain where `recipient` receives `amountOut`
        uint256 nonce; //         per-origin-spoke counter, makes ids unique
        address sender; //        refunded on the origin if the order expires
        address recipient; //     paid on the destination
        uint256 amount; //        escrowed on the origin (fee included)
        uint256 amountOut; //     paid on the destination
        uint64 fillDeadline; //   unix seconds; the destination never pays after this
    }

    function id(Order memory order) internal pure returns (bytes32) {
        return keccak256(abi.encode(order));
    }
}
