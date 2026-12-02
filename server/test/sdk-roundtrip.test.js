import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { init } from '../../sdk/src/index.js';
import { hashPassword } from '../src/admin.js';
import { testPool, reset, seed, listen, addExperiment } from './helpers.js';

// Both sides of C-002 and C-003: the real SDK against the real server and PostgreSQL.
const PASSWORD = 'test-only password';
const pool = testPool();
let app;
before(async () => {
  await reset(pool);
  await seed(pool);
  app = await listen(pool, { adminPasswordHash: await hashPassword(PASSWORD) });
});
after(async () => {
  await app?.close();
  await pool.end();
});

test('the SDK gets the configuration, then 304 on the next refresh', async () => {
  const ff = init({ sdkKey: 'key-a-dev', baseUrl: app.baseUrl });
  ff.identify('user-1', { country: 'RO' });
  assert.equal(ff.isEnabled('new-checkout'), false); // no configuration yet
  assert.equal(await ff.refresh(), 'updated');
  assert.equal(ff.isEnabled('new-checkout'), true); // rule country in [RO, MD]
  assert.equal(ff.getVariant('reserve-button-color'), 'blue'); // reserve-button-color + user-1 = bucket 40
  assert.equal(await ff.refresh(), 'not-modified');
});

test('an unknown key is an error for the SDK', async () => {
  const ff = init({ sdkKey: 'no-such-key', baseUrl: app.baseUrl });
  assert.equal(await ff.refresh(), 'error');
});

test('exposure, conversion and evaluations travel from the SDK to the database', async () => {
  await addExperiment(pool, 2, 1, 'reserve_click'); // reserve-button-color in A dev
  const ff = init({ sdkKey: 'key-a-dev', baseUrl: app.baseUrl });
  assert.equal(await ff.refresh(), 'updated');
  ff.identify('user-1');
  assert.equal(ff.getVariant('reserve-button-color'), 'blue'); // bucket 40, from a variant range
  ff.track('reserve_click');
  assert.equal(await ff.flush(), 'sent');
  const exposures = await pool.query('SELECT experiment_id, user_id, variant FROM exposures');
  assert.deepEqual(exposures.rows, [{ experiment_id: 1, user_id: 'user-1', variant: 'blue' }]);
  const conversions = await pool.query('SELECT experiment_id, user_id FROM conversions');
  assert.deepEqual(conversions.rows, [{ experiment_id: 1, user_id: 'user-1' }]);
  const evaluated = await pool.query('SELECT last_evaluated_at FROM flag_environments WHERE flag_id = 2 AND environment_id = 1');
  assert.ok(evaluated.rows[0].last_evaluated_at instanceof Date);
});

test('events sent with an unknown key are dropped', async () => {
  const ff = init({ sdkKey: 'no-such-key', baseUrl: app.baseUrl });
  ff.identify('user-1');
  ff.track('reserve_click');
  assert.equal(await ff.flush(), 'dropped');
});

// Both sides of C-006, with Node's EventSource (--experimental-eventsource in npm test).
test('connect() alone loads the configuration through the stream', async () => {
  assert.equal(typeof EventSource, 'function', 'run with --experimental-eventsource');
  const ff = init({ sdkKey: 'key-a-dev', baseUrl: app.baseUrl, storage: null });
  ff.identify('user-1', { country: 'RO' });
  ff.connect();
  try {
    for (let i = 0; i < 100 && !ff.isEnabled('new-checkout'); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(ff.isEnabled('new-checkout'), true); // version 7 arrived, refresh() fetched it
    assert.equal(ff.status(), 'ok');
  } finally {
    ff.close();
  }
});

// The DoD (README): a flag changed in the dashboard shows in the apps in under 2 s. The
// admin API write pushes the new version on the stream (C-006); the SDK refreshes and runs
// its onUpdate listeners (D-018). setInterval is mocked, so the 15 s tick cannot deliver
// it. Timed from just before the PATCH is sent to the listener seeing the new value.
test('a flag changed through the admin API reaches a connected SDK in under 2 s', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const login = await fetch(`${app.baseUrl}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(login.status, 204);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const ff = init({ sdkKey: 'key-a-dev', baseUrl: app.baseUrl, storage: null });
  ff.identify('user-1', { country: 'RO' });
  t.after(() => ff.close());
  let seenAt;
  ff.onUpdate(() => {
    if (!ff.isEnabled('new-checkout')) seenAt ??= performance.now();
  });
  ff.connect();
  for (let i = 0; i < 100 && !ff.isEnabled('new-checkout'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(ff.isEnabled('new-checkout'), true); // connected, version 7 loaded
  const start = performance.now();
  const res = await fetch(`${app.baseUrl}/admin/flags/new-checkout?env=dev`, {
    method: 'PATCH',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(res.status, 200);
  for (let i = 0; i < 100 && seenAt === undefined; i++) await new Promise((r) => setTimeout(r, 20));
  assert.notEqual(seenAt, undefined, 'the SDK never saw the change');
  const ms = seenAt - start;
  t.diagnostic(`admin write → SDK update: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 2000, `${ms} ms`);
});
