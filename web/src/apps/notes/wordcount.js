// A note's length, for the bottom of its window: "120 words · 1 min read" (a checklist counts its items' words).

/** Words in some text: runs of letters or digits (a CJK character counts as one). */
export function countWords(text) {
  const s = String(text || '');
  const cjk = (s.match(/[぀-ヿ㐀-鿿가-힯]/g) || []).length;
  const rest = s.replace(/[぀-ヿ㐀-鿿가-힯]/g, ' ').match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || [];
  return cjk + rest.length;
}

/** "120 words · 1 min read", or null for an empty note. About 230 words a minute, at least a minute. */
export function noteLength({ title, body, items } = {}) {
  const n = countWords(title) + (Array.isArray(items) ? items.reduce((k, it) => k + countWords(it.text), 0) : countWords(body));
  if (!n) return null;
  return `${n} ${n === 1 ? 'word' : 'words'} · ${Math.max(1, Math.round(n / 230))} min read`;
}
