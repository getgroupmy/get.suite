import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveSummary } from '../src/migrate/movesummary.js';

test('moveSummary says how a finished move went and the one next thing to do', () => {
  const people = [{ status: 'done' }, { status: 'done', second_try: true }, { status: 'skipped', second_files: 2 }];
  const fine = { ok: true, short: [], chat: [4, 4] };
  assert.equal(moveSummary(null), null);
  assert.equal(moveSummary({ status: 'running', people }), null);
  // Stopped, or cut short by a restart: how far it got, and whether anyone has to do anything.
  assert.deepEqual(moveSummary({ status: 'stopped', people }), { ok: false, text: 'Stopped with 2 of 2 people done.', next: 'Next: run it again for the rest. Nothing comes twice.' });
  const half = [{ status: 'done' }, { status: 'running' }, { status: 'waiting' }, { status: 'skipped' }];
  assert.deepEqual(moveSummary({ status: 'interrupted', people: half }), { ok: false, text: 'Cut short by a server restart with 1 of 3 people done.', next: 'Nothing to do: it picks itself up within a minute of the server being back.' });
  assert.equal(moveSummary({ status: 'interrupted', people: half, resumed: 3 }).next, 'Next: run it again for the rest. Nothing comes twice.');
  assert.equal(moveSummary({ status: 'interrupted', people: half, retry: true }).next, 'Next: run it again for the rest. Nothing comes twice.');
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
