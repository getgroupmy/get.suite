import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-signlist-'));
const { createApp } = await import('../src/app.js');
const { q } = await import('../src/db.js');

let server, base;
test.before(async () => { server = createApp().listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
function client() {
  let cookie = '';
  return async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json', ...(cookie && { cookie }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json };
  };
}
const ana = client(), kim = client(), anon = client();

test('what you sent for signature can be narrowed to waiting, signed or declined, with a count of each', async () => {
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  await ana('POST', '/api/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' });
  await kim('POST', '/api/auth/login', { username: 'kim@acme.com', password: 'password123' });
  const send = async (name) => {
    const doc = (await ana('POST', '/api/files/new', { kind: 'doc', name })).body;
    const made = await ana('POST', '/api/signatures', { file_id: doc.id, signers: ['kim@acme.com'] });
    assert.ok(made.status < 300, JSON.stringify(made.body));
    return made.body;
  };
  const token = async (title) => (await kim('GET', '/api/signatures')).body.waiting.find((x) => x.title === title).link.split('/sign/')[1];
  const [a, b, c, d] = [await send('A'), await send('B'), await send('C'), await send('D')];
  assert.equal((await anon('POST', `/api/public/sign/${await token('A')}`, { name: 'Kim Park', image: null, agree: true })).status, 200);
  assert.equal((await anon('POST', `/api/public/sign/${await token('B')}/decline`, { reason: 'Wrong date' })).status, 200);
  assert.equal((await ana('POST', `/api/signatures/${d.id}/cancel`)).status, 200); // withdrawn: counted nowhere

  const all = (await ana('GET', '/api/signatures')).body;
  assert.deepEqual(all.counts, { pending: 1, complete: 1, declined: 1 });
  assert.equal(all.sent.length, 3);
  const titles = async (s) => (await ana('GET', `/api/signatures?status=${s}`)).body.sent.map((x) => x.title);
  assert.deepEqual(await titles('pending'), ['C']);
  assert.deepEqual(await titles('complete'), ['A']);
  assert.deepEqual(await titles('declined'), ['B']);
  assert.equal((await titles('cancelled')).length, 3); // not something to ask for: everything
  assert.deepEqual((await ana('GET', '/api/signatures?status=declined')).body.counts, { pending: 1, complete: 1, declined: 1 });
  // The signer's own lists: what waits for her is not narrowed, and she sent nothing.
  const hers = (await kim('GET', '/api/signatures?status=complete')).body;
  assert.deepEqual(hers.waiting.map((x) => x.title), ['C']);
  assert.deepEqual(hers.sent, []);
  assert.deepEqual(hers.counts, { pending: 0, complete: 0, declined: 0 });
  // A document's history: every request for it, newest first, withdrawn ones too, with who signed; nothing private in it.
  const hist = async (cl, fileId) => (await cl('GET', `/api/signatures/file/${fileId}`)).body.history;
  const fileOf = (r) => q('SELECT file_id FROM sign_requests WHERE id = ?').get(r.id).file_id;
  const hA = await hist(ana, fileOf(a));
  assert.deepEqual(hA.map((x) => [x.status, x.requested_by.name, x.signers.map((g) => [g.email, g.name, !!g.signed_at])]), [['complete', 'Ana Admin', [['kim@acme.com', 'Kim Park', true]]]]);
  const hB = await hist(ana, fileOf(b));
  assert.deepEqual([hB[0].status, hB[0].decline_reason, !!hB[0].declined_by, hB[0].signers[0].signed_at], ['declined', 'Wrong date', true, null]);
  assert.equal(hB[0].signers[0].name, 'Kim Park'); // not signed, so no name given: her account's
  // D was withdrawn, then sent again: both are there, the new one first.
  const again = (await ana('POST', '/api/signatures', { file_id: fileOf(d), signers: ['kim@acme.com'], message: 'second go', due: '2031-08-01' })).body;
  const hD = await hist(ana, fileOf(d));
  assert.deepEqual(hD.map((x) => [x.status, x.message, x.due]), [['pending', 'second go', '2031-08-01'], ['cancelled', '', null]]);
  assert.equal(JSON.stringify(hD).includes('token') || JSON.stringify(hA).includes('"ip"') || JSON.stringify(hA).includes('image'), false);
  assert.equal((await hist(kim, fileOf(d))) === undefined, true); // she can't open the document itself: not hers to see
  assert.equal((await kim('GET', `/api/signatures/file/${fileOf(d)}`)).status, 404);
  // The sender swaps a signer who hasn't signed for someone else: the old link dies, the new person is asked, in the same place.
  await ana('POST', '/api/users', { local: 'bo', domain: 'acme.com', name: 'Bo Lind', password: 'password123' });
  const bo = client(); await bo('POST', '/api/auth/login', { username: 'bo@acme.com', password: 'password123' });
  const oldTok = q('SELECT token FROM sign_signers WHERE request_id = ?').get(again.id).token;
  await anon('GET', `/api/public/sign/${oldTok}`); // Kim had a look
  const swap = (body, cl = ana) => cl('POST', `/api/signatures/${again.id}/signer`, body);
  assert.equal((await swap({ from: 'kim@acme.com', to: 'bo@acme.com' }, kim)).status, 403);
  assert.match((await swap({ from: 'nobody@acme.com', to: 'bo@acme.com' })).body.error, /isn’t one of the signers/);
  assert.match((await swap({ from: 'kim@acme.com', to: 'kim@acme.com' })).body.error, /already one of the signers/);
  assert.match((await swap({ from: 'kim@acme.com', to: 'not an address' })).body.error, /isn't an email address/);
  const swapped = await swap({ from: 'Kim@acme.com', to: ' Bo@acme.com ' });
  assert.equal(swapped.status, 200, JSON.stringify(swapped.body));
  assert.deepEqual(swapped.body.signers.map((g) => [g.email, g.name, g.opened_at, g.signed_at]), [['bo@acme.com', 'Bo Lind', null, null]]);
  assert.equal((await anon('GET', `/api/public/sign/${oldTok}`)).status, 404); // Kim's link is dead
  assert.equal((await kim('GET', '/api/signatures')).body.waiting.some((x) => x.id === again.id), false);
  assert.deepEqual((await bo('GET', '/api/signatures')).body.waiting.map((x) => x.id), [again.id]);
  const bells = async (cl) => (await cl('GET', '/api/notifications')).body.items.map((n) => `${n.title} | ${n.body || ''}`);
  assert.ok((await bells(bo)).some((t) => /^Ana Admin asked you to sign “D”/.test(t)));
  assert.ok((await bells(kim)).includes('Ana Admin no longer needs you to sign “D” | Bo Lind signs instead'));
  // Swapped back, for what follows; someone who has signed can't be swapped (A is finished anyway).
  assert.equal((await swap({ from: 'bo@acme.com', to: 'kim@acme.com' })).status, 200);
  assert.match((await ana('POST', `/api/signatures/${a.id}/signer`, { from: 'kim@acme.com', to: 'bo@acme.com' })).body.error, /already finished/);
  // Remind all: everything still waiting that wasn't reminded within the hour, leaving out what is in the Trash.
  {
    q('UPDATE sign_requests SET reminded_at = NULL').run();
    const pend = q("SELECT id, file_id FROM sign_requests WHERE requested_by = (SELECT id FROM users WHERE username = 'ana@acme.com') AND status = 'pending'").all();
    assert.ok(pend.length >= 2, `${pend.length} pending`);
    q('UPDATE sign_requests SET reminded_at = ? WHERE id = ?').run(Date.now(), pend[0].id); // one was reminded just now
    const before = (await kim('GET', '/api/notifications')).body.items.filter((n) => /^Reminder: /.test(n.title)).length;
    const all = await ana('POST', '/api/signatures/remind-all');
    assert.equal(all.status, 200);
    assert.deepEqual(all.body, { requests: pend.length - 1, reminded: 1, names: ['Kim Park'], recently: 1 }); // Kim, counted once however many wait for her
    assert.equal((await kim('GET', '/api/notifications')).body.items.filter((n) => /^Reminder: /.test(n.title)).length, before + pend.length - 1);
    assert.deepEqual((await ana('POST', '/api/signatures/remind-all')).body, { requests: 0, reminded: 0, names: [], recently: pend.length });
    assert.deepEqual((await kim('POST', '/api/signatures/remind-all')).body, { requests: 0, reminded: 0, names: [], recently: 0 });
    // The list says when each was reminded, so the page can show the time instead of offering a reminder that would be refused.
    const reminded = (await ana('GET', '/api/signatures?status=pending')).body.sent;
    assert.ok(reminded.length && reminded.every((x) => Math.abs(x.reminded_at - Date.now()) < 60000), JSON.stringify(reminded.map((x) => x.reminded_at)));
    assert.ok(Math.abs((await ana('GET', `/api/signatures/file/${reminded[0].file_id}`)).body.current.reminded_at - Date.now()) < 60000);
    q('UPDATE sign_requests SET reminded_at = NULL').run();
  }
  // Opening the signing link is noted once, for the sender: “hasn't looked” is told from “looked, hasn't signed”.
  const sentD = async () => (await ana('GET', '/api/signatures?status=pending')).body.sent.find((x) => x.id === again.id).signers[0];
  assert.equal((await sentD()).opened_at, null);
  assert.equal(hD[0].signers[0].opened_at, null);
  const tok = q('SELECT token FROM sign_signers WHERE request_id = ?').get(again.id).token;
  assert.equal((await anon('GET', `/api/public/sign/${tok}`)).status, 200);
  const first = (await sentD()).opened_at;
  assert.ok(first > 0);
  await anon('GET', `/api/public/sign/${tok}`);
  assert.equal((await sentD()).opened_at, first); // the first time stays
  assert.equal((await hist(ana, fileOf(d)))[0].signers[0].opened_at, first);
  // While the document is in the Trash the link is on hold: looking at that page isn't counted.
  const e2 = await send('Opened E');
  await ana('PATCH', `/api/files/${fileOf(e2)}`, { trashed: true });
  const tokE = q('SELECT token FROM sign_signers WHERE request_id = ?').get(e2.id).token;
  assert.equal((await anon('GET', `/api/public/sign/${tokE}`)).body.on_hold, true);
  assert.equal(q('SELECT opened_at FROM sign_signers WHERE request_id = ?').get(e2.id).opened_at, null);
  assert.equal((await ana('POST', `/api/signatures/${e2.id}/cancel`)).status, 200);
  assert.equal((await ana('POST', `/api/signatures/${again.id}/cancel`)).status, 200);
  // Drive's lists say where each stands beside the name, and search can be narrowed by it.
  const inDrive = async (qs) => (await ana('GET', `/api/files?view=search&q=${qs}`)).body;
  const sig = Object.fromEntries((await ana('GET', '/api/files')).body.map((f) => [f.name, f.signature]));
  assert.deepEqual([sig.A, sig.B, sig.C, sig.D], ['complete', 'declined', 'pending', null]); // D was withdrawn: nothing to say
  assert.deepEqual((await inDrive('&signature=pending')).map((f) => f.name), ['C']);
  assert.deepEqual((await inDrive('&signature=complete')).map((f) => f.name), ['A']);
  assert.deepEqual((await inDrive('&signature=declined')).map((f) => f.name), ['B']);
  assert.deepEqual((await inDrive('B&signature=pending')).map((f) => f.name), []);
  assert.equal((await ana('GET', '/api/files?view=search&q=&signature=maybe')).status, 400);
  assert.deepEqual((await kim('GET', '/api/files?view=search&q=&signature=pending')).body, []); // only files she can open
  // A day it is needed by: kept with the request, said to the signer (list, signing page, notification); a bad one is refused.
  const eDoc = (await ana('POST', '/api/files/new', { kind: 'doc', name: 'E' })).body;
  assert.equal((await ana('POST', '/api/signatures', { file_id: eDoc.id, signers: ['kim@acme.com'], due: 'soon' })).status, 400);
  assert.equal((await ana('POST', '/api/signatures', { file_id: eDoc.id, signers: ['kim@acme.com'], due: '2031-02-30x' })).status, 400);
  const e = (await ana('POST', '/api/signatures', { file_id: eDoc.id, signers: ['kim@acme.com'], due: '2031-03-07' })).body;
  assert.equal(e.due, '2031-03-07');
  assert.equal((await ana('GET', '/api/signatures?status=pending')).body.sent.find((x) => x.id === e.id).due, '2031-03-07');
  assert.equal((await kim('GET', '/api/signatures')).body.waiting.find((x) => x.title === 'E').due, '2031-03-07');
  assert.equal((await anon('GET', `/api/public/sign/${await token('E')}`)).body.due, '2031-03-07');
  const bell = (await kim('GET', '/api/notifications')).body.items.find((n) => n.title === 'Ana Admin asked you to sign “E”');
  assert.equal(bell.body, 'Needed by Fri 7 Mar 2031');
  assert.equal((await ana('GET', '/api/signatures')).body.sent.find((x) => x.id === c.id).due, null); // none given: none
  // What waits for the signer is soonest-needed first, those with no day last.
  assert.deepEqual((await kim('GET', '/api/signatures')).body.waiting.map((x) => x.title), ['E', 'C']);
  // Whoever sent it can move the day, or take it away: the colleague still to sign is told; not anyone else's to move.
  assert.equal((await kim('POST', `/api/signatures/${e.id}/due`, { due: '2031-04-01' })).status, 403);
  assert.equal((await ana('POST', '/api/signatures/nope/due', { due: '2031-04-01' })).status, 404);
  assert.equal((await ana('POST', `/api/signatures/${e.id}/due`, { due: 'tomorrow' })).status, 400);
  const before = (await kim('GET', '/api/notifications')).body.items.length;
  assert.deepEqual((await ana('POST', `/api/signatures/${e.id}/due`, { due: '2031-04-01' })).body, { due: '2031-04-01', told: ['Kim Park'] });
  const moved = (await kim('GET', '/api/notifications')).body.items.find((n) => n.title === 'Ana Admin now needs “E” signed by Tue 1 Apr 2031');
  assert.equal(moved.body, 'It was Fri 7 Mar 2031');
  assert.match(moved.link, /^\/sign\//);
  assert.deepEqual((await ana('POST', `/api/signatures/${e.id}/due`, { due: '2031-04-01' })).body, { due: '2031-04-01', told: [] }); // the same day: nobody told again
  assert.equal((await kim('GET', '/api/notifications')).body.items.length, before + 1);
  assert.deepEqual((await ana('POST', `/api/signatures/${c.id}/due`, { due: '2031-01-01' })).body.told, ['Kim Park']);
  assert.deepEqual((await kim('GET', '/api/signatures')).body.waiting.map((x) => x.title), ['C', 'E']);
  assert.deepEqual((await ana('POST', `/api/signatures/${c.id}/due`, { due: null })).body, { due: null, told: ['Kim Park'] });
  assert.ok((await kim('GET', '/api/notifications')).body.items.some((n) => n.title === 'Ana Admin no longer needs “C” signed by a set day'));
  assert.equal((await ana('POST', `/api/signatures/${a.id}/due`, { due: '2031-04-01' })).status, 400); // signed by everyone: finished
  // When the day comes, the signer and the sender are each told once; again only if the day is moved and comes again.
  const { nudgeDueSignatures } = await import('../src/routes/signatures.js');
  const titlesOf = async (cl) => (await cl('GET', '/api/notifications')).body.items.map((n) => n.title);
  const count = async (cl, re) => (await titlesOf(cl)).filter((t) => re.test(t)).length;
  assert.equal(nudgeDueSignatures(Date.parse('2031-03-31T12:00:00Z')), 0); // not yet
  assert.equal(nudgeDueSignatures(Date.parse('2031-04-01T08:00:00Z')), 1);
  assert.equal(await count(kim, /^“E” needs your signature today$/), 1);
  assert.equal(await count(ana, /^“E” is still waiting for signatures, needed today$/), 1);
  const mine = (await ana('GET', '/api/notifications')).body.items.find((n) => /^“E” is still waiting/.test(n.title));
  assert.equal(mine.body, 'Waiting for Kim Park. Move the day or cancel it in Drive → Signatures.');
  assert.equal(nudgeDueSignatures(Date.parse('2031-04-01T09:00:00Z')), 0); // once
  assert.equal(nudgeDueSignatures(Date.parse('2031-04-02T09:00:00Z')), 0);
  // In the Trash on its day: nobody is told until it is back out, then (late) with the day in words.
  await ana('POST', `/api/signatures/${c.id}/due`, { due: '2031-05-05' });
  const cF = q('SELECT file_id FROM sign_requests WHERE id = ?').get(c.id).file_id;
  await ana('PATCH', `/api/files/${cF}`, { trashed: true });
  assert.equal(nudgeDueSignatures(Date.parse('2031-05-05T09:00:00Z')), 0);
  await ana('PATCH', `/api/files/${cF}`, { trashed: false });
  assert.equal(nudgeDueSignatures(Date.parse('2031-05-07T09:00:00Z')), 1);
  assert.equal(await count(kim, /^“C” needed your signature by Mon 5 May$/), 1);
  assert.equal(await count(ana, /^“C” is still waiting for signatures, needed by Mon 5 May$/), 1);
  await ana('POST', `/api/signatures/${c.id}/due`, { due: null });
  // Sent with a day that is already today: asking is the telling, no second notice.
  const gDoc = (await ana('POST', '/api/files/new', { kind: 'doc', name: 'G' })).body;
  const todayIs = new Date().toISOString().slice(0, 10);
  const g = (await ana('POST', '/api/signatures', { file_id: gDoc.id, signers: ['kim@acme.com'], due: todayIs })).body;
  assert.equal(nudgeDueSignatures(), 0);
  assert.equal(await count(kim, /^“G” needs your signature today$/), 0);
  assert.equal((await ana('POST', `/api/signatures/${g.id}/cancel`)).status, 200);
  assert.equal((await ana('POST', `/api/signatures/${e.id}/cancel`)).status, 200);
  // A document in the Trash, itself or with its folder: left out of both people's lists and the counts, back when restored.
  const cFile = q('SELECT file_id FROM sign_requests WHERE id = ?').get(c.id).file_id;
  const aFile = q('SELECT file_id FROM sign_requests WHERE id = ?').get(a.id).file_id;
  const binned = await ana('PATCH', `/api/files/${cFile}`, { trashed: true });
  assert.equal(binned.status, 200);
  assert.deepEqual(binned.body.held, { signatures: 1, approvals: 0 }); // the answer says what was still waiting on it
  assert.deepEqual((await ana('GET', '/api/signatures')).body.counts, { pending: 0, complete: 1, declined: 1 });
  assert.deepEqual(await titles('pending'), []);
  assert.deepEqual((await kim('GET', '/api/signatures')).body.waiting, []);
  // …and her signing link is on hold: it says so and can't be signed, until the document is taken back out.
  const cToken = q('SELECT token FROM sign_signers WHERE request_id = ?').get(c.id).token;
  assert.equal((await anon('GET', `/api/public/sign/${cToken}`)).body.on_hold, true);
  assert.deepEqual((await anon('GET', `/api/public/sign/${cToken}`)).body.signers, [{ name: 'Kim Park', email: 'kim@acme.com', signed: false }]); // named from her account
  const held = await anon('POST', `/api/public/sign/${cToken}`, { name: 'Kim Park', image: null, agree: true });
  assert.equal(held.status, 400);
  assert.match(held.body.error, /Ana Admin has put this in the Trash/);
  assert.equal(q('SELECT signed_at FROM sign_signers WHERE request_id = ?').get(c.id).signed_at, null);
  // Nor declined, and the sender can't send reminders to a page that can't be signed.
  const heldNo = await anon('POST', `/api/public/sign/${cToken}/decline`, { reason: 'No' });
  assert.equal(heldNo.status, 400);
  assert.match(heldNo.body.error, /Ana Admin has put this in the Trash/);
  assert.equal(q('SELECT status FROM sign_requests WHERE id = ?').get(c.id).status, 'pending');
  const heldRemind = await ana('POST', `/api/signatures/${c.id}/remind`);
  assert.equal(heldRemind.status, 400);
  assert.match(heldRemind.body.error, /in the Trash/);
  assert.equal(q('SELECT reminded_at FROM sign_requests WHERE id = ?').get(c.id).reminded_at, null);
  const back = await ana('PATCH', `/api/files/${cFile}`, { trashed: false });
  assert.equal(back.status, 200);
  assert.equal(back.body.held, undefined);
  // A folder says what's inside it; something with nothing waiting says nothing.
  const box = (await ana('POST', '/api/files/folder', { name: 'Held box' })).body;
  const inBox = (await ana('POST', '/api/files/new', { kind: 'doc', name: 'In box', parent_id: box.id })).body;
  assert.equal((await ana('POST', '/api/signatures', { file_id: inBox.id, signers: ['kim@acme.com'] })).status, 201);
  q("INSERT INTO approvals (id, file_id, requested_by, message, status, created_at) VALUES ('held-a1', ?, (SELECT owner_id FROM files WHERE id = ?), '', 'pending', ?)").run(inBox.id, inBox.id, Date.now()); // an approval still waiting on it
  assert.deepEqual((await ana('PATCH', `/api/files/${box.id}`, { trashed: true })).body.held, { signatures: 1, approvals: 1 });
  const plain = (await ana('POST', '/api/files/new', { kind: 'doc', name: 'Plain' })).body;
  assert.equal((await ana('PATCH', `/api/files/${plain.id}`, { trashed: true })).body.held, undefined);
  assert.equal((await ana('PATCH', `/api/files/${box.id}`, { trashed: false })).status, 200);
  assert.equal((await ana('POST', `/api/signatures/${q("SELECT id FROM sign_requests WHERE file_id = ?").get(inBox.id).id}/cancel`)).status, 200);
  assert.equal((await anon('GET', `/api/public/sign/${cToken}`)).body.on_hold, false);
  assert.deepEqual((await kim('GET', '/api/signatures')).body.waiting.map((x) => x.title), ['C']);
  const folder = (await ana('POST', '/api/files/folder', { name: 'Old' })).body;
  assert.equal((await ana('PATCH', `/api/files/${aFile}`, { parent_id: folder.id })).status, 200);
  assert.equal((await ana('PATCH', `/api/files/${folder.id}`, { trashed: true })).status, 200);
  assert.deepEqual((await ana('GET', '/api/signatures')).body.counts, { pending: 1, complete: 0, declined: 1 });
  assert.deepEqual(await titles('complete'), []);
  assert.equal((await ana('PATCH', `/api/files/${folder.id}`, { trashed: false })).status, 200);
  assert.deepEqual((await ana('GET', '/api/signatures')).body.counts, { pending: 1, complete: 1, declined: 1 });
  // One still waiting behind 50 newer finished ones is found when narrowed.
  q('UPDATE sign_requests SET created_at = 1 WHERE id = ?').run(c.id);
  const row = q('SELECT * FROM sign_requests WHERE id = ?').get(a.id);
  const cols = Object.keys(row);
  for (let i = 0; i < 50; i++) q(`INSERT INTO sign_requests (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((k) => (k === 'id' ? `many${i}` : k === 'created_at' ? row.created_at + 1 + i : row[k])));
  assert.equal((await ana('GET', '/api/signatures')).body.sent.some((x) => x.id === c.id), false);
  assert.deepEqual(await titles('pending'), ['C']);
  assert.deepEqual((await ana('GET', '/api/signatures')).body.counts, { pending: 1, complete: 51, declined: 1 });
  assert.ok(b.id);
});

test('what came back: declined and not sent again since, for Home', async () => {
  const doc = (await ana('POST', '/api/files/new', { kind: 'doc', name: 'Came back' })).body;
  const back = async (who = ana) => (await who('GET', '/api/signatures')).body.came_back.filter((x) => x.file_id === doc.id);
  const made = await ana('POST', '/api/signatures', { file_id: doc.id, signers: ['kim@acme.com'] });
  assert.equal(made.status, 201);
  assert.deepEqual(await back(), [], 'still waiting');
  const tok = q('SELECT token FROM sign_signers WHERE request_id = ?').get(made.body.id).token;
  assert.equal((await anon('POST', `/api/public/sign/${tok}/decline`, { reason: 'Wrong fee' })).status, 200);
  assert.deepEqual((await back()).map((x) => [x.status, x.decline_reason, !!x.declined_by]), [['declined', 'Wrong fee', true]]);
  assert.deepEqual(await back(kim), [], 'only for whoever sent it');
  assert.equal((await kim('POST', `/api/signatures/${made.body.id}/let-go`)).status, 403);
  assert.deepEqual((await ana('POST', `/api/signatures/${made.body.id}/let-go`)).body, { ok: true, let_go: true });
  assert.deepEqual(await back(), [], 'left as it is');
  assert.equal((await ana('GET', '/api/signatures?status=declined&limit=500')).body.sent.find((x) => x.id === made.body.id).let_go, true, 'still in Drive → Signatures, marked');
  assert.deepEqual((await ana('POST', `/api/signatures/${made.body.id}/let-go`, { undo: true })).body, { ok: true, let_go: false });
  assert.equal((await back()).length, 1);
  assert.equal((await ana('PATCH', `/api/files/${doc.id}`, { trashed: true })).status, 200);
  assert.deepEqual(await back(), [], 'set aside in the Trash');
  assert.equal((await ana('PATCH', `/api/files/${doc.id}`, { trashed: false })).status, 200);
  assert.equal((await back()).length, 1);
  q('UPDATE sign_requests SET completed_at = ? WHERE id = ?').run(Date.now() - 31 * 864e5, made.body.id);
  assert.deepEqual(await back(), [], 'more than 30 days ago');
  q('UPDATE sign_requests SET completed_at = ? WHERE id = ?').run(Date.now(), made.body.id);
  assert.equal((await ana('POST', '/api/signatures', { file_id: doc.id, signers: ['kim@acme.com'], again_of: made.body.id })).status, 201);
  assert.deepEqual(await back(), [], 'sent again: being dealt with');
  const waitingNow = (await ana('GET', `/api/signatures/file/${doc.id}`)).body.current;
  assert.equal((await ana('POST', `/api/signatures/${waitingNow.id}/let-go`)).status, 400, 'not while it waits');
});

test('order=pressing on what you sent: the earliest needed-by day first, then those with no day, oldest first', async () => {
  const send = async (name, due) => {
    const doc = (await ana('POST', '/api/files/new', { kind: 'doc', name })).body;
    assert.equal((await ana('POST', '/api/signatures', { file_id: doc.id, signers: ['kim@acme.com'], ...(due && { due }) })).status, 201);
  };
  await send('Press none'); await send('Press late', '2020-01-05'); await send('Press soon', '2031-03-01');
  const titles = async (qs) => (await ana('GET', `/api/signatures?status=pending&limit=500${qs}`)).body.sent.map((x) => x.title).filter((n) => n.startsWith('Press '));
  assert.deepEqual(await titles('&order=pressing'), ['Press late', 'Press soon', 'Press none']);
  assert.deepEqual(await titles(''), ['Press soon', 'Press late', 'Press none']);
  assert.equal((await ana('GET', '/api/signatures?status=pending&order=pressing&limit=1')).body.sent[0].title, 'Press late');
});

test('what waits for your signature: soonest needed first, then the longest waiting', async () => {
  const send = async (name, due) => {
    const doc = (await ana('POST', '/api/files/new', { kind: 'doc', name })).body;
    const made = await ana('POST', '/api/signatures', { file_id: doc.id, signers: ['kim@acme.com'], ...(due && { due }) });
    assert.ok(made.status < 300, JSON.stringify(made.body));
    return doc.id;
  };
  const [d1, d2] = [await send('Order one'), await send('Order two')];
  await send('Order three', '2031-05-01');
  q('UPDATE sign_requests SET created_at = ? WHERE file_id = ?').run(Date.now() - 2 * 864e5, d1);
  q('UPDATE sign_requests SET created_at = ? WHERE file_id = ?').run(Date.now() - 864e5, d2);
  const titles = (await kim('GET', '/api/signatures')).body.waiting.map((x) => x.title).filter((t) => t.startsWith('Order '));
  assert.deepEqual(titles, ['Order three', 'Order one', 'Order two']);
});
