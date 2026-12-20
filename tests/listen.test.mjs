// listen_to_audio, the player volume, the Usage panel and the timeline's Split button. OpenAI is a local stand-in that records what it is sent: no real key, no real
// request. The end-to-end part runs the engine and a headless editor like e2e.test.mjs.
import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import { askAboutAudio, listenRange, requireListenKey, LISTEN_MODEL, MAX_LISTEN_S } from '../electron/listen.mjs';
import { ffmpegPath, findBrowser, makeFixtures, startStack } from './helpers.mjs';

const KEY = 'test-key-not-real';
let server;
let seen = [];
let reply;
const okReply = () => ({ status: 200, body: { output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'A steady tone from 0s.' }] }], usage: { input_tokens: 120, output_tokens: 9 } } });

before(async () => {
  server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(parts).toString()) });
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.ICUT_OPENAI_API_BASE = `http://127.0.0.1:${server.address().port}/v1`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  seen = [];
  reply = okReply();
});

const sentMp3 = () => {
  const part = seen[0].body.input[0].content.find((c) => c.type === 'input_audio');
  assert.match(part.audio_url, /^data:audio\/mpeg;base64,/);
  return Buffer.from(part.audio_url.split(',')[1], 'base64');
};
/** decode with FFmpeg: seconds, RMS and the dominant frequency (zero crossings; the fixtures are plain tones) */
function analyse(mp3) {
  const r = spawnSync(ffmpegPath(), ['-v', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '24000', '-f', 's16le', '-'], { input: mp3, maxBuffer: 64 << 20 });
  assert.equal(r.status, 0, String(r.stderr));
  const x = new Int16Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + r.stdout.length - (r.stdout.length % 2)));
  const mid = x.subarray(Math.floor(x.length * 0.25), Math.floor(x.length * 0.75));
  let cross = 0;
  let e = 0;
  for (let i = 1; i < mid.length; i++) {
    if (mid[i - 1] < 0 && mid[i] >= 0) cross++;
    e += (mid[i] / 32768) ** 2;
  }
  return { seconds: x.length / 24000, hz: cross / (mid.length / 24000), rms: Math.sqrt(e / mid.length) };
}
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

test('the request: audio part, question, model, nothing stored', async () => {
  const r = await askAboutAudio({ apiKey: KEY, mp3: Buffer.from('abc'), question: 'Any clicks?' });
  assert.equal(r.heard, 'A steady tone from 0s.');
  assert.deepEqual(r.usage, { input_tokens: 120, output_tokens: 9 });
  assert.equal(seen[0].url, '/v1/responses');
  assert.equal(seen[0].auth, `Bearer ${KEY}`);
  assert.equal(seen[0].body.model, LISTEN_MODEL);
  assert.equal(seen[0].body.store, false);
  assert.equal(sentMp3().toString(), 'abc');
  assert.equal(seen[0].body.input[0].content[1].text, 'Any clicks?');
});

test('failures say what to do, and never include the key', async () => {
  for (const [status, code, re] of [
    [401, 'invalid_api_key', /rejected the API key/],
    [429, 'insufficient_quota', /no credit/],
    [429, 'rate_limit_exceeded', /rate limit/],
    [404, 'model_not_found', /can't use gpt-6\.3-astra/],
    [400, 'audio_too_large', /shorter stretch/],
  ]) {
    reply = { status, body: { error: { code, message: 'x' } } };
    await assert.rejects(askAboutAudio({ apiKey: KEY, mp3: Buffer.from('a'), question: 'q' }), (e) => re.test(e.message) && !e.message.includes(KEY), code);
  }
  reply = { status: 200, body: { output: [] } };
  await assert.rejects(askAboutAudio({ apiKey: KEY, mp3: Buffer.from('a'), question: 'q' }), /no answer/);
  assert.throws(() => requireListenKey({}), /needs an OpenAI API key.*Nothing was sent/);
});

test('range: clamped, and too long is an error rather than a silent cut', () => {
  assert.deepEqual(listenRange({ start: -3, end: 99 }, 0, 30), { start: 0, end: 30 });
  assert.deepEqual(listenRange({ start: 10, end: 20 }, 0, 3600), { start: 10, end: 20 });
  assert.throws(() => listenRange({}, 0, MAX_LISTEN_S + 1), /at most/);
  assert.throws(() => listenRange({ start: 50 }, 0, 30), /Nothing to listen to/);
});

/** Chrome DevTools connection to the editor tab */
async function devtools(port) {
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(tabs.find((t) => t.type === 'page' && /127\.0\.0\.1|localhost/.test(t.url)).webSocketDebuggerUrl);
  await new Promise((r, j) => ws.once('open', r).once('error', j));
  let n = 0;
  const wait = new Map();
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    wait.get(m.id)?.(m);
    wait.delete(m.id);
  });
  const send = (method, params = {}) => new Promise((r) => (wait.set(++n, r), ws.send(JSON.stringify({ id: n, method, params }))));
  const run = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'page error');
    return r.result.result.value;
  };
  return { send, run, close: () => ws.close() };
}

describe('in the editor', { skip: !(ffmpegPath() && findBrowser()) && 'needs FFmpeg and a Chromium-based browser', timeout: 10 * 60_000 }, () => {
  let S;
  let call;
  let media;
  let page;
  let clipId;
  const debugPort = 9400 + Math.floor(Math.random() * 400);

  before(async () => {
    S = await startStack({ settings: { openaiApiKey: KEY }, debugPort });
    call = S.call;
    const dir = path.join(S.tmp, 'proj');
    fs.mkdirSync(dir, { recursive: true });
    const m = makeFixtures(dir);
    media = (await call('import_media', { paths: [path.join(m, 'footage1.mp4'), path.join(m, 'footage2.mp4'), path.join(m, 'photo.png')] })).imported;
    // 440 Hz at 0-6 s, 660 Hz at 6-10 s (from 3 s into the file)
    await call('add_clip', { media_id: media[0].id, start: 0, source_in: 0, source_out: 6 });
    await call('add_clip', { media_id: media[1].id, start: 6, source_in: 3, source_out: 7 });
    const st = await call('get_project_state', {});
    clipId = st.clips.find((c) => (c.media_id ?? c.media ?? c.mediaId) === media[1].id).id;
    page = await devtools(debugPort);
    const t0 = Date.now();
    while (!(await page.run(`!!document.querySelector('.transport .play')`))) {
      if (Date.now() - t0 > 20_000) throw new Error('The editor UI is not there: ' + (await page.run(`location.pathname + ' ' + document.body.innerText.slice(0, 400)`)));
      await new Promise((r) => setTimeout(r, 100));
    }
    await page.run(`document.querySelector('button[title^="Back to the open project"]')?.click()`); // the start page
  });
  after(async () => {
    page?.close();
    await S?.stop();
  });

  test('the timeline mix: the right stretch, as audible sound', async () => {
    const r = await call('listen_to_audio', { question: 'What is it?', start: 7, end: 9 });
    assert.equal(r.heard, 'A steady tone from 0s.');
    assert.deepEqual(r.range, [7, 9]);
    assert.match(r.times, /timeline time = 7 \+ t/);
    const a = analyse(sentMp3());
    near(a.seconds, 2, 0.15, 'length');
    near(a.hz, 660, 8, 'the second clip plays here');
    assert.ok(a.rms > 0.02, 'not silent');
  });

  test('a media item and a clip: source audio and how its times map', async () => {
    await call('listen_to_audio', { question: 'q', media_id: media[0].id, start: 1, end: 4 });
    near(analyse(sentMp3()).hz, 440, 8, 'media tone');
    seen = [];
    const r = await call('listen_to_audio', { question: 'q', clip_id: clipId });
    assert.deepEqual(r.source_range, [3, 7]);
    assert.match(r.times, /source time = 3 \+ t, timeline time = 6 \+ t/);
    const a = analyse(sentMp3());
    near(a.seconds, 4, 0.15, 'clip length');
    near(a.hz, 660, 8, 'clip tone');
  });

  test('nothing is sent for a still or a silent stretch', async () => {
    await assert.rejects(call('listen_to_audio', { question: 'q', media_id: media[2].id }), /has no audio/);
    await call('manage_tracks', { action: 'set', track: 'A1', muted: true });
    const r = await call('listen_to_audio', { question: 'q', start: 0, end: 2 });
    assert.equal(r.heard, null);
    assert.match(r.note, /silent/);
    await call('undo', {});
    assert.equal(seen.length, 0);
  });

  test('Usage: what was used shows next to the message box, with a way to the provider', async () => {
    await page.run(`document.querySelector('.usage-btn').click()`);
    const t0 = Date.now();
    while (!(await page.run(`!!document.querySelector('.usage-row[data-agent="listen"] dd')`))) {
      if (Date.now() - t0 > 10_000) throw new Error('no usage shown: ' + (await page.run(`document.querySelector('.usage-pop')?.innerText ?? 'closed'`)));
      await new Promise((r) => setTimeout(r, 50));
    }
    const r = await page.run(`(() => {
      const pop = document.querySelector('.usage-pop');
      const b = pop.getBoundingClientRect();
      const row = pop.querySelector('[data-agent="listen"]');
      return { today: row.querySelector('dd').textContent, link: row.querySelector('button').textContent, inside: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, first: pop.querySelector('.usage-row').dataset.agent };
    })()`);
    assert.equal(r.today, '387 tokens', 'three listens at 129 tokens; the refused and silent ones are not counted');
    assert.match(r.link, /OpenAI Platform/);
    assert.ok(r.inside, 'fits in the window');
    assert.equal(r.first, 'relay', 'the agent in use comes first');
    if (process.env.ICUT_TEST_SHOT) {
      const { result } = await page.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(process.env.ICUT_TEST_SHOT.replace(/\.png$/, '-usage.png'), Buffer.from(result.data, 'base64'));
    }
    await page.run(`document.querySelector('.usage-btn').click()`);
    assert.equal(await page.run(`!!document.querySelector('.usage-pop')`), false);
  });

  test('Split button: cuts the selected clip (and its sound) at the playhead, nothing else', async () => {
    const photo = await call('add_clip', { media_id: media[2].id, track: 'V2', start: 6, duration: 4 });
    const btn = `document.querySelector('.tl-tools [aria-label="Split"]')`;
    const clips = async () => (await call('get_project_state', {})).clips;
    const frame = () => page.run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
    await call('select_clips', { clip_ids: [] });
    await call('set_playhead', { time: 8 });
    await frame();
    assert.equal(await page.run(`${btn}.disabled`), true, 'nothing selected');
    await call('select_clips', { clip_ids: [clipId] });
    await call('set_playhead', { time: 2 });
    await frame();
    assert.equal(await page.run(`${btn}.disabled`), true, 'the playhead is not over the selected clip');
    await call('set_playhead', { time: 8 });
    await frame();
    assert.equal(await page.run(`${btn}.disabled`), false);
    const was = await clips();
    if (process.env.ICUT_TEST_SHOT) {
      const { result } = await page.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(process.env.ICUT_TEST_SHOT, Buffer.from(result.data, 'base64'));
    }
    await page.run(`${btn}.click()`);
    const now = await clips();
    const fresh = now.filter((c) => !was.some((w) => w.id === c.id));
    assert.equal(fresh.length, 2, `the picture and its sound: ${JSON.stringify(fresh)}`);
    for (const c of fresh) near(c.start, 8, 0.001, 'the new part starts at the playhead');
    const still = (l) => l.filter((c) => c.start < 6 || JSON.stringify(photo).includes('"' + c.id + '"')).map((c) => [c.id, c.start, c.duration]);
    assert.deepEqual(still(now), still(was), 'unselected clips are untouched');
    await call('undo', {});
    assert.equal((await clips()).length, was.length, 'one undo step');
    await call('undo', {});
  });

  test('player volume: changes what comes out of the speakers, not the meters or the mix', async () => {
    // tap whatever reaches the speakers, and the mix before the player volume
    await page.run(`(() => {
      const orig = AudioNode.prototype.connect;
      window.__tap = {};
      AudioNode.prototype.connect = function (to, ...rest) {
        const r = orig.call(this, to, ...rest);
        if (to instanceof AudioDestinationNode && !(this.context instanceof OfflineAudioContext)) {
          window.__tap.out = this.context.createAnalyser();
          orig.call(this, window.__tap.out);
        }
        if (to instanceof ChannelSplitterNode) {
          window.__tap.mix = this.context.createAnalyser();
          orig.call(this, window.__tap.mix);
        }
        return r;
      };
      window.__rms = (k) => { const a = window.__tap[k]; const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); return Math.sqrt(b.reduce((s, v) => s + v * v, 0) / b.length); };
      window.__vol = (v) => { const el = document.querySelector('.mon-vol input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    })()`);
    const before = await call('analyze_loudness', { start: 0, end: 5, per_second: false });
    /** play from the start at a slider value until the mix is heard, then measure both points */
    const at = (v) =>
      page.run(`(async () => {
        ${v === null ? '' : `window.__vol(${v});`}
        document.querySelector('.transport .play').click();
        const t0 = performance.now();
        while (!(window.__tap.mix && window.__rms('mix') > 0.02)) { if (performance.now() - t0 > 15000) throw new Error('no playback'); await new Promise((r) => setTimeout(r, 30)); }
        await new Promise((r) => setTimeout(r, 400));
        let out = 0, mix = 0;
        for (let i = 0; i < 10; i++) { out += window.__rms('out') / 10; mix += window.__rms('mix') / 10; await new Promise((r) => setTimeout(r, 40)); }
        document.querySelector('.transport .play').click();
        return { out, mix, label: document.querySelector('.mon-vol-pct').textContent };
      })()`);
    const home = () => call('set_playhead', { time: 0 });
    await home();
    const full = await at(null);
    assert.equal(full.label, '100%');
    near(full.out / full.mix, 1, 0.05, '100% is the mix as it is');
    await home();
    const half = await at(50);
    near(half.out / half.mix, 0.25, 0.03, '50% on the slider');
    near(half.mix, full.mix, full.mix * 0.05, 'the meters see the same mix');
    await home();
    const loud = await at(200);
    near(loud.out / loud.mix, 2, 0.1, '200%');
    await home();
    await page.run(`window.__vol(60); document.querySelector('.mon-vol button').click()`);
    const mute = await at(null);
    assert.ok(mute.out < 1e-4 && mute.mix > 0.02, `muted: ${JSON.stringify(mute)}`);
    assert.equal(mute.label, '0%');
    const after_ = await call('analyze_loudness', { start: 0, end: 5, per_second: false });
    assert.equal(after_.integrated_lufs, before.integrated_lufs, 'the mix that is exported is unchanged');
    await page.run(`document.querySelector('.mon-vol button').click()`);
    assert.equal(await page.run(`document.querySelector('.mon-vol-pct').textContent`), '60%', 'unmute goes back to the last volume');
    assert.deepEqual(await page.run(`JSON.parse(localStorage.getItem('icut-monitor-volume'))`), { volume: 0.6, muted: false }, 'remembered');
  });
});
