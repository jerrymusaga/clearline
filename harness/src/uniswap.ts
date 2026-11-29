/**
 * Our Uniswap v4 pool on Base Sepolia, on Uniswap's own PoolManager: native ETH and USDC, created at
 * Chainlink's ETH/USD and seeded with a little liquidity, so a run can move its price on purpose.
 *
 *   npm run uniswap -- setup            create and seed the pool (once), record it in deployments/
 *   npm run uniswap -- price            the pool's price now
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
const FULL_RANGE = 887220;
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
  const sqrt = await poolPrice();
  const eth = parseEther(arg("eth", "0.02"));
  const liquidity = (eth * sqrt) / 2n ** 96n; // full range: about `eth` of ETH and its worth of USDC
  await base.client.waitForTransactionReceipt({
    hash: await base.wallet.writeContract({ address: base.leg.token, abi: erc20, functionName: "approve", args: [UNISWAP.liquidityRouter, 2n ** 255n], chain: base.leg.chain, account: base.account }),
  });
  const h = await base.wallet.writeContract({
    address: UNISWAP.liquidityRouter, abi: liquidityAbi, functionName: "modifyLiquidity", value: (eth * 11n) / 10n,
    args: [key, { tickLower: -FULL_RANGE, tickUpper: FULL_RANGE, liquidityDelta: liquidity, salt: `0x${"0".repeat(64)}` }, "0x"],
    chain: base.leg.chain, account: base.account,
  });
  await base.client.waitForTransactionReceipt({ hash: h });
  console.log(`liquidity added (${liquidity}): ${h}`);
  writeFileSync(file, JSON.stringify({ ...record(), poolKey: key, poolId: poolId(key), seeded: h }, null, 2) + "\n");
  console.log(`pool ${poolId(key)} at $${(Number(usdFor(await poolPrice())) / 1e8).toFixed(2)}, recorded in ${file}`);
}

if (process.argv[1]?.endsWith("uniswap.ts")) {
  const cmd = process.argv[2];
  if (cmd === "setup") await setup();
  else console.log(`pool ${poolId(poolKey())}: $${(Number(usdFor(await poolPrice())) / 1e8).toFixed(2)}`);
}
