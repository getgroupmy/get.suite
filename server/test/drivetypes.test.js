// Drive storage by type: which sort each file is, and the Storage window's totals by type.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { typeOfFile, storageByType } from '../src/drivetypes.js';

test('a file’s type: Workspace files, then its type, then its name', () => {
  assert.equal(typeOfFile('doc', null, 'Plan'), 'workspace');
  assert.equal(typeOfFile('sheet', null, 'Budget'), 'workspace');
  assert.equal(typeOfFile('file', 'image/png', 'a.png'), 'pictures');
  assert.equal(typeOfFile('file', 'video/mp4', 'a'), 'videos');
  assert.equal(typeOfFile('file', 'audio/mpeg; x=1', 'a'), 'audio');
  assert.equal(typeOfFile('file', 'application/pdf', 'a'), 'pdf');
  assert.equal(typeOfFile('file', 'application/zip', 'a'), 'archives');
  assert.equal(typeOfFile('file', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a'), 'documents');
  assert.equal(typeOfFile('file', 'text/plain', 'a'), 'documents');
  assert.equal(typeOfFile('file', 'application/octet-stream', 'Holiday.JPG'), 'pictures', 'by name when the type says nothing');
  assert.equal(typeOfFile('file', '', 'notes.tar.gz'), 'archives');
  assert.equal(typeOfFile('file', 'application/octet-stream', 'thing.bin'), 'other');
});

test('totals by type, largest first, only types with something in them', () => {
  const out = storageByType([
    { kind: 'file', mime: 'image/png', name: 'a', size: 100 }, { kind: 'file', mime: 'image/jpeg', name: 'b', size: 50 },
    { kind: 'file', mime: 'application/pdf', name: 'c', size: 400 }, { kind: 'doc', name: 'd', size: 0 },
  ]);
  assert.deepEqual(out.map((t) => [t.type, t.label, t.size, t.count]), [['pdf', 'PDFs', 400, 1], ['pictures', 'Pictures', 150, 2], ['workspace', 'Docs, Sheets and Slides', 0, 1]]);
  assert.deepEqual(storageByType([]), []);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-drivetypes-'));
process.env.DATA_DIR = dir;
let server, base;
before(async () => {
  const { createApp } = await import('../src/app.js');
  server = http.createServer(createApp());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('Storage shows your files by type, not what’s in the trash', async () => {
  let cookie = '';
  const call = async (method, url, body, type = 'application/json') => {
    const res = await fetch(base + url, { method, headers: { 'x-requested-with': 'nas-workspace', 'content-type': type, ...(cookie && { cookie }) }, body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  assert.equal((await call('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Olivia Owner', local: 'olivia', password: 'password123' })).status, 200);
  assert.equal((await call('POST', '/api/auth/login', { username: 'olivia@acme.com', password: 'password123' })).status, 200);
  const before = (await call('GET', '/api/files/storage')).body.by_type;
  const sizeOf = (list, t) => list.find((x) => x.type === t)?.size || 0;
  const countOf = (list, t) => list.find((x) => x.type === t)?.count || 0;
  const up = async (name, type, n) => (await call('POST', `/api/files/upload?name=${encodeURIComponent(name)}`, Buffer.alloc(n, 1), type)).body;
  await up('photo.png', 'image/png', 3000);
  await up('report.pdf', 'application/pdf', 2000);
  const gone = await up('old.png', 'image/png', 5000);
  await call('PATCH', `/api/files/${gone.id}`, { trashed: true });
  const after = (await call('GET', '/api/files/storage')).body.by_type;
  assert.equal(sizeOf(after, 'pictures') - sizeOf(before, 'pictures'), 3000, 'the trashed picture isn’t counted');
  assert.equal(countOf(after, 'pictures') - countOf(before, 'pictures'), 1);
  assert.equal(sizeOf(after, 'pdf') - sizeOf(before, 'pdf'), 2000);
  assert.ok(after.every((t, i) => i === 0 || after[i - 1].size >= t.size), 'largest first');
  // and for the whole company, in Admin → Storage (admins only)
  const company = (await call('GET', '/api/orgs/current/storage')).body.by_type;
  assert.deepEqual([sizeOf(company, 'pictures'), sizeOf(company, 'pdf')], [sizeOf(after, 'pictures'), sizeOf(after, 'pdf')], 'Olivia is the only one with files');
});
