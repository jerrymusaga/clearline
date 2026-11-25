// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice A prediction market for tests: anyone resolves any market.
contract MockMarket {
    event Resolved(uint256 indexed marketId, uint256 outcome);

    function resolve(uint256 marketId, uint256 outcome) external {
        emit Resolved(marketId, outcome);
    }
}

/// @notice Emits Chainlink's AnswerUpdated, where the answer is the first indexed topic.
contract MockAnswerFeed {
    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);

    uint256 public round;

    function push(int256 answer) external {
        emit AnswerUpdated(answer, ++round, block.timestamp);
    }
}
