import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitingOn, outNote, remindedSaying, waitedSaying } from './waitingon.js';

const ap = (id, name, due, at, reviewers, status = 'pending') => ({ id, status, due, created_at: at, file: { id: `f${id}`, name, kind: 'doc' }, reviewers });
const sg = (id, title, due, at, signers, extra = {}) => ({ id, status: 'pending', title, due, created_at: at, file_id: `f${id}`, signers, ...extra });

test('waiting on others: one approval is enough reads as "or"', () => {
  const any = (rs) => ({ ...ap(1, 'Plan', null, 10, rs), any_one: true });
  const who = (a) => waitingOn([a])[0].who;
  assert.equal(who(any([{ name: 'Kim Park' }, { name: 'Bo Lind' }])), 'Kim Park or Bo Lind to approve');
  assert.equal(who(any([{ name: 'Kim Park' }, { name: 'Bo Lind' }, { name: 'Cy Day' }])), 'any of 3 people to approve');
  assert.equal(who(any([{ name: 'Kim Park' }])), 'Kim Park to approve');
  assert.equal(who(ap(1, 'Plan', null, 10, [{ name: 'Kim Park' }, { name: 'Bo Lind' }])), 'Kim Park and Bo Lind to approve');
});

test('waiting on others: says who of them is out today', () => {
  const out = [{ user_id: 'k', name: 'Kim Park', back: '2026-12-17' }, { user_id: 'b', name: 'Bo Lind' }, { user_id: 'h', name: 'Hal Half', half: 'am', back: '2026-12-12' }, { user_id: 'c', name: 'Cy Day' }];
  assert.equal(outNote(['k'], out, 'en-US'), 'Kim Park is out, back Thu, Dec 17');
  assert.equal(outNote(['b', 'x'], out), 'Bo Lind is out');
  assert.equal(outNote(['k'], out, 'en-US', true), 'out, back Thu, Dec 17');
  assert.equal(outNote(['b'], out, undefined, true), 'out');
  assert.equal(outNote(['k', 'b'], out), 'Kim Park and Bo Lind are out');
  assert.equal(outNote(['k', 'b', 'c'], out), '3 of them are out');
  assert.equal(outNote(['h', undefined, null], out), '', 'a half day is left unsaid');
  assert.equal(outNote(['k']), '');
  const lines = waitingOn(
    [ap(1, 'Plan', null, 10, [{ id: 'k', name: 'Kim Park', decision: null }, { id: 'b', name: 'Bo Lind', decision: 'approved' }])],
    [sg(4, 'Lease', null, 40, [{ name: 'Ana', signed_at: null, user_id: 'me' }, { email: 'x@out.example', signed_at: null }]), sg(5, 'NDA', null, 50, [{ name: 'Bo Lind', signed_at: null, user_id: 'b' }])],
    '2026-12-11', 'me', Date.now(), [...out, { user_id: 'me', name: 'Ana' }]);
  assert.deepEqual(lines.map((l) => [l.name, l.away]), [['Plan', 'out, back ' + new Date('2026-12-17T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })], ['Lease', ''], ['NDA', 'out']]); // Bo decided already; yourself is not said
  assert.equal(waitingOn([ap(1, 'Plan', null, 10, [{ id: 'k', name: 'Kim Park' }])])[0].away, '');
});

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

test('waitingOn: says whether a reminder can go now, and when the last one went if not', () => {
  const now = 1e12;
  const a = (id, reviewers) => ({ id, status: 'pending', file: { id: `f${id}`, name: `A${id}`, kind: 'doc' }, due: null, created_at: id, reviewers });
  const s = (id, reminded_at, signers) => ({ id, status: 'pending', title: `S${id}`, file_id: `f${id}`, due: null, created_at: id, reminded_at, signers });
  const lines = waitingOn(
    [a(1, [{ name: 'Kim', decision: null, reminded_at: null }]),
      a(2, [{ name: 'Kim', decision: null, reminded_at: now - 3600e3 }, { name: 'Bo', decision: 'approved', reminded_at: null }]), // the one left was reminded today
      a(3, [{ name: 'Kim', decision: null, reminded_at: now - 3600e3 }, { name: 'Bo', decision: null, reminded_at: now - 2 * 864e5 }])], // Bo can be reminded again
    [s(4, null, [{ name: 'Kim', signed_at: null, user_id: 'k' }]),
      s(5, now - 60e3, [{ name: 'Kim', signed_at: null, user_id: 'k' }]), // within the hour
      s(6, now - 2 * 3600e3, [{ name: 'Kim', signed_at: null, user_id: 'k' }]),
      s(7, null, [{ name: 'Me', signed_at: null, user_id: 'me' }])], // only me left: nobody to remind
    '', 'me', now);
  assert.deepEqual(lines.map((l) => [l.key, l.id, l.remindable, l.remindedAt]), [
    ['a1', 1, true, null], ['a2', 2, false, now - 3600e3], ['a3', 3, true, null],
    ['s4', 4, true, null], ['s5', 5, false, now - 60e3], ['s6', 6, true, null], ['s7', 7, false, null],
  ]);
});

test('waitedSaying: from the second day on, in whole days', () => {
  const now = 1e12;
  assert.equal(waitedSaying(now - 3600e3, now), '');
  assert.equal(waitedSaying(now - 1.9 * 864e5, now), '');
  assert.equal(waitedSaying(now - 2 * 864e5, now), 'waiting 2 days');
  assert.equal(waitedSaying(now - 9.5 * 864e5, now), 'waiting 9 days');
  assert.equal(waitedSaying(null, now), '');
  assert.equal(waitedSaying(now + 5 * 864e5, now), ''); // a clock ahead: nothing odd
});
