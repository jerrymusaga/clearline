// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {OrderLib} from "../libraries/OrderLib.sol";

/// @title IClearlineSpoke
/// @notice Events the hub reacts to, and the callbacks it sends.
interface IClearlineSpoke {
    // ---------------------------------------------------------------- origin side
    /// @notice A user escrowed `order.amount` for delivery on `order.dstChainId`.
    event OrderOpened(bytes32 indexed orderId, OrderLib.Order order);
    /// @notice The destination paid the order; the escrow joined this spoke's liquidity.
    event Settled(bytes32 indexed orderId, uint256 amount);
    /// @notice The order expired on the destination; the escrow went back to the sender.
    event Refunded(bytes32 indexed orderId, address indexed sender, uint256 amount);

    /// @notice No open escrow for an order the hub asked to settle: its deposit was reorganized away.
    event SettleRejected(bytes32 indexed orderId);

    // ------------------------------------------------------------ standing orders
    /// @notice `standing.amount` escrowed here until released or cancelled.
    event StandingOpened(bytes32 indexed standingId, OrderLib.Standing standing);
    /// @notice The owner asked to cancel; the hub refunds what was not released.
    event StandingCancelRequested(bytes32 indexed standingId);
    /// @notice `amount` went back to the owner; `total` is everything refunded so far.
    event StandingRefunded(bytes32 indexed standingId, address indexed owner, uint256 amount, uint256 total);

    // ----------------------------------------------------------- destination side
    /// @notice The recipient was paid `amountOut`.
    /// @param filler Zero if the pool paid; otherwise who the solver named to be repaid on the origin.
    event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler);
    /// @notice Not enough free liquidity; the payout waits in the FIFO queue.
    event Queued(bytes32 indexed orderId, uint256 amountOut);
    /// @notice The order can no longer be paid on this chain (deadline passed or transfer failed).
    event Expired(bytes32 indexed orderId);
    /// @notice Result of calling the recipient's onClearlinePayout; the payout stands either way.
    event PayoutCalled(bytes32 indexed orderId, address indexed recipient, bool ok);

    // ------------------------------------------------------------------ liquidity
    /// @notice Emitted by `depositLiquidity` and again by `announceDeposit`.
    event LiquidityDeposited(address indexed lp, uint256 indexed depositId, uint256 amount);
    event WithdrawalRequested(
        address indexed lp, uint256 indexed requestId, uint256 shares, uint16 maxFeeBps
    );
    event WithdrawalCancelRequested(address indexed lp, uint256 indexed requestId);

    // ----------------------------------------------------------------- finality
    /// @notice Answer to `confirm`. `lp` and `amount` are set for deposits only.
    event Confirmed(bytes32 indexed key, uint8 indexed kind, bool exists, address lp, uint256 amount);
    event LpPaid(address indexed lp, uint256 indexed requestId, uint256 amount);
    event LpQueued(address indexed lp, uint256 indexed requestId, uint256 amount);
    event LpPayoutFailed(address indexed lp, uint256 indexed requestId, uint256 amount);

    // -------------------------------------------------------------------- admin
    event RouteSet(uint256 indexed chainId, bool enabled);
    event FeeSet(uint16 feeBps);
    event PausedSet(bool paused);

    // ------------------------------------------------- callbacks (hub -> spoke)
    // The first argument is overwritten by Reactive Network with the requesting reactive
    // contract's address; the spoke only accepts calls whose injected sender is its hub.

    /// @notice Destination: pay the order now, queue it, or expire it if the deadline passed.
    function deliver(address rvm, OrderLib.Order calldata order) external;
    /// @notice Destination: `deliver`, then call the recipient's onClearlinePayout with `data`.
    function deliverWithData(address rvm, OrderLib.Order calldata order, bytes calldata data) external;
    /// @notice Destination: mark a not-yet-paid order as expired once its deadline passed.
    function expire(address rvm, OrderLib.Order calldata order) external;
    /// @notice Origin: a released part was paid; move `amount` of its escrow into liquidity.
    function settleRelease(address rvm, bytes32 standingId, bytes32 orderId, uint256 amount) external;
    /// @notice Origin: the standing order was cancelled; bring the owner's refunds up to `total`.
    function refundStanding(address rvm, bytes32 standingId, uint256 total) external;
    /// @notice Origin: the order was paid; move the escrow into liquidity, or to `filler` if a
    ///         solver paid.
    function settle(address rvm, bytes32 orderId, address filler) external;
    /// @notice Origin: the order expired on the destination; return the escrow to the sender.
    function refund(address rvm, bytes32 orderId) external;
    /// @notice Set the fee for orders to `dstChainId`; a quote with an older `epoch` is ignored.
    function setRouteFee(address rvm, uint256 dstChainId, uint16 feeBps, uint64 epoch) external;
    /// @notice Pay an approved LP withdrawal from this spoke's liquidity.
    function payLp(address rvm, address lp, uint256 requestId, uint256 amount) external;
    /// @notice Cancel an unpaid LP payout. Answers LpPayoutFailed, or LpPaid if it was paid first.
    function cancelLp(address rvm, address lp, uint256 requestId, uint256 amount) external;
    /// @notice Origin: emit `Confirmed` with whether the escrow or deposit `key` still exists.
    function confirm(address rvm, bytes32 key, uint8 kind) external;
}
