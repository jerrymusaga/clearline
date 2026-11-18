// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Stand-in for a Chainlink aggregator in tests: an 8-decimal answer that emits
///         AnswerUpdated on every new round, as the ETH/USD aggregator on Base Sepolia does.
contract MockAggregator {
    uint8 public constant decimals = 8;
    int256 public latestAnswer;
    uint80 public round;
    uint256 public updatedAt;

    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);

    constructor(int256 answer) {
        push(answer);
    }

    function push(int256 answer) public {
        latestAnswer = answer;
        round++;
        updatedAt = block.timestamp;
        emit AnswerUpdated(answer, round, block.timestamp);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (round, latestAnswer, updatedAt, updatedAt, round);
    }
}

/// @notice Morpho's oracle for one Chainlink feed, as MorphoChainlinkOracleV2 computes it:
///         the answer times 10^(36 + loan decimals - collateral decimals - feed decimals).
contract MockChainlinkOracle {
    MockAggregator public immutable feed;
    uint256 public immutable scale;

    constructor(MockAggregator feed_, uint256 scale_) {
        feed = feed_;
        scale = scale_;
    }

    function price() external view returns (uint256) {
        return uint256(feed.latestAnswer()) * scale;
    }
}

/// @notice 18-decimal collateral token for tests.
contract MockWETH is ERC20 {
    constructor() ERC20("Wrapped Ether", "WETH") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
