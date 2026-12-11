import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitingOn, remindedSaying } from './waitingon.js';

const ap = (id, name, due, at, reviewers, status = 'pending') => ({ id, status, due, created_at: at, file: { id: `f${id}`, name, kind: 'doc' }, reviewers });
const sg = (id, title, due, at, signers, extra = {}) => ({ id, status: 'pending', title, due, created_at: at, file_id: `f${id}`, signers, ...extra });

test('waiting on others: who it waits for, the most pressing first', () => {
  const lines = waitingOn(
    [ap(1, 'Plan', null, 10, [{ name: 'Kim Park', decision: null }, { name: 'Bo Lind', decision: 'approved' }]),
      ap(2, 'Budget', '2026-12-20', 30, [{ name: 'Kim Park' }, { name: 'Bo Lind' }, { name: 'Cy Day' }]),
      ap(3, 'Done', null, 5, [{ name: 'Kim Park', decision: 'approved' }], 'approved')],
    [sg(4, 'Lease', '2026-12-01', 40, [{ name: 'Kim Park', signed_at: null, user_id: 'k' }, { email: 'x@out.example', signed_at: null }]),
      sg(5, 'NDA', '2026-12-05', 50, [{ name: 'Ana', signed_at: 1, user_id: 'me' }, { name: 'Kim Park', signed_at: null, user_id: 'k' }], { pdf: true }),
      sg(6, 'Mine first', null, 1, [{ name: 'Ana', signed_at: null, user_id: 'me' }])],
    '2026-12-11', 'me');
  assert.deepEqual(lines.map((l) => [l.name, l.who, l.overdue]), [
    ['Lease', 'Kim Park and x@out.example to sign', true], // longest overdue on top
    ['NDA', 'Kim Park to sign', true],
    ['Budget', 'Kim Park and 2 others to approve', false], // has a day
    ['Mine first', 'you to sign', false], // no day: oldest first
    ['Plan', 'Kim Park to approve', false],
  ]);
  assert.equal(lines.find((l) => l.name === 'NDA').pdf, true);
  assert.deepEqual(lines.find((l) => l.name === 'Lease').file, { id: 'f4', kind: 'doc' });
  assert.deepEqual(waitingOn(), []);
  assert.equal(waitingOn([ap(7, 'Today', '2026-12-11', 1, [{ name: 'Kim Park' }])], [], '2026-12-11')[0].overdue, false, 'the day itself is not overdue');
});

test('remindedSaying: who was reminded, each once, and about how many requests', () => {
  assert.equal(remindedSaying({ requests: 0, reminded: [] }, { requests: 0, names: [] }), 'Everyone was reminded a short while ago');
  assert.equal(remindedSaying({ requests: 1, reminded: ['Kim Park'] }, { requests: 0, names: [] }), 'Reminded Kim Park about 1 request');
  assert.equal(remindedSaying({ requests: 2, reminded: ['Kim Park'] }, { requests: 3, names: ['Kim Park', 'Bo Lind'] }), 'Reminded Bo Lind and Kim Park about 5 requests');
  assert.equal(remindedSaying({ requests: 1, reminded: ['Kim Park', 'Cy Day'] }, { requests: 1, names: ['x@out.example'] }), 'Reminded 3 people about 2 requests');
  assert.equal(remindedSaying({ requests: 1 }, {}), 'Reminders sent about 1 request'); // an older server: no names
  assert.equal(remindedSaying(), 'Everyone was reminded a short while ago');
});
