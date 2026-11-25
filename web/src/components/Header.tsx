"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { shortHash } from "@/lib/format";
import { useRoute } from "@/lib/route";
import { connect, disconnect, useWallet } from "@/lib/wallet";
import styles from "./Header.module.css";

const LINKS = [
  { href: "/send", label: "Send" },
  { href: "/when", label: "Pay when" },
  { href: "/rescue", label: "Rescue" },
  { href: "/pool", label: "Pool" },
  { href: "/results", label: "Proof" },
  { href: "/build", label: "Build" },
];

const STATUS_TEXT = { open: "Transfers live", low: "Transfers live, funds low", closed: "Transfers paused", loading: "Checking transfers" };

export function Header() {
  const path = usePathname();
  const route = useRoute();
  const wallet = useWallet();
  const status = route.state?.status ?? "loading";

  return (
    <header className="wrap">
      <div className={styles.bar}>
        <Link href="/" className={`track-voice ${styles.mark}`} aria-label="Clearline, home">
          Clearline
        </Link>
        <nav className={styles.nav} aria-label="Main">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href} aria-current={path === link.href ? "page" : undefined}>
              {link.label}
            </Link>
          ))}
        </nav>
        <div className={styles.side}>
          <span className={styles.status} role="status" title={route.state?.reason ?? route.error}>
            <span className={styles.lamp} data-status={status} aria-hidden="true" />
            {STATUS_TEXT[status]}
          </span>
          {wallet.status === "connected" && wallet.address ? (
            <button type="button" className={styles.wallet} onClick={disconnect} title="Disconnect this wallet">
              <span className="code">{shortHash(wallet.address)}</span>
              <span className="visually-hidden">, disconnect</span>
            </button>
          ) : (
            <button type="button" className={styles.wallet} onClick={() => void connect()} disabled={wallet.status === "connecting"}>
              {wallet.status === "connecting" ? "Connecting" : "Connect wallet"}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
