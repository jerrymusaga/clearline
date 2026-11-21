import { HUB, LEGS, REPO, addressUrl, type LegKey } from "@/lib/config";
import { rescue } from "@/lib/recorded";
import w from "../work.module.css";
import s from "./BuildScreen.module.css";

type Chain = LegKey | "lasna";

const source = (path: string) => `${REPO}/blob/main/${path}`;

const CONTRACTS: { role: string; chain: Chain; address?: string; does: string; path: string }[] = [
  { role: "Hub", chain: "lasna", address: HUB, does: "Tracks every order and standing order, and has a vault pay.", path: "src/ClearlineHub.sol" },
  { role: "Vault", chain: "base", address: LEGS.base.spoke, does: "Escrows on the origin, pays from its pool on the destination.", path: "src/ClearlineSpoke.sol" },
  { role: "Vault", chain: "uni", address: LEGS.uni.spoke, does: "The same contract on the other chain.", path: "src/ClearlineSpoke.sol" },
  { role: "Resolver (ERC-7683)", chain: "base", address: LEGS.base.resolver, does: "Describes an order to solvers in ERC-7683 terms.", path: "src/erc7683/ClearlineResolver.sol" },
  { role: "Resolver (ERC-7683)", chain: "uni", address: LEGS.uni.resolver, does: "The same, for orders from Unichain Sepolia.", path: "src/erc7683/ClearlineResolver.sol" },
  { role: "Rescue guard", chain: "lasna", address: rescue?.guard, does: "The first condition: watches a Morpho loan and Chainlink ETH/USD.", path: "src/rescue/RescueGuard.sol" },
  { role: "Rescue receiver", chain: "base", address: rescue?.receiver, does: "The recipient: repays the loan inside the payout.", path: "src/rescue/RescueReceiver.sol" },
];

const CHAIN_NAME: Record<Chain, string> = { lasna: "Reactive Lasna", base: LEGS.base.name, uni: LEGS.uni.name };

const INTERFACES = `// On the origin vault, by the owner
function openStanding(uint256 dstChainId, address recipient, uint256 amount,
    address condition, bytes calldata conditionData, bytes calldata payoutData)
    returns (bytes32 standingId);
function cancelStanding(bytes32 standingId);

// On the hub, by the standing order's condition, from inside its react()
function release(bytes32 standingId, uint256 amount) returns (bytes32 orderId);

// What the hub calls on your condition (250,000 gas each)
interface IClearlineCondition {
    function onArmed(bytes32 standingId, OrderLib.Standing calldata standing) external;
    function onReleaseClosed(bytes32 standingId, bytes32 orderId, bool paid, uint256 remaining) external;
    function onConfirmed(bytes32 standingId) external;
    function onDisarmed(bytes32 standingId) external;
}

// What the destination vault calls on the recipient after paying it (300,000 gas)
interface IClearlineRecipient {
    function onClearlinePayout(bytes32 orderId, uint256 amount, bytes calldata data) external;
}`;

const EXAMPLE = `contract MyCondition is AbstractReactive, IClearlineCondition {
    IClearlineHubRelease public immutable hub; // release(bytes32, uint256), as RescueGuard declares it
    bytes32 public standingId;

    function onArmed(bytes32 id, OrderLib.Standing calldata s) external {
        require(msg.sender == address(hub));
        // Check what you rely on before acting on it: recipient, destination, payout data.
        standingId = id;
    }

    function react(LogRecord calldata log) external onlySystem {
        // Your condition, read from the events you subscribed to.
        if (holds(log)) hub.release(standingId, amountFor(log)); // paid in this same transaction
    }

    function onReleaseClosed(bytes32, bytes32, bool paid, uint256 remaining) external { /* ... */ }
    function onConfirmed(bytes32) external { /* releases are accepted from now on */ }
    function onDisarmed(bytes32) external { standingId = bytes32(0); }
}`;

/** For developers and solvers: what Clearline exposes, how a condition releases money, and where
 *  every contract lives. A Read surface: plain structure, the real signatures, the real addresses. */
export function BuildScreen() {
  return (
    <>
      <section className={`wrap ${w.band}`} aria-labelledby="build-title">
        <h1 id="build-title">Build on Clearline</h1>
        <p className={w.lead}>
          Hold USDC on one chain and let a contract of your own on Reactive Network decide when it moves to the other. Clearline pays it out in the
          same Reactive transaction your contract decides in. Transfers are open to solvers through ERC-7683.
        </p>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="standing-title">
        <div className={`wrap ${s.read}`}>
          <h2 id="standing-title">Standing orders</h2>
          <p>
            A standing order is USDC escrowed in the vault on its origin chain. It names one condition contract on Reactive Network, the only
            contract that can release it, and a recipient on the other chain. Rescue is the first condition built this way.
          </p>
          <ol className={s.how}>
            <li>
              <h3>Open</h3>
              <p>
                The owner calls <code className="code">openStanding</code> on the origin vault. The vault escrows the amount, the hub starts
                tracking the order, and it calls your condition&rsquo;s <code className="code">onArmed</code>. The route&rsquo;s fee is fixed at
                this moment.
              </p>
            </li>
            <li>
              <h3>Release</h3>
              <p>
                From inside its <code className="code">react()</code>, your condition calls <code className="code">hub.release(standingId, amount)</code>.
                The payout callback goes out in that same Lasna transaction, so the recipient is paid about two seconds after the event your
                condition reacted to. A release is allowed once the hub has confirmed the escrow on its origin, after{" "}
                <code className="code">finalityDelay</code> (about 60 s), and it calls <code className="code">onConfirmed</code> then. So a release
                needs no instant budget, and nothing a reorg removed is ever paid.
              </p>
            </li>
            <li>
              <h3>Pay and call</h3>
              <p>
                The destination vault pays the recipient from its pool. When the order carries payout data, the vault then calls{" "}
                <code className="code">onClearlinePayout</code> with it; the payment stands even if that call reverts. A part the destination cannot
                pay within five minutes comes back to the order, and <code className="code">onReleaseClosed</code> says so.
              </p>
            </li>
            <li>
              <h3>Cancel</h3>
              <p>
                The owner calls <code className="code">cancelStanding</code> on the origin. The hub calls <code className="code">onDisarmed</code>{" "}
                and refunds whatever was never released.
              </p>
            </li>
          </ol>

          <h3 className={s.sub}>The calls</h3>
          <pre className={s.code}>
            <code>{INTERFACES}</code>
          </pre>

          <h3 className={s.sub}>A condition, at its smallest</h3>
          <p>
            A sketch of the shape. <a href={source("src/rescue/RescueGuard.sol")}>RescueGuard</a> is the full one: it mirrors a Morpho market and a
            Chainlink feed from their events and releases what brings a loan back to its target.
          </p>
          <pre className={s.code}>
            <code>{EXAMPLE}</code>
          </pre>

          <h3 className={s.sub}>Limits</h3>
          <table className={`${w.table} ${s.limits}`}>
            <tbody>
              <tr>
                <th scope="row">Condition and payout data</th>
                <td>512 bytes each</td>
              </tr>
              <tr>
                <th scope="row">Gas for each call to your condition</th>
                <td>250,000</td>
              </tr>
              <tr>
                <th scope="row">Gas for the recipient&rsquo;s callback</th>
                <td>300,000</td>
              </tr>
              <tr>
                <th scope="row">A released part, if the destination cannot pay it</th>
                <td>returns to the order after 5 minutes</td>
              </tr>
              <tr>
                <th scope="row">Who can release</th>
                <td>only the condition the order names</td>
              </tr>
              <tr>
                <th scope="row">Solvers</th>
                <td>cannot fill a released part</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="solvers-title">
        <div className={`wrap ${s.read}`}>
          <h2 id="solvers-title">Solvers</h2>
          <p>
            Any transfer the pool holds back can be paid by a solver with its own USDC. Call <code className="code">fill(order, repayTo)</code> on the
            destination vault; when the hub sees the fill, it releases the order&rsquo;s escrow on the origin to <code className="code">repayTo</code>,
            two seconds after the fill in the recorded run. Each vault has a resolver that describes its orders in ERC-7683 terms.
          </p>
        </div>
      </section>

      <section className={`sheet ${w.work}`} aria-labelledby="contracts-title">
        <div className="wrap">
          <h2 id="contracts-title">Contracts</h2>
          <p className={w.note}>Testnet only, unaudited. Every one is source-verified on Sourcify.</p>
          <div className={w.scroll} style={{ marginTop: "1rem" }}>
            <table className={w.table}>
              <thead>
                <tr>
                  <th scope="col">Contract</th>
                  <th scope="col">Chain</th>
                  <th scope="col">Address</th>
                  <th scope="col">What it does</th>
                </tr>
              </thead>
              <tbody>
                {CONTRACTS.filter((c) => c.address).map((c) => (
                  <tr key={`${c.role}-${c.chain}`}>
                    <th scope="row">
                      <a href={source(c.path)}>{c.role}</a>
                    </th>
                    <td>{CHAIN_NAME[c.chain]}</td>
                    <td>
                      <a className="code" href={addressUrl(c.chain, c.address!)}>
                        {c.address}
                      </a>
                    </td>
                    <td>{c.does}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </>
  );
}
