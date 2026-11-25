import { HUB, HUB_MODULE, LEGS, REPO, addressUrl } from "@/lib/config";
import { conditions, rescue } from "@/lib/recorded";
import styles from "./Footer.module.css";

const CONTRACTS = [
  { role: "Hub", chain: "Reactive Lasna", key: "lasna" as const, address: HUB },
  { role: "Hub module (owner functions, reads)", chain: "Reactive Lasna", key: "lasna" as const, address: HUB_MODULE },
  { role: "Vault", chain: LEGS.base.name, key: "base" as const, address: LEGS.base.spoke },
  { role: "Vault", chain: LEGS.uni.name, key: "uni" as const, address: LEGS.uni.spoke },
  { role: "Resolver (ERC-7683)", chain: LEGS.base.name, key: "base" as const, address: LEGS.base.resolver },
  { role: "Resolver (ERC-7683)", chain: LEGS.uni.name, key: "uni" as const, address: LEGS.uni.resolver },
  { role: "Rescue guard", chain: "Reactive Lasna", key: "lasna" as const, address: rescue?.guard },
  { role: "Rescue receiver", chain: LEGS.base.name, key: "base" as const, address: rescue?.receiver },
  { role: "EventTrigger", chain: "Reactive Lasna", key: "lasna" as const, address: conditions?.eventTrigger },
].filter((c) => c.address);

export function Footer() {
  return (
    <footer className={styles.foot}>
      <div className={`wrap ${styles.grid}`}>
        <div className={styles.about}>
          <span className={`track-voice ${styles.mark}`}>Clearline</span>
          <p>Payments between Base Sepolia and Unichain Sepolia that contracts on Reactive Network decide. Testnet only, unaudited.</p>
          <div className={styles.links}>
            <a href={REPO}>Source on GitHub</a>
            <a href={`${REPO}/blob/main/JUDGES.md`}>Evidence, transaction by transaction</a>
            <a href={`${REPO}/blob/main/docs/SECURITY.md`}>Security model and limits</a>
          </div>
        </div>
        <table className={styles.contracts}>
          <caption>Contracts, source-verified on Sourcify</caption>
          <tbody>
            {CONTRACTS.map((c) => (
              <tr key={`${c.role}-${c.key}`}>
                <th scope="row">{c.role}</th>
                <td>{c.chain}</td>
                <td>
                  <a className="code" href={addressUrl(c.key, c.address!)}>
                    {c.address}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </footer>
  );
}
