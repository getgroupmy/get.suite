// A code or data file (.json, .xml, .yaml, .py, .sql…) shown as its text, with line numbers; JSON written on one line
// is laid out to be read; Find in this file marks each match (Enter / Shift+Enter or the arrows step through them),
// Wrap lines keeps long lines in view, and Copy all puts the text (as shown) on the clipboard, unless the owner turned
// copying off (canCopy). Edit (onSave, for those who may change the file) edits the text as written; Save keeps the
// file as it was as an earlier version. Comments on lines (Drive): `marks` are the comments ({ id, line, text }), each
// shown as a marker on its line (onMark opens it; onPlaced tells where each one is now); `picking` makes a click on a
// line (or Enter in Go to line) choose it for a new comment (onPick); `showLine` ({ line, n }) brings a line into view.
// `linkTo(line)` gives the address of a line: with it, the line gone to (by Go to line, or a click on its number) has
// “Copy link to line N”; Shift+click on another number (or 7-12 in Go to line) takes the lines between, “Copy link to lines 7–12”.
// When the loaded file has `since` ({ at, by, lines, removed }: what colleagues changed since you last opened it), a
// line says so and those lines' numbers are marked, until it's hidden or the file changes again; with onSeeChange,
// “See what changed” hands it that `since` (to show the version seen then compared with now).
// With whoChanged (async (line) => words, or { words, earlier: [a sentence per earlier wording, or { words, text }:
// with onSave, “Put back” makes the line read `text` again], change: what
// onSeeChange takes to show that save's changes }), one line picked out has “Who changed line N?”, answered under the buttons.
// The lines picked out also have “Copy line N” / “Copy lines 7–12” (their text; with canCopy), and onTarget is told the
// line picked out ({ line, text }, or null for none or a run), so a comment can be started on it.
// Edit with a line picked out opens the editor with the caret on that line; while editing, “Line 4, column 7” says
// where the caret is.
// `load` gives { text, truncated } (the first 512 KB). Shown as text: nothing in it runs.
import { useEffect, useMemo, useRef, useState } from 'react';
import { findInLines, piecesOf, countIn, replaceAllIn } from './codefind.js';
import { languageOf, colourLines } from './codecolour.js';
import { checkText } from './textcheck.js';
import { readDraft, keepDraft, dropDraft } from './textdrafts.js';
import { lineAnchor, placeMarks } from './linemarks.js';
import { rangeFrom, linesWords } from './linelink.js';
import { sinceWords, withLine } from './linehistory.js';
import { caretPlace, lineSpan } from './caret.js';

export const TEXT_MAX = 512 * 1024;
/** Read a file's text from an address (an attachment, a chat file), the first 512 KB of it. */
export async function textFrom(url) {
  const r = await fetch(url, { credentials: 'same-origin' });
  if (!r.ok) throw new Error('The file couldn’t be read');
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.slice(0, TEXT_MAX).includes(0)) throw new Error('This file isn’t text');
  return { text: new TextDecoder().decode(buf.slice(0, TEXT_MAX)).replace(/�$/, ''), truncated: buf.length > TEXT_MAX };
}

/** One-line JSON laid out with indents; anything else as it is. */
export function readable(name, text) {
  if (!/\.json$/i.test(name) || text.includes('\n') || text.length > 200000) return text;
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

export default function CodeContents({ name, load, canCopy = true, onSave = null, startEditing = false, onDirty = null, draftId = null, marks = null, activeMark = null, onMark = null, onPlaced = null, picking = false, onPick = null, showLine = null, linkTo = null, onTarget = null, whoChanged = null, onSeeChange = null }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [laid, setLaid] = useState(true);
  const [find, setFind] = useState('');
  const [at, setAt] = useState(0);
  const [wrap, setWrap] = useState(false);
  const [goTo, setGoTo] = useState(''); // Go to line: what's typed
  const [target, setTarget] = useState(0); // the line gone to (1-based), highlighted
  const [jump, setJump] = useState(0);
  const [targetTo, setTargetTo] = useState(0); // a run of lines: its last one (0: just the one line)
  const view = useRef(null);
  const [copied, setCopied] = useState('');
  const [since, setSince] = useState(null); // what colleagues changed since you last opened the file (told once, by the first load)
  const [putting, setPutting] = useState(false); // an earlier wording being put back
  const [who, setWho] = useState(null); // “Who changed line N?”: { line, words } (words: null while asking)
  const [draft, setDraft] = useState(null); // the text being edited (onSave: those who may edit it)
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [problem, setProblem] = useState(null); // a .json that doesn't parse, found on Save
  const editBox = useRef(null);
  const editAt = useRef(0); // Edit pressed with a line picked out: the caret goes there
  const [caret, setCaret] = useState(null); // { line, column } while editing
  const [rFind, setRFind] = useState(''); // find and replace while editing
  const [rWith, setRWith] = useState('');
  const [rCase, setRCase] = useState(false);
  const [replaced, setReplaced] = useState('');
  const [reload, setReload] = useState(0);
  const started = useRef(false); // startEditing: open in the editor, the first time it's read (a file just made)
  useEffect(() => {
    let live = true;
    setD(null); setError('');
    load().then((x) => { if (!live) return; setD(x); if (x?.since) setSince({ ...x.since, text: x.text }); }).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [name, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (d && startEditing && onSave && !started.current) { started.current = true; setDraft(d.text); } }, [d, startEditing, onSave]);
  // Unsaved changes: the window holding this is told (so closing it asks first), and leaving the page warns.
  const dirty = draft !== null && d && draft !== d.text;
  useEffect(() => {
    onDirty?.(!!dirty);
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onDirty?.(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  // The draft kept in this browser as it's typed (draftId: the file's id), and one left from before, offered back.
  useEffect(() => {
    if (!draftId || !onSave || draft === null || !d) return undefined;
    const t = setTimeout(() => (draft !== d.text ? keepDraft(draftId, draft, base ?? d.version) : dropDraft(draftId)), 400);
    return () => clearTimeout(t);
  }, [draft, draftId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [leftover, setLeftover] = useState(null);
  const [base, setBase] = useState(null); // a restored draft's version: saving it over a newer file is refused
  useEffect(() => { if (d && onSave && draftId && draft === null) { const v = readDraft(draftId); setLeftover(v && v.text !== d.text ? v : null); } }, [d, draftId]); // eslint-disable-line react-hooks/exhaustive-deps
  const pretty = d ? readable(name, d.text) : '';
  const text = d ? (laid ? pretty : d.text) : '';
  const lines = useMemo(() => { const l = text.split('\n'); if (l.length > 1 && l[l.length - 1] === '') l.pop(); return l; }, [text]);
  const matches = useMemo(() => findInLines(lines, find), [lines, find]);
  const colours = useMemo(() => (lines.length <= 20000 ? colourLines(lines, languageOf(name)) : null), [lines, name]); // (very long files stay plain)
  const current = matches.length ? Math.min(at, matches.length - 1) : -1;
  // The current match scrolled into view (within the text box, not the page).
  useEffect(() => {
    const el = view.current?.querySelector('mark.current');
    if (!el || !view.current) return;
    const box = view.current.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (r.top < box.top || r.bottom > box.bottom) view.current.scrollTop += r.top - box.top - box.height / 3;
    if (r.left < box.left || r.right > box.right) view.current.scrollLeft += r.left - box.left - box.width / 3;
  }, [current, find, wrap]);
  // Go to line: that line brought into view (a third of the way down the text box).
  useEffect(() => {
    const el = target && view.current?.querySelector('.code-line.target');
    if (!el) return;
    const box = view.current.getBoundingClientRect(), r = el.getBoundingClientRect();
    view.current.scrollTop += r.top - box.top - box.height / 3;
  }, [target, jump, !!d]); // eslint-disable-line react-hooks/exhaustive-deps
  // Comments on lines: shown on the text as written (line numbers are of the file itself, not of the laid-out JSON).
  const marksKey = JSON.stringify(marks || []);
  const { placed, byLine: markedLines } = useMemo(() => placeMarks(lines, d && text === d.text ? marks : null), [lines, marksKey, d, text]); // eslint-disable-line react-hooks/exhaustive-deps
  const placedKey = JSON.stringify(placed);
  // The lines changed since you last opened the file (numbers of the file as written, while it is what was loaded then).
  const changedNow = useMemo(() => (since && d && text === d.text && d.text === since.text ? new Set(since.lines) : null), [since, d, text]);
  // The other lines of a comment on a run of lines: they carry the bar too (the marker is on the first).
  const inRun = useMemo(() => { const r = new Set(); for (const p of Object.values(placed)) for (let n = p.line + 1; n <= (p.to || 0); n++) r.add(n); return r; }, [placedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const markName = (ids, n) => { const to = Math.max(0, ...ids.map((id) => placed[id]?.to || 0)); return `${ids.length === 1 ? 'Comment' : `${ids.length} comments`} on ${to > n ? `lines ${n}–${to}` : `line ${n}`}`; };
  useEffect(() => { onPlaced?.(placed); }, [placedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (picking) setLaid(false); }, [picking]);
  useEffect(() => { if (showLine) { setLaid(false); setTarget(showLine.line); setTargetTo(showLine.to || 0); setJump((j) => j + 1); } }, [showLine?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const picked = d && draft === null && text === d.text && target > 0 && target <= lines.length ? target : 0;
  const pickedTo = picked && targetTo > target ? Math.min(targetTo, lines.length) : 0; // a run of lines picked out: its last one
  useEffect(() => { onTarget?.(picked ? lineAnchor(picked, lines[picked - 1], pickedTo) : null); }, [picked, pickedTo, lines]); // eslint-disable-line react-hooks/exhaustive-deps
  const editing = draft !== null;
  useEffect(() => {
    const box = editBox.current;
    if (!editing || !box) { setCaret(null); return; }
    if (editAt.current) {
      const [a, b] = lineSpan(box.value, editAt.current);
      const n = editAt.current; editAt.current = 0;
      box.focus(); box.setSelectionRange(a, b);
      box.scrollTop = Math.max(0, (n - 1) * (parseFloat(getComputedStyle(box).lineHeight) || 20) - box.clientHeight / 3);
    }
    setCaret(caretPlace(box.value, box.selectionStart));
  }, [editing]);
  if (error) return <p className="muted" role="alert">{error}</p>;
  if (!d) return <p className="muted">Reading the file…</p>;
  const save = async (anyway = false) => {
    const bad = anyway ? null : checkText(name, draft);
    if (bad) {
      setProblem(bad);
      const box = editBox.current;
      if (box) { box.focus(); box.setSelectionRange(bad.at, Math.min(bad.at + 1, draft.length)); }
      return;
    }
    setProblem(null);
    setSaving(true); setSaveError('');
    try { await onSave(draft, base ?? d.version); dropDraft(draftId); setBase(null); setDraft(null); setReload((r) => r + 1); } catch (e) { setSaveError(e.message); }
    setSaving(false);
  };
  // An earlier wording of the line picked out, put back: only that line changes, saved as any edit is.
  const putBack = async (line) => {
    const next = withLine(d.text, picked, line);
    if (next === null || next === d.text) return;
    setPutting(true);
    try { await onSave(next, d.version); setWho(null); setCopied(`Line ${picked.toLocaleString('en')} put back to how it read`); setReload((r) => r + 1); } catch (e) { setCopied(e.message || 'Couldn’t save'); }
    setPutting(false);
    setTimeout(() => setCopied(''), 4000);
  };
  if (draft !== null) return (
    <div className="code-contents stack-tight">
      <div className="row wrap">
        <span className="muted small grow">Editing: saving keeps what was there as an earlier version{caret && <span className="code-caret" aria-live="off"> · Line {caret.line.toLocaleString()}, column {caret.column.toLocaleString()}</span>}</span>
        <button type="button" className="btn small" disabled={saving} onClick={() => { dropDraft(draftId); setDraft(null); setBase(null); setSaveError(''); setProblem(null); }}>Cancel</button>
        <button type="button" className="btn small primary" disabled={saving || draft === d.text} onClick={() => save()}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
      <div className="row wrap code-replace" role="group" aria-label="Find and replace">
        <input type="search" className="grow" placeholder="Find" aria-label="Find" value={rFind} onChange={(e) => { setRFind(e.target.value); setReplaced(''); }} />
        <input type="text" className="grow" placeholder="Replace with" aria-label="Replace with" value={rWith} onChange={(e) => setRWith(e.target.value)} />
        <label className="row small"><input type="checkbox" checked={rCase} onChange={(e) => setRCase(e.target.checked)} /> Match case</label>
        {rFind && <span className="muted small">{countIn(draft, rFind, rCase).toLocaleString()} found</span>}
        <button type="button" className="btn small" disabled={!rFind || !countIn(draft, rFind, rCase)} onClick={() => {
          const n = countIn(draft, rFind, rCase);
          setDraft(replaceAllIn(draft, rFind, rWith, rCase)); setProblem(null);
          setReplaced(`Replaced ${n.toLocaleString()}`);
        }}>Replace all{rFind && countIn(draft, rFind, rCase) ? ` (${countIn(draft, rFind, rCase).toLocaleString()})` : ''}</button>
        {replaced && <span className="muted small" role="status">{replaced}</span>}
      </div>
      {saveError && <p className="error small" role="alert">{saveError}</p>}
      {problem && (
        <div className="row wrap notice-warn" role="alert">
          <span className="grow small">{problem.message}</span>
          <button type="button" className="btn small" onClick={() => { setProblem(null); editBox.current?.focus(); }}>Keep editing</button>
          <button type="button" className="btn small" onClick={() => save(true)}>Save anyway</button>
        </div>
      )}
      <textarea ref={editBox} className="code-edit" aria-label={`Edit ${name}`} spellCheck={false} value={draft} autoFocus
        onChange={(e) => { setDraft(e.target.value); setProblem(null); setCaret(caretPlace(e.target.value, e.target.selectionStart)); }}
        onSelect={(e) => setCaret(caretPlace(e.target.value, e.target.selectionStart))}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (draft !== d.text && !saving) save(); }
          if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); const t = e.target, a = t.selectionStart; setDraft(draft.slice(0, a) + '\t' + draft.slice(t.selectionEnd)); requestAnimationFrame(() => { t.selectionStart = t.selectionEnd = a + 1; }); }
        }} />
    </div>
  );
  const lastLine = targetTo > target ? Math.min(targetTo, lines.length) : 0;
  // A click on a line's number picks it out (again: lets go); Shift+click takes the lines from the one picked out to it.
  const pickNumber = (n, shift) => {
    if (shift && target && n !== target) { setTarget(Math.min(target, n)); setTargetTo(Math.max(lastLine || target, target, n)); return; }
    setTargetTo(0); setTarget(target === n && !lastLine ? 0 : n);
  };
  const step = (dir) => matches.length && setAt((current + dir + matches.length) % matches.length);
  const byLine = new Map();
  matches.forEach((m, k) => { if (!byLine.has(m.line)) byLine.set(m.line, { first: k, list: [] }); byLine.get(m.line).list.push(m); });
  return (
    <div className="code-contents stack-tight">
      {since && d && draft === null && d.text === since.text && (
        <div className="row wrap code-since" role="status">
          <span className="grow small">{sinceWords(since)}{since.lines.length > 0 && ': their numbers are marked'}.</span>
          {since.lines.length > 0 && <button type="button" className="btn small" onClick={() => { setLaid(false); setTarget(since.lines[0]); setTargetTo(0); setJump((j) => j + 1); }}>Go to the first</button>}
          {onSeeChange && since.version && <button type="button" className="btn small" title="The file as you last saw it compared with now, line by line" onClick={() => onSeeChange(since)}>See what changed</button>}
          <button type="button" className="btn small" onClick={() => setSince(null)}>Hide</button>
        </div>
      )}
      {leftover && (
        <div className="row wrap notice-warn" role="status">
          <span className="grow small">You have changes from {new Date(leftover.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })} that weren’t saved{leftover.version !== d.version ? ' (the file has been saved since, so copy them in rather than saving over it)' : ''}.</span>
          <button type="button" className="btn small" onClick={() => { dropDraft(draftId); setLeftover(null); }}>Throw away</button>
          <button type="button" className="btn small primary" onClick={() => { setDraft(leftover.text); setBase(leftover.version); setLeftover(null); }}>Restore and edit</button>
        </div>
      )}
      <div className="row wrap">
        <span className="muted small grow">{lines.length.toLocaleString()} line{lines.length === 1 ? '' : 's'}{d.truncated ? ' · only the start is shown: download it for the rest' : ''}</span>
        {pretty !== d.text && <button type="button" className="btn small" aria-pressed={laid} onClick={() => setLaid(!laid)}>{laid ? 'Show as written' : 'Lay out'}</button>}
        <button type="button" className="btn small" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>Wrap lines</button>
        {onSave && !d.truncated && <button type="button" className="btn small" onClick={() => { editAt.current = text === d.text && target <= lines.length ? target : 0; setDraft(d.text); }}>Edit</button>}
        {canCopy && <button type="button" className="btn small" onClick={async () => {
          try { await navigator.clipboard.writeText(text); setCopied('Copied'); } catch { setCopied('Couldn’t copy: select the text and copy it instead'); }
          setTimeout(() => setCopied(''), 2500);
        }}>Copy all</button>}
        {copied && <span className="muted small" role="status">{copied}</span>}
      </div>
      <div className="row wrap code-find" role="search">
        <input type="search" className="grow" placeholder="Find in this file" aria-label="Find in this file" value={find}
          onChange={(e) => { setFind(e.target.value); setAt(0); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} />
        {find && <span className="muted small" aria-live="polite">{matches.length ? `${current + 1} of ${matches.length.toLocaleString()}` : 'Not found'}</span>}
        {matches.length > 1 && <>
          <button type="button" className="icon-btn" aria-label="Previous match" onClick={() => step(-1)}>↑</button>
          <button type="button" className="icon-btn" aria-label="Next match" onClick={() => step(1)}>↓</button>
        </>}
        <input type="text" inputMode="numeric" className="code-goto" placeholder="Go to line" aria-label="Go to line" value={goTo}
          onChange={(e) => setGoTo(e.target.value.replace(/[^\d-]/g, '').slice(0, 15))}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !goTo) return;
            e.preventDefault();
            const r = rangeFrom(goTo);
            if (!r) return;
            const n = Math.min(r.line, lines.length), to = Math.min(r.to, lines.length);
            setTarget(n); setTargetTo(to > n ? to : 0); setJump((j) => j + 1);
            if (picking && onPick && lines.length) onPick(lineAnchor(n, lines[n - 1]));
          }} />
        {linkTo && target > 0 && target <= lines.length && <button type="button" className="btn small" title="A link that opens this file at this line (Shift+click another line’s number for the lines between): paste it in Chat or an email" onClick={async () => {
          try { await navigator.clipboard.writeText(linkTo(target, lastLine)); setCopied(`Link to ${linesWords(target, lastLine).toLowerCase()} copied`); } catch { setCopied('Couldn’t copy the link'); }
          setTimeout(() => setCopied(''), 2500);
        }}>Copy link to {linesWords(target, lastLine).toLowerCase()}</button>}
        {canCopy && target > 0 && target <= lines.length && <button type="button" className="btn small" onClick={async () => {
          try { await navigator.clipboard.writeText(lines.slice(target - 1, lastLine || target).join('\n')); setCopied(`${linesWords(target, lastLine)} copied`); } catch { setCopied('Couldn’t copy: select the text and copy it instead'); }
          setTimeout(() => setCopied(''), 2500);
        }}>Copy {linesWords(target, lastLine).toLowerCase()}</button>}
        {whoChanged && picked > 0 && !pickedTo && <button type="button" className="btn small" title="Who last changed this line, and when (from the file’s version history)" disabled={who?.line === picked && !who.words} onClick={async () => {
          const n = picked;
          setWho({ line: n, words: null });
          let words;
          let earlier = [];
          let change = null;
          try { const got = await whoChanged(n); words = typeof got === 'string' ? got : got.words; earlier = got.earlier || []; change = got.change || null; } catch (e) { words = e.message || 'Couldn’t find out'; }
          setWho((w) => (w?.line === n ? { line: n, words, earlier, change } : w));
        }}>Who changed line {picked.toLocaleString('en')}?</button>}
      </div>
      {who?.words && who.line === picked && !pickedTo && <div className="small code-who" role="status">
        <p><span>{who.words}</span>{onSeeChange && who.change && <> <button type="button" className="link-btn" title="Everything that save changed in the file, line by line" onClick={() => onSeeChange(who.change)}>See that change</button></>}</p>
        {who.earlier?.length > 0 && <><p className="muted">Earlier, it read:</p><ol className="code-who-earlier">{who.earlier.map((e, i) => <li key={i}>{e.words ?? e}{onSave && typeof e.text === 'string' && <> <button type="button" className="link-btn" disabled={putting} title="Make this line read so again (what's there now is kept as an earlier version)" onClick={() => putBack(e.text)}>Put back</button></>}</li>)}</ol></>}
      </div>}
      <pre ref={view} className={`code-view ${wrap ? 'wrap' : ''}${picking ? ' picking' : ''}`} tabIndex={0} aria-label={`Text of ${name}`}>
        {lines.map((l, i) => {
          const hits = byLine.get(i), on = markedLines.get(i + 1);
          return (
            <span key={i} className={`code-line${i + 1 === target || (i + 1 > target && i + 1 <= lastLine) ? ' target' : ''}${on || inRun.has(i + 1) ? ' commented' : ''}${changedNow?.has(i + 1) ? ' changed' : ''}`} onClick={picking && onPick ? () => { setTarget(i + 1); setTargetTo(0); onPick(lineAnchor(i + 1, l)); } : undefined}>
              {on && <button type="button" className={`code-mark${on.includes(activeMark) ? ' on' : ''}`} aria-label={markName(on, i + 1)} title={`${on.length === 1 ? 'A comment' : `${on.length} comments`} on ${on.some((id) => placed[id]?.to) ? 'these lines' : 'this line'}`}
                onClick={(e) => { e.stopPropagation(); onMark?.(on.includes(activeMark) ? on[(on.indexOf(activeMark) + 1) % on.length] : on[0]); }} />}<span className="code-num" aria-hidden="true" onClick={picking ? undefined : (e) => pickNumber(i + 1, e.shiftKey)}>{i + 1}</span>
              {hits ? piecesOf(l, hits.list, hits.first).map((p, k) => (p.hit < 0 ? p.text : <mark key={k} className={p.hit === current ? 'current' : undefined}>{p.text}</mark>))
                : colours ? colours[i].map((p, k) => (p.k ? <span key={k} className={`tok-${p.k}`}>{p.text}</span> : p.text)) : l}{'\n'}</span>
          );
        })}
      </pre>
    </div>
  );
}
