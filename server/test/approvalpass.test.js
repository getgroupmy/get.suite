import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-approvalpass-'));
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

test('a reviewer passes an approval on to a colleague who can open the file', async () => {
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  for (const [c, local, name] of [[kim, 'kim', 'Kim Park'], [bo, 'bo', 'Bo Lind'], [cy, 'cy', 'Cy Day']]) {
    await ana('POST', '/api/users', { local, domain: 'acme.com', name, password: 'password123' });
    await c('POST', '/api/auth/login', { username: `${local}@acme.com`, password: 'password123' });
  }
  const [kimId, boId, cyId, anaId] = ['kim@acme.com', 'bo@acme.com', 'cy@acme.com', 'ana@acme.com'].map(id);
  const f = (await ana('POST', '/api/files/upload?name=budget.txt', 'x', true)).body;
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }, { user_id: boId, role: 'viewer' }] });
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId], message: 'before Friday' })).body;
  const pass = (who, to, note) => who('POST', `/api/approvals/${a.id}/pass`, { to, note });
  // Only a reviewer still to decide can; not to themself, whoever asked, someone who can't open it, or nobody.
  assert.equal((await bo('POST', `/api/approvals/${a.id}/pass`, { to: cyId })).status, 403);
  assert.equal((await ana('POST', `/api/approvals/${a.id}/pass`, { to: boId })).status, 403);
  assert.equal((await kim('POST', '/api/approvals/nope/pass', { to: boId })).status, 404);
  assert.equal((await pass(kim, kimId)).status, 400);
  assert.equal((await pass(kim, 'nobody')).status, 400);
  const toAsker = await pass(kim, anaId);
  assert.equal(toAsker.status, 400);
  assert.match(toAsker.body.error, /Ana Admin asked for it/);
  const cant = await pass(kim, cyId);
  assert.equal(cant.status, 400);
  assert.match(cant.body.error, /Cy Day can’t open this file\. Ask Ana Admin to share it/);
  assert.deepEqual((await kim('GET', '/api/approvals')).body.waiting.map((x) => x.id), [a.id], 'nothing changed by the refusals');
  // Who she could pass it to: Bo, who can open it. Not Ana (she asked), not herself, not Cy (it isn't shared with him: counted).
  const whom = await kim('GET', `/api/approvals/${a.id}/pass-to`);
  assert.equal(whom.status, 200);
  assert.deepEqual(whom.body, { people: [{ id: boId, name: 'Bo Lind' }], cant_open: 1 });
  assert.equal((await bo('GET', `/api/approvals/${a.id}/pass-to`)).status, 403, 'only a reviewer');
  assert.equal((await kim('GET', '/api/approvals/nope/pass-to')).status, 404);
  // Passed to Bo: he is asked in her place, with her note; Ana is told; Kim's list lets go of it.
  const done = await pass(kim, boId, 'I am out until the 20th');
  assert.equal(done.status, 200);
  assert.deepEqual(done.body, { ok: true, passed_to: 'Bo Lind' });
  assert.deepEqual((await kim('GET', '/api/approvals')).body.waiting, []);
  assert.deepEqual((await bo('GET', '/api/approvals')).body.waiting.map((x) => x.id), [a.id]);
  const mine = (await ana('GET', '/api/approvals')).body.requested.find((x) => x.id === a.id);
  assert.deepEqual(mine.reviewers.map((r) => [r.name, r.decision, r.passed_by]), [['Bo Lind', null, 'Kim Park']]); // and who handed it to him
  const boBell = (await bo('GET', '/api/notifications')).body.items.find((n) => n.title === 'Kim Park passed you Ana Admin’s request to approve “budget.txt”');
  assert.equal(boBell.body, 'I am out until the 20th');
  const anaBell = (await ana('GET', '/api/notifications')).body.items.find((n) => n.title === 'Kim Park passed your approval of “budget.txt” to Bo Lind');
  assert.equal(anaBell.body, 'I am out until the 20th');
  assert.ok(JSON.stringify((await ana('GET', `/api/files/${f.id}/activity`)).body).includes('"passed":"Bo Lind"'));
  // Kim is out of it now; Bo decides, and that finishes it.
  assert.equal((await pass(kim, cyId)).status, 403);
  assert.equal((await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 403);
  assert.equal((await bo('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await ana('GET', '/api/approvals')).body.requested.find((x) => x.id === a.id).status, 'approved');
  assert.equal((await pass(bo, kimId)).status, 400, 'finished');
});

test('with two reviewers: not to the other one, and not once you have decided', async () => {
  const [kimId, boId, cyId] = ['kim@acme.com', 'bo@acme.com', 'cy@acme.com'].map(id);
  const f = (await ana('POST', '/api/files/upload?name=plan.txt', 'x', true)).body;
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }, { user_id: boId, role: 'viewer' }, { user_id: cyId, role: 'viewer' }] });
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId, boId] })).body;
  const already = await kim('POST', `/api/approvals/${a.id}/pass`, { to: boId });
  assert.equal(already.status, 400);
  assert.match(already.body.error, /Bo Lind is already one of the reviewers/);
  assert.equal((await bo('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await bo('POST', `/api/approvals/${a.id}/pass`, { to: cyId })).status, 400, 'decided: not his to pass any more');
  // Kim passes hers with no note: Cy's notification falls back to nothing odd, and Bo's approval stays.
  assert.equal((await kim('POST', `/api/approvals/${a.id}/pass`, { to: cyId })).status, 200);
  const now = (await ana('GET', '/api/approvals')).body.requested.find((x) => x.id === a.id);
  assert.deepEqual(now.reviewers.map((r) => [r.name, r.decision, r.passed_by]), [['Bo Lind', 'approved', undefined], ['Cy Day', null, 'Kim Park']]);
  // Whoever asked puts someone else in Cy's place: that one was asked by them, not passed on.
  assert.equal((await ana('POST', `/api/approvals/${a.id}/reviewer`, { from: cyId, to: kimId })).status, 200);
  assert.equal('passed_by' in (await ana('GET', '/api/approvals')).body.requested.find((x) => x.id === a.id).reviewers.find((r) => r.name === 'Kim Park'), false);
  assert.equal((await kim('POST', `/api/approvals/${a.id}/pass`, { to: cyId })).status, 200);
  assert.equal(now.status, 'pending');
  // In the Trash it is set aside.
  assert.equal((await ana('PATCH', `/api/files/${f.id}`, { trashed: true })).status, 200);
  assert.equal((await cy('POST', `/api/approvals/${a.id}/pass`, { to: kimId })).status, 400);
});
