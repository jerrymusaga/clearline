/**
 * EventTrigger, live: a standing order on Unichain that pays a recipient on Base if a market on Base
 * resolves YES and refunds the owner if it resolves NO. Times the outcome from the resolution's block.
 *
 *   npm run trigger -- --outcome yes --amount 5 [--runs 1]   (PRIVATE_KEY in ../.env)
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { encodeAbiParameters, parseAbi, parseEventLogs, parseUnits, toEventSelector, type Address, type Hex } from "viem";
import { legClients, lasnaClient } from "./clients.js";
import { arg, loadNetwork, ROOT, sleep } from "./config.js";

const net = loadNetwork("testnet");
const key = net.keys[0];
const base = legClients(net.base, key);
const uni = legClients(net.uni, key);
const lasna = lasnaClient(net);
const json = (f: string) => JSON.parse(readFileSync(resolve(ROOT, "deployments", f), "utf8"));
const trigger = json("conditions-lasna.json").eventTrigger as Address;
const market = json("demo-84532.json").market as Address;

const marketAbi = parseAbi([
  "function create(string question) returns (uint256)",
  "function resolve(uint256 marketId, uint256 outcome)",
  "event Created(uint256 indexed marketId, address indexed creator, string question)",
  "event Resolved(uint256 indexed marketId, uint256 outcome)",
]);
const spokeAbi = parseAbi([
  "function openStanding(uint256 dstChainId, address recipient, uint256 amount, address condition, bytes conditionData, bytes payoutData, uint64 lockedUntil) returns (bytes32)",
  "event StandingOpened(bytes32 indexed standingId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address owner, address recipient, uint256 amount, uint16 feeBps, uint64 lockedUntil, address condition, bytes conditionData, bytes payoutData) standing)",
  "event StandingRefunded(bytes32 indexed standingId, address indexed owner, uint256 amount, uint256 total)",
  "event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)",
]);
const hubAbi = parseAbi([
  "function standing(bytes32) view returns (address owner, address condition, uint256 remaining, bool cancelled, uint64 armedAt, uint32 releases, bool confirmed)",
  "event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)",
]);
const triggerAbi = parseAbi(["event Decided(bytes32 indexed standingId, bool pay, uint256 observed)"]);
const erc20 = parseAbi(["function approve(address, uint256) returns (bool)"]);

const YES = 1n;
const NO = 2n;
const RULE = [
  { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
  { type: "uint8" }, { type: "uint256" }, { type: "bool" }, { type: "uint48" },
] as const;
const RESOLVED = toEventSelector("Resolved(uint256,uint256)");

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 300_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

async function run(outcome: bigint, amount: bigint) {
  // 1. A market on Base, created by us so that we can resolve it.
  const created = await base.client.waitForTransactionReceipt({
    hash: await base.wallet.writeContract({ address: market, abi: marketAbi, functionName: "create", args: ["Clearline EventTrigger demo"], chain: base.leg.chain, account: base.account }),
  });
  const [c] = parseEventLogs({ abi: marketAbi, eventName: "Created", logs: created.logs });
  const marketId = c.args.marketId;

  // 2. The order: pay the recipient on Base if YES, refund the owner if anything else. Locked for an hour.
  const recipient = base.account.address;
  const conditionData = encodeAbiParameters(RULE, [
    BigInt(base.leg.chain.id), market, BigInt(RESOLVED), marketId, 4, 0, YES, true, Number(created.blockNumber),
  ]);
  const lockedUntil = BigInt(Math.floor(Date.now() / 1000) + 3600);
  await uni.client.waitForTransactionReceipt({
    hash: await uni.wallet.writeContract({ address: uni.leg.token, abi: erc20, functionName: "approve", args: [uni.leg.spoke, amount], chain: uni.leg.chain, account: uni.account }),
  });
  const openHash = await uni.wallet.writeContract({
    address: uni.leg.spoke, abi: spokeAbi, functionName: "openStanding",
    args: [BigInt(base.leg.chain.id), recipient, amount, trigger, conditionData, "0x", lockedUntil],
    chain: uni.leg.chain, account: uni.account,
  });
  const opened = await uni.client.waitForTransactionReceipt({ hash: openHash });
  const [o] = parseEventLogs({ abi: spokeAbi, eventName: "StandingOpened", logs: opened.logs });
  const standingId = o.args.standingId as Hex;
  console.log(`market ${marketId}, order ${standingId} opened on Unichain: ${openHash}`);

  // 3. The hub confirms the escrow with Unichain after finalityDelay.
  await waitFor("the escrow to be confirmed", async () => {
    const s = await lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "standing", args: [standingId] });
    return s[6] ? true : undefined;
  });
  console.log("escrow confirmed");

  // 4. Resolve, then watch for the outcome.
  const resolveHash = await base.wallet.writeContract({ address: market, abi: marketAbi, functionName: "resolve", args: [marketId, outcome], chain: base.leg.chain, account: base.account });
  const resolved = await base.client.waitForTransactionReceipt({ hash: resolveHash });
  const resolvedBlock = await base.client.getBlock({ blockNumber: resolved.blockNumber });
  console.log(`resolved ${outcome === YES ? "YES" : "NO"} on Base: ${resolveHash}`);

  const lasnaFrom = (await lasna.getBlockNumber()) - 50n;
  const decided = await waitFor("the trigger's decision", async () => {
    const logs = await lasna.getLogs({ address: trigger, event: triggerAbi[0], args: { standingId }, fromBlock: lasnaFrom });
    return logs[0];
  });

  let outcomeTx: Hex;
  let seconds: number;
  let baseBlocks: number | undefined;
  if (outcome === YES) {
    const released = await waitFor("the release", async () => (await lasna.getLogs({ address: net.hub, event: hubAbi[1], args: { standingId }, fromBlock: lasnaFrom }))[0]);
    const orderId = released.args.orderId!;
    const paid = await waitFor("the payout on Base", async () => (await base.client.getLogs({ address: base.leg.spoke, event: spokeAbi[3], args: { orderId }, fromBlock: resolved.blockNumber }))[0]);
    const paidBlock = await base.client.getBlock({ blockNumber: paid.blockNumber! });
    outcomeTx = paid.transactionHash!;
    baseBlocks = Number(paid.blockNumber! - resolved.blockNumber);
    seconds = Number(paidBlock.timestamp - resolvedBlock.timestamp);
    console.log(`paid ${paid.args.amountOut} on Base, ${baseBlocks} Base blocks (${(baseBlocks * 0.2).toFixed(1)} s) after the resolution: ${outcomeTx}`);
  } else {
    const uniFrom = (await uni.client.getBlockNumber()) - 30n;
    const refunded = await waitFor("the refund on Unichain", async () => (await uni.client.getLogs({ address: uni.leg.spoke, event: spokeAbi[2], args: { standingId }, fromBlock: uniFrom }))[0]);
    const refundBlock = await uni.client.getBlock({ blockNumber: refunded.blockNumber! });
    outcomeTx = refunded.transactionHash!;
    seconds = Number(refundBlock.timestamp - resolvedBlock.timestamp);
    console.log(`refunded ${refunded.args.amount} on Unichain ${seconds} s after the resolution's block: ${outcomeTx}`);
  }
  return {
    outcome: outcome === YES ? "yes" : "no", amount: amount.toString(), marketId: marketId.toString(), standingId,
    opened: { chain: "uni", tx: openHash }, resolved: { chain: "base", tx: resolveHash },
    decided: { chain: "lasna", tx: decided.transactionHash }, paid: { chain: outcome === YES ? "base" : "uni", tx: outcomeTx },
    seconds, baseBlocks,
  };
}

const outcome = arg("outcome", "yes") === "yes" ? YES : NO;
const amount = parseUnits(arg("amount", "5"), 6);
const runs = Number(arg("runs", "1"));
const out = resolve(ROOT, "harness", "results", "event-trigger-testnet.json");
const results: unknown[] = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")).runs : [];
for (let i = 0; i < runs; i++) {
  results.push(await run(outcome, amount));
  writeFileSync(out, JSON.stringify({ trigger, market, runs: results }, null, 2) + "\n");
}
