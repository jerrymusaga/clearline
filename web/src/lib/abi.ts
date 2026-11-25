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
  "function requestWithdrawal(uint256 shares, uint16 maxFeeBps) returns (uint256 requestId)",
  "function cancelWithdrawal(uint256 requestId)",
  "function withdrawals(uint256 requestId) view returns (address lp, uint40 cancelRequestedAt)",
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
  "event WithdrawalRequested(address indexed lp, uint256 indexed requestId, uint256 shares, uint16 maxFeeBps)",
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
  "function withdrawalFeeBps(uint256 chainId) view returns (uint16)",
  "function previewWithdraw(uint256 chainId, uint256 shares) view returns (uint256 amount, uint256 fee)",
  "function waitingCount(uint256 chainId) view returns (uint256)",
  "function totalPendingDeposits() view returns (uint256)",
  "function depositKey(uint256 chainId, uint256 depositId) pure returns (bytes32)",
  "function pendingDeposits(bytes32 key) view returns (uint256 chainId, address lp, uint256 depositId, uint256 amount, uint64 seenAt, uint64 lastActionAt, uint8 attempts, bool open)",
  "event WithdrawalApproved(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares, uint256 amount, uint256 fee)",
  "event WithdrawalRejected(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint8 reason)",
  "event WithdrawalWaiting(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares)",
  "event WithdrawalCancelled(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares)",
  "event WithdrawalClosed(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, bool paid)",
  "event DepositSeen(address indexed lp, uint256 indexed chainId, uint256 indexed depositId, uint256 amount)",
  "event DepositDropped(address indexed lp, uint256 indexed chainId, uint256 indexed depositId, uint256 amount)",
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
export const systemAbi = parseAbi([
  "function debt(address account) view returns (uint256)",
  "function reserves(address account) view returns (uint256)",
]);

/** Hub stages, in the order of ClearlineHub.Stage. */
export const STAGES = [
  "None", "Delayed", "Delivering", "Queued", "Expiring", "Settling", "Refunding", "Settled", "Refunded", "Stuck", "WrittenOff",
  "Confirming", "Dropped",
] as const;
export type Stage = (typeof STAGES)[number];

// ------------------------------------------------------------------ Rescue

/** Morpho Blue: the market tuple is (loanToken, collateralToken, oracle, irm, lltv). */
export const morphoAbi = parseAbi([
  "function position(bytes32 id, address user) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)",
  "function market(bytes32 id) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
  "function supplyCollateral((address,address,address,address,uint256) marketParams, uint256 assets, address onBehalf, bytes data)",
  "function borrow((address,address,address,address,uint256) marketParams, uint256 assets, uint256 shares, address onBehalf, address receiver) returns (uint256, uint256)",
]);

/** Morpho's oracle: collateral priced in the loan token, scaled by 1e36. */
export const oracleAbi = parseAbi(["function price() view returns (uint256)"]);

export const chainlinkAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

export const wethAbi = parseAbi([
  "function deposit() payable",
  "function approve(address, uint256) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

export const standingAbi = parseAbi([
  "function openStanding(uint256 dstChainId, address recipient, uint256 amount, address condition, bytes conditionData, bytes payoutData, uint64 lockedUntil) returns (bytes32)",
  "function cancelStanding(bytes32 standingId)",
  "function standingEscrows(bytes32) view returns (address owner, uint40 announcedAt, bool cancelRequested, uint40 lockedUntil, uint128 held, uint128 refunded)",
  "event StandingOpened(bytes32 indexed standingId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address owner, address recipient, uint256 amount, uint16 feeBps, uint64 lockedUntil, address condition, bytes conditionData, bytes payoutData) standing)",
]);

export const hubStandingAbi = parseAbi([
  "function standing(bytes32 standingId) view returns (address owner, address condition, uint256 remaining, bool cancelled, uint64 armedAt, uint32 releases, bool confirmed)",
  "function finalityDelay() view returns (uint64)",
  "event StandingConfirmed(bytes32 indexed standingId)",
]);

export const guardAbi = parseAbi([
  "function plans(address) view returns (bytes32 standingId, uint128 remaining, uint32 triggerBps, uint32 targetBps, uint16 feeBps, bool active, bool listed)",
  "function rescues(address) view returns (bytes32 orderId, uint64 startedAt)",
  "function answer() view returns (int256)",
  "function watching() view returns (bool)",
  "function restTopic() view returns (uint256)",
  "function farSampleTopic() view returns (uint256)",
  "function maxRescue() view returns (uint128)",
  "function borrowerCount() view returns (uint256)",
  "function MAX_BORROWERS() view returns (uint256)",
  "event PlanIgnored(bytes32 indexed standingId, uint8 reason)",
  "event RescueStarted(address indexed borrower, bytes32 indexed orderId, uint256 amount, uint256 healthBps, uint256 debt)",
]);

/** RescueReceiver on the loan's chain: it repays the loan inside the payout's transaction. */
export const receiverAbi = parseAbi([
  "event RescueApplied(address indexed borrower, bytes32 indexed orderId, uint256 repaid, uint256 returned)",
  "function owed(address borrower) view returns (uint256)",
  "function claim(address to)",
]);
