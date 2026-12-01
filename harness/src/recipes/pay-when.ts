// Recipe: pay someone on Base when Chainlink's ETH/USD on Base goes under a line. No contract to write:
// the rule is data for EventTrigger, a condition contract on Reactive Network that anyone can name.
//   PRIVATE_KEY=0x... RECIPIENT=0x... npx tsx src/recipes/pay-when.ts
import { createWalletClient, encodeAbiParameters, http, parseAbi, parseUnits, toEventSelector, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unichainSepolia } from "viem/chains";

const VAULT = "0xD35f565A654A5336C03895C698a049a3D97C87f5" as Address; // Clearline's vault on Unichain Sepolia
const USDC = "0x31d0220469e10c4E71834a79b1f276d740d3768F" as Address; // USDC on Unichain Sepolia
const EVENT_TRIGGER = "0x16C9356ad12eaC7BFEfe74d593bce4D2122f4cA5" as Address; // on Reactive Lasna
const ETH_USD = "0xa24A68DD788e1D7eb4CA517765CFb2b7e217e7a3" as Address; // Chainlink's aggregator on Base Sepolia
const BASE_SEPOLIA = 84532n;
const ANY = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313adn; // any value of topic 1
const SIGNED_LESS_THAN = 4;

// The rule: on Base Sepolia, Chainlink's AnswerUpdated(int256 indexed current, ...); test topic 1 (the
// price, 8 decimals) is under $1,600; pay, and never refund on other updates; from any block.
const rule = encodeAbiParameters(
  [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint8" }, { type: "uint8" }, { type: "uint256" }, { type: "bool" }, { type: "uint48" }],
  [BASE_SEPOLIA, ETH_USD, BigInt(toEventSelector("AnswerUpdated(int256,uint256,uint256)")), ANY, 1, SIGNED_LESS_THAN, 1600n * 10n ** 8n, false, 0],
);

const account = privateKeyToAccount(process.env.PRIVATE_KEY as Hex);
const wallet = createWalletClient({ account, chain: unichainSepolia, transport: http() });
const amount = parseUnits("5", 6);
await wallet.writeContract({ address: USDC, abi: parseAbi(["function approve(address, uint256) returns (bool)"]), functionName: "approve", args: [VAULT, amount] });
const hash = await wallet.writeContract({
  address: VAULT,
  abi: parseAbi(["function openStanding(uint256 dstChainId, address recipient, uint256 amount, address condition, bytes conditionData, bytes payoutData, uint64 lockedUntil) returns (bytes32)"]),
  functionName: "openStanding",
  // pay RECIPIENT on Base; no call on arrival; no lock, so you can cancel any time
  args: [BASE_SEPOLIA, process.env.RECIPIENT as Address, amount, EVENT_TRIGGER, rule, "0x", 0n],
});
console.log(`5 USDC held on Unichain until ETH/USD on Base goes under $1,600: ${hash}`);
