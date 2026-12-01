// Recipe: send USDC from Unichain Sepolia to Base Sepolia, and wait for it to be paid.
//   PRIVATE_KEY=0x... npx tsx src/recipes/send.ts
import { createPublicClient, createWalletClient, http, parseAbi, parseEventLogs, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

const VAULT_UNICHAIN = "0xD35f565A654A5336C03895C698a049a3D97C87f5" as Address;
const VAULT_BASE = "0xAb713FfAEC50735438457ef7877eA38b2241a9A0" as Address;
const USDC_UNICHAIN = "0x31d0220469e10c4E71834a79b1f276d740d3768F" as Address;
const vault = parseAbi([
  "function openAtLeast(uint256 dstChainId, address recipient, uint256 amount, uint64 fillDeadline, uint256 minAmountOut) returns (bytes32)",
  "event OrderOpened(bytes32 indexed orderId, (uint256 originChainId, address originSpoke, uint256 dstChainId, uint256 nonce, address sender, address recipient, uint256 amount, uint256 amountOut, uint64 fillDeadline) order)",
  "event Delivered(bytes32 indexed orderId, address indexed recipient, uint256 amountOut, address filler)",
]);

const account = privateKeyToAccount(process.env.PRIVATE_KEY as Hex);
const uni = createPublicClient({ chain: unichainSepolia, transport: http() });
const base = createPublicClient({ chain: baseSepolia, transport: http() });
const wallet = createWalletClient({ account, chain: unichainSepolia, transport: http() });

const amount = parseUnits("2", 6);
await uni.waitForTransactionReceipt({
  hash: await wallet.writeContract({ address: USDC_UNICHAIN, abi: parseAbi(["function approve(address, uint256) returns (bool)"]), functionName: "approve", args: [VAULT_UNICHAIN, amount] }),
});
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600); // unpaid by then: refunded in full on Unichain
const minOut = (amount * 9_960n) / 10_000n; // accept at most the top fee, 0.40%
const hash = await wallet.writeContract({ address: VAULT_UNICHAIN, abi: vault, functionName: "openAtLeast", args: [84532n, account.address, amount, deadline, minOut] });
const receipt = await uni.waitForTransactionReceipt({ hash });
const orderId = parseEventLogs({ abi: vault, eventName: "OrderOpened", logs: receipt.logs })[0].args.orderId;
console.log(`sent on Unichain: ${hash}`);

const from = await base.getBlockNumber();
for (;;) {
  const head = await base.getBlockNumber();
  const [paid] = await base.getLogs({ address: VAULT_BASE, event: vault[2], args: { orderId }, fromBlock: from, toBlock: head });
  if (paid) {
    console.log(`paid ${Number(paid.args.amountOut) / 1e6} USDC on Base: ${paid.transactionHash}`);
    break;
  }
  await new Promise((r) => setTimeout(r, 500));
}
