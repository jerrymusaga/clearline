# EventTrigger

`src/conditions/EventTrigger.sol` is a condition contract on Reactive Lasna that any standing
order can name. It waits for one event, emitted by one contract, and tests one value in it. If the
test passes, it pays the whole order to the recipient on the other chain. If the test fails, it
either keeps waiting or refunds the whole order to the owner. Opening such an order takes no
reactive code: the rule goes in `conditionData`.

```solidity
spokeUni.openStanding(
    BASE,                      // paid on Base Sepolia
    recipient,
    100e6,                     // 100 USDC escrowed on Unichain Sepolia
    eventTrigger,
    abi.encode(rule),          // EventTrigger.Rule, below
    "",                        // or payout data for the recipient's onClearlinePayout
    uint64(block.timestamp + 7 days) // the owner cannot cancel before this
);
```

## The rule

| Field | Meaning |
|---|---|
| `chainId` | Chain the event is emitted on |
| `emitter` | The only contract whose event counts |
| `topic0` | The event's signature hash. Required; `ANY` is refused |
| `topic1` | The value the event's first indexed field must have, or `ANY` |
| `field` | The value tested: 1 to 3 for `topic1` to `topic3`, `4 + i` for data word `i` |
| `op` | `EQ`, `NE`, `LT`, `GT`, or `SLT` and `SGT` for signed values |
| `value` | What `field` is compared with |
| `refundOtherwise` | `true`: an event that fails the test refunds the order. `false`: it is ignored |
| `fromBlock` | Events in earlier blocks of `chainId` are ignored |

A rule that does not decode, or names no event, is refused. The order is then refunded as soon as
its escrow is confirmed, even if it is locked.

## Examples

**A result.** Pay if market 7 resolves YES, refund if it resolves anything else:
`Resolved(uint256 indexed marketId, uint256 outcome)`, `topic1 = 7`, `field = 4`, `op = EQ`,
`value = YES`, `refundOtherwise = true`.

**A price.** Pay when ETH/USD falls under 2,000: Chainlink's
`AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)` on the
aggregator, `topic1 = ANY`, `field = 1`, `op = SLT`, `value = 2000e8`, `refundOtherwise = false`.

**A delivery.** Pay when a contract emits `Delivered(uint256 indexed shipmentId)` for shipment
42: `topic1 = 42`, `field = 1`, `op = EQ`, `value = 42`. Lock the order until the delivery date,
so that if it never comes, the owner can cancel after the date.

**An event on a third chain.** `chainId` is any chain Reactive Network watches, not only Base and
Unichain. On testnet a market resolved YES on Ethereum Sepolia, and an escrow on Unichain was paid
on Base 2 s after the Ethereum block.

**A payment that sets off the next.** A Clearline vault's own payouts are events too. Pay Carol
when Base's vault pays Bob: `Delivered(bytes32 indexed orderId, address indexed recipient,
uint256 amountOut, address filler)` on the Base vault, `topic1 = ANY`, `field = 2`, `op = EQ`,
`value = Bob`. On testnet, one market result on Ethereum Sepolia paid Bob on Base, and Bob's payment
arriving paid Carol on Unichain 2 s later. Use a recipient address that only this flow pays, or any
payment to it will set off the next step. Both runs are in [JUDGES.md](../JUDGES.md).

## The lock

`lockedUntil` stops the owner from cancelling before that time, at most one year ahead. Without it,
an owner could cancel a bet the moment the result went against them, before Reactive delivered the
event. The condition can still refund a locked order through `ClearlineHub.refundRest`. 0 means
no lock, which is what Rescue uses.

## What it trusts

- **The emitter.** Anyone can deploy a contract that emits an event with the same signature, so a
  rule always names the emitting contract. Choose one whose events you trust.
- **Unconfirmed events.** Reactive delivers an event once its validators see it, before the origin
  chain finalizes it. EventTrigger acts on it at once; that is what makes the payout take about two
  seconds. If the event's block were reorganized away afterwards, the payout would stand. The
  escrow itself is always confirmed before anything is paid.

## Limits

- **One filter per order.** A filter is the chain, emitter, event and `topic1`. At most 8 orders
  wait on one filter; a ninth is refunded once its escrow is confirmed. One event can match two
  filters (its own `topic1`, and `ANY`), so it decides at most 16 orders.
- **Gas.** The reaction that decides 16 orders uses 524,000 of Reactive's 900,000. A release costs
  the hub about 386,000, so one goes out in the event's own reaction and the rest follow, one per
  block, on a cron EventTrigger subscribes to only while orders wait to be sent.
- **Subscriptions.** EventTrigger subscribes to a filter when its first order arrives and
  unsubscribes when its event leaves nothing waiting. A filter emptied by cancelling is dropped the
  next time its event arrives.
- **Funding.** Its reactions are paid from its own lREACT balance on Lasna, which we fund.

## Tests

`test/EventTrigger.t.sol` covers the paths above, plus one event deciding two full filters, a
payout Base could not make being sent again, and the owner cancelling after the lock while a
payout waits.
