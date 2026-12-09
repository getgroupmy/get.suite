// Comments on a line of a text file in Drive: the comment keeps { line, text } so the viewer can follow the line.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-linecomm-'));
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
  return async (method, url, body, raw) => {
    const res = await fetch(base + url, { method, headers: { 'x-requested-with': 'nas-workspace', ...(raw ? {} : { 'content-type': 'application/json' }), ...(cookie && { cookie }) }, body: raw || (body === undefined ? undefined : JSON.stringify(body)) });
    const c = res.headers.get('set-cookie'); if (c) cookie = c.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}


test('a comment on a line of a text file keeps the line’s number and how it read', async () => {
  const ann = client();
  assert.equal((await ann('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ann Owner', local: 'ann', password: 'password123' })).status, 200);
  const benId = (await ann('POST', '/api/users', { local: 'ben', domain: 'acme.com', name: 'Ben Member', password: 'password123' })).body.id;
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const f = (await ann('POST', '/api/files/upload?name=report.py', null, Buffer.from('a = 1\n  b = 2  \nprint(a + b)\n'))).body;
  const c = await ann('POST', `/api/comments/${f.id}`, { body: 'Why 2?', anchor: { line: 2, text: '  b = 2  ', x: 5, junk: true } });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.deepEqual(c.body.comment.anchor, { line: 2, text: '  b = 2  ' }, 'the text is kept as it was, spaces included, and nothing else');
  // Listed with its place; a reply joins the thread.
  assert.equal((await ann('POST', `/api/comments/${f.id}`, { body: 'It was 3 before', thread_id: c.body.comment.id })).status, 201);
  const list = (await ann('GET', `/api/comments/${f.id}`)).body;
  assert.deepEqual(list.find((x) => x.id === c.body.comment.id).anchor, { line: 2, text: '  b = 2  ' });
  // Long lines are kept by their start; a line with no text given is kept as empty.
  const long = (await ann('POST', `/api/comments/${f.id}`, { body: 'Long', anchor: { line: 3, text: 'x'.repeat(900) } })).body.comment;
  assert.equal(long.anchor.text.length, 300);
  assert.deepEqual((await ann('POST', `/api/comments/${f.id}`, { body: 'Blank', anchor: { line: 1 } })).body.comment.anchor, { line: 1, text: '' });
  // Not a line.
  for (const line of [0, -1, 1.5, 'two', 1e9, null]) {
    const r = await ann('POST', `/api/comments/${f.id}`, { body: 'x', anchor: { line } });
    assert.equal(r.status, 400, `line ${line}`);
    assert.match(r.body.error, /Comment on a line of the file/);
  }
  // Someone who may only view can't comment on a line; a commenter can.
  await ann('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: benId, role: 'viewer' }] });
  assert.equal((await ben('POST', `/api/comments/${f.id}`, { body: 'Me too', anchor: { line: 1, text: 'a = 1' } })).status, 403);
  await ann('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: benId, role: 'commenter' }] });
  const b = await ben('POST', `/api/comments/${f.id}`, { body: 'Me too', anchor: { line: 1, text: 'a = 1' } });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  // The whole file and a spot on a picture still work as before.
  assert.deepEqual((await ann('POST', `/api/comments/${f.id}`, { body: 'All of it', anchor: {} })).body.comment.anchor, {});
  assert.deepEqual((await ann('POST', `/api/comments/${f.id}`, { body: 'Spot', anchor: { x: 10, y: 20 } })).body.comment.anchor, { x: 10, y: 20 });
});

test('a link to a line, in words (for Chat cards): how the line reads now; only for those who can open the file', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const f = (await ann('POST', '/api/files/upload?name=deploy.yaml', null, Buffer.from(`replicas: 2\n\n  image: "shop:1.4"  \n${'x'.repeat(200)}\n`))).body;
  const place = async (who, line) => (await who('GET', `/api/files/${f.id}/place?line=${line}`));
  assert.deepEqual((await place(ann, 1)).body, { words: 'Line 1: “replicas: 2”' });
  assert.deepEqual((await place(ann, 2)).body, { words: 'Line 2' }, 'a blank line is just its number');
  assert.deepEqual((await place(ann, 3)).body, { words: 'Line 3: “image: "shop:1.4"”' }, 'without the spaces around it');
  assert.deepEqual((await place(ann, 4)).body, { words: `Line 4: “${'x'.repeat(120)}…”` });
  assert.deepEqual((await place(ann, 5)).body, { words: 'A line no longer there' });
  for (const bad of ['0', 'abc', '-1', '1.5', '']) assert.equal((await place(ann, bad)).status, 400, `line=${bad}`);
  // A run of lines: told by its first line with words; cut to the lines the file has.
  const run = async (line, to) => (await ann('GET', `/api/files/${f.id}/place?line=${line}&to=${to}`));
  assert.deepEqual((await run(1, 3)).body, { words: 'Lines 1–3: “replicas: 2”' });
  assert.deepEqual((await run(2, 3)).body, { words: 'Lines 2–3: “image: "shop:1.4"”' }, 'the blank first line is passed over');
  assert.deepEqual((await run(3, 99)).body, { words: 'Lines 3–4: “image: "shop:1.4"”' });
  assert.deepEqual((await run(3, 3)).body, { words: 'Line 3: “image: "shop:1.4"”' });
  assert.deepEqual((await run(3, 1)).body, { words: 'Line 3: “image: "shop:1.4"”' }, 'an end before the start: the one line');
  assert.equal((await run(1, 'x')).status, 400);
  assert.equal((await place(ben, 1)).status, 404, 'not for someone it isn’t shared with');
  // A file that isn't text has no lines; the other places are refused for an uploaded file as before.
  const pic = (await ann('POST', '/api/files/upload?name=dot.png', null, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'))).body;
  assert.equal((await ann('GET', `/api/files/${pic.id}/place?line=1`)).status, 400);
  assert.equal((await ann('GET', `/api/files/${f.id}/place?slide=x`)).status, 400);
});

test('saving the text moves each line comment to where its line now is, even among lines that read the same', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const f = (await ann('POST', '/api/files/upload?name=steps.py', null, Buffer.from('def a():\n    pass\n\ndef b():\n    pass\n\ndef c():\n    pass\n'))).body;
  const say = async (line, text) => (await ann('POST', `/api/comments/${f.id}`, { body: text, anchor: { line, text: '    pass' } })).body.comment;
  const onB = await say(5, 'fill in b'), onC = await say(8, 'fill in c');
  const whole = (await ann('POST', `/api/comments/${f.id}`, { body: 'about the file' })).body.comment;
  assert.equal((await ann('POST', `/api/comments/${f.id}`, { body: 'will do', thread_id: onB.id })).status, 201);
  const anchors = async () => Object.fromEntries((await ann('GET', `/api/comments/${f.id}`)).body.filter((c) => !c.thread_id).map((c) => [c.id, c.anchor]));
  const save = async (text) => { const v = (await ann('GET', `/api/files/${f.id}/source-text`)).body.version; const r = await ann('PUT', `/api/files/${f.id}/source-text`, { text, version: v }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
  // Two lines added between a() and b(): nearest “pass” to line 5 would now be a's or b's by chance; each comment is on its own.
  await save('def a():\n    pass\n\nX = 1\nY = 2\n\ndef b():\n    pass\n\ndef c():\n    pass\n');
  let now = await anchors();
  assert.deepEqual([now[onB.id], now[onC.id]], [{ line: 8, text: '    pass' }, { line: 11, text: '    pass' }]);
  assert.deepEqual(now[whole.id] ?? {}, {}, 'a comment on the whole file is left alone');
  // b's line is rewritten and a line above goes: the comment goes to where its line was, keeping how it read.
  await save('def a():\n    pass\n\nX = 1\n\ndef b():\n    return X\n\ndef c():\n    pass\n');
  now = await anchors();
  assert.deepEqual([now[onB.id], now[onC.id]], [{ line: 7, text: '    pass', changed: true }, { line: 10, text: '    pass' }]);
  // Its line no longer reads that way: later saves keep it at that place (not at c's line, which reads the same).
  await save('# steps\ndef a():\n    pass\n\nX = 1\n\ndef b():\n    return X\n\ndef c():\n    pass\n');
  now = await anchors();
  assert.deepEqual([now[onB.id], now[onC.id]], [{ line: 8, text: '    pass', changed: true }, { line: 11, text: '    pass' }]);
  // The end of the file goes: a comment on it goes to the last line.
  await save('# steps\ndef a():\n    pass\n');
  assert.equal((await anchors())[onC.id].line, 3);
});

test('a comment on a run of lines: how many lines is kept, checked, and followed when the text is saved', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const f = (await ann('POST', '/api/files/upload?name=run.py', null, Buffer.from('import os\n\ndef main():\n    a = 1\n    b = 2\n    return a + b\n\nmain()\n'))).body;
  const say = (anchor) => ann('POST', `/api/comments/${f.id}`, { body: 'Could be one line', anchor });
  const c = await say({ line: 4, text: '    a = 1', lines: 3, changed: true });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.deepEqual(c.body.comment.anchor, { line: 4, text: '    a = 1', lines: 3 }, 'only the line, its text and how many lines');
  assert.deepEqual((await say({ line: 4, text: '    a = 1', lines: 1 })).body.comment.anchor, { line: 4, text: '    a = 1' }, 'one line: as any comment on a line');
  for (const lines of [0, -2, 1.5, 'many', 501]) assert.equal((await say({ line: 4, text: 'x', lines })).status, 400, String(lines));
  assert.equal((await say({ line: 4, text: 'x', lines: 500 })).status, 201);
  const anchor = async () => (await ann('GET', `/api/comments/${f.id}`)).body.find((x) => x.id === c.body.comment.id).anchor;
  const save = async (text) => { const v = (await ann('GET', `/api/files/${f.id}/source-text`)).body.version; assert.equal((await ann('PUT', `/api/files/${f.id}/source-text`, { text, version: v })).status, 200); };
  // A line added above and one inside the run: two lines down, one line longer.
  await save('#!/usr/bin/env python3\nimport os\n\ndef main():\n    a = 1\n    # the second\n    b = 2\n    return a + b\n\nmain()\n');
  assert.deepEqual(await anchor(), { line: 5, text: '    a = 1', lines: 4 });
  // Its last two lines made one: shorter.
  await save('#!/usr/bin/env python3\nimport os\n\ndef main():\n    a = 1\n    # the second\n    return a + 2\n\nmain()\n');
  assert.deepEqual(await anchor(), { line: 5, text: '    a = 1', lines: 3 });
});

test('notifications and the assigned task say which lines a comment is on', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const benId = (await ben('GET', '/api/auth/me')).body.user?.id ?? (await ben('GET', '/api/auth/me')).body.id;
  const f = (await ann('POST', '/api/files/upload?name=rollout.yaml', null, Buffer.from('name: shop\nspec:\n  replicas: 3\n  image: shop\n  port: 80\n'))).body;
  const whole = (await ann('POST', '/api/files/upload?name=whole.yaml', null, Buffer.from('a: 1\n'))).body;
  for (const x of [f, whole]) assert.equal((await ann('PUT', `/api/files/${x.id}/shares`, { shares: [{ user_id: benId, role: 'editor' }] })).status, 200);
  const titles = async (who) => (await who('GET', '/api/notifications')).body.items?.map((n) => n.title) ?? (await who('GET', '/api/notifications')).body.map((n) => n.title);
  // Ben comments on a line, and on a run of lines mentioning nobody: Ann (the owner) hears where.
  const one = (await ben('POST', `/api/comments/${f.id}`, { body: 'Why 3?', anchor: { line: 3, text: '  replicas: 3' } })).body.comment;
  assert.ok((await titles(ann)).includes('Ben Member commented on line 3 of “rollout.yaml”'), JSON.stringify(await titles(ann)));
  // Ann replies: Ben hears, with the line of the thread.
  assert.equal((await ann('POST', `/api/comments/${f.id}`, { body: 'Three zones', thread_id: one.id })).status, 201);
  assert.ok((await titles(ben)).includes('Ann Owner replied to a comment on line 3 of “rollout.yaml”'), JSON.stringify(await titles(ben)));
  // A run of lines, assigned and with a mention: the task and both notifications say the lines.
  const run = await ann('POST', `/api/comments/${f.id}`, { body: 'Pin these @ben@acme.com', anchor: { line: 4, text: '  image: shop', lines: 2 }, assign: benId });
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const t = await titles(ben);
  assert.ok(t.includes('Ann Owner assigned you a comment on lines 4–5 of “rollout.yaml”'), JSON.stringify(t));
  const lists = (await ben('GET', '/api/tasks/lists')).body;
  const tasks = (await ben('GET', `/api/tasks/lists/${(lists.lists || lists)[0].id}/tasks`)).body;
  const task = (tasks.tasks || tasks).find((x) => x.title.startsWith('Pin these'));
  assert.equal(task.notes, 'Assigned by Ann Owner in a comment on lines 4–5 of “rollout.yaml”');
  assert.equal(task.link_label, 'Comment on lines 4–5 of rollout.yaml');
  // A comment on the whole file is worded as before.
  assert.equal((await ben('POST', `/api/comments/${whole.id}`, { body: 'Looks fine' })).status, 201);
  assert.ok((await titles(ann)).includes('Ben Member commented on “whole.yaml”'), JSON.stringify(await titles(ann)));
});

test('who last changed a line: followed back through the versions to the save that wrote it', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const benId = ((await ben('GET', '/api/auth/me')).body.user ?? (await ben('GET', '/api/auth/me')).body).id;
  const f = (await ann('POST', '/api/files/upload?name=sums.py', null, Buffer.from('a = 1\nb = 2\nprint(a + b)\n'))).body;
  const who = async (line, as = ann) => as('GET', `/api/files/${f.id}/line-history?line=${line}`);
  // Just added: every line is as it was first added, by Ann.
  let r = (await who(2)).body;
  assert.deepEqual([r.line, r.text, r.by, r.version, r.earliest, r.original], [2, 'b = 2', 'Ann Owner', null, true, true]);
  assert.equal((await who(2, ben)).status, 404, 'not for someone who can’t open the file');
  assert.equal((await ann('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: benId, role: 'editor' }] })).status, 200);
  const save = async (as, text) => { const v = (await as('GET', `/api/files/${f.id}/source-text`)).body.version; assert.equal((await as('PUT', `/api/files/${f.id}/source-text`, { text, version: v })).status, 200); };
  await save(ben, '# sums\na = 1\nb = 3\nprint(a + b)\n'); // Ben: a line on top, b rewritten
  await save(ann, '# sums\n\na = 1\nb = 3\nprint(a + b)\nprint(a)\n'); // Ann: a blank line, a last line
  r = (await who(4)).body; // b = 3
  assert.deepEqual([r.text, r.by, r.line_then, r.earliest, r.original, r.was], ['b = 3', 'Ben Member', 3, false, false, 'b = 2']);
  const versions = (await ann('GET', `/api/files/${f.id}/versions`)).body;
  const list = Array.isArray(versions) ? versions : versions.versions;
  assert.ok(list.some((v) => v.id === r.version), 'the version Ben saved, to open or compare');
  // The version before his save, compared with his: the whole change he made then.
  const change = (await ann('GET', `/api/files/${f.id}/versions/${r.before.version}/diff?with=${r.version}`)).body;
  assert.deepEqual([change.added, change.removed], [2, 1]);
  assert.equal((await who(3)).body.before, undefined, 'none for a line as first added');
  r = (await who(6, ben)).body; // print(a): Ann's latest save, which is the file as it is now
  assert.deepEqual([r.by, r.version, r.earliest, r.was], ['Ann Owner', null, false, null]);
  r = (await who(3)).body; // a = 1: there from the start
  assert.deepEqual([r.by, r.line_then, r.earliest, r.original, 'was' in r], ['Ann Owner', 1, true, true, false]);
  // The line's earlier changes: Ben then rewrites b again, so b = 3 becomes an earlier wording.
  await save(ben, '# sums\n\na = 1\nb = 4\nprint(a + b)\nprint(a)\n');
  r = (await who(4)).body;
  assert.deepEqual([r.text, r.by, r.was, r.version], ['b = 4', 'Ben Member', 'b = 3', null]);
  assert.deepEqual(r.earlier.map((e) => [e.text, e.by, e.was, e.earliest, e.original]), [['b = 3', 'Ben Member', 'b = 2', false, false], ['b = 2', 'Ann Owner', undefined, true, true]]);
  assert.ok(r.earlier[0].version && r.earlier[1].version && r.earlier[0].at >= r.earlier[1].at);
  assert.deepEqual((await who(3)).body.earlier, [], 'a line never changed has no earlier wordings');
  assert.equal(r.earlier[0].cut, undefined);
  // A very long earlier wording is given cut short, and says so (it can't be put back from here).
  const long = (await ann('POST', '/api/files/upload?name=long.txt', null, Buffer.from(`${'x'.repeat(400)}\n`))).body;
  const lv = (await ann('GET', `/api/files/${long.id}/source-text`)).body.version;
  assert.equal((await ann('PUT', `/api/files/${long.id}/source-text`, { text: 'short\n', version: lv })).status, 200);
  const le = (await ann('GET', `/api/files/${long.id}/line-history?line=1`)).body.earlier;
  assert.deepEqual([le[0].text.length, le[0].cut], [300, true]);
  for (const bad of ['0', '7', 'x', '1.5', '']) assert.equal((await who(bad)).status, 400, bad);
  const pic = (await ann('POST', '/api/files/upload?name=dot2.png', null, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'))).body;
  assert.equal((await ann('GET', `/api/files/${pic.id}/line-history?line=1`)).status, 400);
});

test('opening a text file says what colleagues changed since you last opened it', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const benId = ((await ben('GET', '/api/auth/me')).body.user ?? (await ben('GET', '/api/auth/me')).body).id;
  const f = (await ann('POST', '/api/files/upload?name=since.py', null, Buffer.from('a = 1\nb = 2\nc = 3\nprint(a + b)\n'))).body;
  assert.equal((await ann('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: benId, role: 'editor' }] })).status, 200);
  const open = async (as) => (await as('GET', `/api/files/${f.id}/source-text`)).body;
  const wait = () => new Promise((r) => setTimeout(r, 15));
  const save = async (as, text) => { await wait(); const r = await as('PUT', `/api/files/${f.id}/source-text`, { text, version: (await open(as)).version }); assert.equal(r.status, 200); await wait(); };
  assert.equal((await open(ann)).since, undefined, 'the first time: nothing to compare with');
  const listed = async (as) => (await as('GET', '/api/files?view=search&q=since.py')).body.find((x) => x.id === f.id);
  assert.equal((await listed(ann)).changed_since_seen, undefined, 'nothing changed yet');
  assert.equal((await open(ann)).since, undefined, 'nothing saved since');
  // Ben saves twice: a line on top, b rewritten, c taken out; then a last line.
  await save(ben, '# sums\na = 1\nb = 20\nprint(a + b)\n');
  await save(ben, '# sums\na = 1\nb = 20\nprint(a + b)\nprint(a)\n');
  // In the file list: marked for Ann, who opened it before Ben's saves; not for Ben, who made them.
  assert.equal((await listed(ann)).changed_since_seen, true);
  assert.equal((await ann('GET', '/api/files?view=recent')).body.find((x) => x.id === f.id).changed_since_seen, true, 'in Recent too');
  // The file itself says so when asked for (a preview opened from a link); folders never.
  assert.equal((await ann('GET', `/api/files/${f.id}`)).body.changed_since_seen, true);
  assert.equal((await ben('GET', `/api/files/${f.id}`)).body.changed_since_seen, undefined);
  // …and counted (beside Recent in Drive).
  const count = async (as) => (await as('GET', '/api/files/changed-count')).body.count;
  const [annBefore, benBefore] = [await count(ann), await count(ben)];
  assert.ok(annBefore >= 1);
  // Search can ask for just those (changed=1), with or without words.
  const found = async (as, qs) => (await as('GET', `/api/files?view=search&${qs}`)).body.map((x) => x.name);
  assert.ok((await found(ann, 'q=&changed=1')).includes('since.py'));
  assert.deepEqual(await found(ann, 'q=since.py&changed=1'), ['since.py']);
  assert.ok(!(await found(ben, 'q=&changed=1')).includes('since.py'), 'not for who changed it');
  assert.equal((await ann('GET', '/api/files?view=search&q=&changed=yes')).status, 400);
  assert.equal((await listed(ben)).changed_since_seen, undefined);
  assert.equal((await open(ben)).since, undefined, 'not about your own changes');
  const got = (await open(ann)).since;
  assert.deepEqual([got.by, got.lines, got.removed], [['Ben Member'], [1, 3, 5], 1], JSON.stringify(got));
  assert.ok(got.at > 0);
  // The version she saw, to compare with now: the first one kept (the file as she added it).
  const seen = (await ann('GET', `/api/files/${f.id}/versions/${got.version}/diff`)).body;
  assert.deepEqual([seen.added, seen.removed], [3, 2]);
  assert.equal((await open(ann)).since, undefined, 'said once: now she has seen it');
  assert.equal((await listed(ann)).changed_since_seen, undefined, 'opened: no longer marked');
  assert.deepEqual(await found(ann, 'q=since.py&changed=1'), []);
  assert.deepEqual([await count(ann), await count(ben)], [annBefore - 1, benBefore]);
  assert.equal((await ann('GET', `/api/files/${f.id}`)).body.changed_since_seen, undefined);
  // Her own save in between doesn't hide Ben's later one, and only what changed since she last opened is given.
  await save(ann, '# sums\na = 1\nb = 20\nprint(a + b)\nprint(a)\n# end\n');
  assert.equal((await open(ann)).since, undefined, 'only her own change');
  await save(ben, '# sums\na = 100\nb = 20\nprint(a + b)\nprint(a)\n# end\n');
  assert.deepEqual((await open(ann)).since.lines, [2]);
  // “Mark as seen” in the list: no longer marked, and opening it then says nothing of that change; the next one is told again.
  await save(ben, '# sums\na = 100\nb = 21\nprint(a + b)\nprint(a)\n# end\n');
  assert.equal((await listed(ann)).changed_since_seen, true);
  await wait();
  assert.equal((await ann('POST', `/api/files/${f.id}/mark-seen`)).status, 200);
  assert.equal((await listed(ann)).changed_since_seen, undefined);
  assert.equal((await open(ann)).since, undefined, 'marked as seen: not told on opening either');
  await save(ben, '# sums\na = 100\nb = 22\nprint(a + b)\nprint(a)\n# end\n');
  assert.equal((await listed(ann)).changed_since_seen, true, 'a later change is marked again');
  assert.deepEqual((await open(ann)).since.lines, [3]);
  // It isn't counted as an opening: Ben, marking Ann's change as seen, is listed among the viewers as before.
  await save(ann, '# sums\na = 100\nb = 23\nprint(a + b)\nprint(a)\n# end\n');
  assert.equal((await listed(ben)).changed_since_seen, true);
  const seenBy = async () => (await ann('GET', `/api/files/${f.id}/viewers`)).body.viewers.find((v) => v.id === benId);
  const before = await seenBy();
  assert.ok(before);
  await wait();
  assert.equal((await ben('POST', `/api/files/${f.id}/mark-seen`)).status, 200);
  assert.equal((await listed(ben)).changed_since_seen, undefined);
  assert.deepEqual(await seenBy(), before);
  // Several at once: the ones you can open and have opened are marked; others are passed over.
  await save(ben, '# sums\na = 100\nb = 24\nprint(a + b)\nprint(a)\n# end\n');
  const mine = (await ben('POST', '/api/files/upload?name=bens-own.py', null, Buffer.from('x = 1\n'))).body;
  assert.equal((await listed(ann)).changed_since_seen, true);
  assert.deepEqual((await ann('POST', '/api/files/mark-seen', { ids: [f.id, mine.id, 'nope', f.id] })).body, { marked: 1 });
  assert.equal((await listed(ann)).changed_since_seen, undefined);
  for (const bad of [undefined, {}, { ids: [] }, { ids: 'x' }, { ids: [1] }, { ids: Array.from({ length: 501 }, (_, i) => `f${i}`) }]) assert.equal((await ann('POST', '/api/files/mark-seen', bad)).status, 400, JSON.stringify(bad)?.slice(0, 30));
  // A file you can no longer open isn't counted.
  await save(ann, '# sums\na = 100\nb = 25\nprint(a + b)\nprint(a)\n# end\n');
  const benHad = await count(ben);
  assert.equal((await listed(ben)).changed_since_seen, true);
  assert.equal((await ann('PUT', `/api/files/${f.id}/shares`, { shares: [] })).status, 200);
  assert.equal(await count(ben), benHad - 1);
  // Someone who can't open the file can't mark it.
  assert.equal((await ann('POST', '/api/users', { local: 'cat', domain: 'acme.com', name: 'Cat Colleague', password: 'password123' })).status, 201);
  const cat = client(); assert.equal((await cat('POST', '/api/auth/login', { username: 'cat@acme.com', password: 'password123' })).status, 200);
  assert.equal((await cat('POST', `/api/files/${f.id}/mark-seen`)).status, 404);
});

test('a file changed since you opened it comes with the version you saw, unless you may not download it', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const annId = ((await ann('GET', '/api/auth/me')).body.user ?? (await ann('GET', '/api/auth/me')).body).id;
  const wait = () => new Promise((r) => setTimeout(r, 15));
  const f = (await ben('POST', '/api/files/upload?name=plan-seen.pdf', null, Buffer.from('%PDF-1.4 first'))).body;
  assert.equal((await ben('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: annId, role: 'viewer' }] })).status, 200);
  assert.equal((await ann('GET', `/api/files/${f.id}/raw`)).status, 200); // Ann opens it
  await wait();
  assert.ok((await ben('POST', `/api/files/${f.id}/versions`, null, Buffer.from('%PDF-1.4 second'))).status < 300);
  await wait();
  assert.ok((await ben('POST', `/api/files/${f.id}/versions`, null, Buffer.from('%PDF-1.4 third'))).status < 300);
  const one = (await ann('GET', `/api/files/${f.id}`)).body;
  assert.equal(one.changed_since_seen, true);
  const versions = (await ben('GET', `/api/files/${f.id}/versions`)).body;
  const first = versions.reduce((a, b) => (a.saved_at <= b.saved_at ? a : b));
  assert.equal(one.seen_version, first.id, 'the one that was current when she opened it, not the one before now');
  const listed = (await ann('GET', '/api/files?view=shared')).body.find((x) => x.id === f.id);
  assert.deepEqual([listed.changed_since_seen, listed.seen_version], [true, first.id]);
  const raw = await ann('GET', `/api/files/${f.id}/versions/${first.id}/raw`);
  assert.equal(raw.status, 200);
  // Downloading turned off for viewers: no version offered.
  assert.equal((await ben('PATCH', `/api/files/${f.id}`, { no_download: true })).status, 200);
  const off = (await ann('GET', `/api/files/${f.id}`)).body;
  assert.deepEqual([off.changed_since_seen, off.seen_version], [true, undefined]);
});

test('a document a colleague edited since you opened it says so when opened, with the version you saw', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const benId = ((await ben('GET', '/api/auth/me')).body.user ?? (await ben('GET', '/api/auth/me')).body).id;
  const wait = () => new Promise((r) => setTimeout(r, 15));
  const para = (t) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
  const doc = (await ann('POST', '/api/files/new', { kind: 'doc', name: 'Seen plan' })).body;
  const save = async (as, t) => { await wait(); const c = (await as('GET', `/api/files/${doc.id}/content`)).body; const r = await as('PUT', `/api/files/${doc.id}/content`, { version: c.file.version, content: para(t) }); assert.equal(r.status, 200, JSON.stringify(r.body)); await wait(); };
  await save(ann, 'First draft');
  assert.equal((await ann('PUT', `/api/files/${doc.id}/shares`, { shares: [{ user_id: benId, role: 'editor' }] })).status, 200);
  assert.equal((await ann('GET', `/api/files/${doc.id}?open`)).body.changed_since_seen, undefined);
  await save(ben, 'Second draft');
  const opened = (await ann('GET', `/api/files/${doc.id}?open`)).body;
  assert.equal(opened.changed_since_seen, true);
  const seen = (await ann('GET', `/api/files/${doc.id}/versions/${opened.seen_version}/content`)).body;
  assert.equal(JSON.stringify(seen.content).includes('First draft'), true, 'the document as she last saw it');
  assert.equal((await ann('GET', `/api/files/${doc.id}?open`)).body.changed_since_seen, undefined, 'once');
});

test('a changed file names everyone who changed it since you opened it, latest first', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const cat = client(); assert.equal((await cat('POST', '/api/auth/login', { username: 'cat@acme.com', password: 'password123' })).status, 200);
  const me = async (as) => ((await as('GET', '/api/auth/me')).body.user ?? (await as('GET', '/api/auth/me')).body);
  const [benMe, catMe] = [await me(ben), await me(cat)];
  const wait = () => new Promise((r) => setTimeout(r, 15));
  const f = (await ann('POST', '/api/files/upload?name=many-hands.txt', null, Buffer.from('one\n'))).body;
  assert.equal((await ann('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: benMe.id, role: 'editor' }, { user_id: catMe.id, role: 'editor' }] })).status, 200);
  const save = async (as, text) => { await wait(); const v = (await as('GET', `/api/files/${f.id}/source-text`)).body.version; assert.equal((await as('PUT', `/api/files/${f.id}/source-text`, { text, version: v })).status, 200); await wait(); };
  await ann('GET', `/api/files/${f.id}/source-text`); // Ann opens it
  await save(ben, 'one\ntwo\n');
  const one = (await ann('GET', `/api/files/${f.id}/text`)).body.file;
  assert.deepEqual([one.changed_since_seen, one.changed_by_names], [true, [benMe.name]]);
  await save(cat, 'one\ntwo\nthree\n');
  await save(ann, 'one\ntwo\nthree\nfour\n'); // her own save through the API: not an opening of what they changed… but hers is the latest
  await save(ben, 'one\ntwo\nthree\nfour\nfive\n');
  const row = (await ann('GET', '/api/files?view=search&q=many-hands.txt')).body.find((x) => x.id === f.id);
  assert.equal(row.changed_since_seen, true);
  assert.deepEqual(row.changed_by_names, [benMe.name], 'since she last opened it (to save), only Ben');
  // Home has a card for them, which can be hidden like the others.
  const { HOME_CARDS } = await import('../src/auth.js');
  assert.ok(HOME_CARDS.includes('changed'));
  assert.equal((await ann('PUT', '/api/users/me/home-layout', { order: HOME_CARDS, hidden: ['changed'] })).status, 200);
  assert.deepEqual((await ann('GET', '/api/auth/me')).body.user.home_layout.hidden, ['changed']);
  assert.equal((await ann('PUT', '/api/users/me/home-layout', { order: HOME_CARDS, hidden: [] })).status, 200);
  // Cat, who opened it before Ann's and Ben's saves: both, latest first, not herself.
  assert.deepEqual((await cat('GET', `/api/files/${f.id}`)).body.changed_by_names, [benMe.name, (await me(ann)).name]);
});

test('a folder says how many files inside it changed since you opened them', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const benId = ((await ben('GET', '/api/auth/me')).body.user ?? (await ben('GET', '/api/auth/me')).body).id;
  const wait = () => new Promise((r) => setTimeout(r, 15));
  const top = (await ann('POST', '/api/files/folder', { name: 'Changed inside' })).body;
  const sub = (await ann('POST', '/api/files/folder', { name: 'Deeper', parent_id: top.id })).body;
  const other = (await ann('POST', '/api/files/folder', { name: 'Untouched inside' })).body;
  const a = (await ann('POST', `/api/files/upload?name=a.txt&parent=${top.id}`, null, Buffer.from('a\n'))).body;
  const b = (await ann('POST', `/api/files/upload?name=b.txt&parent=${sub.id}`, null, Buffer.from('b\n'))).body;
  assert.deepEqual([a.parent_id, b.parent_id], [top.id, sub.id]);
  assert.equal((await ann('PUT', `/api/files/${top.id}/shares`, { shares: [{ user_id: benId, role: 'editor' }] })).status, 200);
  for (const f of [a, b]) await ann('GET', `/api/files/${f.id}/source-text`); // Ann opens both
  const save = async (f, text) => { await wait(); const v = (await ben('GET', `/api/files/${f.id}/source-text`)).body.version; assert.equal((await ben('PUT', `/api/files/${f.id}/source-text`, { text, version: v })).status, 200); await wait(); };
  const folders = async (as, qs = '') => Object.fromEntries((await as('GET', `/api/files${qs}`)).body.filter((x) => x.kind === 'folder').map((x) => [x.name, x.changed_inside]));
  assert.equal((await folders(ann))['Changed inside'], undefined);
  await save(a, 'a2\n');
  await save(b, 'b2\n');
  const mine = await folders(ann);
  assert.deepEqual([mine['Changed inside'], mine['Untouched inside']], [2, undefined], 'sub-folders count too');
  assert.equal((await folders(ann, `?parent=${top.id}`)).Deeper, 1);
  assert.equal((await ben('GET', '/api/files?view=shared')).body.find((x) => x.id === top.id).changed_inside, undefined, 'not for who changed them');
  await ann('GET', `/api/files/${b.id}/source-text`); // she opens one
  assert.equal((await folders(ann))['Changed inside'], 1);
  assert.equal((await folders(ann, `?parent=${top.id}`)).Deeper, undefined);
  assert.equal(other.kind, 'folder');
});

test('a folder marks what colleagues added since your last visit as new, until you open it', async () => {
  const { q: dbq } = await import('../src/db.js');
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const benId = ((await ben('GET', '/api/auth/me')).body.user ?? (await ben('GET', '/api/auth/me')).body).id;
  const wait = () => new Promise((r) => setTimeout(r, 15));
  const folder = (await ann('POST', '/api/files/folder', { name: 'New arrivals' })).body;
  assert.equal((await ann('PUT', `/api/files/${folder.id}/shares`, { shares: [{ user_id: benId, role: 'editor' }] })).status, 200);
  const up = async (as, name) => { await wait(); const r = await as('POST', `/api/files/upload?name=${name}&parent=${folder.id}`, null, Buffer.from('x\n')); assert.ok(r.status < 300); await wait(); return r.body; };
  const news = async (as) => Object.fromEntries((await as('GET', `/api/files?parent=${folder.id}`)).body.map((x) => [x.name, x.new_since_visit]));
  const before = await up(ben, 'before.txt'); // there before Ann ever looked
  assert.deepEqual(await news(ann), { 'before.txt': undefined }, 'her first look: nothing is new');
  const later = await up(ben, 'later.txt');
  await up(ann, 'mine.txt');
  // In the list above, the folder says how many were added since her last look (before she looks in again); not her own.
  const above = async (as, qs) => (await as('GET', `/api/files${qs}`)).body.find((x) => x.id === folder.id).new_inside;
  assert.equal(await above(ann, ''), 1);
  assert.equal(await above(ben, '?view=shared'), undefined, 'Ben never looked in: nothing counts as new to him');
  assert.deepEqual(await news(ann), { 'before.txt': undefined, 'later.txt': true, 'mine.txt': undefined });
  assert.equal(await above(ann, ''), undefined, 'she has looked now');
  assert.deepEqual(await news(ann), { 'before.txt': undefined, 'later.txt': true, 'mine.txt': undefined }, 'still, looking again within the same visit');
  assert.equal((await news(ben))['later.txt'], undefined, 'not to who added it');
  // Opened: no longer new.
  await ann('GET', `/api/files/${later.id}/source-text`);
  assert.equal((await news(ann))['later.txt'], undefined);
  // Something a colleague moves in is new too, and says who moved it, even a file of her own she had opened before.
  const hers = (await ann('POST', '/api/files/upload?name=hers-elsewhere.txt', null, Buffer.from('h\n'))).body;
  await ann('GET', `/api/files/${hers.id}/source-text`);
  assert.equal((await ann('PUT', `/api/files/${hers.id}/shares`, { shares: [{ user_id: benId, role: 'editor' }] })).status, 200);
  await wait();
  const moved = await ben('PATCH', `/api/files/${hers.id}`, { parent_id: folder.id });
  if (moved.status === 200) {
    await wait();
    assert.equal(await above(ann, ''), 1, 'counted on the folder');
    const row = (await ann('GET', `/api/files?parent=${folder.id}`)).body.find((x) => x.id === hers.id);
    assert.deepEqual([row.new_since_visit, row.new_by_name, row.new_moved], [true, 'Ben Member', true]);
    await ann('GET', `/api/files/${hers.id}/source-text`);
    assert.equal((await news(ann))['hers-elsewhere.txt'], undefined, 'opened since it was moved in');
    assert.equal((await ann('PATCH', `/api/files/${hers.id}`, { parent_id: null })).status, 200); // (out again, for the counts below)
  } else assert.fail(`Ben could not move it in: ${moved.status} ${JSON.stringify(moved.body)}`);
  // A visit begins after ten minutes away. What she was already shown as new on the last visit is old news on the next;
  // what was added after her last look is new then, and stays new through that visit.
  const third = await up(ben, 'third.txt');
  assert.equal((await news(ann))['third.txt'], true);
  const fourth = await up(ben, 'fourth.txt'); // (she doesn't look again this visit)
  const hourAgo = () => { dbq('UPDATE folder_visits SET at = at - 3600000, prev_at = prev_at - 3600000 WHERE folder_id = ?').run(folder.id); dbq('UPDATE files SET created_at = created_at - 3600000 WHERE parent_id = ?').run(folder.id); dbq('UPDATE file_activity SET at = at - 3600000 WHERE file_id IN (SELECT id FROM files WHERE parent_id = ?)').run(folder.id); };
  hourAgo();
  const next = await news(ann);
  assert.deepEqual([next['third.txt'], next['fourth.txt']], [undefined, true]);
  assert.equal((await news(ann))['fourth.txt'], true, 'through the visit');
  hourAgo();
  assert.equal((await news(ann))['fourth.txt'], undefined, 'and old news the visit after');
  assert.ok(third.id && fourth.id && before.id);
});

test('Shared with me marks what was shared since you last looked there, until you open it', async () => {
  const { q: dbq } = await import('../src/db.js');
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const ben = client(); assert.equal((await ben('POST', '/api/auth/login', { username: 'ben@acme.com', password: 'password123' })).status, 200);
  const benId = ((await ben('GET', '/api/auth/me')).body.user ?? (await ben('GET', '/api/auth/me')).body).id;
  const wait = () => new Promise((r) => setTimeout(r, 15));
  const share = async (name, folder) => {
    await wait();
    const f = folder ? (await ann('POST', '/api/files/folder', { name })).body : (await ann('POST', `/api/files/upload?name=${name}`, null, Buffer.from('x\n'))).body;
    assert.equal((await ann('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: benId, role: 'viewer' }] })).status, 200);
    await wait(); return f;
  };
  const mine = new Set();
  dbq('DELETE FROM list_visits WHERE user_id = ?').run(benId); // (earlier tests looked at his list)
  const news = async () => Object.fromEntries((await ben('GET', '/api/files?view=shared')).body.filter((x) => mine.has(x.id)).map((x) => [x.name, x.new_shared]));
  const track = async (...a) => { const f = await share(...a); mine.add(f.id); return f; };
  const count = async (as = ben) => (await as('GET', '/api/files/shared-new-count')).body.count;
  await track('shared-before.txt');
  assert.equal(await count(), 0, 'never looked at the list: nothing counted');
  assert.deepEqual(await news(), { 'shared-before.txt': undefined }, 'his first look: nothing is new');
  const b = await track('shared-b.txt'); const dir = await track('Shared dir', true); const c = await track('shared-c.txt');
  assert.deepEqual([await count(), await count(ann)], [3, 0], 'beside Shared with me: what he hasn’t seen in the list yet');
  assert.equal((await ben('GET', `/api/files/${c.id}?open=1`)).status, 200);
  assert.equal(await count(), 2, 'not what he opened meanwhile');
  dbq('DELETE FROM file_views WHERE file_id = ? AND user_id = ?').run(c.id, benId);
  assert.deepEqual(await news(), { 'shared-before.txt': undefined, 'shared-b.txt': true, 'Shared dir': true, 'shared-c.txt': true });
  assert.equal(await count(), 0, 'he has looked now');
  assert.equal((await ben('GET', `/api/files/${b.id}?open=1`)).status, 200); // opening a file,
  assert.equal((await ben('GET', `/api/files?parent=${dir.id}`)).status, 200); // or looking into a folder, clears it
  assert.deepEqual(await news(), { 'shared-before.txt': undefined, 'shared-b.txt': undefined, 'Shared dir': undefined, 'shared-c.txt': true }, 'through the visit, unless opened');
  // Ann sees nothing of the kind on what she shared; a later visit, and it's old news.
  assert.ok((await ann('GET', '/api/files?view=shared')).body.every((x) => !x.new_shared));
  const hourAgo = () => { dbq("UPDATE list_visits SET at = at - 3600000, prev_at = prev_at - 3600000 WHERE user_id = ?").run(benId); dbq('UPDATE shares SET shared_at = shared_at - 3600000 WHERE user_id = ?').run(benId); };
  await track('shared-d.txt'); // (he doesn't look again this visit)
  hourAgo();
  const next = await news();
  assert.deepEqual([next['shared-c.txt'], next['shared-d.txt']], [undefined, true], 'the next visit: only what came after his last look');
  assert.equal((await news())['shared-d.txt'], true, 'through the visit');
  hourAgo();
  assert.equal((await news())['shared-d.txt'], undefined, 'and old news the visit after');
  // Old news or not, what he never opened still says so (the “Not opened yet” filter).
  const unopened = Object.fromEntries((await ben('GET', '/api/files?view=shared')).body.filter((x) => mine.has(x.id)).map((x) => [x.name, x.unopened]));
  assert.deepEqual(unopened, { 'shared-before.txt': true, 'shared-b.txt': undefined, 'Shared dir': undefined, 'shared-c.txt': true, 'shared-d.txt': true });
  assert.ok((await ann('GET', '/api/files?view=shared')).body.every((x) => !mine.has(x.id)));
});

test('a new version uploaded over a text file, and an earlier version restored, move the line comments the same way', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const first = 'server {\n  listen 80;\n}\nserver {\n  listen 443;\n}\n';
  const f = (await ann('POST', '/api/files/upload?name=site.conf', null, Buffer.from(first))).body;
  const c = (await ann('POST', `/api/comments/${f.id}`, { body: 'close this one too?', anchor: { line: 6, text: '}' } })).body.comment;
  const anchor = async () => (await ann('GET', `/api/comments/${f.id}`)).body.find((x) => x.id === c.id).anchor;
  // A block added in the middle: the nearest “}” to line 6 would be the new block's.
  assert.equal((await ann('POST', `/api/files/${f.id}/versions`, null, Buffer.from('server {\n  listen 80;\n}\nupstream app {\n  server 10.0.0.2;\n}\n\n\nserver {\n  listen 443;\n}\n'))).status, 200);
  assert.deepEqual(await anchor(), { line: 11, text: '}' });
  // Restoring the first version brings it back to line 6.
  const versions = (await ann('GET', `/api/files/${f.id}/versions`)).body;
  const v = (Array.isArray(versions) ? versions : versions.versions).at(-1);
  assert.equal((await ann('POST', `/api/files/${f.id}/versions/${v.id}/restore`)).status, 200);
  assert.deepEqual(await anchor(), { line: 6, text: '}' });
  // A version that isn't text (bytes with a zero in them) is left alone rather than guessed at.
  assert.equal((await ann('POST', `/api/files/${f.id}/versions`, null, Buffer.from([1, 0, 2, 0, 10, 125, 10]))).status, 200);
  assert.deepEqual(await anchor(), { line: 6, text: '}' });
});

test('searching for words inside a text file says which line they’re on, to open it there', async () => {
  const ann = client(); assert.equal((await ann('POST', '/api/auth/login', { username: 'ann@acme.com', password: 'password123' })).status, 200);
  const up = async (name, text) => (await ann('POST', `/api/files/upload?name=${name}`, null, Buffer.from(text))).body;
  await up('service.yaml', 'name: shop\n\nspec:\n  quokkareplicas: 3\n');
  await up('quokkareplicas-notes.txt', 'nothing inside');
  await up('table.csv', 'a,b\nquokkareplicas,1\n');
  await up('readme.md', '# Title\n\nquokkareplicas here\n');
  const { indexPending } = await import('../src/search.js');
  while (await indexPending()) { /* until everything is indexed */ }
  const found = (await ann('GET', '/api/files?view=search&q=quokkareplicas')).body;
  const by = Object.fromEntries(found.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(by).sort(), ['quokkareplicas-notes.txt', 'readme.md', 'service.yaml', 'table.csv']);
  assert.deepEqual([by['service.yaml'].place_line, by['service.yaml'].place_words], [4, 'Line 4']);
  assert.equal(by['quokkareplicas-notes.txt'].place_line, undefined, 'found by its name: opened at the top');
  assert.equal(by['table.csv'].place_line, undefined, 'shown as a table, not as lines');
  assert.equal(by['readme.md'].place_line, undefined, 'shown formatted, not as lines');
});
