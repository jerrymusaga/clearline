// A polling keeper: the off-chain way to do what Clearline does, timed the way Clearline is timed.
//
// A user sends USDC to the keeper's address on one chain. The keeper, a loop that sees nothing but that
// chain's logs, polls for Transfer events to itself and pays the same amount to the sender on the other
// chain from its own wallet. Each run is timed from the deposit's block to the payout's block, by block
// timestamps, exactly like `npm run latency`; the same public RPCs serve both.
//
//   npm run keeper -- --direction uni-base --count 60 --poll 1000 --amount 0.5-5
//   npm run keeper -- --direction base-uni --count 30 --poll 250
//
// The keeper never learns the sender's transaction from the sender: it finds each deposit in the logs.
// USER_KEY_FILE sends (default ~/clearline-demo-recordings/campaign-wallet.key), KEEPER_KEY_FILE pays
// (default ~/clearline-demo-recordings/pool-funder.key). Writes results/keeper-testnet-<stamp>.csv.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseAbi, parseAbiItem, type Address, type Hex } from "viem";
import { amountPicker, arg, loadNetwork, sleep } from "./config.js";
import { legClients, type LegClients } from "./clients.js";

const net = loadNetwork("testnet");
const keyFrom = (env: string, file: string): Hex => {
  const path = process.env[env] ?? resolve(homedir(), "clearline-demo-recordings", file);
  const k = readFileSync(path, "utf8").trim();
  return (k.startsWith("0x") ? k : `0x${k}`) as Hex;
};
const userKey = keyFrom("USER_KEY_FILE", "campaign-wallet.key");
const keeperKey = keyFrom("KEEPER_KEY_FILE", "pool-funder.key");
const direction = arg("direction", "uni-base");
const count = Number(arg("count", "20"));
const pollMs = Number(arg("poll", "1000"));
const gapMs = Number(arg("gap", "3000"));
const amounts = amountPicker(arg("amount", "0.5-5"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const out = resolve(import.meta.dirname, "..", "results", arg("out", `keeper-testnet-${stamp}.csv`));

const erc20 = parseAbi(["function transfer(address, uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

const [fromLeg, toLeg] = direction === "base-uni" ? [net.base, net.uni] : [net.uni, net.base];
const user = { from: legClients(fromLeg, userKey), to: legClients(toLeg, userKey) };
const keeper = { from: legClients(fromLeg, keeperKey), to: legClients(toLeg, keeperKey) };
const KEEPER = keeper.to.account.address;

type Paid = { detectedAt: number; payTx: Hex };
const paid = new Map<Hex, Paid>(); // deposit tx -> the keeper's payout

/** The keeper: poll the origin chain for deposits to itself, and pay each one on the destination. */
async function keeperLoop(stop: { done: boolean }) {
  let last = await keeper.from.client.getBlockNumber();
  while (!stop.done) {
    const started = Date.now();
    try {
      const tip = await keeper.from.client.getBlockNumber();
      if (tip > last) {
        const logs = await keeper.from.client.getLogs({ address: fromLeg.token, event: transferEvent, args: { to: KEEPER }, fromBlock: last + 1n, toBlock: tip });
        for (const log of logs) {
          if (paid.has(log.transactionHash!)) continue;
          const detectedAt = Date.now();
          const payTx = await keeper.to.wallet.writeContract({
            address: toLeg.token, abi: erc20, functionName: "transfer", args: [log.args.from!, log.args.value!],
            chain: toLeg.chain, account: keeper.to.account,
          });
          paid.set(log.transactionHash!, { detectedAt, payTx });
        }
        last = tip;
      }
    } catch {
      // a public RPC dropped a request: poll again
    }
    await sleep(Math.max(0, pollMs - (Date.now() - started)));
  }
}

const COLUMNS = ["i", "direction", "pollMs", "amount", "depositTx", "depositBlock", "depositTs", "payTx", "payBlock", "payTs", "chainLoopS", "seenAfterReceiptMs"];

async function main() {
  mkdirSync(resolve(out, ".."), { recursive: true });
  if (!existsSync(out)) writeFileSync(out, COLUMNS.join(",") + "\n");
  const stop = { done: false };
  const loop = keeperLoop(stop);
  const dir = direction === "base-uni" ? "base->uni" : "uni->base";
  console.log(`keeper ${KEEPER} polling ${fromLeg.chain.name} every ${pollMs} ms, paying on ${toLeg.chain.name}; ${count} runs`);
  const loops: number[] = [];
  for (let i = 0; i < count; i++) {
    const amount = amounts.next();
    const depositTx = await user.from.wallet.writeContract({ address: fromLeg.token, abi: erc20, functionName: "transfer", args: [KEEPER, amount], chain: fromLeg.chain, account: user.from.account });
    const deposit = await user.from.client.waitForTransactionReceipt({ hash: depositTx });
    const receiptAt = Date.now();
    const until = Date.now() + 120_000;
    while (!paid.has(depositTx) && Date.now() < until) await sleep(50);
    const p = paid.get(depositTx);
    if (!p) { console.log(`#${i} ${dir} the keeper never saw ${depositTx}`); continue; }
    const pay = await user.to.client.waitForTransactionReceipt({ hash: p.payTx });
    const [a, b] = await Promise.all([
      user.from.client.getBlock({ blockNumber: deposit.blockNumber }),
      user.to.client.getBlock({ blockNumber: pay.blockNumber }),
    ]);
    const loop = Number(b.timestamp - a.timestamp);
    loops.push(loop);
    appendFileSync(out, [i, dir, pollMs, Number(amount) / 1e6, depositTx, deposit.blockNumber, a.timestamp, p.payTx, pay.blockNumber, b.timestamp, loop, p.detectedAt - receiptAt].join(",") + "\n");
    console.log(`#${i} ${dir} ${Number(amount) / 1e6} USDC | chain ${loop}s | keeper saw it ${p.detectedAt - receiptAt} ms after the deposit's receipt`);
    await sleep(gapMs);
  }
  stop.done = true;
  await loop;
  const s = [...loops].sort((x, y) => x - y);
  if (s.length) console.log(`${s.length} runs: median ${s[Math.floor((s.length - 1) / 2)]}${s.length % 2 ? "" : `-${s[s.length / 2]}`} s, ${s[0]} to ${s[s.length - 1]} s; rows in ${out}`);
}

await main();
