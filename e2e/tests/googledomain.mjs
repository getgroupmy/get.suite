// e2e-env: GOOGLE_TOKEN_URL=http://127.0.0.1:8191/token GOOGLE_ADMIN_URL=http://127.0.0.1:8191 GOOGLE_API_URL=http://127.0.0.1:8191 GOOGLE_PEOPLE_URL=http://127.0.0.1:8191 GOOGLE_CHAT_URL=http://127.0.0.1:8191 GOOGLE_FORMS_URL=http://127.0.0.1:8191 GOOGLE_TASKS_URL=http://127.0.0.1:8191 GOOGLE_KEEP_URL=http://127.0.0.1:8191 GOOGLE_GMAIL_URL=http://127.0.0.1:8191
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
  p.on('console', (m) => m.type() === 'error' && !/40[0-4]|503|Content Security|sandboxed/.test(m.text()) && errors.push(`${who}: ${m.text()}`));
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
const AXE = (await import('node:fs')).readFileSync(`${ROOT}/e2e/node_modules/axe-core/axe.min.js`, 'utf8');
const axe = async (p, label) => {
  for (const scheme of ['light', 'dark']) {
    await p.emulateMedia({ colorScheme: scheme });
    await p.evaluate(AXE);
    const r = await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } })).violations.filter((x) => x.impact === 'serious' || x.impact === 'critical').map((x) => `${x.id}: ${x.nodes[0]?.html.slice(0, 120)}`));
    if (r.length) throw new Error(`${label} ${scheme}: ${r.join(' | ')}`);
  }
  await p.emulateMedia({ colorScheme: 'light' });
};
// A stand-in for Google: the token endpoint for a service account, and the Admin SDK's list of users.
const http = await import('node:http');
const crypto = await import('node:crypto');
const fs = await import('node:fs');
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const keyPath = `${SP}/acme-mover-key.json`;
fs.writeFileSync(keyPath, JSON.stringify({ type: 'service_account', client_email: 'mover@acme-project.iam.gserviceaccount.com', client_id: '1234567890', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
fs.writeFileSync(`${SP}/not-a-key.json`, '{"hello":"there"}');
let delegated = false; // domain-wide delegation not set up at first
const g = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/token') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (!delegated) return json(401, { error: 'unauthorized_client' });
      const sub = JSON.parse(Buffer.from(String(new URLSearchParams(body).get('assertion')).split('.')[1], 'base64url')).sub;
      if (sub === 'lou@acme.com') return json(400, { error: 'invalid_grant', error_description: 'Invalid email or User ID' }); // not at Google
      json(200, { access_token: `tok:${sub}`, expires_in: 3600 });
    });
    return undefined;
  }
  // Each person's own things, read as them.
  const me = String(req.headers.authorization || '').replace('Bearer tok:', '');
  if (u.pathname === '/calendar/v3/users/me/calendarList') return json(200, { items: [{ id: 'main', summary: me, primary: true }] });
  if (u.pathname === '/calendar/v3/calendars/main/events') return json(200, { items: [{ id: `e-${me}`, summary: `Review for ${me}`, start: { dateTime: '2026-12-03T09:00:00Z' }, end: { dateTime: '2026-12-03T10:00:00Z' } }] });
  if (u.pathname === '/v1/people/me/connections') return json(200, { connections: [{ resourceName: 'people/1', names: [{ displayName: `Supplier of ${me}` }], emailAddresses: [{ value: 'supplier@example.com' }] }] });
  if (u.pathname === '/admin/directory/v1/groups') return json(200, { groups: [] }); // no groups
  if (u.pathname === '/tasks/v1/users/@me/lists') return json(200, { items: [] }); // nor Google Tasks
  if (u.pathname === '/v1/notes') return json(200, {}); // nor Keep notes
  if (u.pathname === '/v1/spaces') return json(200, { spaces: [] }); // nor any Chat conversations
  if (u.pathname === '/drive/v3/drives') return json(200, { drives: [] }); // no shared drives in this company
  if (u.pathname === '/drive/v3/files') return json(200, u.searchParams.get('q').startsWith("'root'") ? { files: [{ id: 'f1', name: `Plan of ${me}`, mimeType: 'application/vnd.google-apps.document', permissions: [{ type: 'user', role: 'owner', emailAddress: me }, { type: 'user', role: 'commenter', emailAddress: 'kim@acme.com' }, { type: 'user', role: 'reader', emailAddress: 'client@elsewhere.example' }] }] } : { files: [] });
  if (u.pathname === '/drive/v3/files/f1/export') { res.writeHead(200); return res.end('docx bytes'); }
  if (u.pathname === '/admin/directory/v1/users') return json(200, { users: [
    { primaryEmail: 'olivia@acme.com', name: { fullName: 'Olivia Owner' }, isAdmin: true },
    { primaryEmail: 'kim@acme.com', name: { fullName: 'Kim Park' }, organizations: [{ title: 'Buyer', department: 'Purchasing', primary: true }], phones: [{ value: '020 7946 0001', type: 'mobile' }, { value: '+44 20 7946 0002', type: 'work' }], relations: [{ type: 'assistant', value: 'ana@acme.com' }, { type: 'manager', value: 'Bo@acme.com' }] },
    { primaryEmail: 'bo@acme.com', name: { fullName: 'Bo Lind' }, isAdmin: true },
    { primaryEmail: 'left@acme.com', name: { fullName: 'Lee Left' }, suspended: true },
    { primaryEmail: 'cy@partner.example', name: { fullName: 'Cy Partner' } },
  ] });
  json(404, {});
});
await new Promise((r) => g.listen(8191, '127.0.0.1', r));
const card = page.getByRole('region', { name: 'Everyone from Google Workspace' });
await step('Admin → Moving here: connecting the company’s Google Workspace with its service account key', async () => {
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('Domain-wide delegation').waitFor({ timeout: 15000 });
  if (!(await card.getByRole('button', { name: 'Connect' }).isDisabled())) throw new Error('Connect is offered with nothing given');
  // A file that isn't a key is refused in words.
  await card.getByLabel('Service account key file (.json)').setInputFiles(`${SP}/not-a-key.json`);
  await card.getByLabel('A Google Workspace administrator’s address').fill('olivia@acme.com');
  await card.getByRole('button', { name: 'Connect' }).click();
  await card.getByRole('alert').getByText('That isn’t a service account key').waitFor({ timeout: 15000 });
  await card.getByLabel('Service account key file (.json)').setInputFiles(keyPath);
  await card.getByText('acme-mover-key.json').waitFor();
  await axe(page, 'not connected');
  await page.screenshot({ path: `${SP}/shots/gws-connect.png` });
  await card.getByRole('button', { name: 'Connect' }).click();
  await card.getByText('Connected as').waitFor({ timeout: 15000 });
  await card.getByText('mover@acme-project.iam.gserviceaccount.com').waitFor();
  await card.getByText('1234567890').waitFor();
  // The key is on the server only: not in what the page was sent.
  const sent = JSON.stringify([(await api(page, 'GET', '/orgs/current/migration/google')).body, (await api(page, 'GET', '/orgs/current')).body]);
  if (/PRIVATE KEY|g_sa_/.test(sent)) throw new Error('the key came back to the browser');
});
await step('Google not allowing it yet is said with what to do; once allowed, the people are found', async () => {
  await card.getByRole('button', { name: 'Find people at Google' }).click();
  await card.getByRole('alert').getByText('Domain-wide delegation').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/gws-refused.png` });
  delegated = true;
  await card.getByRole('button', { name: 'Find people at Google' }).click();
  const found = card.getByRole('status', { name: 'People at Google' });
  await found.getByText('5 people at Google · 1 already here · 1 suspended there (left out)').waitFor({ timeout: 15000 });
  await found.getByText('1 at partner.example, which isn’t a domain of this company here (left out).').waitFor();
  if (await found.getByText('Cy Partner').count()) throw new Error('someone at another domain is listed to add');
  if (await card.getByRole('alert').count()) throw new Error('the earlier refusal is still shown');
  await found.getByText('Kim Park').waitFor();
  await found.getByText('· bo@acme.com · admin').waitFor();
  if (await found.getByText('Lee Left').count() || await found.getByText('olivia@acme.com').count()) throw new Error('someone suspended or already here is listed to add');
  await axe(page, 'people found');
  await page.screenshot({ path: `${SP}/shots/gws-found.png` });
});
await step('one click makes everyone’s account: passwords shown once to download, and they can sign in', async () => {
  await card.getByRole('button', { name: 'Add 2 people' }).click();
  const made = card.getByLabel('Accounts made');
  await made.getByText('2 accounts made.').waitFor({ timeout: 15000 });
  const line = await made.locator('li', { hasText: 'kim@acme.com' }).textContent();
  const pw = line.match(/([a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/)?.[1];
  if (!pw) throw new Error(`no password shown: ${line}`);
  await card.getByText('5 people at Google · 3 already here').waitFor({ timeout: 15000 });
  // Nobody left that can be added: the button goes, rather than offering the one at another domain for ever.
  if (await card.getByRole('button', { name: /^Add \d+ (person|people)$/ }).count()) throw new Error('still offers to add someone');
  await made.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/gws-made.png` });
  const dl = page.waitForEvent('download');
  await made.getByRole('button', { name: 'Download sign-in details (CSV)' }).click();
  const csv = fs.readFileSync(await (await dl).path(), 'utf8');
  if (!csv.startsWith('Name,Email,Password') || !csv.includes(`Kim Park,kim@acme.com,${pw}`) || !csv.includes('bo@acme.com')) throw new Error(`the download: ${csv}`);
  // They show in the table below and in the directory, Bo as an admin with her job title kept for Kim.
  await page.getByRole('table', { name: 'People' }).getByText('kim@acme.com').waitFor({ timeout: 20000 });
  const users = (await api(page, 'GET', '/users')).body; const all = users.users || users;
  const kimRow = all.find((x) => x.username === 'kim@acme.com'), boRow = all.find((x) => x.username === 'bo@acme.com');
  if (!kimRow || kimRow.job_title !== 'Buyer' || !boRow?.is_admin || kimRow.is_admin) throw new Error(JSON.stringify([kimRow, boRow]));
  // Her work phone and her manager at Google (Bo) came with her.
  if (kimRow.work_phone !== '+44 20 7946 0002' || kimRow.manager_id !== boRow.id) throw new Error(`her phone and manager: ${JSON.stringify([kimRow.work_phone, kimRow.manager_id, boRow.id])}`);
  // Kim signs in with the password shown and is asked to choose her own.
  const kim = await mk('kim');
  await kim.goto(B);
  await kim.getByLabel('Email').fill('kim@acme.com');
  await kim.getByLabel('Password', { exact: true }).fill(pw);
  await kim.getByRole('button', { name: 'Sign in' }).click();
  await kim.getByText(/new password/i).first().waitFor({ timeout: 15000 });
  await kim.context().close();
});
await step('one click brings everyone’s calendars, contacts and Drive, each read as that person; someone not at Google is said', async () => {
  await api(page, 'POST', '/users', { local: 'lou', domain: 'acme.com', name: 'Lou Local', password: 'password123' }); // here, but not at Google
  const group = card.getByRole('group', { name: 'Calendars, contacts and Drive' });
  await group.getByRole('button', { name: 'Bring them over' }).click();
  const prog = group.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByText('3 of 4 done · 1 couldn’t be read · finished').waitFor({ timeout: 30000 });
  await prog.locator('li', { hasText: 'Olivia Owner' }).getByText('✓ 1 file (1 shared as at Google), 1 event, 1 contact').waitFor();
  await prog.locator('li', { hasText: 'Kim Park' }).getByText('✓ 1 file, 1 event, 1 contact').waitFor();
  await prog.locator('li', { hasText: 'Lou Local' }).getByText('Google refused: Invalid email or User ID').waitFor();
  await axe(page, 'brought over');
  await group.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/gws-brought.png` });
  // The table below says what came in for each, as done by an admin.
  const kimRow = page.getByRole('table', { name: 'People' }).locator('tr', { hasText: 'kim@acme.com' });
  await kimRow.getByText('From Google: 1 file, 1 event, 1 contact').waitFor({ timeout: 25000 });
  await kimRow.getByText('· by an admin').waitFor();
  // Again: those done are skipped, only Lou is tried.
  await group.getByRole('button', { name: 'Bring them over' }).click();
  await prog.getByText('0 of 1 done · 1 couldn’t be read · 3 skipped (already brought over) · finished').waitFor({ timeout: 30000 });
  // The admin's own things are in their account: the document from Google in a From Google folder, the event in the calendar.
  await page.goto(`${B}/drive`);
  await page.getByText(/^From Google \d{4}-\d{2}-\d{2}$/).first().dblclick();
  await page.getByText('Plan of olivia@acme.com.docx').first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/gws-drive.png` });
  // Shared with Kim to comment at Google: shared with her the same way here.
  await page.getByRole('link', { name: 'Shared by me' }).click();
  await page.getByText('Plan of olivia@acme.com.docx').first().waitFor({ timeout: 15000 });
  await page.getByText(/with Kim Park/).first().waitFor();
  await page.screenshot({ path: `${SP}/shots/gws-shared.png` });
  const events = (await api(page, 'GET', '/events')).body;
  if (!JSON.stringify(events).includes('Review for olivia@acme.com')) throw new Error(`no event came in: ${JSON.stringify(events).slice(0, 200)}`);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('Connected as').waitFor({ timeout: 15000 });
  // Coming back to the page, the last run is still shown.
  await prog.getByText('3 skipped (already brought over)').waitFor({ timeout: 15000 });
});
await step('at phone width the card fits; disconnecting forgets the key', async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const side = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (side > 1) throw new Error(`the page scrolls sideways by ${side}px`);
  const past = await card.evaluate((c) => { const edge = c.getBoundingClientRect().right; return [...c.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > edge + 1).map((e) => e.tagName).slice(0, 3); });
  if (past.length) throw new Error(`runs past the card: ${past.join(', ')}`);
  await page.screenshot({ path: `${SP}/shots/gws-phone.png` });
  await page.setViewportSize({ width: 1280, height: 900 });
  await card.getByRole('button', { name: 'Disconnect' }).click();
  await card.getByLabel('A Google Workspace administrator’s address').waitFor({ timeout: 15000 });
  if ((await api(page, 'GET', '/orgs/current/migration/google/people')).status !== 400) throw new Error('still reads Google after disconnecting');
});
g.close();
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
process.exit(failed ? 1 : 0);
