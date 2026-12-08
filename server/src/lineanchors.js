// Comments on lines of a text file, kept in step when the file's text is saved: each comment's line number is moved
// to where its line is in the new text (worked out from the change, line by line), so a comment stays on its own line
// even among lines that read the same; when its line was rewritten or removed it goes to where the line was, keeping
// how it read (the viewer then says “since changed”).
import { diffLines } from './textdiff.js';
import { placeMark } from './linemarks.js';

const linesOf = (text) => { const l = String(text ?? '').split('\n'); if (l.length > 1 && l[l.length - 1] === '') l.pop(); return l; };

/**
 * anchors: [{ id, line, text }] as kept; before/after: the file's text. Gives [{ id, line, text }] for those whose
 * place changes; one whose line was rewritten or removed gets changed: true, and from then on follows the place where
 * its line was (see placeMark) instead of looking for a line that reads the same. A comment whose line wasn't in the
 * old text (and isn't noted as changed) is left as it is.
 */
export function movedAnchors(anchors, before, after) {
  // Emptied (apps saving over WebDAV often write an empty file first, then the content): the comments wait for the text to be back.
  if (!anchors.length || !String(after ?? '')) return [];
  const d = diffLines(before, after);
  if (d.rough) return []; // too different to follow line by line
  const same = new Map(), gone = new Map(); // old line -> new line; a removed old line -> where it was in the new text
  let next = 1; // the new line number the next added or kept line gets
  for (const l of d.lines) {
    if (l.op === '=') { same.set(l.a, l.b); next = l.b + 1; } else if (l.op === '+') next = l.b + 1; else gone.set(l.a, next);
  }
  const old = linesOf(before), total = Math.max(1, linesOf(String(after ?? '').replace(/\r\n?/g, '\n')).length);
  const out = [];
  for (const a of anchors) {
    const p = placeMark(old, a); // where it was shown before this save
    if (p.lost && !a.changed) continue; // its line wasn't in the text before this save either: left to be found by how it read
    const kept = same.get(p.line);
    const to = kept ?? Math.min(gone.get(p.line) ?? p.line, total);
    const changed = p.lost || kept === undefined; // its line no longer reads as it did when the comment was made
    if (to !== a.line || changed !== !!a.changed) out.push({ id: a.id, line: to, text: a.text, ...(changed ? { changed: true } : {}) });
  }
  return out;
}
