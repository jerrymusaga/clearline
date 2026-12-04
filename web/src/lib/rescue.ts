import { encodeAbiParameters, parseEther, parseEventLogs, type Address, type Hex } from "viem";
import { chainlinkAbi, erc20Abi, guardAbi, hubStandingAbi, morphoAbi, oracleAbi, receiverAbi, standingAbi, systemAbi, wethAbi } from "./abi";
import { clients, lasnaClient, LOG_RANGE } from "./clients";
import { HUB, LEGS, SYSTEM, type LegKey } from "./config";
import { rescue } from "./recorded";
import { switchTo, walletClient } from "./wallet";

// Rescue's reads and arithmetic. Health is computed the way Morpho Blue computes it
// (morpho-blue src/Morpho.sol _isHealthy): debt from borrow shares rounded up with virtual
// shares, borrowing power from the collateral at Morpho's oracle price times the LLTV.

const VIRTUAL_SHARES = 1_000_000n;
const VIRTUAL_ASSETS = 1n;
const SCALE = 10n ** 36n;
const WAD = 10n ** 18n;

export type MarketParams = readonly [Address, Address, Address, Address, bigint];

export const market: MarketParams | null = rescue
  ? [rescue.market.loanToken, rescue.market.collateralToken, rescue.market.oracle, rescue.market.irm, BigInt(rescue.market.lltv)]
  : null;

export type Loan = {
  borrower: Address;
  collateral: bigint; // wei of WETH
  debt: bigint; // USDC units, as Morpho last booked it
  oraclePrice: bigint; // Morpho's oracle price (1e36 scale)
  usd: number; // Chainlink ETH/USD, for display
};

const toAssetsUp = (shares: bigint, assets: bigint, total: bigint) =>
  (shares * (assets + VIRTUAL_ASSETS) + (total + VIRTUAL_SHARES - 1n)) / (total + VIRTUAL_SHARES);

/** The loan as it stands on Base Sepolia now, read straight from Morpho and Chainlink. */
export async function readLoan(borrower: Address): Promise<Loan | null> {
  if (!rescue) return null;
  const base = clients.base;
  const [position, totals, oraclePrice, round] = await Promise.all([
    base.readContract({ address: rescue.morpho, abi: morphoAbi, functionName: "position", args: [rescue.marketId, borrower] }),
    base.readContract({ address: rescue.morpho, abi: morphoAbi, functionName: "market", args: [rescue.marketId] }),
    base.readContract({ address: rescue.market.oracle, abi: oracleAbi, functionName: "price" }),
    base.readContract({ address: rescue.feed, abi: chainlinkAbi, functionName: "latestRoundData" }),
  ]);
  const [, borrowShares, collateral] = position;
  const [, , totalBorrowAssets, totalBorrowShares] = totals;
  return {
    borrower,
    collateral,
    debt: toAssetsUp(borrowShares, totalBorrowAssets, totalBorrowShares),
    oraclePrice,
    usd: Number(round[1]) / 1e8,
  };
}

/** Borrowing power in USDC units at a Morpho oracle price. */
export const maxBorrow = (loan: Loan, oraclePrice = loan.oraclePrice) =>
  (((loan.collateral * oraclePrice) / SCALE) * BigInt(rescue?.market.lltv ?? "0")) / WAD;

/** Health as Morpho would compute it: 1.00 is the liquidation line. */
export function health(loan: Loan, oraclePrice = loan.oraclePrice): number {
  if (loan.debt === 0n) return Infinity;
  return Number((maxBorrow(loan, oraclePrice) * 10_000n) / loan.debt) / 10_000;
}

/** Morpho's oracle price for a dollar ETH price, from the oracle's own reading. */
export const oracleAt = (loan: Loan, usd: number) =>
  loan.usd > 0 ? (loan.oraclePrice * BigInt(Math.round(usd * 1e6))) / BigInt(Math.round(loan.usd * 1e6)) : 0n;

/** The ETH price, in dollars, at which health falls to `line`. */
export function priceAtHealth(loan: Loan, line: number): number {
  const now = health(loan);
  return Number.isFinite(now) && now > 0 ? (loan.usd * line) / now : 0;
}

/** What a rescue would release to bring health back to `target`, gross of Clearline's fee
 *  (as RescueGuard computes it), and what reaches the loan. USDC units. */
export function releaseFor(loan: Loan, target: number, feeBps: number, oraclePrice = loan.oraclePrice) {
  const power = maxBorrow(loan, oraclePrice);
  const safeDebt = (power * 10_000n) / BigInt(Math.round(target * 10_000));
  if (loan.debt <= safeDebt) return { release: 0n, repaid: 0n };
  const need = loan.debt - safeDebt;
  const release = (need * 10_000n) / BigInt(10_000 - feeBps) + 1n;
  return { release, repaid: release - (release * BigInt(feeBps)) / 10_000n };
}

/** The guard's plan for a borrower and Clearline's record of its standing order. */
export async function readPlan(borrower: Address) {
  if (!rescue) return null;
  const [plan, inFlight] = await Promise.all([
    lasnaClient.readContract({ address: rescue.guard, abi: guardAbi, functionName: "plans", args: [borrower] }),
    lasnaClient.readContract({ address: rescue.guard, abi: guardAbi, functionName: "rescues", args: [borrower] }),
  ]);
  const [standingId, remaining, triggerBps, targetBps, feeBps, active, listed] = plan;
  const standing = active
    ? await lasnaClient.readContract({ address: HUB, abi: hubStandingAbi, functionName: "standing", args: [standingId] })
    : null;
  return {
    standingId,
    remaining,
    trigger: triggerBps / 10_000,
    target: targetBps / 10_000,
    feeBps,
    active,
    inFlight: inFlight[0] !== `0x${"0".repeat(64)}`,
    armedAt: standing ? Number(standing[4]) : 0,
    /** Clearline has confirmed the reserve on Unichain; releases are accepted from now on. */
    confirmed: standing ? standing[6] : false,
    /** The plan holds one of the guard's places (it needs a loan, and a free place). */
    listed,
  };
}

/** The condition and payout data a Rescue standing order carries. */
export function planData(borrower: Address, trigger: number, target: number) {
  return {
    conditionData: encodeAbiParameters(
      [{ type: "address" }, { type: "uint32" }, { type: "uint32" }],
      [borrower, Math.round(trigger * 10_000), Math.round(target * 10_000)],
    ),
    payoutData: encodeAbiParameters([{ type: "address" }], [borrower]),
  };
}

// ------------------------------------------------------------------ the guard, live

export type GuardState = {
  /** Following every ETH/USD update (a loan is near its line, or a rescue is under way). */
  watching: boolean;
  /** Resting on the ~3-hour look; otherwise, when not watching, on the ~18-minute one. */
  slow: boolean;
  /** Out of lREACT: Reactive delivers it nothing, so no rescue can start. */
  stopped: boolean;
};

export async function readGuard(): Promise<GuardState | null> {
  if (!rescue) return null;
  const at = { address: rescue.guard, abi: guardAbi } as const;
  const [watching, restTopic, far, debt] = await Promise.all([
    lasnaClient.readContract({ ...at, functionName: "watching" }),
    lasnaClient.readContract({ ...at, functionName: "restTopic" }),
    lasnaClient.readContract({ ...at, functionName: "farSampleTopic" }),
    lasnaClient.readContract({ address: SYSTEM, abi: systemAbi, functionName: "debt", args: [rescue.guard] }),
  ]);
  return { watching, slow: !watching && restTopic === far, stopped: debt > 0n };
}

/** USDC our test market can still lend, in USDC units. */
export async function marketAvailable(): Promise<bigint> {
  if (!rescue) return 0n;
  const totals = await clients.base.readContract({ address: rescue.morpho, abi: morphoAbi, functionName: "market", args: [rescue.marketId] });
  const [supplied, , borrowed] = totals;
  return supplied > borrowed ? supplied - borrowed : 0n;
}

// ------------------------------------------------------------------ a test loan

/** Collateral for a visitor's test loan: small enough to spare from a faucet's ETH. */
export const TEST_COLLATERAL = parseEther("0.005");

/** What a test loan borrows: health about 2.0, over 25% above the default 1.30 line, so the guard
 *  checks it only every few hours. */
export function testBorrow(oraclePrice: bigint): bigint {
  const power = (((TEST_COLLATERAL * oraclePrice) / SCALE) * BigInt(rescue?.market.lltv ?? "0")) / WAD;
  const amount = (power * 10_000n) / 20_000n;
  return (amount / 10_000n) * 10_000n; // whole cents
}

/** The test loan as it would stand once opened, for a preview before it exists. */
export function testLoan(borrower: Address, oraclePrice: bigint, usd: number): Loan {
  return { borrower, collateral: TEST_COLLATERAL, debt: testBorrow(oraclePrice), oraclePrice, usd };
}

type Step = (label: string) => void;

async function sent(chain: LegKey, hash: Hex) {
  const receipt = await clients[chain].waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
  return receipt;
}

/** Open a test loan on our market: wrap ETH, approve it, supply it as collateral, borrow USDC. */
export async function openTestLoan(account: Address, oraclePrice: bigint, onStep: Step) {
  if (!rescue || !market) throw new Error("Rescue is not deployed on this network.");
  const base = LEGS.base;
  await switchTo(base);
  const wallet = await walletClient(base);
  const weth = rescue.market.collateralToken;
  const [held, allowed] = await Promise.all([
    clients.base.readContract({ address: weth, abi: wethAbi, functionName: "balanceOf", args: [account] }),
    clients.base.readContract({ address: weth, abi: wethAbi, functionName: "allowance", args: [account, rescue.morpho] }),
  ]);
  if (held < TEST_COLLATERAL) {
    onStep("Wrap 0.005 ETH");
    await sent("base", await wallet.writeContract({ account, chain: base.chain, address: weth, abi: wethAbi, functionName: "deposit", value: TEST_COLLATERAL - held }));
  }
  if (allowed < TEST_COLLATERAL) {
    onStep("Let Morpho take the WETH");
    await sent("base", await wallet.writeContract({ account, chain: base.chain, address: weth, abi: wethAbi, functionName: "approve", args: [rescue.morpho, TEST_COLLATERAL] }));
  }
  onStep("Supply it as collateral");
  await sent("base", await wallet.writeContract({ account, chain: base.chain, address: rescue.morpho, abi: morphoAbi, functionName: "supplyCollateral", args: [market, TEST_COLLATERAL, account, "0x"] }));
  const amount = testBorrow(oraclePrice);
  onStep(`Borrow ${(Number(amount) / 1e6).toFixed(2)} USDC`);
  await sent("base", await wallet.writeContract({ account, chain: base.chain, address: rescue.morpho, abi: morphoAbi, functionName: "borrow", args: [market, amount, 0n, account, account] }));
}

/** How much more to borrow to take a loan's health just under `line` (3% under it), in USDC units. */
export function borrowPast(loan: Loan, line: number): bigint {
  const target = Math.round(line * 0.97 * 10_000);
  const debtAtTarget = (maxBorrow(loan) * 10_000n) / BigInt(target);
  return debtAtTarget > loan.debt ? debtAtTarget - loan.debt + 1n : 0n;
}

/**
 * Test a protection: borrow enough on Morpho to take the loan's health under the plan's line. The
 * guard sees the borrow on Base and the reserve on Unichain repays the loan, live.
 */
export async function borrowPastLine(account: Address, loan: Loan, line: number, onStep: Step) {
  if (!rescue || !market) throw new Error("Rescue is not deployed on this network.");
  const amount = borrowPast(loan, line);
  if (amount === 0n) throw new Error("The loan is already under its line.");
  const base = LEGS.base;
  await switchTo(base);
  const wallet = await walletClient(base);
  onStep(`Borrow ${(Number(amount) / 1e6).toFixed(2)} USDC`);
  await sent("base", await wallet.writeContract({ account, chain: base.chain, address: rescue.morpho, abi: morphoAbi, functionName: "borrow", args: [market, amount, 0n, account, account] }));
}

/** Whether protecting needs an approval first: one transaction on Unichain when it does not. */
export async function needsApproval(account: Address, reserve: bigint): Promise<boolean> {
  const allowed = await clients.uni.readContract({ address: LEGS.uni.usdc, abi: erc20Abi, functionName: "allowance", args: [account, LEGS.uni.spoke] });
  return allowed < reserve;
}

/** Protect a loan: a standing order on Unichain naming the guard as its condition and the
 *  receiver on Base as its recipient. Returns the standing order's id. */
export async function protect(account: Address, reserve: bigint, trigger: number, target: number, onStep: Step): Promise<{ standingId: Hex; tx: Hex }> {
  if (!rescue) throw new Error("Rescue is not deployed on this network.");
  const uni = LEGS.uni;
  await switchTo(uni);
  const wallet = await walletClient(uni);
  if (await needsApproval(account, reserve)) {
    onStep("Approve the reserve");
    await sent("uni", await wallet.writeContract({ account, chain: uni.chain, address: uni.usdc, abi: erc20Abi, functionName: "approve", args: [uni.spoke, reserve] }));
  }
  onStep("Open the plan");
  const { conditionData, payoutData } = planData(account, trigger, target);
  const tx = await wallet.writeContract({
    account,
    chain: uni.chain,
    address: uni.spoke,
    abi: standingAbi,
    functionName: "openStanding",
    args: [BigInt(LEGS.base.chain.id), rescue.receiver, reserve, rescue.guard, conditionData, payoutData, 0n], // no lock: the borrower can always take the reserve back
  });
  const receipt = await sent("uni", tx);
  const [opened] = parseEventLogs({ abi: standingAbi, eventName: "StandingOpened", logs: receipt.logs });
  if (!opened) throw new Error("The plan's transaction landed without opening a plan.");
  return { standingId: opened.args.standingId, tx };
}

/** Cancel a plan: no further releases, and what was never released comes back. */
export async function cancelPlan(account: Address, standingId: Hex): Promise<Hex> {
  const uni = LEGS.uni;
  await switchTo(uni);
  const wallet = await walletClient(uni);
  const tx = await wallet.writeContract({ account, chain: uni.chain, address: uni.spoke, abi: standingAbi, functionName: "cancelStanding", args: [standingId] });
  await sent("uni", tx);
  return tx;
}

/** The hub's finality delay, in seconds: how long a new plan waits before it can release. */
export async function finalityDelay(): Promise<number> {
  return Number(await lasnaClient.readContract({ address: HUB, abi: hubStandingAbi, functionName: "finalityDelay" }));
}

// ------------------------------------------------------------------ rescues, live

export type LiveRescue = {
  borrower: Address;
  orderId: Hex;
  release: Hex; // the guard's reaction and Clearline's release, one Lasna transaction
  trigger?: Hex; // the Base event the guard reacted to
  payout?: Hex; // the repayment on Base
  repaid?: bigint;
  seconds?: number; // from the trigger's block to the repayment's, by Base block timestamps
  blocks?: number; // Base blocks from the trigger to the repayment, 200 ms each
};

/** Rescues already joined to their repayment do not change: kept for the next read. */
const complete = new Map<string, LiveRescue>();

/** Lasna blocks asked for per log call, and how far back to look. */
const LASNA_RANGE = 20_000n;
const LASNA_LOOKBACK = 60_000n;
/** Base blocks after the trigger in which to look for the repayment: one minute at 0.2 s. */
const PAYOUT_WINDOW = 300n;

/** The Base event a reaction answered, read from the reaction's own transaction: Reactive's
 *  system contract calls react() with the log record, whose block number and transaction hash
 *  sit at fixed words of the call (verified against the first rescue). */
async function triggerOf(release: Hex): Promise<{ block: bigint; tx: Hex } | null> {
  const tx = await lasnaClient.getTransaction({ hash: release });
  const words = tx.input.slice(10).match(/.{64}/g) ?? [];
  if (words.length < 13 || BigInt(`0x${words[2]}`) !== BigInt(LEGS.base.chain.id)) return null;
  return { block: BigInt(`0x${words[9]}`), tx: `0x${words[12]}` as Hex };
}

/** Rescues of these loans the guard started recently, each joined to its trigger and repayment. */
export async function readRescues(borrowers: Address[]): Promise<LiveRescue[]> {
  if (!rescue || borrowers.length === 0) return [];
  const head = await lasnaClient.getBlockNumber();
  const started = [];
  for (let to = head; to > head - LASNA_LOOKBACK && to > 0n; to -= LASNA_RANGE) {
    const from = to - LASNA_RANGE + 1n > 0n ? to - LASNA_RANGE + 1n : 0n;
    started.push(
      ...(await lasnaClient.getContractEvents({
        address: rescue.guard,
        abi: guardAbi,
        eventName: "RescueStarted",
        args: { borrower: borrowers },
        fromBlock: from,
        toBlock: to,
      })),
    );
  }
  // Newest first: the ranges are read newest first but each range's logs come oldest first, so order
  // the whole list by block and position rather than by the order the ranges were read in.
  started.sort((a, b) => (a.blockNumber === b.blockNumber ? b.logIndex - a.logIndex : a.blockNumber > b.blockNumber ? -1 : 1));
  const out: LiveRescue[] = [];
  for (const log of started) {
    const done = complete.get(log.transactionHash);
    if (done) {
      out.push(done);
      continue;
    }
    const item: LiveRescue = { borrower: log.args.borrower as Address, orderId: log.args.orderId as Hex, release: log.transactionHash };
    try {
      const trigger = await triggerOf(log.transactionHash);
      if (trigger) {
        item.trigger = trigger.tx;
        for (let from = trigger.block; from < trigger.block + PAYOUT_WINDOW && !item.payout; from += LOG_RANGE.base) {
          const [applied] = await clients.base.getContractEvents({
            address: rescue.receiver,
            abi: receiverAbi,
            eventName: "RescueApplied",
            args: { borrower: item.borrower, orderId: item.orderId },
            fromBlock: from,
            toBlock: from + LOG_RANGE.base - 1n,
          });
          if (applied) {
            item.payout = applied.transactionHash;
            item.repaid = applied.args.repaid;
            const [a, b] = await Promise.all([
              clients.base.getBlock({ blockNumber: trigger.block }),
              clients.base.getBlock({ blockNumber: applied.blockNumber }),
            ]);
            item.seconds = Number(b.timestamp - a.timestamp);
            item.blocks = Number(applied.blockNumber - trigger.block);
            complete.set(log.transactionHash, item);
          }
        }
      }
    } catch {
      // Show what is known; the next read may find the rest.
    }
    out.push(item);
  }
  return out;
}
