import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caretPlace, lineSpan } from './caret.js';

const t = 'a = 1\nb = 22\n\nprint(a)';
test('the caret’s line and column', () => {
  assert.deepEqual(caretPlace(t, 0), { line: 1, column: 1 });
  assert.deepEqual(caretPlace(t, 5), { line: 1, column: 6 }, 'at the end of line 1, before its break');
  assert.deepEqual(caretPlace(t, 6), { line: 2, column: 1 });
  assert.deepEqual(caretPlace(t, 13), { line: 3, column: 1 }, 'on the blank line');
  assert.deepEqual(caretPlace(t, t.length), { line: 4, column: 9 });
  assert.deepEqual(caretPlace(t, 999), { line: 4, column: 9 });
  assert.deepEqual(caretPlace(t, -3), { line: 1, column: 1 });
  assert.deepEqual(caretPlace('', 0), { line: 1, column: 1 });
});
test('where a line starts and ends', () => {
  assert.deepEqual(lineSpan(t, 1), [0, 5]);
  assert.deepEqual(lineSpan(t, 2), [6, 12]);
  assert.deepEqual(lineSpan(t, 3), [13, 13]);
  assert.deepEqual(lineSpan(t, 4), [14, 22]);
  assert.deepEqual(lineSpan(t, 99), [14, 22], 'past the end: the last line');
  assert.deepEqual(lineSpan('', 1), [0, 0]);
  for (let n = 1; n <= 4; n++) assert.equal(caretPlace(t, lineSpan(t, n)[0]).line, n);
});
