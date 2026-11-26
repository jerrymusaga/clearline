import { HUB, LEGS, REPO, addressUrl, txUrl, type LegKey } from "@/lib/config";
import { conditions, rescue, type TriggerRun } from "@/lib/recorded";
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
  { role: "EventTrigger", chain: "lasna", address: conditions?.eventTrigger, does: "A condition anyone can name: pays or refunds on one event.", path: "src/conditions/EventTrigger.sol" },
  { role: "ScheduledPayout", chain: "lasna", address: conditions?.scheduledPayout, does: "The example condition: pays in parts on a schedule.", path: "src/examples/ScheduledPayout.sol" },
  { role: "Demo market", chain: "base", address: conditions?.market ?? undefined, does: "A testnet market whose results EventTrigger demos act on.", path: "src/examples/DemoMarket.sol" },
];

const CHAIN_NAME: Record<Chain, string> = { lasna: "Reactive Lasna", base: LEGS.base.name, uni: LEGS.uni.name };

const INTERFACES = `// On the origin vault, by the owner
function openStanding(uint256 dstChainId, address recipient, uint256 amount,
    address condition, bytes calldata conditionData, bytes calldata payoutData,
    uint64 lockedUntil) // the owner cannot cancel before this; 0 for no lock
    returns (bytes32 standingId);
function cancelStanding(bytes32 standingId);

// On the hub, by the standing order's condition, from inside its react()
function release(bytes32 standingId, uint256 amount) returns (bytes32 orderId);
function refundRest(bytes32 standingId); // end it: what was not released goes back to the owner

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

const EXAMPLE = `// Pays a standing order out in equal parts on a schedule: payroll, vesting, recurring payments.
// conditionData = abi.encode(uint128 part, uint64 every)
contract ScheduledPayout is AbstractReactive, IClearlineCondition {
    function onArmed(bytes32 id, OrderLib.Standing calldata s) external onlyHub {
        (uint128 part, uint64 every) = abi.decode(s.conditionData, (uint128, uint64));
        plans[id] = Plan(part, uint128(s.amount), every, 0, false);
    }

    function onConfirmed(bytes32 id) external onlyHub {
        plans[id].live = true; // the escrow is final: start paying
        plans[id].next = uint64(block.timestamp);
        _add(id); // into the list of plans with something left; the first one subscribes to the cron
    }

    function react(LogRecord calldata log) external onlySystem {
        if (log.contractAddress != CRON_SOURCE || log.topic0 != cronTopic) return;
        for (uint256 i; i < due.length; ++i) { // at most 32: one tick's work stays bounded
            Plan storage p = plans[due[i]];
            if (block.timestamp < p.next) continue;
            uint256 amount = p.part < p.left ? p.part : p.left;
            p.next += p.every;
            // paid on the other chain by the callback this same transaction requests
            try IClearlineRelease(hub).release(due[i], amount) {
                p.left -= uint128(amount);
                if (p.left == 0) _remove(due[i]); // the last plan out unsubscribes: no idle cron fees
            } catch {}
            return;
        }
    }

    function onReleaseClosed(bytes32 id, bytes32, bool, uint256 remaining) external onlyHub { /* a returned part is paid again */ }
    function onDisarmed(bytes32 id) external onlyHub { plans[id].live = false; _remove(id); }
}

// Open one: 300 USDC on Unichain, paid to a recipient on Base as 100 USDC every hour
spokeUni.openStanding(BASE, recipient, 300e6, address(scheduledPayout), abi.encode(uint128(100e6), uint64(1 hours)), "", 0);`;

const RULE = `// Pay 100 USDC on Base if market 7 resolves YES; give it back to the owner if it resolves NO.
EventTrigger.Rule memory rule = EventTrigger.Rule({
    chainId: 84532,                          // the event is on Base Sepolia
    emitter: market,                         // and only this contract's counts
    topic0: uint256(Resolved.selector),      // Resolved(uint256 indexed marketId, uint256 outcome)
    topic1: 7,                               // market 7 only
    field: 4,                                // test data word 0, the outcome...
    op: EQ, value: YES,                      // ...against YES
    refundOtherwise: true,                   // any other outcome refunds
    fromBlock: baseBlockNow                  // ignore anything older
});
spokeUni.openStanding(BASE, recipient, 100e6, eventTrigger, abi.encode(rule), "", lockedUntil);

// Or a price: pay when Chainlink ETH/USD falls under 2,000 (the answer is AnswerUpdated's topic1)
//   emitter: aggregator, topic1: ANY, field: 1, op: SLT, value: 2000e8, refundOtherwise: false`;

function runLine(r: TriggerRun) {
  const timed =
    r.baseBlocks !== null ? `${r.baseBlocks} Base blocks (${(r.baseBlocks * 0.2).toFixed(1)} s)` : r.seconds !== null ? `${r.seconds} s` : null;
  if (r.mode === "price") {
    return { what: `Chainlink ETH/USD went above $${Number(r.line).toFixed(2)}`, result: `paid ${r.amount} USDC on Base`, timed };
  }
  return r.outcome === "yes"
    ? { what: "The market resolved YES", result: `paid ${r.amount} USDC on Base`, timed }
    : { what: "The market resolved NO", result: `${r.amount} USDC back to the owner on Unichain`, timed };
}

const AGENT = `// 1. What the recipient gets, fixed as the minimum (if the fee moves first, the open reverts)
const [amountOut] = await src.readContract({ address: vault, abi, functionName: "quote", args: [dstChainId, amount] });

// 2. Approve exactly the amount, then open the transfer
await wallet.writeContract({ address: usdc, abi: erc20, functionName: "approve", args: [vault, amount] });
const hash = await wallet.writeContract({ address: vault, abi, functionName: "openAtLeast",
  args: [dstChainId, recipient, amount, deadline, amountOut] });

// 3. Listen for the outcome. There is nothing else to do: Reactive Network drives the rest,
//    and the vault either pays in seconds or refunds the full amount after the deadline.
dst.watchContractEvent({ address: dstVault, abi, eventName: "Delivered", args: { orderId }, onLogs: done });`;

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

      {conditions ? (
        <section className={`sheet ${w.work}`} aria-labelledby="trigger-title">
          <div className={`wrap ${s.read}`}>
            <h2 id="trigger-title">Pay on an event</h2>
            <p>
              <a href={source("src/conditions/EventTrigger.sol")}>EventTrigger</a> is a condition already on Lasna that any standing order can name, so
              paying on an event needs no contract of your own. The rule goes in <code className="code">conditionData</code>: which contract&rsquo;s
              event to wait for, and one value in it to test. If the test passes, the whole order is paid to the recipient. If it fails, the order
              waits for the next event, or is refunded to the owner. Lock the order so the owner cannot pull out before the result.
            </p>
            <p>
              To try it with your own wallet, open <a href="/when">Pay when</a>: pay someone on Base when Chainlink&rsquo;s ETH/USD price on Base
              crosses a line you set.
            </p>
            {conditions.triggerRuns.length > 0 ? (
              <>
                <h3 className={s.sub}>Live on testnet</h3>
                <table className={`${w.table} ${s.limits}`}>
                  <tbody>
                    {conditions.triggerRuns.map((r) => {
                      const l = runLine(r);
                      return (
                        <tr key={r.outcomeTx}>
                          <th scope="row">
                            <a href={txUrl("base", r.event)}>{l.what}</a>
                          </th>
                          <td>
                            <a href={txUrl(r.outcomeChain, r.outcomeTx)}>{l.result}</a>
                            {l.timed ? `, ${l.timed} later` : ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </>
            ) : null}
            <h3 className={s.sub}>The rule</h3>
            <pre className={s.code}>
              <code>{RULE}</code>
            </pre>
            <p>
              The rule&rsquo;s fields, its limits and what it trusts are in <a href={source("docs/EVENT-TRIGGER.md")}>docs/EVENT-TRIGGER.md</a>. To write a
              condition of your own, start with <a href={source("docs/CONDITIONS.md")}>docs/CONDITIONS.md</a>.
            </p>
          </div>
        </section>
      ) : null}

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
              <h3>Cancel or refund</h3>
              <p>
                The owner calls <code className="code">cancelStanding</code> on the origin, once the order&rsquo;s lock has passed. Or the
                condition ends the order itself with <code className="code">hub.refundRest(standingId)</code>. Either way the hub calls{" "}
                <code className="code">onDisarmed</code> and refunds whatever was never released. A lock lets a recipient rely on the escrow: the
                owner cannot pull out before a result is in.
              </p>
            </li>
          </ol>

          <h3 className={s.sub}>The calls</h3>
          <pre className={s.code}>
            <code>{INTERFACES}</code>
          </pre>

          <h3 className={s.sub}>A complete condition: pay on a schedule</h3>
          <p>
            <a href={source("src/examples/ScheduledPayout.sol")}>ScheduledPayout</a> is a working condition in about 60 lines, shortened here. Its{" "}
            <a href={source("test/ScheduledPayout.t.sol")}>tests</a> escrow 300 USDC on Unichain and pay it to Base as 100 USDC an hour, and stop when
            the owner cancels. <a href={source("src/rescue/RescueGuard.sol")}>RescueGuard</a> is the larger one: it mirrors a Morpho market and a
            Chainlink feed from their events and releases what brings a loan back to its target.
          </p>
          <pre className={s.code}>
            <code>{EXAMPLE}</code>
          </pre>
          <p>
            It runs on Lasna (<a href="https://lasna.reactscan.net/address/0xbA34d09dDFb73351201E4410DD9F8475822bc905">contract</a>). A live plan:
            3 USDC escrowed on Unichain Sepolia (<a href="https://sepolia.uniscan.xyz/tx/0x257f5ce35560934087ba053a43efeab239d2cd94c5c8a48bbc36ada35619c2fd">opened</a>),
            paid to Base Sepolia as 1 USDC every 20 minutes. The condition listens to a cron that ticks about every 18 minutes, so each part
            goes out at the first tick after it falls due, and each reached Base 1 s after its release (
            <a href="https://sepolia.basescan.org/tx/0x44e8e9c32d74a4567435ebde636720f22222258e9ca5b990df8d315d5f5717fb">part 1</a>,{" "}
            <a href="https://sepolia.basescan.org/tx/0xb7a8f49f8761a21d01a2c8422c8835b3081a312a672618342e0e6dbe44c2507c">part 2</a>,{" "}
            <a href="https://sepolia.basescan.org/tx/0x5c4f17a23fc4b7157c58dbdde6d40999f39fe8ed59ddf3cf310d8bc126ea6771">part 3</a>). No one sent a
            transaction after the first.
          </p>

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


      <section className={`sheet ${w.work}`} aria-labelledby="agents-title">
        <div className="wrap">
          <h2 id="agents-title">For agents</h2>
          <p>
            An agent that moves money usually has to stay online: retry what failed, poll a relayer, watch a loan. On Clearline it sends one
            transaction and listens. The vault on the other chain pays in seconds, or the origin refunds the full amount after the deadline, and
            Reactive Network does the watching. To pay only when something happens, the agent opens a standing order and goes offline; its
            condition releases it.
          </p>
          <pre className={s.code}>
            <code>{AGENT}</code>
          </pre>
          <p>
            The whole script is <a href={source("harness/src/agent.ts")}>harness/src/agent.ts</a> (<code className="code">npm run agent</code>). A
            run on testnet: 2 USDC opened on Base Sepolia (
            <a href="https://sepolia.basescan.org/tx/0x1f1d8eba58eeb3a5cfbd85f9ace3c5175048b12117635d5267d679c26162b894">transaction</a>), paid on
            Unichain Sepolia 3 s after the deposit&rsquo;s block (
            <a href="https://sepolia.uniscan.xyz/tx/0x75ed36db9ffd13834c05af15013b91a17dc3fd09b13820eb1e62916124b28aea">transaction</a>).
          </p>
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

      <section className={`sheet ${w.work}`} aria-labelledby="asks-title">
        <div className={`wrap ${s.read}`}>
          <h2 id="asks-title">What we would ask of Reactive Network</h2>
          <p>
            Five changes that would have removed code from Clearline or saved lREACT. Each comes from something that happened to us on testnet,
            written up in <a href={source("docs/REACTIVE-NOTES.md")}>REACTIVE-NOTES.md</a>.
          </p>
          <ol>
            <li>Warn a contract before it falls into debt, or hold the events it misses. Our hub once missed 16 hours of them.</li>
            <li>Let a reactive contract read its own balance, so it can stop following a feed before funds run out.</li>
            <li>Ranges in subscriptions. &ldquo;Under 1,600&rdquo; today means paying for every price update, about 0.8 lREACT an hour.</li>
            <li>A spend cap per subscription, so a stuck cron can&rsquo;t drain a contract into debt.</li>
            <li>The origin block&rsquo;s timestamp and finality in each event, so a condition can reason about when, and how safely, it happened.</li>
          </ol>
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
