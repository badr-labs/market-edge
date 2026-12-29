# Market Edge

Server-fed Torn stock signals by **Bad-R [2733604]**.

- v1.4.12, 29 Dec 2026: fixed tapping a stock in TornPDA, it now opens that stock's panel
- v1.4.9: API key no longer sent to the Market Edge server — session renewals send only Torn ID, script version and device token; key never leaves your browser for Market Edge
- v1.4.8: Torn API ToS disclosure table shown wherever a key is entered (panel setup, panel Settings, install page); key transport wording corrected to HTTPS in the request body, through Cloudflare
- v1.4.7: subscription simplified to a single rate, 1 Xanax = 10 days, no promo
- v1.4.6: locale-independent price formatting, affordable pill, header and pricing wording
- v1.4.5: Change API key button + Settings key field actually work (Clear also clears session); Limited Access is enough, Full works but is more than this needs; offline banner names its reason
- v1.4.0: Advice pill, MCS/EVL/CBD your-valuation settings, passive separation, tab help
- v1.3.0: locked bank rate shown as information only (badges stay plain BUY NEXT while locked); at maturity the Next tab compares the best ready next block against the best bank APR available then
- v1.2.2: Next-tab Ready / Wait for dip labels are clickable filters too (own persisted choice, click again to clear); ALL pill is just "ALL" + count so the pill row stays on one line; sort reads "Sort: Signal"
- v1.2.1: the BUY / HOLD / SELL/AVOID summary labels are clickable filters with counts (BUY covers BUY NEXT too); click again or ALL to clear, choice persists after refresh
- Benefit-block ROI, buy@/sell@, percentiles, long/swing/day signals, next-block planner
- Holdings, lots and P/L stay in your browser. Your Torn API key is kept in this browser, in Tampermonkey storage, and never leaves your browser for Market Edge: it is used only in your browser to call api.torn.com to fetch your own data (including reading your Torn ID), and is never sent to the Market Edge server.
- P/L is net of Torn's 0.1% sell fee, with break-even sell price per lot; SELL only shows when selling is net profitable
- Read-only advice — never trades
- Torn bank is one investment at a time: while yours is locked until maturity no new money can go in, so badges read plain **BUY NEXT** with a "bank locked until …" note. When unlocked, next blocks below the best offered bank term APR read **BUY NEXT · BANK FIRST** (best term across all durations, personal merit factor self-calibrated on your device, labelled base APR until calibrated; balance never sent to the server or stored; manual override in Settings). Desktop + Torn PDA run concurrently (up to 3 devices)
- 7-day free trial on first use, then 1 Xanax = 10 days
- Send Xanax directly to Bad-R [2733604]; automated within a minute, bulk OK, no trade/parcels, no note needed

## Install (one click)

### Desktop — Tampermonkey
1. Install [Tampermonkey](https://www.tampermonkey.net/)
2. **[⬇ Click here to install Market Edge](https://raw.githubusercontent.com/badr-labs/market-edge/main/market-edge.user.js)** — Tampermonkey opens an install page
3. Click **Install**
4. Open Torn → City → Stock Exchange, enter a **Limited Access** API key (Torn → Settings → API Keys; Limited is enough, Full works but is more than this needs, Minimal is too low)

### Mobile — Torn PDA
1. Copy: `https://raw.githubusercontent.com/badr-labs/market-edge/main/market-edge.user.js`
2. Torn PDA → Settings → Advanced Browser Settings → Manage Scripts → **+** → Configure
3. Paste into **Remote URL** → **Fetch** → **Load**, enable script
4. Open Stock Exchange in PDA, enter Limited Access API key

Landing page: `index.html` in this repo (enable GitHub Pages: Settings → Pages → Deploy from branch `main` / root → https://badr-labs.github.io/market-edge/).
Updates are automatic via @updateURL. Trial starts on first use.

## Disclosure
Connects to api.badr-labs.com over HTTPS for signals. Sends your Torn ID, script version, and a random device token. Your Torn API key is kept in this browser, in Tampermonkey storage, and never leaves your browser for Market Edge: it is used only in your browser to call api.torn.com to fetch your own data (including reading your Torn ID), and is never sent to the Market Edge server. No messages or codes, ever: sending Xanax is the only action, credited automatically by your Torn ID. Holdings/cash/trades and your bank balance never leave your browser (bank lock state is computed locally; balance is never stored).

© Bad-R [2733604]. All rights reserved. Proprietary — no redistribution without permission.

## Versioning
Market Edge uses semantic versioning `MAJOR.MINOR.PATCH` starting at **1.0.0**:
PATCH (1.0.1) = bug fixes, MINOR (1.1.0) = new features, MAJOR (2.0.0) = breaking changes.
