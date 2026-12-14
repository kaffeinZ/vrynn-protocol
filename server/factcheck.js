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
const SCALE = { t: 1e12, trillion: 1e12, b: 1e9, bn: 1e9, billion: 1e9, m: 1e6, mn: 1e6, million: 1e6, k: 1e3 };

// A number as written, with an optional magnitude suffix ("$1.73T", "47,551", "0.49").
const NUM_RE = /(?<![\w.])\$?(\d[\d,]*(?:\.\d+)?)(?:\s?(trillion|billion|million|bn|mn|t|b|m|k)\b)?/gi;

function numbersIn(text) {
  const out = [];
  for (const m of String(text).matchAll(NUM_RE)) {
    const raw = m[1].replace(/,/g, '');
    const scale = m[2] ? SCALE[m[2].toLowerCase()] : 1;
    const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
    out.push({ text: m[0], value: Number(raw) * scale, scale, decimals, index: m.index, end: m.index + m[0].length });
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
  return vals;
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
  const step = Math.pow(10, -n.decimals) * n.scale;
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
  return false;
}

export function factCheck(parsed, view) {
  const text = `${parsed.headline ?? ''}\n${parsed.brief ?? ''}`;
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
  if (liq == null && /\b(?:no (?:notable |significant |large |major )?liquidations\b(?!\s+data)|liquidations were (?:light|low|minimal|modest|limited|muted|heavy|large|elevated))/i.test(lower)) {
    problems.push('describes liquidations, but liquidation data is unavailable');
  }

  const recent = view?.macro?.recent ?? [];
  const completed = view?.macro?.completed ?? [];
  if ((recent.length || completed.length) &&
      /\bno (?:high-importance |notable |major |scheduled |significant )?macro(?:economic)? (?:data|events?|news|catalysts?)\b|\bno macro (?:data )?(?:was|were) released\b/i.test(text)) {
    problems.push(`says no macro events, but ${recent.length + completed.length} took place`);
  }
  if (completed.length && /\bno (?:completed |US )?(?:macro |data )?releases?\b/i.test(text)) {
    problems.push(`says no releases, but ${completed.length} completed`);
  }

  if (problems.length) throw new Error(`fact check: ${problems.join('; ')}`);
}
