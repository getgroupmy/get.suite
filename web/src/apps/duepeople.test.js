import test from 'node:test';
import assert from 'node:assert/strict';
import { duePeopleWords, dueFilesWords, dueSoonWords } from './duepeople.js';

test('dueSoonWords: who is reminded within the hour', () => {
  assert.equal(dueSoonWords(['Lee Later'], 1), 'Lee Later is reminded within the hour');
  assert.equal(dueSoonWords(['A', 'B'], 2), 'A and B are reminded within the hour');
  assert.equal(dueSoonWords(['A', 'B'], 5), 'A, B and 3 more are reminded within the hour');
  assert.equal(dueSoonWords(undefined, 1), '1 person is reminded within the hour');
  assert.equal(dueSoonWords([], 3), '3 people are reminded within the hour');
});

test('dueFilesWords: the file names in quotes, then how many more; a count alone when no names came', () => {
  assert.equal(dueFilesWords(['Older plan'], 1), '“Older plan”');
  assert.equal(dueFilesWords(['A', 'B'], 2), '“A” and “B”');
  assert.equal(dueFilesWords(['A', 'B', 'C'], 3), '“A”, “B” and “C”');
  assert.equal(dueFilesWords(['A', 'B', 'C'], 4), '“A”, “B”, “C” and 1 more file');
  assert.equal(dueFilesWords(['A', 'B', 'C'], 9), '“A”, “B”, “C” and 6 more files');
  assert.equal(dueFilesWords(undefined, 1), '1 file');
  assert.equal(dueFilesWords([], 4), '4 files');
});

test('duePeopleWords: the names given, then how many more; a count alone when no names came', () => {
  assert.equal(duePeopleWords(['Lee Later'], 1), 'Lee Later has');
  assert.equal(duePeopleWords(['Lee Later', 'Nia Next'], 2), 'Lee Later and Nia Next have');
  assert.equal(duePeopleWords(['A', 'B', 'C'], 3), 'A, B and C have');
  assert.equal(duePeopleWords(['A', 'B', 'C', 'D', 'E'], 8), 'A, B, C, D, E and 3 more have');
  assert.equal(duePeopleWords(['Lee Later'], 2), 'Lee Later and 1 more have');
  assert.equal(duePeopleWords([], 1), '1 person has');
  assert.equal(duePeopleWords(undefined, 4), '4 people have');
  assert.equal(duePeopleWords(['Lee Later', 'Lee Later', '', null], 1), 'Lee Later has', 'no doubles or blanks');
  assert.equal(duePeopleWords(['A', 'B'], 1), 'A and B have', 'never fewer than the names given');
});
