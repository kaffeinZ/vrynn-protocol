// Fact checks on the written read, run in code before anything is published.
//
// Added 2026-12-14. Until then the only checks were banned WORDS and the headline's
// direction — nothing compared the brief with the data, so wrong claims published
// whenever the wording was clean: "no notable news" on days with 8 headlines,
// "no liquidations" when liquidation data was missing, "rose 0.49%" for a
// percentage-point move, "no macro data" the morning after an FOMC decision.
//
// Each check throws an Error naming the problem, so synthesize() treats it like any
// other failed attempt and retries. Input is the same object the model was given
// (modelView(state)), so a figure the model never saw can't count as support.

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
const SCALE = { t: 1e12, tn: 1e12, trillion: 1e12, b: 1e9, bn: 1e9, billion: 1e9, m: 1e6, mn: 1e6, million: 1e6, k: 1e3 };

// A number as written, with an optional magnitude suffix ("$1.73T", "47,551", "0.49").
const NUM_RE = /(?<![\w.])\$?(\d[\d,]*(?:\.\d+)?)(?:\s?(trillion|billion|million|tn|bn|mn|t|b|m|k)\b)?/gi;

function numbersIn(text) {
  const out = [];
  for (const m of String(text).matchAll(NUM_RE)) {
    const raw = m[1].replace(/,/g, '');
    const scale = m[2] ? SCALE[m[2].toLowerCase()] : 1;
    const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
    // A round whole number is written to its last non-zero digit: "$300M" is to the
    // nearest 100, "530 basis points" to the nearest 10 — capped at 10% of the value.
    const tz = decimals ? 0 : (raw.match(/0+$/)?.[0].length ?? 0);
    const roundTo = tz && Number(raw) > 0 ? Math.min(10 ** tz, Number(raw) * 0.1) : 1;
    out.push({ text: m[0], value: Number(raw) * scale, scale, decimals, roundTo, index: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Every number the model was given: numeric fields, plus numbers inside strings
 *  (news titles, "previous": "2.50%", dates, times). */
function dataNumbers(view) {
  const vals = [];
  const walk = (v) => {
    if (v == null) return;
    if (typeof v === 'number') { if (Number.isFinite(v)) vals.push(v); return; }
    if (typeof v === 'string') { for (const n of numbersIn(v)) vals.push(n.value); return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (typeof v === 'object') {
      Object.values(v).forEach(walk);
      // Releases stored in thousands (payrolls: actual 165, unit 'k') are written
      // out in full ("165,000" or "165k").
      if (v.unit === 'k') for (const x of [v.actual, v.previous]) if (typeof x === 'number') vals.push(x * 1000);
    }
  };
  walk(view);
  return [...vals, ...sectorArithmetic(view)];
}

/** Sector pages state two results of arithmetic on their own inputs, and they are
 *  right when the arithmetic is: the gap to the whole market ("outperformed by 0.8
 *  percentage points" = −2.47 vs −3.29) and a move in dollars ("added $775M" =
 *  0.28% of $277.6B). Measured 2026-12-14: these were most of the 197 flags on the
 *  sector archive. Only these two are allowed — any other derived figure still has
 *  to be in the data. */
function sectorArithmetic(view) {
  const s = view?.sector?.market_cap_change_24h;
  const m = view?.market?.total_market_cap_change_24h_pct;
  const cap = view?.sector?.market_cap_usd;
  const total = view?.market?.total_market_cap_usd;
  const out = [];
  // The gap, also in basis points ("roughly 320 basis points").
  if (typeof s === 'number' && typeof m === 'number') out.push(s - m, (s - m) * 100);
  // A dollar move, measured from today's cap or from the starting cap, and the starting cap.
  const moves = (c, pct) => [c * pct / 100, c * pct / (100 + pct), c / (1 + pct / 100)];
  if (typeof s === 'number' && typeof cap === 'number') out.push(...moves(cap, s));
  if (typeof m === 'number' && typeof total === 'number') out.push(...moves(total, m));
  return out.filter(Number.isFinite);
}

/** Times ("14:45") present anywhere in the data, including ISO timestamps. */
function dataTimes(view) {
  const s = JSON.stringify(view);
  // (?<!\d), not \b: in an ISO stamp the time follows a "T", which is a word character.
  return new Set([...s.matchAll(/(?<!\d)(\d{2}):(\d{2})/g)].map(m => `${m[1]}:${m[2]}`));
}

/** A written number is supported if some data value rounds OR truncates to it at the
 *  precision it was written with (3.14 → "3.1" or "3"; 0.197 → "0.20" or "0.19";
 *  1.73e12 → "$1.73T"). Sign is ignored: "fell 3.1%" is written from −3.14. */
function supported(n, vals) {
  const step = Math.pow(10, -n.decimals) * n.scale * (n.roundTo ?? 1);
  const eps  = 1e-9 * Math.max(1, n.value);
  return vals.some(d => {
    const a = Math.abs(d);
    return Math.abs(a - n.value) <= step / 2 + eps || (a >= n.value - eps && a < n.value + step + eps);
  });
}

// Numbers that are language, not data: durations and calendar words.
function isLanguage(text, n) {
  const after = text.slice(n.end, n.end + 12).toLowerCase();
  const before = text.slice(Math.max(0, n.index - 12), n.index).toLowerCase();
  if (/^(-|\s)?(hours?|hrs?|h\b|days?|weeks?|months?|years?|year-on-year)/.test(after)) return true;   // "24 hours", "10-year"
  if (/^\s?(st|nd|rd|th)\b/.test(after)) return true;                                                   // "3rd"
  if (new RegExp(`^\\s(${MONTHS})`).test(after) || new RegExp(`(${MONTHS})\\s$`).test(before)) return true; // "9 December"
  if (n.decimals === 0 && n.value >= 2020 && n.value <= 2035) return true;                              // a year
  if (n.value === 100 && /\d\s?\/\s?$/.test(before)) return true;                                     // "10/100" (a scale)
  return false;
}

export function factCheck(parsed, view) {
  const text = `${parsed.headline ?? ''}\n${parsed.brief ?? ''}\n${parsed.sector_note ?? ''}`;
  const lower = text.toLowerCase();
  const problems = [];

  // 1. Times must exist in the data (event times, headline timestamps).
  const times = dataTimes(view);
  const prose = text.replace(/\b(\d{1,2}):(\d{2})\b/g, (m, h, mi) => {
    const t = `${h.padStart(2, '0')}:${mi}`;
    if (!times.has(t)) problems.push(`time ${m} not in data`);
    return ' ';
  });

  // 2. Every other number must be supported by a value in the data.
  const vals = dataNumbers(view);
  for (const n of numbersIn(prose)) {
    if (isLanguage(prose, n)) continue;
    if (!supported(n, vals)) problems.push(`number ${n.text.trim()} not in data`);
  }

  // 3. A dominance change is in percentage points, never "%".
  if (/dominance[^.]{0,60}?\b(?:rose|fell|up|down|gained|added|lost|slipped|climbed|dropped|edged (?:up|down|higher|lower))\s+(?:by\s+)?\d+(?:\.\d+)?\s?%/i.test(text)) {
    problems.push('dominance change written as % (it is percentage points)');
  }

  // 4. Existence claims that contradict the data. Relational claims ("no headline
  //    corresponds to the move") stay allowed — that is the honest "no clear catalyst".
  const news = Array.isArray(view?.news) ? view.news : [];
  if (news.length && /\bno (?:notable |major |relevant |significant |other |crypto |market-moving )?(?:news|headlines?)(?: items?| events?| stories)?(?:\s+(?:was|were) (?:published|released|reported)|\s+broke|\s*[.,;—-]|\s+today|\s+in the data|\s+(?:and|or)\b)/i.test(text)) {
    problems.push(`says there was no news, but the data has ${news.length} headline(s)`);
  }

  const liq = view?.liquidations_24h;
  if (liq == null && /\b(?:no (?:notable |significant |large |major )?liquidations\b(?!\s+(?:or\s+[\w-]+(?:\s+[\w-]+)?\s+)?data\b)|liquidations were (?:light|low|minimal|modest|limited|muted|heavy|large|elevated))/i.test(lower)) {
    problems.push('describes liquidations, but liquidation data is unavailable');
  }

  const recent = view?.macro?.recent ?? [];
  // A release counts only with a figure: "detected" with actual null is a release the
  // data could not read, and saying none completed is then accurate.
  const completed = (view?.macro?.completed ?? []).filter(c => c?.actual != null);
  if ((recent.length || completed.length) &&
      /\bno (?:high-importance |notable |major |scheduled |significant )?macro(?:economic)? (?:data|events?|news|catalysts?)\b(?!\s+(?:is |are )?(?:scheduled|due|ahead))|\bno macro (?:data )?(?:was|were) released\b/i.test(text)) {
    problems.push(`says no macro events, but ${recent.length + completed.length} took place`);
  }
  if (completed.length && /\bno (?:completed |US )?(?:macro |data )?releases?\b/i.test(text)) {
    problems.push(`says no releases, but ${completed.length} completed`);
  }

  // 5. Input field names leaking into the prose ("macro.recent is empty", "liquidations_24h").
  const fields = text.match(/\b(?:macro|market|sector|sentiment)\.[a-z_]+\b|\b[a-z]+(?:_[a-z0-9]+)+\b/g);
  if (fields) problems.push(`names input fields in the text (${[...new Set(fields)].join(', ')})`);

  if (problems.length) throw new Error(`fact check: ${problems.join('; ')}`);
}

// Direction words, as used next to a figure ("fell 3.1%", "rising 4.2%", "down 0.4%").
const UP_RE   = /\b(up|rose|rise|rises|rising|risen|gain|gains|gained|gaining|climb|climbs|climbed|higher|advanced|rallied|added|adding|expanded|expands|increase[sd]?|increasing|advance|gaining|uptick|ticks? up|edged up|edges up)\b/g;
const DOWN_RE = /\b(down|fell|fall|falls|falling|fallen|drop|drops|dropped|dropping|slip|slips|slipped|declined|declines|declining|decline|lower|slid|lost|losing|contracted|contracts|shrank|dip|dips|dipped|dipping|eased|eases|easing|slide|slides|sliding|edged lower|edges lower|retreat(?:ed|s)?|downturn)\b/g;

/** Sector pages: a stated move must carry the right sign. For every % figure that
 *  matches exactly one of the sector's or the market's 24h change, the last
 *  direction word in the same clause before it must agree with that change's sign.
 *  A word-level check on the whole headline does not work here: sector pages name
 *  both moves ("DeFi rises 4.2% while the market drops") — measured on the archive
 *  2026-12-14, it rejected good pages; and the direction label usually describes
 *  the market, not the sector. Moves inside ±0.1% are not policed ("flat"). */
export function checkSectorSigns(parsed, view) {
  const text = `${parsed.headline ?? ''}\n${parsed.brief ?? ''}\n${parsed.sector_note ?? ''}`;
  const moves = [
    { name: view?.sector?.label ?? 'sector', v: view?.sector?.market_cap_change_24h },
    { name: 'total market', v: view?.market?.total_market_cap_change_24h_pct },
  ].filter(m => typeof m.v === 'number' && Math.abs(m.v) >= 0.1);
  const headlineVals = (Array.isArray(view?.news) ? view.news : []).flatMap(h => numbersIn(h?.title ?? '').map(x => x.value));
  const problems = [];
  for (const n of numbersIn(text)) {
    if (!/^\s?%/.test(text.slice(n.end, n.end + 2))) continue;
    const hits = moves.filter(m => supported(n, [m.v]));
    if (hits.length !== 1) continue;                       // not a move figure, or ambiguous
    if (supported(n, headlineVals)) continue;             // quoting a headline ("nearly 3% gain"), not the move
    // A word right after the figure describes it ("a 2.45% decline", "0.3% lower").
    const after = text.slice(n.end + 1, n.end + 14).toLowerCase().match(/^\s*(?:\w+\s+)?(\w+(?:\s(?:up|lower))?)/)?.[1] ?? '';
    const aUp = new RegExp(UP_RE.source).test(after), aDown = new RegExp(DOWN_RE.source).test(after);
    if (aUp !== aDown) {
      const said = aUp ? 'up' : 'down', want = hits[0].v > 0 ? 'up' : 'down';
      if (said !== want) problems.push(`${hits[0].name} move ${n.text.trim()}% written as ${said}, but it moved ${hits[0].v}%`);
      continue;
    }
    const before = text.slice(Math.max(0, n.index - 60), n.index).toLowerCase();
    if (/\b(?:from|versus|vs\.?|at|to)\s*$/.test(before)) continue;   // a level or prior ("up from 2.2%"), not the move
    const clause = before.split(/[.;:\n—]|,?\s(?:while|against|as|but|whereas|and)\s/).pop();
    const lastOf = (re) => { let i = -1; for (const m of clause.matchAll(re)) i = m.index; return i; };
    const u = lastOf(UP_RE), d = lastOf(DOWN_RE);
    if (u < 0 && d < 0) continue;
    const said = u > d ? 'up' : 'down', want = hits[0].v > 0 ? 'up' : 'down';
    if (said !== want) problems.push(`${hits[0].name} move ${n.text.trim()}% written as ${said}, but it moved ${hits[0].v}%`);
  }
  if (problems.length) throw new Error(`direction check: ${problems.join('; ')}`);
}
