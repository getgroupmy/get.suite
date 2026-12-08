// Comments on a line of a text file: the comment keeps the line's number and its text as it was, so when lines are
// added or taken out above it the comment follows its line; if the line itself was rewritten it stays at its old
// number and says so. A comment can be on a run of lines ({ lines: how many }): it follows the run's first line.
export const MARK_TEXT = 300;
/** The most lines one comment can be on. */
export const MARK_LINES = 500;
const key = (s) => String(s ?? '').slice(0, MARK_TEXT);

/** What a comment on line n (1-based) keeps; `to` (after n) for a run of lines n…to, of which `text` is the first. */
export const lineAnchor = (n, text, to = 0) => ({ line: n, text: key(text), ...(to > n && { lines: Math.min(to - n + 1, MARK_LINES) }) });
/** How many lines a kept comment is on (1 for the usual comment on one line). */
export const runOf = (anchor) => (Number.isInteger(anchor?.lines) && anchor.lines > 1 ? Math.min(anchor.lines, MARK_LINES) : 1);

/**
 * Where a commented line is now: { line, moved (it's at another number), lost (its text is no longer in the file) },
 * and for a run of lines `to`: its last line (never past the end of the file).
 */
export function placeMark(lines, anchor) {
  const p = placeFirst(lines, anchor), n = runOf(anchor);
  const to = Math.min(p.line + n - 1, Math.max(1, lines.length));
  return n > 1 && to > p.line ? { ...p, to } : p;
}
function placeFirst(lines, anchor) {
  const want = key(anchor.text), i = anchor.line - 1;
  const same = (k) => k >= 0 && k < lines.length && key(lines[k]) === want;
  if (same(i)) return { line: anchor.line, moved: false, lost: false };
  // Its line was rewritten or removed in a save (the server noted that and where the line was): it stays there,
  // rather than going to another line that happens to read the same.
  if (anchor.changed) return { line: Math.min(Math.max(1, anchor.line), Math.max(1, lines.length)), moved: false, lost: true };
  // The nearest line that reads the same (a blank line can't be told from any other, so it isn't followed).
  if (want.trim()) for (let d = 1; d <= Math.max(i, lines.length - i); d++) {
    if (same(i - d)) return { line: i - d + 1, moved: true, lost: false };
    if (same(i + d)) return { line: i + d + 1, moved: true, lost: false };
  }
  return { line: Math.min(Math.max(1, anchor.line), Math.max(1, lines.length)), moved: false, lost: true };
}

/** Each comment's place, by id; and for each line (1-based) the comments on it, in the order given. */
export function placeMarks(lines, marks) {
  const placed = {}, byLine = new Map();
  for (const m of marks || []) {
    const p = placeMark(lines, m);
    placed[m.id] = p;
    if (!byLine.has(p.line)) byLine.set(p.line, []);
    byLine.get(p.line).push(m.id);
  }
  return { placed, byLine };
}

/** “Line 12” (“Lines 12–20” for a run), with “ (since changed)” when the (first) line was rewritten or removed. */
export const lineLabel = (anchor, place) => {
  const n = place?.line ?? anchor.line, to = place ? place.to || 0 : n + runOf(anchor) - 1;
  return `${to > n ? `Lines ${n.toLocaleString('en')}–${to.toLocaleString('en')}` : `Line ${n.toLocaleString('en')}`}${place?.lost ? ' (since changed)' : ''}`;
};
