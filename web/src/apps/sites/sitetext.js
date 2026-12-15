// Sites: a text block's words as paragraphs (a blank line between them), lines and links (web addresses written
// in it), for SiteView to draw. Kept apart so it can be tested on its own.
export const SITE_COLOURS = { blue: '#1a73e8', green: '#188038', purple: '#7b1fa2', orange: '#e8710a', grey: '#5f6368', teal: '#00796b' };
export const SITE_COLOUR_NAMES = { blue: 'Blue', green: 'Green', purple: 'Purple', orange: 'Orange', grey: 'Grey', teal: 'Teal' };

const URL_RE = /\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g;

/** "Hello\n\nSee https://x.com." → [[ [{ text: 'Hello' }] ], [ [{ text: 'See ' }, { link: 'https://x.com' }, { text: '.' }] ]]: paragraphs, of lines, of pieces. */
export function textParts(text) {
  return String(text || '').split(/\n\s*\n/).map((para) => para.trim()).filter(Boolean).map((para) => para.split('\n').map((ln) => {
    const out = [];
    let last = 0;
    for (const m of ln.matchAll(URL_RE)) {
      if (m.index > last) out.push({ text: ln.slice(last, m.index) });
      out.push({ link: m[0] });
      last = m.index + m[0].length;
    }
    if (last < ln.length) out.push({ text: ln.slice(last) });
    return out;
  }));
}

/** A new block of a kind, as the editor adds it. */
export function newBlock(type) {
  const id = Math.random().toString(36).slice(2, 10);
  if (type === 'heading') return { id, type, text: '', level: 2 };
  if (type === 'text') return { id, type, text: '' };
  if (type === 'image') return { id, type, file: null, alt: '' };
  if (type === 'button') return { id, type, label: '', url: '' };
  if (type === 'file') return { id, type, file: null };
  if (type === 'form') return { id, type, form: null };
  return { id, type: 'divider' };
}

/** Move item i of a list by d (−1 up, +1 down), or leave it where it is at either end. */
export function moved(list, i, d) {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** Pages with `sub` kept only where it can be: a sub-page sits under the nearest page above it that isn't one,
 *  never under the home page (the first), one level deep. The server keeps the same rule. */
export function nestPages(pages) {
  let parent = false;
  return pages.map((p, i) => {
    const sub = i > 0 && !!p.sub && parent;
    if (i > 0 && !sub) parent = true;
    return p.sub === sub || (!p.sub && !sub) ? p : { ...p, sub };
  });
}

/** The site's menu: its top pages, each with the sub-pages under it. */
export function siteMenu(pages) {
  const out = [];
  for (const p of nestPages(pages)) {
    if (p.sub && out.length > 1) out[out.length - 1].children.push(p);
    else out.push({ page: p, children: [] });
  }
  return out;
}

/** The page a sub-page sits under (null for a top page). */
export const parentOf = (pages, page) => siteMenu(pages).find((m) => m.children.includes(page) || m.children.some((c) => c.slug === page?.slug && c.title === page?.title))?.page || null;
