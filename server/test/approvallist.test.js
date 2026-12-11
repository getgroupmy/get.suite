import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-approvallist-'));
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
const ana = client(), kim = client();
const id = (u) => q('SELECT id FROM users WHERE username = ?').get(u).id;

test('what you asked for can be narrowed to waiting, approved or rejected, with a count of each', async () => {
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  await ana('POST', '/api/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' });
  await kim('POST', '/api/auth/login', { username: 'kim@acme.com', password: 'password123' });
  const ask = async (name) => {
    const f = (await ana('POST', `/api/files/upload?name=${name}`, 'x', true)).body;
    assert.equal((await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: id('kim@acme.com'), role: 'viewer' }] })).status, 200);
    return (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [id('kim@acme.com')] })).body;
  };
  const [a, b, c, d, e] = [await ask('a.txt'), await ask('b.txt'), await ask('c.txt'), await ask('d.txt'), await ask('e.txt')];
  assert.equal((await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await kim('POST', `/api/approvals/${b.id}/decide`, { decision: 'rejected' })).status, 200);
  assert.equal((await kim('POST', `/api/approvals/${c.id}/decide`, { decision: 'approved' })).status, 200);
  assert.equal((await ana('POST', `/api/approvals/${e.id}/cancel`)).status, 200); // withdrawn: counted nowhere

  const all = (await ana('GET', '/api/approvals')).body;
  assert.deepEqual(all.counts, { pending: 1, approved: 2, rejected: 1 });
  assert.equal(all.requested.length, 4);
  const names = async (s) => (await ana('GET', `/api/approvals?status=${s}`)).body.requested.map((x) => x.file.name).sort();
  assert.deepEqual(await names('pending'), ['d.txt']);
  assert.deepEqual(await names('approved'), ['a.txt', 'c.txt']);
  assert.deepEqual(await names('rejected'), ['b.txt']);
  // Withdrawn ones can't be asked for, and an unknown status is everything.
  assert.equal((await names('cancelled')).length, 4);
  assert.equal((await names('nonsense')).length, 4);
  // The counts stay whole whichever is shown, and are the asker's own: Kim asked for nothing.
  assert.deepEqual((await ana('GET', '/api/approvals?status=rejected')).body.counts, { pending: 1, approved: 2, rejected: 1 });
  const hers = (await kim('GET', '/api/approvals?status=pending')).body;
  assert.deepEqual(hers.counts, { pending: 0, approved: 0, rejected: 0 });
  assert.deepEqual(hers.waiting.map((x) => x.file.name), ['d.txt']); // what waits for her is not narrowed
  assert.deepEqual(hers.requested, []);
  // A file in the Trash: its request leaves both people's lists and the counts, and comes back when it is restored.
  const dFile = d.file.id;
  assert.equal((await ana('PATCH', `/api/files/${dFile}`, { trashed: true })).status, 200);
  assert.deepEqual((await ana('GET', '/api/approvals')).body.counts, { pending: 0, approved: 2, rejected: 1 });
  assert.deepEqual(await names('pending'), []);
  assert.equal((await ana('GET', '/api/approvals')).body.requested.some((x) => x.id === d.id), false);
  assert.deepEqual((await kim('GET', '/api/approvals')).body.waiting, []);
  assert.equal((await ana('PATCH', `/api/files/${dFile}`, { trashed: false })).status, 200);
  assert.deepEqual((await kim('GET', '/api/approvals')).body.waiting.map((x) => x.file.name), ['d.txt']);
  assert.deepEqual((await ana('GET', '/api/approvals')).body.counts, { pending: 1, approved: 2, rejected: 1 });
  // A waiting request older than 50 newer ones is still found when narrowed.
  q('UPDATE approvals SET created_at = 1 WHERE id = ?').run(d.id);
  const f = (await ana('POST', '/api/files/upload?name=many.txt', 'x', true)).body;
  for (let i = 0; i < 50; i++) q("INSERT INTO approvals (id, file_id, requested_by, status, created_at) VALUES (?, ?, ?, 'approved', ?)").run(`many${i}`, f.id, id('ana@acme.com'), 1000 + i);
  assert.equal((await ana('GET', '/api/approvals')).body.requested.some((x) => x.id === d.id), false);
  assert.deepEqual(await names('pending'), ['d.txt']);
  assert.deepEqual((await ana('GET', '/api/approvals')).body.counts, { pending: 1, approved: 52, rejected: 1 });
});
