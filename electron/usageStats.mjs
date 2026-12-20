// What the chat's agents used in IngrainedCut, per day (browser-safe: the helper keeps it in a file, the website in the
// browser). It is this app's own count. How much of a plan is left is not something the providers tell other apps, so
// the panel links to their usage pages for that.
const KEEP_DAYS = 60;
const SHOW_DAYS = 30;

/** Local calendar day, e.g. "2026-12-19". */
export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const daysAgo = (now, n) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);

/** Each provider's usage object → { input (everything sent, cached included), cached, output } in tokens. */
export function normalizeUsage(u) {
  if (!u) return null;
  // Anthropic counts cache reads and writes apart from input_tokens; OpenAI's input_tokens already includes cached ones
  const anthropic = 'cache_read_input_tokens' in u || 'cache_creation_input_tokens' in u;
  const cached = anthropic ? num(u.cache_read_input_tokens) : num(u.input_tokens_details?.cached_tokens ?? u.cached_input_tokens);
  const input = num(u.input_tokens) + (anthropic ? cached + num(u.cache_creation_input_tokens) : 0);
  const output = num(u.output_tokens);
  return input + output > 0 ? { input, cached, output } : null;
}

/** Add one request (or turn) to the log; returns the log. */
export function addUsage(log, provider, usage, now = new Date()) {
  const u = normalizeUsage(usage);
  const days = log?.days && typeof log.days === 'object' ? log.days : {};
  if (u) {
    const day = (days[dayKey(now)] ??= {});
    const p = (day[provider] ??= { input: 0, cached: 0, output: 0 });
    p.input += u.input;
    p.cached += u.cached;
    p.output += u.output;
  }
  const oldest = daysAgo(now, KEEP_DAYS - 1);
  for (const k of Object.keys(days)) if (k < oldest) delete days[k];
  return { days };
}

/** Per provider: tokens today and over the last 30 days, the busiest day, and how many days it was used. */
export function summarizeUsage(log, now = new Date()) {
  const today = dayKey(now);
  const from = daysAgo(now, SHOW_DAYS - 1);
  const out = {};
  for (const [day, providers] of Object.entries(log?.days ?? {})) {
    if (day < from || day > today) continue;
    for (const [id, u] of Object.entries(providers)) {
      const s = (out[id] ??= { today: 0, total: 0, cached: 0, peak: 0, peakDay: null, activeDays: 0 });
      const tokens = num(u.input) + num(u.output);
      if (!tokens) continue;
      if (day === today) s.today = tokens;
      s.total += tokens;
      s.cached += num(u.cached);
      s.activeDays++;
      if (tokens > s.peak) [s.peak, s.peakDay] = [tokens, day];
    }
  }
  return out;
}
