import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needSetting, holdLine, checkedLine, endedLine } from './movecheck.js';

test('before the move: what needs setting first, not what is merely left out here', () => {
  const checks = [{ key: 'people', ok: true }, { key: 'mail', ok: false, skipped: true }, { key: 'chat', ok: false, problem: 'off' }, { key: 'room', ok: false, problem: 'tight' }];
  assert.deepEqual(needSetting(checks).map((c) => c.key), ['chat', 'room']);
  assert.deepEqual(needSetting(null), []);
  assert.equal(holdLine(checks), '2 things need setting first, or they are left out of the move');
  assert.equal(holdLine(checks.slice(0, 3)), '1 thing needs setting first, or it is left out of the move');
  assert.equal(holdLine(checks.slice(0, 2)), '');
});

test('checkedLine says when Google was last asked and what it found', () => {
  const now = 1e12;
  assert.equal(checkedLine(null, now), '');
  assert.equal(checkedLine({ at: now - 20e3, failing: 0, labels: [] }, now), 'Checked just now: Google allows everything the move uses');
  assert.equal(checkedLine({ at: now - 3 * 60e3, failing: 1, labels: ['Google Chat history'] }, now), 'Checked 3 min ago: 1 thing needed setting (Google Chat history)');
  assert.equal(checkedLine({ at: now - 5 * 3600e3, failing: 6, labels: ['A', 'B', 'C', 'D'] }, now), 'Checked 5 h ago: 6 things needed setting (A, B, C, D…). The one click checks again first');
});

test('endedLine says how a run ended, and that one cut short by a restart picks itself up', () => {
  assert.equal(endedLine({ status: 'done' }), ' · finished');
  assert.equal(endedLine({ status: 'done', resumed: 1 }), ' · finished (picked up again after a server restart)');
  assert.equal(endedLine({ status: 'done', resumed: 2 }), ' · finished (picked up again after 2 server restarts)');
  assert.equal(endedLine({ status: 'stopped' }), ' · stopped (run it again for the rest)');
  assert.equal(endedLine({ status: 'interrupted' }), ' · cut short by a server restart: it picks itself up within a minute of the server being back');
  assert.equal(endedLine({ status: 'interrupted', resumed: 3 }), ' · cut short by a server restart (run it again for the rest)');
  assert.equal(endedLine({ status: 'interrupted', retry: true }), ' · cut short by a server restart (run it again for the rest)');
});
