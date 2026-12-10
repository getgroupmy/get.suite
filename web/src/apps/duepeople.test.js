import test from 'node:test';
import assert from 'node:assert/strict';
import { duePeopleWords } from './duepeople.js';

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
