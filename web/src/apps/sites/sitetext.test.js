import test from 'node:test';
import assert from 'node:assert/strict';
import { textParts, newBlock, moved } from './sitetext.js';

test('sites: text as paragraphs, lines and links', () => {
  assert.deepEqual(textParts('Hello\nthere\n\n\nSee https://example.com/a.'), [[[{ text: 'Hello' }], [{ text: 'there' }]], [[{ text: 'See ' }, { link: 'https://example.com/a' }, { text: '.' }]]]);
  assert.deepEqual(textParts('  \n\n'), []);
  assert.deepEqual(textParts('javascript:alert(1)'), [[[{ text: 'javascript:alert(1)' }]]]);
});

test('sites: new blocks, and moving them', () => {
  assert.equal(newBlock('heading').level, 2);
  assert.equal(newBlock('nope').type, 'divider');
  assert.deepEqual(moved([1, 2, 3], 0, 1), [2, 1, 3]);
  assert.deepEqual(moved([1, 2, 3], 0, -1), [1, 2, 3]);
});
