import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-approvaladd-'));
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

test('whoever asked adds another reviewer to a waiting approval: both must approve', async () => {
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  for (const [c, local, name] of [[kim, 'kim', 'Kim Park'], [bo, 'bo', 'Bo Lind'], [cy, 'cy', 'Cy Day']]) {
    await ana('POST', '/api/users', { local, domain: 'acme.com', name, password: 'password123' });
    await c('POST', '/api/auth/login', { username: `${local}@acme.com`, password: 'password123' });
  }
  const [kimId, boId, cyId, anaId] = ['kim@acme.com', 'bo@acme.com', 'cy@acme.com', 'ana@acme.com'].map(id);
  const f = (await ana('POST', '/api/files/upload?name=budget.txt', 'x', true)).body;
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }, { user_id: boId, role: 'viewer' }] });
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId], message: 'before Friday' })).body;
  const add = (who, to) => who('POST', `/api/approvals/${a.id}/reviewer`, { to, add: true });
  // Only whoever asked; not themself, someone already asked, a stranger, or someone who can't open the file.
  assert.equal((await add(kim, boId)).status, 403);
  assert.equal((await add(ana, anaId)).status, 400);
  assert.equal((await add(ana, 'nobody')).status, 400);
  const twice = await add(ana, kimId);
  assert.equal(twice.status, 400);
  assert.match(twice.body.error, /Kim Park is already one of the reviewers/);
  const closed = await add(ana, cyId);
  assert.equal(closed.status, 400);
  assert.match(closed.body.error, /Cy Day can't open this file yet/);
  // Without add (and without from) it is still the swap, which needs someone to swap.
  assert.equal((await ana('POST', `/api/approvals/${a.id}/reviewer`, { to: boId })).status, 400);
  assert.deepEqual((await ana('GET', `/api/approvals/file/${f.id}`)).body.current.reviewers.map((r) => r.name), ['Kim Park']);
  // Bo is asked as well: he is told with the message, Kim is not told anything, and she stays a reviewer.
  const kimBefore = (await kim('GET', '/api/notifications')).body.items.length;
  const done = await add(ana, boId);
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.reviewers.map((r) => [r.name, r.decision]).sort(), [['Bo Lind', null], ['Kim Park', null]]);
  const told = (await bo('GET', '/api/notifications')).body.items.find((n) => n.title === 'Ana Admin asked you to approve “budget.txt”');
  assert.equal(told.body, 'before Friday');
  assert.equal((await kim('GET', '/api/notifications')).body.items.length, kimBefore);
  assert.ok((await bo('GET', '/api/approvals')).body.waiting.some((x) => x.id === a.id));
  // Kim's approval alone no longer settles it; Bo's does.
  assert.equal((await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await ana('GET', `/api/approvals/file/${f.id}`)).body.current.status, 'pending');
  assert.equal((await bo('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await ana('GET', `/api/approvals/file/${f.id}`)).body.current.status, 'approved');
  // Finished: nobody can be added any more.
  await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }, { user_id: boId, role: 'viewer' }, { user_id: cyId, role: 'viewer' }] });
  assert.equal((await add(ana, cyId)).status, 400);
});
