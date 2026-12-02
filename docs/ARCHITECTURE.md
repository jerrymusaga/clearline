# Architecture

Clearline is three kinds of contract on three networks. A vault on each of Base Sepolia and Unichain
Sepolia holds USDC; one hub on Reactive Lasna watches both vaults and tells them what to do; condition
contracts on Lasna decide when money held for later is released.

| Contract | Network | Job |
|---|---|---|
| [`ClearlineSpoke`](../src/ClearlineSpoke.sol) (the vault) | Base Sepolia, Unichain Sepolia | Takes deposits into escrow, pays out from its pool, holds LP liquidity, accepts callbacks only from its chain's callback proxy and only from the hub |
| [`ClearlineHub`](../src/ClearlineHub.sol) + [`ClearlineHubModule`](../src/ClearlineHubModule.sol) | Reactive Lasna | Reacts to every vault event; keeps one set of books for both chains (free, committed and reserved liquidity, LP shares); requests every payout, settlement and refund; prices routes by scarcity; releases standing orders when their condition says so |
| [`EventTrigger`](../src/conditions/EventTrigger.sol) | Reactive Lasna | A condition anyone can name: pays or refunds an order when one event's field passes a test ([docs/EVENT-TRIGGER.md](EVENT-TRIGGER.md)) |
| [`RescueGuard`](../src/rescue/RescueGuard.sol) | Reactive Lasna | A condition that keeps its own copy of a Morpho Blue market and of Chainlink's ETH/USD, and releases what brings a loan back over its line |
| [`RescueReceiver`](../src/rescue/RescueReceiver.sol), [`SwapOnArrival`](../src/receivers/SwapOnArrival.sol) | Base Sepolia | Recipients called on arrival: repay a Morpho loan, or swap on Uniswap v4, inside the payout's transaction |
| [`ClearlineResolver`](../src/erc7683/ClearlineResolver.sol) | Base Sepolia, Unichain Sepolia | Describes any order as an ERC-7683 fill, so a solver can pay one the pool holds back |

## One transfer, step by step

```mermaid
sequenceDiagram
    autonumber
    participant U as Sender
    participant O as Vault on the origin
    participant H as ClearlineHub (Lasna)
    participant D as Vault on the destination
    U->>O: open(dst, recipient, amount, deadline)
    O-->>H: OrderOpened (Reactive delivers the event)
    H->>D: callback: deliver(order) (same Lasna transaction)
    D-->>U: USDC paid from the destination's pool
    D-->>H: Delivered
    H->>O: callback: settle(order)
    O-->>O: escrow joins the origin's pool
```

Steps 2 and 3 are one Lasna transaction: the hub reacts to the deposit and requests the payout in the
same block. That is why a transfer costs one Reactive block plus one destination block.

## The life of an order

The hub moves every order through these stages (the `Stage` enum in
[`ClearlineHubBase`](../src/ClearlineHubBase.sol)); every move sends a callback and emits
`StageChanged(orderId, stage, attempt)`.

```mermaid
stateDiagram-v2
    [*] --> Delivering: within the instant allowance
    [*] --> Delayed: over the instant allowance
    Delayed --> Confirming: after finalityDelay, ask the origin
    Confirming --> Delivering: the escrow is still there
    Confirming --> Dropped: the escrow is gone (nothing was paid)
    Delivering --> Settling: paid on the destination
    Delivering --> Queued: the destination's pool is short
    Queued --> Settling: liquidity arrives, paid
    Queued --> Expiring: the deadline passes unpaid
    Expiring --> Refunding
    Refunding --> Refunded: refunded in full on the origin
    Settling --> Settled: the escrow joins the origin's pool
    Settled --> [*]
    Refunded --> [*]
    Dropped --> [*]
```

A solver can also fill an order the pool holds back; the hub then settles the escrow to the solver.
If the origin ever reports no escrow for an order the destination already paid (a reorg), the order is
written off across all LP shares and instant payouts from that chain stop until the owner resumes them.

On the v6 contracts, every one of the orders so far has ended, along the paths above
([`npm run callbacks`](../harness/src/callbacks.ts) prints them).

## Money held for later: standing orders

```mermaid
sequenceDiagram
    autonumber
    participant W as Owner
    participant O as Vault on the origin
    participant H as ClearlineHub (Lasna)
    participant C as Condition (Lasna)
    participant D as Vault on the destination
    W->>O: openStanding(dst, recipient, amount, condition, conditionData, payoutData, lockedUntil)
    O-->>H: StandingOpened
    H->>C: onArmed (the rule)
    H->>O: after finalityDelay: confirm the escrow
    O-->>H: Confirmed
    H->>C: onConfirmed: the condition starts listening
    Note over C: an event on any chain Reactive watches
    C->>H: release(standingId, amount) from inside its own react()
    H->>D: callback: deliverWithData (same Lasna transaction)
    D-->>D: pays the recipient, then calls it with payoutData
```

The condition can also end the order with `refundRest`, and the owner can cancel after `lockedUntil`;
either way, whatever was never released goes back to the owner.

## Liquidity providers

An LP deposits on either chain and holds shares on the hub. A withdrawal is paid at once if the chain
has free USDC, and otherwise waits in that chain's line, first come first served, until a reaction frees
liquidity there: an LP deposit, or a transfer's escrow settling. Liquidity promised to orders in flight
is never paid to an LP.

## Where the decision runs

Every decision runs in a `react()` on Lasna, under Reactive's 900k gas cap. The rules that follow
from that (bounded loops, crons only while needed, re-sendable callbacks, what happens when a contract
runs out of lREACT) are in [docs/REACTIVE-NOTES.md](REACTIVE-NOTES.md) and
[docs/CONDITIONS.md](CONDITIONS.md).
