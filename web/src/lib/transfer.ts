import {
  BaseError,
  ContractFunctionRevertedError,
  getAbiItem,
  parseEventLogs,
  parseSignature,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { erc20Abi, hubAbi, spokeAbi, STAGES, systemAbi, type Stage } from "./abi";
import { clients, lasnaClient, LOG_RANGE } from "./clients";
import { HUB, LEGS, SYSTEM, other, type LegKey } from "./config";
import { formatUsdc } from "./format";
import type { DirectionState } from "./route";

// Sending a transfer and following it across the three chains. Nothing here touches React or the
// browser's wallet API directly: it takes viem clients, so the same code runs in a test script.

export type Order = {
  originChainId: bigint;
  originSpoke: Address;
  dstChainId: bigint;
  nonce: bigint;
  sender: Address;
  recipient: Address;
  amount: bigint;
  amountOut: bigint;
  fillDeadline: bigint;
};

export type Transfer = {
  orderId: Hex;
  order: Order;
  from: LegKey;
  to: LegKey;
  /** The transaction that escrowed the funds on the origin, and its block. */
  openTx: Hex;
  openBlock: bigint;
  openTs: number;
  /** Blocks from which to look for what follows, on the destination and on Lasna. */
  destFrom: bigint;
  lasnaFrom: bigint;
  /** Wall clock (ms) when this browser saw the origin receipt. */
  seenAt: number;
  /** The hub's stage for this order. "None" means the hub has not seen it. */
  stage: Stage;
  /** The hub's first reaction to the order. */
  hubTx?: Hex;
  /** Held for finality until this unix time (the order was over the instant budget). */
  heldUntil?: number;
  queuedTx?: Hex;
  paid?: { tx: Hex; ts: number; seconds: number; seenAfterMs: number; bySolver: boolean };
  expiredTx?: Hex;
  settledTx?: Hex;
  refunded?: { tx: Hex; ts: number };
  /** The hub is not reacting and has not seen this order. Anyone can announce it again once the hub is funded. */
  missed?: boolean;
  /** When the order was last announced on the origin (unix seconds). */
  announcedAt?: number;
  /** Nothing more will happen to this transfer. */
  done: boolean;
};

// ------------------------------------------------------------------------------- quoting

export type Quote = {
  amountOut: bigint;
  fee: bigint;
  feeBps: number;
  /** instant: paid in the next blocks. held: waits `finalityDelay` first. */
  mode: "instant" | "held";
  /** The destination cannot cover this payout now: it will wait in a queue for liquidity. */
  queues: boolean;
  /** Why the transfer cannot be sent at all, if it cannot. */
  blocked?: string;
};

/** The same arithmetic the spoke does on-chain, from the route's current state. */
export function quote(route: DirectionState, amount: bigint): Quote {
  const fee = (amount * BigInt(route.feeBps)) / 10_000n;
  const amountOut = amount - fee;
  const mode = route.halted || amountOut > route.instantBudget ? "held" : "instant";
  let blocked: string | undefined;
  if (route.paused) blocked = `Transfers from ${LEGS[route.from].name} are paused by the operator.`;
  else if (amount < route.minAmount) blocked = `The smallest transfer is ${formatUsdc(route.minAmount)} USDC.`;
  return { amountOut, fee, feeBps: route.feeBps, mode, queues: amountOut > route.freeLiquidity, blocked };
}

// ------------------------------------------------------------------------------- sending

export type SendPhase = "checking" | "signing" | "confirming" | "waiting";

export class SendError extends Error {
  constructor(
    message: string,
    /** What the person can do about it. */
    readonly recovery?: { label: string; href: string },
  ) {
    super(message);
  }
}

const PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

/**
 * Escrow `amount` on `from` for delivery on the other chain: one signature (an EIP-2612 permit, in
 * place of an approval transaction) and one transaction. Resolves once the transaction is in a block.
 */
export async function sendTransfer(
  wallet: WalletClient,
  input: { from: LegKey; amount: bigint; minAmountOut: bigint; recipient?: Address },
  onPhase: (phase: SendPhase) => void = () => {},
): Promise<Transfer> {
  const account = wallet.account;
  if (!account) throw new SendError("Connect a wallet first.");
  const from = input.from;
  const to = other(from);
  const leg = LEGS[from];
  const origin = clients[from];
  const recipient = input.recipient ?? account.address;

  onPhase("checking");
  const [balance, gas, nonce, name, version, destFrom, lasnaFrom] = await Promise.all([
    origin.readContract({ address: leg.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account.address] }),
    origin.getBalance({ address: account.address }),
    origin.readContract({ address: leg.usdc, abi: erc20Abi, functionName: "nonces", args: [account.address] }),
    origin.readContract({ address: leg.usdc, abi: erc20Abi, functionName: "name" }),
    origin.readContract({ address: leg.usdc, abi: erc20Abi, functionName: "version" }).catch(() => "1"),
    clients[to].getBlockNumber(),
    lasnaClient.getBlockNumber(),
  ]);
  if (balance < input.amount) {
    throw new SendError(
      `This wallet holds ${formatUsdc(balance)} USDC on ${leg.name}, less than the ${formatUsdc(input.amount)} you are sending.`,
      { label: "Get test USDC from Circle's faucet", href: "https://faucet.circle.com" },
    );
  }
  if (gas === 0n) {
    throw new SendError(`This wallet has no ETH on ${leg.name} to pay for gas.`, { label: `Get test ETH for ${leg.name}`, href: leg.gasFaucet });
  }

  const now = BigInt(Math.floor(Date.now() / 1000));
  const permitDeadline = now + 20n * 60n;
  const fillDeadline = now + 10n * 60n; // unpaid by then, the order is refunded in full on the origin

  let hash: Hex;
  try {
    onPhase("signing");
    const signature = await wallet.signTypedData({
      account,
      domain: { name, version, chainId: leg.chain.id, verifyingContract: leg.usdc },
      types: PERMIT_TYPES,
      primaryType: "Permit",
      message: { owner: account.address, spender: leg.spoke, value: input.amount, nonce, deadline: permitDeadline },
    });
    const { r, s, yParity } = parseSignature(signature);

    onPhase("confirming");
    const request = {
      address: leg.spoke,
      abi: spokeAbi,
      functionName: "openWithPermit",
      args: [BigInt(LEGS[to].chain.id), recipient, input.amount, fillDeadline, input.minAmountOut, { deadline: permitDeadline, v: yParity + 27, r, s }],
      account,
      chain: leg.chain,
    } as const;
    await origin.simulateContract(request); // surfaces a revert with its reason before the wallet is asked
    hash = await wallet.writeContract(request);
  } catch (error) {
    throw explain(error, from);
  }

  onPhase("waiting");
  const receipt = await origin.waitForTransactionReceipt({ hash, pollingInterval: 300 });
  if (receipt.status !== "success") throw new SendError("The transaction was included but reverted. Nothing was escrowed.");
  const seenAt = Date.now();
  const opened = parseEventLogs({ abi: spokeAbi, logs: receipt.logs, eventName: "OrderOpened" })[0];
  if (!opened) throw new SendError("The transaction succeeded but opened no order.");
  const block = await blockOf(origin, receipt.blockNumber);

  return {
    orderId: opened.args.orderId,
    order: opened.args.order as Order,
    from,
    to,
    openTx: hash,
    openBlock: receipt.blockNumber,
    openTs: Number(block.timestamp),
    destFrom,
    lasnaFrom,
    seenAt,
    stage: "None",
    done: false,
  };
}

/** Emit the order's event again on its origin, for a hub that missed it. Anyone may do this once a minute. */
export async function announceTransfer(wallet: WalletClient, transfer: Transfer): Promise<Hex> {
  const leg = LEGS[transfer.from];
  try {
    const request = { address: leg.spoke, abi: spokeAbi, functionName: "announce", args: [transfer.order], account: wallet.account!, chain: leg.chain } as const;
    await clients[transfer.from].simulateContract(request);
    const hash = await wallet.writeContract(request);
    await clients[transfer.from].waitForTransactionReceipt({ hash, pollingInterval: 300 });
    return hash;
  } catch (error) {
    throw explain(error, transfer.from);
  }
}

/** Turn a wallet or contract error into a sentence that names the problem and what to do. */
export function explain(error: unknown, from: LegKey): SendError {
  if (error instanceof SendError) return error;
  const leg = LEGS[from];
  const text = error instanceof BaseError ? error.shortMessage : String((error as Error)?.message ?? error);
  if ((error as { code?: number })?.code === 4001 || /user rejected|user denied|rejected the request/i.test(text)) {
    return new SendError("You closed the wallet request. Nothing was sent.");
  }
  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    switch (revert?.data?.errorName) {
      case "BelowMinimum":
        return new SendError("The fee changed just before your transfer. Check the new amount and send again.");
      case "AmountTooSmall":
        return new SendError(`That is below the smallest transfer, ${formatUsdc((revert.data.args?.[1] as bigint) ?? 0n)} USDC.`);
      case "Paused":
        return new SendError(`Transfers from ${leg.name} are paused by the operator.`);
      case "AnnouncedRecently":
        return new SendError("This transfer was announced less than a minute ago. Try again shortly.");
      case "InvalidResolution":
        return new SendError("This transfer is already settled or refunded; there is nothing to announce.");
    }
  }
  if (/insufficient funds/i.test(text)) {
    return new SendError(`This wallet does not have enough ETH on ${leg.name} for gas.`, { label: `Get test ETH for ${leg.name}`, href: leg.gasFaucet });
  }
  if (/exceeds balance/i.test(text)) return new SendError(`This wallet does not hold enough USDC on ${leg.name}.`);
  return new SendError(text.length > 180 ? `${text.slice(0, 180)}…` : text);
}

// ------------------------------------------------------------------------------- following

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Public RPCs are load-balanced: a node can serve a receipt or a log before it can serve that block. */
async function blockOf(client: PublicClient, blockNumber: bigint) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.getBlock({ blockNumber });
    } catch (error) {
      if (attempt >= 20) throw error;
      await sleep(200);
    }
  }
}

const STAGE_CHANGED = getAbiItem({ abi: hubAbi, name: "StageChanged" });

/** How long to wait for the hub's first reaction before asking whether it is reacting at all (ms). */
const MISSED_AFTER = 15_000;

/**
 * Follow a transfer until it settles or is refunded, calling `onChange` with each new state.
 * Returns a function that stops following.
 */
export function watchTransfer(initial: Transfer, onChange: (transfer: Transfer) => void): () => void {
  let transfer = initial;
  let stopped = false;
  const update = (patch: Partial<Transfer>) => {
    transfer = { ...transfer, ...patch };
    onChange(transfer);
  };

  const dest = clients[transfer.to];
  const origin = clients[transfer.from];
  let destCursor = transfer.destFrom;
  let originCursor: bigint | undefined;

  /** The next slice of a spoke's logs that concern this order. Small ranges, moving cursor. */
  async function slice(client: PublicClient, key: LegKey, cursor: bigint) {
    const head = await client.getBlockNumber();
    if (head < cursor) return { logs: [], next: cursor };
    const toBlock = cursor + LOG_RANGE[key] < head ? cursor + LOG_RANGE[key] : head;
    const raw = await client.getLogs({ address: LEGS[key].spoke, fromBlock: cursor, toBlock });
    const logs = parseEventLogs({ abi: spokeAbi, logs: raw }).filter((log) => (log.args as { orderId?: Hex }).orderId === transfer.orderId);
    // At the head, look at the last few blocks again next time: a lagging node may not have had them yet.
    const next = toBlock === head ? (head > cursor + 3n ? head - 3n : cursor) : toBlock + 1n;
    return { logs, next };
  }

  async function followDestination() {
    if (transfer.paid || transfer.expiredTx) return;
    const { logs, next } = await slice(dest, transfer.to, destCursor);
    destCursor = next;
    for (const log of logs) {
      if (log.eventName === "Delivered" && !transfer.paid) {
        const block = await blockOf(dest, log.blockNumber);
        const ts = Number(block.timestamp);
        update({
          paid: {
            tx: log.transactionHash,
            ts,
            seconds: Math.max(0, ts - transfer.openTs),
            seenAfterMs: Date.now() - transfer.seenAt,
            bySolver: log.args.filler !== zeroAddress,
          },
          missed: false,
        });
      } else if (log.eventName === "Queued" && !transfer.queuedTx) {
        update({ queuedTx: log.transactionHash });
      } else if (log.eventName === "Expired" && !transfer.expiredTx) {
        update({ expiredTx: log.transactionHash });
      }
    }
  }

  async function followHub() {
    const track = await lasnaClient.readContract({ address: HUB, abi: hubAbi, functionName: "trackOf", args: [transfer.orderId] });
    const stage = STAGES[track.stage] ?? "None";
    const patch: Partial<Transfer> = {};
    if (stage !== transfer.stage) patch.stage = stage;
    if (stage === "Delayed" && !transfer.heldUntil) patch.heldUntil = Number(track.releaseAt);
    if (stage !== "None" && transfer.missed) patch.missed = false;

    if (stage !== "None" && !transfer.hubTx) {
      const logs = await lasnaClient.getLogs({
        address: HUB,
        event: STAGE_CHANGED,
        args: { orderId: transfer.orderId },
        fromBlock: transfer.lasnaFrom,
      });
      if (logs[0]?.transactionHash) patch.hubTx = logs[0].transactionHash;
    }

    // Still unknown to the hub well after inclusion: is the hub reacting at all?
    if (stage === "None" && !transfer.paid && !transfer.missed && Date.now() - transfer.seenAt > MISSED_AFTER) {
      const [debt, balance] = await Promise.all([
        lasnaClient.readContract({ address: SYSTEM, abi: systemAbi, functionName: "debt", args: [HUB] }).catch(() => 0n),
        lasnaClient.getBalance({ address: HUB }),
      ]);
      if (debt > 0n || balance === 0n) patch.missed = true;
    }
    if (stage === "Settled" || stage === "Refunded" || stage === "WrittenOff" || stage === "Dropped") {
      // The origin's own event carries the transaction; give it a moment, then stop either way.
      settleBy ??= Date.now() + 20_000;
    }
    if (Object.keys(patch).length > 0) update(patch);
  }
  let settleBy: number | undefined;

  async function followOrigin() {
    if (!transfer.paid && !transfer.expiredTx && transfer.stage !== "Refunding" && transfer.stage !== "Refunded") return;
    if (originCursor === undefined) {
      // What follows on the origin comes after the destination's event. Start a little before now.
      const head = await origin.getBlockNumber();
      const margin = transfer.from === "base" ? 80n : 20n;
      originCursor = head > margin ? head - margin : 0n;
      if (originCursor < transfer.openBlock) originCursor = transfer.openBlock;
    }
    const { logs, next } = await slice(origin, transfer.from, originCursor);
    originCursor = next;
    for (const log of logs) {
      if (log.eventName === "Settled" && !transfer.settledTx) {
        update({ settledTx: log.transactionHash, done: true });
      } else if (log.eventName === "Refunded" && !transfer.refunded) {
        const block = await blockOf(origin, log.blockNumber);
        update({ refunded: { tx: log.transactionHash, ts: Number(block.timestamp) }, done: true });
      }
    }
  }

  const loop = (step: () => Promise<void>, every: () => number) => {
    void (async () => {
      while (!stopped && !transfer.done) {
        try {
          await step();
        } catch {
          // A failed read is retried on the next turn; public RPCs fail now and then.
        }
        if (settleBy && Date.now() > settleBy && !transfer.done) update({ done: true });
        await sleep(every());
      }
    })();
  };

  loop(followDestination, () => 450);
  loop(followHub, () => (transfer.paid ? 1_500 : 1_000));
  loop(followOrigin, () => 700);

  return () => {
    stopped = true;
  };
}

// ------------------------------------------------------------------------------- remembering

const STORE = "clearline:transfers";

const encode = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v));
const decode = (text: string) =>
  JSON.parse(text, (_, v) => (v && typeof v === "object" && "$bigint" in v ? BigInt((v as { $bigint: string }).$bigint) : v));

/** This browser's transfers, newest first. They live in localStorage; the chains remain the record. */
export function loadTransfers(): Transfer[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const all = decode(localStorage.getItem(STORE) ?? "[]") as Transfer[];
    // Only transfers made on the deployment this build points at.
    return all.filter((t) => t.order.originSpoke.toLowerCase() === LEGS[t.from]?.spoke.toLowerCase());
  } catch {
    return [];
  }
}

export function saveTransfer(transfer: Transfer): void {
  if (typeof localStorage === "undefined") return;
  try {
    const rest = loadTransfers().filter((t) => t.orderId !== transfer.orderId);
    localStorage.setItem(STORE, encode([transfer, ...rest].slice(0, 50)));
  } catch {
    // Storage full or unavailable: the transfer still completes on-chain.
  }
}
