/**
 * Our Uniswap v4 pool on Base Sepolia, on Uniswap's own PoolManager: native ETH and USDC, created at
 * Chainlink's ETH/USD and seeded with a little liquidity, so a run can move its price on purpose.
 *
 *   npm run uniswap -- setup --eth 0.1 --band 5   create the pool (once) and add liquidity: about 0.1 ETH
 *                                                   and its worth in USDC, within 5% either side of the price
 *   npm run uniswap -- price            the pool's price now
 *   npm run uniswap -- dip --under 1612.40   sell ETH into the pool in small steps until its price is
 *                                            under that line (a demo's "ETH dips"; the pool is ours)
 *   npm run uniswap -- recentre --to 1600 [--usdc 150]   buy ETH with USDC until the price is back at
 *                                            that level: after many dips the price leaves the band
 *
 * The addresses are Uniswap's v4 deployments on Base Sepolia (developers.uniswap.org, v4 deployments).
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { encodeAbiParameters, keccak256, parseAbi, parseEther, type Address, type Hex } from "viem";
import { legClients } from "./clients.js";
import { arg, loadNetwork, ROOT } from "./config.js";

export const UNISWAP = {
  poolManager: "0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408" as Address,
  stateView: "0x571291b572ed32ce6751a2cb2486ebee8defb9b4" as Address,
  swapRouter: "0x8b5bcc363dde2614281ad875bad385e0a785d3b9" as Address, // PoolSwapTest
  liquidityRouter: "0x37429cd17cb1454c34e7f50b09725202fd533039" as Address, // PoolModifyLiquidityTest
};
/** An unusual fee, so the pool is ours alone: 0.3333%. */
const FEE = 3333;
const TICK_SPACING = 60;
const MIN_LIMIT = 4295128739n + 1n;

export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
const KEY_TUPLE = "(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)";
export const KEY_ABI = [{ type: "tuple", components: [
  { name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" },
] }] as const;
export const SWAP_TOPIC = BigInt(keccak256(new TextEncoder().encode("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)")));
/** In EventTrigger's numbering (4 + data word): sqrtPriceX96 is the Swap event's data word 2. */
export const PRICE_FIELD = 6;

const managerAbi = parseAbi([`function initialize(${KEY_TUPLE} key, uint160 sqrtPriceX96) returns (int24)`]);
const stateAbi = parseAbi(["function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)"]);
/** sqrtPriceX96 at a tick, as a float: close enough to size a position (the router settles exact amounts). */
const sqrtAt = (tick: number) => Math.pow(1.0001, tick / 2) * 2 ** 96;
const liquidityAbi = parseAbi([
  `function modifyLiquidity(${KEY_TUPLE} key, (int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt) params, bytes hookData) payable returns (int256)`,
]);
const swapAbi = parseAbi([
  `function swap(${KEY_TUPLE} key, (bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96) params, (bool takeClaims, bool settleUsingBurn) testSettings, bytes hookData) payable returns (int256)`,
]);
const erc20 = parseAbi(["function approve(address, uint256) returns (bool)"]);
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]);

const net = loadNetwork("testnet");
const base = legClients(net.base, net.keys[0]);
const file = resolve(ROOT, "deployments", "uniswap-84532.json");
const record = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});

export function poolKey(): PoolKey {
  // native ETH sorts before every token, so it is currency0
  return { currency0: "0x0000000000000000000000000000000000000000", currency1: base.leg.token, fee: FEE, tickSpacing: TICK_SPACING, hooks: "0x0000000000000000000000000000000000000000" };
}
export const poolId = (key: PoolKey) => keccak256(encodeAbiParameters(KEY_ABI, [key]));

const isqrt = (n: bigint) => {
  if (n < 2n) return n;
  let x = n, y = (x + 1n) / 2n;
  while (y < x) [x, y] = [y, (y + n / y) / 2n];
  return x;
};
/** sqrtPriceX96 for a USD price of ETH (8 decimals, as Chainlink reports it): USDC (6 dp) per ETH (18 dp). */
export const sqrtPriceFor = (usd8: bigint) => isqrt((usd8 * 10n ** 6n * 2n ** 192n) / (10n ** 8n * 10n ** 18n));
/** The USD price of ETH (8 decimals) a sqrtPriceX96 means. */
export const usdFor = (sqrtPriceX96: bigint) => (sqrtPriceX96 * sqrtPriceX96 * 10n ** 8n * 10n ** 18n) / (2n ** 192n * 10n ** 6n);

export async function poolPrice(): Promise<bigint> {
  const [sqrt] = await base.client.readContract({ address: UNISWAP.stateView, abi: stateAbi, functionName: "getSlot0", args: [poolId(poolKey())] });
  return sqrt;
}

/** Sell `eth` into the pool (ETH for USDC), which lowers its price; returns the swap transaction. */
export async function sellEth(eth: bigint): Promise<Hex> {
  const hash = await base.wallet.writeContract({
    address: UNISWAP.swapRouter, abi: swapAbi, functionName: "swap", value: eth,
    args: [poolKey(), { zeroForOne: true, amountSpecified: -eth, sqrtPriceLimitX96: MIN_LIMIT }, { takeClaims: false, settleUsingBurn: false }, "0x"],
    chain: base.leg.chain, account: base.account,
  });
  const receipt = await base.client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("the swap reverted");
  return hash;
}

/** Buy ETH with USDC until the pool's price is back at `toUsd`: one swap with a price limit, so it stops
 *  at the target and takes only the USDC it needs. After many dips the price leaves the liquidity band. */
export async function recentre(toUsd: number, usdcMax: bigint): Promise<Hex> {
  const target = sqrtPriceFor(BigInt(Math.round(toUsd * 1e8)));
  await base.client.waitForTransactionReceipt({
    hash: await base.wallet.writeContract({ address: base.leg.token, abi: erc20, functionName: "approve", args: [UNISWAP.swapRouter, usdcMax], chain: base.leg.chain, account: base.account }),
  });
  const h = await base.wallet.writeContract({
    address: UNISWAP.swapRouter, abi: swapAbi, functionName: "swap",
    args: [poolKey(), { zeroForOne: false, amountSpecified: -usdcMax, sqrtPriceLimitX96: target }, { takeClaims: false, settleUsingBurn: false }, "0x"],
    chain: base.leg.chain, account: base.account,
  });
  const r = await base.client.waitForTransactionReceipt({ hash: h });
  if (r.status !== "success") throw new Error(`the swap reverted: ${h}`);
  const [now] = await base.client.readContract({ address: UNISWAP.stateView, abi: stateAbi, functionName: "getSlot0", args: [poolId(poolKey())], blockNumber: r.blockNumber });
  console.log(`re-centred the pool: bought ETH with up to ${Number(usdcMax) / 1e6} USDC, $${(Number(usdFor(now)) / 1e8).toFixed(2)} now (${h})`);
  return h;
}

/** The USD price (8 decimals) at the bottom and middle of our liquidity band, from the recorded range. */
export function band(): { low: bigint; mid: bigint } {
  const { tickLower, tickUpper } = record().range as { tickLower: number; tickUpper: number };
  const at = (tick: number) => BigInt(Math.round(Math.pow(1.0001, tick) * 1e12 * 1e8));
  return { low: at(tickLower), mid: at(Math.round((tickLower + tickUpper) / 2)) };
}

async function setup() {
  const key = poolKey();
  if ((await poolPrice()) === 0n) {
    const feed = JSON.parse(readFileSync(resolve(ROOT, "deployments", "rescue-84532.json"), "utf8")).feed as Address;
    const [, answer] = await base.client.readContract({ address: feed, abi: feedAbi, functionName: "latestRoundData" });
    const sqrt = sqrtPriceFor(answer);
    const h = await base.wallet.writeContract({ address: UNISWAP.poolManager, abi: managerAbi, functionName: "initialize", args: [key, sqrt], chain: base.leg.chain, account: base.account });
    await base.client.waitForTransactionReceipt({ hash: h });
    console.log(`pool created at Chainlink's $${(Number(answer) / 1e8).toFixed(2)}: ${h}`);
  }
  const [sqrt, tick] = await base.client.readContract({ address: UNISWAP.stateView, abi: stateAbi, functionName: "getSlot0", args: [poolId(key)] });
  const eth = parseEther(arg("eth", "0.1"));
  // Concentrated, as real LPs do: `band`% either side of the price, on the pool's tick spacing. A
  // position this narrow is about 40 times deeper than the same money spread over every price.
  const band = Math.round(Math.log(1 + Number(arg("band", "5")) / 100) / Math.log(1.0001));
  const tickLower = Math.floor((tick - band) / TICK_SPACING) * TICK_SPACING;
  const tickUpper = Math.ceil((tick + band) / TICK_SPACING) * TICK_SPACING;
  const p = Number(sqrt), pb = sqrtAt(tickUpper);
  // amount0 = L * (pb - p) * 2^96 / (p * pb): solve for L with `eth` as amount0
  const liquidity = BigInt(Math.floor((Number(eth) * p * pb) / ((pb - p) * 2 ** 96)));
  await base.client.waitForTransactionReceipt({
    hash: await base.wallet.writeContract({ address: base.leg.token, abi: erc20, functionName: "approve", args: [UNISWAP.liquidityRouter, 2n ** 255n], chain: base.leg.chain, account: base.account }),
  });
  const h = await base.wallet.writeContract({
    address: UNISWAP.liquidityRouter, abi: liquidityAbi, functionName: "modifyLiquidity", value: (eth * 11n) / 10n,
    args: [key, { tickLower, tickUpper, liquidityDelta: liquidity, salt: `0x${"0".repeat(64)}` }, "0x"],
    chain: base.leg.chain, account: base.account,
  });
  await base.client.waitForTransactionReceipt({ hash: h });
  console.log(`liquidity added between ticks ${tickLower} and ${tickUpper} (${liquidity}): ${h}`);
  writeFileSync(file, JSON.stringify({ ...record(), poolKey: key, poolId: poolId(key), range: { tickLower, tickUpper }, seeded: h }, null, 2) + "\n");
  console.log(`pool ${poolId(key)} at $${(Number(usdFor(await poolPrice())) / 1e8).toFixed(2)}, recorded in ${file}`);
}

if (process.argv[1]?.endsWith("uniswap.ts")) {
  const cmd = process.argv[2];
  if (cmd === "setup") await setup();
  else if (cmd === "dip") {
    const under = sqrtPriceFor(BigInt(Math.round(Number(arg("under", "0")) * 1e8)));
    if (under === 0n) throw new Error("give the line: --under 1612.40");
    const step = parseEther(arg("sell", "0.004"));
    let last = await poolPrice();
    for (let i = 0; i < 25 && last >= under; i++) {
      const h = await sellEth(step);
      const now = await poolPrice();
      console.log(`sold ${arg("sell", "0.004")} ETH: $${(Number(usdFor(now)) / 1e8).toFixed(2)} now (${h})`);
      // the price rising after our sale means someone bought: a payment swapping on arrival, so the line was crossed
      if (now > last) {
        console.log("the price rose after a sale: a payment swapped on arrival, so the line was crossed");
        process.exit(0);
      }
      last = now;
    }
    // a lagging RPC can return the price from before the last swap: read again before concluding
    let crossed = false;
    for (let i = 0; i < 5 && !crossed; i++) {
      crossed = (await poolPrice()) < under;
      if (!crossed) await new Promise((r) => setTimeout(r, 2000));
    }
    if (!crossed) throw new Error("the price did not reach the line");
  }
  else if (cmd === "recentre") {
    const to = Number(arg("to", "0"));
    if (!to) throw new Error("give the price: --to 1600");
    await recentre(to, BigInt(Math.round(Number(arg("usdc", "150")) * 1e6)));
  }
  else console.log(`pool ${poolId(poolKey())}: $${(Number(usdFor(await poolPrice())) / 1e8).toFixed(2)}`);
}
