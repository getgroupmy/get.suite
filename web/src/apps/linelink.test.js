import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineLink, lineFrom, rangeFrom, linesWords } from './linelink.js';

test('a link to a line, and reading it back', () => {
  const l = lineLink('https://ws.example', 'abc_1-2', 12);
  assert.equal(l, 'https://ws.example/drive?preview=abc_1-2&line=12');
  assert.equal(lineFrom(new URL(l).searchParams.get('line')), 12);
});
test('anything that isn’t a line number is no line', () => {
  for (const v of [null, undefined, '', '0', '-3', '1.5', '12abc', ' 12', '99999999', 'javascript:1']) assert.equal(lineFrom(v), null, String(v));
  assert.equal(lineFrom('9999999'), 9999999);
});

test('a run of lines: the link, read back, either way round; words for it', () => {
  const l = lineLink('https://ws.example', 'abc', 7, 12);
  assert.equal(l, 'https://ws.example/drive?preview=abc&line=7-12');
  assert.deepEqual(rangeFrom('7-12'), { line: 7, to: 12 });
  assert.deepEqual(rangeFrom('12-7'), { line: 7, to: 12 });
  assert.deepEqual(rangeFrom('7-7'), { line: 7, to: 0 });
  assert.deepEqual(rangeFrom('7'), { line: 7, to: 0 });
  assert.equal(lineFrom('7-12'), 7);
  for (const v of ['7-', '-7', '7-0', '7-12-15', '7–12', '7 - 12', 'a-b']) assert.equal(rangeFrom(v), null, v);
  assert.equal(lineLink('o', 'f', 7, 7), 'o/drive?preview=f&line=7');
  assert.equal(linesWords(7), 'Line 7');
  assert.equal(linesWords(7, 12), 'Lines 7–12');
  assert.equal(linesWords(1500, 1502), 'Lines 1,500–1,502');
});
