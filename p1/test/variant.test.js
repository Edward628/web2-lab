import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstVariant, liveVariant } from '../src/variant.js';

const settle = () => new Promise((r) => setImmediate(r));

// A stand-in SDK client: refresh() resolves when the test calls answer().
function fakeClient(value) {
  let answer;
  const reads = [];
  const ff = {
    refresh: () => new Promise((r) => (answer = r)),
    getVariant: (key) => {
      reads.push(key);
      return value;
    },
  };
  return { ff, reads, answer: (r = 'updated') => answer(r) };
}

test('a refresh within 5 s reads the variant once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = fakeClient('green');
  const p = firstVariant(c.ff, 'reserve-button-color');
  t.mock.timers.tick(4999);
  c.answer();
  assert.equal(await p, 'green');
  assert.deepEqual(c.reads, ['reserve-button-color']);
});

test('a failed refresh still reads the variant (the SDK falls back to the control)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = fakeClient(null);
  const p = firstVariant(c.ff, 'reserve-button-color');
  c.answer('error');
  assert.equal(await p, 'blue');
  assert.deepEqual(c.reads, ['reserve-button-color']);
});

test('no answer in 5 s: the control, without reading the variant (no exposure)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = fakeClient('green');
  let result;
  firstVariant(c.ff, 'reserve-button-color').then((r) => (result = r));
  t.mock.timers.tick(4999);
  await settle();
  assert.equal(result, undefined);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(result, 'blue');
  assert.deepEqual(c.reads, []);
});

test('a config that arrives after the 5 s is not read on this page load', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = fakeClient('green');
  const p = firstVariant(c.ff, 'reserve-button-color');
  t.mock.timers.tick(5000);
  assert.equal(await p, 'blue');
  c.answer();
  await settle();
  assert.deepEqual(c.reads, []);
});

// liveVariant (D-013): on time, the first read, then connect() and a re-read after each
// configuration update; late, connect() too, but the variant is never read on this load.
function liveClient(value) {
  const c = fakeClient(value);
  c.listeners = [];
  c.connects = 0;
  c.ff.onUpdate = (fn) => c.listeners.push(fn);
  c.ff.connect = () => (c.connects += 1);
  c.update = (next) => {
    value = next;
    c.ff.getVariant = (key) => (c.reads.push(key), value);
    for (const fn of c.listeners) fn();
  };
  return c;
}

test('on time: the first variant, then connect() once; each update re-reads and applies it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = liveClient('green');
  const applied = [];
  const p = liveVariant(c.ff, 'reserve-button-color', (v) => applied.push(v));
  c.answer();
  assert.equal(await p, 'green');
  assert.equal(c.connects, 1);
  assert.deepEqual(applied, []);
  c.update(null); // the kill switch: the SDK serves the default, shown as the control
  c.update('green');
  assert.deepEqual(applied, ['blue', 'green']);
  assert.deepEqual(c.reads, ['reserve-button-color', 'reserve-button-color', 'reserve-button-color']);
});

test('late: the control and connect(), but updates never read the variant (no exposure)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = liveClient('green');
  const applied = [];
  const p = liveVariant(c.ff, 'reserve-button-color', (v) => applied.push(v));
  t.mock.timers.tick(5000);
  assert.equal(await p, 'blue');
  assert.equal(c.connects, 1);
  c.answer();
  await settle();
  c.update('green');
  assert.deepEqual(applied, []);
  assert.deepEqual(c.reads, []);
});
