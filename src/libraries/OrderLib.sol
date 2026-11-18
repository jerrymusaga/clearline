// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title OrderLib
/// @notice The cross-chain order shared by origin spokes, destination spokes and the hub, and
///         the standing order that releases into them.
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

    /// @notice Money escrowed on one chain now, to be paid on another chain later, in one or more
    ///         parts, whenever `condition` (a contract on Reactive Network) releases it.
    struct Standing {
        uint256 originChainId; // chain where `amount` is escrowed
        address originSpoke;
        uint256 dstChainId; //    chain where each released part is paid
        uint256 nonce;
        address owner; //         may cancel; refunded what was never released
        address recipient; //     paid each released part on the destination
        uint256 amount;
        uint16 feeBps; //         fixed when opened, charged on each released part
        address condition; //     the only contract that may release it
        bytes conditionData; //   for the condition (for example, the loan to protect)
        bytes payoutData; //      handed to the recipient with each payout; empty for a plain transfer
    }

    /// @notice Orders released from a standing order carry this bit in their nonce. Solvers cannot
    ///         fill them: their payout data must reach the recipient, and only the pool sends it.
    uint256 internal constant RELEASE_BIT = 1 << 255;

    function id(Order memory order) internal pure returns (bytes32) {
        return keccak256(abi.encode(order));
    }

    function id(Standing memory standing) internal pure returns (bytes32) {
        return keccak256(abi.encode("clearline.standing", standing));
    }

    /// @notice The nonce of the `seq`th release of a standing order.
    function releaseNonce(bytes32 standingId, uint256 seq) internal pure returns (uint256) {
        return RELEASE_BIT | (uint256(keccak256(abi.encode(standingId, seq))) >> 1);
    }

    function isRelease(Order memory order) internal pure returns (bool) {
        return order.nonce & RELEASE_BIT != 0;
    }
}
