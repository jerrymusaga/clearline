"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import { erc20Abi } from "./abi";
import { clients } from "./clients";
import { LEGS, type LegKey } from "./config";

export type Balances = { usdc?: bigint; gas?: bigint };

/** The connected wallet's USDC and ETH on `chain`, refreshed every 8 s and after `bump` changes. */
export function useBalances(address: Address | undefined, chain: LegKey, bump: unknown = 0): Balances {
  const [balances, setBalances] = useState<Balances>({});
  useEffect(() => {
    if (!address) {
      setBalances({});
      return;
    }
    let live = true;
    const read = async () => {
      try {
        const [usdc, gas] = await Promise.all([
          clients[chain].readContract({ address: LEGS[chain].usdc, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
          clients[chain].getBalance({ address }),
        ]);
        if (live) setBalances({ usdc, gas });
      } catch {
        // Keep the last reading; the next one may succeed.
      }
    };
    void read();
    const timer = setInterval(read, 8_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [address, chain, bump]);
  return balances;
}
