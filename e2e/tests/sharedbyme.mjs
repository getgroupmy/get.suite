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

await step('Drive → Shared by me: your files others can open, with whom', async () => {
  const kim = (await api(page, 'POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' })).body;
  const up = (n) => page.evaluate(async (a) => (await fetch(`/api/files/upload?name=${encodeURIComponent(a)}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x' })).json(), n);
  const brief = await up('Brief.txt');
  const handbook = await up('Handbook.txt');
  await up('Private notes.txt');
  await api(page, 'PUT', `/files/${brief.id}/shares`, { shares: [{ user_id: kim.id, role: 'editor' }] });
  await api(page, 'PUT', `/files/${handbook.id}/company`, { role: 'viewer' });
  await page.goto(`${B}/drive`);
  await page.getByRole('link', { name: 'Shared by me' }).click();
  await page.waitForURL(/\/drive\/sharedbyme$/);
  const rows = page.locator('.files tbody tr');
  await until(async () => (await rows.count()) === 2);
  await rows.filter({ hasText: 'Brief.txt' }).getByText('· with Kim Park').waitFor();
  await rows.filter({ hasText: 'Handbook.txt' }).getByText('· with Everyone at Acme Trading').waitFor();
  if (await rows.filter({ hasText: 'Private notes.txt' }).count()) throw new Error('an unshared file is listed');
  // A link for people without an account counts as one more: the row says so while the link works.
  const briefId = (await api(page, 'GET', '/files?view=sharedbyme')).body.find((f) => f.name === 'Brief.txt').id;
  const link = await api(page, 'POST', '/links', { file_id: briefId });
  if (link.status !== 200) throw new Error(`link: ${link.status} ${JSON.stringify(link.body)}`);
  await page.reload();
  await rows.filter({ hasText: 'Brief.txt' }).getByText('· with Kim Park, Anyone with the link').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/shared-by-me-link.png` });
  await api(page, 'DELETE', `/links/${link.body.id}`);
  await page.reload();
  await rows.filter({ hasText: 'Brief.txt' }).getByText('· with Kim Park').waitFor({ timeout: 15000 });
  if (await rows.filter({ hasText: 'Anyone with the link' }).count()) throw new Error('still says the link after it is removed');
  // Kim hasn't opened the brief yet: the row says so, until she does. (Nothing of the kind for a company-wide share.)
  const waits = rows.filter({ hasText: 'Brief.txt' }).locator('.not-opened-by');
  if ((await waits.textContent()).trim() !== '· Kim Park hasn’t opened it yet') throw new Error(await waits.textContent());
  if (await rows.filter({ hasText: 'Handbook.txt' }).locator('.not-opened-by').count()) throw new Error('company share marked');
  // “Waiting to be opened · 1” narrows the list to it, and back.
  const only = page.getByRole('button', { name: 'Waiting to be opened · 1' });
  await only.click();
  await until(async () => (await rows.count()) === 1);
  if (!(await rows.first().textContent()).includes('Brief.txt') || await only.getAttribute('aria-pressed') !== 'true') throw new Error('not narrowed to the waiting one');
  // Left on, it doesn't follow you to another list.
  await page.getByRole('link', { name: 'My Drive' }).click();
  await page.locator('.files tbody tr', { hasText: 'Private notes.txt' }).waitFor({ timeout: 15000 });
  await page.getByRole('link', { name: 'Shared by me' }).click();
  await until(async () => (await rows.count()) === 2);
  if (await only.getAttribute('aria-pressed') !== 'false') throw new Error('the narrowing followed to another list and back');
  await page.screenshot({ path: `${SP}/shots/shared-by-me.png` });
  await axe(page, 'shared by me');
  // Home lists it under “Waiting to be opened”, with Remind beside it.
  await page.goto(`${B}/home`);
  const hcard = page.getByRole('region', { name: 'Waiting to be opened' });
  await hcard.getByText('· not opened by Kim Park').waitFor({ timeout: 15000 });
  if ((await hcard.locator('li .home-item').count()) !== 1) throw new Error('more than the one file waiting');
  await page.screenshot({ path: `${SP}/shots/home-waiting-open.png` });
  await hcard.getByRole('button', { name: 'Remind who hasn’t opened Brief.txt' }).click();
  await page.getByText('Reminded Kim Park', { exact: true }).waitFor({ timeout: 15000 });
  await hcard.getByText('reminded today').waitFor({ timeout: 15000 }); // in place of Remind, for the rest of the day
  if (await hcard.getByRole('button', { name: /Remind who/ }).count()) throw new Error('Remind offered though she was reminded today');
  await page.goto(`${B}/drive/sharedbyme`);
  await rows.filter({ hasText: 'Brief.txt' }).getByText('· with Kim Park').waitFor();
  // From the row's menu the same day: nothing more is sent, and it says so. She got the one notification.
  await page.getByRole('button', { name: 'Actions for Brief.txt' }).click();
  await page.getByRole('menuitem', { name: 'Remind who hasn’t opened it…' }).click();
  const ask = page.getByRole('dialog', { name: 'Remind who hasn’t opened “Brief.txt”' });
  await ask.getByText('Kim Park will get a notification asking them to look at it.').waitFor({ timeout: 15000 });
  await ask.getByLabel('Add a note (optional)').fill('before Thursday, please');
  await ask.getByRole('button', { name: 'Remind' }).click();
  await page.getByText('Already reminded today', { exact: true }).waitFor({ timeout: 15000 });
  const kp = await mk('kim'); await signIn(kp, 'kim@acme.com');
  const told = (await api(kp, 'GET', '/notifications')).body.items.filter((n) => n.title === 'Olivia Owner asks you to look at “Brief.txt”');
  if (told.length !== 1) throw new Error(`${told.length} reminders`);
  // Her Shared with me marks it “Asked”, saying who.
  await kp.goto(`${B}/drive/shared`);
  const askedPill = kp.locator('tr', { hasText: 'Brief.txt' }).locator('.asked-pill');
  await askedPill.waitFor({ timeout: 15000 });
  if (await askedPill.getAttribute('title') !== 'Olivia Owner asks you to look at this') throw new Error(await askedPill.getAttribute('title'));
  await kp.screenshot({ path: `${SP}/shots/asked-to-look.png` });
  // Home's Shared with you says it too.
  await kp.goto(`${B}/home`);
  const hp = kp.getByRole('region', { name: 'Shared with you' }).locator('li', { hasText: 'Brief.txt' }).locator('.asked-pill');
  await hp.waitFor({ timeout: 15000 });
  if (await hp.getAttribute('title') !== 'Olivia Owner asks you to look at this') throw new Error(await hp.getAttribute('title'));
  await kp.goto(`${B}/drive?preview=${brief.id}`);
  await kp.getByRole('dialog', { name: 'Brief.txt' }).waitFor({ timeout: 15000 });
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: 'Recent files' }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(800);
  if (await page.getByRole('region', { name: 'Waiting to be opened' }).count()) throw new Error('the card stays after she opened it');
  await page.goto(`${B}/drive/sharedbyme`);
  await rows.filter({ hasText: 'Brief.txt' }).getByText('· with Kim Park').waitFor();
  if (await page.locator('.not-opened-by').count()) throw new Error('still said to be unopened');
  // She opened it after the reminder: Olivia's bell says so.
  await page.getByRole('button', { name: /Notifications/ }).first().click();
  await page.getByText('Kim Park opened “Brief.txt”').first().waitFor({ timeout: 15000 });
  await page.keyboard.press('Escape');
  if (await page.getByRole('button', { name: /Waiting to be opened/ }).count()) throw new Error('filter still offered');
  // Stop sharing it: it leaves the list.
  await api(page, 'PUT', `/files/${brief.id}/shares`, { shares: [] });
  await until(async () => (await rows.filter({ hasText: 'Brief.txt' }).count()) === 0);
});

await step('Shared by me → Open in Sheets: a row per file and who it’s shared with', async () => {
  await page.getByRole('button', { name: 'Open in Sheets' }).click();
  await page.getByText(/^Made “Shared by me \d{4}-\d{2}-\d{2}” in your Drive$/).waitFor();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.waitForURL(/\/sheets\//);
  await page.locator('[data-k="C1"]', { hasText: 'Shared with' }).waitFor();
  await page.locator('[data-k="A2"]', { hasText: 'Handbook.txt' }).waitFor();
  await page.locator('[data-k="C2"]', { hasText: 'Everyone at Acme Trading' }).waitFor();
  await page.locator('[data-k="F2"]', { hasText: 'Can view' }).waitFor();
  await page.locator('[data-k="H1"]', { hasText: 'Opened' }).waitFor();
  await page.locator('[data-k="I1"]', { hasText: 'Reminded' }).waitFor();
  await page.locator('[data-k="J1"]', { hasText: 'Reminder due' }).waitFor();
});

await step('Stop sharing a file that also has a link: a box to stop the link too; Undo brings both back', async () => {
  const hb = (await api(page, 'GET', '/files?view=sharedbyme')).body.find((f) => f.name === 'Handbook.txt').id;
  const link = await api(page, 'POST', '/links', { file_id: hb });
  if (link.status !== 200) throw new Error(`link: ${link.status} ${JSON.stringify(link.body)}`);
  await page.goto(`${B}/drive/sharedbyme`);
  await page.locator('.files tbody tr', { hasText: 'Handbook.txt' }).getByText('Anyone with the link').waitFor({ timeout: 15000 });
  await page.getByRole('checkbox', { name: 'Select all' }).check();
  await page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Stop sharing' }).click();
  const d = page.getByRole('dialog', { name: 'Stop sharing “Handbook.txt”?' });
  await d.getByText(/Links for people without an account stay, unless you tick the box/).waitFor();
  const box = d.getByRole('checkbox', { name: 'Stop its links for people without an account too' });
  if (await box.isChecked()) throw new Error('ticked from the start');
  await box.check();
  await page.screenshot({ path: `${SP}/shots/stop-sharing-links.png` });
  await axe(page, 'stop sharing with links');
  await d.getByRole('button', { name: 'Stop sharing' }).click();
  await page.getByText('Stopped sharing 1 item · 1 link stopped too').waitFor({ timeout: 15000 });
  if ((await api(page, 'GET', `/links?file=${hb}`)).body.length) throw new Error('the link is still there');
  // The link's address no longer opens anything.
  const gone = await page.evaluate(async (t) => (await fetch(`/api/public/links/${t}`)).status, link.body.token);
  if (gone === 200) throw new Error('the link still works');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText('Sharing back as it was on 1 item').waitFor({ timeout: 15000 });
  await page.locator('.files tbody tr', { hasText: 'Handbook.txt' }).getByText('· with Everyone at Acme Trading, Anyone with the link').waitFor({ timeout: 15000 });
  const back = (await api(page, 'GET', `/links?file=${hb}`)).body;
  if (back.length !== 1 || back[0].token !== link.body.token) throw new Error(`after Undo: ${JSON.stringify(back)}`);
  await api(page, 'DELETE', `/links/${back[0].id}`);
});
await step('select and Stop sharing: gone from Shared by me, and Kim can no longer open it', async () => {
  await page.goto(`${B}/drive/sharedbyme`);
  const rows = page.locator('.files tbody tr');
  await until(async () => (await rows.count()) === 1);
  await page.getByRole('checkbox', { name: 'Select all' }).check();
  const bar = page.getByRole('toolbar', { name: 'Selected files' });
  await bar.getByRole('button', { name: 'Stop sharing' }).click();
  const d = page.getByRole('dialog', { name: 'Stop sharing “Handbook.txt”?' });
  await d.getByText(/Links for people without an account stay/).waitFor();
  await axe(page, 'stop sharing');
  await d.getByRole('button', { name: 'Stop sharing' }).click();
  await page.getByText('Stopped sharing 1 item').waitFor();
  await page.getByText("You haven't shared anything yet").waitFor();
  // Undo puts it back as it was (the whole company could see it); then stop it again for the rest.
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText('Sharing back as it was on 1 item').waitFor();
  await page.locator('.files tbody tr', { hasText: 'Handbook.txt' }).getByText('· with Everyone at Acme Trading').waitFor();
  await page.getByRole('checkbox', { name: 'Select all' }).check();
  await page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Stop sharing' }).click();
  await page.getByRole('dialog', { name: 'Stop sharing “Handbook.txt”?' }).getByRole('button', { name: 'Stop sharing' }).click();
  await page.getByText("You haven't shared anything yet").waitFor();
  // Not offered for something that isn't yours.
  const kim = await mk('kim-x');
  await signIn(kim, 'kim@acme.com');
  const f = await kim.evaluate(async () => (await fetch('/api/files/upload?name=kims.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x' })).json());
  const me = (await api(page, 'GET', '/auth/me')).body.user;
  await api(kim, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: me.id, role: 'viewer' }] });
  await page.goto(`${B}/drive/shared`);
  await page.locator('.files tbody tr', { hasText: 'kims.txt' }).getByRole('checkbox').check();
  await page.getByRole('toolbar', { name: 'Selected files' }).waitFor();
  if (await page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Stop sharing' }).count()) throw new Error('offered for someone else’s file');
  await api(kim, 'POST', '/files/unshare', { ids: [f.id] }); // Kim has shared nothing again, for the next step
});

await step('nothing shared: says so', async () => {
  const kim = await mk('kim');
  await signIn(kim, 'kim@acme.com');
  await kim.goto(`${B}/drive/sharedbyme`);
  await kim.getByText("You haven't shared anything yet").waitFor();
});

await step('Shared with me → Open in Sheets: what’s shared with Kim, whose it is and her access', async () => {
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.username === 'kim@acme.com').id;
  const f = await page.evaluate(async () => (await fetch('/api/files/upload?name=Roadmap.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x' })).json());
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'commenter' }] });
  const kim = await mk('kim2');
  await signIn(kim, 'kim@acme.com');
  await kim.goto(`${B}/drive/shared`);
  await kim.getByText('Roadmap.txt').first().waitFor();
  await kim.getByRole('button', { name: 'Open in Sheets' }).click();
  await kim.getByText(/^Made “Shared with me \d{4}-\d{2}-\d{2}” in your Drive$/).waitFor();
  await kim.getByRole('button', { name: 'Open', exact: true }).click();
  await kim.waitForURL(/\/sheets\//);
  await kim.locator('[data-k="A2"]', { hasText: 'Roadmap.txt' }).waitFor();
  await kim.locator('[data-k="C2"]', { hasText: 'Olivia Owner' }).waitFor();
  await kim.locator('[data-k="H2"]', { hasText: 'Can comment' }).waitFor();
});

await step('Remind all…: one go for every file someone hasn’t opened, with a note; not twice the same day', async () => {
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.username === 'kim@acme.com').id;
  const f = await page.evaluate(async () => (await fetch('/api/files/upload?name=Rota.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x' })).json());
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  await page.goto(`${B}/drive/sharedbyme`);
  const rows = page.locator('.files tbody tr');
  await until(async () => (await rows.locator('.not-opened-by').count()) === 2);
  for (const said of ['Reminded 1 person about 2 files', 'Already reminded today']) {
    await page.getByRole('button', { name: 'Remind all…' }).click();
    const ask = page.getByRole('dialog', { name: 'Remind about 2 files' });
    await ask.getByLabel('Add a note (optional)').fill('both this week, please');
    if (said.startsWith('Reminded')) await page.screenshot({ path: `${SP}/shots/remind-all.png` });
    await ask.getByRole('button', { name: 'Remind' }).click();
    await page.getByText(said, { exact: true }).waitFor({ timeout: 15000 });
  }
  const kim = await mk('kim-all');
  await signIn(kim, 'kim@acme.com');
  // She gets them as one notification naming both files.
  await kim.goto(`${B}/home`);
  await kim.getByRole('button', { name: /Notifications/ }).first().click();
  await kim.getByText('Olivia Owner asks you to look at 2 files').first().waitFor({ timeout: 15000 });
  await kim.screenshot({ path: `${SP}/shots/remind-all-bell.png` });
  const got = (await api(kim, 'GET', '/notifications')).body.items.filter((n) => n.title === 'Olivia Owner asks you to look at 2 files' && n.body === '“both this week, please”');
  if (got.length !== 1 || (got[0].items || []).map((i) => i.label).sort().join('|') !== 'Roadmap.txt|Rota.txt') throw new Error(JSON.stringify(got));
});
await step('Shared by me → ⋮ → Tell me when someone opens it: the row says so; off and on again from the same menu', async () => {
  await page.goto(`${B}/drive/sharedbyme`);
  const row = page.locator('.files tbody tr', { hasText: 'Rota.txt' });
  await row.waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Actions for Rota.txt' }).click();
  await page.getByRole('menuitem', { name: 'Tell me when someone opens it' }).click();
  await page.getByText('You’ll be told the first time each person opens it', { exact: true }).waitFor({ timeout: 15000 });
  await row.locator('.telling-note').waitFor({ timeout: 15000 });
  // The automatic reminder from the same menu: the row says after how many days; off again.
  await page.getByRole('button', { name: 'Actions for Rota.txt' }).click();
  await page.getByRole('menuitem', { name: 'Remind who hasn’t opened it automatically' }).click();
  await page.getByText('People who haven’t opened it 3 days after you shared it will be reminded once', { exact: true }).waitFor({ timeout: 15000 });
  await until(async () => ((await row.locator('.auto-note').textContent().catch(() => '')) || '').includes('reminds by itself after 3 days'));
  await page.screenshot({ path: `${SP}/shots/telling.png` });
  await page.getByRole('button', { name: 'Actions for Rota.txt' }).click();
  await page.getByRole('menuitem', { name: 'Stop the automatic reminder' }).click();
  await until(async () => (await row.locator('.auto-note').count()) === 0);
  // A file Kim has had four days without opening: switching it on says she hears within the hour.
  {
    const { DatabaseSync } = await import('node:sqlite');
    const dbs = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
    const pid = (await api(page, 'GET', '/files?view=sharedbyme')).body.find((f) => f.name === 'Roadmap.txt').id;
    const was = dbs.prepare('SELECT user_id, shared_at, reminded_at FROM shares WHERE file_id = ?').all(pid);
    dbs.prepare('UPDATE shares SET shared_at = ?, reminded_at = NULL WHERE file_id = ?').run(Date.now() - 4 * 864e5, pid);
    const back = () => { for (const x of was) dbs.prepare('UPDATE shares SET shared_at = ?, reminded_at = ? WHERE file_id = ? AND user_id = ?').run(x.shared_at, x.reminded_at, pid, x.user_id); dbs.close(); };
    try {
      await page.getByRole('button', { name: 'Actions for Roadmap.txt' }).click();
      await page.getByRole('menuitem', { name: 'Remind who hasn’t opened it automatically' }).click();
      await page.getByText('People who haven’t opened it 3 days after you shared it will be reminded once · Kim Park is reminded within the hour', { exact: true }).waitFor({ timeout: 15000 });
      // The row says when the next one goes out.
      await until(async () => ((await page.locator('.files tbody tr', { hasText: 'Roadmap.txt' }).locator('.auto-next').textContent().catch(() => '')) || '') === ' · next reminder within the hour', 15000);
      await page.screenshot({ path: `${SP}/shots/remind-one-soon.png` });
      await api(page, 'PUT', '/files/auto-remind', { ids: [pid], on: false, undo: true });
      // The same from the file's Details.
      await page.reload();
      await page.getByRole('button', { name: 'Actions for Roadmap.txt' }).click();
      await page.getByRole('menuitem', { name: 'Details' }).click();
      const dbox = page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Remind people who haven’t opened it automatically');
      await dbox.check();
      await page.getByText('People who haven’t opened it 3 days after you shared it will be reminded once · Kim Park is reminded within the hour', { exact: true }).waitFor({ timeout: 15000 });
      await page.screenshot({ path: `${SP}/shots/remind-details-soon.png` });
      await api(page, 'PUT', '/files/auto-remind', { ids: [pid], on: false, undo: true });
      await page.keyboard.press('Escape');
    } finally { back(); }
    await page.reload();
    await row.waitFor({ timeout: 15000 });
  }
  // A week was chosen for it once (in Details, say): switched back on from the menu, it is still a week.
  const rotaId = (await api(page, 'GET', '/files?view=sharedbyme')).body.find((f) => f.name === 'Rota.txt').id;
  await api(page, 'PUT', `/files/${rotaId}/auto-remind`, { on: true, days: 7 });
  await api(page, 'PUT', `/files/${rotaId}/auto-remind`, { on: false });
  await page.getByRole('button', { name: 'Actions for Rota.txt' }).click();
  await page.getByRole('menuitem', { name: 'Remind who hasn’t opened it automatically' }).click();
  await page.getByText('People who haven’t opened it 7 days after you shared it will be reminded once', { exact: true }).waitFor({ timeout: 15000 });
  await until(async () => ((await row.locator('.auto-note').textContent().catch(() => '')) || '').includes('reminds by itself after 7 days'));
  await page.getByRole('button', { name: 'Actions for Rota.txt' }).click();
  await page.getByRole('menuitem', { name: 'Stop the automatic reminder' }).click();
  await until(async () => (await row.locator('.auto-note').count()) === 0);
  // Off again from the same menu.
  await page.getByRole('button', { name: 'Actions for Rota.txt' }).click();
  await page.getByRole('menuitem', { name: 'Stop telling me when it’s opened' }).click();
  await until(async () => (await row.locator('.telling-note').count()) === 0);
  await page.getByRole('button', { name: 'Actions for Rota.txt' }).click();
  await page.getByRole('menuitem', { name: 'Tell me when someone opens it' }).click();
  await row.locator('.telling-note').waitFor({ timeout: 15000 });
  // Kim, the only person it's shared with, opens it: Olivia's bell says so, and that everyone has now.
  const rota = (await api(page, 'GET', '/files?view=sharedbyme')).body.find((f) => f.name === 'Rota.txt');
  const kim = await mk('kim-opens');
  await signIn(kim, 'kim@acme.com');
  await kim.goto(`${B}/drive?preview=${rota.id}`);
  await kim.getByRole('dialog', { name: 'Rota.txt' }).waitFor({ timeout: 15000 });
  await kim.context().close();
  await page.getByRole('button', { name: /Notifications/ }).first().click();
  await page.getByText('Kim Park opened “Rota.txt”').first().waitFor({ timeout: 15000 });
  await page.getByText('After your reminder. Everyone it’s shared with by name has now opened it.').first().waitFor({ timeout: 15000 }); // (she was reminded about it above)
  await page.screenshot({ path: `${SP}/shots/everyone-opened.png` });
  await page.keyboard.press('Escape');
});
await step('Home → Waiting to be opened: Remind all reminds about each file still due, in one go', async () => {
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.username === 'kim@acme.com').id;
  for (const n of ['Menu.txt', 'Prices.txt']) {
    const f = await page.evaluate(async (name) => (await fetch(`/api/files/upload?name=${name}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x' })).json(), n);
    await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
    if (n === 'Menu.txt') await api(page, 'PUT', `/files/${f.id}/auto-remind`, { on: true, days: 2 }); // (off again as Kim is reminded below)
  }
  await page.goto(`${B}/home`);
  const card = page.getByRole('region', { name: 'Waiting to be opened' });
  await card.locator('li', { hasText: 'Menu.txt' }).getByRole('button', { name: /Remind who/ }).waitFor({ timeout: 15000 });
  // The one that reminds by itself says when; the other doesn't.
  const soon = await card.locator('li', { hasText: 'Menu.txt' }).locator('.home-remind-at').textContent();
  if (!/^reminds (?!within)\S/.test(soon)) throw new Error(soon);
  // Readable in full on the card (it was cut off behind the names once): inside its row, and not clipped.
  const fits = await card.locator('li', { hasText: 'Menu.txt' }).evaluate((li) => {
    const el = li.querySelector('.home-remind-at'), a = el.getBoundingClientRect(), b = li.getBoundingClientRect();
    return a.width > 40 && a.left >= b.left && a.right <= b.right + 1 && el.scrollWidth <= el.clientWidth + 1;
  });
  if (!fits) throw new Error('the date is cut off');
  // The names it shortens are there in full on hover.
  if (await card.locator('li', { hasText: 'Menu.txt' }).getByRole('link').getAttribute('title') !== 'Menu.txt · not opened by Kim Park') throw new Error('no full names on hover');
  // Two days on (the sharing dated back in the database), it is due: the server's hourly look sends it.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
  const menuId = (await api(page, 'GET', '/files?view=sharedbyme')).body.find((f) => f.name === 'Menu.txt').id;
  db.prepare('UPDATE shares SET shared_at = shared_at - ? WHERE file_id = ?').run(2 * 864e5 + 60000, menuId);
  await page.reload();
  await until(async () => (await card.locator('li', { hasText: 'Menu.txt' }).locator('.home-remind-at').textContent().catch(() => '')) === 'reminds within the hour', 15000);
  await page.screenshot({ path: `${SP}/shots/home-remind-due.png` });
  db.prepare('UPDATE shares SET shared_at = shared_at + ? WHERE file_id = ?').run(2 * 864e5 + 60000, menuId);
  db.close();
  await page.reload();
  await card.locator('li', { hasText: 'Menu.txt' }).getByRole('button', { name: /Remind who/ }).waitFor({ timeout: 15000 });
  if (await card.locator('li', { hasText: 'Prices.txt' }).locator('.home-remind-at').count()) throw new Error('Prices.txt does not remind by itself');
  await page.screenshot({ path: `${SP}/shots/home-remind-all.png` });
  await card.getByRole('button', { name: 'Remind all' }).click();
  await page.getByText('Reminded 1 person about 2 files', { exact: true }).waitFor({ timeout: 15000 }); // the two from before were reminded today already
  for (const n of ['Menu.txt', 'Prices.txt']) await card.locator('li', { hasText: n }).getByText('reminded today').waitFor({ timeout: 15000 });
  // “reminded today” sits under the name too, so who hasn't opened it shows in full.
  const today = await card.locator('li', { hasText: 'Prices.txt' }).evaluate((li) => { const a = li.querySelector('a'), s = li.querySelector('.home-reminded-today'); return { whole: a.scrollWidth <= a.clientWidth + 1, under: s.getBoundingClientRect().top >= a.getBoundingClientRect().bottom - 2 }; });
  if (!today.whole || !today.under) throw new Error(`reminded today: ${JSON.stringify(today)}`);
  await page.screenshot({ path: `${SP}/shots/home-reminded-today.png` });
  // On a phone: the card fits the screen, with “reminded today” still under each name and in view.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.reload();
  await card.locator('li', { hasText: 'Prices.txt' }).locator('.home-reminded-today').waitFor({ timeout: 15000 });
  await card.scrollIntoViewIfNeeded();
  const phone = await card.locator('li', { hasText: 'Prices.txt' }).evaluate((li) => {
    const a = li.querySelector('a').getBoundingClientRect(), s = li.querySelector('.home-reminded-today').getBoundingClientRect();
    return { noSideScroll: document.documentElement.scrollWidth <= window.innerWidth + 1, inView: s.left >= 0 && s.right <= window.innerWidth + 1 && a.left >= 0 && a.right <= window.innerWidth + 1, under: s.top >= a.bottom - 2 };
  });
  await page.screenshot({ path: `${SP}/shots/home-reminded-phone.png` });
  await page.setViewportSize(size);
  if (!phone.noSideScroll || !phone.inView || !phone.under) throw new Error(`on a phone: ${JSON.stringify(phone)}`);
  await page.reload();
  for (const n of ['Menu.txt', 'Prices.txt']) await card.locator('li', { hasText: n }).getByText('reminded today').waitFor({ timeout: 15000 });
  if (await card.getByRole('button', { name: 'Remind all' }).count()) throw new Error('still offered with nothing due');
  if (await card.locator('.home-remind-at').count()) throw new Error('reminded by hand now: nothing more goes out by itself');
  // Days later the card still says when they were reminded (and that the file did it by itself, when it did), and offers Remind again.
  const db3 = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
  db3.prepare('UPDATE shares SET reminded_at = reminded_at - ?, reminded_auto = 1 WHERE file_id = ?').run(3 * 864e5, menuId);
  await page.reload();
  const mrow = card.locator('li', { hasText: 'Menu.txt' });
  await until(async () => /^reminded (?!today).+, by itself$/.test((await mrow.locator('.home-reminded').textContent().catch(() => '')) || ''), 15000);
  await mrow.getByRole('button', { name: /Remind who/ }).waitFor({ timeout: 15000 });
  const shows = await mrow.evaluate((li) => { const el = li.querySelector('.home-reminded'), a = el.getBoundingClientRect(), b = li.getBoundingClientRect(); return a.left >= b.left && a.right <= b.right + 1 && el.scrollWidth <= el.clientWidth + 1; });
  if (!shows) throw new Error('“reminded …” is cut off');
  // It sits under the name, so who hasn't opened it still shows in full beside the name.
  const room = await mrow.evaluate((li) => { const a = li.querySelector('a'), s = li.querySelector('.home-status'); return { whole: a.scrollWidth <= a.clientWidth + 1, under: s.getBoundingClientRect().top >= a.getBoundingClientRect().bottom - 2 }; });
  if (!room.whole || !room.under) throw new Error(`the row: ${JSON.stringify(room)}`);
  if (await card.locator('li', { hasText: 'Prices.txt' }).locator('.home-reminded').count()) throw new Error('Prices.txt was reminded today: no date beside it');
  await page.screenshot({ path: `${SP}/shots/home-reminded-earlier.png` });
  db3.prepare('UPDATE shares SET reminded_at = reminded_at + ?, reminded_auto = NULL WHERE file_id = ?').run(3 * 864e5, menuId);
  db3.close();
  await page.reload();
  await card.locator('li', { hasText: 'Menu.txt' }).getByText('reminded today').waitFor({ timeout: 15000 });
  const menu = (await api(page, 'GET', '/files?view=sharedbyme')).body.find((f) => f.name === 'Menu.txt');
  await api(page, 'PUT', `/files/${menu.id}/auto-remind`, { on: false });
  const kim = await mk('kim-home-all');
  await signIn(kim, 'kim@acme.com');
  const got = (await api(kim, 'GET', '/notifications')).body.items.filter((n) => /asks you to look at/.test(n.title) && (n.items || []).some((i) => i.label === 'Menu.txt'));
  if (got.length !== 1 || !(got[0].items || []).some((i) => i.label === 'Prices.txt')) throw new Error(JSON.stringify(got));
  await kim.context().close();
  // The card's heading opens Shared by me already narrowed to what is waiting (when some of it isn't).
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: 'Waiting to be opened' }).getByRole('link', { name: 'Waiting to be opened' }).click();
  await page.waitForURL(/\/drive\/sharedbyme\?waiting=1$/);
  const all = (await api(page, 'GET', '/files?view=sharedbyme')).body;
  const waitingN = all.filter((f) => f.not_opened_by?.length).length;
  if (!(waitingN > 0 && waitingN < all.length)) throw new Error(`nothing to narrow: ${waitingN} of ${all.length}`);
  const chipW = page.getByRole('button', { name: `Waiting to be opened · ${waitingN}` });
  await chipW.waitFor({ timeout: 15000 });
  if ((await chipW.getAttribute('aria-pressed')) !== 'true') throw new Error('the list is not narrowed');
  await until(async () => (await page.locator('.files tbody tr').count()) === waitingN, 15000);
  await page.screenshot({ path: `${SP}/shots/home-to-waiting.png` });
  await chipW.click();
  await until(async () => (await page.locator('.files tbody tr').count()) === all.length, 15000);
});
await step('Shared by me as a grid: each tile says who it’s with, who hasn’t opened it and what you asked for', async () => {
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  const plan = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Tile plan' })).body;
  await api(page, 'PUT', `/files/${plan.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  await api(page, 'PUT', `/files/${plan.id}/tell-opened`, { on: true });
  await api(page, 'PUT', `/files/${plan.id}/auto-remind`, { on: true, days: 5 });
  await page.goto(`${B}/drive/sharedbyme`);
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  const tile = page.locator('.file-grid li', { hasText: 'Tile plan' });
  await tile.waitFor({ timeout: 15000 });
  const words = await tile.locator('.tile-shared').textContent();
  const nextDay = new Date(Date.now() + 5 * 864e5).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (words !== `with Kim Park · Kim Park hasn’t opened it yet · you’ll be told when it’s opened · reminds by itself after 5 days · next reminder ${nextDay}`) throw new Error(words);
  await page.screenshot({ path: `${SP}/shots/grid.png` });
  // “Reminding by itself · 1” narrows the list to it, and widens it again.
  const before = await page.locator('.file-grid li').count();
  const chip = page.getByRole('button', { name: 'Reminding by itself · 1' });
  await chip.click();
  await until(async () => (await page.locator('.file-grid li').count()) === 1);
  if (!(await page.locator('.file-grid li').first().textContent()).includes('Tile plan')) throw new Error('not the one that reminds');
  await chip.click();
  await until(async () => (await page.locator('.file-grid li').count()) === before);
  if (before < 2) throw new Error('nothing to narrow');
  // The tile's menu switches the automatic reminder off; the tile stops saying so.
  await page.getByRole('button', { name: 'Actions for Tile plan' }).click();
  await page.getByRole('menuitem', { name: 'Stop the automatic reminder' }).click();
  await until(async () => (await tile.locator('.tile-shared').textContent()) === 'with Kim Park · Kim Park hasn’t opened it yet · you’ll be told when it’s opened');
  if (await page.getByRole('button', { name: /Reminding by itself/ }).count()) throw new Error('the chip stays though nothing reminds');
  // With a note on the reminder, the tile and the row say what it will say; switched on from the menu, so does the toast.
  await api(page, 'PUT', `/files/${plan.id}/auto-remind`, { on: true, days: 5, note: 'Needed by Friday' });
  await page.reload();
  await until(async () => ((await page.locator('.file-grid li', { hasText: 'Tile plan' }).locator('.tile-shared').textContent().catch(() => '')) || '').includes('reminds by itself after 5 days, saying “Needed by Friday” · next reminder '), 15000);
  await page.getByRole('button', { name: 'List', exact: true }).click();
  const noted = page.locator('.files tbody tr', { hasText: 'Tile plan' }).locator('.auto-note');
  await until(async () => ((await noted.textContent().catch(() => '')) || '').includes('after 5 days, saying “Needed by Friday”'), 15000);
  await page.screenshot({ path: `${SP}/shots/auto-note-row.png` });
  await page.getByRole('button', { name: 'Actions for Tile plan' }).click();
  await page.getByRole('menuitem', { name: 'Stop the automatic reminder' }).click();
  await until(async () => (await noted.count()) === 0, 15000);
  await page.getByRole('button', { name: 'Actions for Tile plan' }).click();
  await page.getByRole('menuitem', { name: 'Remind who hasn’t opened it automatically' }).click();
  await page.getByText('People who haven’t opened it 5 days after you shared it will be reminded once, with your note “Needed by Friday”', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Actions for Tile plan' }).click();
  await page.getByRole('menuitem', { name: 'Stop the automatic reminder' }).click();
  await until(async () => (await noted.count()) === 0, 15000);
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await page.locator('.file-grid li', { hasText: 'Tile plan' }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await page.locator('.files tbody tr', { hasText: 'Tile plan' }).waitFor({ timeout: 15000 });
});
await step('tick several → Remind automatically: all of them at once; all reminding → Stop reminding automatically', async () => {
  await page.goto(`${B}/drive/sharedbyme`);
  const rows = page.locator('.files tbody tr');
  await rows.first().waitFor({ timeout: 15000 });
  const n = await rows.count();
  if (n < 2) throw new Error(`only ${n} shared`);
  const had = await page.locator('.files .auto-note').count();
  await page.getByRole('checkbox', { name: 'Select all' }).check();
  const bar = page.getByRole('toolbar', { name: 'Selected files' });
  await bar.getByRole('button', { name: 'Remind automatically', exact: true }).click();
  const said = page.getByText(/more files? reminds? by (itself|themselves)$/);
  await said.waitFor({ timeout: 15000 }).catch(async () => { await page.screenshot({ path: `${SP}/shots/remind-many-fail.png` }); throw new Error(`no toast; buttons: ${await bar.getByRole('button').allTextContents()}`); });
  const want = n - had === 1 ? '1 more file reminds by itself' : `${n - had} more files remind by themselves`;
  if ((await said.textContent()) !== want) throw new Error(`${await said.textContent()} (wanted ${want})`);
  await until(async () => (await page.locator('.files .auto-note').count()) === n);
  // Undo on the message: only what reminded before still does; then switched on again.
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText(n - had === 1 ? 'Back as it was on 1 file' : `Back as it was on ${n - had} files`, { exact: true }).waitFor({ timeout: 15000 });
  await until(async () => (await page.locator('.files .auto-note').count()) === had);
  // Undone, they don't count as switched off by hand: her default in Settings would still offer them.
  const never = (await api(page, 'GET', '/files?view=sharedbyme')).body.filter((f) => !f.auto_days).length;
  await api(page, 'PUT', '/users/me/share-reminders', { days: 3 });
  const offered = (await api(page, 'GET', '/users/me/share-reminders/already-shared')).body.files;
  await api(page, 'PUT', '/users/me/share-reminders', { days: null });
  if (!(offered >= 1) || offered > never) throw new Error(`Settings would offer ${offered} of the ${never} that don’t remind`);
  // With the sharing dated eight days back, people have had these longer than their days: the message says who hears within the hour.
  {
    const { DatabaseSync } = await import('node:sqlite');
    const dbs = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
    dbs.prepare('UPDATE shares SET shared_at = shared_at - ? WHERE shared_at IS NOT NULL').run(8 * 864e5);
    await page.getByRole('checkbox', { name: 'Select all' }).check();
    await bar.getByRole('button', { name: 'Remind automatically', exact: true }).click();
    const soon = page.getByText(/more files? reminds? by (itself|themselves) · .+ (is|are) reminded within the hour$/);
    await soon.waitFor({ timeout: 15000 }).catch(async (e) => { dbs.prepare('UPDATE shares SET shared_at = shared_at + ? WHERE shared_at IS NOT NULL').run(8 * 864e5); dbs.close(); throw e; });
    console.log('toast:', await soon.textContent());
    await page.screenshot({ path: `${SP}/shots/remind-many-soon.png` });
    dbs.prepare('UPDATE shares SET shared_at = shared_at + ? WHERE shared_at IS NOT NULL').run(8 * 864e5);
    dbs.close();
  }
  await until(async () => (await page.locator('.files .auto-note').count()) === n);
  // Tile plan was on five days before it was switched off: it kept them.
  await until(async () => ((await page.locator('.files tbody tr', { hasText: 'Tile plan' }).locator('.auto-note').textContent().catch(() => '')) || '').includes('after 5 days'));
  await page.screenshot({ path: `${SP}/shots/remind-many.png` });
  // Open in Sheets now says, for each person who hasn't opened a file, the day its reminder goes to them.
  await page.getByRole('button', { name: 'Open in Sheets' }).click();
  await page.getByText(/^Made “Shared by me \d{4}-\d{2}-\d{2}.*” in your Drive$/).waitFor();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.waitForURL(/\/sheets\//);
  await page.locator('[data-k="J1"]', { hasText: 'Reminder due' }).waitFor();
  const due = page.locator('[data-k^="J"]', { hasText: /^\d{4}-\d{2}-\d{2}$/ });
  await until(async () => (await due.count()) > 0, 15000);
  const tileRow = await page.locator('[data-k^="A"]', { hasText: /^Tile plan$/ }).first().getAttribute('data-k');
  const dueDay = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  const dueGot = (await page.locator(`[data-k="J${tileRow.slice(1)}"]`).textContent()).trim();
  if (dueGot !== dueDay) throw new Error(`Tile plan’s reminder due ${dueGot}, dueDayed ${dueDay}`);
  await page.screenshot({ path: `${SP}/shots/sheet-reminder-due.png` });
  await page.goto(`${B}/drive/sharedbyme`);
  await rows.first().waitFor({ timeout: 15000 });
  await page.getByRole('checkbox', { name: 'Select all' }).check();
  if (await bar.getByRole('button', { name: 'Remind automatically', exact: true }).count()) throw new Error('offers to switch on what is on');
  await axe(page, 'remind many');
  await bar.getByRole('button', { name: 'Stop reminding automatically' }).click();
  await page.getByText(`${n} files no longer remind by themselves`, { exact: true }).waitFor({ timeout: 15000 });
  await until(async () => (await page.locator('.files .auto-note').count()) === 0);
  // Undo on the message puts them all back; stopped again, for good.
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText(`Back as it was on ${n} files`, { exact: true }).waitFor({ timeout: 15000 });
  await until(async () => (await page.locator('.files .auto-note').count()) === n);
  await page.getByRole('checkbox', { name: 'Select all' }).check();
  await bar.getByRole('button', { name: 'Stop reminding automatically' }).click();
  await until(async () => (await page.locator('.files .auto-note').count()) === 0);
});
if (errors.length) { failed++; console.log('FAIL page errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `${failed} failed` : 'all passed');
await browser.close();
process.exit(failed ? 1 : 0);
