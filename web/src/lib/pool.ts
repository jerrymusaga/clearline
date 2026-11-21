import { parseEventLogs, type Address, type Hex, type WalletClient } from "viem";
import { erc20Abi, hubAbi, spokeAbi } from "./abi";
import { clients, lasnaClient, LOG_RANGE } from "./clients";
import { HUB, LEGS, type LegKey } from "./config";
import { formatUsdc } from "./format";
import { explain, SendError } from "./transfer";

// Liquidity providers: deposit on either chain, shares kept by the hub, withdraw on either chain.

export type LpPosition = { shares: bigint; value: bigint; totalShares: bigint; totalAssets: bigint };

export async function readPosition(lp: Address): Promise<LpPosition> {
  const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
    lasnaClient.readContract({ address: HUB, abi: hubAbi, functionName, args } as never) as Promise<T>;
  const [shares, totalShares, totalAssets] = await Promise.all([read<bigint>("sharesOf", [lp]), read<bigint>("totalShares"), read<bigint>("totalAssets")]);
  const value = totalShares === 0n ? 0n : (shares * totalAssets) / totalShares;
  return { shares, value, totalShares, totalAssets };
}

export type PoolPhase = "approving" | "depositing" | "requesting" | "crediting" | "paying";

/** Approve (only if needed) and deposit. Resolves with the deposit's id once it is in a block. */
export async function deposit(wallet: WalletClient, chain: LegKey, amount: bigint, onPhase: (p: PoolPhase) => void) {
  const leg = LEGS[chain];
  const client = clients[chain];
  const account = wallet.account;
  if (!account) throw new SendError("Connect a wallet first.");
  const [balance, allowance] = await Promise.all([
    client.readContract({ address: leg.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account.address] }),
    client.readContract({ address: leg.usdc, abi: erc20Abi, functionName: "allowance", args: [account.address, leg.spoke] }),
  ]);
  if (balance < amount) {
    throw new SendError(`This wallet holds ${formatUsdc(balance)} USDC on ${leg.name}.`, { label: "Get test USDC from Circle's faucet", href: "https://faucet.circle.com" });
  }
  try {
    if (allowance < amount) {
      onPhase("approving");
      const approval = await wallet.writeContract({ address: leg.usdc, abi: erc20Abi, functionName: "approve", args: [leg.spoke, amount], account, chain: leg.chain });
      await client.waitForTransactionReceipt({ hash: approval, pollingInterval: 300 });
    }
    onPhase("depositing");
    const request = { address: leg.spoke, abi: spokeAbi, functionName: "depositLiquidity", args: [amount], account, chain: leg.chain } as const;
    await client.simulateContract(request);
    const hash = await wallet.writeContract(request);
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 300 });
    const event = parseEventLogs({ abi: spokeAbi, logs: receipt.logs, eventName: "LiquidityDeposited" })[0];
    return { tx: hash, depositId: event.args.depositId };
  } catch (error) {
    throw explain(error, chain);
  }
}

/** Ask for `shares` to be redeemed and paid on `chain`, at a fee of at most `maxFeeBps` (above it, the
 *  hub cancels the request and returns the shares). Resolves with the request's id once it is in a block. */
export async function requestWithdrawal(wallet: WalletClient, chain: LegKey, shares: bigint, maxFeeBps: number) {
  const leg = LEGS[chain];
  const client = clients[chain];
  try {
    const request = { address: leg.spoke, abi: spokeAbi, functionName: "requestWithdrawal", args: [shares, maxFeeBps], account: wallet.account!, chain: leg.chain } as const;
    await client.simulateContract(request);
    const hash = await wallet.writeContract(request);
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 300 });
    const event = parseEventLogs({ abi: spokeAbi, logs: receipt.logs, eventName: "WithdrawalRequested" })[0];
    return { tx: hash, requestId: event.args.requestId, block: receipt.blockNumber };
  } catch (error) {
    throw explain(error, chain);
  }
}

/** unseen: the hub has not seen the deposit yet. pending: seen; shares follow once its chain confirms it
 *  (about `finalityDelay` plus a few seconds). credited: shares minted. */
export type DepositState = "unseen" | "pending" | "credited";

export async function depositState(chain: LegKey, depositId: bigint): Promise<DepositState> {
  const chainId = BigInt(LEGS[chain].chain.id);
  const read = <T,>(functionName: string, args: readonly unknown[]) =>
    lasnaClient.readContract({ address: HUB, abi: hubAbi, functionName, args } as never) as Promise<T>;
  const [seen, key] = await Promise.all([read<boolean>("depositCredited", [chainId, depositId]), read<Hex>("depositKey", [chainId, depositId])]);
  if (!seen) return "unseen";
  const pending = await read<readonly [bigint, Address, bigint, bigint, bigint, bigint, number, boolean]>("pendingDeposits", [key]);
  return pending[7] ? "pending" : "credited";
}

export type WithdrawalOutcome =
  | { state: "paid"; tx: Hex; amount: bigint }
  | { state: "queued"; tx: Hex }
  | { state: "waiting" }
  | { state: "cancelled" }
  | { state: "rejected"; reason: string };

/** Follow a withdrawal request until it is paid, queued, waiting, cancelled or rejected. Gives up after `timeoutMs`. */
export async function followWithdrawal(chain: LegKey, lp: Address, requestId: bigint, fromBlock: bigint, timeoutMs = 120_000): Promise<WithdrawalOutcome | undefined> {
  const client = clients[chain];
  const lasnaFrom = (await lasnaClient.getBlockNumber()) - 120n;
  let cursor = fromBlock;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const head = await client.getBlockNumber();
      if (head >= cursor) {
        const toBlock = cursor + LOG_RANGE[chain] < head ? cursor + LOG_RANGE[chain] : head;
        const logs = parseEventLogs({ abi: spokeAbi, logs: await client.getLogs({ address: LEGS[chain].spoke, fromBlock: cursor, toBlock }) });
        for (const log of logs) {
          const args = log.args as { lp?: Address; requestId?: bigint; amount?: bigint };
          if (args.requestId !== requestId || args.lp?.toLowerCase() !== lp.toLowerCase()) continue;
          if (log.eventName === "LpPaid") return { state: "paid", tx: log.transactionHash, amount: args.amount ?? 0n };
          if (log.eventName === "LpQueued") return { state: "queued", tx: log.transactionHash };
        }
        cursor = toBlock === head ? (head > cursor + 3n ? head - 3n : cursor) : toBlock + 1n;
      }
      const filter = { address: HUB, abi: hubAbi, args: { lp, chainId: BigInt(LEGS[chain].chain.id), requestId }, fromBlock: lasnaFrom > 0n ? lasnaFrom : 0n } as const;
      const [rejected, cancelled, waiting] = await Promise.all([
        lasnaClient.getContractEvents({ ...filter, eventName: "WithdrawalRejected" }),
        lasnaClient.getContractEvents({ ...filter, eventName: "WithdrawalCancelled" }),
        lasnaClient.getContractEvents({ ...filter, eventName: "WithdrawalWaiting" }),
      ]);
      if (rejected.length) return { state: "rejected", reason: "You asked for more shares than you hold, or for less than one unit." };
      if (cancelled.length) return { state: "cancelled" };
      if (waiting.length) return { state: "waiting" };
    } catch {
      // Retry on the next turn.
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  return undefined;
}
