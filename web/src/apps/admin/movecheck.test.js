import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needSetting, holdLine, checkedLine, endedLine, moveSummary } from './movecheck.js';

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

test('moveSummary says how a finished move went and the one next thing to do', () => {
  const people = [{ status: 'done' }, { status: 'done', second_try: true }, { status: 'skipped', second_files: 2 }];
  const fine = { ok: true, short: [], chat: [4, 4] };
  assert.equal(moveSummary(null), null);
  assert.equal(moveSummary({ status: 'running', people }), null);
  assert.equal(moveSummary({ status: 'stopped', people }), null);
  assert.deepEqual(moveSummary({ status: 'done', people, drives: [{ status: 'done', second_files: 1 }, { status: 'error' }], chat: { second_spaces: 1 }, verified: fine }),
    { ok: true, text: 'Everything at Google is here: 3 people, 1 shared drive, 4 Chat conversations. 5 things came on the run’s own second try.', next: 'Nothing left to do here: Ready to switch? lists what remains before you stop using Google.' });
  assert.deepEqual(moveSummary({ status: 'done', people: [{ status: 'done' }], verified: { ok: true, short: [] } }),
    { ok: true, text: 'Everything at Google is here: 1 person.', next: 'Nothing left to do here: Ready to switch? lists what remains before you stop using Google.' });
  const short = { ok: false, short: ['Bo Lind (1 of 3 files)', 'Marketing (2 of 3 files)', 'Rooms (1 of 2)'], can_retry: true };
  assert.deepEqual(moveSummary({ status: 'done', people, verified: short }),
    { ok: false, text: 'Not everything is here yet: 3 are short of what they have at Google (Bo Lind (1 of 3 files); Marketing (2 of 3 files)…). 3 things came on the run’s own second try.', next: 'Next: Retry what’s missing brings just that again.' });
  assert.equal(moveSummary({ status: 'done', people: [], verified: { ok: false, short: ['Lou (No account here yet)'] } }).next, 'Next: Bring what’s new since, then Verify the move.');
  // Something a setting at Google kept out comes first, even when the count is fine.
  assert.deepEqual(moveSummary({ status: 'done', people: [{ status: 'done' }], chat_error: 'Chat history wasn’t brought', notes: ['Meeting rooms weren’t brought'], verified: fine }),
    { ok: false, text: 'Everything at Google is here: 1 person, 4 Chat conversations.', next: 'Next: 2 things were left out because of a setting at Google. The red lines say what to set; then Bring what’s new since.' });
  assert.deepEqual(moveSummary({ status: 'done', people: [{ status: 'done' }, { status: 'error', second_try: true }], verified: { ok: true, short: [] } }),
    { ok: false, text: 'Everything at Google is here: 2 people. 1 person couldn’t be read, even on a second try.', next: 'Next: Bring what’s new since tries them again.' });
  assert.deepEqual(moveSummary({ status: 'done', people: [{ status: 'done' }, { status: 'skipped' }] }),
    { ok: false, text: 'The move went through 1 person; it wasn’t counted against Google.', next: 'Next: Verify the move counts what is at Google against what is here.' });
});
