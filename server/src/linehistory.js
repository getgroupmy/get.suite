// Who last changed a line of a text file: the line is followed back through the file's earlier versions (newest
// first), by the lines each save left as they were, until the save that wrote it as it reads now.
import { diffLines } from './textdiff.js';

/**
 * texts: the file's text now, then each earlier version's, newest first. line: 1-based, in the text now.
 * Gives { index, line }: texts[index] is the first (oldest) text in which the line reads as it does now, at that
 * line number there; `earliest` when that is the oldest text given (the line may be older than what was kept);
 * otherwise `was`: how the line it replaced read (null: it was added), and `wasLine`: that line's number in texts[index + 1].
 * null when there's no such line, or a save in between is too different to follow line by line.
 */
export function lastChange(texts, line) {
  let n = line;
  if (!texts.length || !Number.isInteger(n) || n < 1) return null;
  for (let i = 0; i + 1 < texts.length; i++) {
    const d = diffLines(texts[i + 1], texts[i]);
    if (d.rough) return null;
    const here = d.lines.find((l) => l.b === n);
    if (!here) return null;
    if (here.op !== '=') {
      // What it replaced: in the same piece of the change, the line taken out at the same place (the 2nd written for
      // the 2nd taken out…); none when the line was added.
      const at = d.lines.indexOf(here);
      let first = at, end = at;
      while (first > 0 && d.lines[first - 1].op !== '=') first--;
      while (end + 1 < d.lines.length && d.lines[end + 1].op !== '=') end++;
      const piece = d.lines.slice(first, end + 1), nth = piece.filter((l) => l.op === '+').indexOf(here);
      const was = piece.filter((l) => l.op === '-')[nth];
      return { index: i, line: n, earliest: false, was: was ? was.text : null, ...(was && { wasLine: was.a }) };
    }
    n = here.a;
  }
  const last = diffLines('', texts[texts.length - 1]).lines.some((l) => l.b === n);
  return last ? { index: texts.length - 1, line: n, earliest: true } : null;
}

/**
 * The line's changes, latest first: lastChange for the line, then for the line it replaced, and so on back to where
 * it was added or the earliest text (at most `max`). Each is as lastChange gives it, with `index` counted in `texts`.
 */
export function lineChanges(texts, line, max = 10) {
  const out = [];
  let from = 0, n = line;
  while (out.length < max) {
    const c = lastChange(texts.slice(from), n);
    if (!c) break;
    out.push({ ...c, index: c.index + from });
    if (c.earliest || c.was === null) break;
    from += c.index + 1; n = c.wasLine;
  }
  return out;
}
