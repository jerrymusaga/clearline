// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ClearlineHubBase} from "../ClearlineHubBase.sol";

/// @title IClearlineHub
/// @notice Every function of the hub at one address: ClearlineHub's own, and the owner functions and
///         reads it runs from ClearlineHubModule.
interface IClearlineHub {
    function react(IReactive.LogRecord calldata log) external;
    function release(bytes32 standingId, uint256 amount) external returns (bytes32 orderId);
    function refundRest(bytes32 standingId) external;
    function module() external view returns (address);
    function registerSpoke(uint256 chainId, address spoke) external;
    function setBudget(uint256 dstChainId, uint128 capacity, uint128 refillPerSecond) external;
    function setTiming(uint64 finalityDelay_, uint64 retryAfter_, uint8 maxAttempts_) external;
    function setCronTopic(uint256 topic) external;
    function kick(bytes32 key) external;
    function writeOff(bytes32 orderId) external;
    function resumeInstant(uint256 originChainId) external;
    function retrySettle(bytes32 orderId) external;
    function setFeeSchedule(uint16[5] calldata feeBps) external;
    function withdrawReact(uint256 amount) external;
    function coverDebt() external;
    function trackOf(bytes32 orderId) external view returns (ClearlineHubBase.Track memory);
    function lpRequestOf(bytes32 key) external view returns (ClearlineHubBase.LpRequest memory);
    function stageOf(bytes32 orderId) external view returns (ClearlineHubBase.Stage);
    function routeTier(uint256 originChainId, uint256 dstChainId) external view returns (uint8);
    function liveCount() external view returns (uint256);
    function chainCount() external view returns (uint256);
    function previewWithdraw(uint256 chainId, uint256 shares)
        external
        view
        returns (uint256 amount, uint256 fee);
    function previewRedeem(uint256 shares) external view returns (uint256);
    function budgetLevel(uint256 dstChainId) external view returns (uint256);
    function standing(bytes32 standingId)
        external
        view
        returns (
            address owner,
            address condition,
            uint256 remaining,
            bool cancelled,
            uint64 armedAt,
            uint32 releases,
            bool confirmed
        );
    function cronTopic() external view returns (uint256);
    function cronActive() external view returns (bool);
    function finalityDelay() external view returns (uint64);
    function retryAfter() external view returns (uint64);
    function maxAttempts() external view returns (uint8);
    function spokeOf(uint256 chainId) external view returns (address);
    function chains(uint256 i) external view returns (uint256);
    function budgets(uint256 dstChainId)
        external
        view
        returns (uint128 capacity, uint128 refillPerSecond, uint128 level, uint64 updatedAt);
    function instantHalted(uint256 originChainId) external view returns (bool);
    function feeSchedule(uint256 tier) external view returns (uint16);
    function repricing() external view returns (bool);
    function feeEpoch() external view returns (uint64);
    function sweepCursor() external view returns (uint256);
    function sharesOf(address lp) external view returns (uint256);
    function totalShares() external view returns (uint256);
    function inventory(uint256 chainId) external view returns (uint256);
    function inventoryShortfall(uint256 chainId) external view returns (uint256);
    function totalShortfall() external view returns (uint256);
    function depositCredited(uint256 chainId, uint256 depositId) external view returns (bool);
    function committed(uint256 chainId) external view returns (uint256);
    function lpReserved(uint256 chainId) external view returns (uint256);
    function totalInventory() external view returns (uint256);
    function totalLpReserved() external view returns (uint256);
    function pendingDeposits(bytes32 key)
        external
        view
        returns (
            uint256 chainId,
            address lp,
            uint256 depositId,
            uint256 amount,
            uint64 seenAt,
            uint64 lastActionAt,
            uint8 attempts,
            bool open
        );
    function totalPendingDeposits() external view returns (uint256);
    function waitingHead(uint256 chainId) external view returns (uint256);
    function waitingCount(uint256 chainId) external view returns (uint256);
    function pendingCredit() external view returns (uint256);
    function standingOf(bytes32 orderId) external view returns (bytes32);
    function totalAssets() external view returns (uint256);
    function available(uint256 chainId) external view returns (uint256);
    function withdrawalFeeBps(uint256 chainId) external view returns (uint16);
    function depositKey(uint256 chainId, uint256 depositId) external pure returns (bytes32);
    function lpRequestKey(uint256 chainId, uint256 requestId) external pure returns (bytes32);
    function CRON1_TOPIC() external view returns (uint256);
    function CRON10_TOPIC() external view returns (uint256);
    function RELEASE_WINDOW() external view returns (uint64);
    function owner() external view returns (address);
    function transferOwnership(address newOwner) external;
}
