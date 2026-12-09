import test from 'node:test';
import assert from 'node:assert/strict';
import { changedByWords } from './changedby.js';

test('changedByWords: the people named, latest first, or the last to change it', () => {
  assert.equal(changedByWords({ changed_by_names: ['Kim Park'] }), 'Kim Park');
  assert.equal(changedByWords({ changed_by_names: ['Kim Park', 'Ava Lee'] }), 'Kim Park and Ava Lee');
  assert.equal(changedByWords({ changed_by_names: ['Kim Park', 'Ava Lee', 'Ben Roy'] }), 'Kim Park, Ava Lee and 1 other');
  assert.equal(changedByWords({ changed_by_names: ['A', 'B', 'C', 'D'] }), 'A, B and 2 others');
  assert.equal(changedByWords({ changed_by_names: ['Kim Park', 'Kim Park', '', null] }), 'Kim Park');
  assert.equal(changedByWords({ changed_by_names: [], updated_by_name: 'Ava Lee' }), 'Ava Lee');
  assert.equal(changedByWords({ updated_by_name: 'Ava Lee' }), 'Ava Lee');
  assert.equal(changedByWords({}), 'Someone');
  assert.equal(changedByWords(null), 'Someone');
});
