// Who last changed a line of a text file: the line is followed back through the file's earlier versions (newest
// first), by the lines each save left as they were, until the save that wrote it as it reads now.
import { diffLines } from './textdiff.js';

/**
 * texts: the file's text now, then each earlier version's, newest first. line: 1-based, in the text now.
 * Gives { index, line }: texts[index] is the first (oldest) text in which the line reads as it does now, at that
 * line number there; `earliest` when that is the oldest text given (the line may be older than what was kept).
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
    if (here.op !== '=') return { index: i, line: n, earliest: false };
    n = here.a;
  }
  const last = diffLines('', texts[texts.length - 1]).lines.some((l) => l.b === n);
  return last ? { index: texts.length - 1, line: n, earliest: true } : null;
}
