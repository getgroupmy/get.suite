import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetDocFromJson, jsonFromSheetDoc, applySheetJson } from '../src/collabdoc.js';
import { withTimelineTables } from '../src/office/timelinesheet.js';
import { delimitedFromSheet } from '../src/office/sheetvalues.js';
import { excelFromSheet, sheetFromExcel } from '../src/office/excel.js';

const plan = {
  name: 'Plan',
  cells: { A1: 'Task', B1: 'Owner', C1: 'Start', D1: 'Due', A2: 'Build', B2: 'Ben', C2: '2027-03-03', D2: '2027-03-20', A3: 'Plan', B3: 'Ana', C3: '2027-03-01', D3: '=C3+4', A4: 'Launch', B4: 'Ben' },
  formats: { C2: { num: 'date' }, D2: { num: 'date' } },
};
const timeline = { source: 'Plan', c1: 0, c2: 3, r1: 0, title: 0, start: 2, end: 3, group: 1, scale: 'week' };
const book = { sheets: [plan, { name: 'Timeline 1', cells: {}, timeline }] };

test('a timeline sheet is kept by shared editing, changed and taken off', () => {
  const doc = sheetDocFromJson(book);
  assert.deepEqual(jsonFromSheetDoc(doc).sheets[1].timeline, timeline);
  applySheetJson(doc, { sheets: [plan, { name: 'Timeline 1', cells: {}, timeline: { ...timeline, scale: 'month' } }] });
  assert.equal(jsonFromSheetDoc(doc).sheets[1].timeline.scale, 'month');
  applySheetJson(doc, { sheets: [plan, { name: 'Timeline 1', cells: {} }] });
  assert.equal(jsonFromSheetDoc(doc).sheets[1].timeline, undefined);
});

test('downloads give a timeline sheet as the table of its cards, earliest first', () => {
  const out = withTimelineTables(book);
  assert.equal(out.sheets[0], plan);
  const t = out.sheets[1];
  assert.equal(t.timeline, undefined);
  assert.deepEqual(t.cells, {
    A1: 'Task', B1: 'Start', C1: 'Due', D1: 'Owner',
    A2: 'Plan', B2: '2027-03-01', C2: '2027-03-05', D2: 'Ana', // (its due date a formula, worked out)
    A3: 'Build', B3: '2027-03-03', C3: '2027-03-20', D3: 'Ben',
    A4: 'Launch', D4: 'Ben', // (no start date: last, without dates)
  });
  assert.deepEqual(t.frozen, { rows: 1 });
  const gone = withTimelineTables({ sheets: [{ name: 'Timeline 1', cells: {}, timeline }] });
  assert.match(gone.sheets[0].cells.A1, /“Plan” this timeline showed is gone/);
});

test('CSV and Excel downloads of a timeline sheet', async () => {
  const csv = await delimitedFromSheet(book, 1);
  assert.match(csv, /^Task,Start,Due,Owner\r?\nPlan,/);
  assert.match(csv, /Launch,,,Ben/);
  const back = await sheetFromExcel(await excelFromSheet(book));
  const tl = back.sheets.find((s) => s.name === 'Timeline 1');
  assert.equal(tl.cells.A3, 'Build');
  assert.equal(tl.cells.D3, 'Ben');
  assert.ok(tl.cells.B3, 'a start date is written');
});

test('a timeline whose end column was deleted downloads one-day cards; its columns follow inserted ones', async () => {
  const { adjustTimeline } = await import('../src/sheetcalc/timeline.js');
  const moved = adjustTimeline({ ...timeline, c2: 4 }, { axis: 'col', at: 3, count: -1 }); // (Due deleted)
  assert.deepEqual([moved.start, moved.end, moved.c2], [2, null, 3]);
  const out = withTimelineTables({ sheets: [plan, { name: 'Timeline 1', cells: {}, timeline: { ...timeline, end: null } }] });
  assert.equal(out.sheets[1].cells.C1, 'End');
  assert.equal(out.sheets[1].cells.B3, '2027-03-03');
  assert.equal(out.sheets[1].cells.C3, '2027-03-03');
});
