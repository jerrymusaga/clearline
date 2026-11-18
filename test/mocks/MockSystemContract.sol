// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";

/// @notice Stand-in for Reactive Network's system contract (0x8888...8888). Etched at the real
///         address in tests. Records subscriptions with the network's matching rules and queues
///         callback requests for the test relayer to deliver.
contract MockSystemContract {
    uint256 internal constant REACTIVE_IGNORE =
        0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;

    struct Request {
        address sender;
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    uint256 public totalRequests;
    /// @notice Fees a contract owes. The real network delivers nothing to a contract while this is
    ///         non-zero; the test relayer (ReactiveSim) applies the same rule to the hub.
    mapping(address => uint256) public debt;

    /// @notice Same shape as the real system contract's CallbackRequest event. Requests are
    ///         logged, not stored, so `react()` costs what it would on the real network.
    event CallbackRequest(
        uint256 indexed chainId,
        address indexed sender,
        address indexed recipient,
        uint8 version,
        bytes configuration
    );

    error EmptySubscription();

    /// @notice A payment clears the sender's debt first, as on the real system contract.
    receive() external payable {
        uint256 owed = debt[msg.sender];
        debt[msg.sender] = msg.value >= owed ? 0 : owed - msg.value;
    }

    /// @dev Test hook: a fee that could not be collected.
    function charge(address who, uint256 amount) external {
        debt[who] += amount;
    }

    /// @dev Subscriptions are stored as one hash each, so subscribing costs about what it costs on
    ///      the real network (one storage write) instead of a seven-field struct.
    mapping(bytes32 key => bool) internal _active;
    mapping(address subscriber => uint256) internal _count;

    function _key(
        address subscriber,
        uint256 chainId,
        address contractAddr,
        uint256 t0,
        uint256 t1,
        uint256 t2,
        uint256 t3
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(subscriber, chainId, contractAddr, t0, t1, t2, t3));
    }

    function subscribe(uint256 chainId, address contractAddr, uint256 t0, uint256 t1, uint256 t2, uint256 t3)
        external
    {
        // The real network rejects a subscription with no specific criterion.
        if (
            chainId == 0 && contractAddr == address(0) && t0 == REACTIVE_IGNORE && t1 == REACTIVE_IGNORE
                && t2 == REACTIVE_IGNORE && t3 == REACTIVE_IGNORE
        ) revert EmptySubscription();
        bytes32 key = _key(msg.sender, chainId, contractAddr, t0, t1, t2, t3);
        if (_active[key]) return;
        _active[key] = true;
        _count[msg.sender]++;
    }

    function unsubscribe(
        uint256 chainId,
        address contractAddr,
        uint256 t0,
        uint256 t1,
        uint256 t2,
        uint256 t3
    ) external {
        bytes32 key = _key(msg.sender, chainId, contractAddr, t0, t1, t2, t3);
        if (!_active[key]) return;
        _active[key] = false;
        _count[msg.sender]--;
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config) external {
        totalRequests++;
        emit CallbackRequest(config.chainId, msg.sender, config.recipient, 0, abi.encode(config));
    }

    function requestCallback(ISystemContract.CallbackVersion version, bytes memory config) external {
        ISystemContract.CallbackConfiguration_V_1_0 memory c =
            abi.decode(config, (ISystemContract.CallbackConfiguration_V_1_0));
        totalRequests++;
        emit CallbackRequest(c.chainId, msg.sender, c.recipient, uint8(version), config);
    }

    // ------------------------------------------------------------------ test helpers

    function subscriptionCount(address subscriber) external view returns (uint256) {
        return _count[subscriber];
    }

    /// @notice Whether any subscription of `subscriber` matches `log`: each criterion is either the
    ///         log's own value or the wildcard (chain 0, address 0, REACTIVE_IGNORE).
    function matches(address subscriber, IReactive.LogRecord memory log) external view returns (bool) {
        uint256[4] memory topics = [log.topic0, log.topic1, log.topic2, log.topic3];
        for (uint256 m; m < 64; ++m) {
            uint256[4] memory t;
            for (uint256 i; i < 4; ++i) {
                t[i] = (m >> (2 + i)) & 1 == 1 ? REACTIVE_IGNORE : topics[i];
            }
            bytes32 key = _key(
                subscriber,
                m & 1 == 1 ? 0 : log.chainId,
                (m >> 1) & 1 == 1 ? address(0) : log.contractAddress,
                t[0],
                t[1],
                t[2],
                t[3]
            );
            if (_active[key]) return true;
        }
        return false;
    }
}
