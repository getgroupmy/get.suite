// Timeline view: a sheet that shows the rows of a table elsewhere in the spreadsheet as cards on a strip
// of dates, from each row's start date to its end date, optionally in groups (one band per owner, team…).
// The sheet keeps only which table and columns it shows ({ source, c1, c2, r1, title, start, end, group,
// scale }, columns counted from A = 0); the cards are worked out from the table each time, so they follow it.
import { dateSerial, serialDate } from './formula.js';

export const TIMELINE_SCALES = [['day', 'Days'], ['week', 'Weeks'], ['month', 'Months'], ['quarter', 'Quarters']];
/** Pixels a day takes at each scale. */
export const DAY_PX = { day: 36, week: 10, month: 3, quarter: 1.2 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A cell's value as a day number when it is a date ("2027-03-01", or a number formatted as a date), else null. */
export function dayOf(v, isDateFormat = false) {
  if (typeof v === 'number') return isDateFormat && Number.isFinite(v) ? Math.floor(v) : null;
  if (typeof v !== 'string') return null;
  const s = dateSerial(v);
  return s === null ? null : Math.floor(s);
}

const utc = (day) => new Date(serialDate(day) + 'T00:00:00Z');
/** A day number as "Mon 1 Mar 2027". */
export function dayText(day) {
  const d = utc(day);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * Which columns to use, guessed from the headings and the first rows: the first date column is the start
 * (one headed Start, Begins or From first), the next the end (Due, End, Finish, Until…), the first column
 * of words the card's title, and another column of words that repeat (Owner, Team, Status…) the groups.
 * `rows` are arrays of values, `isDate(i)` says whether column i is formatted as dates.
 */
export function guessTimeline(headings, rows, isDate = () => false) {
  const n = headings.length;
  const sample = rows.slice(0, 50);
  const filled = (i) => sample.map((r) => r[i]).filter((v) => v !== '' && v !== null && v !== undefined);
  const dates = [], words = [];
  for (let i = 0; i < n; i++) {
    const vals = filled(i);
    if (!vals.length) continue;
    const d = vals.filter((v) => dayOf(v, isDate(i)) !== null).length;
    if (d / vals.length >= 0.6) dates.push(i);
    else if (vals.filter((v) => typeof v === 'string').length / vals.length >= 0.6) words.push(i);
  }
  const named = (list, re) => list.find((i) => re.test(String(headings[i] || '')));
  const start = named(dates, /start|begin|from|kick/i) ?? dates[0] ?? null;
  const rest = dates.filter((i) => i !== start);
  const end = named(rest, /end|due|finish|until|deadline|to\b|close/i) ?? rest[0] ?? null;
  const title = named(words, /title|name|task|item|project|what|milestone/i) ?? words[0] ?? null;
  const others = words.filter((i) => i !== title);
  const repeats = (i) => { const v = filled(i); return v.length > 1 && new Set(v).size < v.length; };
  const group = named(others.filter(repeats), /owner|team|group|who|assign|person|status|category|stage|phase|type/i) ?? null;
  return { title, start, end, group };
}

/**
 * The cards: one for each row with a start date. `table` is { headings, rows: [{ row, values }] } (values
 * counted from the table's first column), `spec` names the columns the same way. An end before the start,
 * or none, makes a one-day card. Rows without a start date are listed in `undated`.
 */
export function timelineCards(table, spec, isDate = () => false) {
  const cards = [], undated = [];
  for (const { row, values } of table.rows) {
    if (values.every((v) => v === '' || v === null || v === undefined)) continue;
    const text = (i) => (i === null || i === undefined ? '' : String(values[i] ?? '').trim());
    const title = text(spec.title) || `Row ${row + 1}`;
    const start = spec.start === null || spec.start === undefined ? null : dayOf(values[spec.start], isDate(spec.start));
    if (start === null) { undated.push({ row, title }); continue; }
    const endDay = spec.end === null || spec.end === undefined ? null : dayOf(values[spec.end], isDate(spec.end));
    cards.push({ row, title, start, end: endDay !== null && endDay >= start ? endDay : start, group: text(spec.group), values });
  }
  return { cards, undated };
}

/** The cards in their bands (in the order groups first appear; one band when there are no groups), each card on a lane where it overlaps no other. */
export function timelineBands(cards, grouped) {
  const bands = new Map();
  for (const c of [...cards].sort((a, b) => a.start - b.start || a.end - b.end || a.row - b.row)) {
    const key = grouped ? c.group : '';
    if (!bands.has(key)) bands.set(key, []);
    bands.get(key).push(c);
  }
  // (bands in the order the table first mentions them)
  const firstRow = (list) => Math.min(...list.map((c) => c.row));
  return [...bands.entries()].sort((a, b) => firstRow(a[1]) - firstRow(b[1])).map(([name, list]) => {
    const laneEnds = [];
    const placed = list.map((c) => {
      let lane = laneEnds.findIndex((e) => e < c.start);
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(c.end); } else laneEnds[lane] = c.end;
      return { ...c, lane };
    });
    return { name, cards: placed, lanes: Math.max(1, laneEnds.length) };
  });
}

/** The start of the day/week (Monday)/month/quarter a day falls in, and the start of the next one. */
function unitStart(day, scale) {
  const d = utc(day);
  if (scale === 'day') return day;
  if (scale === 'week') return day - ((d.getUTCDay() + 6) % 7);
  const m = scale === 'quarter' ? d.getUTCMonth() - (d.getUTCMonth() % 3) : d.getUTCMonth();
  return dayOf(`${d.getUTCFullYear()}-${String(m + 1).padStart(2, '0')}-01`);
}
function nextUnit(day, scale) {
  if (scale === 'day') return day + 1;
  if (scale === 'week') return day + 7;
  const d = utc(day);
  const m = d.getUTCMonth() + (scale === 'quarter' ? 3 : 1);
  return dayOf(`${d.getUTCFullYear() + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}-01`);
}
function unitLabel(day, scale) {
  const d = utc(day);
  if (scale === 'day') return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()}`;
  if (scale === 'week') return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  if (scale === 'month') return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
}

/**
 * The strip of dates the cards (and today, when it is near them) sit on: from the start of the unit the
 * first card is in to the end of the unit the last one ends in, with a unit to spare each side.
 * Returns { from, to (the day after the last), px (a day), width, ticks: [{ day, x, label }] }.
 */
export function timelineAxis(cards, scale = 'week', today = null) {
  const px = DAY_PX[scale] || DAY_PX.week;
  let lo = Math.min(...cards.map((c) => c.start)), hi = Math.max(...cards.map((c) => c.end));
  if (!cards.length) { lo = today ?? 0; hi = lo; }
  const from = unitStart(unitStart(lo, scale) - 1, scale);
  let to = nextUnit(unitStart(hi, scale), scale);
  to = nextUnit(to, scale);
  const ticks = [];
  for (let d = from; d < to && ticks.length < 2000; d = nextUnit(d, scale)) ticks.push({ day: d, x: (d - from) * px, label: unitLabel(d, scale) });
  return { from, to, px, width: (to - from) * px, ticks };
}

/** The table a timeline shows: its headings and rows down to the last one with anything in its columns. */
export function timelineTable(spec, cells, valueOf, keyOf) {
  let last = spec.r1;
  for (const k of Object.keys(cells || {})) {
    const m = /^([A-Z]+)(\d+)$/.exec(k);
    if (!m) continue;
    let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64;
    c -= 1;
    if (c >= spec.c1 && c <= spec.c2 && cells[k] !== '') last = Math.max(last, Number(m[2]) - 1);
  }
  const cols = Array.from({ length: spec.c2 - spec.c1 + 1 }, (_, i) => spec.c1 + i);
  const plain = (v) => (v && typeof v === 'object' ? '' : v ?? '');
  const headings = cols.map((c) => String(plain(valueOf(keyOf(c, spec.r1))) || '') || null);
  const rows = [];
  for (let r = spec.r1 + 1; r <= Math.min(last, spec.r1 + 5000); r++) rows.push({ row: r, values: cols.map((c) => plain(valueOf(keyOf(c, r)))) });
  return { headings, rows };
}

/** The next free "Timeline N" name. */
export function nextTimelineName(names) {
  const taken = new Set(names.map((n) => String(n).toLowerCase()));
  let n = 1;
  while (taken.has(`timeline ${n}`)) n++;
  return `Timeline ${n}`;
}
