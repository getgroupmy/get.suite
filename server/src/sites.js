// Sites: a few pages of headings, text, pictures, buttons and lines, made in Workspace and published for the
// company (signed in) or anyone with the link, at /site/<name>/<page>. What's published is a copy of the draft
// at that moment: editing goes on in the draft until it's published again. These are the checks on what a
// site holds, and the addresses of it and its pages.
import crypto from 'node:crypto';

export const SITE_THEMES = { blue: '#1a73e8', green: '#188038', purple: '#7b1fa2', orange: '#e8710a', grey: '#5f6368', teal: '#00796b' };
export const BLOCK_TYPES = ['heading', 'text', 'image', 'button', 'divider', 'file', 'form'];
const MAX_PAGES = 50, MAX_BLOCKS = 200;

const line = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const text = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max);
const id = (v) => (/^[A-Za-z0-9_-]{1,40}$/.test(String(v ?? '')) ? String(v) : crypto.randomBytes(6).toString('base64url'));

/** A button's link: a web page (http/https), an email address (mailto:), or another page of the site (#page-address). */
export function cleanLink(v) {
  const s = String(v ?? '').trim();
  if (/^#[a-z0-9-]{1,60}$/.test(s)) return s;
  if (/^mailto:[^\s<>"]+@[^\s<>"]+$/i.test(s)) return s.slice(0, 300);
  try { const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`); return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u.href.slice(0, 1000) : null; } catch { return null; }
}

function cleanBlock(b) {
  if (!b || typeof b !== 'object' || !BLOCK_TYPES.includes(b.type)) return null;
  const out = { id: id(b.id), type: b.type };
  if (b.type === 'heading') { out.text = line(b.text, 200); out.level = b.level === 2 ? 2 : 1; }
  if (b.type === 'text') out.text = text(b.text, 20000);
  if (b.type === 'image') { out.file = /^[A-Za-z0-9_-]{1,64}$/.test(String(b.file ?? '')) ? String(b.file) : null; out.alt = line(b.alt, 300); }
  if (b.type === 'file') out.file = /^[A-Za-z0-9_-]{1,64}$/.test(String(b.file ?? '')) ? String(b.file) : null; // a Drive file or folder, by id (its name is looked up for whoever sees it)
  if (b.type === 'form') out.form = /^[A-Za-z0-9_-]{1,64}$/.test(String(b.form ?? '')) ? String(b.form) : null; // one of the site's people's forms, by id: filled in on the page
  if (b.type === 'button') { out.label = line(b.label, 80) || 'Open'; out.url = cleanLink(b.url); }
  return out;
}

/** A page's address from its title: "Who we are" → "who-we-are"; the first page is the site's home (''). */
export function slugOf(title, fallback = 'page') {
  const s = String(title || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return s || fallback;
}

/** The draft as it may be kept: at least one page, each with a title, an address of its own and its blocks checked. */
export function cleanSiteContent(content) {
  const pages = (Array.isArray(content?.pages) ? content.pages : []).slice(0, MAX_PAGES).map((p, i) => ({
    id: id(p?.id),
    title: line(p?.title, 100) || (i === 0 ? 'Home' : `Page ${i + 1}`),
    blocks: (Array.isArray(p?.blocks) ? p.blocks : []).slice(0, MAX_BLOCKS).map(cleanBlock).filter(Boolean),
    ...(p?.sub === true && { sub: true }),
  }));
  // A sub-page sits under the nearest page above it that isn't one: never under the home page, one level deep.
  let parent = false;
  pages.forEach((p, i) => { if (p.sub && (i === 0 || !parent)) delete p.sub; if (i > 0 && !p.sub) parent = true; });
  if (!pages.length) pages.push({ id: id(), title: 'Home', blocks: [] });
  const taken = new Set();
  pages.forEach((p, i) => {
    if (i === 0) { p.slug = ''; return; }
    let s = slugOf(p.title), n = 2;
    while (taken.has(s)) s = `${slugOf(p.title)}-${n++}`;
    taken.add(s);
    p.slug = s;
  });
  return { pages };
}

/** A page's words, for search: its title, headings, text, button and picture descriptions. */
export const pageText = (p) => [p.title, ...p.blocks.map((b) => [b.text, b.label, b.alt].filter(Boolean).join(' '))].join('\n');

/** A few words around the first place `word` is in `text`, for a search result. */
export function snippetOf(text, word, fold) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  const at = fold(flat).indexOf(fold(word));
  if (at < 0) return flat.slice(0, 120);
  const from = Math.max(0, at - 40);
  return `${from ? '…' : ''}${flat.slice(from, from + 140)}${from + 140 < flat.length ? '…' : ''}`;
}

/** The pictures a site's content shows (by Drive file id). */
export const picturesOf = (content) => new Set((content?.pages || []).flatMap((p) => p.blocks.filter((b) => b.type === 'image' && b.file).map((b) => b.file)));

/** A site's own address from its name: unique among `taken` ("Team handbook" → "team-handbook", then "team-handbook-2"). */
export function siteSlug(name, isTaken) {
  const base = slugOf(name, 'site').slice(0, 40);
  let s = base, n = 2;
  while (isTaken(s)) s = `${base}-${n++}`;
  return s;
}

/** Ready-made sites to start from: their pages and blocks, with the site's name in them (cleaned like any draft). */
export const SITE_TEMPLATES = {
  team: { label: 'Team intranet', theme: 'blue', pages: (n) => [
    { title: 'Home', blocks: [{ type: 'heading', level: 1, text: n }, { type: 'text', text: 'Welcome! This is where our team keeps what everyone needs to know.' }, { type: 'button', label: 'Meet the team', url: '#the-team' }] },
    { title: 'The team', blocks: [{ type: 'heading', level: 1, text: 'Who we are' }, { type: 'text', text: 'Write a line about each person: their name, what they look after and how to reach them.' }] },
    { title: 'How we work', blocks: [{ type: 'heading', level: 1, text: 'How we work' }, { type: 'heading', level: 2, text: 'Meetings' }, { type: 'text', text: 'When the team meets, and where.' }, { type: 'heading', level: 2, text: 'Asking for help' }, { type: 'text', text: 'Where to ask, and what to include.' }] },
    { title: 'Useful links', blocks: [{ type: 'heading', level: 1, text: 'Useful links' }, { type: 'text', text: 'Add the documents, sheets and pages people use most: + Drive file puts one here.' }] },
  ] },
  project: { label: 'Project', theme: 'teal', pages: (n) => [
    { title: 'Overview', blocks: [{ type: 'heading', level: 1, text: n }, { type: 'text', text: 'What this project is for, in a sentence or two.' }, { type: 'heading', level: 2, text: 'Goals' }, { type: 'text', text: 'What success looks like.' }, { type: 'button', label: 'See the timeline', url: '#timeline' }] },
    { title: 'Timeline', blocks: [{ type: 'heading', level: 1, text: 'Timeline' }, { type: 'text', text: 'The main steps and when they’re due.' }] },
    { title: 'People', blocks: [{ type: 'heading', level: 1, text: 'People' }, { type: 'text', text: 'Who’s working on it, and who to ask about what.' }] },
    { title: 'Documents', blocks: [{ type: 'heading', level: 1, text: 'Documents' }, { type: 'text', text: 'Plans, notes and files for the project.' }] },
  ] },
  event: { label: 'Event', theme: 'orange', pages: (n) => [
    { title: 'Home', blocks: [{ type: 'heading', level: 1, text: n }, { type: 'text', text: 'When: add the date and time.\nWhere: add the place.' }, { type: 'button', label: 'Sign up', url: '#sign-up' }] },
    { title: 'Schedule', blocks: [{ type: 'heading', level: 1, text: 'Schedule' }, { type: 'text', text: 'What happens when.' }] },
    { title: 'Getting there', blocks: [{ type: 'heading', level: 1, text: 'Getting there' }, { type: 'text', text: 'Directions, parking and anything people should bring.' }] },
    { title: 'Sign up', blocks: [{ type: 'heading', level: 1, text: 'Sign up' }, { type: 'text', text: 'Put a form here with + Form so people can say they’re coming.' }] },
  ] },
};
