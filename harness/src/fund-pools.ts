// Deepen Clearline's pool on one chain with testnet ETH: buy Circle's testnet USDC on Uniswap v3 and add
// it as LP liquidity. Testnet USDC cannot be minted, and the faucet is slow; Uniswap v3's testnet pools
// hold plenty. A separate funder wallet does the buying, so this never shares a nonce with the deployer's
// benchmarks; the deployer only tops up the funder's ETH.
//   npm run fund-pools -- --network testnet --chain base --eth 0.05
//   npm run fund-pools -- --network testnet --chain uni --deposit-only   # deposit what the funder holds
//   npm run fund-pools -- --network testnet --chain base --eth 0.01 --to 0x...   # hand it to a wallet instead
//   FUNDER_KEY_FILE=~/clearline-demo-recordings/pool-funder.key (the default)
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createPublicClient, createWalletClient, formatEther, formatUnits, http, parseAbi, parseEther, parseEventLogs, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";
import { arg, loadNetwork } from "./config.js";

const WETH = "0x4200000000000000000000000000000000000006" as Address;
// Uniswap v3 on each chain: QuoterV2 and SwapRouter02 (both checked against the factory and WETH9), and
// the ETH/USDC fee tier with the most USDC.
const UNISWAP = {
  base: { chain: baseSepolia, quoter: "0xC5290058841028F1614F3A6F0F5816cAd0df5E27", router: "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4", fee: 3000 },
  uni: { chain: unichainSepolia, quoter: "0x6Dd37329A1A225a6Fca658265D460423DCafBF89", router: "0xd1AAE39293221B77B0C71fBD6dCb7Ea29Bb5B166", fee: 10000 },
} as const;

const which = arg("chain", "base") as keyof typeof UNISWAP;
const u = UNISWAP[which];
if (!u) throw new Error("--chain base or --chain uni");
const eth = parseEther(arg("eth", "0.01"));
const GAS = parseEther("0.002"); // left with the funder for its three transactions

const net = loadNetwork();
const leg = which === "base" ? net.base : net.uni;
const keyFile = process.env.FUNDER_KEY_FILE ?? `${homedir()}/clearline-demo-recordings/pool-funder.key`;
const funder = privateKeyToAccount(readFileSync(keyFile, "utf8").trim() as Hex);
const deployer = privateKeyToAccount(net.keys[0]);
const transport = http(leg.rpc);
const client = createPublicClient({ chain: u.chain, transport });
const asFunder = createWalletClient({ account: funder, chain: u.chain, transport });
const asDeployer = createWalletClient({ account: deployer, chain: u.chain, transport });

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function approve(address, uint256) returns (bool)", "function transfer(address, uint256) returns (bool)"]);
const quoter = parseAbi(["function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160, uint32, uint256)"]);
const router = parseAbi(["function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) payable returns (uint256)"]);
const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const spoke = parseAbi(["function depositLiquidity(uint256 amount) returns (uint256)", "function liquidity() view returns (uint256)"]);
const usdc = (a: Address) => client.readContract({ address: leg.token, abi: erc20, functionName: "balanceOf", args: [a] });
const wait = async (hash: Hex) => {
  const r = await client.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`reverted: ${hash}`);
  return r;
};

const spokeLiquidity = () => client.readContract({ address: leg.spoke, abi: spoke, functionName: "liquidity" });
// Public RPCs are load-balanced and can answer from a node a block or two behind: amounts come from
// receipts, never from a balance read made right after a transaction.
const transferredTo = (r: Awaited<ReturnType<typeof wait>>, to: Address) =>
  parseEventLogs({ abi: transferAbi, eventName: "Transfer", logs: r.logs })
    .filter((l) => l.address.toLowerCase() === leg.token.toLowerCase() && l.args.to.toLowerCase() === to.toLowerCase())
    .reduce((x, l) => x + l.args.value, 0n);

let amount: bigint;
if (process.argv.includes("--deposit-only")) {
  // Deposit what the funder already holds (say, a swap whose deposit did not go through).
  amount = await usdc(funder.address);
  console.log(`${which}: depositing the funder's ${formatUnits(amount, 6)} USDC`);
} else {
  console.log(`${which}: funder ${funder.address}, buying with ${formatEther(eth)} ETH`);
  const have = await client.getBalance({ address: funder.address });
  if (have < eth + GAS) {
    const top = eth + GAS - have;
    await wait(await asDeployer.sendTransaction({ to: funder.address, value: top }));
    console.log(`deployer sent the funder ${formatEther(top)} ETH`);
  }
  const { result: [quoted] } = await client.simulateContract({
    address: u.quoter as Address, abi: quoter, functionName: "quoteExactInputSingle",
    args: [{ tokenIn: WETH, tokenOut: leg.token, amountIn: eth, fee: u.fee, sqrtPriceLimitX96: 0n }],
  });
  const swap = await asFunder.writeContract({
    address: u.router as Address, abi: router, functionName: "exactInputSingle", value: eth,
    args: [{ tokenIn: WETH, tokenOut: leg.token, fee: u.fee, recipient: funder.address, amountIn: eth, amountOutMinimum: (quoted * 98n) / 100n, sqrtPriceLimitX96: 0n }],
  });
  amount = transferredTo(await wait(swap), funder.address);
  console.log(`bought ${formatUnits(amount, 6)} USDC (quoted ${formatUnits(quoted, 6)}): ${swap}`);
}
if (amount === 0n) throw new Error("nothing to deposit");

// --to <address>: hand the USDC to a wallet (say, the deployer, for its benchmarks) instead of the pool.
const to = arg("to", "") as Address | "";
if (to) {
  const sent = await asFunder.writeContract({ address: leg.token, abi: erc20, functionName: "transfer", args: [to, amount] });
  await wait(sent);
  console.log(`sent ${formatUnits(amount, 6)} USDC to ${to}: ${sent}`);
  process.exit(0);
}

await wait(await asFunder.writeContract({ address: leg.token, abi: erc20, functionName: "approve", args: [leg.spoke, amount] }));
const poolBefore = await spokeLiquidity();
const dep = await asFunder.writeContract({ address: leg.spoke, abi: spoke, functionName: "depositLiquidity", args: [amount] });
const deposited = await wait(dep);
console.log(`deposited ${formatUnits(amount, 6)} USDC as LP in block ${deposited.blockNumber} (pool held ${formatUnits(poolBefore, 6)} before): ${dep}`);
