// Sites: made, edited by its people, published for the company or anyone, unpublished and deleted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-sites-'));
process.env.DATA_DIR = dir;
let server, base;
before(async () => {
  const { createApp } = await import('../src/app.js');
  server = http.createServer(createApp());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
function client() {
  let cookie = '';
  const c = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json', ...(cookie && { cookie }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) { cookie = set.split(';')[0]; c.cookie = cookie; }
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return c;
}
const login = async (username) => { const c = client(); const r = await c('POST', '/api/auth/login', { username, password: 'password123' }); assert.equal(r.status, 200, JSON.stringify(r.body)); c.user = r.body.user || r.body; return c; };

const anon = () => client();

test('a site: made with a home page, edited, published for the company, then for anyone, unpublished and deleted', async () => {
  assert.equal((await client()('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Olivia Owner', local: 'olivia', password: 'password123' })).status, 200);
  const olivia = await login('olivia@acme.com');
  assert.equal((await olivia('POST', '/api/users', { local: 'ed', domain: 'acme.com', name: 'Ed Editor', password: 'password123' })).status, 201);
  assert.equal((await olivia('POST', '/api/users', { local: 'val', domain: 'acme.com', name: 'Val Viewer', password: 'password123' })).status, 201);
  const ed = await login('ed@acme.com'), val = await login('val@acme.com');

  const made = await olivia('POST', '/api/sites', { name: 'Team handbook' });
  assert.equal(made.status, 201);
  assert.equal(made.body.slug, 'team-handbook');
  assert.deepEqual(made.body.draft.pages.map((p) => [p.title, p.slug, p.blocks[0].text]), [['Home', '', 'Team handbook']]);
  assert.equal((await olivia('POST', '/api/sites', { name: 'Team Handbook!' })).body.slug, 'team-handbook-2', 'its own address');
  const id = made.body.id;

  // the draft kept as it may be: pages with addresses of their own, blocks checked
  const saved = await olivia('PUT', `/api/sites/${id}`, { theme: 'green', draft: { pages: [
    { title: 'Home', blocks: [{ type: 'heading', text: 'Welcome', level: 1 }, { type: 'text', text: 'Hello\n\nSee https://example.com' }, { type: 'script', text: 'x' }] },
    { title: 'Who we are', blocks: [{ type: 'button', label: 'Email us', url: 'mailto:hi@acme.com' }, { type: 'button', label: 'Bad', url: 'javascript:alert(1)' }, { type: 'button', label: 'Site', url: 'example.org/x' }] },
    { title: 'Who we are', blocks: [{ type: 'divider' }] },
  ] } });
  assert.equal(saved.status, 200);
  const pages = saved.body.draft.pages;
  assert.deepEqual(pages.map((p) => p.slug), ['', 'who-we-are', 'who-we-are-2']);
  assert.deepEqual(pages[0].blocks.map((b) => b.type), ['heading', 'text'], 'unknown blocks left out');
  assert.deepEqual(pages[1].blocks.map((b) => b.url), ['mailto:hi@acme.com', null, 'https://example.org/x']);
  assert.equal(saved.body.theme, 'green');
  assert.equal((await olivia('PUT', `/api/sites/${id}`, { theme: 'pink' })).status, 400);

  // only its people edit it
  assert.equal((await ed('GET', `/api/sites/${id}`)).status, 404);
  assert.equal((await olivia('PUT', `/api/sites/${id}/editors`, { addresses: ['ed@acme.com'] })).status, 200);
  assert.equal((await olivia('PUT', `/api/sites/${id}/editors`, { addresses: ['nobody@acme.com'] })).status, 400);
  const renamed = (await ed('PUT', `/api/sites/${id}`, { name: 'Acme handbook' })).body;
  assert.deepEqual([renamed.name, renamed.slug], ['Acme handbook', 'acme-handbook'], 'not published: its address follows its name');
  await ed('PUT', `/api/sites/${id}`, { name: 'Team handbook' });
  assert.deepEqual((await ed('GET', '/api/sites')).body.map((s) => [s.name, s.owner, s.published]), [['Team handbook', false, false]]);
  assert.equal((await ed('DELETE', `/api/sites/${id}`)).status, 403, 'only its owner deletes it');

  // not published: no one sees it
  assert.equal((await val('GET', '/api/public/sites/team-handbook')).status, 404);
  const pub = await ed('POST', `/api/sites/${id}/publish`, { audience: 'org' });
  assert.equal(pub.body.published, true);
  assert.equal((await anon()('GET', '/api/public/sites/team-handbook')).status, 401, 'company only: signed in');
  const seen = await val('GET', '/api/public/sites/team-handbook');
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.body.pages, [{ title: 'Home', slug: '' }, { title: 'Who we are', slug: 'who-we-are' }, { title: 'Who we are', slug: 'who-we-are-2' }]);
  assert.equal(seen.body.page.blocks[0].text, 'Welcome');
  assert.equal(seen.body.can_edit, null);
  assert.equal((await val('GET', '/api/public/sites/team-handbook?page=who-we-are')).body.page.blocks[0].label, 'Email us');
  assert.equal((await val('GET', '/api/public/sites/team-handbook?page=nope')).body.page, null);
  assert.equal((await olivia('GET', '/api/public/sites/team-handbook')).body.can_edit, id);
  assert.equal((await olivia('PUT', `/api/sites/${id}`, { name: 'Renamed' })).body.slug, 'team-handbook', 'published: its link stays');
  await olivia('PUT', `/api/sites/${id}`, { name: 'Acme handbook' });

  // edits stay in the draft until it's published again
  const page0 = pages[0];
  await olivia('PUT', `/api/sites/${id}`, { draft: { pages: [{ ...page0, blocks: [{ type: 'heading', text: 'Welcome back' }] }, ...pages.slice(1)] } });
  assert.equal((await olivia('GET', `/api/sites/${id}`)).body.changed, true);
  assert.equal((await val('GET', '/api/public/sites/team-handbook')).body.page.blocks[0].text, 'Welcome');
  await olivia('POST', `/api/sites/${id}/publish`, { audience: 'public' });
  const open = await anon()('GET', '/api/public/sites/team-handbook');
  assert.equal(open.status, 200, 'anyone with the link');
  assert.equal(open.body.page.blocks[0].text, 'Welcome back');

  // unpublished: gone; the log has it
  await olivia('POST', `/api/sites/${id}/unpublish`);
  assert.equal((await anon()('GET', '/api/public/sites/team-handbook')).status, 404);
  const log = (await olivia('GET', '/api/audit?limit=50')).body;
  const actions = (log.entries || log.events || log).map((e) => e.action);
  for (const a of ['site.create', 'site.publish', 'site.unpublish']) assert.ok(actions.includes(a), a);
  assert.equal((await olivia('DELETE', `/api/sites/${id}`)).status, 200);
  assert.equal((await olivia('GET', `/api/sites/${id}`)).status, 404);
});

test('a published site’s pictures: only those it shows, owned by its people', async () => {
  const olivia = await login('olivia@acme.com');
  const val = await login('val@acme.com');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = async (who, name) => {
    const res = await fetch(`${base}/api/files/upload?name=${name}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'image/png', cookie: who.cookie }, body: png });
    return res.json();
  };
  const mine = await up(olivia, 'logo.png'), theirs = await up(val, 'val.png');
  assert.ok(mine.id && theirs.id, JSON.stringify(mine));
  const site = (await olivia('POST', '/api/sites', { name: 'Pictures' })).body;
  await olivia('PUT', `/api/sites/${site.id}`, { draft: { pages: [{ title: 'Home', blocks: [{ type: 'image', file: mine.id, alt: 'Logo' }, { type: 'image', file: theirs.id, alt: 'Not ours' }] }] } });
  await olivia('POST', `/api/sites/${site.id}/publish`, { audience: 'public' });
  const get = (pic) => fetch(`${base}/api/public/sites/pictures/pictures/${pic}`);
  assert.equal((await get(mine.id)).status, 200);
  assert.equal((await get(theirs.id)).status, 404, 'a picture none of its people own');
  const other = await up(olivia, 'other.png');
  assert.equal((await get(other.id)).status, 404, 'one it doesn’t show');
});

test('a Drive file on a page: its name only for those who may open it', async () => {
  const olivia = await login('olivia@acme.com');
  const val = await login('val@acme.com');
  const doc = (await olivia('POST', '/api/files/new', { kind: 'doc', name: 'Holiday policy' })).body;
  const secret = (await olivia('POST', '/api/files/new', { kind: 'sheet', name: 'Salaries' })).body;
  const site = (await olivia('POST', '/api/sites', { name: 'Intranet' })).body;
  const saved = await olivia('PUT', `/api/sites/${site.id}`, { draft: { pages: [{ title: 'Home', blocks: [{ type: 'file', file: doc.id, name: 'Made up' }, { type: 'file', file: secret.id }, { type: 'file', file: 'bad id!' }] }] } });
  // the editor sees what they may open; nothing but the id is kept
  assert.deepEqual(saved.body.draft.pages[0].blocks.map((b) => [b.name, b.kind, b.open]), [['Holiday policy', 'doc', true], ['Salaries', 'sheet', true], [undefined, undefined, undefined]]);
  await olivia('POST', `/api/sites/${site.id}/publish`, { audience: 'public' });
  const seen = async (who) => (await who('GET', '/api/public/sites/intranet')).body.page.blocks.map((b) => [b.name ?? null, b.open]);
  assert.deepEqual(await seen(val), [[null, false], [null, false], [null, undefined]], 'not shared with Val: no names');
  assert.equal((await olivia('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: val.user.id, role: 'viewer' }] })).status, 200);
  assert.deepEqual((await seen(val)).slice(0, 2), [['Holiday policy', true], [null, false]]);
  assert.deepEqual((await seen(client())).slice(0, 2), [[null, false], [null, false]], 'not signed in');
  await olivia('DELETE', `/api/files/${doc.id}`);
  assert.equal((await olivia('GET', '/api/public/sites/intranet')).body.page.blocks[0].gone, true, 'in the bin');
});

test('search finds the pages of published sites, and of drafts for their editors', async () => {
  const olivia = await login('olivia@acme.com');
  const val = await login('val@acme.com');
  const s = (await olivia('POST', '/api/sites', { name: 'Café handbook' })).body;
  await olivia('PUT', `/api/sites/${s.id}`, { draft: { pages: [
    { title: 'Home', blocks: [{ type: 'text', text: 'Welcome. Our opening hours are on the next page.' }] },
    { title: 'Opening hours', blocks: [{ type: 'text', text: 'We open at eight every weekday, and at ten on Saturdays.' }] },
  ] } });
  const find = async (who, text) => (await who('GET', `/api/sites/search?q=${encodeURIComponent(text)}`)).body;
  // not published: only its editors find it, and it opens in the editor
  assert.deepEqual((await find(olivia, 'saturdays')).map((r) => [r.name, r.page, r.url]), [['Café handbook', 'Opening hours', `/sites/${s.id}`]]);
  assert.deepEqual(await find(val, 'saturdays'), []);
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  const hit = await find(val, 'cafe SATURDAYS'); // (accents and case don't matter; every word, the site's name too)
  assert.deepEqual(hit.map((r) => [r.page, r.url, r.editing]), [['Opening hours', '/site/cafe-handbook/opening-hours', false]]);
  assert.match(hit[0].snippet, /at ten on Saturdays/);
  assert.deepEqual((await find(val, 'opening')).map((r) => r.page), ['Home', 'Opening hours']);
  assert.deepEqual(await find(val, 'saturdays sundays'), []);
  // an edit not yet published: others find what's published
  await olivia('PUT', `/api/sites/${s.id}`, { draft: { pages: [{ title: 'Home', blocks: [{ type: 'text', text: 'Closed for winter.' }] }] } });
  assert.deepEqual(await find(val, 'winter'), []);
  assert.equal((await find(olivia, 'winter'))[0].url, '/site/cafe-handbook', 'its editors: the draft');
});

test('each publish is kept: who and when, and one brought back as the draft', async () => {
  const olivia = await login('olivia@acme.com');
  const ed = await login('ed@acme.com');
  const val = await login('val@acme.com');
  const s = (await olivia('POST', '/api/sites', { name: 'Versions' })).body;
  await olivia('PUT', `/api/sites/${s.id}/editors`, { addresses: ['ed@acme.com'] });
  const page = (text) => ({ pages: [{ title: 'Home', blocks: [{ type: 'text', text }] }] });
  await olivia('PUT', `/api/sites/${s.id}`, { draft: page('First') });
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  await ed('PUT', `/api/sites/${s.id}`, { draft: { pages: [...page('Second').pages, { title: 'News', blocks: [] }] } });
  await ed('POST', `/api/sites/${s.id}/publish`, { audience: 'public' });
  const list = (await olivia('GET', `/api/sites/${s.id}/versions`)).body;
  assert.deepEqual(list.map((v) => [v.by, v.audience, v.pages, v.live, v.same_as_draft]), [
    ['Ed Editor', 'public', ['Home', 'News'], true, true],
    ['Olivia Owner', 'org', ['Home'], false, false],
  ]);
  assert.equal((await olivia('GET', `/api/sites/${s.id}`)).body.published_by, 'Ed Editor');
  assert.equal((await val('GET', `/api/sites/${s.id}/versions`)).status, 404, 'not for people who don’t edit it');
  // brought back: the draft only, until it's published
  const back = await olivia('POST', `/api/sites/${s.id}/versions/${list[1].id}/restore`);
  assert.equal(back.body.draft.pages[0].blocks[0].text, 'First');
  assert.equal(back.body.changed, true);
  assert.equal((await val('GET', '/api/public/sites/versions')).body.page.blocks[0].text, 'Second');
  assert.equal((await olivia('POST', `/api/sites/${s.id}/versions/nope/restore`)).status, 404);
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  assert.equal((await val('GET', '/api/public/sites/versions')).body.page.blocks[0].text, 'First');
  assert.equal((await olivia('GET', `/api/sites/${s.id}/versions`)).body.length, 3);
});

test('the company’s home site: an admin picks a published one, and everyone’s Home links to it', async () => {
  const olivia = await login('olivia@acme.com');
  const ed = await login('ed@acme.com');
  const val = await login('val@acme.com');
  const s = (await ed('POST', '/api/sites', { name: 'Intranet home' })).body;
  await ed('PUT', `/api/sites/${s.id}`, { draft: { pages: [{ title: 'Home', blocks: [] }, { title: 'People', blocks: [] }] } });
  assert.equal(s.can_make_home, false);
  assert.equal((await ed('PUT', `/api/sites/${s.id}/home`, { on: true })).status, 403, 'only an admin');
  assert.equal((await olivia('PUT', `/api/sites/${s.id}/home`, { on: true })).status, 400, 'published first');
  await ed('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  const made = await olivia('PUT', `/api/sites/${s.id}/home`, { on: true });
  assert.equal(made.status, 200);
  assert.equal(made.body.home, true);
  assert.deepEqual((await val('GET', '/api/sites/home')).body, { id: s.id, name: 'Intranet home', theme: 'blue', url: '/site/intranet-home',
    pages: [{ title: 'Home', url: '/site/intranet-home' }, { title: 'People', url: '/site/intranet-home/people' }] });
  // unpublished: not linked; published again: back
  await ed('POST', `/api/sites/${s.id}/unpublish`);
  assert.equal((await val('GET', '/api/sites/home')).body, null);
  await ed('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  assert.equal((await val('GET', '/api/sites/home')).body.name, 'Intranet home');
  await olivia('PUT', `/api/sites/${s.id}/home`, { on: false });
  assert.equal((await val('GET', '/api/sites/home')).body, null);
  await olivia('PUT', `/api/sites/${s.id}/home`, { on: true });
  await ed('DELETE', `/api/sites/${s.id}`);
  assert.equal((await val('GET', '/api/sites/home')).body, null, 'deleted');
  const actions = ((await olivia('GET', '/api/audit?limit=100')).body.entries || []).map((e) => e.action);
  assert.ok(actions.includes('site.home') && actions.includes('site.home_off'));
});

test('searching inside a published site: its readers find its pages, only what’s published', async () => {
  const olivia = await login('olivia@acme.com');
  const val = await login('val@acme.com');
  const s = (await olivia('POST', '/api/sites', { name: 'Field guide' })).body;
  await olivia('PUT', `/api/sites/${s.id}`, { draft: { pages: [
    { title: 'Home', blocks: [{ type: 'text', text: 'Start here. Safety comes first.' }] },
    { title: 'Safety', blocks: [{ type: 'heading', level: 2, text: 'Helmets' }, { type: 'text', text: 'Wear a helmet on every site visit.' }] },
    { title: 'Contacts', blocks: [{ type: 'button', label: 'Call the office', url: 'mailto:office@acme.com' }] },
  ] } });
  const find = async (who, text) => (await who('GET', `/api/public/sites/field-guide/search?q=${encodeURIComponent(text)}`));
  assert.equal((await find(val, 'helmet')).status, 404, 'not published yet');
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  assert.equal((await find(anon(), 'helmet')).status, 401, 'company only: signed in');
  const hit = (await find(val, 'HELMET visit')).body;
  assert.deepEqual(hit.map((r) => [r.title, r.slug]), [['Safety', 'safety']]);
  assert.match(hit[0].snippet, /Wear a helmet on every site visit/);
  assert.deepEqual((await find(val, 'safety')).body.map((r) => r.title), ['Home', 'Safety'], 'titles and text');
  assert.deepEqual((await find(val, 'office')).body.map((r) => r.title), ['Contacts'], 'button labels');
  assert.deepEqual((await find(val, '  ')).body, []);
  // a draft change isn't found until it's published
  await olivia('PUT', `/api/sites/${s.id}`, { draft: { pages: [{ title: 'Home', blocks: [{ type: 'text', text: 'Goggles too.' }] }] } });
  assert.deepEqual((await find(val, 'goggles')).body, []);
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'public' });
  assert.deepEqual((await find(anon(), 'goggles')).body.map((r) => r.slug), [''], 'for anyone with the link');
});

test('sub-pages: kept under a top page, shown to readers, left out of Home’s list', async () => {
  const olivia = await login('olivia@acme.com');
  const s = (await olivia('POST', '/api/sites', { name: 'Nested guide' })).body;
  const r = await olivia('PUT', `/api/sites/${s.id}`, { draft: { pages: [
    { title: 'Home', sub: true, blocks: [] }, { title: 'First', sub: true, blocks: [] }, { title: 'Policies', blocks: [] },
    { title: 'Leave', sub: true, blocks: [] }, { title: 'Expenses', sub: 'yes', blocks: [] }, { title: 'Contact', blocks: [] },
  ] } });
  assert.deepEqual(r.body.draft.pages.map((p) => [p.title, !!p.sub]), [['Home', false], ['First', false], ['Policies', false], ['Leave', true], ['Expenses', false], ['Contact', false]],
    'never the home page or a page with only the home page above; only true counts');
  await olivia('PUT', `/api/sites/${s.id}`, { draft: { pages: [{ title: 'Home', blocks: [] }, { title: 'Policies', blocks: [] }, { title: 'Leave', sub: true, blocks: [] }, { title: 'Expenses', sub: true, blocks: [] }] } });
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  const seen = (await olivia('GET', '/api/public/sites/nested-guide?page=leave')).body;
  assert.deepEqual(seen.pages, [{ title: 'Home', slug: '' }, { title: 'Policies', slug: 'policies' }, { title: 'Leave', slug: 'leave', sub: true }, { title: 'Expenses', slug: 'expenses', sub: true }]);
  assert.equal(seen.page.sub, true);
  await olivia('PUT', `/api/sites/${s.id}/home`, { on: true });
  assert.deepEqual((await olivia('GET', '/api/sites/home')).body.pages.map((p) => p.title), ['Home', 'Policies'], 'Home lists the top pages');
});

test('a form on a page: one of the site’s people’s forms, filled in right there', async () => {
  const olivia = await login('olivia@acme.com');
  const val = await login('val@acme.com');
  const mine = (await olivia('POST', '/api/forms', { title: 'Lunch order' })).body;
  const theirs = (await val('POST', '/api/forms', { title: 'Val’s private survey' })).body;
  const s = (await olivia('POST', '/api/sites', { name: 'Canteen' })).body;
  const r = await olivia('PUT', `/api/sites/${s.id}`, { draft: { pages: [{ title: 'Home', blocks: [
    { type: 'form', form: mine.id, token: 'made-up', title: 'Spoofed' }, { type: 'form', form: theirs.id }, { type: 'form', form: '../x' },
  ] }] } });
  const blocks = r.body.draft.pages[0].blocks;
  assert.deepEqual(blocks.map((b) => [b.form, b.title ?? null, b.token ?? null, !!b.gone]), [
    [mine.id, 'Lunch order', mine.token, false], [theirs.id, null, null, true], [null, null, null, false]], 'only its people’s forms; the rest saved as given only by id');
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  const seen = (await val('GET', '/api/public/sites/canteen')).body.page.blocks;
  assert.deepEqual(seen.map((b) => b.token ?? null), [mine.token, null, null], 'Val’s own form isn’t shown on Olivia’s site');
  // once Val edits the site, their form can be on it
  await olivia('PUT', `/api/sites/${s.id}/editors`, { addresses: ['val@acme.com'] });
  const after = (await val('GET', '/api/public/sites/canteen')).body.page.blocks;
  assert.equal(after[1].token, theirs.token);
});

test('a copy of a site: its draft and colour, unpublished, its people still on it', async () => {
  const olivia = await login('olivia@acme.com');
  const val = await login('val@acme.com');
  const s = (await olivia('POST', '/api/sites', { name: 'Spring fair' })).body;
  await olivia('PUT', `/api/sites/${s.id}`, { theme: 'orange', draft: { pages: [{ title: 'Home', blocks: [{ type: 'text', text: 'Come along' }] }, { title: 'Stalls', sub: false, blocks: [] }] } });
  await olivia('PUT', `/api/sites/${s.id}/editors`, { addresses: ['val@acme.com'] });
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  const c = await val('POST', `/api/sites/${s.id}/copy`);
  assert.equal(c.status, 201);
  assert.equal(c.body.name, 'Copy of Spring fair');
  assert.equal(c.body.slug, 'copy-of-spring-fair');
  assert.equal(c.body.theme, 'orange');
  assert.equal(c.body.published, false);
  assert.deepEqual(c.body.draft.pages.map((p) => p.title), ['Home', 'Stalls']);
  assert.equal(c.body.draft.pages[0].blocks[0].text, 'Come along');
  assert.equal(c.body.owner, true, 'Val owns the copy');
  assert.deepEqual(c.body.editors.map((e) => e.name), ['Olivia Owner'], 'Olivia, who owned the original, edits it');
  // the copy goes its own way
  await val('PUT', `/api/sites/${c.body.id}`, { name: 'Autumn fair' });
  assert.equal((await olivia('GET', `/api/sites/${s.id}`)).body.name, 'Spring fair');
  assert.equal((await val('POST', `/api/sites/${s.id}/copy`, { name: 'Winter fair' })).body.name, 'Winter fair');
  // only its people may copy it
  const ed = await login('ed@acme.com');
  assert.equal((await ed('POST', `/api/sites/${s.id}/copy`)).status, 404);
});

test('a new site from a template: its pages, colour and the name in it', async () => {
  const olivia = await login('olivia@acme.com');
  const list = (await olivia('GET', '/api/sites/templates')).body;
  assert.deepEqual(list.map((t) => t.key), ['team', 'project', 'event']);
  assert.deepEqual(list[2].pages, ['Home', 'Schedule', 'Getting there', 'Sign up']);
  const s = (await olivia('POST', '/api/sites', { template: 'event', name: 'Summer party' })).body;
  assert.equal(s.theme, 'orange');
  assert.deepEqual(s.draft.pages.map((p) => [p.title, p.slug]), [['Home', ''], ['Schedule', 'schedule'], ['Getting there', 'getting-there'], ['Sign up', 'sign-up']]);
  assert.equal(s.draft.pages[0].blocks[0].text, 'Summer party');
  assert.equal(s.draft.pages[0].blocks[2].url, '#sign-up', 'its buttons open its own pages');
  const named = (await olivia('POST', '/api/sites', { template: 'project' })).body;
  assert.equal(named.name, 'Project', 'named after the template when not given a name');
  assert.equal((await olivia('POST', '/api/sites', { template: 'nope' })).status, 400);
  const blank = (await olivia('POST', '/api/sites', { name: 'Plain' })).body;
  assert.equal(blank.draft.pages.length, 1);
  assert.equal(blank.theme, 'blue');
});

test('a banner across the site: live at once, until its end, taken down', async () => {
  const olivia = await login('olivia@acme.com');
  const val = await login('val@acme.com');
  const s = (await olivia('POST', '/api/sites', { name: 'Office news' })).body;
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'org' });
  const seen = async () => (await val('GET', '/api/public/sites/office-news')).body.banner;
  assert.equal(await seen(), null);
  const until = Date.now() + 2 * 864e5;
  const r = await olivia('PUT', `/api/sites/${s.id}/banner`, { text: '  The office is closed on Friday.\n ', until });
  assert.deepEqual(r.body.banner, { text: 'The office is closed on Friday.', until });
  assert.equal(r.body.changed, false, 'no publishing needed');
  assert.deepEqual(await seen(), { text: 'The office is closed on Friday.', until });
  assert.equal((await val('PUT', `/api/sites/${s.id}/banner`, { text: 'Hi' })).status, 404, 'only its people');
  assert.equal((await olivia('PUT', `/api/sites/${s.id}/banner`, { text: 'Old', until: Date.now() - 1000 })).status, 400);
  assert.equal((await olivia('PUT', `/api/sites/${s.id}/banner`, { text: 'Far', until: Date.now() + 400 * 864e5 })).status, 400);
  // with no end: until taken down
  await olivia('PUT', `/api/sites/${s.id}/banner`, { text: 'Welcome back', until: null });
  assert.deepEqual(await seen(), { text: 'Welcome back', until: null });
  await olivia('PUT', `/api/sites/${s.id}/banner`, { text: '' });
  assert.equal(await seen(), null);
  assert.equal((await olivia('GET', `/api/sites/${s.id}`)).body.banner, null);
});

test('visits: each published page’s count over 30 days, for the site’s people, not counting them', async () => {
  const olivia = await login('olivia@acme.com');
  const val = await login('val@acme.com');
  const s = (await olivia('POST', '/api/sites', { name: 'Visited' })).body;
  await olivia('PUT', `/api/sites/${s.id}`, { draft: { pages: [{ title: 'Home', blocks: [] }, { title: 'Menu', blocks: [] }] } });
  await olivia('POST', `/api/sites/${s.id}/publish`, { audience: 'public' });
  await val('GET', '/api/public/sites/visited');
  await anon()('GET', '/api/public/sites/visited');
  await val('GET', '/api/public/sites/visited?page=menu');
  await val('GET', '/api/public/sites/visited?page=nope'); // (no such page: not counted)
  await olivia('GET', '/api/public/sites/visited'); // (its owner: not counted)
  const v = (await olivia('GET', `/api/sites/${s.id}/views`)).body;
  assert.equal(v.total, 3);
  assert.deepEqual(v.pages, [{ title: 'Home', slug: '', views: 2 }, { title: 'Menu', slug: 'menu', views: 1 }]);
  assert.equal(v.days.length, 30);
  assert.equal(v.days[29].views, 3);
  assert.equal(v.days[29].day, new Date().toISOString().slice(0, 10));
  assert.equal((await val('GET', `/api/sites/${s.id}/views`)).status, 404, 'only its people');
});
