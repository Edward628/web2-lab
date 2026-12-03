import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword } from '../src/admin.js';
import { testPool, reset, seed, listen } from './helpers.js';

// One flag with its targeting rules, and PATCH {rules} (C-007, DS-web2-flag-detail): the whole
// list is replaced (add, remove and reorder are each one PATCH, D-024), in one transaction with
// the config_version bump and an audit row `rules` (D-010, D-020). Fixtures: helpers.js
// (project A: dev v7 with new-checkout (1 rule) and reserve-button-color (1 rule), prod v3).
const PASSWORD = 'test-only password';
const pool = testPool();
let app;
let cookie;
before(async () => {
  await reset(pool);
  app = await listen(pool, { adminPasswordHash: await hashPassword(PASSWORD) });
});
beforeEach(async () => {
  await reset(pool);
  await seed(pool);
  const res = await fetch(`${app.baseUrl}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(res.status, 204);
  cookie = res.headers.get('set-cookie').split(';')[0];
});
after(async () => {
  await app?.close();
  await pool.end();
});

const getFlag = (key, env, headers = { Cookie: cookie }) =>
  fetch(`${app.baseUrl}/admin/flags/${encodeURIComponent(key)}${env === undefined ? '' : `?env=${env}`}`, { headers });
const patch = (key, env, body) =>
  fetch(`${app.baseUrl}/admin/flags/${encodeURIComponent(key)}?env=${env}`, {
    method: 'PATCH',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const version = async (environmentId) =>
  (await pool.query('SELECT config_version FROM environments WHERE id = $1', [environmentId])).rows[0].config_version;
const storedRules = async (flagId, environmentId) =>
  (await pool.query('SELECT rules FROM flag_environments WHERE flag_id = $1 AND environment_id = $2', [flagId, environmentId])).rows[0].rules;
const audit = async () =>
  (await pool.query('SELECT environment_id, flag_id, action, before, after, config_version FROM audit_log ORDER BY id')).rows;
const listed = async (env, key) =>
  (await (await fetch(`${app.baseUrl}/admin/flags?env=${env}`, { headers: { Cookie: cookie } })).json()).flags.find((f) => f.key === key);

const countryRule = { attribute: 'country', operator: 'in', values: ['RO', 'MD'], serve: true };
const emailRule = { attribute: 'email', operator: 'endsWith', value: '@firma.ro', serve: true };
const planRule = { attribute: 'plan', operator: 'equals', value: 'premium', serve: false };

// --- GET one flag --------------------------------------------------------------------

test('GET /admin/flags/<key> returns the flag as in the list, plus its rules in order, with the version', async () => {
  const res = await getFlag('new-checkout', 'dev');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  const body = await res.json();
  assert.deepEqual(body, {
    project: { id: 1, name: 'A' },
    environment: 'dev',
    version: 7,
    flag: { ...(await listed('dev', 'new-checkout')), rules: [countryRule] },
  });

  const multi = await (await getFlag('reserve-button-color', 'dev')).json();
  assert.deepEqual(multi.flag.rules, [{ attribute: 'plan', operator: 'equals', value: 'beta', serve: 'green' }]);
  const prod = await (await getFlag('new-checkout', 'prod')).json();
  assert.equal(prod.version, 3);
  assert.deepEqual(prod.flag.rules, []);
});

test('GET one flag: a bad env gets 400; no row in that env, another project, unknown or NUL key gets 404', async () => {
  for (const env of [undefined, '', 'staging', 'PROD']) {
    assert.equal((await getFlag('new-checkout', env)).status, 400, String(env));
  }
  assert.equal((await getFlag('reserve-button-color', 'prod')).status, 404);
  assert.equal((await getFlag('other-project-flag', 'dev')).status, 404);
  assert.equal((await getFlag('no-such-flag', 'dev')).status, 404);
  assert.equal((await getFlag('bad\u0000key', 'dev')).status, 404);
});

test('GET one flag with no project, or no such environment, gets 404; without a session 401', async () => {
  assert.equal((await getFlag('new-checkout', 'dev', {})).status, 401);
  await pool.query(`DELETE FROM flag_environments WHERE environment_id = 2; DELETE FROM sdk_keys WHERE environment_id = 2;
                    DELETE FROM environments WHERE id = 2`);
  assert.equal((await getFlag('new-checkout', 'prod')).status, 404);
  await pool.query('TRUNCATE projects RESTART IDENTITY CASCADE');
  assert.equal((await getFlag('new-checkout', 'dev')).status, 404);
});

test('GET one flag: a database error gets 500', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(pool, 'connect', async () => {
    throw new Error('database down');
  });
  assert.equal((await getFlag('new-checkout', 'dev')).status, 500);
});

// --- PATCH {rules} -------------------------------------------------------------------

test('PATCH {rules} stores the list in order, bumps the version once, audits and changes the SDK config', async () => {
  const rules = [countryRule, emailRule, planRule];
  const res = await patch('new-checkout', 'dev', { rules });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.version, 8);
  assert.equal(body.flag.ruleCount, 3);
  assert.equal(body.flag.rules, undefined); // as in the list (C-007)
  assert.deepEqual(body.flag, await listed('dev', 'new-checkout'));
  assert.deepEqual(await storedRules(1, 1), rules);
  assert.equal(await version(1), 8);
  assert.deepEqual(await audit(), [
    { environment_id: 1, flag_id: 1, action: 'rules', before: { rules: [countryRule] }, after: { rules }, config_version: 8 },
  ]);

  const config = await (await fetch(`${app.baseUrl}/sdk/config?key=key-a-dev`)).json();
  assert.equal(config.version, 8);
  assert.deepEqual(config.flags['new-checkout'].rules, rules);
  // The rest of the flag is untouched.
  assert.equal(config.flags['new-checkout'].enabled, true);
  assert.deepEqual(config.flags['new-checkout'].variants, [{ value: true, from: 0, to: 30 }]);
  assert.deepEqual((await (await getFlag('new-checkout', 'dev')).json()).flag.rules, rules);
});

test('add, remove and reorder are each one PATCH: one version and one audit row each', async () => {
  const steps = [
    [countryRule, emailRule], // add at the end (D-023)
    [emailRule, countryRule], // reorder
    [emailRule], // remove
    [], // remove the last one
  ];
  let before = [countryRule];
  for (const [i, rules] of steps.entries()) {
    const res = await patch('new-checkout', 'dev', { rules });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).version, 8 + i);
    assert.deepEqual(await storedRules(1, 1), rules);
    const rows = await audit();
    assert.equal(rows.length, i + 1);
    assert.deepEqual(rows.at(-1).before, { rules: before });
    assert.deepEqual(rows.at(-1).after, { rules });
    before = rules;
  }
  assert.equal(await version(2), 3); // prod untouched
});

test('the same list again is a no-op: 200 with the current version, no bump, no audit row', async () => {
  const res = await patch('new-checkout', 'dev', { rules: [{ serve: true, values: ['RO', 'MD'], operator: 'in', attribute: 'country' }] });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).version, 7);
  assert.equal(await version(1), 7);
  assert.deepEqual(await audit(), []);
});

test('rules on a multivariate flag serve its default or a variant value', async () => {
  const rules = [
    { attribute: 'plan', operator: 'equals', value: 'staff', serve: 'green' },
    { attribute: 'email', operator: 'endsWith', value: '@x.ro', serve: 'blue' },
  ];
  const res = await patch('reserve-button-color', 'dev', { rules });
  assert.equal(res.status, 200);
  assert.deepEqual(await storedRules(2, 1), rules);
  for (const serve of ['red', true, 'Green', null]) {
    const bad = await patch('reserve-button-color', 'dev', { rules: [{ attribute: 'plan', operator: 'equals', value: 'x', serve }] });
    assert.equal(bad.status, 400, JSON.stringify(serve));
  }
  assert.deepEqual(await storedRules(2, 1), rules);
});

test('the limits: 20 rules, 256 characters, 100 values in an `in` rule', async () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ attribute: 'plan', operator: 'equals', value: `p${i}`, serve: true }));
  const long = 'x'.repeat(256);
  const values = Array.from({ length: 100 }, (_, i) => `v${i}`);
  for (const rules of [
    many(20),
    [{ attribute: long, operator: 'equals', value: long, serve: true }],
    [{ attribute: 'a', operator: 'endsWith', value: long, serve: true }],
    [{ attribute: 'a', operator: 'in', values, serve: true }],
    [{ attribute: 'a', operator: 'in', values: [long, ''], serve: true }],
    [{ attribute: 'a', operator: 'equals', value: '', serve: false }],
  ]) {
    assert.equal((await patch('new-checkout', 'dev', { rules })).status, 200, JSON.stringify(rules).slice(0, 80));
  }
  const tooLong = 'x'.repeat(257);
  for (const rules of [
    many(21),
    [{ attribute: tooLong, operator: 'equals', value: 'a', serve: true }],
    [{ attribute: 'a', operator: 'equals', value: tooLong, serve: true }],
    [{ attribute: 'a', operator: 'endsWith', value: tooLong, serve: true }],
    [{ attribute: 'a', operator: 'in', values: [...values, 'v100'], serve: true }],
    [{ attribute: 'a', operator: 'in', values: [tooLong], serve: true }],
  ]) {
    assert.equal((await patch('new-checkout', 'dev', { rules })).status, 400, JSON.stringify(rules).slice(0, 80));
  }
});

test('an invalid rule list gets 400 and changes nothing', async () => {
  const ok = { attribute: 'plan', operator: 'equals', value: 'premium', serve: true };
  for (const body of [
    { rules: null },
    { rules: {} },
    { rules: 'none' },
    { rules: [null] },
    { rules: [[]] },
    { rules: [ok, 'x'] },
    { rules: [], enabled: true },
    { rules: [{ ...ok, operator: 'contains' }] },
    { rules: [{ ...ok, operator: 'EQUALS' }] },
    { rules: [{ ...ok, extra: 1 }] },
    { rules: [{ attribute: 'plan', operator: 'equals', serve: true }] }, // no value
    { rules: [{ attribute: 'plan', operator: 'equals', value: 'a' }] }, // no serve
    { rules: [{ operator: 'equals', value: 'a', serve: true }] }, // no attribute
    { rules: [{ ...ok, attribute: '' }] },
    { rules: [{ ...ok, attribute: 7 }] },
    { rules: [{ ...ok, value: 7 }] }, // text only
    { rules: [{ ...ok, value: true }] },
    { rules: [{ ...ok, value: null }] },
    { rules: [{ ...ok, values: ['a'] }] }, // equals with values
    { rules: [{ attribute: 'a', operator: 'in', value: 'a', serve: true }] }, // in with value
    { rules: [{ attribute: 'a', operator: 'in', values: [], serve: true }] },
    { rules: [{ attribute: 'a', operator: 'in', values: 'RO', serve: true }] },
    { rules: [{ attribute: 'a', operator: 'in', values: ['RO', 1], serve: true }] },
    { rules: [{ attribute: 'a', operator: 'endsWith', value: '', serve: true }] },
    { rules: [{ ...ok, attribute: 'pl\u0000an' }] },
    { rules: [{ ...ok, value: 'a\u0000' }] },
    { rules: [{ attribute: 'a', operator: 'in', values: ['\u0000'], serve: true }] },
    { rules: [{ ...ok, serve: 'true' }] }, // boolean flag: true or false only
    { rules: [{ ...ok, serve: 1 }] },
    { rules: [{ ...ok, serve: null }] },
  ]) {
    assert.equal((await patch('new-checkout', 'dev', body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await storedRules(1, 1), [countryRule]);
  assert.equal(await version(1), 7);
  assert.deepEqual(await audit(), []);
});

test('PATCH {rules}: a flag with no row in that environment, of another project, or unknown gets 404', async () => {
  for (const key of ['other-project-flag', 'no-such-flag', 'bad\u0000key']) {
    assert.equal((await patch(key, 'dev', { rules: [] })).status, 404, key);
  }
  assert.equal((await patch('reserve-button-color', 'prod', { rules: [] })).status, 404);
  assert.deepEqual(await audit(), []);
});

test('PATCH {rules}: a database error inside the write gets 500 and rolls everything back', async (t) => {
  t.mock.method(console, 'error', () => {});
  await pool.query(`ALTER TABLE audit_log ADD CONSTRAINT test_fail_audit CHECK (action = 'none') NOT VALID`);
  try {
    assert.equal((await patch('new-checkout', 'dev', { rules: [] })).status, 500);
  } finally {
    await pool.query('ALTER TABLE audit_log DROP CONSTRAINT test_fail_audit');
  }
  assert.deepEqual(await storedRules(1, 1), [countryRule]);
  assert.equal(await version(1), 7);
  assert.deepEqual(await audit(), []);
});

test('GET /admin/audit lists a rules change with its before and after', async () => {
  await patch('new-checkout', 'dev', { rules: [] });
  const body = await (await fetch(`${app.baseUrl}/admin/audit?env=dev`, { headers: { Cookie: cookie } })).json();
  assert.equal(body.entries.length, 1);
  assert.equal(body.entries[0].action, 'rules');
  assert.deepEqual(body.entries[0].before, { rules: [countryRule] });
  assert.deepEqual(body.entries[0].after, { rules: [] });
  assert.equal(body.entries[0].configVersion, 8);
});
