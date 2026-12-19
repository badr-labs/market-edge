# Market Edge

Server-fed Torn stock signals by **Bad-R [2733604]**.

- Benefit-block ROI, buy@/sell@, percentiles, long/swing/day signals, next-block planner
- Holdings, lots and P/L stay in your browser; API key sent only to api.torn.com
- P/L is net of Torn's 0.1% sell fee, with break-even sell price per lot; SELL only shows when selling is net profitable
- Read-only advice — never trades
- Next blocks below bank APR read **BUY NEXT · BANK FIRST**; bank-full is auto-detected on your device from your API key (balance never sent to the server; cap inferred — $2B, or $3B Oil Rig company cap when balance is over $2B — manual override in Settings; badge compares against your own bank APR incl. merits, read locally, falling back to the labelled base bank APR). Desktop + Torn PDA run concurrently (up to 3 devices)
- 7-day free trial on first use, then 1 Xanax = 15 days (launch: 1 Xanax = 30 days)
- Send Xanax directly to Bad-R [2733604]; automated within a minute, bulk OK, no trade/parcels, no note needed

## Install (one click)

### Desktop — Tampermonkey
1. Install [Tampermonkey](https://www.tampermonkey.net/)
2. **[⬇ Click here to install Market Edge](https://raw.githubusercontent.com/badr-labs/market-edge/main/market-edge.user.js)** — Tampermonkey opens an install page
3. Click **Install**
4. Open Torn → City → Stock Exchange, enter a **Limited Access** API key (Torn → Settings → API Keys). Key goes only to api.torn.com

### Mobile — Torn PDA
1. Copy: `https://raw.githubusercontent.com/badr-labs/market-edge/main/market-edge.user.js`
2. Torn PDA → Settings → Advanced Browser Settings → Manage Scripts → **+** → Configure
3. Paste into **Remote URL** → **Fetch** → **Load**, enable script
4. Open Stock Exchange in PDA, enter Limited Access API key

Landing page: `index.html` in this repo (enable GitHub Pages: Settings → Pages → Deploy from branch `main` / root → https://badr-labs.github.io/market-edge/).
Updates are automatic via @updateURL. Trial starts on first use.

## Disclosure
Connects to market-edge.tailf7c1a7.ts.net over HTTPS for signals. Sends only your Torn ID, script version and a random device token generated in your browser for trial/subscription tracking. No messages or codes, ever: sending Xanax is the only action, credited automatically by your Torn ID. Your API key is never sent to the server. Holdings/cash/trades and your bank balance never leave your browser (bank-full is computed locally).

© Bad-R [2733604]. All rights reserved. Proprietary — no redistribution without permission.

## Versioning
Market Edge uses semantic versioning `MAJOR.MINOR.PATCH` starting at **1.0.0**:
PATCH (1.0.1) = bug fixes, MINOR (1.1.0) = new features, MAJOR (2.0.0) = breaking changes.
