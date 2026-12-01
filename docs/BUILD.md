# Build on Clearline

Clearline is a payment rail: anything that happens on a chain Reactive Network watches can move USDC
from one chain to another, about a second later. You can use it in four ways, from no code to your own
reactive contract. Every recipe below is a file in this repository that CI checks: the TypeScript ones
are type-checked with the harness, the Solidity one has its own tests.

Addresses are the testnet deployment (also in [README: Deployed contracts](../README.md#deployed-contracts)).

## 1. Pay when something happens, with no contract

Hold USDC on one chain, paid to anyone on the other when an event's value passes a test. The rule is
data for [`EventTrigger`](EVENT-TRIGGER.md): which chain, which contract, which event, which field, which
test. This one pays on Base when Chainlink's ETH/USD there goes under $1,600.

File: [`harness/src/recipes/pay-when.ts`](../harness/src/recipes/pay-when.ts)

```ts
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
```

The same rule shape pays on a market result, a Uniswap v4 trade (the pool's price is data word 2 of its
`Swap` event), an event on Ethereum Sepolia, or another Clearline payment
([EVENT-TRIGGER.md](EVENT-TRIGGER.md#examples)).

## 2. Send USDC across chains

One transaction on the origin; the other chain pays from its pool. If it is not paid by the deadline,
it is refunded in full on the origin.

File: [`harness/src/recipes/send.ts`](../harness/src/recipes/send.ts)

```ts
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
```

## 3. Do something when the money arrives

Name a contract as the recipient and give the standing order payout data: the vault pays the contract
and then calls `onClearlinePayout` with that data, in the same transaction, with up to 300,000 gas. If
the call reverts, the payment still stands: the USDC stays with your contract, and the vault's
`PayoutCalled` event records whether the call succeeded. This one splits a payment between two addresses.

File: [`test/recipes/SplitOnArrival.t.sol`](../test/recipes/SplitOnArrival.t.sol) (with its tests)

```solidity
/// Recipe (docs/BUILD.md): do something when a Clearline payment arrives. The vault pays this contract,
/// then calls it with the standing order's payout data, in the same transaction. Here: split the
/// payment between two addresses. Payout data: abi.encode(address a, address b, uint16 bpsToA).
contract SplitOnArrival is IClearlineRecipient {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    address public immutable vault; // Clearline's vault on this chain: the only caller

    constructor(IERC20 usdc_, address vault_) {
        usdc = usdc_;
        vault = vault_;
    }

    function onClearlinePayout(bytes32, uint256 amount, bytes calldata data) external {
        require(msg.sender == vault, "only Clearline's vault");
        (address a, address b, uint16 bpsToA) = abi.decode(data, (address, address, uint16));
        uint256 toA = (amount * bpsToA) / 10_000;
        usdc.safeTransfer(a, toA);
        usdc.safeTransfer(b, amount - toA);
    }
}
```

Two complete ones run on testnet: [`RescueReceiver`](../src/rescue/RescueReceiver.sol) repays a Morpho
Blue loan, and [`SwapOnArrival`](../src/receivers/SwapOnArrival.sol) swaps on Uniswap v4 and sends the
output, falling back to USDC if the swap would miss its minimum.

## 4. Decide with your own reactive contract

When a rule is not enough, write a condition: a reactive contract on Lasna that implements
[`IClearlineCondition`](../src/interfaces/IClearlineCondition.sol) and calls the hub from inside its own
`react()`. The payout request leaves in that same Lasna transaction.

```solidity
interface IClearlineCondition {
    function onArmed(bytes32 standingId, OrderLib.Standing calldata standing) external; // check the order
    function onConfirmed(bytes32 standingId) external; // the escrow is final: you may release
    function onReleaseClosed(bytes32 standingId, bytes32 orderId, bool paid, uint256 remaining) external;
    function onDisarmed(bytes32 standingId) external; // cancelled or refunded: stop
}

// inside your react(LogRecord calldata log), when your condition holds:
IClearlineHub(hub).release(standingId, amount); // pays `amount` on the other chain, now
// or, to end the order and refund what is left to its owner:
IClearlineHub(hub).refundRest(standingId);
```

A complete one is [`ScheduledPayout`](../src/examples/ScheduledPayout.sol) (126 lines, with
[tests](../test/ScheduledPayout.t.sol)): it pays a standing order out in parts on a schedule.
[CONDITIONS.md](CONDITIONS.md) covers the rules Reactive and the hub enforce on you: the 900k gas cap,
bounded loops, crons only while needed, and events seen before they are final.
