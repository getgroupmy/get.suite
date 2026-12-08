// Where the caret is in a text being edited, as “Line 4, column 7”, and where a line starts, to put the caret there.
/** { line, column } (both from 1) of a place in the text (its offset in characters). */
export function caretPlace(text, offset) {
  const at = Math.max(0, Math.min(offset, text.length));
  let line = 1, start = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < at; i = text.indexOf('\n', i + 1)) { line++; start = i + 1; }
  return { line, column: at - start + 1 };
}
/** [start, end) of line n (from 1) in the text, without its line break; the last line when n is past the end. */
export function lineSpan(text, n) {
  let start = 0;
  for (let k = 1; k < n; k++) {
    const i = text.indexOf('\n', start);
    if (i === -1) break;
    start = i + 1;
  }
  const end = text.indexOf('\n', start);
  return [start, end === -1 ? text.length : end];
}
