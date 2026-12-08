// A link to a line, or a run of lines, of a text file in Drive: /drive?preview=<file>&line=<n> (or &line=<n>-<m>) opens
// the file's preview with those lines in view.
/** The address of line n of a file, or of lines n to `to`. */
export const lineLink = (origin, fileId, n, to = 0) => `${origin}/drive?preview=${encodeURIComponent(fileId)}&line=${n}${to > n ? `-${to}` : ''}`;
/** The lines a link asks for (?line=12 or ?line=12-20): { line, to } (to: 0 for one line), or null for anything else. */
export function rangeFrom(param) {
  const m = /^([1-9][0-9]{0,6})(?:-([1-9][0-9]{0,6}))?$/.exec(String(param ?? ''));
  if (!m) return null;
  const a = Number(m[1]), b = m[2] ? Number(m[2]) : 0;
  return b && b !== a ? { line: Math.min(a, b), to: Math.max(a, b) } : { line: a, to: 0 };
}
/** The (first) line a link asks for, or null. */
export const lineFrom = (param) => rangeFrom(param)?.line ?? null;
/** “Line 12” or “Lines 12–20”. */
export const linesWords = (n, to = 0) => (to > n ? `Lines ${n.toLocaleString('en')}–${to.toLocaleString('en')}` : `Line ${n.toLocaleString('en')}`);
