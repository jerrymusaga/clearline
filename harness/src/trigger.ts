/**
 * EventTrigger, live. A standing order escrowed on Unichain Sepolia, decided by an event on Base Sepolia:
 *
 *   npm run trigger -- --mode market --outcome yes --amount 5   our demo market resolves; YES pays, NO refunds
 *   npm run trigger -- --mode price --above 3 --amount 5        Chainlink ETH/USD rises $3 past where it is: pay
 *
 * Times the outcome from the deciding event's block. PRIVATE_KEY in ../.env.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { encodeAbiParameters, parseAbi, parseEventLogs, parseUnits, toEventSelector, type Address, type Hex, type Log } from "viem";
import { legClients, lasnaClient } from "./clients.js";
import { arg, loadNetwork, ROOT, sleep } from "./config.js";

const net = loadNetwork("testnet");
const base = legClients(net.base, net.keys[0]);
const uni = legClients(net.uni, net.keys[0]);
const lasna = lasnaClient(net);
const json = (f: string) => JSON.parse(readFileSync(resolve(ROOT, "deployments", f), "utf8"));
const trigger = json("conditions-lasna.json").eventTrigger as Address;
const market = json("demo-84532.json").market as Address;
const aggregator = json("rescue-84532.json").aggregator as Address;

const marketAbi = parseAbi([
  "function create(string question) returns (uint256)",
  "function resolve(uint256 marketId, uint256 outcome)",
  "event Created(uint256 indexed marketId, address indexed creator, string question)",
]);
const feedAbi = parseAbi([
  "function latestAnswer() view returns (int256)",
  "event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)",
]);
const spokeAbi = parseAbi([
  "function openStanding(uint256 dstChainId, address recipient, uint256 amount, address condition, bytes conditionData, bytes payoutData, uint64 lockedUntil) returns (bytes32)",
  "event StandingOpened(bytes32 indexed standingId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address owner, address recipient, uint256 amount, uint16 feeBps, uint64 lockedUntil, address condition, bytes conditionData, bytes payoutData) standing)",
  "event StandingRefunded(bytes32 indexed standingId, address indexed owner, uint256 amount, uint256 total)",
  "event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)",
]);
const hubAbi = parseAbi([
  "function standing(bytes32) view returns (address owner, address condition, uint256 remaining, bool cancelled, uint64 armedAt, uint32 releases, bool confirmed)",
  "event StandingConfirmed(bytes32 indexed standingId)",
  "event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)",
]);
const triggerAbi = parseAbi(["event Decided(bytes32 indexed standingId, bool pay, uint256 observed)"]);
const erc20 = parseAbi(["function approve(address, uint256) returns (bool)"]);

const ANY = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313adn;
const EQ = 0, SLT = 4, SGT = 5;
const YES = 1n, NO = 2n;
const RULE = [
  { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
  { type: "uint8" }, { type: "uint256" }, { type: "bool" }, { type: "uint48" },
] as const;
const tx = (chain: string, hash: Hex | null | undefined) => ({ chain, tx: hash });

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 600_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const v = await probe();
      if (v !== undefined) return v;
    } catch {} // public RPCs drop requests now and then
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

/** Escrow `amount` on Unichain for the deployer on Base, decided by `rule`. */
async function open(rule: readonly [bigint, Address, bigint, bigint, number, number, bigint, boolean, number], amount: bigint, lockedUntil: bigint) {
  await uni.client.waitForTransactionReceipt({
    hash: await uni.wallet.writeContract({ address: uni.leg.token, abi: erc20, functionName: "approve", args: [uni.leg.spoke, amount], chain: uni.leg.chain, account: uni.account }),
  });
  const hash = await uni.wallet.writeContract({
    address: uni.leg.spoke, abi: spokeAbi, functionName: "openStanding",
    args: [BigInt(base.leg.chain.id), base.account.address, amount, trigger, encodeAbiParameters(RULE, rule), "0x", lockedUntil],
    chain: uni.leg.chain, account: uni.account,
  });
  const receipt = await uni.client.waitForTransactionReceipt({ hash });
  const standingId = parseEventLogs({ abi: spokeAbi, eventName: "StandingOpened", logs: receipt.logs })[0].args.standingId as Hex;
  console.log(`order ${standingId} opened on Unichain: ${hash}`);
  const lasnaFrom = (await lasna.getBlockNumber()) - 20n;
  await waitFor("the escrow to be confirmed", async () =>
    (await lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "standing", args: [standingId] }))[6] ? true : undefined);
  const confirmed = (await lasna.getLogs({ address: net.hub, event: hubAbi[1], args: { standingId }, fromBlock: lasnaFrom }))[0];
  console.log(`escrow confirmed on Lasna: ${confirmed?.transactionHash}`);
  return { standingId, opened: hash, confirmed: confirmed?.transactionHash as Hex | undefined, lasnaFrom };
}

/** The payout on Base for a released order, timed from the deciding event's Base block. */
async function payout(standingId: Hex, lasnaFrom: bigint, eventBlock: bigint) {
  const released = await waitFor("the release", async () => (await lasna.getLogs({ address: net.hub, event: hubAbi[2], args: { standingId }, fromBlock: lasnaFrom }))[0]);
  const paid = await waitFor("the payout on Base", async () =>
    (await base.client.getLogs({ address: base.leg.spoke, event: spokeAbi[3], args: { orderId: released.args.orderId! }, fromBlock: eventBlock }))[0]);
  const [a, b] = await Promise.all([base.client.getBlock({ blockNumber: eventBlock }), base.client.getBlock({ blockNumber: paid.blockNumber! })]);
  const baseBlocks = Number(paid.blockNumber! - eventBlock);
  console.log(`paid ${paid.args.amountOut} on Base ${baseBlocks} blocks (${(baseBlocks * 0.2).toFixed(1)} s) after the event: ${paid.transactionHash}`);
  return { release: released.transactionHash as Hex, paid: paid.transactionHash as Hex, baseBlocks, seconds: Number(b.timestamp - a.timestamp) };
}

async function decision(standingId: Hex, lasnaFrom: bigint) {
  return waitFor("the trigger's decision", async () => (await lasna.getLogs({ address: trigger, event: triggerAbi[0], args: { standingId }, fromBlock: lasnaFrom }))[0]);
}

async function marketRun(outcome: bigint, amount: bigint) {
  const created = await base.client.waitForTransactionReceipt({
    hash: await base.wallet.writeContract({ address: market, abi: marketAbi, functionName: "create", args: ["Clearline EventTrigger demo"], chain: base.leg.chain, account: base.account }),
  });
  const marketId = parseEventLogs({ abi: marketAbi, eventName: "Created", logs: created.logs })[0].args.marketId;
  const rule = [BigInt(base.leg.chain.id), market, BigInt(toEventSelector("Resolved(uint256,uint256)")), marketId, 4, EQ, YES, true, Number(created.blockNumber)] as const;
  const o = await open(rule, amount, BigInt(Math.floor(Date.now() / 1000) + 3600));

  const resolveHash = await base.wallet.writeContract({ address: market, abi: marketAbi, functionName: "resolve", args: [marketId, outcome], chain: base.leg.chain, account: base.account });
  const resolved = await base.client.waitForTransactionReceipt({ hash: resolveHash });
  console.log(`market ${marketId} resolved ${outcome === YES ? "YES" : "NO"} on Base: ${resolveHash}`);
  const decided = await decision(o.standingId, o.lasnaFrom);
  const common = { mode: "market", outcome: outcome === YES ? "yes" : "no", amount: amount.toString(), marketId: marketId.toString(), standingId: o.standingId,
    opened: tx("uni", o.opened), confirmed: tx("lasna", o.confirmed), event: tx("base", resolveHash), decided: tx("lasna", decided.transactionHash) };
  if (outcome === YES) {
    const p = await payout(o.standingId, o.lasnaFrom, resolved.blockNumber);
    return { ...common, release: tx("lasna", p.release), outcomeTx: tx("base", p.paid), baseBlocks: p.baseBlocks, seconds: p.seconds };
  }
  const uniFrom = (await uni.client.getBlockNumber()) - 60n;
  const refunded = await waitFor("the refund on Unichain", async () => (await uni.client.getLogs({ address: uni.leg.spoke, event: spokeAbi[2], args: { standingId: o.standingId }, fromBlock: uniFrom }))[0]);
  const [a, b] = await Promise.all([base.client.getBlock({ blockNumber: resolved.blockNumber }), uni.client.getBlock({ blockNumber: refunded.blockNumber! })]);
  const seconds = Number(b.timestamp - a.timestamp);
  console.log(`refunded ${refunded.args.amount} on Unichain ${seconds} s after the resolution's block: ${refunded.transactionHash}`);
  return { ...common, outcomeTx: tx("uni", refunded.transactionHash), seconds };
}

async function priceRun(delta: number, amount: bigint) {
  const now = await base.client.readContract({ address: aggregator, abi: feedAbi, functionName: "latestAnswer" });
  const line = now + BigInt(Math.round(delta * 1e8));
  const head = await base.client.getBlockNumber();
  console.log(`ETH/USD ${Number(now) / 1e8}; paying when it goes ${delta > 0 ? "above" : "below"} ${Number(line) / 1e8}`);
  const rule = [BigInt(base.leg.chain.id), aggregator, BigInt(toEventSelector("AnswerUpdated(int256,uint256,uint256)")), ANY, 1, delta > 0 ? SGT : SLT, BigInt.asUintN(256, line), false, Number(head)] as const;
  const o = await open(rule, amount, 0n);
  const confirmedAt = o.confirmed ? (await lasna.getTransactionReceipt({ hash: o.confirmed })).blockNumber : 0n;
  const decided = await decision(o.standingId, o.lasnaFrom);
  const observed = BigInt.asIntN(256, decided.args.observed!);
  // the AnswerUpdated that crossed the line: its price is in topic1
  const update = await waitFor("the crossing update", async () => {
    const logs: Log[] = [];
    const tip = await base.client.getBlockNumber();
    for (let from = head; from <= tip && logs.length === 0; from += 10_000n) {
      logs.push(...(await base.client.getLogs({ address: aggregator, event: feedAbi[1], args: { current: observed }, fromBlock: from, toBlock: from + 9_999n > tip ? tip : from + 9_999n })));
    }
    return logs[0];
  });
  const decidedBlock = (await lasna.getTransactionReceipt({ hash: decided.transactionHash! })).blockNumber;
  const afterConfirm = decidedBlock > confirmedAt;
  console.log(`Chainlink update to ${Number(observed) / 1e8} on Base: ${update.transactionHash}${afterConfirm ? "" : " (crossed before the escrow was confirmed: not timed)"}`);
  const p = await payout(o.standingId, o.lasnaFrom, update.blockNumber!);
  return { mode: "price", line: (Number(line) / 1e8).toString(), observed: (Number(observed) / 1e8).toString(), amount: amount.toString(), standingId: o.standingId,
    opened: tx("uni", o.opened), confirmed: tx("lasna", o.confirmed), event: tx("base", update.transactionHash), decided: tx("lasna", decided.transactionHash),
    release: tx("lasna", p.release), outcomeTx: tx("base", p.paid), baseBlocks: afterConfirm ? p.baseBlocks : undefined, seconds: afterConfirm ? p.seconds : undefined };
}

const mode = arg("mode", "market");
const amount = parseUnits(arg("amount", "5"), 6);
const out = resolve(ROOT, "harness", "results", "event-trigger-testnet.json");
const runs: unknown[] = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")).runs : [];
const result = mode === "price"
  ? await priceRun(arg("below", "") ? -Number(arg("below", "3")) : Number(arg("above", "3")), amount)
  : await marketRun(arg("outcome", "yes") === "yes" ? YES : NO, amount);
runs.push(result);
writeFileSync(out, JSON.stringify({ trigger, market, aggregator, runs }, null, 2) + "\n");
