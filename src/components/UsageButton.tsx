// "Usage" next to the message box: what each agent used in IngrainedCut, and the way to what is left on the plan.
import { useEffect, useRef, useState } from 'react';
import { useChat } from '../chatStore';

type Summary = Awaited<ReturnType<typeof window.icut.usage>>;

const CHATGPT = { url: 'https://chatgpt.com/settings/usage', link: 'See what’s left on ChatGPT' };
const CLAUDE_PLAN = { url: 'https://claude.ai/settings/usage', link: 'See what’s left on Claude' };
const CURSOR = { url: 'https://cursor.com/dashboard', link: 'See usage on Cursor' };
const ROWS: Record<string, { name: string; url: string; link: string }> = {
  chatgpt: { name: 'ChatGPT', ...CHATGPT },
  codex: { name: 'Codex', ...CHATGPT },
  claude: { name: 'Claude (API key)', url: 'https://platform.claude.com/usage', link: 'See spending on Claude Platform' },
  cursor: { name: 'Cursor', ...CURSOR },
  listen: { name: 'Listening to audio (OpenAI API key)', url: 'https://platform.openai.com/usage', link: 'See spending on OpenAI Platform' },
};
/** these don't report tokens to IngrainedCut */
const UNCOUNTED = new Set(['cursor', 'relay']);

const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n));
const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export function UsageButton() {
  const provider = useChat((s) => s.provider);
  const busy = useChat((s) => s.busy);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Summary | null>(null);
  const [app, setApp] = useState<string | null>(null);
  const root = useRef<HTMLSpanElement>(null);

  // read when it opens, and again when a turn ends while it is open
  useEffect(() => {
    if (!open) return;
    window.icut.usage().then(setData, () => setData({}));
    if (provider === 'relay') window.icut.providerStatus('relay').then((s) => setApp((s as any).app ?? null), () => setApp(null));
  }, [open, busy, provider]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down);
      window.removeEventListener('keydown', key);
    };
  }, [open]);

  const relay = { name: app ?? 'Your own app', ...(/codex/i.test(app ?? '') ? CHATGPT : /cursor/i.test(app ?? '') ? CURSOR : CLAUDE_PLAN) };
  // the agent in use first, then whatever else was used
  const ids = [provider, ...Object.keys(data ?? {}).filter((k) => k !== provider && ROWS[k])];
  return (
    <span className="usage" ref={root}>
      <button className="usage-btn" aria-expanded={open} title="What your AI agents have used" onClick={() => setOpen(!open)}>
        Usage
      </button>
      {open && (
        <div className="usage-pop" role="dialog" aria-label="AI usage">
          <div className="usage-title">Used in IngrainedCut</div>
          {!data ? (
            <div className="dim">Loading…</div>
          ) : (
            ids.map((id) => {
              const row = id === 'relay' ? relay : ROWS[id];
              const u = data[id];
              return (
                <div key={id} className="usage-row" data-agent={id}>
                  <b>{row.name}</b>
                  {u ? (
                    <dl>
                      <dt>Today</dt>
                      <dd>{fmt(u.today)} tokens</dd>
                      <dt>Last 30 days</dt>
                      <dd title={`${fmt(u.cached)} of these were repeated context read from cache, which counts for less`}>{fmt(u.total)} tokens</dd>
                      <dt>Busiest day</dt>
                      <dd>{u.peakDay ? `${fmt(u.peak)} (${dayName(u.peakDay)})` : '–'}</dd>
                      <dt>Days used</dt>
                      <dd>{u.activeDays}</dd>
                    </dl>
                  ) : (
                    <div className="dim">{UNCOUNTED.has(id) ? `${row.name} doesn't report its usage to IngrainedCut.` : 'Nothing counted yet.'}</div>
                  )}
                  <button className="btn sm" onClick={() => window.icut.openExternal(row.url)}>
                    {row.link}
                  </button>
                </div>
              );
            })
          )}
          <div className="usage-note">
            Counted on this computer from this version on. What you use outside IngrainedCut isn't included, and providers don't give IngrainedCut how much of your
            plan is left, so that is on their page.
          </div>
        </div>
      )}
    </span>
  );
}
