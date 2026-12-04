// The recording kit for the submission video: the off-screen half of each live beat, so the person
// recording only clicks and signs in their own wallet on the site.
//
//   npm run demo -- fund --wallet 0x..              give the recording wallet what every beat needs
//   npm run demo -- status --for 0x..               its balances, and its rules that are still open
//   npm run demo -- client-pays --to 0x.. [--amount 100] [--from base]
//                                                   a client wallet pays them with Clearline, from Base into
//                                                   Unichain (or --from uni): the payment their "someone is
//                                                   paid" rule waits for
//   npm run demo -- dip --for 0x.. [--sell 0.04] [--minutes 120]   finds their open Uniswap rule's line and sells ETH on our
//                                                   pool until the price is under it
//
// The deployer funds and dips; the campaign wallet plays the client (CLIENT_KEY_FILE to change it).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createPublicClient, decodeAbiParameters, formatEther, formatUnits, getAddress, http, isAddress, parseAbi, parseEther, parseEventLogs, parseUnits, type Address, type Hex } from "viem";
import { arg, loadNetwork, lasna as LASNA, ROOT, sleep } from "./config.js";
import { legClients } from "./clients.js";
import { logsSince } from "./measure.js";
import { poolPrice, sellEth, usdFor, UNISWAP, poolId, poolKey } from "./uniswap.js";

const net = loadNetwork("testnet");
const cmd = process.argv[2];
const deployer = { base: legClients(net.base, net.keys[0]), uni: legClients(net.uni, net.keys[0]) };
const lasna = createPublicClient({ chain: LASNA, transport: http(net.lasnaRpc) });
const trigger = JSON.parse(readFileSync(resolve(ROOT, "deployments", "conditions-lasna.json"), "utf8")).eventTrigger as Address;

const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address, uint256) returns (bool)",
  "function approve(address, uint256) returns (bool)",
]);
const spokeAbi = parseAbi([
  "function open(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline) returns (bytes32)",
  "event OrderOpened(bytes32 indexed orderId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address sender, address recipient, uint256 amount, uint256 amountOut, uint64 fillDeadline) order)",
  "event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)",
  "event StandingOpened(bytes32 indexed standingId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address owner, address recipient, uint256 amount, uint16 feeBps, uint64 lockedUntil, address condition, bytes conditionData, bytes payoutData) standing)",
]);
const hubAbi = parseAbi(["function standing(bytes32) view returns (address owner, address condition, uint256 remaining, bool cancelled, uint64 armedAt, uint32 releases, bool confirmed)"]);
const planAbi = parseAbi(["function plans(bytes32) view returns (uint128,uint48,uint32,uint8,uint8,uint8,bool,bool,bytes32,uint256)"]);
const RULE = [
  { type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" },
  { type: "uint8" }, { type: "uint256" }, { type: "bool" }, { type: "uint48" },
] as const;

const who = (name: string): Address => {
  const v = arg(name, "");
  if (!isAddress(v)) throw new Error(`give the recording wallet: --${name} 0x...`);
  return getAddress(v);
};
const usdc = (x: bigint) => `${Number(formatUnits(x, 6)).toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC`;
const usd = (p8: bigint) => `$${(Number(p8) / 1e8).toFixed(2)}`;

async function balances(a: Address) {
  const [bE, uE, bU, uU] = await Promise.all([
    deployer.base.client.getBalance({ address: a }),
    deployer.uni.client.getBalance({ address: a }),
    deployer.base.client.readContract({ address: net.base.token, abi: erc20, functionName: "balanceOf", args: [a] }),
    deployer.uni.client.readContract({ address: net.uni.token, abi: erc20, functionName: "balanceOf", args: [a] }),
  ]);
  return { bE, uE, bU, uU };
}

/** Rules this wallet opened on either chain in the last `minutes`, with whether each is still waiting. */
async function openRules(owner: Address, minutes = 120) {
  const out: { chain: "base" | "uni"; id: Hex; amount: bigint; rule: readonly unknown[]; open: boolean; listening: boolean }[] = [];
  for (const [chain, c, blockS] of [["uni", deployer.uni, 1], ["base", deployer.base, 0.2]] as const) {
    const head = await c.client.getBlockNumber();
    const logs = await logsSince(c.client, { address: c.leg.spoke, event: spokeAbi[3] }, head - BigInt(Math.round((minutes * 60) / blockS)));
    for (const l of parseEventLogs({ abi: spokeAbi, eventName: "StandingOpened", logs })) {
      const st = l.args.standing;
      if (getAddress(st.owner) !== owner || getAddress(st.condition) !== getAddress(trigger)) continue;
      const [, , remaining, cancelled] = await lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "standing", args: [l.args.standingId] });
      const plan = await lasna.readContract({ address: trigger, abi: planAbi, functionName: "plans", args: [l.args.standingId] });
      out.push({ chain, id: l.args.standingId, amount: st.amount, rule: decodeAbiParameters(RULE, st.conditionData), open: remaining > 0n && !cancelled, listening: plan[5] === 1 && plan[7] });
    }
  }
  return out;
}

if (cmd === "status") {
  const a = who("for");
  const b = await balances(a);
  console.log(`${a}\n  Base:     ${Number(formatEther(b.bE)).toFixed(4)} ETH, ${usdc(b.bU)}\n  Unichain: ${Number(formatEther(b.uE)).toFixed(4)} ETH, ${usdc(b.uU)}`);
  for (const r of await openRules(a)) {
    const kind = getAddress(r.rule[1] as Address) === getAddress(UNISWAP.poolManager) ? `Uniswap, line ${usd(usdFor(r.rule[6] as bigint))}` : `event on ${String(r.rule[1]).slice(0, 10)}…`;
    console.log(`  rule ${r.id.slice(0, 10)}… on ${r.chain}: ${usdc(r.amount)}, ${kind}, ${r.open ? (r.listening ? "listening" : "waiting for Reactive to confirm") : "done"}`);
  }
} else if (cmd === "fund") {
  const a = who("wallet");
  const have = await balances(a);
  const want = { bE: parseEther("0.03"), uE: parseEther("0.01"), bU: parseUnits("60", 6), uU: parseUnits("3600", 6) };
  const send = async (c: typeof deployer.base, to: Address, value: bigint, what: string) => {
    const h = await c.wallet.sendTransaction({ to, value, chain: c.leg.chain, account: c.account });
    await c.client.waitForTransactionReceipt({ hash: h });
    console.log(`sent ${what}: ${h}`);
  };
  if (have.bE < want.bE) await send(deployer.base, a, want.bE - have.bE, `${formatEther(want.bE - have.bE)} ETH on Base (gas, and the Rescue loan's collateral)`);
  if (have.uE < want.uE) await send(deployer.uni, a, want.uE - have.uE, `${formatEther(want.uE - have.uE)} ETH on Unichain (gas)`);
  if (have.bU < want.bU) {
    const h = await deployer.base.wallet.writeContract({ address: net.base.token, abi: erc20, functionName: "transfer", args: [a, want.bU - have.bU], chain: net.base.chain, account: deployer.base.account });
    await deployer.base.client.waitForTransactionReceipt({ hash: h });
    console.log(`sent ${usdc(want.bU - have.bU)} on Base (the designer rule's escrow): ${h}`);
  }
  const deployerUni = await deployer.uni.client.readContract({ address: net.uni.token, abi: erc20, functionName: "balanceOf", args: [deployer.uni.account.address] });
  if (have.uU < want.uU && deployerUni >= want.uU - have.uU + parseUnits("300", 6)) {
    // the deployer holds enough: hand it over, keeping 300 for its own runs
    const h = await deployer.uni.wallet.writeContract({ address: net.uni.token, abi: erc20, functionName: "transfer", args: [a, want.uU - have.uU], chain: net.uni.chain, account: deployer.uni.account });
    await deployer.uni.client.waitForTransactionReceipt({ hash: h });
    console.log(`sent ${usdc(want.uU - have.uU)} on Unichain: ${h}`);
  } else if (have.uU < want.uU) {
    // Unichain's Uniswap v3 pool sells about 28,000 USDC per ETH: buy what is missing, with a margin
    const eth = (Number(formatUnits(want.uU - have.uU, 6)) / 25_000).toFixed(4);
    console.log(`buying ${usdc(want.uU - have.uU)} on Unichain with about ${eth} ETH`);
    const r = spawnSync("npx", ["tsx", "src/fund-pools.ts", "--network", "testnet", "--chain", "uni", "--eth", eth, "--to", a], { stdio: "inherit", cwd: resolve(ROOT, "harness") });
    if (r.status !== 0) throw new Error("buying Unichain USDC failed");
  }
  const b = await balances(a);
  console.log(`now: Base ${Number(formatEther(b.bE)).toFixed(4)} ETH, ${usdc(b.bU)}; Unichain ${Number(formatEther(b.uE)).toFixed(4)} ETH, ${usdc(b.uU)}`);
} else if (cmd === "client-pays") {
  const to = who("to");
  const amount = parseUnits(arg("amount", "100"), 6);
  const fromKey = arg("from", "base") === "uni" ? "uni" : "base";
  const [oLeg, dLeg] = fromKey === "base" ? [net.base, net.uni] : [net.uni, net.base];
  const dClient = fromKey === "base" ? deployer.uni : deployer.base;
  const keyFile = process.env.CLIENT_KEY_FILE ?? resolve(homedir(), "clearline-demo-recordings", "campaign-wallet.key");
  const k = readFileSync(keyFile, "utf8").trim();
  const client = legClients(oLeg, (k.startsWith("0x") ? k : `0x${k}`) as Hex);
  const bal = await client.client.readContract({ address: oLeg.token, abi: erc20, functionName: "balanceOf", args: [client.account.address] });
  if (bal < amount) throw new Error(`the client wallet holds ${usdc(bal)} on ${oLeg.chain.name}, less than ${usdc(amount)}`);
  await client.client.waitForTransactionReceipt({
    hash: await client.wallet.writeContract({ address: oLeg.token, abi: erc20, functionName: "approve", args: [oLeg.spoke, amount], chain: oLeg.chain, account: client.account }),
  });
  const destFrom = await dClient.client.getBlockNumber();
  const openTx = await client.wallet.writeContract({
    address: oLeg.spoke, abi: spokeAbi, functionName: "open",
    args: [BigInt(dLeg.chain.id), to, amount, BigInt(Math.floor(Date.now() / 1000) + 600)], chain: oLeg.chain, account: client.account,
  });
  const receipt = await client.client.waitForTransactionReceipt({ hash: openTx });
  const orderId = parseEventLogs({ abi: spokeAbi, eventName: "OrderOpened", logs: receipt.logs })[0].args.orderId;
  console.log(`the client paid ${usdc(amount)} on ${oLeg.chain.name}: ${openTx}`);
  for (let i = 0; i < 240; i++) {
    const paid = (await logsSince(dClient.client, { address: dLeg.spoke, event: spokeAbi[2], args: { orderId } }, destFrom))[0];
    if (paid) {
      const [a, b] = await Promise.all([client.client.getBlock({ blockNumber: receipt.blockNumber }), dClient.client.getBlock({ blockNumber: paid.blockNumber })]);
      console.log(`paid to ${to} on ${dLeg.chain.name} ${Number(b.timestamp - a.timestamp)} s after the client's block: ${paid.transactionHash}`);
      console.log("their rule hears this payment now; the page shows the next one.");
      process.exit(0);
    }
    await sleep(500);
  }
  throw new Error(`no payout on ${dLeg.chain.name} within 2 minutes`);
} else if (cmd === "dip") {
  const owner = who("for");
  const rules = (await openRules(owner, Number(arg("minutes", "120")))).filter((r) => r.open && getAddress(r.rule[1] as Address) === getAddress(UNISWAP.poolManager) && BigInt(r.rule[3] as bigint) === BigInt(poolId(poolKey())));
  if (!rules.length) throw new Error("no open Uniswap rule from that wallet in the last 2 hours");
  const r = rules[rules.length - 1];
  if (!r.listening) throw new Error(`the rule ${r.id.slice(0, 10)}… is not listening yet: Reactive is still confirming the escrow (about a minute). Run dip again when the page says Listening.`);
  const line = r.rule[6] as bigint;
  const step = parseEther(arg("sell", "0.04"));
  let now = await poolPrice();
  console.log(`their line: ${usd(usdFor(line))}; the pool is at ${usd(usdFor(now))}`);
  for (let i = 0; i < 30 && now >= line; i++) {
    const h = await sellEth(step);
    const receipt = await deployer.base.client.waitForTransactionReceipt({ hash: h });
    const ev = parseEventLogs({ abi: parseAbi(["event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"]), eventName: "Swap", logs: receipt.logs })[0];
    now = ev.args.sqrtPriceX96;
    console.log(`sold ${formatEther(step)} ETH: ${usd(usdFor(now))}${now < line ? " — under the line" : ""} (${h})`);
  }
  if (now >= line) throw new Error("the price did not reach the line in 30 sales: try a larger --sell");
  console.log("crossed: Reactive decides now, and the payment lands on Base as ETH.");
} else {
  console.log("commands: fund --wallet 0x.. | status --for 0x.. | client-pays --to 0x.. [--amount 100] | dip --for 0x.. [--sell 0.04]");
}
