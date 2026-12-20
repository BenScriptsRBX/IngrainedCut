// The usage count: the numbers, and a real ChatGptAgent turn against a local stand-in for OpenAI (made-up sign-in, in a
// temporary data folder).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { addUsage, dayKey, normalizeUsage, summarizeUsage } from '../electron/usageStats.mjs';

test('each provider counts cached tokens its own way; the total is the same idea', () => {
  assert.deepEqual(normalizeUsage({ input_tokens: 200, input_tokens_details: { cached_tokens: 150 }, output_tokens: 20 }), { input: 200, cached: 150, output: 20 }, 'ChatGPT');
  assert.deepEqual(normalizeUsage({ input_tokens: 200, cached_input_tokens: 150, output_tokens: 20 }), { input: 200, cached: 150, output: 20 }, 'Codex');
  assert.deepEqual(normalizeUsage({ input_tokens: 10, cache_read_input_tokens: 150, cache_creation_input_tokens: 40, output_tokens: 20 }), { input: 200, cached: 150, output: 20 }, 'Claude');
  for (const x of [null, undefined, {}, { input_tokens: 'x' }]) assert.equal(normalizeUsage(x), null);
});

test('today, last 30 days, busiest day, days used; old days are dropped', () => {
  const at = (n) => new Date(2026, 11, 19 - n, 23, 30);
  const u = (n) => ({ input_tokens: n, output_tokens: 0 });
  let log = {};
  for (const [days, n] of [[70, 9999], [29, 50], [30, 7777], [3, 400], [3, 100], [0, 20]]) log = addUsage(log, 'chatgpt', u(n), at(days));
  log = addUsage(log, 'codex', u(5), at(1));
  const s = summarizeUsage(log, at(0));
  assert.deepEqual(s.chatgpt, { today: 20, total: 570, cached: 0, peak: 500, peakDay: dayKey(at(3)), activeDays: 3 });
  assert.equal(s.codex.today, 0);
  assert.equal(s.codex.total, 5);
  assert.ok(!(dayKey(at(70)) in log.days), 'older than the log keeps');
  assert.deepEqual(summarizeUsage({}), {});
});

let dir;
let server;
let replies = [];
let mods;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icut-usage-'));
  server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const ev of replies.shift()) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.ICUT_USER_DATA = dir;
  process.env.ICUT_CHATGPT_API_BASE = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(
    path.join(dir, 'chatgpt-auth.json'),
    JSON.stringify({ account: { access_token: 'made-up', refresh_token: 'made-up', scopes: ['chatgpt.tokens.use.direct'], expires_in: 36000, saved_at: new Date().toISOString() } }),
  );
  mods = { ...(await import('../electron/chatgptAgent.mjs')), ...(await import('../electron/usageLog.mjs')) };
});
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const call = { type: 'function_call', call_id: 'c1', name: 'get_project_state', arguments: '{}' };
const done = (item, input, cached, output) => [
  { type: 'response.output_item.done', item },
  { type: 'response.completed', response: { usage: { input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: output } } },
];
const message = { type: 'message', content: [{ type: 'output_text', text: 'Done.' }] };
function turn(dispatch) {
  return new Promise((resolve) => {
    const events = [];
    const agent = new mods.ChatGptAgent({
      emit: (_c, ev) => (events.push(ev), ev.type === 'idle' && resolve(events)),
      getSettings: () => ({ chatgptModel: 'some-model' }),
      dispatch: () => dispatch(agent),
      onUsage: (u) => mods.recordUsage('chatgpt', u),
    });
    agent.send({ text: 'hi' });
  });
}

test('every request of a ChatGPT turn counts, also when the turn is stopped', async () => {
  replies = [done(call, 100, 0, 10), done(message, 200, 150, 20)];
  const ev = await turn(async () => ({ content: [{ type: 'text', text: 'state' }] }));
  assert.equal(ev.find((e) => e.type === 'result').ok, true, JSON.stringify(ev));
  assert.equal(mods.usageSummary().chatgpt.today, 330, 'both requests, not just the last');
  assert.equal(mods.usageSummary().chatgpt.cached, 150);

  replies = [done(call, 100, 0, 10)];
  const stopped = await turn(async (agent) => (agent.interrupt(), { content: [] }));
  assert.equal(stopped.find((e) => e.type === 'result').error, 'stopped');
  assert.equal(mods.usageSummary().chatgpt.today, 440);
  assert.ok(!fs.readFileSync(path.join(dir, 'usage.json'), 'utf8').includes('hi'), 'counts only, no messages');
});
