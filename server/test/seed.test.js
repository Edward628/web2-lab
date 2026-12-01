import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { isValidConfig } from '../../sdk/src/validate.js';
import { seedParkingLot } from '../src/seed.js';
import { testPool, reset, listen } from './helpers.js';

// The ParkingLot seed: the project, dev / prod, one SDK key each (128 random bits,
// Q-029), the reserve-button-color experiment (blue / green 50/50, reserve_click) and
// three boolean demo flags, added to an existing ParkingLot too (D-010: version + 1).
const pool = testPool();
let app;
before(async () => {
  await reset(pool);
  app = await listen(pool);
});
beforeEach(() => reset(pool));
after(async () => {
  await app?.close();
  await pool.end();
});

const reserveButtonColor = {
  type: 'multivariate',
  enabled: true,
  default: 'blue',
  rules: [],
  variants: [
    { value: 'blue', from: 0, to: 50 },
    { value: 'green', from: 50, to: 100 },
  ],
  experiment: true,
};

const boolean = (enabled, rollout) => ({
  type: 'boolean',
  enabled,
  default: false,
  rules: [],
  variants: [{ value: true, from: 0, to: rollout }],
});
const demoFlags = {
  'new-checkout': boolean(true, 30),
  'dark-mode': boolean(false, 100),
  'parking-recommendations': boolean(true, 100),
};
const DEMO_KEYS = Object.keys(demoFlags);

// ParkingLot as the seed left it before the demo flags: seed, then remove them.
async function oldSeed() {
  const keys = await seedParkingLot(pool);
  await pool.query(
    'DELETE FROM flag_environments WHERE flag_id IN (SELECT id FROM flags WHERE key = ANY($1))',
    [DEMO_KEYS],
  );
  await pool.query('DELETE FROM flags WHERE key = ANY($1)', [DEMO_KEYS]);
  await pool.query('UPDATE environments SET config_version = 1');
  return keys;
}
const versions = async () =>
  (await pool.query('SELECT name, config_version FROM environments ORDER BY name')).rows;
const configOf = async (key) => (await fetch(`${app.baseUrl}/sdk/config?key=${key}`)).json();
const reserveRows = async () =>
  (
    await pool.query(
      `SELECT fe.*, x.metric, x.created_at AS experiment_created_at
         FROM flag_environments fe
         JOIN flags f ON f.id = fe.flag_id
         JOIN experiments x ON x.flag_id = fe.flag_id AND x.environment_id = fe.environment_id
        WHERE f.key = 'reserve-button-color'
        ORDER BY fe.environment_id`,
    )
  ).rows;

test('creates ParkingLot with dev and prod at version 1, one 32-hex key each, and the experiment', async () => {
  const keys = await seedParkingLot(pool);
  assert.match(keys.dev, /^[0-9a-f]{32}$/);
  assert.match(keys.prod, /^[0-9a-f]{32}$/);
  assert.notEqual(keys.dev, keys.prod);

  const projects = (await pool.query('SELECT name FROM projects')).rows;
  assert.deepEqual(projects, [{ name: 'ParkingLot' }]);
  const envs = (await pool.query('SELECT name, config_version FROM environments ORDER BY name')).rows;
  assert.deepEqual(envs, [
    { name: 'dev', config_version: 1 },
    { name: 'prod', config_version: 1 },
  ]);
  const experiments = (
    await pool.query(
      `SELECT f.key, e.name AS env, x.metric
         FROM experiments x JOIN flags f ON f.id = x.flag_id JOIN environments e ON e.id = x.environment_id
        ORDER BY e.name`,
    )
  ).rows;
  assert.deepEqual(experiments, [
    { key: 'reserve-button-color', env: 'dev', metric: 'reserve_click' },
    { key: 'reserve-button-color', env: 'prod', metric: 'reserve_click' },
  ]);

  for (const [name, key] of Object.entries(keys)) {
    const res = await fetch(`${app.baseUrl}/sdk/config?key=${key}`);
    assert.equal(res.status, 200, name);
    const body = await res.json();
    assert.deepEqual(body, { version: 1, flags: { 'reserve-button-color': reserveButtonColor, ...demoFlags } }, name);
    assert.equal(isValidConfig(body), true);
  }
});

test('a second run changes nothing and returns the same keys', async () => {
  const first = await seedParkingLot(pool);
  const tables = ['projects', 'environments', 'sdk_keys', 'flags', 'flag_environments', 'experiments'];
  const snapshot = async () => {
    const out = {};
    for (const t of tables) out[t] = (await pool.query(`SELECT * FROM ${t} ORDER BY 1, 2`)).rows;
    return out;
  };
  const before = await snapshot();
  const second = await seedParkingLot(pool);
  assert.deepEqual(second, first);
  assert.deepEqual(await snapshot(), before);
});

test('two seeds at the same time create one project and return the same keys (review S5)', async () => {
  const [a, b] = await Promise.all([seedParkingLot(pool), seedParkingLot(pool)]);
  assert.deepEqual(a, b);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM projects')).rows[0].n, 1);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM sdk_keys')).rows[0].n, 2);
});

test('an existing ParkingLot without the demo flags gets them once, version + 1, reserve-button-color untouched', async () => {
  const keys = await oldSeed();
  const reserveBefore = await reserveRows();
  assert.deepEqual(await seedParkingLot(pool), keys);
  assert.deepEqual(await versions(), [
    { name: 'dev', config_version: 2 },
    { name: 'prod', config_version: 2 },
  ]);
  assert.deepEqual(await reserveRows(), reserveBefore);
  for (const [name, key] of Object.entries(keys)) {
    const body = await configOf(key);
    assert.deepEqual(body, { version: 2, flags: { 'reserve-button-color': reserveButtonColor, ...demoFlags } }, name);
    assert.equal(isValidConfig(body), true);
  }
});

test('a demo flag changed after the seed is kept by the next run, and the version stays', async () => {
  const keys = await seedParkingLot(pool);
  await pool.query(
    `UPDATE flag_environments SET enabled = true
      WHERE flag_id = (SELECT id FROM flags WHERE key = 'dark-mode')`,
  );
  await seedParkingLot(pool);
  assert.deepEqual(await versions(), [
    { name: 'dev', config_version: 1 },
    { name: 'prod', config_version: 1 },
  ]);
  for (const key of Object.values(keys)) {
    assert.equal((await configOf(key)).flags['dark-mode'].enabled, true);
  }
});

test('two seeds at the same time on an existing ParkingLot add each demo flag once and bump the version once', async () => {
  await oldSeed();
  await Promise.all([seedParkingLot(pool), seedParkingLot(pool)]);
  const flags = (await pool.query('SELECT key FROM flags ORDER BY key')).rows.map((r) => r.key);
  assert.deepEqual(flags, ['dark-mode', 'new-checkout', 'parking-recommendations', 'reserve-button-color']);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM flag_environments')).rows[0].n, 8);
  assert.deepEqual(await versions(), [
    { name: 'dev', config_version: 2 },
    { name: 'prod', config_version: 2 },
  ]);
});

test('the seed writes no audit rows (D-022: seeded flags have no audit date)', async () => {
  await seedParkingLot(pool);
  await oldSeed();
  await seedParkingLot(pool);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n, 0);
});

test('project names are unique (review S5)', async () => {
  await pool.query(`INSERT INTO projects (name) VALUES ('Same')`);
  await assert.rejects(pool.query(`INSERT INTO projects (name) VALUES ('Same')`), { code: '23505' });
});
