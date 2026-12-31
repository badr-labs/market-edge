# Market Edge

Server-fed Torn stock signals by **Bad-R [2733604]**.

- v1.5.6, 31 Dec 2026: Renewal reminders - a friendly heads-up banner when your paid time is within 3 days of running out, again on the last day, with a Remind me later snooze; topping up stacks on top of the time you have left, nothing wasted. If you already turned notifications on, you also get one browser notification per reminder. Trial ending warning turns amber on its last day. Bad-R [2733604] now links to the profile wherever you are told to send Xanax.
- v1.5.5, 31 Dec 2026: Reason text fixes - a Day dip blocked by the sell zone now says so instead of blaming noise, and a Swing buy with no sell@ yet (still building year history) no longer claims sell@ already passed
- v1.5.4, 31 Dec 2026: Fixed contradictory zone labels (thanks TheDarkLord for spotting TCP) - a Swing/Day dip above the sell zone no longer shows as BUY, SELL/AVOID cards never say in buy zone, high-ROI buys near the year high say ROI buy zone, and passive first blocks say first-block zone
- v1.5.3, 30 Dec 2026: Payment instructions now say to put the standalone word edge in the Xanax transfer note (case-insensitive, so edge, EDGE and Market Edge all count) - Xanax sent without it will not credit. Install and open Market Edge before sending so your Torn ID is known
- v1.5.2, 30 Dec 2026: Signals now split SELL and AVOID into their own sections and filter pills - SELL means you own it and it is good to sell, HOLD and AVOID mean do not touch. Sections order Buy, Sell, Hold, Avoid
- v1.5.1, 30 Dec 2026: removed the confusing Minimal Access notice from the API key guidance in Settings and first-run setup, so it no longer reads like a live error. The real error message still shows if a Minimal key is actually used
- v1.5.0, 29 Dec 2026: Trades tab with total, unrealised and realised P/L (average cost, fees, win rate, full history as far as the Torn API returns, date-range picker, Open/Sold pages, CSV export); opt-in buy/sell and profit-milestone notifications with a test button; one-click Custom key creation with exactly the selections Market Edge calls (Limited still works for signals and open lots); faction balance, company funds and property vault auto-counted for affordability where permitted; smoother panel with no stutter
- v1.4.12, 29 Dec 2026: fixed tapping a stock in TornPDA, it now opens that stock's panel
- v1.4.9: API key no longer sent to the Market Edge server - session renewals send only Torn ID, script version and device token; key never leaves your browser for Market Edge
- v1.4.8: Torn API ToS disclosure table shown wherever a key is entered (panel setup, panel Settings, install page); key transport wording corrected to HTTPS in the request body, through Cloudflare
- v1.4.7: subscription simplified to a single rate, 1 Xanax = 10 days, no promo
- v1.4.6: locale-independent price formatting, affordable pill, header and pricing wording
- v1.4.5: Change API key button + Settings key field actually work (Clear also clears session); Limited Access is enough for signals and open lots; for realised P/L use the panel's one-click Custom key button, which asks Torn for exactly the selections Market Edge calls and nothing broader; offline banner names its reason
- v1.4.0: Advice pill, MCS/EVL/CBD your-valuation settings, passive separation, tab help
- v1.3.0: locked bank rate shown as information only (badges stay plain BUY NEXT while locked); at maturity the Next tab compares the best ready next block against the best bank APR available then
- v1.2.2: Next-tab Ready / Wait for dip labels are clickable filters too (own persisted choice, click again to clear); ALL pill is just "ALL" + count so the pill row stays on one line; sort reads "Sort: Signal"
- v1.2.1: the BUY / HOLD / SELL/AVOID summary labels are clickable filters with counts (BUY covers BUY NEXT too); click again or ALL to clear, choice persists after refresh
- Trades tab: total, unrealised and realised P/L with average cost, Torn's 0.1% sell fee, win rate, best/worst sale, full history backfilled as far as the Torn API returns, preset and custom date ranges, Open/Sold pages (15 per page) and CSV copy/download for accounting. Realised history needs the Torn log, so use the panel's one-click Create Custom key button (exact selections only); a Limited key still covers signals, holdings and open lots
- Opt-in notifications: one browser alert when a stock newly enters a buy window, an owned block becomes good to sell, or a lot crosses a +1% profit milestone, plus a renewal reminder when your Market Edge time is within 3 days of running out (again on the last day), checked only while the tab is visible from API/server signals, never background page scraping. Settings has a Send test notification button (TornPDA may not support browser notifications)
- Affordability auto-counts on hand + property vault + your own faction balance (only if your faction grants API access, manual fallback kept) + company funds (director only). Bank money never counts as spendable
- Benefit-block ROI, buy@/sell@, percentiles, long/swing/day signals, next-block planner
- Holdings, lots and P/L stay in your browser. Your Torn API key is kept in this browser, in Tampermonkey storage, and never leaves your browser for Market Edge: it is used only in your browser to call api.torn.com to fetch your own data (including reading your Torn ID), and is never sent to the Market Edge server.
- P/L is net of Torn's 0.1% sell fee, with break-even sell price per lot; SELL only shows when selling is net profitable
- Read-only advice - never trades
- Torn bank is one investment at a time: while yours is locked until maturity no new money can go in, so badges read plain **BUY NEXT** with a "bank locked until ..." note. When unlocked, next blocks below the best offered bank term APR read **BUY NEXT · BANK FIRST** (best term across all durations, personal merit factor self-calibrated on your device, labelled base APR until calibrated; balance never sent to the server or stored; manual override in Settings). Desktop + Torn PDA run concurrently (up to 3 devices)
- 7-day free trial on first use, then 1 Xanax = 10 days
- Install and open Market Edge first so your Torn ID is known, then send Xanax directly to Bad-R [2733604] with the standalone word edge in the transfer note (case-insensitive - edge, EDGE or Market Edge all count); automated within a minute, bulk OK, no trade/parcels. Xanax sent without edge in the note will not credit, and cannot be credited after the fact. Already sent without it? Send again with edge in the note and it will credit normally. Xanax already credited before this change stays credited.

## Install (one click)

### Desktop - Tampermonkey
1. Install [Tampermonkey](https://www.tampermonkey.net/)
2. **[Click here to install Market Edge](https://raw.githubusercontent.com/badr-labs/market-edge/main/market-edge.user.js)** - Tampermonkey opens an install page
3. Click **Install**
4. Open Torn -> City -> Stock Exchange, enter a **Limited Access** API key (Torn -> Settings -> API Keys), or use the panel's one-click **Create Custom key** button for the full Trades tab.

### Mobile - Torn PDA
1. Copy: `https://raw.githubusercontent.com/badr-labs/market-edge/main/market-edge.user.js`
2. Torn PDA -> Settings -> Advanced Browser Settings -> Manage Scripts -> **+** -> Configure
3. Paste into **Remote URL** -> **Fetch** -> **Load**, enable script
4. Open Stock Exchange in PDA, enter a Limited Access API key, or create the Custom key from the panel button for realised P/L

Landing page: `index.html` in this repo (enable GitHub Pages: Settings -> Pages -> Deploy from branch `main` / root -> https://badr-labs.github.io/market-edge/).
Updates are automatic via @updateURL. Trial starts on first use.

## Disclosure
Connects to api.badr-labs.com over HTTPS for signals. Sends your Torn ID, script version, and a random device token. Your Torn API key is kept in this browser, in Tampermonkey storage, and never leaves your browser for Market Edge: it is used only in your browser to call api.torn.com to fetch your own data (including reading your Torn ID), and is never sent to the Market Edge server. No codes: sending Xanax with the standalone word edge in the transfer note (case-insensitive) is the only action, credited automatically by your Torn ID. Holdings/cash/trades and your bank balance never leave your browser (bank lock state is computed locally; balance is never stored).

© Bad-R [2733604]. All rights reserved. Proprietary - no redistribution without permission.

## Versioning
Market Edge uses semantic versioning `MAJOR.MINOR.PATCH` starting at **1.0.0**:
PATCH (1.0.1) = bug fixes, MINOR (1.1.0) = new features, MAJOR (2.0.0) = breaking changes.
