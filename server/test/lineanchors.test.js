// Comments on lines keep to their line when the text is saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { movedAnchors } from '../src/lineanchors.js';

const before = 'a = 1\nb = 2\n}\nprint(a)\n}\n';
test('lines added above: the comment goes down with its line', () => {
  assert.deepEqual(movedAnchors([{ id: 'c', line: 2, text: 'b = 2' }], before, `# sums\n\n${before}`), [{ id: 'c', line: 4, text: 'b = 2' }]);
});
test('lines removed above: it goes up; nothing to do when its number stays', () => {
  assert.deepEqual(movedAnchors([{ id: 'c', line: 4, text: 'print(a)' }], before, 'a = 1\nprint(a)\n}\n'), [{ id: 'c', line: 2, text: 'print(a)' }]);
  assert.deepEqual(movedAnchors([{ id: 'c', line: 1, text: 'a = 1' }], before, `${before}# end\n`), []);
});
test('among lines that read the same, it stays on its own one', () => {
  // The comment is on the second "}" (line 5). A "}" block is added in between: the nearest "}" would be the wrong one.
  const after = 'a = 1\nb = 2\n}\nif x:\n}\nprint(a)\n}\n';
  assert.deepEqual(movedAnchors([{ id: 'c', line: 5, text: '}' }], before, after), [{ id: 'c', line: 7, text: '}' }]);
  assert.deepEqual(movedAnchors([{ id: 'c', line: 3, text: '}' }], before, after), []);
});
test('its line rewritten or removed: it goes to where the line was, keeping how it read', () => {
  assert.deepEqual(movedAnchors([{ id: 'c', line: 2, text: 'b = 2' }], before, '# sums\na = 1\nb = 3\n}\nprint(a)\n}\n'), [{ id: 'c', line: 3, text: 'b = 2', changed: true }]);
  assert.deepEqual(movedAnchors([{ id: 'c', line: 5, text: '}' }], before, 'a = 1\n'), [{ id: 'c', line: 1, text: '}', changed: true }], 'never past the end of the file');
  assert.deepEqual(movedAnchors([{ id: 'c', line: 2, text: 'b = 2' }], before, ''), [], 'emptied: left to be found when the text is back');
  assert.deepEqual(movedAnchors([{ id: 'c', line: 2, text: 'b = 2' }], before, '\n'), [{ id: 'c', line: 1, text: 'b = 2', changed: true }]);
  // Rewritten in place: only the note that it changed is new.
  assert.deepEqual(movedAnchors([{ id: 'c', line: 2, text: 'b = 2' }], before, before.replace('b = 2', 'b = 3')), [{ id: 'c', line: 2, text: 'b = 2', changed: true }]);
});
test('once its line was rewritten it follows the place, not a line that reads the same; set right when the line reads so again', () => {
  // On the first "}" (line 3), which was rewritten to "end": the other "}" is not taken for it.
  const was = 'a = 1\nb = 2\nend\nprint(a)\n}\n', c = { id: 'c', line: 3, text: '}', changed: true };
  assert.deepEqual(movedAnchors([c], was, `# top\n${was}`), [{ ...c, line: 4 }]);
  assert.deepEqual(movedAnchors([c], was, `${was}# end\n`), []);
  assert.deepEqual(movedAnchors([c], was, 'b = 2\nend\n'), [{ ...c, line: 2 }]);
  assert.deepEqual(movedAnchors([c], before, `x\n${before}`), [{ id: 'c', line: 4, text: '}' }], 'the line reads “}” again: followed as any other');
});
test('a comment whose number was stale is brought up to date; one whose line was already gone is left alone', () => {
  // Kept as line 1, but "b = 2" is on line 2 of the old text (the file was replaced some other way meanwhile).
  assert.deepEqual(movedAnchors([{ id: 'c', line: 1, text: 'b = 2' }], before, `# top\n${before}`), [{ id: 'c', line: 3, text: 'b = 2' }]);
  assert.deepEqual(movedAnchors([{ id: 'c', line: 2, text: 'no such line' }], before, `# top\n${before}`), []);
});
test('a run of lines: followed by its first line; lines added or removed inside it make it longer or shorter', () => {
  const was = 'a\nb\nc\nd\ne\n', c = { id: 'c', line: 2, text: 'b', lines: 3 }; // b, c, d
  assert.deepEqual(movedAnchors([c], was, `top\n${was}`), [{ ...c, line: 3 }]);
  assert.deepEqual(movedAnchors([c], was, 'a\nb\nc\nnew\nd\ne\n'), [{ ...c, lines: 4 }]);
  assert.deepEqual(movedAnchors([c], was, 'a\nb\nd\ne\n'), [{ ...c, lines: 2 }]);
  assert.deepEqual(movedAnchors([c], was, 'a\nb\nc\ne\n'), [{ ...c, lines: 2 }], 'its last line removed');
  assert.deepEqual(movedAnchors([c], was, 'a\nb\n'), [{ id: 'c', line: 2, text: 'b' }], 'only its first line is left');
  assert.deepEqual(movedAnchors([c], was, 'a\nb\nc\nd\nnew\ne\n'), [], 'a line added just after it is not part of it');
  assert.deepEqual(movedAnchors([c], was, 'a\nB\nc\nd\ne\n'), [{ ...c, changed: true }]);
});
test('several comments, Windows line ends, nothing to move', () => {
  const got = movedAnchors([{ id: 'p', line: 1, text: 'a = 1' }, { id: 'q', line: 4, text: 'print(a)' }], before, `x\n${before}`);
  assert.deepEqual(got, [{ id: 'p', line: 2, text: 'a = 1' }, { id: 'q', line: 5, text: 'print(a)' }]);
  assert.deepEqual(movedAnchors([{ id: 'c', line: 2, text: 'b = 2\r' }], 'a = 1\r\nb = 2\r\n', 'top\r\na = 1\r\nb = 2\r\n'), [{ id: 'c', line: 3, text: 'b = 2\r' }], 'kept as the viewer reads the line');
  assert.deepEqual(movedAnchors([], before, 'x'), []);
  assert.deepEqual(movedAnchors([{ id: 'c', line: 2, text: 'b = 2' }], before, before), []);
});
