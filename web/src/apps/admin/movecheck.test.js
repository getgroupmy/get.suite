import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needSetting, holdLine } from './movecheck.js';

test('before the move: what needs setting first, not what is merely left out here', () => {
  const checks = [{ key: 'people', ok: true }, { key: 'mail', ok: false, skipped: true }, { key: 'chat', ok: false, problem: 'off' }, { key: 'room', ok: false, problem: 'tight' }];
  assert.deepEqual(needSetting(checks).map((c) => c.key), ['chat', 'room']);
  assert.deepEqual(needSetting(null), []);
  assert.equal(holdLine(checks), '2 things need setting first, or they are left out of the move');
  assert.equal(holdLine(checks.slice(0, 3)), '1 thing needs setting first, or it is left out of the move');
  assert.equal(holdLine(checks.slice(0, 2)), '');
});
