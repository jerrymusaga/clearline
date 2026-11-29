import { parseAbi } from "viem";

const ORDER =
  "(uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address sender, address recipient, uint256 amount, uint256 amountOut, uint64 fillDeadline)";

export const spokeAbi = parseAbi([
  "function open(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline) returns (bytes32)",
  "function openAtLeast(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline, uint256 minAmountOut) returns (bytes32)",
  "function openWithPermit(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline, uint256 minAmountOut, (uint256 deadline, uint8 v, bytes32 r, bytes32 s) permit) returns (bytes32)",
  "function feeFor(uint256 dstChainId) view returns (uint16)",
  "function quote(uint256 dstChainId, uint256 amount) view returns (uint256 amountOut, uint16 bps)",
  "event SettleRejected(bytes32 indexed orderId)",
  "function depositLiquidity(uint256 amount)",
  "function requestWithdrawal(uint256 shares, uint16 maxFeeBps) returns (uint256)",
  "function cancelWithdrawal(uint256 requestId)",
  "function drainQueue(uint256 maxItems)",
  "function liquidity() view returns (uint256)",
  "function escrowed() view returns (uint256)",
  "function queuedTotal() view returns (uint256)",
  "function token() view returns (address)",
  "function feeBps() view returns (uint16)",
  "function minFillWindow() view returns (uint64)",
  "function coverDebt()",
  `event OrderOpened(bytes32 indexed orderId, ${ORDER} order)`,
  "event Settled(bytes32 indexed orderId, uint256 amount)",
  "event Refunded(bytes32 indexed orderId, address indexed sender, uint256 amount)",
  "event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)",
  `function fill(${ORDER} order, address repayTo)`,
  "function fillerOf(bytes32 orderId) view returns (address)",
  "event Queued(bytes32 indexed orderId, uint256 amountOut)",
  "event Expired(bytes32 indexed orderId)",
  "event LiquidityDeposited(address indexed lp, uint256 indexed depositId, uint256 amount)",
  `function announce(${ORDER} order)`,
  "function announceDeposit(uint256 depositId)",
  "function ANNOUNCE_COOLDOWN() view returns (uint40)",
  "function depositNonce() view returns (uint256)",
  "event WithdrawalRequested(address indexed lp, uint256 indexed requestId, uint256 shares, uint16 maxFeeBps)",
  "event WithdrawalCancelRequested(address indexed lp, uint256 indexed requestId)",
  "event Confirmed(bytes32 indexed key, uint8 indexed kind, bool exists, address lp, uint256 amount)",
  "event LpPaid(address indexed lp, uint256 indexed requestId, uint256 amount)",
  "event LpQueued(address indexed lp, uint256 indexed requestId, uint256 amount)",
  "event LpPayoutFailed(address indexed lp, uint256 indexed requestId, uint256 amount)",
]);

export const hubAbi = parseAbi([
  "function react((uint256 chainId, address contractAddress, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3, bytes data, uint256 blockNumber, uint256 opCode, uint256 blockHash, uint256 txHash, uint256 logIndex) log)",
  "function cronTopic() view returns (uint256)",
  "function cronActive() view returns (bool)",
  "function instantHalted(uint256 originChainId) view returns (bool)",
  "function routeTier(uint256 originChainId, uint256 dstChainId) view returns (uint8)",
  "function feeEpoch() view returns (uint64)",
  "event RouteRepriced(uint256 indexed originChainId, uint256 indexed dstChainId, uint16 feeBps, uint256 dstRatio)",
  "event InstantHalted(uint256 indexed originChainId, bytes32 indexed orderId)",
  "event OrderWrittenOff(bytes32 indexed orderId, uint256 amount)",
  "function liveCount() view returns (uint256)",
  "function totalAssets() view returns (uint256)",
  "function sharesOf(address) view returns (uint256)",
  "function inventory(uint256) view returns (uint256)",
  "function committed(uint256) view returns (uint256)",
  "function budgetLevel(uint256) view returns (uint256)",
  "function stageOf(bytes32) view returns (uint8)",
  "function owner() view returns (address)",
  "function finalityDelay() view returns (uint64)",
  "function retryAfter() view returns (uint64)",
  `function trackOf(bytes32 orderId) view returns ((${ORDER} order, uint8 stage, uint8 stuckFrom, uint8 attempts, bool instant, uint64 openedAt, uint64 lastActionAt, uint64 releaseAt, address filler))`,
  "function budgets(uint256) view returns (uint128 capacity, uint128 refillPerSecond, uint128 level, uint64 updatedAt)",
  "function setBudget(uint256 dstChainId, uint128 capacity, uint128 refillPerSecond)",
  "function previewRedeem(uint256 shares) view returns (uint256)",
  "function totalShares() view returns (uint256)",
  "function coverDebt()",
  "function withdrawReact(uint256 amount)",
  "function depositCredited(uint256 chainId, uint256 depositId) view returns (bool)",
  "function inventoryShortfall(uint256 chainId) view returns (uint256)",
  "event SharesMinted(address indexed lp, uint256 indexed chainId, uint256 amount, uint256 shares)",
  "event WithdrawalApproved(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares, uint256 amount, uint256 fee)",
  "event WithdrawalWaiting(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares)",
  "event WithdrawalCancelled(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint256 shares)",
  "event DepositSeen(address indexed lp, uint256 indexed chainId, uint256 indexed depositId, uint256 amount)",
  "event DepositDropped(address indexed lp, uint256 indexed chainId, uint256 indexed depositId, uint256 amount)",
  "event StandingConfirmed(bytes32 indexed standingId)",
  "event StandingDropped(bytes32 indexed standingId)",
  "event ConfirmStuck(bytes32 indexed key)",
  "function withdrawalFeeBps(uint256 chainId) view returns (uint16)",
  "function previewWithdraw(uint256 chainId, uint256 shares) view returns (uint256 amount, uint256 fee)",
  "function waitingCount(uint256 chainId) view returns (uint256)",
  "function totalPendingDeposits() view returns (uint256)",
  "event WithdrawalClosed(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, bool paid)",
  "event WithdrawalRejected(address indexed lp, uint256 indexed chainId, uint256 indexed requestId, uint8 reason)",
  "event StageChanged(bytes32 indexed orderId, uint8 stage, uint8 attempt)",
  "event OrderTracked(bytes32 indexed orderId, uint256 indexed originChainId, uint256 indexed dstChainId, uint256 amountOut, bool instant)",
]);

export const erc20Abi = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function mint(address to, uint256 amount)",
]);

export const systemAbi = parseAbi([
  "function matches(address subscriber, (uint256 chainId, address contractAddress, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3, bytes data, uint256 blockNumber, uint256 opCode, uint256 blockHash, uint256 txHash, uint256 logIndex) log) view returns (bool)",
  "event CallbackRequest(uint256 indexed chainId, address indexed sender, address indexed recipient, uint8 version, bytes configuration)",
]);

export const proxyAbi = parseAbi([
  "function deliver(address recipient, uint64 gasLimit, bytes payload) returns (bool)",
  "event CallbackDelivered(address indexed recipient, uint256 gasUsed)",
  "event CallbackFailure(address indexed recipient, bytes reason)",
]);

/** Hub stages, in ClearlineHub.Stage order. */
export const STAGES = [
  "None", "Delayed", "Delivering", "Queued", "Expiring", "Settling", "Refunding", "Settled", "Refunded", "Stuck",
  "WrittenOff", "Confirming", "Dropped",
] as const;

/** IPayable: the system contract and every callback proxy expose debt(). */
export const payableAbi = parseAbi([
  "function debt(address) view returns (uint256)",
  "function reserves(address) view returns (uint256)",
  // Local devnet only: the mock system contract's test hook for a fee that could not be collected.
  "function charge(address who, uint256 amount)",
]);

/** ERC-7683 (resolver draft): what a resolver returns, and the marker interfaces its entries are encoded with. */
export const resolverAbi = parseAbi([
  "struct Assumption { string name; bytes data; }",
  "struct ResolvedOrder { bytes[] steps; bytes[] variables; bytes[] payments; Assumption[] assumptions; }",
  "function resolve(bytes payload) view returns (ResolvedOrder)",
]);
export const erc7683Abi = parseAbi([
  "function Call(bytes target, bytes4 selector, bytes[] arguments, bytes[] attributes)",
  "function PaymentRecipient()",
  "function PaymentChain()",
  "function StepCaller(uint256 stepIdx)",
  "function ERC20(bytes token, bytes sender, bytes amountFormula, uint256 recipientVarIdx, uint256 onStepIdx, uint256 estimatedDelaySeconds)",
  "function SpendsERC20(bytes token, bytes amountFormula, bytes spender, bytes recipient)",
  "function SpendsGas(bytes amountFormula)",
  "function TimingBounds(string field, bytes lowerBound, bytes upperBound)",
  "function NeedsStep(uint256 stepIdx)",
  "function NeedsVariable(uint256 varIdx)",
  "function RevertPolicy(string policy, bytes expectedReason)",
  "function Constant(uint256 val)",
  "function Variable(uint256 varIdx)",
]);
