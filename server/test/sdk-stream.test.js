import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { hashPassword } from '../src/admin.js';
import { testPool, reset, seed, listen } from './helpers.js';

// GET /sdk/stream (C-006) against a real PostgreSQL (TEST_DATABASE_URL): "version N" on
// connect and every 15 s while a stream of that environment is open. setInterval is
// mocked where the 15 s matter; the app is started after, so its timers are the mocked ones.
const pool = testPool();
before(async () => {
  await reset(pool);
});
beforeEach(async () => {
  await reset(pool);
  await seed(pool);
});
after(async () => {
  await pool.end();
});

async function start(t) {
  const app = await listen(pool);
  t.after(app.close);
  return app;
}

// Opens a stream; next() resolves with the next whole message ("event: …\ndata: …").
async function openStream(baseUrl, key) {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/sdk/stream?key=${encodeURIComponent(key)}`, { signal: controller.signal });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function next() {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('stream ended');
      buffer += value;
    }
    const end = buffer.indexOf('\n\n');
    const message = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    return message;
  }
  const close = () => controller.abort();
  return { res, next, close };
}

const version = (n) => `event: version\ndata: ${n}`;
const settle = () => delay(50); // real time, for the server and PostgreSQL to answer

test('no key → 400; an unknown key → 404, without a stream', async (t) => {
  const app = await start(t);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream`)).status, 400);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream?key=`)).status, 400);
  const unknown = await fetch(`${app.baseUrl}/sdk/stream?key=no-such-key`);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get('content-type'), null);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream?key=a%00b`)).status, 404);
});

test('a known key → 200 text/event-stream, no-cache, CORS, and the current version at once', async (t) => {
  const app = await start(t);
  const s = await openStream(app.baseUrl, 'key-a-dev');
  t.after(s.close);
  assert.equal(s.res.status, 200);
  assert.match(s.res.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(s.res.headers.get('cache-control'), 'no-cache');
  assert.equal(s.res.headers.get('access-control-allow-origin'), '*');
  assert.equal(await s.next(), version(7));
});

test('every 15 s the stream sends the environment version; only its own environment', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const app = await start(t);
  const a = await openStream(app.baseUrl, 'key-a-dev');
  const b = await openStream(app.baseUrl, 'key-b-dev');
  t.after(a.close);
  t.after(b.close);
  assert.equal(await a.next(), version(7));
  assert.equal(await b.next(), version(1));
  await pool.query('UPDATE environments SET config_version = 8 WHERE id = 1');
  let early = false;
  const pending = a.next().then((m) => ((early = true), m));
  t.mock.timers.tick(14999);
  await settle();
  assert.equal(early, false);
  t.mock.timers.tick(1);
  assert.equal(await pending, version(8));
  assert.equal(await b.next(), version(1));
  t.mock.timers.tick(15000);
  assert.equal(await a.next(), version(8));
});

test('two streams of one environment both get the version', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const app = await start(t);
  const s1 = await openStream(app.baseUrl, 'key-a-dev');
  const s2 = await openStream(app.baseUrl, 'key-a-dev');
  t.after(s1.close);
  t.after(s2.close);
  await s1.next();
  await s2.next();
  t.mock.timers.tick(15000);
  assert.equal(await s1.next(), version(7));
  assert.equal(await s2.next(), version(7));
});

test('when the last stream of an environment closes, its timer stops', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const app = await start(t);
  const s1 = await openStream(app.baseUrl, 'key-a-dev');
  const s2 = await openStream(app.baseUrl, 'key-a-dev');
  await s1.next();
  await s2.next();
  const queries = t.mock.method(pool, 'query');
  s1.close();
  await settle();
  t.mock.timers.tick(15000);
  assert.equal(await s2.next(), version(7)); // one stream left: still ticking
  assert.equal(queries.mock.callCount(), 1);
  s2.close();
  await settle();
  t.mock.timers.tick(15000);
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(queries.mock.callCount(), 1);
});

test('a database error on a tick skips that tick; the stream stays open', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const app = await start(t);
  const s = await openStream(app.baseUrl, 'key-a-dev');
  t.after(s.close);
  await s.next();
  const errors = t.mock.method(console, 'error', () => {});
  const query = pool.query.bind(pool);
  const failing = t.mock.method(pool, 'query', async () => {
    throw new Error('connection lost');
  });
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(errors.mock.callCount(), 1);
  failing.mock.mockImplementation(query);
  t.mock.timers.tick(15000);
  assert.equal(await s.next(), version(7));
});

// The cap (C-006, Q-037): 200 open streams in total, across environments; then 503.
const MAX_STREAMS = 200;

async function openMany(t, baseUrl, n) {
  const streams = [];
  t.after(() => streams.forEach((s) => s.close()));
  for (let i = 0; i < n; i++) {
    const s = await openStream(baseUrl, i % 2 === 0 ? 'key-a-dev' : 'key-b-dev');
    assert.equal(s.res.status, 200, `stream ${i + 1}`);
    streams.push(s);
  }
  return streams;
}

test('with 200 streams open, the next one → 503 without a body; another closing frees a slot', async (t) => {
  const app = await start(t);
  const streams = await openMany(t, app.baseUrl, MAX_STREAMS);
  const refused = await fetch(`${app.baseUrl}/sdk/stream?key=key-a-dev`);
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get('content-type'), null);
  assert.equal(await refused.text(), '');
  streams[0].close();
  await settle();
  const s = await openStream(app.baseUrl, 'key-b-dev');
  t.after(s.close);
  assert.equal(s.res.status, 200);
  assert.equal(await s.next(), version(1));
});

test('400, 404 and 503 answers do not count; at the cap, 400 and 404 still come first', async (t) => {
  const app = await start(t);
  const streams = await openMany(t, app.baseUrl, MAX_STREAMS - 1);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream`)).status, 400);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream?key=no-such-key`)).status, 404);
  streams.push(await openStream(app.baseUrl, 'key-a-dev')); // the 200th
  assert.equal(streams.at(-1).res.status, 200);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream`)).status, 400);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream?key=no-such-key`)).status, 404);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream?key=key-a-dev`)).status, 503);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream?key=key-a-dev`)).status, 503);
  streams[0].close();
  await settle();
  const s = await openStream(app.baseUrl, 'key-a-dev'); // the two 503s took no slot
  t.after(s.close);
  assert.equal(s.res.status, 200);
  assert.equal((await fetch(`${app.baseUrl}/sdk/stream?key=key-a-dev`)).status, 503);
});

// What the SDK relies on (D-018): Node's EventSource turns a 503 into "error" and does
// not reconnect by itself, so the SDK's own reconnect and failure count apply.
test('at the cap, an EventSource gets "error" and stays closed', { timeout: 20000 }, async (t) => {
  assert.equal(typeof EventSource, 'function', 'run with --experimental-eventsource');
  const app = await start(t);
  await openMany(t, app.baseUrl, MAX_STREAMS);
  const es = new EventSource(`${app.baseUrl}/sdk/stream?key=key-a-dev`);
  t.after(() => es.close());
  let opened = false;
  es.addEventListener('open', () => (opened = true));
  await new Promise((resolve) => es.addEventListener('error', resolve, { once: true }));
  await settle();
  assert.equal(opened, false);
  assert.equal(es.readyState, EventSource.CLOSED);
});

// The push (C-006): an admin write that raises an environment's version sends it at once
// to that environment's open streams. setInterval is mocked, so the 15 s tick cannot be
// the sender; within() fails a message that does not come in real time.
const PASSWORD = 'test-only password';
let passwordHash;

async function startAdmin(t) {
  passwordHash ??= await hashPassword(PASSWORD);
  const app = await listen(pool, { adminPasswordHash: passwordHash });
  t.after(app.close);
  const res = await fetch(`${app.baseUrl}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(res.status, 204);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const patch = (key, env, body) =>
    fetch(`${app.baseUrl}/admin/flags/${encodeURIComponent(key)}?env=${env}`, {
      method: 'PATCH',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { ...app, patch };
}

const within = (promise, ms = 1000) =>
  Promise.race([promise, delay(ms).then(() => Promise.reject(new Error(`no message within ${ms} ms`)))]);

test('a PATCH that raises the version sends it at once to every stream of that environment only', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const app = await startAdmin(t);
  const a1 = await openStream(app.baseUrl, 'key-a-dev');
  const a2 = await openStream(app.baseUrl, 'key-a-dev');
  const prod = await openStream(app.baseUrl, 'key-a-prod');
  for (const s of [a1, a2, prod]) t.after(s.close);
  assert.equal(await a1.next(), version(7));
  assert.equal(await a2.next(), version(7));
  assert.equal(await prod.next(), version(3));
  const res = await app.patch('new-checkout', 'dev', { enabled: false });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).version, 8);
  assert.equal(await within(a1.next()), version(8));
  assert.equal(await within(a2.next()), version(8));
  let early = false;
  const pending = prod.next().then((m) => ((early = true), m));
  await settle();
  assert.equal(early, false); // no push to prod
  t.mock.timers.tick(15000);
  assert.equal(await pending, version(3)); // the tick's
});

test('a PATCH that changes nothing, or fails, sends nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const app = await startAdmin(t);
  const s = await openStream(app.baseUrl, 'key-a-dev');
  t.after(s.close);
  assert.equal(await s.next(), version(7));
  assert.equal((await app.patch('new-checkout', 'dev', { enabled: true })).status, 200); // already on
  assert.equal((await app.patch('no-such-flag', 'dev', { enabled: false })).status, 404);
  assert.equal((await app.patch('reserve-button-color', 'dev', { rollout: 50 })).status, 400);
  let early = false;
  const pending = s.next().then((m) => ((early = true), m));
  await settle();
  assert.equal(early, false);
  t.mock.timers.tick(15000);
  assert.equal(await pending, version(7)); // the tick's, still 7
});

test('a PATCH {rules} that changes the list sends the new version at once (C-007, DS-web2-flag-detail)', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const app = await startAdmin(t);
  const s = await openStream(app.baseUrl, 'key-a-dev');
  t.after(s.close);
  assert.equal(await s.next(), version(7));
  const res = await app.patch('new-checkout', 'dev', { rules: [] });
  assert.equal(res.status, 200);
  assert.equal(await within(s.next()), version(8));
});

test('a PATCH {rules} that changes nothing, or is invalid, sends nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const app = await startAdmin(t);
  const s = await openStream(app.baseUrl, 'key-a-dev');
  t.after(s.close);
  assert.equal(await s.next(), version(7));
  const same = [{ attribute: 'country', operator: 'in', values: ['RO', 'MD'], serve: true }];
  assert.equal((await app.patch('new-checkout', 'dev', { rules: same })).status, 200); // already so
  assert.equal((await app.patch('new-checkout', 'dev', { rules: [{ attribute: 'a', operator: 'contains', value: 'x', serve: true }] })).status, 400);
  let early = false;
  const pending = s.next().then((m) => ((early = true), m));
  await settle();
  assert.equal(early, false);
  t.mock.timers.tick(15000);
  assert.equal(await pending, version(7)); // the tick's, still 7
});
