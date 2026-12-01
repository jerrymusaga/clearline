// "Send one for me": a visitor with no wallet starts a real transfer, and watches it from their browser.
// The server holds a demo wallet's key (DEMO_PRIVATE_KEY, never the deploy key) and only sends the
// order; the page reads every step from the chains itself. Limits without a database:
//  - one run at a time: while one is under way, a visitor gets that run to watch;
//  - a daily cap, from the demo wallet's own transaction count (DEMO_DAILY_CAP a day since DEMO_START);
//  - nothing is sent unless the hub and the paying pool can carry it.
import { createWalletClient, formatEther, http, parseAbi, parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { clients, lasnaClient } from "@/lib/clients";
import { HUB, LEGS, SYSTEM, other, type LegKey } from "@/lib/config";
import { sendTransfer, type Transfer } from "@/lib/transfer";

export const maxDuration = 30;

const AMOUNT = parseUnits(process.env.DEMO_AMOUNT ?? "0.5", 6);
/** The most fee a demo transfer accepts: the top of the fee schedule, 40 bps. */
const MIN_OUT = AMOUNT - (AMOUNT * 40n) / 10_000n;
const HUB_FLOOR = 500_000_000_000_000_000n; // 0.5 lREACT, as the harness's runs require
const COOLDOWN_MS = 25_000;
const usdcAbi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const spokeAbi = parseAbi(["function liquidity() view returns (uint256)"]);
const systemAbi = parseAbi(["function debt(address) view returns (uint256)", "function reserves(address) view returns (uint256)"]);

// One instance's memory: the last run (to hand to visitors who arrive while it is under way) and
// each address's last press. Instances do not share it; the nonce checks below hold across them.
let last: { at: number; transfer: Transfer } | undefined;
const pressed = new Map<string, number>();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** Whether live runs are set up here, so the page can stay quiet when they are not. */
export async function GET() {
  return json({ ready: Boolean(process.env.DEMO_PRIVATE_KEY) });
}

export async function POST(request: Request) {
  const key = process.env.DEMO_PRIVATE_KEY as `0x${string}` | undefined;
  if (!key) return json({ error: "Live runs are not set up on this site." }, 503);
  const account = privateKeyToAccount(key);

  // a run under way: watch it instead of starting another
  if (last && Date.now() - last.at < COOLDOWN_MS && !last.transfer.paid) return json({ transfer: last.transfer, shared: true });
  const who = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (Date.now() - (pressed.get(who) ?? 0) < COOLDOWN_MS) {
    return last ? json({ transfer: last.transfer, shared: true }) : json({ error: "One run every 25 seconds. Try again in a moment." }, 429);
  }

  // the money goes from whichever chain holds more of the demo wallet's USDC, so it recycles
  const [base, uni] = await Promise.all(
    (["base", "uni"] as LegKey[]).map((k) => clients[k].readContract({ address: LEGS[k].usdc, abi: usdcAbi, functionName: "balanceOf", args: [account.address] })),
  );
  const from: LegKey = base >= uni ? "base" : "uni";
  const to = other(from);
  if ((from === "base" ? base : uni) < AMOUNT) return json({ error: "The demo wallet is out of USDC. Today's live runs are over." }, 503);

  // the daily cap, from the demo wallet's transactions on both chains
  const [nBase, nUni, pBase, pUni] = await Promise.all([
    clients.base.getTransactionCount({ address: account.address }),
    clients.uni.getTransactionCount({ address: account.address }),
    clients.base.getTransactionCount({ address: account.address, blockTag: "pending" }),
    clients.uni.getTransactionCount({ address: account.address, blockTag: "pending" }),
  ]);
  if (pBase > nBase || pUni > nUni) {
    return last ? json({ transfer: last.transfer, shared: true }) : json({ error: "A run is being sent. Try again in a few seconds." }, 429);
  }
  const start = Number(process.env.DEMO_START ?? "0");
  const cap = Number(process.env.DEMO_DAILY_CAP ?? "60");
  if (start > 0) {
    const days = Math.floor((Date.now() / 1000 - start) / 86_400) + 1;
    if (nBase + nUni - Number(process.env.DEMO_NONCE_BASE ?? "0") >= days * cap) {
      return json({ error: "Today's live runs are used up. Every earlier run is on the Proof page." }, 429);
    }
  }

  // the hub must be able to react, and the paying pool to pay
  const [debt, reserves, balance, free] = await Promise.all([
    lasnaClient.readContract({ address: SYSTEM, abi: systemAbi, functionName: "debt", args: [HUB] }).catch(() => 0n),
    lasnaClient.readContract({ address: SYSTEM, abi: systemAbi, functionName: "reserves", args: [HUB] }).catch(() => 0n),
    lasnaClient.getBalance({ address: HUB }),
    clients[to].readContract({ address: LEGS[to].spoke as Address, abi: spokeAbi, functionName: "liquidity" }),
  ]);
  if (debt > 0n || reserves + balance < HUB_FLOOR) {
    return json({ error: `Clearline's hub is low on funds (${formatEther(reserves + balance)} lREACT). Live runs are paused until it is topped up.` }, 503);
  }
  if (free < AMOUNT * 2n) return json({ error: `${LEGS[to].name}'s pool is short right now. Try again later.` }, 503);

  pressed.set(who, Date.now());
  try {
    const wallet = createWalletClient({ account, chain: LEGS[from].chain, transport: http(LEGS[from].rpc[0]) });
    const transfer = await sendTransfer(wallet, { from, amount: AMOUNT, minAmountOut: MIN_OUT });
    last = { at: Date.now(), transfer };
    return json({ transfer, shared: false });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message.split("\n")[0] : "The transfer could not be sent." }, 500);
  }
}
