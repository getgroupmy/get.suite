// Who last changed a line: followed back through the versions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastChange, lineChanges } from '../src/linehistory.js';

const v1 = 'a = 1\nb = 2\nprint(a + b)\n';
const v2 = '# sums\na = 1\nb = 2\nprint(a + b)\n';           // a line added at the top
const v3 = '# sums\na = 1\nb = 3\nprint(a + b)\n';           // b rewritten
const v4 = '# sums\n\na = 1\nb = 3\nprint(a + b)\nprint(a)\n'; // a blank line and a last line added
test('a line is traced to the save that wrote it as it reads now', () => {
  const texts = [v4, v3, v2, v1];
  assert.deepEqual(lastChange(texts, 6), { index: 0, line: 6, earliest: false, was: null }, 'added in the latest save');
  assert.deepEqual(lastChange(texts, 4), { index: 1, line: 3, earliest: false, was: 'b = 2', wasLine: 3 }, 'b = 3: rewritten in v3, where it was line 3');
  assert.deepEqual(lastChange(texts, 1), { index: 2, line: 1, earliest: false, was: null }, '# sums: added in v2');
  assert.deepEqual(lastChange(texts, 3), { index: 3, line: 1, earliest: true }, 'a = 1: there since the earliest version');
  assert.deepEqual(lastChange(texts, 5), { index: 3, line: 3, earliest: true });
});
test('only the text now: every line is from the earliest version there is', () => {
  assert.deepEqual(lastChange([v1], 2), { index: 0, line: 2, earliest: true });
});
test('no such line, or nothing to go by', () => {
  assert.equal(lastChange([v4, v3], 7), null);
  assert.equal(lastChange([v4, v3], 0), null);
  assert.equal(lastChange([v1], 9), null);
  assert.equal(lastChange([], 1), null);
  assert.equal(lastChange([v1], 1.5), null);
});
test('a line taken out and written again later is from the later save', () => {
  assert.deepEqual(lastChange(['x\ny\n', 'x\n', 'x\ny\n'], 2), { index: 0, line: 2, earliest: false, was: null });
});
test('several lines rewritten at once: each is paired with the one at its place', () => {
  const texts = ['a\nB\nC\nD\ne\n', 'a\nb\nc\ne\n'];
  assert.equal(lastChange(texts, 2).was, 'b');
  assert.equal(lastChange(texts, 3).was, 'c');
  assert.equal(lastChange(texts, 4).was, null, 'one more written than taken out');
});
test('every change of a line, latest first, back to where it was added or the earliest text', () => {
  const texts = ['# top\nx\nt = 30\n', 'x\nt = 20\n', 'x\nt = 20\n', 'x\nt = 10\n', 'x\n'];
  assert.deepEqual(lineChanges(texts, 3).map((c) => [c.index, c.line, c.was, c.earliest]), [[0, 3, 't = 20', false], [2, 2, 't = 10', false], [3, 2, null, false]]);
  assert.deepEqual(lineChanges(texts, 2).map((c) => [c.index, c.line, c.earliest]), [[4, 1, true]]);
  assert.deepEqual(lineChanges(texts, 3, 2).length, 2, 'no more than asked for');
  assert.deepEqual(lineChanges(texts, 9), []);
  // Back to the earliest text: the last entry says so.
  assert.deepEqual(lineChanges(['b = 3\n', 'b = 2\n'], 1).map((c) => [c.index, c.was, c.earliest]), [[0, 'b = 2', false], [1, undefined, true]]);
});
