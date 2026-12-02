# Auction rules

These rules are enforced by the server. The captain app and projector show the same calculations, but only the server decides whether a bid counts.

## Money

- All money is **virtual auction points**. Nobody pays anything.
- An event can show amounts as "virtual INR" (points × a display rate). This only changes how numbers look; the rules always use whole points.

## Bidding

| Rule | Detail |
|---|---|
| First bid | Exactly the player's **base price** |
| Next bids | Current highest bid **+ increment** |
| Fixed increment | Default **+50** points |
| Increment bands (optional) | The band with the largest "from amount" that is ≤ the current highest bid sets the increment. Below the first band the fixed increment applies. Example: bands 200→+100, 500→+250: 100 → 150 → 200 → 300 → 400 → 500 → 750 |
| Jump bids (on by default) | Captains may bid the next amount **or any higher amount in steps of the fixed increment** (e.g. next 250 → 300, 400, 1,000), up to their maximum legal bid. Off-step amounts (e.g. 375 with a 50 step) and amounts above the team's budget are rejected. Admins can switch this off per event (Auctions → Bidding & budget rules → *Allow jump bids*); then only the exact next amount is accepted |
| Price changes while choosing | If another team bids first, the captain's choice resets to the new minimum and a bid based on the old price is rejected as stale, so nobody pays more than they saw |
| First valid bid wins ties | If two captains press at the same moment, the first bid the database commits leads; the other is rejected and sees the new price |

A captain **cannot bid** when:

- their team already holds the highest bid;
- their squad is full (maximum squad size reached);
- the next amount is more than their available funds (see reservation below);
- the event is paused, in a recovery pause, or no player is up;
- time has run out;
- their device is offline or still synchronising (nothing is queued offline).

The reason is shown under the bid button.

## Timer

- Default **30 seconds** per player.
- **Anti-sniping (on by default):** a valid bid with **5 seconds or less** remaining resets the remaining time to **10 seconds**. It never shortens the clock.
- **Pause** freezes the clock; **resume** continues with the time that was left (at least 1 second when the timer decides; when the event waits for the auctioneer, a lot whose time had run out stays closed).
- The admin can **add time** (+10 s / +30 s) while live or paused.
- After an unexpected server restart the auction is put into a **recovery pause**. Nothing is sold during the interruption; on resume the lot gets at least 10 seconds.

## Settlement

**Timer end waits for the auctioneer** (event setting, **on** by default). When the timer runs out, bidding closes: captains can no longer bid, and the player stays on screen ("Bidding closed. The auctioneer decides.") until the admin chooses one of these:

- **Sell to highest bidder**: SOLD to the leading team for its bid.
- **Mark sold**: SOLD to any team at a price the admin enters. The usual checks apply (at least the next bid amount, on the increment steps, within the team's budget and squad).
- **Mark unsold**.
- **+10 s / +30 s**: reopens bidding.

Nothing is sold or marked unsold automatically. Pausing and resuming a lot whose timer has run out keeps bidding closed.

With the setting **off**, the timer decides:

| Situation | Result |
|---|---|
| Timer ends with a leader | **SOLD** to the leading team for its bid |
| Timer ends with no bids | **UNSOLD** |

In both modes:

| Situation | Result |
|---|---|
| Admin "Close bidding & settle" (shown as "Sell to highest bidder" once the timer has run out) | Sells to the leading team for its bid, or UNSOLD if nobody bid. If a new bid arrived after the admin looked, the close is rejected and must be confirmed again |
| Admin "Mark sold" | Sells to the chosen team at the chosen price; if that team is not already leading at that price, the price is recorded as the final bid first |
| Admin "Mark unsold" | Always allowed (auctioneer override). With bids, the highest bid is set aside: no purchase, nobody charged, bids stay in history, and the audit log records the set-aside bid. A stale confirmation (the lot changed meanwhile) is rejected |
| Admin "Cancel lot" (reason required) | No purchase. Bids stay in history. The player can be put back in the queue or left unsold |

The result stays on screen until the admin presses **Next player**, or until the automatic advance delay if the event uses automatic advance.

## Budgets and ledger

- Each team starts with an **initial purse** (default 10,000 points), recorded as an allocation.
- **Adjustments** (bonus or deduction) need a reason, are allowed only before the event starts or while paused, and cannot make funds negative or invalidate an active leading bid.
- A **sale debits** the purse once. A **leading bid is only a commitment** — it is shown separately and is not deducted until the sale is final.
- **Remaining = adjusted budget − spent**, and always reconciles with the ledger (Reports → Team budget summary shows "Reconciles").

## Squads

- Default **minimum 6**, **maximum 10** players per team (teams can have their own limits).
- Purchases are refused once a squad is full.
- **Reserve funds for minimum squad** (optional, **off** by default). When on:

  `max bid = remaining − max(0, minimum squad − (squad size + 1)) × default base price`

  so a team always keeps enough to buy a base-price player for each remaining minimum slot. The same formula runs on the server and in the captain app.
- **Role targets** (batsmen, bowlers, etc.) are informational only; they are not enforced.

## Queue order

- Players are auctioned in queue order. The admin can reorder or shuffle the queue at any time; this never affects the player currently up for bidding.
- **Female players first** (event setting, **on** by default): players marked **Female** on the Players page always come first in the queue. This holds after Shuffle (each group is shuffled on its own), after a manual reorder, and when players are added, requeued or put into a new round. Players without a gender set count with the rest.

## Rounds

- All players start in Round 1.
- After a pass through the queue, the admin can create a **new round** from selected **unsold** players, optionally with a revised base price.
- Sold players can never re-enter. Earlier unsold appearances stay in the history.

## Corrections

After the event, the admin can **reopen it for corrections** (reason required, audited): it returns to paused, everything that can change while paused can be corrected, and **End event** completes it again.

If a sale was recorded wrongly, the admin pauses the auction (or reopens a completed one) and **reverses the sale** with a reason:

- the team is refunded exactly once and the player leaves the squad;
- the original result, bids and correction stay in history and the audit log;
- the player can optionally be put back in the queue;
- a sale can be reversed only once.

Winning amounts are never edited silently and there is no manual "SOLD" button that bypasses bids.

## Defaults

| Setting | Default |
|---|---|
| Demo data (development only) | 6 teams, 48 fictional players |
| Team purse | 10,000 points |
| Base price | 100 points (players can have their own; events can override) |
| Increment | +50 points |
| Player timer | 30 seconds |
| Anti-sniping | On: ≤5 s left → reset to 10 s |
| Squad size | minimum 6, maximum 10 |
| Fund reservation | Off |
| Next-player advance | Manual |
| Result display | 8 seconds (used for automatic advance) |
| Display timezone | Asia/Kolkata (all times stored in UTC) |

## Playing captain

- With **"Playing captain counts as a squad member"** on (the default, Auctions → Bidding & budget rules), each team's assigned captain fills **one squad place**. With a maximum squad of 10, a team can buy **9** players; bidding is blocked when players + captain reach the maximum.
- The captain also counts toward the **minimum squad** (setup checks and the optional reserve formula use players + captain) and is listed first in every roster, the captain app's *My Squad*, the projector's final squads and the final-squads report (role "Captain (playing)", no price).
- Switch it off for non-playing captains; squads are then made only of bought players. A captain cannot be assigned to a team whose squad is already full.
