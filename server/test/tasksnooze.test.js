// Tasks: snoozing one out of sight until a day.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-tasksnooze-'));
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
  return async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json', ...(cookie && { cookie }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const c = res.headers.get('set-cookie'); if (c) cookie = c.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

test('snoozed until a day: kept on the task, woken early, cleared when done', async () => {
  const olivia = client();
  assert.equal((await olivia('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Olivia Owner', local: 'olivia', password: 'password123' })).status, 200);
  const list = (await olivia('POST', '/api/tasks/lists', { name: 'Errands' })).body.id;
  const t = (await olivia('POST', `/api/tasks/lists/${list}/tasks`, { title: 'Renew passport' })).body;
  assert.equal(t.snoozed_until ?? null, null);
  const r = await olivia('PATCH', `/api/tasks/tasks/${t.id}`, { snoozed_until: '2027-01-04' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.snoozed_until, '2027-01-04');
  const listed = (await olivia('GET', `/api/tasks/lists/${list}/tasks`)).body;
  assert.equal((listed.tasks || listed).find((x) => x.id === t.id).snoozed_until, '2027-01-04', 'the list says so (the app keeps it out of sight)');
  assert.equal((await olivia('PATCH', `/api/tasks/tasks/${t.id}`, { snoozed_until: 'next week' })).status, 400);
  assert.equal((await olivia('PATCH', `/api/tasks/tasks/${t.id}`, { snoozed_until: '2027-02-31x' })).status, 400);
  assert.equal((await olivia('PATCH', `/api/tasks/tasks/${t.id}`, { snoozed_until: null })).body.snoozed_until, null, 'woken now');
  await olivia('PATCH', `/api/tasks/tasks/${t.id}`, { snoozed_until: '2027-01-04' });
  assert.equal((await olivia('PATCH', `/api/tasks/tasks/${t.id}`, { done: true })).body.snoozed_until, null, 'done: no longer snoozed');
});

test('snoozed tasks: not in the counts, My Day or Home’s tasks until their day', async () => {
  const olivia = client();
  assert.equal((await olivia('POST', '/api/auth/login', { username: 'olivia@acme.com', password: 'password123' })).status, 200);
  const list = (await olivia('POST', '/api/tasks/lists', { name: 'Week' })).body.id;
  const a = (await olivia('POST', `/api/tasks/lists/${list}/tasks`, { title: 'Call the bank', due: '2026-12-15', important: true })).body;
  await olivia('POST', `/api/tasks/lists/${list}/tasks`, { title: 'Pay rent', due: '2026-12-15' });
  await olivia('POST', `/api/tasks/tasks/${a.id}/myday`, { today: '2026-12-15', on: true });
  const counts = async (today) => { const r = (await olivia('GET', `/api/tasks/lists?today=${today}`)).body; return [r.lists.find((l) => l.id === list).open, r.important, r.planned]; };
  const home = async (today) => (await olivia('GET', `/api/tasks/today?today=${today}`)).body.map((t) => t.title).sort();
  const myday = async (today) => (await olivia('GET', `/api/tasks/myday?today=${today}`)).body.map((t) => t.title);
  assert.deepEqual(await counts('2026-12-15'), [2, 1, 2]);
  assert.deepEqual(await home('2026-12-15'), ['Call the bank', 'Pay rent']);
  await olivia('PATCH', `/api/tasks/tasks/${a.id}`, { snoozed_until: '2026-12-17' });
  assert.deepEqual(await counts('2026-12-15'), [1, 0, 1], 'snoozed: not counted');
  assert.deepEqual(await home('2026-12-15'), ['Pay rent']);
  assert.deepEqual(await myday('2026-12-15'), []);
  assert.deepEqual(await counts('2026-12-17'), [2, 1, 2], 'its day: back');
  assert.deepEqual(await home('2026-12-17'), ['Call the bank', 'Pay rent']);
});
