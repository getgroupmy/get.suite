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
  // Set aside meanwhile: a reviewer with a page left open can't decide it, and reminders for it are refused.
  for (const decision of ['approved', 'rejected']) {
    const no = await kim('POST', `/api/approvals/${d.id}/decide`, { decision });
    assert.equal(no.status, 400);
    assert.match(no.body.error, /in the Trash for now/);
  }
  const noRemind = await ana('POST', `/api/approvals/${d.id}/remind`);
  assert.equal(noRemind.status, 400);
  assert.match(noRemind.body.error, /in the Trash/);
  assert.equal(q('SELECT status FROM approvals WHERE id = ?').get(d.id).status, 'pending');
  assert.equal(q('SELECT COUNT(*) AS n FROM approval_reviewers WHERE approval_id = ? AND (decision IS NOT NULL OR reminded_at IS NOT NULL)').get(d.id).n, 0);
  assert.equal((await ana('PATCH', `/api/files/${dFile}`, { trashed: false })).status, 200);
  assert.deepEqual((await kim('GET', '/api/approvals')).body.waiting.map((x) => x.file.name), ['d.txt']);
  assert.deepEqual((await ana('GET', '/api/approvals')).body.counts, { pending: 1, approved: 2, rejected: 1 });
  // A trip to the Trash and back is not a change: an approved file is still just approved, and nobody is told it changed.
  const { tellChangedAfterApproval } = await import('../src/routes/approvals.js');
  const changed = async (ap) => (await ana('GET', '/api/approvals?status=approved')).body.requested.find((x) => x.id === ap.id).changed_since;
  q('UPDATE approvals SET decided_at = decided_at - 5000 WHERE id IN (?, ?)').run(a.id, c.id);
  q('UPDATE files SET updated_at = updated_at - 9000 WHERE id IN (?, ?)').run(a.file.id, c.file.id);
  assert.equal(await changed(a), false);
  assert.equal((await ana('PATCH', `/api/files/${a.file.id}`, { trashed: true })).status, 200);
  assert.equal((await ana('PATCH', `/api/files/${a.file.id}`, { trashed: false })).status, 200);
  assert.equal(await changed(a), false);
  assert.equal((await ana('GET', '/api/files?view=search&q=a.txt')).body.find((x) => x.id === a.file.id).approval_changed, 0);
  const bellsBefore = (await kim('GET', '/api/notifications')).body.items.length;
  tellChangedAfterApproval();
  assert.equal((await kim('GET', '/api/notifications')).body.items.length, bellsBefore);
  // …but a real change before or after the trip still counts.
  q('UPDATE files SET updated_at = ? WHERE id = ?').run(Date.now() + 1000, a.file.id);
  assert.equal(await changed(a), true);
  q('UPDATE files SET updated_at = ? WHERE id = ?').run(Date.now() - 1000, c.file.id); // changed after it was approved…
  assert.equal(await changed(c), true);
  await ana('PATCH', `/api/files/${c.file.id}`, { trashed: true });
  await ana('PATCH', `/api/files/${c.file.id}`, { trashed: false });
  assert.equal(await changed(c), true); // …and still so after the Trash
  // A file inside a folder that is put in the Trash goes with it.
  const folder = (await ana('POST', '/api/files/folder', { name: 'Old' })).body;
  assert.equal((await ana('PATCH', `/api/files/${dFile}`, { parent_id: folder.id })).status, 200);
  assert.deepEqual((await kim('GET', '/api/approvals')).body.waiting.map((x) => x.file.name), ['d.txt']);
  assert.equal((await ana('PATCH', `/api/files/${folder.id}`, { trashed: true })).status, 200);
  assert.deepEqual((await kim('GET', '/api/approvals')).body.waiting, []);
  assert.deepEqual(await names('pending'), []);
  assert.equal((await ana('GET', '/api/approvals')).body.counts.pending, 0);
  assert.equal((await ana('PATCH', `/api/files/${folder.id}`, { trashed: false })).status, 200);
  assert.equal((await ana('GET', '/api/approvals')).body.counts.pending, 1);
  // A waiting request older than 50 newer ones is still found when narrowed.
  q('UPDATE approvals SET created_at = 1 WHERE id = ?').run(d.id);
  const f = (await ana('POST', '/api/files/upload?name=many.txt', 'x', true)).body;
  for (let i = 0; i < 50; i++) q("INSERT INTO approvals (id, file_id, requested_by, status, created_at) VALUES (?, ?, ?, 'approved', ?)").run(`many${i}`, f.id, id('ana@acme.com'), 1000 + i);
  assert.equal((await ana('GET', '/api/approvals')).body.requested.some((x) => x.id === d.id), false);
  assert.deepEqual(await names('pending'), ['d.txt']);
  assert.deepEqual((await ana('GET', '/api/approvals')).body.counts, { pending: 1, approved: 52, rejected: 1 });
  // The newest 50 unless more are asked for; ?limit= reaches the rest (at most 500), and nonsense is the usual 50.
  const len = async (qs) => (await ana('GET', `/api/approvals${qs}`)).body.requested.length;
  assert.equal(await len(''), 50);
  assert.equal(await len('?limit=500'), 54);
  assert.equal((await ana('GET', '/api/approvals?limit=500')).body.requested.some((x) => x.id === d.id), true);
  assert.equal(await len('?limit=3'), 3);
  assert.equal(await len('?limit=99999'), 54);
  assert.equal(await len('?limit=abc'), 50);
  assert.equal(await len('?limit=-4'), 1);
  assert.equal(await len('?limit=500&status=approved'), 52);
});

test('whoever asked swaps a reviewer who has not decided for a colleague', async () => {
  await ana('POST', '/api/users', { local: 'bo', domain: 'acme.com', name: 'Bo Lind', password: 'password123' });
  await ana('POST', '/api/users', { local: 'cy', domain: 'acme.com', name: 'Cy Moss', password: 'password123' });
  const bo = client(); await bo('POST', '/api/auth/login', { username: 'bo@acme.com', password: 'password123' });
  const [kimId, boId, cyId] = [id('kim@acme.com'), id('bo@acme.com'), id('cy@acme.com')];
  const f = (await ana('POST', '/api/files/upload?name=swap.txt', 'x', true)).body;
  assert.equal((await ana('PUT', `/api/files/${f.id}/shares`, { shares: [kimId, boId].map((user_id) => ({ user_id, role: 'viewer' })) })).status, 200);
  const a = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId], message: 'ok to send?', due: '2031-03-04' })).body;
  const swap = (body, cl = ana) => cl('POST', `/api/approvals/${a.id}/reviewer`, body);
  assert.equal((await swap({ from: kimId, to: boId }, kim)).status, 403);
  assert.match((await swap({ from: boId, to: cyId })).body.error, /isn’t one of the reviewers/);
  assert.match((await swap({ from: kimId, to: kimId })).body.error, /already one of the reviewers/);
  assert.match((await swap({ from: kimId, to: cyId })).body.error, /Cy Moss can't open this file yet/);
  assert.match((await swap({ from: kimId, to: 'nobody' })).body.error, /colleagues you can share with/);
  const done = await swap({ from: kimId, to: boId });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body.reviewers.map((r) => [r.name, r.decision]), [['Bo Lind', null]]);
  assert.deepEqual([done.body.status, done.body.due, done.body.message], ['pending', '2031-03-04', 'ok to send?']);
  // It has left Kim's list and is in Bo's; each is told.
  assert.equal((await kim('GET', '/api/approvals')).body.waiting.some((x) => x.id === a.id), false);
  assert.deepEqual((await bo('GET', '/api/approvals')).body.waiting.map((x) => x.id), [a.id]);
  const bells = async (cl) => (await cl('GET', '/api/notifications')).body.items.map((n) => `${n.title} | ${n.body || ''}`);
  assert.ok((await bells(bo)).includes('Ana Admin asked you to approve “swap.txt” | ok to send?'));
  assert.ok((await bells(kim)).includes('Ana Admin no longer needs your approval of “swap.txt” | Bo Lind reviews it instead'));
  // Kim can't decide it any more; Bo can, and then he can't be swapped.
  assert.equal((await kim('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 403);
  assert.equal((await bo('POST', `/api/approvals/${a.id}/decide`, { decision: 'approved' })).status, 200);
  assert.match((await swap({ from: boId, to: kimId })).body.error, /already finished/);
});

test('remind all: every reviewer still to decide on what you asked for, once a day each, leaving out the Trash', async () => {
  const [kimId, boId] = [id('kim@acme.com'), id('bo@acme.com')];
  q("UPDATE approvals SET status = 'cancelled' WHERE status = 'pending'").run(); // a clean slate
  const ask = async (name, reviewers) => {
    const f = (await ana('POST', `/api/files/upload?name=${name}`, 'x', true)).body;
    await ana('PUT', `/api/files/${f.id}/shares`, { shares: [kimId, boId].map((user_id) => ({ user_id, role: 'viewer' })) });
    return (await ana('POST', '/api/approvals', { file_id: f.id, reviewers })).body;
  };
  const one = await ask('r1.txt', [kimId, boId]), two = await ask('r2.txt', [kimId]), three = await ask('r3.txt', [boId]);
  assert.equal((await ana('PATCH', `/api/files/${three.file.id}`, { trashed: true })).status, 200); // set aside
  assert.equal((await ana('POST', `/api/approvals/${two.id}/remind`)).status, 200); // Kim was reminded of r2 already today
  const bo = client(); await bo('POST', '/api/auth/login', { username: 'bo@acme.com', password: 'password123' });
  const count = async (cl, re) => (await cl('GET', '/api/notifications')).body.items.filter((n) => re.test(n.title)).length;
  const all = await ana('POST', '/api/approvals/remind-all');
  assert.equal(all.status, 200);
  assert.deepEqual(all.body, { requests: 1, reminded: ['Bo Lind', 'Kim Park'], already_today: 1 });
  assert.equal(await count(bo, /is waiting for your approval of “r1.txt”/), 1);
  assert.equal(await count(bo, /is waiting for your approval of “r3.txt”/), 0); // in the Trash: left out
  assert.equal(await count(kim, /is waiting for your approval of “r2.txt”/), 1); // not twice
  // Again at once: nobody is told twice in a day. Someone else's requests are theirs to chase.
  assert.deepEqual((await ana('POST', '/api/approvals/remind-all')).body, { requests: 0, reminded: [], already_today: 3 });
  assert.deepEqual((await kim('POST', '/api/approvals/remind-all')).body, { requests: 0, reminded: [], already_today: 0 });
  assert.ok(one.id);
});

test('a rejected request says whether it has been asked again since', async () => {
  const f = (await ana('POST', '/api/files/upload?name=again.txt', 'x', true)).body;
  const kimId = id('kim@acme.com');
  assert.equal((await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] })).status, 200);
  const first = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId], message: 'v1' })).body;
  assert.equal(first.asked_again, false);
  assert.equal((await kim('POST', `/api/approvals/${first.id}/decide`, { decision: 'rejected', comment: 'no' })).status, 200);
  const mine = async () => (await ana('GET', '/api/approvals?limit=500')).body.requested.filter((x) => x.file.id === f.id);
  assert.deepEqual((await mine()).map((x) => [x.status, x.asked_again]), [['rejected', false]]);
  // Asked again and withdrawn: a withdrawn request doesn't count, so it can still be asked again.
  const second = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId], message: 'v1' })).body;
  assert.deepEqual((await mine()).map((x) => [x.status, x.asked_again]), [['pending', false], ['rejected', true]]);
  assert.equal((await ana('POST', `/api/approvals/${second.id}/cancel`)).status, 200);
  assert.deepEqual((await mine()).map((x) => [x.status, x.asked_again]), [['rejected', false]]);
  // The file's history says the same of each entry.
  const hist = (await ana('GET', `/api/approvals/file/${f.id}`)).body.history;
  assert.deepEqual(hist.map((x) => [x.status, x.asked_again]), [['cancelled', false], ['rejected', false]]);
});

test('order=pressing: the earliest needed-by day first, then those with no day, oldest first', async () => {
  const kimId = id('kim@acme.com');
  const ask = async (name, due) => {
    const f = (await ana('POST', `/api/files/upload?name=${name}`, 'x', true)).body;
    assert.equal((await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] })).status, 200);
    const r = await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId], ...(due && { due }) });
    assert.equal(r.status, 201);
  };
  await ask('press-none.txt'); await ask('press-late.txt', '2020-01-05'); await ask('press-soon.txt', '2031-03-01'); await ask('press-later.txt', '2031-06-01');
  const names = async (qs) => (await ana('GET', `/api/approvals?status=pending&limit=500${qs}`)).body.requested.map((x) => x.file.name).filter((n) => n.startsWith('press-'));
  assert.deepEqual(await names('&order=pressing'), ['press-late.txt', 'press-soon.txt', 'press-later.txt', 'press-none.txt']);
  assert.deepEqual(await names(''), ['press-later.txt', 'press-soon.txt', 'press-late.txt', 'press-none.txt'], 'newest first otherwise');
  assert.deepEqual(await names('&order=nonsense'), await names(''));
  // With a limit, the most pressing are the ones kept.
  const top = (await ana('GET', '/api/approvals?status=pending&order=pressing&limit=1')).body.requested;
  assert.equal(top.length, 1); assert.ok(top[0].due && top[0].due <= '2020-01-05');
});

test('what came back: rejected and not asked again since, for Home', async () => {
  const { HOME_CARDS } = await import('../src/auth.js');
  assert.deepEqual(HOME_CARDS.slice(HOME_CARDS.indexOf('signing'), HOME_CARDS.indexOf('signing') + 3), ['signing', 'cameback', 'waitingon'], 'Home has both cards, after what waits for your signature');
  const kimId = id('kim@acme.com');
  const f = (await ana('POST', '/api/files/upload?name=cameback.txt', 'x', true)).body;
  assert.equal((await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] })).status, 200);
  const back = async (who = ana) => (await who('GET', '/api/approvals')).body.came_back.filter((x) => x.file.id === f.id);
  const first = (await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId] })).body;
  assert.deepEqual(await back(), [], 'still waiting');
  assert.equal((await kim('POST', `/api/approvals/${first.id}/decide`, { decision: 'rejected', comment: 'wrong total' })).status, 200);
  const got = await back();
  assert.deepEqual(got.map((x) => [x.status, x.reviewers[0].name, x.reviewers[0].comment]), [['rejected', 'Kim Park', 'wrong total']]);
  assert.deepEqual(await back(kim), [], 'only for whoever asked');
  // Left as it is: off the list, and back with undo. Only whoever asked, and only once it was rejected.
  assert.equal((await kim('POST', `/api/approvals/${first.id}/let-go`)).status, 403);
  assert.deepEqual((await ana('POST', `/api/approvals/${first.id}/let-go`)).body, { ok: true, let_go: true });
  assert.deepEqual(await back(), []);
  assert.equal((await ana('GET', '/api/approvals?status=rejected&limit=500')).body.requested.find((x) => x.id === first.id).let_go, true, 'still in Drive → Approvals, marked');
  assert.deepEqual((await ana('POST', `/api/approvals/${first.id}/let-go`, { undo: true })).body, { ok: true, let_go: false });
  assert.equal((await back()).length, 1);
  assert.equal((await ana('GET', '/api/approvals?status=rejected&limit=500')).body.requested.find((x) => x.id === first.id).let_go, false);
  assert.equal((await ana('POST', '/api/approvals/nope/let-go')).status, 404);
  // In the Trash it is set aside; restored, it is back.
  assert.equal((await ana('PATCH', `/api/files/${f.id}`, { trashed: true })).status, 200);
  assert.deepEqual(await back(), []);
  assert.equal((await ana('PATCH', `/api/files/${f.id}`, { trashed: false })).status, 200);
  assert.equal((await back()).length, 1);
  // More than 30 days ago: not any more.
  q('UPDATE approvals SET decided_at = ? WHERE id = ?').run(Date.now() - 31 * 864e5, first.id);
  assert.deepEqual(await back(), []);
  q('UPDATE approvals SET decided_at = ? WHERE id = ?').run(Date.now(), first.id);
  // Asked again: it is being dealt with.
  const second = await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId] });
  assert.equal(second.status, 201);
  assert.deepEqual(await back(), []);
  assert.equal((await ana('POST', `/api/approvals/${second.body.id}/let-go`)).status, 400, 'not while it waits');
});

test('what waits for you: soonest needed first, then the longest waiting', async () => {
  const kimId = id('kim@acme.com');
  const ask = async (name, due) => {
    const f = (await ana('POST', `/api/files/upload?name=${name}`, 'x', true)).body;
    await ana('PUT', `/api/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
    const r = await ana('POST', '/api/approvals', { file_id: f.id, reviewers: [kimId], ...(due && { due }) });
    assert.equal(r.status, 201);
    return r.body;
  };
  const [o1, o2, o3] = [await ask('order-1.txt'), await ask('order-2.txt'), await ask('order-3.txt', '2031-05-01')];
  // Asked a day apart, so the order doesn't hang on the clock's last digit.
  q('UPDATE approvals SET created_at = ? WHERE id = ?').run(Date.now() - 2 * 864e5, o1.id);
  q('UPDATE approvals SET created_at = ? WHERE id = ?').run(Date.now() - 864e5, o2.id);
  const names = (await kim('GET', '/api/approvals')).body.waiting.map((x) => x.file.name).filter((n) => n.startsWith('order-'));
  assert.deepEqual(names, ['order-3.txt', 'order-1.txt', 'order-2.txt']); // the one with a day leads; of the rest, the one asked first
  for (const o of [o1, o2, o3]) assert.equal((await ana('POST', `/api/approvals/${o.id}/cancel`)).status, 200);
});
