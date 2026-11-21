// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

import {ClearlineHub} from "../../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../../src/ClearlineHubBase.sol";
import {ClearlineHubModule} from "../../src/ClearlineHubModule.sol";
import {IClearlineHub} from "../../src/interfaces/IClearlineHub.sol";
import {ClearlineSpoke} from "../../src/ClearlineSpoke.sol";
import {IClearlineSpoke} from "../../src/interfaces/IClearlineSpoke.sol";
import {OrderLib} from "../../src/libraries/OrderLib.sol";
import {MockSystemContract} from "../mocks/MockSystemContract.sol";
import {MockCallbackProxy} from "../mocks/MockCallbackProxy.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";

/// @notice A two-chain Clearline deployment plus a simulated Reactive Network, all in one EVM.
///
///         Chains are simulated by switching `block.chainid` before every call. The relayer
///         (`_pump`) does what the real network does: it hands every spoke log that matches one
///         of the hub's subscriptions to `hub.react()` as the system contract, then delivers
///         each requested callback through the destination chain's callback proxy, with the
///         requested gas limit and the hub's address injected as the first argument.
///         Each hop advances time by `hopDelay`, about one Lasna block.
abstract contract ReactiveSim is Test {
    address internal constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;

    uint256 internal constant BASE = 84_532; // Base Sepolia
    uint256 internal constant UNI = 1301; // Unichain Sepolia
    uint256 internal constant LASNA = 5_318_007; // Reactive Lasna

    uint16 internal constant FEE_BPS = 5;
    uint64 internal constant FINALITY_DELAY = 60;
    uint64 internal constant RETRY_AFTER = 20;
    uint8 internal constant MAX_ATTEMPTS = 5;
    uint128 internal constant BUDGET_CAP = 1000e6;
    uint128 internal constant BUDGET_REFILL = 10e6; // per second

    MockSystemContract internal sys;
    IClearlineHub internal hub;
    ClearlineSpoke internal spokeBase;
    ClearlineSpoke internal spokeUni;
    MockUSDC internal usdcBase;
    MockUSDC internal usdcUni;
    MockCallbackProxy internal proxyBase;
    MockCallbackProxy internal proxyUni;

    mapping(address emitter => uint256 chainId) internal chainOfEmitter;
    /// @notice Simulated time at which each order's Delivered log was emitted.
    mapping(bytes32 orderId => uint256) internal deliveredAt;
    /// @notice The most recent order whose Delivered log was relayed.
    bytes32 internal lastDelivered;

    /// @notice Reactive Network's per-transaction gas cap; every react() runs under it.
    uint256 internal constant REACT_GAS_CAP = 900_000;

    MockSystemContract.Request[] internal pendingCallbacks;
    uint256 internal maxReactGas;

    uint64 internal hopDelay = 1;
    uint256 internal dropNextCallbacks;
    /// @notice Lose the next N spoke logs instead of handing them to the hub.
    uint256 internal dropNextLogs;
    uint256 internal logsLost;
    uint256 internal callbacksDelivered;
    uint256 internal callbacksFailed;
    uint256 internal callbacksDropped;
    uint256 internal reactions;
    uint256 internal txCounter;

    function _deploy() internal {
        vm.warp(1_800_000_000);
        vm.recordLogs();

        vm.chainId(LASNA);
        MockSystemContract impl = new MockSystemContract();
        vm.etch(SYSTEM, address(impl).code);
        sys = MockSystemContract(payable(SYSTEM));
        vm.deal(address(this), 1000 ether);
        hub = IClearlineHub(
            address(
                new ClearlineHub{value: 10 ether}(
                    FINALITY_DELAY,
                    RETRY_AFTER,
                    MAX_ATTEMPTS,
                    0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687,
                    address(new ClearlineHubModule())
                )
            )
        );

        vm.chainId(BASE);
        usdcBase = new MockUSDC();
        proxyBase = new MockCallbackProxy();
        spokeBase = new ClearlineSpoke{value: 1 ether}(
            usdcBase, IPayable(payable(address(proxyBase))), address(hub), FEE_BPS, address(this)
        );
        spokeBase.setRoute(UNI, true);

        vm.chainId(UNI);
        usdcUni = new MockUSDC();
        proxyUni = new MockCallbackProxy();
        spokeUni = new ClearlineSpoke{value: 1 ether}(
            usdcUni, IPayable(payable(address(proxyUni))), address(hub), FEE_BPS, address(this)
        );
        spokeUni.setRoute(BASE, true);

        vm.chainId(LASNA);
        hub.registerSpoke(BASE, address(spokeBase));
        hub.registerSpoke(UNI, address(spokeUni));
        hub.setBudget(BASE, BUDGET_CAP, BUDGET_REFILL);
        hub.setBudget(UNI, BUDGET_CAP, BUDGET_REFILL);

        chainOfEmitter[address(spokeBase)] = BASE;
        chainOfEmitter[address(spokeUni)] = UNI;

        vm.label(address(hub), "hub");
        vm.label(address(spokeBase), "spokeBase");
        vm.label(address(spokeUni), "spokeUni");
        vm.label(SYSTEM, "system");
        _pump();
    }

    // =====================================================================================
    //                                     Relayer
    // =====================================================================================

    /// @notice Run the network until nothing is left to relay.
    function _pump() internal returns (uint256 rounds) {
        for (; rounds < 64; ++rounds) {
            bool progressed = _relayLogs();
            if (_relayCallbacks()) progressed = true;
            if (!progressed) break;
        }
        require(rounds < 64, "relayer did not converge");
    }

    /// @notice Hand every recorded spoke log that matches a hub subscription to `hub.react()`.
    function _relayLogs() internal returns (bool progressed) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 emittedAt = vm.getBlockTimestamp();
        bool warped;
        for (uint256 i; i < logs.length; ++i) {
            uint256 chainId = chainOfEmitter[logs[i].emitter];
            if (chainId == 0) continue;
            if (
                logs[i].topics[0] == IClearlineSpoke.Delivered.selector && deliveredAt[logs[i].topics[1]] == 0
            ) {
                deliveredAt[logs[i].topics[1]] = emittedAt;
                lastDelivered = logs[i].topics[1];
            }
            IReactive.LogRecord memory rec = _record(chainId, logs[i]);
            if (sys.matches(address(hub), rec)) {
                // A contract in debt receives nothing, and what it missed is not delivered later.
                if (_hubInDebt()) {
                    logsLost++;
                } else if (dropNextLogs > 0) {
                    dropNextLogs--;
                    logsLost++;
                } else {
                    if (!warped) {
                        vm.warp(vm.getBlockTimestamp() + hopDelay); // origin block -> Lasna block
                        warped = true;
                    }
                    _react(rec);
                    progressed = true;
                }
            }
            // Other reactive contracts on the network (an app built on Clearline) get their logs too.
            for (uint256 j; j < otherReactors.length; ++j) {
                address reactor = otherReactors[j];
                if (!sys.matches(reactor, rec) || sys.debt(reactor) > 0) continue;
                if (!warped) {
                    vm.warp(vm.getBlockTimestamp() + hopDelay);
                    warped = true;
                }
                _reactOn(reactor, rec);
                progressed = true;
            }
        }
    }

    /// @notice Reactive contracts besides the hub that the relayer serves.
    address[] internal otherReactors;

    function _reactOn(address reactor, IReactive.LogRecord memory rec) internal {
        uint256 prev = block.chainid;
        vm.chainId(LASNA);
        vm.prank(SYSTEM);
        uint256 before = gasleft();
        IReactive(payable(reactor)).react{gas: REACT_GAS_CAP}(rec);
        uint256 used = before - gasleft();
        if (used > maxReactGas) maxReactGas = used;
        reactions++;
        otherReactions++;
        vm.chainId(prev);
        _collectCallbacks();
    }

    uint256 internal otherReactions;

    /// @notice Advance `seconds_` and deliver one cron tick to every contract subscribed to `topic`.
    function _tickAll(uint256 seconds_, uint256 topic) internal {
        _pump();
        vm.warp(vm.getBlockTimestamp() + seconds_);
        IReactive.LogRecord memory rec;
        rec.chainId = LASNA;
        rec.contractAddress = CRON_SOURCE;
        rec.topic0 = topic;
        rec.data = abi.encode(block.number);
        rec.opCode = 1;
        if (sys.matches(address(hub), rec) && !_hubInDebt()) _react(rec);
        for (uint256 j; j < otherReactors.length; ++j) {
            if (sys.matches(otherReactors[j], rec) && sys.debt(otherReactors[j]) == 0) {
                _reactOn(otherReactors[j], rec);
            }
        }
        _pump();
    }

    /// @notice Deliver every callback the hub requested, through the destination's proxy.
    function _relayCallbacks() internal returns (bool progressed) {
        MockSystemContract.Request[] memory reqs = pendingCallbacks;
        delete pendingCallbacks;
        if (reqs.length == 0) return false;
        vm.warp(vm.getBlockTimestamp() + hopDelay); // Lasna block -> destination block
        for (uint256 i; i < reqs.length; ++i) {
            _deliver(reqs[i]);
        }
        return true;
    }

    function _react(IReactive.LogRecord memory rec) internal {
        uint256 prev = block.chainid;
        vm.chainId(LASNA);
        vm.prank(SYSTEM);
        uint256 before = gasleft();
        hub.react{gas: REACT_GAS_CAP}(rec); // a revert here (e.g. out of gas) fails the test
        uint256 used = before - gasleft();
        if (used > maxReactGas) maxReactGas = used;
        reactions++;
        vm.chainId(prev);
        _collectCallbacks();
    }

    /// @notice Queue the callback requests the hub just made (logged by the system contract).
    ///         Called after every react(), and by tests after an owner call that requests one.
    function _collectCallbacks() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != SYSTEM || logs[i].topics[0] != MockSystemContract.CallbackRequest.selector)
            {
                continue;
            }
            (, bytes memory config) = abi.decode(logs[i].data, (uint8, bytes));
            ISystemContract.CallbackConfiguration_V_1_0 memory c =
                abi.decode(config, (ISystemContract.CallbackConfiguration_V_1_0));
            pendingCallbacks.push(
                MockSystemContract.Request({
                    sender: address(uint160(uint256(logs[i].topics[2]))),
                    chainId: c.chainId,
                    recipient: c.recipient,
                    gasLimit: c.gasLimit,
                    payload: c.payload
                })
            );
        }
    }

    function _deliver(MockSystemContract.Request memory req) internal {
        if (dropNextCallbacks > 0) {
            dropNextCallbacks--;
            callbacksDropped++;
            return;
        }
        MockCallbackProxy proxy = req.chainId == BASE
            ? proxyBase
            : req.chainId == UNI ? proxyUni : MockCallbackProxy(payable(address(0)));
        require(address(proxy) != address(0), "callback to unknown chain");
        bytes memory payload = req.payload;
        address sender = req.sender;
        assembly {
            // Overwrite the first argument with the requesting reactive contract, as the network does.
            mstore(add(payload, 36), sender)
        }
        vm.chainId(req.chainId);
        bool ok = proxy.deliver(req.recipient, req.gasLimit, payload);
        if (ok) callbacksDelivered++;
        else callbacksFailed++;
    }

    function _record(uint256 chainId, Vm.Log memory log) internal returns (IReactive.LogRecord memory rec) {
        rec.chainId = chainId;
        rec.contractAddress = log.emitter;
        rec.opCode = log.topics.length;
        if (log.topics.length > 0) rec.topic0 = uint256(log.topics[0]);
        if (log.topics.length > 1) rec.topic1 = uint256(log.topics[1]);
        if (log.topics.length > 2) rec.topic2 = uint256(log.topics[2]);
        if (log.topics.length > 3) rec.topic3 = uint256(log.topics[3]);
        rec.data = log.data;
        rec.blockNumber = block.number;
        rec.txHash = ++txCounter;
    }

    /// @notice Let `finalityDelay` pass and sweep until the origins have confirmed what was pending
    ///         (deposits, standing orders, held orders).
    function _finalize() internal {
        _tick(FINALITY_DELAY);
        for (uint256 i; i < 4; ++i) {
            _tick(1);
        }
    }

    /// @notice Advance `seconds_` and deliver one cron tick, if the hub is subscribed to cron.
    function _tick(uint256 seconds_) internal {
        _pump(); // relay anything already emitted before time moves on
        vm.warp(vm.getBlockTimestamp() + seconds_);
        IReactive.LogRecord memory rec;
        rec.chainId = LASNA;
        rec.contractAddress = CRON_SOURCE;
        rec.topic0 = hub.cronTopic();
        rec.data = abi.encode(block.number);
        rec.opCode = 1;
        if (!sys.matches(address(hub), rec) || _hubInDebt()) return;
        _react(rec);
        _pump();
    }

    // =====================================================================================
    //                                    Hub in debt
    // =====================================================================================

    function _hubInDebt() internal view returns (bool) {
        return sys.debt(address(hub)) > 0;
    }

    /// @notice A fee the hub could not pay. From here it receives no logs and no cron ticks.
    function _putHubInDebt() internal {
        sys.charge(address(hub), 0.01 ether);
    }

    /// @notice Anyone settles the hub's debt from the hub's own balance.
    function _coverHubDebt() internal {
        uint256 prev = block.chainid;
        vm.chainId(LASNA);
        hub.coverDebt();
        vm.chainId(prev);
    }

    /// @notice Anyone announces an order again on its origin, once the cooldown has passed.
    function _announce(OrderLib.Order memory order) internal {
        ClearlineSpoke s = _spoke(order.originChainId);
        vm.chainId(order.originChainId);
        vm.warp(vm.getBlockTimestamp() + s.ANNOUNCE_COOLDOWN());
        s.announce(order);
    }

    function _announceDeposit(uint256 chainId, uint256 depositId) internal {
        ClearlineSpoke s = _spoke(chainId);
        vm.chainId(chainId);
        vm.warp(vm.getBlockTimestamp() + s.ANNOUNCE_COOLDOWN());
        s.announceDeposit(depositId);
    }

    function _ticks(uint256 n, uint256 seconds_) internal {
        for (uint256 i; i < n; ++i) {
            _tick(seconds_);
        }
    }

    function _cronSubscribed() internal view returns (bool) {
        IReactive.LogRecord memory rec;
        rec.chainId = LASNA;
        rec.contractAddress = CRON_SOURCE;
        rec.topic0 = hub.cronTopic();
        return sys.matches(address(hub), rec);
    }

    // =====================================================================================
    //                                   User actions
    // =====================================================================================

    function _spoke(uint256 chainId) internal view returns (ClearlineSpoke) {
        return chainId == BASE ? spokeBase : spokeUni;
    }

    function _usdc(uint256 chainId) internal view returns (MockUSDC) {
        return chainId == BASE ? usdcBase : usdcUni;
    }

    function _other(uint256 chainId) internal pure returns (uint256) {
        return chainId == BASE ? UNI : BASE;
    }

    function _open(uint256 originChainId, address user, address recipient, uint256 amount, uint64 window)
        internal
        returns (bytes32 orderId)
    {
        vm.chainId(originChainId);
        ClearlineSpoke s = _spoke(originChainId);
        MockUSDC t = _usdc(originChainId);
        t.mint(user, amount);
        vm.startPrank(user);
        t.approve(address(s), amount);
        orderId = s.open(_other(originChainId), recipient, amount, uint64(vm.getBlockTimestamp()) + window);
        vm.stopPrank();
    }

    /// @notice Open an order and return it in full, as a solver would read it from the origin log.
    function _openOrder(uint256 originChainId, address user, address recipient, uint256 amount, uint64 window)
        internal
        returns (bytes32 orderId, OrderLib.Order memory order)
    {
        vm.chainId(originChainId);
        ClearlineSpoke s = _spoke(originChainId);
        uint256 dst = _other(originChainId);
        (uint256 amountOut,) = s.quote(dst, amount);
        order = OrderLib.Order({
            originChainId: originChainId,
            originSpoke: address(s),
            dstChainId: dst,
            nonce: s.nonce() + 1,
            sender: user,
            recipient: recipient,
            amount: amount,
            amountOut: amountOut,
            fillDeadline: uint64(vm.getBlockTimestamp()) + window
        });
        orderId = _open(originChainId, user, recipient, amount, window);
        require(orderId == OrderLib.id(order), "order mismatch");
    }

    /// @notice A solver pays `order` on its destination from their own tokens.
    function _fill(address solver, OrderLib.Order memory order, address repayTo) internal {
        vm.chainId(order.dstChainId);
        ClearlineSpoke s = _spoke(order.dstChainId);
        MockUSDC t = _usdc(order.dstChainId);
        t.mint(solver, order.amountOut);
        vm.startPrank(solver);
        t.approve(address(s), order.amountOut);
        s.fill(order, repayTo);
        vm.stopPrank();
    }

    /// @notice Show the hub an OrderOpened log for `order` without it existing on the origin:
    ///         what the hub is left with after the origin chain reorganizes a deposit away.
    function _reportOrder(OrderLib.Order memory order) internal returns (bytes32 id) {
        id = OrderLib.id(order);
        IReactive.LogRecord memory rec;
        rec.chainId = order.originChainId;
        rec.contractAddress = order.originSpoke;
        rec.topic0 = uint256(IClearlineSpoke.OrderOpened.selector);
        rec.topic1 = uint256(id);
        rec.opCode = 2;
        rec.data = abi.encode(order);
        _react(rec);
    }

    function _deposit(uint256 chainId, address lp, uint256 amount) internal {
        vm.chainId(chainId);
        ClearlineSpoke s = _spoke(chainId);
        MockUSDC t = _usdc(chainId);
        t.mint(lp, amount);
        vm.startPrank(lp);
        t.approve(address(s), amount);
        s.depositLiquidity(amount);
        vm.stopPrank();
    }

    function _requestWithdrawal(uint256 chainId, address lp, uint256 shares)
        internal
        returns (uint256 requestId)
    {
        vm.chainId(chainId);
        vm.prank(lp);
        requestId = _spoke(chainId).requestWithdrawal(shares, 10_000); // any fee
    }

    function _amountOut(uint256 amount) internal pure returns (uint256) {
        return amount - (amount * FEE_BPS) / 10_000;
    }

    function _stage(bytes32 orderId) internal view returns (ClearlineHubBase.Stage) {
        return hub.stageOf(orderId);
    }

    function _payout(uint256 chainId, bytes32 key) internal view returns (ClearlineSpoke.PayoutStatus) {
        return _spoke(chainId).payoutStatus(key);
    }

    function _escrowStatus(uint256 chainId, bytes32 orderId)
        internal
        view
        returns (ClearlineSpoke.EscrowStatus s)
    {
        (,,, s,) = _spoke(chainId).escrows(orderId);
    }

    /// @notice Every spoke's books must match its token balance.
    function _assertSpokeSolvent(uint256 chainId) internal view {
        ClearlineSpoke s = _spoke(chainId);
        assertEq(
            _usdc(chainId).balanceOf(address(s)),
            s.liquidity() + s.escrowed() + s.unclaimedTotal(),
            "spoke balance != liquidity + escrowed + unclaimed"
        );
    }

    /// @notice Once the network is quiet, the hub's ledger must match the spokes exactly.
    function _assertHubMatchesSpokes() internal view {
        assertEq(hub.inventory(BASE), spokeBase.liquidity(), "hub inventory(BASE) != spoke liquidity");
        assertEq(hub.inventory(UNI), spokeUni.liquidity(), "hub inventory(UNI) != spoke liquidity");
        assertEq(hub.pendingCredit(), 0, "pending credit at rest");
        assertEq(hub.totalLpReserved(), 0, "reserved at rest");
        assertEq(hub.totalShortfall(), 0, "shortfall at rest");
        assertEq(hub.totalPendingDeposits(), 0, "unconfirmed deposits at rest");
        assertEq(hub.totalAssets(), spokeBase.liquidity() + spokeUni.liquidity(), "total assets");
    }
}
