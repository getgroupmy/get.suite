import { chromium } from 'playwright';
const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, ''); // the repository
const SP = process.argv[2];
const B = process.env.BASE || 'http://localhost:8080';
const browser = await chromium.launch();
const errors = [];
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
let kim;
const titles = (p = page, label = 'Tasks') => p.getByRole('list', { name: label, exact: true }).locator('.task-title').allInnerTexts();
const task = (p, t) => p.locator('.task', { has: p.locator('.task-title', { hasText: new RegExp(`^${t}$`) }) });
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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
let folder, kimId;
await step('transfer a folder to a colleague from its menu', async () => {
  kimId = (await api(page, 'POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' })).body.id;
  folder = (await api(page, 'POST', '/files/folder', { name: 'Projects' })).body;
  await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Plan', parent_id: folder.id });
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Projects' }).click();
  await page.getByRole('menuitem', { name: 'Transfer ownership…' }).click();
  const d = page.getByRole('dialog', { name: 'Transfer ownership' });
  // A name typed (words in any order) lists who it fits; until one is picked, there's nobody to transfer to.
  await d.getByLabel('New owner').fill('park k');
  if (!(await d.getByRole('button', { name: 'Transfer' }).isDisabled())) throw new Error('Transfer allowed with only part of a name');
  await d.getByText('Pick someone from the list').waitFor();
  if (await d.getByRole('option', { name: /Olivia Owner/ }).count()) throw new Error('offered to herself');
  await d.getByRole('option', { name: /Kim Park/ }).click();
  if ((await d.getByLabel('New owner').inputValue()) !== 'kim@acme.com') throw new Error('address not filled in');
  await d.getByRole('button', { name: 'Transfer' }).click();
  await page.getByText('Kim Park now owns “Projects” (2 items). You can still edit it.').waitFor();
  const f = (await api(page, 'GET', `/files/${folder.id}`)).body;
  if (f.role !== 'editor' || f.owner_id !== kimId) throw new Error(JSON.stringify(f));
});
await step('deleting someone, their files can go to a colleague', async () => {
  const lee = (await api(page, 'POST', '/users', { local: 'lee', domain: 'acme.com', name: 'Lee Chan', password: 'password123' })).body;
  const lp = await mk('lee'); await signIn(lp, 'lee@acme.com');
  const notes = (await api(lp, 'POST', '/files/new', { kind: 'doc', name: 'Lee notes' })).body;
  // Lee set an automatic reminder with a note on it, then switched it off: the note waits on the file.
  const me = (await api(page, 'GET', '/auth/me')).body.user;
  await api(lp, 'PUT', `/files/${notes.id}/shares`, { shares: [{ user_id: me.id, role: 'viewer' }] });
  await api(lp, 'PUT', `/files/${notes.id}/auto-remind`, { on: true, note: 'Lee’s words' });
  await api(lp, 'PUT', `/files/${notes.id}/auto-remind`, { on: false });
  await page.goto(`${B}/admin`);
  await page.getByRole('button', { name: 'Actions for Lee Chan' }).click();
  await page.getByRole('menuitem', { name: 'Delete user and their files' }).click();
  const d = page.getByRole('dialog', { name: 'Delete Lee Chan?' });
  await d.getByLabel('Their Drive files').selectOption({ label: 'Give them to Kim Park' });
  await d.getByRole('button', { name: 'Delete user' }).click();
  await page.getByText('User deleted; 1 file given to Kim Park').waitFor();
  kim = await mk('kim'); await signIn(kim, 'kim@acme.com');
  const got = await api(kim, 'GET', `/files/${notes.id}`);
  if (got.status !== 200 || got.body.role !== 'owner') throw new Error(JSON.stringify(got));
  await kim.goto(`${B}/drive`);
  await kim.getByText('Files from Lee Chan').waitFor();
  // Now Kim's, the file reminds nobody, and switching it on in Details brings none of Lee's words back.
  await kim.goto(`${B}/drive/folder/${got.body.parent_id}`);
  await kim.getByRole('button', { name: 'Actions for Lee notes' }).click();
  await kim.getByRole('menuitem', { name: 'Details' }).click();
  const box = kim.getByRole('region', { name: 'Who has seen it' }).getByLabel('Remind people who haven’t opened it automatically');
  await box.waitFor({ timeout: 15000 });
  if (await box.isChecked()) throw new Error('still reminding in Lee’s name');
  await box.check();
  const note = kim.getByLabel('Note for the automatic reminder (optional)');
  await note.waitFor({ timeout: 15000 });
  await kim.getByText(/People who haven’t opened it .* will be reminded once/).waitFor({ timeout: 15000 }); // (the server has answered)
  if ((await note.inputValue()) !== '') throw new Error(`Lee’s note came along: ${await note.inputValue()}`);
  await kim.screenshot({ path: `${SP}/shots/heir-reminder.png` });
  void lee;
});
await step('offboarding: their email and the meetings they organise go to a colleague', async () => {
  await api(page, 'POST', '/users', { local: 'ned', domain: 'acme.com', name: 'Ned Leaving', password: 'password123' });
  const np = await mk('ned'); await signIn(np, 'ned@acme.com');
  const start = Date.now() + 2 * 864e5;
  const ev = (await api(np, 'POST', '/events', { title: 'Supplier call', start, end: start + 36e5 })).body;
  await page.goto(`${B}/admin`);
  await page.getByRole('button', { name: 'Actions for Ned Leaving' }).click();
  await page.getByRole('menuitem', { name: 'Delete user and their files' }).click();
  const d = page.getByRole('dialog', { name: 'Delete Ned Leaving?' });
  await d.getByLabel('Email sent to ned@acme.com from now on').selectOption({ label: 'Send it to Kim Park' });
  await d.getByLabel('Upcoming meetings they organise').selectOption({ label: 'Kim Park organises them' });
  await d.screenshot({ path: `${SP}/shots/offboard.png` });
  await d.getByRole('button', { name: 'Delete user' }).click();
  await page.getByText('User deleted; their email now goes to kim@acme.com; 1 meeting given to Kim Park').waitFor();
  const evs = (await api(kim, 'GET', `/events?from=${start - 1}&to=${start + 36e5}`)).body;
  if (!evs.some((e) => e.id === ev.id && e.role === 'organizer')) throw new Error(JSON.stringify(evs));
});
await step('deleting someone whose picture is in a colleague\'s document: it still shows there', async () => {
  await api(page, 'POST', '/users', { local: 'rae', domain: 'acme.com', name: 'Rae Moving', password: 'password123' });
  const rp = await mk('rae'); await signIn(rp, 'rae@acme.com');
  const raeId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.username === 'rae@acme.com').id;
  const report = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Quarter report' })).body;
  await api(page, 'PUT', `/files/${report.id}/shares`, { shares: [{ user_id: raeId, role: 'editor' }] });
  const pic = await rp.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 32; const g = c.getContext('2d'); g.fillStyle = '#fb8c00'; g.fillRect(0, 0, 64, 32);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
    return (await fetch('/api/files/upload?name=orange.png', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: blob })).json();
  });
  const cur = (await api(rp, 'GET', `/files/${report.id}/content`)).body;
  await api(rp, 'PUT', `/files/${report.id}/content`, { version: cur.file.version, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sales went up' }] }, { type: 'image', attrs: { fileId: pic.id, alt: 'Orange chart' } }] } });
  await rp.close();
  await page.goto(`${B}/admin`);
  await page.getByRole('button', { name: 'Actions for Rae Moving' }).click();
  await page.getByRole('menuitem', { name: 'Delete user and their files' }).click();
  const d = page.getByRole('dialog', { name: 'Delete Rae Moving?' });
  await d.getByRole('button', { name: 'Delete user' }).click();
  await page.getByText(/User deleted/).first().waitFor();
  await page.goto(`${B}/docs/${report.id}`);
  await page.locator('.ProseMirror').getByText('Sales went up').waitFor();
  await until(() => page.locator('.ProseMirror img[alt="Orange chart"]').evaluate((i) => i.complete && i.naturalWidth === 64).catch(() => false), 10000);
  await page.goto(`${B}/drive`);
  await page.getByText('Pictures from Rae Moving').waitFor();
});
if (errors.length) { failed++; console.log('FAIL errors', errors.join(' | ').slice(0, 400)); }
await browser.close();
process.exit(failed ? 1 : 0);
