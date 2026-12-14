import cron from 'node-cron';
import { getBriefHtml, getHomepageHtml, fillWrittenRead } from './brief.js';
import { getDailyBrief } from './db.js';
import { runSectorBriefs } from './sectorRun.js';
import { notifyAdmin } from './notify.js';

const todayUtc = () => new Date().toISOString().slice(0, 10);

// When the 06:00 run publishes figures only (every primary attempt failed its
// checks — the brief no longer falls back to a weaker model), retry the written
// read from the same stored figures every 20 minutes until 10:00 UTC.
const RETRY_EVERY_MS = 20 * 60_000;
const RETRY_UNTIL_UTC_HOUR = 10;
let retrying = false;

async function retryWrittenRead(date) {
  if (retrying) return;
  retrying = true;
  try {
    while (todayUtc() === date && new Date().getUTCHours() < RETRY_UNTIL_UTC_HOUR) {
      await new Promise(r => setTimeout(r, RETRY_EVERY_MS));
      const ok = await fillWrittenRead(date)
        .catch(err => { console.error(`[cron] written-read retry failed for ${date}:`, err.message); return false; });
      if (ok) {
        console.log(`[cron] written read added for ${date}`);
        await notifyAdmin(`written read added for ${date}`, 'Filled by the retry from the stored 06:00 figures; it passed the same checks.');
        return;
      }
    }
    if (!getDailyBrief(date)?.brief_text) {
      await notifyAdmin(`NO written read for ${date} after retries`,
        `Every retry until ${RETRY_UNTIL_UTC_HOUR}:00 UTC failed its checks. Figures only today — see the pm2 error log for the reasons.`);
    }
  } finally {
    retrying = false;
  }
}

async function generateFor(label) {
  const date = todayUtc();
  try {
    // Order matters. The brief must exist first (sectors reuse its market_state),
    // and the homepage must be warmed LAST because it embeds the sector band —
    // warming it before the sector run bakes in yesterday's sector data for the
    // rest of the day, which is exactly what happened on 2026-08-10.
    // Retry on transient data failures (rate limits, a provider blip) rather than
    // losing the whole day to one bad minute.
    for (let attempt = 1; attempt <= 3; attempt++) {
      await getBriefHtml(undefined, { force: true });
      if (getDailyBrief(date)) break;
      if (attempt < 3) {
        console.warn(`[cron] ${label}: no brief after attempt ${attempt}; retrying in 5 min`);
        await new Promise(r => setTimeout(r, 5 * 60_000));
      }
    }

    try { await runSectorBriefs(date); }
    catch (err) { console.error(`[cron] ${label}: sector run failed:`, err.message); }

    await getHomepageHtml();   // warm only once the sector band is current

    // Verify rather than assume. The old success line printed even when the run
    // had persisted nothing at all.
    if (!getDailyBrief(date)) {
      await notifyAdmin(`cron produced NO brief for ${date}`,
        'getBriefHtml returned without persisting a row — publishing is stalled');
      console.error(`[cron] ${label}: FAILED — no brief row for ${date}`);
    } else {
      console.log(`[cron] ${label}: brief + sectors + homepage ready for ${date}`);
      if (!getDailyBrief(date).brief_text) retryWrittenRead(date);   // not awaited: runs in the background
    }
  } catch (err) {
    console.error(`[cron] ${label}: generation failed for ${date}:`, err.message);
  }
}

export function startBriefCron() {
  // pm2 runs this app in fork mode, so there is a single instance. If it is ever
  // switched to cluster mode, only instance 0 should schedule the job.
  if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') {
    console.log('[cron] not instance 0 — skipping scheduler');
    return;
  }

  // 06:00 UTC: pre-generate so the first visitor (often a crawler) gets cached
  // HTML instead of waiting ~14s for a live model call.
  cron.schedule('0 6 * * *', () => generateFor('06:00 UTC'), { timezone: 'UTC' });
  console.log('[cron] brief scheduler armed for 06:00 UTC');

  // Catch-up: a restart after 06:00 on a day with no row would otherwise leave a
  // permanent hole in the archive.
  const date = todayUtc();
  const row = getDailyBrief(date);
  if (!row && new Date().getUTCHours() >= 6) {
    console.log(`[cron] no brief for ${date} and past 06:00 — catching up`);
    generateFor('boot catch-up');
  } else if (row && !row.brief_text && new Date().getUTCHours() < RETRY_UNTIL_UTC_HOUR) {
    // A restart during the retry window must not drop the pending retry.
    console.log(`[cron] ${date} has figures only — resuming written-read retries`);
    retryWrittenRead(date);
  }
}
