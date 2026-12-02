# Admin guide — running the auction

This guide is for **HR administrators** who set up and run the Techsara Premier League auction. Everything here happens in the web dashboard; no technical knowledge is needed.

All money is **virtual auction points**. Every action you take is recorded in the **Audit Log**.

---

## 1. Sign in

1. Open the auction website and sign in as **`admin@techsarasolutions.com`** with the password set by your deployment team.
2. If your account uses a temporary password, you are asked to choose your own before continuing.
3. If you forget your password, another administrator can create a **reset link** for you (Settings → Administrators → Reset link).

The **Event** selector at the top of every page picks which auction you are working on.

## 2. Create an event

1. Go to **Auctions → New auction**.
2. Enter the name, season and date.
3. Optionally choose **Copy configuration from** an earlier event. This copies rules, display, sounds and team setup: names, colours, logos and purses. It never copies players, bids or money.
4. Click **Create**. The new event opens in **Draft**.

Defaults:

| Setting | Default |
|---|---|
| Purse per team | 10,000 points |
| Base price | 100 points |
| Bid increment | +50 points |
| Player timer | 30 seconds |
| Squad size | minimum 6, maximum 10 |
| Anti-sniping | on: a bid with 5 s or less left resets the timer to 10 s |
| Next-player advance | manual |

## 3. Import players and photos

1. Go to **Players** and download the **XLSX template** or **CSV template**.
2. Fill in one row per employee. Required columns are `employee_id`, `full_name`, `role` and `availability`.
   - Roles: Batsman, Bowler, All-rounder, Wicketkeeper.
   - Optional columns: department, email, **gender** (Female or Male; a blank cell keeps what is already set), batting and bowling style, short profile, default base price, category.
   - You can also set **Gender** on each player's Edit form. Events put players marked Female first in the queue (see section 13).
3. Click **Import** and choose the file. A **preview** shows:
   - new, changed and unchanged rows;
   - **row-level errors**, such as an unknown role or a duplicate employee ID.
4. If there are errors, fix the file and upload it again. Nothing is saved until you confirm.
5. Choose whether to **update existing players** (matched by employee ID), and optionally **enroll** everyone into an event.
6. Click **Confirm import**. The whole file is saved in one step.
7. To add a photo, click **Photo** on a player row, choose an image, crop it to the circle and click **Save photo**. Players without photos show initials.

You can also **Add player**, **Edit**, **Archive** and **Export** from this page. Employee IDs, emails and private notes are admin-only and are never shown to captains or the audience.

## 4. Enroll players into the event

1. Go to **Auctions → (your event) → Enrolled players**.
2. Click **Add players** to pick from the master list, or **Enroll all available**.
3. Optionally set an **event base price** per player. It overrides the player's default for this event only.
4. Use **Withdraw** or **Restore** if someone drops out. History is kept.

## 5. Create teams

1. Go to **Teams → Add team**.
2. Set the name, short name (up to 6 letters), colours, **initial purse**, captain, and optionally the minimum/maximum squad size for this team.
3. Upload a **logo** if you have one.
4. **Save this event's teams as templates** to reuse them next season (Teams → Team templates).
5. After the event starts, change budgets only with **Adjust**. Every adjustment needs a reason and is written to the team **ledger**.

## 6. Create captains

Captains have **no password**. They sign in with their email: the sign-in page emails them a **6-digit code** (valid 10 minutes, one use), they type it and they are in.

1. Go to **Captains → Add captain** and enter the captain's **name** and **email** (each captain needs their own email).
2. If email is set up (see *Set up email* below), leave **Email an invite** on and click **Add & email invite**. The captain gets a short welcome email with the link to the auction app and how to sign in. If the email fails, the screen says why; the captain can still sign in once email works.
3. Assign the captain to a team, either with the **Team in selected event** dropdown or on the Teams page.
4. **Edit** changes a captain's name or sign-in email. Captains added before this change, or without an email, show "No email — click Edit" and must get an email before they can sign in.
5. **Email invite** sends the welcome email again.
6. **Sign-in link** is the fallback if email is not working on the day: it creates a one-time link (valid 12 hours) that signs the captain straight in. Share it privately (chat or in person).
7. **Sign out** ends all of a captain's sessions. **Deactivate** blocks the account. Both take effect on live screens immediately.

### Set up email (SMTP)

**Settings → Email (SMTP)** holds the mailbox that sends captain invites and sign-in codes. Captains cannot sign in without it (except with a sign-in link), so set it up and send a test before the event. It starts filled in for the company Google Workspace mailbox (`smtp.gmail.com`, port 587, `nishtha.arora@techsarasolutions.com`); you only add the password.

1. For Google Workspace / Gmail, create an **App Password** for the mailbox (Google Account → Security → 2-Step Verification → App passwords) and paste it into **SMTP password / app password**. The normal account password does not work.
2. Switch on **Send emails** and click **Save email settings**. The password is stored encrypted and never shown again (leave the field blank to keep it).
3. Under **Send a test email**, type any address and click **Send test email**. A green message means it worked; otherwise the message says what to fix (wrong app password, wrong host/port, SSL setting).
4. Port 587 uses STARTTLS (leave **Use SSL/TLS from the start** off); port 465 needs it on. Microsoft 365 uses `smtp.office365.com`, port 587.

## 7. Set the bidding rules

1. Go to **Auctions → (event) → Bidding & budget rules**.
2. Set:
   - the base price, increment, or **increment bands** (the next bid adds a bigger increment once the price passes a level);
   - the player timer and anti-sniping;
   - squad sizes, and the optional **reserve funds for minimum squad** rule.
3. Click **Save rules**.

Rules are **locked while bidding is live**. To change them mid-event, **Pause** in Live Control first. The server refuses any change that would break the current player's leading bid or an existing squad.

Under **Event details** you can change the event name, colours, company name, sponsor text, points or virtual-INR display, result display time, and **manual or automatic** advance to the next player. These can be changed at any time.

## 8. Set the audience display and optional PIN

1. Go to **Audience Display**.
2. Under **Published fields**, choose what the public sees: department, profile, budgets, squads, recent bids, up next, captain names, sales ticker and final squads. Hidden fields are removed from the data itself, not just hidden on screen.
3. Optionally set a **PIN** (4–8 digits). Viewers must enter it once. Show it on screen in the room.

The audience link works like a key: **anyone it is forwarded to can watch**. If it leaks, click **Rotate link**. Everyone on the old link is disconnected and must use the new one.

## 9. Set music and sounds

1. Go to **Sound Studio**. Original built-in sounds are already included:
   - intro music;
   - player intro sting;
   - bid slap;
   - SOLD gavel and cheer;
   - UNSOLD sting;
   - final-five-seconds tick;
   - click.
2. For any slot you can **Preview**, enable or disable it, set its **volume**, **Upload** a replacement, or **restore the default**.
3. Only upload music your organisation is **licensed** to play. Do not upload commercial recordings such as a broadcaster's theme without permission.
4. Set the master, music and effects volumes, and whether music **ducks** under announcements.
5. **Start shared music cue** plays the music loop on every device that has sound enabled (normally just the projector).

## 10. Activate and check the setup

1. On the event page, review **Setup checks**. They flag problems such as too few players for the minimum squads, a team that cannot afford its minimum squad, or a team without a captain.
2. Click **Activate (mark ready)**. Errors must be fixed first; warnings are advice.

## 11. Prepare the projector

1. Go to **Audience Display**. **Copy** the link or show the **QR code** for employees.
2. On the projector computer, click **Open projector mode** (or open the link with `?projector=1`).
3. On the projector, click **Click to enable sound**. Browsers require one click per device before playing sound.
4. Press the **fullscreen** button. The controls hide automatically after a few seconds.

Phones and laptops start **muted**, so the room does not echo. The projector is the main speaker.

## 12. Start the event

1. Open **Live Control**. Next to **Start event**, pick a **Countdown** (Off, 5, 10, 15, 20, 30 or 60 seconds; 10 s by default).
2. Click **Start event**, then confirm. The projector, every audience phone and every captain's phone count down together ("The auction starts in 10 … 9 …", with a tick for the last 5 seconds).
3. When the countdown ends, the live screens show **Meet the teams**: every team in a card with its logo, captain, purse and squad. This screen stays until you put the first player on deck (and returns whenever the stage is waiting for the next player).
4. Then **Put … on deck** and **Start bidding** as usual.

## 13. Auction each player

1. In the **Queue**, click **On deck** for the next player (or **Put … on deck** on the stage). The projector shows "Up next" and plays the intro sting.
2. Click **Start bidding**. The timer starts and captains can bid.
3. Watch bids arrive in **Bids on this lot** and in the public preview.
   - **Bids called out in the room**: in **Record a bid**, tap the team and press **Record**. By default it records the **next bid** (highest + the fixed increment, or the base price for the opening bid). If someone calls a higher amount, pick it or type it in **Other amount** before pressing Record. The projector and phones update immediately.
4. While a player is live you can:
   - **+10s / +30s**: add time.
   - **Pause**: freezes the timer for everyone and blocks bids. **Resume** continues with exactly the time that was left.
   - **Mark sold**: sell right now to a team you pick. The current leader is preselected at their bid; picking another team sells at the next bid (or type a higher price). It works even if no bid was recorded yet, with the same budget and squad checks as any bid.
   - **Close bidding & settle**: sells to the current leader now, or marks the player unsold if nobody bid. If a new bid arrives while you confirm, the server asks you to review again.
   - **Mark unsold**: always available. If there are bids, the highest bid is set aside: nobody buys the player and nobody is charged. The bids stay in the history and the audit log records your decision.
   - **Cancel lot**: requires a reason. No sale is made, bids are kept for the record, and you can put the player back in the queue.
5. When the timer reaches zero, **bidding closes and the player waits for you** (Auctions → Event details → **Wait for me when the timer runs out**, on by default). Captains can no longer bid; the projector and phones show "Bidding closed. The auctioneer decides." Live Control shows **Time is up** and you choose:
   - **Sell to highest bidder** (when someone bid);
   - **Mark sold**: pick any team and type the price;
   - **Mark unsold**;
   - **+10s / +30s** to reopen bidding.

   The projector then shows **SOLD** (with team and amount) or **UNSOLD**, and the result stays on screen until you continue. With the setting off, the system settles automatically at zero: SOLD to the leader, or UNSOLD with no bids.
6. Click **Next player**. In automatic mode, the next player starts after the result display time.

Use the **arrows** in the queue and **Save order** to change the order, or **Shuffle**. Reordering never affects the player currently up for bidding. With **Female players first** (Auctions → Event details, on by default), players marked Female stay at the top of the queue, also after Shuffle and when players are added; they carry a **Female** badge in the queue.

## 14. Run an unsold round

1. In **Live Control**, the **Unsold players** panel lists everyone who went unsold.
2. Tick the players to bring back, optionally type a **new base price** for each, and click **Create round N**.
3. They join the queue for the new round. Their earlier unsold appearances stay in the history. Sold players can never re-enter.

## 15. Correct a sale

If a sale was a mistake (for example, the wrong team):

1. **Pause** the auction.
2. In **Completed sales**, click **Correct** on the sale.
3. Enter a reason and optionally tick **Requeue the player**.
4. Confirm. The amount is refunded to the team exactly once, and the player leaves the squad.
5. The original sale, bids and correction remain in the history and audit log.

## 16. The recovery banner

If the server or the deadline worker restarts unexpectedly during the event, the auction is put into a **recovery pause** automatically:

- the current player's timer is frozen;
- the leading bid is preserved;
- **no player is sold automatically** for the time the system was down.

A yellow **Recovery review required** banner appears. To recover:

1. Read the banner. It shows the player, the leader and the time that was left.
2. Either click **Resume after review** (the player gets at least 10 seconds), **Close bidding & settle**, or **Cancel lot** with a reason.

## 17. End the event

1. Settle or cancel the current player first. The **End event** button stays disabled while a player is up.
2. Click **End event** and confirm. Players never auctioned remain "pending" in the reports.
3. The projector shows the completion screen. Viewers can open **Squads** if final squads are published.

### Reveal the results

Once the event has ended, **Live Control** shows a **Results reveal** panel. Each click shows the next result on the projector, every audience phone and every captain's phone at the same moment, with a build-up animation and sound:

1. **The auction in numbers**: players sold, total spent, teams, highest bid.
2. **Biggest bidding war**: the player with the most bids (other than the top buy).
3. **Most expensive player**: the highest single sale.
4. **Every team by squad value**, from last place up to **#1 (most valuable squad)**. Each shows the squad value, squad size (including a playing captain), star buy, budget left and the full squad.
5. **Final standings**: all teams together, ranked.

- Click **Start the results reveal**, then **Reveal next** for each step. A presenter clicker or the → / ← keys also work (Page Down / Page Up too).
- **Back** returns to the previous slide; click any line in the list to jump to it; **Skip to final standings** or **Show final standings now** reveals everything at once.
- **Stop reveal** takes it off the screens (the completion screen returns). You can start again at any time.
- The list in the panel shows every result in advance. Only administrators receive it; viewers' screens only ever get the slide being shown, so nobody can peek ahead.
- Squad value is the total paid for bought players. Teams with equal value share a rank. If you correct a sale after the event, the reveal updates automatically.

## 18. Reports and exports

Go to **Reports**, choose a report and preview it. Then download **CSV** or **XLSX**, or click **All reports (XLSX)**.

| Report | Contents |
|---|---|
| Final squads | Team, captain, player, employee ID, department, role, winning amount |
| Team budget summary | Includes a **reconciliation** check that should say every team reconciles |
| Financial ledger | Every allocation, adjustment, purchase and reversal |
| Player status | Sold, unsold and pending players, with round history |
| Round history | Each round and its results |
| Bid history | Every accepted bid |
| Sales & corrections | Every sale and any corrections made |

**Print final squads** opens a print-friendly page.

**Combined report (several events)**, at the bottom of Reports: tick two or more events, for example your main auction and a second event for the players left unsold. **Combined squads** lists every team's players from all ticked events, with the event and price of each. **Combined team summary** shows each team's players bought, squad size, total spent, and what it bought, spent and had left in each event. Teams with the same name are put together. A player bought in more than one event is marked "check". **Still unsold players** lists everyone not bought in any of the ticked events (with the last event they were in); **Assign** puts a player straight into a team you choose at a price you enter (it starts at their base price), without bidding. The team's purse is charged, squad and budget limits apply, and the audit log records it; the combined squads and summary then include the player. Download CSV or XLSX, or **All sheets (XLSX)**. **Print final squads** opens the same print-friendly page as for one event, with each player's event and each team's total spent.

The same **Assign** button appears next to unsold or not-yet-auctioned players in an event's **Enrolled players** list (once the event has started, also after it ends).

**Correcting a completed event:** in Live Control (or on the event's page) click **Reopen for corrections** and give a reason (it goes in the audit log). The event goes back to paused: change team names, logos and captains, adjust budgets, correct sales (**Correct** in Completed sales, with **Requeue the player** to sell them again), or auction unsold players. Click **End event** when done; reports use the corrected results.

## 19. Audit log

**Audit Log** lists who did what and when: sign-ins, rule changes, budget adjustments, cancellations, corrections, exports and more. It includes the reason and the before/after values. Filter it by event, action or person. Passwords and link tokens are never recorded.

---

## What captains see

- A deliberately simple screen, the same on phones and laptops: the **player's photo** inside the countdown ring, the **player's name**, and one big **3D Bid button** showing the exact amount, for example **"Bid 250 pts"**. Under the button, one line says what is happening (e.g. "Oracle leads at ₹35,000"). When they lead, the button turns gold: **"You're leading"**.
- A slim line at the top shows their team, purse left and squad size. **More** (☰) opens their squad, every team's purse and the results.
- Between players their phone follows the projector: the start countdown, then **Meet the teams** (every team with its captain, purse left and squad, their own team highlighted) until a player is put on deck, then **Up next**. When the event ends it shows **Auction complete** with their squad size and spend, and the results reveal when you start it.
- A captain who signs in before the event is opened waits on **My auctions**; their phone moves into the event by itself once it is ready (if they have one event) or once it starts.
- With jump bids on (the default), **Bid a higher amount** opens quick amounts (e.g. **250 / 300 / 400 / 500**) and a box for any other amount; amounts must be in steps of the increment and within their budget. Turn jump bids off in Auctions → Bidding & budget rules if you want fixed steps only. When bidding is not possible the button is disabled, with the reason underneath:

| Reason shown under the button | When |
|---|---|
| Auction is paused | The event is paused. |
| Bidding closed. The auctioneer decides. | The timer ran out and the event waits for your decision. |
| You are the highest bidder | Their team already leads. |
| Your squad is full | The team has reached its maximum squad size. |
| Not enough funds for the next bid | The next amount exceeds their maximum legal bid. |
| Offline — reconnecting | The connection dropped. |
| Synchronising | The screen is catching up after a reconnect. |

- A bid is only counted when the server accepts it. If two captains press at the same moment, exactly one wins and the other sees the new price.
- Tabs: **Live**, **My Squad** (purse breakdown and players), **All Teams** (budgets and squads) and **Results**.

## What the audience sees

The read-only broadcast screen shows:

- event header and progress;
- current player card;
- highest bid and leading team;
- countdown;
- team budgets;
- sales ticker;
- SOLD/UNSOLD results;
- paused and waiting screens;
- final squads.

The audience cannot bid or control anything. It only receives the fields you published.

---

## Pre-event rehearsal checklist

- [ ] Duplicate the real event's configuration into a **practice event** and run a full mock auction: several players, including one unsold, one cancelled lot, one unsold round and one sale correction.
- [ ] Every captain signs in **on their own phone** with their email and the emailed code, and places a practice bid.
- [ ] Projector computer: open projector mode, **enable sound**, go fullscreen, check speaker volume and the visibility of text from the back of the room.
- [ ] Check the venue **Wi-Fi** with phones on it. Captains should be on reliable Wi-Fi or mobile data.
- [ ] Confirm the **audience link** opens on a phone and the projector, and the **PIN** works (if used). Rotate the link if it was shared too widely.
- [ ] Review **Setup checks**: budgets, squad limits, enrolled players, every team has a captain.
- [ ] Verify each team's **purse** and **squad limits** on the Teams page.
- [ ] Decide **manual or automatic** next-player advance, and the result display time.
- [ ] Test music: start and stop the shared music cue, and check ducking under the SOLD sound.
- [ ] Practise **Pause / Resume**, **+10s**, **Close bidding**, **Cancel lot**, and what to do if the **recovery banner** appears.
- [ ] Ask the deployment team to take a **backup** right before the event and confirm the server status page shows everything healthy (Settings → System status).
- [ ] Export a **test report** (final squads CSV) and print the squads page once.
- [ ] Have a **spare laptop** signed in as a second admin, in case the main laptop fails.
- [ ] After the rehearsal, archive or ignore the practice event, then **Activate** the real event.

## Removing captains, players and teams

- **Captain or admin account:** Captains (or Settings → Administrators) → **Delete**. Allowed only if the account never placed or recorded a bid; it is unassigned from its teams and signed out. Accounts with bidding history must be **Deactivated** instead so the history stays intact. The primary admin `admin@techsarasolutions.com` and your own account cannot be deleted. Pause a live auction before deleting one of its captains.
- **Player:** Players → **Delete**. Allowed only if the player was never bid on or auctioned; queued entries are removed from events. Otherwise use **Archive** (hidden and withdrawn from open events, history kept).
- **Team:** Teams → **Remove**. Allowed in draft/ready, or while the auction is paused, when the team has no bids and no bought players. The captain is unassigned and the team is archived.
- **Event:** Auctions → **Delete** on the event's row. Not possible while it is live or paused (end it in Live Control first). A draft or ready event that never started is deleted after one confirmation. A completed or archived event (or any event with results) permanently erases its teams, squads, sales and bids, so you must **type the event name** to confirm. Players and captain accounts are kept, and the audit log records the deletion. To keep results but hide an event, use **Archive** instead.
