import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whoChangedWords, earlierWords, sinceWords, withLine } from './linehistory.js';

const when = () => '8 Dec, 18:35';
test('who changed a line, in words', () => {
  assert.equal(whoChangedWords({ line: 4, by: 'Ben Member', at: 1, version: 'v1', line_then: 3 }, when), 'Line 4 was last changed by Ben Member, 8 Dec, 18:35. It was line 3 then.');
  assert.equal(whoChangedWords({ line: 4, by: 'Ben Member', at: 1, version: 'v1', line_then: 4 }, when), 'Line 4 was last changed by Ben Member, 8 Dec, 18:35.');
  assert.equal(whoChangedWords({ line: 1200, by: 'Ann Owner', at: 1, version: null, line_then: 1200 }, when), 'Line 1,200 was last changed by Ann Owner, 8 Dec, 18:35 (the latest save).');
  assert.equal(whoChangedWords({ line: 2, by: 'Ann Owner', at: 1, version: null, earliest: true, original: true }, when), 'Line 2 is as it was when the file was added by Ann Owner, 8 Dec, 18:35.');
  assert.equal(whoChangedWords({ line: 2, by: null, at: 1, version: 'v0', earliest: true, original: false }, when), 'Line 2 hasn’t changed since the earliest version kept (8 Dec, 18:35, saved by someone no longer here).');
  assert.match(whoChangedWords({ line: 2, by: 'A', at: 0, version: 'v' }), /^Line 2 was last changed by A, .+\.$/);
  assert.equal(whoChangedWords({ line: 4, by: 'Ben Member', at: 1, version: 'v1', line_then: 3, was: '  b = 2' }, when), 'Line 4 was last changed by Ben Member, 8 Dec, 18:35. It was line 3 then. Before, it read “b = 2”.');
  assert.equal(whoChangedWords({ line: 6, by: 'Ann Owner', at: 1, version: null, line_then: 6, was: null }, when), 'Line 6 was added by Ann Owner, 8 Dec, 18:35 (the latest save).');
  assert.equal(whoChangedWords({ line: 6, by: 'Ann Owner', at: 1, version: 'v', line_then: 6, was: ' ' }, when), 'Line 6 was last changed by Ann Owner, 8 Dec, 18:35. Before, it was a blank line.');
});
test('the earlier wordings of a line, a sentence each', () => {
  assert.deepEqual(earlierWords({ earlier: [
    { text: 'b = 3', by: 'Ben Member', at: 1, was: 'b = 2' },
    { text: ' ', by: 'Kim Park', at: 1, was: null },
    { text: 'b = 2', by: 'Ann Owner', at: 1, earliest: true, original: true },
    { text: 'b = 1', by: null, at: 1, earliest: true, original: false },
  ] }, when), ['“b = 3”: written by Ben Member, 8 Dec, 18:35', 'A blank line: added by Kim Park, 8 Dec, 18:35', '“b = 2”: as the file was added by Ann Owner, 8 Dec, 18:35', '“b = 1”: in the earliest version kept (8 Dec, 18:35, saved by someone no longer here)']);
  assert.deepEqual(earlierWords({}), []);
});
test('what changed since you last opened the file, in words', () => {
  assert.equal(sinceWords({ at: 1, by: ['Kim Park'], lines: [1, 3, 5], removed: 2 }, when), 'Kim Park changed 3 lines and took out 2 lines since you last opened this file (8 Dec, 18:35)');
  assert.equal(sinceWords({ at: 1, by: ['Kim Park', 'Ben Member'], lines: [2], removed: 0 }, when), 'Kim Park and Ben Member changed 1 line since you last opened this file (8 Dec, 18:35)');
  assert.equal(sinceWords({ at: 1, by: ['A', 'B', 'C'], lines: [], removed: 1 }, when), 'A and 2 others took out 1 line since you last opened this file (8 Dec, 18:35)');
  assert.equal(sinceWords({ at: 1, by: [], lines: [4], removed: 0 }, when), 'Someone changed 1 line since you last opened this file (8 Dec, 18:35)');
});
test('one line of the text put back to how it read', () => {
  assert.equal(withLine('a = 1\nb = 3\nc\n', 2, 'b = 2'), 'a = 1\nb = 2\nc\n');
  assert.equal(withLine('a = 1\nb = 3', 2, 'b = 2'), 'a = 1\nb = 2', 'no line end at the end: none added');
  assert.equal(withLine('a = 1\r\nb = 3\r\n', 2, 'b = 2'), 'a = 1\r\nb = 2\r\n');
  assert.equal(withLine('a = 1\r\nb = 3\r\n', 2, 'b = 2\r'), 'a = 1\r\nb = 2\r\n');
  assert.equal(withLine('a\n', 2, 'x'), null, 'past the last line');
  assert.equal(withLine('a\n', 0, 'x'), null);
  assert.equal(withLine('', 1, 'x'), 'x');
});
