import { pasteSpecial, PASTE_MODES } from './paste.js';
import { placeParams, placeLink } from '../../components/placelink.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { get, patch, post, put, uploadFile } from '../../api.js';
import DrivePicker from '../../components/DrivePicker.jsx';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { useKeptCopy, renameFile, RebuiltNote, openFileDetails } from '../KeptCopy.jsx';
import { jsonFromSheetDoc, applySheetJson } from '../collabsync.js';
import { useAuth } from '../../App.jsx';
import { useToast, PromptModal, ConfirmModal, Menu, Avatar, ContextMenu, Modal } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import { ShareDialog } from '../drive/Drive.jsx';
import { EditorHeader, ReadOnlyBanner, ChangedSinceBanner } from '../editorCommon.jsx';
import { CommentsPanel, useComments, NewCount } from '../comments.jsx';
import { ChartCard, ChartDialog } from './SheetCharts.jsx';
import { PictureCard } from './SheetPictures.jsx';
import { movePictures, anchorOf, toScreen, fromScreen } from './pictures.js';
import { dataRegion, rangeText, parseRange } from './charts.js';
import { applyStructure, adjustKey, sortRange, looksLikeHeader, adjustOtherSheets, renameSheetRefs, renameSource } from './structure.js';
import { removeDuplicates, splitColumn, trimText, changeCase, mapText, shuffleRows } from './data.js';
import { fixSpaces, fixSpelling, fixNumbers } from './cleanup.js';
import { CleanupDialog } from './SheetCleanup.jsx';
import { DedupeDialog, SplitDialog, SmartFillDialog } from './SheetData.jsx';
import { planSmartFill, describeFill } from './smartfill.js';
import { NamesDialog } from './SheetNames.jsx';
import { FunctionsDialog } from './SheetFunctions.jsx';
import { targetOf, cleanTarget } from './names.js';
import { SortDialog } from './SheetSort.jsx';
import { PivotDialog } from './SheetPivot.jsx';
import { buildPivotTable, pivotCells, sourceTable } from './pivot.js';
import { RulesDialog } from './SheetRules.jsx';
import { ValidationDialog, ChoicePicker } from './SheetValidation.jsx';
import { CellPicture, PictureCellDialog } from './SheetPicture.jsx';
import { CustomFormatDialog } from './SheetNumFmt.jsx';
import { heightOf, setHeights, MIN_H, MAX_H, DEFAULT_H } from './rowheights.js';
import { rowTops, rowWindow, WINDOW_FROM, colLefts, colWindow, COLS_FROM } from './rowwindow.js';
import { dataEdge, lastUsed } from './jumpkeys.js';
import { validationAt, checkEntry, isTicked, withChoices, choicesFrom, chipColour, chipsOf, breaksRule, describeCheck } from './validation.js';
import { columnValues, adjustFilter, filterArea, columnFiltered, slicerAsFilter, adjustSlicers, sheetHiddenRows, formulaHiddenRows } from './filter.js';
import { SlicerCard } from './SheetSlicer.jsx';
import { describeCondition } from './filtercond.js';
import { nextViewName, cleanViewName, adjustViews, viewSheet, viewList, viewLink } from './views.js';
import { setHidden, anyHidden, hiddenRuns } from './hide.js';
import { addGroup, removeGroups, toggleGroup, collapsedOn, toggleAt } from './groups.js';
import { FilterMenu } from './SheetFilter.jsx';
import { TAB_COLOURS, tabColorOf, tabColorName } from './tabcolor.js';
import { placesAfter, moveSheet, copySheet, shownSheet } from './sheetorder.js';
import { SheetPreview, SheetChanges } from './SheetPreview.jsx';
import { VersionHistory } from '../VersionHistory.jsx';
import { ruleStyle, ruleContext } from './condformat.js';
import { bandStyle } from './bands.js';
import { copyFormats, paintFormats } from './paint.js';
import { BandsDialog } from './SheetBands.jsx';
import { ColumnStatsDialog } from './SheetStats.jsx';
import { sheetPrintHtml, sheetEmailHtml, usedArea } from './sheetprint.js';
import { DRAFT_KEY } from '../docs/blocks.js';
const MAX_EMAIL_CELLS = 5000; // (a bigger table is better as an attachment)
import { viewOnly } from '../drive/viewonly.js';
import { addToTasksWithToast, dueFromText } from '../tasks/addtask.js';
import { SheetToTasksDialog } from './SheetToTasks.jsx';
import { printHtml } from '../mail/mailprint.js';
import { useUndo, undoKey } from '../useUndo.js';
import { useFormulaAssist } from './FormulaAssist.jsx';
import { box, mergeLayout, mergeAt, addMerge, removeMerges, growToMerges, stepWithMerges } from './merge.js';
import { SheetFind } from './SheetFind.jsx';
import { brokenProtections, protectionsAt, mayEdit, rangeBox } from './protect.js';
import { ProtectDialog } from './SheetProtect.jsx';
import { MailMergeDialog } from './MailMerge.jsx';
import { useMailStatus } from '../../mailStatus.js';
import { fillCells, fillTarget, fillSources, selectionStats } from './fill.js';

const SEL_COLORS = ['#1a73e8', '#d93025', '#188038', '#e37400', '#8430ce', '#00796b', '#c2185b', '#5f6368'];
const colorFor = (id) => SEL_COLORS[[...String(id)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7) % SEL_COLORS.length];
import { importBook, importWeb, onImports, refreshImports, refreshWeb } from './imports.js';
import { GoalSeekDialog } from './SheetGoalSeek.jsx';
import { CompareSheets } from './SheetCompare.jsx';
import { SheetTimeline } from './SheetTimeline.jsx';
import { guessTimeline, timelineTable, timelineCards, nextTimelineName } from './timeline.js';
import { createEvaluator, bookEvaluator, display, colName, cellKey, parseRef, shiftFormula, colIndex, serialDate } from './formula.js';
import { NUMBER_FORMATS, CURRENCIES, DATE_STYLES, BORDERS, borderFor, decimals, formatNumber, cellStyle, mergeFormat, VALIGNS, ROTATIONS, codeColour, typedNumber, typedDate, typedCells } from './cellformat.js';
import { parseCsv, csvSeparator } from './csvread.js';
import { csvCell } from '../../csvcell.js'; // (the same reader as the server's: semicolon files, a byte-order mark)

const TEXT_COLORS = [['', 'Automatic'], ['#c5221f', 'Red'], ['#e37400', 'Orange'], ['#188038', 'Green'], ['#1a73e8', 'Blue'], ['#8430ce', 'Purple'], ['#5f6368', 'Grey']];
const FILLS = [['', 'None'], ['#fce8e6', 'Light red'], ['#fef7e0', 'Light yellow'], ['#e6f4ea', 'Light green'], ['#e8f0fe', 'Light blue'], ['#f3e8fd', 'Light purple'], ['#f1f3f4', 'Light grey']];

const MIN_ROWS = 100;
const DEFAULT_W = 100; // column width in pixels when none is set
const MIN_W = 30, MAX_W = 800;
const MIN_COLS = 26;

function sheetSize(cells, spilled = []) {
  let rows = 0, cols = 0;
  for (const k of [...Object.keys(cells), ...spilled]) {
    const p = parseRef(k);
    if (p) { rows = Math.max(rows, p.r + 1); cols = Math.max(cols, p.c + 1); }
  }
  return { rows: Math.max(MIN_ROWS, rows + 20), cols: Math.max(MIN_COLS, cols + 5) };
}

const SHEET_ZOOMS = [50, 75, 90, 100, 110, 125, 150, 200];

export default function SheetEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const [file, setFile] = useState(null);
  const [data, setData] = useState(null);
  const [active, setActive] = useState(0);
  const [sel, setSel] = useState({ c: 0, r: 0 });
  const [anchor, setAnchor] = useState(null);
  const [editing, setEditing] = useState(null); // null | 'cell' | 'bar'
  const [draft, setDraft] = useState('');
  const assist = useFormulaAssist(draft, setDraft, !!editing, data?.functions);
  const [dialog, setDialog] = useState(null);
  const mail = useMailStatus();
  const [nameBox, setNameBox] = useState(null); // what's being typed in the name box
  const dataRef = useRef(null);
  const gridRef = useRef();
  // Zoom (kept with your account, for every spreadsheet): the grid, its charts and slicers drawn bigger or
  // smaller. Screen distances (dragging, where things land) are divided by it to get the grid's own sizes.
  const [zoom, setZoomState] = useState(100);
  const zRef = useRef(1);
  zRef.current = zoom / 100;
  useEffect(() => { get('/doc-prefs').then((p) => setZoomState(p.sheet_zoom || 100)).catch(() => {}); }, []);
  const setZoom = (z) => { setZoomState(z); put('/doc-prefs', { sheet_zoom: z }).catch(() => {}); };
  const clip = useRef(null);
  const [status, setStatus] = useState('connecting');
  const [others, setOthers] = useState([]);
  const readOnly = (file?.role === 'viewer' || file?.role === 'commenter') || !!file?.locked_at;
  const canComment = !!file && file.role !== 'viewer'; // commenters too, and on locked files
  // Comments on cells.
  const [params] = useSearchParams();
  const { threads, fresh, seenAt, markSeen } = useComments(file?.id);
  const [panel, setPanel] = useState(!!params.get('comment'));
  const [thread, setThread] = useState(params.get('comment'));
  const [pending, setPending] = useState(null);
  const [ctx, setCtx] = useState(null); // right-click menu: { x, y, kind: 'row' | 'col' | 'cell' }
  const closeCtx = useCallback(() => setCtx(null), []);

  // The spreadsheet is shared live (Yjs): everyone's changes arrive cell by cell.
  const [{ ydoc, provider }, setLink] = useState({});
  useEffect(() => {
    let alive = true;
    openFileDetails(get, id).then((f) => { // without a connection, the copy kept on this device
      if (!alive) return;
      setFile(f);
      document.title = `${f.name} · Sheets`;
      const ydoc = new Y.Doc();
      const url = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws/collab`;
      const provider = new WebsocketProvider(url, f.id, ydoc, { maxBackoffTime: 5000, connect: false }); // connected once the kept copy is in (KeptCopy.jsx)
      provider.awareness.setLocalStateField('user', { id: user.id, name: user.name, color: colorFor(user.id) });
      const show = () => { const next = jsonFromSheetDoc(ydoc); dataRef.current = next; setData(next); };
      ydoc.on('update', show);
      provider.on('sync', (synced) => { if (synced) { show(); setStatus('saved'); } });
      provider.on('status', ({ status: st }) => setStatus(st === 'connected' ? (provider.synced ? 'saved' : 'connecting') : st === 'disconnected' ? 'offline' : 'connecting'));
      provider.on('connection-close', (e) => { if (e?.code === 4000) window.location.reload(); }); // a version was restored
      provider.awareness.on('change', () => setOthers([...provider.awareness.getStates().entries()]
        .filter(([cid, st]) => cid !== ydoc.clientID && st.user).map(([cid, st]) => ({ cid, ...st.user, sel: st.sel }))));
      setLink({ ydoc, provider });
    }).catch((e) => { if (e.status === 404) { navigate(`/access/${id}`, { replace: true }); return; } toast(e.message, 'error'); navigate(e.offline ? '/' : '/drive'); });
    return () => { alive = false; document.title = 'Workspace'; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => () => { provider?.destroy(); ydoc?.destroy(); }, [provider, ydoc]);
  // Kept on this device: opens without a connection, and changes made offline survive closing the tab.
  const { fromDevice, rebuilt } = useKeptCopy(file, ydoc, provider);
  const history = useUndo(ydoc, (d) => d.getArray('sheets'));

  // Tell the others which cell is selected.
  useEffect(() => { provider?.awareness.setLocalStateField('sel', { sheet: active, k: cellKey(sel.c, sel.r) }); }, [provider, active, sel]);

  const sheet = data?.sheets[Math.min(active, (data?.sheets.length || 1) - 1)];
  const cells = sheet?.cells || {};
  const formats = sheet?.formats || {};
  const notes = sheet?.notes || {}; // cell notes: plain text shown when the cell is pointed at or selected
  const charts = sheet?.charts || {};
  const pictures = sheet?.pictures || {};
  const colWidths = sheet?.colWidths || {};
  const rules = sheet?.rules || [];
  const bands = sheet?.bands || [];
  const validations = sheet?.validations || [];
  const merges = useMemo(() => sheet?.merges || [], [sheet?.merges]);
  const layout = useMemo(() => mergeLayout(merges), [merges]);
  const [picker, setPicker] = useState(null); // { key }: the choices of a dropdown cell are open
  const frozen = { rows: sheet?.frozen?.rows || 0, cols: sheet?.frozen?.cols || 0 };
  const [resizing, setResizing] = useState(null); // { c, w } while a column edge is dragged
  const widthOf = (c) => (resizing?.c === c ? resizing.w : colWidths[colName(c)] ?? DEFAULT_W);
  const [resizingRow, setResizingRow] = useState(null); // { r, h } while a row's bottom edge is dragged
  const rowH = (r) => (resizingRow?.r === r ? resizingRow.h : heightOf(sheet?.rowHeights, r));
  // Frozen rows and columns stay put while scrolling: their offsets, measured from the grid.
  const [stick, setStick] = useState({ top: [], left: [] });
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid || (!frozen.rows && !frozen.cols)) { if (stick.top.length || stick.left.length) setStick({ top: [], left: [] }); return; }
    const heads = grid.querySelectorAll('thead th');
    const trs = grid.querySelectorAll('tbody tr');
    const top = Array.from({ length: frozen.rows }, (_, r) => trs[r]?.offsetTop ?? 0);
    // From widths, not offsetLeft: a frozen heading is sticky itself, so its offsetLeft moves with the scroll.
    const left = [];
    for (let c = 0, x = heads[0]?.offsetWidth ?? 0; c < frozen.cols; c++) { left.push(x); x += heads[c + 1]?.offsetWidth ?? 0; }
    if (top.join() !== stick.top.join() || left.join() !== stick.left.join()) setStick({ top, left });
  });
  const names = sheet?.names || null; // named ranges: { Tax: 'B1' }
  // Protections on this sheet that keep this person out: whole-sheet ones get a banner, ranges are hatched.
  const guards = useMemo(() => (sheet?.protected || []).filter((p) => !p.warn && file && !mayEdit(p, user.id, file.owner_id)), [sheet?.protected, file, user.id]);
  const sheetGuard = guards.find((p) => !p.range);
  const guardBoxes = useMemo(() => guards.filter((p) => p.range).map((p) => rangeBox(p.range)).filter(Boolean), [guards]);
  const guarded = (c, r) => guardBoxes.some((b) => c >= b.c1 && c <= b.c2 && r >= b.r1 && r <= b.r2);
  // Formulas can use the other sheets too (Sheet2!A1).
  // …and other spreadsheets (IMPORTRANGE), loaded in the background and checked again each minute and on coming back to the tab.
  const [importsAt, setImportsAt] = useState(0);
  useEffect(() => {
    const off = onImports(() => setImportsAt((n) => n + 1));
    const t = setInterval(refreshImports, 60000);
    const w = setInterval(refreshWeb, 5 * 60000); // IMPORTDATA / IMPORTHTML: pages on the internet, every 5 minutes
    window.addEventListener('focus', refreshImports); // back from the other spreadsheet: its latest
    return () => { off(); clearInterval(t); clearInterval(w); window.removeEventListener('focus', refreshImports); };
  }, []);
  const evaluate = useMemo(() => (data?.sheets ? bookEvaluator(data.sheets, Math.min(active, data.sheets.length - 1), { book: importBook, web: importWeb, depth: 0 }, data.functions, formulaHiddenRows) : createEvaluator(cells, names)), [data?.sheets, data?.functions, active, cells, names, importsAt]);
  const ruleCtx = useMemo(() => ruleContext(evaluate, evaluate.formulaAt), [evaluate]); // for whole-range and custom formula rules
  // A cell's value on this sheet (sheet null) or another tab by name, for dropdowns taking their choices from a range.
  const valueOf = useMemo(() => {
    const others = new Map();
    return (name, key) => {
      if (!name || !data?.sheets) return evaluate(key);
      const i = data.sheets.findIndex((s) => String(s.name).toLowerCase() === String(name).toLowerCase());
      if (i < 0) return null;
      if (i === Math.min(active, data.sheets.length - 1)) return evaluate(key);
      if (!others.has(i)) others.set(i, bookEvaluator(data.sheets, i, { book: importBook, web: importWeb, depth: 0 }, data.functions, formulaHiddenRows));
      return others.get(i)(key);
    };
  }, [evaluate, data?.sheets, data?.functions, active]);
  const { rows, cols } = useMemo(() => sheetSize(cells, evaluate.spilledKeys?.() || []), [cells, evaluate]);
  // A big sheet draws only the rows near the screen (rowwindow.js); `view` is the grid's scroll position and height.
  const [view, setView] = useState({ top: 0, height: 1500, left: 0, width: 2500 });
  const windowed = rows > WINDOW_FROM, wide = cols > COLS_FROM;
  const viewOf = (g) => ({ top: g.scrollTop, height: g.clientHeight, left: g.scrollLeft, width: g.clientWidth });
  // The filter: which rows it hides, and where its headings are.
  const sheetFilter = sheet?.filter || null;
  // A filter view open on this screen only: { id } for a saved one, { temp, sheet } for a temporary one.
  const [fv, setFv] = useState(() => (params.get('fv') ? { id: params.get('fv') } : null));
  const fvSeen = useRef(false);
  const viewFilter = fv ? (fv.temp || sheet?.views?.[fv.id] || null) : null;
  const filter = fv ? viewFilter : sheetFilter; // what the ▾ buttons and hidden rows follow
  useEffect(() => {
    if (!data || !fv) return;
    if (fv.temp) { if (fv.sheet !== active) setFv(null); return; }
    const at = viewSheet(data.sheets, fv.id);
    if (at < 0) { setFv(null); toast(fvSeen.current ? 'The filter view was deleted' : 'That filter view no longer exists', fvSeen.current ? undefined : 'error'); return; }
    if (!fvSeen.current) { fvSeen.current = true; if (at !== active) setActive(at); return; }
    if (at !== active) setFv(null);
  }, [data, active, fv]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opened from a link to one of its sheets (#sheet=its name), or to cells on it (&range=B2:C4): there, once the
  // spreadsheet is in (and again when such a link is opened while it's open).
  const sheetJumped = useRef(false);
  const jumpRef = useRef(null);
  const goToRef = useRef(null); // goTo (below), for a link's range
  useEffect(() => {
    if (sheetJumped.current || !data?.sheets) return;
    sheetJumped.current = true;
    jumpRef.current?.();
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = () => jumpRef.current?.();
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const hide = sheet?.hide || null; // rows and columns hidden by hand
  const groups = sheet?.groups || null; // grouped rows and columns (collapsed ones are hidden too)
  const slicers = sheet?.slicers || {};
  // A timeline sheet: its source table's values, worked out as on that sheet.
  const timelineSrc = sheet?.timeline ? data.sheets.findIndex((x) => x.name === sheet.timeline.source && !x.timeline) : -1;
  const timelineData = useMemo(() => {
    if (!sheet?.timeline || timelineSrc < 0) return null;
    const src = data.sheets[timelineSrc];
    const ev = bookEvaluator(data.sheets, timelineSrc, { book: importBook, web: importWeb, depth: 0 }, data.functions, formulaHiddenRows);
    const plain = (k) => { let v; try { v = ev(k); } catch { v = ''; } return Array.isArray(v) ? (v[0]?.[0] ?? v[0]) : v; };
    const t = sheet.timeline, fm = src.formats || {};
    return { table: timelineTable(t, src.cells, plain, cellKey), isDate: (i) => fm[cellKey(t.c1 + i, t.r1 + 1)]?.num === 'date' };
  }, [data?.sheets, data?.functions, sheet?.timeline, timelineSrc, importsAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const hidden = useMemo(() => sheetHiddenRows({ cells, filter, slicers, hide, groups }, evaluate), [filter, slicers, cells, evaluate, hide, groups]);
  const tops = useMemo(() => (windowed ? rowTops(rows, (r) => heightOf(sheet?.rowHeights, r), hidden) : null), [windowed, rows, sheet?.rowHeights, hidden]);
  const rowList = useMemo(() => {
    if (!windowed) return Array.from({ length: rows }, (_, r) => r);
    const z = zoom / 100, y = view.top / z - 25; // 25: the column letters above row 1
    return rowWindow(tops, y - 800, y + view.height / z + 800, { frozen: frozen.rows, spans: layout.spans });
  }, [windowed, rows, tops, view, zoom, frozen.rows, layout]);
  const scrollRaf = useRef(0);
  const onGridScroll = useCallback((e) => {
    const g = e.currentTarget;
    if ((!windowed && !wide) || scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => { scrollRaf.current = 0; setView(viewOf(g)); });
  }, [windowed, wide]);
  // Moving to a cell that isn't drawn (keyboard, Go to, find…) scrolls there first, so the cell is drawn to show.
  const hiddenCols = useMemo(() => new Set([...(hide?.cols || []), ...collapsedOn(groups, 'col')]), [hide, groups]);
  // The same for the columns of a wide sheet.
  const lefts = useMemo(() => (wide ? colLefts(cols, widthOf, hiddenCols) : null), [wide, cols, colWidths, resizing, hiddenCols]); // eslint-disable-line react-hooks/exhaustive-deps
  const colList = useMemo(() => {
    if (!wide) return Array.from({ length: cols }, (_, c) => c);
    const z = zoom / 100, x = view.left / z - 48; // 48: the row numbers left of column A
    return colWindow(lefts, x - 600, x + view.width / z + 600, { frozen: frozen.cols, spans: layout.spans });
  }, [wide, cols, lefts, view, zoom, frozen.cols, layout]);
  useLayoutEffect(() => {
    const g = gridRef.current;
    if (!g) return;
    const z = zoom / 100;
    let moved = false;
    if (windowed && sel.r >= frozen.rows && !rowList.includes(sel.r)) { g.scrollTop = Math.max(0, (tops[sel.r] + 25) * z - g.clientHeight / 2); moved = true; }
    if (wide && sel.c >= frozen.cols && !colList.includes(sel.c)) { g.scrollLeft = Math.max(0, (lefts[sel.c] + 48) * z - g.clientWidth / 2); moved = true; }
    if (moved) setView(viewOf(g));
  }, [sel.r, sel.c]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const g = gridRef.current;
    if (!(windowed || wide) || !g) return undefined;
    setView(viewOf(g));
    const resized = () => setView(viewOf(g));
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, [windowed, wide]);
  const groupToggle = useMemo(() => ({ row: toggleAt(groups, 'row'), col: toggleAt(groups, 'col') }), [groups]);
  const inGroup = (axis, i) => (groups || []).some((g) => g.axis === axis && i >= g.from && i <= g.to);
  const flipGroup = (axis, from) => writeSheet((sh) => ({ groups: toggleGroup(sh.groups, axis, from) }));
  // Where to put the "show hidden" buttons: on the heading just after each run (or just before, at the end).
  const unhideAt = useMemo(() => {
    const at = { row: new Map(), col: new Map() };
    for (const [axis, list] of [['row', hide?.rows], ['col', hide?.cols]]) {
      for (const [a, b] of hiddenRuns(list)) { if (a > 0) at[axis].set(a - 1, { a, b, side: 'after' }); else at[axis].set(b + 1, { a, b, side: 'before' }); }
    }
    return at;
  }, [hide]);
  const fArea = useMemo(() => (filter ? filterArea(filter, cells) : null), [filter, cells]);
  const [filterMenu, setFilterMenu] = useState(null); // { c }
  // Find and replace: the bar ({ replace, n }), and the cells it highlights.
  const [finding, setFinding] = useState(null);
  const [hits, setHits] = useState(null); // { keys: Set, current }
  const shown = useCallback((k) => { const v = evaluate(k); return formatNumber(v, formats[k]) ?? display(v); }, [evaluate, formats]);
  useEffect(() => {
    const onKey = (e) => {
      const k = e.key.toLowerCase();
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (k !== 'f' && k !== 'h')) return;
      if (document.querySelector('.modal-backdrop')) return;
      e.preventDefault();
      setFinding((f) => ({ replace: k === 'h' || !!f?.replace, n: (f?.n || 0) + 1 }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Protected ranges: confirmed warnings (by id) aren't asked about again while the sheet is open.
  const warned = useRef(new Set());
  function commitData(next) {
    if (readOnly || !ydoc) return;
    const broken = brokenProtections(dataRef.current, next, user.id, file.owner_id, { warnings: true }).filter(({ p }) => !warned.current.has(p.id));
    const hard = broken.find(({ p }) => !p.warn);
    if (hard) { toast(`${hard.p.range ? `${hard.sheet}!${hard.p.range}` : `The sheet “${hard.sheet}”`} is protected${hard.p.desc ? ` (${hard.p.desc})` : ''}. Only some people can change it.`, 'error'); return; }
    if (broken.length) { setDialog({ type: 'protect-warn', next, list: broken }); return; }
    dataRef.current = next;
    setData(next);
    applySheetJson(ydoc, next); // only the cells that changed go to the others
  }

  function writeCells(updates) {
    if (readOnly) return;
    if (dataRef.current.sheets[active]?.timeline) return; // (a timeline has no cells of its own)
    if (dataRef.current.sheets[active]?.pivot) { toast('This sheet is a pivot table: change it with Edit pivot table above', 'error'); return; }
    const cur = dataRef.current;
    const sheets = cur.sheets.map((s, i) => {
      if (i !== active) return s;
      const nextCells = { ...s.cells };
      for (const [k, v] of Object.entries(updates)) { if (v === '' || v == null) delete nextCells[k]; else nextCells[k] = v; }
      return { ...s, cells: nextCells };
    });
    commitData({ ...cur, sheets });
  }

  /** One cell's value and (when given) its number format, in one step (one Undo). */
  function writeTyped(key, value, fmt) {
    if (readOnly) return;
    if (dataRef.current.sheets[active]?.pivot) { toast('This sheet is a pivot table: change it with Edit pivot table above', 'error'); return; }
    const cur = dataRef.current;
    const sheets = cur.sheets.map((s, i) => {
      if (i !== active) return s;
      if (!fmt) return { ...s, cells: { ...s.cells, [key]: value } };
      const m = mergeFormat(s.formats?.[key], fmt);
      return { ...s, cells: { ...s.cells, [key]: value }, formats: { ...(s.formats || {}), [key]: m } };
    });
    commitData({ ...cur, sheets });
  }

  /** Apply a format change to every selected cell. */
  /** change: the same for every selected cell, or fn(key, c, r, format) → change (borders depend on the place). */
  function writeFormats(change) {
    if (readOnly) return;
    const cur = dataRef.current;
    const sheets = cur.sheets.map((s, i) => {
      if (i !== active) return s;
      const f = { ...(s.formats || {}) };
      for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) {
        const k = cellKey(c, r);
        const m = mergeFormat(f[k], typeof change === 'function' ? change(k, c, r, f[k]) : change);
        if (m) f[k] = m; else delete f[k];
      }
      return { ...s, formats: f };
    });
    commitData({ ...cur, sheets });
  }

  // Paint format: { pattern, sticky } while the brush is on; the next selection made with the mouse
  // takes the copied formatting (once, or until Esc after a double-click).
  const [painter, setPainter] = useState(null);
  const rangeRef = useRef(null);
  const startPaint = (sticky) => setPainter({ pattern: copyFormats(sheet?.formats, range), sticky });
  useEffect(() => {
    if (!painter) return undefined;
    const up = () => setTimeout(() => {
      const target = rangeRef.current;
      if (!target || readOnly) return;
      const cur = dataRef.current;
      commitData({ ...cur, sheets: cur.sheets.map((sh, i) => (i === active ? { ...sh, formats: paintFormats(sh.formats, target, painter.pattern) } : sh)) });
      if (!painter.sticky) setPainter(null);
    }, 0);
    const esc = (e) => { if (e.key === 'Escape') setPainter(null); };
    const grid = gridRef.current;
    grid?.addEventListener('mouseup', up);
    window.addEventListener('keydown', esc);
    return () => { grid?.removeEventListener('mouseup', up); window.removeEventListener('keydown', esc); };
  }, [painter, active, readOnly]);

  /** Merge the selected cells (keeping the top-left value), or unmerge what the selection touches. */
  function toggleMerge() {
    if (readOnly) return;
    const cur = dataRef.current;
    const inMerge = mergeAt(merges, sel.c, sel.r);
    const one = range.c1 === range.c2 && range.r1 === range.r2;
    if (one && !inMerge) { toast('Select two or more cells to merge'); return; }
    let dropped = 0;
    const sheets = cur.sheets.map((sh, i) => {
      if (i !== active) return sh;
      if (inMerge && (one || (range.c1 === inMerge.c1 && range.r1 === inMerge.r1 && range.c2 === inMerge.c2 && range.r2 === inMerge.r2))) {
        const left = removeMerges(sh.merges || [], range);
        return { ...sh, merges: left };
      }
      const nextCells = { ...sh.cells };
      for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) {
        const k = cellKey(c, r);
        if ((c !== range.c1 || r !== range.r1) && nextCells[k] !== undefined && nextCells[k] !== '') { delete nextCells[k]; dropped++; }
      }
      return { ...sh, cells: nextCells, merges: addMerge(sh.merges || [], range) };
    });
    commitData({ ...cur, sheets });
    setAnchor(null);
    setSel({ c: range.c1, r: range.r1 });
    if (dropped) toast(`Merged: only the top-left value is kept (${dropped} other ${dropped === 1 ? 'value' : 'values'} cleared; Undo brings them back)`);
  }

  /** Change this sheet's own settings (column widths, frozen panes): fn(sheet) → changes. */
  // Cell notes: { key, text, x, y } while one is being written.
  const [noteEdit, setNoteEdit] = useState(null);
  const editNote = (key = cellKey(sel.c, sel.r)) => {
    if (readOnly) return;
    const r = gridRef.current?.querySelector(`[data-k="${key}"]`)?.getBoundingClientRect();
    setNoteEdit({ key, text: (dataRef.current.sheets[active]?.notes || {})[key] || '', x: r ? r.right + 4 : 200, y: r ? r.top : 200 });
  };
  const saveNote = (key, text) => {
    const t = String(text || '').replace(/\r\n?/g, '\n').trim().slice(0, 2000);
    writeSheet((sh) => { const n = { ...(sh.notes || {}) }; if (t) n[key] = t; else delete n[key]; return { notes: n }; });
  };
  function writeSheet(fn) {
    if (readOnly) return;
    const cur = dataRef.current;
    // Each change of this kind (hiding, freezing, widths, a picture moved…) is a step of its own for Undo, however
    // soon after another it comes: typing's changes a moment apart still go together.
    history.ownStep();
    commitData({ ...cur, sheets: cur.sheets.map((s, i) => (i === active ? { ...s, ...fn(s) } : s)) });
    history.ownStep();
  }
  useEffect(() => {
    if (!data?.sheets?.[active]?.hidden) return;
    const shown = data.sheets.findIndex((x) => !x.hidden);
    if (shown >= 0) { setActive(shown); setSel({ c: 0, r: 0 }); setAnchor(null); }
  }, [data, active]);
  /** Sheets moved, copied or removed: comments on them go with them (a removed sheet's are marked as gone). */
  function reorderSheets(next, op, to) {
    const cur = dataRef.current;
    const places = placesAfter(cur.sheets.length, op);
    commitData({ ...cur, sheets: next });
    for (const t of threads) {
      const was = t.anchor?.sheet || 0;
      if (!t.anchor?.cell || t.anchor.gone || places[was] === was) continue;
      patch(`/comments/${file.id}/${t.id}`, { anchor: places[was] === null ? { ...t.anchor, gone: true } : { ...t.anchor, sheet: places[was] } }).catch(() => {});
    }
    setActive(to); setSel({ c: 0, r: 0 }); setAnchor(null);
  }
  const dragTab = useRef(null); // a tab being dragged to a new place (its sheet's place)
  const [dropAt, setDropAt] = useState(null);
  const newSheetId = () => (crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^\w]/g, '').slice(0, 20);
  // (pictures, charts and slicers over the cells to its right, or below, move with their cells)
  const resized = (s, next) => ({ ...next, ...Object.fromEntries(['pictures', 'charts', 'slicers'].filter((k) => s[k]).map((k) => [k, movePictures(s[k], s, { ...s, ...next })])) });
  const setWidth = (c, w) => writeSheet((s) => resized(s, { colWidths: { ...(s.colWidths || {}), [colName(c)]: Math.round(Math.max(MIN_W, Math.min(MAX_W, w))) } }));
  /** Hide rows or columns a..b (or show them again). The selection steps off any it hides. */
  const hideSpan = (axis, a, b, show = false) => {
    writeSheet((s) => ({ hide: setHidden(s.hide, axis, a, b, show) }));
    if (!show) {
      const limit = axis === 'row' ? rows : cols;
      const to = b + 1 < limit ? b + 1 : Math.max(0, a - 1);
      setAnchor(null);
      setSel((p) => (axis === 'row' ? { ...p, r: to } : { ...p, c: to }));
    }
    gridRef.current?.focus();
  };
  const setFrozen = (rowsN, colsN) => writeSheet((s) => {
    const f = { rows: rowsN ?? (s.frozen?.rows || 0), cols: colsN ?? (s.frozen?.cols || 0) };
    return { frozen: f.rows || f.cols ? f : null };
  });
  /** Rows a..b (0-based) to h pixels tall, or back to the standard height (h empty). */
  const setRowHeight = (a, b, h) => writeSheet((sh) => resized(sh, { rowHeights: setHeights(sh.rowHeights, a, b, h) }));
  /** Drag a row number's bottom edge to make the row taller or shorter; double-click for the standard height. */
  const startRowResize = (r) => (e) => {
    if (readOnly || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const y0 = e.clientY, z = zRef.current, h0 = rowH(r) || e.currentTarget.parentElement.getBoundingClientRect().height / z;
    const move = (ev) => setResizingRow({ r, h: Math.max(MIN_H, Math.min(MAX_H, h0 + (ev.clientY - y0) / z)) });
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      setResizingRow(null);
      if (Math.abs(ev.clientY - y0) > 1) setRowHeight(r, r, h0 + (ev.clientY - y0) / z);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  /** Drag a column heading's right edge to resize it; double-click to fit its contents. */
  const startResize = (c) => (e) => {
    if (readOnly || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, w0 = widthOf(c), z = zRef.current;
    const move = (ev) => setResizing({ c, w: Math.max(MIN_W, Math.min(MAX_W, w0 + (ev.clientX - x0) / z)) });
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      setResizing(null);
      if (Math.abs(ev.clientX - x0) > 1) setWidth(c, w0 + (ev.clientX - x0) / z);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const fitColumn = (c) => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `13px ${getComputedStyle(gridRef.current || document.body).fontFamily}`;
    let w = ctx.measureText(colName(c)).width;
    for (const [k, raw] of Object.entries(cells)) {
      const p = parseRef(k);
      if (!p || p.c !== c || raw === '') continue;
      const v = evaluate(k);
      const f = formats[k];
      ctx.font = `${f?.b ? 'bold ' : ''}${f?.i ? 'italic ' : ''}13px ${getComputedStyle(gridRef.current || document.body).fontFamily}`;
      w = Math.max(w, ctx.measureText(String(formatNumber(v, f) ?? display(v))).width);
    }
    setWidth(c, w + 18);
  };

  /** Add, change (chart) or remove (id, null) a chart on this sheet. */
  function writePicture(id, picture) {
    if (readOnly) return;
    const cur = dataRef.current;
    const sheets = cur.sheets.map((s, i) => {
      if (i !== active) return s;
      const p = { ...(s.pictures || {}) };
      if (picture) p[id] = picture; else delete p[id];
      return { ...s, pictures: p };
    });
    history.ownStep();
    commitData({ ...cur, sheets });
    history.ownStep();
  }
  function writeChart(id, chart) {
    if (readOnly) return;
    const cur = dataRef.current;
    const sheets = cur.sheets.map((s, i) => {
      if (i !== active) return s;
      const c = { ...(s.charts || {}) };
      if (chart) c[id] = chart; else delete c[id];
      return { ...s, charts: c };
    });
    history.ownStep();
    commitData({ ...cur, sheets });
    history.ownStep();
  }

  /** A new chart of the selected cells (or, with one cell selected, the data around it), placed to their right. */
  function newChart() {
    const g = anchor ? range : dataRegion(sel, (c, r) => cells[cellKey(c, r)] !== undefined && cells[cellKey(c, r)] !== '');
    const wrap = gridRef.current;
    const td = wrap?.querySelector(`[data-k="${cellKey(Math.min(g.c2 + 1, cols - 1), g.r1)}"]`);
    let x = 160, y = 40;
    if (td && wrap) { const a = td.getBoundingClientRect(), b = wrap.getBoundingClientRect(), z = zRef.current; x = (a.left - b.left + wrap.scrollLeft) / z + 12; y = (a.top - b.top + wrap.scrollTop) / z; }
    const cid = (crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^\w]/g, '').slice(0, 20);
    setDialog({ type: 'chart', chart: { id: null, newId: cid, type: 'column', range: rangeText(g), title: '', ...keptAt({ x: Math.round(x), y: Math.round(y) }), w: 480, h: 300 } }); // (placed on the sheet as shown)
  }

  /** Insert or delete rows or columns on this sheet ({ axis, at, count }; count < 0 deletes). */
  function changeStructure(change) {
    if (readOnly) return;
    const cur = dataRef.current;
    // References to this sheet from the others move too. (A step of its own for Undo.)
    history.ownStep();
    commitData({ ...cur, sheets: adjustOtherSheets(cur.sheets, active, change).map((s, i) => { if (i !== active) return s; const a = applyStructure(s, change); return { ...a, ...(s.filter && { filter: adjustFilter(s.filter, change) }), ...(a.slicers && { slicers: adjustSlicers(a.slicers, change) }), ...(s.views && { views: adjustViews(s.views, change) }) }; }) }); // (slicers as applyStructure moved them, their ranges adjusted)
    history.ownStep();
    // Comments move with their cell; a deleted cell's thread is marked as such.
    for (const t of threads) {
      if ((t.anchor?.sheet || 0) !== active || !t.anchor?.cell || t.anchor.gone) continue;
      const k = adjustKey(t.anchor.cell, change);
      if (k !== t.anchor.cell) patch(`/comments/${file.id}/${t.id}`, { anchor: k ? { ...t.anchor, cell: k } : { ...t.anchor, gone: true } }).catch(() => {});
    }
    setAnchor(null);
    if (change.count < 0) setSel((s) => ({ c: change.axis === 'col' ? Math.min(s.c, change.at) : s.c, r: change.axis === 'row' ? Math.min(s.r, change.at) : s.r }));
    gridRef.current?.focus();
  }

  /** Sort rows of a range by one column. */
  function sortBy({ range: g, by, desc, header }) {
    if (readOnly) return;
    if (merges.some((m) => { const b = box(m); return b && b.c1 <= g.c2 && g.c1 <= b.c2 && b.r1 <= g.r2 && g.r1 <= b.r2; })) { toast('Unmerge the cells in these rows before sorting them', 'error'); return; }
    const cur = dataRef.current;
    const sheets = cur.sheets.map((s, i) => (i === active ? { ...s, ...sortRange(s, g, by, { desc, header, value: evaluate }) } : s));
    commitData({ ...cur, sheets });
    toast(`Sorted rows ${g.r1 + (header ? 2 : 1)}–${g.r2 + 1} by column ${colName(by)}`);
    gridRef.current?.focus();
  }
  /** The cells a sort applies to: the selection, or with one cell selected, the table around it. */
  const sortTarget = () => (anchor ? range : dataRegion(sel, (c, r) => cells[cellKey(c, r)] !== undefined && cells[cellKey(c, r)] !== ''));
  /** Data tools: they touch the rows of a range (refused across merged cells, like sorting). */
  const touchesMerge = (g) => merges.some((m) => { const b = box(m); return b && b.c1 <= g.c2 && g.c1 <= b.c2 && b.r1 <= g.r2 && g.r1 <= b.r2; });
  function dedupe(g, { header }) {
    if (readOnly) return;
    if (touchesMerge(g)) { toast('Unmerge the cells in these rows first', 'error'); return; }
    const cur = dataRef.current;
    const out = removeDuplicates(cur.sheets[active], g, { header, value: evaluate });
    if (out.removed) commitData({ ...cur, sheets: cur.sheets.map((s, i) => (i === active ? { ...s, cells: out.cells, formats: out.formats } : s)) });
    toast(out.removed ? `Removed ${out.removed} duplicate row${out.removed === 1 ? '' : 's'}; ${out.kept} left` : 'No duplicate rows');
    gridRef.current?.focus();
  }
  /** Randomise rows: the selection's rows (or the table around the cell) in a random order; a header row stays. */
  function shuffle() {
    if (readOnly) return;
    const g = sortTarget(), cur = dataRef.current;
    const header = g.r2 > g.r1 && looksLikeHeader(g, evaluate);
    const out = shuffleRows(cur.sheets[active], g, { header });
    if (out.rows < 2) { toast('Select two rows or more to shuffle'); return; }
    commitData({ ...cur, sheets: cur.sheets.map((s0, i) => (i === active ? { ...s0, cells: out.cells, formats: out.formats } : s0)) });
    toast(`Shuffled ${out.rows} rows${header ? ' (the header stays)' : ''}`);
    gridRef.current?.focus();
  }
  /** Trim whitespace, change case: on the text cells of the selection (or the table around the cell). */
  function tidyText(fn, done, none) {
    if (readOnly) return;
    const g = sortTarget(), cur = dataRef.current;
    const out = mapText(cur.sheets[active], g, fn);
    if (out.changed) commitData({ ...cur, sheets: cur.sheets.map((s, i) => (i === active ? { ...s, cells: out.cells } : s)) });
    toast(out.changed ? done(out.changed) : none);
    gridRef.current?.focus();
  }
  /** A cleanup suggestion's fix (cleanup.js), on the range the panel looks at. */
  function fixCleanup(g, s, header) {
    if (readOnly) return;
    if (s.kind === 'duplicates') { dedupe(g, { header }); return; }
    const cur = dataRef.current;
    if (s.kind === 'numbers') {
      const out = fixNumbers(cur.sheets[active], g, { header });
      if (out.changed) commitData({ ...cur, sheets: cur.sheets.map((x, i) => (i === active ? { ...x, cells: out.cells, formats: out.formats } : x)) });
      toast(`${out.changed} cell${out.changed === 1 ? '' : 's'} made numbers and dates`);
      return;
    }
    const out = s.kind === 'spaces' ? fixSpaces(cur.sheets[active], g, { header }) : fixSpelling(cur.sheets[active], g, s, { header });
    if (out.changed) commitData({ ...cur, sheets: cur.sheets.map((x, i) => (i === active ? { ...x, cells: out.cells } : x)) });
    toast(s.kind === 'spaces' ? `Tidied the spaces in ${out.changed} cell${out.changed === 1 ? '' : 's'}` : `Column ${s.col}: ${out.changed} cell${out.changed === 1 ? '' : 's'} made the same`);
  }
  function split(g, { sep }) {
    if (readOnly) return;
    const cur = dataRef.current;
    const out = splitColumn(cur.sheets[active], g, sep);
    if (out.columns < 2) { toast('Nothing to split there'); return; }
    commitData({ ...cur, sheets: cur.sheets.map((s, i) => (i === active ? { ...s, cells: out.cells } : s)) });
    toast(`Split into ${out.columns} columns${out.overwritten ? ` (${out.overwritten} cell${out.overwritten === 1 ? '' : 's'} written over)` : ''}`);
    gridRef.current?.focus();
  }
  /** Smart fill's plan for a column at a row: learnt from the examples typed in it, from the table's other columns. */
  function planSmartFillAt(target, row, ranged = false) {
    let g = ranged ? range : dataRegion({ c: target, r: row }, (c, r) => cells[cellKey(c, r)] !== undefined && cells[cellKey(c, r)] !== '');
    const has = (c, r) => cells[cellKey(c, r)] !== undefined && cells[cellKey(c, r)] !== '';
    // A table to the left across an empty column or two (or an empty column beside a table): it's learnt from
    // too; the nearest filled cell to the left on this row finds it.
    for (let guard = 0; !ranged && guard < 10; guard++) {
      let c = Math.min(g.c1, target) - 1;
      const from = c;
      while (c >= 0 && from - c < 3 && !has(c, row)) c--;
      if (c < 0 || !has(c, row)) break;
      const t = dataRegion({ c, r: row }, has);
      g = { c1: Math.min(t.c1, g.c1), c2: Math.max(t.c2, g.c2, target), r1: Math.min(t.r1, g.r1), r2: Math.max(t.r2, g.r2) };
    }
    const raw = (c, r) => { const v = evaluate(cellKey(c, r)); return v === null || v === undefined || typeof v === 'object' ? '' : String(v); };
    // The examples as they're shown (a date typed as "15 Nov 2026" is kept as a date shown so): the others as they are.
    const asShown = (c, r) => { const k = cellKey(c, r), v = evaluate(k); return v === null || v === undefined || typeof v === 'object' ? '' : (formatNumber(v, formats[k]) ?? String(v)); };
    const shown = (c, r) => (c === target ? asShown(c, r) : raw(c, r));
    const cols = [];
    for (let c = g.c1; c <= g.c2; c++) if (c !== target) cols.push(c);
    const plan = planSmartFill({ r1: g.r1, r2: g.r2, target, cols, header: g.r2 > g.r1 && looksLikeHeader(g, evaluate), value: (i, r) => shown(i, r) });
    return plan.error ? plan : { ...plan, describe: describeFill(plan.pattern, cols.map(colName)) };
  }
  /** Smart fill… (right-click): the plan for the cursor's column, shown before it fills. */
  function smartFill() {
    if (readOnly) return;
    const plan = planSmartFillAt(sel.c, sel.r, !!anchor);
    if (plan.error) { toast(plan.error); return; }
    setFillOffer(null);
    setDialog({ type: 'smartfill', col: colName(sel.c), plan, target: sel.c });
  }
  function runSmartFill({ plan, target }) {
    setFillOffer(null);
    const cur = dataRef.current, sh = cur.sheets[active];
    const next = { ...(sh.cells || {}) }, fmts = { ...(sh.formats || {}) };
    for (const f of plan.fills) {
      const k = cellKey(target, f.r);
      if (next[k] !== undefined && next[k] !== '') continue;
      // As if typed: "25 Dec 2026" a date shown so, "1,250" a number shown so (as the examples were kept).
      const typed = typedNumber(f.v) ?? typedDate(f.v);
      next[k] = typed ? String(typed.value) : f.v;
      if (typed?.fmt && !fmts[k]?.num) fmts[k] = mergeFormat(fmts[k], typed.fmt);
    }
    commitData({ ...cur, sheets: cur.sheets.map((x, i) => (i === active ? { ...x, cells: next, ...(Object.keys(fmts).length && { formats: fmts }) } : x)) });
    toast(`Filled ${plan.fills.length} cell${plan.fills.length === 1 ? '' : 's'} in column ${colName(target)}`);
    gridRef.current?.focus();
  }
  // ---- pivot tables: a sheet with { pivot } is filled from its source whenever the data changes ----
  const pivotHeadings = (src, p) => {
    const ev = createEvaluator(src.cells || {}, src.names);
    const out = [];
    for (let c = p.c1; c <= p.c2; c++) { const v = ev(cellKey(c, p.r1)); out.push({ c, label: v && typeof v !== 'object' ? String(v) : '' }); }
    return out;
  };
  /** The sheets with their pivot tables brought up to date (and whether anything changed). */
  function refreshPivots(cur) {
    let changed = false;
    const sheets = cur.sheets.map((s) => {
      if (!s.pivot) return s;
      const src = cur.sheets.find((x) => x.name === s.pivot.source);
      if (!src || src === s) return s;
      const ev = createEvaluator(src.cells || {}, src.names);
      let last = s.pivot.r1;
      for (const k of Object.keys(src.cells || {})) { const p = parseRef(k); if (p && p.c >= s.pivot.c1 && p.c <= s.pivot.c2) last = Math.max(last, p.r); }
      const shown = (k) => { const v = ev(k); return v && typeof v === 'object' ? '' : v ?? ''; };
      const rel = (c) => (c === null || c === undefined ? null : c - s.pivot.c1);
      const p = s.pivot;
      const { grid, percent } = buildPivotTable(sourceTable(p, shown, last), {
        rows: rel(p.rows), cols: rel(p.cols), value: rel(p.value), fn: p.fn,
        ...(p.values?.length && { values: p.values.map((v) => ({ col: rel(v.col), fn: v.fn })) }),
        group: p.group || null, show: p.show || 'value', sort: p.sort || 'label',
        ...(p.filter?.hide?.length && { filter: { col: rel(p.filter.col), hide: p.filter.hide } }),
      });
      const { cells: pc, formats: pf } = pivotCells(grid, { percent });
      if (JSON.stringify(pc) === JSON.stringify(s.cells || {}) && JSON.stringify(pf) === JSON.stringify(s.formats || {})) return s;
      changed = true;
      return { ...s, cells: pc, formats: pf };
    });
    return changed ? { ...cur, sheets } : null;
  }
  useEffect(() => {
    if (readOnly || !data?.sheets.some((s) => s.pivot)) return undefined;
    const t = setTimeout(() => { const next = refreshPivots(dataRef.current); if (next) commitData(next); }, 250);
    return () => clearTimeout(t);
  }, [data, readOnly]);
  function savePivot(spec, { index = null } = {}) {
    const cur = dataRef.current;
    let next;
    if (index === null) {
      let n = 1;
      while (cur.sheets.some((s) => s.name === `Pivot table ${n}`)) n++;
      next = { ...cur, sheets: [...cur.sheets, { name: `Pivot table ${n}`, cells: {}, colWidths: { A: 160 }, frozen: { rows: 1 }, pivot: spec }] };
    } else next = { ...cur, sheets: cur.sheets.map((s, i) => (i === index ? { ...s, pivot: spec } : s)) };
    commitData(refreshPivots(next) || next);
    if (index === null) { setActive(next.sheets.length - 1); setSel({ c: 0, r: 0 }); setAnchor(null); }
    setDialog(null);
  }
  function newPivot() {
    const g = sortTarget();
    if (g.r2 <= g.r1) { toast('Select a table with headings and at least one row of data first', 'error'); return; }
    if (sheet.pivot) { toast('Pick the data on another sheet first', 'error'); return; }
    const spec = { source: sheet.name, c1: g.c1, c2: g.c2, r1: g.r1, rows: g.c1, cols: null, value: g.c2 > g.c1 ? g.c2 : null, fn: 'sum' };
    setDialog({ type: 'pivot', spec, headings: pivotHeadings(sheet, spec), index: null });
  }
  /** The pivot's data as it shows (for the filter's list of values). */
  function pivotSource(spec) {
    const src = dataRef.current.sheets.find((x) => x.name === spec.source);
    if (!src) return [];
    const ev = createEvaluator(src.cells || {}, src.names);
    let last = spec.r1;
    for (const k of Object.keys(src.cells || {})) { const p = parseRef(k); if (p && p.c >= spec.c1 && p.c <= spec.c2) last = Math.max(last, p.r); }
    return sourceTable(spec, (k) => { const v = ev(k); return v && typeof v === 'object' ? '' : v ?? ''; }, last);
  }
  /** A timeline card moved: its start (and end) date written into its row of the table, as dates (or day numbers where the cell had one). */
  function moveTimelineCard(card, { start, end }) {
    const t = sheet?.timeline;
    if (!t || timelineSrc < 0 || readOnly) return;
    const src = dataRef.current.sheets[timelineSrc];
    const want = { [cellKey(t.start, card.row)]: start, ...(t.end !== null && t.end !== undefined && { [cellKey(t.end, card.row)]: end }) };
    const writes = {};
    for (const [k, day] of Object.entries(want)) {
      const raw = src.cells?.[k];
      if (typeof raw === 'string' && raw.startsWith('=')) { toast(`${src.name}!${k} is worked out by a formula: change it on that sheet`, 'error'); return; }
      if (protectionsAt(src, k).some((p) => !p.warn && !mayEdit(p, user.id, file.owner_id))) { toast(`${src.name}!${k} is protected`, 'error'); return; }
      const asNumber = raw !== undefined && raw !== '' && !Number.isNaN(Number(raw));
      const next = asNumber ? String(day) : serialDate(day);
      if (next !== raw) writes[k] = next;
    }
    if (!Object.keys(writes).length) return;
    const cur = dataRef.current;
    commitData({ ...cur, sheets: cur.sheets.map((s, i) => (i === timelineSrc ? { ...s, cells: { ...s.cells, ...writes } } : s)) });
  }
  /** A timeline sheet of the table around the cursor: its columns guessed (title, start, end, group), its zoom from how long it spans. */
  function newTimeline() {
    if (sheet.pivot || sheet.timeline) { toast('Pick a table on another sheet first', 'error'); return; }
    const g = sortTarget();
    if (g.r2 <= g.r1) { toast('Select a table with headings and at least one row with a date first', 'error'); return; }
    const spec0 = { source: sheet.name, c1: g.c1, c2: g.c2, r1: g.r1 };
    const plain = (k) => { const v = evaluate(k); return v && typeof v === 'object' && !Array.isArray(v) ? '' : Array.isArray(v) ? (v[0]?.[0] ?? '') : v; };
    const table = timelineTable(spec0, cells, plain, cellKey);
    const isDate = (i) => formats[cellKey(g.c1 + i, g.r1 + 1)]?.num === 'date';
    const guess = guessTimeline(table.headings, table.rows.map((x) => x.values), isDate);
    if (guess.start === null) { toast('This table has no column of dates to put on a timeline', 'error'); return; }
    const { cards } = timelineCards(table, guess, isDate);
    const span = cards.length ? Math.max(...cards.map((c) => c.end)) - Math.min(...cards.map((c) => c.start)) : 0;
    const abs = (i) => (i === null ? null : g.c1 + i);
    const spec = { ...spec0, title: abs(guess.title), start: abs(guess.start), end: abs(guess.end), group: abs(guess.group), scale: span <= 20 ? 'day' : span <= 120 ? 'week' : span <= 730 ? 'month' : 'quarter' };
    const cur = dataRef.current;
    const next = { ...cur, sheets: [...cur.sheets, { name: nextTimelineName(cur.sheets.map((s) => s.name)), cells: {}, colWidths: {}, timeline: spec }] };
    commitData(next);
    setActive(next.sheets.length - 1); setSel({ c: 0, r: 0 }); setAnchor(null);
  }
  function editPivot() {
    const src = data.sheets.find((x) => x.name === sheet.pivot.source);
    if (!src) { toast(`The data sheet “${sheet.pivot.source}” is gone`, 'error'); return; }
    setDialog({ type: 'pivot', spec: sheet.pivot, headings: pivotHeadings(src, sheet.pivot), index: active });
  }

  const quickSort = (desc) => { const g = sortTarget(); sortBy({ range: g, by: sel.c, desc, header: looksLikeHeader(g, evaluate) }); };

  // The selection (grown to take in any merged cells it touches, so it never cuts one in two).
  const range = growToMerges(merges, anchor ? {
    c1: Math.min(anchor.c, sel.c), c2: Math.max(anchor.c, sel.c), r1: Math.min(anchor.r, sel.r), r2: Math.max(anchor.r, sel.r),
  } : { c1: sel.c, c2: sel.c, r1: sel.r, r2: sel.r });
  rangeRef.current = range;
  const inRange = (c, r) => c >= range.c1 && c <= range.c2 && r >= range.r1 && r <= range.r2;

  // Filling: the fill handle (the square at the selection's corner) dragged over cells, or Ctrl+D / Ctrl+R.
  const [filling, setFilling] = useState(null); // the box being dragged out to
  const inFill = (c, r) => filling && c >= filling.c1 && c <= filling.c2 && r >= filling.r1 && r <= filling.r2 && !inRange(c, r);
  function fillTo(target, from = range) {
    if (readOnly || !target) return;
    const u = fillCells(cells, from, target);
    if (!Object.keys(u).length) return;
    if (dataRef.current.sheets[active]?.pivot) { toast('This sheet is a pivot table: change it with Edit pivot table above', 'error'); return; }
    // Values and formats in one change (so a protected range refuses the whole fill).
    const src = fillSources(from, target);
    const cur = dataRef.current;
    commitData({ ...cur, sheets: cur.sheets.map((s, i) => {
      if (i !== active) return s;
      const nextCells = { ...s.cells }, nextFormats = { ...(s.formats || {}) };
      for (const [k, v] of Object.entries(u)) { if (v === '' || v == null) delete nextCells[k]; else nextCells[k] = v; }
      for (const [k, from0] of Object.entries(src)) { if (s.formats?.[from0]) nextFormats[k] = s.formats[from0]; else delete nextFormats[k]; }
      return { ...s, cells: nextCells, formats: nextFormats };
    }) });
    setAnchor({ c: target.c1, r: target.r1 }); setSel({ c: target.c2, r: target.r2 });
  }
  function startFill(e) {
    e.preventDefault(); e.stopPropagation();
    const from = range;
    let target = null;
    const over = (ev) => {
      const td = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('td[data-k]');
      const p = td && parseRef(td.dataset.k);
      if (!p) return;
      target = fillTarget(from, p.c, p.r);
      setFilling(target);
    };
    const up = () => {
      window.removeEventListener('mousemove', over); window.removeEventListener('mouseup', up);
      setFilling(null);
      fillTo(target, from);
      gridRef.current?.focus();
    };
    window.addEventListener('mousemove', over); window.addEventListener('mouseup', up);
  }
  // Where the handle goes: the bottom-right corner of the selection, measured from the grid.
  const [handleAt, setHandleAt] = useState(null);
  useLayoutEffect(() => {
    const wrap = gridRef.current;
    const td = !readOnly && !editing && wrap?.querySelector(`td[data-k="${cellKey(range.c2, range.r2)}"]`);
    if (!td) { if (handleAt) setHandleAt(null); return; }
    const w = wrap.getBoundingClientRect(), b = td.getBoundingClientRect();
    const z = zRef.current;
    const at = { left: (b.right - w.left + wrap.scrollLeft) / z - 4, top: (b.bottom - w.top + wrap.scrollTop) / z - 4 };
    if (!handleAt || at.left !== handleAt.left || at.top !== handleAt.top) setHandleAt(at);
  });
  // Sum, average and count of what's selected (when it's more than one cell).
  const stats = useMemo(() => {
    if (range.c1 === range.c2 && range.r1 === range.r2) return null;
    const vals = [];
    for (let r = range.r1; r <= Math.min(range.r2, range.r1 + 5000); r++) for (let c = range.c1; c <= range.c2; c++) {
      const k = cellKey(c, r);
      if (cells[k] === undefined || hidden.has(r)) continue;
      vals.push(evaluate(k));
    }
    return selectionStats(vals);
  }, [range.c1, range.c2, range.r1, range.r2, cells, evaluate, hidden]);

  // Straight to a cell (Ctrl+Arrow, Ctrl+Home/End, Page Up/Down); with Shift, the selection stretches there.
  function jump(n, extend = false) {
    if (extend) { if (!anchor) setAnchor(sel); } else setAnchor(null);
    let r = n.r;
    while (hidden.has(r) && r > 0) r--;
    setSel({ c: n.c, r });
    requestAnimationFrame(() => {
      const g = gridRef.current;
      if (!g) return;
      // A frozen cell is always in view, so going to one (Ctrl+Home) also takes the sheet back to its top or left.
      if (r < frozen.rows) g.scrollTop = 0;
      if (n.c < frozen.cols) g.scrollLeft = 0;
      g.querySelector(`[data-k="${cellKey(n.c, r)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  function move(dc, dr, extend = false) {
    if (extend) { if (!anchor) setAnchor(sel); } else setAnchor(null);
    setSel((s) => {
      const n = extend ? { c: Math.max(0, Math.min(cols - 1, s.c + dc)), r: Math.max(0, Math.min(rows - 1, s.r + dr)) }
        : stepWithMerges(merges, s.c, s.r, dc, dr, { cols, rows }); // over merged cells as one
      // Rows the filter hides are skipped over.
      while (dr && hidden.has(n.r) && n.r > 0 && n.r < rows - 1) n.r += Math.sign(dr);
      if (hidden.has(n.r)) n.r = s.r;
      while (dc && hiddenCols.has(n.c) && n.c > 0 && n.c < cols - 1) n.c += Math.sign(dc); // and hidden columns
      if (hiddenCols.has(n.c)) n.c = s.c;
      requestAnimationFrame(() => gridRef.current?.querySelector(`[data-k="${cellKey(n.c, n.r)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      return n;
    });
  }

  function startEdit(initial, where = 'cell') {
    if (readOnly) return;
    const lock = protectionsAt(sheet, cellKey(sel.c, sel.r)).find((p) => !p.warn && !mayEdit(p, user.id, file.owner_id));
    if (lock) { toast(`This cell is protected${lock.desc ? ` (${lock.desc})` : ''}. Only some people can change it.`, 'error'); return; }
    closing.current = false;
    setEditing(where);
    setDraft(initial ?? cells[cellKey(sel.c, sel.r)] ?? '');
  }

  const closing = useRef(false); // set while the cell editor closes, so its blur doesn't save a second time
  /** Save what was typed. A value a strict dropdown doesn't allow: kept for fixing (keep) or dropped. */
  // Smart fill offered by itself: after you type a second example in a column beside data that follows a
  // pattern taken from the row (not just the same text again), a bar offers to fill the rest of the column.
  const lastTyped = useRef(null);
  const [fillOffer, setFillOffer] = useState(null); // { target, col, plan }
  const fillDeclined = useRef(new Set()); // "sheet:column" said No thanks to, this visit
  useEffect(() => {
    const t = lastTyped.current;
    lastTyped.current = null;
    if (!t || readOnly || t.sheet !== active || fillDeclined.current.has(`${active}:${t.c}`)) return;
    const plan = planSmartFillAt(t.c, t.r);
    if (plan.error || plan.examples < 2 || !plan.pattern.steps.some((x) => x.atom)) { setFillOffer((o) => (o && o.target === t.c ? null : o)); return; }
    setFillOffer({ target: t.c, col: colName(t.c), plan });
  }, [cells]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setFillOffer(null); }, [active]);

  function commitEdit(dc = 0, dr = 0, keep = false) {
    if (closing.current) return; // the editor is already closing (its blur comes after Enter or Escape)
    const key = cellKey(sel.c, sel.r);
    const check = checkEntry(withChoices(validationAt(validations, key), valueOf), draft);
    if (check.error) { toast(check.error, 'error'); if (!keep) cancelEdit(); return; }
    if (check.warning) toast(`${check.warning}. It's kept, marked in red.`);
    // A number typed with %, thousands or a currency sign is kept as the number, in that format (unless the cell has one)
    const typed = typeof check.value === 'string' && !check.value.startsWith('=') ? typedNumber(check.value) ?? typedDate(check.value) : null;
    if (typed) writeTyped(key, String(typed.value), formats[key]?.num ? null : typed.fmt);
    else writeCells({ [key]: check.value });
    closing.current = true;
    setEditing(null);
    if (typeof check.value === 'string' && check.value && !check.value.startsWith('=')) lastTyped.current = { c: sel.c, r: sel.r, sheet: active }; else lastTyped.current = null;
    move(dc, dr);
    gridRef.current?.focus();
  }

  function cancelEdit() { closing.current = true; setEditing(null); gridRef.current?.focus(); }
  /** Turn the filter on (over the selection, or the table around the cursor) or off. */
  const toggleFilter = () => {
    if (fv) { toast('Close the filter view to change the sheet’s own filter', 'error'); return; }
    if (filter) { writeSheet(() => ({ filter: null })); toast('Filter removed: every row shows'); gridRef.current?.focus(); return; }
    const g = anchor ? range : dataRegion(sel, (c, r) => cells[cellKey(c, r)] !== undefined && cells[cellKey(c, r)] !== '');
    if (g.r2 <= g.r1) { toast('Select a table with headings in its first row', 'error'); return; }
    writeSheet(() => ({ filter: { range: rangeText(g), hidden: {} } }));
    gridRef.current?.focus();
  };
  // Pictures, charts and slicers are kept against all rows and columns (as Excel keeps them, and the downloads read them);
  // on the sheet, hidden and filtered-out ones take no room, so each is shown, and dragged, over the same cell.
  const sizes = { colWidths, rowHeights: sheet?.rowHeights || {} };
  const hiddenRC = { rows: hidden, cols: hiddenCols };
  const shownAt = (p) => toScreen(p, sizes, hiddenRC);
  const keptAt = (p) => fromScreen(p, sizes, hiddenRC);
  /** For printing: the pictures and charts over the printed cells, each in the cell its corner is over (a chart as drawn on the sheet). */
  function printOverlays(area) {
    const out = [];
    const inside = ({ col, row }) => col >= area.c1 && col <= area.c2 && row >= area.r1 && row <= area.r2 && !hidden.has(row) && !hiddenCols.has(col);
    const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    for (const p of Object.values(pictures)) {
      const a = anchorOf(p, colWidths, sheet?.rowHeights || {});
      if (p?.file && inside(a)) out.push({ key: cellKey(a.col, a.row), ox: a.dx, oy: a.dy, w: p.w, h: p.h, html: `<img src="/api/files/${encodeURIComponent(file.id)}/pictures/${encodeURIComponent(p.file)}" alt="${esc(p.alt || '')}">` });
    }
    for (const [cid, ch] of Object.entries(charts)) {
      const a = anchorOf(ch, colWidths, sheet?.rowHeights || {});
      const svg = gridRef.current?.querySelector(`.chart-card[data-chart-id="${CSS.escape(cid)}"] svg[role="img"]`);
      if (svg && inside(a)) out.push({ key: cellKey(a.col, a.row), ox: a.dx, oy: a.dy, w: ch.w, h: ch.h, chart: true, html: `${ch.title ? `<p>${esc(ch.title)}</p>` : ''}${svg.outerHTML}` });
    }
    return out;
  }
  /** A picture from the computer, put over the cursor's cell at its own size (at most 480 × 360, its shape kept). */
  async function insertPicture(f, at = null) {
    if (!f || readOnly) return;
    if (!/^image\/(png|jpeg|gif|webp|bmp)$/.test(f.type)) { toast('Choose a picture (PNG, JPEG, GIF, WebP or BMP)', 'error'); return; }
    const wrap = gridRef.current;
    const td = wrap?.querySelector(`[data-k="${cellKey(sel.c, sel.r)}"]`);
    let x = 160, y = 40;
    if (at && wrap) { const b = wrap.getBoundingClientRect(), z = zRef.current; x = Math.max(0, (at.clientX - b.left + wrap.scrollLeft) / z); y = Math.max(0, (at.clientY - b.top + wrap.scrollTop) / z); } // (dropped: where it was let go)
    else if (td && wrap) { const a = td.getBoundingClientRect(), b = wrap.getBoundingClientRect(), z = zRef.current; x = (a.left - b.left + wrap.scrollLeft) / z; y = (a.top - b.top + wrap.scrollTop) / z; }
    try {
      const [nw, nh] = await new Promise((ok) => { const img = new Image(); const url = URL.createObjectURL(f); img.onload = () => { ok([img.naturalWidth, img.naturalHeight]); URL.revokeObjectURL(url); }; img.onerror = () => ok([320, 240]); img.src = url; });
      const k = Math.min(1, 480 / nw, 360 / nh);
      // Next to the spreadsheet when possible, so it's easy to find; otherwise in your Drive.
      let up;
      try { up = await uploadFile(f, file.parent_id || null); } catch { up = await uploadFile(f, null); }
      const id = (crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^\w]/g, '').slice(0, 20);
      const alt = f.name.replace(/\.[^.]+$/, '').slice(0, 200);
      writePicture(id, { file: up.id, ...(alt && { alt }), ...keptAt({ x: Math.round(x), y: Math.round(y) }), w: Math.max(8, Math.round(nw * k)), h: Math.max(8, Math.round(nh * k)) });
    } catch (e) { toast(e.message, 'error'); }
    gridRef.current?.focus();
  }
  /** A slicer for the table around the cursor, filtering by the cursor's column, placed above the table's right. */
  const newSlicer = () => {
    const g = anchor ? range : dataRegion(sel, (c, r) => cells[cellKey(c, r)] !== undefined && cells[cellKey(c, r)] !== '');
    if (g.r2 <= g.r1) { toast('Put the cursor in a table with headings in its first row', 'error'); return; }
    const col = colName(Math.min(Math.max(sel.c, g.c1), g.c2));
    const wrap = gridRef.current;
    const td = wrap?.querySelector(`[data-k="${cellKey(Math.min(g.c2 + 1, cols - 1), g.r1)}"]`);
    let x = 160, y = 40;
    if (td && wrap) { const a = td.getBoundingClientRect(), b = wrap.getBoundingClientRect(), z = zRef.current; x = (a.left - b.left + wrap.scrollLeft) / z + 12; y = (a.top - b.top + wrap.scrollTop) / z; }
    const id = (crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^\w]/g, '').slice(0, 20);
    writeSheet((s) => ({ slicers: { ...(s.slicers || {}), [id]: { range: rangeText(g), col, hidden: [], ...keptAt({ x: Math.round(x), y: Math.round(y) }) } } }));
    toast(`Slicer added for ${display(evaluate(`${col}${g.r1 + 1}`)) || `column ${col}`}: click it to choose what to show`);
    gridRef.current?.focus();
  };
  /** Change the filter being shown: the open filter view's, or the sheet's own. */
  const writeFilter = (fn) => {
    if (fv?.temp) { setFv((v) => ({ ...v, temp: fn(v.temp) })); return; }
    if (fv?.id) {
      if (readOnly) { setFv({ temp: fn(viewFilter), sheet: active }); toast('Your changes make a temporary filter view, only for you'); return; }
      writeSheet((s) => (s.views?.[fv.id] ? { views: { ...s.views, [fv.id]: fn(s.views[fv.id]) } } : {}));
      return;
    }
    if (readOnly) { fvSeen.current = true; setFv({ temp: { name: 'Temporary filter view', ...fn(sheetFilter) }, sheet: active }); toast('You can’t change the sheet’s filter, so this is a temporary filter view, only for you'); return; }
    writeSheet((s) => ({ filter: fn(s.filter) }));
  };
  /** Open a new filter view over the sheet's filter range, the selection, or the table around the cursor. */
  const newView = () => {
    const g = sheetFilter ? parseRange(sheetFilter.range) : anchor ? range : dataRegion(sel, (c, r) => cells[cellKey(c, r)] !== undefined && cells[cellKey(c, r)] !== '');
    if (!g || g.r2 <= g.r1) { toast('Select a table with headings in its first row', 'error'); return false; }
    const base = { range: rangeText(g), hidden: {} };
    fvSeen.current = true;
    if (readOnly) { setFv({ temp: { name: 'Temporary filter view', ...base }, sheet: active }); toast('A temporary filter view: only you see it, and it isn’t saved'); return true; }
    const vid = (crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^\w]/g, '').slice(0, 20);
    writeSheet((s) => ({ views: { ...(s.views || {}), [vid]: { name: nextViewName(s.views), ...base } } }));
    setFv({ id: vid });
    return true;
  };
  const openView = (vid) => { fvSeen.current = true; setFilterMenu(null); setFv({ id: vid }); gridRef.current?.focus(); };
  const closeView = () => { setFilterMenu(null); setFv(null); gridRef.current?.focus(); };
  const renameView = (name) => { const n = cleanViewName(name); if (n && fv?.id && n !== viewFilter?.name) writeFilter((v) => ({ ...v, name: n })); };
  const deleteView = () => {
    const vid = fv?.id;
    if (!vid) return;
    setFv(null);
    writeSheet((s) => { const all = { ...(s.views || {}) }; delete all[vid]; return { views: all }; });
    toast('Filter view deleted');
    gridRef.current?.focus();
  };
  const writeSlicer = (id, next) => writeSheet((s) => { const all = { ...(s.slicers || {}) }; if (next) all[id] = next; else delete all[id]; return { slicers: all }; });
  const toggleTick = (key) => writeCells({ [key]: isTicked(evaluate(key)) ? 'FALSE' : 'TRUE' });
  /** The different values already in a range (for a new dropdown's choices). */
  const existingValues = (text) => {
    const g = parseRange(text);
    if (!g) return [];
    const out = new Set();
    for (let r = g.r1; r <= Math.min(g.r2, g.r1 + 5000); r++) for (let c = g.c1; c <= g.c2; c++) {
      const raw = cells[cellKey(c, r)];
      if (raw === undefined || raw === '' || String(raw).startsWith('=')) continue;
      out.add(String(raw).trim());
      if (out.size >= 200) return [...out];
    }
    return [...out];
  };

  function onGridKey(e) {
    if (editing) return;
    const k = e.key;
    const mod = e.ctrlKey || e.metaKey;
    const u = undoKey(e);
    if (u) { e.preventDefault(); if (!readOnly) history[u](); return; }
    if (e.altKey && k === 'ArrowDown' && validationAt(validations, cellKey(sel.c, sel.r))?.type === 'list') { e.preventDefault(); if (!readOnly) setPicker({ key: cellKey(sel.c, sel.r) }); return; }
    const arrow = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[k];
    if (mod && !e.altKey && arrow) { e.preventDefault(); jump(dataEdge((c, r) => { const v = cells[cellKey(c, r)]; return v !== undefined && v !== ''; }, sel.c, sel.r, arrow[0], arrow[1], { cols, rows }), e.shiftKey); return; }
    if (mod && !e.altKey && k === 'Home') { e.preventDefault(); jump({ c: 0, r: 0 }, e.shiftKey); return; }
    if (mod && !e.altKey && k === 'End') { e.preventDefault(); jump(lastUsed(cells), e.shiftKey); return; }
    // Ctrl+Page Down / Page Up (also with Shift, as Google Sheets has it where the browser keeps the plain keys): the next or previous sheet
    if (mod && !e.altKey && (k === 'PageDown' || k === 'PageUp')) {
      e.preventDefault();
      const to = shownSheet(data.sheets, active, k === 'PageDown' ? 1 : -1);
      if (to !== active) { setActive(to); setSel({ c: 0, r: 0 }); setAnchor(null); }
      return;
    }
    if (!mod && !e.altKey && (k === 'PageDown' || k === 'PageUp')) {
      e.preventDefault();
      const page = Math.max(1, Math.floor((gridRef.current?.clientHeight || 600) / (25 * zoom / 100)) - 1);
      jump({ c: sel.c, r: Math.max(0, Math.min(rows - 1, sel.r + (k === 'PageDown' ? page : -page))) }, e.shiftKey);
      return;
    }
    if (k === 'ArrowUp') { e.preventDefault(); move(0, -1, e.shiftKey); }
    else if (k === 'ArrowDown') { e.preventDefault(); move(0, 1, e.shiftKey); }
    else if (k === 'ArrowLeft') { e.preventDefault(); move(-1, 0, e.shiftKey); }
    else if (k === 'ArrowRight') { e.preventDefault(); move(1, 0, e.shiftKey); }
    else if (k === 'Tab') { e.preventDefault(); move(e.shiftKey ? -1 : 1, 0); }
    else if (k === ' ' && !mod && validationAt(validations, cellKey(sel.c, sel.r))?.type === 'checkbox') { e.preventDefault(); if (!readOnly) toggleTick(cellKey(sel.c, sel.r)); }
    else if (k === 'F2' && e.shiftKey) { e.preventDefault(); editNote(); } // Shift+F2: the cell's note, as in Excel and Google Sheets
    else if (k === 'Enter' || k === 'F2') { e.preventDefault(); startEdit(); }
    else if (k === 'Delete' || k === 'Backspace') {
      e.preventDefault();
      const u = {};
      for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) u[cellKey(c, r)] = '';
      writeCells(u);
    } else if (mod && !e.shiftKey && ['b', 'i', 'u'].includes(k.toLowerCase())) {
      e.preventDefault();
      const key = k.toLowerCase();
      writeFormats({ [key]: !formats[cellKey(sel.c, sel.r)]?.[key] });
    } else if (e.altKey && e.shiftKey && e.code === 'Digit5') { e.preventDefault(); writeFormats({ s: !formats[cellKey(sel.c, sel.r)]?.s }); }
    else if (mod && !e.shiftKey && !e.altKey && (k.toLowerCase() === 'd' || k.toLowerCase() === 'r')) {
      // Fill down / right: the selection's first row (column) into the rest; a single cell copies the one above (left).
      e.preventDefault();
      const down = k.toLowerCase() === 'd';
      if (down) { if (range.r2 > range.r1) fillTo(range, { ...range, r2: range.r1 }); else if (range.r1 > 0) fillTo(range, { ...range, r1: range.r1 - 1, r2: range.r1 - 1 }); }
      else if (range.c2 > range.c1) fillTo(range, { ...range, c2: range.c1 }); else if (range.c1 > 0) fillTo(range, { ...range, c1: range.c1 - 1, c2: range.c1 - 1 });
    }
    else if (mod && e.shiftKey && k.toLowerCase() === 'v') { pasteMode.current = 'values'; setTimeout(() => { pasteMode.current = null; }, 1000); } // the browser's paste follows
    else if (mod && k.toLowerCase() === 'a') { e.preventDefault(); setAnchor({ c: 0, r: 0 }); setSel({ c: cols - 1, r: rows - 1 }); }
    else if (mod && e.altKey && e.code === 'KeyM') { e.preventDefault(); startComment(); }
    else if (!mod && !e.altKey && k.length === 1) { e.preventDefault(); startEdit(k); }
  }

  function onCopy(e) {
    if (editing) return;
    e.preventDefault();
    const raws = [];
    const fmts = [];
    const shownVals = []; // what the cells show, unformatted, for Paste special → Values only
    const lines = [];
    for (let r = range.r1; r <= range.r2; r++) {
      const rawRow = [], vals = [], fmtRow = [], plain = [];
      for (let c = range.c1; c <= range.c2; c++) {
        const k = cellKey(c, r);
        rawRow.push(cells[k] ?? '');
        fmtRow.push(formats[k] || null);
        vals.push(formatNumber(evaluate(k), formats[k]) ?? display(evaluate(k)));
        plain.push(display(evaluate(k)));
      }
      raws.push(rawRow);
      fmts.push(fmtRow);
      shownVals.push(plain);
      lines.push(vals.join('\t'));
    }
    const text = lines.join('\n');
    clip.current = { text, raws, fmts, vals: shownVals, origin: { c: range.c1, r: range.r1 } };
    e.clipboardData.setData('text/plain', text);
  }

  function onCut(e) {
    if (editing || readOnly) return;
    onCopy(e);
    const u = {};
    for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) u[cellKey(c, r)] = '';
    writeCells(u);
  }

  /** Paste special (values, formatting, transposed) from what was copied in this spreadsheet. */
  function pasteAs(mode) {
    if (readOnly) return;
    if (!clip.current) { toast('Copy some cells in this spreadsheet first, then paste them this way', 'error'); return; }
    const p = pasteSpecial(clip.current, { c: sel.c, r: sel.r }, mode, shiftFormula);
    const cur = dataRef.current;
    const sheets = cur.sheets.map((s, i) => {
      if (i !== active) return s;
      const nextCells = { ...s.cells };
      for (const [k, v] of Object.entries(p.cells)) { if (v === '' || v == null) delete nextCells[k]; else nextCells[k] = v; }
      const f = { ...(s.formats || {}) };
      for (const [k, fm] of Object.entries(p.formats)) { if (fm) f[k] = fm; else delete f[k]; }
      return { ...s, cells: nextCells, formats: f };
    });
    commitData({ ...cur, sheets });
    setAnchor({ c: sel.c + p.size.cols - 1, r: sel.r + p.size.rows - 1 });
    gridRef.current?.focus();
  }
  const pasteMode = useRef(null); // Ctrl+Shift+V: the paste that follows is values only

  function onPaste(e) {
    if (editing || readOnly) return;
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain').replace(/\r/g, '').replace(/\n$/, '');
    // A picture (a screenshot, an image copied from a page or a file): over the cursor's cell, as with Picture.
    const pic = [...(e.clipboardData.files || [])].find((f) => /^image\//.test(f.type));
    if (pic && !text.trim()) { insertPicture(pic); return; }
    const asValues = pasteMode.current === 'values';
    pasteMode.current = null;
    if (asValues && clip.current && clip.current.text === text) { pasteAs('values'); return; }
    const u = {};
    if (clip.current && clip.current.text === text) {
      const { raws, fmts, origin } = clip.current;
      raws.forEach((row, ri) => row.forEach((raw, ci) => {
        u[cellKey(sel.c + ci, sel.r + ri)] = shiftFormula(raw, sel.c - origin.c, sel.r - origin.r);
      }));
      // Formats come along when copying inside Sheets.
      const cur = dataRef.current;
      const sheets = cur.sheets.map((s, i) => {
        if (i !== active) return s;
        const f = { ...(s.formats || {}) };
        fmts.forEach((row, ri) => row.forEach((fm, ci) => { const k = cellKey(sel.c + ci, sel.r + ri); if (fm) f[k] = fm; else delete f[k]; }));
        return { ...s, formats: f };
      });
      dataRef.current = { ...cur, sheets };
    } else {
      // From another program: numbers written with %, thousands or a currency, and dates as people write them, are
      // kept as numbers and dates in the matching format, as when typed (cells with a number format keep theirs).
      const fmtAdd = {};
      const own = dataRef.current.sheets[active]?.formats || {};
      text.split('\n').forEach((line, ri) => line.split('\t').forEach((v, ci) => {
        const k = cellKey(sel.c + ci, sel.r + ri);
        const typed = v.startsWith('=') ? null : typedNumber(v) ?? typedDate(v);
        if (!typed) { u[k] = v; return; }
        u[k] = String(typed.value);
        if (!own[k]?.num) fmtAdd[k] = typed.fmt;
      }));
      if (Object.keys(fmtAdd).length) {
        const cur = dataRef.current;
        dataRef.current = { ...cur, sheets: cur.sheets.map((s, i) => (i !== active ? s : { ...s, formats: { ...(s.formats || {}), ...Object.fromEntries(Object.entries(fmtAdd).map(([k, f]) => [k, mergeFormat(s.formats?.[k], f)])) } })) };
      }
    }
    writeCells(u);
  }

  function exportCsv(sep = ',') {
    let maxR = 0, maxC = 0;
    for (const k of [...Object.keys(cells), ...(evaluate.spilledKeys?.() || [])]) { const p = parseRef(k); if (p) { maxR = Math.max(maxR, p.r); maxC = Math.max(maxC, p.c); } }
    const out = [];
    for (let r = 0; r <= maxR; r++) {
      const row = [];
      for (let c = 0; c <= maxC; c++) {
        const v = display(evaluate(cellKey(c, r)));
        row.push(sep === '\t' ? v.replace(/[\t\r\n]+/g, ' ') : csvCell(v, { guard: false })); // (tab-separated: no tabs or line breaks inside a value; the sheet's own values as they are)
      }
      out.push(row.join(sep));
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([out.join('\n')], { type: sep === '\t' ? 'text/tab-separated-values' : 'text/csv' }));
    a.download = `${file.name} - ${sheet.name}.${sep === '\t' ? 'tsv' : 'csv'}`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function importCsv() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.onchange = async () => {
      const text = await input.files[0].text();
      const u = {};
      parseCsv(text).forEach((row, r) => row.forEach((v, c) => { if (v !== '') u[cellKey(c, r)] = v; }));
      // amounts and dates as numbers and dates, as when typed (a ";" file: decimal commas, 1.234,50)
      const { cells: typedU, formats } = typedCells(u, { decimalComma: csvSeparator(text.replace(/^\uFEFF/, '')) === ';' });
      const cur = dataRef.current;
      const name = input.files[0].name.replace(/\.csv$/i, '').slice(0, 30) || 'Imported';
      commitData({ ...cur, sheets: [...cur.sheets, { name, cells: typedU, colWidths: {}, ...(Object.keys(formats).length && { formats }) }] });
      setActive(cur.sheets.length);
    };
    input.click();
  }

  // Copy to a new document / presentation: this sheet, or the cells selected, as a table there (the server works out the values).
  async function copyAsTable(what, app) {
    try {
      const many = range.c1 !== range.c2 || range.r1 !== range.r2;
      const r = await post(`/files/${id}/${what}`, { sheet: active, range: many ? `${colName(range.c1)}${range.r1 + 1}:${colName(range.c2)}${range.r2 + 1}` : '' });
      toast(`Made “${r.name}” in your Drive (${r.range})`, 'info', { action: { label: 'Open', onClick: () => navigate(`/${app}/${r.id}`) } });
    } catch (e) { toast(e.message, 'error'); }
  }

  // Copy to a note as a checklist: each row of the selected cells one item (its cells joined with " · "); with one cell
  // selected, that cell's column from it down (a heading above stays out). Hidden rows are left out.
  async function copyToNote() {
    const many = range.c1 !== range.c2 || range.r1 !== range.r2;
    let area = range;
    if (!many) {
      let last = sel.r;
      for (const k of Object.keys(cells)) { const m = /^([A-Z]+)(\d+)$/.exec(k); if (m && colIndex(m[1]) === sel.c && cells[k] !== '' && cells[k] != null) last = Math.max(last, Number(m[2]) - 1); }
      area = { c1: sel.c, c2: sel.c, r1: sel.r, r2: last };
    }
    const items = [];
    for (let r = area.r1; r <= area.r2 && items.length < 200; r++) {
      if (hidden.has(r)) continue;
      const text = [];
      for (let c = area.c1; c <= area.c2; c++) { const v = String(shown(cellKey(c, r)) ?? '').trim(); if (v) text.push(v); }
      if (text.length) items.push({ text: text.join(' · ').slice(0, 1000) });
    }
    if (!items.length) { toast('Those cells are empty: select the ones to make a checklist of'); return; }
    try {
      const n = await post('/notes', { title: ((data.sheets || []).length > 1 ? `${file.name} - ${sheet.name}` : file.name).slice(0, 300), items });
      toast(`Saved to Notes: a checklist of ${items.length} item${items.length === 1 ? '' : 's'}`, 'info', { action: { label: 'Open', onClick: () => navigate(`/notes?note=${n.id}`) } });
    } catch (e) { toast(e.message, 'error'); }
  }

  // Send as email: a new message in Mail with the selected cells (or the whole sheet) as a table in it, as they look.
  function sendAsEmail() {
    const many = range.c1 !== range.c2 || range.r1 !== range.r2;
    const area = many ? range : usedArea([...Object.keys(cells).filter((k) => cells[k] !== '' && cells[k] != null), ...(evaluate.spilledKeys?.() || [])]);
    if (!area) { toast('There is nothing on this sheet to send'); return; }
    if ((area.c2 - area.c1 + 1) * (area.r2 - area.r1 + 1) > MAX_EMAIL_CELLS) { toast(`That’s too many cells for an email (up to ${MAX_EMAIL_CELLS.toLocaleString()}): select the ones to send`, 'error'); return; }
    const table = sheetEmailHtml({
      area, text: shown,
      style: (k) => { const m = /^([A-Z]+)(\d+)$/.exec(k); return { ...(m && bandStyle(bands, colIndex(m[1]), Number(m[2]) - 1, formats[k])), ...cellStyle(formats[k]), ...(rules.length && ruleStyle(rules, k, evaluate(k), ruleCtx)) }; },
      layout, hiddenRows: hidden, hiddenCols,
    });
    const subject = (data.sheets || []).length > 1 ? `${file.name} - ${sheet.name}` : file.name;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ subject, html: `<p></p>${table}<p></p>` })); } catch { toast('Your browser’s storage is off', 'error'); return; }
    navigate('/mail?compose_doc=1');
  }

  if (!data) return <div className="editor-page"><EditorHeader icon="sheet" file={null} status="saved" /></div>;

  const selKey = cellKey(sel.c, sel.r);
  const selText = anchor && (range.c1 !== range.c2 || range.r1 !== range.r2) ? `${cellKey(range.c1, range.r1)}:${cellKey(range.c2, range.r2)}` : selKey;
  // The name box: the selection's name if it has one; type a cell, a range or a name to go there.
  const selName = Object.entries(names || {}).find(([, t]) => t === selText)?.[0];
  jumpRef.current = () => {
    const p = placeParams(window.location.hash);
    if (!p.sheet || !data?.sheets) return;
    const at = data.sheets.findIndex((x) => x.name === p.sheet);
    if (at < 0) { toast(`There’s no sheet called “${p.sheet}” any more`, 'error'); return; }
    if (at !== active) setActive(at);
    if (p.range) setTimeout(() => goToRef.current?.(p.range), 0); // once that sheet is showing
  };
  // A link that opens the spreadsheet on that sheet, for sending to someone (viewers too).
  const copySheetLink = async (name) => {
    const url = placeLink(window.location.origin, `/sheets/${file.id}`, 'sheet', name);
    try { await navigator.clipboard.writeText(url); toast(`Link to “${name}” copied`); } catch { window.prompt('Copy this link', url); }
  };
  const goTo = (text) => {
    const t = cleanTarget(targetOf(names, text) || text);
    if (!t) { toast(`There's no cell or named range called “${text}”`, 'error'); return false; }
    const [a, b = a] = t.split(':').map(parseRef);
    if (a.c === b.c && a.r === b.r) setAnchor(null); else setAnchor({ c: b.c, r: b.r });
    setSel({ c: a.c, r: a.r });
    requestAnimationFrame(() => { gridRef.current?.querySelector(`[data-k="${cellKey(a.c, a.r)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); gridRef.current?.focus(); });
    return true;
  };
  goToRef.current = goTo;
  const people = [...new Map(others.map((p) => [p.id, p])).values()].filter((p) => p.id !== user.id);
  // Other people's selected cells on this sheet: outlined in their colour.
  const theirs = new Map(others.filter((p) => p.id !== user.id && p.sel?.sheet === active).map((p) => [p.sel.k, p]));
  const selValue = evaluate(selKey);
  const openThreads = threads.filter((t) => !t.resolved);
  const sheetName = (i) => data.sheets[i]?.name || `Sheet${i + 1}`;
  // Cells on this sheet with open comments: the newest thread of each.
  const commented = new Map(openThreads.filter((t) => (t.anchor?.sheet || 0) === active && !t.anchor?.gone).map((t) => [t.anchor.cell, t.id]));
  const goToCell = (t) => {
    const p = parseRef(t.anchor?.cell || '');
    if (!p || t.anchor.gone) return;
    const s = t.anchor.sheet || 0;
    if (s !== active && s < data.sheets.length) setActive(s);
    setAnchor(null);
    setSel({ c: p.c, r: p.r });
    requestAnimationFrame(() => gridRef.current?.querySelector(`[data-k="${t.anchor.cell}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  };
  const startComment = () => {
    if (!canComment) return;
    setPanel(true);
    setPending({ anchor: { sheet: active, cell: selKey }, label: data.sheets.length > 1 ? `${sheetName(active)} ${selKey}` : selKey,
      onCreated: () => setPending(null), onCancel: () => setPending(null) });
  };
  // Right-click menus: rows, columns, sorting.
  const nr = range.r2 - range.r1 + 1, nc = range.c2 - range.c1 + 1;
  const rowItems = [
    { label: `Insert ${nr > 1 ? `${nr} rows` : '1 row'} above`, icon: 'plus', onClick: () => changeStructure({ axis: 'row', at: range.r1, count: nr }) },
    { label: `Insert ${nr > 1 ? `${nr} rows` : '1 row'} below`, icon: 'plus', onClick: () => changeStructure({ axis: 'row', at: range.r2 + 1, count: nr }) },
    { label: nr > 1 ? `Delete rows ${range.r1 + 1}–${range.r2 + 1}` : `Delete row ${range.r1 + 1}`, icon: 'trash', danger: true, onClick: () => changeStructure({ axis: 'row', at: range.r1, count: -nr }) },
    { label: nr > 1 ? `Resize rows ${range.r1 + 1}–${range.r2 + 1}…` : `Resize row ${range.r1 + 1}…`, onClick: () => setDialog({ type: 'rowheight', a: range.r1, b: range.r2 }) },
    ...(Array.from({ length: nr }, (_, i) => heightOf(sheet?.rowHeights, range.r1 + i)).some(Boolean) ? [{ label: 'Standard row height', onClick: () => setRowHeight(range.r1, range.r2, null) }] : []),
  ];
  const colItems = [
    { label: `Insert ${nc > 1 ? `${nc} columns` : '1 column'} left`, icon: 'plus', onClick: () => changeStructure({ axis: 'col', at: range.c1, count: nc }) },
    { label: `Insert ${nc > 1 ? `${nc} columns` : '1 column'} right`, icon: 'plus', onClick: () => changeStructure({ axis: 'col', at: range.c2 + 1, count: nc }) },
    { label: nc > 1 ? `Delete columns ${colName(range.c1)}–${colName(range.c2)}` : `Delete column ${colName(range.c1)}`, icon: 'trash', danger: true, onClick: () => changeStructure({ axis: 'col', at: range.c1, count: -nc }) },
    { label: 'Column stats…', onClick: () => setDialog({ type: 'colstats', c: range.c1 }) },
  ];
  const sortItems = [
    { label: `Sort A → Z by column ${colName(sel.c)}`, onClick: () => quickSort(false) },
    { label: `Sort Z → A by column ${colName(sel.c)}`, onClick: () => quickSort(true) },
    { label: 'Sort range…', onClick: () => setDialog({ type: 'sort' }) },
    '-',
    { label: 'Alternating colours…', onClick: () => setDialog({ type: 'bands' }) },
    { label: 'Cleanup suggestions…', onClick: () => setDialog({ type: 'cleanup', range: sortTarget() }) },
    { label: 'Remove duplicates…', onClick: () => setDialog({ type: 'dedupe' }) },
    { label: 'Randomise rows', onClick: shuffle },
    { label: 'Trim whitespace', onClick: () => tidyText((v) => trimText(v), (n) => `Trimmed whitespace in ${n} cell${n === 1 ? '' : 's'}`, 'No extra spaces found') },
    { label: 'Change case…', onClick: () => setDialog({ type: 'case' }) },
    { label: 'Split text to columns…', onClick: () => setDialog({ type: 'split' }) },
    { label: 'Smart fill…', onClick: smartFill },
    { label: 'Pivot table…', onClick: newPivot },
    { label: 'Timeline view…', onClick: newTimeline },
    { label: 'Name this range…', onClick: () => setDialog({ type: 'names', initial: selText }) },
  ];
  const freezeRows = [
    { label: range.r2 === 0 ? 'Freeze the first row' : `Freeze rows 1–${range.r2 + 1}`, onClick: () => setFrozen(Math.min(range.r2 + 1, 50), null), disabled: frozen.rows === range.r2 + 1 },
    frozen.rows > 0 && { label: 'Unfreeze rows', onClick: () => setFrozen(0, null) },
  ];
  const freezeCols = [
    { label: range.c2 === 0 ? 'Freeze the first column' : `Freeze columns A–${colName(range.c2)}`, onClick: () => setFrozen(null, Math.min(range.c2 + 1, 26)), disabled: frozen.cols === range.c2 + 1 },
    frozen.cols > 0 && { label: 'Unfreeze columns', onClick: () => setFrozen(null, 0) },
    { label: `Fit column ${colName(range.c1)} to its contents`, onClick: () => fitColumn(range.c1) },
  ];
  const rowSpan = nr > 1 ? `rows ${range.r1 + 1}–${range.r2 + 1}` : `row ${range.r1 + 1}`;
  const colSpan = nc > 1 ? `columns ${colName(range.c1)}–${colName(range.c2)}` : `column ${colName(range.c1)}`;
  const hideItems = (axis) => {
    const [a, b, what] = axis === 'row' ? [range.r1, range.r2, rowSpan] : [range.c1, range.c2, colSpan];
    return [
      { label: `Hide ${what}`, onClick: () => hideSpan(axis, a, b) },
      anyHidden(hide, axis, a, b) && { label: `Unhide ${axis === 'row' ? 'rows' : 'columns'}`, onClick: () => hideSpan(axis, a, b, true) },
      { label: `Group ${what}`, onClick: () => { const next = addGroup(groups, axis, a, b); if (!next) return toast('Those overlap a group already there: ungroup it first', 'error'); writeSheet(() => ({ groups: next })); } },
      (groups || []).some((g) => g.axis === axis && g.from <= b && a <= g.to) && { label: `Ungroup ${axis === 'row' ? 'rows' : 'columns'}`, onClick: () => writeSheet((sh) => ({ groups: removeGroups(sh.groups, axis, a, b) })) },
    ];
  };
  rowItems.push(...hideItems('row'), '-', ...freezeRows);
  colItems.push(...hideItems('col'), '-', ...freezeCols);
  const noteItems = notes[selKey]
    ? [{ label: 'Edit note', icon: 'edit', onClick: () => editNote(selKey) }, { label: 'Delete note', icon: 'trash', onClick: () => saveNote(selKey, '') }]
    : [{ label: 'Insert note', icon: 'edit', onClick: () => editNote(selKey) }];
  noteItems.push({ label: 'Insert picture in cell…', icon: 'image', onClick: () => setDialog({ type: 'picture', key: selKey }) });
  noteItems.push({ label: 'Show edit history', icon: 'clock', onClick: () => setDialog({ type: 'cellhistory', key: selKey }) });
  // A link that opens the spreadsheet with these cells selected (viewers have it too: the only item in their menu).
  const cellLinkItem = { label: selText.includes(':') ? 'Copy link to this range' : 'Copy link to this cell', icon: 'link', onClick: async () => {
    const url = placeLink(window.location.origin, `/sheets/${file.id}`, 'sheet', sheetName(active), { range: selText });
    try { await navigator.clipboard.writeText(url); toast(`Link to ${selText} copied`); } catch { window.prompt('Copy this link', url); }
  } };
  noteItems.push(cellLinkItem);
  // Add to Tasks: a task named after what the cell shows (due on the day it names, if it names one), that opens the
  // spreadsheet with these cells selected.
  noteItems.push({ label: selText.includes(':') ? 'Add this range to Tasks' : 'Add this cell to Tasks', icon: 'check', onClick: () => {
    const text = String(shown(selKey) ?? '').replace(/\s+/g, ' ').trim();
    addToTasksWithToast(toast, navigate, {
      title: (text || `${selText} in ${file.name}`).slice(0, 200), ...dueFromText(text),
      link: { url: placeLink('', `/sheets/${file.id}`, 'sheet', sheetName(active), { range: selText }), label: `${selText.includes(':') ? 'Cells' : 'Cell'} ${selText}: ${file.name}` },
    });
  } });
  const pasteItems = PASTE_MODES.map(([mode, label]) => ({ label: `Paste special: ${label.toLowerCase()}`, onClick: () => pasteAs(mode), disabled: !clip.current }));
  const ctxItems = readOnly ? [cellLinkItem] : ctx?.kind === 'row' ? rowItems : ctx?.kind === 'col' ? [...colItems, '-', ...sortItems] : [...rowItems, '-', ...colItems, '-', ...pasteItems, '-', ...noteItems, '-', ...sortItems];
  /** Open the menu at the mouse, or (keyboard: the menu key, Shift+F10) at the selected cell. */
  const openMenu = (e, kind) => {
    if (readOnly && kind !== 'cell') return; // (viewers: a cell's link only)
    e.preventDefault();
    let { clientX: x, clientY: y } = e;
    if (!x && !y) { const td = gridRef.current?.querySelector(`[data-k="${cellKey(sel.c, sel.r)}"]`)?.getBoundingClientRect(); x = td ? td.left + 20 : 200; y = td ? td.bottom : 200; }
    setCtx({ x, y, kind });
  };
  const frozenClass = (c, r) => `${r < frozen.rows ? 'frozen-r' : ''} ${c < frozen.cols ? 'frozen-c' : ''} ${r === frozen.rows - 1 ? 'freeze-edge-b' : ''} ${c === frozen.cols - 1 ? 'freeze-edge-r' : ''}`;
  const stickyStyle = (c, r) => (r < frozen.rows || c < frozen.cols ? { ...(r < frozen.rows && { top: stick.top[r] }), ...(c < frozen.cols && { left: stick.left[c] }) } : null);
  const isWholeRows = anchor && range.c1 === 0 && range.c2 === cols - 1;
  const isWholeCols = anchor && range.r1 === 0 && range.r2 === rows - 1;
  /** Clicking a row or column heading selects it (Shift extends). A right-click inside the selection keeps it. */
  const pickRow = (r, e) => { if (editing) commitEdit(0, 0); if (e.shiftKey && anchor) setSel({ c: 0, r }); else { setAnchor({ c: cols - 1, r }); setSel({ c: 0, r }); } gridRef.current?.focus(); };
  const pickCol = (c, e) => { if (editing) commitEdit(0, 0); if (e.shiftKey && anchor) setSel({ c, r: 0 }); else { setAnchor({ c, r: rows - 1 }); setSel({ c, r: 0 }); } gridRef.current?.focus(); };

  const where = (t) => `${data.sheets.length > 1 ? `${sheetName(t.anchor?.sheet || 0)} ` : ''}${t.anchor?.cell || ''}${t.anchor?.gone ? ' (deleted)' : ''}`;

  return (
    <div className="editor-page sheet-page">
      <EditorHeader
        icon="sheet" file={file} status={fromDevice && status === 'connecting' ? 'offline' : status}
        onRename={async (name) => setFile(await renameFile(file, name))} // (offline too: given when the connection is back)
        onShare={() => setDialog({ type: 'share' })}
        extra={<>
          {readOnly && canComment && <button type="button" className="btn small" onClick={startComment}>Comment on {anchor ? 'this cell' : selKey}</button>}
          <button type="button" className={`btn small ${panel ? 'primary' : ''}`} aria-pressed={panel} onClick={() => { if (panel && pending) setPending(null); setPanel(!panel); }} title="Comments">
            <Icon name="chat" size={16} /> {openThreads.length || ''}<span className="sr-only">Comments</span><NewCount n={fresh.length} />
          </button>
          {people.length > 0 && (
          <div className="coeditors" aria-label={`Also here: ${people.map((p) => p.name).join(', ')}`}>
            {people.slice(0, 4).map((p) => <span key={p.id} className="coeditor" style={{ '--c': p.color }} title={`${p.name} is here`}><Avatar name={p.name} size={28} userId={p.id} /></span>)}
            {people.length > 4 && <span className="muted small">+{people.length - 4}</span>}
          </div>
          )}
        </>}
        menu={[
          { label: 'Find and replace', icon: 'search', onClick: () => setFinding({ replace: !readOnly, n: 1 }) },
          { label: 'Filter views', icon: 'search', onClick: () => setDialog({ type: 'views' }) },
          { label: 'Named ranges', icon: 'link', onClick: () => setDialog({ type: 'names', initial: selText }) },
          { label: 'Named functions', icon: 'edit', onClick: () => setDialog({ type: 'functions' }) },
          !readOnly && { label: 'Goal seek…', icon: 'search', onClick: () => setDialog({ type: 'goalseek' }) },
          { label: 'Protected sheets and ranges', icon: 'lock', onClick: () => setDialog({ type: 'protect', initial: selText }) },
          mail?.enabled && { label: 'Mail merge…', icon: 'mail', onClick: () => setDialog({ type: 'mailmerge' }) },
          mail?.enabled && !viewOnly(file) && { label: 'Send as email', icon: 'mail', onClick: sendAsEmail },
          !viewOnly(file) && { label: 'Copy to a new document', icon: 'doc', onClick: () => copyAsTable('sheet-doc', 'docs') }, // (this sheet, or the cells selected, as a table)
          !viewOnly(file) && { label: 'Copy to a new presentation', icon: 'slides', onClick: () => copyAsTable('sheet-slides', 'slides') }, // (the same, on a slide)
          !viewOnly(file) && { label: 'Make a form from this sheet', icon: 'form', onClick: async () => { // (its first sheet's headings as questions; each response a new row)
            try { const f = await post('/forms/from-sheet', { file: id }); toast(`Made the form “${f.title}”: each response is added here as a row`, 'info'); navigate(`/forms/${f.id}`); }
            catch (e) { toast(e.message, 'error'); }
          } },
          { label: 'Copy to a note as a checklist', icon: 'note', onClick: copyToNote }, // (the selected cells, or the column from the cell down)
          !viewOnly(file) && { label: 'Add rows to Tasks…', icon: 'check', onClick: () => setDialog({ type: 'to-tasks' }) },
          !viewOnly(file) && { label: 'Make a contact group…', icon: 'people', onClick: () => setDialog({ type: 'contact-group' }) },
          !viewOnly(file) && { label: 'Add rows to Contacts', icon: 'person', onClick: async () => {
            try {
              const r = await post('/contacts/from-sheet', { file: id, sheet: active });
              toast(r.added ? `Added ${r.added} contact${r.added === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} already in your contacts)` : ''}` : 'Everyone on this sheet is already in your contacts', 'info', { action: { label: 'Open Contacts', onClick: () => navigate('/contacts') } });
            } catch (e) { toast(e.message, 'error'); }
          } },
          user?.is_admin && { label: 'Update company groups', icon: 'people', onClick: async () => { // (a sheet as Admin → Groups → Open in Sheets gives: Group, Member email…)
            try {
              const r = await post('/groups/from-sheet', { file: id, sheet: active });
              toast([`Groups: ${r.groups_created} made, ${r.members_added} ${r.members_added === 1 ? 'person' : 'people'} added`, r.unknown.length && `not in the company: ${r.unknown.slice(0, 5).join(', ')}${r.unknown.length > 5 ? '…' : ''}`].filter(Boolean).join('; '),
                r.unknown.length ? 'error' : 'info', { action: { label: 'Open Admin', onClick: () => navigate('/admin') } });
            } catch (e) { toast(e.message, 'error'); }
          } },
          user?.is_admin && { label: 'Update company rooms', icon: 'upload', onClick: async () => { // (a sheet as Admin → Rooms → Open in Sheets gives: Name, Seats, Where…)
            try {
              const r = await post('/rooms/from-sheet', { file: id, sheet: active });
              toast(`Rooms: ${r.added} added, ${r.updated} updated${r.problems.length ? `; ${r.problems.length} row${r.problems.length === 1 ? '' : 's'} not used (${r.problems[0]})` : ''}`, r.problems.length ? 'error' : 'info', { action: { label: 'Open Admin', onClick: () => navigate('/admin') } });
            } catch (e) { toast(e.message, 'error'); }
          } },
          !viewOnly(file) && { label: 'Add events to Calendar', icon: 'calendar', onClick: async () => { // (a sheet laid out as a calendar's CSV: Subject, Start Date, Start Time…)
            try {
              const r = await post(`/files/${id}/add-events`, { sheet: active, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
              toast(`Added ${r.added} event${r.added === 1 ? '' : 's'} to your calendar${r.skipped ? ` (${r.skipped} already there)` : ''}${r.failed ? `; ${r.failed} row${r.failed === 1 ? '' : 's'} couldn’t be read` : ''}`, 'info', { action: { label: 'Open Calendar', onClick: () => navigate('/calendar') } });
            } catch (e) { toast(e.message, 'error'); }
          } },
          { label: 'Version history', icon: 'clock', onClick: () => setDialog({ type: 'history' }) },
          { label: 'Compare spreadsheets', icon: 'sheet', onClick: () => setDialog({ type: 'compare-pick' }) },
          { label: 'Print or save as PDF', icon: 'print', onClick: () => setDialog({ type: 'print' }) },
          { label: 'Download as Excel (.xlsx)', icon: 'download', onClick: () => { window.location.href = `/api/files/${id}/export`; } },
          { label: 'Download as OpenDocument (.ods)', icon: 'download', onClick: () => { window.location.href = `/api/files/${id}/export?format=ods`; } },
          { label: 'Download as PDF (.pdf)', icon: 'download', onClick: () => { window.location.href = `/api/files/${id}/export?format=pdf`; } },
          { label: 'Download sheet as CSV', icon: 'download', onClick: () => exportCsv(',') },
          { label: 'Download sheet as TSV (tab-separated)', icon: 'download', onClick: () => exportCsv('\t') },
          !readOnly && { label: 'Import CSV as new sheet', icon: 'upload', onClick: importCsv },
        ]}
      />
      {rebuilt ? <RebuiltNote rebuilt={rebuilt} path="sheets" /> : (status === 'offline' || (fromDevice && status === 'connecting')) && <div className="banner warn">You're offline{fromDevice ? ' (opened from this device)' : ''}. Keep editing: your changes are kept on this device and sync when the connection is back.</div>}
      <ChangedSinceBanner file={file} what="spreadsheet" onSee={(v) => setDialog({ type: 'history', start: v })} />
      {readOnly && <ReadOnlyBanner file={file} />}
      {fillOffer && (
        <div className="banner smartfill-offer" role="region" aria-label="Smart fill suggestion">
          <span className="grow">✨ <strong>Smart fill:</strong> fill {fillOffer.plan.fills.length} more cell{fillOffer.plan.fills.length === 1 ? '' : 's'} in column {fillOffer.col} like your examples (<em>{fillOffer.plan.fills[0].v}</em>{fillOffer.plan.fills.length > 1 ? `, ${fillOffer.plan.fills[1].v}` : ''}{fillOffer.plan.fills.length > 2 ? '…' : ''})?</span>
          <button type="button" className="btn small primary" onClick={() => runSmartFill(fillOffer)}>Fill</button>
          <button type="button" className="btn small" onClick={() => { setDialog({ type: 'smartfill', ...fillOffer }); setFillOffer(null); }}>Preview…</button>
          <button type="button" className="btn small" onClick={() => { fillDeclined.current.add(`${active}:${fillOffer.target}`); setFillOffer(null); gridRef.current?.focus(); }}>No thanks</button>
        </div>
      )}
      {!readOnly && sheetGuard && <div className="banner" role="status">🔒 This sheet is protected{sheetGuard.desc ? ` (${sheetGuard.desc})` : ''}: only some people can change it.</div>}
      {sheet?.pivot && (
        <div className="banner pivot-banner" role="status">
          Pivot table of <strong>{sheet.pivot.source}</strong> (columns {colName(sheet.pivot.c1)}–{colName(sheet.pivot.c2)}, from row {sheet.pivot.r1 + 1} down). It updates by itself when the data changes.
          {!readOnly && <button type="button" className="btn small" onClick={editPivot}>Edit pivot table</button>}
        </div>
      )}
      {!readOnly && !sheet?.timeline && <FormatBar sample={evaluate(selKey)} painter={painter} onPaint={(sticky) => (painter && !sticky ? setPainter(null) : startPaint(sticky))} fmt={formats[selKey] || {}} onChange={(change) => { writeFormats(change); gridRef.current?.focus(); }}
        onMerge={() => { toggleMerge(); gridRef.current?.focus(); }} merged={!!mergeAt(merges, sel.c, sel.r)}
        onBorders={(kind) => { writeFormats((k, c, r, f) => ({ bd: borderFor(kind, range, c, r, f?.bd) })); gridRef.current?.focus(); }} onComment={startComment} onChart={newChart} onPicture={insertPicture} onSort={() => setDialog({ type: 'sort' })} onRules={() => setDialog({ type: 'rules' })} onValidation={() => setDialog({ type: 'validation' })} onPivot={newPivot} onTimeline={newTimeline} filterOn={!!sheetFilter} onFilter={toggleFilter} onSlicer={newSlicer} history={history} />}
      {finding && sheet && (
        <SheetFind key={`${active}-${finding.n}`} cells={cells} shown={shown} hidden={hidden} replacing={finding.replace} canEdit={!readOnly} initial={finding.term} initialOpts={finding.opts}
          sheets={data.sheets} active={active} onSheet={(to, term, opts) => { setActive(to); setSel({ c: 0, r: 0 }); setAnchor(null); setFinding((f) => ({ ...f, term, opts, replace: f?.replace || !!opts.replace, n: (f?.n || 0) + 1 })); }}
          onGo={(m) => { setAnchor(null); setSel({ c: m.c, r: m.r }); requestAnimationFrame(() => gridRef.current?.querySelector(`[data-k="${m.key}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })); }}
          onHits={setHits} onWrite={(u) => { history.ownStep(); writeCells(u); history.ownStep(); }} onDone={(t) => toast(t)}
          onClose={() => { setFinding(null); gridRef.current?.focus(); }} />
      )}
      {fv && viewFilter && (
        <div className="fv-bar" role="region" aria-label="Filter view">
          <span className="fv-tag">Filter view</span>
          {fv.id && !readOnly
            ? <input key={`${fv.id}:${viewFilter.name}`} className="fv-name" aria-label="Filter view name" defaultValue={viewFilter.name} maxLength={60}
              onBlur={(e) => renameView(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { e.target.value = viewFilter.name; gridRef.current?.focus(); } }} />
            : <strong className="fv-name">{viewFilter.name}</strong>}
          <span className="muted small">{viewFilter.range} · rows it hides are hidden only for you{fv.temp ? '; not saved' : ''}</span>
          <span className="fv-actions">
            {fv.id && <button type="button" className="btn small" onClick={() => { navigator.clipboard?.writeText(viewLink(window.location.origin, id, fv.id)).then(() => toast('Link copied: it opens the spreadsheet with this filter view'), () => toast('Couldn’t copy the link', 'error')); }}>Copy link</button>}
            {fv.id && !readOnly && <button type="button" className="btn small" onClick={deleteView}>Delete</button>}
            <button type="button" className="btn small" aria-label="Close filter view" onClick={closeView}>✕ Close</button>
          </span>
        </div>
      )}
      <div className="formula-bar" hidden={!!sheet?.timeline}>
        <input className="cell-name" aria-label="Name box" value={nameBox ?? selName ?? selText} onFocus={(e) => { setNameBox(selName ?? selText); requestAnimationFrame(() => e.target.select()); }}
          onChange={(e) => setNameBox(e.target.value)} onBlur={() => setNameBox(null)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (goTo(nameBox || '')) setNameBox(null); } if (e.key === 'Escape') { setNameBox(null); gridRef.current?.focus(); } }} />
        <span className="fx">fx</span>
        <input
          aria-label="Cell contents" readOnly={readOnly}
          value={editing ? draft : cells[selKey] ?? ''}
          onFocus={() => !editing && startEdit(undefined, 'bar')}
          onChange={(e) => setDraft(e.target.value)} onSelect={assist.track}
          onKeyDown={(e) => {
            if (assist.handleKey(e)) return;
            if (e.key === 'Enter') { e.preventDefault(); commitEdit(0, 1, true); }
            if (e.key === 'Escape') cancelEdit();
          }}
          onBlur={() => editing === 'bar' && commitEdit(0, 0)}
        />
        {selValue && typeof selValue === 'object' && selValue.error && <span className="error small">{selValue.why || describeError(selValue.error)}</span>}
        {editing === 'bar' && assist.popup}
      </div>
      <div className={`sheet-body ${sheet?.timeline ? 'has-timeline' : ''}`}>
      {sheet?.timeline && (
        <SheetTimeline spec={sheet.timeline} table={timelineData?.table || null} isDate={timelineData?.isDate || (() => false)} readOnly={readOnly}
          onChange={(patch) => { if (!readOnly) writeSheet((s) => ({ timeline: { ...s.timeline, ...patch } })); }}
          onMoveCard={readOnly ? null : moveTimelineCard}
          onOpenRow={(row) => { if (timelineSrc < 0) return; setActive(timelineSrc); setSel({ c: sheet.timeline.c1, r: row }); setAnchor(null); }} />
      )}
      <div className={`grid-wrap ${painter ? 'painting' : ''} ${fv && viewFilter ? 'fv-on' : ''}`} ref={gridRef} onContextMenu={(e) => { if (e.target === e.currentTarget) openMenu(e, 'cell'); }} tabIndex={0} onScroll={onGridScroll} onKeyDown={onGridKey} onCopy={onCopy} onCut={onCut} onPaste={onPaste}
        onDragOver={(e) => { if (!readOnly && [...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
        onDrop={(e) => { const files = [...(e.dataTransfer?.files || [])].filter((f) => /^image\//.test(f.type)); if (readOnly || !files.length) return; e.preventDefault(); files.slice(0, 10).forEach((f, i) => insertPicture(f, { clientX: e.clientX + i * 16, clientY: e.clientY + i * 16 })); }}>
        <div className="grid-zoom" style={zoom !== 100 ? { zoom: zoom / 100 } : undefined}>
        <table className="grid" role="grid" aria-label={sheet.name}>
          <thead>
            <tr><th className="corner" />{colList.map((c) => (typeof c === 'object' ? <th key={c.key} className="grid-gap-c" aria-hidden="true" style={{ width: c.gap, minWidth: c.gap, maxWidth: c.gap }} /> : (
              <th key={c} className={`${inGroup('col', c) ? 'grouped' : ''} ${c >= range.c1 && c <= range.c2 ? 'hl' : ''} ${c < frozen.cols ? 'frozen-c' : ''} ${c === frozen.cols - 1 ? 'freeze-edge-r' : ''}`}
                style={{ width: widthOf(c), minWidth: widthOf(c), maxWidth: widthOf(c), ...(c < frozen.cols && { left: stick.left[c] }), ...(hiddenCols.has(c) && { display: 'none' }) }}
                onMouseDown={(e) => { if (e.button === 0) pickCol(c, e); }}
                onContextMenu={(e) => { if (!(isWholeCols && c >= range.c1 && c <= range.c2)) pickCol(c, { shiftKey: false }); openMenu(e, 'col'); }}>
                {colName(c)}
                {groupToggle.col.has(c) && <GroupToggle group={groupToggle.col.get(c)} onToggle={readOnly ? null : () => flipGroup('col', groupToggle.col.get(c).from)} />}
                {unhideAt.col.has(c) && <UnhideButton run={unhideAt.col.get(c)} axis="col" onShow={readOnly ? null : (a, b) => hideSpan('col', a, b, true)} />}
                {!readOnly && <span className="col-resize" role="separator" aria-orientation="vertical" aria-label={`Resize column ${colName(c)}`} title="Drag to resize, double-click to fit"
                  onPointerDown={startResize(c)} onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); fitColumn(c); }} />}
              </th>
            )))}</tr>
          </thead>
          <tbody>
            {rowList.map((r) => (typeof r === 'object' ? <tr key={r.key} className="grid-gap" aria-hidden="true" style={{ height: r.gap }}><td colSpan={colList.length + 1} /></tr> : hidden.has(r) ? null : (
              <tr key={r} className={`${hidden.has(r + 1) || hidden.has(r - 1) ? 'next-to-hidden' : ''} ${rowH(r) ? 'sized' : ''}`} style={rowH(r) ? { height: rowH(r), '--rh': `${rowH(r) - 4}px` } : undefined}>
                <th className={`${inGroup('row', r) ? 'grouped' : ''} ${r >= range.r1 && r <= range.r2 ? 'hl' : ''} ${r < frozen.rows ? 'frozen-r' : ''} ${r === frozen.rows - 1 ? 'freeze-edge-b' : ''}`}
                  style={r < frozen.rows ? { top: stick.top[r] } : undefined} onMouseDown={(e) => { if (e.button === 0) pickRow(r, e); }}
                  onContextMenu={(e) => { if (!(isWholeRows && r >= range.r1 && r <= range.r2)) pickRow(r, { shiftKey: false }); openMenu(e, 'row'); }}>{r + 1}
                  {groupToggle.row.has(r) && <GroupToggle group={groupToggle.row.get(r)} onToggle={readOnly ? null : () => flipGroup('row', groupToggle.row.get(r).from)} />}
                  {unhideAt.row.has(r) && <UnhideButton run={unhideAt.row.get(r)} axis="row" onShow={readOnly ? null : (a, b) => hideSpan('row', a, b, true)} />}
                  {!readOnly && <span className="row-resize" role="separator" aria-orientation="horizontal" aria-label={`Resize row ${r + 1}`} title="Drag to resize, double-click for the standard height"
                    onPointerDown={startRowResize(r)} onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); setRowHeight(r, r, null); }} />}</th>
                {colList.map((c) => {
                  if (typeof c === 'object') return <td key={c.key} className="grid-gap-c" aria-hidden="true" />;
                  const k = cellKey(c, r);
                  if (layout.covered.has(k)) return null; // drawn by its merge's top-left cell
                  if (hiddenCols.has(c) && !layout.spans.has(k)) return <td key={k} data-k={k} style={{ display: 'none' }} />;
                  const span = layout.spans.get(k);
                  const spanProps = span ? { colSpan: span.colSpan, rowSpan: span.rowSpan } : {};
                  const isSel = c === sel.c && r === sel.r;
                  if (isSel && editing === 'cell') {
                    return (
                      <td key={k} data-k={k} {...spanProps} className={`sel editing ${frozenClass(c, r)}`} style={{ maxWidth: span ? undefined : widthOf(c), ...stickyStyle(c, r) }}>
                        <input autoFocus value={draft} aria-label={`Edit ${k}`} onChange={(e) => setDraft(e.target.value)} onSelect={assist.track}
                          onKeyDown={(e) => {
                            if (assist.handleKey(e)) return;
                            if (e.key === 'Enter') { e.preventDefault(); commitEdit(0, e.shiftKey ? -1 : 1, true); }
                            else if (e.key === 'Tab') { e.preventDefault(); commitEdit(e.shiftKey ? -1 : 1, 0, true); }
                            else if (e.key === 'Escape') cancelEdit();
                          }}
                          onBlur={() => editing === 'cell' && commitEdit(0, 0)} />
                        {assist.popup}
                      </td>
                    );
                  }
                  const raw = cells[k];
                  const v = evaluate(k); // an empty cell can show part of a formula's array (spilled)
                  const spilledFrom = raw === undefined ? evaluate.spilledFrom?.(k) : null;
                  const isErr = v && typeof v === 'object';
                  const fmt = formats[k];
                  const vd = validations.length ? validationAt(validations, k) : null;
                  const broken = vd?.type === 'rule' && breaksRule(vd, k, v, evaluate.formulaAt);
                  return (
                    <td key={k} data-k={k} {...spanProps} style={{ maxWidth: span ? undefined : widthOf(c), ...stickyStyle(c, r), ...bandStyle(bands, c, r, fmt), ...cellStyle(fmt), ...(fmt?.num === 'custom' && codeColour(v, fmt) && { color: codeColour(v, fmt) }), ...(rules.length && ruleStyle(rules, k, v, ruleCtx)), ...(theirs.has(k) && { boxShadow: `${isSel ? 'inset 0 0 0 2px var(--accent), ' : ''}inset 0 0 0 ${isSel ? 4 : 2}px ${theirs.get(k).color}` }) }}
                      title={broken ? `Not valid: ${vd.message || describeCheck(vd.check)}` : notes[k] ? `Note: ${notes[k]}` : theirs.has(k) ? `${theirs.get(k).name} is here` : commented.has(k) ? 'Has comments' : spilledFrom ? `From the formula in ${spilledFrom}` : undefined}
                      className={`${frozenClass(c, r)} ${spilledFrom ? 'spilled' : ''} ${vd ? `has-${vd.type}` : ''} ${broken ? 'invalid' : ''} ${commented.has(k) ? 'commented' : ''} ${isSel ? 'sel' : ''} ${inRange(c, r) && anchor ? 'range' : ''} ${typeof v === 'number' ? 'num' : ''} ${isErr ? 'err' : ''} ${hits?.keys.has(k) ? (hits.current === k ? 'find-current' : 'find-hit') : ''} ${!readOnly && guardBoxes.length && guarded(c, r) ? 'guarded' : ''} ${inFill(c, r) ? 'fill-preview' : ''}`}
                      onContextMenu={(e) => { if (!inRange(c, r)) { setAnchor(null); setSel({ c, r }); } openMenu(e, 'cell'); }}
                      onMouseDown={(e) => {
                        if (e.button !== 0 && inRange(c, r)) return; // a right-click keeps the selection
                        if (editing) commitEdit(0, 0);
                        if (e.shiftKey) { if (!anchor) setAnchor(sel); } else setAnchor(null);
                        setSel({ c, r });
                      }}
                      onMouseEnter={(e) => { if (e.buttons === 1 && !editing) { if (!anchor) setAnchor(sel); setSel({ c, r }); } }}
                      onClick={() => { if (commented.has(k)) { setThread(commented.get(k)); setPanel(true); } }}
                      onDoubleClick={() => startEdit()}>
                      {vd?.type === 'checkbox'
                        ? <input type="checkbox" className="cell-check" tabIndex={-1} checked={isTicked(v)} disabled={readOnly} aria-label={`Tick ${k}`} onChange={() => toggleTick(k)} onDoubleClick={(e) => e.stopPropagation()} />
                        : evaluate.imageOf?.(k) ? <CellPicture image={evaluate.imageOf(k)} base={`/api/files/${file.id}`} label={`Picture in ${k}`} />
                        : evaluate.sparkOf?.(k) ? <Sparkline spark={evaluate.sparkOf(k)} />
                        : evaluate.linkOf?.(k) ? <a className="cell-link" href={evaluate.linkOf(k)} target="_blank" rel="noopener noreferrer" title={evaluate.linkOf(k)} onDoubleClick={(e) => e.preventDefault()}>{formatNumber(v, fmt) ?? display(v)}</a>
                        : vd?.type === 'list' && vd.multi && display(v) ? <span className="cell-chips">{chipsOf(vd, display(v)).map((x, i) => <span key={i} className={`cell-chip ${x.color ? '' : 'plain'}`} style={x.color ? { background: x.color } : undefined}>{x.text}</span>)}</span>
                        : vd?.type === 'list' && chipColour(vd, display(v)) ? <span className="cell-chip" style={{ background: chipColour(vd, display(v)) }}>{formatNumber(v, fmt) ?? display(v)}</span>
                        : fmt?.rot ? <span className={`cell-rot rot-${fmt.rot}`}>{formatNumber(v, fmt) ?? display(v)}</span>
                        : formatNumber(v, fmt) ?? display(v)}
                      {vd?.type === 'list' && !readOnly && (
                        <button type="button" className="cell-drop" tabIndex={-1} aria-label={`Choices for ${k}`}
                          onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); if (editing) commitEdit(0, 0); setAnchor(null); setSel({ c, r }); setPicker({ key: k }); }}>▾</button>
                      )}
                      {fArea && r === fArea.r1 && c >= fArea.c1 && c <= fArea.c2 && (
                        <button type="button" className={`filter-btn ${columnFiltered(filter, colName(c)) ? 'on' : ''}`} tabIndex={-1} aria-label={`Filter ${colName(c)}`}
                          title={columnFiltered(filter, colName(c)) ? `Filtered${filter.cond?.[colName(c)] ? `: ${describeCondition(filter.cond[colName(c)])}` : ''}` : 'Filter and sort'}
                          onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); if (editing) commitEdit(0, 0); setFilterMenu({ c }); }}>{columnFiltered(filter, colName(c)) ? '⏷' : '▾'}</button>
                      )}
                      {commented.has(k) && <span className="cell-comment" aria-hidden="true" />}
                      {notes[k] && <span className="cell-note" aria-hidden="true" />}
                    </td>
                  );
                })}
              </tr>
            )))}
          </tbody>
        </table>
        {handleAt && <span className="fill-handle" style={{ left: handleAt.left, top: handleAt.top }} onMouseDown={startFill} title="Drag to fill (Ctrl+D fills down, Ctrl+R right)" aria-hidden="true" />}
        <div className="chart-layer">
          {Object.entries(pictures).map(([pid, pic]) => (
            <PictureCard key={pid} zoom={zoom / 100} fileId={file.id} picture={shownAt(pic)} canEdit={!readOnly}
              onChange={(next) => writePicture(pid, keptAt(next))} onDelete={() => writePicture(pid, null)} onAlt={() => setDialog({ type: 'picture-alt', id: pid })}
              onDuplicate={() => { const id = (crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^\w]/g, '').slice(0, 20); writePicture(id, { ...pic, x: Math.round(pic.x) + 16, y: Math.round(pic.y) + 16 }); }} />
          ))}
          {Object.entries(charts).map(([cid, ch]) => (
            <ChartCard key={cid} id={cid} zoom={zoom / 100} chart={shownAt(ch)} value={evaluate} skipRow={(r) => hidden.has(r)} canEdit={!readOnly}
              onChange={(next) => writeChart(cid, keptAt(next))}
              onEdit={() => setDialog({ type: 'chart', chart: { ...ch, id: cid } })}
              onDelete={() => writeChart(cid, null)} />
          ))}
          {Object.entries(slicers).map(([id, sl]) => {
            const g = parseRange(sl.range);
            if (!g) return null;
            const headings = Array.from({ length: g.c2 - g.c1 + 1 }, (_, i) => ({ col: colName(g.c1 + i), name: display(evaluate(cellKey(g.c1 + i, g.r1))) }));
            return (
              <SlicerCard key={id} zoom={zoom / 100} slicer={shownAt(sl)} heading={headings.find((h) => h.col === sl.col)?.name || `Column ${sl.col}`} headings={headings} canEdit={!readOnly}
                values={columnValues(slicerAsFilter(sl), cells, evaluate, colIndex(sl.col))}
                onChange={(next) => writeSlicer(id, keptAt(next))} onDelete={() => writeSlicer(id, null)} />
            );
          })}
        </div>
        </div>
      </div>
      {panel && <CommentsPanel fileId={file.id} fileRole={file.role} seenAt={seenAt} onSeen={markSeen} threads={threads} canEdit={canComment} active={thread} setActive={setThread} pending={pending}
        onShow={goToCell} labelOf={where} onClose={() => { setPending(null); setPanel(false); }} />}
      </div>
      <div className="sheet-tabs">
        <label className="sheet-zoom" title="Zoom (kept for you, in every spreadsheet)"><span className="sr-only">Zoom</span>
          <select aria-label="Zoom" value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>
            {SHEET_ZOOMS.map((z) => <option key={z} value={z}>{z}%</option>)}
          </select></label>
        {stats && <div className="sel-stats small" role="status" aria-label="Selection">
          {stats.numbers > 0 ? <>Sum: <strong>{display(stats.sum)}</strong> · Average: <strong>{display(Math.round(stats.average * 1e6) / 1e6)}</strong> · Min: {display(stats.min)} · Max: {display(stats.max)} · </> : null}Count: <strong>{stats.count}</strong>
        </div>}
        {!readOnly && (
          <button className="icon-btn" aria-label="Add sheet" onClick={() => {
            const cur = dataRef.current;
            commitData({ ...cur, sheets: [...cur.sheets, { name: `Sheet${cur.sheets.length + 1}`, cells: {}, colWidths: {} }] });
            setActive(cur.sheets.length);
          }}><Icon name="plus" size={18} /></button>
        )}
        {!readOnly && data.sheets.some((s) => s.hidden) && (
          <Menu align="left" trigger={(p) => <button className="btn small hidden-sheets" {...p}>Hidden sheets ({data.sheets.filter((s) => s.hidden).length})</button>} items={
            data.sheets.map((s, i) => s.hidden && { label: `Show “${s.name}”`, onClick: () => { const cur = dataRef.current; commitData({ ...cur, sheets: cur.sheets.map((x, j) => (j === i ? { ...x, hidden: undefined } : x)) }); setActive(i); setSel({ c: 0, r: 0 }); setAnchor(null); } }).filter(Boolean)
          } />
        )}
        {data.sheets.map((s, i) => s.hidden ? null : (
          <div key={i} className={`sheet-tab ${i === active ? 'on' : ''} ${dropAt === i ? 'drop-here' : ''}`} style={tabColorOf(s.tabColor) ? { '--tab-colour': tabColorOf(s.tabColor) } : undefined}
            draggable={!readOnly} onDragStart={(e) => { dragTab.current = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.name); }}
            onDragOver={(e) => { if (dragTab.current === null || dragTab.current === i) return; e.preventDefault(); setDropAt(i); }} onDragLeave={() => setDropAt((d) => (d === i ? null : d))}
            onDragEnd={() => { dragTab.current = null; setDropAt(null); }}
            onDrop={(e) => { const from = dragTab.current; dragTab.current = null; setDropAt(null); if (from === null || from === i) return; e.preventDefault(); reorderSheets(moveSheet(dataRef.current.sheets, from, i), { move: [from, i] }, i); }}>
            <button onClick={() => { setActive(i); setSel({ c: 0, r: 0 }); setAnchor(null); }} {...(tabColorOf(s.tabColor) && { title: `Tab colour: ${tabColorName(s.tabColor)}`, 'data-tab-colour': tabColorOf(s.tabColor) })}>{s.name}</button>
            {i === active && readOnly && <Menu align="left" trigger={(p) => <button className="tab-menu" aria-label={`Options for ${s.name}`} {...p}>▾</button>}
              items={[{ label: 'Copy link to sheet', icon: 'link', onClick: () => copySheetLink(s.name) }]} />}
            {i === active && !readOnly && (
              <Menu align="left" trigger={(p) => <button className="tab-menu" aria-label={`Options for ${s.name}`} {...p}>▾</button>} items={[
                { label: 'Rename', icon: 'edit', onClick: () => setDialog({ type: 'rename-sheet', index: i }) },
                { label: 'Tab colour…', onClick: () => setDialog({ type: 'tab-colour', index: i }) },
                data.sheets.filter((x) => !x.hidden).length > 1 && { label: 'Hide sheet', onClick: () => { writeSheet(() => ({ hidden: true })); const next = data.sheets.findIndex((x, j) => j !== i && !x.hidden); setActive(next); setSel({ c: 0, r: 0 }); setAnchor(null); } },
                { label: 'Copy link to sheet', icon: 'link', onClick: () => copySheetLink(s.name) },
                { label: 'Copy to another spreadsheet…', onClick: () => setDialog({ type: 'copy-to', index: i }) },
                { label: 'Copy to a new spreadsheet', onClick: async () => {
                  try {
                    const r = await post(`/files/${file.id}/sheets/${i}/copy-to`, { new: true });
                    toast(<>Copied to a new spreadsheet, “{r.name}”. <a href={`/sheets/${r.id}`}>Open it</a></>);
                  } catch (e) { toast(e.message || 'Couldn’t copy the sheet'); }
                } },
                { label: 'Duplicate', icon: 'copy', onClick: () => { const cur = dataRef.current; reorderSheets([...cur.sheets.slice(0, i + 1), copySheet(cur.sheets[i], cur.sheets.map((x) => x.name), newSheetId), ...cur.sheets.slice(i + 1)], { copy: i }, i + 1); } },
                i > 0 && { label: 'Move left', icon: 'left', onClick: () => reorderSheets(moveSheet(dataRef.current.sheets, i, i - 1), { move: [i, i - 1] }, i - 1) },
                i < data.sheets.length - 1 && { label: 'Move right', icon: 'right', onClick: () => reorderSheets(moveSheet(dataRef.current.sheets, i, i + 1), { move: [i, i + 1] }, i + 1) },
                data.sheets.length > 1 && { label: 'Delete', icon: 'trash', danger: true, onClick: () => setDialog({ type: 'delete-sheet', index: i }) },
              ]} />
            )}
          </div>
        ))}
      </div>
      {notes[selKey] && !editing && !noteEdit && (
        <div className="note-bubble" role="note" aria-label={`Note on ${selKey}`} style={(() => { const r = gridRef.current?.querySelector(`[data-k="${selKey}"]`)?.getBoundingClientRect(); return r ? { left: r.right + 4, top: r.top } : { display: 'none' }; })()}>{notes[selKey]}</div>
      )}
      {noteEdit && <NoteEditor at={noteEdit} onClose={() => { setNoteEdit(null); gridRef.current?.focus(); }} onSave={(text) => { saveNote(noteEdit.key, text); setNoteEdit(null); gridRef.current?.focus(); }} />}
      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={ctxItems} label={ctx.kind === 'row' ? 'Row actions' : ctx.kind === 'col' ? 'Column actions' : 'Cell actions'} onClose={closeCtx} />}
      {dialog?.type === 'rules' && (
        <RulesDialog rules={rules} defaultRange={anchor ? rangeText(range) : rangeText(dataRegion(sel, (c, r) => cells[cellKey(c, r)] !== undefined && cells[cellKey(c, r)] !== ''))}
          onChange={(next) => writeSheet(() => ({ rules: next.length ? next : null }))} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />
      )}
      {dialog?.type === 'validation' && (
        <ValidationDialog validations={validations} existing={existingValues} resolve={(src) => choicesFrom(src, valueOf)}
          defaultRange={anchor ? rangeText(range) : rangeText({ c1: sel.c, c2: sel.c, r1: sel.r, r2: sel.r })}
          onChange={(next) => writeSheet(() => ({ validations: next.length ? next : null }))} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />
      )}
      {dialog?.type === 'views' && (
        <Modal title="Filter views" onClose={() => { setDialog(null); gridRef.current?.focus(); }}
          footer={<button type="button" className="btn primary" onClick={() => { if (newView()) setDialog(null); }}>{readOnly ? 'New temporary filter view' : 'New filter view'}</button>}>
          <p className="muted small" style={{ marginTop: 0 }}>A filter view hides rows only on your screen, so others aren't affected. {readOnly ? 'You can’t edit this spreadsheet, so yours are temporary: they aren’t saved.' : 'Views are saved with the sheet, for everyone to open.'}</p>
          {viewList(sheet?.views).length ? (
            <ul className="fv-list">
              {viewList(sheet?.views).map(([vid, v]) => (
                <li key={vid}><button type="button" className="link-btn" onClick={() => { setDialog(null); openView(vid); }}>{v.name}</button> <span className="muted small">{v.range}</span>{fv?.id === vid && <span className="muted small"> · open</span>}</li>
              ))}
            </ul>
          ) : <p className="muted">This sheet has no filter views yet.</p>}
        </Modal>
      )}
      {filterMenu && fArea && (() => {
        const td = gridRef.current?.querySelector(`[data-k="${cellKey(filterMenu.c, fArea.r1)}"]`);
        if (!td) return null;
        const col = colName(filterMenu.c);
        const done = () => { setFilterMenu(null); gridRef.current?.focus(); };
        return <FilterMenu anchor={td} column={col} values={columnValues(filter, cells, evaluate, filterMenu.c)} hidden={filter.hidden?.[col] || []} cond={filter.cond?.[col]} onClose={done}
          onApply={(list, cond) => {
            writeFilter((f) => {
              const conds = { ...(f?.cond || {}) };
              if (cond) conds[col] = cond; else delete conds[col];
              const { cond: _old, ...rest } = f || {};
              return { ...rest, hidden: { ...(f?.hidden || {}), [col]: list }, ...(Object.keys(conds).length && { cond: conds }) };
            });
            done();
          }}
          onSort={(desc) => { sortBy({ range: fArea, by: filterMenu.c, desc, header: true }); done(); }} />;
      })()}
      {picker && (() => {
        const vd = validationAt(validations, picker.key);
        const td = gridRef.current?.querySelector(`[data-k="${picker.key}"]`);
        if (!vd || vd.type !== 'list' || !td) return null;
        const done = () => { setPicker(null); gridRef.current?.focus(); };
        return <ChoicePicker anchor={td} values={withChoices(vd, valueOf).values || []} current={cells[picker.key] ?? ''} onClose={done} multi={!!vd.multi} onPick={(x, keepOpen) => { writeCells({ [picker.key]: x }); if (!keepOpen) done(); }} />;
      })()}
      {dialog?.type === 'print' && (
        <PrintDialog hasSelection={range.c1 !== range.c2 || range.r1 !== range.r2} onClose={() => setDialog(null)} onPrint={(o) => {
          const area = o.what === 'selection' ? range : usedArea([...Object.keys(cells).filter((k) => cells[k] !== '' && cells[k] != null), ...(evaluate.spilledKeys?.() || [])]);
          if (!area) { toast('There is nothing on this sheet to print'); return; }
          if (o.what === 'sheet') for (const x of [...Object.values(pictures), ...Object.values(charts)]) { // (one over empty cells is printed too)
            if (!Number.isFinite(Number(x?.x)) || !Number.isFinite(Number(x?.y))) continue;
            const a = anchorOf(x, colWidths, sheet?.rowHeights || {});
            area.c2 = Math.max(area.c2, a.col); area.r2 = Math.max(area.r2, a.row);
          }
          setDialog(null);
          printHtml(sheetPrintHtml({
            title: `${file.name} - ${sheet.name}`, area, text: shown,
            style: (k) => { const m = /^([A-Z]+)(\d+)$/.exec(k); return { ...(m && bandStyle(bands, colIndex(m[1]), Number(m[2]) - 1, formats[k])), ...cellStyle(formats[k]), ...(rules.length && ruleStyle(rules, k, evaluate(k), ruleCtx)) }; },
            layout, hiddenRows: hidden, hiddenCols, width: widthOf, gridlines: o.gridlines, landscape: o.landscape, paper: o.paper,
            overlays: printOverlays(area),
          }));
        }} />
      )}
      {dialog?.type === 'names' && (
        <NamesDialog names={names} initial={dialog.initial} canEdit={!readOnly} onClose={() => { setDialog(null); gridRef.current?.focus(); }}
          onSave={(next) => writeSheet(() => ({ names: Object.keys(next).length ? next : undefined }))}
          onGo={(t) => { setDialog(null); goTo(t); }} />
      )}
      {dialog?.type === 'functions' && (
        <FunctionsDialog functions={data.functions} canEdit={!readOnly} onClose={() => { setDialog(null); gridRef.current?.focus(); }}
          onSave={(next) => { const cur = dataRef.current; const { functions, ...rest } = cur; commitData(next.length ? { ...rest, functions: next } : rest); }} />
      )}
      {dialog?.type === 'contact-group' && <PromptModal title="Make a contact group" label="Group name" initial={(file?.name || '').slice(0, 100)} confirm="Make group"
        message="From this sheet’s rows: a Name and an Email column (as Gmail and Outlook write them). Write to everyone in it by typing the group’s name in To."
        onClose={() => { setDialog(null); gridRef.current?.focus(); }} onSubmit={async (name) => {
          const g = await post('/contacts/groups/from-sheet', { file: id, sheet: active, name });
          toast(`Made the group “${g.name}” (${g.members.length} ${g.members.length === 1 ? 'person' : 'people'}${g.left_out ? `; ${g.left_out} row${g.left_out === 1 ? '' : 's'} without an address left out` : ''})`, 'info', { action: { label: 'Open Contacts', onClick: () => navigate('/contacts') } });
        }} />}
      {dialog?.type === 'to-tasks' && <SheetToTasksDialog fileId={id} sheet={active} onClose={() => { setDialog(null); gridRef.current?.focus(); }}
        onDone={(r) => { setDialog(null); toast(`Added ${r.added} task${r.added === 1 ? '' : 's'} to ${r.list.name}${r.already ? ` (${r.already} already there)` : ''}${r.skipped ? ` (${r.skipped} row${r.skipped === 1 ? '' : 's'} left out)` : ''}`, 'info', { action: { label: 'Open', onClick: () => navigate(`/tasks/${r.list.id}`) } }); }} />}
      {dialog?.type === 'mailmerge' && <MailMergeDialog cells={cells} shown={shown} from={mail?.address || user.username} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />}
      {dialog?.type === 'protect' && (
        <ProtectDialog fileId={file.id} sheetName={sheet.name} list={sheet.protected} initial={dialog.initial} me={user.id} ownerId={file.owner_id} ownerName={file.owner_name}
          canEdit={!readOnly} onClose={() => { setDialog(null); gridRef.current?.focus(); }}
          onSave={(next) => writeSheet(() => ({ protected: next.length ? next : undefined }))} />
      )}
      {dialog?.type === 'protect-warn' && (
        <ConfirmModal title="Change protected cells?" confirm="Change anyway" danger={false}
          message={`${dialog.list.map(({ p, sheet: sn }) => `${p.range ? `${sn}!${p.range}` : `The sheet “${sn}”`}${p.desc ? ` (${p.desc})` : ''}`).join(', ')} ${dialog.list.length > 1 ? 'are' : 'is'} marked to be changed with care.`}
          onClose={() => { setDialog(null); gridRef.current?.focus(); }}
          onConfirm={() => { for (const { p } of dialog.list) warned.current.add(p.id); commitData(dialog.next); }} />
      )}
      {dialog?.type === 'sort' && (() => { const g = sortTarget(); return (
        <SortDialog initial={{ range: g, by: sel.c }} header={looksLikeHeader(g, evaluate)} value={evaluate} onSort={sortBy} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />
      ); })()}
      {dialog?.type === 'rowheight' && (
        <PromptModal title={dialog.a === dialog.b ? `Height of row ${dialog.a + 1}` : `Height of rows ${dialog.a + 1}–${dialog.b + 1}`} label={`Height in pixels (${MIN_H}–${MAX_H}; the standard is ${DEFAULT_H})`}
          initial={String(heightOf(sheet?.rowHeights, dialog.a) || DEFAULT_H)}
          onSubmit={(v) => { const n = Number(v); if (!Number.isFinite(n) || n < MIN_H || n > MAX_H) throw new Error(`Type a number from ${MIN_H} to ${MAX_H}`); setRowHeight(dialog.a, dialog.b, n); }}
          onClose={() => { setDialog(null); gridRef.current?.focus(); }} />
      )}
      {dialog?.type === 'picture' && (
        <PictureCellDialog cell={dialog.key} parentId={file.parent_id}
          onPick={(formula) => { writeCells({ [dialog.key]: formula }); setDialog(null); gridRef.current?.focus(); }}
          onClose={() => { setDialog(null); gridRef.current?.focus(); }} />
      )}
      {dialog?.type === 'compare-pick' && <DrivePicker title="Compare with…" empty="No spreadsheets found."
        accept={(x) => x.id !== file.id && (x.kind === 'sheet' || (x.kind === 'file' && /\.(xlsx|ods|csv)$/i.test(x.name)))}
        onClose={() => { setDialog(null); gridRef.current?.focus(); }}
        onPick={async (f) => {
          setDialog({ type: 'compare-loading' });
          try { setDialog({ type: 'compare', other: await get(`/files/${f.id}/as-sheet`) }); } catch (e) { setDialog(null); toast(e.message, 'error'); }
        }} />}
      {dialog?.type === 'compare' && <CompareSheets name={file.name} other={dialog.other} current={dataRef.current} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />}
      {dialog?.type === 'goalseek' && (
        <GoalSeekDialog sheets={data.sheets || [{ name: 'Sheet1', cells, names }]} index={data.sheets ? Math.min(active, data.sheets.length - 1) : 0} imports={{ book: importBook, web: importWeb, depth: 0 }} functions={data.functions}
          setCell={typeof cells[selKey] === 'string' && cells[selKey].startsWith('=') ? selKey : ''}
          onClose={() => { setDialog(null); gridRef.current?.focus(); }}
          onKeep={(key, value) => {
            const lock = protectionsAt(sheet, key).find((p) => !p.warn && !mayEdit(p, user.id, file.owner_id));
            if (lock) { toast(`${key} is protected${lock.desc ? ` (${lock.desc})` : ''}. Only some people can change it.`, 'error'); return; }
            writeCells({ [key]: String(value) }); setDialog(null); toast(`${key} set to ${display(value)}`); gridRef.current?.focus(); }} />
      )}
      {dialog?.type === 'colstats' && (() => {
        // How far the sheet's data goes (cells and formula spills), so empty rows below don't count.
        const keys = [...Object.keys(cells).filter((k) => cells[k] !== '' && cells[k] != null), ...(evaluate.spilledKeys?.() || [])];
        const used = usedArea(keys);
        return <ColumnStatsDialog value={evaluate} startCol={dialog.c} lastRow={used ? used.r2 : 0} lastCol={Math.max(used ? used.c2 : 0, dialog.c)} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />;
      })()}
      {dialog?.type === 'bands' && (
        <BandsDialog bands={bands} takenNames={[...(data?.sheets || []).flatMap((s, i) => (s.bands || []).filter((b) => b.name).map((b) => b.name)), ...Object.keys(names || {})]} defaultRange={rangeText(anchor ? range : sortTarget())} onClose={() => { setDialog(null); gridRef.current?.focus(); }}
          onSave={(next) => { writeSheet(() => ({ bands: next.length ? next : undefined })); setDialog(null); gridRef.current?.focus(); }} />
      )}
      {dialog?.type === 'cellhistory' && <CellHistory fileId={file.id} sheet={active} name={sheetName(active)} cell={dialog.key}
        onUse={(v) => { writeCells({ [dialog.key]: v }); toast(`${dialog.key} changed back`); }} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />}
      {dialog?.type === 'case' && (
        <Modal title="Change case" onClose={() => { setDialog(null); gridRef.current?.focus(); }}>
          <p className="muted small" style={{ marginTop: 0 }}>For the text in {anchor ? 'the selected cells' : 'the table around the cell'}; formulas and numbers stay as they are.</p>
          <div className="row wrap">
            {[['upper', 'UPPER CASE'], ['lower', 'lower case'], ['title', 'Title Case'], ['sentence', 'Sentence case']].map(([how, label]) => (
              <button key={how} type="button" className="btn" onClick={() => { setDialog(null); tidyText((v) => changeCase(v, how), (n) => `Changed ${n} cell${n === 1 ? '' : 's'} to ${label}`, 'Nothing to change'); }}>{label}</button>
            ))}
          </div>
        </Modal>
      )}
      {dialog?.type === 'cleanup' && sheet && (
        <CleanupDialog sheet={sheet} range={dialog.range} value={evaluate} readOnly={readOnly}
          onFix={(sug, header) => fixCleanup(dialog.range, sug, header)} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />
      )}
      {dialog?.type === 'dedupe' && (() => { const g = sortTarget(); return (
        <DedupeDialog range={g} header={looksLikeHeader(g, evaluate)} onClose={() => { setDialog(null); gridRef.current?.focus(); }} onRun={(o) => { setDialog(null); dedupe(g, o); }} />
      ); })()}
      {dialog?.type === 'smartfill' && <SmartFillDialog col={dialog.col} plan={dialog.plan} onClose={() => { setDialog(null); gridRef.current?.focus(); }} onRun={() => { const d = dialog; setDialog(null); runSmartFill(d); }} />}
      {dialog?.type === 'split' && (() => { const g = anchor ? range : sortTarget(); const col = anchor ? { ...g, c2: g.c1 } : { ...g, c1: sel.c, c2: sel.c }; return (
        <SplitDialog range={col} onClose={() => { setDialog(null); gridRef.current?.focus(); }} onRun={(o) => { setDialog(null); split(col, o); }} />
      ); })()}
      {dialog?.type === 'chart' && (
        <ChartDialog initial={dialog.chart} value={evaluate} onClose={() => { setDialog(null); gridRef.current?.focus(); }}
          onSave={({ id: cid, newId, ...ch }) => writeChart(cid || newId, ch)} />
      )}
      {dialog?.type === 'share' && <ShareDialog file={file} onClose={() => setDialog(null)} />}
      {dialog?.type === 'history' && <VersionHistory file={file} canEdit={!readOnly} start={dialog.start || null} onClose={() => setDialog(null)} renderPreview={(content) => <SheetPreview content={content} />} renderChanges={(content) => <SheetChanges before={content} after={dataRef.current} />} />}
      {dialog?.type === 'pivot' && (
        <PivotDialog headings={dialog.headings} spec={dialog.spec} editing={dialog.index !== null} table={pivotSource(dialog.spec)}
          source={`${dialog.spec.source}!${colName(dialog.spec.c1)}${dialog.spec.r1 + 1}:${colName(dialog.spec.c2)}`}
          onSave={(spec) => savePivot(spec, { index: dialog.index })} onClose={() => { setDialog(null); gridRef.current?.focus(); }} />
      )}
      {dialog?.type === 'copy-to' && (
        <DrivePicker title={`Copy “${data.sheets[dialog.index]?.name || ''}” to a spreadsheet`} empty="No spreadsheets you can edit." accept={(x) => x.kind === 'sheet' && (x.role === 'owner' || x.role === 'editor')}
          onClose={() => setDialog(null)} onPick={async (t) => {
            const index = dialog.index;
            setDialog(null);
            try {
              const r = await post(`/files/${file.id}/sheets/${index}/copy-to`, { target: t.id });
              toast(`Copied to “${r.name}” as “${r.sheet}”`, 'info', { action: { label: 'Open it', onClick: () => { window.location.href = `/sheets/${r.id}`; } } });
            } catch (e) { toast(e.message || 'Couldn’t copy the sheet', 'error'); }
          }} />
      )}
      {dialog?.type === 'tab-colour' && (
        <Modal title={`Tab colour for “${data.sheets[dialog.index]?.name || ''}”`} onClose={() => setDialog(null)}>
          <div className="tab-colours" role="group" aria-label="Colours">
            {TAB_COLOURS.map(([c, label]) => (
              <button key={c} className={`tab-swatch ${tabColorOf(data.sheets[dialog.index]?.tabColor) === c ? 'on' : ''}`} style={{ background: c }} aria-label={label}
                aria-pressed={tabColorOf(data.sheets[dialog.index]?.tabColor) === c} onClick={() => { writeSheet(() => ({ tabColor: c })); setDialog(null); }} />
            ))}
          </div>
          <button className="btn" onClick={() => { writeSheet(() => ({ tabColor: undefined })); setDialog(null); }}>No colour</button>
        </Modal>
      )}
      {dialog?.type === 'picture-alt' && (
        <PromptModal title="Alt text" label="Describe the picture for people who can't see it" message="Screen readers read this out, and Excel and LibreOffice files keep it." initial={pictures[dialog.id]?.alt || ''} confirm="Save"
          onClose={() => setDialog(null)} onSubmit={(alt) => { const p = dataRef.current.sheets[active]?.pictures?.[dialog.id]; if (p) writePicture(dialog.id, { ...p, alt: alt.slice(0, 200) }); }} />
      )}
      {dialog?.type === 'rename-sheet' && (
        <PromptModal title="Rename sheet" label="Sheet name" initial={data.sheets[dialog.index].name} onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const cur = dataRef.current;
            const old = cur.sheets[dialog.index].name;
            const fresh = name.slice(0, 50);
            // Pivot tables and formulas (Sheet1!A1) follow the sheet's new name.
            const renamed = (s) => {
              const cells = {}; let n = 0;
              for (const [k, v] of Object.entries(s.cells || {})) { cells[k] = renameSheetRefs(v, old, fresh); if (cells[k] !== v) n++; }
              const validations = s.validations?.map((v) => (v.source ? { ...v, source: renameSource(v.source, old, fresh) } : v)); // dropdowns follow too
              return { ...s, ...(n && { cells }), ...(validations && { validations }) };
            };
            commitData({ ...cur, sheets: cur.sheets.map((s0, i) => { const s = renamed(s0); return i === dialog.index ? { ...s, name: fresh } : s.pivot?.source === old ? { ...s, pivot: { ...s.pivot, source: fresh } } : s.timeline?.source === old ? { ...s, timeline: { ...s.timeline, source: fresh } } : s; }) }); // (timelines too)
          }} />
      )}
      {dialog?.type === 'delete-sheet' && (
        <ConfirmModal title="Delete sheet?" message={`“${data.sheets[dialog.index].name}” and all its data will be deleted.`} onClose={() => setDialog(null)}
          onConfirm={async () => {
            const cur = dataRef.current;
            reorderSheets(cur.sheets.filter((_, i) => i !== dialog.index), { remove: dialog.index }, 0); // (its comments marked as gone; later sheets' follow them)
          }} />
      )}
    </div>
  );
}

function describeError(code) {
  return {
    '#DIV/0!': 'Division by zero', '#REF!': 'Invalid cell reference', '#NAME?': 'Unknown function or name',
    '#VALUE!': 'Wrong type of value', '#CIRC!': 'Circular reference', '#NUM!': 'Invalid number', '#ERROR!': 'Formula parse error', '#N/A': 'Value not found',
  }[code] || code;
}


/** Formatting for the selected cells: bold, italic, underline, colours, alignment, number format. */
/** Writing a cell's note: Ctrl+Enter (or clicking away) keeps it, Esc leaves it as it was; empty removes it. */
function NoteEditor({ at, onSave, onClose }) {
  const [text, setText] = useState(at.text);
  const done = useRef(false);
  const finish = (save) => { if (done.current) return; done.current = true; if (save) onSave(text); else onClose(); };
  return (
    <div className="note-bubble note-edit" style={{ left: Math.min(at.x, window.innerWidth - 260), top: Math.min(at.y, window.innerHeight - 160) }}>
      <textarea autoFocus aria-label={`Note on ${at.key}`} rows={4} maxLength={2000} value={text} placeholder="Write a note…" onChange={(e) => setText(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); finish(false); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(true); } }} />
      <div className="muted small">{at.key} · Ctrl+Enter to keep, Esc to cancel</div>
    </div>
  );
}

function FormatBar({ sample, painter, onPaint, fmt, onChange, onBorders, onMerge, merged, onComment, onChart, onPicture, onSort, onRules, onValidation, onPivot, onTimeline, filterOn, onFilter, onSlicer, history }) {
  const pictureInput = useRef(null);
  const keep = (e) => e.preventDefault(); // buttons don't take focus from the grid
  const Toggle = ({ k, label, title, children }) => (
    <button type="button" className={`tb ${fmt[k] ? 'on' : ''}`} aria-pressed={!!fmt[k]} aria-label={label} title={title} onMouseDown={keep} onClick={() => onChange({ [k]: !fmt[k] })}>{children}</button>
  );
  const align = fmt.align || 'auto';
  const [open, setOpen] = useState(false); // phones: the toolbar folds away behind one button
  const [customOpen, setCustomOpen] = useState(false); // the Custom number format window
  return (
    <div className={`sheet-toolbar foldable ${open ? 'open' : ''}`} role="toolbar" aria-label="Cell formatting">
      <button type="button" className="tb tb-fold" aria-expanded={open} onMouseDown={keep} onClick={() => setOpen(!open)}>{open ? 'Hide formatting ▴' : 'Formatting ▾'}</button>
      <button type="button" className="tb" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!history.canUndo} onMouseDown={keep} onClick={history.undo}>↶</button>
      <button type="button" className="tb" aria-label="Redo" title="Redo (Ctrl+Y)" disabled={!history.canRedo} onMouseDown={keep} onClick={history.redo}>↷</button>
      <button type="button" className={`tb ${painter ? 'on' : ''}`} aria-label="Paint format" aria-pressed={!!painter} onMouseDown={keep}
        title={painter?.sticky ? 'Paint format is on: select cells to give them this formatting (Esc to stop)' : 'Paint format: copy the selected cells’ formatting, then select cells to apply it (double-click to keep it on)'}
        onClick={(e) => { if (e.detail <= 1) onPaint(false); }} onDoubleClick={() => onPaint(true)}>🖌</button>
      <span className="sep" />
      <Toggle k="b" label="Bold" title="Bold (Ctrl+B)"><b>B</b></Toggle>
      <Toggle k="i" label="Italic" title="Italic (Ctrl+I)"><i>I</i></Toggle>
      <Toggle k="u" label="Underline" title="Underline (Ctrl+U)"><u>U</u></Toggle>
      <Toggle k="s" label="Strikethrough" title="Strikethrough (Alt+Shift+5)"><s>S</s></Toggle>
      <span className="sep" />
      <label className="tb-color" title="Text colour"><span className="color-a" aria-hidden="true">A<span className="color-bar" style={{ background: fmt.color || 'currentColor' }} /></span>
        <select aria-label="Text colour" value={fmt.color || ''} onChange={(e) => onChange({ color: e.target.value })}>
          {TEXT_COLORS.map(([v, n]) => <option key={n} value={v}>{n}</option>)}
        </select></label>
      <label className="tb-color" title="Fill colour"><span className="fill-swatch" aria-hidden="true" style={{ background: fmt.fill || 'transparent' }} />
        <select aria-label="Fill colour" value={fmt.fill || ''} onChange={(e) => onChange({ fill: e.target.value })}>
          {FILLS.map(([v, n]) => <option key={n} value={v}>{n}</option>)}
        </select></label>
      <span className="sep" />
      {[['left', 'Align left', '⯇'], ['center', 'Centre', '≡'], ['right', 'Align right', '⯈']].map(([a, label]) => (
        <button key={a} type="button" className={`tb ${align === a ? 'on' : ''}`} aria-pressed={align === a} aria-label={label} title={label} onMouseDown={keep}
          onClick={() => onChange({ align: align === a ? null : a })}><AlignGlyph to={a} /></button>
      ))}
      <select className="tb-select" aria-label="Text rotation" title="Text rotation: tilt or turn the text (for narrow headings)" value={fmt.rot || ''} onMouseDown={keep} onChange={(e) => onChange({ rot: e.target.value || null })}>
        <option value="">⟲ None</option>
        {ROTATIONS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
      </select>
      <select className="tb-select" aria-label="Vertical alignment" title="Vertical alignment: where the text sits in a taller row" value={fmt.va || ''} onMouseDown={keep} onChange={(e) => onChange({ va: e.target.value || null })}>
        <option value="">↕ Middle</option>
        {VALIGNS.filter(([v]) => v !== 'middle').map(([v, n]) => <option key={v} value={v}>{v === 'top' ? '⤒' : '⤓'} {n}</option>)}
      </select>
      <Toggle k="wrap" label="Wrap text" title="Wrap text onto more lines in the cell">↵</Toggle>
      <button type="button" className={`tb ${merged ? 'on' : ''}`} aria-pressed={merged} aria-label={merged ? 'Unmerge cells' : 'Merge cells'} title={merged ? 'Unmerge cells' : 'Merge the selected cells into one'} onMouseDown={keep} onClick={onMerge}>⊞</button>
      <select className="tb-select" aria-label="Borders" title="Borders around the selected cells" value="" onChange={(e) => { if (e.target.value) onBorders(e.target.value); }}>
        <option value="">Borders…</option>
        {BORDERS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
      </select>
      <span className="sep" />
      {customOpen && <CustomFormatDialog initial={fmt.code} sample={sample} onClose={() => setCustomOpen(false)} onSave={(code) => { setCustomOpen(false); onChange({ num: 'custom', code, dp: null }); }} />}
      {fmt.num === 'custom' && <button type="button" className="tb" aria-label="Edit format code" title={`Format code: ${fmt.code}`} onMouseDown={keep} onClick={() => setCustomOpen(true)}>✎</button>}
      <select className="tb-select" aria-label="Number format" title="Number format" value={fmt.num || ''} onChange={(e) => (e.target.value === 'custom' ? setCustomOpen(true) : onChange({ num: e.target.value, dp: null }))}>
        {NUMBER_FORMATS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
      </select>
      {fmt.num === 'currency' && (
        <select className="tb-select" aria-label="Currency" value={fmt.cur || 'MYR'} onChange={(e) => onChange({ cur: e.target.value, dp: null })}>
          {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      )}
      {fmt.num === 'date' && (
        <select className="tb-select" aria-label="Date style" value={fmt.ds || 'medium'} onChange={(e) => onChange({ ds: e.target.value })}>
          {DATE_STYLES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
        </select>
      )}
      {fmt.num && fmt.num !== 'date' && <>
        <button type="button" className="tb" aria-label="Fewer decimals" title="Fewer decimals" onMouseDown={keep} onClick={() => onChange({ dp: Math.max(0, decimals(fmt) - 1) })}>.0←</button>
        <button type="button" className="tb" aria-label="More decimals" title="More decimals" onMouseDown={keep} onClick={() => onChange({ dp: Math.min(10, decimals(fmt) + 1) })}>.00→</button>
      </>}
      <span className="sep" />
      <button type="button" className="tb" aria-label="Clear formatting" title="Clear formatting" onMouseDown={keep}
        onClick={() => onChange({ b: null, i: null, u: null, s: null, wrap: null, bd: null, color: null, fill: null, align: null, va: null, rot: null, num: null })}>Tx</button>
      <span className="sep" />
      <button type="button" className="tb labelled" aria-label="Conditional formatting" title="Colour cells by their value" onMouseDown={keep} onClick={onRules}><RulesGlyph /> Rules</button>
      <button type="button" className={`tb labelled ${filterOn ? 'on' : ''}`} aria-label={filterOn ? 'Remove filter' : 'Create a filter'} aria-pressed={filterOn} title={filterOn ? 'Remove the filter (shows every row)' : 'Filter rows by their values'} onMouseDown={keep} onClick={onFilter}><FilterGlyph /> Filter</button>
      <button type="button" className="tb labelled" aria-label="Add a slicer" title="A control on the sheet that filters the table around the cursor by its column" onMouseDown={keep} onClick={onSlicer}>⧩ Slicer</button>
      <button type="button" className="tb labelled" aria-label="Data validation" title="Dropdowns, tick boxes and rules for what cells may hold" onMouseDown={keep} onClick={onValidation}>▾ Validation</button>
      <button type="button" className="tb labelled" aria-label="Sort range" title="Sort rows by a column" onMouseDown={keep} onClick={onSort}><SortGlyph /> Sort</button>
      <button type="button" className="tb labelled" aria-label="Insert chart" title="Chart of the selected cells" onMouseDown={keep} onClick={onChart}><Icon name="chart" size={18} /> Chart</button>
      <button type="button" className="tb labelled" aria-label="Insert picture" title="A picture from your computer, over the cells at the cursor" onMouseDown={keep} onClick={() => pictureInput.current?.click()}><Icon name="image" size={18} /> Picture</button>
      <input ref={pictureInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/bmp" hidden data-testid="sheet-picture-input" onChange={(e) => { onPicture(e.target.files[0]); e.target.value = ''; }} />
      <button type="button" className="tb labelled" aria-label="Pivot table" title="Summarise the table around the cursor on a new sheet" onMouseDown={keep} onClick={onPivot}>⊞ Pivot</button>
      <button type="button" className="tb labelled" aria-label="Timeline view" title="The table around the cursor as cards on a strip of dates, on a new sheet" onMouseDown={keep} onClick={onTimeline}>▭ Timeline</button>
      <button type="button" className="tb labelled" aria-label="Add comment" title="Comment on this cell (Ctrl+Alt+M)" onMouseDown={keep} onClick={onComment}><Icon name="chat" size={18} /> Comment</button>
    </div>
  );
}

function AlignGlyph({ to }) {
  const lines = to === 'center' ? [[4, 16], [7, 10], [4, 16], [7, 10]] : to === 'right' ? [[4, 16], [10, 10], [4, 16], [10, 10]] : [[4, 16], [4, 10], [4, 16], [4, 10]];
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">{lines.map(([x, w], i) => <rect key={i} x={x} y={5 + i * 4} width={w} height="2" rx="1" fill="currentColor" />)}</svg>;
}

function FilterGlyph() {
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 5h18l-7 8v6l-4-2v-4L3 5z" /></svg>;
}

function SortGlyph() {
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 18h6v-2H3v2zM3 6v2h18V6H3zm0 7h12v-2H3v2z" /></svg>;
}

function RulesGlyph() {
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm9 0h7v7h-7v-7z" opacity=".35" /><path fill="currentColor" d="M13 13h7v7h-7z" /></svg>;
}

/** The small button on a heading next to hidden rows or columns, which shows them again. */
function UnhideButton({ run, axis, onShow }) {
  const name = axis === 'row' ? (n) => String(n + 1) : colName;
  const what = run.a === run.b ? `${axis === 'row' ? 'row' : 'column'} ${name(run.a)}` : `${axis === 'row' ? 'rows' : 'columns'} ${name(run.a)}–${name(run.b)}`;
  return (
    <button type="button" className={`unhide-btn ${axis} ${run.side}`} tabIndex={-1} disabled={!onShow} aria-label={`Show hidden ${what}`} title={`Show hidden ${what}`}
      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); onShow?.(run.a, run.b); }}>{axis === 'row' ? '⋯' : '⋮'}</button>
  );
}

/** What to print, and how. */
function PrintDialog({ hasSelection, onClose, onPrint }) {
  const [o, setO] = useState({ what: hasSelection ? 'selection' : 'sheet', gridlines: true, landscape: false, paper: 'A4' });
  return (
    <Modal title="Print or save as PDF" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); onPrint(o); }}>
        <div className="row wrap" role="radiogroup" aria-label="What to print">
          <label className="check"><input type="radio" name="what" checked={o.what === 'sheet'} onChange={() => setO({ ...o, what: 'sheet' })} /> This sheet</label>
          <label className="check"><input type="radio" name="what" checked={o.what === 'selection'} disabled={!hasSelection} onChange={() => setO({ ...o, what: 'selection' })} /> Selected cells</label>
        </div>
        <div className="row wrap">
          <label className="field"><span>Paper</span><select value={o.paper} onChange={(e) => setO({ ...o, paper: e.target.value })}><option>A4</option><option>Letter</option></select></label>
          <label className="field"><span>Orientation</span><select value={o.landscape ? 'landscape' : 'portrait'} onChange={(e) => setO({ ...o, landscape: e.target.value === 'landscape' })}><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
        </div>
        <label className="check"><input type="checkbox" checked={o.gridlines} onChange={(e) => setO({ ...o, gridlines: e.target.checked })} /> Gridlines</label>
        <p className="muted small" style={{ margin: 0 }}>Hidden and filtered-out rows and columns are left out. Choose “Save as PDF” in the print dialog for a PDF.</p>
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Print</button></div>
      </form>
    </Modal>
  );
}

/** A SPARKLINE: the range's numbers as a little line or columns filling the cell. */
function Sparkline({ spark }) {
  const vals = spark.values;
  const nums = vals.filter((x) => x !== null);
  const lo = Math.min(0, ...nums), hi = Math.max(...nums), span = hi - lo || 1;
  const W = 100, H = 30, n = vals.length;
  const y = (x) => H - 2 - ((x - lo) / span) * (H - 4);
  return (
    <svg className="sparkline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Sparkline of ${nums.length} values`}>
      {spark.type === 'column'
        ? vals.map((x, i) => x !== null && <rect key={i} x={(i * W) / n + 0.5} width={Math.max(1, W / n - 1)} y={Math.min(y(x), y(0))} height={Math.max(1, Math.abs(y(0) - y(x)))} fill={x < 0 ? '#d93025' : 'var(--accent)'} />)
        : <polyline fill="none" stroke="var(--accent)" strokeWidth="1.6" vectorEffect="non-scaling-stroke"
            points={vals.map((x, i) => (x === null ? null : `${n === 1 ? W / 2 : (i * W) / (n - 1)},${y(x)}`)).filter(Boolean).join(' ')} />}
    </svg>
  );
}

/** The − / + of a group of rows or columns, on the heading just after it. */
function GroupToggle({ group, onToggle }) {
  const n = group.to - group.from + 1;
  const what = group.axis === 'row' ? `rows ${group.from + 1}–${group.to + 1}` : `columns ${colName(group.from)}–${colName(group.to)}`;
  return (
    <button type="button" className="group-toggle" aria-expanded={!group.collapsed} disabled={!onToggle}
      aria-label={`${group.collapsed ? 'Expand' : 'Collapse'} ${what}`} title={`${group.collapsed ? 'Show' : 'Hide'} the ${n} grouped ${group.axis === 'row' ? 'rows' : 'columns'}`}
      onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onToggle?.(); }}>{group.collapsed ? '+' : '−'}</button>
  );
}

/** A cell's edit history (from the spreadsheet's versions): each change, who made it and when; an earlier value can be put back. */
function CellHistory({ fileId, sheet, name, cell, onUse, onClose }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    get(`/files/${fileId}/cell-history?sheet=${sheet}&name=${encodeURIComponent(name)}&cell=${cell}`).then(setList).catch((e) => setError(e.message));
  }, [fileId, sheet, name, cell]);
  const shown = (v) => (v === '' ? <em className="muted">empty</em> : <code>{v}</code>);
  const when = (t) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <Modal title={`Edit history of ${cell}`} onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      {error && <p className="error" role="alert">{error}</p>}
      {!list && !error && <p className="muted">Loading…</p>}
      {list && !list.length && <p className="muted">Nothing has been written in {cell} yet.</p>}
      {list?.length > 0 && (
        <ol className="cell-history" aria-label={`Changes to ${cell}`}>
          {list.map((x, i) => (
            <li key={i}>
              <div className="row wrap" style={{ gap: 6 }}>{shown(x.value)}{i === 0 && <span className="muted small">now</span>}</div>
              <div className="muted small">{x.by_name} · {when(x.at)}{x.before !== '' ? <> · was {shown(x.before)}</> : null}</div>
              {i > 0 && <button type="button" className="btn small" onClick={() => { onUse(x.value); onClose(); }}>Use this value</button>}
            </li>
          ))}
        </ol>
      )}
      <p className="muted small">Changes are kept per editing session (as in Version history), so several edits by one person in one sitting show as the last of them.</p>
    </Modal>
  );
}
