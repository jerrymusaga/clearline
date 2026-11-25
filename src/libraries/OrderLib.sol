// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title OrderLib
/// @notice The order and standing order shared by the spokes and the hub.
/// @dev Ids commit to every field, so the destination can check the hub's payload.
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

    /// @notice Escrowed on one chain, paid on another in parts when `condition` releases it.
    struct Standing {
        uint256 originChainId; // chain where `amount` is escrowed
        address originSpoke;
        uint256 dstChainId; //    chain where each released part is paid
        uint256 nonce;
        address owner; //         may cancel; refunded what was never released
        address recipient; //     paid each released part on the destination
        uint256 amount;
        uint16 feeBps; //         fixed when opened, charged on each released part
        uint64 lockedUntil; //    unix seconds; the owner cannot cancel before it (0: any time)
        address condition; //     the only contract that may release it
        bytes conditionData; //   for the condition (for example, the loan to protect)
        bytes payoutData; //      handed to the recipient with each payout; empty for a plain transfer
    }

    /// @notice Set in the nonce of released parts; spokes refuse solver fills of them.
    uint256 internal constant RELEASE_BIT = 1 << 255;

    /// @notice Kinds for `IClearlineSpoke.confirm`.
    uint8 internal constant CONFIRM_ORDER = 1;
    uint8 internal constant CONFIRM_STANDING = 2;
    uint8 internal constant CONFIRM_DEPOSIT = 3;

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
