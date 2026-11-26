"use client";

import { useEffect, useId, useRef, useState } from "react";
import { connect, lastWallet, useWallet } from "@/lib/wallet";
import styles from "./ConnectButton.module.css";

/**
 * One button that stands in an action's place until a wallet is connected. With one wallet in the
 * browser it connects straight away; with several it opens a list under itself to pick from, the
 * one used last at the top.
 */
export function ConnectButton({ className, label = "Connect wallet", align = "stretch" }: { className: string; label?: string; align?: "stretch" | "end" }) {
  const wallet = useWallet();
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const list = useId();
  const busy = wallet.status === "connecting";
  const several = wallet.options.length > 1;

  useEffect(() => {
    if (!open) return;
    setLast(lastWallet());
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      wrap.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    wrap.current?.querySelector<HTMLButtonElement>(`#${CSS.escape(list)} button`)?.focus();
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open, list]);

  const pick = (id?: string) => {
    setOpen(false);
    void connect(id);
  };
  const options = [...wallet.options].sort((a, b) => Number(b.id === last) - Number(a.id === last));

  return (
    <div ref={wrap} className={styles.wrap} data-align={align}>
      <button
        type="button"
        className={className}
        onClick={() => (several ? setOpen((o) => !o) : pick())}
        disabled={busy}
        aria-expanded={several ? open : undefined}
        aria-controls={several ? list : undefined}
      >
        {busy ? "Connecting" : label}
      </button>
      {several && open ? (
        <div id={list} className={styles.panel} role="group" aria-label="Choose a wallet">
          <p className={styles.head}>Choose a wallet</p>
          <ul>
            {options.map((o) => (
              <li key={o.id}>
                <button type="button" onClick={() => pick(o.id)}>
                  {o.icon ? (
                    // eslint-disable-next-line @next/next/no-img-element -- a wallet's own data-URI icon, announced by the wallet
                    <img src={o.icon} alt="" width={28} height={28} />
                  ) : (
                    <span className={styles.blank} aria-hidden="true" />
                  )}
                  <span className={styles.name}>{o.name}</span>
                  {o.id === last ? <span className={styles.last}>Last used</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
