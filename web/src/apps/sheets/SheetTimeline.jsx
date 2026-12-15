// Timeline view (a sheet of its own): the rows of a table elsewhere in the spreadsheet as cards on a strip of
// dates, from each row's start to its end, in a band per group when there is a group column. Worked out
// from the table each time, so editing the table moves the cards. Clicking a card shows its row; dragging it
// (or its start or end edge), or ← → on it, changes its dates in the table.
import { useMemo, useRef, useState } from 'react';
import { TIMELINE_SCALES, timelineCards, timelineBands, timelineAxis, dayText, dayOf, shiftCard } from './timeline.js';
import { colName } from './formula.js';

const COLOURS = ['#1a73e8', '#188038', '#e37400', '#a142f4', '#d93025', '#007b83', '#b06000', '#3f51b5'];
const LANE = 34;
const LABEL_W = 150;

function localToday() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return dayOf(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
}

/**
 * spec: the sheet's timeline ({ source, c1, c2, r1, title, start, end, group, scale }); table: its source's
 * { headings, rows } (null when the source sheet is gone); isDate(i): column i (from c1) is formatted as dates.
 */
export function SheetTimeline({ spec, table, isDate, readOnly, onChange, onOpenRow, onMoveCard }) {
  const [open, setOpen] = useState(null); // the row of the card shown
  const [drag, setDrag] = useState(null); // { row, how: 'move' | 'start' | 'end', x0, days }
  const dragged = useRef(false); // (a drag isn't also a click)
  const [settings, setSettings] = useState(false);
  const rel = (c) => (c === null || c === undefined ? null : c - spec.c1);
  const view = useMemo(() => {
    if (!table) return null;
    const { cards, undated } = timelineCards(table, { title: rel(spec.title), start: rel(spec.start), end: rel(spec.end), group: rel(spec.group) }, isDate);
    const grouped = spec.group !== null && spec.group !== undefined;
    const bands = timelineBands(cards, grouped);
    const today = localToday();
    const axis = timelineAxis(cards, spec.scale || 'week', today);
    return { cards, undated, bands, axis, today, grouped };
  }, [table, spec, isDate]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!table) return <div className="timeline-view"><p className="empty-note" role="status">The sheet “{spec.source}” this timeline showed is gone.</p></div>;
  const { cards, undated, bands, axis, today, grouped } = view;
  const heading = (c, fallback) => (c === null || c === undefined ? fallback : table.headings[c - spec.c1] || `Column ${colName(c)}`);
  const cols = Array.from({ length: spec.c2 - spec.c1 + 1 }, (_, i) => spec.c1 + i);
  const shown = open !== null ? cards.find((c) => c.row === open) : null;
  const groupNames = bands.map((b) => b.name);
  const hasEnd = spec.end !== null && spec.end !== undefined;
  const canMove = !readOnly && !!onMoveCard;
  const datesOf = (c) => (drag?.row === c.row ? { ...c, ...shiftCard(c, drag.how, drag.days) } : c);
  const startDrag = (e, c) => {
    if (!canMove || e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect(), off = e.clientX - r.left, edge = Math.min(8, r.width / 4);
    const how = hasEnd && off < edge ? 'start' : hasEnd && off > r.width - edge ? 'end' : 'move';
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragged.current = false;
    setDrag({ row: c.row, how, x0: e.clientX, days: 0 });
  };
  const moveDrag = (e) => {
    if (!drag) return;
    const days = Math.round((e.clientX - drag.x0) / axis.px);
    if (days !== drag.days) { dragged.current = true; setDrag({ ...drag, days }); }
  };
  const endDrag = (c) => {
    if (!drag) return;
    if (drag.days) onMoveCard(c, shiftCard(c, drag.how, drag.days));
    setDrag(null);
  };
  const keyMove = (e, c) => {
    if (!canMove || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const how = hasEnd && e.shiftKey ? 'end' : hasEnd && e.altKey ? 'start' : 'move';
    onMoveCard(c, shiftCard(c, how, e.key === 'ArrowLeft' ? -1 : 1));
  };
  const colourOf = (card) => COLOURS[(grouped ? Math.max(0, groupNames.indexOf(card.group)) : 0) % COLOURS.length];
  const todayX = today >= axis.from && today < axis.to ? (today - axis.from + 0.5) * axis.px : null;
  const columnPick = (label, key, optional) => (
    <label className="field" key={key}>{label}
      <select aria-label={label} value={spec[key] ?? ''} disabled={readOnly}
        onChange={(e) => onChange({ [key]: e.target.value === '' ? null : Number(e.target.value) })}>
        {optional && <option value="">None</option>}
        {cols.map((c) => <option key={c} value={c}>{heading(c, '')} ({colName(c)})</option>)}
      </select>
    </label>
  );

  return (
    <div className="timeline-view" role="region" aria-label="Timeline">
      <div className="stl-bar">
        <span className="small muted">Rows of <strong>{spec.source}</strong> ({colName(spec.c1)}–{colName(spec.c2)}, from row {spec.r1 + 2}): {cards.length} card{cards.length === 1 ? '' : 's'}{grouped ? ` in ${bands.length} group${bands.length === 1 ? '' : 's'} by ${heading(spec.group)}` : ''}</span>
        <span className="grow" />
        <div className="seg" role="group" aria-label="Show">
          {TIMELINE_SCALES.map(([k, label]) => (
            <button key={k} type="button" className={`btn small ${(spec.scale || 'week') === k ? 'primary' : ''}`} aria-pressed={(spec.scale || 'week') === k}
              onClick={() => onChange({ scale: k })}>{label}</button>
          ))}
        </div>
        <button type="button" className="btn small" aria-expanded={settings} onClick={() => setSettings((s) => !s)}>Timeline settings</button>
      </div>
      {settings && (
        <div className="stl-settings" role="group" aria-label="Timeline settings">
          {columnPick('Card title', 'title', true)}
          {columnPick('Start date', 'start', false)}
          {columnPick('End date', 'end', true)}
          {columnPick('Card group', 'group', true)}
          <button type="button" className="btn small" onClick={() => onOpenRow(spec.r1)}>Edit the data</button>
        </div>
      )}
      {!cards.length ? <p className="empty-note" role="status">No row has a date in {heading(spec.start, 'the start column')} yet.</p> : (
        <div className="stl-scroll">
          <div className="stl-canvas" style={{ width: LABEL_W + axis.width }}>
            <div className="stl-axis" style={{ paddingLeft: LABEL_W }}>
              {axis.ticks.map((t) => <span key={t.day} className="stl-tick" style={{ left: LABEL_W + t.x }}>{t.label}</span>)}
            </div>
            {bands.map((b) => (
              <div key={b.name} className="stl-band" role="group" aria-label={grouped ? (b.name || `No ${heading(spec.group)}`) : 'All cards'} style={{ height: b.lanes * LANE + 10 }}>
                <div className="stl-label">{grouped ? (b.name || <em>No {heading(spec.group)}</em>) : ''}</div>
                {axis.ticks.map((t) => <span key={t.day} className="stl-grid" style={{ left: LABEL_W + t.x }} />)}
                {b.cards.map(datesOf).map((c) => (
                  <button key={c.row} type="button" className={`stl-card ${open === c.row ? 'on' : ''} ${canMove ? 'movable' : ''} ${drag?.row === c.row ? 'dragging' : ''}`} data-row={c.row + 1}
                    style={{ left: LABEL_W + (c.start - axis.from) * axis.px, width: Math.max(8, (c.end - c.start + 1) * axis.px - 2), top: 5 + c.lane * LANE, '--tl-colour': colourOf(c) }}
                    title={`${c.title}: ${dayText(c.start)}${c.end !== c.start ? ` – ${dayText(c.end)}` : ''}`}
                    aria-label={`${c.title}, ${dayText(c.start)}${c.end !== c.start ? ` to ${dayText(c.end)}` : ''}`}
                    onPointerDown={(e) => startDrag(e, b.cards.find((x) => x.row === c.row))} onPointerMove={moveDrag} onPointerUp={() => endDrag(b.cards.find((x) => x.row === c.row))} onPointerCancel={() => setDrag(null)}
                    onKeyDown={(e) => keyMove(e, c)}
                    onClick={() => { if (dragged.current) { dragged.current = false; return; } setOpen(open === c.row ? null : c.row); }}>
                    <span>{c.title}</span>
                  </button>
                ))}
              </div>
            ))}
            {todayX !== null && <span className="stl-today" style={{ left: LABEL_W + todayX }} title="Today" aria-hidden="true" />}
          </div>
        </div>
      )}
      {undated.length > 0 && (
        <p className="small muted stl-undated">Without a start date ({undated.length}): {undated.slice(0, 8).map((u) => u.title).join(', ')}{undated.length > 8 ? '…' : ''}</p>
      )}
      {shown && (
        <aside className="stl-details" role="dialog" aria-label={shown.title}>
          <div className="row"><strong className="grow">{shown.title}</strong><button type="button" className="icon-btn" aria-label="Close" onClick={() => setOpen(null)}>×</button></div>
          <p className="small">{dayText(shown.start)}{shown.end !== shown.start ? ` – ${dayText(shown.end)} (${shown.end - shown.start + 1} days)` : ''}</p>
          <dl>
            {cols.map((c, i) => (shown.values[i] === '' || shown.values[i] === null ? null : (
              <div key={c}><dt>{heading(c, `Column ${colName(c)}`)}</dt><dd>{String(shown.values[i])}</dd></div>
            )))}
          </dl>
          <button type="button" className="btn small primary" onClick={() => onOpenRow(shown.row)}>Go to row {shown.row + 1}</button>
        </aside>
      )}
    </div>
  );
}
