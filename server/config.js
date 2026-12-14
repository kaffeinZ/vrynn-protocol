import 'dotenv/config';

export const config = {
  port: parseInt(process.env.PORT || '3001', 10),
  heliusApiKey: process.env.HELIUS_API_KEY,
  heliusRpcUrl: `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`,
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
  openrouterApiKey: process.env.OPENROUTER_API_KEY,
  birdeyeApiKey: process.env.BIRDEYE_API_KEY,
  aiModel: process.env.AI_MODEL || 'deepseek/deepseek-v4.1-flash-1017',
  // Primary is a REASONING model. It follows the honesty rules noticeably better
  // than the non-reasoning alternatives, which is why it stays primary — but on
  // some inputs it spends the whole token budget thinking and emits nothing
  // (verified: 8000 tokens consumed, 0 emitted; `reasoning:{exclude:true}` and
  // `effort:'low'` are both ignored by the provider, so more budget cannot fix it).
  //
  // (That starvation was fixed 2026-12-10 with a 6000-token budget; since then the
  // primary fails only when a draft breaks a rule.)
  //
  // Fallback chosen 2026-12-14 by test, not by assumption: 17 hard archive days run
  // through the live checks (banned words, direction, factcheck.js), 3 tries each.
  // gemini-3.8-flash 17/17 (16 first try, fullest text); gpt-5.6-luna 17/17 but
  // shorter and once returned broken JSON; the previous fallback mistral-small-24b
  // 10/17 — wrote "market up" on 3 down days, used "due to", and was rate-limited
  // upstream for most of the run. A different vendor from the primary on purpose.
  // Called with reasoning on and the same budget, as tested.
  aiModelFallback: process.env.AI_MODEL_FALLBACK || 'google/gemini-3.8-flash',
  dbPath: process.env.DB_PATH || './vrynn.db',
  alertCooldownMs: 30 * 60 * 1000,   // 30 min between same-wallet alerts
  healthFactorWarning: 1.5,
  healthFactorCritical: 1.2,
  monitorIntervalSeconds: 60,
  // X (Twitter)
  xApiKey:            process.env.X_API_KEY,
  xApiSecret:         process.env.X_API_SECRET,
  xAccessToken:       process.env.X_ACCESS_TOKEN,
  xAccessTokenSecret: process.env.X_ACCESS_TOKEN_SECRET,
  adminSecret:        process.env.ADMIN_SECRET,
  fredApiKey:         process.env.FRED_API_KEY,
  coinalyzeApiKey:    process.env.COINALYZE_API_KEY,
};
