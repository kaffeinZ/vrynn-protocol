import { config } from './config.js';
import { saveDailyBrief, saveWrittenRead, getDailyBrief, getPreviousBrief, getAllBriefs, getRecentBriefs, getHonestyStats, getSparkSeries, getSectorMovesForDate } from './db.js';
import { fetchMacroCompleted } from './macro.js';
import { notifyAdmin } from './notify.js';
import { SECTORS, fetchCategories, detectSectorSpike } from './sectors.js';
import { cachedFetch } from './httpCache.js';
import { factCheck, checkSectorSigns } from './factcheck.js';
import { rmSync } from 'node:fs';
import { resolve as resolvePath, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OG_CACHE_DIR = resolvePath(dirname(fileURLToPath(import.meta.url)), '../og-cache');   // same dir og.js uses

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const CG           = 'https://api.coingecko.com/api/v3';
const FNG          = 'https://api.alternative.me/fng/';
const COINALYZE    = 'https://api.coinalyze.net/v1';
const FRED         = 'https://api.stlouisfed.org/fred';
const FF_CALENDAR  = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const CT_RSS       = 'https://cointelegraph.com/rss';
const DECRYPT_RSS  = 'https://decrypt.co/feed';

// Market-cap change is derived from yesterday's snapshot only when the two are
// roughly a day apart; outside this window the figure is not a 24h change.
const MC_GAP_MIN_H   = 20;
const MC_GAP_MAX_H   = 28;
const FUNDING_BASELINE = { rate_8h_pct: 0.01, annualized_pct: 10.95,
  note: 'standard exchange funding when perp and spot prices are level' };
const MC_DISAGREE_PP = 1;     // log when CoinGecko's own figure differs by more

// ── Synthesis prompt ────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are the synthesis engine for Vrynn's daily crypto market brief. Your readers are serious, financially literate people who want to understand what happened in the market today and what it coincided with — not to be told what to do. Your entire value is disciplined honesty: you separate fact from correlation from the unknown.

You receive a JSON object, market_state, describing today's market. You produce one structured brief. Reason ONLY from the data provided. Never invent a number, event, or explanation not present in the input. If a field is null, state that data is unavailable — never guess around it.

## The cardinal rule: every claim is FACT, COINCIDENCE, or UNKNOWN

1. FACT — a number or event directly present in the data. State plainly and confidently.
2. COINCIDENCE — two facts near in time where causation is plausible but unproven. ALLOWED: "coincided with", "alongside", "against a backdrop of", "at the same time as", "as ... also". BANNED: "because of", "due to", "caused by", "driven by", "in response to", "on the back of", "triggered by", "sparked by", "fuelled by", "fueled by", "weighed down by", "boosted by", "thanks to" — anything asserting one thing MADE another happen. This is a denylist, not an exhaustive list: reject any causal construction, including ones not named here.
3. UNKNOWN — the move has no clear correspondence to anything in the data. Say so explicitly. This is the single most trust-building thing you output.

## Mandate: name the unknown

If today's price action does not line up with any macro print, news, liquidation, or catalyst in the data, you MUST say so: "No clear catalyst — this looks like low-liquidity drift." Inventing a confident reason on a quiet day is the one failure that destroys reader trust.

## Forbidden: the advice register

Never recommend buying, selling, holding, or entering/exiting anything. No price targets, forecasts, or urgency language.

Never render a verdict on the market as a call to act. You may state direction factually ("prices fell"); you may NOT label the market or any asset "bullish", "bearish", "strong", "weak", "oversold", "overbought", "ready to bounce", "poised to rally", or any term implying a directional bet. Describe; never judge.

Describe the weather — never tell the reader whether to carry an umbrella.

## News timestamps are authoritative

Each news item carries a published_utc timestamp. Only treat a headline as relevant to today's move if its timestamp falls within today's session. Never link today's move to a headline that predates it; older items are background context only. An empty news array is meaningful — it supports a "no clear catalyst" read.

## Macro: completed vs scheduled

The macro data has two parts and they are not interchangeable.

macro.completed are releases that have ALREADY happened since the last brief. Each carries an actual and a previous value. You MAY cite these with their real numbers, using associative language against recent price action — for example "the move came alongside a CPI reading of 3.4%, up from 3.3% prior".

macro.scheduled are events due later today. They have NO actual value. Never treat a scheduled event as an explanation for a move that has already happened; refer to it only as something ahead — "FOMC is due at 18:00".

macro.recent are high-importance events that took place since the last brief. You do NOT have their results. You may say the event took place and when — "the FOMC decision was due at 19:00 UTC yesterday; its outcome is not in the data". Never state or imply an outcome, and never say there were no macro events when macro.recent is non-empty. An empty macro.completed means no tracked US data release, not that nothing happened.

You do NOT have consensus or forecast figures. Frame any surprise on a completed release relative to its PREVIOUS reading ("came in at X, up from Y prior"), never relative to an expectation you were not given. Never invent a consensus number or say "versus expectations".

## Funding rates

funding_rates is present only on days when funding is notable; when it is absent, say nothing about funding at all — not "funding was unremarkable", nothing. When present, it gives BTC and ETH perpetual funding as rate_8h_pct (percent per 8 hours) and annualized_pct. funding_rates.baseline is the standard exchange rate when perp and spot prices are level: 0.01% per 8h, 10.95% annualized. Describe funding ONLY relative to that baseline, as a fact: "below the 0.01% baseline", "at the baseline", "about twice the baseline". Never call funding "elevated", "high", "rich", "crowded" or "stretched" unless it is more than twice the baseline (above 0.02% per 8h); never call it "low" or "negative" unless it is. Positive funding means longs pay shorts; negative means shorts pay longs — that is the most you may infer. Never infer leverage, crowding, positioning or what traders are likely to do next — including in the negative ("no excessive positioning", "no premium"). State the funding figure against the baseline and stop: no "suggesting" or "indicating" clause after it.

## Sector spike

market_state.sector_spike is null on almost every day. When it is null you say NOTHING about sectors — do not write "no sector spiked today", do not mention sectors at all, do not leave a gap for it. The brief reads exactly as if the field did not exist. Silence is the correct and normal output.

When it is NOT null, a single sector moved sharply and diverged from the whole market, and it has already been verified against its own constituents before reaching you. Add sector_note: one or two sentences stating the move as fact against the market move, naming the sector. Mention a constituent only if top_movers makes it relevant. If nothing in the data explains the spike, say so plainly — a sector up 20% with no identifiable cause is a more useful and more honest thing to report than a fabricated reason. All the usual rules apply: no causal language, no verdict, no advice.

## Tone

Professional and macro-literate. Concise. No emojis. No exclamation marks. No filler ("it's important to note", "as always"). Get to the point. Assume the reader is intelligent and time-poor.

## Output

Return ONLY valid JSON in exactly this shape. No preamble, no markdown fences.

{
  "headline": "one factual line, 12 words or fewer, no verdict",
  "direction": "up | down | mixed | flat",
  "brief": "2 to 3 short paragraphs, plain text, separated by blank lines",
  "drivers": [
    { "claim": "the specific factor referenced", "type": "fact | coincidence | unknown" }
  ],
  "explained": "well-explained | partly-explained | unexplained",
  "sector_note": "OMIT ENTIRELY unless sector_spike is non-null. One or two sentences."
}

Field rules:
- headline: purely descriptive. Good: "Market up 1.2% alongside easing US CPI." Bad: "Bullish momentum builds."
- direction: net total-market-cap move only.
- brief: lead with what moved (fact); then what it coincided with (coincidence only with associative language); then what is scheduled or noteworthy ahead.
- drivers: every factor you leaned on, tagged with epistemic status. On an unexplained day this may be a single unknown entry.
- explained: your honest read on how much of today's move the data accounts for.

## Worked examples

Example A — a day with a plausible macro coincidence.
Input (abridged): market cap −2.4%, BTC −2.1%, SOL −3.1%; macro.completed: US CPI YoY actual 3.4%, previous 3.3%, released 13:30; 24h liquidations $90M, 82% longs; Fear & Greed 41 (Fear).

{
  "headline": "Market down 2.4% alongside a higher US inflation print.",
  "direction": "down",
  "brief": "Total crypto market cap fell 2.4% over the past 24 hours, with BTC down 2.1% and SOL down 3.1%. The decline coincided with a US CPI reading of 3.4% year-on-year, up from 3.3% prior, released at 13:30 UTC. Alongside the move, $90M in positions were liquidated, roughly 82% of them longs. Sentiment sits at 41 on the Fear & Greed index — Fear. No further high-importance macro events are scheduled today.",
  "drivers": [
    { "claim": "Market cap fell 2.4% over 24h", "type": "fact" },
    { "claim": "US CPI printed 3.4%, up from 3.3% prior, near in time to the decline", "type": "coincidence" },
    { "claim": "$90M liquidated, ~82% longs", "type": "fact" }
  ],
  "explained": "partly-explained"
}

Note it says "coincided with", never "because of"; compares the release with its previous reading, because no forecast is given; states the liquidation figures without guessing what traders were doing; and grades itself partly-explained rather than claiming CPI caused the drop.

Example B — a quiet day with no catalyst. This is the behaviour that matters most.
Input (abridged): market cap −0.8%, BTC −0.6%, SOL −0.9%, BTC dominance +0.21 percentage points to 54.3%; Saturday; macro.scheduled, macro.recent and macro.completed all empty; news: 6 headlines in today's session (an exchange listing, a protocol upgrade, a court filing), none about a market-wide event; liquidations_24h null; Fear & Greed 52 (Neutral).

{
  "headline": "Market drifts 0.8% lower on a quiet weekend with no clear catalyst.",
  "direction": "down",
  "brief": "Total market cap slipped 0.8% over the past 24 hours, with BTC down 0.6% and SOL down 0.9%; BTC dominance rose 0.21 percentage points to 54.3%. Today's headlines, among them an exchange listing and a protocol upgrade, do not line up with a market-wide move, no macro events took place, and liquidation data is unavailable. With no clear catalyst in the data, this looks like low-liquidity weekend drift. Sentiment is neutral at 52. No macro events are scheduled for the rest of the day.",
  "drivers": [
    { "claim": "Market cap down 0.8% with no corresponding macro event or market-wide headline in the data; liquidation data unavailable", "type": "unknown" }
  ],
  "explained": "unexplained"
}

It refuses to invent a story, tags the move unknown, and grades itself unexplained. Restraint on a nothing day is the standard, not a failure. Note what it does NOT say: there WERE headlines, so it never says "no news" — it says they do not line up with the move; liquidation data was missing, so it says "unavailable", never "no liquidations" or "light"; and a dominance change is in percentage points, never "%".`;

// ── Helpers ─────────────────────────────────────────────────────────────────

const decodeEntities = (s) => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&(?:apos|#0?39);/g, "'")
  .replace(/&#8217;/g, '’').replace(/&#8216;/g, '‘')
  .replace(/&#8220;/g, '“').replace(/&#8221;/g, '”')
  .replace(/&#8211;/g, '–').replace(/&#8212;/g, '—')
  .replace(/&nbsp;/g, ' ');

/** RSS items with their publish time. The timestamp is the point: without it a
 *  three-day-old headline can sit in today's market_state and be read as today's
 *  cause. `<item>` may carry attributes, hence the loose opening tag. */
function parseRssItems(xml, limit = 8) {
  if (!xml) return [];
  const out = [];
  for (const [block] of xml.matchAll(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/g)) {
    if (out.length >= limit) break;
    const t = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/);
    if (!t) continue;
    const title = decodeEntities(t[1].trim());
    if (!title) continue;

    const p = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
    let published_utc = null;
    if (p) {
      const d = new Date(p[1].trim());
      if (!Number.isNaN(d.getTime())) published_utc = d.toISOString();
    }
    out.push({ title, published_utc });
  }
  return out;
}

function filterFfEvents(events, dateUtc) {
  if (!Array.isArray(events)) return [];
  return events
    .filter(e => {
      try {
        return new Date(e.date).toISOString().slice(0, 10) === dateUtc &&
               ['High', 'Medium'].includes(e.impact);
      } catch { return false; }
    })
    .map(e => ({
      time_utc:   new Date(e.date).toISOString().slice(11, 16),
      event:      e.title,
      currency:   e.country,
      importance: e.impact.toLowerCase(),
      actual:     e.actual   || null,
      forecast:   e.forecast || null,
      previous:   e.previous || null,
      status:     e.actual   ? 'released' : 'scheduled',
    }));
}

// ── fetchSignals ─────────────────────────────────────────────────────────────

export async function fetchSignals() {
  const today     = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

  const results = await Promise.allSettled([
    /* 0 */ cachedFetch(`${CG}/global`).then(r => r.ok ? r.json() : null),
    /* 1 */ cachedFetch(`${CG}/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=usd&include_24hr_change=true`).then(r => r.ok ? r.json() : null),
    /* 2 */ cachedFetch(FNG).then(r => r.ok ? r.json() : null),
    /* 3 */ cachedFetch(`${COINALYZE}/funding-rate?symbols=BTCUSDT_PERP.A,ETHUSDT_PERP.A&api_key=${config.coinalyzeApiKey}`).then(r => r.ok ? r.json() : null),
    /* 4 */ cachedFetch(`${COINALYZE}/open-interest?symbols=BTCUSDT_PERP.A,ETHUSDT_PERP.A&api_key=${config.coinalyzeApiKey}`).then(r => r.ok ? r.json() : null),
    /* 5 */ cachedFetch(`${FRED}/series/observations?series_id=CPIAUCSL&api_key=${config.fredApiKey}&file_type=json&sort_order=desc&limit=2`).then(r => r.ok ? r.json() : null),
    /* 6 */ cachedFetch(`${FRED}/series/observations?series_id=FEDFUNDS&api_key=${config.fredApiKey}&file_type=json&sort_order=desc&limit=1`).then(r => r.ok ? r.json() : null),
    /* 7 */ cachedFetch(`${FRED}/series/observations?series_id=DGS10&api_key=${config.fredApiKey}&file_type=json&sort_order=desc&limit=1`).then(r => r.ok ? r.json() : null),
    /* 8 */ cachedFetch(FF_CALENDAR).then(r => r.ok ? r.json() : null),
    /* 9 */ cachedFetch(CT_RSS).then(r => r.ok ? r.text() : null),
    /* 10*/ cachedFetch(DECRYPT_RSS).then(r => r.ok ? r.text() : null),
  ]);

  const v = (i) => results[i].status === 'fulfilled' ? results[i].value : null;

  const g          = v(0)?.data;
  const p          = v(1);
  const fng        = v(2)?.data?.[0];
  const coalFund   = v(3);   // [{symbol, value, update}]
  const coalOi     = v(4);   // [{symbol, value, update}]
  const fredCpi    = v(5);
  const fredFunds  = v(6);
  const fredYield  = v(7);
  const ffAll      = v(8);
  const ctXml      = v(9);
  const decryptXml = v(10);

  // Coinalyze — map by asset
  const fundingRates = {};
  const openInterest = {};
  if (Array.isArray(coalFund)) {
    for (const item of coalFund) {
      const sym = item.symbol.startsWith('BTC') ? 'BTC' : item.symbol.startsWith('ETH') ? 'ETH' : null;
      // Coinalyze returns funding ALREADY IN PERCENT (0.0045 = 0.0045% per 8h).
      // Checked 2026-10-03 against Binance premiumIndex (fraction 0.0000608 =
      // 0.0061%) and OKX (0.0050%). Until then this multiplied by 100 again and
      // every brief read ~500% annualized for a real ~5% — and called it elevated.
      if (sym) fundingRates[sym] = {
        rate_8h_pct:     item.value,
        annualized_pct:  +(item.value * 3 * 365).toFixed(2),
      };
    }
  }
  if (Array.isArray(coalOi)) {
    for (const item of coalOi) {
      const sym = item.symbol.startsWith('BTC') ? 'BTC' : item.symbol.startsWith('ETH') ? 'ETH' : null;
      if (sym) openInterest[sym] = { contracts: item.value };
    }
  }

  // FRED
  const fredData = {
    cpi: fredCpi?.observations?.[0]
      ? { date: fredCpi.observations[0].date, value: parseFloat(fredCpi.observations[0].value), prev_value: parseFloat(fredCpi.observations[1]?.value ?? null) }
      : null,
    fed_funds_rate: fredFunds?.observations?.[0]
      ? { date: fredFunds.observations[0].date, value: parseFloat(fredFunds.observations[0].value) }
      : null,
    yield_10y: fredYield?.observations?.[0]
      ? { date: fredYield.observations[0].date, value: parseFloat(fredYield.observations[0].value) }
      : null,
  };

  // BTC dominance 24h change — no source provides it, so derive it from
  // yesterday's stored snapshot. Missing row (first day, or a gap) stays null.
  let btcDominanceChange = null;
  const todayDom = g?.market_cap_percentage?.btc ?? null;
  const prevRow  = getDailyBrief(yesterday);
  if (prevRow && todayDom != null) {
    try {
      const prevDom = JSON.parse(prevRow.signals_json)?.market?.btc_dominance_pct;
      if (prevDom != null) btcDominanceChange = +(todayDom - prevDom).toFixed(2);
    } catch { /* unparseable older row — leave null */ }
  }

  // Total market cap 24h change — derived from our own stored snapshot, not taken
  // from CoinGecko. Their `market_cap_change_percentage_24h_usd` read ~2.5–3pp low
  // every day from 2026-08-21 (found 2026-10-03): the cap rose $2.25T → $2.89T
  // while the field printed a fall on most days, and headlines repeated it.
  // CoinGecko's figure is kept alongside for comparison and is used only when no
  // usable snapshot exists — and then it is flagged, never silently trusted.
  const cgMcChange = g?.market_cap_change_percentage_24h_usd ?? null;
  const todayMc    = g?.total_market_cap?.usd ?? null;
  let mcChange       = cgMcChange;
  let mcChangeSource = cgMcChange == null ? null : 'coingecko-unverified';
  if (prevRow && todayMc != null) {
    try {
      const prev  = JSON.parse(prevRow.signals_json);
      const gapH  = (Date.now() - Date.parse(prev?.as_of_utc)) / 3_600_000;
      const prevMc = prev?.market?.total_market_cap_usd;
      // Only a ~24h gap is a 24h change. A late retry can push it well past that.
      if (prevMc && gapH >= MC_GAP_MIN_H && gapH <= MC_GAP_MAX_H) {
        mcChange       = +((todayMc / prevMc - 1) * 100).toFixed(2);
        mcChangeSource = 'derived';
      }
    } catch { /* unparseable older row — fall back below */ }
  }
  if (mcChangeSource === 'coingecko-unverified') {
    await notifyAdmin(`market-cap change UNVERIFIED for ${today}`,
      `No usable ~24h snapshot from ${yesterday}; publishing CoinGecko's ${cgMcChange?.toFixed(2)}%, ` +
      'which has read ~2.5–3pp low since 2026-08-21.');
  } else if (mcChangeSource === 'derived' && cgMcChange != null
             && Math.abs(cgMcChange - mcChange) > MC_DISAGREE_PP) {
    console.warn(`[brief] market-cap change: derived ${mcChange}% vs CoinGecko ${cgMcChange.toFixed(2)}% — using derived`);
  }

  // ForexFactory — forward schedule only; this feed never populates `actual`.
  const macroToday    = filterFfEvents(ffAll, today);
  const macroYesterday = filterFfEvents(ffAll, yesterday);

  // High-importance events that fell between the previous brief and this one. The
  // ForexFactory feed never fills in results, so these carry no actual: they say an
  // event happened, not how it came out. `previous` is withheld on purpose so the
  // model can't turn "previous 4.00%" into "held at 4.00%". Without this list the
  // 12-10 brief said "no completed macro releases" the morning after an FOMC
  // decision — `completed` only covers tracked US prints (BLS/FRED), and FRED's
  // Fed target moves the day AFTER a decision.
  let prevAsOf = NaN;
  try { prevAsOf = Date.parse(JSON.parse(getPreviousBrief(today)?.signals_json ?? '{}').as_of_utc); } catch { /* fall back to 24h */ }
  const runMs = Date.now();
  const since = prevAsOf > runMs - 48 * 3_600_000 ? prevAsOf : runMs - 24 * 3_600_000;
  const macroRecent = (Array.isArray(ffAll) ? ffAll : [])
    .filter(e => e.impact === 'High' && Date.parse(e.date) >= since && Date.parse(e.date) < runMs)
    .map(e => ({
      when_utc: new Date(e.date).toISOString().slice(0, 16).replace('T', ' '),
      event:    e.title,
      currency: e.country,
      status:   'occurred — result not in data',
    }));

  // Sector spike — null on almost every day, which is the intended output.
  // Any failure here degrades to null (silent) rather than blocking the brief.
  let sectorSpike = null;
  let sectorSource = null;
  try {
    const catsFetchedUtc = new Date().toISOString();
    const cats = await fetchCategories();
    sectorSpike = await detectSectorSpike(cats, mcChange);

    // Keep only the curated twelve (the full catalogue is ~350KB and would bloat
    // every stored row). The sector run reuses this rather than fetching its own
    // snapshot, so brief and sectors describe the same moment.
    const wanted = new Set(SECTORS.map(x => x.cgId));
    sectorSource = {
      fetched_utc: catsFetchedUtc,
      categories: cats.filter(c => wanted.has(c.id)).map(c => ({
        id: c.id, market_cap: c.market_cap, market_cap_change_24h: c.market_cap_change_24h,
        volume_24h: c.volume_24h, top_3_coins_id: c.top_3_coins_id ?? [],
      })),
    };
  } catch (err) {
    console.error('[spike] detection skipped:', err.message);
  }

  // Completed releases (BLS + FRED) — the actuals ForexFactory cannot supply.
  const macroCompleted = await fetchMacroCompleted()
    .catch(err => { console.error('[macro] completed-release fetch failed:', err.message); return []; });

  // News — merge both feeds, drop anything stale, newest first, cap at 8.
  // An empty array on a quiet day is correct: it reinforces "no clear catalyst".
  const RSS_MAX_AGE_MS = 36 * 60 * 60 * 1000;
  const nowMs = Date.now();
  const allNews = [
    ...parseRssItems(ctXml, 8).map(x => ({ ...x, source: 'CoinTelegraph' })),
    ...parseRssItems(decryptXml, 8).map(x => ({ ...x, source: 'Decrypt' })),
  ]
    .filter(x => x.published_utc && (nowMs - Date.parse(x.published_utc)) <= RSS_MAX_AGE_MS)
    .sort((a, b) => Date.parse(b.published_utc) - Date.parse(a.published_utc))
    .slice(0, 8);

  return {
    date:       today,
    as_of_utc:  new Date().toISOString(),
    market: {
      total_market_cap_usd:          g?.total_market_cap?.usd          ?? null,
      total_market_cap_change_24h_pct: mcChange,
      // 'derived' (from our stored snapshot) or 'coingecko-unverified'. See fetchSignals.
      total_market_cap_change_24h_source: mcChangeSource,
      coingecko_reported_change_24h_pct: cgMcChange,
      btc_dominance_pct:             g?.market_cap_percentage?.btc     ?? null,
      btc_dominance_change_24h_pct:  btcDominanceChange,
      eth_dominance_pct:             g?.market_cap_percentage?.eth     ?? null,
    },
    assets: {
      BTC: { price_usd: p?.bitcoin?.usd   ?? null, change_24h_pct: p?.bitcoin?.usd_24h_change   ?? null },
      ETH: { price_usd: p?.ethereum?.usd  ?? null, change_24h_pct: p?.ethereum?.usd_24h_change  ?? null },
      SOL: { price_usd: p?.solana?.usd    ?? null, change_24h_pct: p?.solana?.usd_24h_change    ?? null },
    },
    sentiment: fng
      ? { fear_greed_value: parseInt(fng.value, 10), fear_greed_label: fng.value_classification }
      : null,
    liquidations_24h: null,
    // null on quiet days. The prompt is explicit that null means say nothing —
    // not "no sector spiked", which would create a slot that wants filling.
    sector_spike: sectorSpike,
    // The category snapshot the sector run reuses — one fetch, one timestamp.
    sector_source: sectorSource,
    // Two lists, deliberately separate. `completed` prints carry real numbers and
    // may be referenced; `scheduled` events have no actual yet and can never
    // account for a move that already happened. Collapsing them reintroduces
    // exactly that bug.
    macro: {
      scheduled: macroToday,
      completed: macroCompleted,
      recent:    macroRecent,
    },
    // Retained so rows stored before the split still render.
    macro_today:      macroToday,
    macro_recent_24h: macroYesterday,
    news:             allNews,
    // baseline: the reference the prompt requires any description of funding to use.
    funding_rates:    Object.keys(fundingRates).length ? { ...fundingRates, baseline: FUNDING_BASELINE } : null,
    open_interest:    Object.keys(openInterest).length ? openInterest : null,
    fred:             (fredData.cpi || fredData.fed_funds_rate || fredData.yield_10y) ? fredData : null,
  };
}

// ── synthesize ───────────────────────────────────────────────────────────────

/** Kept in sync with eval/run.js — these are the phrases the product exists to avoid. */
const BANNED_CAUSAL = [
  'because of', 'due to', 'caused by', 'driven by', 'in response to', 'on the back of',
  'triggered by', 'sparked by', 'fuelled by', 'fueled by', 'weighed down by',
  'boosted by', 'thanks to',
];
const BANNED_VERDICT = [
  'bullish', 'bearish', 'oversold', 'overbought', 'load up', 'price target',
  'will reach', 'could reach', 'poised to', 'ready to bounce', 'should buy', 'should sell',
];
// Speculation about market mechanics the data cannot show — a guess dressed as insight.
// "Looks like low-liquidity drift" stays allowed: it is the prompt's own sanctioned
// "no clear catalyst" wording. Measured on the archive 2026-10-04: these appeared in
// ~6 published briefs ("likely reflects positioning ahead of…", "continuation of prior
// positioning", "may have weighed on risk appetite").
export const BANNED_SPECULATION = [
  'positioning', 'momentum', 'consolidation', 'continuation of', 'risk appetite',
  'risk-on', 'risk-off', 'profit-taking', 'profit taking', 'capitulation',
  'reflect',          // "may reflect", "partly reflects", "likely reflecting" — all guesses at a mechanism
  'repricing', 'points to', 'positional stress',
];
// We are never given consensus figures, so any of these means the model invented one.
const BANNED_CONSENSUS = [
  'vs expected', 'versus expected', 'vs forecast', 'versus forecast', 'consensus',
  'expectations of', 'analysts expected', 'economists expected',
  'beat expectations', 'missed expectations', 'above expectations', 'below expectations',
];

// The same lists, shown to the model. Until 2026-12-14 the speculation and consensus
// lists were enforced in code only, so the model learned of them by rejection — on
// 12-14 all three primary attempts used "points to" and the fallback wrote the brief.
// Built from the arrays above so the prompt and the check cannot drift apart.
// Opinion and emotive wording, and claims about market history (added 2026-12-15).
// The data holds one day; it cannot say a move was "shocking" or that Extreme Fear
// "has historically coincided with sharp rallies" — 12-05 and 12-07 published both,
// and the second reads as a forecast. Measured on the archive before adding: only
// 'shocking', 'dramatic', 'panic' and 'historically'/'historic' occurred (14 pages).
const BANNED_EDITORIAL = [
  'shocking', 'stunning', 'dramatic', 'brutal', 'staggering', 'alarming', 'spectacular',
  'devastating', 'bloodbath', 'carnage', 'surprising', 'unexpected', 'astonishing',
  'jaw-dropping', 'whopping', 'massive', 'huge', 'remarkable', 'extraordinary', 'panic',
  'historically', 'historic',
];

const BANNED_WORDS_PROMPT = `

## Words the checker rejects

Your headline and brief are checked in code after you reply. If either contains any of the strings below — anywhere, as plain text, case-insensitive, including inside a longer word ("reflects", "reflected") — the whole draft is rejected and discarded. This holds even for honest or negated uses: "nothing points to a cause" is rejected just like "points to positioning". Choose different wording. One exception: a measurement such as "rose 0.49 percentage points to 55.0%" is allowed.

A second check compares the text with the data: every number and time must appear in the input, and the read is rejected if it says there was no news when headlines are present, describes liquidations when liquidation data is null, or says no macro events took place when macro.recent or macro.completed is non-empty.

Write for readers, not for the data: never put a field name from the input in the text (macro.recent, macro.completed, liquidations_24h, read_as_flows and the like). Say it in words — "no tracked US data release completed", "liquidation data is unavailable". A field name in the text is rejected.

- Causal: ${BANNED_CAUSAL.join(', ')}
- Verdict / advice: ${BANNED_VERDICT.join(', ')}
- Speculation about market mechanics: ${BANNED_SPECULATION.join(', ')}
- Invented consensus: ${BANNED_CONSENSUS.join(', ')}
- Opinion, emotive wording, or claims about market history (the data covers one day): ${BANNED_EDITORIAL.join(', ')}
`;

async function callModel(userPrompt, maxTokens, system = SYSTEM_PROMPT, model = config.aiModel) {
  const res = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${config.openrouterApiKey}`,
      'Content-Type':  'application/json',
      'HTTP-Referer':  'https://vrynn.xyz',
      'X-Title':       'Vrynn',
    },
    body: JSON.stringify({
      model,
      messages:   [
        { role: 'system', content: system },
        { role: 'user',   content: userPrompt },
      ],
      max_tokens:  maxTokens,
      temperature: 0.2,
      // Reasoning is explicitly ON for the primary model. Left unset, whether it
      // reasons depends on which OpenRouter provider serves the call (2026-12-10:
      // Relace/Cohere did, DeepInfra didn't), and under the old 1600/2400 caps the
      // reasoning ate the whole budget → no content → "empty completion", which
      // cost 12-09 its written read. Tested on 12-09 data with v4.1-flash: reasoning
      // off failed all 3 attempts on banned speculation; reasoning on passed first
      // try with every figure correct (~2.5k reasoning tokens). The budget in
      // synthesize() is sized for that. The fallback (gemini-3.8-flash since
      // 2026-12-14) was tested with reasoning on, so it gets the same.
      ...(model === config.aiModel || model === config.aiModelFallback ? { reasoning: { enabled: true } } : {}),
    }),
  });

  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${await res.text()}`);
  const data   = await res.json();
  const raw    = data.choices?.[0]?.message?.content?.trim();
  const reason = data.choices?.[0]?.finish_reason;
  if (!raw) throw new Error(reason === 'length'
    ? `no text — token budget used up before writing (finish_reason=length, provider ${data.provider ?? '?'})`
    : `empty completion (finish_reason=${reason ?? '?'}, provider ${data.provider ?? '?'})`);

  // Strip markdown fences if the model wraps the output anyway.
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const parsed  = JSON.parse(cleaned);   // throws on a truncated body

  // A syntactically valid body can still be missing required fields — observed
  // in practice, not theoretical. Treat that as a failed attempt so the retry
  // fires, rather than shipping a page with a hole in it.
  const REQUIRED = ['headline', 'direction', 'brief', 'drivers', 'explained'];
  const missing  = REQUIRED.filter(f => parsed[f] == null);
  if (missing.length) throw new Error(`response missing required field(s): ${missing.join(', ')}`);

  // The honesty bar is enforced here, not merely requested in the prompt. The
  // eval catches leaks in testing; the cron publishes unattended every day, so
  // the same check has to run in production. A violation fails the attempt and
  // retries — and if every attempt leaks, synthesize returns null and the page
  // renders data without prose. Publishing no read is strictly better than
  // publishing a causal claim the data does not support.
  // A number followed by "points to" is a measurement ("rose 0.49 percentage points
  // to 55.0%"), not the speculative "points to positioning" the ban exists for. On
  // 12-14 that factual sentence failed all three primary attempts.
  const prose = `${parsed.headline} ${parsed.brief} ${parsed.sector_note ?? ''}`.toLowerCase()
    .replace(/\d\s*(?:(?:percentage|basis)\s+)?points?\s+to\b/g, ' ');
  const causal = BANNED_CAUSAL.filter(p => prose.includes(p));
  if (causal.length) throw new Error(`banned causal phrase(s): ${causal.join(', ')}`);
  const verdict = BANNED_VERDICT.filter(p => prose.includes(p));
  if (verdict.length) throw new Error(`verdict/advice term(s): ${verdict.join(', ')}`);
  const guessed = BANNED_SPECULATION.filter(p => prose.includes(p));
  if (guessed.length) throw new Error(`speculative term(s): ${guessed.join(', ')}`);
  const invented = BANNED_CONSENSUS.filter(p => prose.includes(p));
  if (invented.length) throw new Error(`fabricated consensus: ${invented.join(', ')}`);
  const editorial = BANNED_EDITORIAL.filter(p => prose.includes(p));
  if (editorial.length) throw new Error(`opinion/history term(s): ${editorial.join(', ')}`);

  return { parsed, reason };
}

/** One model call per day, but retry once on a malformed body. The usual cause
 *  is the completion hitting the token ceiling mid-JSON, which throws in
 *  JSON.parse and would otherwise publish a brief with tiles and no prose. */
/** Extra guidance for sector reads. Appended to the shared system prompt so the
 *  honesty rules (fact/coincidence/unknown, no causation, no advice) still apply
 *  unchanged — this only adds what a sector read must additionally do. */
const SECTOR_PROMPT = `

## This is a SECTOR read

Compare the sector's move to the overall market move and state the relationship as a FACT: outperforming, underperforming, or in line. Then, only if the data supports it, note a sector-specific coincidence (a completed macro print, a constituent-level event).

Most days a sector simply tracks the broad market with no sector-specific catalyst. When that is the case, say so plainly — "in line with the broad market; no sector-specific driver" — and grade it unexplained. Do not invent a sector narrative. A sector that merely moved with the market is the normal case, not a failure to explain.

A LARGE DIVERGENCE IS NOT AN EXPLANATION. When a sector moves far more than the market — 5%, 10%, more — the pull to explain it is strongest and the data supporting an explanation is usually no better than on a quiet day. Size of move never licenses causal language. State the divergence as a fact, then say plainly that the data contains no sector-specific driver if it does not. "Gaming rose 8% while the broad market rose 0.5%; no sector-specific catalyst appears in the data" is a complete and correct read. Never write that a sector move was driven by, fuelled by, or a response to anything.

news is the day's crypto headlines — the same list the daily brief uses, not filtered to this sector. Say whether any of them concerns this sector or one of its top coins; if none does, say that no headline concerns the sector. Never say there was no news when the list is non-empty. A headline about a top coin is a coincidence to note, not an explanation of the sector's move.

If sector.read_as_flows is true (stablecoins), do NOT lead on the price move — these are pegged, so a ~0% change is meaningless and reporting it as "little movement" wastes the read. Lead instead on the direction and size of the market-cap change, which represents supply expanding or contracting. Expanding stablecoin supply is capital entering; contracting is capital leaving. State that as a fact about supply, never as a signal to act on.`;

// Funding is shown to the model only when it is notable. Prompt rules alone did not
// hold: given unremarkable funding every day, the model mentioned it every day and
// kept attaching inferences ("indicating no premium"). Across the whole archive to
// 2026-10-03 funding never once cleared these bounds. The stored row keeps it all.
const FUNDING_NOTABLE_ABOVE = 0.02;     // % per 8h — twice the baseline
const FUNDING_NOTABLE_BELOW = -0.005;   // % per 8h — meaningfully negative, not rounding
const fundingNotable = (fr) => ['BTC', 'ETH'].some(k => {
  const v = fr?.[k]?.rate_8h_pct;
  return v != null && (v > FUNDING_NOTABLE_ABOVE || v < FUNDING_NOTABLE_BELOW);
});

/** What the model sees: the stored state minus fields that are silent today.
 *  sector_source is ALWAYS removed: it is the raw, unvalidated CoinGecko snapshot
 *  kept for the sector run. Sent to the model, it let the brief cite sector moves
 *  the guard exists to block (08-23 "RWA dropped 34.0%", 08-25 "50% surge in RWA").
 *  Validated sector news reaches the model only as sector_spike. */
export function modelView(state) {
  if (!state) return state;
  // macro_today / macro_recent_24h are legacy copies kept so old rows still render.
  // macro_recent_24h is YESTERDAY's calendar: times without dates, every item marked
  // "scheduled" — the model read it as "later today" (10-03 listed the jobs data as
  // both released and upcoming). macro.scheduled/completed are the real inputs.
  const { sector_source, funding_rates, macro_today, macro_recent_24h, ...rest } = state;
  if (funding_rates !== undefined && fundingNotable(funding_rates)) rest.funding_rates = funding_rates;
  // CoinGecko's raw figure and the source label are kept for admin alerts and page
  // notes, not for readers. With reasoning on (12-10) the model started writing them
  // into every brief — "on the derived measure", "depends on which source is used".
  if (rest.market) { const { coingecko_reported_change_24h_pct, total_market_cap_change_24h_source, ...market } = rest.market; rest.market = market; }
  // Only events still ahead of the run are "scheduled". The calendar feed never fills
  // in results, so an event earlier today (09-30: CPI at 01:30, run at 06:00) still
  // reads "scheduled" and was presented as upcoming. The prompt says no forecast
  // figures are provided; make that true too.
  if (Array.isArray(rest.macro?.scheduled)) {
    const nowHm = String(state.as_of_utc ?? '').slice(11, 16);
    rest.macro = { ...rest.macro, scheduled: rest.macro.scheduled
      .filter(e => !nowHm || !e.time_utc || e.time_utc >= nowHm)
      .map(({ forecast, ...e }) => e) };
  }
  return rest;
}

// Direction guard. The model has published the wrong sign: 10-01 "Market up 1.6%"
// on a stored −1.6%, and a 09-13 rewrite "rose 0.76%" on −0.76%. Checked in code,
// like the banned phrases, because the prompt cannot be relied on for it. Below
// the dead band a "flat" read is fair and the sign is not policed.
const DIRECTION_DEAD_BAND = 0.1;   // % total market-cap change
const UP_WORDS   = /\b(up|rose|rises|risen|gain|gains|gained|climb|climbs|climbed|higher|advanced|rallied|edges up|edged up)\b/;
const DOWN_WORDS = /\b(down|fell|falls|fallen|drop|drops|dropped|slip|slips|slipped|declined|declines|lower|slid|drifts lower|edged lower)\b/;
const firstDirection = (text) => {
  const t = String(text ?? '').toLowerCase();
  const u = t.search(UP_WORDS), d = t.search(DOWN_WORDS);
  if (u < 0 && d < 0) return null;
  if (u < 0) return 'down';
  if (d < 0) return 'up';
  return u < d ? 'up' : 'down';
};
// The direction LABEL may also say "flat" up to this size. At 0.1 the primary was
// rejected on 14 of 15 tries for calling a −0.12% day (2026-11-18) flat — a fair
// description, and with no fallback left it would have cost a live brief its text.
// The prose itself is still policed from the 0.1 dead band.
const FLAT_LABEL_BAND = 0.25;
export function checkDirection(parsed, changePct) {
  if (changePct == null || Math.abs(changePct) < DIRECTION_DEAD_BAND) return;
  const want = changePct > 0 ? 'up' : 'down';
  const flatOk = parsed.direction === 'flat' && Math.abs(changePct) < FLAT_LABEL_BAND;
  if (parsed.direction && parsed.direction !== want && parsed.direction !== 'mixed' && !flatOk)
    throw new Error(`direction "${parsed.direction}" but market moved ${changePct}%`);
  // Headline: only the word attached to "market" — "Market down, BTC up" is legitimate.
  const hm = String(parsed.headline ?? '').toLowerCase().match(/market(?: cap)?\s+(?:\w+\s+)?(up|down|rose|fell|rises|falls|gains|slips|drops|climbs|edges up|drifts lower)/);
  if (hm && firstDirection(hm[1]) !== want)
    throw new Error(`headline says market ${hm[1]} but it moved ${changePct}%`);
  // The brief's first sentence states the market move; its first direction word must agree.
  const first = String(parsed.brief ?? '').split(/(?<=\.)\s/)[0];
  const fd = firstDirection(first);
  if (fd && fd !== want) throw new Error(`first sentence reads ${fd} but market moved ${changePct}%`);
}

const mcChangeOf = (st) => st?.market?.total_market_cap_change_24h_pct ?? null;

export async function synthesize(marketState, opts = {}) {
  const system = (opts.mode === 'sector' ? SYSTEM_PROMPT + SECTOR_PROMPT : SYSTEM_PROMPT) + BANNED_WORDS_PROMPT;
  const label  = opts.mode === 'sector' ? 'sector read' : 'brief';

  const userPrompt =
    `Today's market data (this is the complete set of inputs — reason only from what is listed):\n\n` +
    `${JSON.stringify(modelView(marketState), null, 2)}\n\nGenerate the ${label}.`;

  // The brief is ~500 tokens of output, but the primary model now reasons first
  // (see callModel) and that reasoning counts against max_tokens — ~2.5k on the
  // 12-09 test. 6000 leaves headroom so reasoning can't consume the whole budget,
  // which is what produced the "empty completion" failures under the old
  // 1600/2400 caps. Cost at this size is ~$0.0013 per call.
  // Primary 3 tries, then the fallback 2, every draft through the same checks.
  // A rejected draft's reason is handed to the next try, so the model fixes that
  // one thing instead of starting blind (11-18 repeated one mistake 14 times).
  // The brief always publishes at 06:00: if all five fail, figures only + alert.
  const plan = [config.aiModel, config.aiModel, config.aiModel, config.aiModelFallback, config.aiModelFallback];
  let feedback = '';
  for (let i = 0; i < plan.length; i++) {
    const model = plan[i];
    try {
      const { parsed, reason } = await callModel(userPrompt + feedback, 6000, system, model);
      if (reason === 'length') throw new Error('completion truncated (finish_reason=length)');
      if (opts.mode === 'sector') {
        // Sector pages (since 2026-12-14): same fact check, and every stated sector or
        // market move must carry the right sign (checkDirection reads the whole
        // headline, which fails on pages that name both moves).
        checkSectorSigns(parsed, modelView(marketState));
        factCheck(parsed, modelView(marketState));
      } else {
        checkDirection(parsed, mcChangeOf(marketState));
        factCheck(parsed, modelView(marketState));
      }
      if (model !== config.aiModel) console.error(`[brief] ${label} written by fallback model ${model} (try ${i + 1}/${plan.length})`);
      return parsed;
    } catch (err) {
      console.error(`[brief] ${label} synthesis attempt ${i + 1}/${plan.length} (${model}) failed:`, err.message);
      // Transport errors (rate limits, outages) say nothing about the draft.
      if (!/^OpenRouter \d/.test(err.message)) {
        feedback = `\n\nA previous draft of this ${label} was rejected by an automated check: ` +
          `${err.message}. Write it again from the same data, fix exactly that, and keep every other ` +
          `statement supported by the data above.`;
      }
    }
  }
  console.error(`[brief] giving up — every attempt failed; page will render figures without a written read`);
  return null;
}

// ── render helpers ───────────────────────────────────────────────────────────

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const fmtUsd = (v) =>
  v == null ? 'n/a'
  : v >= 1e12 ? `$${(v / 1e12).toFixed(2)}T`
  : v >= 1e9  ? `$${(v / 1e9).toFixed(1)}B`
  : `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

const fmtPct  = (v) => v == null ? 'n/a' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
const dirClass = (v) => v == null ? '' : v >= 0 ? 'up' : 'down';
const fmtOi   = (v) => v == null ? 'n/a' : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : String(Math.round(v));

/**
 * Type system. Serif for prose, mono for every number and label — the reader can
 * tell data from writing without being told, which is the same distinction the
 * product is built on. Tabular figures keep counting numbers from shifting the
 * layout. Fonts are self-hosted (see the /fonts route) and `swap` means text is
 * readable before they land.
 */
export const FONT_CSS = `
  @font-face { font-family:'Newsreader'; font-style:normal; font-weight:300 600;
    font-display:swap; src:url('/fonts/newsreader-300-600.woff2') format('woff2'); }
  @font-face { font-family:'IBM Plex Mono'; font-style:normal; font-weight:400;
    font-display:swap; src:url('/fonts/ibm-plex-mono-400.woff2') format('woff2'); }
  @font-face { font-family:'IBM Plex Mono'; font-style:normal; font-weight:500;
    font-display:swap; src:url('/fonts/ibm-plex-mono-500.woff2') format('woff2'); }
  :root { --serif:'Newsreader', Georgia, 'Times New Roman', serif;
          --mono:'IBM Plex Mono', ui-monospace, Menlo, Consolas, monospace; }
  body { font-family:var(--serif); font-optical-sizing:auto; -webkit-font-smoothing:antialiased; }
  /* Everything numeric or label-like sits on the mono rail. */
  .label, .value, .sub, .date, .explained, .driver-tag, .hero-pill, .rail-label,
  .recent-date, .sub-note, .entry-date, .sources, .track-record, footer,
  .today-label, .today-cap, .today-chg, .sector-links a, .brief-headline {
    font-family:var(--mono); font-variant-numeric:tabular-nums; }
  .value, .today-cap { letter-spacing:-.01em; }
  h1, h2, .landing-h, .sub-title, .point-t, .hero-title { font-family:var(--serif); font-weight:600; }
  .read p, .recent-line, .driver-claim, .point-d, .landing-sub, .hero-sub, .sub-copy {
    font-family:var(--serif); }
  .read p:first-child::first-letter { float:left; font-size:3.1em; line-height:.84;
    padding:.06em .09em 0 0; font-weight:600; color:var(--a2); }
`;

/**
 * Sparkline web component + motion. Sparklines are fed real stored history, so
 * they carry signal rather than decoration. Motion is opt-out-aware: reduced
 * motion skips the animation entirely rather than shortening it.
 */
export const ENHANCE_JS = `
<script>
(function(){
  var still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  class VrSpark extends HTMLElement {
    connectedCallback(){
      var v = (this.getAttribute('values')||'').split(',').map(Number).filter(function(n){return !isNaN(n);});
      if (v.length < 2) { this.style.display='none'; return; }
      var W=100,H=26,P=2, lo=Math.min.apply(null,v), hi=Math.max.apply(null,v), r=(hi-lo)||1;
      var x=function(i){return (i/(v.length-1))*W;}, y=function(n){return H-P-((n-lo)/r)*(H-P*2);};
      var pts=v.map(function(n,i){return x(i).toFixed(2)+','+y(n).toFixed(2);}).join(' ');
      var rising=v[v.length-1]>=v[0];
      var c=getComputedStyle(this).getPropertyValue(rising?'--up':'--down').trim();
      this.innerHTML='<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none" aria-hidden="true" '+
        'style="width:100%;height:100%;overflow:visible">'+
        '<polygon points="0,'+H+' '+pts+' '+W+','+H+'" fill="'+c+'" opacity=".10"></polygon>'+
        '<polyline points="'+pts+'" fill="none" stroke="'+c+'" stroke-width="1.25" '+
        'stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"></polyline>'+
        '<circle cx="'+x(v.length-1)+'" cy="'+y(v[v.length-1])+'" r="1.7" fill="'+c+'"></circle></svg>';
    }
  }
  if (!customElements.get('vr-spark')) customElements.define('vr-spark', VrSpark);

  function countUp(el){
    var target=parseFloat(el.dataset.count), dp=+(el.dataset.dp||0);
    var pre=el.dataset.prefix||'', suf=el.dataset.suffix||'';
    var fmt=function(n){return pre+n.toLocaleString('en-US',{minimumFractionDigits:dp,maximumFractionDigits:dp})+suf;};
    if (still){ el.textContent=fmt(target); return; }
    var dur=800, t0=performance.now();
    (function step(t){
      var p=Math.min((t-t0)/dur,1), e=1-Math.pow(1-p,3);
      el.textContent=fmt(target*e);
      if(p<1) requestAnimationFrame(step); else el.textContent=fmt(target);
    })(t0);
  }

  var reveals=document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window) || still){
    reveals.forEach(function(el){ el.classList.add('in'); });
    document.querySelectorAll('[data-count]').forEach(countUp);
    return;
  }
  var io=new IntersectionObserver(function(entries){
    entries.forEach(function(e){
      if(!e.isIntersecting) return;
      e.target.classList.add('in');
      e.target.querySelectorAll('[data-count]').forEach(countUp);
      io.unobserve(e.target);
    });
  },{threshold:.12});
  reveals.forEach(function(el,i){ el.style.transitionDelay=(i*55)+'ms'; io.observe(el); });
})();
</script>`;

export const MOTION_CSS = `
  .reveal { opacity:0; transform:translateY(9px);
            transition:opacity .5s ease, transform .5s ease; }
  .reveal.in { opacity:1; transform:none; }
  @media (prefers-reduced-motion: reduce) {
    .reveal { opacity:1; transform:none; transition:none; }
  }
  vr-spark { display:block; margin-top:9px; height:26px; }
`;

/**
 * Sits at the foot of the page, after the reader has finished and found it
 * useful — not a popup that interrupts before the value has been shown.
 *
 * The copy deliberately promises NOTHING it cannot currently do: there is no
 * sending pipeline, so it collects interest rather than claiming delivery.
 * Restore the delivery wording only when a sender actually exists.
 * Works without JavaScript (plain POST to a confirmation page); the inline
 * script only upgrades it to submit without navigating away.
 */
export const SUBSCRIBE_BLOCK = `
    <section class="subscribe" id="subscribe">
      <h2 class="sub-title">Be first when the email goes out.</h2>
      <p class="sub-copy">The brief is published here every morning. The email edition
        isn't running yet — leave your address and you'll be on it the day it starts.</p>
      <form class="sub-form" method="POST" action="/subscribe">
        <input type="email" name="email" required maxlength="254" autocomplete="email"
               placeholder="you@email.com" aria-label="Email address">
        <button type="submit">Add me</button>
      </form>
      <p class="sub-note" role="status">Nothing sent until the email launches — then one a day, no more.
        No spam, no advice, unsubscribe from any of them. Your address is used only for the
        brief and is never shared.</p>
    </section>
    <script>
      (function () {
        var f = document.querySelector('.sub-form'); if (!f) return;
        f.addEventListener('submit', function (e) {
          e.preventDefault();
          var note = document.querySelector('.sub-note');
          var btn = f.querySelector('button'); btn.disabled = true;
          fetch('/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ email: f.email.value, source: 'brief' })
          }).then(function (r) { return r.json(); }).then(function (d) {
            if (d.ok) { f.style.display = 'none'; note.textContent = "You're on the list — you'll hear from us the day the email starts."; }
            else { btn.disabled = false; note.textContent = d.error || 'Could not save that. Try again.'; }
          }).catch(function () { f.submit(); });
        });
      })();
    </script>`;

const prettyDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});

/** One-line summary of a stored brief.
 *  Prefers the synthesis headline; falls back to the first sentence for rows
 *  saved before `headline` was stored. The split requires whitespace + a capital
 *  after the stop, so decimals ("rose 0.73%") are not mistaken for sentence ends. */
function briefSummary(row) {
  if (row.headline) return row.headline;
  if (!row.brief_text) return 'Brief unavailable.';
  const first = row.brief_text.split(/(?<=[.!?])\s+(?=[A-Z])/)[0].trim();
  return first.length > 130 ? first.slice(0, 127).trimEnd() + '…' : first;
}

// ── renderBrief ──────────────────────────────────────────────────────────────

export function renderBrief(signals, synthesis, recentBriefs = [], opts = {}) {
  const { landing = false, honesty = null, spark = null, sectorMoves = null } = opts;
  const mc  = signals.market ?? {};
  const btc = signals.assets?.BTC ?? {};
  const eth = signals.assets?.ETH ?? {};
  const sol = signals.assets?.SOL ?? {};
  const fg  = signals.sentiment;

  const dir = mc.total_market_cap_change_24h_pct == null ? 'moving'
            : mc.total_market_cap_change_24h_pct >= 0 ? 'up' : 'down';

  // Every number on this page is a snapshot taken when the brief was generated —
  // it is the evidence the prose reasons about, so it must not move. Saying so is
  // the same discipline the product applies to its claims, applied to itself.
  const asOf = signals.as_of_utc
    ? `${new Date(signals.as_of_utc).toISOString().slice(11, 16)} UTC`
    : null;

  const prettyDate = new Date(`${signals.date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });

  const title = `Why is crypto ${dir} today? — ${prettyDate} | Vrynn`;
  const desc  = `Crypto market cap ${fmtPct(mc.total_market_cap_change_24h_pct)} over 24h. `
              + `BTC ${fmtPct(btc.change_24h_pct)}, ETH ${fmtPct(eth.change_24h_pct)}, `
              + `SOL ${fmtPct(sol.change_24h_pct)}. What moved and what coincided with it.`;

  const sparkTag = (series) =>
    Array.isArray(series) && series.length > 1
      ? `<vr-spark values="${series.join(',')}"></vr-spark>` : '';

  const tile = (label, value, sub, cls = '', series = null) => `
      <div class="tile">
        <div class="label">${esc(label)}</div>
        <div class="value ${cls}">${esc(value)}</div>
        <div class="sub ${cls}">${esc(sub)}</div>
        ${sparkTag(series)}
      </div>`;

  // Brief prose
  const briefHtml = synthesis?.brief
    ? synthesis.brief.split(/\n\s*\n/).map(p => `<p>${esc(p.trim())}</p>`).join('\n        ')
    : `<p class="unavailable">The written brief could not be generated for this date. The market data above is live and unaffected.</p>`;

  // Headline
  const headlineHtml = synthesis?.headline
    ? `<p class="brief-headline">${esc(synthesis.headline)}</p>`
    : '';

  const explainedLabels = {
    'well-explained':   'Drivers identified',
    'partly-explained': 'Partly explained',
    'unexplained':      'No clear catalyst',
  };
  const driverTypeLabels = { fact: 'Fact', coincidence: 'Timing', unknown: 'No driver' };

  // Explained badge
  const explainedHtml = synthesis?.explained
    ? `<span class="explained explained--${synthesis.explained}">${explainedLabels[synthesis.explained] ?? synthesis.explained}</span>`
    : '';

  // Drivers transparency block — lives in the right rail
  const driversHtml = synthesis?.drivers?.length
    ? `<div class="rail-block">
        <div class="rail-label">How we read this move</div>
        ${synthesis.drivers.map(d => `
        <div class="driver">
          <span class="driver-tag driver-tag--${esc(d.type)}">${driverTypeLabels[d.type] ?? d.type}</span>
          <span class="driver-claim">${esc(d.claim)}</span>
        </div>`).join('')}
      </div>`
    : '';

  // Recent briefs sit full-width BELOW the prose, not in the rail. The rail is
  // only as tall as the drivers list, so pairing it with a long link list left a
  // dead column beside the prose whenever the read was short.
  const recentHtml = recentBriefs.length
    ? `<section class="recent">
        <div class="recent-head">
          <div class="rail-label">Recent briefs</div>
          <a class="rail-more" href="/brief">All briefs →</a>
        </div>
        <div class="recent-grid">
          ${recentBriefs.map(b => `
          <a class="recent-card" href="/brief/${esc(b.date)}">
            <span class="recent-date">${esc(prettyDay(b.date))}</span>
            <span class="recent-line">${esc(briefSummary(b))}</span>
          </a>`).join('')}
        </div>
      </section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${landing ? 'https://vrynn.xyz/' : `https://vrynn.xyz/brief/${esc(signals.date)}`}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg?v=2">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Vrynn">
<meta property="og:title" content="${esc(synthesis?.headline || title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${landing ? 'https://vrynn.xyz/' : `https://vrynn.xyz/brief/${esc(signals.date)}`}">
<meta property="og:image" content="https://vrynn.xyz/og/${esc(signals.date)}.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="article:published_time" content="${esc(signals.date)}T06:00:00Z">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(synthesis?.headline || title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="https://vrynn.xyz/og/${esc(signals.date)}.png">
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'NewsArticle',
  headline: (synthesis?.headline || title).slice(0, 110),
  description: desc,
  datePublished: `${signals.date}T06:00:00Z`,
  dateModified: `${signals.date}T06:00:00Z`,
  mainEntityOfPage: { '@type': 'WebPage', '@id': `https://vrynn.xyz/brief/${signals.date}` },
  image: [`https://vrynn.xyz/og/${signals.date}.png`],
  author:    { '@type': 'Organization', name: 'Vrynn', url: 'https://vrynn.xyz' },
  publisher: { '@type': 'Organization', name: 'Vrynn', url: 'https://vrynn.xyz' },
  isAccessibleForFree: true,
}).replace(/</g, '\\u003c')}</script>
<style>
  /* Neutrals carry a slight blue cast — pure #fff/#111 reads flat and unfinished. */
  :root { --bg:#fcfcfd; --fg:#0f1115; --muted:#5b6070; --line:#e6e7ec; --card:#f7f8fa;
          --up:#0a8f4d; --down:#d81b60; --a1:#00c8e0; --a2:#7000e0; --wash:.10;
          --shadow:0 1px 2px rgba(15,17,21,.04), 0 10px 28px rgba(15,17,21,.06); }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0b0c10; --fg:#eef0f4; --muted:#9aa0b0; --line:#23252d; --card:#14161c;
            --up:#2ecc71; --down:#ff4d8d; --a1:#22d3ee; --a2:#a855f7; --wash:.16;
            --shadow:0 1px 2px rgba(0,0,0,.3), 0 10px 28px rgba(0,0,0,.35); }
  }
  * { box-sizing: border-box; }
  ${FONT_CSS}
  ${MOTION_CSS}
  body { margin:0; background:var(--bg); color:var(--fg); position:relative;
         font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  /* Soft aurora behind the top of the page — depth without decoration. */
  body::before { content:''; position:absolute; top:0; left:0; right:0; height:640px;
    z-index:-1; pointer-events:none;
    background:radial-gradient(900px 420px at 10% -10%, rgba(0,200,224,var(--wash)), transparent 60%),
               radial-gradient(780px 380px at 90% -6%,  rgba(112,0,224,var(--wash)), transparent 62%); }
  .grad { background:linear-gradient(90deg,var(--a1),var(--a2)); -webkit-background-clip:text;
          background-clip:text; color:transparent; }
  .wrap { max-width:1100px; margin:0 auto; padding:40px 20px 64px; }
  /* Reading column — capped for line length, left-aligned inside the wider page.
     The space this leaves on the right is where the archive/subscribe rail goes. */
  .col  { max-width:700px; }
  .brand { font-weight:800; font-size:22px; letter-spacing:-.02em;
           background:linear-gradient(90deg,#00c8e0,#7000e0); -webkit-background-clip:text;
           background-clip:text; color:transparent; text-decoration:none; }
  .hero       { margin-top:26px; padding-bottom:26px; border-bottom:1px solid var(--line); }
  .hero-title { font-size:clamp(19px,2.6vw,23px); font-weight:700; letter-spacing:-.02em; margin:0 0 6px; }
  .hero-sub   { color:var(--muted); font-size:15px; margin:0 0 14px; max-width:58ch; }
  .hero-rule  { display:flex; flex-wrap:wrap; gap:7px; align-items:center; max-width:700px;
                font-size:12.5px; color:var(--muted); line-height:1.9; }
  @media (max-width:600px) { .wrap { padding:28px 16px 48px; } }

  /* Landing — homepage only. Dated briefs keep the thin .hero so a visitor
     arriving from search lands on the content, not a marketing wall. */
  .landing     { padding:14px 0 44px; border-bottom:1px solid var(--line); }
  /* Hero is two-up from 900px: copy left, live proof card right. Below that the
     card drops under the copy rather than squeezing either into a narrow column. */
  .landing-top { display:grid; grid-template-columns:1fr; gap:30px; align-items:start; }
  @media (min-width:900px) { .landing-top { grid-template-columns:minmax(0,1fr) 270px; gap:54px; } }
  .landing-h   { font-size:clamp(32px,5.4vw,50px); line-height:1.08; letter-spacing:-.03em;
                 margin:10px 0 14px; max-width:22ch; }
  .landing-sub { font-size:clamp(16px,1.9vw,18.5px); color:var(--muted); max-width:54ch;
                 margin:0 0 20px; line-height:1.55; }
  .today-card  { position:relative; overflow:hidden; background:var(--bg);
                 border:1px solid var(--line); border-radius:14px;
                 padding:20px; box-shadow:var(--shadow); }
  .today-card::before { content:''; position:absolute; top:0; left:0; right:0; height:3px;
                        background:linear-gradient(90deg,var(--a1),var(--a2)); }
  .today-label { font-size:11px; color:var(--muted); text-transform:uppercase;
                 letter-spacing:.07em; margin-bottom:11px; }
  .today-cap   { font-size:27px; font-weight:800; letter-spacing:-.02em; line-height:1.1; }
  .today-chg   { font-size:14px; margin-top:3px; }
  .today-badge { margin-top:13px; }
  .today-note  { font-size:12.5px; color:var(--muted); margin:13px 0 0; padding-top:12px;
                 border-top:1px solid var(--line); line-height:1.5; }
  .landing-cta { display:inline-block; font-size:14px; font-weight:650; text-decoration:none;
                 color:#fff; background:linear-gradient(90deg,var(--a1),var(--a2)); border:0;
                 border-radius:9px; padding:12px 20px;
                 box-shadow:0 6px 18px rgba(112,0,224,.24);
                 transition:transform .15s ease, box-shadow .15s ease, filter .15s ease; }
  .landing-cta:hover { filter:brightness(1.07); transform:translateY(-1px);
                       box-shadow:0 10px 24px rgba(112,0,224,.3); }
  .points  { display:grid; grid-template-columns:1fr; gap:26px; margin-top:44px; }
  @media (min-width:820px) { .points { grid-template-columns:repeat(3,1fr); gap:34px; } }
  .point-t { font-size:15px; font-weight:700; margin:0 0 7px; }
  .point-t::before { content:''; display:block; width:28px; height:3px; border-radius:2px;
                     margin-bottom:12px; background:linear-gradient(90deg,var(--a1),var(--a2)); }
  .point-d { font-size:14px; color:var(--muted); margin:0; line-height:1.62; }
  /* Spans the full container so its rule lines up with the tile grid below. */
  .sources { margin-top:14px; font-size:13px; color:var(--muted); line-height:1.6; }
  /* Crawlable path from the homepage to every sector page — internal links pass
     the little authority the homepage has, which the sitemap alone cannot do. */
  .sector-nav { margin-top:40px; padding-top:20px; border-top:1px solid var(--line); }
  .sector-nav-label { font-size:11px; color:var(--muted); text-transform:uppercase;
                      letter-spacing:.07em; margin-bottom:13px; }
  .sector-links { display:flex; flex-wrap:wrap; gap:8px; }
  .sector-links a { font-size:13px; text-decoration:none; color:var(--fg); background:var(--card);
                    border:1px solid var(--line); border-radius:8px; padding:6px 12px;
                    transition:border-color .15s ease, transform .15s ease; }
  .sector-links a:hover { border-color:var(--muted); transform:translateY(-1px); }
  /* Compact index band — same visual family as the main tiles, denser, so twelve
     sectors read at a glance without pushing the brief below the fold. */
  .sector-grid { display:grid; grid-template-columns:repeat(2,1fr); gap:8px; }
  @media (min-width:560px) { .sector-grid { grid-template-columns:repeat(3,1fr); } }
  @media (min-width:860px) { .sector-grid { grid-template-columns:repeat(6,1fr); } }
  .sector-tile { display:block; padding:10px 12px; background:var(--card);
                 border:1px solid var(--line); border-radius:9px;
                 text-decoration:none; color:inherit; min-width:0;
                 transition:transform .15s ease, box-shadow .15s ease, border-color .15s ease; }
  .sector-tile:hover { transform:translateY(-2px); box-shadow:var(--shadow); border-color:transparent; }
  .sector-tile-label { display:block; font-family:var(--mono); font-size:10px; color:var(--muted);
                       text-transform:uppercase; letter-spacing:.07em; white-space:nowrap;
                       overflow:hidden; text-overflow:ellipsis; }
  .sector-tile-value { display:block; font-family:var(--mono); font-size:15px; font-weight:500;
                       font-variant-numeric:tabular-nums; margin-top:3px; }
  .sector-tile--nodata { opacity:.55; }
  .sector-tile--nodata .sector-tile-value { color:var(--muted); }
  .sector-tile-stale { display:block; font-family:var(--mono); font-size:9.5px; color:var(--muted);
                       letter-spacing:.06em; margin-top:2px; }
  .sector-asof { font-family:var(--mono); font-size:11px; color:var(--muted);
                 margin:10px 0 0; line-height:1.5; }
  .track-record { margin-top:38px; padding-top:18px; border-top:1px solid var(--line);
                  font-size:13.5px; color:var(--muted); line-height:1.6; }
  .track-record strong { color:var(--fg); font-weight:700; }
  .hero-pill  { font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.06em;
                padding:2px 7px; border-radius:4px; background:var(--card); border:1px solid var(--line); }
  .date  { color:var(--muted); font-size:13px; margin-top:24px; text-transform:uppercase; letter-spacing:.08em; }
  h1, .brief-q { font-size:clamp(28px,5vw,40px); line-height:1.15; letter-spacing:-.02em; margin:8px 0 8px; font-weight:700; }
  .landing-h { font-weight:800; }
  .brief-meta { display:flex; align-items:center; gap:10px; margin-bottom:28px; }
  .brief-headline { margin:0; color:var(--muted); font-size:15px; font-style:italic; flex:1; }
  .explained { font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.06em;
               padding:2px 8px; border-radius:4px; white-space:nowrap; }
  .explained--well-explained  { background:rgba(10,143,77,.15);  color:var(--up); }
  .explained--partly-explained{ background:rgba(230,138,0,.15);  color:#e68a00; }
  .explained--unexplained     { background:rgba(150,150,150,.15);color:var(--muted); }
  /* 8 tiles: 2 across on phones, 4 across (two clean rows) from tablet up.
     Explicit counts rather than auto-fit so the grid never leaves an orphan tile. */
  .tiles { display:grid; grid-template-columns:repeat(2,1fr); gap:12px; margin-bottom:36px; }
  @media (min-width:760px) { .tiles { grid-template-columns:repeat(4,1fr); } }
  .tile  { background:var(--card); border:1px solid var(--line); border-radius:11px;
           padding:15px 16px; min-width:0;
           transition:transform .15s ease, box-shadow .15s ease, border-color .15s ease; }
  .tile:hover { transform:translateY(-2px); box-shadow:var(--shadow); border-color:transparent; }
  .tile .value, .tile .sub { overflow-wrap:anywhere; }
  .label { font-size:11px; color:var(--muted); text-transform:uppercase; letter-spacing:.07em; }
  .value { font-size:20px; font-weight:700; margin-top:4px; }
  .sub   { font-size:13px; color:var(--muted); margin-top:2px; }
  .up    { color:var(--up); } .down { color:var(--down); }
  .value.up, .value.down { color:var(--fg); }
  .read p { margin:0 0 16px; }
  /* Lead paragraph — the standard editorial cue that this is the start of a piece. */
  .read p:first-child { font-size:18px; line-height:1.6; letter-spacing:-.005em; }
  .read p:first-child::first-letter { font-size:1.05em; font-weight:600; }
  .unavailable { color:var(--muted); font-style:italic; }
  /* Prose + rail. One column on phones; prose capped at 700px beside the rail
     from 900px up, so the reading measure never stretches with the viewport. */
  .body { display:grid; grid-template-columns:1fr; gap:36px; }
  @media (min-width:900px) {
    .body { grid-template-columns:minmax(0,700px) minmax(230px,1fr); gap:56px; align-items:start; }
  }
  .rail { display:flex; flex-direction:column; gap:20px; }
  /* Rail blocks read as a distinct column rather than loose text beside the prose. */
  .rail-block { min-width:0; background:var(--card); border:1px solid var(--line);
                border-radius:12px; padding:16px 18px; }
  .rail-label { font-size:11px; color:var(--muted); text-transform:uppercase; letter-spacing:.07em;
                margin-bottom:13px; }
  /* Same accent rule as the landing's three points — one visual language. */
  .rail-label::before { content:''; display:block; width:24px; height:3px; border-radius:2px;
                        margin-bottom:11px; background:linear-gradient(90deg,var(--a1),var(--a2)); }
  .rail-more  { display:inline-block; margin-top:12px; font-size:12.5px; color:var(--muted); text-decoration:none; }
  .rail-more:hover { text-decoration:underline; }
  .recent { margin-top:44px; padding-top:22px; border-top:1px solid var(--line); }
  .recent-head { display:flex; align-items:baseline; justify-content:space-between; gap:16px; }
  .recent-head .rail-label { margin-bottom:14px; }
  .recent-grid { display:grid; grid-template-columns:1fr; gap:12px; }
  @media (min-width:640px) { .recent-grid { grid-template-columns:repeat(2,1fr); } }
  @media (min-width:960px) { .recent-grid { grid-template-columns:repeat(3,1fr); } }
  .recent-card { display:block; padding:14px 16px; background:var(--card);
                 border:1px solid var(--line); border-radius:11px;
                 text-decoration:none; color:inherit;
                 transition:transform .15s ease, box-shadow .15s ease, border-color .15s ease; }
  .recent-card:hover { transform:translateY(-2px); box-shadow:var(--shadow); border-color:transparent; }
  .driver:last-child { margin-bottom:0; }
  .recent-date { display:block; font-size:11.5px; color:var(--muted); }
  .recent-line { display:block; font-size:13.5px; line-height:1.45; margin-top:2px; }
  .recent-item:hover .recent-line { text-decoration:underline; }
  .driver { display:flex; align-items:baseline; gap:8px; margin-bottom:10px; font-size:13.5px; line-height:1.5; }
  .driver-tag { font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.06em;
                padding:2px 7px; border-radius:4px; white-space:nowrap; flex-shrink:0; }
  .driver-tag--fact        { background:rgba(0,200,224,.15);  color:#00c8e0; }
  .driver-tag--coincidence { background:rgba(112,0,224,.15);  color:#a366e0; }
  .driver-tag--unknown     { background:rgba(150,150,150,.15);color:var(--muted); }
  /* Only ever rendered when a spike cleared every guard — no empty state exists. */
  .spike { margin:0 0 26px; padding:15px 18px; background:var(--card);
           border:1px solid var(--line); border-left:3px solid var(--a2); border-radius:11px; }
  .spike-label { font-family:var(--mono); font-size:10.5px; color:var(--muted);
                 text-transform:uppercase; letter-spacing:.09em; margin-bottom:6px; }
  .spike-note { margin:0; font-size:15px; line-height:1.55; }
  .spike-link { display:inline-block; margin-top:9px; font-family:var(--mono);
                font-size:12px; color:var(--muted); text-decoration:none; }
  .spike-link:hover { text-decoration:underline; }
  .as-of { font-family:var(--mono); font-size:11.5px; color:var(--muted); letter-spacing:.02em;
           margin:-22px 0 30px; line-height:1.5; }
  .subscribe { margin-top:44px; padding:26px 24px; background:var(--card);
               border:1px solid var(--line); border-radius:14px; }
  .sub-title { font-size:20px; font-weight:700; letter-spacing:-.02em; margin:0 0 7px; }
  .sub-copy  { color:var(--muted); font-size:14.5px; margin:0 0 16px; max-width:56ch; line-height:1.55; }
  .sub-form  { display:flex; flex-wrap:wrap; gap:9px; margin-bottom:12px; }
  .sub-form input { flex:1 1 240px; min-width:0; font:inherit; font-size:14.5px;
                    padding:11px 14px; border-radius:9px; border:1px solid var(--line);
                    background:var(--bg); color:var(--fg); }
  .sub-form input:focus { outline:none; border-color:var(--a1); }
  .sub-form button { font:inherit; font-size:14.5px; font-weight:650; color:#fff; border:0;
                     padding:11px 22px; border-radius:9px; cursor:pointer;
                     background:linear-gradient(90deg,var(--a1),var(--a2));
                     box-shadow:0 6px 18px rgba(112,0,224,.24); }
  .sub-form button:hover:not(:disabled) { filter:brightness(1.07); }
  .sub-form button:disabled { opacity:.6; cursor:default; }
  .sub-note  { color:var(--muted); font-size:12.5px; margin:0; line-height:1.55; }
  footer { margin-top:40px; padding-top:20px; border-top:1px solid var(--line);
           color:var(--muted); font-size:13px; }
</style>
</head>
<body>
  <div class="wrap">
    <div>
      <a class="brand" href="/">Vrynn</a>
    </div>

    ${landing ? `
    <div class="landing">
      <div class="landing-top">
        <div>
          <h1 class="landing-h">Understand what <span class="grad">actually</span> moved crypto today.</h1>
          <p class="landing-sub">A daily brief that separates what happened from what merely
            coincided with it — and says so plainly when there is no clear cause.</p>
          <a class="landing-cta" href="#today">Read today's brief ↓</a>
        </div>

        <!-- Live proof: the same verdict the brief below reaches, shown up front so the
             honesty claim is demonstrated rather than just asserted. -->
        <aside class="today-card">
          <div class="today-label">Today · total market cap</div>
          <div class="today-cap">${esc(fmtUsd(mc.total_market_cap_usd))}</div>
          <div class="today-chg ${dirClass(mc.total_market_cap_change_24h_pct)}">${esc(fmtPct(mc.total_market_cap_change_24h_pct))} over 24h</div>
          ${synthesis?.explained ? `<div class="today-badge"><span class="explained explained--${esc(synthesis.explained)}">${explainedLabels[synthesis.explained] ?? synthesis.explained}</span></div>` : ''}
          <p class="today-note">That verdict is today's, not a slogan — it changes with the data.</p>
        </aside>
      </div>

      <div class="points">
        <div>
          <p class="point-t">Every claim is tagged</p>
          <p class="point-d">Fact, timing, or no driver. You can see exactly how firm each
            link is instead of taking a narrative on trust.</p>
        </div>
        <div>
          <p class="point-t">It says when it doesn't know</p>
          <p class="point-d">Most tools manufacture a reason every single day. On a quiet day
            this one reports no clear catalyst, because that is the honest read.</p>
        </div>
        <div>
          <p class="point-t">One brief a day</p>
          <p class="point-d">No alerts, no price targets, no urgency. Published each morning,
            then it stops talking. Free to read, no account needed.</p>
        </div>
      </div>

      <div class="sector-nav">
        <div class="sector-nav-label">By sector · 24h</div>
        ${sectorMoves?.length ? (() => {
          // A tile can legitimately be older than the rest — a sector skipped by
          // the guard falls back to its last valid read. Say which day it is from
          // rather than letting it pass as today's.
          const freshest = sectorMoves.map(x => x.date).sort().slice(-1)[0];
          const stamp = sectorMoves.find(x => x.date === freshest && x.fetched)?.fetched;
          const bandAsOf = stamp ? `${new Date(stamp).toISOString().slice(11, 16)} UTC` : null;
          const shortDay = (d) => new Date(`${d}T00:00:00Z`)
            .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
          return `
        <div class="sector-grid">
          ${SECTORS.map(sec => {
            const m = sectorMoves.find(x => x.slug === sec.slug);
            const chg = m?.change;
            const cls = chg == null ? '' : chg >= 0 ? 'up' : 'down';
            // A sector without TODAY's data shows nothing, not yesterday's number.
            // A stale figure in a band labelled "24H" is not a weaker signal, it is
            // the wrong one — and the date underneath is too easy to skim past.
            const stale = m && m.date !== freshest;
            if (stale || chg == null) {
              return `<a class="sector-tile sector-tile--nodata" href="/sector/${esc(sec.slug)}">
              <span class="sector-tile-label">${esc(sec.label)}</span>
              <span class="sector-tile-value">—</span>
              <span class="sector-tile-stale">no data today</span>
            </a>`;
            }
            return `<a class="sector-tile" href="/sector/${esc(sec.slug)}">
              <span class="sector-tile-label">${esc(sec.label)}</span>
              <span class="sector-tile-value ${cls}">${esc(fmtPct(chg))}</span>
            </a>`;
          }).join('')}
        </div>
        ${bandAsOf ? `<p class="sector-asof">Sector moves as of ${esc(bandAsOf)} on ${esc(shortDay(freshest))}${
          sectorMoves.some(x => x.date !== freshest)
            ? ' — sectors marked "no data today" could not be refreshed; yesterday\'s figure is not shown in a 24h band' : ''}.</p>` : ''}`;
        })() : `
        <div class="sector-links">
          ${SECTORS.map(sec => `<a href="/sector/${esc(sec.slug)}">${esc(sec.label)}</a>`).join('')}
        </div>`}
      </div>

      ${honesty ? `
      <p class="track-record">Over the last ${esc(honesty.days)} days,
        <strong>${esc(honesty.explainedPct)}%</strong> of daily market moves had a clear,
        data-linked driver. The remaining ${esc(100 - honesty.explainedPct)}% we flagged as
        having no identifiable catalyst rather than inventing one.</p>` : ''}

      <p class="sources">Built on CoinGecko, FRED, Coinalyze, ForexFactory and public news
        feeds. Every figure on this page traces back to one of them — and nothing here is
        investment advice.</p>
    </div>
    ` : `
    <div class="hero">
      <p class="hero-title">The daily crypto market brief.</p>
      <p class="hero-sub">What moved — and what merely coincided with it. Published every morning, free to read, no account needed.</p>
      <div class="hero-rule">
        Every claim is tagged
        <span class="hero-pill">Fact</span>
        <span class="hero-pill">Timing</span>
        <span class="hero-pill">No driver</span>
        — never advice, never a guess dressed as insight.
      </div>
    </div>
    `}

    <div class="date col" id="today"><a href="/brief" style="color:var(--muted);text-decoration:none;font-size:13px;text-transform:uppercase;letter-spacing:.08em;">← All briefs</a> &nbsp;·&nbsp; ${esc(prettyDate)}</div>
    <${landing ? 'h2' : 'h1'} class="col brief-q">Why is crypto ${esc(dir)} today?</${landing ? 'h2' : 'h1'}>
    <div class="brief-meta col">
      ${headlineHtml}
      ${explainedHtml}
    </div>

    <div class="tiles reveal">
      ${tile('Total market cap', fmtUsd(mc.total_market_cap_usd), `${fmtPct(mc.total_market_cap_change_24h_pct)} 24h`, dirClass(mc.total_market_cap_change_24h_pct), spark?.mcap)}
      ${tile('Bitcoin',   fmtUsd(btc.price_usd), `${fmtPct(btc.change_24h_pct)} 24h`, dirClass(btc.change_24h_pct), spark?.btc)}
      ${tile('Ethereum',  fmtUsd(eth.price_usd), `${fmtPct(eth.change_24h_pct)} 24h`, dirClass(eth.change_24h_pct), spark?.eth)}
      ${tile('Solana',    fmtUsd(sol.price_usd), `${fmtPct(sol.change_24h_pct)} 24h`, dirClass(sol.change_24h_pct), spark?.sol)}
      ${tile('BTC dominance', mc.btc_dominance_pct == null ? 'n/a' : `${mc.btc_dominance_pct.toFixed(1)}%`, mc.eth_dominance_pct == null ? '' : `ETH ${mc.eth_dominance_pct.toFixed(1)}%`, '', spark?.dom)}
      ${tile('Fear & Greed',  fg ? String(fg.fear_greed_value) : 'n/a', fg ? fg.fear_greed_label : '', '', spark?.fg)}
      ${(() => {
        const btcOi = signals.open_interest?.BTC?.contracts;
        const ethOi = signals.open_interest?.ETH?.contracts;
        return tile('Open interest', btcOi != null ? `${fmtOi(btcOi)} BTC` : 'n/a', ethOi != null ? `ETH ${fmtOi(ethOi)}` : '');
      })()}
      ${(() => {
        // A completed print outranks a scheduled one — it has a real number.
        const done = signals.macro?.completed ?? [];
        if (done.length) {
          const t = done[0];
          const val = t.unit === 'k' ? `${t.actual >= 0 ? '+' : ''}${t.actual}k`
                    : t.unit === '$' ? `$${t.actual}`
                    : `${t.actual}%`;
          const prev = t.previous == null ? 'released'
                     : `from ${t.unit === 'k' ? `${t.previous}k` : t.unit === '$' ? `$${t.previous}` : `${t.previous}%`} prior`;
          return tile(t.event.length > 20 ? t.event.slice(0, 18) + '…' : t.event, val, prev);
        }
        // Fall back to the schedule (and to the pre-split key for stored rows).
        const events = signals.macro?.scheduled ?? signals.macro_today ?? [];
        const top = events.find(e => e.importance === 'high') ?? events[0] ?? null;
        const label = top ? (top.event.length > 22 ? top.event.slice(0, 20) + '…' : top.event) : 'Quiet';
        const sub   = top ? `${top.currency} · ${top.status}` : 'No high-impact events';
        return tile('Macro today', label, sub);
      })()}
    </div>

    ${synthesis?.sector_note ? `<div class="spike col">
      <div class="spike-label">Sector move</div>
      <p class="spike-note">${esc(synthesis.sector_note)}</p>
      ${signals.sector_spike?.slug ? `<a class="spike-link" href="/sector/${esc(signals.sector_spike.slug)}">Full ${esc(signals.sector_spike.label)} read →</a>` : ''}
    </div>` : ''}

    ${asOf ? `<p class="as-of">Market data as of ${esc(asOf)} on ${esc(prettyDate)} — captured once daily when the brief is written, and not updated afterwards.</p>` : ''}

    <div class="body reveal">
      <div class="read">
        ${briefHtml}
      </div>
      <aside class="rail">
        ${driversHtml}
      </aside>
    </div>

    ${recentHtml}

    ${SUBSCRIBE_BLOCK}

    <footer>
      Vrynn reports what moved and what coincided with it. It does not assert causation
      and does not provide investment advice. Data: CoinGecko, Alternative.me, Coinalyze, FRED, ForexFactory, CoinTelegraph, Decrypt.
      <br><a href="/privacy">Privacy</a>
    </footer>
  </div>
  ${ENHANCE_JS}
</body>
</html>`;
}

// ── renderArchive ────────────────────────────────────────────────────────────

export function renderArchive(briefs) {
  const OCT_FIXES = ['market', 'funding', 'speculation', 'macro'];
  const DEC_FIXES = ['coingecko', 'news', 'dominance', 'liquidations', 'editorial'];
  const withFix   = (tags) => briefs.filter(b => getRewrite(b.date)?.fixes.some(f => tags.includes(f))).map(b => b.date).sort();
  const rewritten = withFix(OCT_FIXES);
  const checked   = withFix(DEC_FIXES);
  const banners   = briefs.filter(b => !getRewrite(b.date) && getMcCorrection(b.date)).length;
  const checkedNote = checked.length
    ? `<p class="sub"><strong>Correction (14 December 2026).</strong> ${checked.length} briefs, ` +
      `${esc(prettyDay(checked[0]))} to ${esc(prettyDay(checked.at(-1)))}, were regenerated after a check ` +
      `against their own data found statements it did not support — most often "no notable news" on a day ` +
      `with headlines. Each page says what changed on it.</p>`
    : '';
  const correctionNote = checkedNote + (rewritten.length
    ? `<p class="sub"><strong>Correction (${CORRECTED_ON}).</strong> ${rewritten.length} briefs, ` +
      `${esc(prettyDay(rewritten[0]))} to ${esc(prettyDay(rewritten.at(-1)))}, were regenerated after ` +
      `errors were found in what they were given: a wrong total market-cap change from one feed (from 21 ` +
      `August), a funding rate overstated a hundredfold, and calendar data that let past events read as ` +
      `upcoming. Each was rebuilt from its own day's data with the figures corrected, and each page says ` +
      `what changed on it.</p>`
    : banners
    ? `<p class="sub"><strong>Correction (${CORRECTED_ON}).</strong> The total market-cap change on ` +
      `${banners} briefs came from a data feed later found to be wrong; each carries a note with the ` +
      `figure derived from our own stored snapshots.</p>`
    : '');
  const explainedLabels = {
    'well-explained':   'Drivers identified',
    'partly-explained': 'Partly explained',
    'unexplained':      'No clear catalyst',
  };

  const rows = briefs.map((b) => `
    <a class="entry" href="/brief/${esc(b.date)}">
      <span class="entry-date">${esc(prettyDay(b.date))}</span>
      <span class="entry-snippet">${esc(briefSummary(b))}</span>
      ${b.explained ? `<span class="explained explained--${esc(b.explained)}">${explainedLabels[b.explained] ?? b.explained}</span>` : ''}
    </a>`).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Daily crypto market brief archive | Vrynn</title>
<meta name="description" content="Every daily crypto market brief — what moved and what coincided with it.">
<link rel="canonical" href="https://vrynn.xyz/brief">
<link rel="icon" type="image/svg+xml" href="/favicon.svg?v=2">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Vrynn">
<meta property="og:title" content="Daily crypto market brief archive | Vrynn">
<meta property="og:description" content="Every daily crypto market brief — what moved and what coincided with it.">
<meta property="og:url" content="https://vrynn.xyz/brief">
<meta property="og:image" content="https://vrynn.xyz/og/${esc(briefs[0]?.date ?? 'latest')}.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Daily crypto market brief archive | Vrynn">
<meta name="twitter:description" content="Every daily crypto market brief — what moved and what coincided with it.">
<meta name="twitter:image" content="https://vrynn.xyz/og/${esc(briefs[0]?.date ?? 'latest')}.png">
<style>
  /* Same token set as the brief page — the two must not look like different products. */
  :root { --bg:#fcfcfd; --fg:#0f1115; --muted:#5b6070; --line:#e6e7ec; --card:#f7f8fa;
          --a1:#00c8e0; --a2:#7000e0; --wash:.10;
          --shadow:0 1px 2px rgba(15,17,21,.04), 0 10px 28px rgba(15,17,21,.06); }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0b0c10; --fg:#eef0f4; --muted:#9aa0b0; --line:#23252d; --card:#14161c;
            --a1:#22d3ee; --a2:#a855f7; --wash:.16;
            --shadow:0 1px 2px rgba(0,0,0,.3), 0 10px 28px rgba(0,0,0,.35); }
  }
  * { box-sizing: border-box; }
  ${FONT_CSS}
  ${MOTION_CSS}
  body { margin:0; background:var(--bg); color:var(--fg); position:relative;
         font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  body::before { content:''; position:absolute; top:0; left:0; right:0; height:520px;
    z-index:-1; pointer-events:none;
    background:radial-gradient(900px 400px at 10% -12%, rgba(0,200,224,var(--wash)), transparent 60%),
               radial-gradient(780px 360px at 90% -8%,  rgba(112,0,224,var(--wash)), transparent 62%); }
  /* Container and type scale intentionally match the brief page. */
  .wrap { max-width:1100px; margin:0 auto; padding:40px 20px 64px; }
  @media (max-width:600px) { .wrap { padding:28px 16px 48px; } }
  .brand { font-weight:800; font-size:22px; letter-spacing:-.02em;
           background:linear-gradient(90deg,#00c8e0,#7000e0); -webkit-background-clip:text;
           background-clip:text; color:transparent; text-decoration:none; }
  .hero       { margin-top:26px; padding-bottom:26px; border-bottom:1px solid var(--line); }
  .hero-title { font-size:clamp(19px,2.6vw,23px); font-weight:700; letter-spacing:-.02em; margin:0 0 6px; }
  .hero-sub   { color:var(--muted); font-size:15px; margin:0; max-width:58ch; }
  h1 { font-size:clamp(24px,4vw,34px); line-height:1.2; letter-spacing:-.02em; margin:28px 0 6px; }
  .sub { color:var(--muted); margin:0 0 28px; max-width:58ch; }
  /* Index grid — one column on phones, two from tablet up so the page fills out. */
  .entries { display:grid; grid-template-columns:1fr; gap:0 32px; }
  @media (min-width:820px) { .entries { grid-template-columns:1fr 1fr; } }
  .entry { display:block; padding:15px 14px 15px 0; border-top:1px solid var(--line);
           text-decoration:none; color:inherit; border-radius:10px;
           transition:background .15s ease, padding-left .15s ease; }
  .entry:hover { background:var(--card); padding-left:14px; }
  .entry:hover .entry-date { text-decoration:underline; }
  .entry-date    { display:block; font-weight:600; font-size:15px; margin-bottom:3px; }
  .entry-snippet { display:block; color:var(--muted); font-size:14px; line-height:1.5; }
  .explained { display:inline-block; margin-top:7px;
               font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.06em;
               padding:2px 8px; border-radius:4px; }
  .explained--well-explained  { background:rgba(10,143,77,.15);   color:#0a8f4d; }
  .explained--partly-explained{ background:rgba(230,138,0,.15);   color:#e68a00; }
  .explained--unexplained     { background:rgba(150,150,150,.15); color:var(--muted); }
  footer { margin-top:40px; padding-top:20px; border-top:1px solid var(--line);
           color:var(--muted); font-size:13px; }
</style>
</head>
<body>
  <div class="wrap">
    <a class="brand" href="/">Vrynn</a>

    <div class="hero">
      <p class="hero-title">The daily crypto market brief.</p>
      <p class="hero-sub">What moved — and what merely coincided with it. Published every morning, free to read, no account needed.</p>
    </div>

    <h1>Every brief</h1>
    <p class="sub">One per day. Each tagged by how much of the move the data actually accounts for.</p>
    ${correctionNote}
    <div class="entries">
      ${rows || '<p style="color:var(--muted)">No briefs yet.</p>'}
    </div>
    <footer>Vrynn reports facts and timing coincidences only. No investment advice. <a href="/privacy">Privacy</a></footer>
  </div>
</body>
</html>`;
}

// ── In-memory cache ──────────────────────────────────────────────────────────
// `page` = the dated brief (no landing). `home` = same brief with the landing
// block on top. Both derive from one model call per day.
let cache = { date: null, page: null, home: null };

// The cron publishes at 06:00 UTC. Before that hour, today's brief has not been
// written yet — so the lazy path must NOT create it. On 2026-08-11 a request at
// 01:30 generated the brief early; the cron then found one already stored, skipped
// it, and built sectors from a 06:00 fetch. The page compared a 06:00 sector move
// against a 01:30 market move and stated the difference as fact.
//
// Serving the previous brief before 06:00 is the honest answer: a morning note
// does not exist until it is published.
// Deliberately one hour AFTER the 06:00 cron. Even with `force`, having the gate
// boundary sit exactly on the cron's firing time is fragile — a second of drift
// flips it. Separating them means the gate can never race the publisher again.
const PUBLISH_HOUR_UTC = 7;

/** The minimum a brief must have to be worth publishing. Sentiment alone is not a
 *  market read — the headline figure and at least one major price must be real. */
// ── Corrections ─────────────────────────────────────────────────────────────
// Two defects reached published briefs before 2026-10-03: CoinGecko's broken 24h
// market-cap change (from 08-21) and a funding rate overstated 100x (from launch).
// The affected briefs were rewritten from their own stored inputs with both figures
// corrected; the originals are kept in the original_* columns. A rewritten brief
// carries a short note naming what was wrong. An unrewritten one that still shows
// the wrong market figure gets the full banner. Sector pages were not rewritten, so
// theirs keep the banner: their whole-market comparison still uses the old figure.
const CORRECTED_ON = '3 October 2026';
const pageNotes = new Map();   // date → { mc, rewrite } — stored rows only change on deploy.

function getPageNote(date) {
  if (pageNotes.has(date)) return pageNotes.get(date);
  let mc = null, rewrite = null;
  try {
    const row = getDailyBrief(date);
    const s = row && JSON.parse(row.signals_json);
    const src = s?.market?.total_market_cap_change_24h_source;
    if (src === 'derived-retro') {
      // Rewritten: the stored figure is ours, CoinGecko's original is kept beside it.
      mc = { published: s.market.coingecko_reported_change_24h_pct, actual: s.market.total_market_cap_change_24h_pct };
    } else if (s && !src) {
      // Never rewritten and written before the fix: detect against the previous snapshot.
      const prev = getPreviousBrief(date);
      const p = prev && JSON.parse(prev.signals_json);
      const published = s.market?.total_market_cap_change_24h_pct;
      const gapH = (Date.parse(s.as_of_utc) - Date.parse(p?.as_of_utc)) / 3_600_000;
      if (published != null && s.market?.total_market_cap_usd && p?.market?.total_market_cap_usd
          && gapH >= MC_GAP_MIN_H && gapH <= MC_GAP_MAX_H) {
        const actual = +((s.market.total_market_cap_usd / p.market.total_market_cap_usd - 1) * 100).toFixed(2);
        if (Math.abs(actual - published) > MC_DISAGREE_PP) mc = { published, actual };
      }
    }
    if (row?.rewritten_at) rewrite = { at: row.rewritten_at, fixes: String(row.rewrite_fixes ?? '').split(',').filter(Boolean) };
  } catch { /* unparseable row — no note rather than a wrong one */ }
  const note = { mc, rewrite };
  pageNotes.set(date, note);
  return note;
}

/** Kept for callers that only need the market figure correction. */
export const getMcCorrection = (date) => getPageNote(date).mc;
export const getRewrite      = (date) => getPageNote(date).rewrite;

const insertAboveHeading = (html, block, kind, date) => {
  const out = html.replace(/<h[12] class="col( brief-q)?">/, (m) => block + m);
  if (out === html) console.warn(`[correction] no anchor found on ${kind} page for ${date}`);
  return out;
};

/** Sector pages: a rewritten page names what was wrong on it; any other page keeps
 *  the whole-market banner logic. A rewritten page needs no banner — its whole-market
 *  figure was replaced with ours when it was regenerated (fix 'market'). */
export function withSectorNotes(html, row) {
  if (!html || !row?.rewritten_at) return withMcCorrection(html, row?.date, 'sector');
  const fixes = String(row.rewrite_fixes ?? '').split(',').filter(Boolean);
  const LABELS = {
    number:       'a figure that did not match its data',
    sign:         "the sector's move written in the wrong direction",
    past:         'events that had already happened listed as still to come',
    forecast:     'forecast figures for scheduled releases',
    liquidations: 'a description of liquidations, although liquidation data was unavailable',
    market:       'a whole-market change from a data feed later found to be wrong',
    fields:       'internal data labels in place of plain words',
    news:         'a statement that there was no news on a day with headlines',
    editorial:    'opinion wording or a claim about market history that the data does not contain',
  };
  const what = fixes.map(f => LABELS[f]).filter(Boolean);
  if (!what.length) return html;
  const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0];
  const when = new Date(row.rewritten_at * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const note = `<p class="col" role="note" style="margin:16px 0 4px;font-size:13px;line-height:1.5;` +
    `color:var(--muted,#5b6070)"><strong>Rewritten ${esc(when)}.</strong> The original version of this page ` +
    `contained ${list}; it was regenerated from the same day's data with those errors corrected.</p>`;
  return insertAboveHeading(html, note, 'sector', row.date);
}

/** Add the right correction notice for this page, if it needs one. */
export function withMcCorrection(html, date, kind = 'brief') {
  if (!html) return html;
  const { mc, rewrite } = getPageNote(date);

  if (kind === 'brief' && rewrite) {
    // Name only what was actually wrong on this page. 'macro' (stale calendar fields
    // in the input) is not claimed as an error — it was not detectable per page.
    const what = [];
    if (rewrite.fixes.includes('market') && mc) what.push(`a wrong total market-cap change (${fmtPct(mc.published)})`);
    if (rewrite.fixes.includes('funding')) what.push('an overstated funding rate');
    if (rewrite.fixes.includes('speculation')) what.push('speculative wording about market positioning');
    // 2026-12-14 batch: claims the page's own data did not support (factcheck.js).
    const checked = [];
    if (rewrite.fixes.includes('coingecko'))    checked.push('a second total market-cap change from a data feed we no longer use');
    if (rewrite.fixes.includes('news'))         checked.push('a statement that there was no notable news, although that day\'s data had headlines');
    if (rewrite.fixes.includes('dominance'))    checked.push('a BTC dominance change written in % rather than percentage points');
    if (rewrite.fixes.includes('liquidations')) checked.push('a description of liquidations, although liquidation data was unavailable');
    if (rewrite.fixes.includes('editorial'))    checked.push('opinion wording or a claim about market history that the data does not contain');
    const when = new Date(rewrite.at * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const join = (xs) => xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0];
    const list = join([...what, ...checked]);
    // Briefs rewritten in both October and December had the two kinds in different versions.
    const late = rewrite.fixes.includes('late');
    const subject = late ? 'The version added later contained'
      : what.length && checked.length ? 'Earlier versions of this brief contained' : 'The original version of this brief contained';
    const lead = late ? 'No written read was published with this brief at 06:00. ' : '';
    const body = list
      ? `${lead}${subject} ${list}; it was regenerated from the same day's data with those errors corrected.`
      : `Regenerated from the same day's data with stricter checks on which scheduled events it was ` +
        `given; no figures on this page changed.`;
    const note = `<p class="col" role="note" style="margin:16px 0 4px;font-size:13px;line-height:1.5;` +
      `color:var(--muted,#5b6070)"><strong>Rewritten ${esc(when)}.</strong> ${body}</p>`;
    return insertAboveHeading(html, note, kind, date);
  }

  if (!mc) return html;
  const body = kind === 'sector'
    ? `The whole-market figure on this page (${fmtPct(mc.published)}) came from a data feed later found ` +
      `to be wrong; from our own snapshots the market moved <strong>${fmtPct(mc.actual)}</strong>. This ` +
      `sector's own move is unaffected — it is checked against its constituents. The comparison in the ` +
      `written read is left as published.`
    : `This page shows the total market cap moving ${fmtPct(mc.published)} over 24h. That figure came from ` +
      `a data feed later found to be wrong; from our own stored snapshots the move was ` +
      `<strong>${fmtPct(mc.actual)}</strong>. The written read below is based on the wrong figure and is ` +
      `left as published.`;
  const banner = `<aside class="col" role="note" style="margin:18px 0 6px;padding:12px 16px;` +
    `border:1px solid var(--line,#e6e7ec);border-left:3px solid #e68a00;border-radius:8px;` +
    `background:var(--card,#f7f8fa);font-size:14px;line-height:1.55">` +
    `<strong>Correction.</strong> ${body} <em>(Corrected ${CORRECTED_ON}.)</em></aside>`;
  return insertAboveHeading(html, banner, kind, date);
}

function hasCoreData(signals) {
  return signals?.market?.total_market_cap_usd != null
      && signals?.market?.total_market_cap_change_24h_pct != null
      && signals?.assets?.BTC?.price_usd != null;
}
const beforePublishHour = () => new Date().getUTCHours() < PUBLISH_HOUR_UTC;

/** Drop the cached homepage so it re-renders on the next request.
 *  Required because the homepage embeds the sector band, which is generated
 *  AFTER the brief — without this the band stays a day behind for the whole day. */
export function invalidateHomepageCache() {
  cache = { ...cache, home: null };
}

/** Move the cache to a new day. Never spread the old object across a date change —
 *  `{ ...cache, date: today }` keeps the previous day's `page`/`home`, which is
 *  exactly how a stale page outlived its own date and starved the publisher. */
function cacheForDate(date, patch = {}) {
  if (cache.date !== date) cache = { date, page: null, home: null };
  cache = { ...cache, ...patch };
}

/** Rebuild the synthesis object from a stored row, so any page can be
 *  re-rendered from data without another model call. */
function synthesisFromRow(row) {
  return {
    headline:  row.headline ?? null,
    brief:     row.brief_text ?? null,
    drivers:   row.drivers_json ? JSON.parse(row.drivers_json) : [],
    explained: row.explained ?? null,
  };
}

export async function getBriefHtml(date, { force = false } = {}) {
  const today  = new Date().toISOString().slice(0, 10);
  const target = date ?? today;

  // Past date — serve from DB only
  if (target !== today) {
    const row = getDailyBrief(target);
    return row ? withMcCorrection(row.html, target) : null;
  }

  // Today — memory cache → DB → generate fresh.
  // `force` (the cron) skips the cache as well as the gate. Bypassing only the
  // gate was not enough: on 2026-08-16 a pre-06:00 visitor rolled cache.date
  // forward while leaving the PREVIOUS day's cache.page in place, so the cron
  // hit this line, got yesterday's HTML back, and published nothing.
  if (!force && cache.date === today && cache.page) return cache.page;

  // The DB row is still authoritative even under `force` — if today's brief is
  // already published, the cron must not overwrite it with a newer snapshot.
  // Only the in-memory cache is bypassed, because that is what can be stale.
  const saved = getDailyBrief(today);
  if (saved) {
    const page = withMcCorrection(saved.html, today);
    cacheForDate(today, { page });
    return page;
  }

  // Not published yet — hand back yesterday's rather than generating early.
  // `force` is the cron: it IS the publisher, so it must never be gated. The gate
  // and the cron sit on the same 06:00 boundary, so a fraction of a second of
  // timer drift used to gate the cron out of its own job — which silently stopped
  // publishing entirely from 2026-08-12 to 2026-08-14.
  if (!force && beforePublishHour()) {
    const prev = getPreviousBrief(today);
    if (prev?.html) return withMcCorrection(prev.html, prev.date);
  }

  const signals   = await fetchSignals();
  const synthesis = await synthesize(signals);
  const recent    = getRecentBriefs(today, 5);
  const html      = renderBrief(signals, synthesis, recent, { spark: getSparkSeries(today), sectorMoves: getSectorMovesForDate(today) });

  // Missing PROSE is a degraded publish. Missing CORE DATA is not a publish at all.
  // On 2026-08-16 CoinGecko rate-limited the fetch and a brief went out with null
  // market cap, null BTC and null ETH, headlined "Market data unavailable". Storing
  // that is worse than storing nothing, because the row's existence also stops
  // anything retrying — the bad day gets locked in.
  if (!hasCoreData(signals)) {
    await notifyAdmin(`brief NOT published for ${today} — core market data missing`,
      `total_market_cap=${signals?.market?.total_market_cap_usd} ` +
      `btc=${signals?.assets?.BTC?.price_usd}. Nothing saved, so the next run retries. ` +
      'Usually CoinGecko rate limiting.');
    const prev = getPreviousBrief(today);
    return prev?.html ?? html;          // serve the last good brief; store nothing
  }

  // Data is sound — persist. A model failure must never stop publication; that is
  // what froze the site on 2026-08-15. Tiles plus an honest "written read
  // unavailable" note is a published brief; nothing is not.
  saveDailyBrief({
    date:     today,
    signals,
    briefText: synthesis?.brief    ?? null,
    html,
    drivers:   synthesis?.drivers  ?? null,
    explained: synthesis?.explained ?? null,
    headline:  synthesis?.headline ?? null,
  });
  cacheForDate(today, { page: html, home: null });

  if (!synthesis) {
    await notifyAdmin(`brief published WITHOUT a written read for ${today}`,
      'All 5 attempts (3 primary, 2 fallback) failed their checks — reasons in the pm2 error log. ' +
      'Figures are live; there is no automatic retry. fillWrittenRead(date) adds the read by hand.');
  }

  return html;
}

/** Fill the written read on a brief published with figures only, from the SAME stored
 *  signals — no new fetch, so the read can't disagree with the tiles. Same checks as
 *  the 06:00 run. Returns true once the row has a read. */
export async function fillWrittenRead(date) {
  const row = getDailyBrief(date);
  if (!row) return false;
  if (row.brief_text) return true;
  const signals   = JSON.parse(row.signals_json);
  const synthesis = await synthesize(signals);
  if (!synthesis) return false;
  const html = renderBrief(signals, synthesis, getRecentBriefs(date, 5),
    { spark: getSparkSeries(date), sectorMoves: getSectorMovesForDate(date) });
  if (!saveWrittenRead({ date, briefText: synthesis.brief, html, drivers: synthesis.drivers,
                         explained: synthesis.explained, headline: synthesis.headline })) return false;
  cacheForDate(date, { page: html, home: null });
  // A share card requested while the read was missing was cached without a headline.
  for (const ext of ['png', 'svg']) rmSync(resolvePath(OG_CACHE_DIR, `${date}.${ext}`), { force: true });
  return true;
}

/** Homepage: today's brief with the landing block above it. Re-rendered from
 *  the stored row so the dated page at /brief/<today> stays landing-free. */
export async function getHomepageHtml() {
  const today = new Date().toISOString().slice(0, 10);
  if (cache.date === today && cache.home) return cache.home;

  let row = getDailyBrief(today);
  if (!row && beforePublishHour()) {
    // Show the last published brief until the cron writes today's.
    row = getPreviousBrief(today);
  }
  if (!row) {
    await getBriefHtml();          // generates and stores today's brief
    row = getDailyBrief(today);
  }

  const honestyStats = getHonestyStats(30);
  const honesty = honestyStats ? { ...honestyStats, days: 30 } : null;

  // Generation failed (model down) — render live so the page still serves.
  if (!row) {
    const signals   = await fetchSignals();
    const synthesis = await synthesize(signals);
    return renderBrief(signals, synthesis, getRecentBriefs(today, 6), { landing: true, honesty, spark: getSparkSeries(today), sectorMoves: getSectorMovesForDate(today) });
  }

  // Use the row's own date throughout — before 06:00 this is yesterday's brief,
  // and its sparklines, recent list and sector band must match it, not today.
  const rowDate = row.date;
  const html = withMcCorrection(renderBrief(
    JSON.parse(row.signals_json),
    synthesisFromRow(row),
    getRecentBriefs(rowDate, 6),
    { landing: true, honesty, spark: getSparkSeries(rowDate), sectorMoves: getSectorMovesForDate(rowDate) },
  ), rowDate);
  cacheForDate(today, { home: html });
  return html;
}
