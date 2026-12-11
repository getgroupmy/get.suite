import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusWatcher } from './mailstatuscore.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

test('everything that asks shares one request, and gets the answer', async () => {
  let calls = 0, answer;
  const w = statusWatcher(() => { calls++; return new Promise((r) => { answer = r; }); });
  const a = [], b = [];
  w.watch((s) => a.push(s)); w.watch((s) => b.push(s));
  await tick();
  assert.equal(calls, 1);
  assert.equal(w.now(), null);
  answer({ enabled: true });
  await tick();
  assert.deepEqual([a, b], [[{ enabled: true }], [{ enabled: true }]]);
  assert.deepEqual(w.now(), { enabled: true });
});

test('a component that drew before the answer and listens after it still gets it (Home stayed on “Loading…”)', async () => {
  let answer;
  const w = statusWatcher(() => new Promise((r) => { answer = r; }));
  w.watch(() => {}); // the page frame asks first
  await tick();
  const drawnWith = w.now(); // Home draws: nothing known yet
  answer({ enabled: false }); await tick(); // the answer lands before Home's effect runs
  const got = [];
  w.watch((s) => got.push(s)); // Home's effect
  assert.equal(drawnWith, null);
  assert.deepEqual(got, [{ enabled: false }], 'told at once, not left waiting');
});

test('a failed request reads as mail not set up, and is asked again next time; a listener that left is not called', async () => {
  let calls = 0;
  const w = statusWatcher(() => { calls++; return calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve({ enabled: true }); });
  const a = [], gone = [];
  w.watch((s) => a.push(s));
  w.watch((s) => gone.push(s))();
  await tick(); await tick();
  assert.deepEqual(a, [{ enabled: false }]);
  assert.deepEqual(gone, []);
  const b = [];
  w.watch((s) => b.push(s));
  await tick(); await tick();
  assert.deepEqual([calls, b], [2, [{ enabled: true }]]);
});
