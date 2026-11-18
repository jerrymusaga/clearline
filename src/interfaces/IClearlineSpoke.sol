// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {OrderLib} from "../libraries/OrderLib.sol";

/// @title IClearlineSpoke
/// @notice Events and callback entry points of a Clearline spoke. The hub on Reactive Network
///         subscribes to every event a registered spoke emits and drives the callbacks below.
interface IClearlineSpoke {
    // ---------------------------------------------------------------- origin side
    /// @notice A user escrowed `order.amount` for delivery on `order.dstChainId`.
    event OrderOpened(bytes32 indexed orderId, OrderLib.Order order);
    /// @notice The destination paid the order; the escrow joined this spoke's liquidity.
    event Settled(bytes32 indexed orderId, uint256 amount);
    /// @notice The order expired on the destination; the escrow went back to the sender.
    event Refunded(bytes32 indexed orderId, address indexed sender, uint256 amount);

    /// @notice The hub asked to settle an order this spoke holds no open escrow for. On a healthy
    ///         chain that cannot happen; it is what a reorganized origin deposit looks like.
    event SettleRejected(bytes32 indexed orderId);

    // ------------------------------------------------------------ standing orders
    /// @notice `standing.amount` is escrowed here until its condition releases it, part by part,
    ///         to `standing.recipient` on `standing.dstChainId`, or its owner cancels.
    event StandingOpened(bytes32 indexed standingId, OrderLib.Standing standing);
    /// @notice The owner asked to cancel. The hub refunds whatever has not been released.
    event StandingCancelRequested(bytes32 indexed standingId);
    /// @notice `amount` went back to the owner; `total` is everything refunded so far.
    event StandingRefunded(bytes32 indexed standingId, address indexed owner, uint256 amount, uint256 total);

    // ----------------------------------------------------------- destination side
    /// @notice The recipient was paid `amountOut`.
    /// @param filler Zero when the pool paid. Otherwise the address a solver named to be repaid
    ///        the order's escrow on the origin.
    event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler);
    /// @notice Not enough free liquidity; the payout waits in the FIFO queue.
    event Queued(bytes32 indexed orderId, uint256 amountOut);
    /// @notice The order can no longer be paid on this chain (deadline passed or transfer failed).
    event Expired(bytes32 indexed orderId);
    /// @notice After paying, the spoke called the recipient's onClearlinePayout with the order's
    ///         payout data. `ok` is false if the recipient reverted; the payout stands either way.
    event PayoutCalled(bytes32 indexed orderId, address indexed recipient, bool ok);

    // ------------------------------------------------------------------ liquidity
    /// @notice An LP deposit. Emitted by `depositLiquidity`, and again by `announceDeposit`; the hub
    ///         credits each `depositId` once.
    event LiquidityDeposited(address indexed lp, uint256 indexed depositId, uint256 amount);
    event WithdrawalRequested(address indexed lp, uint256 indexed requestId, uint256 shares);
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
    ///         Used for parts released from a standing order that carries payout data.
    function deliverWithData(address rvm, OrderLib.Order calldata order, bytes calldata data) external;
    /// @notice Destination: mark a not-yet-paid order as expired once its deadline passed.
    function expire(address rvm, OrderLib.Order calldata order) external;
    /// @notice Origin: a part released from a standing order was paid on the destination; move
    ///         `amount` of its escrow into liquidity.
    function settleRelease(address rvm, bytes32 standingId, bytes32 orderId, uint256 amount) external;
    /// @notice Origin: the standing order was cancelled; bring the owner's refunds up to `total`.
    function refundStanding(address rvm, bytes32 standingId, uint256 total) external;
    /// @notice Origin: the order was paid on the destination; release the escrow to liquidity.
    ///         If a solver filled it, `filler` is who they asked to be repaid and receives the
    ///         escrow instead.
    function settle(address rvm, bytes32 orderId, address filler) external;
    /// @notice Origin: the order expired on the destination; return the escrow to the sender.
    function refund(address rvm, bytes32 orderId) external;
    /// @notice Set the fee for orders from this chain to `dstChainId`. The hub quotes it from the
    ///         pool's inventory on every chain; `epoch` orders the quotes so a late one is ignored.
    function setRouteFee(address rvm, uint256 dstChainId, uint16 feeBps, uint64 epoch) external;
    /// @notice Pay an approved LP withdrawal from this spoke's liquidity.
    function payLp(address rvm, address lp, uint256 requestId, uint256 amount) external;
    /// @notice Cancel an LP withdrawal that is still unpaid (user payouts took the liquidity).
    ///         Answers LpPayoutFailed if cancelled, LpPaid if it was paid first.
    function cancelLp(address rvm, address lp, uint256 requestId, uint256 amount) external;
}
