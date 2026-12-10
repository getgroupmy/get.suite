import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-extshares-'));
const { createApp } = await import('../src/app.js');
const { q } = await import('../src/db.js');

let server, base;
test.before(async () => { server = createApp().listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
function client() {
  let cookie = '';
  return async (method, url, body, raw) => {
    const r = await fetch(base + url, { method, headers: { 'x-requested-with': 'nas-workspace', ...(!raw && { 'content-type': 'application/json' }), ...(cookie && { cookie }) }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json, text, type: r.headers.get('content-type') };
  };
}
const ana = client(), kim = client(), gil = client(), ivy = client();
const id = (u) => q('SELECT id FROM users WHERE username = ?').get(u).id;

test('Admin → Shared outside: what the company shares with other companies, and stopping it', async () => {
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  await ana('POST', '/api/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' });
  const globex = (await ana('POST', '/api/orgs', { name: 'Globex', domain: 'globex.com', admin_name: 'Gil', admin_local: 'gil', admin_password: 'password123' })).body;
  const initech = (await ana('POST', '/api/orgs', { name: 'Initech', domain: 'initech.com', admin_name: 'Ivy', admin_local: 'ivy', admin_password: 'password123' })).body;
  for (const [c, u] of [[kim, 'kim@acme.com'], [gil, 'gil@globex.com'], [ivy, 'ivy@initech.com']]) await c('POST', '/api/auth/login', { username: u, password: 'password123' });
  const folder = (await kim('POST', '/api/files/folder', { name: 'Joint project' })).body;
  const plan = (await kim('POST', '/api/files/upload?name=plan.txt', 'the plan', true)).body;
  const memo = (await kim('POST', '/api/files/upload?name=memo.txt', 'internal', true)).body;
  assert.equal((await kim('PUT', `/api/files/${folder.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'editor' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${plan.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'viewer' }, { user_id: id('ivy@initech.com'), role: 'viewer' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${memo.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor' }] })).status, 200);

  assert.equal((await kim('GET', '/api/external-shares')).status, 403, 'admins only');
  const r = (await ana('GET', '/api/external-shares')).body;
  assert.deepEqual(r.items.map((x) => [x.with_company, x.file_name, x.with_email, x.role, x.owner_name]), [
    ['Globex', 'Joint project', 'gil@globex.com', 'editor', 'Kim Park'],
    ['Globex', 'plan.txt', 'gil@globex.com', 'viewer', 'Kim Park'],
    ['Initech', 'plan.txt', 'ivy@initech.com', 'viewer', 'Kim Park'],
  ], 'not the memo shared inside the company');
  assert.deepEqual(r.companies.map((c) => [c.name, c.items, c.people]), [['Globex', 2, 1], ['Initech', 1, 1]]);
  // Globex's admin sees nothing of Acme's (it's what *their* company shares out).
  assert.deepEqual((await gil('GET', '/api/external-shares')).body.items, []);

  // The security checkup points here.
  const { checkup } = await import('../src/checkup.js');
  const orgId = q("SELECT org_id FROM users WHERE username = 'ana@acme.com'").get().org_id;
  const item = (await checkup(orgId, Date.now(), { mail: false })).find((x) => x.id === 'outside');
  assert.equal(item.title, '2 files and folders shared with people at 2 other companies');
  assert.match(item.detail, /^Globex, Initech; 1 of them they can edit\./);
  assert.equal(item.tab, 'outside');
  assert.deepEqual(item.fix, { label: 'Limit outside shares to 90 days', settings: { external_share_days: 90 } }, 'no limit yet: offered');
  q('UPDATE orgs SET external_share_days = 30 WHERE id = ?').run(orgId);
  assert.equal((await checkup(orgId, Date.now(), { mail: false })).find((x) => x.id === 'outside').fix, undefined, 'with a limit: not');
  q('UPDATE orgs SET external_share_days = NULL WHERE id = ?').run(orgId);
  // A spreadsheet of it, for an audit; admins only.
  const csv = await ana('GET', '/api/external-shares/export.csv');
  assert.match(csv.type, /text\/csv/);
  const lines = csv.text.replace(/^\ufeff/, '').trim().split('\r\n');
  assert.equal(lines[0], 'File or folder,Kind,Shared by,Their email,With,Email,Company,Access,Until (UTC),In the trash');
  assert.equal(lines.length, 4);
  assert.equal(lines[1], 'Joint project,folder,Kim Park,kim@acme.com,Gil,gil@globex.com,Globex,Can edit,,no');
  assert.equal((await kim('GET', '/api/external-shares/export.csv')).status, 403);
  // The same rows in a new spreadsheet of the admin's.
  assert.equal((await kim('POST', '/api/external-shares/sheet', {})).status, 403);
  const sheet = await ana('POST', '/api/external-shares/sheet', {});
  assert.equal(sheet.status, 201, JSON.stringify(sheet.body));
  assert.match(sheet.body.name, /^Shared outside \d{4}-\d{2}-\d{2}/);
  assert.equal(sheet.body.shares, 3);
  const cells = (await ana('GET', `/api/files/${sheet.body.id}/content`)).body.content.sheets[0].cells;
  assert.deepEqual(['A1', 'G1', 'H1'].map((k) => cells[k]), ['File or folder', 'Company', 'Access']);
  assert.deepEqual(['A2', 'C2', 'F2', 'G2', 'H2'].map((k) => cells[k]), ['Joint project', 'Kim Park', 'gil@globex.com', 'Globex', 'Can edit']);
  // Stop one: Ivy can't open the plan any more; Kim is told.
  assert.equal((await ivy('GET', `/api/files/${plan.id}/raw`)).status, 200);
  assert.equal((await ana('DELETE', `/api/external-shares/${plan.id}/${id('ivy@initech.com')}`)).status, 200);
  assert.equal((await ivy('GET', `/api/files/${plan.id}/raw`)).status, 404);
  assert.equal((await ana('DELETE', `/api/external-shares/${plan.id}/${id('ivy@initech.com')}`)).status, 404, 'gone already');
  assert.ok(q("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'An admin stopped sharing “plan.txt” outside the company'").get(id('kim@acme.com')));
  // An inside share can't be stopped this way.
  assert.equal((await ana('DELETE', `/api/external-shares/${memo.id}/${id('ana@acme.com')}`)).status, 404);

  // Stop everything with Globex.
  assert.equal((await ana('POST', '/api/external-shares/stop-company', { org_id: globex.id })).body.stopped, 2);
  assert.equal((await gil('GET', `/api/files/${folder.id}`)).status, 404);
  assert.deepEqual((await ana('GET', '/api/external-shares')).body.items, []);
  assert.equal((await ana('POST', '/api/external-shares/stop-company', { org_id: initech.id })).status, 404);
  assert.equal((await ana('GET', `/api/files/${memo.id}`)).status, 200, 'inside shares untouched');
  // In the activity log, in words.
  const log = (await ana('GET', '/api/audit?action=file')).body.entries;
  assert.ok(log.some((e) => e.label === 'Changed sharing' && e.details?.by_admin && e.details?.company));
});

test('Drive → Shared by me: your files others can open, and with whom, in words', async () => {
  const mine = async () => (await kim('GET', '/api/files?view=sharedbyme')).body.map((f) => [f.name, f.shared_with]);
  // After the admin stopped the outside shares above, only the memo (shared with Ana) is left.
  assert.deepEqual(await mine(), [['memo.txt', ['Ana Admin']]]);
  const deck = (await kim('POST', '/api/files/upload?name=deck.txt', 'deck', true)).body;
  const group = (await ana('POST', '/api/groups', { name: 'Design' })).body;
  assert.equal((await kim('PUT', `/api/files/${deck.id}/groups`, { groups: [{ group_id: group.id, role: 'viewer' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${deck.id}/company`, { role: 'viewer' })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${deck.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'viewer' }] })).status, 200);
  assert.deepEqual(await mine(), [['deck.txt', ['Everyone at Acme', 'Design (group)', 'Gil (outside)']], ['memo.txt', ['Ana Admin']]]);
  // A link for people without an account that still works is named last; gone once the link is removed.
  const link = await kim('POST', '/api/links', { file_id: deck.id });
  assert.equal(link.status, 200, JSON.stringify(link.body));
  assert.deepEqual((await mine())[0], ['deck.txt', ['Everyone at Acme', 'Design (group)', 'Gil (outside)', 'Anyone with the link']]);
  assert.deepEqual((await mine())[1], ['memo.txt', ['Ana Admin']]);
  // The row counts its working links of either kind: a file request link on a folder counts, without being named as access.
  assert.equal((await kim('GET', '/api/files?view=sharedbyme')).body.find((f) => f.name === 'deck.txt').links, 1);
  assert.equal((await kim('GET', '/api/files?view=sharedbyme')).body.find((f) => f.name === 'memo.txt').links, undefined);
  const inbox = (await kim('POST', '/api/files/folder', { name: 'Inbox for suppliers' })).body;
  assert.equal((await kim('PUT', `/api/files/${inbox.id}/company`, { role: 'viewer' })).status, 200);
  const ask = await kim('POST', '/api/links', { file_id: inbox.id, mode: 'upload' });
  assert.equal(ask.status, 200, JSON.stringify(ask.body));
  const inboxRow = (await kim('GET', '/api/files?view=sharedbyme')).body.find((f) => f.name === 'Inbox for suppliers');
  assert.deepEqual([inboxRow.shared_with, inboxRow.links], [['Everyone at Acme'], 1]);
  const inboxGone = (await kim('POST', '/api/files/unshare', { ids: [inbox.id], links: true })).body;
  assert.deepEqual([inboxGone.files, inboxGone.links], [1, 1]);
  assert.deepEqual((await kim('GET', `/api/links?file=${inbox.id}`)).body, []);
  // Stop sharing with links: true takes the link away too (said in the answer); Undo brings sharing and the same link back.
  const stopped = (await kim('POST', '/api/files/unshare', { ids: [deck.id], links: true })).body;
  assert.equal(stopped.files, 1);
  assert.equal(stopped.links, 1);
  assert.deepEqual(await mine(), [['memo.txt', ['Ana Admin']]]);
  assert.deepEqual((await kim('GET', `/api/links?file=${deck.id}`)).body, []);
  assert.equal((await kim('POST', '/api/files/unshare/undo', { undo: stopped.undo })).status, 200);
  assert.deepEqual((await kim('GET', `/api/links?file=${deck.id}`)).body.map((l) => l.token), [link.body.token]);
  assert.deepEqual((await mine())[0], ['deck.txt', ['Everyone at Acme', 'Design (group)', 'Gil (outside)', 'Anyone with the link']]);
  // Without it, the link stays (as before) and nothing is said about links.
  const kept = (await kim('POST', '/api/files/unshare', { ids: [deck.id] })).body;
  assert.equal(kept.links, undefined);
  assert.equal((await kim('GET', `/api/links?file=${deck.id}`)).body.length, 1);
  assert.equal((await kim('POST', '/api/files/unshare/undo', { undo: kept.undo })).status, 200);
  assert.equal((await kim('DELETE', `/api/links/${link.body.id}`)).status, 200);
  assert.deepEqual((await mine())[0], ['deck.txt', ['Everyone at Acme', 'Design (group)', 'Gil (outside)']]);
  // Who among the people named hasn't opened it yet, until they do.
  const waiting = async () => Object.fromEntries((await kim('GET', '/api/files?view=sharedbyme')).body.map((f) => [f.name, f.not_opened_by]));
  const memoId = (await kim('GET', '/api/files?view=sharedbyme')).body.find((f) => f.name === 'memo.txt').id;
  q('DELETE FROM file_views WHERE file_id = ?').run(memoId);
  assert.deepEqual(await waiting(), { 'deck.txt': ['Gil'], 'memo.txt': ['Ana Admin'] });
  // Several at once: only what's hers to remind about counts; a second go the same day sends nothing.
  const two = (await kim('POST', '/api/files/upload?name=two.txt', 'two', true)).body;
  const three = (await kim('POST', '/api/files/upload?name=three.txt', 'three', true)).body;
  for (const f of [two, three]) assert.equal((await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200);
  assert.deepEqual((await kim('POST', '/api/files/remind-unopened', { ids: [two.id, three.id, 'nope'], note: 'both, please' })).body, { files: 2, people: 1 });
  assert.deepEqual((await kim('POST', '/api/files/remind-unopened', { ids: [two.id, three.id] })).body, { files: 0, people: 0 });
  assert.deepEqual((await ana('POST', '/api/files/remind-unopened', { ids: [two.id] })).body, { files: 0, people: 0 }, 'not hers to remind about');
  assert.equal((await kim('POST', '/api/files/remind-unopened', { ids: [] })).status, 400);
  // Ana gets the two as one notification, naming both.
  const both = (await ana('GET', '/api/notifications')).body.items.filter((n) => /^Kim Park asks you to look at /.test(n.title));
  assert.deepEqual(both.map((n) => [n.title, n.body, n.link, (n.items || []).map((i) => i.label).sort()]), [['Kim Park asks you to look at 2 files', '“both, please”', '/drive/shared', ['three.txt', 'two.txt']]]);
  for (const f of [two, three]) assert.equal((await kim('PUT', `/api/files/${f.id}/shares`, { shares: [] })).status, 200);
  // Home's "Waiting to be opened" asks for just those, longest waiting first; nothing for someone with none.
  const home = async (c = kim) => (await c('GET', '/api/files/waiting-open')).body.map((f) => [f.name, f.not_opened_by, f.reminded_today]);
  assert.deepEqual((await home()).sort(), [['deck.txt', ['Gil'], false], ['memo.txt', ['Ana Admin'], false]]);
  assert.deepEqual(await home(ana), []);
  // Kim reminds who hasn't opened the memo: Ana is told once (not again the same day); only whoever manages the sharing can.
  const bells = async () => (await ana('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Kim Park asks you to look at “memo.txt”');
  assert.deepEqual((await kim('POST', `/api/files/${memoId}/remind-unopened`, {})).body, { reminded: ['Ana Admin'], waiting: 0 });
  assert.deepEqual((await kim('POST', `/api/files/${memoId}/remind-unopened`, {})).body, { reminded: [], waiting: 1 });
  assert.equal((await bells()).length, 1);
  // Ana's Shared with me says who asked, until she opens it.
  const asked = async () => (await ana('GET', '/api/files?view=shared')).body.find((f) => f.id === memoId).asked_by;
  assert.equal(await asked(), 'Kim Park');
  assert.equal((await ana('GET', '/api/files/shared-recently')).body.find((f) => f.id === memoId).asked_by, 'Kim Park', 'and so does Home’s Shared with you');
  assert.deepEqual((await home()).find((x) => x[0] === 'memo.txt'), ['memo.txt', ['Ana Admin'], true], 'Home then says she was reminded today');
  assert.equal((await bells())[0].body, 'You haven’t opened it yet.');
  assert.equal((await ana('POST', `/api/files/${memoId}/remind-unopened`, {})).status, 403);
  q('UPDATE shares SET reminded_at = reminded_at - 90000000 WHERE file_id = ?').run(memoId);
  assert.deepEqual((await kim('POST', `/api/files/${memoId}/remind-unopened`, { note: '  before   Thursday, please ' })).body.reminded, ['Ana Admin'], 'a day later, again; this time with a note');
  assert.equal((await bells())[0].body, '“before Thursday, please”');
  // The file's activity keeps both reminders (not the one that sent nothing).
  const acts = (await kim('GET', `/api/files/${memoId}/activity`)).body.filter((x) => x.action === 'remind');
  assert.deepEqual(acts.map((x) => [x.user_name, x.details]), [['Kim Park', { to: ['Ana Admin'], note: 'before Thursday, please' }], ['Kim Park', { to: ['Ana Admin'] }]]);
  assert.equal((await ana('GET', '/api/files?view=shared')).body.find((f) => f.id === memoId).asked_note, 'before Thursday, please');
  assert.equal((await ana('GET', `/api/files/${memoId}?open`)).status, 200);
  assert.deepEqual(await waiting(), { 'deck.txt': ['Gil'], 'memo.txt': undefined });
  assert.deepEqual((await kim('POST', `/api/files/${memoId}/remind-unopened`, {})).body, { reminded: [], waiting: 0 }, 'nobody left to remind');
  assert.equal(await asked(), undefined, 'not once she has opened it');
  assert.equal((await ana('GET', '/api/files/shared-recently')).body.find((f) => f.id === memoId).asked_by, undefined);
  assert.deepEqual((await home()).map((x) => x[0]), ['deck.txt'], 'and the memo is off Home’s list once she opened it');
  // Ana opened it after the reminder: Kim is told, once (not when Ana opens it again).
  const opened = async () => (await kim('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Ana Admin opened “memo.txt”');
  assert.deepEqual((await opened()).map((n) => [n.body, n.link]), [['After your reminder.', `/drive?preview=${memoId}`]]);
  const { sawFile } = await import('../src/routes/files.js');
  sawFile(memoId, id('ana@acme.com'), Date.now() + 3600000);
  assert.equal((await opened()).length, 1);
  // A share that has ended doesn't count; nor does what isn't yours.
  q('UPDATE shares SET expires_at = ? WHERE file_id = ?').run(Date.now() - 1000, (await kim('GET', '/api/files?view=sharedbyme')).body.find((f) => f.name === 'memo.txt').id);
  assert.deepEqual((await mine()).map((x) => x[0]), ['deck.txt']);
  assert.deepEqual((await ana('GET', '/api/files?view=sharedbyme')).body, []);
  // Open in Sheets: a row per file and who it's shared with.
  const sheet = await kim('POST', '/api/files/shared-by-me/sheet', {});
  assert.equal(sheet.status, 201, JSON.stringify(sheet.body));
  assert.match(sheet.body.name, /^Shared by me \d{4}-\d{2}-\d{2}/);
  assert.equal(sheet.body.shares, 3);
  const cells = (await kim('GET', `/api/files/${sheet.body.id}/content`)).body.content.sheets[0].cells;
  const row = (n) => ['A', 'B', 'C', 'D', 'E', 'F'].map((c) => cells[`${c}${n}`] || '');
  assert.deepEqual(row(1), ['File or folder', 'Kind', 'Shared with', 'Email', 'Who', 'Access']);
  assert.deepEqual([row(2), row(3), row(4)], [
    ['deck.txt', 'File', 'Everyone at Acme', '', 'Company', 'Can view'],
    ['deck.txt', 'File', 'Design', '', 'Group', 'Can view'],
    ['deck.txt', 'File', 'Gil', 'gil@globex.com', 'Person (outside)', 'Can view']]);
  // The last column: whether each person has opened the file (blank for the company and groups).
  assert.deepEqual([1, 2, 3, 4].map((n) => cells[`H${n}`] || ''), ['Opened', '', '', 'Not yet']);
  // Reminded: the day of the last reminder. Reminder due: when the automatic one goes to someone never reminded.
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  const gilShare = () => q('SELECT shared_at, reminded_at FROM shares WHERE file_id = ? AND user_id = ?').get(deck.id, id('gil@globex.com'));
  assert.deepEqual([cells.I1, cells.J1], ['Reminded', 'Reminder due']);
  assert.equal(String(cells.I4 || ''), gilShare().reminded_at ? day(gilShare().reminded_at) : '');
  assert.equal(cells.J4, undefined, 'no automatic reminder yet');
  const sheetCells = async () => { const s = await kim('POST', '/api/files/shared-by-me/sheet', {}); const c = (await kim('GET', `/api/files/${s.body.id}/content`)).body.content.sheets[0].cells; await kim('DELETE', `/api/files/${s.body.id}`); return c; };
  const wasReminded = gilShare().reminded_at;
  q('UPDATE shares SET reminded_at = NULL WHERE file_id = ? AND user_id = ?').run(deck.id, id('gil@globex.com'));
  assert.equal((await kim('PUT', `/api/files/${deck.id}/auto-remind`, { on: true, days: 7 })).status, 200);
  let c2 = await sheetCells();
  assert.deepEqual([String(c2.I4 || ''), String(c2.J4)], ['', day(gilShare().shared_at + 7 * 864e5)]);
  q('UPDATE shares SET reminded_at = ? WHERE file_id = ? AND user_id = ?').run(Date.now(), deck.id, id('gil@globex.com'));
  c2 = await sheetCells();
  assert.deepEqual([String(c2.I4), String(c2.J4 || '')], [day(Date.now()), ''], 'reminded: nothing more is due');
  q('UPDATE shares SET reminded_at = ? WHERE file_id = ? AND user_id = ?').run(wasReminded, deck.id, id('gil@globex.com'));
  assert.equal((await kim('PUT', `/api/files/${deck.id}/auto-remind`, { on: false })).status, 200);
  sawFile(deck.id, id('gil@globex.com'), Date.now());
  const again = await kim('POST', '/api/files/shared-by-me/sheet', {});
  assert.equal(String((await kim('GET', `/api/files/${again.body.id}/content`)).body.content.sheets[0].cells.H4), new Date().toISOString().slice(0, 10));
  await kim('DELETE', `/api/files/${again.body.id}`);
  assert.equal((await ana('POST', '/api/files/shared-by-me/sheet', {})).status, 400, 'nothing shared');
});

test('Home → Shared with you: what people shared with you directly lately, who and when', async () => {
  const recent = async (c) => (await c('GET', '/api/files/shared-recently')).body.map((f) => [f.name, f.by_name, f.role]);
  const report = (await kim('POST', '/api/files/upload?name=report.txt', 'r', true)).body;
  const sheet = (await kim('POST', '/api/files/upload?name=numbers.csv', 'n', true)).body;
  await kim('PUT', `/api/files/${report.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor' }] });
  await kim('PUT', `/api/files/${sheet.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] });
  assert.deepEqual((await recent(ana)).slice(0, 2), [['numbers.csv', 'Kim Park', 'viewer'], ['report.txt', 'Kim Park', 'editor']]);
  // What she hasn't opened since it was shared says so, until she does.
  const unopened = async () => (await ana('GET', '/api/files/shared-recently')).body.filter((f) => ['numbers.csv', 'report.txt'].includes(f.name)).map((f) => [f.name, f.unopened]);
  assert.deepEqual(await unopened(), [['numbers.csv', true], ['report.txt', true]]);
  assert.equal((await ana('GET', `/api/files/${report.id}?open`)).status, 200);
  assert.deepEqual(await unopened(), [['numbers.csv', true], ['report.txt', undefined]]);
  // Saving the sharing again (a role changed) keeps when it was first shared.
  const first = q('SELECT shared_at FROM shares WHERE file_id = ? AND user_id = ?').get(report.id, id('ana@acme.com')).shared_at;
  await new Promise((r) => setTimeout(r, 5));
  await kim('PUT', `/api/files/${report.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] });
  assert.equal(q('SELECT shared_at FROM shares WHERE file_id = ? AND user_id = ?').get(report.id, id('ana@acme.com')).shared_at, first);
  // Older than two weeks, in the trash, or no longer shared: not listed. The owner sees none of it.
  q('UPDATE shares SET shared_at = ? WHERE file_id = ?').run(Date.now() - 15 * 864e5, sheet.id);
  await kim('PUT', `/api/files/${report.id}/shares`, { shares: [] });
  assert.deepEqual((await recent(ana)).filter(([n]) => ['numbers.csv', 'report.txt'].includes(n)), []);
  assert.deepEqual(await recent(kim), []);
  // It's a Home card (in the layout list).
  const { HOME_CARDS } = await import('../src/auth.js');
  assert.ok(HOME_CARDS.includes('sharedwithyou'));
  assert.ok(HOME_CARDS.includes('waitingopen'), 'and so is Waiting to be opened');
  assert.ok(HOME_CARDS.includes('askedofyou'));
});

test('Drive → Shared with me: newest shared first, with who shared it and when', async () => {
  const a = (await kim('POST', '/api/files/upload?name=alpha.txt', 'a', true)).body;
  const z = (await kim('POST', '/api/files/upload?name=zulu.txt', 'z', true)).body;
  await kim('PUT', `/api/files/${a.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] });
  await new Promise((r) => setTimeout(r, 5));
  await kim('PUT', `/api/files/${z.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] });
  const list = (await ana('GET', '/api/files?view=shared')).body;
  assert.deepEqual(list.slice(0, 2).map((f) => [f.name, f.shared_by_name]), [['zulu.txt', 'Kim Park'], ['alpha.txt', 'Kim Park']], 'zulu shared last: first, though z comes after a');
  assert.ok(list[0].shared_at >= list[1].shared_at);
  // Older shares (no time known) come after, by name.
  q('UPDATE shares SET shared_at = NULL WHERE file_id = ?').run(z.id);
  const again = (await ana('GET', '/api/files?view=shared')).body.map((f) => f.name);
  assert.ok(again.indexOf('alpha.txt') < again.indexOf('zulu.txt'));
  // Open in Sheets: a row each, with whose it is, who shared it and your access.
  const sheet = await ana('POST', '/api/files/shared-with-me/sheet', {});
  assert.equal(sheet.status, 201, JSON.stringify(sheet.body));
  assert.match(sheet.body.name, /^Shared with me \d{4}-\d{2}-\d{2}/);
  const cells = (await ana('GET', `/api/files/${sheet.body.id}/content`)).body.content.sheets[0].cells;
  assert.deepEqual(['A1', 'C1', 'F1', 'H1'].map((k) => cells[k]), ['File or folder', 'Owner', 'Shared by', 'Your access']);
  const row = Object.keys(cells).find((k) => cells[k] === 'alpha.txt').slice(1);
  assert.deepEqual(['B', 'C', 'D', 'F', 'H'].map((c) => cells[`${c}${row}`]), ['File', 'Kim Park', 'kim@acme.com', 'Kim Park', 'Can view']);
  assert.match(cells[`G${row}`], /^\d{4}-\d{2}-\d{2}$/);
  // A share that has ended isn't listed.
  q('UPDATE shares SET expires_at = ? WHERE file_id = ? AND user_id = ?').run(Date.now() - 1000, a.id, id('ana@acme.com'));
  const later = await ana('POST', '/api/files/shared-with-me/sheet', {});
  const after = (await ana('GET', `/api/files/${later.body.id}/content`)).body.content.sheets[0].cells;
  assert.ok(!Object.values(after).includes('alpha.txt') && Object.values(after).includes('zulu.txt'));
  q('UPDATE shares SET expires_at = NULL WHERE file_id = ? AND user_id = ?').run(a.id, id('ana@acme.com'));
});

test('Remove from Shared with me: off a direct share; a group or company share stays', async () => {
  const doc = (await kim('POST', '/api/files/upload?name=minutes.txt', 'm', true)).body;
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor' }, { user_id: id('gil@globex.com'), role: 'viewer' }] });
  const shared = async () => (await ana('GET', '/api/files?view=shared')).body.find((f) => f.name === 'minutes.txt');
  assert.equal((await shared()).direct, 1);
  const r = await ana('DELETE', `/api/files/${doc.id}/my-access`);
  assert.deepEqual(r.body, { removed: true, still: null });
  assert.equal(await shared(), undefined);
  assert.equal((await ana('GET', `/api/files/${doc.id}`)).status, 404, 'no access');
  assert.equal((await gil('GET', `/api/files/${doc.id}`)).status, 200, 'others keep theirs');
  assert.equal((await ana('DELETE', `/api/files/${doc.id}/my-access`)).status, 404, 'not shared any more');
  assert.equal((await kim('DELETE', `/api/files/${doc.id}/my-access`)).status, 404, 'the owner has no share to leave');
  // Also shared with the whole company: it's still there for her, and she's told.
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor' }] });
  await kim('PUT', `/api/files/${doc.id}/company`, { role: 'viewer' });
  assert.equal((await ana('DELETE', `/api/files/${doc.id}/my-access`)).body.still, 'viewer');
  assert.ok((await shared()), 'still listed, through the company');
  assert.equal(!!(await shared()).direct, false);
});

test('Stop sharing several at once: people, groups and the whole company; only your own', async () => {
  const a = (await kim('POST', '/api/files/upload?name=u1.txt', 'a', true)).body;
  const b = (await kim('POST', '/api/files/upload?name=u2.txt', 'b', true)).body;
  const c = (await kim('POST', '/api/files/upload?name=u3.txt', 'c', true)).body; // never shared
  await kim('PUT', `/api/files/${a.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor' }] });
  const group = (await ana('GET', '/api/groups')).body.find((g) => g.name === 'Design');
  await kim('PUT', `/api/files/${b.id}/groups`, { groups: [{ group_id: group.id, role: 'viewer' }] });
  await kim('PUT', `/api/files/${b.id}/company`, { role: 'viewer' });
  const link = (await kim('POST', '/api/links', { file_id: a.id })).body;
  assert.equal((await ana('POST', '/api/files/unshare', { ids: [a.id] })).status, 404, 'not hers');
  const r = await kim('POST', '/api/files/unshare', { ids: [a.id, b.id, c.id] });
  assert.deepEqual([r.body.files, r.body.people, typeof r.body.undo], [2, 1, 'string']);
  assert.equal((await ana('GET', `/api/files/${a.id}`)).status, 404);
  assert.equal((await ana('GET', `/api/files/${b.id}`)).status, 404, 'company and group access gone too');
  assert.equal(q('SELECT COUNT(*) AS n FROM group_shares WHERE file_id = ?').get(b.id).n, 0);
  assert.equal(q('SELECT org_role FROM files WHERE id = ?').get(b.id).org_role, null);
  assert.ok(q('SELECT 1 FROM share_links WHERE id = ?').get(link.id), 'links stay');
  assert.deepEqual((await kim('GET', '/api/files?view=sharedbyme')).body.filter((f) => ['u1.txt', 'u2.txt'].includes(f.name)), []);
  assert.equal((await kim('POST', '/api/files/unshare', { ids: [] })).status, 400);
});

test('a company limit on shares with other companies: they end within its days', async () => {
  const doc = (await kim('POST', '/api/files/upload?name=limited.txt', 'l', true)).body;
  assert.equal((await ana('PATCH', '/api/orgs/current', { external_share_days: 400 })).status, 400);
  assert.equal((await ana('PATCH', '/api/orgs/current', { external_share_days: 30 })).body.external_share_days, 30);
  assert.equal((await kim('PATCH', '/api/orgs/current', { external_share_days: null })).status, 403, 'admins only');
  const now = Date.now();
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'viewer' }, { user_id: id('ana@acme.com'), role: 'editor' }] });
  const end = (u) => q('SELECT expires_at FROM shares WHERE file_id = ? AND user_id = ?').get(doc.id, id(u))?.expires_at;
  const gilEnd = end('gil@globex.com');
  assert.ok(gilEnd >= now + 30 * 864e5 - 5000 && gilEnd <= Date.now() + 30 * 864e5, 'outside: ends in 30 days');
  assert.equal(end('ana@acme.com'), null, 'inside the company: no limit');
  // A sooner end that's asked for stays; a later one is cut to the limit.
  const soon = Date.now() + 5 * 864e5;
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'viewer', expires_at: soon }] });
  assert.equal(end('gil@globex.com'), soon);
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'viewer', expires_at: Date.now() + 200 * 864e5 }] });
  assert.ok(end('gil@globex.com') <= Date.now() + 30 * 864e5);
  // Saving again without a date (a role change) keeps the end it has; it isn't pushed later each time.
  const was = end('gil@globex.com');
  await new Promise((r) => setTimeout(r, 5));
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'editor' }] });
  assert.equal(end('gil@globex.com'), was);
  await ana('PATCH', '/api/orgs/current', { external_share_days: null });
});

test('apply the limit to existing outside shares: they end within it; owners told; needs a limit', async () => {
  const old = (await kim('POST', '/api/files/upload?name=old-share.txt', 'o', true)).body;
  await kim('PUT', `/api/files/${old.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'viewer' }, { user_id: id('ana@acme.com'), role: 'viewer' }] });
  const end = (u) => q('SELECT expires_at FROM shares WHERE file_id = ? AND user_id = ?').get(old.id, id(u))?.expires_at;
  assert.equal(end('gil@globex.com'), null, 'made while there was no limit');
  assert.equal((await ana('POST', '/api/external-shares/enforce')).status, 400, 'no limit set');
  await ana('PATCH', '/api/orgs/current', { external_share_days: 7 });
  assert.equal((await kim('POST', '/api/external-shares/enforce')).status, 403);
  const r = (await ana('POST', '/api/external-shares/enforce')).body;
  assert.ok(r.changed >= 1);
  assert.ok(Math.abs(end('gil@globex.com') - (Date.now() + 7 * 864e5)) < 10000);
  assert.equal(end('ana@acme.com'), null, 'colleagues untouched');
  assert.ok(q("SELECT 1 FROM notifications WHERE user_id = ? AND title = 'Your files shared outside the company now end in 7 days'").get(id('kim@acme.com')));
  assert.equal((await ana('POST', '/api/external-shares/enforce')).body.changed, 0, 'nothing left to change');
  await ana('PATCH', '/api/orgs/current', { external_share_days: null });
});

test('a few days before someone’s access ends: they and the owner are told, once per end date', async () => {
  const { warnEndingShares, WARN_DAYS } = await import('../src/shareexpiry.js');
  const doc = (await kim('POST', '/api/files/upload?name=ending.txt', 'e', true)).body;
  const now = Date.now();
  const soon = now + 2 * 864e5, later = now + 10 * 864e5;
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer', expires_at: soon }, { user_id: id('gil@globex.com'), role: 'viewer', expires_at: later }] });
  const told = (u, like) => q('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE ?').get(id(u), like).n;
  assert.equal(WARN_DAYS, 3);
  warnEndingShares(now); // (earlier tests' shares may be warned about too)
  assert.equal(told('ana@acme.com', 'Your access to “ending.txt” ends %'), 1);
  assert.equal(told('kim@acme.com', "Ana Admin's access to “ending.txt” ends %"), 1);
  assert.equal(told('gil@globex.com', 'Your access to “ending.txt” ends %'), 0, 'not yet');
  warnEndingShares(now + 60e3);
  assert.equal(told('ana@acme.com', 'Your access to “ending.txt” ends %'), 1, 'once');
  // Given longer, then nearly up again: warned again for the new end.
  const newEnd = now + 5 * 864e5;
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer', expires_at: newEnd }, { user_id: id('gil@globex.com'), role: 'viewer', expires_at: later }] });
  warnEndingShares(now);
  assert.equal(told('ana@acme.com', 'Your access to “ending.txt” ends %'), 1, 'more than 3 days away now');
  warnEndingShares(newEnd - 864e5);
  assert.equal(told('ana@acme.com', 'Your access to “ending.txt” ends %'), 2);
  // Gil's turn comes too.
  warnEndingShares(later - 2 * 864e5);
  assert.equal(told('gil@globex.com', 'Your access to “ending.txt” ends %'), 1);
});

test('ask for longer: the owner says yes (30 more days, or within the outside limit) or no', async () => {
  const doc = (await kim('POST', '/api/files/upload?name=keep.txt', 'k', true)).body;
  const soon = Date.now() + 2 * 864e5;
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor', expires_at: soon }, { user_id: id('gil@globex.com'), role: 'viewer', expires_at: soon }] });
  const end = (u) => q('SELECT expires_at FROM shares WHERE file_id = ? AND user_id = ?').get(doc.id, id(u))?.expires_at;
  // Only with a share that ends by date.
  const other = (await kim('POST', '/api/files/upload?name=forever.txt', 'f', true)).body;
  await kim('PUT', `/api/files/${other.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] });
  assert.equal((await ana('POST', `/api/files/${other.id}/ask-longer`, {})).status, 404);
  assert.equal((await ana('POST', `/api/files/${doc.id}/ask-longer`, { message: 'Still editing it' })).status, 200);
  assert.ok(q("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'Ana Admin asks to keep “keep.txt” after %'").get(id('kim@acme.com')));
  const reqs = (await kim('GET', '/api/files/access-requests')).body.filter((r) => r.file_name === 'keep.txt');
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].longer, 1);
  assert.equal(reqs[0].ends_at, soon);
  assert.equal((await kim('POST', `/api/files/access-requests/${reqs[0].id}`, { approve: true })).status, 200);
  assert.ok(Math.abs(end('ana@acme.com') - (Date.now() + 30 * 864e5)) < 10000, '30 more days');
  assert.equal(q("SELECT role FROM shares WHERE file_id = ? AND user_id = ?").get(doc.id, id('ana@acme.com')).role, 'editor', 'same access');
  assert.ok(q("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'You can keep “keep.txt” until %'").get(id('ana@acme.com')));
  // Someone outside, with a 7-day company limit: 30 asked, 7 given.
  await ana('PATCH', '/api/orgs/current', { external_share_days: 7 });
  await gil('POST', `/api/files/${doc.id}/ask-longer`, {});
  const g = (await kim('GET', '/api/files/access-requests')).body.find((r) => r.file_name === 'keep.txt');
  await kim('POST', `/api/files/access-requests/${g.id}`, { approve: true, days: 30 });
  assert.ok(Math.abs(end('gil@globex.com') - (Date.now() + 7 * 864e5)) < 10000, 'within the limit');
  await ana('PATCH', '/api/orgs/current', { external_share_days: null });
  // No: the end stays.
  await ana('POST', `/api/files/${doc.id}/ask-longer`, {});
  const before = end('ana@acme.com');
  const n = (await kim('GET', '/api/files/access-requests')).body.find((r) => r.file_name === 'keep.txt');
  await kim('POST', `/api/files/access-requests/${n.id}`, { approve: false });
  assert.equal(end('ana@acme.com'), before);
  assert.ok(q("SELECT 1 FROM notifications WHERE user_id = ? AND title = 'Kim Park didn’t give you longer with “keep.txt”'").get(id('ana@acme.com')));
});

test('Undo Stop sharing: people (with their access and end), groups and the company come back; once, by you', async () => {
  const a = (await kim('POST', '/api/files/upload?name=undo-a.txt', 'a', true)).body;
  const end = Date.now() + 20 * 864e5;
  await kim('PUT', `/api/files/${a.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor', expires_at: end }] });
  const group = (await ana('GET', '/api/groups')).body.find((g) => g.name === 'Design');
  await kim('PUT', `/api/files/${a.id}/groups`, { groups: [{ group_id: group.id, role: 'viewer' }] });
  await kim('PUT', `/api/files/${a.id}/company`, { role: 'viewer' });
  const r = (await kim('POST', '/api/files/unshare', { ids: [a.id] })).body;
  assert.ok(r.undo);
  assert.equal((await ana('GET', `/api/files/${a.id}`)).status, 404);
  assert.equal((await ana('POST', '/api/files/unshare/undo', { undo: r.undo })).status, 404, 'not hers to undo');
  assert.deepEqual((await kim('POST', '/api/files/unshare/undo', { undo: r.undo })).body, { files: 1 });
  const s = q('SELECT direct_role, expires_at FROM shares WHERE file_id = ? AND user_id = ?').get(a.id, id('ana@acme.com'));
  assert.deepEqual([s.direct_role, s.expires_at], ['editor', end]);
  assert.equal(q('SELECT role FROM group_shares WHERE file_id = ?').get(a.id).role, 'viewer');
  assert.equal(q('SELECT org_role FROM files WHERE id = ?').get(a.id).org_role, 'viewer');
  assert.equal((await ana('GET', `/api/files/${a.id}`)).status, 200);
  assert.equal((await kim('POST', '/api/files/unshare/undo', { undo: r.undo })).status, 404, 'once');
  // Nothing was shared: nothing to undo.
  const b = (await kim('POST', '/api/files/upload?name=undo-b.txt', 'b', true)).body;
  assert.equal((await kim('POST', '/api/files/unshare', { ids: [b.id] })).body.undo, null);
});

test('Admin → Shared outside: Undo a Stop puts the shares back; once, by that admin; owners told', async () => {
  const doc = (await kim('POST', '/api/files/upload?name=undo-outside.txt', 'u', true)).body;
  const until = Date.now() + 9 * 864e5;
  await kim('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: id('gil@globex.com'), role: 'editor', expires_at: until }] });
  const orgId = q('SELECT org_id FROM users WHERE id = ?').get(id('gil@globex.com')).org_id;
  const r = (await ana('POST', '/api/external-shares/stop-company', { org_id: orgId })).body;
  assert.ok(r.stopped >= 1 && r.undo);
  assert.equal((await gil('GET', `/api/files/${doc.id}`)).status, 404);
  assert.equal((await kim('POST', '/api/external-shares/undo', { undo: r.undo })).status, 403, 'admins only');
  const back = (await ana('POST', '/api/external-shares/undo', { undo: r.undo })).body;
  assert.equal(back.restored, r.stopped);
  const s = q('SELECT direct_role, expires_at FROM shares WHERE file_id = ? AND user_id = ?').get(doc.id, id('gil@globex.com'));
  assert.deepEqual([s.direct_role, s.expires_at], ['editor', until]);
  assert.equal((await gil('GET', `/api/files/${doc.id}`)).status, 200);
  assert.ok(q("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'An admin put back sharing of %'").get(id('kim@acme.com')));
  assert.equal((await ana('POST', '/api/external-shares/undo', { undo: r.undo })).status, 404, 'once');
  // One share: the same.
  const one = (await ana('DELETE', `/api/external-shares/${doc.id}/${id('gil@globex.com')}`)).body;
  assert.equal((await ana('POST', '/api/external-shares/undo', { undo: one.undo })).body.restored, 1);
});

test('Remind about everything waiting at once (all: true): each file still due, nobody twice in a day', async () => {
  // all: true is every file of hers someone is still due a reminder about (whatever was waiting, plus two new ones).
  const due = (await kim('GET', '/api/files/waiting-open')).body.filter((f) => !f.reminded_today).length;
  const more = [];
  for (const n of ['four.txt', 'five.txt']) { const f = (await kim('POST', `/api/files/upload?name=${n}`, n, true)).body; more.push(f); assert.equal((await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200); }
  const allSent = (await kim('POST', '/api/files/remind-unopened', { all: true, note: 'all of them' })).body;
  assert.equal(allSent.files, due + 2, JSON.stringify(allSent));
  assert.ok(allSent.people >= 1);
  assert.deepEqual((await kim('POST', '/api/files/remind-unopened', { all: true })).body, { files: 0, people: 0 }, 'nobody twice in a day');
  assert.ok((await kim('GET', '/api/files/waiting-open')).body.every((f) => f.reminded_today));
  assert.equal((await kim('POST', '/api/files/remind-unopened', { all: 'yes' })).status, 400, 'all has to be true');
  const told = (await ana('GET', '/api/notifications')).body.items.filter((n) => n.body === '“all of them”');
  assert.equal(told.length, 1, 'one notification for the lot');
  assert.ok((told[0].items || []).map((i) => i.label).includes('four.txt'));
});

test('Tell me when someone opens it: the asker is told of each person’s first opening; only who manages the file can ask', async () => {
  const f = (await kim('POST', '/api/files/upload?name=tell.txt', 'tell', true)).body;
  assert.equal((await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor' }] })).status, 200);
  const tell = async (c = kim) => (await c('GET', `/api/files/${f.id}/viewers`)).body.tell_opened;
  assert.equal(await tell(), false);
  assert.equal((await ana('PUT', `/api/files/${f.id}/tell-opened`, { on: true })).status, 403, 'an editor can’t ask');
  assert.deepEqual((await kim('PUT', `/api/files/${f.id}/tell-opened`, { on: true })).body, { tell_opened: true });
  assert.deepEqual([await tell(), await tell(ana)], [true, false], 'hers, not the editor’s');
  const listed = async () => (await kim('GET', '/api/files?view=sharedbyme')).body.find((x) => x.id === f.id).telling;
  assert.equal(await listed(), true, 'Shared by me says so');
  assert.equal((await kim('GET', '/api/files?view=sharedbyme')).body.find((x) => x.id === f.id).can_tell, true);
  q('UPDATE orgs SET view_history = 0').run();
  assert.equal((await kim('GET', '/api/files?view=sharedbyme')).body.find((x) => x.id === f.id).can_tell, undefined, 'not offered with who-has-seen turned off');
  assert.equal((await kim('PUT', `/api/files/${f.id}/tell-opened`, { on: true })).status, 400);
  q('UPDATE orgs SET view_history = 1').run();
  assert.equal((await kim('PUT', `/api/files/${f.id}/tell-opened`, { on: false })).status, 200);
  assert.equal(await listed(), undefined);
  assert.equal((await kim('PUT', `/api/files/${f.id}/tell-opened`, { on: true })).status, 200);
  const bells = async () => (await kim('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Ana Admin opened “tell.txt”').map((n) => [n.body, n.link]);
  assert.equal((await kim('GET', `/api/files/${f.id}?open`)).status, 200);
  assert.deepEqual(await bells(), [], 'not about herself');
  assert.equal((await ana('GET', `/api/files/${f.id}?open`)).status, 200);
  assert.deepEqual(await bells(), [['For the first time. Everyone it’s shared with by name has now opened it.', `/drive?preview=${f.id}`]], 'she was the only one it’s shared with');
  const { sawFile } = await import('../src/routes/files.js');
  sawFile(f.id, id('ana@acme.com'), Date.now() + 3600000);
  assert.equal((await bells()).length, 1, 'only the first');
  // Off again: nothing for the next person. A reminder she sent herself gives one notification, not two.
  const g = (await kim('POST', '/api/files/upload?name=tell2.txt', 'tell2', true)).body;
  assert.equal((await kim('PUT', `/api/files/${g.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${g.id}/tell-opened`, { on: true })).status, 200);
  assert.equal((await kim('POST', `/api/files/${g.id}/remind-unopened`, {})).body.reminded.length, 1);
  assert.equal((await ana('GET', `/api/files/${g.id}?open`)).status, 200);
  assert.deepEqual((await kim('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Ana Admin opened “tell2.txt”').map((n) => n.body), ['After your reminder. Everyone it’s shared with by name has now opened it.']);
  const h = (await kim('POST', '/api/files/upload?name=tell3.txt', 'tell3', true)).body;
  assert.equal((await kim('PUT', `/api/files/${h.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${h.id}/tell-opened`, { on: true })).status, 200);
  assert.deepEqual((await kim('PUT', `/api/files/${h.id}/tell-opened`, { on: false })).body, { tell_opened: false });
  assert.equal((await ana('GET', `/api/files/${h.id}?open`)).status, 200);
  assert.equal((await kim('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Ana Admin opened “tell3.txt”').length, 0);
  // Two people's first openings close together come as one notification naming both.
  const two = (await kim('POST', '/api/files/upload?name=tell4.txt', 'tell4', true)).body;
  assert.equal((await kim('PUT', `/api/files/${two.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }, { user_id: id('gil@globex.com'), role: 'viewer' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${two.id}/tell-opened`, { on: true })).status, 200);
  assert.equal((await ana('GET', `/api/files/${two.id}?open`)).status, 200);
  assert.deepEqual((await kim('GET', '/api/notifications')).body.items.filter((n) => /opened “tell4.txt”$/.test(n.title)).map((n) => n.body), ['For the first time.'], 'Gil hasn’t yet');
  assert.equal((await gil('GET', `/api/files/${two.id}?open`)).status, 200);
  const merged = (await kim('GET', '/api/notifications')).body.items.filter((n) => /opened “tell4.txt”$/.test(n.title));
  assert.deepEqual(merged.map((n) => [n.title, n.body, (n.items || []).map((i) => i.label).sort()]), [['2 people opened “tell4.txt”', 'For the first time. Everyone it’s shared with by name has now opened it.', ['Ana Admin', 'Gil']]]);
  // Given to someone else, the file stops telling the old owner.
  assert.equal((await kim('PUT', `/api/files/${h.id}/tell-opened`, { on: true })).status, 200);
  assert.equal((await kim('POST', `/api/files/${h.id}/transfer`, { user_id: id('ana@acme.com') })).status, 200);
  assert.equal(q('SELECT tell_opened FROM files WHERE id = ?').get(h.id).tell_opened, null);
  assert.equal((await ana('GET', `/api/files/${h.id}/viewers`)).body.tell_opened, false);
  const folder = (await kim('POST', '/api/files/folder', { name: 'Tell folder' })).body;
  assert.equal((await kim('PUT', `/api/files/${folder.id}/tell-opened`, { on: true })).status, 400, 'files only');
});

test('Who has seen it: people who have the file only through a group and haven’t opened it are listed apart', async () => {
  const f = (await kim('POST', '/api/files/upload?name=grouped.txt', 'g', true)).body;
  const g = (await ana('POST', '/api/groups', { name: 'Readers' })).body;
  assert.equal((await ana('POST', '/api/users', { local: 'zed', domain: 'acme.com', name: 'Zed Reader', password: 'password123' })).status, 201);
  const zed = client();
  await zed('POST', '/api/auth/login', { username: 'zed@acme.com', password: 'password123' });
  assert.equal((await ana('PUT', `/api/groups/${g.id}/members`, { user_ids: [id('ana@acme.com'), id('zed@acme.com')] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${f.id}/groups`, { groups: [{ group_id: g.id, role: 'viewer' }] })).status, 200);
  const waiting = async () => (await kim('GET', `/api/files/${f.id}/viewers`)).body;
  assert.deepEqual((await waiting()).not_yet_groups.map((x) => [x.name, x.via]).sort(), [['Ana Admin', 'Readers'], ['Zed Reader', 'Readers']].sort());
  assert.deepEqual((await waiting()).not_yet, [], 'nobody by name');
  const inGroup = async (c = kim) => (await c('GET', `/api/files/${f.id}/groups`)).body.map((x) => [x.name, x.members, x.opened, x.counted]);
  assert.deepEqual(await inGroup(), [['Readers', 2, 0, 2]], 'the Share dialog’s group row: none of the two yet');
  assert.deepEqual(await inGroup(zed), [['Readers', 2, undefined, undefined]], 'not for a viewer');
  // Named as well, Ana moves to the named list; once she opens it she is on neither.
  assert.equal((await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200);
  assert.deepEqual([(await waiting()).not_yet.map((x) => x.name), (await waiting()).not_yet_groups.length], [['Ana Admin'], 1]);
  // Asked for, a reminder goes to the people in the group instead (Zed; Ana is named), once a day.
  assert.deepEqual((await kim('POST', `/api/files/${f.id}/remind-unopened`, { groups: true, note: 'for the group' })).body, { reminded: ['Zed Reader'], waiting: 0 });
  assert.deepEqual((await kim('POST', `/api/files/${f.id}/remind-unopened`, { groups: true })).body, { reminded: [], waiting: 1 });
  assert.deepEqual((await zed('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Kim Park asks you to look at “grouped.txt”').map((n) => n.body), ['“for the group”']);
  assert.ok((await waiting()).not_yet_groups[0].reminded_at > 0);
  const zedSees = async () => { const x = (await zed('GET', '/api/files?view=shared')).body.find((r) => r.id === f.id); return [x.asked_by, x.asked_note]; };
  assert.deepEqual(await zedSees(), ['Kim Park', 'for the group'], 'his Shared with me says who asked');
  const zedHome = async () => (await zed('GET', '/api/files/asked-of-me')).body.map((x) => [x.name, x.asked_by, x.asked_note, x.asked_at > 0]);
  assert.deepEqual(await zedHome(), [['grouped.txt', 'Kim Park', 'for the group', true]], 'and Home’s Asked of you lists it');
  assert.deepEqual((await kim('GET', '/api/files/asked-of-me')).body, [], 'nothing for the one who asked');
  assert.equal((await zed('GET', `/api/files/${f.id}?open`)).status, 200);
  assert.deepEqual(await zedSees(), [undefined, undefined], 'not once he has opened it');
  assert.deepEqual(await zedHome(), []);
  assert.deepEqual((await waiting()).not_yet_groups, []);
  assert.deepEqual(await inGroup(), [['Readers', 2, 1, 2]]);
  // Reminders stay for the people named.
  assert.deepEqual((await kim('POST', `/api/files/${f.id}/remind-unopened`, {})).body.reminded, ['Ana Admin']);
  // Ana says "not now": the ask is off her lists, Kim isn't told, and she can't be asked again today.
  const anaAsked = async () => (await ana('GET', '/api/files/asked-of-me')).body.filter((x) => x.id === f.id).length;
  assert.equal(await anaAsked(), 1);
  assert.deepEqual((await ana('DELETE', `/api/files/${f.id}/asked`)).body, { dismissed: true });
  assert.deepEqual((await ana('DELETE', `/api/files/${f.id}/asked`)).body, { dismissed: false });
  assert.equal(await anaAsked(), 0);
  assert.equal((await ana('GET', '/api/files?view=shared')).body.find((r) => r.id === f.id).asked_by, undefined);
  assert.equal((await kim('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Ana Admin opened “grouped.txt”').length, 0);
  assert.equal((await gil('DELETE', `/api/files/${f.id}/asked`)).status, 404, 'not someone who can’t open it');
  // Someone who hides their openings after being asked: opening the file still clears the ask.
  const hid = (await kim('POST', '/api/files/upload?name=hid.txt', 'h', true)).body;
  assert.equal((await kim('PUT', `/api/files/${hid.id}/shares`, { shares: [{ user_id: id('zed@acme.com'), role: 'viewer' }] })).status, 200);
  assert.equal((await kim('POST', `/api/files/${hid.id}/remind-unopened`, {})).body.reminded.length, 1);
  q('UPDATE users SET hide_views = 1 WHERE username = ?').run('zed@acme.com');
  assert.equal((await zed('GET', '/api/files/asked-of-me')).body.filter((x) => x.id === hid.id).length, 1);
  assert.equal((await zed('GET', `/api/files/${hid.id}?open`)).status, 200);
  assert.equal((await zed('GET', '/api/files/asked-of-me')).body.filter((x) => x.id === hid.id).length, 0);
  q('UPDATE users SET hide_views = 0 WHERE username = ?').run('zed@acme.com');
  // Shared with the whole company: how many of its people have opened it (not the owner; not who hides their openings).
  assert.equal((await waiting()).everyone, undefined, 'not while it isn’t');
  assert.equal((await kim('PUT', `/api/files/${f.id}/company`, { role: 'viewer' })).status, 200);
  const people = q('SELECT COUNT(*) AS n FROM users WHERE org_id = (SELECT org_id FROM users WHERE username = ?) AND disabled = 0 AND hide_views = 0 AND username != ?').get('kim@acme.com', 'kim@acme.com').n;
  assert.deepEqual((await waiting()).everyone, { counted: people, opened: 1 }, 'Zed has');
  assert.equal((await ana('GET', `/api/files/${f.id}?open`)).status, 200);
  assert.deepEqual((await waiting()).everyone, { counted: people, opened: 2 });
  q('UPDATE users SET hide_views = 1 WHERE username = ?').run('zed@acme.com');
  assert.deepEqual((await waiting()).everyone, { counted: people - 1, opened: 1 });
  q('UPDATE users SET hide_views = 0 WHERE username = ?').run('zed@acme.com');
});

test('the automatic reminder for several files at once: each keeps its days; folders and other people’s files passed over', async () => {
  const mk = async (n) => (await kim('POST', `/api/files/upload?name=${n}`, 'a', true)).body;
  const [a, b] = [await mk('many-a.txt'), await mk('many-b.txt')];
  const folder = (await kim('POST', '/api/files/folder', { name: 'many-folder' })).body;
  const hers = (await ana('POST', '/api/files/upload?name=many-ana.txt', 'a', true)).body;
  for (const f of [a, b]) assert.equal((await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${a.id}/auto-remind`, { on: true, days: 7, note: 'Please look' })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${a.id}/auto-remind`, { on: false })).status, 200);
  assert.equal((await kim('PUT', '/api/files/auto-remind', { on: true })).status, 400);
  assert.equal((await kim('PUT', '/api/files/auto-remind', { ids: [1], on: true })).status, 400);
  const ids = [a.id, b.id, folder.id, hers.id, 'nope'];
  assert.deepEqual((await kim('PUT', '/api/files/auto-remind', { ids, on: true })).body, { files: 2, ids: [a.id, b.id] }, 'with which ones, for Undo');
  const v = async (f) => { const r = (await kim('GET', `/api/files/${f.id}/viewers`)).body; return [r.auto_remind, r.auto_remind_days, r.auto_remind_note]; };
  assert.deepEqual(await v(a), [true, 7, 'Please look'], 'its own days and note');
  const rows = (await kim('GET', '/api/files?view=sharedbyme')).body;
  assert.equal(rows.find((x) => x.id === a.id).auto_note, 'Please look', 'Shared by me says what the reminder will say');
  assert.equal(rows.find((x) => x.id === b.id).auto_note, undefined);
  assert.deepEqual(await v(b), [true, 3, undefined]);
  assert.equal((await ana('GET', `/api/files/${hers.id}/viewers`)).body.auto_remind, false, 'not someone else’s file');
  assert.deepEqual((await kim('PUT', '/api/files/auto-remind', { ids, on: true })).body, { files: 0 }, 'already on');
  assert.deepEqual((await kim('PUT', '/api/files/auto-remind', { ids: [a.id], on: false })).body, { files: 1, ids: [a.id] });
  assert.deepEqual((await v(a)).slice(0, 2), [false, 7]);
  assert.deepEqual((await kim('PUT', '/api/files/auto-remind', { ids, on: false })).body, { files: 1, ids: [b.id] });
  // Taking a switch-on back (undo) leaves each file as it was: one never touched isn't marked "switched off by hand"; one that was stays so.
  const fresh = await mk('many-fresh.txt');
  assert.equal((await kim('PUT', `/api/files/${fresh.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200);
  const mark = (f) => q('SELECT auto_remind, auto_remind_off FROM files WHERE id = ?').get(f.id);
  assert.deepEqual([{ ...mark(fresh) }, mark(a).auto_remind_off], [{ auto_remind: null, auto_remind_off: null }, 1]);
  assert.equal((await kim('PUT', '/api/files/auto-remind', { ids: [fresh.id, a.id], on: true })).body.files, 2);
  assert.deepEqual((await kim('PUT', '/api/files/auto-remind', { ids: [fresh.id, a.id], on: false, undo: true })).body, { files: 2, ids: [fresh.id, a.id] });
  // Switched on when someone has already had one longer than its days: the answer says who hears within the hour.
  {
    q('UPDATE shares SET shared_at = shared_at - ?, reminded_at = NULL WHERE file_id = ?').run(4 * 864e5, b.id);
    q('DELETE FROM file_views WHERE file_id = ?').run(b.id);
    await kim('PUT', '/api/files/auto-remind', { ids: [a.id, b.id], on: false, undo: true });
    const r = (await kim('PUT', '/api/files/auto-remind', { ids: [a.id, b.id], on: true })).body;
    assert.deepEqual([r.files, r.due_now, r.due_people], [2, 1, ['Ana Admin']], 'b is on three days and four days old; a is on seven');
    assert.equal((await kim('PUT', '/api/files/auto-remind', { ids: [a.id, b.id], on: true })).body.due_now, undefined, 'nothing changed, nobody named');
    assert.equal((await kim('PUT', '/api/files/auto-remind', { ids: [a.id, b.id], on: false, undo: true })).body.due_now, undefined);
    q('UPDATE shares SET shared_at = shared_at + ? WHERE file_id = ?').run(4 * 864e5, b.id);
  }
  assert.deepEqual([{ ...mark(fresh) }, { ...mark(a) }], [{ auto_remind: null, auto_remind_off: null }, { auto_remind: null, auto_remind_off: 1 }]);
  assert.equal((await v(b))[0], false);
});

test('Remind them after three days: once, in the asker’s name, only who was never reminded and has had it that long', async () => {
  const { sendAutoReminders } = await import('../src/routes/files.js');
  const zed = client();
  await zed('POST', '/api/auth/login', { username: 'zed@acme.com', password: 'password123' });
  const f = (await kim('POST', '/api/files/upload?name=auto.txt', 'a', true)).body;
  assert.equal((await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor' }, { user_id: id('zed@acme.com'), role: 'viewer' }] })).status, 200);
  const on = async (c = kim) => (await c('GET', `/api/files/${f.id}/viewers`)).body.auto_remind;
  assert.equal(await on(), false);
  assert.equal((await ana('PUT', `/api/files/${f.id}/auto-remind`, { on: true })).status, 403, 'an editor can’t');
  const row = async () => (await kim('GET', '/api/files?view=sharedbyme')).body.find((x) => x.id === f.id).auto_days;
  assert.equal(await row(), undefined);
  assert.deepEqual((await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true })).body, { auto_remind: true, days: 3 });
  assert.equal(await row(), 3, 'Shared by me says so');
  {
    // …and when the next one goes out: three days after it was shared; a day sooner once Ana's share is dated a day back.
    const next = async () => (await kim('GET', '/api/files?view=sharedbyme')).body.find((x) => x.id === f.id).auto_next;
    assert.equal(Math.round((await next() - Date.now()) / 864e5), 3);
    q('UPDATE shares SET shared_at = shared_at - ? WHERE file_id = ? AND user_id = ?').run(864e5, f.id, id('ana@acme.com'));
    assert.equal(Math.round((await next() - Date.now()) / 864e5), 2, 'the earliest');
    q('UPDATE shares SET shared_at = shared_at + ? WHERE file_id = ? AND user_id = ?').run(864e5, f.id, id('ana@acme.com'));
    q('UPDATE shares SET reminded_at = ? WHERE file_id = ?').run(Date.now(), f.id);
    assert.equal(await next(), undefined, 'everyone reminded already: nothing more goes out');
    q('UPDATE shares SET reminded_at = NULL WHERE file_id = ?').run(f.id);
  }
  // Had it four days already: the answer says who hears within the hour (and no longer once the days are more than that).
  q('UPDATE shares SET shared_at = shared_at - ? WHERE file_id = ?').run(4 * 864e5, f.id);
  {
    const r = (await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true })).body;
    assert.deepEqual([r.due_now, r.due_people], [2, ['Ana Admin', 'Zed Reader']]);
    assert.equal((await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 7 })).body.due_now, undefined);
    assert.equal((await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: false })).body.due_now, undefined);
  }
  q('UPDATE shares SET shared_at = shared_at + ? WHERE file_id = ?').run(4 * 864e5, f.id);
  assert.deepEqual((await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 3 })).body, { auto_remind: true, days: 3 });
  // The Share dialog's list says when each person's goes out: three days after it was shared; not to the editor looking.
  const due = async (c = kim) => (await c('GET', `/api/files/${f.id}/shares`)).body.map((s) => [s.name, s.remind_at ? Math.round((s.remind_at - Date.now()) / 864e5) : null]);
  assert.deepEqual(await due(), [['Ana Admin', 3], ['Zed Reader', 3]]);
  assert.deepEqual(await due(ana), [['Ana Admin', null], ['Zed Reader', null]]);
  // Home's "Waiting to be opened" says when the next one goes out.
  const homeAt = async () => { const r = (await kim('GET', '/api/files/waiting-open')).body.find((x) => x.id === f.id); return r?.remind_at ? Math.round((r.remind_at - Date.now()) / 864e5) : null; };
  assert.equal(await homeAt(), 3);
  assert.deepEqual([await on(), await on(ana)], [true, false]);
  const told = async (c) => (await c('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Kim Park asks you to look at “auto.txt”').length;
  const before = sendAutoReminders();
  assert.deepEqual([await told(ana), await told(zed)], [0, 0], 'not on the day it was shared');
  // Three days on: Zed opened it meanwhile, so only Ana is reminded; a later run sends nothing more.
  assert.equal((await zed('GET', `/api/files/${f.id}?open`)).status, 200);
  const later = Date.now() + 3 * 864e5 + 60000;
  const heard = async () => (await kim('GET', '/api/notifications')).body.items.filter((n) => n.title === 'A reminder went out about “auto.txt”').map((n) => n.body);
  assert.deepEqual(await heard(), []);
  assert.equal(sendAutoReminders(later), 1);
  assert.deepEqual([await told(ana), await told(zed)], [1, 0]);
  assert.deepEqual(await heard(), ['To Ana Admin, who hasn’t opened it 3 days after you shared it.'], 'Kim hears it went out in her name');
  assert.equal(sendAutoReminders(later + 864e5 * 5), 0, 'only once');
  // Details can say that reminder was the automatic one; one sent by hand afterwards is not.
  const notYet = async () => (await kim('GET', `/api/files/${f.id}/viewers`)).body.not_yet.map((x) => [x.name, x.reminded_auto]);
  assert.deepEqual((await notYet()).filter((x) => x[1]), [['Ana Admin', true]], 'Ana’s was automatic');
  // The Share dialog's list says so too, for whoever still hasn't opened it; not to someone who can't see openings.
  const anaRow = async (c) => { const r = (await c('GET', `/api/files/${f.id}/shares`)).body.find((s) => s.name === 'Ana Admin'); return [r.reminded_at > 0, r.reminded_auto]; };
  assert.deepEqual(await anaRow(kim), [true, true]);
  assert.deepEqual((await kim('GET', `/api/files/${f.id}/shares`)).body.find((s) => s.name !== 'Ana Admin').reminded_at, undefined, 'the other was never reminded');
  assert.deepEqual((await kim('GET', `/api/files/${f.id}/shares`)).body.map((s) => s.remind_at), [undefined, undefined], 'reminded, or opened: nothing more is due');
  assert.equal(await homeAt(), null);
  // … and that the file reminded by itself, and when.
  const homeRow = (await kim('GET', '/api/files/waiting-open')).body.find((x) => x.id === f.id);
  assert.deepEqual([homeRow.reminded_at, homeRow.reminded_auto], [later, true]);
  assert.equal(before, 0);
  const acts = (await kim('GET', `/api/files/${f.id}/activity`)).body.filter((x) => x.action === 'remind');
  assert.deepEqual(acts.map((x) => [x.user_name, x.details]), [['Kim Park', { to: ['Ana Admin'], auto: true, days: 3 }]]);
  assert.equal((await ana('GET', '/api/files/asked-of-me')).body.filter((x) => x.id === f.id).length, 1, 'on her Asked of you');
  // Someone she reminded herself isn't reminded again by it; off: nobody is.
  const g = (await kim('POST', '/api/files/upload?name=auto2.txt', 'a', true)).body;
  assert.equal((await kim('PUT', `/api/files/${g.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${g.id}/auto-remind`, { on: true })).status, 200);
  assert.equal((await kim('POST', `/api/files/${g.id}/remind-unopened`, {})).body.reminded.length, 1);
  assert.equal(sendAutoReminders(later), 0);
  const h = (await kim('POST', '/api/files/upload?name=auto3.txt', 'a', true)).body;
  assert.equal((await kim('PUT', `/api/files/${h.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'viewer' }] })).status, 200);
  assert.equal((await kim('PUT', `/api/files/${h.id}/auto-remind`, { on: true })).status, 200);
  assert.deepEqual((await kim('PUT', `/api/files/${h.id}/auto-remind`, { on: false })).body, { auto_remind: false, days: 3 });
  assert.equal(sendAutoReminders(later), 0);
  // After a week instead: nothing at three days, one at seven. Other numbers are refused.
  assert.equal((await kim('PUT', `/api/files/${h.id}/auto-remind`, { on: true, days: 4 })).status, 400);
  assert.deepEqual((await kim('PUT', `/api/files/${h.id}/auto-remind`, { on: true, days: 7 })).body, { auto_remind: true, days: 7 });
  assert.equal((await kim('GET', `/api/files/${h.id}/viewers`)).body.auto_remind_days, 7);
  // Off and on again without saying how many: still a week.
  await kim('PUT', `/api/files/${h.id}/auto-remind`, { on: false });
  assert.deepEqual((await kim('PUT', `/api/files/${h.id}/auto-remind`, { on: true })).body, { auto_remind: true, days: 7 });
  assert.equal(sendAutoReminders(later), 0);
  assert.equal(sendAutoReminders(Date.now() + 7 * 864e5 + 60000), 1);
  assert.deepEqual((await kim('GET', `/api/files/${h.id}/activity`)).body.filter((x) => x.action === 'remind').map((x) => x.details), [{ to: ['Ana Admin'], auto: true, days: 7 }]);
  // Reminded by hand later (here: as if a day after), it is no longer marked automatic.
  q('UPDATE shares SET reminded_at = ?, reminded_auto = 1 WHERE file_id = ? AND user_id = ?').run(Date.now() - 2 * 864e5, f.id, id('ana@acme.com'));
  assert.deepEqual((await notYet()).filter((x) => x[1]), [['Ana Admin', true]]);
  assert.ok((await kim('POST', `/api/files/${f.id}/remind-unopened`, {})).body.reminded.includes('Ana Admin'));
  assert.deepEqual((await notYet()).filter((x) => x[1]), [], 'by hand since: not marked automatic');
});

test('your own default: files you share by name remind by themselves from the start', async () => {
  const anaId = id('ana@acme.com'), zedId = id('zed@acme.com');
  assert.deepEqual((await kim('GET', '/api/users/me/share-reminders')).body, { days: null });
  assert.equal((await kim('PUT', '/api/users/me/share-reminders', { days: 4 })).status, 400);
  assert.deepEqual((await kim('PUT', '/api/users/me/share-reminders', { days: 5 })).body, { days: 5 });
  assert.deepEqual((await kim('GET', '/api/users/me/share-reminders')).body, { days: 5 });
  const mk = async (name) => (await kim('POST', '/api/files/new', { kind: 'doc', name })).body;
  const state = async (id) => { const v = (await kim('GET', `/api/files/${id}/viewers`)).body; return [v.auto_remind, v.auto_remind_days]; };
  const a = await mk('default-a');
  assert.deepEqual(await state(a.id), [false, 5], 'not on until it is shared');
  assert.equal((await kim('GET', `/api/files/${a.id}/viewers`)).body.auto_remind_pending, true, 'but the Share dialog can show that it will be');
  await kim('PUT', `/api/files/${a.id}/shares`, { shares: [{ user_id: anaId, role: 'editor' }] });
  assert.deepEqual(await state(a.id), [true, 5]);
  assert.equal((await kim('GET', `/api/files/${a.id}/viewers`)).body.auto_remind_pending, undefined);
  // Unticked in the dialog before sharing: it isn't switched on then.
  const n = await mk('default-n');
  await kim('PUT', `/api/files/${n.id}/auto-remind`, { on: false });
  assert.equal((await kim('GET', `/api/files/${n.id}/viewers`)).body.auto_remind_pending, undefined);
  await kim('PUT', `/api/files/${n.id}/shares`, { shares: [{ user_id: anaId, role: 'viewer' }] });
  assert.deepEqual((await state(n.id))[0], false);
  // Switched off for this file, it stays off: when the sharing is saved again, and when someone new is added.
  await kim('PUT', `/api/files/${a.id}/auto-remind`, { on: false });
  await kim('PUT', `/api/files/${a.id}/shares`, { shares: [{ user_id: anaId, role: 'viewer' }] });
  assert.deepEqual((await state(a.id))[0], false);
  await kim('PUT', `/api/files/${a.id}/shares`, { shares: [{ user_id: anaId, role: 'viewer' }, { user_id: zedId, role: 'viewer' }] });
  assert.deepEqual((await state(a.id))[0], false, 'off by hand stays off');
  // The setting travels with a settings export: kept in it, and brought back where nothing was chosen.
  const { prefsJson, importPrefs } = await import('../src/prefsexport.js');
  assert.equal(JSON.parse(prefsJson(id('kim@acme.com'))).settings.share_remind_days, 5);
  assert.equal(importPrefs(zedId, { settings: { share_remind_days: 4 } }).added, 0, 'not a number on the list');
  assert.equal(importPrefs(zedId, { settings: { share_remind_days: 7 } }).added, 1);
  assert.equal(q('SELECT share_remind_days FROM users WHERE id = ?').get(zedId).share_remind_days, 7);
  q('UPDATE users SET share_remind_days = NULL WHERE id = ?').run(zedId);
  // An editor sharing it on doesn't set it (it is the owner's default, for the owner's files).
  const b = await mk('default-b');
  q('UPDATE users SET share_remind_days = NULL WHERE id = ?').run(id('kim@acme.com'));
  await kim('PUT', `/api/files/${b.id}/shares`, { shares: [{ user_id: anaId, role: 'editor' }] });
  assert.deepEqual((await state(b.id))[0], false, 'off again: nothing');
  await ana('PUT', '/api/users/me/share-reminders', { days: 2 });
  await ana('PUT', `/api/files/${b.id}/shares`, { shares: [{ user_id: anaId, role: 'editor' }, { user_id: zedId, role: 'viewer' }] });
  assert.deepEqual((await state(b.id))[0], false);
  await ana('PUT', '/api/users/me/share-reminders', { days: null });
  // A file that already has its own number keeps it.
  await kim('PUT', '/api/users/me/share-reminders', { days: 5 });
  const c = await mk('default-c');
  await kim('PUT', `/api/files/${c.id}/shares`, { shares: [{ user_id: anaId, role: 'viewer' }] });
  await kim('PUT', `/api/files/${c.id}/auto-remind`, { on: true, days: 14 });
  await kim('PUT', `/api/files/${c.id}/shares`, { shares: [{ user_id: anaId, role: 'viewer' }, { user_id: zedId, role: 'viewer' }] });
  assert.deepEqual(await state(c.id), [true, 14]);
  // With words of her own: files shared from then on carry them; one that has its own note keeps it.
  assert.deepEqual((await kim('PUT', '/api/users/me/share-reminders', { days: 5, note: '  a quick  look, please ' })).body, { days: 5, note: 'a quick look, please' });
  assert.deepEqual((await kim('PUT', '/api/users/me/share-reminders', { days: 3 })).body, { days: 3, note: 'a quick look, please' }, 'the words stay when the days change');
  const d = await mk('default-d');
  await kim('PUT', `/api/files/${d.id}/shares`, { shares: [{ user_id: anaId, role: 'viewer' }] });
  assert.equal((await kim('GET', `/api/files/${d.id}/viewers`)).body.auto_remind_note, 'a quick look, please');
  // The settings export has the words too; and when the reminder goes out, Ana reads them.
  assert.equal(JSON.parse(prefsJson(id('kim@acme.com'))).settings.share_remind_note, 'a quick look, please');
  const { sendAutoReminders } = await import('../src/routes/files.js');
  await ana('POST', '/api/notifications/read', { all: true });
  assert.ok(sendAutoReminders(Date.now() + 3 * 864e5 + 60000) >= 1);
  assert.equal((await ana('GET', '/api/files/asked-of-me')).body.find((x) => x.id === d.id).asked_note, 'a quick look, please');
  const e = await mk('default-e');
  await kim('PUT', `/api/files/${e.id}/auto-remind`, { on: true, note: 'page 3 only' });
  await kim('PUT', `/api/files/${e.id}/shares`, { shares: [{ user_id: anaId, role: 'viewer' }] });
  assert.equal((await kim('GET', `/api/files/${e.id}/viewers`)).body.auto_remind_note, 'page 3 only');
  assert.deepEqual((await kim('PUT', '/api/users/me/share-reminders', { days: 3, note: '' })).body, { days: 3 });
  assert.deepEqual((await kim('PUT', '/api/users/me/share-reminders', { days: null })).body, { days: null });
});

test('automatic reminders for several files at once: one notification each for the asker and for the person', async () => {
  const { sendAutoReminders } = await import('../src/routes/files.js');
  const lia = client();
  const liaId = (await ana('POST', '/api/users', { local: 'lia', domain: 'acme.com', name: 'Lia Late', password: 'password123' })).body.id;
  await lia('POST', '/api/auth/login', { username: 'lia@acme.com', password: 'password123' });
  for (const name of ['batch-a.txt', 'batch-b.txt']) {
    const f = (await kim('POST', `/api/files/upload?name=${name}`, 'a', true)).body;
    await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: liaId, role: 'viewer' }] });
    await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 1 });
  }
  for (const c of [kim, lia]) await c('POST', '/api/notifications/read', { all: true });
  assert.equal(sendAutoReminders(Date.now() + 864e5 + 60000), 2);
  const of = async (c, re) => (await c('GET', '/api/notifications')).body.items.filter((n) => re.test(n.title) && (n.items || []).some((i) => i.label === 'batch-a.txt')).map((n) => [n.title, (n.items || []).map((i) => i.label).sort()]);
  assert.deepEqual(await of(kim, /went out/), [['Reminders went out about 2 files', ['batch-a.txt', 'batch-b.txt']]]);
  assert.deepEqual((await of(lia, /asks you to look/)), [['Kim Park asks you to look at 2 files', ['batch-a.txt', 'batch-b.txt']]]);
});

test('the automatic reminder can carry a note, as one sent by hand does', async () => {
  const { sendAutoReminders } = await import('../src/routes/files.js');
  const lia = client();
  await lia('POST', '/api/auth/login', { username: 'lia@acme.com', password: 'password123' });
  const f = (await kim('POST', '/api/files/upload?name=noted.txt', 'a', true)).body;
  await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('lia@acme.com'), role: 'viewer' }] });
  assert.deepEqual((await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 1, note: '  before   Friday, please ' })).body, { auto_remind: true, days: 1, note: 'before Friday, please' });
  assert.equal((await kim('GET', `/api/files/${f.id}/viewers`)).body.auto_remind_note, 'before Friday, please');
  // Changing the days leaves the words; '' takes them away; back again for the sending.
  assert.equal((await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 2 })).body.note, 'before Friday, please');
  assert.equal((await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 1, note: '' })).body.note, undefined);
  assert.equal((await kim('GET', `/api/files/${f.id}/viewers`)).body.auto_remind_note, undefined);
  await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, note: 'before Friday, please' });
  for (const c of [kim, lia]) await c('POST', '/api/notifications/read', { all: true });
  assert.equal(sendAutoReminders(Date.now() + 864e5 + 60000), 1);
  const got = (await lia('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Kim Park asks you to look at “noted.txt”').map((n) => n.body);
  assert.deepEqual(got, ['“before Friday, please”']);
  assert.deepEqual((await kim('GET', `/api/files/${f.id}/activity`)).body.filter((x) => x.action === 'remind').map((x) => x.details), [{ to: ['Lia Late'], note: 'before Friday, please', auto: true, days: 1 }]);
  assert.equal((await lia('GET', '/api/files/asked-of-me')).body.find((x) => x.id === f.id).asked_note, 'before Friday, please', 'Asked of you shows it');
});

test('automatic reminders about several files at once: each file’s own note beside it', async () => {
  const { sendAutoReminders } = await import('../src/routes/files.js');
  const lia = client();
  await lia('POST', '/api/auth/login', { username: 'lia@acme.com', password: 'password123' });
  for (const [name, note] of [['two-a.txt', 'sign page 2'], ['two-b.txt', ''], ['two-c.txt', 'figures only']]) {
    const f = (await kim('POST', `/api/files/upload?name=${name}`, 'a', true)).body;
    await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('lia@acme.com'), role: 'viewer' }] });
    await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 1, note });
  }
  for (const c of [kim, lia]) await c('POST', '/api/notifications/read', { all: true });
  assert.equal(sendAutoReminders(Date.now() + 864e5 + 60000), 3);
  const got = (await lia('GET', '/api/notifications')).body.items.filter((n) => /asks you to look/.test(n.title) && (n.items || []).some((i) => i.label.startsWith('two-a.txt')));
  assert.deepEqual(got.map((n) => [n.title, n.body, n.items.map((i) => i.label).sort()]),
    [['Kim Park asks you to look at 3 files', 'You haven’t opened them yet.', ['two-a.txt: “sign page 2”', 'two-b.txt', 'two-c.txt: “figures only”']]]);
});

test('given to another owner, a file stops reminding in the old owner’s name and forgets their note', async () => {
  const f = (await kim('POST', '/api/files/upload?name=handover.txt', 'a', true)).body;
  await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('ana@acme.com'), role: 'editor' }, { user_id: id('lia@acme.com'), role: 'viewer' }] });
  await kim('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 1, note: 'Kim’s words' });
  assert.equal((await kim('POST', `/api/files/${f.id}/transfer`, { user_id: id('ana@acme.com') })).status, 200);
  const { sendAutoReminders } = await import('../src/routes/files.js');
  const lia = client();
  await lia('POST', '/api/auth/login', { username: 'lia@acme.com', password: 'password123' });
  await lia('POST', '/api/notifications/read', { all: true });
  sendAutoReminders(Date.now() + 864e5 + 60000);
  assert.equal((await lia('GET', '/api/files/asked-of-me')).body.some((x) => x.id === f.id), false, 'nothing goes out');
  const v = (await ana('GET', `/api/files/${f.id}/viewers`)).body;
  assert.deepEqual([v.auto_remind, v.auto_remind_note], [false, undefined]);
  // The new owner switches it on: her own, without Kim's words.
  assert.deepEqual((await ana('PUT', `/api/files/${f.id}/auto-remind`, { on: true, days: 1 })).body, { auto_remind: true, days: 1 });
  assert.equal(sendAutoReminders(Date.now() + 864e5 + 60000), 1);
  const asked = (await lia('GET', '/api/files/asked-of-me')).body.find((x) => x.id === f.id);
  assert.deepEqual([asked.asked_by, asked.asked_note], ['Ana Admin', undefined]);
});

test('your own default, also for what you already share: counted, switched on in one go; not what you switched off by hand', async () => {
  const anaId = id('ana@acme.com');
  await kim('PUT', '/api/users/me/share-reminders', { days: null });
  assert.equal((await kim('POST', '/api/users/me/share-reminders/apply', {})).status, 400, 'not with the setting off');
  const mk = async (name) => { const f = (await kim('POST', '/api/files/new', { kind: 'doc', name })).body; await kim('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: anaId, role: 'viewer' }] }); return f; };
  const a = await mk('already-a'), b = await mk('already-b'), off = await mk('already-off'), own = await mk('already-own');
  await kim('PUT', `/api/files/${off.id}/auto-remind`, { on: true });
  await kim('PUT', `/api/files/${off.id}/auto-remind`, { on: false });
  await kim('PUT', `/api/files/${own.id}/auto-remind`, { on: true, days: 14, note: 'its own' });
  const alone = (await kim('POST', '/api/files/new', { kind: 'doc', name: 'already-unshared' })).body;
  await kim('PUT', '/api/users/me/share-reminders', { days: 5, note: 'a look, please' });
  const n = (await kim('GET', '/api/users/me/share-reminders/already-shared')).body.files;
  assert.ok(n >= 2, String(n));
  // How many people would hear within the hour: nobody yet for these new ones; Ana once one of them is five days old.
  const dueNow = async () => (await kim('GET', '/api/users/me/share-reminders/already-shared')).body.due_now;
  const dueBefore = await dueNow();
  q('UPDATE shares SET shared_at = shared_at - ? WHERE file_id = ?').run(6 * 864e5, a.id);
  assert.ok(await dueNow() >= 1 && await dueNow() >= dueBefore, 'Ana is due');
  assert.ok((await kim('GET', '/api/users/me/share-reminders/already-shared')).body.due_people.includes('Ana Admin'), 'by name');
  {
    const one = (await kim('GET', '/api/users/me/share-reminders/already-shared')).body;
    assert.ok(one.due_file_names.includes('already-a') && !one.due_file_names.includes('already-b'), JSON.stringify(one));
    assert.ok(one.due_files >= 1 && one.due_file_names.length === Math.min(3, one.due_files), JSON.stringify(one));
    q('UPDATE shares SET shared_at = shared_at - ? WHERE file_id = ?').run(6 * 864e5, b.id);
    const two = (await kim('GET', '/api/users/me/share-reminders/already-shared')).body;
    q('UPDATE shares SET shared_at = shared_at + ? WHERE file_id = ?').run(6 * 864e5, b.id);
    assert.equal(two.due_files, one.due_files + 1, 'a second file, the same person or not');
  }
  q('UPDATE shares SET shared_at = shared_at - ? WHERE file_id = ?').run(6 * 864e5, b.id);
  const both = await dueNow();
  q('UPDATE shares SET shared_at = shared_at + ? WHERE file_id IN (?, ?)').run(6 * 864e5, a.id, b.id);
  assert.equal(await dueNow(), dueBefore, 'people are counted once, however many files');
  assert.ok(both >= 1);
  const applied = (await kim('POST', '/api/users/me/share-reminders/apply', {})).body;
  assert.deepEqual([applied.files, applied.ids.length, applied.ids.includes(a.id), applied.ids.includes(off.id), applied.ids.includes(own.id)], [n, n, true, false, false]);
  // Undo: they stop reminding without counting as switched off by hand, and are offered again; then done once more.
  assert.equal((await kim('POST', '/api/users/me/share-reminders/apply/undo', {})).status, 400);
  assert.deepEqual((await kim('POST', '/api/users/me/share-reminders/apply/undo', { ids: [...applied.ids, own.id, 'nope'] })).body, { files: n + 1 }, '(own was reminding in her name too, and was named)');
  await kim('PUT', `/api/files/${own.id}/auto-remind`, { on: true, days: 14, note: 'its own' });
  assert.deepEqual([(await kim('GET', `/api/files/${a.id}/viewers`)).body.auto_remind, q('SELECT auto_remind_note, auto_remind_off FROM files WHERE id = ?').get(a.id)].map((x) => (x && typeof x === 'object' ? { ...x } : x)), [false, { auto_remind_note: null, auto_remind_off: null }]);
  assert.equal((await kim('GET', '/api/users/me/share-reminders/already-shared')).body.files, n);
  assert.equal((await ana('POST', '/api/users/me/share-reminders/apply/undo', { ids: applied.ids })).body.files, 0, 'not someone else’s files');
  assert.equal((await kim('POST', '/api/users/me/share-reminders/apply', {})).body.files, n);
  const state = async (f) => { const v = (await kim('GET', `/api/files/${f.id}/viewers`)).body; return [v.auto_remind, v.auto_remind_days, v.auto_remind_note]; };
  assert.deepEqual([await state(a), await state(b)], [[true, 5, 'a look, please'], [true, 5, 'a look, please']]);
  assert.equal((await state(off))[0], false, 'switched off by hand: left alone');
  assert.deepEqual(await state(own), [true, 14, 'its own'], 'one with its own days and note keeps them');
  assert.equal((await state(alone))[0], false, 'not shared: nothing yet');
  assert.deepEqual((await kim('GET', '/api/users/me/share-reminders/already-shared')).body, { files: 0, due_now: 0 });
  assert.deepEqual((await kim('POST', '/api/users/me/share-reminders/apply', {})).body, { files: 0 });
  assert.deepEqual((await ana('GET', '/api/users/me/share-reminders/already-shared')).body.files >= 0, true);
  await kim('PUT', '/api/users/me/share-reminders', { days: null });
});
