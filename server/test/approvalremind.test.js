import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-approvalremind-'));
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
    return { status: r.status, body: json };
  };
}
const ana = client(), kim = client(), lee = client();
const id = (u) => q('SELECT id FROM users WHERE username = ?').get(u).id;
const c0Items = async (c) => (await c('GET', '/api/notifications')).body.items;

test('whoever asked for an approval can remind the reviewers still to decide, once a day each', async () => {
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  await ana('POST', '/api/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' });
  await ana('POST', '/api/users', { local: 'lee', domain: 'acme.com', name: 'Lee Later', password: 'password123' });
  for (const [c, u] of [[kim, 'kim@acme.com'], [lee, 'lee@acme.com']]) await c('POST', '/api/auth/login', { username: u, password: 'password123' });
  const f = (await ana('POST', '/api/files/upload?name=contract.txt', 'terms', true)).body;
  assert.equal((await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('kim@acme.com'), role: 'viewer' }, { user_id: id('lee@acme.com'), role: 'viewer' }] })).status, 200);
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [id('kim@acme.com'), id('lee@acme.com')], message: 'clause 4', due: '2030-03-01' })).body;
  const bells = async (c) => (await c('GET', '/api/notifications')).body.items.filter((n) => /is waiting for your approval/.test(n.title));
  // Not a reviewer's to send, nor an unknown one.
  assert.equal((await kim('POST', `/api/approvals/${a.id}/remind`)).status, 403);
  assert.equal((await ana('POST', '/api/approvals/nope/remind')).status, 404);
  // Kim approves first: only Lee is still to decide, so only Lee is reminded.
  assert.equal((await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 200);
  const first = (await ana('POST', `/api/approvals/${a.id}/remind`)).body;
  assert.deepEqual(first, { reminded: ['Lee Later'], already_today: 0 });
  assert.equal((await bells(kim)).length, 0);
  const got = await bells(lee);
  assert.equal(got.length, 1);
  assert.equal(got[0].title, 'Ana Admin is waiting for your approval of “contract.txt”');
  assert.equal(got[0].body, 'Needed by Fri 1 Mar 2030 · “clause 4”');
  // An uploaded file's notifications open its preview in Drive, where it can be decided.
  assert.equal((await c0Items(lee)).find((n) => /approv/.test(n.title)).link, `/drive?preview=${f.id}`);
  // The list says when; a second go the same day reminds nobody.
  const mine = (await ana('GET', '/api/approvals')).body.requested.find((x) => x.id === a.id);
  const leeRow = mine.reviewers.find((r) => r.name === 'Lee Later');
  assert.ok(Math.abs(leeRow.reminded_at - Date.now()) < 60000);
  assert.equal(mine.reviewers.find((r) => r.name === 'Kim Park').reminded_at, null);
  assert.deepEqual((await ana('POST', `/api/approvals/${a.id}/remind`)).body, { reminded: [], already_today: 1 });
  assert.equal((await bells(lee)).length, 1);
  // A day later it goes again.
  q('UPDATE approval_reviewers SET reminded_at = ? WHERE approval_id = ?').run(Date.now() - 25 * 3600e3, a.id);
  assert.deepEqual((await ana('POST', `/api/approvals/${a.id}/remind`)).body, { reminded: ['Lee Later'], already_today: 0 });
  assert.equal((await bells(lee)).length, 2);
  // What is waiting for Lee comes soonest-needed first: an overdue one, then a later one, then those with no day.
  for (const [name, due] of [['later.txt', '2099-01-01'], ['overdue.txt', '2020-01-01']]) {
    const f = (await ana('POST', `/api/files/upload?name=${name}`, 'x', true)).body;
    await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('lee@acme.com'), role: 'viewer' }] });
    assert.equal((await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [id('lee@acme.com')], due })).status, 201);
  }
  const order = (await lee('GET', '/api/approvals')).body.waiting;
  assert.equal(order.length, 3);
  assert.deepEqual(order.map((x) => x.due), [...order.map((x) => x.due)].sort());
  assert.equal(order[0].file.name, 'overdue.txt');
  assert.ok(order.findIndex((x) => x.file.name === 'later.txt') > 0);
  // Once it is decided there is nothing to remind about.
  assert.equal((await lee('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await ana('POST', `/api/approvals/${a.id}/remind`)).status, 400);
});

test('before asking, the check says which reviewers cannot open the file yet and whether the asker could share it', async () => {
  const f = (await ana('POST', '/api/files/upload?name=unshared.txt', 'x', true)).body;
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('kim@acme.com'), role: 'editor' }] });
  const both = [id('kim@acme.com'), id('lee@acme.com')];
  assert.deepEqual((await ana('POST', '/api/approvals/check', { file_id: f.id, reviewers: both })).body, { cant_open: [{ id: id('lee@acme.com'), name: 'Lee Later' }], can_share: true });
  // Kim can edit, so she may ask too, but the file isn't hers to share.
  assert.deepEqual((await kim('POST', '/api/approvals/check', { file_id: f.id, reviewers: [id('lee@acme.com'), id('ana@acme.com')] })).body, { cant_open: [{ id: id('lee@acme.com'), name: 'Lee Later' }], can_share: false });
  // Lee can't open it at all; nothing is created by checking.
  assert.equal((await lee('POST', '/api/approvals/check', { file_id: f.id, reviewers: both })).status, 404);
  assert.equal((await ana('GET', `/api/approvals/file/${f.id}`)).body.current, null);
  // Shared, the check comes back clear.
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: both.map((user_id) => ({ user_id, role: 'viewer' })) });
  assert.deepEqual((await ana('POST', '/api/approvals/check', { file_id: f.id, reviewers: both })).body.cant_open, []);
});

test('whoever asked can move the day a waiting request is needed by; those still to decide are told', async () => {
  const f = (await ana('POST', '/api/files/upload?name=dated.txt', 'x', true)).body;
  const both = [id('kim@acme.com'), id('lee@acme.com')];
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: both.map((user_id) => ({ user_id, role: 'viewer' })) });
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: both, due: '2030-03-01' })).body;
  await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' });
  const bells = async (c) => (await c('GET', '/api/notifications')).body.items;
  const before = (await bells(lee)).length;
  assert.equal((await kim('POST', `/api/approvals/${a.id}/due`, { due: '2030-04-01' })).status, 403);
  assert.equal((await ana('POST', `/api/approvals/${a.id}/due`, { due: 'April' })).status, 400);
  // Only Lee, who hasn't decided, is told.
  assert.deepEqual((await ana('POST', `/api/approvals/${a.id}/due`, { due: '2030-04-01' })).body, { due: '2030-04-01', told: ['Lee Later'] });
  const told = await bells(lee);
  assert.equal(told.length, before + 1);
  assert.ok(told.some((n) => n.title === 'Ana Admin now needs your approval of “dated.txt” by Mon 1 Apr 2030' && n.body === 'It was Fri 1 Mar 2030'), JSON.stringify(told.map((n) => n.title)));
  assert.equal((await lee('GET', '/api/approvals')).body.waiting.find((x) => x.id === a.id).due, '2030-04-01');
  // The same day again tells nobody; none at all is allowed.
  assert.deepEqual((await ana('POST', `/api/approvals/${a.id}/due`, { due: '2030-04-01' })).body, { due: '2030-04-01', told: [] });
  assert.equal((await bells(lee)).length, before + 1);
  assert.deepEqual((await ana('POST', `/api/approvals/${a.id}/due`, { due: null })).body, { due: null, told: ['Lee Later'] });
  // Decided, it can't move.
  await lee('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' });
  assert.equal((await ana('POST', `/api/approvals/${a.id}/due`, { due: '2030-05-01' })).status, 400);
});

test('when the needed-by day comes, the reviewers still to decide and whoever asked are told once, by itself', async () => {
  const { nudgeDueApprovals, dayWords } = await import('../src/routes/approvals.js');
  assert.equal(dayWords('2030-04-01', Date.UTC(2030, 0, 1)), 'Mon 1 Apr');
  const items = async (c) => (await c('GET', '/api/notifications')).body.items;
  const f = (await ana('POST', '/api/files/upload?name=today.txt', 'x', true)).body;
  const both = [id('kim@acme.com'), id('lee@acme.com')];
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: both.map((user_id) => ({ user_id, role: 'viewer' })) });
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: both, message: 'before the call', due: '2031-06-10' })).body;
  await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' });
  // The day before: nothing.
  const dayBefore = Date.UTC(2031, 5, 9, 12), theDay = Date.UTC(2031, 5, 10, 0, 1);
  const count = async (c, re) => (await items(c)).filter((n) => re.test(n.title)).length;
  nudgeDueApprovals(dayBefore);
  assert.equal(await count(lee, /today\.txt” needs your approval today/), 0);
  // On the day: Lee (still to decide) and Ana are told; Kim, who approved, isn't. Only once.
  nudgeDueApprovals(theDay); nudgeDueApprovals(theDay + 3600e3);
  const forLee = (await items(lee)).filter((n) => n.title === '“today.txt” needs your approval today');
  assert.equal(forLee.length, 1);
  assert.equal(forLee[0].body, 'Ana Admin asked · “before the call”');
  assert.equal(await count(kim, /today\.txt” needs your approval/), 0);
  const forAna = (await items(ana)).filter((n) => n.title === '“today.txt” is still waiting for approval, needed today');
  assert.equal(forAna.length, 1);
  assert.match(forAna[0].body, /^Waiting for Lee Later\./);
  // It counts as today's reminder, so Ana's Remind leaves Lee alone until tomorrow.
  q('UPDATE approval_reviewers SET reminded_at = ? WHERE approval_id = ? AND reminded_at IS NOT NULL').run(Date.now(), a.id);
  assert.deepEqual((await ana('POST', `/api/approvals/${a.id}/remind`)).body, { reminded: [], already_today: 1 });
  // Moved to a later day, that day tells again; an overdue one found late says which day it was.
  await ana('POST', `/api/approvals/${a.id}/due`, { due: '2031-06-20' });
  nudgeDueApprovals(theDay + 2 * 864e5);
  assert.equal(await count(lee, /today\.txt” need(s|ed) your approval/), 1);
  q('UPDATE approval_reviewers SET reminded_at = NULL WHERE approval_id = ?').run(a.id);
  nudgeDueApprovals(Date.UTC(2031, 5, 23, 9));
  assert.equal(await count(lee, /^“today\.txt” needed your approval by Fri 20 Jun$/), 1);
  // Decided, nothing more.
  await lee('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' });
  // Asked today for today, or moved to today: they were just told, so the day's own notice stays away.
  const now = new Date().toISOString().slice(0, 10);
  const b = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: both, due: now })).body;
  nudgeDueApprovals();
  await ana('POST', `/api/approvals/${b.id}/due`, { due: '2031-08-01' });
  await ana('POST', `/api/approvals/${b.id}/due`, { due: now });
  nudgeDueApprovals();
  assert.equal(await count(lee, /today\.txt” need(s|ed) your approval/), 2);
  assert.equal(await count(ana, /today\.txt” is still waiting/), 2);
  await ana('POST', '/api/approvals', { file_id: f.id, reviewers: both, due: '2031-07-01' });
  await kim('POST', `/api/approvals/${(await kim('GET', '/api/approvals')).body.waiting.find((x) => x.file.name === 'today.txt').id}/decide`, { decision: 'rejected' });
  nudgeDueApprovals(Date.UTC(2031, 6, 2));
  assert.equal(await count(lee, /today\.txt” need(s|ed) your approval/), 2);
});

test('Drive lists say where each file stands: waiting, approved, rejected, changed since approved', async () => {
  const f = (await ana('POST', '/api/files/upload?name=status.txt', 'one', true)).body;
  const plain = (await ana('POST', '/api/files/upload?name=never-asked.txt', 'x', true)).body;
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('kim@acme.com'), role: 'viewer' }] });
  const row = async (c = ana, view = 'mine') => (await c('GET', `/api/files?view=${view}`)).body.find((x) => x.id === f.id);
  assert.equal((await row()).approval, null);
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [id('kim@acme.com')] })).body;
  assert.equal((await row()).approval, 'pending');
  assert.equal((await row(kim, 'shared')).approval, 'pending');
  await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' });
  assert.deepEqual([(await row()).approval, !!(await row()).approval_changed], ['approved', false]);
  // Edited afterwards.
  q('UPDATE files SET updated_at = ? WHERE id = ?').run(Date.now() + 5000, f.id);
  assert.deepEqual([(await row()).approval, !!(await row()).approval_changed], ['approved', true]);
  // Asked again and withdrawn: the earlier outcome shows again; rejected says so; one file does not colour another.
  const b = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [id('kim@acme.com')] })).body;
  await ana('POST', `/api/approvals/${b.id}/cancel`);
  assert.equal((await row()).approval, 'approved');
  const c = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [id('kim@acme.com')] })).body;
  await kim('POST', `/api/approvals/${c.id}/decide`, { decision: 'rejected' });
  assert.deepEqual([(await row()).approval, !!(await row()).approval_changed], ['rejected', false]);
  assert.equal((await ana('GET', '/api/files?view=mine')).body.find((x) => x.id === plain.id).approval, null);
  assert.equal((await ana('GET', `/api/files/${f.id}`)).body.approval, 'rejected');
  // The file's history keeps every request, newest first, the withdrawn one too, with who decided what.
  const hist = (await ana('GET', `/api/approvals/file/${f.id}`)).body.history;
  assert.deepEqual(hist.map((x) => x.status), ['rejected', 'cancelled', 'approved']);
  assert.deepEqual(hist[0].reviewers.map((r) => [r.name, r.decision]), [['Kim Park', 'rejected']]);
  assert.equal(hist[2].requested_by.name, 'Ana Admin');
  // Search filters by it, with or without words; Kim finds it too; a bad value is refused.
  const found = async (c, qs) => (await c('GET', `/api/files?view=search&${qs}`)).body.map((x) => x.name);
  assert.deepEqual(await found(ana, 'q=status&approval=rejected'), ['status.txt']);
  assert.deepEqual(await found(ana, 'q=status&approval=approved'), []);
  assert.ok((await found(ana, 'q=&approval=rejected')).includes('status.txt'));
  assert.equal((await found(ana, 'q=&approval=rejected')).includes('never-asked.txt'), false);
  assert.deepEqual(await found(kim, 'q=status&approval=rejected'), ['status.txt']);
  assert.equal((await ana('GET', '/api/files?view=search&q=&approval=maybe')).status, 400);
});

test('a file changed after it was approved: whoever asked and the approvers are told once, not whoever changed it', async () => {
  const { tellChangedAfterApproval } = await import('../src/routes/approvals.js');
  const titles = async (c) => (await c('GET', '/api/notifications')).body.items.filter((n) => n.title === '“moved-on.txt” was changed after it was approved');
  const f = (await ana('POST', '/api/files/upload?name=moved-on.txt', 'v1', true)).body;
  const both = [id('kim@acme.com'), id('lee@acme.com')];
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: both.map((user_id) => ({ user_id, role: 'editor' })) });
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: both })).body;
  await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' });
  // Still waiting for Lee: an edit now tells nobody.
  q('UPDATE files SET updated_at = ?, updated_by = ? WHERE id = ?').run(Date.now() + 1000, id('kim@acme.com'), f.id);
  tellChangedAfterApproval();
  assert.equal((await titles(ana)).length, 0);
  await lee('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' });
  q('UPDATE files SET updated_at = ? WHERE id = ?').run(Date.now() - 1000, f.id);
  tellChangedAfterApproval();
  assert.equal((await titles(ana)).length, 0, 'not changed since');
  // Kim edits it: Ana and Lee are told, Kim isn't; a second edit says nothing more.
  q('UPDATE files SET updated_at = ?, updated_by = ? WHERE id = ?').run(Date.now() + 5000, id('kim@acme.com'), f.id);
  assert.ok(tellChangedAfterApproval() >= 1);
  q('UPDATE files SET updated_at = ? WHERE id = ?').run(Date.now() + 9000, f.id);
  tellChangedAfterApproval();
  const forAna = await titles(ana);
  assert.equal(forAna.length, 1);
  assert.equal(forAna[0].body, 'Kim Park edited it. Whoever asked can ask for approval again.');
  assert.equal(forAna[0].link, `/drive?preview=${f.id}`);
  assert.equal((await titles(lee)).length, 1);
  assert.equal((await titles(kim)).length, 0);
  // Asked again and approved again, a later edit tells again (it is a new approval).
  const b = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [id('lee@acme.com')] })).body;
  tellChangedAfterApproval();
  assert.equal((await titles(ana)).length, 1, 'waiting again: the old approval no longer speaks');
  await lee('POST', `/api/approvals/${b.id}/decide`, { decision: 'approved' });
  q('UPDATE files SET updated_at = ?, updated_by = ? WHERE id = ?').run(Date.now() + 20000, id('ana@acme.com'), f.id);
  tellChangedAfterApproval();
  assert.equal((await titles(lee)).length, 2);
  assert.equal((await titles(ana)).length, 1, 'her own edit');
});
