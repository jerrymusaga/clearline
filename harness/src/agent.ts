/**
 * An agent paying someone on another chain with Clearline: two transactions, then it only listens
 * for the outcome. There is no keeper to run and no relayer to poll. The vault on the destination
 * either pays the recipient in seconds, or the origin refunds the full amount after the deadline.
 *
 *   npm run agent -- --to 0xRecipient --amount 5 --from base   (PRIVATE_KEY in ../.env)
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, parseEventLogs, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const root = resolve(import.meta.dirname, "..", "..");
const vaultOf = (chainId: number): Address => JSON.parse(readFileSync(resolve(root, "deployments", `${chainId}.json`), "utf8")).spoke;
const usdcOf = (chainId: number): Address => JSON.parse(readFileSync(resolve(root, "deployments", `${chainId}.json`), "utf8")).token;

const vaultAbi = parseAbi([
  "function quote(uint256 dstChainId, uint256 amount) view returns (uint256 amountOut, uint16 bps)",
  "function openAtLeast(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline, uint256 minAmountOut) returns (bytes32)",
  "event OrderOpened(bytes32 indexed orderId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address sender, address recipient, uint256 amount, uint256 amountOut, uint64 fillDeadline) order)",
  "event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)",
  "event Refunded(bytes32 indexed orderId, address indexed sender, uint256 amount)",
]);
const usdcAbi = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);

const [origin, destination] = arg("from", "base") === "base" ? [baseSepolia, unichainSepolia] : [unichainSepolia, baseSepolia];
const key = (process.env.PRIVATE_KEY ?? readFileSync(resolve(root, ".env"), "utf8").match(/^PRIVATE_KEY=(0x[0-9a-fA-F]{64})/m)?.[1]) as Hex;
const account = privateKeyToAccount(key);
const to = (arg("to") ?? account.address) as Address;
const amount = parseUnits(arg("amount", "1")!, 6);
const src = createPublicClient({ chain: origin, transport: http() });
const dst = createPublicClient({ chain: destination, transport: http() });
const wallet = createWalletClient({ account, chain: origin, transport: http() });
const vault = vaultOf(origin.id);

// 1. What the recipient will get, fixed as the minimum: if the fee moves first, the open reverts.
const [amountOut] = await src.readContract({ address: vault, abi: vaultAbi, functionName: "quote", args: [BigInt(destination.id), amount] });
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600); // unpaid by then: refunded in full

// 2. Approve exactly the amount, then open the transfer.
await src.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: usdcOf(origin.id), abi: usdcAbi, functionName: "approve", args: [vault, amount] }) });
const hash = await wallet.writeContract({ address: vault, abi: vaultAbi, functionName: "openAtLeast", args: [BigInt(destination.id), to, amount, deadline, amountOut] });
const receipt = await src.waitForTransactionReceipt({ hash });
const { orderId } = parseEventLogs({ abi: vaultAbi, logs: receipt.logs, eventName: "OrderOpened" })[0].args;
const opened = await src.getBlock({ blockNumber: receipt.blockNumber });
console.log(`opened ${orderId} on ${origin.name}: ${hash}`);

// 3. Listen for the outcome. Nothing else to do: Reactive Network drives the rest.
const paid = await new Promise<{ tx: Hex; block: bigint }>((done) => {
  const stop = dst.watchContractEvent({
    address: vaultOf(destination.id),
    abi: vaultAbi,
    eventName: "Delivered",
    args: { orderId },
    pollingInterval: 500,
    onLogs: (logs) => {
      stop();
      done({ tx: logs[0].transactionHash!, block: logs[0].blockNumber! });
    },
  });
});
const landed = await dst.getBlock({ blockNumber: paid.block });
console.log(`paid on ${destination.name} ${landed.timestamp - opened.timestamp} s after the deposit's block: ${paid.tx}`);
