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
import { createPublicClient, createWalletClient, decodeAbiParameters, encodeAbiParameters, http, keccak256, parseAbi, toHex, parseEther, parseEventLogs, toEventSelector, type Address, type Hex, type Log } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { legClients, lasnaClient } from "./clients.js";
import { amountPicker, arg, loadNetwork, ROOT, sleep } from "./config.js";
import { assertFunded, logsSince } from "./measure.js";
import { KEY_ABI, PRICE_FIELD, SWAP_TOPIC, UNISWAP, band, poolId, poolKey, poolPrice, recentre, sellEth, usdFor } from "./uniswap.js";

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
  "function cancelStanding(bytes32 standingId)", // last: the events above are used by index
]);
const hubAbi = parseAbi([
  "function standing(bytes32) view returns (address owner, address condition, uint256 remaining, bool cancelled, uint64 armedAt, uint32 releases, bool confirmed)",
  "event StandingConfirmed(bytes32 indexed standingId)",
  "event StandingReleased(bytes32 indexed standingId, bytes32 indexed orderId, uint256 amount, uint256 amountOut)",
]);
const poolSwapAbi = parseAbi(["event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"]);
const triggerAbi = parseAbi(["event Decided(bytes32 indexed standingId, bool pay, uint256 observed)"]);
const erc20 = parseAbi(["function approve(address, uint256) returns (bool)"]);

const ANY = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313adn;
const EQ = 0, LT = 2, SLT = 4, SGT = 5;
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
  // Base's RPC refuses ranges over 200 blocks, and the event can be minutes old when the price crossed
  // before the escrow was confirmed: search in windows
  const paid = await waitFor("the payout on Base", async () =>
    (await logsSince(base.client, { address: base.leg.spoke, event: spokeAbi[3], args: { orderId: released.args.orderId! } }, eventBlock))[0]);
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

/**
 * Three chains in one decision: the market resolves on Ethereum Sepolia, the escrow is on Unichain,
 * the payment is made on Base. Timed from the resolution's Ethereum block to the payout's Base block.
 */
async function threeChainRun(amount: bigint) {
  const ethMarket = json("demo-11155111.json").market as Address;
  const rpc = http("https://ethereum-sepolia-rpc.publicnode.com");
  const eth = createPublicClient({ chain: sepolia, transport: rpc });
  const ethWallet = createWalletClient({ account: privateKeyToAccount(net.keys[0]), chain: sepolia, transport: rpc });
  const created = await eth.waitForTransactionReceipt({
    hash: await ethWallet.writeContract({ address: ethMarket, abi: marketAbi, functionName: "create", args: ["Clearline: three chains, one decision"] }),
  });
  const marketId = parseEventLogs({ abi: marketAbi, eventName: "Created", logs: created.logs })[0].args.marketId;
  console.log(`market ${marketId} created on Ethereum Sepolia: ${created.transactionHash}`);
  const rule = [BigInt(sepolia.id), ethMarket, BigInt(toEventSelector("Resolved(uint256,uint256)")), marketId, 4, EQ, YES, true, Number(created.blockNumber)] as const;
  const o = await open(rule, amount, BigInt(Math.floor(Date.now() / 1000) + 3600));
  const listening = await waitFor("EventTrigger to listen", async () => {
    const plan = await lasna.readContract({ address: trigger, abi: parseAbi(["function plans(bytes32) view returns (uint128,uint48,uint32,uint8,uint8,uint8,bool,bool,bytes32,uint256)"]), functionName: "plans", args: [o.standingId] });
    return plan[5] === 1 ? true : plan[5] === 3 ? false : undefined;
  }, 300_000);
  if (!listening) throw new Error("EventTrigger refused the rule");
  const resolveHash = await ethWallet.writeContract({ address: ethMarket, abi: marketAbi, functionName: "resolve", args: [marketId, YES] });
  const resolved = await eth.waitForTransactionReceipt({ hash: resolveHash });
  console.log(`resolved YES on Ethereum Sepolia: ${resolveHash}`);
  const decided = await decision(o.standingId, o.lasnaFrom);
  const released = await waitFor("the release", async () => (await lasna.getLogs({ address: net.hub, event: hubAbi[2], args: { standingId: o.standingId }, fromBlock: o.lasnaFrom }))[0]);
  const baseFrom = (await base.client.getBlockNumber()) - 150n;
  const paid = await waitFor("the payout on Base", async () =>
    (await base.client.getLogs({ address: base.leg.spoke, event: spokeAbi[3], args: { orderId: released.args.orderId! }, fromBlock: baseFrom }))[0]);
  const [a, b] = await Promise.all([eth.getBlock({ blockNumber: resolved.blockNumber }), base.client.getBlock({ blockNumber: paid.blockNumber! })]);
  const seconds = Number(b.timestamp - a.timestamp);
  console.log(`paid ${paid.args.amountOut} on Base ${seconds} s after the Ethereum block: ${paid.transactionHash}`);
  return {
    mode: "three", outcome: "yes", amount: amount.toString(), marketId: marketId.toString(), standingId: o.standingId, eventChain: "sepolia",
    opened: tx("uni", o.opened), confirmed: tx("lasna", o.confirmed), event: tx("sepolia", resolveHash), decided: tx("lasna", decided.transactionHash),
    release: tx("lasna", released.transactionHash), outcomeTx: tx("base", paid.transactionHash), seconds,
  };
}

/** A standing order on `from`'s vault paying `recipient` on the other chain, decided by `rule`. */
async function openOn(from: typeof base, to: typeof base, recipient: Address, rule: readonly [bigint, Address, bigint, bigint, number, number, bigint, boolean, number], amount: bigint, lockedUntil: bigint, payout: Hex = "0x") {
  await from.client.waitForTransactionReceipt({
    hash: await from.wallet.writeContract({ address: from.leg.token, abi: erc20, functionName: "approve", args: [from.leg.spoke, amount], chain: from.leg.chain, account: from.account }),
  });
  const hash = await from.wallet.writeContract({
    address: from.leg.spoke, abi: spokeAbi, functionName: "openStanding",
    args: [BigInt(to.leg.chain.id), recipient, amount, trigger, encodeAbiParameters(RULE, rule), payout, lockedUntil],
    chain: from.leg.chain, account: from.account,
  });
  const receipt = await from.client.waitForTransactionReceipt({ hash });
  const standingId = parseEventLogs({ abi: spokeAbi, eventName: "StandingOpened", logs: receipt.logs })[0].args.standingId as Hex;
  console.log(`order ${standingId} opened on ${from.leg.key}: ${hash}`);
  return { standingId, opened: hash };
}

/**
 * A chain reaction across three chains: a market resolves on Ethereum Sepolia; Bob is paid on Base
 * from an escrow on Unichain; Bob being paid (the Base vault's Delivered event) releases a second
 * escrow, held on Base, to Carol on Unichain. Nobody acts after the market resolves.
 */
async function chainRun(amount: bigint) {
  const ethMarket = json("demo-11155111.json").market as Address;
  const rpc = http("https://ethereum-sepolia-rpc.publicnode.com");
  const eth = createPublicClient({ chain: sepolia, transport: rpc });
  const ethWallet = createWalletClient({ account: privateKeyToAccount(net.keys[0]), chain: sepolia, transport: rpc });
  // fresh addresses, so no other payout can set off the second step
  const salt = Date.now().toString();
  const bob = `0x${keccak256(toHex(`clearline bob ${salt}`)).slice(26)}` as Address;
  const carol = `0x${keccak256(toHex(`clearline carol ${salt}`)).slice(26)}` as Address;
  const created = await eth.waitForTransactionReceipt({
    hash: await ethWallet.writeContract({ address: ethMarket, abi: marketAbi, functionName: "create", args: ["Clearline: one result, two payments, three chains"] }),
  });
  const marketId = parseEventLogs({ abi: marketAbi, eventName: "Created", logs: created.logs })[0].args.marketId;
  console.log(`market ${marketId} created on Ethereum Sepolia: ${created.transactionHash}`);
  const lock = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const lasnaFrom = (await lasna.getBlockNumber()) - 5n;
  const first = await openOn(uni, base, bob, [BigInt(sepolia.id), ethMarket, BigInt(toEventSelector("Resolved(uint256,uint256)")), marketId, 4, EQ, YES, true, Number(created.blockNumber)], amount, lock);
  const baseHead = await base.client.getBlockNumber();
  const second = await openOn(base, uni, carol, [BigInt(base.leg.chain.id), base.leg.spoke, BigInt(toEventSelector("Delivered(bytes32,address,uint256,address)")), ANY, 2, EQ, BigInt(bob), false, Number(baseHead)], amount / 2n, lock);
  for (const id of [first.standingId, second.standingId]) {
    const listening = await waitFor("EventTrigger to listen", async () => {
      const plan = await lasna.readContract({ address: trigger, abi: parseAbi(["function plans(bytes32) view returns (uint128,uint48,uint32,uint8,uint8,uint8,bool,bool,bytes32,uint256)"]), functionName: "plans", args: [id] });
      return plan[5] === 1 && plan[7] ? true : plan[5] === 3 ? false : undefined;
    }, 300_000);
    if (!listening) throw new Error(`EventTrigger refused the rule of ${id}`);
  }
  console.log("both escrows confirmed, EventTrigger listening for both");
  const resolveHash = await ethWallet.writeContract({ address: ethMarket, abi: marketAbi, functionName: "resolve", args: [marketId, YES] });
  const resolved = await eth.waitForTransactionReceipt({ hash: resolveHash });
  console.log(`resolved YES on Ethereum Sepolia: ${resolveHash}`);
  // Base serves logs over at most 200 blocks (40 s), so look from shortly before the release.
  const step = async (standingId: Hex, dst: typeof base) => {
    const released = await waitFor("a release", async () => (await lasna.getLogs({ address: net.hub, event: hubAbi[2], args: { standingId }, fromBlock: lasnaFrom }))[0]);
    const from = (await dst.client.getBlockNumber()) - 150n;
    const paid = await waitFor("a payout", async () =>
      (await dst.client.getLogs({ address: dst.leg.spoke, event: spokeAbi[3], args: { orderId: released.args.orderId! }, fromBlock: from }))[0]);
    return { released, paid, block: await dst.client.getBlock({ blockNumber: paid.blockNumber! }) };
  };
  const p1 = await step(first.standingId, base);
  const p2 = await step(second.standingId, uni);
  const ethBlock = await eth.getBlock({ blockNumber: resolved.blockNumber });
  const toBob = Number(p1.block.timestamp - ethBlock.timestamp);
  const toCarol = Number(p2.block.timestamp - p1.block.timestamp);
  console.log(`Bob paid on Base ${toBob} s after the Ethereum block: ${p1.paid.transactionHash}`);
  console.log(`Carol paid on Unichain ${toCarol} s after Bob was paid: ${p2.paid.transactionHash}`);
  return {
    mode: "chain", amount: amount.toString(), marketId: marketId.toString(), bob, carol, eventChain: "sepolia",
    first: { standingId: first.standingId, opened: tx("uni", first.opened), release: tx("lasna", p1.released.transactionHash), paid: tx("base", p1.paid.transactionHash), seconds: toBob },
    second: { standingId: second.standingId, opened: tx("base", second.opened), release: tx("lasna", p2.released.transactionHash), paid: tx("uni", p2.paid.transactionHash), seconds: toCarol },
    event: tx("sepolia", resolveHash),
    seconds: toBob + toCarol,
  };
}

/**
 * Uniswap at both ends: when our Uniswap v4 pool's ETH price falls under a line, pay a fresh "Jessica" on
 * Base, and the payment arrives as ETH, swapped on the same pool by SwapOnArrival in the payout's
 * transaction. The line is about 1% under the pool's price; selling a little ETH into the pool crosses it.
 */
async function uniswapRun(amount: bigint) {
  const receiver = json("uniswap-84532.json").swapOnArrival as Address;
  const key = poolKey();
  const id = poolId(key);
  let before = await poolPrice();
  if (before === 0n) throw new Error("our Uniswap pool is not set up: npm run uniswap -- setup");
  // Each run dips the price about 1%; near the bottom of our liquidity band, buy it back to the middle first.
  const { low, mid } = band();
  if (usdFor(before) < (low * 103n) / 100n) {
    await recentre(Number(mid) / 1e8, 300_000_000n);
    before = await poolPrice();
  }
  const line = (before * 995n) / 1000n; // sqrt price 0.5% lower: about 1% under the price
  const jessica = `0x${keccak256(toHex(`clearline jessica ${Date.now()}`)).slice(26)}` as Address;
  // at least 90% of the ETH the amount buys at the line, less the route fee and the pool's fee
  const minOut = (amount * 10n ** 12n * 10n ** 8n * 9n) / (usdFor(line) * 10n);
  const payout = encodeAbiParameters([...KEY_ABI, { type: "address" }, { type: "uint256" }], [key, jessica, minOut]);
  const baseHead = await base.client.getBlockNumber();
  const lasnaFrom = (await lasna.getBlockNumber()) - 5n;
  const o = await openOn(uni, base, receiver, [BigInt(base.leg.chain.id), UNISWAP.poolManager, SWAP_TOPIC, BigInt(id), PRICE_FIELD, LT, line, false, Number(baseHead)], amount, BigInt(Math.floor(Date.now() / 1000) + 3600), payout);
  const listening = await waitFor("EventTrigger to listen", async () => {
    const plan = await lasna.readContract({ address: trigger, abi: parseAbi(["function plans(bytes32) view returns (uint128,uint48,uint32,uint8,uint8,uint8,bool,bool,bytes32,uint256)"]), functionName: "plans", args: [o.standingId] });
    return plan[5] === 1 && plan[7] ? true : plan[5] === 3 ? false : undefined;
  }, 300_000);
  if (!listening) throw new Error("EventTrigger refused the rule");
  console.log(`listening: pay when the pool's ETH price goes under $${(Number(usdFor(line)) / 1e8).toFixed(2)} (now $${(Number(usdFor(before)) / 1e8).toFixed(2)})`);
  // sell in small steps until the price is under the line; the swap that crosses it is the event
  const step = parseEther(arg("sell", "0.004")); // about five steps to move a 0.1 ETH, ±5% pool by 1%
  let swap: Hex | undefined;
  let swapBlock = 0n;
  let after = before;
  for (let i = 0; i < 25 && after >= line; i++) {
    swap = await sellEth(step);
    const r = await base.client.waitForTransactionReceipt({ hash: swap });
    const ev = parseEventLogs({ abi: poolSwapAbi, eventName: "Swap", logs: r.logs }).find((l) => l.args.id === id);
    if (!ev) throw new Error(`no Swap event in our pool's sale: ${swap}`);
    after = ev.args.sqrtPriceX96;
    swapBlock = r.blockNumber;
  }
  if (!swap || after >= line) throw new Error("the pool's price did not reach the line");
  console.log(`sold ETH into the pool: $${(Number(usdFor(after)) / 1e8).toFixed(2)} now: ${swap}`);
  const released = await waitFor("the release", async () => (await lasna.getLogs({ address: net.hub, event: hubAbi[2], args: { standingId: o.standingId }, fromBlock: lasnaFrom }))[0]);
  const from = (await base.client.getBlockNumber()) - 150n;
  const paid = await waitFor("the payout on Base", async () =>
    (await base.client.getLogs({ address: base.leg.spoke, event: spokeAbi[3], args: { orderId: released.args.orderId! }, fromBlock: from }))[0]);
  const receipt = await base.client.getTransactionReceipt({ hash: paid.transactionHash! });
  const swapped = parseEventLogs({ abi: parseAbi(["event Swapped(bytes32 indexed orderId, address indexed recipient, address tokenOut, uint256 usdcIn, uint256 amountOut)", "event PaidInUsdc(bytes32 indexed orderId, address indexed recipient, uint256 amount, bytes reason)"]), logs: receipt.logs });
  const eth = await base.client.getBalance({ address: jessica });
  const blocks = Number(paid.blockNumber! - swapBlock);
  const how = swapped[0]?.eventName === "Swapped" ? `as ${Number(eth) / 1e18} ETH` : "in USDC (the swap missed its minimum)";
  console.log(`Jessica paid ${how} on Base ${blocks} blocks (${(blocks * 0.2).toFixed(1)} s) after the swap: ${paid.transactionHash}`);
  return {
    mode: "uniswap", amount: amount.toString(), pool: id, line: (Number(usdFor(line)) / 1e8).toFixed(2), observed: (Number(usdFor(after)) / 1e8).toFixed(2),
    recipient: jessica, receiver, ethOut: eth.toString(), arrivedAs: swapped[0]?.eventName === "Swapped" ? "ETH" : "USDC",
    opened: tx("uni", o.opened), event: tx("base", swap), decided: tx("lasna", released.transactionHash), outcomeTx: tx("base", paid.transactionHash), baseBlocks: blocks,
  };
}

/**
 * Someone is paid: a fresh "Carol" is paid on Unichain, from an escrow held on Base, the moment a fresh
 * "Bob" is paid on Base. Bob is paid by an ordinary Clearline transfer from Unichain. Times Bob's
 * transfer (deposit block to payout block) and Carol's payment after Bob's (payout block to payout block).
 */
async function paidRun(amount: bigint, resumeOpened?: Hex) {
  const salt = Date.now().toString();
  let bob = `0x${keccak256(toHex(`clearline paid bob ${salt}`)).slice(26)}` as Address;
  let carol = `0x${keccak256(toHex(`clearline paid carol ${salt}`)).slice(26)}` as Address;
  const lasnaFrom = (await lasna.getBlockNumber()) - 5n;
  const baseHead = await base.client.getBlockNumber();
  const lock = BigInt(Math.floor(Date.now() / 1000) + 3600);
  let o: { standingId: Hex; opened: Hex };
  if (resumeOpened) {
    // --resume <tx>: Carol's escrow is already open on Base and waiting (Bob's transfer never went out);
    // Bob, Carol and the amount come from the escrow's own StandingOpened event.
    const receipt = await base.client.getTransactionReceipt({ hash: resumeOpened });
    const ev = parseEventLogs({ abi: spokeAbi, eventName: "StandingOpened", logs: receipt.logs })[0].args as unknown as { standingId: Hex; standing: { recipient: Address; amount: bigint; conditionData: Hex } };
    const rule = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], ev.standing.conditionData);
    bob = `0x${rule[6].toString(16).padStart(40, "0")}` as Address;
    carol = ev.standing.recipient;
    amount = ev.standing.amount;
    o = { standingId: ev.standingId, opened: resumeOpened };
    console.log(`resuming escrow ${o.standingId}: Carol ${carol} is paid when Bob ${bob} is`);
  } else {
    o = await openOn(base, uni, carol, [BigInt(base.leg.chain.id), base.leg.spoke, BigInt(toEventSelector("Delivered(bytes32,address,uint256,address)")), ANY, 2, EQ, BigInt(bob), false, Number(baseHead)], amount, lock);
  }
  const listening = await waitFor("EventTrigger to listen", async () => {
    const plan = await lasna.readContract({ address: trigger, abi: parseAbi(["function plans(bytes32) view returns (uint128,uint48,uint32,uint8,uint8,uint8,bool,bool,bytes32,uint256)"]), functionName: "plans", args: [o.standingId] });
    return plan[5] === 1 && plan[7] ? true : plan[5] === 3 ? false : undefined;
  }, 300_000);
  if (!listening) throw new Error("EventTrigger refused the rule");
  // pay Bob on Base with an ordinary transfer from Unichain
  const sent = 500_000n; // 0.50 USDC: the rule needs Bob paid, not paid much
  await uni.client.waitForTransactionReceipt({
    hash: await uni.wallet.writeContract({ address: uni.leg.token, abi: erc20, functionName: "approve", args: [uni.leg.spoke, sent], chain: uni.leg.chain, account: uni.account }),
  });
  const openHash = await uni.wallet.writeContract({
    address: uni.leg.spoke, abi: parseAbi(["function open(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline) returns (bytes32)"]),
    functionName: "open", args: [BigInt(base.leg.chain.id), bob, sent, BigInt(Math.floor(Date.now() / 1000) + 600)], chain: uni.leg.chain, account: uni.account,
  });
  const opened = await uni.client.waitForTransactionReceipt({ hash: openHash });
  console.log(`a transfer to Bob opened on Unichain: ${openHash}`);
  const bobPaid = await waitFor("Bob's payment on Base", async () => {
    const head = await base.client.getBlockNumber();
    return (await base.client.getLogs({ address: base.leg.spoke, event: spokeAbi[3], args: { recipient: bob }, fromBlock: head - 150n, toBlock: head }))[0];
  });
  const released = await waitFor("the release", async () => (await lasna.getLogs({ address: net.hub, event: hubAbi[2], args: { standingId: o.standingId }, fromBlock: lasnaFrom }))[0]);
  const uniFrom = (await uni.client.getBlockNumber()) - 100n;
  const carolPaid = await waitFor("Carol's payment on Unichain", async () =>
    (await uni.client.getLogs({ address: uni.leg.spoke, event: spokeAbi[3], args: { orderId: released.args.orderId! }, fromBlock: uniFrom }))[0]);
  const [openBlock, bobBlock, carolBlock] = await Promise.all([
    uni.client.getBlock({ blockNumber: opened.blockNumber }),
    base.client.getBlock({ blockNumber: bobPaid.blockNumber! }),
    uni.client.getBlock({ blockNumber: carolPaid.blockNumber! }),
  ]);
  const toBob = Number(bobBlock.timestamp - openBlock.timestamp);
  const toCarol = Number(carolBlock.timestamp - bobBlock.timestamp);
  console.log(`Bob paid on Base ${toBob} s after the deposit; Carol paid on Unichain ${toCarol} s after Bob: ${carolPaid.transactionHash}`);
  return {
    mode: "paid", amount: amount.toString(), bob, carol,
    escrow: { standingId: o.standingId, opened: tx("base", o.opened) },
    transfer: { opened: tx("uni", openHash), paid: tx("base", bobPaid.transactionHash), seconds: toBob },
    next: { release: tx("lasna", released.transactionHash), paid: tx("uni", carolPaid.transactionHash), seconds: toCarol },
    seconds: toCarol,
  };
}

async function priceRun(delta: number, amount: bigint) {
  const now = await base.client.readContract({ address: aggregator, abi: feedAbi, functionName: "latestAnswer" });
  const line = now + BigInt(Math.round(delta * 1e8));
  const head = await base.client.getBlockNumber();
  console.log(`ETH/USD ${Number(now) / 1e8}; paying when it goes ${delta > 0 ? "above" : "below"} ${Number(line) / 1e8}`);
  const rule = [BigInt(base.leg.chain.id), aggregator, BigInt(toEventSelector("AnswerUpdated(int256,uint256,uint256)")), ANY, 1, delta > 0 ? SGT : SLT, BigInt.asUintN(256, line), false, Number(head)] as const;
  const o = await open(rule, amount, 0n);
  const confirmedAt = o.confirmed ? (await lasna.getTransactionReceipt({ hash: o.confirmed })).blockNumber : 0n;
  // A price can stay on one side of the line for longer than the wait. A price order has no deadline, and
  // while it is open EventTrigger reacts to every update of the feed and holds one of the filter's eight
  // places: cancel it (refunded in full) rather than leave it listening.
  // The cancel retries for up to 5 minutes: the wait may have ended because the network dropped, and an
  // order left open keeps EventTrigger listening.
  const decided = await decision(o.standingId, o.lasnaFrom).catch(async (e) => {
    const h = await waitFor("the cancel", async () => {
      const tx = await uni.wallet.writeContract({ address: uni.leg.spoke, abi: spokeAbi, functionName: "cancelStanding", args: [o.standingId], chain: uni.leg.chain, account: uni.account });
      await uni.client.waitForTransactionReceipt({ hash: tx });
      return tx;
    }, 300_000);
    console.log(`the price did not cross; cancelled the order, refunded in full: ${h}`);
    throw e;
  });
  const observed = BigInt.asIntN(256, decided.args.observed!);
  // the AnswerUpdated that crossed the line: its price is in topic1
  const update = await waitFor("the crossing update", async () =>
    (await logsSince(base.client, { address: aggregator, event: feedAbi[1], args: { current: observed } }, head))[0] as Log | undefined);
  const decidedBlock = (await lasna.getTransactionReceipt({ hash: decided.transactionHash! })).blockNumber;
  const afterConfirm = decidedBlock > confirmedAt;
  console.log(`Chainlink update to ${Number(observed) / 1e8} on Base: ${update.transactionHash}${afterConfirm ? "" : " (crossed before the escrow was confirmed: not timed)"}`);
  const p = await payout(o.standingId, o.lasnaFrom, update.blockNumber!);
  return { mode: "price", line: (Number(line) / 1e8).toString(), observed: (Number(observed) / 1e8).toString(), amount: amount.toString(), standingId: o.standingId,
    opened: tx("uni", o.opened), confirmed: tx("lasna", o.confirmed), event: tx("base", update.transactionHash), decided: tx("lasna", decided.transactionHash),
    release: tx("lasna", p.release), outcomeTx: tx("base", p.paid), baseBlocks: afterConfirm ? p.baseBlocks : undefined, seconds: afterConfirm ? p.seconds : undefined };
}

const mode = arg("mode", "market");
const amount = amountPicker(arg("amount", "5")).next();
await assertFunded(lasna, net.hub, "the hub");
await assertFunded(lasna, trigger, "EventTrigger", parseEther("0.2"));
// The paying chain's pool must hold the payment free, or it waits in the queue and the run is not timed.
// On 2026-11-29 a 50 USDC run queued on a Base pool the morning's runs had drawn down to 8 USDC.
{
  const pays = mode === "chain" || mode === "paid" ? [base, uni] : [base];
  for (const leg of pays) {
    const free = await leg.client.readContract({ address: leg.leg.spoke, abi: parseAbi(["function liquidity() view returns (uint256)"]), functionName: "liquidity" });
    if (free < amount + amount / 10n) {
      throw new Error(`${leg.leg.key}'s pool holds ${Number(free) / 1e6} USDC free, under this run's ${Number(amount) / 1e6} USDC and a margin: add liquidity or rebalance first`);
    }
  }
}
const out = resolve(ROOT, "harness", "results", "event-trigger-testnet.json");
const runs: unknown[] = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")).runs : [];
const result = mode === "price"
  ? await priceRun(arg("below", "") ? -Number(arg("below", "3")) : Number(arg("above", "3")), amount)
  : mode === "three"
    ? await threeChainRun(amount)
    : mode === "chain"
      ? await chainRun(amount)
      : mode === "uniswap"
        ? await uniswapRun(amount)
        : mode === "paid"
          ? await paidRun(amount, (arg("resume", "") || undefined) as Hex | undefined)
    : await marketRun(arg("outcome", "yes") === "yes" ? YES : NO, amount);
runs.push(result);
writeFileSync(out, JSON.stringify({ trigger, market, aggregator, runs }, null, 2) + "\n");
