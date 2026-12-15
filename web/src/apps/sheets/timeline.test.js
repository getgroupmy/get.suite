import test from 'node:test';
import assert from 'node:assert/strict';
import { dayOf, dayText, guessTimeline, timelineCards, timelineBands, timelineAxis, nextTimelineName, timelineTable } from './timeline.js';

const headings = ['Task', 'Owner', 'Start', 'Due', 'Notes'];
const rows = [
  ['Plan', 'Ana', '2027-03-01', '2027-03-05', 'x'],
  ['Build', 'Ben', '2027-03-03', '2027-03-20', ''],
  ['Test', 'Ana', '2027-03-04', '2027-03-10', ''],
  ['Launch', 'Ben', '', '', ''],
];

test('timeline: dates are day numbers', () => {
  assert.equal(dayOf('2027-03-01') + 1, dayOf('2027-03-02'));
  assert.equal(dayOf(46000), null);
  assert.equal(dayOf(46000, true), 46000);
  assert.equal(dayOf('soon'), null);
  assert.equal(dayText(dayOf('2027-03-01')), 'Mon 1 Mar 2027');
});

test('timeline: the columns are guessed from the table', () => {
  assert.deepEqual(guessTimeline(headings, rows), { title: 0, start: 2, end: 3, group: 1 });
  // a heading saying which date is which wins over the order
  assert.deepEqual(guessTimeline(['Name', 'Finish', 'Begins'], [['a', '2027-01-09', '2027-01-02'], ['b', '2027-01-10', '2027-01-03']]), { title: 0, start: 2, end: 1, group: null });
});

test('timeline: one card a dated row; the rest listed', () => {
  const table = { headings, rows: rows.map((values, i) => ({ row: i + 1, values })) };
  const { cards, undated } = timelineCards(table, { title: 0, start: 2, end: 3, group: 1 });
  assert.deepEqual(cards.map((c) => [c.title, c.end - c.start, c.group]), [['Plan', 4, 'Ana'], ['Build', 17, 'Ben'], ['Test', 6, 'Ana']]);
  assert.deepEqual(undated, [{ row: 4, title: 'Launch' }]);
  // an end before the start is a one-day card
  const back = timelineCards({ headings, rows: [{ row: 1, values: ['X', '', '2027-03-05', '2027-03-01'] }] }, { title: 0, start: 2, end: 3 });
  assert.equal(back.cards[0].end, back.cards[0].start);
});

test('timeline: bands in table order, overlapping cards on lanes of their own', () => {
  const table = { headings, rows: rows.map((values, i) => ({ row: i + 1, values })) };
  const { cards } = timelineCards(table, { title: 0, start: 2, end: 3, group: 1 });
  const bands = timelineBands(cards, true);
  assert.deepEqual(bands.map((b) => [b.name, b.lanes, b.cards.map((c) => c.title + c.lane)]), [['Ana', 2, ['Plan0', 'Test1']], ['Ben', 1, ['Build0']]]);
  const one = timelineBands(cards, false);
  assert.equal(one.length, 1);
  assert.equal(one[0].lanes, 3);
});

test('timeline: the strip starts a unit before the first card and ends a unit after the last', () => {
  const cards = [{ start: dayOf('2027-03-03'), end: dayOf('2027-03-20') }];
  const w = timelineAxis(cards, 'week');
  assert.equal(w.ticks[0].label, '22 Feb');
  assert.equal(w.ticks.at(-1).label, '22 Mar');
  assert.equal(w.width, (w.to - w.from) * 10);
  const m = timelineAxis(cards, 'month');
  assert.deepEqual(m.ticks.map((t) => t.label), ['Feb 2027', 'Mar 2027', 'Apr 2027']);
  const q = timelineAxis(cards, 'quarter');
  assert.deepEqual(q.ticks.map((t) => t.label), ['Q4 2026', 'Q1 2027', 'Q2 2027']);
  assert.equal(timelineAxis(cards, 'day').ticks[0].label, 'Tue 2');
});

test('timeline: the table read down to its last row, and the next name', () => {
  const cells = { A1: 'Task', B1: 'Start', A2: 'One', B2: '2027-01-01', A3: 'Two', B3: '2027-01-02', D9: 'elsewhere' };
  const key = (c, r) => String.fromCharCode(65 + c) + (r + 1);
  const t = timelineTable({ c1: 0, c2: 1, r1: 0 }, cells, (k) => cells[k] ?? '', key);
  assert.deepEqual(t.headings, ['Task', 'Start']);
  assert.equal(t.rows.length, 2);
  assert.equal(nextTimelineName(['Sheet1', 'Timeline 1']), 'Timeline 2');
});

test('timeline: its columns follow columns inserted or deleted on its sheet', async () => {
  const { adjustTimeline } = await import('./timeline.js');
  const spec = { source: 'Plan', c1: 1, c2: 5, r1: 2, title: 1, start: 3, end: 4, group: 5, scale: 'week' };
  assert.equal(adjustTimeline(spec, { axis: 'col', at: 7, count: 2 }), spec); // (after it: the same)
  assert.deepEqual(adjustTimeline(spec, { axis: 'col', at: 0, count: 1 }), { ...spec, c1: 2, c2: 6, title: 2, start: 4, end: 5, group: 6 });
  assert.deepEqual(adjustTimeline(spec, { axis: 'col', at: 2, count: 1 }), { ...spec, c2: 6, start: 4, end: 5, group: 6 }); // (inside it)
  assert.deepEqual(adjustTimeline(spec, { axis: 'col', at: 4, count: -1 }), { ...spec, c2: 4, end: null, group: 4 }); // (its end column deleted)
  assert.deepEqual(adjustTimeline(spec, { axis: 'col', at: 0, count: -2 }), { ...spec, c1: 0, c2: 3, title: null, start: 1, end: 2, group: 3 });
  assert.equal(adjustTimeline(spec, { axis: 'col', at: 1, count: -5 }), null); // (all of it)
  assert.deepEqual(adjustTimeline(spec, { axis: 'row', at: 0, count: 3 }), { ...spec, r1: 5 });
  assert.deepEqual(adjustTimeline(spec, { axis: 'row', at: 1, count: -1 }), { ...spec, r1: 1 });
  assert.equal(adjustTimeline(spec, { axis: 'row', at: 4, count: 2 }), spec); // (rows below its headings)
});

test('timeline: a card dragged along, or by one end', async () => {
  const { shiftCard } = await import('./timeline.js');
  const c = { start: 10, end: 14 };
  assert.deepEqual(shiftCard(c, 'move', 3), { start: 13, end: 17 });
  assert.deepEqual(shiftCard(c, 'start', 2), { start: 12, end: 14 });
  assert.deepEqual(shiftCard(c, 'start', 9), { start: 14, end: 14 });
  assert.deepEqual(shiftCard(c, 'end', -9), { start: 10, end: 10 });
});
