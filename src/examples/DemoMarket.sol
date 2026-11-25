// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title DemoMarket
/// @notice A testnet stand-in for a prediction market's resolution, for EventTrigger demos. Each
///         market is resolved once, by whoever created it.
contract DemoMarket {
    uint256 public constant YES = 1;
    uint256 public constant NO = 2;

    mapping(uint256 marketId => address) public creatorOf;
    mapping(uint256 marketId => uint256) public outcomeOf;
    uint256 public markets;

    event Created(uint256 indexed marketId, address indexed creator, string question);
    event Resolved(uint256 indexed marketId, uint256 outcome);

    error NotCreator();
    error AlreadyResolved();
    error BadOutcome();

    function create(string calldata question) external returns (uint256 marketId) {
        marketId = ++markets;
        creatorOf[marketId] = msg.sender;
        emit Created(marketId, msg.sender, question);
    }

    function resolve(uint256 marketId, uint256 outcome) external {
        if (msg.sender != creatorOf[marketId]) revert NotCreator();
        if (outcomeOf[marketId] != 0) revert AlreadyResolved();
        if (outcome != YES && outcome != NO) revert BadOutcome();
        outcomeOf[marketId] = outcome;
        emit Resolved(marketId, outcome);
    }
}
