import { createPublicClient, createWalletClient, http, type PublicClient, type WalletClient, type Account } from "viem";
import { privateKeyToAccount, nonceManager } from "viem/accounts";
import type { Leg, Network } from "./config.js";

export type LegClients = { leg: Leg; client: PublicClient; wallet: WalletClient; account: Account };

export function legClients(leg: Leg, key: `0x${string}`): LegClients {
  const account = privateKeyToAccount(key, { nonceManager });
  return {
    leg,
    account,
    client: createPublicClient({ chain: leg.chain, transport: http(leg.rpc), pollingInterval: 50 }) as PublicClient,
    wallet: createWalletClient({ account, chain: leg.chain, transport: http(leg.rpc) }),
  };
}

export function lasnaClient(net: Network): PublicClient {
  return createPublicClient({ transport: http(net.lasnaRpc), pollingInterval: 50 }) as PublicClient;
}
