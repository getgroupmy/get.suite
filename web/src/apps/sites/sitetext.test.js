import test from 'node:test';
import assert from 'node:assert/strict';
import { textParts, newBlock, moved, nestPages, siteMenu, parentOf } from './sitetext.js';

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

test('sub-pages: under the nearest top page above, never the home page, one level deep', () => {
  const P = (title, sub) => ({ title, slug: title.toLowerCase(), ...(sub && { sub: true }) });
  const pages = [P('Home', true), P('Guide'), P('Safety', true), P('Tools', true), P('Contact')];
  assert.deepEqual(nestPages(pages).map((p) => !!p.sub), [false, false, true, true, false]);
  assert.deepEqual(siteMenu(pages).map((m) => [m.page.title, m.children.map((c) => c.title)]), [['Home', []], ['Guide', ['Safety', 'Tools']], ['Contact', []]]);
  assert.deepEqual(nestPages([P('Home'), P('First', true), P('Second', true)]).map((p) => !!p.sub), [false, false, true], 'nothing to sit under but the home page');
  assert.equal(parentOf(pages, pages[3]).title, 'Guide');
  assert.equal(parentOf(pages, pages[4]), null);
});
