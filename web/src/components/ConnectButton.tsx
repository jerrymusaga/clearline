"use client";

import { connect, useWallet } from "@/lib/wallet";

/** Stands in an action's place until a wallet is connected; with several wallets, one per wallet. */
export function ConnectButton({ className, label = "Connect wallet" }: { className: string; label?: string }) {
  const wallet = useWallet();
  const busy = wallet.status === "connecting";
  const options = wallet.options.length > 1 ? wallet.options : [undefined];
  return (
    <>
      {options.map((option) => (
        <button key={option?.id ?? "any"} type="button" className={className} onClick={() => void connect(option?.id)} disabled={busy}>
          {busy ? "Connecting" : option ? `Connect ${option.name}` : label}
        </button>
      ))}
    </>
  );
}
