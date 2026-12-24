// ==UserScript==
// @name         Market Edge
// @namespace    https://www.torn.com/profiles.php?XID=2733604
// @author       Bad-R [2733604]
// @copyright    Copyright (c) Bad-R [2733604]. All rights reserved.
// @license      Proprietary — all rights reserved; no redistribution without permission
// @version      1.4.8
// @updateURL    https://raw.githubusercontent.com/badr-labs/market-edge/main/market-edge.user.js
// @downloadURL  https://raw.githubusercontent.com/badr-labs/market-edge/main/market-edge.user.js
// @description  Server-fed stock signals with local holdings personalization. Read-only; never trades.
// @match        https://www.torn.com/page.php?sid=stocks*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.registerMenuCommand
// @connect      api.torn.com
// @connect      api.badr-labs.com
// @run-at       document-idle
// ==/UserScript==
/*
 * Market Edge 1.4.8 — by Bad-R [2733604].
 * Copyright (c) Bad-R [2733604]. All rights reserved. Proprietary;
 * no redistribution, resale or reverse-engineering of the service
 * without permission. Closed-beta build, subscription phase.
 * No free tier: 7-day trial on first use per Torn ID, then paid:
 * each 1 Xanax sent adds 10 days. Expired =
 * locked panel with payment instructions only.
 *
 * Disclosure: This script connects to a private advisor server at
 * api.badr-labs.com over HTTPS to fetch stock signals. It
 * sends your Torn ID, script version and a random device token
 * generated in your browser (ID auto-grabbed via your API key from
 * api.torn.com, for trial/subscription tracking). This is the single
 * Market Edge script for everyone, including its author.
 * Identity verification: so nobody can claim your Torn ID (or your
 * subscription), the server confirms the ID is really yours at
 * every session renewal -- about every 15 minutes while the panel
 * is open. This script sends your Torn API key to the Market Edge
 * server over HTTPS in the request body, through Cloudflare (never
 * in a URL); the server
 * asks api.torn.com whose key it is, checks it matches your Torn
 * ID, and discards the key immediately: it is never stored and
 * never logged (a successful check is remembered in server memory
 * for about 90 seconds, keyed by a one-way hash, then forgotten). Renewing your Torn API key needs no action here:
 * whatever key is saved in the script at the next renewal is the
 * one verified. Your holdings, cash and trades never leave your
 * browser; holdings, cash on hand and your city-bank investment are
 * read locally via the Torn API (whether the bank is locked, its
 * maturity, your personal bank APR factor, and on hand + vault + a
 * faction balance you type in yourself for Next-tab affordability
 * are computed/used on this device only; balances are never sent to
 * the server or stored, and bank money is never counted as
 * spendable -- the bank only ever locks) and matched against the
 * signals on this device only.
 * Local cache: the last server payload, your session token, your
 * skipped/muted stock list, your own MCS/EVL/CBD payout valuations,
 * your last Next-tab top pick (anti-flap) and your Torn API key are
 * stored in
 * Tampermonkey GM
 * storage on this browser. A background timer refreshes the signals
 * every 60 seconds while the tab is visible, and pauses while the
 * tab is hidden.
 * Signals are advice, not automated actions; the script never buys or
 * sells for you and performs no automated trades.
 *
 * Server signals, buy@/sell@ prices, percentiles and block rows come
 * from the server payload. Local arithmetic is personalization only:
 * your own MCS/EVL/CBD valuation (Settings; market default until you
 * change it) re-prices those three ROIs and the Next ranking on this
 * device, passive blocks you already own are held out of Next, and
 * affordability reads on hand + vault + your manually entered
 * faction balance locally; bank money never counts as spendable. Plus: how many
 * benefit blocks your own shares cover,
 * how many shares remain to complete a partly-owned next block, and
 * the cost of those remaining shares, plus lot-level cost/P&L from
 * your own transaction lots (also local). P&L and remaining-block
 * cost use the live Torn API price (v2/torn/stocks, cached 60s);
 * if that fetch fails they fall back to the server payload price,
 * labelled stale in the panel header.
 */
(function () {
  'use strict';

  // ---------- GM compat ----------
  const gmGet = (typeof GM !== 'undefined' && GM.getValue) ? GM.getValue.bind(GM)
    : (typeof GM_getValue === 'function') ? (k, d) => Promise.resolve(GM_getValue(k, d))
    : (k, d) => Promise.resolve(d);
  const gmSet = (typeof GM !== 'undefined' && GM.setValue) ? GM.setValue.bind(GM)
    : (typeof GM_setValue === 'function') ? (k, v) => Promise.resolve(GM_setValue(k, v))
    : () => Promise.resolve();
  const gmXhr = (typeof GM !== 'undefined' && GM.xmlHttpRequest) ? GM.xmlHttpRequest.bind(GM)
    : (typeof GM_xmlhttpRequest === 'function') ? GM_xmlhttpRequest : null;
  const gmMenu = (typeof GM !== 'undefined' && GM.registerMenuCommand) ? GM.registerMenuCommand.bind(GM)
    : (typeof GM_registerMenuCommand === 'function') ? GM_registerMenuCommand : null;

  const VERSION = '1.4.8';
  const SELL_FEE_RATE = 0.001; // Torn: 0.1% fee on selling shares; buying has no tax
  const SERVER = 'https://api.badr-labs.com';
  const REFRESH_MS = 60_000; // advisor refresh at most once a minute
  const LIVE_PRICE_TTL_MS = 60_000; // live Torn prices cached 60s
  const BANK_TTL_MS = 60 * 60_000; // bank lock state cached 1h (locked investments cannot change before maturity)
  const BANK_RATES_TTL_MS = 6 * 60 * 60_000; // offered terms change daily; cached 6h
  const HOLDINGS_TTL_MS = 5 * 60_000; // holdings cached 5 min, shared across tabs via GM storage
  const TORN_API_MIN_GAP_MS = 1_000; // pace Torn API calls (>=1s apart)
  const K = {
    version: 'tsa_srv_client_version',
    apiKey: 'tsa_srv_api_key',
    deadKey: 'tsa_srv_dead_key', // fingerprint of a key Torn/server rejected; local only
    apiSkipped: 'tsa_srv_api_skipped',
    session: 'tsa_srv_session',
    payload: 'tsa_srv_payload',
    etag: 'tsa_srv_etag',
    tab: 'tsa_srv_tab',
    sort: 'tsa_srv_sort',
    sigFilter: 'tsa_srv_signal_filter',
    nextFilter: 'tsa_srv_next_filter',
    ignored: 'tsa_srv_ignored_stocks',
    uid: 'tsa_srv_torn_id',
    subscription: 'tsa_srv_subscription',
    pos: 'tsa_srv_panel_pos',
    device: 'tsa_srv_device_token',
    bankFull: 'tsa_srv_bank_full', // legacy manual toggle (migrated to bankMode)
    bankMode: 'tsa_srv_bank_mode', // auto | locked | unlocked (manual overrides)
    bankDetected: 'tsa_srv_bank_detected', // lock state/maturity/APR factor only, never balance
    cacheHoldings: 'tsa_srv_cache_holdings', // cross-tab local cache {at,holdings}
    cachePrices: 'tsa_srv_cache_prices', // cross-tab local cache {at,prices}
    valuation: 'tsa_srv_valuation', // {MCS,EVL,CBD} own $ per payout; local only
    nextPick: 'tsa_srv_next_pick', // last Next top pick {acr,roi}; anti-flap, local only
    factionManual: 'tsa_srv_faction_manual', // player-typed faction balance; default 0, local only
  };
  // Perks whose value is the player's call, not ours (Ahmed/Maha,
  // 2026-12-22): each gets one setting — what is one payout worth to
  // you — defaulted from the market payout_value in the payload.
  const VALUED = {
    MCS: { unit: '100 energy' },
    EVL: { unit: '1,000 happiness' },
    CBD: { unit: '50 nerve' },
  };
  const NEXT_HYSTERESIS = 0.05; // challenger must beat last pick's ROI by >5% relative

  // ---------- state ----------
  const state = {
    payload: null,          // last server payload (cached or fresh)
    holdings: {},           // acronym -> { shares, lots:[{shares,price,timestamp}] } ; local only
    livePrices: {},         // acronym -> live Torn API price ; local only
    livePricesAt: 0,        // epoch ms of last successful live price fetch
    livePriceError: false,  // last live fetch failed: P&L uses stale server price
    tab: 'long',            // long | swing | day | next | all
    ignored: new Set(),     // acronyms skipped/muted locally (GM-persisted)
    sort: 'signal',         // signal | roi
    sigFilter: '',          // '' = all signals; else BUY | HOLD | SELL/AVOID group (GM-persisted)
    nextFilter: '',         // '' = all; else ready | wait | advise (GM-persisted, own key)
    query: '',
    banner: null,           // { kind: 'info'|'warn'|'error', text, action? }
    greyed: false,          // auth failure: keep last payload visible, greyed
    setup: null,            // 'api' | 'settings' | null
    loading: false,
    lastAttemptAt: 0,
    lastManualAt: 0,
    refreshing: false,
    backoffUntil: 0,
    backoffKind: null,      // 'rate' | 'superseded' | 'auth' | 'failure'
    consecutiveFailures: 0, // drives exponential backoff; reset on success
    supersededStreak: 0,    // consecutive refreshes hit by session_superseded
    deadKey: null,          // {fp, code, at} of a key that must not be used again
    subscription: null,     // {status:trial|active|unlimited|expired, unlimited, expires_at, days_per_xanax, payee}
    locked: false,          // expired: payment instructions only, no signals
    bankMode: 'auto',       // auto | locked | unlocked (manual overrides)
    bankLocked: null,       // true = active investment, no new money can go in; null = unknown
    bankUntil: null,        // maturity epoch seconds when locked
    bankLockedRate: null,   // locked investment APR %, info only, never compared
    bankFactor: null,       // personal/base APR factor, self-calibrated; local only
    bankBestBase: null,     // {days, rate} best offered base term
    bankCheckedAt: 0,       // epoch ms of last non-error local bank check
    bankRatesCheckedAt: 0,
    holdingsCheckedAt: 0,
    valuation: {},          // {MCS,EVL,CBD} own $/payout overrides; local only
    cash: null,             // wallet cash on hand; local only, never stored/sent
    vault: null,            // property vault cash; local only, never stored/sent
    factionManual: 0,       // player-typed faction balance (manual only; default 0)
    moneyCheckedAt: 0,
    nextPick: null,         // {acr, roi} last Next top pick (hysteresis)
  };
  let panel = null;
  let bodyEl = null;

  // ---------- small utils ----------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => (v == null || v === '' || !isFinite(Number(v))) ? null : Number(v);
  // Locale-independent: some browsers/Torn locales render a comma
  // decimal separator (PRN $640,26 beside blended $640.26). Always
  // thousands commas + period decimals, in every locale.
  const fmtGrouped = (n, decimals) => {
    const fixed = Math.abs(n).toFixed(decimals);
    const [whole, frac] = fixed.split('.');
    return (n < 0 ? '-' : '') + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? '.' + frac : '');
  };
  const fmtPrice = v => { const n = num(v); return n == null ? '—' : fmtGrouped(n, 2); };
  const fmtShares = v => {
    const n = num(v); if (n == null) return '—';
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 2).replace(/\.?0+$/, '') + 'm';
    if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(n % 1e3 === 0 ? 0 : 1).replace(/\.0$/, '') + 'k';
    return String(Math.round(n));
  };
  const fmtInt = v => { const n = num(v); return n == null ? '—' : fmtGrouped(Math.round(n), 0); };
  const fmtMoney = v => {
    const n = num(v); if (n == null) return '—';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'k';
    return '$' + Math.round(n);
  };
  const fmtRoi = v => { const n = num(v); return n == null ? '—' : n.toFixed(1) + '%'; };
  // Full dollars for arithmetic lines (funding): rounded millions
  // do not add up at small numbers (1.2M + 439.6k - 1.6M != 129.6k
  // on screen), so every term and the result print exact.
  const fmtMoneyExact = v => { const n = num(v); return n == null ? '—' : '$' + fmtGrouped(Math.round(n), 0); };
  // Money typed by the player: plain digits with/without commas, or
  // k/m/b shorthand in either case (60M -> 60000000, 1.5b -> 1.5e9).
  // Empty means 0 (clear). Anything unparseable returns null so the
  // caller can reject it instead of silently reading it as zero.
  const parseMoneyInput = raw => {
    const s = String(raw == null ? '' : raw).trim().replace(/^\$\s*/, '');
    if (s === '') return 0;
    const m = s.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([kKmMbB])?$/);
    if (!m) return null;
    const mult = !m[3] ? 1 : { k: 1e3, m: 1e6, b: 1e9 }[m[3].toLowerCase()];
    const v = Number(m[1].replace(/,/g, '') + (m[2] ? '.' + m[2] : '')) * mult;
    return isFinite(v) && v >= 0 ? Math.round(v) : null;
  };
  const fmtTime = iso => {
    const d = iso ? new Date(iso) : null;
    return (d && isFinite(d)) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
  };
  const fmtDateTime = iso => {
    const d = iso ? new Date(iso) : null;
    return (d && isFinite(d))
      ? d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' +
        d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : null;
  };
  const parseStored = (raw, fallback) => {
    if (raw == null || raw === '') return fallback;
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch (e) { return fallback; }
  };

  // ---------- HTTP (GM_xmlhttpRequest only) ----------
  function xhr(method, url, opts) {
    opts = opts || {};
    return new Promise((resolve, reject) => {
      if (!gmXhr) { reject(new Error('GM_xmlhttpRequest unavailable in this userscript manager')); return; }
      gmXhr({
        method, url, timeout: 20000,
        headers: opts.headers || {},
        data: opts.data,
        onload: r => {
          let json = null;
          try { json = JSON.parse(r.responseText); } catch (e) { /* non-JSON body */ }
          resolve({ status: r.status, headers: r.responseHeaders || '', json, text: r.responseText || '' });
        },
        onerror: () => reject(new Error('network error')),
        ontimeout: () => reject(new Error('timeout')),
      });
    });
  }
  function headerValue(rawHeaders, name) {
    const m = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*(.+)$', 'im').exec(rawHeaders || '');
    return m ? m[1].trim() : null;
  }
  function retryAfterMs(res) {
    const v = headerValue(res.headers, 'Retry-After');
    if (!v) return 5 * 60_000;
    const secs = Number(v);
    if (isFinite(secs)) return Math.max(1, secs) * 1000;
    const when = Date.parse(v);
    return isFinite(when) ? Math.max(1000, when - Date.now()) : 5 * 60_000;
  }
  function serverErrorCode(res) {
    const j = res.json || {};
    return String(j.error || j.code || j.message || ('HTTP ' + res.status));
  }
  const isSupersededCode = code => /session_superseded/i.test(String(code || ''));
  const isSupersededRes = res => !!res && res.status === 401 && isSupersededCode(serverErrorCode(res));
  const isSupersededError = e => !!e && e.status === 401 &&
    (isSupersededCode(e.message) || isSupersededRes(e.res));

  // Exponential backoff on consecutive failures: 60s -> 120s -> 240s
  // -> ... capped at 15 minutes. A server Retry-After (passed as
  // minDelayMs) is honoured: the wait is never shorter than it asks.
  // Reset on the next success (noteSuccess) or a manual key change.
  function noteFailure(kind, minDelayMs) {
    state.consecutiveFailures++;
    const expMs = Math.min(15 * 60_000, 60_000 * Math.pow(2, state.consecutiveFailures - 1));
    const delayMs = Math.max(expMs, minDelayMs || 0);
    state.backoffUntil = Date.now() + delayMs;
    state.backoffKind = kind;
    return delayMs;
  }
  function noteSuccess() {
    state.consecutiveFailures = 0;
    state.backoffUntil = 0;
    state.backoffKind = null;
  }
  function resetRetryState() {
    noteSuccess();
    state.supersededStreak = 0;
  }
  async function clearSession() { await gmSet(K.session, ''); }

  // ---------- dead API key ----------
  // Torn errors 2, 10, 13 and 18 mean the key itself is bad, and the
  // server's invalid_api_key / identity_mismatch at renewal means the
  // same. One such answer is enough: the key is remembered as dead by
  // fingerprint (never the key itself), so a reload cannot put it back
  // on the wire. A different saved key, or clearing, resets it.
  const DEAD_KEY_CODES = [2, 10, 13, 18];
  async function keyFingerprint(key) {
    const s = String(key || '');
    try {
      if (typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest &&
          typeof TextEncoder !== 'undefined') {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
        return Array.from(new Uint8Array(buf)).slice(0, 12)
          .map(b => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (e) { /* fall through to the local hash */ }
    let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = (h2 + Math.imul(c, i + 1)) >>> 0;
    }
    return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
  }
  function deadKeyText(rec) {
    const code = rec && rec.code != null ? String(rec.code) : '';
    const why = code === 'invalid_api_key'
        ? 'the Market Edge server rejected it at session renewal'
      : code === 'identity_mismatch'
        ? 'it belongs to a different Torn account than the ID this script is using'
      : 'Torn returned error ' + code + ' for it';
    return 'Stopped: this API key is marked dead because ' + why +
      '. No Torn calls and no session renewals are made with it. Save a different key in Settings to start again.';
  }
  async function markKeyDead(code) {
    const key = String(await gmGet(K.apiKey, '') || '').trim();
    if (!key) return;
    const rec = { fp: await keyFingerprint(key), code: String(code == null ? '' : code), at: Date.now() };
    state.deadKey = rec;
    await gmSet(K.deadKey, JSON.stringify(rec));
    state.banner = { kind: 'error', action: 'api', text: deadKeyText(rec) };
  }
  async function keyIsDead() {
    const stored = parseStored(await gmGet(K.deadKey, null), null);
    if (!stored || !stored.fp) { state.deadKey = null; return false; }
    const key = String(await gmGet(K.apiKey, '') || '').trim();
    if (!key) { state.deadKey = null; await gmSet(K.deadKey, ''); return false; }
    if (await keyFingerprint(key) !== stored.fp) {
      // A different key is saved: the old verdict no longer applies.
      state.deadKey = null; await gmSet(K.deadKey, '');
      return false;
    }
    state.deadKey = stored;
    return true;
  }

  // ---------- session / advisor ----------
  async function grabTornId() {
    const cached = Number(await gmGet(K.uid, 0)) || null;
    if (cached) return { id: cached }; // ID known: server verifies the key itself, skip profile call
    const apiKey = String(await gmGet(K.apiKey, '') || '').trim();
    if (!apiKey) return cached;
    try {
      const res = await tornXhr('https://api.torn.com/v2/user/profile?key=' + encodeURIComponent(apiKey));
      const prof = res.json && (res.json.profile || res.json);
      if (prof && prof.id) {
        await gmSet(K.uid, String(prof.id));
        return { id: Number(prof.id) };
      }
    } catch (e) { /* fall back to cached id */ }
    return cached ? { id: cached } : null;
  }
  async function deviceToken() {
    let t = String(await gmGet(K.device, '') || '');
    if (t.length >= 32) return t;
    const bytes = new Uint8Array(32);
    (window.crypto || crypto).getRandomValues(bytes);
    t = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    await gmSet(K.device, t);
    return t;
  }
  async function getSession(forceNew) {
    if (await keyIsDead()) { const e = new Error('api_key_dead'); e.status = 401; throw e; }
    if (!forceNew) {
      const cached = parseStored(await gmGet(K.session, null), null);
      if (cached && cached.token && cached.expires_at &&
          Date.parse(cached.expires_at) - Date.now() > 60_000) {
        if (cached.subscription) state.subscription = cached.subscription;
        return cached;
      }
    }
    const who = await grabTornId();
    if (!who) { const e = new Error('api_key_needed'); e.status = 400; throw e; }
    // Every session renewal (~15 min) proves the Torn ID is ours:
    // the saved key goes in the POST body (never a URL), the server
    // checks it against api.torn.com and discards it -- never stored
    // or logged there. Copied device/session tokens alone are
    // therefore useless within ~15 minutes.
    const apiKey = String(await gmGet(K.apiKey, '') || '').trim();
    if (!apiKey) { const e = new Error('api_key_needed'); e.status = 400; throw e; }
    const sessionBody = { torn_user_id: who.id, client_version: VERSION, device_token: await deviceToken(), api_key: apiKey };
    let res = await xhr('POST', SERVER + '/v1/session', {
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify(sessionBody),
    });
    if (res.status === 401 || res.status === 403) {
      const code = serverErrorCode(res);
      if (code === 'invalid_api_key' || code === 'identity_mismatch') await markKeyDead(code);
      await clearSession(); // bad key/mismatch: re-verify cleanly next attempt
    }
    // 503 (Torn throttle/outage): keep the cached session -- it may
    // still have minutes left, and the server may grace-renew it.
    if (res.json && res.json.subscription) {
      state.subscription = res.json.subscription;
      await gmSet(K.subscription, JSON.stringify(state.subscription));
      state.locked = !state.subscription.active;
    }
    if (res.status === 200 && res.json && res.json.token) {
      const session = {
        token: res.json.token,
        tier: res.json.tier || null,
        expires_at: res.json.expires_at || null,
        features: Array.isArray(res.json.features) ? res.json.features : [],
        subscription: res.json.subscription || null,
      };
      await gmSet(K.session, JSON.stringify(session));
      return session;
    }
    const err = new Error(serverErrorCode(res));
    err.status = res.status; err.res = res;
    throw err;
  }

  function authBanner(status, code) {
    if (isSupersededCode(code)) return 'Another session is active — this session was superseded. Close duplicate Market Edge tabs on this device, then refresh.';
    if (code === 'invalid_api_key') return 'Torn rejected your API key, so your Torn ID could not be verified. Check the key in Settings (Limited Access is enough), then refresh.';
    if (code === 'identity_mismatch') return 'That API key belongs to a different Torn account than the ID this script is using. Save the key for this account in Settings, then refresh.';
    if (code === 'verification_unavailable') return 'Could not verify your Torn ID right now — the Torn API did not answer or is throttling. Nothing is wrong with your key or subscription; try again in a few minutes.';
    if (code === 'verification_rate_limited') return 'Too many failed verification attempts from this connection. If your key is correct it will still be accepted — check it in Settings, wait a bit, then refresh.';
    if (code === 'rate_limited') return 'Too many requests right now — wait a bit, then refresh. Nothing is wrong with your key.';
    if (/expired/i.test(code)) return 'Subscription expired (' + code + '). Extend it, then refresh.';
    if (status === 401) return 'Session not recognised (' + code + '). Check your Torn API key and try again.';
    return 'Access denied (' + code + ').';
  }

  async function refresh(force) {
    const now = Date.now();
    if (state.loading) return;
    if (document.hidden && !force) return; // polling pauses while the tab is hidden
    if (now < state.backoffUntil && !force) {
      // A manual refresh may override failure/auth backoff, but never a
      // server Retry-After ('rate') wait.
      const when = fmtTime(new Date(state.backoffUntil).toISOString());
      state.banner = { kind: 'warn', text: state.backoffKind === 'rate'
        ? 'Rate limited — retry after ' + when + '.'
        : state.backoffKind === 'superseded'
          ? 'Another session is active — this session was superseded. Close duplicate advisor tabs on this device; retry after ' + when + '.'
          : 'Advisor server unreachable — retrying after ' + when + ' (backoff).' };
      render(); return;
    }
    if (!force && state.lastAttemptAt && now - state.lastAttemptAt < REFRESH_MS) return;
    // Manual refresh always forces a fresh session+advisor+holdings+
    // live-price fetch, bypassing the 60s background throttle and the
    // ETag cache. Only a 5s double-click guard applies; a server 429
    // is surfaced with its Retry-After instead of silently blocking.
    if (force && state.lastManualAt && now - state.lastManualAt < 5_000) {
      state.banner = { kind: 'info', text: 'Refresh just ran — wait a few seconds.' };
      render(); return;
    }
    if (force) { state.lastManualAt = now; state.backoffUntil = 0; state.backoffKind = null; }
    if (!String(await gmGet(K.apiKey, '') || '').trim() &&
        !Number(await gmGet(K.uid, 0))) { state.setup = 'api'; render(); return; }
    if (await keyIsDead()) {
      // Marked dead: no session renewal, no Torn call, just the reason.
      state.banner = { kind: 'error', action: 'api', text: deadKeyText(state.deadKey) };
      render(); return;
    }

    state.loading = true;
    state.refreshing = !!force;
    if (force) { state.banner = { kind: 'info', text: 'Refreshing…' }; render(); }
    state.lastAttemptAt = now;
    // session_superseded: clear the token and re-session ONCE per
    // refresh; if it happens again, banner instead of ping-ponging
    // sessions with the other client.
    let supersededSeen = false;
    let reSessionUsed = false;
    const sessionWithRetry = async forceNew => {
      try {
        return await getSession(forceNew);
      } catch (e) {
        if (!isSupersededError(e)) throw e;
        supersededSeen = true;
        await clearSession();
        if (reSessionUsed) throw e;
        reSessionUsed = true;
        return await getSession(true);
      }
    };
    try {
      let session = await sessionWithRetry(!!force);
      const etag = force ? '' : await gmGet(K.etag, ''); // manual refresh bypasses ETag/304
      const headers = { Authorization: 'Bearer ' + session.token };
      if (etag) headers['If-None-Match'] = etag;
      let res = await xhr('GET', SERVER + '/v1/advisor', { headers });

      if (res.status === 401 && !reSessionUsed) { // token invalid/superseded: one fresh session, one retry
        if (isSupersededRes(res)) { supersededSeen = true; await clearSession(); }
        reSessionUsed = true;
        session = await sessionWithRetry(true);
        res = await xhr('GET', SERVER + '/v1/advisor', {
          headers: Object.assign({}, headers, { Authorization: 'Bearer ' + session.token }),
        });
      } else if (isSupersededRes(res)) {
        supersededSeen = true;
        await clearSession();
      }

      if (res.status === 200 && res.json && Array.isArray(res.json.stocks)) {
        state.payload = res.json;
        state.greyed = false;
        noteSuccess();
        if (supersededSeen) {
          state.supersededStreak++;
          state.banner = state.supersededStreak >= 2
            ? { kind: 'warn', text: 'Another session appears active — this session keeps being superseded. Desktop + PDA can run together; close duplicate tabs on this device so its sessions stop replacing each other.' }
            : null;
        } else {
          state.supersededStreak = 0;
          state.banner = force ? { kind: 'info', text: 'Refreshed — signals from ' + fmtTime(res.json.generated_at) + ' (server updates every 15 min).' } : null;
        }
        try { await gmSet(K.payload, JSON.stringify(res.json)); } catch (e) {}
        const newEtag = headerValue(res.headers, 'ETag');
        if (newEtag) { try { await gmSet(K.etag, newEtag); } catch (e) {} }
      } else if (res.status === 304) {
        state.greyed = false;
        noteSuccess();
        if (supersededSeen) {
          state.supersededStreak++;
          if (state.supersededStreak >= 2) {
            state.banner = { kind: 'warn', text: 'Another session appears active — this session keeps being superseded. Desktop + PDA can run together; close duplicate tabs on this device so its sessions stop replacing each other.' };
          } else state.banner = null;
        } else {
          state.supersededStreak = 0;
          state.banner = force ? { kind: 'info', text: 'Refreshed — server signals unchanged (generated ' + fmtTime(state.payload && state.payload.generated_at) + ', updates every 15 min).' }
            : null; // 304 is success: clear stale offline/backoff banner
        }
      } else if (res.status === 403 && /device_not_bound/.test(serverErrorCode(res))) {
        // Device was evicted (newer devices bound): silently re-session
        // (auto-binds this device) and retry once. No user action.
        await clearSession();
        session = await getSession(true);
        res = await xhr('GET', SERVER + '/v1/advisor', {
          headers: { Authorization: 'Bearer ' + session.token },
        });
        if (res.status === 200 && res.json && Array.isArray(res.json.stocks)) {
          state.payload = res.json; state.greyed = false; noteSuccess();
          state.banner = null;
          await gmSet(K.payload, JSON.stringify(res.json));
          const et2 = headerValue(res.headers, 'ETag');
          if (et2) await gmSet(K.etag, et2);
        } else {
          state.greyed = !!state.payload; noteFailure('auth');
          state.banner = { kind: 'error', action: 'refresh',
            text: authBanner(res.status, serverErrorCode(res)) };
        }
      } else if (res.status === 403 && /subscription_expired/.test(serverErrorCode(res))) {
        await clearSession();
        if (res.json && res.json.subscription) state.subscription = res.json.subscription;
        state.locked = true; state.greyed = false; state.banner = null;
        noteFailure('auth');
      } else if (res.status === 401 || res.status === 403) {
        await clearSession();
        state.greyed = !!state.payload;
        const superseded = isSupersededRes(res);
        noteFailure(superseded ? 'superseded' : 'auth');
        state.banner = {
          kind: 'error', action: superseded ? 'refresh' : 'api',
          text: authBanner(res.status, serverErrorCode(res)) +
            (state.payload ? ' Showing last data from ' + fmtTime(state.payload.generated_at) + '.' : ''),
        };
      } else if (res.status === 429) {
        noteFailure('rate', retryAfterMs(res));
        state.banner = { kind: 'warn', text: 'Rate limited by the advisor server — retry after ' + fmtTime(new Date(state.backoffUntil).toISOString()) + '.' };
      } else {
        throw new Error(serverErrorCode(res));
      }
      render();
      try { await refreshHoldings(!!force); } catch (e) { /* holdings failure never marks advisor offline */ }
    } catch (e) {
      if (isSupersededError(e)) {
        await clearSession();
        state.greyed = !!state.payload;
        noteFailure('superseded');
        state.banner = {
          kind: 'error', action: 'refresh',
          text: 'Another session is active — this session was superseded again. ' +
            'Close duplicate advisor tabs on this device, then refresh.' +
            (state.payload ? ' Showing last data from ' + fmtTime(state.payload.generated_at) + '.' : ''),
        };
      } else if (e && /subscription_expired/.test(e.message || '')) {
        await clearSession();
        state.locked = true; state.greyed = false;
        noteFailure('auth');
        state.banner = null; // locked panel shows payment instructions only
      } else if (e && /api_key_needed/.test(e.message || '')) {
        state.setup = 'api'; state.banner = null;
      } else if (e && /verification_unavailable/.test(e.message || '')) {
        await clearSession();
        state.greyed = !!state.payload;
        noteFailure('failure');
        state.banner = {
          kind: 'warn', action: 'refresh',
          text: authBanner(503, 'verification_unavailable') +
            (state.payload ? ' Showing last data from ' + fmtTime(state.payload.generated_at) + '.' : ''),
        };
      } else if (e && /api_key_dead/.test(e.message || '')) {
        state.banner = { kind: 'error', action: 'api', text: deadKeyText(state.deadKey) };
      } else if (e && (e.status === 401 || e.status === 403)) {
        await clearSession();
        state.greyed = !!state.payload;
        noteFailure('auth');
        state.banner = {
          kind: 'error', action: 'api',
          text: authBanner(e.status, e.message) +
            (state.payload ? ' Showing last data from ' + fmtTime(state.payload.generated_at) + '.' : ''),
        };
      } else if (e && e.status === 429) {
        noteFailure('rate', retryAfterMs(e.res || { headers: '' }));
        state.banner = { kind: 'warn', text: 'Rate limited by the advisor server — retry after ' + fmtTime(new Date(state.backoffUntil).toISOString()) + '.' };
      } else {
        noteFailure('failure');
        state.banner = {
          kind: 'warn',
          text: (state.payload
            ? 'Offline — advisor server unreachable (' + (e && e.message ? e.message : 'network error') + '), showing cached data from ' + fmtTime(state.payload.generated_at) + '.'
            : 'Advisor server unreachable (' + (e && e.message ? e.message : 'network error') + '). Check your connection, then refresh.') +
            ' Retrying after ' + fmtTime(new Date(state.backoffUntil).toISOString()) + ' (backoff).',
        };
      }
      render();
    } finally {
      state.loading = false;
      state.refreshing = false;
      render();
    }
  }

  // ---------- holdings (local only, api.torn.com only) ----------
  function parseHoldings(resp) {
    const stocks = (state.payload && state.payload.stocks) || [];
    const byId = {}, byAcr = {};
    for (const s of stocks) {
      if (s.id != null) byId[Number(s.id)] = String(s.acronym || '').toUpperCase();
      if (s.acronym) byAcr[String(s.acronym).toUpperCase()] = String(s.acronym).toUpperCase();
    }
    const raw = resp && (resp.stocks || resp.stock || resp.holdings);
    const list = Array.isArray(raw) ? raw
      : raw && typeof raw === 'object' ? Object.entries(raw).map(([id, s]) => Object.assign({ id: Number(id) }, s)) : [];
    const out = {};
    for (const h of list) {
      if (!h || typeof h !== 'object') continue;
      const hid = h.id != null ? h.id : (h.stock_id != null ? h.stock_id : h.stockId);
      const rawAcr = (typeof h.acronym === 'string' && h.acronym) ||
        (typeof h.stock === 'string' && h.stock) ||
        (typeof h.symbol === 'string' && h.symbol) || null;
      const acr = rawAcr ? byAcr[String(rawAcr).trim().toUpperCase()] : byId[Number(hid)];
      let shares = num(h.total_shares != null ? h.total_shares
        : h.shares != null ? h.shares
        : h.amount != null ? h.amount : h.quantity);
      if (shares == null && Array.isArray(h.transactions)) {
        shares = h.transactions.reduce((a, tx) => a + (num(tx.shares != null ? tx.shares : tx.amount) || 0), 0);
      }
      const lots = Array.isArray(h.transactions) ? h.transactions.map(tx => ({
        shares: num(tx.shares != null ? tx.shares : tx.amount),
        price: num(tx.price != null ? tx.price : tx.bought_price),
        timestamp: num(tx.timestamp != null ? tx.timestamp : tx.time),
      })).filter(l => l.shares != null && l.shares > 0) : [];
      if (acr && shares != null && shares > 0) out[acr] = { shares, lots };
    }
    return out;
  }

  // Torn API calls are paced at least TORN_API_MIN_GAP_MS apart and
  // never run concurrently, well under Torn's per-user rate limit.
  let lastTornCallAt = 0;
  let tornBackoffUntil = 0; // Torn 429 / error-code-5 backoff, honoured by all Torn calls
  let tornCallChain = Promise.resolve();
  function tornXhr(url) {
    const run = async () => {
      if (await keyIsDead()) {
        // A dead key never reaches Torn again: no call, no retry.
        return { status: 0, headers: '', text: '', dead: true,
          json: { error: { code: 0, error: 'API key stopped on this device (marked dead)' } } };
      }
      if (Date.now() < tornBackoffUntil) {
        return { status: 429, headers: '', json: { error: { code: 5, error: 'Too many requests (local backoff)' } }, text: '' };
      }
      const wait = lastTornCallAt + TORN_API_MIN_GAP_MS - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      lastTornCallAt = Date.now();
      const res = await xhr('GET', url);
      const code = res.json && res.json.error && Number(res.json.error.code);
      if (res.status === 429 || code === 5) tornBackoffUntil = Date.now() + retryAfterMs(res);
      if (DEAD_KEY_CODES.includes(code)) await markKeyDead(code);
      return res;
    };
    const p = tornCallChain.then(run, run);
    tornCallChain = p.then(() => {}, () => {});
    return p;
  }

  // Live prices from v2/torn/stocks: {stocks:[{id, acronym,
  // market:{price}}]}. Older/object shapes handled too. Matched to
  // payload stocks by id first, then acronym. Local only.
  function parseLivePrices(resp) {
    const stocks = (state.payload && state.payload.stocks) || [];
    const byId = {}, byAcr = {};
    for (const s of stocks) {
      if (s.id != null) byId[Number(s.id)] = String(s.acronym || '').toUpperCase();
      if (s.acronym) byAcr[String(s.acronym).toUpperCase()] = String(s.acronym).toUpperCase();
    }
    const raw = resp && (resp.stocks || resp.stock);
    const list = Array.isArray(raw) ? raw
      : raw && typeof raw === 'object' ? Object.entries(raw).map(([id, s]) => Object.assign({ id: Number(id) }, s)) : [];
    const out = {};
    for (const h of list) {
      if (!h || typeof h !== 'object') continue;
      const hid = h.id != null ? h.id : (h.stock_id != null ? h.stock_id : h.stockId);
      const rawAcr = (typeof h.acronym === 'string' && h.acronym) ||
        (typeof h.stock === 'string' && h.stock) ||
        (typeof h.symbol === 'string' && h.symbol) || null;
      const acr = byId[Number(hid)] || (rawAcr ? byAcr[String(rawAcr).trim().toUpperCase()] : null);
      const price = num(h.market && h.market.price != null ? h.market.price
        : h.current_price != null ? h.current_price : h.price);
      if (acr && price != null && price > 0) out[acr] = price;
    }
    return out;
  }

  async function refreshLivePrices(apiKey, force) {
    if (!force && state.livePricesAt && Date.now() - state.livePricesAt < LIVE_PRICE_TTL_MS) return;
    if (!force) { // cross-tab reuse: another tab may have just fetched
      const c = parseStored(await gmGet(K.cachePrices, null), null);
      if (c && c.at && Date.now() - c.at < LIVE_PRICE_TTL_MS && c.prices && Object.keys(c.prices).length) {
        state.livePrices = c.prices; state.livePricesAt = c.at; state.livePriceError = false; return;
      }
    }
    try {
      const res = await tornXhr('https://api.torn.com/v2/torn/stocks?key=' + encodeURIComponent(apiKey));
      const prices = res.json && !res.json.error ? parseLivePrices(res.json) : {};
      if (Object.keys(prices).length) {
        state.livePrices = prices;
        state.livePricesAt = Date.now();
        state.livePriceError = false;
        await gmSet(K.cachePrices, JSON.stringify({ at: state.livePricesAt, prices }));
      } else {
        state.livePriceError = true; // fall back to server payload price (labelled stale)
      }
    } catch (e) {
      state.livePriceError = true;
    }
  }

  // Effective price for P&L / cost math: live Torn price when fresh,
  // otherwise the (possibly stale) server payload price.
  function effectivePrice(stock) {
    const acr = String(stock.acronym || '').toUpperCase();
    const live = num(state.livePrices[acr]);
    if (live != null && state.livePricesAt && Date.now() - state.livePricesAt < LIVE_PRICE_TTL_MS * 5) {
      return { price: live, live: true };
    }
    return { price: num(stock.price), live: false };
  }

  // Bank lock auto-detect, local only. Torn city bank is strictly
  // one investment at a time: while city_bank is present (amount>0,
  // until in the future) the money is locked until maturity and NO
  // new money can go in, so bank APR is not an alternative for new
  // cash and badges read plain BUY NEXT. Balance proves nothing
  // about the cap (principal + accrued interest exceeds $2B with no
  // Oil Rig), so no cap is inferred. Only when no investment is
  // active does the badge compare against the best offered term
  // (max rate across /v2/torn/bank terms, re-read on refresh; the
  // best term is not always 3 months), scaled by a self-calibrating
  // personal factor: when a fresh investment is first seen on the
  // same rate-day it was made, factor = city_bank.interest_rate /
  // base rate for that duration (captures merits/TCI without
  // assuming points-vs-multiplier). Until calibrated, the best base
  // rate is used and labelled base. Balance is never sent or stored.
  function parseBankInfo(resp) {
    const m = resp && (resp.money || resp);
    if (!m || typeof m !== 'object') return null;
    // Liquid (Ahmed, 2026-12-22): on hand + vault + faction balance
    // the player typed in (manual only, default 0 — not every faction
    // grants API faction access, so the API faction figure is NOT
    // auto-used). The bank can only lock: nothing liquid stays in it,
    // so bank money is never spendable and never counted here, locked
    // or matured. Balances stay in memory on this device only.
    const cash = num(m.wallet);
    const vault = num(m.vault);
    const cb = m.city_bank;
    if (!cb || typeof cb !== 'object') return { locked: false, cash, vault };
    const amount = num(cb.amount);
    const until = num(cb.until);
    const locked = (amount != null && amount > 0) &&
      (until == null || until * 1000 > Date.now());
    return {
      locked,
      until,
      duration: num(cb.duration),
      rate: num(cb.interest_rate),
      investedAt: num(cb.invested_at),
      cash,
      vault,
    };
  }
  // Money the player can actually spend on a block right now.
  function availableFunds() {
    if (state.cash == null && state.vault == null && !(state.factionManual > 0)) return null;
    return (state.cash || 0) + (state.vault || 0) + (state.factionManual || 0);
  }
  // Anchor range text for MCS/EVL/CBD: native unit first, then the
  // dated market anchors as a range — never one blended figure. The
  // ranking default is the labelled market-default anchor (same
  // replacement-cost family for all three); the player's own number,
  // when set, replaces it entirely.
  function anchorText(stock) {
    const anchors = (Array.isArray(stock && stock.anchors) ? stock.anchors : [])
      .filter(a => a && num(a.value) > 0);
    const date = fmtDateTime(state.payload && state.payload.values_updated_at);
    if (anchors.length > 1) {
      const vals = anchors.map(a => num(a.value));
      return 'market anchors ' + fmtMoney(Math.min(...vals)) + '–' +
        fmtMoney(Math.max(...vals)) + ' (' +
        anchors.map(a => a.label + ' ' + fmtMoney(a.value)).join(', ') + ')' +
        (date ? ', values ' + date : '');
    }
    const dflt = num(stock && stock.payout_value);
    return dflt != null
      ? 'market-default anchor ' + fmtMoney(dflt) + (date ? ' (values ' + date + ')' : '')
      : 'no market anchor in payload';
  }
  function parseBankGrid(resp) {
    const raw = resp && (resp.bank || resp.terms);
    const list = Array.isArray(raw) ? raw
      : raw && typeof raw === 'object' ? Object.values(raw) : [];
    const terms = list.map(t => ({ days: num(t.days != null ? t.days : t.duration), rate: num(t.rate != null ? t.rate : t.interest_rate) }))
      .filter(t => t.days > 0 && t.rate > 0);
    if (!terms.length) return null;
    return { terms, best: terms.reduce((a, t) => t.rate > a.rate ? t : a) };
  }
  // Offered rates change daily ~00:05 GMT; a factor is only valid
  // when the investment was made under the current grid.
  function lastRateChangeMs(now) {
    const d = new Date(now);
    let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 5);
    if (t > now) t -= 86400000;
    return t;
  }
  function bankIsLocked() {
    if (state.bankMode === 'locked') return true;
    if (state.bankMode === 'unlocked') return false;
    if (state.bankLocked === true && state.bankUntil && state.bankUntil * 1000 <= Date.now()) return false;
    return state.bankLocked === true;
  }
  // Lock state/maturity/factor only — balances are never persisted.
  async function persistBank() {
    await gmSet(K.bankDetected, JSON.stringify({
      locked: state.bankLocked, until: state.bankUntil, lockedRate: state.bankLockedRate,
      factor: state.bankFactor, best: state.bankBestBase,
      at: state.bankCheckedAt, ratesAt: state.bankRatesCheckedAt,
    }));
  }
  async function refreshBank(apiKey, force) {
    const now = Date.now();
    const lockFresh = state.bankCheckedAt && now - state.bankCheckedAt < BANK_TTL_MS &&
      !(state.bankLocked && state.bankUntil && state.bankUntil * 1000 <= now);
    // Cash moves, so money re-reads on the holdings cadence even
    // while the bank lock state itself is still fresh.
    const moneyFresh = state.moneyCheckedAt && now - state.moneyCheckedAt < HOLDINGS_TTL_MS;
    if (!force && lockFresh && moneyFresh && state.bankRatesCheckedAt && now - state.bankRatesCheckedAt < BANK_RATES_TTL_MS) return;
    try {
      let info = null;
      if (force || !lockFresh || !moneyFresh) {
        const res = await tornXhr('https://api.torn.com/v2/user/money?key=' + encodeURIComponent(apiKey));
        if (res.json && !res.json.error) {
          info = parseBankInfo(res.json);
          // Stamp TTL on ANY non-error response, including a null
          // city_bank (no investment) — otherwise this repeats
          // every refresh.
          state.bankCheckedAt = Date.now();
          if (info) {
            state.bankLocked = info.locked;
            if (info.until) state.bankUntil = info.until;
            state.bankLockedRate = info.locked && info.rate > 0 ? info.rate : null;
            if (info.cash != null) state.cash = info.cash;
            if (info.vault != null) state.vault = info.vault;
            state.moneyCheckedAt = Date.now();
          }
        }
      }
      if (force || !(state.bankRatesCheckedAt && now - state.bankRatesCheckedAt < BANK_RATES_TTL_MS)) {
        const res = await tornXhr('https://api.torn.com/v2/torn/bank?key=' + encodeURIComponent(apiKey));
        if (res.json && !res.json.error) {
          const grid = parseBankGrid(res.json);
          state.bankRatesCheckedAt = Date.now();
          if (grid) {
            state.bankBestBase = grid.best;
            // Self-calibrate on a fresh investment made under the
            // current grid.
            if (info && info.locked && info.rate > 0 && info.duration > 0 &&
                info.investedAt && info.investedAt * 1000 >= lastRateChangeMs(Date.now())) {
              const term = grid.terms.find(t => t.days === info.duration);
              if (term) state.bankFactor = info.rate / term.rate;
            }
          }
        }
      }
      await persistBank();
    } catch (e) { /* keep previous detection */ }
  }

  async function refreshHoldings(force) {
    const apiKey = String(await gmGet(K.apiKey, '') || '').trim();
    if (!apiKey || !state.payload) return;
    if (!force && state.holdingsCheckedAt && Date.now() - state.holdingsCheckedAt < HOLDINGS_TTL_MS) {
      await refreshLivePrices(apiKey, false);
      await refreshBank(apiKey, false);
      render(); return;
    }
    if (!force) { // cross-tab reuse
      const c = parseStored(await gmGet(K.cacheHoldings, null), null);
      if (c && c.at && Date.now() - c.at < HOLDINGS_TTL_MS && c.holdings) {
        state.holdings = c.holdings; state.holdingsCheckedAt = c.at;
        await refreshLivePrices(apiKey, false);
        await refreshBank(apiKey, false);
        render(); return;
      }
    }
    try {
      let res = await tornXhr('https://api.torn.com/v2/user/stocks?key=' + encodeURIComponent(apiKey));
      let holdings = res.json ? parseHoldings(res.json) : {};
      // The v1 fallback is for a v2 shape we could not read, never for
      // an error answer: an error means the key or the read failed, and
      // asking again on the old endpoint only repeats it.
      if (!(res.json && res.json.error) && !Object.keys(holdings).length) {
        res = await tornXhr('https://api.torn.com/user/?selections=stocks&key=' + encodeURIComponent(apiKey));
        if (res.json) holdings = parseHoldings(res.json);
      }
      if (res.json && res.json.error) {
        state.banner = state.deadKey
          ? { kind: 'error', action: 'api', text: deadKeyText(state.deadKey) }
          : { kind: 'warn', action: 'api', text: Number(res.json.error.code) === 16 ? 'Holdings unavailable: Torn API error 16 (access level too low) — a Minimal Access key cannot read holdings. If your key is Minimal, create a Limited Access key (Torn Settings → API Keys → Create New Key → Limited Access), then tap Change API key and save the new key here. Limited is enough; Full works but is more than this needs. Signals still shown.' : 'Holdings unavailable: Torn API error ' + (res.json.error.code || '') + ' — check the API key (Limited Access is enough; Minimal is too low — replace it via Change API key; Full works but is more than this needs). Signals still shown.' };
      } else {
        state.holdings = holdings;
        state.holdingsCheckedAt = Date.now();
        await gmSet(K.cacheHoldings, JSON.stringify({ at: state.holdingsCheckedAt, holdings }));
      }
    } catch (e) {
      // Keep previous holdings; signals remain usable without them.
    }
    await refreshLivePrices(apiKey, !!force);
    await refreshBank(apiKey, !!force);
    render();
  }

  // ---------- local personalization ----------
  const acrOf = s => String((s && s.acronym) || '').toUpperCase();
  const isPassive = s => !!s && (s.passive === true || s.benefit_kind === 'passive' ||
    (Array.isArray(s.flags) && s.flags.includes('passive')));
  // Own valuation for MCS/EVL/CBD: $ per payout of one block.
  // Default = server market payout_value; the player's number wins.
  function payoutValue(stock) {
    const acr = acrOf(stock);
    if (VALUED[acr] && num(state.valuation[acr]) > 0) return num(state.valuation[acr]);
    return num(stock && stock.payout_value);
  }
  function hasOwnValuation(stock) {
    const acr = acrOf(stock);
    return !!(VALUED[acr] && num(state.valuation[acr]) > 0);
  }
  // First-block ROI %/yr at the player's own valuation where set,
  // otherwise the server figure. ROI carries its block price with it:
  // cost = req x current (live) price, so it moves with the market.
  function effectiveRoi(stock, price) {
    const acr = acrOf(stock);
    if (VALUED[acr] && hasOwnValuation(stock)) {
      const req = num(stock.req_shares) ||
        (Array.isArray(stock.blocks) && stock.blocks[0] ? num(stock.blocks[0].shares) : null);
      const freq = num(stock.freq_days) || 7;
      const px = price != null ? price : num(stock.price);
      if (req > 0 && px > 0) return payoutValue(stock) * 365 / freq / (req * px) * 100;
    }
    return num(stock.roi_year_pct);
  }
  // Passive perk status from lot timestamps (estimate): the date
  // cumulative held shares first reached the block requirement,
  // +7 days. Sales remove newest lots first, so this can only be
  // approximate — labelled as such wherever shown.
  function passiveStatus(stock, info) {
    const req = num(stock.req_shares) ||
      (Array.isArray(stock.blocks) && stock.blocks[0] ? num(stock.blocks[0].shares) : null);
    if (!req || info.owned < 1) return null;
    const lots = (info.lots || []).filter(l => l.timestamp > 0)
      .slice().sort((a, b) => a.timestamp - b.timestamp);
    let cum = 0, reachedAt = null;
    for (const l of lots) { cum += l.shares || 0; if (cum >= req) { reachedAt = l.timestamp; break; } }
    if (!reachedAt) return { live: null, text: 'perk live 7 days after the block was completed' };
    const liveAt = (reachedAt + 7 * 86400) * 1000;
    if (liveAt <= Date.now()) return { live: true, text: 'perk live (est. from purchase lots)' };
    const d = new Date(liveAt);
    return { live: false, text: 'perk live ~' +
      d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' (est.)' };
  }
  // Owned blocks from the server block table: block 1 needs req shares,
  // each further block doubles the increment, so n blocks need
  // req * (2^n - 1) shares in total. If the shares owned fall short of
  // the cumulative target for the next block, the next block is partly
  // owned: only the remaining shares (cumulative target minus owned,
  // e.g. req - shares for a partial first block) still need buying, so
  // cost and ROI are figured on the remaining spend, not the full
  // increment.
  function ownedInfo(stock) {
    const acr = String(stock.acronym || '').toUpperCase();
    const shares = state.holdings[acr] ? state.holdings[acr].shares : 0;
    const blocks = Array.isArray(stock.blocks) ? stock.blocks : [];
    const nb = stock.next_block || null;
    let req = blocks.length ? num(blocks[0].shares) : null;
    if (!(req > 0) && nb) req = num(nb.shares);
    let owned = 0;
    if (req && req > 0 && shares > 0) {
      while (shares >= req * (Math.pow(2, owned + 1) - 1)) owned++;
    }
    const eff = effectivePrice(stock);
    const price = eff.price;
    // firstRoi is the FIRST block's ROI (stock.roi_year_pct): annual
    // benefit / (req * price). Marginal ROI on the spend still
    // required is therefore firstRoi * req / remaining — e.g. a
    // third block (remaining = 4*req when unstarted) earns
    // firstRoi/4, NOT firstRoi. (Server block rows already carry
    // the halved roi; do not apply req/remaining to those.)
    const makeNext = (n, fullShares, fullCost, firstRoi) => {
      if (!(fullShares > 0)) return null;
      const cumulative = (req && req > 0)
        ? req * (Math.pow(2, owned + 1) - 1) // cumulative target for next block
        : shares + fullShares;
      let remaining = cumulative - shares;
      if (!(remaining > 0) || remaining > fullShares) remaining = fullShares;
      const partial = shares > 0 && remaining < fullShares;
      return {
        n,
        shares: remaining, // shares still to buy (remaining when partial)
        remaining,
        fullShares,
        cumulative,
        partial,
        cost: price != null ? remaining * price
          : fullCost != null ? fullCost * remaining / fullShares : null,
        roi: (firstRoi != null && req > 0) ? firstRoi * req / remaining : null,
        // Return on capital per payout period (brief Four): one
        // payout's value over the spend still required. Annualised
        // roi above is this scaled by 365/freq and is what ranking
        // compares across 7d/31d cycles.
        roiPeriod: (() => { const pv = payoutValue(stock);
          const c = price != null ? remaining * price : null;
          return (pv != null && c > 0) ? pv / c * 100 : null; })(),
        freqDays: num(stock.freq_days) || null,
        blockPrice: price,
        baseRoi: firstRoi,
      };
    };
    let next = null;
    if (blocks.length) {
      const row = blocks.find(b => Number(b.n) === owned + 1) || blocks[owned] || null;
      if (row) {
        const increment = num(row.shares) != null ? num(row.shares)
          : (req && req > 0 ? req * Math.pow(2, owned) : null);
        next = makeNext(Number(row.n) || owned + 1, increment, num(row.cost), effectiveRoi(stock, price));
      }
    } else if (nb && owned === 0) {
      next = makeNext(1, num(nb.shares), num(nb.cost), effectiveRoi(stock, price) != null ? effectiveRoi(stock, price) : num(nb.roi_year_pct));
    }
    // Blocks beyond the server table (n>4) and the MCS 10-block cap:
    // synthesise the next increment from req doubling so long-held
    // positions still rank; never advise past a hard cap.
    if (!next && req > 0 && !(num(stock.max_blocks) && owned >= num(stock.max_blocks))) {
      next = makeNext(owned + 1, req * Math.pow(2, owned), null, effectiveRoi(stock, price));
    }
    if (num(stock.max_blocks) && owned >= num(stock.max_blocks)) next = null;
    const lots = (state.holdings[acr] && Array.isArray(state.holdings[acr].lots)) ? state.holdings[acr].lots : [];
    const lotRows = lots.map(l => {
      const grossPl = (price != null && l.price != null) ? (price - l.price) * l.shares : null;
      const fee = (price != null) ? price * l.shares * SELL_FEE_RATE : null;
      const pl = grossPl != null ? grossPl - fee : null; // net of 0.1% sell fee
      const cost = l.price != null ? l.price * l.shares : null;
      return Object.assign({}, l, {
        pl, grossPl, fee,
        plPct: (pl != null && cost > 0) ? pl / cost * 100 : null,
        breakEven: l.price != null ? l.price / (1 - SELL_FEE_RATE) : null,
        netProceeds: price != null ? price * l.shares * (1 - SELL_FEE_RATE) : null,
      });
    });
    const costShares = lotRows.filter(l => l.price != null).reduce((a,l)=>a+l.shares,0);
    const blended = costShares > 0 ? lotRows.filter(l=>l.price!=null).reduce((a,l)=>a+l.shares*l.price,0)/costShares : null;
    const totalPl = lotRows.some(l=>l.pl!=null) ? lotRows.reduce((a,l)=>a+(l.pl||0),0) : null;
    const totalGrossPl = lotRows.some(l=>l.grossPl!=null) ? lotRows.reduce((a,l)=>a+(l.grossPl||0),0) : null;
    const totalFee = (price != null && shares > 0) ? price * shares * SELL_FEE_RATE : null;
    const breakEven = blended != null ? blended / (1 - SELL_FEE_RATE) : null;
    const netProfitable = totalPl != null ? totalPl > 0 : null;
    // partial progress toward next block
    let progress = null;
    if (next && shares > 0) {
      const doneShares = next.fullShares - next.remaining;
      progress = { doneShares, pct: next.fullShares>0 ? Math.max(0,Math.min(100,doneShares/next.fullShares*100)) : 0 };
    }
    return { shares, owned, next, lots: lotRows, blended, totalPl, totalGrossPl, totalFee, breakEven, netProfitable, progress, price, priceLive: eff.live, req, roi: effectiveRoi(stock, price) };
  }

  function rawSignal(stock, tab) {
    const raw = tab === 'swing' ? stock.signal_swing
      : tab === 'day' ? stock.signal_day
      : stock.signal_long;
    return raw ? String(raw).toUpperCase() : null;
  }
  // A SELL is only shown when selling now is net profitable after
  // Torn's 0.1% sell fee (when lot cost is known). Otherwise HOLD
  // until the break-even price, so the fee never turns a shown
  // profit into a real loss.
  function feeBlockedSell(stock, tab, info) {
    return rawSignal(stock, tab) === 'SELL' && info.shares > 0 &&
      info.netProfitable === false;
  }
  // Comparison APR for NEW money, only when the bank is unlocked:
  // best offered base term scaled by the self-calibrated personal
  // factor when known; otherwise the best base rate (or the server
  // payload base APR), labelled base so the two are never confused.
  // While locked there is no comparison rate: the locked rate
  // cannot be earned by new cash.
  function bankAprPct() {
    if (bankIsLocked()) return null;
    if (state.bankBestBase && state.bankBestBase.rate > 0) {
      return state.bankFactor > 0 ? state.bankBestBase.rate * state.bankFactor
        : state.bankBestBase.rate;
    }
    return state.payload ? num(state.payload.bank_apr_pct) : null;
  }
  function bankLockedNote() {
    if (!bankIsLocked()) return null;
    const rate = state.bankLockedRate > 0
      ? ' · locked rate ' + state.bankLockedRate.toFixed(1) + '% APR (info only)' : '';
    if (state.bankMode === 'locked') return 'bank locked (override)' + rate;
    if (state.bankUntil) {
      const days = Math.max(0, Math.ceil((state.bankUntil * 1000 - Date.now()) / 86400000));
      const d = new Date(state.bankUntil * 1000);
      return 'bank locked until ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) +
        ' (' + days + 'd) — no new money can go in' + rate;
    }
    return 'bank locked — no new money can go in' + rate;
  }
  // At/after maturity the bank can take new money again, so compare
  // the best ready next block against the best rate available THEN.
  // While locked this never runs and badges stay plain BUY NEXT.
  function bankMaturityNote(rows) {
    if (bankIsLocked() || !state.bankUntil || state.bankUntil * 1000 > Date.now()) return null;
    const apr = bankAprPct();
    const top = (rows || []).filter(r => !r.stretched && r.info.next && r.info.next.roi != null && !(isPassive(r.s) && r.info.owned >= 1))
      .sort((a, b) => b.info.next.roi - a.info.next.roi)[0];
    if (apr == null || !top) return null;
    const roi = top.info.next.roi;
    return 'Bank matured — best ready next block ' + (top.s.acronym || '?') + ' ' + roi.toFixed(1) +
      '%/yr vs best bank APR now ' + apr.toFixed(1) + '%: ' +
      (roi >= apr ? 'the block beats the bank.' : 'the bank beats the block — fill the bank first.');
  }
  function bankAprLabel() {
    if (bankIsLocked()) return bankLockedNote();
    const apr = bankAprPct();
    if (apr == null) return null;
    const term = state.bankBestBase && state.bankBestBase.days
      ? 'best offered term ' + state.bankBestBase.days + 'd, ' : '';
    return (state.bankFactor > 0 && state.bankBestBase
      ? 'your bank APR ' + apr.toFixed(1) + '% (' + term + 'incl. merits)'
      : 'base bank APR ' + apr.toFixed(1) + '% (' + term + 'before merits)');
  }
  // Plain BUY NEXT when the bank is locked (new cash cannot go in),
  // when the next block beats the best offered bank APR, or when no
  // comparison rate is known. Below it, BUY NEXT · BANK FIRST.
  function buyNextBadge(info, stock) {
    if (stock && isPassive(stock) && info.owned >= 1) return null;
    if (!info.next || info.next.roi == null || info.next.roi < 15) return null;
    const apr = bankAprPct();
    if (bankIsLocked() || apr == null || info.next.roi >= apr) return 'BUY NEXT';
    return 'BUY NEXT · BANK FIRST';
  }
  function displaySignal(stock, tab, info) {
    const sig = rawSignal(stock, tab);
    if (!sig) return '—';
    if (sig === 'SELL' && !(info.shares > 0)) return 'AVOID';
    // Passive block owned: hold, do not touch — selling even 1 share
    // kills the perk, so it is never a sell candidate on any tab.
    if (isPassive(stock) && info.owned >= 1) return 'HOLD';
    if (feeBlockedSell(stock, tab, info)) return 'HOLD';
    if (tab === 'long' && info.owned >= 1 && (sig === 'BUY' || hasOwnValuation(stock))) {
      return buyNextBadge(info, stock) || 'HOLD';
    }
    // Own valuation set: the long BUY/HOLD line follows the player's
    // ROI (>=15%/yr, not stretched), not the market-default signal.
    if (tab === 'long' && hasOwnValuation(stock) && info.owned < 1) {
      const p365 = stock.pct ? num(stock.pct.p365) : null;
      const stretched = (Array.isArray(stock.flags) && stock.flags.includes('stretched')) ||
        (p365 != null && p365 > 80);
      if (info.roi != null && info.roi >= 15 && !stretched) return 'BUY';
      if (sig === 'BUY') return 'HOLD';
    }
    return sig;
  }

  // ---------- skip / mute (local only, GM-persisted) ----------
  // Muted stocks are excluded from Signals (Long/Swing/Day), Next Blocks
  // and any rebalance ranking, but stay visible in the All tab (market /
  // portfolio view) greyed out, where they can be unmuted. Nothing is
  // auto-muted: estimate-benefit stocks are only flagged, the user
  // decides. The list never leaves this browser.
  const isMuted = s => state.ignored.has(acrOf(s));
  const isEstimate = s => !!s && (s.benefit_kind === 'estimate' ||
    (Array.isArray(s.flags) && s.flags.includes('estimate_benefit')));
  async function saveIgnored() {
    await gmSet(K.ignored, JSON.stringify(Array.from(state.ignored).sort()));
  }
  async function setMuted(acr, muted) {
    const q = String(acr || '').trim().toUpperCase();
    if (!q) return;
    if (muted) state.ignored.add(q); else state.ignored.delete(q);
    await saveIgnored();
    render();
  }
  function muteBtnHtml(s) {
    const acr = acrOf(s);
    return isMuted(s)
      ? '<button type="button" class="tsa-mute tsa-unmute" data-tsa-unmute="' + esc(acr) + '" title="Unmute ' + esc(acr) + '">↩</button>'
      : '<button type="button" class="tsa-mute" data-tsa-mute="' + esc(acr) + '" title="Skip / mute ' + esc(acr) + '">✕</button>';
  }

  // ---------- panel ----------
  const CSS = `
    #tsa-panel{position:fixed;top:6px;right:6px;width:min(360px,calc(100vw - 12px));max-height:calc(100vh - 68px);
      background:#171717;border:1px solid #2a2a2a;border-radius:8px;z-index:999929;display:flex;flex-direction:column;
      font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:11px;color:#e0e0e0;
      box-shadow:0 8px 32px rgba(0,0,0,.5);overflow:hidden}
    #tsa-panel *,#tsa-panel *::before,#tsa-panel *::after{box-sizing:border-box}
    #tsa-panel.tsa-min{max-height:40px}
    #tsa-panel .tsa-head{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;background:#1e1e1e;flex-shrink:0;user-select:none;cursor:move;touch-action:none;min-height:34px}
    #tsa-panel .tsa-title{flex:1;min-width:0;font-weight:600;font-size:12px;line-height:1.45;color:#ddd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:1px 0}
    #tsa-panel .tsa-head button{flex:none;background:none;border:none;color:#aaa;cursor:pointer;font-size:13px;padding:2px 4px;line-height:1.3}
    #tsa-panel .tsa-head button:hover{color:#fff}
    #tsa-panel .tsa-tabs{display:flex;border-bottom:1px solid #2a2a2a;flex-shrink:0}
    #tsa-panel .tsa-tabs button{flex:1;padding:5px 0;background:transparent;border:none;color:#888;cursor:pointer;font-size:11px;border-bottom:2px solid transparent}
    #tsa-panel .tsa-tabs button.tsa-on{color:#fff;border-bottom-color:#4caf50}
    #tsa-panel .tsa-tabs button + button{border-left:1px solid #2a2a2a}
    #tsa-panel.tsa-light .tsa-tabs button + button{border-left-color:#d8d8d2}
    #tsa-panel .tsa-advice{padding:6px 9px;font-size:10px;line-height:1.45;color:#cfe8d2;background:rgba(76,175,80,.08);border-bottom:1px solid #2a2a2a}
    #tsa-panel.tsa-light .tsa-advice{color:#1b4d22;background:rgba(76,175,80,.12);border-bottom-color:#ddd}
    #tsa-panel .tsa-advise{margin:6px 8px;padding:7px 9px;border:1px solid #2e5b31;border-radius:10px;background:rgba(76,175,80,.10);font-size:10.5px;line-height:1.5;color:#d7ecd9}
    #tsa-panel.tsa-light .tsa-advise{color:#1b4d22;background:rgba(76,175,80,.14);border-color:#9ccc9f}
    #tsa-panel .tsa-advise-title{font-size:9px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:#81c784;margin-bottom:2px}
    #tsa-panel.tsa-light .tsa-advise-title{color:#2e7d32}
    #tsa-panel .tsa-advise-row{display:flex;gap:6px;flex-wrap:wrap}
    #tsa-panel .tsa-advise-row b{flex:none}
    #tsa-panel .tsa-controls{display:flex;gap:6px;padding:6px 8px;border-bottom:1px solid #262626;flex-shrink:0}
    #tsa-panel .tsa-controls input{flex:1;min-width:0;padding:5px 7px;background:#0f0f0f;border:1px solid #333;border-radius:4px;color:#eee;font-size:11px}
    #tsa-panel .tsa-controls select{flex:0 0 104px;padding:5px 4px;background:#0f0f0f;border:1px solid #333;border-radius:4px;color:#ccc;font-size:11px}
    #tsa-panel .tsa-body{overflow-y:auto;overflow-x:hidden;flex:1;min-height:0}
    #tsa-panel .tsa-body.tsa-greyed{opacity:.45;filter:grayscale(.7)}
    #tsa-panel .tsa-meta{padding:5px 9px;color:#888;font-size:9.5px;line-height:1.4;border-bottom:1px solid #262626;overflow-wrap:anywhere}
    #tsa-panel .tsa-banner{padding:6px 9px;font-size:10.5px;line-height:1.4;border-bottom:1px solid #262626;overflow-wrap:anywhere}
    #tsa-panel .tsa-banner.tsa-info{background:#16222e;color:#9fc3e8}
    #tsa-panel .tsa-banner.tsa-warn{background:#2e2410;color:#e8c97a}
    #tsa-panel .tsa-banner.tsa-error{background:#331818;color:#f0a3a3}
    #tsa-panel .tsa-banner button{margin-left:6px;background:#2a2a2a;border:1px solid #444;border-radius:4px;color:#eee;cursor:pointer;font-size:10px;padding:2px 7px}
    #tsa-panel .tsa-summary{display:flex;gap:5px;padding:6px 8px;border-bottom:1px solid #262626;background:#141414;flex-wrap:wrap}
    #tsa-panel .tsa-count{font-size:9.5px;font-weight:700;padding:2px 7px;border-radius:9px;border:1px solid #333;color:#aaa}
    #tsa-panel .tsa-count.tsa-c-buy{color:#81c784;border-color:#2e5b31;background:#162416}
    #tsa-panel .tsa-count.tsa-c-sell{color:#ef9a9a;border-color:#5b2e2e;background:#241616}
    #tsa-panel .tsa-count.tsa-c-hold{color:#e8c97a;border-color:#5b4a2e;background:#242016}
    #tsa-panel .tsa-count.tsa-c-advise{color:#a5d6a7;border-color:#2e5b31;background:rgba(76,175,80,.14)}
    #tsa-panel button.tsa-count{cursor:pointer;font-family:inherit}
    #tsa-panel button.tsa-count:hover{filter:brightness(1.35)}
    #tsa-panel button.tsa-count.tsa-filter-on{outline:2px solid currentColor;outline-offset:-2px}
    #tsa-panel .tsa-group{padding:6px 9px 3px;font-size:9px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:#777;background:#111;border-bottom:1px solid #222}
    #tsa-panel .tsa-card{padding:7px 9px;border-bottom:1px solid #2a2a2a;display:flex;gap:8px;align-items:flex-start;cursor:pointer;min-width:0}
    #tsa-panel .tsa-card:hover{background:#1c1c1c}
    #tsa-panel .tsa-badge{display:inline-flex;align-items:center;justify-content:center;flex:0 0 66px;width:66px;min-height:19px;
      padding:2px 3px;border-radius:4px;font-size:9px;font-weight:700;line-height:1.1;white-space:normal;text-align:center;border:1px solid}
    #tsa-panel .tsa-b-BUY,#tsa-panel .tsa-b-BUYNEXT{background:rgba(76,175,80,.14);color:#81c784;border-color:rgba(76,175,80,.45)}
    #tsa-panel .tsa-b-BUYNEXTBANKFIRST{background:rgba(255,193,7,.12);color:#e8c97a;border-color:rgba(255,193,7,.45);flex-basis:82px;width:82px;font-size:9px;line-height:1.25;text-align:center;padding:2px 3px}
    #tsa-panel .tsa-b-HOLD{background:rgba(255,193,7,.10);color:#e8c97a;border-color:rgba(255,193,7,.35)}
    #tsa-panel .tsa-b-SELL{background:rgba(244,67,54,.13);color:#ef9a9a;border-color:rgba(244,67,54,.45)}
    #tsa-panel .tsa-b-AVOID{background:#222;color:#888;border-color:#383838}
    #tsa-panel .tsa-main{flex:1;min-width:0}
    #tsa-panel .tsa-line1{display:flex;justify-content:space-between;align-items:baseline;gap:8px;min-width:0}
    #tsa-panel .tsa-acr{font-weight:700;color:#fff;font-size:11.5px}
    #tsa-panel .tsa-price{color:#999;font-size:10.5px;white-space:nowrap}
    #tsa-panel .tsa-owned{color:#81c784;font-size:9.5px;margin-left:5px;white-space:nowrap}
    #tsa-panel .tsa-reason{color:#aaa;font-size:10px;margin-top:2px;line-height:1.35;overflow-wrap:anywhere}
    #tsa-panel .tsa-tags{display:flex;gap:4px;margin-top:4px;flex-wrap:wrap}
    #tsa-panel .tsa-tag{font-size:9px;padding:1px 5px;border-radius:3px;background:#2a2a2a;color:#aaa;white-space:nowrap}
    #tsa-panel .tsa-tag.tsa-good{background:#1b3a1b;color:#81c784}
    #tsa-panel .tsa-tag.tsa-bad{background:#3a1b1b;color:#ef9a9a}
    #tsa-panel .tsa-tag.tsa-zone-buy{background:#1b3a1b;color:#81c784}
    #tsa-panel .tsa-tag.tsa-zone-sell{background:#3a1b1b;color:#ef9a9a}
    #tsa-panel .tsa-tag.tsa-estimate{background:#2e2410;color:#e8c97a;border:1px solid #5b4a2e}
    #tsa-panel .tsa-mute{flex:0 0 auto;background:none;border:none;color:#777;cursor:pointer;font-size:11px;padding:1px 3px;line-height:1;border-radius:3px}
    #tsa-panel .tsa-mute:hover{color:#ef9a9a;background:#2a2a2a}
    #tsa-panel .tsa-unmute{color:#81c784}
    #tsa-panel .tsa-unmute:hover{color:#a5d6a7}
    #tsa-panel .tsa-card.tsa-muted{opacity:.55}
    #tsa-panel .tsa-chip{display:inline-flex;align-items:center;gap:5px;background:#2a2a2a;border:1px solid #3a3a3a;border-radius:10px;padding:2px 4px 2px 9px;margin:0 5px 6px 0;font-weight:700;color:#eee}
    #tsa-panel .tsa-chip button{background:none;border:none;color:#ef9a9a;cursor:pointer;font-size:11px;padding:0 3px;line-height:1}
    #tsa-panel .tsa-quickmute{background:#2e2410;border:1px solid #5b4a2e;border-radius:10px;color:#e8c97a;cursor:pointer;font-size:10px;padding:2px 8px;margin:0 5px 6px 0}
    #tsa-panel .tsa-count.tsa-c-muted{cursor:pointer;color:#aaa}
    #tsa-panel .tsa-nb-head,#tsa-panel .tsa-nb-row{display:grid;grid-template-columns:70px 1fr 56px 72px 16px;gap:6px;align-items:center;padding:5px 9px;font-size:10px}
    #tsa-panel .tsa-nb-head{font-size:9px;color:#666;text-transform:uppercase;border-bottom:1px solid #2a2a2a;background:#111}
    #tsa-panel .tsa-nb-row{border-bottom:1px solid #242424;cursor:pointer;min-width:0}
    #tsa-panel .tsa-nb-row:hover{background:#1e1e1e}
    #tsa-panel .tsa-nb-row>*{min-width:0}
    #tsa-panel .tsa-aff{display:inline-block;white-space:nowrap;color:#81c784;border:1px solid rgba(76,175,80,.45);border-radius:8px;padding:0 5px}
    #tsa-panel .tsa-nb-row.tsa-wait{opacity:.62}
    #tsa-panel .tsa-nb-row .tsa-badge{flex:none;width:100%;min-width:0;box-sizing:border-box}
    #tsa-panel .tsa-banknote{padding:5px 9px;font-size:9.5px;line-height:1.35;color:#e8c97a;background:rgba(255,193,7,.07);border-bottom:1px solid #2a2a2a}
    #tsa-panel .tsa-nb-sub{color:#888;font-size:9px;line-height:1.3;overflow-wrap:anywhere}
    #tsa-panel .tsa-num{text-align:right;white-space:nowrap}
    #tsa-panel .tsa-setup{padding:12px}
    #tsa-panel .tsa-setup p{margin:0 0 8px;color:#ccc;line-height:1.5;overflow-wrap:anywhere}
    #tsa-panel .tsa-setup input{width:100%;padding:7px 8px;background:#0f0f0f;border:1px solid #444;border-radius:4px;color:#fff;margin-bottom:8px}
    #tsa-panel .tsa-setup button{background:#4caf50;border:none;border-radius:4px;color:#000;font-weight:600;cursor:pointer;padding:6px 14px;margin:0 6px 6px 0}
    #tsa-panel .tsa-setup button.tsa-ghost{background:#2a2a2a;color:#ccc;font-weight:400}
    #tsa-panel .tsa-tos{width:100%;border-collapse:collapse;margin:2px 0 10px;font-size:10px;line-height:1.4;table-layout:fixed}
    #tsa-panel .tsa-tos caption{caption-side:top;text-align:left;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:#777;padding:0 0 4px}
    #tsa-panel .tsa-tos th,#tsa-panel .tsa-tos td{border:1px solid #3a3a3a;padding:4px 5px;vertical-align:top;text-align:left;overflow-wrap:anywhere}
    #tsa-panel .tsa-tos th{width:34%;font-weight:700;color:#ddd;background:#1e1e1e}
    #tsa-panel .tsa-tos td{color:#bbb}
    #tsa-panel .tsa-lots{color:#999;font-size:9.5px;margin-top:3px;line-height:1.35;overflow-wrap:anywhere}
    #tsa-panel .tsa-lots .tsa-pl-pos{color:#81c784}
    #tsa-panel .tsa-lots .tsa-pl-neg{color:#ef9a9a}
    #tsa-panel .tsa-tag.tsa-lotwarn{background:#2e2410;color:#e8c97a;border:1px solid #5b4a2e}
    #tsa-panel .tsa-progress{height:5px;background:#2a2a2a;border-radius:3px;margin-top:4px;overflow:hidden}
    #tsa-panel .tsa-progress i{display:block;height:100%;background:#4caf50;border-radius:3px}
    #tsa-panel .tsa-spin{display:inline-block;animation:tsa-spin 0.8s linear infinite}
    @keyframes tsa-spin{to{transform:rotate(360deg)}}
    #tsa-panel .tsa-empty{padding:16px 12px;text-align:center;color:#888;line-height:1.5}
    #tsa-panel .tsa-foot{padding:5px 9px;color:#666;font-size:9px;border-top:1px solid #262626;flex-shrink:0;line-height:1.35;display:flex;justify-content:space-between;gap:8px;align-items:center}
    #tsa-panel .tsa-subchip{flex:none;background:#1b2a1b;color:#81c784;border:1px solid #2e4a2e;border-radius:999px;padding:1px 7px;font-size:9px;cursor:pointer;white-space:nowrap}
    #tsa-panel .tsa-subchip.tsa-trial{background:#2e2410;color:#e8c97a;border-color:#5b4a2e}

    /* light theme: follows Torn */
    #tsa-panel.tsa-light{background:#f7f7f5;border-color:#cfcfc9;color:#222;box-shadow:0 8px 32px rgba(0,0,0,.25)}
    #tsa-panel.tsa-light .tsa-head{background:#ececea}
    #tsa-panel.tsa-light .tsa-title{color:#222}
    #tsa-panel.tsa-light .tsa-head button{color:#555}
    #tsa-panel.tsa-light .tsa-head button:hover{color:#000}
    #tsa-panel.tsa-light .tsa-tabs{border-bottom-color:#d8d8d2}
    #tsa-panel.tsa-light .tsa-tabs button{color:#666}
    #tsa-panel.tsa-light .tsa-tabs button.tsa-on{color:#111}
    #tsa-panel.tsa-light .tsa-controls{border-bottom-color:#ddd}
    #tsa-panel.tsa-light .tsa-controls input,#tsa-panel.tsa-light .tsa-controls select{background:#fff;border-color:#c9c9c2;color:#222}
    #tsa-panel.tsa-light .tsa-meta{color:#666;border-bottom-color:#ddd}
    #tsa-panel.tsa-light .tsa-banner{border-bottom-color:#ddd}
    #tsa-panel.tsa-light .tsa-summary{background:#efefec;border-bottom-color:#ddd}
    #tsa-panel.tsa-light .tsa-count{border-color:#c9c9c2;color:#555}
    #tsa-panel.tsa-light .tsa-group{color:#666;background:#ececea;border-bottom-color:#ddd}
    #tsa-panel.tsa-light .tsa-card{border-bottom-color:#ddd}
    #tsa-panel.tsa-light .tsa-card:hover{background:#efefec}
    #tsa-panel.tsa-light .tsa-acr{color:#111}
    #tsa-panel.tsa-light .tsa-price{color:#666}
    #tsa-panel.tsa-light .tsa-reason{color:#555}
    #tsa-panel.tsa-light .tsa-tag{background:#e6e6e0;color:#555}
    #tsa-panel.tsa-light .tsa-mute{color:#888}
    #tsa-panel.tsa-light .tsa-chip{background:#e6e6e0;border-color:#c9c9c2;color:#222}
    #tsa-panel.tsa-light .tsa-nb-head{color:#777;border-bottom-color:#ddd;background:#ececea}
    #tsa-panel.tsa-light .tsa-nb-row{border-bottom-color:#e2e2dc}
    #tsa-panel.tsa-light .tsa-nb-row:hover{background:#efefec}
    #tsa-panel.tsa-light .tsa-nb-sub{color:#777}
    #tsa-panel.tsa-light .tsa-banknote{color:#7a5b00;background:rgba(255,193,7,.14);border-bottom-color:#ddd}
    #tsa-panel.tsa-light .tsa-setup p{color:#333}
    #tsa-panel.tsa-light .tsa-setup input{background:#fff;border-color:#c9c9c2;color:#111}
    #tsa-panel.tsa-light .tsa-setup button.tsa-ghost{background:#e6e6e0;color:#333}
    #tsa-panel.tsa-light .tsa-tos caption{color:#666}
    #tsa-panel.tsa-light .tsa-tos th{background:#ececea;color:#222;border-color:#cfcfc9}
    #tsa-panel.tsa-light .tsa-tos td{color:#333;border-color:#cfcfc9}
    #tsa-panel.tsa-light .tsa-lots{color:#666}
    #tsa-panel.tsa-light .tsa-progress{background:#ddd}
    #tsa-panel.tsa-light .tsa-empty{color:#777}
    #tsa-panel.tsa-light .tsa-foot{color:#777;border-top-color:#ddd}
    @media (max-width:600px){#tsa-panel{width:calc(100vw - 12px);max-height:calc(100vh - 68px)}}
  `;

  // ---------- theme: follow Torn dark/light ----------
  function tornIsLight() {
    const els = [document.documentElement, document.body];
    for (const el of els) {
      if (!el) continue;
      const marker = ((el.className || '') + ' ' + (el.getAttribute && (el.getAttribute('data-theme') || el.getAttribute('data-color-mode') || ''))).toLowerCase();
      if (/\blight\b|light-mode|theme-light/.test(marker)) return true;
      if (/\bdark\b|dark-mode|theme-dark/.test(marker)) return false;
    }
    // Fallback: luminance of the page background.
    for (const el of els) {
      if (!el) continue;
      const m = String(getComputedStyle(el).backgroundColor || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (m && (m[4] === undefined || Number(m[4]) > 0)) {
        const lum = (0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]) / 255;
        return lum > 0.55;
      }
    }
    return false;
  }
  function applyTheme() {
    if (panel) panel.classList.toggle('tsa-light', tornIsLight());
  }
  let themeObserver = null;
  function watchTheme() {
    applyTheme();
    if (themeObserver) return;
    themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
  }

  // ---------- draggable panel (position persisted locally) ----------
  function clampPanelPos(left, top) {
    const w = panel ? panel.offsetWidth : 360;
    return {
      left: Math.min(Math.max(0, left), Math.max(0, window.innerWidth - Math.min(w, 80))),
      top: Math.min(Math.max(0, top), Math.max(0, window.innerHeight - 40)),
    };
  }
  function setPanelPos(left, top) {
    if (!panel) return;
    const pos = clampPanelPos(left, top);
    panel.style.left = pos.left + 'px';
    panel.style.top = pos.top + 'px';
    panel.style.right = 'auto';
  }
  async function restorePanelPos() {
    const pos = parseStored(await gmGet(K.pos, null), null);
    if (pos && isFinite(pos.left) && isFinite(pos.top)) setPanelPos(Number(pos.left), Number(pos.top));
  }
  async function resetPanelPos() {
    if (!panel) return;
    panel.style.left = ''; panel.style.top = ''; panel.style.right = '';
    await gmSet(K.pos, '');
  }
  function wireDrag() {
    const head = panel.querySelector('.tsa-head');
    if (!head || head.dataset.tsaDrag) return;
    head.dataset.tsaDrag = '1';
    head.title = 'Drag to move · double-click to reset position';
    let drag = null;
    head.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      head.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    head.addEventListener('pointermove', e => {
      if (drag) setPanelPos(e.clientX - drag.dx, e.clientY - drag.dy);
    });
    const end = async () => {
      if (!drag) return;
      drag = null;
      const r = panel.getBoundingClientRect();
      await gmSet(K.pos, JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) }));
    };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
    head.addEventListener('dblclick', e => {
      if (!e.target.closest('button')) resetPanelPos();
    });
    window.addEventListener('resize', () => {
      if (panel.style.left) {
        const r = panel.getBoundingClientRect();
        setPanelPos(r.left, r.top);
      }
    });
  }


  function ensurePanel() {
    if (panel && document.body.contains(panel)) return panel;
    if (!document.getElementById('tsa-style')) {
      const st = document.createElement('style');
      st.id = 'tsa-style'; st.textContent = CSS;
      document.head.appendChild(st);
    }
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'tsa-panel';
      panel.innerHTML =
        '<div class="tsa-head"><span class="tsa-title">Market Edge</span>' +
        '<button type="button" data-tsa="help" title="How to use Market Edge">?</button>' +
        '<button type="button" data-tsa="settings" title="Settings — valuations, bank, skipped/muted stocks">⚙</button>' +
        '<button type="button" data-tsa="refresh" title="Refresh now (forces fresh signals, holdings and live prices)">↻</button>' +
        '<button type="button" data-tsa="min" title="Minimise">–</button></div>' +
        '<div class="tsa-tabs">' +
        '<button type="button" data-tsa-tab="long" title="Long: benefit-block investing — buy/hold/sell on ROI and year price position">Long</button>' +
        '<button type="button" data-tsa-tab="swing" title="Swing: weeks-scale dips and extensions (30/90-day position)">Swing</button>' +
        '<button type="button" data-tsa-tab="day" title="Day: short-term setups only where the move can beat the 0.1% sell fee">Day</button>' +
        '<button type="button" data-tsa-tab="next" title="Next: your next benefit blocks ranked by ROI at your valuations, against on hand + vault + manual faction balance">Next</button>' +
        '<button type="button" data-tsa-tab="all" title="All: every stock incl. muted, long view">All</button></div>' +
        '<div class="tsa-controls">' +
        '<input type="search" data-tsa-search placeholder="Filter stocks…" autocomplete="off">' +
        '<select data-tsa-sort title="Sort by">' +
        '<option value="signal">Sort: Signal</option>' +
        '<option value="roi">Sort: ROI</option></select></div>' +
        '<div class="tsa-body"></div>' +
        '<div class="tsa-foot"><span>Read-only advice — never trades. Holdings stay in your browser.</span><span class="tsa-foot-sub"></span></div>';
      bodyEl = panel.querySelector('.tsa-body');

      panel.addEventListener('click', onPanelClick);
      panel.querySelector('[data-tsa-search]').addEventListener('input', e => {
        state.query = e.target.value.trim().toLowerCase();
        render();
      });
      panel.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.closest('[data-tsa-ignored-input]')) {
          e.preventDefault();
          const btn = panel.querySelector('[data-tsa="add-ignored"]');
          if (btn) btn.click();
        }
      });
      panel.querySelector('[data-tsa-sort]').addEventListener('change', e => {
        state.sort = e.target.value;
        gmSet(K.sort, state.sort);
        render();
      });
    }
    document.body.appendChild(panel);
    wireDrag();
    watchTheme();
    restorePanelPos();
    return panel;
  }

  async function onPanelClick(e) {
    const sigEl = e.target.closest('[data-tsa-sigfilter]');
    if (sigEl) {
      const v = sigEl.getAttribute('data-tsa-sigfilter');
      state.sigFilter = (v === '' || state.sigFilter === v) ? '' : v;
      await gmSet(K.sigFilter, state.sigFilter);
      render(); return;
    }
    const nextEl = e.target.closest('[data-tsa-nextfilter]');
    if (nextEl) {
      const v = nextEl.getAttribute('data-tsa-nextfilter');
      state.nextFilter = (v === '' || state.nextFilter === v) ? '' : v;
      await gmSet(K.nextFilter, state.nextFilter);
      render(); return;
    }
    const muteEl = e.target.closest('[data-tsa-mute]');
    if (muteEl) { await setMuted(muteEl.getAttribute('data-tsa-mute'), true); return; }
    const unmuteEl = e.target.closest('[data-tsa-unmute]');
    if (unmuteEl) { await setMuted(unmuteEl.getAttribute('data-tsa-unmute'), false); return; }
    const openEl = e.target.closest('[data-tsa-open]');
    if (openEl && !e.target.closest('button,input,select')) { openStockInPage(openEl.getAttribute('data-tsa-open')); return; }
    const tabBtn = e.target.closest('[data-tsa-tab]');
    if (tabBtn) {
      state.tab = tabBtn.getAttribute('data-tsa-tab');
      gmSet(K.tab, state.tab);
      render(); return;
    }
    const btn = e.target.closest('[data-tsa]');
    if (!btn) return;
    const act = btn.getAttribute('data-tsa');
    if (act === 'min') {
      panel.classList.toggle('tsa-min');
      btn.textContent = panel.classList.contains('tsa-min') ? '+' : '–';
    } else if (act === 'refresh') {
      refresh(true);
    } else if (act === 'save-api') {
      const inp = panel.querySelector('[data-tsa-api-input]') || panel.querySelector('[data-tsa-settings-api-input]');
      const v = inp ? inp.value.trim() : '';
      if (!v) return;
      await gmSet(K.apiKey, v);
      await gmSet(K.apiSkipped, '');
      await gmSet(K.session, ''); await gmSet(K.uid, '');
      await gmSet(K.deadKey, ''); state.deadKey = null; // a new key gets its own chance
      state.setup = null; state.banner = null; state.locked = false;
      render();
      state.lastAttemptAt = 0; resetRetryState(); refresh(true);
    } else if (act === 'setup-api') {
      state.setup = 'api'; render();
      const inp = panel.querySelector('[data-tsa-api-input]'); if (inp) inp.focus();
    } else if (act === 'skip-api') {
      await gmSet(K.apiSkipped, '1');
      state.setup = null;
      render();
      if (!state.payload) { state.lastAttemptAt = 0; refresh(true); }
    } else if (act === 'clear-api') {
      await gmSet(K.apiKey, ''); await gmSet(K.apiSkipped, ''); await gmSet(K.session, ''); await gmSet(K.uid, '');
      await gmSet(K.deadKey, ''); state.deadKey = null;
      state.holdings = {}; state.livePrices = {}; state.livePricesAt = 0;
      state.bankLocked = null; state.bankUntil = null; state.bankLockedRate = null; state.bankFactor = null; state.bankBestBase = null; state.bankCheckedAt = 0; state.bankRatesCheckedAt = 0; state.holdingsCheckedAt = 0; state.cash = null; state.vault = null; state.moneyCheckedAt = 0; await gmSet(K.bankDetected, ''); await gmSet(K.cacheHoldings, ''); state.setup = null;
      render();
    } else if (act === 'bank-mode') {
      const mode = btn.getAttribute('data-tsa-mode');
      if (['auto', 'locked', 'unlocked'].includes(mode)) {
        state.bankMode = mode;
        await gmSet(K.bankMode, mode);
        await gmSet(K.bankFull, '');
        state.bankCheckedAt = 0; state.bankRatesCheckedAt = 0;
        render();
        refresh(true);
      }
    } else if (act === 'reset-pos') {
      await resetPanelPos();
    } else if (act === 'cancel-setup') {
      state.setup = null; render();
    } else if (act === 'settings') {
      state.setup = state.setup === 'settings' ? null : 'settings'; render();
    } else if (act === 'help') {
      state.setup = state.setup === 'help' ? null : 'help'; render();
    } else if (act === 'save-valuation') {
      const next = {};
      for (const acr of Object.keys(VALUED)) {
        const input = panel.querySelector('[data-tsa-valuation="' + acr + '"]');
        const v = input ? num(String(input.value).replace(/[^0-9.]/g, '')) : null;
        const stock = ((state.payload && state.payload.stocks) || []).find(x => acrOf(x) === acr);
        const dflt = stock ? num(stock.payout_value) : null;
        // Equal to the market default = no override, so it keeps
        // tracking the market instead of freezing today's price.
        if (v > 0 && !(dflt > 0 && Math.abs(v - dflt) < 1)) next[acr] = Math.round(v);
      }
      state.valuation = next;
      await gmSet(K.valuation, JSON.stringify(next));
      state.banner = { kind: 'info', text: 'Valuations saved on this device — MCS/EVL/CBD ROI and Next now rank on your numbers.' };
      render();
    } else if (act === 'save-faction') {
      const input = panel.querySelector('[data-tsa-faction-manual]');
      const v = input ? parseMoneyInput(input.value) : null;
      if (v == null) {
        state.banner = { kind: 'warn', text: 'Faction balance not saved — enter plain digits (60,000,000) or shorthand like 60M, 500k, 1.5b. Your previous balance is unchanged.' };
        render(); return;
      }
      state.factionManual = v;
      await gmSet(K.factionManual, String(state.factionManual));
      state.banner = { kind: 'info', text: 'Faction balance saved on this device — Next affordability now counts on hand + vault + ' + fmtMoney(state.factionManual) + ' faction. Bank money still never counts.' };
      render();
    } else if (act === 'reset-valuation') {
      state.valuation = {};
      await gmSet(K.valuation, '{}');
      render();
    } else if (act === 'add-ignored') {
      const input = panel.querySelector('[data-tsa-ignored-input]');
      const q = String(input && input.value || '').trim().toUpperCase();
      if (!/^[A-Z]{2,5}$/.test(q)) {
        state.banner = { kind: 'warn', text: 'Enter a stock acronym like EVL.' }; render(); return;
      }
      const known = ((state.payload && state.payload.stocks) || []).map(acrOf);
      if (known.length && !known.includes(q)) {
        state.banner = { kind: 'warn', text: q + ' is not a known stock acronym.' }; render(); return;
      }
      state.banner = null;
      await setMuted(q, true);
    } else if (act === 'clear-ignored') {
      state.ignored.clear();
      await saveIgnored();
      render();
    }
  }

  // ---------- render ----------
  function isUnlimited(sub) {
    return !!sub && (sub.unlimited === true || sub.status === 'unlimited');
  }
  function subCountdown() {
    const sub = state.subscription;
    if (isUnlimited(sub)) return 'unlimited';
    if (!sub || !sub.expires_at) return '';
    const ms = Date.parse(sub.expires_at) - Date.now();
    if (ms <= 0) return 'expired';
    const d = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000),
          m = Math.floor(ms % 3600000 / 60000);
    return d + ' days, ' + h + ' hours, ' + m + ' minutes';
  }
  function subscriptionHtml() {
    const sub = state.subscription;
    if (!sub) return '';
    const payee = sub.payee || { name: 'Bad-R', id: 2733604 };
    const price = 'Each 1 Xanax adds ' + sub.days_per_xanax + ' days';
    if (state.locked || !sub.active) {
      return '<div class="tsa-setup"><p><b>Your subscription has expired.</b></p>' +
        '<p>You can extend it for ' + esc(price) + '.</p>' +
        '<p>Send Xanax directly to <b>' + esc(payee.name) + ' [' + esc(payee.id) + ']</b>. ' +
        'Process is automated and treated within a minute. You can send in bulk. ' +
        "Don't use trade or parcels! No note needed — your Torn ID is detected automatically.</p>" +
        '<button type="button" data-tsa="refresh">I sent it — check again</button></div>';
    }
    if (isUnlimited(sub)) return ''; // lifetime: footer chip only
    if (sub.status === 'trial') {
      return '<div class="tsa-banner tsa-info">Free trial: expires in ' +
        esc(subCountdown()) + '. Extend for ' + esc(price) +
        ' — send Xanax directly to ' + esc(payee.name) + ' [' + esc(payee.id) +
        '] (automated, bulk OK, no trade/parcels, no note needed).</div>';
    }
    return ''; // paid/active: unobtrusive footer chip only (see render)
  }
  function bannerHtml() {
    const p = state.payload;
    let stale = '';
    if (p && !state.banner) {
      const ageMin = num(p.data_age_minutes) != null ? num(p.data_age_minutes)
        : p.generated_at ? (Date.now() - Date.parse(p.generated_at)) / 60000 : null;
      if (ageMin != null && ageMin > 60) {
        stale = '<div class="tsa-banner tsa-warn">Stale data — signals generated at ' +
          esc(fmtTime(p.generated_at)) + ' (' + Math.round(ageMin) + ' min ago).</div>';
      }
    }
    if (!state.banner) return stale;
    const b = state.banner;
    const action = b.action === 'api'
        ? '<button type="button" data-tsa="setup-api">Change API key</button>'
        : b.action === 'refresh'
          ? '<button type="button" data-tsa="refresh">Refresh now</button>' : '';
    return '<div class="tsa-banner tsa-' + esc(b.kind) + '">' + esc(b.text) + action + '</div>' + stale;
  }

  function subscriptionSettingsHtml() {
    const sub = state.subscription;
    if (!sub) return '';
    const payee = sub.payee || { name: 'Bad-R', id: 2733604 };
    const price = 'Each 1 Xanax adds ' + sub.days_per_xanax + ' days';
    if (isUnlimited(sub)) {
      return '<p><b>Unlimited access</b> — lifetime, no expiry.</p>' +
        '<p style="color:#888">By Bad-R [2733604] · © Bad-R. All rights reserved.</p>';
    }
    const label = sub.status === 'trial' ? 'Free trial' : sub.active ? 'Subscription active' : 'Subscription expired';
    return '<p><b>' + esc(label) + '</b> — expires in ' + esc(subCountdown()) + '.</p>' +
      '<p>Extend for ' + esc(price) + ': send Xanax directly to <b>' + esc(payee.name) +
      ' [' + esc(payee.id) + ']</b> (automated within a minute, bulk OK, no trade/parcels, no note needed).</p>' +
      '<p style="color:#888">By Bad-R [2733604] · © Bad-R. All rights reserved.</p>';
  }

  // Torn's API terms require this five-column disclosure table wherever a
  // player enters their key, so it sits under both key boxes. Same wording
  // as the install page and the launch post.
  const TOS_ROWS = [
    ['Data Storage', 'Persistent - until account deletion. Torn ID, device token, trial and subscription dates are held on the Market Edge server. Your API key, holdings, lots, cash, vault, bank lock state, valuations and muted list stay in your browser.'],
    ['Data Sharing', 'Service owners.'],
    ['Purpose of Use', 'Competitive advantage [Stock block buy and sell signals for your own account]. Personal gain [Paid subscription, 1 Xanax per 10 days].'],
    ['Key Storage & Sharing', 'Not stored and not shared. Your key is sent to the Market Edge server through Cloudflare at each session renewal only to confirm your Torn ID. It is held in memory as a one-way hash for about a minute, then discarded, and is never written to a database or a log.'],
    ['Key Access Level', 'Limited. user: profile, stocks, money. torn: stocks, bank.']
  ];
  function tosTableHtml() {
    return '<table class="tsa-tos"><caption>Torn API ToS disclosure</caption><tbody>' +
      TOS_ROWS.map(r => '<tr><th scope="row">' + esc(r[0]) + '</th><td>' +
        esc(r[1]) + '</td></tr>').join('') + '</tbody></table>';
  }
  function apiKeySettingsHtml() {
    return '<p><b>Torn API key</b></p>' +
      '<p><b>Limited Access is enough; Full Access works but is more ' +
      'than this needs.</b> <b>Minimal Access is too low</b> (Torn error 16: ' +
      'holdings/money cannot be read) — if your key is Minimal, create a ' +
      'Limited Access key in Torn: Settings ' +
      '→ API Keys → Create New Key → Limited Access. Stored only in ' +
      'Tampermonkey GM storage on this browser; sent over HTTPS to the ' +
      'Market Edge server through Cloudflare at each session renewal to ' +
      'verify your Torn ID, then discarded.</p>' +
      '<input type="password" data-tsa-settings-api-input placeholder="New Torn API key (Limited Access)" autocomplete="off">' +
      '<button type="button" data-tsa="save-api">Save / change key</button>' +
      '<button type="button" class="tsa-ghost" data-tsa="clear-api">Clear saved key</button>' +
      tosTableHtml();
  }
  function valuationSettingsHtml() {
    const stocks = (state.payload && state.payload.stocks) || [];
    const rows = Object.keys(VALUED).map(acr => {
      const stock = stocks.find(x => acrOf(x) === acr);
      const dflt = stock ? num(stock.payout_value) : null;
      const own = num(state.valuation[acr]);
      const freq = stock && num(stock.freq_days) ? num(stock.freq_days) : 7;
      const extra = acr === 'EVL'
        ? ' Worth most while happy-jumping at low stats; at high stats it is mainly fewer Switzerland happy-refill trips — price it for your level, not a headline.'
        : acr === 'MCS'
        ? ' Anchors differ wildly (points refill vs Xanax vs FHC/cans); the range is the honest answer.'
        : ' Priced against nerve substitutes (alcohol / points refill), never against stats or level.';
      // Inputs start EMPTY (brief One): the market default is shown
      // as a labelled anchor, never pre-filled as if it were yours.
      // Empty = rank on the market-default anchor; a number = rank
      // on yours. That resolves market-default vs empty-input.
      return '<p style="margin:4px 0"><b>' + acr + '</b> — ' +
        esc(VALUED[acr].unit) + ' every ' + freq + 'd. ' +
        esc(stock ? anchorText(stock) : '') + '.' + extra + '<br>' +
        'One payout is worth to me $' +
        '<input type="text" inputmode="numeric" data-tsa-valuation="' + acr +
        '" value="' + esc(own > 0 ? own : '') +
        '" placeholder="' + esc(dflt != null ? 'empty = market default ' + fmtMoney(dflt) : 'your $ per payout') +
        '" style="width:190px"> <span style="color:#888">' +
        (own > 0 ? 'your number is in use' : 'empty: market-default anchor in use') +
        '</span></p>';
    }).join('');
    return '<p><b>Your MCS / EVL / CBD valuations</b></p>' +
      '<p>Energy, happiness and nerve are worth different amounts to ' +
      'different players, so Market Edge does not price them for you. ' +
      'Native unit first, dated market anchors as a range beside it — ' +
      'never one blended figure. Leave a box empty to rank on the ' +
      'labelled market-default anchor (same replacement-cost family ' +
      'for all three); type your own $ per payout to rank on yours. ' +
      'Stored only in this browser.</p>' + rows +
      '<button type="button" data-tsa="save-valuation">Save valuations</button>' +
      '<button type="button" class="tsa-ghost" data-tsa="reset-valuation">Clear mine (back to market defaults)</button>' +
      '<p style="margin-top:8px"><b>Faction balance (manual)</b> — counted ' +
      'as liquid only if you type it here; default $0 because not every ' +
      'faction grants API faction access, so it is never read ' +
      'automatically. Liquid = on hand + vault + this. Bank money is ' +
      'never spendable. Stored only in this browser. ' +
      'Shorthand works: 60M, 500k, 1.5b.<br>$' +
      '<input type="text" inputmode="text" data-tsa-faction-manual value="' +
      esc(state.factionManual > 0 ? fmtInt(state.factionManual) : '') +
      '" placeholder="0 or 60M" style="width:190px"> ' +
      '<button type="button" data-tsa="save-faction">Save faction balance</button></p>';
  }
  function helpHtml() {
    return '<div class="tsa-setup"><p><b>How to use Market Edge</b></p>' +
      '<p><b>Long</b> — benefit-block investing: BUY / HOLD / SELL from ' +
      'block ROI and where the price sits in its year. <b>Swing</b> — ' +
      'weeks-scale dips. <b>Day</b> — short setups that can beat the ' +
      '0.1% sell fee. <b>Next</b> — your next blocks ranked by ROI. ' +
      '<b>All</b> — everything, including muted stocks.</p>' +
      '<p><b>Next rules:</b> passive blocks you already own never appear ' +
      'as buys or sells — hold them, selling even 1 share kills the perk ' +
      '(live 7 days after the block is completed). Spare shares above ' +
      'your last complete block earn no perk, so sell-to-fund uses ' +
      'those first; complete blocks are only sold after that, to fund ' +
      'a block whose ROI beats the blended ROI of the blocks sold, ' +
      'net of the 0.1% fee and the forgone annual payout. ' +
      'Affordability is on hand + ' +
      'vault + your manually entered faction balance (default $0) — bank ' +
      'money never counts, locked or matured. If nothing is ' +
      'affordable, Next gives a keep-saving target instead of naming a ' +
      'block you cannot buy.</p>' +
      '<p><b>MCS / EVL / CBD</b> pay in energy / happiness / nerve, which ' +
      'have no single price. Set what one payout is worth to you in ' +
      'Settings (⚙); until then a market default is used and labelled.</p>' +
      '<p>Read-only advice — it never trades. Holdings, cash and bank ' +
      'are read locally via your API key and never leave this browser. ' +
      'At each session renewal (about every 15 minutes while the ' +
      'panel is open) your key is sent to the Market Edge server ' +
      'only to verify your Torn ID, then discarded — never stored ' +
      'or logged.</p>' +
      '<button type="button" class="tsa-ghost" data-tsa="cancel-setup">Done</button></div>';
  }
  function setupHtml() {
    if (state.setup === 'help') return helpHtml();
    if (state.setup === 'api') {
      return '<div class="tsa-setup">' +
        '<p><b>Enter your Torn API key.</b> Your Torn ID is grabbed automatically ' +
        'from it to start your 7-day free trial and track your subscription; ' +
        'it also lets the panel show what you own and rank next benefit blocks.</p>' +
        '<p><b>Limited Access is enough; Full Access works but is more ' +
        'than this needs.</b> Minimal Access is too low (error 16) — if your ' +
        'key is Minimal, create a Limited Access key in Torn: Settings → API Keys → ' +
        'Create New Key → Limited Access.</p>' +
        '<p>The key is stored only in Tampermonkey GM storage on this ' +
        'browser. It is sent to api.torn.com for your own data, and at ' +
        'each session renewal, about every 15 minutes while the panel ' +
        'is open, it goes over HTTPS in the request body to the Market ' +
        'Edge server, through Cloudflare, only to verify this Torn ID ' +
        'is really yours. The server checks it with Torn and discards ' +
        'it: never stored, never logged. Your holdings and bank ' +
        'balance never leave your browser.</p>' +
        '<input type="password" data-tsa-api-input placeholder="Torn API key" autocomplete="off">' +
        '<button type="button" data-tsa="save-api">Save</button>' +
        '' +
        '<button type="button" class="tsa-ghost" data-tsa="clear-api">Clear saved key</button>' +
        tosTableHtml() +
        '</div>';
    }
    if (state.setup === 'settings') {
      const stocks = (state.payload && state.payload.stocks) || [];
      const muted = Array.from(state.ignored).sort();
      const estimateOpen = stocks.filter(s => isEstimate(s) && !isMuted(s));
      return '<div class="tsa-setup">' + subscriptionSettingsHtml() +
        '<p><b>Settings</b></p>' + apiKeySettingsHtml() + valuationSettingsHtml() +
        '<p><b>Bank lock detection</b> — checked automatically on this ' +
        'device from your Torn API key; your balance is never sent to ' +
        'the Market Edge server or stored. Currently: <b>' +
        (state.bankMode === 'locked' ? 'forced locked (override)'
          : state.bankMode === 'unlocked' ? 'forced unlocked (override)'
          : state.bankLocked == null ? 'not checked yet'
          : bankIsLocked() ? esc(bankLockedNote())
          : 'bank unlocked — no active investment') +
        '</b>. Torn bank is one investment at a time: while locked, ' +
        'no new money can go in, so BUY NEXT ignores bank APR and the ' +
        'locked rate is shown as information only. At maturity the ' +
        'Next tab compares the best ready next block against the best ' +
        'bank APR available then. When ' +
        'unlocked, next blocks below ' +
        (bankIsLocked() ? 'the best offered bank APR' : (bankAprLabel() || 'bank APR')) +
        ' read BUY NEXT · BANK FIRST (best offered term, personal ' +
        'merit factor self-calibrated locally). Next-tab affordability ' +
        'reads on hand + vault + your manually entered faction balance on this device; bank money is never spendable and balances are never stored or sent.</p>' +
        [['auto', 'Auto (detect lock)'],
         ['locked', 'Force locked'], ['unlocked', 'Force unlocked']]
          .map(([mode, label]) => '<button type="button" data-tsa="bank-mode" data-tsa-mode="' + mode + '"' +
            (state.bankMode === mode ? '' : ' class="tsa-ghost"') + '>' +
            (state.bankMode === mode ? '● ' : '') + label + '</button>').join('') +
        '<p><b>Skipped / muted stocks</b></p>' +
        '<p>Muted stocks are hidden from Signals and Next Blocks, but stay ' +
        'visible (greyed) in the All tab. The list is stored only in this ' +
        'browser. Nothing is muted automatically.</p>' +
        (muted.length
          ? '<p>' + muted.map(a => '<span class="tsa-chip">' + esc(a) +
              '<button type="button" data-tsa-unmute="' + esc(a) + '" title="Unmute ' + esc(a) + '">✕</button></span>').join('') + '</p>'
          : '<p style="color:#888">No stocks muted yet. Use ✕ on any card or Next Blocks row.</p>') +
        '<input type="text" data-tsa-ignored-input placeholder="Add acronym, e.g. EVL" autocomplete="off" style="text-transform:uppercase">' +
        '<button type="button" data-tsa="add-ignored">Mute stock</button>' +
        (muted.length ? '<button type="button" class="tsa-ghost" data-tsa="clear-ignored">Unmute all</button>' : '') +
        '<button type="button" class="tsa-ghost" data-tsa="reset-pos">Reset panel position</button>' +
        '<button type="button" class="tsa-ghost" data-tsa="cancel-setup">Done</button>' +
        (estimateOpen.length
          ? '<p style="margin-top:8px">Estimate-benefit stocks (ROI uses a market ' +
            'default until you set your own value above; real value depends on ' +
            'your level/stats — e.g. EVL happiness at high stats):</p><p>' +
            estimateOpen.map(s => '<button type="button" class="tsa-quickmute" data-tsa-mute="' + esc(acrOf(s)) +
              '" title="Mute ' + esc(acrOf(s)) + '">✕ ' + esc(acrOf(s)) + '</button>').join('') + '</p>'
          : '') +
        '</div>';
    }
    return '';
  }

  function metaHtml() {
    const p = state.payload;
    if (!p) return '';
    const bits = ['Updated ' + fmtTime(p.generated_at)];
    if (num(p.data_age_minutes) != null) bits.push('data ' + Math.round(num(p.data_age_minutes)) + ' min old');
    if (p.confidence) bits.push('confidence ' + p.confidence);
    if (p.tier) bits.push(p.tier);
    const valuesAt = fmtDateTime(p.values_updated_at);
    bits.push(valuesAt
      ? 'item/bank values ' + valuesAt + (p.values_stale ? ' (stale — refresh failed, showing last good)' : '')
      : 'item/bank values date unknown');
    if (state.livePricesAt && !state.livePriceError) {
      const ageS = Math.max(0, Math.round((Date.now() - state.livePricesAt) / 1000));
      bits.push('prices live · ' + (ageS < 5 ? 'just now' : ageS + 's old'));
    } else if (Object.keys(state.livePrices).length || state.livePriceError) {
      bits.push('prices stale (server)');
    }
    return '<div class="tsa-meta">' + esc(bits.join(' · ')) + '</div>';
  }

  function filteredRows(includeMuted) {
    const stocks = (state.payload && state.payload.stocks) || [];
    let rows = stocks.map(s => ({ s, info: ownedInfo(s) }));
    if (!includeMuted && state.tab !== 'all') rows = rows.filter(({ s }) => !isMuted(s));
    if (state.query) {
      rows = rows.filter(({ s }) =>
        String(s.acronym || '').toLowerCase().includes(state.query) ||
        String(s.name || '').toLowerCase().includes(state.query));
    }
    return rows;
  }

  // One zone label only — never "buy zone" and "above sell zone" together.
  // Price position wins over the fundamental ROI zone: a stretched stock
  // is labelled stretched even when its ROI still clears the threshold.
  function zoneTag(s, sig) {
    const flags = Array.isArray(s.flags) ? s.flags : [];
    const p365 = s.pct ? num(s.pct.p365) : null;
    if (flags.includes('insufficient_history')) return '<span class="tsa-tag">building history</span>';
    if (flags.includes('stretched') || (p365 != null && p365 > 80))
      return '<span class="tsa-tag tsa-zone-sell">stretched · p365 ' + Math.round(p365) + '</span>';
    if (sig === 'BUY' || sig.startsWith('BUY NEXT') || flags.includes('in_buy_zone'))
      return '<span class="tsa-tag tsa-zone-buy">in buy zone</span>';
    if (sig === 'SELL' || sig === 'AVOID' || flags.includes('above_sell_zone'))
      return '<span class="tsa-tag tsa-zone-sell">above sell zone</span>';
    return '';
  }

  function tabReason(s, info, sig) {
    const pct = s.pct || {};
    const p30 = num(pct.p30), p90 = num(pct.p90), p365 = num(pct.p365);
    const roi = num(s.roi_year_pct);
    const flags = Array.isArray(s.flags) ? s.flags : [];
    if (state.tab === 'swing') {
      if (sig === 'BUY') return 'Swing dip: ' + Math.round(p30) + 'th pct of 30d — buy the dip toward sell@.';
      if (sig === 'SELL' || sig === 'AVOID') return 'Extended: ' + Math.round(p30) + 'th pct of 30d — ' + (info.shares > 0 ? 'take profit / trim.' : 'do not chase.');
      return 'Mid-range: ' + Math.round(p30) + 'th pct of 30d, ' + Math.round(p90) + 'th of 90d — wait for a dip to buy@.';
    }
    if (state.tab === 'day') {
      if (sig === 'BUY') return 'Day setup: deep 30d dip (' + Math.round(p30) + 'th pct) with enough volatility — sell fee is 0.1% (buying has no fee).';
      if (sig === 'SELL' || sig === 'AVOID') return 'Day exit: ' + Math.round(p30) + 'th pct of 30d — ' + (info.shares > 0 ? 'sell into strength.' : 'do not chase today.');
      return 'No day trade: ' + Math.round(p30) + 'th pct of 30d — noise does not beat the fee.';
    }
    // long: server why, cleaned of contradictory zone wording
    let why = String(s.why || '');
    if (flags.includes('stretched')) why = why.replace(/ — already in the buy zone\.?/, ' — stretched, wait for a dip.');
    if (info.owned >= 1 && sig === 'HOLD') why += ' You own ' + info.owned + ' block' + (info.owned > 1 ? 's' : '') + ' — hold.';
    if (sig === 'AVOID') why += ' Not owned — do not buy here.';
    if (isPassive(s)) {
      const st = info.owned >= 1 ? passiveStatus(s, info) : null;
      why = 'Passive: ' + (s.benefit_name || 'utility benefit') +
        (info.owned >= 1
          ? ' — hold, do not touch; selling even 1 share kills the perk' +
            (st ? ' (' + st.text + ')' : '') + '.'
          : ' — first block only, live 7 days after completion; further blocks give nothing.') +
        ' Price at the ' + Math.round(p365) + 'th pct of its year.';
    }
    return why;
  }

  function nextText(info) {
    if (!info.next) return '';
    return info.next.partial
      ? 'Next #' + info.next.n + ': ' + fmtInt(info.next.remaining) + ' shares left · ' + fmtMoney(info.next.cost) + ' · ' + fmtRoi(info.next.roi) + '/yr on remaining'
      : 'Next #' + info.next.n + ': ' + fmtShares(info.next.shares) + ' shares · ' + fmtMoney(info.next.cost) + ' · ' + fmtRoi(info.next.roi) + '/yr';
  }


  function fmtSignedMoney(v){ const n=num(v); if(n==null) return '—'; return (n>=0?'+':'−')+fmtMoney(Math.abs(n)).slice(0); }
  function lotSummaryHtml(info){
    if(!info.shares || !info.lots || !info.lots.length) return '';
    const parts=info.lots.map(l=>{
      const cls=l.pl==null?'':(l.pl>=0?'tsa-pl-pos':'tsa-pl-neg');
      return fmtShares(l.shares)+' @ $'+fmtPrice(l.price)+(l.pl!=null?' <span class="'+cls+'">net '+esc(fmtSignedMoney(l.pl))+(l.plPct!=null?' ('+(l.plPct>=0?'+':'')+l.plPct.toFixed(1)+'%)':'')+'</span>'+(l.breakEven!=null?' be $'+fmtPrice(l.breakEven):''):'');
    });
    let s=info.lots.length+' lot'+(info.lots.length>1?'s':'')+': '+parts.join(' · ');
    if(info.blended!=null) s+=' · blended $'+fmtPrice(info.blended);
    if(info.totalPl!=null) s+=' · total net <span class="'+(info.totalPl>=0?'tsa-pl-pos':'tsa-pl-neg')+'">'+esc(fmtSignedMoney(info.totalPl))+'</span>'+(info.totalFee!=null?' after 0.1% sell fee '+fmtMoney(info.totalFee):'')+(info.breakEven!=null?' · break-even $'+fmtPrice(info.breakEven):'');
    return '<div class="tsa-lots">'+s+'</div>';
  }
  function sellLotAdvice(info){
    if(!info.lots || info.lots.length<2) return '';
    const sorted=[...info.lots].filter(l=>l.price!=null).sort((a,b)=>b.price-a.price);
    if(!sorted.length) return '';
    const hi=sorted[0], lo=sorted[sorted.length-1];
    if(hi.pl!=null && hi.pl<0) return 'Sell first: highest-cost lot '+fmtShares(hi.shares)+' @ $'+fmtPrice(hi.price)+' (loss lot) — frees cash, keeps cheaper profit lot; merging first would blend cost and lose this choice.';
    return 'Sell first: highest-cost lot '+fmtShares(hi.shares)+' @ $'+fmtPrice(hi.price)+' — smallest gain, keep cheapest lot '+fmtShares(lo.shares)+' @ $'+fmtPrice(lo.price)+' running.';
  }
  function progressHtml(info){
    if(!info.next || !info.progress || !(info.progress.doneShares>0)) return '';
    return '<div class="tsa-lots">Block #'+info.next.n+' progress: '+fmtInt(info.progress.doneShares)+'/'+fmtInt(info.next.fullShares)+' sh ('+info.progress.pct.toFixed(0)+'%) · '+fmtInt(info.next.remaining)+' left · '+fmtMoney(info.next.cost)+'</div><div class="tsa-progress"><i style="width:'+info.progress.pct.toFixed(1)+'%"></i></div>';
  }

  function cardHtml(s, info, sig) {
    const pct = s.pct || {};
    const pctText = [pct.p30, pct.p90, pct.p365].map(v => num(v) == null ? '—' : String(Math.round(num(v)))).join('/');
    const flags = Array.isArray(s.flags) ? s.flags : [];
    const insufficient = flags.includes('insufficient_history');
    const stretched = flags.includes('stretched') || (num(pct.p365) != null && num(pct.p365) > 80);
    const buyTag = insufficient ? '<span class="tsa-tag">buy@ —</span>'
      : num(s.buy_at) != null ? '<span class="tsa-tag tsa-good">buy@ $' + fmtPrice(s.buy_at) + '</span>'
      : stretched ? '<span class="tsa-tag">buy@ on dip</span>'
      : '<span class="tsa-tag tsa-good">buy@ now</span>';
    const sellTag = insufficient ? '<span class="tsa-tag">sell@ —</span>'
      : num(s.sell_at) != null ? '<span class="tsa-tag">sell@ $' + fmtPrice(s.sell_at) + '</span>'
      : stretched ? '<span class="tsa-tag tsa-bad">sell@ passed</span>'
      : '<span class="tsa-tag">sell@ near</span>';
    const owned = info.shares > 0
      ? '<span class="tsa-owned" title="' + fmtInt(info.shares) + ' shares">' + info.owned + ' blk · ' + fmtShares(info.shares) + '</span>' : '';
    const estimate = isEstimate(s);
    const reason = [tabReason(s, info, sig),
      (state.tab === 'long' || state.tab === 'all') && !(isPassive(s) && info.owned >= 1) ? nextText(info) : '',
      hasOwnValuation(s) ? 'ROI at your valuation (' + fmtMoney(payoutValue(s)) + '/payout).' : '',
      sig === 'BUY NEXT · BANK FIRST' ? 'Next block ROI is below ' + bankAprLabel() + ' — fill the bank first (bank lock is auto-detected locally; override in Settings).' : '',
      estimate && !hasOwnValuation(s) ? 'Market-default value — set yours in Settings.' : '',
      sig==='SELL' ? sellLotAdvice(info) : '',
      sig==='SELL' && info.totalPl!=null ? 'Selling now nets '+fmtSignedMoney(info.totalPl)+' after 0.1% fee ('+fmtMoney(info.totalFee)+'); break-even $'+fmtPrice(info.breakEven)+'.' : '',
      sig==='SELL' && info.totalPl==null && info.totalFee!=null ? 'Sell fee would be '+fmtMoney(info.totalFee)+' (0.1%).' : '',
      feeBlockedSell(s, state.tab === 'all' ? 'long' : state.tab, info) ? 'Server says sell, but selling now nets '+fmtSignedMoney(info.totalPl)+' after 0.1% fee ('+fmtMoney(info.totalFee)+') — hold until break-even $'+fmtPrice(info.breakEven)+'.' : '',
      isMuted(s) ? 'Muted.' : ''].filter(Boolean).join(' ');
    return '<div class="tsa-card' + (isMuted(s) ? ' tsa-muted' : '') + '" data-tsa-open="' + esc(s.acronym || '') + '" title="Open ' + esc(s.acronym || '') + ' in the stock list">' +
      '<span class="tsa-badge tsa-b-' + sig.replace(/[^A-Z]/g, '') + '">' + esc(sig) + '</span>' +
      '<div class="tsa-main"><div class="tsa-line1"><span><span class="tsa-acr">' + esc(s.acronym || '?') + '</span>' + owned + '</span>' +
      '<span class="tsa-price" title="' + (info.priceLive ? 'Live Torn API price' : 'Server payload price (stale)') + '">$' + fmtPrice(info.price != null ? info.price : s.price) + (info.priceLive ? '' : ' ·stale') + '</span>' + muteBtnHtml(s) + '</div>' +
      '<div class="tsa-reason">' + esc(reason) + '</div>' + lotSummaryHtml(info) + progressHtml(info) +
      '<div class="tsa-tags">' +
      (info.roi != null ? '<span class="tsa-tag" title="Per payout period first, annualised second; share price $' + fmtPrice(info.price) + '">ROI ' + (info.next && info.next.roiPeriod != null ? fmtRoi(info.next.roiPeriod) + '/' + (info.next.freqDays || '?') + 'd · ' : '') + fmtRoi(info.roi) + '/yr' + (hasOwnValuation(s) ? ' (yours)' : '') + '</span>' : '<span class="tsa-tag">passive</span>') +
      '<span class="tsa-tag">p ' + pctText + '</span>' + buyTag + sellTag + zoneTag(s, sig) +
      (info.lots && info.lots.length>1 ? '<span class="tsa-tag tsa-lotwarn" title="Merging lots blends cost basis and loses lot-level sell flexibility">'+info.lots.length+' lots — merging blends cost, loses lot sell choice</span>' : '') +
      (estimate ? '<span class="tsa-tag tsa-estimate" title="' + esc(s.benefit_note || 'Estimated benefit — real value depends on your level/stats.') + '">⚠ estimate ROI</span>' : '') +
      '</div></div></div>';
  }

  function signalRowsHtml() {
    const order = { BUY: 0, 'BUY NEXT': 0, 'BUY NEXT · BANK FIRST': 0, HOLD: 1, AVOID: 2, SELL: 3, '—': 4 };
    const sigTab = state.tab === 'all' ? 'long' : state.tab;
    const rows = filteredRows().map(r => Object.assign(r, { sig: displaySignal(r.s, sigTab, r.info) }));
    const tie = (a, b) => {
      if (state.tab === 'swing') return (num(a.s.pct && a.s.pct.p30) ?? 999) - (num(b.s.pct && b.s.pct.p30) ?? 999);
      if (state.tab === 'day') return Math.abs((num(a.s.pct && a.s.pct.p30) ?? 50) - 50) * -1 - Math.abs((num(b.s.pct && b.s.pct.p30) ?? 50) - 50) * -1;
      return (b.info.roi == null ? -Infinity : b.info.roi) - (a.info.roi == null ? -Infinity : a.info.roi);
    };
    rows.sort((a, b) => state.sort === 'roi'
      ? (num(b.s.roi_year_pct) || -Infinity) - (num(a.s.roi_year_pct) || -Infinity)
      : ((order[a.sig] ?? 4) - (order[b.sig] ?? 4)) || tie(a, b));
    // Signal-label filters: the three summary pills (BUY / HOLD /
    // SELL/AVOID) plus ALL. Counts are over all rows in this
    // tab/search, before the signal filter narrows the cards below.
    // BUY covers every signal starting with BUY (incl. BUY NEXT);
    // SELL/AVOID covers SELL and AVOID together.
    const inGroup = (sig, group) => group === 'BUY' ? sig.startsWith('BUY')
      : group === 'HOLD' ? sig === 'HOLD'
      : sig === 'SELL' || sig === 'AVOID';
    const groups = ['BUY', 'HOLD', 'SELL/AVOID'];
    const counts = {};
    groups.forEach(g => { counts[g] = rows.filter(r => inGroup(r.sig, g)).length; });
    const sigClass = g => g === 'BUY' ? 'tsa-c-buy' : g === 'HOLD' ? 'tsa-c-hold' : 'tsa-c-sell';
    let html = '<div class="tsa-summary">' +
      '<button type="button" class="tsa-count' + (!state.sigFilter ? ' tsa-filter-on' : '') +
        '" data-tsa-sigfilter="" title="Show all signals">ALL ' + rows.length + '</button>' +
      groups.map(g => '<button type="button" class="tsa-count ' + sigClass(g) +
        (state.sigFilter === g ? ' tsa-filter-on' : '') + '" data-tsa-sigfilter="' + esc(g) +
        '" title="Show only ' + esc(g) + ' (click again to clear)">' + esc(g) + ' ' + counts[g] + '</button>').join('') +
      (state.ignored.size ? '<span class="tsa-count tsa-c-muted" data-tsa="settings" title="Manage muted stocks">Muted ' + state.ignored.size + ' ⚙</span>' : '') +
      '</div>';
    const shown = state.sigFilter ? rows.filter(r => inGroup(r.sig, state.sigFilter)) : rows;
    if (!shown.length) return html + '<div class="tsa-empty">No stocks match the filter.' +
      (state.sigFilter ? ' Click ALL (or the ' + esc(state.sigFilter) + ' label again) to clear.' : '') +
      (state.ignored.size && state.tab !== 'all'
        ? ' ' + state.ignored.size + ' muted stock(s) are hidden here — see the All tab or Settings (⚙).' : '') + '</div>';
    let lastGroup = null;
    for (const r of shown) {
      const group = r.sig.startsWith('BUY') ? 'Buy' : r.sig === 'HOLD' ? 'Hold' : 'Sell / Avoid';
      if (state.sort !== 'roi' && group !== lastGroup) { html += '<div class="tsa-group">' + group + '</div>'; lastGroup = group; }
      html += cardHtml(r.s, r.info, r.sig);
    }
    return html;
  }

  // Next tab (v1.4 rules, Ahmed/Maha 2026-12-22):
  // - Active blocks rank by ROI at the player's own MCS/EVL/CBD
  //   valuations (market default until changed). Deterministic
  //   tiebreak + hysteresis so the top pick does not flap on noise.
  // - Passive block already owned: out of the ranking entirely,
  //   never a buy or sell candidate — one fixed hold line.
  // - Passive not yet owned: unranked first-block list (no ROI is
  //   invented for a perk); further blocks give nothing.
  // - Affordability = on hand + vault + manual faction, read locally;
  //   bank never counts. Nothing affordable = keep-saving
  //   target, not a block the player cannot buy.
  // - A sell is only ever suggested to fund a block whose ROI beats
  //   the blended ROI of the complete blocks sold, net of the 0.1%
  //   fee and the forgone annual payout. Spare shares above the last
  //   complete block (owned = 0: the whole holding is spare/storage)
  //   earn no perk and are sold first; only then complete blocks.
  //   Passive blocks are never sold; unknown payout = never a
  //   candidate when a complete block would be sold.
  function sellToFundOption(target, rows, funds) {
    if (!target || target.info.next.roi == null || funds == null) return null;
    const need = target.info.next.cost - funds;
    if (!(need > 0)) return null;
    let best = null;
    for (const r of rows) {
      const { s: cs, info } = r;
      if (acrOf(cs) === acrOf(target.s) || isPassive(cs) ||
          !(info.shares > 0) || !info.req || !(info.price > 0)) continue;
      // Spare shares first: everything above the last complete
      // block (req*(2^owned-1) shares) earns no perk/payout, so
      // selling it loses nothing but the fee. owned = 0 means the
      // whole holding is spare/storage (e.g. 50,000 shares parked
      // in a stock) and can fund a buy on its own. Sell only as
      // many spare shares as the shortfall needs; complete blocks,
      // largest first, only after the spare runs out.
      const completeShares = info.req * (Math.pow(2, info.owned) - 1);
      const spareTotal = Math.max(0, info.shares - completeShares);
      const netPerShare = info.price * (1 - SELL_FEE_RATE);
      const spareSold = Math.min(spareTotal, Math.ceil(need / netPerShare));
      let sellShares = spareSold, blocksSold = 0, blockShares = 0;
      let proceeds = sellShares * netPerShare;
      for (let k = info.owned - 1; k >= 0 && proceeds < need; k--) {
        const block = info.req * Math.pow(2, k);
        blockShares += block;
        sellShares += block;
        blocksSold++;
        proceeds = sellShares * netPerShare;
      }
      if (proceeds < need || info.shares < sellShares) continue;
      const fee = sellShares * info.price * SELL_FEE_RATE;
      let forgoneAnnual = 0, blockRoi = null;
      if (blocksSold > 0) {
        // No payout value in the payload (and no own valuation)
        // means the forgone payout is unknown, not zero: scoring
        // it $0 would pass the fence against anything. Skip.
        // (Spare-only sales forgo no payout, so no skip there.)
        const pv = payoutValue(cs);
        if (!(pv > 0)) continue;
        const freq = num(cs.freq_days) || 7;
        forgoneAnnual = blocksSold * pv * 365 / freq;
        // Blended ROI of the complete blocks sold only: spare
        // shares carry no payout and stay out of the fence.
        blockRoi = forgoneAnnual / (blockShares * info.price) * 100;
        if (!(target.info.next.roi > blockRoi)) continue; // locked-block fence
      }
      const targetAnnual = target.info.next.roi / 100 * target.info.next.cost;
      const annualGain = targetAnnual - forgoneAnnual;
      if (!(annualGain > fee)) continue;
      const opt = { acr: acrOf(cs), sellShares, spareSold, blockShares,
        blocksSold, ownedBlocks: info.owned,
        wholePosition: sellShares >= info.shares,
        proceeds, blockRoi, fee, forgone: forgoneAnnual, annualGain };
      if (!best || opt.annualGain > best.annualGain) best = opt;
    }
    return best;
  }

  // "2 blocks (600,000 shares)" / "50,000 spare shares" /
  // "1 block + 10,000 spare shares (210,000 shares)"
  function sellLabel(o) {
    const blocks = o.blocksSold + (o.blocksSold === 1 ? ' block' : ' blocks');
    if (!o.blocksSold) return fmtInt(o.spareSold) + ' spare shares';
    if (!o.spareSold) return blocks + ' (' + fmtInt(o.sellShares) + ' shares)';
    return blocks + ' + ' + fmtInt(o.spareSold) + ' spare shares (' +
      fmtInt(o.sellShares) + ' shares)';
  }

  function nextBlockRowsHtml() {
    const all = filteredRows().map(r => {
      const p365 = r.s.pct ? num(r.s.pct.p365) : null;
      const stretched = (Array.isArray(r.s.flags) && r.s.flags.includes('stretched')) || (p365 != null && p365 > 80);
      return Object.assign(r, { sig: displaySignal(r.s, 'long', r.info), stretched, p365 });
    });
    const passiveOwned = all.filter(r => isPassive(r.s) && r.info.owned >= 1);
    const passiveFirst = all.filter(r => isPassive(r.s) && r.info.owned < 1 && r.info.next);
    const rows = all.filter(r => r.info.next && !isPassive(r.s));
    if (!rows.length && !passiveOwned.length && !passiveFirst.length) {
      // A saved Advice filter with no pair to show must not stick:
      // clear and persist, or the empty list survives reloads
      // telling the user to click a pill that is not on screen.
      if (state.nextFilter === 'advise') {
        state.nextFilter = '';
        gmSet(K.nextFilter, '');
      }
      return '<div class="tsa-empty">No next-block data in the current payload.</div>';
    }
    const funds = availableFunds();
    const byRoi = (a, b) =>
      ((b.info.next.roi == null ? -Infinity : b.info.next.roi) -
       (a.info.next.roi == null ? -Infinity : a.info.next.roi)) ||
      acrOf(a.s).localeCompare(acrOf(b.s)); // deterministic tiebreak
    const ready = rows.filter(r => !r.stretched).sort(byRoi);
    const wait = rows.filter(r => r.stretched).sort(byRoi);
    // Hysteresis: keep last top pick unless beaten by >5% relative.
    let keptPick = false;
    if (ready.length > 1 && state.nextPick && state.nextPick.acr) {
      const idx = ready.findIndex(r => acrOf(r.s) === state.nextPick.acr);
      if (idx > 0 && ready[idx].info.next.roi != null && ready[0].info.next.roi != null &&
          ready[0].info.next.roi <= ready[idx].info.next.roi * (1 + NEXT_HYSTERESIS)) {
        ready.unshift(ready.splice(idx, 1)[0]);
        keptPick = true;
      }
    }
    if (ready.length && ready[0].info.next.roi != null) {
      const pick = { acr: acrOf(ready[0].s), roi: ready[0].info.next.roi };
      if (!state.nextPick || state.nextPick.acr !== pick.acr) {
        state.nextPick = pick;
        gmSet(K.nextPick, JSON.stringify(pick));
      }
    }
    const affordable = r => funds != null && r.info.next.cost != null && r.info.next.cost <= funds;
    // Advice line: buy-next / keep-saving / sell-to-fund fence.
    // The 15%/yr line labels, it does not silence: Next always names
    // the best ready block, with its ROI visible, even under the line
    // — the player judges whether it is worth it.
    let advice = '';
    let adviseOpt = null;      // sell-to-fund option clearing the fence
    let adviseTarget = null;   // block the Advise pill buys
    let advisePlain = '';      // pill line when no sell clears the fence
    const topReady = ready[0] || null;
    const namedBlock = r => acrOf(r.s) + ' block #' + r.info.next.n +
      (r.info.next.cost != null ? ' at ' + fmtMoney(r.info.next.cost) : '') +
      ' (' + fmtRoi(r.info.next.roi) + '/yr' +
      (r.info.next.roi != null && r.info.next.roi < 15 ? ', under the 15%/yr line' : '') +
      (hasOwnValuation(r.s) ? ', your valuation' : '') + ')';
    if (funds == null) {
      advice = (topReady ? 'Best next block: ' + namedBlock(topReady) + '. '
        : wait.length ? 'No ready next block — best is stretched: ' + namedBlock(wait[0]) + ', wait for a dip. '
        : 'No ready next block in the current payload. ') +
        'Affordability unknown — add your Torn API key so Next can read ' +
        'on hand + vault locally (balances never leave this browser; faction balance is manual in Settings).';
      adviseTarget = topReady || wait[0] || null;
      advisePlain = topReady ? 'Best next block: ' + namedBlock(topReady) + ' — affordability unknown until your API key reads on hand + vault locally.'
        : wait.length ? 'No ready next block — best is stretched: ' + namedBlock(wait[0]) + ', wait for a dip.'
        : 'No ready next block in the current payload.';
    } else {
      const fundsText = 'Liquid ' + fmtMoney(funds) + ' (on hand ' + fmtMoney(state.cash || 0) +
        ' + vault ' + fmtMoney(state.vault || 0) +
        ' + faction (manual) ' + fmtMoney(state.factionManual || 0) +
        '; bank never spendable). ';
      const buyable = ready.find(r => affordable(r) && r.info.next.roi != null && r.info.next.roi >= 15);
      if (buyable) {
        advice = fundsText + 'Buy next: ' + acrOf(buyable.s) + ' block #' + buyable.info.next.n +
          ' for ' + fmtMoney(buyable.info.next.cost) + ' at ' + fmtRoi(buyable.info.next.roi) +
          '/yr' + (hasOwnValuation(buyable.s) ? ' (your valuation)' : '') +
          ', leaving ' + fmtMoney(funds - buyable.info.next.cost) + '.';
        adviseTarget = buyable;
        advisePlain = 'Buy next: ' + namedBlock(buyable) +
          ', leaving ' + fmtMoney(funds - buyable.info.next.cost) + '.';
      } else if (topReady && topReady.info.next.cost != null &&
          topReady.info.next.roi != null && topReady.info.next.roi < 15) {
        // Under the line: name it with the number, no buy/sell push.
        advice = fundsText + 'Best next block: ' +
          namedBlock(topReady) + ' — ' +
          (affordable(topReady)
            ? 'affordable now, leaving ' + fmtMoney(funds - topReady.info.next.cost) +
              '; under the line, so your call whether it is worth it.'
            : 'short ' + fmtMoney(topReady.info.next.cost - funds) +
              '; under the line, so your call whether to save for it.');
        advisePlain = 'Best next block: ' + namedBlock(topReady) + ' — ' +
          (affordable(topReady)
            ? 'affordable now, leaving ' + fmtMoney(funds - topReady.info.next.cost) + '; under the line, so your call whether it is worth it.'
            : 'keep saving, short ' + fmtMoney(topReady.info.next.cost - funds) + '; under the line, so your call whether to save for it.');
      } else if (topReady && topReady.info.next.cost != null &&
          topReady.info.next.roi != null && topReady.info.next.roi >= 15) {
        advice = fundsText + 'Keep saving — target ' + acrOf(topReady.s) + ' block #' +
          topReady.info.next.n + ' at ' + fmtMoney(topReady.info.next.cost) +
          ' (' + fmtRoi(topReady.info.next.roi) + '/yr); short ' +
          fmtMoney(topReady.info.next.cost - funds) + '.';
        advisePlain = 'Keep saving — target ' + namedBlock(topReady) +
          '; short ' + fmtMoney(topReady.info.next.cost - funds) + '.';
        const opt = sellToFundOption(topReady, all, funds);
        if (opt) {
          adviseOpt = opt; adviseTarget = topReady;
          advice += ' Only sell-to-fund option clearing the fence: sell ' +
            sellLabel(opt) + ' of ' + opt.acr + ' (nets ' +
            fmtMoney(opt.proceeds) + ' after 0.1% fee; ' +
            (!opt.blocksSold
              ? 'spare shares only — no complete block sold, no payout lost'
              : (opt.blocksSold === 1 ? 'that block\'s payout stops ' : 'those blocks\' payouts stop ') +
                'until restored') + ')' +
            (opt.blocksSold
              ? ' — the blocks sold earn ' + fmtRoi(opt.blockRoi) +
                '/yr blended vs ' + fmtRoi(topReady.info.next.roi) +
                '/yr and the annual gain covers the ' +
                'forgone annual payout (' + fmtMoney(opt.forgone) + '/yr) and fee. '
              : '. ') +
            'Passive blocks are never sold.' +
            (opt.wholePosition
              ? ' Warning: this sells your whole ' + opt.acr +
                ' position — every share you own.'
              : '');
        }
      } else if (topReady) {
        advice = fundsText + 'Best next block: ' + namedBlock(topReady) +
          ' — cost/ROI incomplete in the current payload.';
        advisePlain = 'Best next block: ' + namedBlock(topReady) +
          ' — cost/ROI incomplete in the current payload.';
      } else if (wait.length) {
        advice = fundsText + 'No ready next block — best is stretched: ' +
          namedBlock(wait[0]) + ', wait for a dip.';
        advisePlain = 'No ready next block — best is stretched: ' +
          namedBlock(wait[0]) + ', wait for a dip.';
      } else {
        advice = fundsText + 'No ready next block in the current payload.';
        advisePlain = 'No ready next block in the current payload.';
      }
      if (!adviseTarget) adviseTarget = topReady || wait[0] || null;
      if (keptPick) advice += ' Top pick kept from last check (challenger within 5% — anti-flap).';
    }
    const rowHtml = (r, i, badgeOverride, affOverride) => {
      if (typeof badgeOverride !== 'string') badgeOverride = null; // Array.map passes the array here
      const { s, info } = r;
      const aff = typeof affOverride === 'string' ? affOverride
        : funds == null || info.next.cost == null ? ''
        : affordable(r) ? ' · <span class="tsa-aff">affordable</span>'
        : ' · short ' + fmtMoney(info.next.cost - funds);
      return '<div class="tsa-nb-row' + (r.stretched ? ' tsa-wait' : '') + '" data-tsa-open="' + esc(s.acronym || '') + '">' +
        '<span><b style="color:#fff">' + (i + 1) + '. ' + esc(s.acronym || '?') + '</b>' +
        (r.stretched ? '<div class="tsa-nb-sub">stretched p365 ' + Math.round(r.p365) + ' — wait dip</div>' : '') + '</span>' +
        '<span class="tsa-nb-sub">#' + info.next.n + ' · ' + fmtInt(info.next.remaining) + ' sh' + (info.next.partial ? ' left' : '') +
        (info.shares > 0 ? (info.owned > 0 ? ' · own ' + info.owned + ' blk'
          : ' · own ' + fmtInt(info.shares) + ' spare sh') : '') +
        (VALUED[acrOf(s)] ? '<br>' + esc(VALUED[acrOf(s)].unit) + ' / ' + (info.next.freqDays || 7) + 'd · ' + esc(anchorText(s)) : '') +
        (isEstimate(s) ? ' · <span style="color:#e8c97a" title="' + esc(s.benefit_note || 'Estimated benefit — real value depends on your level/stats.') + '">⚠ ' + (hasOwnValuation(s) ? 'your value' : 'estimate') + '</span>' : '') +
        (info.progress && info.progress.doneShares>0 ? '<br>'+info.progress.pct.toFixed(0)+'% to block · '+fmtInt(info.next.remaining)+' left' : '') +
        '<br>' + fmtMoney(info.next.cost) + (typeof affOverride === 'string' ? aff : ' remaining' + aff) + '</span>' +
        '<span class="tsa-num" style="color:#81c784;font-weight:700" title="Return on capital per payout period, annualised beside it; block price $' + fmtPrice(info.next.blockPrice) + ' at ' + esc(fmtDateTime(state.payload && state.payload.generated_at) || 'payload time') + '">' + (info.next.roiPeriod != null ? fmtRoi(info.next.roiPeriod) + '/' + (info.next.freqDays || '?') + 'd<br><span style="color:#888;font-weight:400">' + fmtRoi(info.next.roi) + '/yr</span>' : fmtRoi(info.next.roi) + '/yr') + '</span>' +
        '<span class="tsa-badge tsa-b-' + (badgeOverride || r.sig).replace(/[^A-Z]/g, '') + '" style="flex:none;width:100%;min-width:0;box-sizing:border-box">' + esc(badgeOverride || r.sig) + '</span>' +
        muteBtnHtml(s) + '</div>';
    };
    // Advice pill (Ahmed correction 2026-12-22): the pill beside
    // "Wait for dip" is just the word "Advice" — no sentence in the
    // header. It exists only when there is a sell-and-buy pair;
    // clicking it opens ONE explanation block (sell this, buy
    // that, funding line, reasoning) and filters the list to the
    // pair; clicking again closes it. No pair = no pill, just a
    // short prose line. Reasoning lives behind the pill, not on top.
    const hasPair = !!(adviseOpt && adviseTarget);
    if (state.nextFilter === 'advise' && !hasPair &&
        funds != null && state.holdingsCheckedAt > 0) {
      // Saved filter, no pair once holdings/money have loaded:
      // clear + persist so it cannot stick across reloads with no
      // pill to click. (Not on the first render, before the pair
      // can be known.)
      state.nextFilter = '';
      gmSet(K.nextFilter, '');
    }
    const adviseOpen = hasPair && state.nextFilter === 'advise';
    let fundingLine = '';
    if (hasPair && funds != null) {
      const leftover = funds + adviseOpt.proceeds - adviseTarget.info.next.cost;
      fundingLine = 'Liquid ' + fmtMoneyExact(funds) + ' + sell ' + fmtMoneyExact(adviseOpt.proceeds) +
        ' − buy ' + fmtMoneyExact(adviseTarget.info.next.cost) + ' = ' +
        fmtMoneyExact(leftover) + ' left';
    }
    let adviseDetail = '';
    if (adviseOpen) {
      const o = adviseOpt, t = adviseTarget;
      const sellBlocks = sellLabel(o);
      adviseDetail = '<div class="tsa-advise"><div class="tsa-advise-title">Advice</div>' +
        '<div class="tsa-advise-row"><b>Sell</b><span>' + esc(o.acr) + ' — ' +
        esc(sellBlocks) + ' · nets ' + fmtMoneyExact(o.proceeds) +
        ' after 0.1% fee · ' +
        (o.blocksSold
          ? 'forgone payout ' + fmtMoneyExact(o.forgone) +
            '/yr (' + fmtRoi(o.blockRoi) + '/yr blended)'
          : 'spare shares only — no payout lost') +
        (o.wholePosition ? ' · ⚠ whole position — every share you own' : '') +
        '</span></div>' +
        '<div class="tsa-advise-row"><b>Buy</b><span>' + esc(acrOf(t.s)) +
        ' block #' + t.info.next.n + ' · ' + fmtMoneyExact(t.info.next.cost) +
        ' · ' + fmtRoi(t.info.next.roi) + '/yr' +
        (hasOwnValuation(t.s) ? ' at your valuation' : '') +
        '</span></div>' +
        (fundingLine ? '<div class="tsa-advise-row"><span>' + esc(fundingLine) + '</span></div>' : '') +
        '<div class="tsa-advise-row"><span>Liquid is on hand ' + fmtMoneyExact(state.cash || 0) +
        ' + vault ' + fmtMoneyExact(state.vault || 0) +
        ' + faction (manual) ' + fmtMoneyExact(state.factionManual || 0) +
        '; bank never spendable. ' +
        (o.blocksSold
          ? 'Only sell-to-fund option clearing the fence: the blocks sold earn ' +
            fmtRoi(o.blockRoi) + '/yr blended vs ' +
            fmtRoi(t.info.next.roi) + '/yr, and the annual gain covers the forgone ' +
            'annual payout and fee. '
          : 'Spare shares above your last complete block earn no perk, ' +
            'so selling them loses no payout. ') +
        'Passive blocks are never sold.' +
        (keptPick ? ' Top pick kept from last check (challenger within 5% — anti-flap).' : '') +
        '</span></div></div>';
    }
    const adviseChip = hasPair
      ? '<button type="button" class="tsa-count tsa-c-advise' +
        (adviseOpen ? ' tsa-filter-on' : '') +
        '" data-tsa-nextfilter="advise" title="Show the advised sell + buy pair (click again to clear)">Advice</button>'
      : '';
    // Short prose only when there is no pair (and so no pill).
    const proseLine = hasPair ? '' : (advisePlain || advice);
    let html = '<div class="tsa-summary">' +
      '<button type="button" class="tsa-count tsa-c-buy' + (state.nextFilter === 'ready' ? ' tsa-filter-on' : '') +
        '" data-tsa-nextfilter="ready" title="Show only ready next blocks (click again to clear)">Ready ' + ready.length + '</button>' +
      '<button type="button" class="tsa-count tsa-c-sell' + (state.nextFilter === 'wait' ? ' tsa-filter-on' : '') +
        '" data-tsa-nextfilter="wait" title="Show only stretched, wait-for-dip next blocks (click again to clear)">Wait for dip ' + wait.length + '</button>' +
      adviseChip +
      (state.ignored.size ? '<span class="tsa-count tsa-c-muted" data-tsa="settings" title="Manage muted stocks">Muted ' + state.ignored.size + ' ⚙</span>' : '') +
      '</div>' +
      (proseLine ? '<div class="tsa-advice">' + esc(proseLine) + '</div>' : '') +
      adviseDetail +
      '<div class="tsa-nb-head"><span>Stock</span><span>Next block</span><span class="tsa-num">ROI/yr</span><span>Signal</span><span></span></div>';
    if (adviseOpen) {
      // Both advised rows, whatever state: the sell candidate may
      // be at max blocks (no next block, so not in ready/wait) —
      // look it up in all rows and render it without next-block
      // fields instead of dropping it.
      const sellRow = all.find(r => acrOf(r.s) === adviseOpt.acr);
      // The sell row always describes the SALE (blocks/shares sold,
      // net proceeds, forgone payout, blended ROI of what is sold) —
      // never the stock's next block. Rendering the next block here
      // put "#2 · affordable · 6.0%/yr" under a red SELL badge,
      // which read as a buy signal on the row marked sell. The
      // max-blocks shape is the shape in both cases; only the
      // sub-label differs.
      const sellRowHtml = '<div class="tsa-nb-row" data-tsa-open="' + esc(adviseOpt.acr) + '">' +
          '<span><b style="color:#fff">1. ' + esc(adviseOpt.acr) + '</b>' +
          '<div class="tsa-nb-sub">' + (sellRow && !sellRow.info.next
            ? 'max blocks' : 'funds the buy') + '</div></span>' +
          '<span class="tsa-nb-sub">sell ' + esc(sellLabel(adviseOpt)) +
          (sellRow ? (sellRow.info.owned > 0
            ? ' · own ' + sellRow.info.owned + ' blk'
            : ' · own ' + fmtInt(sellRow.info.shares) + ' spare sh') : '') +
          '<br>nets ' + fmtMoneyExact(adviseOpt.proceeds) + ' after 0.1% fee' +
          (adviseOpt.blocksSold
            ? ' · forgone ' + fmtMoneyExact(adviseOpt.forgone) + '/yr'
            : ' · no payout lost') + '</span>' +
          '<span class="tsa-num" style="color:#e8c97a;font-weight:700">' +
          (adviseOpt.blocksSold
            ? fmtRoi(adviseOpt.blockRoi) + '/yr<br><span style="color:#888;font-weight:400">blended<br>sold</span>'
            : '—<br><span style="color:#888;font-weight:400">spare<br>shares</span>') + '</span>' +
          '<span class="tsa-badge tsa-b-SELL" style="flex:none;width:100%;min-width:0;box-sizing:border-box">SELL</span>' +
          (sellRow ? muteBtnHtml(sellRow.s) : '') + '</div>';
      html += '<div class="tsa-group">Advice — sell ' + esc(adviseOpt.acr) +
        ', buy ' + esc(acrOf(adviseTarget.s)) + '</div>' +
        // Buy row affordability counts the sale: "short $16.3M"
        // (sale ignored) two lines under "= $48.7M left" (sale
        // counted) was a number clash. The funding line above owns
        // the exact leftover; the row just names the frame.
        sellRowHtml + rowHtml(adviseTarget, 1, 'BUY',
          ' to buy — <span style="color:#81c784">covered by the sale</span>');
    } else {
      const showReady = state.nextFilter !== 'wait';
      const showWait = state.nextFilter !== 'ready';
      if (showReady && ready.length) html += '<div class="tsa-group">Next best blocks — not stretched</div>' + ready.map(rowHtml).join('');
      if (showWait && wait.length) html += '<div class="tsa-group">Stretched — high ROI, wait for dip</div>' +
        wait.map((r, i) => rowHtml(r, state.nextFilter === 'wait' ? i : ready.length + i)).join('');
      if ((state.nextFilter === 'ready' && !ready.length) || (state.nextFilter === 'wait' && !wait.length))
        html += '<div class="tsa-empty">No next blocks in this group. Click the ' +
          (state.nextFilter === 'ready' ? 'Ready' : 'Wait for dip') + ' label again to clear.</div>';
    }
    if (!adviseOpen && passiveFirst.length) {
      html += '<div class="tsa-group">Passive — first block only (unranked, no ROI invented)</div>' +
        passiveFirst.map(r => {
          const st = r.info.next.cost;
          return '<div class="tsa-nb-row" data-tsa-open="' + esc(r.s.acronym || '') + '">' +
            '<span><b style="color:#fff">' + esc(r.s.acronym || '?') + '</b></span>' +
            '<span class="tsa-nb-sub">' + esc(r.s.benefit_name || 'passive perk') +
            '<br>' + fmtMoney(st) + ' · live 7 days after completion' +
            (funds != null && st != null ? (st <= funds ? ' · <span class="tsa-aff">affordable</span>' : ' · short ' + fmtMoney(st - funds)) : '') +
            '</span><span class="tsa-num">passive</span>' +
            '<span class="tsa-badge tsa-b-HOLD" style="flex:none;width:100%;min-width:0;box-sizing:border-box">FIRST BLOCK</span>' +
            muteBtnHtml(r.s) + '</div>';
        }).join('');
    }
    if (!adviseOpen && passiveOwned.length) {
      html += '<div class="tsa-group">Passive owned — hold, do not touch</div>' +
        passiveOwned.map(r => {
          const st = passiveStatus(r.s, r.info);
          return '<div class="tsa-nb-row" data-tsa-open="' + esc(r.s.acronym || '') + '">' +
            '<span><b style="color:#fff">' + esc(r.s.acronym || '?') + '</b></span>' +
            '<span class="tsa-nb-sub">' + esc(r.s.benefit_name || 'passive perk') +
            (st ? '<br>' + esc(st.text) : '') +
            '<br>selling even 1 share kills the perk</span>' +
            '<span class="tsa-num">passive</span>' +
            '<span class="tsa-badge tsa-b-HOLD" style="flex:none;width:100%;min-width:0;box-sizing:border-box">HOLD</span>' +
            muteBtnHtml(r.s) + '</div>';
        }).join('');
    }
    // Bank note once, at the BOTTOM of Next only (brief Eleven) —
    // no persistent top banner duplicating it.
    if (bankAprLabel()) {
      html += '<div class="tsa-banknote">' + esc(bankAprLabel().replace(/^./, c => c.toUpperCase())) + (bankIsLocked()
        ? ' — plain BUY NEXT: new cash cannot go into the bank until maturity, so bank APR is not compared. Bank money is never counted as liquid.'
        : ' — BUY NEXT · BANK FIRST means the next block is below that APR; fill the bank first. Bank money is never counted as liquid.') +
        (bankMaturityNote(rows) ? ' ' + esc(bankMaturityNote(rows)) : '') +
        ' Bank lock is auto-detected on this device and re-detects on each device you use (override in Settings).</div>';
    }
    return html;
  }

  // Click a card/row: scroll Torn's own stock row into view and open it.
  function openStockInPage(acr) {
    const q = String(acr || '').trim().toUpperCase();
    if (!q) return;
    const rows = Array.from(document.querySelectorAll('ul[class*="stock___"]'));
    const target = rows.find(r => {
      const img = r.querySelector('img[alt], [class*="logo"]');
      const txt = (r.textContent || '').toUpperCase();
      return (img && String(img.alt || '').toUpperCase().includes(q)) || new RegExp('\\b' + q + '\\b').test(txt.slice(0, 200));
    });
    if (!target) return;
    try { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* older browser */ }
    const cell = target.querySelector('li[data-name="ownedTab"], li#ownedTab, li[class*="stockOwned___"]');
    (cell || target.querySelector('li') || target).click();
  }

  function render() {
    ensurePanel();
    panel.querySelectorAll('[data-tsa-tab]').forEach(b =>
      b.classList.toggle('tsa-on', b.getAttribute('data-tsa-tab') === state.tab));
    const refreshBtn = panel.querySelector('[data-tsa="refresh"]');
    if (refreshBtn) {
      refreshBtn.disabled = !!state.refreshing;
      refreshBtn.innerHTML = state.refreshing ? '<span class="tsa-spin">↻</span>' : '↻';
      refreshBtn.title = state.refreshing ? 'Refreshing…' : 'Refresh now (forces fresh signals, holdings and live prices)';
    }
    const sortEl = panel.querySelector('[data-tsa-sort]');
    if (sortEl && sortEl.value !== state.sort) sortEl.value = state.sort;
    const footSub = panel.querySelector('.tsa-foot-sub');
    if (footSub) {
      const sub = state.subscription;
      if (sub && sub.active && isUnlimited(sub)) {
        footSub.innerHTML = '<button type="button" class="tsa-subchip" data-tsa="settings" title="Unlimited access — click for details">● unlimited</button>';
      } else if (sub && sub.active && sub.status !== 'trial') {
        const days = Math.max(0, Math.ceil((Date.parse(sub.expires_at) - Date.now()) / 86400000));
        footSub.innerHTML = '<button type="button" class="tsa-subchip" data-tsa="settings" title="Subscription — click for details">● ' + days + 'd left</button>';
      } else if (sub && sub.active && sub.status === 'trial') {
        const days = Math.max(0, Math.ceil((Date.parse(sub.expires_at) - Date.now()) / 86400000));
        footSub.innerHTML = '<button type="button" class="tsa-subchip tsa-trial" data-tsa="settings" title="Free trial — click for details">trial · ' + days + 'd</button>';
      } else footSub.innerHTML = '';
    }
    bodyEl.classList.toggle('tsa-greyed', state.greyed && !state.setup);

    if (state.setup) {
      bodyEl.innerHTML = bannerHtml() + setupHtml() +
        (state.payload ? metaHtml() + (state.tab === 'next' ? nextBlockRowsHtml() : signalRowsHtml()) : '');
      return;
    }
    if (state.locked) { bodyEl.innerHTML = subscriptionHtml(); return; }
    if (!state.payload) {
      bodyEl.innerHTML = bannerHtml() +
        '<div class="tsa-empty">' + (state.loading ? 'Connecting to advisor server…' :
          'No signals yet. Use the refresh button, or set your Torn API key from the userscript menu.') + '</div>';
      return;
    }
    bodyEl.innerHTML = subscriptionHtml() + bannerHtml() + metaHtml() +
      (state.tab === 'next' ? nextBlockRowsHtml() : signalRowsHtml());
  }

  // ---------- keep panel alive across Torn page re-renders ----------
  let observerQueued = false;
  function watchPanel() {
    const observer = new MutationObserver(mutations => {
      if (panel && mutations.every(m => panel.contains(m.target))) return; // ignore own panel
      if (observerQueued) return;
      observerQueued = true;
      requestAnimationFrame(() => {
        observerQueued = false;
        if (!panel || !document.body.contains(panel)) { ensurePanel(); render(); }
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // ---------- init ----------
  async function init() {
    ensurePanel();
    state.tab = (await gmGet(K.tab, 'long')) || 'long';
    if (!['long', 'swing', 'day', 'next', 'all'].includes(state.tab)) state.tab = 'long';
    state.ignored = new Set((parseStored(await gmGet(K.ignored, null), []) || [])
      .map(a => String(a).trim().toUpperCase()).filter(Boolean));
    state.sort = (await gmGet(K.sort, 'signal')) || 'signal';
    state.sigFilter = String(await gmGet(K.sigFilter, '') || '');
    // v1.2.0 stored exact signals; map them onto the three groups.
    if (state.sigFilter.startsWith('BUY')) state.sigFilter = 'BUY';
    else if (state.sigFilter === 'SELL' || state.sigFilter === 'AVOID') state.sigFilter = 'SELL/AVOID';
    if (!['BUY', 'HOLD', 'SELL/AVOID'].includes(state.sigFilter)) state.sigFilter = '';
    state.nextFilter = String(await gmGet(K.nextFilter, '') || '');
    if (!['ready', 'wait', 'advise'].includes(state.nextFilter)) state.nextFilter = '';
    state.bankMode = String(await gmGet(K.bankMode, '') || '');
    // Migrate old modes: full/auto3 meant "ignore bank APR" -> locked;
    // notfull -> unlocked.
    if (state.bankMode === 'full' || state.bankMode === 'auto3') state.bankMode = 'locked';
    if (state.bankMode === 'notfull') state.bankMode = 'unlocked';
    if (!['auto', 'locked', 'unlocked'].includes(state.bankMode)) {
      state.bankMode = String(await gmGet(K.bankFull, '') || '') === '1' ? 'locked' : 'auto';
    }
    await gmSet(K.bankMode, state.bankMode);
    const bd = parseStored(await gmGet(K.bankDetected, null), null);
    if (bd && typeof bd.locked !== 'boolean' && num(bd.apr) > 0) {
      // Legacy v1.1.3 detection: a personal APR meant an active
      // (locked) investment existed; avoid a BANK FIRST flash.
      state.bankLocked = true;
    }
    if (bd && typeof bd.locked === 'boolean') {
      state.bankLocked = bd.locked;
      state.bankUntil = num(bd.until);
      state.bankLockedRate = num(bd.lockedRate) > 0 ? num(bd.lockedRate) : null;
      state.bankFactor = num(bd.factor) > 0 ? num(bd.factor) : null;
      state.bankBestBase = bd.best && num(bd.best.rate) > 0 ? bd.best : null;
      state.bankCheckedAt = Number(bd.at) || 0;
      state.bankRatesCheckedAt = Number(bd.ratesAt) || 0;
    }
    const val = parseStored(await gmGet(K.valuation, null), null);
    if (val && typeof val === 'object') {
      for (const acr of Object.keys(VALUED)) {
        if (num(val[acr]) > 0) state.valuation[acr] = num(val[acr]);
      }
    }
    state.factionManual = Math.max(0, num(await gmGet(K.factionManual, 0)) || 0);
    const pick = parseStored(await gmGet(K.nextPick, null), null);
    if (pick && pick.acr) state.nextPick = { acr: String(pick.acr).toUpperCase(), roi: num(pick.roi) };
    state.payload = parseStored(await gmGet(K.payload, null), null);
    if (state.payload && !Array.isArray(state.payload.stocks)) state.payload = null;
    render(); // instant render from cache, refresh in background

    if (gmMenu) {
      gmMenu('Market Edge: refresh', () => refresh(true));
      gmMenu('Market Edge: skipped/muted stocks', () => { state.setup = 'settings'; ensurePanel(); render(); });
      gmMenu('Market Edge: change Torn API key', () => { state.setup = 'api'; ensurePanel(); render(); });
      gmMenu('Market Edge: clear Torn API key', async () => {
        await gmSet(K.apiKey, ''); await gmSet(K.apiSkipped, ''); await gmSet(K.session, ''); await gmSet(K.uid, '');
        state.holdings = {}; render();
      });
    }

    watchPanel();
    // Background timer: refresh every 60s while the tab is visible,
    // pause while hidden, and refresh on becoming visible again
    // (still respecting the once-a-minute throttle and any backoff).
    setInterval(() => { if (!document.hidden) refresh(false); }, REFRESH_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh(false);
    });

    state.subscription = parseStored(await gmGet(K.subscription, null), null);
    // One script for everyone: purge any pre-unification separate-access
    // value/session so author and subscribers share the same ID flow.
    if (String(await gmGet(K.version, '') || '') !== VERSION) {
      await gmSet('tsa_srv_license', '');
      await gmSet(K.session, ''); await gmSet(K.etag, '');
      await gmSet(K.version, VERSION);
    }
    const apiKey = String(await gmGet(K.apiKey, '') || '').trim();
    if (!apiKey && !Number(await gmGet(K.uid, 0))) { state.setup = 'api'; render(); return; }
    refresh(false);
  }

  init();
})();
