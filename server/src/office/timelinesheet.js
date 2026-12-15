// Timeline sheets in downloads: Excel, OpenDocument, PDF and CSV have no timeline view, so a timeline sheet
// goes as the table of its cards (title, start, end, group: earliest first, rows without a start date last),
// worked out from the table it shows as the page works them out (../sheetcalc/timeline.js).
import { timelineTable, timelineCards } from '../sheetcalc/timeline.js';
import { serialDate, cellKey } from '../sheetcalc/formula.js';
import { formulaResults } from './sheetvalues.js';

/** The table one timeline sheet shows as cards: { cells, colWidths, frozen }. */
export function timelineSheetCells(data, sheet) {
  const t = sheet.timeline;
  const index = (data.sheets || []).findIndex((x) => x.name === t.source && !x.timeline);
  if (index < 0) return { cells: { A1: `The sheet “${t.source}” this timeline showed is gone` }, colWidths: { A: 320 } };
  const src = data.sheets[index];
  const results = formulaResults(data, index);
  const valueOf = (k) => {
    const r = results(k);
    if (!r) return src.cells?.[k] ?? '';
    return 'number' in r ? r.number : 'text' in r ? r.text : 'bool' in r ? r.bool : '';
  };
  const table = timelineTable(t, src.cells, valueOf, cellKey);
  const isDate = (i) => src.formats?.[cellKey(t.c1 + i, t.r1 + 1)]?.num === 'date';
  const rel = (c) => (c === null || c === undefined ? null : c - t.c1);
  const spec = { title: rel(t.title), start: rel(t.start), end: rel(t.end), group: rel(t.group) };
  const { cards, undated } = timelineCards(table, spec, isDate);
  const head = (i, fallback) => (i === null ? fallback : table.headings[i] || fallback);
  const cols = [head(spec.title, 'Title'), head(spec.start, 'Start'), head(spec.end, 'End'), ...(spec.group !== null ? [head(spec.group, 'Group')] : [])];
  const rows = [
    ...[...cards].sort((a, b) => a.start - b.start || a.row - b.row).map((c) => [c.title, serialDate(c.start), serialDate(c.end), c.group]),
    ...undated.map((u) => [u.title, '', '', spec.group !== null ? String(table.rows.find((x) => x.row === u.row)?.values[spec.group] ?? '') : '']),
  ];
  const cells = {};
  [cols, ...rows].forEach((row, r) => row.slice(0, cols.length).forEach((v, c) => { if (v !== '' && v !== null && v !== undefined) cells[cellKey(c, r)] = String(v); }));
  return { cells, colWidths: { A: 240, B: 110, C: 110, D: 140 }, frozen: { rows: 1 } };
}

/** `data` with each timeline sheet as its cards' table (the rest as they are). */
export function withTimelineTables(data) {
  if (!data?.sheets?.some((s) => s.timeline)) return data;
  return { ...data, sheets: data.sheets.map((s) => {
    if (!s.timeline) return s;
    const { timeline, cells, colWidths, ...rest } = s;
    return { ...rest, ...timelineSheetCells(data, s) };
  }) };
}
