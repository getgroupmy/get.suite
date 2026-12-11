import { test } from 'node:test';
import assert from 'node:assert/strict';
import { giveUpAfter } from './slowcore.js';

test('an answer in time is passed on, and nothing is called slow', async () => {
  let slow = 0;
  assert.deepEqual(await giveUpAfter(Promise.resolve([1]), 50, [], () => slow++), [1]);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(slow, 0);
});

test('a request that never answers is given up on with the empty answer, and said to be slow', async () => {
  let slow = 0;
  const t = Date.now();
  assert.deepEqual(await giveUpAfter(new Promise(() => {}), 30, { waiting: [] }, () => slow++), { waiting: [] });
  assert.ok(Date.now() - t >= 25);
  assert.equal(slow, 1);
});

test('one that fails gives the empty answer at once, and is not called slow', async () => {
  let slow = 0;
  const t = Date.now();
  assert.equal(await giveUpAfter(Promise.reject(new Error('no')), 500, null, () => slow++), null);
  assert.ok(Date.now() - t < 200);
  assert.equal(slow, 0);
});

test('an answer that comes after giving up changes nothing', async () => {
  let late; const p = new Promise((r) => { late = r; });
  const got = await giveUpAfter(p, 10, 'empty');
  late('real');
  await p;
  assert.equal(got, 'empty');
});
