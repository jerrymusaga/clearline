import { createPublicClient, fallback, http, type PublicClient } from "viem";
import { LEGS, LOCAL, lasna, type LegKey } from "./config";

// Read-only clients for the three chains. All three public RPCs answer browser requests, so the
// app needs no server of its own. Limits that shaped the code that uses these:
// sepolia.base.org returns at most 200 blocks of logs per call, sepolia.unichain.org 1000.

function legClient(key: LegKey): PublicClient {
  const leg = LEGS[key];
  return createPublicClient({
    chain: leg.chain,
    transport: fallback(leg.rpc.map((url) => http(url, { timeout: 8_000 }))),
    // One eth_call for every read made in the same tick (multicall3 exists on both testnets).
    batch: LOCAL ? undefined : { multicall: { wait: 16 } },
    pollingInterval: 400,
  }) as PublicClient;
}

export const clients: Record<LegKey, PublicClient> = { base: legClient("base"), uni: legClient("uni") };

/** Lasna has no multicall3, but its RPC accepts JSON-RPC batches. */
export const lasnaClient = createPublicClient({
  chain: lasna,
  transport: http(lasna.rpcUrls.default.http[0], { batch: { wait: 16 }, timeout: 10_000 }),
  pollingInterval: 1_000,
}) as PublicClient;

/** Most blocks of logs one call may ask for on each chain, with a margin. */
export const LOG_RANGE: Record<LegKey, bigint> = { base: 190n, uni: 900n };
