// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ReactiveSim} from "../utils/ReactiveSim.sol";
import {ClearlineHub} from "../../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../../src/ClearlineHubBase.sol";
import {IClearlineHub} from "../../src/interfaces/IClearlineHub.sol";
import {ClearlineSpoke} from "../../src/ClearlineSpoke.sol";
import {OrderLib} from "../../src/libraries/OrderLib.sol";
import {MockCondition, IReleaser} from "../mocks/MockCondition.sol";

/// @notice Drives random traffic through the simulated network.
contract ClearlineHandler is ReactiveSim {
    bytes32[] public orderIds;
    mapping(bytes32 => uint256) public originOf;
    mapping(bytes32 => OrderLib.Order) internal orders;
    address[3] internal users;
    address[2] internal lps;
    address internal solver = makeAddr("solver");
    uint256 public minted;
    MockCondition internal cond;
    bytes32[] public standingIds;
    bytes32[] public releaseIds;
    mapping(bytes32 => OrderLib.Standing) internal standings;

    constructor() {
        _deploy();
        vm.chainId(LASNA);
        cond = new MockCondition(IReleaser(address(hub)));
        users = [makeAddr("u0"), makeAddr("u1"), makeAddr("u2")];
        lps = [makeAddr("lp0"), makeAddr("lp1")];
        // Inventory pricing on, so the campaign also covers requotes and their callbacks.
        vm.chainId(LASNA);
        hub.setFeeSchedule([uint16(1), 5, 10, 20, 40]);
        _deposit(BASE, lps[0], 2000e6);
        _deposit(UNI, lps[0], 500e6);
        minted = 2500e6;
        _pump();
    }

    function open(uint256 seed, uint256 amount, bool fromBase, uint256 window) external {
        amount = bound(amount, 1e6, 1500e6);
        window = bound(window, 30, 600);
        address user = users[seed % 3];
        address recipient = users[(seed / 3) % 3];
        uint256 origin = fromBase ? BASE : UNI;
        (bytes32 id, OrderLib.Order memory order) =
            _openOrder(origin, user, recipient, amount, uint64(window));
        minted += amount;
        orderIds.push(id);
        originOf[id] = origin;
        orders[id] = order;
        _pump();
    }

    function deposit(uint256 seed, uint256 amount, bool onBase) external {
        amount = bound(amount, 1e6, 1000e6);
        _deposit(onBase ? BASE : UNI, lps[seed % 2], amount);
        minted += amount;
        _pump();
    }

    bytes32[] public lpKeys;

    struct Req {
        uint256 chainId;
        uint256 requestId;
        address lp;
    }

    Req[] internal reqs;

    /// @notice A withdrawal with a random fee limit, so some wait for liquidity or for the fee.
    function withdraw(uint256 seed, uint256 shares, bool onBase, uint256 maxFee) external {
        address lp = lps[seed % 2];
        uint256 have = hub.sharesOf(lp);
        if (have == 0) return;
        shares = bound(shares, 1, have);
        uint256 chainId = onBase ? BASE : UNI;
        vm.chainId(chainId);
        vm.prank(lp);
        uint256 requestId = _spoke(chainId).requestWithdrawal(shares, uint16(bound(maxFee, 0, 50)));
        lpKeys.push(hub.lpRequestKey(chainId, requestId));
        reqs.push(Req(chainId, requestId, lp));
        _pump();
    }

    function cancel(uint256 i) external {
        if (reqs.length == 0) return;
        Req memory r = reqs[i % reqs.length];
        vm.chainId(r.chainId);
        vm.prank(r.lp);
        try _spoke(r.chainId).cancelWithdrawal(r.requestId) {} catch {}
        _pump();
    }

    /// @notice A standing order, locked against cancelling for up to a day or not at all.
    function openStanding(uint256 seed, uint256 amount, bool fromBase, uint256 lock) external {
        amount = bound(amount, 1e6, 500e6);
        lock = bound(lock, 0, 1 days);
        address owner = users[seed % 3];
        uint256 origin = fromBase ? BASE : UNI;
        ClearlineSpoke s = _spoke(origin);
        vm.chainId(origin);
        _usdc(origin).mint(owner, amount);
        minted += amount;
        uint64 lockedUntil = lock == 0 ? 0 : uint64(vm.getBlockTimestamp() + lock);
        OrderLib.Standing memory st = OrderLib.Standing({
            originChainId: origin,
            originSpoke: address(s),
            dstChainId: _other(origin),
            nonce: s.nonce() + 1,
            owner: owner,
            recipient: users[(seed / 3) % 3],
            amount: amount,
            feeBps: s.feeFor(_other(origin)),
            lockedUntil: lockedUntil,
            condition: address(cond),
            conditionData: "",
            payoutData: ""
        });
        vm.startPrank(owner);
        _usdc(origin).approve(address(s), amount);
        bytes32 id = s.openStanding(st.dstChainId, st.recipient, amount, address(cond), "", "", lockedUntil);
        vm.stopPrank();
        require(id == OrderLib.id(st), "standing mismatch");
        standingIds.push(id);
        standings[id] = st;
        _pump();
    }

    /// @notice The condition releases a random part; refused when not confirmed or too much.
    function releaseStanding(uint256 i, uint256 amount) external {
        if (standingIds.length == 0) return;
        bytes32 id = standingIds[i % standingIds.length];
        (,, uint256 remaining,,,,) = hub.standing(id);
        if (remaining == 0) return;
        vm.chainId(LASNA);
        try cond.fire(id, bound(amount, 1, remaining)) returns (bytes32 orderId) {
            releaseIds.push(orderId);
        } catch {}
        _collectCallbacks();
        _pump();
    }

    /// @notice The condition ends the order and refunds the rest.
    function refundStanding(uint256 i) external {
        if (standingIds.length == 0) return;
        vm.chainId(LASNA);
        try cond.refund(standingIds[i % standingIds.length]) {} catch {}
        _collectCallbacks();
        _pump();
    }

    /// @notice The owner tries to cancel; refused while locked.
    function cancelStanding(uint256 i) external {
        if (standingIds.length == 0) return;
        bytes32 id = standingIds[i % standingIds.length];
        OrderLib.Standing memory st = standings[id];
        vm.chainId(st.originChainId);
        vm.prank(st.owner);
        try _spoke(st.originChainId).cancelStanding(id) {} catch {}
        _pump();
    }

    /// @notice Never more refunded and still held than was escrowed.
    function standingsBounded() external view returns (bool) {
        for (uint256 i; i < standingIds.length; ++i) {
            OrderLib.Standing memory st = standings[standingIds[i]];
            (,,,, uint128 held, uint128 refunded) = _spoke(st.originChainId).standingEscrows(standingIds[i]);
            if (uint256(held) + refunded > st.amount) return false;
        }
        return true;
    }

    /// @notice Once everyone has cancelled and the network is quiet, nothing is left in escrow.
    function standingsEmptied() external view returns (bool) {
        for (uint256 i; i < standingIds.length; ++i) {
            OrderLib.Standing memory st = standings[standingIds[i]];
            (,,,, uint128 held,) = _spoke(st.originChainId).standingEscrows(standingIds[i]);
            if (held != 0) return false;
            (,, uint256 remaining,,,,) = hub.standing(standingIds[i]);
            if (remaining != 0) return false;
        }
        return true;
    }

    function standingCount() external view returns (uint256) {
        return standingIds.length;
    }

    /// @notice Shares in LP balances plus shares set aside for waiting withdrawals.
    function sharesAddUp() external view returns (bool) {
        uint256 held;
        for (uint256 i; i < reqs.length; ++i) {
            ClearlineHubBase.LpRequest memory r =
                hub.lpRequestOf(hub.lpRequestKey(reqs[i].chainId, reqs[i].requestId));
            if (r.waiting) held += r.shares;
        }
        return hub.sharesOf(lps[0]) + hub.sharesOf(lps[1]) + held == hub.totalShares();
    }

    /// @notice A solver pays a random order that is still open on its destination.
    function solverFill(uint256 seed) external {
        if (orderIds.length == 0) return;
        bytes32 id = orderIds[seed % orderIds.length];
        OrderLib.Order memory order = orders[id];
        ClearlineSpoke.PayoutStatus status = _payout(order.dstChainId, id);
        if (status != ClearlineSpoke.PayoutStatus.None && status != ClearlineSpoke.PayoutStatus.Queued) {
            return;
        }
        if (vm.getBlockTimestamp() > order.fillDeadline) return;
        _fill(solver, order, solver);
        minted += order.amountOut;
        _pump();
    }

    /// @notice The hub runs out of funds, or is funded again. While in debt it receives nothing.
    function hubDebt(bool on) external {
        if (on && !_hubInDebt()) _putHubInDebt();
        else if (!on && _hubInDebt()) _coverHubDebt();
    }

    /// @notice The next few spoke events never reach the hub.
    function loseLogs(uint256 n) external {
        dropNextLogs = bound(n, 0, 3);
    }

    /// @dev What anyone can do after the hub has missed events: announce again every order still
    ///      in escrow and every deposit.
    function _announceEverything() internal {
        vm.warp(vm.getBlockTimestamp() + spokeBase.ANNOUNCE_COOLDOWN());
        for (uint256 i; i < orderIds.length; ++i) {
            bytes32 id = orderIds[i];
            uint256 origin = originOf[id];
            if (_escrowStatus(origin, id) != ClearlineSpoke.EscrowStatus.Open) continue;
            vm.chainId(origin);
            _spoke(origin).announce(orders[id]);
        }
        _announceDeposits(BASE);
        _announceDeposits(UNI);
        for (uint256 i; i < standingIds.length; ++i) {
            OrderLib.Standing memory st = standings[standingIds[i]];
            vm.chainId(st.originChainId);
            try _spoke(st.originChainId).announceStanding(st) {} catch {}
        }
        _pump();
    }

    /// @dev Every lock has passed; every owner cancels what is left.
    function _cancelAllStandings() internal {
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        for (uint256 i; i < standingIds.length; ++i) {
            OrderLib.Standing memory st = standings[standingIds[i]];
            vm.chainId(st.originChainId);
            vm.prank(st.owner);
            try _spoke(st.originChainId).cancelStanding(standingIds[i]) {} catch {}
        }
        _pump();
    }

    function _announceDeposits(uint256 chainId) internal {
        vm.chainId(chainId);
        ClearlineSpoke s = _spoke(chainId);
        uint256 n = s.depositNonce();
        for (uint256 id = 1; id <= n; ++id) {
            s.announceDeposit(id);
        }
    }

    function tick(uint256 secs) external {
        _tick(bound(secs, 1, 60));
    }

    function dropNext(uint256 n) external {
        dropNextCallbacks = bound(n, 0, 2);
    }

    /// @notice Let the network finish everything in flight. Anything that ran out of retries
    ///         while callbacks were being dropped is kicked, as an operator would.
    function quiesce() external {
        dropNextCallbacks = 0;
        dropNextLogs = 0;
        if (_hubInDebt()) _coverHubDebt();
        _announceEverything();
        for (uint256 round; round < 5; ++round) {
            _cancelAllStandings();
            vm.chainId(LASNA);
            for (uint256 i; i < orderIds.length; ++i) {
                if (hub.stageOf(orderIds[i]) == ClearlineHubBase.Stage.Stuck) hub.kick(orderIds[i]);
            }
            for (uint256 i; i < releaseIds.length; ++i) {
                if (hub.stageOf(releaseIds[i]) == ClearlineHubBase.Stage.Stuck) hub.kick(releaseIds[i]);
            }
            for (uint256 i; i < lpKeys.length; ++i) {
                try hub.kick(lpKeys[i]) {} catch {}
            }
            for (uint256 i; i < 200 && hub.liveCount() > 0; ++i) {
                _tick(20);
            }
        }
    }

    // --------------------------------------------------------------- views for asserts

    function orderCount() external view returns (uint256) {
        return orderIds.length;
    }

    function spokes() external view returns (ClearlineSpoke, ClearlineSpoke) {
        return (spokeBase, spokeUni);
    }

    function theHub() external view returns (IClearlineHub) {
        return hub;
    }

    function resolution(bytes32 id) external view returns (bool paid, ClearlineSpoke.EscrowStatus escrow) {
        uint256 origin = originOf[id];
        paid = _payout(_other(origin), id) == ClearlineSpoke.PayoutStatus.Paid;
        escrow = _escrowStatus(origin, id);
    }

    function spokeSolvent(bool base) external view returns (bool) {
        ClearlineSpoke s = base ? spokeBase : spokeUni;
        return
            _usdc(base ? BASE : UNI).balanceOf(address(s))
                == s.liquidity() + s.escrowed() + s.unclaimedTotal();
    }

    function totalSupply() external view returns (uint256) {
        return usdcBase.totalSupply() + usdcUni.totalSupply();
    }

    function hubMatchesSpokes() external view returns (bool) {
        return hub.inventory(BASE) == spokeBase.liquidity() && hub.inventory(UNI) == spokeUni.liquidity()
            && hub.pendingCredit() == 0 && hub.totalLpReserved() == 0 && hub.totalShortfall() == 0;
    }
}

contract ClearlineInvariantTest is Test {
    ClearlineHandler internal handler;

    function setUp() public {
        handler = new ClearlineHandler();
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](13);
        selectors[9] = ClearlineHandler.openStanding.selector;
        selectors[10] = ClearlineHandler.releaseStanding.selector;
        selectors[11] = ClearlineHandler.refundStanding.selector;
        selectors[12] = ClearlineHandler.cancelStanding.selector;
        selectors[8] = ClearlineHandler.cancel.selector;
        selectors[5] = ClearlineHandler.solverFill.selector;
        selectors[6] = ClearlineHandler.hubDebt.selector;
        selectors[7] = ClearlineHandler.loseLogs.selector;
        selectors[0] = ClearlineHandler.open.selector;
        selectors[1] = ClearlineHandler.deposit.selector;
        selectors[2] = ClearlineHandler.withdraw.selector;
        selectors[3] = ClearlineHandler.tick.selector;
        selectors[4] = ClearlineHandler.dropNext.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @notice Each spoke's token balance always equals what its books say it holds.
    function invariant_spokesAreSolvent() public view {
        assertTrue(handler.spokeSolvent(true), "Base spoke");
        assertTrue(handler.spokeSolvent(false), "Unichain spoke");
    }

    /// @notice No order is ever both paid on the destination and refunded on the origin, and an
    ///         escrow is only released to the pool for an order that was paid.
    function invariant_noOrderIsPaidAndRefunded() public view {
        uint256 n = handler.orderCount();
        for (uint256 i; i < n; ++i) {
            (bool paid, ClearlineSpoke.EscrowStatus escrow) = handler.resolution(handler.orderIds(i));
            if (escrow == ClearlineSpoke.EscrowStatus.Refunded) assertFalse(paid, "paid and refunded");
            if (escrow == ClearlineSpoke.EscrowStatus.Settled) assertTrue(paid, "settled but not paid");
        }
    }

    function invariant_standingEscrowsNeverGrow() public view {
        assertTrue(handler.standingsBounded(), "held + refunded <= escrowed");
    }

    function invariant_sharesAddUp() public view {
        assertTrue(handler.sharesAddUp(), "balances + waiting == totalShares");
    }

    /// @notice Tokens are only created by the test's own mints.
    function invariant_noTokensCreated() public view {
        assertEq(handler.totalSupply(), handler.minted());
    }

    /// @notice After the network goes quiet, every order is resolved and the hub's ledger
    ///         matches the spokes exactly.
    function afterInvariant() public {
        handler.quiesce();
        IClearlineHub hub = handler.theHub();
        assertEq(hub.liveCount(), 0, "nothing left in flight");
        assertTrue(handler.hubMatchesSpokes(), "hub books == spokes");
        uint256 n = handler.orderCount();
        for (uint256 i; i < n; ++i) {
            bytes32 id = handler.orderIds(i);
            ClearlineHubBase.Stage s = hub.stageOf(id);
            assertTrue(
                s == ClearlineHubBase.Stage.Settled || s == ClearlineHubBase.Stage.Refunded, "order resolved"
            );
            (bool paid, ClearlineSpoke.EscrowStatus escrow) = handler.resolution(id);
            if (paid) assertEq(uint8(escrow), uint8(ClearlineSpoke.EscrowStatus.Settled));
            else assertEq(uint8(escrow), uint8(ClearlineSpoke.EscrowStatus.Refunded));
        }
        assertTrue(handler.spokeSolvent(true) && handler.spokeSolvent(false));
        assertTrue(handler.standingsEmptied(), "every standing escrow released or refunded");
    }
}
