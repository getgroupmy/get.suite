import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-signagain-'));
const { createApp } = await import('../src/app.js');
const { q } = await import('../src/db.js');

let server, base;
test.before(async () => { server = createApp().listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
function client() {
  let cookie = '';
  return async (method, url, body, raw = false) => {
    const r = await fetch(base + url, { method, headers: { 'x-requested-with': 'nas-workspace', 'content-type': raw ? 'application/octet-stream' : 'application/json', ...(cookie && { cookie }) }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json };
  };
}
const ana = client(), anon = client();

test('a PDF sent again after a decline keeps the boxes placed last time, for the signers still on it', async () => {
  const { PDFDocument } = await import('pdf-lib');
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  for (const [local, name] of [['kim', 'Kim Park'], ['bo', 'Bo Lind']]) assert.equal((await ana('POST', '/api/users', { local, domain: 'acme.com', name, password: 'password123' })).status, 201);
  const d = await PDFDocument.create(); d.addPage([595, 842]);
  const f = (await ana('POST', '/api/files/upload?name=Offer.pdf', Buffer.from(await d.save()), true)).body;
  const box = (email, y) => ({ email, page: 0, x: 0.1, y, w: 0.3, h: 0.05 });
  const first = await ana('POST', '/api/signatures', { file_id: f.id, signers: ['kim@acme.com', 'bo@acme.com'], fields: [box('kim@acme.com', 0.1), box('bo@acme.com', 0.3)] });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.sent_again, false);
  const fieldsOf = (id) => JSON.parse(q('SELECT fields FROM sign_requests WHERE id = ?').get(id).fields || '[]').map((b) => [b.email, b.y, b.type]);
  // While it's still out, nothing can be sent again.
  assert.equal((await ana('POST', '/api/signatures', { file_id: f.id, signers: ['kim@acme.com'], again_of: first.body.id })).status, 400);
  const tok = q("SELECT token FROM sign_signers WHERE request_id = ? AND email = 'kim@acme.com'").get(first.body.id).token;
  assert.equal((await anon('POST', `/api/public/sign/${tok}/decline`, { reason: 'Wrong salary' })).status, 200);
  // Sent again to Kim alone: her box is kept, Bo's is dropped with him.
  const again = await ana('POST', '/api/signatures', { file_id: f.id, signers: ['kim@acme.com'], again_of: first.body.id });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.deepEqual(fieldsOf(again.body.id), [['kim@acme.com', 0.1, 'signature']]);
  assert.equal(again.body.boxes, 1);
  // The declined one now says a later request took its place; the new one doesn't.
  const sent = (await ana('GET', '/api/signatures')).body.sent;
  assert.deepEqual(sent.map((s) => [s.status, s.sent_again]), [['pending', false], ['declined', true]]);
  assert.equal((await ana('POST', `/api/signatures/${again.body.id}/cancel`)).status, 200);
  assert.equal((await ana('GET', '/api/signatures')).body.sent[0].sent_again, false); // a withdrawn one doesn't count
  // Boxes given anew win over the earlier ones; an again_of from another file, or a made-up one, is simply ignored.
  const fresh = await ana('POST', '/api/signatures', { file_id: f.id, signers: ['kim@acme.com'], again_of: first.body.id, fields: [box('kim@acme.com', 0.7)] });
  assert.deepEqual(fieldsOf(fresh.body.id), [['kim@acme.com', 0.7, 'signature']]);
  assert.equal((await ana('POST', `/api/signatures/${fresh.body.id}/cancel`)).status, 200);
  const other = (await ana('POST', '/api/files/upload?name=Other.pdf', Buffer.from(await d.save()), true)).body;
  const o = await ana('POST', '/api/signatures', { file_id: other.id, signers: ['kim@acme.com'], again_of: first.body.id });
  assert.equal(o.status, 201);
  assert.deepEqual(fieldsOf(o.body.id), []);
  const none = await ana('POST', '/api/signatures', { file_id: f.id, signers: ['bo@acme.com'], again_of: 'nope' });
  assert.equal(none.status, 201);
  assert.deepEqual(fieldsOf(none.body.id), []);
  // A signer swapped for someone else: the boxes placed for them go to the new person.
  const third = (await ana('POST', '/api/files/upload?name=Third.pdf', Buffer.from(await d.save()), true)).body;
  const t = await ana('POST', '/api/signatures', { file_id: third.id, signers: ['kim@acme.com', 'ana@acme.com'], fields: [box('kim@acme.com', 0.2), box('ana@acme.com', 0.4)] });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  const sw = await ana('POST', `/api/signatures/${t.body.id}/signer`, { from: 'kim@acme.com', to: 'bo@acme.com' });
  assert.equal(sw.status, 200, JSON.stringify(sw.body));
  assert.deepEqual(fieldsOf(t.body.id), [['bo@acme.com', 0.2, 'signature'], ['ana@acme.com', 0.4, 'signature']]);
  assert.deepEqual(sw.body.signers.map((g) => g.email), ['bo@acme.com', 'ana@acme.com']); // in Kim's place in the order
  const boTok = q("SELECT token FROM sign_signers WHERE request_id = ? AND email = 'bo@acme.com'").get(t.body.id).token;
  assert.equal((await anon('GET', `/api/public/sign/${boTok}`)).body.my_boxes.length, 1);
  // What you sent: the newest 50 unless more are asked for with ?limit= (at most 500).
  const row = q('SELECT * FROM sign_requests WHERE id = ?').get(first.body.id);
  for (let i = 0; i < 55; i++) q('INSERT INTO sign_requests (id, file_id, requested_by, title, message, content, hash, status, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(`old${i}`, row.file_id, row.requested_by, `Old ${i}`, '', row.content, row.hash, 'complete', 10 + i, 20 + i);
  const sentLen = async (qs) => (await ana('GET', `/api/signatures${qs}`)).body.sent.length;
  const total = Object.values((await ana('GET', '/api/signatures')).body.counts).reduce((a, b) => a + b, 0);
  assert.ok(total > 55);
  assert.equal(await sentLen(''), 50);
  assert.equal(await sentLen('?limit=500'), total);
  assert.equal(await sentLen('?limit=2'), 2);
  assert.equal(await sentLen('?limit=nope'), 50);
  assert.equal(await sentLen('?limit=500&status=complete'), 55);
});
