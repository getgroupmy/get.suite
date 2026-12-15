// e2e-env: GOOGLE_TOKEN_URL=http://127.0.0.1:8194/token GOOGLE_ADMIN_URL=http://127.0.0.1:8194 GOOGLE_API_URL=http://127.0.0.1:8194 GOOGLE_PEOPLE_URL=http://127.0.0.1:8194 GOOGLE_CHAT_URL=http://127.0.0.1:8194 GOOGLE_FORMS_URL=http://127.0.0.1:8194 GOOGLE_TASKS_URL=http://127.0.0.1:8194 GOOGLE_KEEP_URL=http://127.0.0.1:8194 GOOGLE_GMAIL_URL=http://127.0.0.1:8194 GOOGLE_MAX_PEOPLE=2
// A Google directory with more people than the server reads: the card says so, rather than leaving people out quietly.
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
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = JSON.stringify({ type: 'service_account', client_email: 'mover@acme-project.iam.gserviceaccount.com', client_id: '1234567890', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
// A stand-in for Google: three people, given two at a time.
let dirPages = 0; // (pages of the list of people asked for)
let boLeft = false; // (Bo suspended at Google, after his account here was made)
let tasksFor = false; // (Google Tasks not delegated for Bo, until the admin adds it: the run then can't look for anyone's after him)
const g = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/token') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { sub, scope } = JSON.parse(Buffer.from(String(new URLSearchParams(body).get('assertion')).split('.')[1], 'base64url'));
      if (!tasksFor && sub === 'bo@acme.com' && /tasks\.readonly/.test(scope)) return json(401, { error: 'unauthorized_client' });
      return json(200, { access_token: 'tok', expires_in: 3600 });
    });
    return undefined;
  }
  if (u.pathname === '/admin/directory/v1/users') dirPages++;
  if (u.pathname === '/admin/directory/v1/users') return json(200, u.searchParams.get('pageToken') === 'p2'
    ? { users: [{ id: '3', primaryEmail: 'kim@acme.com', name: { fullName: 'Kim Park' } }] }
    : { users: [{ id: '2', primaryEmail: 'bo@acme.com', name: { fullName: 'Bo Lind' }, suspended: boLeft, relations: [{ type: 'manager', value: 'olivia@acme.com' }] }, { id: '4', primaryEmail: 'cy@acme.com', name: { fullName: 'Cy Moss' } }], nextPageToken: 'p2' });
  // Each person has one file in their Drive at Google.
  if (u.pathname === '/drive/v3/files' && !u.searchParams.get('driveId')) return json(200, u.searchParams.get('q')?.startsWith("'root'") ? { files: [{ id: 'f1', name: 'Plan.txt', mimeType: 'text/plain', size: '4' }] } : { files: [] });
  if (u.pathname === '/drive/v3/files/f1') { res.writeHead(200); return res.end('plan'); }
  return json(200, {});
});
await new Promise((r) => g.listen(8194, '127.0.0.1', r));
const card = page.getByRole('region', { name: 'Everyone from Google Workspace' });
await step('more people at Google than are read: the people found say so, and so does “Ready to switch?”', async () => {
  const saved = await api(page, 'PUT', '/orgs/current/migration/google', { key, admin: 'olivia@acme.com' });
  if (saved.status !== 200) throw new Error(`connecting: ${JSON.stringify(saved).slice(0, 300)}`);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByRole('button', { name: 'Find people at Google' }).click();
  const found = card.getByRole('status', { name: 'People at Google' });
  await found.getByText(/2 people at Google/).waitFor({ timeout: 20000 });
  await found.getByRole('alert').getByText(/Google lists more than 2 people, and only the first 2 \(by address\) were read: the rest are not shown here and would not be moved\./).waitFor();
  if (await found.getByText('Kim Park').count()) throw new Error('Kim, past the limit, is listed');
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  await card.getByText(/✗ Everyone at Google was read/).waitFor({ timeout: 20000 });
  await card.getByText(/Google lists more than 2 people, and only the first 2 \(by address\) are read/).waitFor();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/big-directory.png`, fullPage: true });
  // The accounts made from the people found: the box offers sign-in links right there, instead of the passwords.
  await found.getByRole('button', { name: 'Add 2 people' }).click();
  const made = card.getByLabel('Accounts made');
  await made.getByText(/2 accounts made/).waitFor({ timeout: 20000 });
  await made.getByRole('button', { name: 'Make sign-in links instead' }).click();
  await card.getByRole('group', { name: 'Sign-in links' }).getByText(/2 people haven’t chosen a password yet/).waitFor({ timeout: 20000 });
  errors = errors.filter((e) => !/40\d|50\d/.test(e));
});
await step('the one click says so before anything is moved: “Everyone at Google can be read” needs setting', async () => {
  await card.getByRole('button', { name: 'Move the whole company here' }).click();
  await card.getByRole('group', { name: 'Before the move' }).getByText(/Nothing has been moved yet\./).waitFor({ timeout: 30000 });
  const allows = card.getByRole('group', { name: 'What Google allows' });
  await allows.locator('li', { hasText: 'Everyone at Google can be read' }).getByText(/Google lists more than 2 people, and only the first 2 \(by address\) would be moved\. Set GOOGLE_MAX_PEOPLE higher on the server and start it again; Move anyway moves those 2/).waitFor();
  if (!(await allows.locator('li', { hasText: 'Everyone at Google can be read' }).innerText()).startsWith('✗')) throw new Error('not marked as needing setting');
  if ((await api(page, 'GET', '/orgs/current/migration/google')).body?.run) throw new Error('a move started');
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/big-before.png`, fullPage: true });
  await card.getByRole('button', { name: 'Fix first' }).click();
  errors = errors.filter((e) => !/40\d|50\d/.test(e));
});
await step('a move of what was read doesn’t say everything is here: its sentence says the rest weren’t read, and what to set', async () => {
  const found = (await api(page, 'GET', '/orgs/current/migration/google/people')).body;
  const made = found.counts.to_add ? await api(page, 'POST', '/users/import', { csv: found.csv }) : { status: 200 }; // (made in the browser above)
  if (made.status !== 200) throw new Error(`accounts: ${JSON.stringify(made).slice(0, 300)}`);
  const pagesBefore = dirPages;
  const started = await api(page, 'POST', '/orgs/current/migration/google/bring', { again: true, anyway: true });
  if (started.status !== 202) throw new Error(`starting: ${JSON.stringify(started).slice(0, 300)}`);
  const run = await until(async () => { const r = (await api(page, 'GET', '/orgs/current/migration/google')).body?.run; return r && r.status !== 'running' && r; }, 60000);
  // The list of people was read once by the whole move (one page at a limit of 2, or none when the check just before had read it), not again for Chat and the count.
  if (dirPages - pagesBefore > 1) throw new Error(`the list of people was asked for ${dirPages - pagesBefore} times in one move`);
  if (run.status !== 'done' || !run.verified || run.verified.ok || run.verified.cut !== 2) throw new Error(`the run: ${JSON.stringify([run.status, run.verified]).slice(0, 500)}`);
  await page.reload();
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  const how = card.getByLabel('How the move went');
  await how.getByText(/Not everything is here yet/).waitFor({ timeout: 20000 });
  await how.getByText(/Next: Google lists more than 2 people, and the rest were not read\. Set GOOGLE_MAX_PEOPLE higher on the server/).waitFor();
  const pv = await api(page, 'GET', '/orgs/current/migration/google/verify');
  if (pv.status !== 200 || pv.body.cut !== 2 || pv.body.ok) throw new Error(`verifying: ${JSON.stringify(pv).slice(0, 400)}`);
  await card.getByRole('button', { name: 'Verify the move' }).click();
  await card.getByRole('alert').getByText(/only the first 2 \(by address\) were read: the rest are not counted here, and were not moved\./).waitFor({ timeout: 15000 }).catch(async (e) => { throw new Error(`after Verify: ${(await card.innerText()).replace(/\s+/g, ' ').slice(900, 2200)} ${e.message}`); });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/big-move.png`, fullPage: true });
  errors = errors.filter((e) => !/40\d|50\d/.test(e));
});
await step('one click lists Google’s people once: the check reads the list, and the accounts and the run use the same one', async () => {
  const was = (await api(page, 'GET', '/orgs/current/migration/google')).body?.run?.started_at;
  if (!was) throw new Error('no earlier run');
  const before = dirPages;
  await card.getByRole('button', { name: 'Move the whole company here' }).click();
  await card.getByRole('group', { name: 'Before the move' }).getByText(/Nothing has been moved yet\./).waitFor({ timeout: 30000 });
  await card.getByRole('button', { name: 'Move anyway' }).click();
  await until(async () => { const r = (await api(page, 'GET', '/orgs/current/migration/google')).body?.run; return r && r.started_at !== was && r.status === 'done'; }, 60000);
  // (the check: its one-person probe and the list, one page at a limit of 2; nothing more for the accounts or the run)
  if (dirPages - before !== 2) throw new Error(`the list of people was asked for ${dirPages - before} times in one click`);
  errors = errors.filter((e) => !/40\d|50\d/.test(e));
});
await step('sign-in links: each person the move made an account for gets a link to choose their own password', async () => {
  await card.getByRole('button', { name: 'Sign-in links' }).click();
  const links = card.getByRole('group', { name: 'Sign-in links' });
  await links.getByText(/2 people haven’t chosen a password yet/).waitFor({ timeout: 20000 });
  await links.locator('li', { hasText: 'Bo Lind' }).getByText(/no home address known: hand this one out/).waitFor();
  if (await links.getByText('Olivia Owner').count()) throw new Error('the admin has a link');
  if (await links.getByRole('button', { name: /Email each their link/ }).count()) throw new Error('offered to email without mail set up');
  const link = await links.getByLabel('Sign-in link for Bo Lind').inputValue();
  if (!/\/reset\/[A-Za-z0-9_-]{43}$/.test(link)) throw new Error(`the link: ${link}`);
  await page.screenshot({ path: `${SP}/shots/big-links.png`, fullPage: true });
  // Bo opens it (no account session), chooses his password, and signs in with it.
  const bo = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  bo.on('pageerror', (e) => errors.push(`bo: ${e.message}`));
  await bo.goto(link);
  await bo.getByRole('heading', { name: 'Choose your password' }).waitFor({ timeout: 20000 }).catch(async (e) => { throw new Error(`Bo's page: ${(await bo.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 400)} ${e.message}`); });
  await bo.getByText("Your account bo@acme.com is ready: choose the password you'll sign in with.").waitFor();
  await bo.getByLabel('New password', { exact: true }).fill('bos own choice 42');
  await bo.getByLabel('Confirm new password').fill('bos own choice 42');
  await bo.getByRole('button', { name: 'Change password' }).click();
  await bo.getByRole('status').getByText(/Sign in with the new one/).waitFor({ timeout: 20000 });
  await bo.screenshot({ path: `${SP}/shots/big-bo-chose.png` });
  const signed = await bo.evaluate(async () => (await fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'bo@acme.com', password: 'bos own choice 42' }) })).status);
  if (signed !== 200) throw new Error(`Bo signing in: ${signed}`);
  // Used: it doesn't work again; and the next links leave Bo out.
  await bo.goto(link);
  await bo.getByText(/This link has expired or been used/).waitFor({ timeout: 20000 });
  await bo.context().close();
  await card.getByRole('button', { name: 'Sign-in links' }).click();
  await links.getByText(/^1 person hasn’t chosen a password yet/).waitFor({ timeout: 20000 });
  if (await links.getByText('Bo Lind').count()) throw new Error('Bo, who chose his password, still has a link');
  // Ready to switch? says who still hasn't, with the way to give them theirs.
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  await card.getByText(/✗ Everyone has chosen their own password · 1 person hasn’t yet \(Cy Moss\): Sign-in links gives each a link to choose theirs/).waitFor({ timeout: 20000 });
  errors = errors.filter((e) => !/40\d|50\d/.test(e));
});
await step('“Tell everyone”: an announcement drafted from the move, edited and posted; the people moved see it', async () => {
  const before = card.getByRole('group', { name: 'Before you switch' });
  await before.getByRole('button', { name: 'Tell everyone' }).click();
  const tellBox = card.getByRole('group', { name: 'Tell everyone' });
  const text = tellBox.getByLabel('An announcement to everyone in the company');
  await text.waitFor({ timeout: 20000 });
  const drafted = await text.inputValue();
  if (!/^We’ve moved from Google: everyone’s calendars, contacts, Drive files and Chat history \(3 people\) are here in Workspace\./.test(drafted)) throw new Error(`the draft: ${drafted}`);
  await text.fill(`${drafted} Questions? Ask Olivia.`);
  await tellBox.getByRole('button', { name: 'Post to everyone' }).click();
  await tellBox.getByRole('status').getByText(/Posted\./).waitFor({ timeout: 20000 });
  await page.screenshot({ path: `${SP}/shots/big-told.png`, fullPage: true });
  // Bo, signed in with the password he chose, sees it at the top of Workspace.
  const bo = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  bo.on('pageerror', (e) => errors.push(`bo: ${e.message}`));
  await bo.goto(B);
  await bo.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'bo@acme.com', password: 'bos own choice 42' }) }));
  await bo.goto(B);
  await bo.getByRole('region', { name: 'Announcements' }).getByText(/We’ve moved from Google: .* Questions\? Ask Olivia\./).waitFor({ timeout: 30000 });
  await bo.screenshot({ path: `${SP}/shots/big-bo-told.png` });
  // And, the first time, Home says what came over from Google for him; Got it puts it away for good.
  await bo.goto(`${B}/home`);
  const welcome = bo.getByRole('region', { name: 'Your things from Google' }).or(bo.locator('section[aria-label="Your things from Google"]'));
  await welcome.getByText('Your things from Google are here').waitFor({ timeout: 30000 }).catch(async (e) => { throw new Error(`no welcome: ${JSON.stringify(await bo.evaluate(async () => (await fetch('/api/users/me/from-google')).json()))} ${(await bo.locator('main, .page').first().innerText().catch(() => '')).slice(0, 300)} ${e.message}`); });
  await welcome.getByRole('link', { name: '1 file in your Drive' }).waitFor();
  // After several runs, Bo has his one file from Google once (a later run doesn't bring it a second time).
  const plans = await bo.evaluate(async () => (await (await fetch('/api/files?view=search&q=Plan')).json()));
  const mine = (Array.isArray(plans) ? plans : plans.files || []).filter((f) => f.name === 'Plan.txt' && !f.trashed);
  if (mine.length !== 1) throw new Error(`Bo has ${mine.length} copies of Plan.txt`);
  // And the activity log doesn't record his bring again as if it had come once more: a later row only for something new, marked.
  const log = (await api(page, 'GET', '/audit?limit=200')).body;
  const rows = (log.entries || log).filter((e) => e.action === 'takeout.restore' && e.target === 'bo@acme.com').map((e) => (typeof e.details === 'string' ? JSON.parse(e.details) : e.details) || {});
  if (rows.filter((d) => !d.carried).length !== 1) throw new Error(`Bo’s brings in the activity log: ${JSON.stringify(rows).slice(0, 600)}`);
  await bo.screenshot({ path: `${SP}/shots/big-bo-welcome.png` });
  await welcome.getByRole('button', { name: 'Got it' }).click();
  await welcome.waitFor({ state: 'detached', timeout: 10000 });
  await bo.reload();
  await bo.getByRole('heading', { level: 1 }).waitFor({ timeout: 30000 });
  await bo.waitForTimeout(1500);
  if (await welcome.count()) throw new Error('the welcome came back after Got it');
  await bo.context().close();
  errors = errors.filter((e) => !/40\d|50\d/.test(e));
});
await step('“Still to look for”: Google Tasks not delegated is named with its scope, and Look again brings just that for just those people', async () => {
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  const still = card.getByRole('group', { name: 'Still to look for' });
  await still.waitFor({ timeout: 15000 });
  const text = await still.innerText();
  if (!/Google Tasks · \d+ (person|people) \(.*Bo Lind/.test(text) || !text.includes('https://www.googleapis.com/auth/tasks.readonly')) throw new Error(`the list: ${text}`);
  const before = (await api(page, 'GET', '/audit?limit=500')).body;
  const rowsOf = (log) => (log.entries || log).filter((e) => e.action === 'takeout.restore' && e.target === 'bo@acme.com').map((e) => (typeof e.details === 'string' ? JSON.parse(e.details) : e.details) || {});
  const had = rowsOf(before).length;
  // The run's report lists them, every address, with the scope to add (for whoever runs Google's Admin console).
  const [dl] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: 'Download report (.csv)' }).click()]);
  const fs = await import('node:fs');
  const row = fs.readFileSync(await dl.path(), 'utf8').split('\r\n').find((l) => l.startsWith('Still to look for,'));
  if (!row || !/^Still to look for,Google Tasks,,Not looked for yet,,"?\d+ (person|people) \(bo@acme\.com[^)]*\): add the scope https:\/\/www\.googleapis\.com\/auth\/tasks\.readonly /.test(row)) throw new Error(`the report's row: ${row}`);
  // Ready to switch? says so too: who, and the scope to add.
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  await card.getByText(/✗ Everyone’s Forms, Tasks and Keep notes were looked for · Not yet: Google Tasks for \d+ (person|people) \(Bo Lind.*; scope https:\/\/www\.googleapis\.com\/auth\/tasks\.readonly\)/).waitFor({ timeout: 20000 })
    .catch(async (e) => { throw new Error(`${e.message.split('\n')[0]}: ${(await card.innerText()).slice(0, 1500)}`); });
  tasksFor = true; // (the admin adds the scope at Google)
  const clicked = Date.now();
  await still.getByRole('button', { name: 'Look again' }).click();
  await until(async () => { const run = (await api(page, 'GET', '/orgs/current/migration/google')).body.run; return run?.status === 'done' && run.started_at >= clicked - 5000 && run.retry; }, 30000);
  await page.reload();
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByRole('button', { name: 'Bring them over' }).waitFor({ timeout: 20000 });
  await card.getByRole('group', { name: 'Calendars, contacts and Drive' }).getByText(/\d+ of \d+ done/).waitFor({ timeout: 20000 });
  if (await still.count()) throw new Error(`still listed after Look again: ${await still.innerText()}`);
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  await card.getByText(/✓ Everyone has an account here|Everyone at Google was read/).first().waitFor({ timeout: 20000 });
  if (await card.getByText(/Forms, Tasks and Keep notes were looked for/).count()) throw new Error('Ready to switch? still says Forms, Tasks and Keep weren’t looked for');
  const after = rowsOf((await api(page, 'GET', '/audit?limit=500')).body);
  const fresh = after.slice(0, after.length - had); // (newest first)
  if (fresh.length !== 1 || !fresh[0].tasks_checked || !fresh[0].carried) throw new Error(`Bo’s new rows: ${JSON.stringify(fresh).slice(0, 600)}`);
  const plans = await page.evaluate(async () => (await (await fetch('/api/orgs/current/migration/google')).json()).to_look);
  if (plans) throw new Error(`still to look for: ${JSON.stringify(plans)}`);
  await page.screenshot({ path: `${SP}/shots/big-look-again.png` });
  errors = errors.filter((e) => !/40\d|50\d/.test(e));
});
await step('someone suspended at Google after moving is said in “Ready to switch?”, and Suspend them here too turns their account off here', async () => {
  boLeft = true;
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  const line = card.getByRole('group', { name: 'Before you switch' }).locator('li', { hasText: 'People suspended at Google are suspended here too' });
  await line.getByText(/1 person is suspended at Google but can still sign in here \(bo@acme\.com\)/).waitFor({ timeout: 20000 });
  // (his manager at Google, Olivia, is here: his files go to her, unless that is unticked)
  const give = line.getByLabel(/and give their files, the meetings they organise and a copy of their email to their manager \(each has one here\)/);
  if (!(await give.isChecked())) throw new Error('giving the files to the manager is not ticked');
  await page.screenshot({ path: `${SP}/shots/big-left.png` });
  await line.getByRole('button', { name: 'Suspend them here too' }).click();
  await line.waitFor({ state: 'detached', timeout: 20000 });
  // The switch-over day, written out from the real state: what's still open, the day in order, the Client ID to remove at Google.
  const [dl] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: 'Switch-over day plan (.txt)' }).click()]);
  if (!/^switch-over-day-\d{4}-\d\d-\d\d\.txt$/.test(dl.suggestedFilename())) throw new Error(`the file: ${dl.suggestedFilename()}`);
  const fs = await import('node:fs');
  const plan = fs.readFileSync(await dl.path(), 'utf8');
  for (const want of ['Switch-over day: Acme Trading leaves Google Workspace', '[ ] 1. Everyone at Google was read: Google lists more than 2 people', 'ON THE DAY, IN THIS ORDER', 'Mail isn’t set up on this server: leave the MX records as they are',
    'Everyone has been told (the announcement is up)', 'delete the client with Client ID 1234567890; then Disconnect here']) if (!plan.includes(want)) throw new Error(`the plan has no “${want}”:\n${plan}`);
  // A switch-over day picked for tomorrow: the admins are reminded straight away (lower the TTL today), and the plan names the day.
  const t = new Date(Date.now() + 864e5);
  const tomorrow = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  await card.getByLabel(/^Switch-over day/).fill(tomorrow);
  await card.getByText('The admins are reminded the day before (to lower the MX records’ TTL)').waitFor({ timeout: 10000 });
  await until(async () => (await api(page, 'GET', '/notifications')).body.items.some((n) => n.title === 'Switch-over day is tomorrow' && /lower the TTL/.test(n.body)), 10000);
  // The reminder opens Ready to switch? straight away.
  const note = (await api(page, 'GET', '/notifications')).body.items.find((n) => n.title === 'Switch-over day is tomorrow');
  if (note?.link !== '/admin?tab=moving&ready=1') throw new Error(`the reminder's link: ${note?.link}`);
  await page.goto(`${B}${note.link}`);
  await card.getByRole('group', { name: 'Before you switch' }).waitFor({ timeout: 15000 });
  const plan2 = (await api(page, 'GET', '/orgs/current/migration/google/switch-plan')).body.text;
  if (!/\nThe day: \w+day, \d{1,2} \w+ \d{4}\.\n/.test(plan2)) throw new Error(`the plan's day: ${plan2.slice(0, 200)}`);
  await page.screenshot({ path: `${SP}/shots/big-switch-day.png` });
  // Tell everyone can now go up by itself that morning (the one up already is said).
  await card.getByRole('group', { name: 'Before you switch' }).getByRole('button', { name: 'Tell everyone' }).click();
  const tellDay = card.getByRole('group', { name: 'Tell everyone' });
  await tellDay.getByText(/^One is already up, from /).waitFor();
  await tellDay.getByRole('button', { name: /^Another on the switch-over day \(/ }).click();
  await tellDay.getByText(/^It goes up on /).waitFor();
  const morning = new Date(`${tomorrow}T07:00:00`).getTime();
  const anns = (await api(page, 'GET', '/announcements/all')).body;
  const list = Array.isArray(anns) ? anns : anns?.items || anns?.announcements || [];
  if (!list.some((x) => x.starts_at === morning && /^We’ve moved from Google/.test(x.text))) throw new Error(`announcements: ${JSON.stringify(anns).slice(0, 500)}`);
  // The day picked again: the waiting announcement moves to the new morning by itself, and says so.
  const t2 = new Date(Date.now() + 2 * 864e5);
  const later = `${t2.getFullYear()}-${String(t2.getMonth() + 1).padStart(2, '0')}-${String(t2.getDate()).padStart(2, '0')}`;
  await card.getByLabel(/^Switch-over day/).fill(later);
  await card.getByText(/^The announcement moved with it: it goes up on /).waitFor({ timeout: 10000 });
  await tellDay.getByText(/^One goes up on /).waitFor();
  const anns2 = (await api(page, 'GET', '/announcements/all')).body;
  const list2 = Array.isArray(anns2) ? anns2 : anns2?.items || anns2?.announcements || [];
  if (!list2.some((x) => x.starts_at === new Date(`${later}T07:00:00`).getTime() && /^We’ve moved from Google/.test(x.text))) throw new Error(`announcements after the day moved: ${JSON.stringify(anns2).slice(0, 500)}`);
  await page.screenshot({ path: `${SP}/shots/big-moved-day.png` });
  // With one waiting, Change it puts new words on that one (nothing posted twice).
  const box = tellDay.getByRole('textbox', { name: 'An announcement to everyone in the company' });
  if (!/^We’ve moved from Google/.test(await box.inputValue())) throw new Error(`the words to change: ${await box.inputValue()}`);
  const howMany = list2.filter((x) => /^We’ve moved from Google/.test(x.text)).length;
  await box.fill('We’ve moved from Google. From Wednesday morning, please use Workspace.');
  await tellDay.getByRole('button', { name: 'Change it' }).click();
  await tellDay.getByText(/^Changed\./).waitFor();
  const anns3 = (await api(page, 'GET', '/announcements/all')).body;
  const list3 = Array.isArray(anns3) ? anns3 : anns3?.items || anns3?.announcements || [];
  const moved = list3.filter((x) => /^We’ve moved from Google/.test(x.text));
  if (moved.length !== howMany || !moved.some((x) => x.text === 'We’ve moved from Google. From Wednesday morning, please use Workspace.' && x.starts_at === new Date(`${later}T07:00:00`).getTime())) throw new Error(`after Change it: ${JSON.stringify(moved).slice(0, 600)}`);
  // On the switch-over day itself, "signed in here" counts since that morning, and names who hasn't come yet.
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await card.getByLabel(/^Switch-over day/).fill(today);
  await until(async () => (await api(page, 'GET', '/orgs/current/migration/google')).body.switch_day === today, 10000);
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  const sinceLine = card.getByRole('group', { name: 'Before you switch' }).locator('li', { hasText: 'People have signed in here since the switch-over day began' });
  await sinceLine.waitFor({ timeout: 15000 });
  const sinceText = await sinceLine.innerText();
  if (!new RegExp(`\\d+ of \\d+ people since ${today}; not yet: `).test(sinceText)) throw new Error(`the line: ${sinceText}`);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await sinceLine.getByRole('button', { name: 'Copy their names and addresses' }).click();
  await sinceLine.getByText(/Copied \d+ lines?: a name and address each/).waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  if (!/^Cy Moss <cy@acme\.com>/m.test(copied)) throw new Error(`copied: ${copied}`);
  // Asked them directly: kept for a day, and the line says so.
  await sinceLine.getByRole('button', { name: 'I’ve asked them' }).click();
  await card.getByRole('group', { name: 'Before you switch' }).getByText(/· Kept: 1 person asked today/).waitFor();
  await card.getByRole('group', { name: 'Before you switch' }).locator('li', { hasText: '(reminded in the last day)' }).waitFor();
  if (await sinceLine.getByRole('button', { name: /^Remind them at home/ }).count()) throw new Error('Remind them at home is offered though this server doesn’t send mail');
  await page.screenshot({ path: `${SP}/shots/big-since-day.png` });
  // The plan, written on the day, names them too (to ask directly where the server doesn't send mail).
  const planToday = (await api(page, 'GET', '/orgs/current/migration/google/switch-plan')).body.text;
  if (!/\[ \] \d+\. Not signed in here since the day began \(\d+\): .*Cy Moss/.test(planToday)) throw new Error(`the plan on the day: ${planToday.slice(0, 1500)}`);
  const users = (await api(page, 'GET', '/users')).body;
  const bo = (users.users || users).find((u) => u.username === 'bo@acme.com');
  if (!bo || !bo.disabled) throw new Error(`Bo here: ${JSON.stringify(bo)}`);
  // His Drive is Olivia's now, in a folder of its own at the top of her Drive.
  const mine = await page.evaluate(async () => (await (await fetch('/api/files?view=search&q=Plan')).json()));
  const plans = (Array.isArray(mine) ? mine : mine.files || []).filter((f) => f.name === 'Plan.txt');
  const top = await page.evaluate(async () => (await (await fetch('/api/files')).json()));
  const folders = (Array.isArray(top) ? top : top.files || []).map((f) => f.name);
  if (!folders.includes('Files from Bo Lind') || plans.length !== 2) throw new Error(`Olivia's Drive: ${JSON.stringify(folders)}; Plan.txt: ${plans.length}`);
  const bob = await mk('bo');
  const login = await bob.goto(B).then(() => bob.evaluate(async () => (await fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'bo@acme.com', password: 'bos own choice 42' }) })).status));
  if (login === 200) throw new Error('Bo can still sign in');
  await bob.context().close();
  errors = errors.filter((e) => !/40\d|50\d/.test(e));
});
await step('“The move from Google has finished” opens Ready to switch?: what is left', async () => {
  const done = (await api(page, 'GET', '/notifications')).body.items.find((n) => /^The move from Google has finished/.test(n.title));
  if (done?.link !== '/admin?tab=moving&ready=1') throw new Error(`the note: ${JSON.stringify(done)}`);
  await page.goto(`${B}${done.link}`);
  await card.getByRole('group', { name: 'Before you switch' }).getByText(/still to do before the company stops using Google|Everything is here/).waitFor({ timeout: 15000 });
});
await step('on the switch-over day, an open Ready to switch? reads itself again by itself', async () => {
  await page.goto(`${B}/admin?tab=moving&ready=1&refresh=2`);
  await card.getByRole('group', { name: 'Before you switch' }).waitFor({ timeout: 15000 });
  let asked = 0;
  const count = (r) => { if (/\/api\/orgs\/current\/migration\/google\/switch$/.test(r.url())) asked++; };
  page.on('request', count);
  await page.waitForTimeout(5000);
  page.off('request', count);
  if (asked < 1) throw new Error('not read again');
});
await step('Ready to switch? stays open across a reload of the tab', async () => {
  await page.goto(`${B}/admin?tab=moving`);
  await card.getByRole('group', { name: 'Before you switch' }).waitFor({ timeout: 15000 });
  // (a new tab starts without it)
  const other = await page.context().newPage();
  await other.goto(`${B}/admin?tab=moving`);
  await other.getByRole('button', { name: 'Ready to switch?' }).waitFor({ timeout: 15000 });
  await other.waitForTimeout(1500);
  if (await other.getByRole('group', { name: 'Before you switch' }).count()) throw new Error('opened in a new tab too');
  await other.close();
});
await step('the README’s step-by-step for a whole company names only things that are on the card', async () => {
  const fs = await import('node:fs');
  const readme = fs.readFileSync(`${ROOT}/README.md`, 'utf8');
  const part = readme.split('### A whole company from Google Workspace, step by step')[1].split(/\n\n(?!\d\.)/).slice(0, 3).join('\n\n'); // (the heading's lines and its numbered steps)
  const names = [...new Set([...part.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]).filter((x) => !x.endsWith('.') && !x.includes('→')))];
  if (names.length < 10) throw new Error(`only ${names.length} names: ${names.join(' | ')}`);
  await page.goto(`${B}/admin?tab=moving&ready=1`);
  await card.getByRole('group', { name: 'Before you switch' }).waitFor({ timeout: 15000 });
  const missing = [];
  for (const name of names) {
    const there = card.getByRole('button', { name, exact: true }).or(card.getByText(name, { exact: false }));
    if (!(await there.count())) missing.push(name);
  }
  if (missing.length) throw new Error(`named in the README but not on the card: ${missing.join(' | ')}`);
});
await step('the seven steps at the top of the card, ticked from what has been done', async () => {
  const strip = card.getByRole('list', { name: 'The move, step by step' });
  for (const done of ['1. Connect: done', '2. Check: done', '3. Move: done', '4. Keep it fresh: done', '5. Pick the day: done', '6. On the day: done']) await strip.getByRole('listitem', { name: done }).waitFor({ timeout: 10000 });
  await strip.getByRole('listitem', { name: '7. Two days after: not yet' }).waitFor();
  await page.screenshot({ path: `${SP}/shots/big-steps.png` });
  // Each step goes to its part of the card: Pick the day opens Ready to switch? on the date.
  await page.goto(`${B}/admin?tab=moving`);
  try { await page.evaluate(() => sessionStorage.removeItem('gws-ready-open')); } catch { /* none */ }
  await page.reload();
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click().catch(() => {});
  await strip.getByRole('button', { name: /Pick the day$/ }).click();
  await card.getByLabel(/^Switch-over day/).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-step') === 'day', null, { timeout: 5000 });
  await strip.getByRole('button', { name: /Check$/ }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-step') === 'check', null, { timeout: 5000 });
});
await step('Admin → Activity, “Moving from Google”: just what was done for the move', async () => {
  // (from Moving here → Ready to switch?: What was done (activity) opens it filtered)
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  await card.getByRole('button', { name: 'What was done (activity)' }).click();
  await page.getByRole('tab', { name: 'Activity', selected: true }).waitFor();
  if (await page.getByLabel('Kind of activity').inputValue() !== 'google-move') throw new Error('not opened filtered');
  const rows = page.locator('table.activity tbody tr');
  await rows.filter({ hasText: 'Picked the day to switch over from Google' }).first().waitFor({ timeout: 10000 });
  await rows.filter({ hasText: 'Noted asking people directly to sign in' }).first().waitFor();
  const texts = await rows.allInnerTexts();
  if (texts.some((t) => /Signed in|Posted an announcement/.test(t))) throw new Error(`other activity shown: ${texts.filter((t) => /Signed in|Posted an announcement/.test(t)).slice(0, 3).join(' | ')}`);
  await page.screenshot({ path: `${SP}/shots/big-activity.png` });
});
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
g.close();
process.exit(failed ? 1 : 0);
