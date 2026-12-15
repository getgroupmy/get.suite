import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueLabel, between, snoozedNow, snoozeChoices } from './taskmath.js';

test('due dates in words, with a tone', () => {
  const now = new Date(2026, 10, 6, 15, 0); // Fri 6 Nov 2026, afternoon
  assert.deepEqual(dueLabel('2026-11-06', now), { text: 'Today', tone: 'soon' });
  assert.deepEqual(dueLabel('2026-11-07', now), { text: 'Tomorrow', tone: 'soon' });
  assert.deepEqual(dueLabel('2026-11-05', now), { text: 'Yesterday', tone: 'late' });
  assert.equal(dueLabel('2026-11-01', now).tone, 'late');
  assert.equal(dueLabel('2026-11-20', now).tone, '');
  assert.match(dueLabel('2027-01-02', now).text, /2027/, 'another year says which');
  assert.doesNotMatch(dueLabel('2026-12-02', now).text, /2026/);
  assert.deepEqual(dueLabel('2026-11-07', now, '15:30'), { text: 'Tomorrow 15:30', tone: 'soon' });
  assert.deepEqual(dueLabel('2026-11-06', now, '14:00'), { text: 'Today 14:00', tone: 'late' }, 'its time has passed');
  assert.deepEqual(dueLabel('2026-11-06', now, '16:00'), { text: 'Today 16:00', tone: 'soon' });
});

test('a dragged task lands between its neighbours', () => {
  assert.equal(between(undefined, undefined), 0);
  assert.equal(between(undefined, 3), 2);
  assert.equal(between(3, undefined), 4);
  assert.equal(between(1, 2), 1.5);
});

test('local today and repeat wording', async () => {
  const { localToday, repeatText, REPEATS } = await import('./taskmath.js');
  assert.equal(localToday(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
  assert.equal(repeatText('weekdays'), 'Weekdays');
  assert.equal(repeatText(null), '');
  assert.deepEqual(REPEATS.map(([v]) => v), ['', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly']);
});

test('sorting a list', async () => {
  const { sortTasks } = await import('./taskmath.js');
  const t = [
    { id: 'a', title: 'Zebra', due: null, created_at: 1 },
    { id: 'b', title: 'apple', due: '2026-11-10', due_time: '15:00', created_at: 3, important: true },
    { id: 'c', title: 'Item 10', due: '2026-11-10', created_at: 2 },
    { id: 'd', title: 'Item 9', due: '2026-11-09', created_at: 4 },
    { id: 'e', title: 'Mango', due: '2026-11-10', due_time: '09:00', created_at: 5 },
  ];
  const ids = (s) => sortTasks(t, s).map((x) => x.id).join('');
  assert.equal(ids('mine'), 'abcde');
  assert.equal(ids('due'), 'debca', 'by date, timed ones first on a day, undated last');
  assert.equal(ids('title'), 'bdcea', 'case doesn’t matter; numbers in order');
  assert.equal(ids('added'), 'edbca');
  assert.equal(ids('important'), 'bacde');
});

test('sorting by priority: high first, none last, ties keep their order', async () => {
  const { sortTasks } = await import('./taskmath.js');
  const list = [{ id: 'a', priority: null }, { id: 'b', priority: 'low' }, { id: 'c', priority: 'high' }, { id: 'd', priority: 'medium' }, { id: 'e', priority: 'high' }];
  assert.deepEqual(sortTasks(list, 'priority').map((t) => t.id), ['c', 'e', 'd', 'b', 'a']);
});

test('a shared list for one person, or the tasks nobody has', async () => {
  const { assignedTo } = await import('./taskmath.js');
  const ts = [{ id: 1, assignee_id: 'kim' }, { id: 2, assignee_id: 'lee' }, { id: 3, assignee_id: null }, { id: 4 }];
  assert.deepEqual(ts.filter(assignedTo('kim')).map((t) => t.id), [1]);
  assert.deepEqual(ts.filter(assignedTo('none')).map((t) => t.id), [3, 4]);
  assert.deepEqual(ts.filter(assignedTo(null)).map((t) => t.id), [1, 2, 3, 4]);
});

test('snoozed: out of sight until its day; one-click days', () => {
  assert.equal(snoozedNow({ snoozed_until: '2026-12-16' }, '2026-12-15'), true);
  assert.equal(snoozedNow({ snoozed_until: '2026-12-15' }, '2026-12-15'), false, 'its day: back');
  assert.equal(snoozedNow({ snoozed_until: '2026-12-16', done: true }, '2026-12-15'), false);
  assert.equal(snoozedNow({}, '2026-12-15'), false);
  assert.deepEqual(snoozeChoices(new Date(2026, 11, 15, 9)), { tomorrow: '2026-12-16', nextWeek: '2026-12-21' }, 'a Tuesday');
  assert.deepEqual(snoozeChoices(new Date(2026, 11, 14, 9)), { tomorrow: '2026-12-15', nextWeek: '2026-12-21' }, 'a Monday: the next one');
  assert.deepEqual(snoozeChoices(new Date(2026, 11, 20, 9)), { tomorrow: '2026-12-21', nextWeek: '2026-12-21' }, 'a Sunday');
  assert.deepEqual(snoozeChoices(new Date(2026, 11, 31, 9)).tomorrow, '2027-01-01');
});
