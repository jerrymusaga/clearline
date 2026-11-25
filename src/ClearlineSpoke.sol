// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IClearlineRecipient} from "./interfaces/IClearlineRecipient.sol";
import {IClearlineSpoke} from "./interfaces/IClearlineSpoke.sol";
import {OrderLib} from "./libraries/OrderLib.sol";

/// @title ClearlineSpoke
/// @notice One per chain: holds pool liquidity, escrows outgoing orders and pays incoming ones on
///         the hub's callbacks. The destination alone decides paid or expired.
/// @dev Callbacks are idempotent: a repeat re-emits the current state, so the hub can retry.
contract ClearlineSpoke is IClearlineSpoke, AbstractCallback, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum EscrowStatus {
        None,
        Open,
        Settled,
        Refunded
    }
    enum PayoutStatus {
        None,
        Queued,
        Paid,
        Expired,
        Failed
    }

    struct Escrow {
        address sender;
        uint40 fillDeadline;
        uint40 announcedAt; // for the `announce` cooldown
        EscrowStatus status;
        uint256 amount;
    }

    /// @notice Kept so the deposit can be announced again, and confirmed.
    struct LpDeposit {
        address lp;
        uint40 announcedAt;
        uint256 amount;
    }

    /// @notice Fee for one outbound route, as last quoted by the hub.
    struct RouteFee {
        uint16 feeBps;
        bool quoted;
        uint64 epoch;
    }

    struct Payout {
        bytes32 key;
        address to;
        uint64 deadline; // orders only; LP payouts never expire
        bool isLp;
        uint256 amount;
        uint256 requestId; // LP payouts only
    }

    /// @notice Money escrowed here for a standing order, until its parts settle or it is refunded.
    struct StandingEscrow {
        address owner;
        uint40 announcedAt;
        bool cancelRequested;
        uint40 lockedUntil;
        uint128 held; //     still here: neither settled into liquidity nor refunded
        uint128 refunded; // returned to the owner so far
    }

    /// @notice An EIP-2612 signature approving this spoke to pull the order amount.
    struct Permit {
        uint256 deadline;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    uint16 public constant MAX_FEE_BPS = 100; // 1%
    /// @notice Queue entries processed per call (gas bound).
    uint256 public constant MAX_INLINE_DRAIN = 5;
    /// @notice Between announcements of the same order or deposit; each costs the hub a reaction.
    uint40 public constant ANNOUNCE_COOLDOWN = 60 seconds;
    /// @notice Gas cap on a recipient's onClearlinePayout.
    uint256 public constant PAYOUT_CALL_GAS = 300_000;
    /// @notice Longest condition or payout data a standing order may carry.
    uint256 public constant MAX_DATA_LENGTH = 512;
    /// @notice Longest a standing order can be locked against cancelling.
    uint64 public constant MAX_LOCK = 365 days;

    IERC20 public immutable token;

    uint16 public feeBps;
    bool public paused;
    uint64 public minFillWindow = 30 seconds;
    uint64 public maxFillWindow = 1 days;
    uint256 public minAmount = 1;
    uint256 public nonce;
    uint256 public withdrawalNonce;
    uint256 public depositNonce;

    struct Withdrawal {
        address lp;
        uint40 cancelRequestedAt;
    }

    mapping(uint256 requestId => Withdrawal) public withdrawals;

    /// @notice Pool-owned tokens available to pay out.
    uint256 public liquidity;
    /// @notice User tokens held for open orders originating here.
    uint256 public escrowed;
    /// @notice Sum of payouts waiting in the queue.
    uint256 public queuedTotal;
    /// @notice Refunds that could not be transferred (e.g. a blocklisted sender), claimable later.
    uint256 public unclaimedTotal;

    mapping(uint256 chainId => bool) public isRoute;
    mapping(bytes32 orderId => Escrow) public escrows;
    mapping(uint256 depositId => LpDeposit) public lpDeposits;
    mapping(bytes32 key => PayoutStatus) public payoutStatus;
    mapping(address => uint256) public unclaimed;
    mapping(uint256 dstChainId => RouteFee) public routeFees;
    /// @notice For orders a solver paid here: who they asked to be repaid on the origin.
    mapping(bytes32 orderId => address) public fillerOf;
    mapping(bytes32 standingId => StandingEscrow) public standingEscrows;
    /// @notice Released parts of standing orders whose escrow has moved into liquidity.
    mapping(bytes32 orderId => bool) public releaseSettled;
    /// @notice Payout data of queued payouts that carry it, handed to the recipient when paid.
    mapping(bytes32 key => bytes) internal _payoutData;

    Payout[] internal _queue;
    uint256 public queueHead;

    error Paused();
    error ZeroAddress();
    error ZeroAmount();
    error UnsupportedRoute(uint256 chainId);
    error AmountTooSmall(uint256 amount, uint256 minimum);
    error BadDeadline(uint64 fillDeadline);
    error WrongChain(uint256 expected, uint256 actual);
    error FeeTooHigh(uint16 feeBps);
    error BadWindows(uint64 minWindow, uint64 maxWindow);
    error InvalidResolution(bytes32 orderId, EscrowStatus status);
    error BelowMinimum(uint256 amountOut, uint256 minAmountOut);
    error AlreadyResolved(bytes32 orderId);
    error DeadlinePassed(bytes32 orderId);
    error AnnouncedRecently(uint256 availableAt);
    error UnknownDeposit(uint256 depositId);
    error UnknownStanding(bytes32 standingId);
    error NotOwner();
    error LockTooLong(uint64 lockedUntil);
    error Locked(uint64 lockedUntil);
    error DataTooLong();
    error NotFillable(bytes32 orderId);

    constructor(IERC20 token_, IPayable callbackProxy_, address hub_, uint16 feeBps_, address owner_)
        payable
        AbstractCallback(callbackProxy_, hub_)
        Ownable(owner_)
    {
        if (address(token_) == address(0) || hub_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh(feeBps_);
        token = token_;
        feeBps = feeBps_;
    }

    // =====================================================================================
    //                                       Users
    // =====================================================================================

    /// @notice Escrow `amount` here and have `amount - fee` delivered to `recipient` on `dstChainId`.
    /// @param fillDeadline Unix time after which the destination will not pay; the order is then
    ///        refunded here.
    function open(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline)
        external
        nonReentrant
        returns (bytes32 orderId)
    {
        return _open(dstChainId, recipient, amount, fillDeadline, 0);
    }

    /// @notice `open`, reverting unless at least `minAmountOut` will be delivered (the fee can move).
    function openAtLeast(
        uint256 dstChainId,
        address recipient,
        uint256 amount,
        uint64 fillDeadline,
        uint256 minAmountOut
    ) external nonReentrant returns (bytes32 orderId) {
        return _open(dstChainId, recipient, amount, fillDeadline, minAmountOut);
    }

    /// @notice `open` without a separate approval transaction, for tokens with EIP-2612 (USDC has it).
    /// @dev A failed permit is ignored (anyone can front-run it); the transfer decides.
    function openWithPermit(
        uint256 dstChainId,
        address recipient,
        uint256 amount,
        uint64 fillDeadline,
        uint256 minAmountOut,
        Permit calldata permit
    ) external nonReentrant returns (bytes32 orderId) {
        try IERC20Permit(address(token))
            .permit(msg.sender, address(this), amount, permit.deadline, permit.v, permit.r, permit.s) {}
            catch {}
        return _open(dstChainId, recipient, amount, fillDeadline, minAmountOut);
    }

    function _open(
        uint256 dstChainId,
        address recipient,
        uint256 amount,
        uint64 fillDeadline,
        uint256 minAmountOut
    ) internal returns (bytes32 orderId) {
        if (paused) revert Paused();
        if (dstChainId == block.chainid || !isRoute[dstChainId]) revert UnsupportedRoute(dstChainId);
        if (recipient == address(0)) revert ZeroAddress();
        if (amount < minAmount) revert AmountTooSmall(amount, minAmount);
        if (fillDeadline < block.timestamp + minFillWindow || fillDeadline > block.timestamp + maxFillWindow)
        {
            revert BadDeadline(fillDeadline);
        }
        uint256 amountOut = amount - (amount * feeFor(dstChainId)) / 10_000;
        if (amountOut == 0) revert AmountTooSmall(amount, minAmount);
        if (amountOut < minAmountOut) revert BelowMinimum(amountOut, minAmountOut);

        token.safeTransferFrom(msg.sender, address(this), amount);

        OrderLib.Order memory order = OrderLib.Order({
            originChainId: block.chainid,
            originSpoke: address(this),
            dstChainId: dstChainId,
            nonce: ++nonce,
            sender: msg.sender,
            recipient: recipient,
            amount: amount,
            amountOut: amountOut,
            fillDeadline: fillDeadline
        });
        orderId = OrderLib.id(order);
        escrows[orderId] = Escrow({
            sender: msg.sender,
            fillDeadline: uint40(fillDeadline),
            announcedAt: uint40(block.timestamp),
            status: EscrowStatus.Open,
            amount: amount
        });
        escrowed += amount;
        emit OrderOpened(orderId, order);
    }

    // =====================================================================================
    //                                       Solvers
    // =====================================================================================

    /// @notice Pay an order here with your own funds; its escrow repays `repayTo` on the origin.
    /// @dev This chain cannot check the origin: filling an order that was never opened is never
    ///      repaid. See ClearlineResolver for the ERC-7683 description.
    /// @param order The order exactly as emitted by OrderOpened on the origin.
    /// @param repayTo Receives `order.amount` on the origin chain.
    function fill(OrderLib.Order calldata order, address repayTo) external nonReentrant {
        if (repayTo == address(0)) revert ZeroAddress();
        bytes32 key = _inboundKey(order);
        // released parts may carry payout data, which only the pool delivers
        if (order.nonce & OrderLib.RELEASE_BIT != 0) revert NotFillable(key);
        PayoutStatus status = payoutStatus[key];
        if (status != PayoutStatus.None && status != PayoutStatus.Queued) revert AlreadyResolved(key);
        if (block.timestamp > order.fillDeadline) revert DeadlinePassed(key);

        payoutStatus[key] = PayoutStatus.Paid;
        fillerOf[key] = repayTo;
        if (status == PayoutStatus.Queued) queuedTotal -= order.amountOut; // its queue entry is skipped lazily
        token.safeTransferFrom(msg.sender, order.recipient, order.amountOut);
        emit Delivered(key, order.recipient, order.amountOut, repayTo);
        if (status == PayoutStatus.Queued) _drain(MAX_INLINE_DRAIN); // whatever waited behind it
    }

    // =====================================================================================
    //                                  Standing orders
    // =====================================================================================

    /// @notice Escrow `amount` until `condition` (a contract on Reactive Network) releases it, in
    ///         parts, to `recipient` on `dstChainId`. The route fee is fixed now.
    /// @param conditionData Read by the condition, for example which loan to protect.
    /// @param payoutData Passed to `recipient.onClearlinePayout`; empty for a plain transfer.
    /// @param lockedUntil Unix seconds before which the owner cannot cancel; 0 for no lock.
    function openStanding(
        uint256 dstChainId,
        address recipient,
        uint256 amount,
        address condition,
        bytes calldata conditionData,
        bytes calldata payoutData,
        uint64 lockedUntil
    ) external nonReentrant returns (bytes32 standingId) {
        if (paused) revert Paused();
        if (dstChainId == block.chainid || !isRoute[dstChainId]) revert UnsupportedRoute(dstChainId);
        if (recipient == address(0) || condition == address(0)) revert ZeroAddress();
        if (amount < minAmount) revert AmountTooSmall(amount, minAmount);
        if (conditionData.length > MAX_DATA_LENGTH || payoutData.length > MAX_DATA_LENGTH) {
            revert DataTooLong();
        }
        if (lockedUntil > block.timestamp + MAX_LOCK) revert LockTooLong(lockedUntil);

        token.safeTransferFrom(msg.sender, address(this), amount);
        OrderLib.Standing memory s = OrderLib.Standing({
            originChainId: block.chainid,
            originSpoke: address(this),
            dstChainId: dstChainId,
            nonce: ++nonce,
            owner: msg.sender,
            recipient: recipient,
            amount: amount,
            feeBps: feeFor(dstChainId),
            lockedUntil: lockedUntil,
            condition: condition,
            conditionData: conditionData,
            payoutData: payoutData
        });
        standingId = OrderLib.id(s);
        standingEscrows[standingId] = StandingEscrow({
            owner: msg.sender,
            announcedAt: uint40(block.timestamp),
            cancelRequested: false,
            lockedUntil: uint40(lockedUntil),
            held: uint128(amount),
            refunded: 0
        });
        escrowed += amount;
        emit StandingOpened(standingId, s);
    }

    /// @notice Owner: refund what was not released. Released parts are still paid. Can be repeated
    ///         after the cooldown.
    function cancelStanding(bytes32 standingId) external {
        StandingEscrow storage e = standingEscrows[standingId];
        if (msg.sender != e.owner || e.owner == address(0)) revert NotOwner();
        if (block.timestamp < e.lockedUntil) revert Locked(e.lockedUntil);
        if (e.cancelRequested) _cooldown(e.announcedAt);
        e.cancelRequested = true;
        e.announcedAt = uint40(block.timestamp);
        emit StandingCancelRequested(standingId);
    }

    /// @notice Anyone: emit StandingOpened again for a standing order the hub may have missed.
    /// @param standing The standing order exactly as first emitted.
    function announceStanding(OrderLib.Standing calldata standing) external {
        bytes32 standingId = OrderLib.id(standing);
        StandingEscrow storage e = standingEscrows[standingId];
        if (e.held == 0) revert UnknownStanding(standingId);
        _cooldown(e.announcedAt);
        e.announcedAt = uint40(block.timestamp);
        emit StandingOpened(standingId, standing);
    }

    /// @notice Withdraw a refund that could not be pushed to you.
    function claim(address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = unclaimed[msg.sender];
        if (amount == 0) revert ZeroAmount();
        unclaimed[msg.sender] = 0;
        unclaimedTotal -= amount;
        token.safeTransfer(to, amount);
    }

    // =====================================================================================
    //                                  Liquidity providers
    // =====================================================================================

    /// @notice Add liquidity. The hub mints shares once this chain confirms the deposit.
    function depositLiquidity(uint256 amount) external nonReentrant returns (uint256 depositId) {
        if (paused) revert Paused();
        if (amount == 0) revert ZeroAmount();
        token.safeTransferFrom(msg.sender, address(this), amount);
        liquidity += amount;
        depositId = ++depositNonce;
        lpDeposits[depositId] =
            LpDeposit({lp: msg.sender, announcedAt: uint40(block.timestamp), amount: amount});
        emit LiquidityDeposited(msg.sender, depositId, amount);
        _drain(MAX_INLINE_DRAIN);
    }

    // =====================================================================================
    //                          Telling the hub again (anyone may call)
    // =====================================================================================
    //
    // Reactive Network does not redeliver events a contract missed while in debt. OrderOpened and
    // LiquidityDeposited answer no callback, so anyone may emit them again; the hub dedupes.

    /// @notice Emit OrderOpened again for an order whose escrow is still open.
    /// @param order The order exactly as first emitted by OrderOpened.
    function announce(OrderLib.Order calldata order) external {
        bytes32 orderId = OrderLib.id(order);
        Escrow storage e = escrows[orderId];
        if (e.status != EscrowStatus.Open) revert InvalidResolution(orderId, e.status);
        _cooldown(e.announcedAt);
        e.announcedAt = uint40(block.timestamp);
        emit OrderOpened(orderId, order);
    }

    /// @notice Emit LiquidityDeposited again for a deposit made here.
    function announceDeposit(uint256 depositId) external {
        LpDeposit storage d = lpDeposits[depositId];
        if (d.lp == address(0)) revert UnknownDeposit(depositId);
        _cooldown(d.announcedAt);
        d.announcedAt = uint40(block.timestamp);
        emit LiquidityDeposited(d.lp, depositId, d.amount);
    }

    function _cooldown(uint40 announcedAt) internal view {
        uint256 availableAt = uint256(announcedAt) + ANNOUNCE_COOLDOWN;
        if (block.timestamp < availableAt) revert AnnouncedRecently(availableAt);
    }

    /// @notice Redeem `shares` for tokens on this chain. Waits if the chain lacks free liquidity.
    /// @param maxFeeBps If the fee is above it when the withdrawal would be approved, it is cancelled
    ///        and the shares returned.
    function requestWithdrawal(uint256 shares, uint16 maxFeeBps) external returns (uint256 requestId) {
        if (shares == 0) revert ZeroAmount();
        requestId = ++withdrawalNonce;
        withdrawals[requestId].lp = msg.sender;
        emit WithdrawalRequested(msg.sender, requestId, shares, maxFeeBps);
    }

    /// @notice Cancel a withdrawal the hub has not approved yet; its shares are returned.
    function cancelWithdrawal(uint256 requestId) external {
        Withdrawal storage w = withdrawals[requestId];
        if (w.lp != msg.sender) revert NotOwner();
        if (w.cancelRequestedAt != 0) _cooldown(w.cancelRequestedAt); // each event costs the hub
        w.cancelRequestedAt = uint40(block.timestamp);
        emit WithdrawalCancelRequested(msg.sender, requestId);
    }

    /// @notice Pay queued payouts that liquidity now covers. Anyone can call it; the hub never needs to.
    function drainQueue(uint256 maxItems) external nonReentrant {
        _drain(maxItems);
    }

    // =====================================================================================
    //                              Callbacks from the hub
    // =====================================================================================

    modifier onlyHub(address rvm) {
        _onlyServiceProvider(); // caller is this chain's Reactive callback proxy
        _onlyCallbackSender(rvm); // and the request came from our hub
        _;
    }

    /// @inheritdoc IClearlineSpoke
    function deliver(address rvm, OrderLib.Order calldata order) external onlyHub(rvm) nonReentrant {
        _deliver(order, "");
    }

    /// @inheritdoc IClearlineSpoke
    function deliverWithData(address rvm, OrderLib.Order calldata order, bytes calldata data)
        external
        onlyHub(rvm)
        nonReentrant
    {
        _deliver(order, data);
    }

    function _deliver(OrderLib.Order calldata order, bytes memory data) internal {
        bytes32 key = _inboundKey(order);
        PayoutStatus status = payoutStatus[key];
        if (status != PayoutStatus.None) {
            if (status == PayoutStatus.Queued) {
                // A repeat for a queued payout is a nudge: try the queue before answering.
                _drain(MAX_INLINE_DRAIN);
                if (payoutStatus[key] != status) return; // paid or expired, already announced
            }
            _echoOrder(key, order, status);
            return;
        }
        if (block.timestamp > order.fillDeadline) {
            payoutStatus[key] = PayoutStatus.Expired;
            emit Expired(key);
            return;
        }
        _skipStale();
        if (queueHead == _queue.length && liquidity >= order.amountOut) {
            _payOrder(key, order.recipient, order.amountOut, data);
        } else {
            _enqueue(key, order.recipient, order.amountOut, order.fillDeadline, false, 0);
            if (data.length != 0) _payoutData[key] = data;
            emit Queued(key, order.amountOut);
        }
    }

    /// @inheritdoc IClearlineSpoke
    function expire(address rvm, OrderLib.Order calldata order) external onlyHub(rvm) nonReentrant {
        bytes32 key = _inboundKey(order);
        PayoutStatus status = payoutStatus[key];
        if (status == PayoutStatus.Paid || status == PayoutStatus.Expired) {
            _echoOrder(key, order, status);
            return;
        }
        if (block.timestamp <= order.fillDeadline) return; // too early on this clock; hub retries
        payoutStatus[key] = PayoutStatus.Expired;
        emit Expired(key);
        if (status == PayoutStatus.Queued) {
            queuedTotal -= order.amountOut; // its queue entry is skipped lazily
            delete _payoutData[key];
            _drain(MAX_INLINE_DRAIN); // whatever waited behind it may be payable now
        }
    }

    /// @inheritdoc IClearlineSpoke
    function settle(address rvm, bytes32 orderId, address filler) external onlyHub(rvm) nonReentrant {
        Escrow storage e = escrows[orderId];
        if (e.status == EscrowStatus.Settled) {
            emit Settled(orderId, e.amount);
            return;
        }
        if (e.status != EscrowStatus.Open) {
            // no escrow: the deposit was reorganized away; report it rather than revert
            emit SettleRejected(orderId);
            return;
        }
        e.status = EscrowStatus.Settled;
        escrowed -= e.amount;
        if (filler == address(0)) {
            liquidity += e.amount;
            emit Settled(orderId, e.amount);
            _drain(MAX_INLINE_DRAIN); // returning liquidity pays whatever was waiting for it
        } else {
            // A solver paid the recipient from their own funds; the escrow, fee included, is theirs.
            if (!token.trySafeTransfer(filler, e.amount)) {
                unclaimed[filler] += e.amount;
                unclaimedTotal += e.amount;
            }
            emit Settled(orderId, e.amount);
        }
    }

    /// @inheritdoc IClearlineSpoke
    function settleRelease(address rvm, bytes32 standingId, bytes32 orderId, uint256 amount)
        external
        onlyHub(rvm)
        nonReentrant
    {
        if (releaseSettled[orderId]) {
            emit Settled(orderId, amount);
            return;
        }
        StandingEscrow storage e = standingEscrows[standingId];
        if (e.held < amount) {
            emit SettleRejected(orderId); // as for an order: nothing here to settle against
            return;
        }
        releaseSettled[orderId] = true;
        e.held -= uint128(amount);
        escrowed -= amount;
        liquidity += amount;
        emit Settled(orderId, amount);
        _drain(MAX_INLINE_DRAIN);
    }

    /// @inheritdoc IClearlineSpoke
    function refundStanding(address rvm, bytes32 standingId, uint256 total)
        external
        onlyHub(rvm)
        nonReentrant
    {
        StandingEscrow storage e = standingEscrows[standingId];
        uint256 due = total > e.refunded ? total - e.refunded : 0;
        if (due > e.held) due = e.held;
        if (due > 0) {
            e.refunded += uint128(due);
            e.held -= uint128(due);
            escrowed -= due;
            if (!token.trySafeTransfer(e.owner, due)) {
                unclaimed[e.owner] += due;
                unclaimedTotal += due;
            }
        }
        emit StandingRefunded(standingId, e.owner, due, e.refunded);
    }

    /// @inheritdoc IClearlineSpoke
    function refund(address rvm, bytes32 orderId) external onlyHub(rvm) nonReentrant {
        Escrow storage e = escrows[orderId];
        if (e.status == EscrowStatus.Refunded) {
            emit Refunded(orderId, e.sender, e.amount);
            return;
        }
        if (e.status != EscrowStatus.Open) revert InvalidResolution(orderId, e.status);
        if (block.timestamp <= e.fillDeadline) return; // clocks differ slightly; hub retries
        e.status = EscrowStatus.Refunded;
        escrowed -= e.amount;
        if (!token.trySafeTransfer(e.sender, e.amount)) {
            unclaimed[e.sender] += e.amount;
            unclaimedTotal += e.amount;
        }
        emit Refunded(orderId, e.sender, e.amount);
    }

    /// @inheritdoc IClearlineSpoke
    /// @dev No event: each would cost the hub a reaction. The hub's RouteRepriced records it.
    function setRouteFee(address rvm, uint256 dstChainId, uint16 feeBps_, uint64 epoch)
        external
        onlyHub(rvm)
    {
        RouteFee storage r = routeFees[dstChainId];
        if (epoch <= r.epoch) return;
        r.feeBps = feeBps_ > MAX_FEE_BPS ? MAX_FEE_BPS : feeBps_;
        r.quoted = true;
        r.epoch = epoch;
    }

    /// @inheritdoc IClearlineSpoke
    function payLp(address rvm, address lp, uint256 requestId, uint256 amount)
        external
        onlyHub(rvm)
        nonReentrant
    {
        bytes32 key = lpKey(requestId);
        PayoutStatus status = payoutStatus[key];
        if (status != PayoutStatus.None) {
            if (status == PayoutStatus.Queued) {
                _drain(MAX_INLINE_DRAIN);
                if (payoutStatus[key] != status) return;
            }
            if (status == PayoutStatus.Paid) emit LpPaid(lp, requestId, amount);
            else if (status == PayoutStatus.Queued) emit LpQueued(lp, requestId, amount);
            else emit LpPayoutFailed(lp, requestId, amount);
            return;
        }
        _skipStale();
        if (queueHead == _queue.length && liquidity >= amount) {
            _payLp(key, lp, requestId, amount);
        } else {
            _enqueue(key, lp, amount, type(uint64).max, true, requestId);
            emit LpQueued(lp, requestId, amount);
        }
    }

    /// @inheritdoc IClearlineSpoke
    function cancelLp(address rvm, address lp, uint256 requestId, uint256 amount)
        external
        onlyHub(rvm)
        nonReentrant
    {
        bytes32 key = lpKey(requestId);
        PayoutStatus status = payoutStatus[key];
        if (status == PayoutStatus.Paid) {
            emit LpPaid(lp, requestId, amount);
            return;
        }
        // None: payLp never arrived; Failed stops a late copy from paying
        payoutStatus[key] = PayoutStatus.Failed;
        emit LpPayoutFailed(lp, requestId, amount);
        if (status == PayoutStatus.Queued) {
            queuedTotal -= amount;
            _drain(MAX_INLINE_DRAIN);
        }
    }

    /// @inheritdoc IClearlineSpoke
    function confirm(address rvm, bytes32 key, uint8 kind) external onlyHub(rvm) {
        bool exists;
        address lp;
        uint256 amount;
        if (kind == OrderLib.CONFIRM_ORDER) {
            exists = escrows[key].status == EscrowStatus.Open;
        } else if (kind == OrderLib.CONFIRM_STANDING) {
            exists = standingEscrows[key].owner != address(0);
        } else if (kind == OrderLib.CONFIRM_DEPOSIT) {
            LpDeposit storage d = lpDeposits[uint256(key)];
            exists = d.lp != address(0);
            lp = d.lp;
            amount = d.amount;
        }
        emit Confirmed(key, kind, exists, lp, amount);
    }

    // =====================================================================================
    //                                        Admin
    // =====================================================================================

    function setRoute(uint256 chainId, bool enabled) external onlyOwner {
        if (chainId == block.chainid) revert UnsupportedRoute(chainId);
        isRoute[chainId] = enabled;
        emit RouteSet(chainId, enabled);
    }

    function setFeeBps(uint16 feeBps_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh(feeBps_);
        feeBps = feeBps_;
        emit FeeSet(feeBps_);
    }

    function setFillWindows(uint64 minWindow, uint64 maxWindow) external onlyOwner {
        if (minWindow == 0 || minWindow > maxWindow) revert BadWindows(minWindow, maxWindow);
        minFillWindow = minWindow;
        maxFillWindow = maxWindow;
    }

    function setMinAmount(uint256 minAmount_) external onlyOwner {
        minAmount = minAmount_;
    }

    /// @notice Pauses new orders and deposits. In-flight orders still deliver, settle and refund.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    /// @notice Pay this spoke's callback debt from its ETH balance. Anyone may call it.
    function coverDebt() external {
        _coverDebt();
    }

    // =====================================================================================
    //                                        Views
    // =====================================================================================

    /// @notice Fee for an order to `dstChainId`: the hub's latest quote, or the base fee until it quotes.
    function feeFor(uint256 dstChainId) public view returns (uint16) {
        RouteFee storage r = routeFees[dstChainId];
        return r.quoted ? r.feeBps : feeBps;
    }

    /// @notice What `amount` sent to `dstChainId` would deliver right now.
    function quote(uint256 dstChainId, uint256 amount) external view returns (uint256 amountOut, uint16 bps) {
        bps = feeFor(dstChainId);
        amountOut = amount - (amount * bps) / 10_000;
    }

    function lpKey(uint256 requestId) public pure returns (bytes32) {
        return keccak256(abi.encode("clearline.lp", requestId));
    }

    /// @notice Entries between the head and the tail, including ones already expired.
    function queueLength() external view returns (uint256) {
        return _queue.length - queueHead;
    }

    function queueAt(uint256 index) external view returns (Payout memory) {
        return _queue[queueHead + index];
    }

    // =====================================================================================
    //                                       Internal
    // =====================================================================================

    function _inboundKey(OrderLib.Order calldata order) internal view returns (bytes32) {
        if (order.dstChainId != block.chainid) revert WrongChain(block.chainid, order.dstChainId);
        if (!isRoute[order.originChainId]) revert UnsupportedRoute(order.originChainId);
        return OrderLib.id(order);
    }

    function _echoOrder(bytes32 key, OrderLib.Order calldata order, PayoutStatus status) internal {
        if (status == PayoutStatus.Paid) {
            emit Delivered(key, order.recipient, order.amountOut, fillerOf[key]);
        } else if (status == PayoutStatus.Queued) {
            emit Queued(key, order.amountOut);
        } else {
            emit Expired(key);
        }
    }

    function _payOrder(bytes32 key, address to, uint256 amount, bytes memory data) internal {
        payoutStatus[key] = PayoutStatus.Paid;
        liquidity -= amount;
        if (!token.trySafeTransfer(to, amount)) {
            // Recipient can't receive (e.g. blocklisted). Expire so the sender is refunded on the origin.
            liquidity += amount;
            payoutStatus[key] = PayoutStatus.Expired;
            emit Expired(key);
            return;
        }
        emit Delivered(key, to, amount, address(0));
        if (data.length != 0) _callRecipient(key, to, amount, data);
    }

    /// @dev Capped gas, return data ignored; a revert only shows in PayoutCalled.
    function _callRecipient(bytes32 key, address to, uint256 amount, bytes memory data) internal {
        bytes memory call_ = abi.encodeCall(IClearlineRecipient.onClearlinePayout, (key, amount, data));
        uint256 gasCap = PAYOUT_CALL_GAS;
        bool ok;
        assembly ("memory-safe") {
            ok := call(gasCap, to, 0, add(call_, 0x20), mload(call_), 0, 0)
        }
        emit PayoutCalled(key, to, ok);
    }

    function _payLp(bytes32 key, address lp, uint256 requestId, uint256 amount) internal {
        payoutStatus[key] = PayoutStatus.Paid;
        liquidity -= amount;
        if (!token.trySafeTransfer(lp, amount)) {
            liquidity += amount;
            payoutStatus[key] = PayoutStatus.Failed;
            emit LpPayoutFailed(lp, requestId, amount);
            return;
        }
        emit LpPaid(lp, requestId, amount);
    }

    function _enqueue(bytes32 key, address to, uint256 amount, uint64 deadline, bool isLp, uint256 requestId)
        internal
    {
        payoutStatus[key] = PayoutStatus.Queued;
        queuedTotal += amount;
        _queue.push(
            Payout({key: key, to: to, deadline: deadline, isLp: isLp, amount: amount, requestId: requestId})
        );
    }

    /// @dev Skips entries already resolved, so a new payout sees whether the queue is empty.
    function _skipStale() internal {
        uint256 head = queueHead;
        uint256 end = _queue.length;
        for (uint256 i; i < MAX_INLINE_DRAIN && head < end; ++i) {
            if (payoutStatus[_queue[head].key] == PayoutStatus.Queued) break;
            delete _queue[head];
            ++head;
        }
        queueHead = head;
    }

    /// @dev Pays queued payouts first-in first-out while liquidity covers the head entry.
    function _drain(uint256 maxItems) internal {
        uint256 head = queueHead;
        uint256 end = _queue.length;
        for (uint256 processed; processed < maxItems && head < end; ++processed) {
            Payout memory p = _queue[head];
            if (payoutStatus[p.key] != PayoutStatus.Queued) {
                delete _queue[head];
                ++head;
                continue;
            }
            if (!p.isLp && block.timestamp > p.deadline) {
                queuedTotal -= p.amount;
                payoutStatus[p.key] = PayoutStatus.Expired;
                emit Expired(p.key);
                delete _payoutData[p.key];
                delete _queue[head];
                ++head;
                continue;
            }
            if (liquidity < p.amount) break;
            delete _queue[head];
            ++head;
            queuedTotal -= p.amount;
            if (p.isLp) {
                _payLp(p.key, p.to, p.requestId, p.amount);
            } else {
                bytes memory data = _payoutData[p.key];
                if (data.length != 0) delete _payoutData[p.key];
                _payOrder(p.key, p.to, p.amount, data);
            }
        }
        queueHead = head;
    }
}
