import { parseAbi } from "viem";

// The parts of each contract the app reads or calls. Sources: ../../src/ClearlineSpoke.sol,
// ../../src/ClearlineHub.sol. Order of fields in `Order` must match OrderLib.Order exactly,
// because an order's id is the hash of its ABI encoding.

const ORDER =
  "struct Order { uint256 originChainId; address originSpoke; uint256 dstChainId; uint256 nonce; address sender; address recipient; uint256 amount; uint256 amountOut; uint64 fillDeadline; }";

export const spokeAbi = parseAbi([
  ORDER,
  "struct Permit { uint256 deadline; uint8 v; bytes32 r; bytes32 s; }",
  "function openAtLeast(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline, uint256 minAmountOut) returns (bytes32)",
  "function openWithPermit(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline, uint256 minAmountOut, Permit permit) returns (bytes32)",
  "function announce(Order order)",
  "function depositLiquidity(uint256 amount) returns (uint256 depositId)",
  "function requestWithdrawal(uint256 shares) returns (uint256 requestId)",
  "function feeFor(uint256 dstChainId) view returns (uint16)",
  "function paused() view returns (bool)",
  "function minAmount() view returns (uint256)",
  "function minFillWindow() view returns (uint64)",
  "function maxFillWindow() view returns (uint64)",
  "function liquidity() view returns (uint256)",
  "function ANNOUNCE_COOLDOWN() view returns (uint40)",
  "function escrows(bytes32 orderId) view returns (address sender, uint40 fillDeadline, uint40 announcedAt, uint8 status, uint256 amount)",
  "event OrderOpened(bytes32 indexed orderId, Order order)",
  "event Settled(bytes32 indexed orderId, uint256 amount)",
  "event Refunded(bytes32 indexed orderId, address indexed sender, uint256 amount)",
  "event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)",
  "event Queued(bytes32 indexed orderId, uint256 amountOut)",
  "event Expired(bytes32 indexed orderId)",
  "event LiquidityDeposited(address indexed lp, uint256 indexed depositId, uint256 amount)",
  "event WithdrawalRequested(address indexed lp, uint256 indexed requestId, uint256 shares)",
  "event LpPaid(address indexed lp, uint256 indexed requestId, uint256 amount)",
  "event LpQueued(address indexed lp, uint256 indexed requestId, uint256 amount)",
  "error Paused()",
  "error UnsupportedRoute(uint256 chainId)",
  "error AmountTooSmall(uint256 amount, uint256 minimum)",
  "error BadDeadline(uint64 fillDeadline)",
  "error BelowMinimum(uint256 amountOut, uint256 minAmountOut)",
  "error AnnouncedRecently(uint256 availableAt)",
  "error InvalidResolution(bytes32 orderId, uint8 status)",
]);

export const hubAbi = parseAbi([
  ORDER,
  "struct Track { Order order; uint8 stage; uint8 stuckFrom; uint8 attempts; bool instant; uint64 openedAt; uint64 lastActionAt; uint64 releaseAt; address filler; }",
  "function trackOf(bytes32 orderId) view returns (Track)",
  "function stageOf(bytes32 orderId) view returns (uint8)",
  "function budgetLevel(uint256 dstChainId) view returns (uint256)",
  "function budgets(uint256 dstChainId) view returns (uint128 capacity, uint128 refillPerSecond, uint128 level, uint64 updatedAt)",
  "function instantHalted(uint256 originChainId) view returns (bool)",
  "function finalityDelay() view returns (uint64)",
  "function available(uint256 chainId) view returns (uint256)",
  "function inventory(uint256 chainId) view returns (uint256)",
  "function totalAssets() view returns (uint256)",
  "function totalShares() view returns (uint256)",
  "function sharesOf(address lp) view returns (uint256)",
  "function previewRedeem(uint256 shares) view returns (uint256)",
  "function feeSchedule(uint256 tier) view returns (uint16)",
  "function routeTier(uint256 originChainId, uint256 dstChainId) view returns (uint8)",
  "function depositCredited(uint256 chainId, uint256 depositId) view returns (bool)",
  "event StageChanged(bytes32 indexed orderId, uint8 stage, uint8 attempt)",
  "event SharesMinted(address indexed lp, uint256 indexed chainId, uint256 amount, uint256 shares)",
  "event WithdrawalApproved(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares, uint256 amount)",
  "event WithdrawalRejected(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint8 reason)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function nonces(address owner) view returns (uint256)",
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function mint(address to, uint256 amount)",
]);

/** Reactive's system contract. */
export const systemAbi = parseAbi(["function debt(address account) view returns (uint256)"]);

/** Hub stages, in the order of ClearlineHub.Stage. */
export const STAGES = [
  "None", "Delayed", "Delivering", "Queued", "Expiring", "Settling", "Refunding", "Settled", "Refunded", "Stuck", "WrittenOff",
] as const;
export type Stage = (typeof STAGES)[number];
