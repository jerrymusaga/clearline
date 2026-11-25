# Writing a condition

A condition is a reactive contract on Reactive Lasna that decides when a standing order pays. The
hub does the rest: it holds the books, confirms the escrow, asks a vault to pay, retries and
refunds. This page is what we learned writing three conditions: `RescueGuard`, `ScheduledPayout`
and `EventTrigger`. If what you need is "pay when this event happens", use
[EventTrigger](EVENT-TRIGGER.md) and write no contract at all.

## The interface

```solidity
interface IClearlineCondition {
    function onArmed(bytes32 standingId, OrderLib.Standing calldata standing) external;
    function onConfirmed(bytes32 standingId) external;
    function onReleaseClosed(bytes32 standingId, bytes32 orderId, bool paid, uint256 remaining) external;
    function onDisarmed(bytes32 standingId) external;
}
```

From your own `react()`, you call the hub:

```solidity
hub.release(standingId, amount);   // pay `amount` to the order's recipient on the other chain
hub.refundRest(standingId);        // end the order; what was not released goes back to the owner
```

## The order of events

1. **`onArmed`**: someone opened an order that names your contract. Check it (below) and keep what
   you need. Nothing can be released yet.
2. **`onConfirmed`**: about 60 s later, the origin vault confirmed the escrow is still there.
   `release` and `refundRest` work from now on.
3. **`release`** from your `react()`: the hub requests the payout callback in the same Lasna
   transaction, so the recipient is paid in the destination's next block or two.
4. **`onReleaseClosed`**: the part was paid, or the destination could not pay it within five minutes
   and it came back (`paid = false`). `remaining` is what you can still release.
5. **`onDisarmed`**: the owner cancelled, the escrow was gone at confirmation, or you called
   `refundRest`. Stop acting on the order.

## Rules the hub enforces on you

- **Each notification gets 250,000 gas, and a revert is ignored.** If `onArmed` runs out of gas, you
  simply never hear about the order. Measure it (`test_armingFitsTheHubsGasCap`). EventTrigger's
  costliest arming is 167,000 gas in our simulator. A subscription costs about 10,000 on Lasna
  (from `eth_estimateGas`) against the simulator's 44,000, so it should be lower there.
- **No `release` or `refundRest` inside a notification.** They revert with `NotReleasable`. Record
  what to do and do it in your next `react()`, on an event or a cron tick.
- **Only you can release the order, and only to its recipient.** You decide when and how much,
  never where.

## Rules Reactive enforces on you

- **A reaction has 900,000 gas.** `hub.release` costs about 386,000 of it. So a reaction can make
  one release, maybe two, after your own work. EventTrigger calls `release` with a fixed 550,000 and
  only when that much is left; the rest go out on following cron ticks. Calling it without a gas
  limit risks an out-of-gas revert that undoes everything the reaction decided.
- **Bound every loop.** A loop over every order you have ever seen eventually exceeds the cap, and
  from then on your contract stops for everyone. Keep a list of only the orders still live, remove
  them as they finish, and cap its length. Our first ScheduledPayout looped over every order ever
  armed; it now keeps at most 32 live ones.
- **Every reaction is billed, including cron ticks with nothing to do.** Subscribe to a cron only
  while something waits, and unsubscribe when the last one is done. ScheduledPayout's first version
  kept its cron after its last payout.
- **A contract in debt receives nothing, and what it missed is not sent later.** Keep your
  contract's lREACT balance above zero. The hub can re-send what it sent; your contract's own
  events cannot be replayed.

## Checks in `onArmed`

- **Decode defensively.** `abi.decode` reverts on short data, and a revert there means you never
  see the order. Check the length first, or decode into `uint256` words and range-check them, as
  `EventTrigger.parse` does.
- **Check what you will rely on**: the recipient (RescueGuard requires its own receiver), the
  destination chain, the payout data.
- **Refuse in a way that gives the money back.** If you cannot serve an order (bad data, no room),
  remember it and call `refundRest` once it is confirmed. Otherwise a locked order sits in escrow
  until its lock passes.

## Events arrive before they are final

Reactive delivers an origin chain's event once its validators see it, before that chain finalizes
the block. Your condition can act on it at once, which is what makes a payout take about two
seconds. If you act on an event that is later reorganized away, the payout stands. The escrow you
pay from is always confirmed first; the event that decided is not. Decide what that means for your
condition: for a large amount, wait for a later event or a cron tick past the origin's finality.

## Locks

`openStanding` takes `lockedUntil`. Before it, the owner cannot cancel. Use it when the recipient
must be able to count on the escrow, such as a bet or a payment on delivery. Rescue uses no lock, so a
borrower can always take their reserve back. Your condition can still end a locked order with
`refundRest`.

## Testing

`test/utils/ReactiveSim.sol` runs the hub, both vaults and the network in one EVM. Push your
contract onto `otherReactors` and it receives the events it subscribed to and cron ticks from
`_tickAll`. Every reaction runs under the 900,000 cap, so a test that exceeds it fails.
`test/EventTrigger.t.sol` and `test/ScheduledPayout.t.sol` are worked examples.
