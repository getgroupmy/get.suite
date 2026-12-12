import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-approvalany-'));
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
const ana = client(), kim = client(), bo = client(), cy = client();
const id = (u) => q('SELECT id FROM users WHERE username = ?').get(u).id;

test('asked of several with one approval enough: the first approval settles it, a rejection still ends it', async () => {
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  for (const [c, local, name] of [[kim, 'kim', 'Kim Park'], [bo, 'bo', 'Bo Lind'], [cy, 'cy', 'Cy Day']]) {
    await ana('POST', '/api/users', { local, domain: 'acme.com', name, password: 'password123' });
    await c('POST', '/api/auth/login', { username: `${local}@acme.com`, password: 'password123' });
  }
  const [kimId, boId, cyId] = ['kim@acme.com', 'bo@acme.com', 'cy@acme.com'].map(id);
  const file = async (name) => {
    const f = (await ana('POST', `/api/files/upload?name=${name}`, 'x', true)).body;
    await ana('PUT', `/api/files/${f.id}/shares`, { shares: [kimId, boId, cyId].map((user_id) => ({ user_id, role: 'viewer' })) });
    return f;
  };
  // Asked of three, one is enough: Bo approves and it is approved; Kim and Cy are told and have nothing left to decide.
  const f = await file('any.txt');
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId, boId, cyId], any_one: true })).body;
  assert.equal(a.any_one, true);
  assert.equal((await bo('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved', comment: 'fine by me' })).body.status, 'approved');
  const done = (await ana('GET', `/api/approvals/file/${f.id}`)).body.current;
  assert.deepEqual([done.status, done.any_one], ['approved', true]);
  assert.deepEqual(done.reviewers.map((r) => [r.name, r.decision]), [['Bo Lind', 'approved'], ['Cy Day', null], ['Kim Park', null]]);
  for (const c of [kim, cy]) {
    assert.equal((await c('GET', '/api/approvals')).body.waiting.some((x) => x.id === a.id), false);
    assert.ok((await c('GET', '/api/notifications')).body.items.some((n) => n.title === '“any.txt” is approved'));
    assert.equal((await c('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 400); // finished
  }
  // A rejection still ends it at once.
  const g = await file('any-no.txt');
  const b = (await ana('POST', '/api/approvals', { file_id: g.id, reviewers: [kimId, boId], any_one: true })).body;
  assert.equal((await kim('POST', `/api/approvals/${b.id}/decide`, { decision: 'rejected', comment: 'no' })).body.status, 'rejected');
  // Without it, as before: everyone must approve. And with one reviewer it means nothing, so it isn't kept.
  const h = await file('all.txt');
  const c1 = (await ana('POST', '/api/approvals', { file_id: h.id, reviewers: [kimId, boId] })).body;
  assert.equal('any_one' in c1, false);
  assert.equal((await kim('POST', `/api/approvals/${c1.id}/decide`, { decision: 'approved' })).body.status, 'pending');
  const solo = (await ana('POST', '/api/approvals', { file_id: h.id, reviewers: [cyId], any_one: true })).body;
  assert.equal('any_one' in solo, false);
  assert.equal((await ana('POST', '/api/approvals', { file_id: h.id, reviewers: [kimId, boId], any_one: 'yes' })).body.any_one, undefined); // only true turns it on
  // The lists carry it, for whoever asked and for the reviewers.
  const i = await file('listed.txt');
  const d = (await ana('POST', '/api/approvals', { file_id: i.id, reviewers: [kimId, boId], any_one: true })).body;
  assert.equal((await ana('GET', '/api/approvals')).body.requested.find((x) => x.id === d.id).any_one, true);
  assert.equal((await kim('GET', '/api/approvals')).body.waiting.find((x) => x.id === d.id).any_one, true);
});

test('whoever asked switches a waiting request between everyone and one approval', async () => {
  const [kimId, boId, cyId] = ['kim@acme.com', 'bo@acme.com', 'cy@acme.com'].map(id);
  const f = (await ana('POST', '/api/files/upload?name=switch.txt', 'x', true)).body;
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: [kimId, boId, cyId].map((user_id) => ({ user_id, role: 'viewer' })) });
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId, boId] })).body;
  // Only whoever asked, and only true or false.
  assert.equal((await kim('POST', `/api/approvals/${a.id}/any-one`, { any_one: true })).status, 403);
  assert.equal((await ana('POST', `/api/approvals/${a.id}/any-one`, { any_one: 'yes' })).status, 400);
  // On: the reviewers are told, and it still waits.
  const on = (await ana('POST', `/api/approvals/${a.id}/any-one`, { any_one: true })).body;
  assert.deepEqual([on.any_one, on.status], [true, 'pending']);
  for (const c of [kim, bo]) assert.ok((await c('GET', '/api/notifications')).body.items.some((n) => n.title === 'Ana Admin now needs only one approval of “switch.txt”'));
  // The same again changes nothing and tells nobody twice.
  await ana('POST', `/api/approvals/${a.id}/any-one`, { any_one: true });
  assert.equal((await kim('GET', '/api/notifications')).body.items.filter((n) => n.title === 'Ana Admin now needs only one approval of “switch.txt”').length, 1);
  // Off again: everyone must approve, so Kim's approval leaves it waiting.
  const off = (await ana('POST', `/api/approvals/${a.id}/any-one`, { any_one: false })).body;
  assert.equal('any_one' in off, false);
  assert.ok((await bo('GET', '/api/notifications')).body.items.some((n) => n.title === 'Ana Admin now needs everyone to approve “switch.txt”'));
  assert.equal((await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).body.status, 'pending');
  // On with an approval already in: that settles it there and then, and Bo is told it is approved.
  const done = (await ana('POST', `/api/approvals/${a.id}/any-one`, { any_one: true })).body;
  assert.deepEqual([done.any_one, done.status], [true, 'approved']);
  assert.ok((await bo('GET', '/api/notifications')).body.items.some((n) => n.title === '“switch.txt” is approved'));
  assert.equal((await bo('GET', '/api/approvals')).body.waiting.some((x) => x.id === a.id), false);
  assert.equal((await ana('POST', `/api/approvals/${a.id}/any-one`, { any_one: false })).status, 400); // finished
  // With one reviewer there is nothing to switch on.
  const solo = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [cyId] })).body;
  assert.equal((await ana('POST', `/api/approvals/${solo.id}/any-one`, { any_one: true })).status, 400);
});
