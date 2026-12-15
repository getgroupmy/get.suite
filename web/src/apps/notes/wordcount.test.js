import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countWords, noteLength } from './wordcount.js';

test('words: letters and digits, with apostrophes and hyphens inside a word', () => {
  assert.equal(countWords('Buy milk, eggs & 12 rolls.'), 5);
  assert.equal(countWords("Don't over-think it"), 3);
  assert.equal(countWords('  '), 0);
  assert.equal(countWords(null), 0);
  assert.equal(countWords('Café — naïve résumé'), 3);
  assert.equal(countWords('会議 notes'), 3, 'each CJK character is a word');
});

test('a note’s length: title and body, or its checklist; reading time at least a minute', () => {
  assert.equal(noteLength({ title: 'Shopping', body: 'Milk and eggs' }), '4 words · 1 min read');
  assert.equal(noteLength({ title: 'List', items: [{ text: 'Milk' }, { text: 'Bread rolls' }] }), '4 words · 1 min read');
  assert.equal(noteLength({ title: '', body: 'one' }), '1 word · 1 min read');
  assert.equal(noteLength({ body: Array(700).fill('word').join(' ') }), '700 words · 3 min read');
  assert.equal(noteLength({ title: '', body: '' }), null);
});
