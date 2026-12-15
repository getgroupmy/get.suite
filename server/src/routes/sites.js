// Sites (/api/sites): make a small website of a few pages, edit it with the people you add, and publish it for
// the company (signed in) or anyone with the link; /api/public/sites shows what's published. See ../sites.js.
import { Router } from 'express';
import path from 'node:path';
import { q, tx, FILES_DIR, fold } from '../db.js';
import { uid, now, str, bad, notFound, forbidden, HttpError } from '../util.js';
import { userFromToken, tokenFromReq } from '../auth.js';
import { audit } from '../audit.js';
import { roleFor } from '../access.js';
import { SITE_THEMES, SITE_TEMPLATES, cleanSiteContent, picturesOf, siteSlug, pageText, snippetOf } from '../sites.js';

q(`CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,         -- /site/<slug>
  theme TEXT NOT NULL DEFAULT 'blue',
  draft TEXT NOT NULL,               -- { pages: [{ id, title, slug, blocks }] }
  published TEXT,                    -- the copy people see, or null when not published
  audience TEXT NOT NULL DEFAULT 'org', -- org: people at the company, signed in | public: anyone with the link
  published_at INTEGER,
  published_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`).run();
q(`CREATE TABLE IF NOT EXISTS site_editors (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (site_id, user_id)
)`).run();

// Each publish, kept: what went up, when, by whom and for whom (the last 50 a site), to see and bring back.
q(`CREATE TABLE IF NOT EXISTS site_versions (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  audience TEXT NOT NULL,
  at INTEGER NOT NULL,
  by_id TEXT,
  by_name TEXT
)`).run();
q('CREATE INDEX IF NOT EXISTS site_versions_site ON site_versions(site_id, at)').run();
const KEEP_VERSIONS = 50;
// The company's home site (its intranet), as an admin picked it: linked from everyone's Home while it's published.
if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === 'home_site_id')) q('ALTER TABLE orgs ADD COLUMN home_site_id TEXT').run();
// Visits: how many times each published page was opened, a count a day (no one's name: only numbers), kept 90 days.
// The site's own people opening it aren't counted.
q(`CREATE TABLE IF NOT EXISTS site_views (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  page TEXT NOT NULL,
  day TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, page, day)
)`).run();
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
function countView(s, page) {
  q('INSERT INTO site_views (site_id, page, day, views) VALUES (?, ?, ?, 1) ON CONFLICT (site_id, page, day) DO UPDATE SET views = views + 1').run(s.id, page, dayKey(Date.now()));
  if (Math.random() < 0.02) q('DELETE FROM site_views WHERE day < ?').run(dayKey(Date.now() - 90 * 864e5));
}

// A banner across the top of the site (live at once, without publishing), shown until its end, if it has one.
for (const [c, type] of [['banner_text', 'TEXT'], ['banner_until', 'INTEGER']]) if (!q('PRAGMA table_info(sites)').all().some((x) => x.name === c)) q(`ALTER TABLE sites ADD COLUMN ${c} ${type}`).run();
const bannerOf = (s, at = Date.now()) => (s.banner_text && (!s.banner_until || at < s.banner_until) ? { text: s.banner_text, until: s.banner_until || null } : null);
const homeSiteOf = (orgId) => q('SELECT home_site_id FROM orgs WHERE id = ?').get(orgId)?.home_site_id || null;
const isAdmin = (user) => !!(user.is_admin || user.is_super);

const PICTURE_TYPES = /^image\/(png|jpeg|gif|webp)$/;
const teamOf = (site) => [site.owner_id, ...q('SELECT user_id FROM site_editors WHERE site_id = ?').all(site.id).map((r) => r.user_id)];

function editable(id, user) {
  const s = q('SELECT * FROM sites WHERE id = ?').get(String(id));
  if (!s || s.org_id !== user.org_id || !teamOf(s).includes(user.id)) throw notFound('Site not found');
  return s;
}

function full(s, user) {
  const draft = withFiles(JSON.parse(s.draft), user, teamOf(s));
  const editors = q('SELECT u.id, u.name, u.username FROM site_editors e JOIN users u ON u.id = e.user_id WHERE e.site_id = ? ORDER BY u.name').all(s.id);
  return {
    id: s.id, name: s.name, slug: s.slug, theme: s.theme, draft, audience: s.audience,
    published: !!s.published, published_at: s.published_at, url: `/site/${s.slug}`,
    published_by: s.published_by ? q('SELECT name FROM users WHERE id = ?').get(s.published_by)?.name || null : null,
    changed: !!s.published && s.published !== s.draft, // edits not yet published
    owner: s.owner_id === user.id, editors, updated_at: s.updated_at,
    home: homeSiteOf(s.org_id) === s.id, can_make_home: isAdmin(user), banner: bannerOf(s),
  };
}

/**
 * A page's Drive file blocks as `user` sees them: the file's name and kind when they may open it, or only that
 * there's one they can't (its name isn't given out); a file in the bin or gone shows as that.
 */
export function withFiles(content, user, team = []) {
  return { ...content, pages: content.pages.map((p) => ({ ...p, blocks: p.blocks.map((b) => {
    if (b.type === 'form') {
      // A form shows only while one of the site's people owns it (so its link can't be lifted from someone else's form).
      const f = b.form && q('SELECT title, token, owner_id FROM forms WHERE id = ?').get(b.form);
      return f && team.includes(f.owner_id) ? { ...b, title: f.title, token: f.token } : { ...b, ...(b.form && { gone: true }) };
    }
    if (b.type !== 'file' || !b.file) return b;
    const f = q('SELECT id, name, kind, trashed FROM files WHERE id = ?').get(b.file);
    if (!f || f.trashed) return { ...b, open: false, gone: true };
    return user && roleFor(f.id, user.id) ? { ...b, open: true, name: f.name, kind: f.kind } : { ...b, open: false };
  }) })) };
}

function sendPicture(site, content, pic, res, team) {
  const file = q("SELECT * FROM files WHERE id = ? AND kind = 'file' AND trashed = 0").get(String(pic));
  if (!file || !PICTURE_TYPES.test(file.mime || '') || !team.includes(file.owner_id) || !picturesOf(content).has(file.id)) throw notFound('Picture not found');
  res.setHeader('Content-Type', file.mime);
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.sendFile(path.join(FILES_DIR, file.storage));
}

export default function siteRoutes() {
  const r = Router();

  r.get('/', (req, res) => {
    const rows = q(`SELECT * FROM sites WHERE org_id = ? AND (owner_id = ? OR id IN (SELECT site_id FROM site_editors WHERE user_id = ?)) ORDER BY updated_at DESC`).all(req.user.org_id, req.user.id, req.user.id);
    res.json(rows.map((s) => ({ id: s.id, name: s.name, slug: s.slug, theme: s.theme, published: !!s.published, audience: s.audience, changed: !!s.published && s.published !== s.draft,
      pages: JSON.parse(s.draft).pages.length, owner: s.owner_id === req.user.id, updated_at: s.updated_at, url: `/site/${s.slug}` })));
  });

  r.get('/templates', (req, res) => res.json(Object.entries(SITE_TEMPLATES).map(([key, t]) => ({ key, label: t.label, theme: t.theme, pages: t.pages('').map((p) => p.title) }))));
  r.post('/', (req, res) => {
    const tpl = req.body.template == null ? null : SITE_TEMPLATES[String(req.body.template)];
    if (req.body.template != null && !tpl) throw bad('There’s no such template');
    const name = str(req.body.name, { max: 100, name: 'name' }) || tpl?.label || 'Untitled site';
    const slug = siteSlug(name, (s) => !!q('SELECT 1 FROM sites WHERE slug = ?').get(s));
    const draft = cleanSiteContent({ pages: tpl ? tpl.pages(name) : [{ title: 'Home', blocks: [{ type: 'heading', text: name, level: 1 }, { type: 'text', text: '' }] }] });
    const id = uid(), t = now();
    q('INSERT INTO sites (id, org_id, owner_id, name, slug, theme, draft, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, req.user.org_id, req.user.id, name, slug, tpl?.theme || 'blue', JSON.stringify(draft), t, t);
    audit(req, 'site.create', { target: name, ...(tpl && { details: `from the ${tpl.label} template` }) });
    res.status(201).json(full(q('SELECT * FROM sites WHERE id = ?').get(id), req.user));
  });

  // A copy of a site (its draft, colour and the same people): a new, unpublished site owned by whoever made it.
  // Its old owner and editors edit the copy too, so the pictures and forms on it (theirs) keep showing.
  r.post('/:id/copy', (req, res) => {
    const src = editable(req.params.id, req.user);
    const name = str(req.body?.name, { max: 100, name: 'name' }) || `Copy of ${src.name}`.slice(0, 100);
    const slug = siteSlug(name, (s) => !!q('SELECT 1 FROM sites WHERE slug = ?').get(s));
    const id = uid(), t = now();
    tx(() => {
      q('INSERT INTO sites (id, org_id, owner_id, name, slug, theme, draft, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, src.org_id, req.user.id, name, slug, src.theme, JSON.stringify(cleanSiteContent(JSON.parse(src.draft))), t, t);
      for (const u of new Set(teamOf(src))) if (u !== req.user.id) q('INSERT INTO site_editors (site_id, user_id) VALUES (?, ?)').run(id, u);
    });
    audit(req, 'site.copy', { target: name, details: `from ${src.name}` });
    res.status(201).json(full(q('SELECT * FROM sites WHERE id = ?').get(id), req.user));
  });

  // Search: the pages of published sites this person may see (the company's own, and those for anyone), and of the
  // drafts of sites they edit, whose words (and site name) hold every word searched for. One result a page.
  // The company's home site, for Home: its name, colour and address, while it's published (null otherwise).
  r.get('/home', (req, res) => {
    const id = homeSiteOf(req.user.org_id);
    const s = id && q('SELECT * FROM sites WHERE id = ? AND org_id = ? AND published IS NOT NULL').get(id, req.user.org_id);
    res.json(s ? { id: s.id, name: s.name, theme: s.theme, url: `/site/${s.slug}`, pages: JSON.parse(s.published).pages.filter((p) => !p.sub).map((p) => ({ title: p.title, url: `/site/${s.slug}${p.slug ? `/${p.slug}` : ''}` })).slice(0, 6) } : null);
  });

  // An admin makes a site the company's home site (or stops it being one). It must be published to be one.
  // Visits in the last 30 days, for its people: each published page's count, and the total a day.
  r.get('/:id/views', (req, res) => {
    const s = editable(req.params.id, req.user);
    const from = dayKey(Date.now() - 29 * 864e5);
    const rows = q('SELECT page, day, views FROM site_views WHERE site_id = ? AND day >= ?').all(s.id, from);
    const byPage = new Map(), byDay = new Map();
    for (const r of rows) { byPage.set(r.page, (byPage.get(r.page) || 0) + r.views); byDay.set(r.day, (byDay.get(r.day) || 0) + r.views); }
    const pages = s.published ? JSON.parse(s.published).pages : [];
    const days = Array.from({ length: 30 }, (_, i) => { const day = dayKey(Date.now() - (29 - i) * 864e5); return { day, views: byDay.get(day) || 0 }; });
    res.json({ total: rows.reduce((n, r) => n + r.views, 0), days,
      pages: pages.map((p) => ({ title: p.title, slug: p.slug, views: byPage.get(p.slug) || 0 })).sort((a, b) => b.views - a.views) });
  });
  // The banner: { text, until } (until: when it stops showing, a time in ms, or null for until it's taken down).
  r.put('/:id/banner', (req, res) => {
    const s = editable(req.params.id, req.user);
    const text = String(req.body?.text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
    let until = req.body?.until == null || req.body.until === '' ? null : Number(req.body.until);
    if (until !== null && (!Number.isFinite(until) || until <= Date.now())) throw bad('Pick an end that’s still to come');
    if (until !== null && until > Date.now() + 366 * 864e5) throw bad('A banner can be set for up to a year');
    if (!text) until = null;
    q('UPDATE sites SET banner_text = ?, banner_until = ?, updated_at = ? WHERE id = ?').run(text || null, until, now(), s.id);
    audit(req, text ? 'site.banner' : 'site.banner_off', { target: s.name, ...(text && { details: text }) });
    res.json(full(q('SELECT * FROM sites WHERE id = ?').get(s.id), req.user));
  });
  r.put('/:id/home', (req, res) => {
    if (!isAdmin(req.user)) throw forbidden('Only an admin can choose the company’s home site');
    const s = q('SELECT * FROM sites WHERE id = ? AND org_id = ?').get(String(req.params.id), req.user.org_id);
    if (!s) throw notFound('Site not found');
    if (req.body.on) {
      if (!s.published) throw bad('Publish the site first');
      q('UPDATE orgs SET home_site_id = ? WHERE id = ?').run(s.id, s.org_id);
      audit(req, 'site.home', { target: s.name });
    } else if (homeSiteOf(s.org_id) === s.id) {
      q('UPDATE orgs SET home_site_id = NULL WHERE id = ?').run(s.org_id);
      audit(req, 'site.home_off', { target: s.name });
    }
    res.json(full(q('SELECT * FROM sites WHERE id = ?').get(s.id), req.user));
  });

  r.get('/search', (req, res) => {
    const words = fold(String(req.query.q || '')).split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return res.json([]);
    const mine = new Set(q('SELECT id FROM sites WHERE owner_id = ? UNION SELECT site_id FROM site_editors WHERE user_id = ?').all(req.user.id, req.user.id).map((x) => x.id));
    const links = !!q('SELECT allow_links FROM orgs WHERE id = ?').get(req.user.org_id)?.allow_links;
    const out = [];
    for (const s of q('SELECT * FROM sites WHERE org_id = ? AND (published IS NOT NULL OR id IN (SELECT id FROM sites WHERE owner_id = ? UNION SELECT site_id FROM site_editors WHERE user_id = ?)) ORDER BY updated_at DESC').all(req.user.org_id, req.user.id, req.user.id)) {
      const editing = mine.has(s.id);
      if (!editing && s.audience === 'public' && !links) continue; // (one that doesn't open now the company stopped links)
      const content = JSON.parse(editing ? s.draft : s.published);
      for (const p of content.pages) {
        const text = pageText(p);
        const hay = fold(`${s.name}\n${text}`);
        if (!words.every((w) => hay.includes(w))) continue;
        const word = words.find((w) => fold(text).includes(w)) || words[0];
        out.push({ id: s.id, name: s.name, page: p.title, home: !p.slug, snippet: snippetOf(text.replace(p.title, ''), word, fold), published: !!s.published, editing,
          url: s.published && !(editing && !JSON.parse(s.published).pages.some((x) => x.slug === p.slug)) ? `/site/${s.slug}${p.slug ? `/${p.slug}` : ''}` : `/sites/${s.id}` });
        if (out.length >= 20) return res.json(out);
      }
    }
    res.json(out);
  });

  r.get('/:id', (req, res) => res.json(full(editable(req.params.id, req.user), req.user)));

  // The draft, its name and its colour (anyone editing it).
  r.put('/:id', (req, res) => {
    const s = editable(req.params.id, req.user);
    const name = req.body.name !== undefined ? (str(req.body.name, { max: 100, name: 'name' }) || s.name) : s.name;
    if (req.body.theme !== undefined && !SITE_THEMES[req.body.theme]) throw bad('Unknown colour');
    const theme = req.body.theme ?? s.theme;
    const draft = req.body.draft !== undefined ? JSON.stringify(cleanSiteContent(req.body.draft)) : s.draft;
    // While it isn't published its address follows its name (once it is, its link stays as people have it).
    const slug = name !== s.name && !s.published ? siteSlug(name, (x) => !!q('SELECT 1 FROM sites WHERE slug = ? AND id != ?').get(x, s.id)) : s.slug;
    q('UPDATE sites SET name = ?, slug = ?, theme = ?, draft = ?, updated_at = ? WHERE id = ?').run(name, slug, theme, draft, now(), s.id);
    res.json(full(q('SELECT * FROM sites WHERE id = ?').get(s.id), req.user));
  });

  // Publish the draft as it is now (again: its changes go up), for the company or anyone with the link.
  r.post('/:id/publish', (req, res) => {
    const s = editable(req.params.id, req.user);
    const audience = req.body.audience === 'public' ? 'public' : 'org';
    if (audience === 'public' && !q('SELECT allow_links FROM orgs WHERE id = ?').get(s.org_id)?.allow_links) throw forbidden('Your company doesn’t allow sharing with people outside it');
    const t = now();
    q('UPDATE sites SET published = draft, audience = ?, published_at = ?, published_by = ? WHERE id = ?').run(audience, t, req.user.id, s.id);
    q('INSERT INTO site_versions (id, site_id, name, content, audience, at, by_id, by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(uid(), s.id, s.name, s.draft, audience, t, req.user.id, req.user.name);
    q(`DELETE FROM site_versions WHERE site_id = ? AND id NOT IN (SELECT id FROM site_versions WHERE site_id = ? ORDER BY at DESC, rowid DESC LIMIT ${KEEP_VERSIONS})`).run(s.id, s.id);
    audit(req, 'site.publish', { target: s.name, details: audience === 'public' ? 'anyone with the link' : 'people at the company' });
    res.json(full(q('SELECT * FROM sites WHERE id = ?').get(s.id), req.user));
  });

  r.post('/:id/unpublish', (req, res) => {
    const s = editable(req.params.id, req.user);
    q('UPDATE sites SET published = NULL, published_at = NULL, published_by = NULL WHERE id = ?').run(s.id);
    audit(req, 'site.unpublish', { target: s.name });
    res.json(full(q('SELECT * FROM sites WHERE id = ?').get(s.id), req.user));
  });

  // What was published, newest first: when, by whom, for whom, and its pages' titles.
  r.get('/:id/versions', (req, res) => {
    const s = editable(req.params.id, req.user);
    res.json(q('SELECT * FROM site_versions WHERE site_id = ? ORDER BY at DESC, rowid DESC').all(s.id).map((v, i) => ({
      id: v.id, at: v.at, by: v.by_name, audience: v.audience, name: v.name, live: i === 0 && !!s.published,
      pages: JSON.parse(v.content).pages.map((p) => p.title), same_as_draft: v.content === s.draft,
    })));
  });

  // A version back as the draft (to look over, then publish): what's published stays until it is.
  r.post('/:id/versions/:vid/restore', (req, res) => {
    const s = editable(req.params.id, req.user);
    const v = q('SELECT * FROM site_versions WHERE id = ? AND site_id = ?').get(String(req.params.vid), s.id);
    if (!v) throw notFound('That version isn’t kept');
    q('UPDATE sites SET draft = ?, updated_at = ? WHERE id = ?').run(v.content, now(), s.id);
    audit(req, 'site.restore', { target: s.name, details: new Date(v.at).toISOString().slice(0, 16).replace('T', ' ') });
    res.json(full(q('SELECT * FROM sites WHERE id = ?').get(s.id), req.user));
  });

  // Who else can edit it (its owner says): colleagues by address.
  r.put('/:id/editors', (req, res) => {
    const s = editable(req.params.id, req.user);
    if (s.owner_id !== req.user.id) throw forbidden('Only its owner can change who edits it');
    const wanted = (Array.isArray(req.body.addresses) ? req.body.addresses : []).slice(0, 50).map((a) => String(a).trim().toLowerCase()).filter(Boolean);
    const people = wanted.map((a) => {
      const u = q('SELECT id FROM users WHERE org_id = ? AND (lower(username) = ? OR lower(email) = ?) AND disabled = 0').get(s.org_id, a, a);
      if (!u) throw bad(`No one at the company has the address ${a}`);
      return u.id;
    }).filter((id) => id !== s.owner_id);
    q('DELETE FROM site_editors WHERE site_id = ?').run(s.id);
    for (const id of new Set(people)) q('INSERT INTO site_editors (site_id, user_id) VALUES (?, ?)').run(s.id, id);
    res.json(full(s, req.user));
  });

  r.delete('/:id', (req, res) => {
    const s = editable(req.params.id, req.user);
    if (s.owner_id !== req.user.id) throw forbidden('Only its owner can delete it');
    q('DELETE FROM sites WHERE id = ?').run(s.id);
    q('UPDATE orgs SET home_site_id = NULL WHERE home_site_id = ?').run(s.id); // (no longer the company's home site)
    audit(req, 'site.delete', { target: s.name });
    res.json({ ok: true });
  });

  // Pictures in the draft, for those editing it.
  r.get('/:id/pictures/:pic', (req, res) => { const s = editable(req.params.id, req.user); sendPicture(s, JSON.parse(s.draft), req.params.pic, res, teamOf(s)); });
  return r;
}

/** What's published, at /site/<slug>: for people at the company (signed in) or anyone with the link. */
function openSite(req) {
  const s = q(`SELECT s.*, o.name AS org_name, o.allow_links, u.disabled AS owner_disabled FROM sites s JOIN orgs o ON o.id = s.org_id JOIN users u ON u.id = s.owner_id WHERE s.slug = ?`).get(String(req.params.slug));
  if (!s || !s.published || s.owner_disabled) throw notFound('This site doesn’t exist or isn’t published');
  const signedIn = userFromToken(tokenFromReq(req));
  const user = signedIn?.needs_two_factor ? null : signedIn;
  if (s.audience === 'public' && !s.allow_links) throw notFound('This site doesn’t exist or isn’t published');
  if (s.audience === 'org') {
    if (!user) throw new HttpError(401, `Sign in with your ${s.org_name} account to see this site`);
    if (user.org_id !== s.org_id) throw forbidden(`Only people at ${s.org_name} can see this site`);
  }
  return { s, user, content: JSON.parse(s.published) };
}

export function publicSiteRoutes() {
  const r = Router();
  r.use((req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); res.setHeader('Cache-Control', 'private, no-store'); next(); });
  r.get('/:slug', (req, res) => {
    const { s, user, content } = openSite(req);
    const found = content.pages.find((p) => p.slug === String(req.query.page || ''));
    const page = found ? withFiles({ pages: [found] }, user, teamOf(s)).pages[0] : null;
    if (found && !(user && teamOf(s).includes(user.id))) countView(s, found.slug);
    res.json({ name: s.name, slug: s.slug, theme: s.theme, org_name: s.org_name, published_at: s.published_at,
      pages: content.pages.map((p) => ({ title: p.title, slug: p.slug, ...(p.sub && { sub: true }) })), page, banner: bannerOf(s),
      can_edit: !!user && user.org_id === s.org_id && teamOf(s).includes(user.id) ? s.id : null });
  });
  // Search one published site's pages: for its readers, so only what's published and only where they may open it.
  r.get('/:slug/search', (req, res) => {
    const { content } = openSite(req);
    const words = fold(String(req.query.q || '')).split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return res.json([]);
    const out = [];
    for (const p of content.pages) {
      const text = pageText(p);
      const hay = fold(text);
      if (!words.every((w) => hay.includes(w))) continue;
      const word = words.find((w) => fold(text.replace(p.title, '')).includes(w)) || words[0];
      out.push({ title: p.title, slug: p.slug, snippet: snippetOf(text.replace(p.title, ''), word, fold) });
      if (out.length >= 20) break;
    }
    res.json(out);
  });
  r.get('/:slug/pictures/:pic', (req, res) => { const { s, content } = openSite(req); sendPicture(s, content, req.params.pic, res, teamOf(s)); });
  return r;
}
