// e2e-env: GOOGLE_TOKEN_URL=http://127.0.0.1:8193/token GOOGLE_ADMIN_URL=http://127.0.0.1:8193 GOOGLE_API_URL=http://127.0.0.1:8193 GOOGLE_PEOPLE_URL=http://127.0.0.1:8193 GOOGLE_CHAT_URL=http://127.0.0.1:8193 GOOGLE_FORMS_URL=http://127.0.0.1:8193 GOOGLE_TASKS_URL=http://127.0.0.1:8193 GOOGLE_KEEP_URL=http://127.0.0.1:8193 GOOGLE_GMAIL_URL=http://127.0.0.1:8193 GOOGLE_RESUME_AFTER_MS=1500 GOOGLE_RETRY_AFTER_MS=1000
// e2e-restart (the server is stopped in the middle of a move; like Docker, it is started again)
// A whole-company move from Google cut short by a server restart picks itself up and goes to its end.
import { chromium } from 'playwright';
const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, ''); // the repository
const SP = process.argv[2];
const B = process.env.BASE || 'http://localhost:8080';
const browser = await chromium.launch();
let errors = [];
let failed = 0;
const mk = async (who) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && !/40[0-4]|50[0-9]|Failed to fetch|ERR_CONNECTION|WebSocket|Content Security|sandboxed/.test(m.text()) && errors.push(`${who}: ${m.text()}`));
  return p;
};
const page = await mk('olivia');
const step = async (name, fn, p = page) => {
  try { await fn(); console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0], (String(e.stack).match(/e2e[\w-]*\.mjs:\d+/g) || []).slice(0, 2).join(' ')); await p.screenshot({ path: `${SP}/shots/fail-${name.replace(/\W+/g, '_')}.png` }); }
};
const api = (p, method, url, body) => p.evaluate(async ([m, u, b]) => {
  const r = await fetch('/api' + u, { method: m, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, url, body]);
const signIn = async (p, email) => { await p.goto(B); await p.evaluate(async (e) => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: e, password: 'password123' }) }), email); };
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; for (;;) { v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 150)); } };
await step('setup', async () => {
  await page.goto(B);
  await page.getByLabel('Your company name').fill('Acme Trading');
  await page.getByLabel('Company domain').fill('acme.com');
  await page.getByLabel('Your full name').fill('Olivia Owner');
  await page.getByLabel('Address before @').fill('olivia');
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByLabel('Confirm password').fill('password123');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.getByRole('link', { name: 'Drive', exact: true }).first().waitFor();
});
const http = await import('node:http');
const crypto = await import('node:crypto');
const fs = await import('node:fs');
const { execSync } = await import('node:child_process');
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = JSON.stringify({ type: 'service_account', client_email: 'mover@acme-project.iam.gserviceaccount.com', client_id: '1234567890', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
// A stand-in for Google. While `hold` is on, Kim's calendars aren't answered: the move waits on her.
let hold = false, kimAsked = 0, boFails = 0, boAsked = 0, extra = false, extraFails = 0, extraAsked = 0, team = false, teamFails = 0, teamAsked = 0, talk = false, talkFails = 0, talkAsked = 0;
let spacesListedBy = [];
const waiting = [];
const g = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/token') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => json(200, { access_token: `tok:${JSON.parse(Buffer.from(String(new URLSearchParams(body).get('assertion')).split('.')[1], 'base64url')).sub}`, expires_in: 3600 }));
    return undefined;
  }
  const me = String(req.headers.authorization || '').replace('Bearer tok:', '');
  if (u.pathname === '/calendar/v3/users/me/calendarList') {
    const answer = () => json(200, { items: [{ id: 'main', summary: me, primary: true }] });
    if (me === 'kim@acme.com') { kimAsked++; if (hold) return waiting.push(answer); }
    if (me === 'bo@acme.com') { boAsked++; if (boFails > 0) { boFails--; return json(401, { error: { message: 'Invalid Credentials' } }); } }
    return answer();
  }
  if (u.pathname === '/calendar/v3/calendars/main/events') return json(200, { items: [{ id: `e-${me}`, summary: `Review for ${me}`, start: { dateTime: '2026-12-03T09:00:00Z' }, end: { dateTime: '2026-12-03T10:00:00Z' } }] });
  if (u.pathname === '/v1/people/me/connections') return json(200, { connections: [{ resourceName: 'people/1', names: [{ displayName: `Supplier of ${me}` }], emailAddresses: [{ value: 'supplier@example.com' }] }] });
  if (u.pathname === '/admin/directory/v1/groups') return json(200, { groups: [] });
  if (u.pathname === '/admin/directory/v1/customer/my_customer/resources/calendars') return json(200, { items: [] });
  if (u.pathname === '/tasks/v1/users/@me/lists') return json(200, { items: [] });
  if (u.pathname === '/v1/notes') return json(200, {});
  if (u.pathname === '/v1/spaces') spacesListedBy.push(me);
  if (u.pathname === '/v1/spaces') return json(200, { spaces: talk && me !== 'olivia@acme.com' ? [{ name: 'spaces/S9', displayName: 'Team talk', spaceType: 'SPACE' }] : [] });
  if (u.pathname === '/v1/spaces/S9/members') return json(200, { memberships: [{ member: { name: 'users/2', displayName: 'Bo Lind', type: 'HUMAN' } }, { member: { name: 'users/3', displayName: 'Kim Park', type: 'HUMAN' } }] });
  if (u.pathname === '/v1/spaces/S9/messages') { talkAsked++; if (talkFails > 0) { talkFails--; return json(404, { error: { message: 'Space not found' } }); } return json(200, { messages: [{ sender: { name: 'users/2' }, createTime: '2026-11-02T09:00:00Z', text: 'Stand-up moves to ten' }] }); }
  if (u.pathname === '/drive/v3/drives') return json(200, { drives: team ? [{ id: 'd9', name: 'Team' }] : [] });
  if (u.pathname === '/drive/v3/files/d9/permissions') return json(200, { permissions: [{ type: 'user', role: 'organizer', emailAddress: 'kim@acme.com' }, { type: 'user', role: 'writer', emailAddress: 'bo@acme.com' }] });
  if (u.pathname === '/drive/v3/files' && u.searchParams.get('driveId')) return json(200, { files: u.searchParams.get('q')?.startsWith("'d9'") ? [{ id: 't1', name: 'Team plan.txt', mimeType: 'text/plain', size: '4' }, { id: 't2', name: 'Team notes.txt', mimeType: 'text/plain', size: '5' }] : [] });
  if (u.pathname === '/drive/v3/files/t1') { res.writeHead(200); return res.end('plan'); }
  if (u.pathname === '/drive/v3/files/t2') { teamAsked++; if (teamFails > 0) { teamFails--; return json(404, { error: { message: 'File not found' } }); } res.writeHead(200); return res.end('notes'); }
  if (u.pathname === '/drive/v3/files') return json(200, u.searchParams.get('q')?.startsWith("'root'") ? { files: [{ id: `f-${me}`, name: `Plan of ${me}.txt`, mimeType: 'text/plain', size: '4' }, ...(extra && me === 'bo@acme.com' ? [{ id: 'x-bo', name: 'Notes of Bo.txt', mimeType: 'text/plain', size: '5' }] : [])] } : { files: [] });
  if (u.pathname === '/drive/v3/files/x-bo') { extraAsked++; if (extraFails > 0) { extraFails--; return json(404, { error: { message: 'File not found' } }); } res.writeHead(200); return res.end('notes'); }
  if (/^\/drive\/v3\/files\/f-/.test(u.pathname)) { res.writeHead(200); return res.end('plan'); }
  if (u.pathname === '/admin/directory/v1/users') return json(200, { users: [
    { id: '1', primaryEmail: 'olivia@acme.com', name: { fullName: 'Olivia Owner' }, isAdmin: true },
    { id: '2', primaryEmail: 'bo@acme.com', name: { fullName: 'Bo Lind' } },
    { id: '3', primaryEmail: 'kim@acme.com', name: { fullName: 'Kim Park' } },
  ] });
  json(404, {});
});
await new Promise((r) => g.listen(8193, '127.0.0.1', r));
const card = page.getByRole('region', { name: 'Everyone from Google Workspace' });
const runNow = async () => (await api(page, 'GET', '/orgs/current/migration/google')).body?.run;
await step('a whole-company move is under way: Bo is done, Kim is being read', async () => {
  const saved = await api(page, 'PUT', '/orgs/current/migration/google', { key, admin: 'olivia@acme.com' });
  if (saved.status !== 200) throw new Error(`connecting: ${JSON.stringify(saved).slice(0, 300)}`);
  const found = (await api(page, 'GET', '/orgs/current/migration/google/people')).body;
  const made = await api(page, 'POST', '/users/import', { csv: found.csv });
  if (made.status !== 200) throw new Error(`accounts: ${JSON.stringify(made).slice(0, 300)}`);
  hold = true;
  const started = await api(page, 'POST', '/orgs/current/migration/google/bring', { anyway: true });
  if (started.status !== 202) throw new Error(`starting: ${JSON.stringify(started).slice(0, 300)}`);
  await until(async () => { const r = await runNow(); return r?.status === 'running' && r.people.some((p) => p.status === 'done') && waiting.length > 0; }, 30000);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByRole('status', { name: 'Bringing everyone over' }).getByText(/of 3 done/).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/restart-before.png`, fullPage: true });
});
await step('the server restarts in the middle: the move picks itself up, skips who was done, and finishes', async () => {
  const before = await runNow();
  const doneBefore = before.people.filter((p) => p.status === 'done').map((p) => p.email);
  const port = new URL(B).port || '8080';
  const pid = execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`).toString().trim().split('\n')[0];
  if (!/^\d+$/.test(pid)) throw new Error(`the server's process: ${pid}`);
  process.kill(Number(pid), 'SIGKILL'); // (cut off, as a crash or a power cut would)
  hold = false; waiting.length = 0; // Google answers again
  const asked = kimAsked;
  // Back up (started again, as Docker would), and the run goes on by itself: nobody clicks anything.
  await until(async () => { try { return (await fetch(`${B}/api/health`)).status < 500; } catch { return false; } }, 30000);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByText(/finished \(picked up again after a server restart\)/).waitFor({ timeout: 60000 });
  const after = await runNow();
  if (after.status !== 'done' || after.resumed !== 1) throw new Error(`the run now: ${JSON.stringify([after.status, after.resumed])}`);
  // Who was finished before the restart wasn't read again; Kim, cut off half-way, was.
  const skipped = after.people.filter((p) => p.status === 'skipped').map((p) => p.email);
  if (doneBefore.some((e) => !skipped.includes(e)) || after.people.find((p) => p.email === 'kim@acme.com').status !== 'done' || kimAsked <= asked) throw new Error(`after: ${JSON.stringify([doneBefore, after.people.map((p) => [p.email, p.status]), kimAsked, asked])}`);
  await prog.locator('li', { hasText: 'Kim Park' }).getByText(/✓ 1 file, 1 event, 1 contact/).waitFor();
  // Nothing came twice: one Plan and one Review for each person.
  await signIn(page, 'olivia@acme.com');
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByRole('button', { name: 'Verify the move' }).click();
  await card.getByRole('group', { name: 'What arrived' }).getByText(/^Everything at Google is here: 3 files, 3 contacts and 3 events/).waitFor({ timeout: 30000 });
  const log = JSON.stringify((await api(page, 'GET', '/audit?limit=50')).body);
  if (!/resumed/.test(log)) throw new Error(`the activity log: ${log.slice(0, 400)}`);
  // Olivia, who started it, is told that it finished after all, in the words of the card.
  const told = JSON.stringify((await api(page, 'GET', '/notifications')).body);
  if (!/The move from Google has finished: Everything at Google is here: 3 people\./.test(told)) throw new Error(`the notifications: ${told.slice(0, 500)}`);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/restart-after.png`, fullPage: true });
  errors = []; // (requests cut off while the server was down)
});
await step('“Verify the move” says how far the count has got, person by person, while it is going', async () => {
  hold = true; // Kim's calendars aren't answered: the count waits on her
  await card.getByRole('button', { name: 'Verify the move' }).click();
  await card.getByRole('status', { name: 'Counting against Google' }).getByText(/Counting what is at Google against what is here: 2 of 3 people so far/).waitFor({ timeout: 30000 });
  await page.screenshot({ path: `${SP}/shots/restart-counting.png`, fullPage: true });
  hold = false; waiting.splice(0).forEach((answer) => answer()); // Google answers again
  await card.getByRole('status', { name: 'Counting against Google' }).waitFor({ state: 'detached', timeout: 30000 });
  const now = await api(page, 'GET', '/orgs/current/migration/google');
  if (now.body.counting) throw new Error(`still counting: ${JSON.stringify(now.body.counting)}`);
});
await step('A count that is going can be stopped from the card: it says so, and keeps nothing of it', async () => {
  const before = (await api(page, 'GET', '/orgs/current/migration/google/switch')).body;
  hold = true;
  await card.getByRole('button', { name: 'Verify the move' }).click();
  const line = card.getByRole('status', { name: 'Counting against Google' });
  await line.getByText(/2 of 3 people so far/).waitFor({ timeout: 30000 });
  await line.getByRole('button', { name: 'Stop counting' }).click();
  await line.getByText(/Stopping after the people it is on\./).waitFor({ timeout: 10000 });
  hold = false; waiting.splice(0).forEach((answer) => answer());
  await card.getByText(/The count was stopped after 3 of 3 people; nothing of it was kept\./).waitFor({ timeout: 30000 });
  await line.waitFor({ state: 'detached', timeout: 10000 });
  await page.screenshot({ path: `${SP}/shots/restart-stopped-count.png`, fullPage: true });
  const stopAgain = await api(page, 'POST', '/orgs/current/migration/google/verify/stop');
  if (stopAgain.status !== 409) throw new Error(`stopping when none is going: ${stopAgain.status}`);
  const after = (await api(page, 'GET', '/orgs/current/migration/google/switch')).body;
  if (JSON.stringify(after.steps) !== JSON.stringify(before.steps)) throw new Error(`the verification changed: ${JSON.stringify(after.steps).slice(0, 600)}`);
  errors = []; // (the stopped count answers 400)
});
await step('“Bring what’s new since” cut short the same way: who was finished stays finished, and isn’t read again', async () => {
  hold = true;
  const started = await api(page, 'POST', '/orgs/current/migration/google/bring', { again: true, anyway: true });
  if (started.status !== 202) throw new Error(`starting: ${JSON.stringify(started).slice(0, 300)}`);
  await until(async () => { const r = await runNow(); return r?.status === 'running' && r.people.some((p) => p.email === 'bo@acme.com' && p.status === 'done') && waiting.length > 0; }, 30000);
  const port = new URL(B).port || '8080';
  process.kill(Number(execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`).toString().trim().split('\n')[0]), 'SIGKILL');
  hold = false; waiting.length = 0;
  await until(async () => { try { return (await fetch(`${B}/api/health`)).status < 500; } catch { return false; } }, 30000);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByText(/3 of 3 done · finished \(picked up again after a server restart\)/).waitFor({ timeout: 60000 });
  await prog.locator('li', { hasText: 'Bo Lind' }).getByText(/\(done before the restart\)/).waitFor();
  if (await prog.locator('li', { hasText: 'Kim Park' }).getByText(/done before the restart/).count()) throw new Error('Kim, cut off half-way, is shown as done before the restart');
  const after = await runNow();
  if (!after.again || after.resumed !== 1 || !after.people.find((p) => p.email === 'bo@acme.com').carried || after.people.find((p) => p.email === 'kim@acme.com').carried) throw new Error(`the run now: ${JSON.stringify([after.again, after.resumed, after.people.map((p) => [p.email, p.status, p.carried])])}`);
  await prog.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/restart-again.png`, fullPage: true });
  errors = [];
});
await step('someone Google wouldn’t answer for is tried a second time by the move itself: nobody clicks again', async () => {
  boFails = 1; // (a passing fault at Google that asking again at once doesn't cure: Bo's sign-in is refused the first time)
  const asked = boAsked;
  const started = await api(page, 'POST', '/orgs/current/migration/google/bring', { again: true, anyway: true });
  if (started.status !== 202) throw new Error(`starting: ${JSON.stringify(started).slice(0, 300)}`);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.locator('li', { hasText: 'Bo Lind' }).getByText(/\(read on a second try\)/).waitFor({ timeout: 40000 }).catch(async () => { throw new Error(`no second try shown: ${JSON.stringify([(await runNow()).people.find((p) => p.email === 'bo@acme.com'), boAsked, boFails]).slice(0, 500)}`); });
  await prog.getByText(/3 of 3 done · finished/).waitFor({ timeout: 30000 });
  const after = await runNow();
  const bo = after.people.find((p) => p.email === 'bo@acme.com');
  if (after.status !== 'done' || bo.status !== 'done' || !bo.second_try || !/Invalid Credentials|401|refused|sign/i.test(bo.first_error || '') || boAsked < asked + 2) throw new Error(`the run now: ${JSON.stringify([after.status, bo, boAsked, asked]).slice(0, 400)}`);
  if (after.people.some((p) => p.email !== 'bo@acme.com' && p.second_try)) throw new Error('someone who was read the first time was tried again');
  await prog.getByLabel('Verified against Google').getByText(/✓ everything at Google is here/).waitFor({ timeout: 30000 });
  await prog.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/restart-second-try.png`, fullPage: true });
  errors = [];
});
await step('a file Google wouldn’t give the first time comes on the run’s own second try: just that file, nobody clicks', async () => {
  extra = true; extraFails = 1; // (Bo has a new file at Google, and the first download of it is refused)
  const started = await api(page, 'POST', '/orgs/current/migration/google/bring', { again: true, anyway: true });
  if (started.status !== 202) throw new Error(`starting: ${JSON.stringify(started).slice(0, 300)}`);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.locator('li', { hasText: 'Bo Lind' }).getByText(/\(1 more file came on a second try\)/).waitFor({ timeout: 40000 }).catch(async () => { throw new Error(`no second try shown: ${JSON.stringify([(await runNow()).people.find((p) => p.email === 'bo@acme.com'), extraAsked, extraFails]).slice(0, 600)}`); });
  await prog.getByText(/3 of 3 done · finished/).waitFor({ timeout: 30000 });
  const after = await runNow();
  const bo = after.people.find((p) => p.email === 'bo@acme.com');
  if (bo.second_files !== 1 || bo.missing !== 0 || bo.second_try || extraAsked !== 2) throw new Error(`the run now: ${JSON.stringify([bo, extraAsked]).slice(0, 400)}`);
  await prog.getByLabel('Verified against Google').getByText(/✓ everything at Google is here \(4 files/).waitFor({ timeout: 30000 });
  await prog.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/restart-second-file.png`, fullPage: true });
  errors = [];
});
await step('a shared drive’s file Google wouldn’t give the first time comes on the run’s own second pass over the drives', async () => {
  team = true; teamFails = 1; // (a shared drive appears at Google; the first download of one of its files is refused)
  const started = await api(page, 'POST', '/orgs/current/migration/google/bring', { again: true, anyway: true });
  if (started.status !== 202) throw new Error(`starting: ${JSON.stringify(started).slice(0, 300)}`);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  const line = prog.getByRole('group', { name: 'Shared drives from Google' }).locator('li', { hasText: 'Team' });
  await line.getByText(/1 file couldn’t be downloaded from Google \(Team notes\.txt\).*\(1 more file came on a second try\)/).waitFor({ timeout: 40000 }).catch(async () => { throw new Error(`no second try shown: ${JSON.stringify([(await runNow()).drives, teamAsked, teamFails]).slice(0, 600)}`); });
  await prog.getByText(/3 of 3 done · finished/).waitFor({ timeout: 30000 });
  const after = await runNow();
  if (after.drives[0].second_files !== 1 || after.drives[0].missing !== 0 || teamAsked !== 2) throw new Error(`the run now: ${JSON.stringify([after.drives, teamAsked]).slice(0, 400)}`);
  await prog.getByLabel('Verified against Google').getByText(/✓ everything at Google is here \(4 files, .*2 files in shared drives\)/).waitFor({ timeout: 30000 });
  // The downloaded report and the activity log say it too.
  const report = (await api(page, 'GET', '/orgs/current/migration/google/report')).body.csv;
  if (!/Shared drive,Team,,Brought over,[^\n]*1 more file came on a second try/.test(report)) throw new Error(`the report: ${report.slice(0, 900)}`);
  const log2 = JSON.stringify((await api(page, 'GET', '/audit?limit=50')).body);
  if (!/Shared drive: Team/.test(log2) || !/second_try/.test(log2)) throw new Error(`the activity log: ${log2.slice(0, 500)}`);
  await prog.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/restart-second-drive.png`, fullPage: true });
  errors = [];
});
await step('a Chat conversation Google wouldn’t give the first time comes on the run’s own second try', async () => {
  spacesListedBy = [];
  talk = true; talkFails = 2; // (a space Bo and Kim are in; its messages are refused to both of them the first time round)
  const started = await api(page, 'POST', '/orgs/current/migration/google/bring', { again: true, anyway: true });
  if (started.status !== 202) throw new Error(`starting: ${JSON.stringify(started).slice(0, 300)}`);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByLabel('Chat history from Google').getByText(/1 more conversation came on a second try/).waitFor({ timeout: 40000 }).catch(async () => { throw new Error(`no second try shown: ${JSON.stringify([(await runNow()).chat, (await runNow()).chat_error, talkAsked, talkFails]).slice(0, 600)}`); });
  await prog.getByText(/3 of 3 done · finished/).waitFor({ timeout: 30000 });
  const after = await runNow();
  if (after.chat.second_spaces !== 1 || after.chat.second_messages !== 1 || after.chat.refused !== 0 || talkAsked !== 3) throw new Error(`the run now: ${JSON.stringify([after.chat, talkAsked]).slice(0, 400)}`);
  if (after.verified?.chat?.join() !== '1,1') throw new Error(`the count: ${JSON.stringify(after.verified)}`);
  // The card opens with how it went, in a sentence, and the one next thing to do.
  const how = await prog.getByLabel('How the move went').textContent();
  if (!/^✓ Everything at Google is here: 3 people, 1 shared drive, 1 Chat conversation\. 1 thing came on the run’s own second try\. Nothing left to do here: Ready to switch\? lists what remains before you stop using Google\.$/.test(how)) throw new Error(`how it went: ${how}`);
  // The same sentence heads the downloaded report, and went to the admin who started the move as a notification.
  const csv9 = (await api(page, 'GET', '/orgs/current/migration/google/report')).body.csv;
  if (!/^Kind,Name,Email,Result,What came,Problems\r\nSummary,How the move went,,Everything is here,"Everything at Google is here: 3 people, 1 shared drive, 1 Chat conversation\. 1 thing came on the run’s own second try\.",\r\n/.test(csv9)) throw new Error(`the report’s first rows: ${csv9.slice(0, 400)}`);
  const notes9 = JSON.stringify((await api(page, 'GET', '/notifications')).body);
  if (!/The move from Google has finished: Everything at Google is here: 3 people, 1 shared drive, 1 Chat conversation/.test(notes9)) throw new Error(`the notifications: ${notes9.slice(0, 600)}`);
  // The second try asked only as the two it was refused to: Olivia, who isn't in it, had her conversations listed once.
  const by = (e) => spacesListedBy.filter((x) => x === e).length;
  if (by('olivia@acme.com') !== 1 || by('bo@acme.com') !== 2 || by('kim@acme.com') !== 2) throw new Error(`who was asked: ${JSON.stringify(spacesListedBy)}`);
  const report = (await api(page, 'GET', '/orgs/current/migration/google/report')).body.csv;
  if (!/Chat,Google Chat history,,Brought over,[^\n]*1 more conversation \(1 message\) came on a second try/.test(report)) throw new Error(`the report: ${report.slice(0, 1200)}`);
  await prog.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/restart-second-chat.png`, fullPage: true });
  errors = [];
});
g.close();
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
process.exit(failed ? 1 : 0);
