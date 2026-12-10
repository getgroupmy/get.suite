// e2e-env: DRIVE_REMINDERS_EVERY_MS=2000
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
const others = async (name, main) => { let i = 0; for (const c of browser.contexts()) for (const pg of c.pages()) if (pg !== main) await pg.screenshot({ path: `${SP}/shots/fail-${name.replace(/\W+/g, '_')}-other${++i}.png` }).catch(() => {}); };
const step = async (name, fn, p = page) => {
  try { await fn(); console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0], (String(e.stack).match(/e2e[\w-]*\.mjs:\d+/g) || []).slice(0, 2).join(' ')); await p.screenshot({ path: `${SP}/shots/fail-${name.replace(/\W+/g, '_')}.png` }); await others(name, p); }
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
let kim, doc;
await step('Kim opens a shared document', async () => {
  const kid = (await api(page, 'POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' })).body.id;
  doc = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Price list' })).body;
  await api(page, 'PUT', `/files/${doc.id}/shares`, { shares: [{ user_id: kid, role: 'viewer' }] });
  kim = await mk('kim'); await signIn(kim, 'kim@acme.com');
  await kim.goto(`${B}/docs/${doc.id}`);
  await kim.locator('.ProseMirror').waitFor();
});
await step('Details shows who has seen it (not you)', async () => {
  await page.goto(`${B}/docs/${doc.id}`); // you opened it too
  await page.locator('.ProseMirror').waitFor();
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const seen = page.getByRole('region', { name: 'Who has seen it' });
  await seen.getByText('Kim Park').waitFor();
  if (await seen.getByText('Olivia Owner').count()) throw new Error('you are not listed');
  // Someone else it's shared with who hasn't opened it is listed under “Not opened yet”.
  if (await seen.getByRole('group', { name: 'Not opened yet' }).count()) throw new Error('nobody is waiting yet');
  const lee = (await api(page, 'POST', '/users', { local: 'lee', domain: 'acme.com', name: 'Lee Later', password: 'password123' })).body.id;
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  await api(page, 'PUT', `/files/${doc.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }, { user_id: lee, role: 'viewer' }] });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const waiting = page.getByRole('region', { name: 'Who has seen it' }).getByRole('group', { name: 'Not opened yet' });
  await waiting.getByText('Lee Later').waitFor();
  if (await waiting.getByText('Kim Park').count()) throw new Error('Kim opened it');
  await page.screenshot({ path: `${SP}/shots/not-opened-yet.png` });
  // The Share dialog says it beside each person too.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Share' }).click();
  const sdlg = page.getByRole('dialog', { name: /Share “Price list”/ });
  await sdlg.locator('li', { hasText: 'Lee Later' }).locator('.share-opened', { hasText: 'not opened yet' }).waitFor({ timeout: 15000 });
  await sdlg.locator('li', { hasText: 'Kim Park' }).locator('.share-opened', { hasText: /^opened / }).waitFor({ timeout: 15000 });
  // The dialog has the “Tell me when someone opens it” switch too: on, then off again.
  const sbox = sdlg.getByLabel('Tell me when someone opens it');
  await sbox.check();
  await page.getByText('You’ll be told the first time each person opens it', { exact: true }).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/share-opened.png` });
  await sbox.uncheck();
  await page.getByText('You won’t be told when it’s opened', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('You’ll be told the first time each person opens it', { exact: true }).waitFor({ state: 'detached', timeout: 15000 });
  // …and the automatic reminder, on then off again.
  const sauto = sdlg.getByLabel('Remind people who haven’t opened it automatically');
  await sauto.check();
  await page.getByText('People who haven’t opened it 3 days after you shared it will be reminded once', { exact: true }).waitFor({ timeout: 15000 });
  await sauto.uncheck();
  await page.getByText('Nobody will be reminded automatically', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('People who haven’t opened it 3 days after you shared it will be reminded once', { exact: true }).waitFor({ state: 'detached', timeout: 15000 });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  // “Remind them” sends Lee a notification; the list says so and the link goes.
  // It opens a box for a note first; Cancel sends nothing.
  await waiting.getByRole('button', { name: 'Remind them…' }).click();
  await waiting.getByRole('button', { name: 'Cancel' }).click();
  if (await waiting.getByText('reminded today').count()) throw new Error('cancel sent it');
  await waiting.getByRole('button', { name: 'Remind them…' }).click();
  await waiting.getByLabel('Add a note (optional)').fill('Prices change Friday');
  await page.screenshot({ path: `${SP}/shots/remind-note.png` });
  await waiting.getByRole('button', { name: 'Remind', exact: true }).click();
  await page.getByText('Reminded Lee Later', { exact: true }).waitFor({ timeout: 15000 });
  await waiting.getByText('reminded today').waitFor({ timeout: 15000 });
  if (await waiting.getByRole('button', { name: 'Remind them…' }).count()) throw new Error('still offered');
  // Lee's notification carries the note.
  const lp = await mk('lee'); await signIn(lp, 'lee@acme.com');
  const told = (await api(lp, 'GET', '/notifications')).body.items.filter((n) => /asks you to look at “Price list/.test(n.title));
  if (told.length !== 1 || told[0].body !== '“Prices change Friday”') throw new Error(`lee: ${JSON.stringify(told)}`);
  await lp.context().close();
  // “Tell me when someone opens it”: ticked, it stays ticked, and Olivia is told the first time a new person opens the file.
  const box = page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Tell me when someone opens it');
  await box.check();
  await page.getByText('You’ll be told the first time each person opens it', { exact: true }).waitFor({ timeout: 15000 });
  // “Remind people who haven’t opened it after 3 days”: ticked, it says what will happen, and stays ticked.
  const abox = page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Remind people who haven’t opened it automatically');
  await abox.check();
  await page.getByText('People who haven’t opened it 3 days after you shared it will be reminded once', { exact: true }).waitFor({ timeout: 15000 });
  // After how long is yours to choose: a week, say.
  await page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Days before the automatic reminder').selectOption('7');
  await page.getByText('People who haven’t opened it 7 days after you shared it will be reminded once', { exact: true }).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/tell-opened.png` });
  const nia = (await api(page, 'POST', '/users', { local: 'nia', domain: 'acme.com', name: 'Nia Next', password: 'password123' })).body.id;
  const max = (await api(page, 'POST', '/users', { local: 'max', domain: 'acme.com', name: 'Max New', password: 'password123' })).body.id;
  await api(page, 'PUT', `/files/${doc.id}/shares`, { shares: [{ user_id: (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id, role: 'viewer' }, { user_id: lee, role: 'viewer' }, { user_id: max, role: 'viewer' }, { user_id: nia, role: 'viewer' }] });
  const mp = await mk('max'); await signIn(mp, 'max@acme.com');
  await mp.goto(`${B}/docs/${doc.id}`);
  await mp.locator('.ProseMirror').waitFor();
  await until(async () => (await api(page, 'GET', '/notifications')).body.items.some((n) => n.title === 'Max New opened “Price list”' && n.body === 'For the first time.'), 15000);
  await mp.context().close();
  // A second person's first opening soon after joins it: one notification for the two, naming them.
  const np = await mk('nia'); await signIn(np, 'nia@acme.com');
  await np.goto(`${B}/docs/${doc.id}`);
  await np.locator('.ProseMirror').waitFor();
  const both = await until(async () => (await api(page, 'GET', '/notifications')).body.items.find((n) => n.title === '2 people opened “Price list”'), 15000);
  if ((both.items || []).map((i) => i.label).sort().join('|') !== 'Max New|Nia Next') throw new Error(JSON.stringify(both));
  if ((await api(page, 'GET', '/notifications')).body.items.some((n) => n.title === 'Max New opened “Price list”')) throw new Error('the single one stayed');
  await np.context().close();
  await page.keyboard.press('Escape'); // (Details is in the way of the bell)
  await page.getByRole('dialog', { name: 'Details' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: /Notifications/ }).first().click();
  await page.getByText('2 people opened “Price list”').first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/opened-by-two.png` });
  await page.keyboard.press('Escape');
  await api(page, 'PUT', `/files/${doc.id}/shares`, { shares: [{ user_id: (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id, role: 'viewer' }, { user_id: lee, role: 'viewer' }] }); // (Max is off it again)
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  if (!(await page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Tell me when someone opens it').isChecked())) throw new Error('not kept');
  if (!(await page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Remind people who haven’t opened it automatically').isChecked())) throw new Error('the automatic reminder is not kept');
  if (await page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Days before the automatic reminder').inputValue() !== '7') throw new Error('the days are not kept');
  // Beside each person still waiting: when the reminder goes to them. Not for Lee, reminded by hand already; with that
  // forgotten (straight in the database), a week after it was shared, and a later day with a fortnight chosen.
  const seenNow = page.getByRole('region', { name: 'Who has seen it' });
  const due = page.getByRole('group', { name: 'Not opened yet', exact: true }).locator('li', { hasText: 'Lee Later' }).locator('.auto-due');
  await page.getByRole('group', { name: 'Not opened yet', exact: true }).locator('li', { hasText: 'Lee Later' }).waitFor({ timeout: 15000 });
  if (await due.count()) throw new Error('someone already reminded is not reminded again');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
  const was = db.prepare('SELECT reminded_at FROM shares WHERE file_id = ? AND user_id = ?').get(doc.id, lee).reminded_at;
  db.prepare('UPDATE shares SET reminded_at = NULL WHERE file_id = ? AND user_id = ?').run(doc.id, lee);
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Details' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const dueWords = await due.textContent({ timeout: 15000 });
  if (!/^ · reminder (?!within)\S/.test(dueWords)) throw new Error(dueWords);
  await page.screenshot({ path: `${SP}/shots/auto-due.png` });
  await seenNow.getByLabel('Days before the automatic reminder').selectOption('14');
  await until(async () => (await due.textContent()) !== dueWords);
  await seenNow.getByLabel('Days before the automatic reminder').selectOption('7');
  await until(async () => (await due.textContent()) === dueWords);
  db.prepare('UPDATE shares SET reminded_at = ? WHERE file_id = ? AND user_id = ?').run(was, doc.id, lee);
  db.close();
  // A note to go with it: typed under the switch, kept as the box is left, and still there when Details is opened again.
  const noteBox = seenNow.getByLabel('Note for the automatic reminder (optional)');
  await noteBox.fill('Prices change Monday');
  await noteBox.press('Enter');
  await page.getByText('The reminder will say that', { exact: true }).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/auto-note.png` });
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Details' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await until(async () => (await noteBox.inputValue().catch(() => '')) === 'Prices change Monday', 15000);
  // Switched off elsewhere, the note waits on the file; ticked again here, the box shows it (it will be sent).
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Details' }).waitFor({ state: 'detached' });
  await api(page, 'PUT', `/files/${doc.id}/auto-remind`, { on: false });
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const again = page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Remind people who haven’t opened it automatically');
  await again.waitFor({ timeout: 15000 });
  await page.waitForTimeout(600); // (what the server says has arrived)
  if (await again.isChecked()) throw new Error('still ticked after switching off');
  await again.check();
  await until(async () => (await noteBox.inputValue().catch(() => '')) === 'Prices change Monday', 15000);
  await page.keyboard.press('Escape');
});
await step('Details lists apart who has it only through a group and hasn’t opened it', async () => {
  const oli = (await api(page, 'POST', '/users', { local: 'oli', domain: 'acme.com', name: 'Oli Other', password: 'password123' })).body.id;
  const pat = (await api(page, 'POST', '/users', { local: 'pat', domain: 'acme.com', name: 'Pat Plus', password: 'password123' })).body.id;
  const g = (await api(page, 'POST', '/groups', { name: 'Readers' })).body;
  await api(page, 'PUT', `/groups/${g.id}/members`, { user_ids: [oli, pat] });
  await api(page, 'PUT', `/files/${doc.id}/groups`, { groups: [{ group_id: g.id, role: 'viewer' }] });
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const via = page.getByRole('region', { name: 'Who has seen it' }).getByRole('group', { name: 'Not opened yet, through a group' });
  await via.getByText('Not opened yet, through a group · 2').waitFor({ timeout: 15000 });
  await via.locator('li', { hasText: 'Oli Other' }).getByText('Readers').waitFor();
  await page.screenshot({ path: `${SP}/shots/not-opened-groups.png` });
  // “Remind them…” on that list reminds the people in the group (not the people named), with a note.
  await via.getByRole('button', { name: 'Remind them…' }).click();
  await via.getByLabel('Add a note (optional)').fill('for the readers');
  await via.getByRole('button', { name: 'Remind 2 people', exact: true }).click(); // the button says how many
  await page.getByText('Reminded 2 people', { exact: true }).waitFor({ timeout: 15000 });
  await via.locator('li', { hasText: 'Oli Other' }).getByText('Readers · reminded today').waitFor({ timeout: 15000 });
  if (await via.getByRole('button', { name: 'Remind them…' }).count()) throw new Error('still offered');
  // The Share dialog says it on the group's row.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: /^Share/ }).first().click();
  const grow = page.getByRole('dialog', { name: /Share “Price list”/ }).locator('li.share-group', { hasText: 'Readers' });
  await grow.locator('.share-opened', { hasText: 'not opened yet' }).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/share-group-opened.png` });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  // Pat, asked too, says “Not now” on Home: off the card without opening it, and still not opened for Olivia.
  const pp = await mk('pat'); await signIn(pp, 'pat@acme.com');
  await pp.goto(`${B}/home`);
  const pcard = pp.getByRole('region', { name: 'Asked of you' });
  // (a picture of Pat's page when this fails: the step's own picture is of Olivia's, which says nothing about it)
  try { await pcard.getByRole('button', { name: 'Not now: Price list' }).click({ timeout: 20000 }); }
  catch (e) { await pp.screenshot({ path: `${SP}/shots/fail-pat-not-now.png` }); throw e; }
  await pcard.waitFor({ state: 'detached', timeout: 15000 });
  await pp.goto(`${B}/drive/shared`);
  await pp.locator('tr', { hasText: 'Price list' }).waitFor({ timeout: 15000 });
  if (await pp.locator('.asked-pill').count()) throw new Error('still marked Asked');
  await pp.context().close();
  // Once Oli opens it, the group list is gone.
  const op = await mk('oli'); await signIn(op, 'oli@acme.com');
  // Oli's Home lists it under “Asked of you”, with who asked and the note.
  await op.goto(`${B}/home`);
  const acard = op.getByRole('region', { name: 'Asked of you' });
  await acard.getByText('· Olivia Owner asks you to look at it: “for the readers”').waitFor({ timeout: 15000 });
  await op.screenshot({ path: `${SP}/shots/asked-of-you.png` });
  // Oli's Shared with me marks it “Asked”, with the note.
  await op.goto(`${B}/drive/shared`);
  const asked = op.locator('tr', { hasText: 'Price list' }).locator('.asked-pill');
  await asked.waitFor({ timeout: 15000 });
  if (await asked.getAttribute('title') !== 'Olivia Owner asks you to look at this: “for the readers”') throw new Error(await asked.getAttribute('title'));
  await op.goto(`${B}/docs/${doc.id}`);
  await op.locator('.ProseMirror').waitFor();
  await op.goto(`${B}/home`); // opened: off the card
  await op.getByRole('heading', { name: /Good (morning|afternoon|evening)/ }).waitFor({ timeout: 15000 });
  await op.waitForTimeout(800);
  if (await op.getByRole('region', { name: 'Asked of you' }).count()) throw new Error('still asked after opening it');
  await op.context().close();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await page.getByRole('region', { name: 'Who has seen it' }).getByText('Oli Other').waitFor({ timeout: 15000 });
  await via.getByText('Not opened yet, through a group · 1').waitFor({ timeout: 15000 }); // Pat is left
  if (await via.getByText('Oli Other').count()) throw new Error('still listed as not opened');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: /^Share/ }).first().click();
  await grow.locator('.share-opened', { hasText: '1 of 2 opened' }).waitFor({ timeout: 15000 });
  await api(page, 'PUT', `/files/${doc.id}/groups`, { groups: [] }); // (off it again, for the steps below)
  await page.keyboard.press('Escape');
  // Shared with the whole company, Details counts how many of its people have opened it.
  await api(page, 'PUT', `/files/${doc.id}/company`, { role: 'viewer' });
  const all = (await api(page, 'GET', '/users/directory')).body.length - 1; // (not Olivia)
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const line = page.getByRole('region', { name: 'Who has seen it' }).locator('.everyone-opened');
  await line.waitFor({ timeout: 15000 });
  if ((await line.textContent()) !== `Shared with the whole company: 4 of ${all} people have opened it.`) throw new Error(await line.textContent()); // Kim, Max, Nia, Oli
  await page.screenshot({ path: `${SP}/shots/everyone-opened.png` });
  // The Share dialog says it on the company's row.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: /^Share/ }).first().click();
  await page.getByRole('dialog', { name: /Share “Price list”/ }).locator('li', { hasText: 'Everyone at Acme Trading' }).locator('.share-opened', { hasText: `4 of ${all} opened` }).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/share-company-opened.png` });
  await api(page, 'PUT', `/files/${doc.id}/company`, { role: null });
  await page.keyboard.press('Escape');
});
await step('The automatic reminder goes out by itself, and Olivia hears it did and to whom', async () => {
  const people = (await api(page, 'GET', '/users/directory')).body;
  const plan = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Rollout plan' })).body;
  await api(page, 'PUT', `/files/${plan.id}/shares`, { shares: ['Lee Later', 'Nia Next'].map((n) => ({ user_id: people.find((u) => u.name === n).id, role: 'viewer' })) });
  const on = await api(page, 'PUT', `/files/${plan.id}/auto-remind`, { on: true, days: 2, note: 'Before Friday, please' });
  if (on.status !== 200) throw new Error(JSON.stringify(on));
  // A second file due at the same time, for Lee alone: each of them hears once about both.
  const notes2 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Rollout notes' })).body;
  await api(page, 'PUT', `/files/${notes2.id}/shares`, { shares: [{ user_id: people.find((u) => u.name === 'Lee Later').id, role: 'viewer' }] });
  await api(page, 'PUT', `/files/${notes2.id}/auto-remind`, { on: true, days: 2 });
  // Two days pass (the sharing is dated back): the server's own timer sends it.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
  db.prepare('UPDATE shares SET shared_at = shared_at - ? WHERE file_id IN (?, ?)').run(2 * 864e5 + 60000, plan.id, notes2.id);
  db.close();
  const mine = async () => (await api(page, 'GET', '/notifications')).body.items.filter((n) => n.title === 'Reminders went out about 2 files');
  await until(async () => (await mine()).length, 15000);
  await page.waitForTimeout(4500); // the timer runs again: nothing more
  const got = await mine();
  if (got.length !== 1 || got[0].body !== 'To the people who hadn’t opened them, in your name.' || (got[0].items || []).map((i) => i.label).sort().join('|') !== 'Rollout notes|Rollout plan') throw new Error(JSON.stringify(got));
  const lp = await mk('lee-reminded'); await signIn(lp, 'lee@acme.com');
  const lees = (await api(lp, 'GET', '/notifications')).body.items.filter((n) => n.title === 'Olivia Owner asks you to look at 2 files');
  // (each file's own note beside it: the plan has one, the notes don't)
  if (lees.length !== 1 || lees[0].body !== 'You haven’t opened them yet.' || (lees[0].items || []).map((i) => i.label).sort().join('|') !== 'Rollout notes|Rollout plan: “Before Friday, please”') throw new Error(JSON.stringify(lees));
  await lp.goto(`${B}/drive`);
  await lp.getByRole('button', { name: /Notifications/ }).first().click();
  await lp.getByText('Olivia Owner asks you to look at 2 files').first().waitFor({ timeout: 15000 });
  await lp.getByText('Show all 2').first().click(); // (the newest: this one)
  await lp.getByText('Rollout plan: “Before Friday, please”').first().waitFor({ timeout: 15000 });
  await lp.screenshot({ path: `${SP}/shots/auto-notes-grouped.png` });
  const np2 = await mk('nia-reminded'); await signIn(np2, 'nia@acme.com');
  const nias = (await api(np2, 'GET', '/notifications')).body.items.filter((n) => n.title === 'Olivia Owner asks you to look at “Rollout plan”');
  if (nias.length !== 1 || nias[0].body !== '“Before Friday, please”') throw new Error(JSON.stringify(nias));
  await np2.context().close();
  await lp.context().close();
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: /Notifications/ }).first().click();
  await page.getByText('Reminders went out about 2 files').first().waitFor({ timeout: 15000 });
  await page.getByText('To the people who hadn’t opened them, in your name.').first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/auto-reminder-sent.png` });
  await page.keyboard.press('Escape');
  // Details says each was reminded, and that the file did it by itself; days later it still says so, with the day.
  await page.getByRole('button', { name: 'Actions for Rollout plan' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const still = page.getByRole('region', { name: 'Who has seen it' }).getByRole('group', { name: 'Not opened yet', exact: true });
  await still.locator('li', { hasText: 'Lee Later' }).getByText('reminded today, by itself').waitFor({ timeout: 15000 });
  await still.locator('li', { hasText: 'Nia Next' }).getByText('reminded today, by itself').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/reminded-by-itself.png` });
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Details' }).waitFor({ state: 'detached' });
  const db2 = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
  db2.prepare('UPDATE shares SET reminded_at = reminded_at - ? WHERE file_id = ?').run(3 * 864e5, plan.id);
  db2.close();
  await page.getByRole('button', { name: 'Actions for Rollout plan' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const lee2 = still.locator('li', { hasText: 'Lee Later' });
  await until(async () => /reminded (?!today).+, by itself/.test((await lee2.textContent().catch(() => '')) || ''), 15000);
  await page.screenshot({ path: `${SP}/shots/reminded-days-ago.png` });
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Details' }).waitFor({ state: 'detached' });
  // The Share dialog says the same beside each of them.
  await page.getByRole('button', { name: 'Actions for Rollout plan' }).click();
  await page.getByRole('menuitem', { name: /^Share/ }).first().click();
  const sd = page.getByRole('dialog', { name: /Share “Rollout plan”/ });
  for (const n of ['Lee Later', 'Nia Next']) await until(async () => /^ · reminded (?!today).+, by itself$/.test((await sd.locator('li', { hasText: n }).locator('.share-reminded').textContent().catch(() => '')) || ''), 15000);
  // (a narrow row cuts the words short: hovering gives them in full)
  // On its own line under the name: all of it shows, not cut short.
  const fits = await sd.locator('li', { hasText: 'Lee Later' }).locator('.share-opened').evaluate((el) => {
    const end = el.querySelector('.share-reminded').getBoundingClientRect().right, box = el.getBoundingClientRect();
    return { shown: end <= box.right + 1 && el.scrollWidth <= el.clientWidth + 1, under: box.top > el.parentElement.getBoundingClientRect().top + 4 };
  });
  if (!fits.shown || !fits.under) throw new Error(`the reminded words: ${JSON.stringify(fits)}`);
  const full = await sd.locator('li', { hasText: 'Lee Later' }).locator('.share-opened').getAttribute('title');
  if (!/^Not opened yet · reminded (?!today).+, by itself$/.test(full || '')) throw new Error(`title: ${full}`);
  await page.screenshot({ path: `${SP}/shots/share-reminded.png` });
  // On a phone the dialog still shows it under the name, inside the screen.
  const wide = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(300);
  const phone = await sd.locator('li', { hasText: 'Lee Later' }).locator('.share-opened').evaluate((el) => {
    const r = el.querySelector('.share-reminded').getBoundingClientRect(), box = el.getBoundingClientRect();
    return { inView: box.left >= 0 && r.right <= window.innerWidth + 1, whole: el.scrollWidth <= el.clientWidth + 1, noSideScroll: document.documentElement.scrollWidth <= window.innerWidth + 1 };
  });
  // (the list of days keeps its width there: it was squeezed until “2 days” was cut)
  const daysWide = await sd.getByLabel('Days before the automatic reminder').evaluate((el) => el.getBoundingClientRect().width);
  await page.screenshot({ path: `${SP}/shots/share-reminded-phone.png` });
  if (daysWide < 90) { await page.setViewportSize(wide); throw new Error(`the days list is ${daysWide}px wide on a phone`); }
  await page.setViewportSize(wide);
  if (!phone.inView || !phone.whole || !phone.noSideScroll) throw new Error(`Share on a phone: ${JSON.stringify(phone)}`);
  await page.keyboard.press('Escape');
});
await step('Settings → Remind people automatically about files I share: the next file shared has it on from the start', async () => {
  // A file shared before the setting, for “also what I already share” below.
  const older = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Older plan' })).body;
  const leeId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Lee Later').id;
  await api(page, 'PUT', `/files/${older.id}/shares`, { shares: [{ user_id: leeId, role: 'viewer' }] });
  await page.goto(`${B}/settings`);
  await page.getByLabel('Remind people automatically about files I share, after').check();
  await page.getByText('Files you share from now on remind people who haven’t opened them after 3 days', { exact: true }).waitFor({ timeout: 15000 });
  // What she shares already doesn't change by itself: one click switches it on there too.
  const waitingN = (await api(page, 'GET', '/users/me/share-reminders/already-shared')).body.files;
  if (!(waitingN >= 1)) throw new Error(`already shared: ${waitingN}`);
  if ((await api(page, 'GET', `/files/${older.id}/viewers`)).body.auto_remind) throw new Error('the older file changed by itself');
  const also = page.getByRole('button', { name: waitingN === 1 ? 'Also switch it on for the file I already share' : `Also switch it on for the ${waitingN} files I already share` });
  await also.waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/share-reminders-already.png` });
  await also.click();
  // It asks first, saying who would hear right away: nobody here (shared just now); cancelled, nothing changes.
  const sure = page.getByRole('dialog', { name: waitingN === 1 ? 'Switch it on for the file you already share?' : `Switch it on for the ${waitingN} files you already share?` });
  await sure.getByText('Nobody is reminded right away: each person is reminded once they have had a file for 3 days without opening it.').waitFor({ timeout: 15000 });
  await sure.getByRole('button', { name: 'Cancel' }).click();
  await sure.waitFor({ state: 'detached' });
  if ((await api(page, 'GET', `/files/${older.id}/viewers`)).body.auto_remind) throw new Error('cancelled, yet switched on');
  // Lee has had the older file four days: the question now says one person hears within the hour.
  {
    const { DatabaseSync } = await import('node:sqlite');
    const dbs = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
    dbs.prepare('UPDATE shares SET shared_at = shared_at - ? WHERE file_id = ?').run(4 * 864e5, older.id);
    await also.click();
    await sure.getByText('Lee Later has had one for more than 3 days without opening it, and will be reminded within the hour, in your name, about “Older plan”. Everyone else is reminded once they have had theirs that long.').waitFor({ timeout: 15000 });
    await page.screenshot({ path: `${SP}/shots/share-reminders-ask.png` });
    dbs.prepare('UPDATE shares SET shared_at = shared_at + ? WHERE file_id = ?').run(4 * 864e5, older.id); // (not sent in this test: dated forward again)
    dbs.close();
  }
  await sure.getByRole('button', { name: 'Switch it on' }).click();
  await page.getByText(waitingN === 1 ? 'The file you already share reminds people too' : `The ${waitingN} files you already share remind people too`, { exact: true }).waitFor({ timeout: 15000 });
  await also.waitFor({ state: 'detached', timeout: 15000 });
  // Undo on the message: the older file stops reminding again and the link is back; then done for good.
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText(waitingN === 1 ? 'That file doesn’t remind by itself again' : `Those ${waitingN} files don’t remind by themselves again`, { exact: true }).waitFor({ timeout: 15000 });
  if ((await api(page, 'GET', `/files/${older.id}/viewers`)).body.auto_remind) throw new Error('undone, yet still reminding');
  await also.waitFor({ timeout: 15000 });
  await also.click();
  await sure.getByRole('button', { name: 'Switch it on' }).click();
  await also.waitFor({ state: 'detached', timeout: 15000 });
  const olderNow = (await api(page, 'GET', `/files/${older.id}/viewers`)).body;
  if (!olderNow.auto_remind || olderNow.auto_remind_days !== 3) throw new Error(JSON.stringify([olderNow.auto_remind, olderNow.auto_remind_days]));
  await page.getByLabel('Days before files I share remind people').selectOption('7');
  await page.getByText('Files you share from now on remind people who haven’t opened them after 7 days', { exact: true }).waitFor({ timeout: 15000 });
  // With a note of her own for them.
  const mineNote = page.getByLabel('Note for reminders about files I share (optional)');
  await mineNote.fill('A quick look, please');
  await mineNote.press('Enter');
  await page.getByText('Those reminders will say that', { exact: true }).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/share-reminders-setting.png` });
  // The Share dialog of a file not shared yet shows it ticked already; shared from there it is on, unless unticked first.
  const fresh = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Fresh plan' })).body;
  const unwanted = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Quiet plan' })).body;
  // Details says the same before it's shared.
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Fresh plan' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const early = page.getByRole('region', { name: 'Who has seen it' });
  await until(async () => early.getByLabel('Remind people who haven’t opened it automatically').isChecked().catch(() => false), 15000);
  if (await early.getByLabel('Days before the automatic reminder').inputValue() !== '7') throw new Error('Details: not the seven days from Settings');
  await page.keyboard.press('Escape');
  for (const [name, id, keep] of [['Fresh plan', fresh.id, true], ['Quiet plan', unwanted.id, false]]) {
    await page.goto(`${B}/drive`);
    await page.getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('menuitem', { name: 'Share' }).click();
    const d = page.getByRole('dialog', { name: new RegExp(`Share “${name}”`) });
    const box = d.getByLabel('Remind people who haven’t opened it automatically');
    await until(async () => box.isChecked().catch(() => false), 15000);
    if (await d.getByLabel('Days before the automatic reminder').inputValue() !== '7') throw new Error('not the seven days from Settings');
    if (keep) await page.screenshot({ path: `${SP}/shots/share-default-ticked.png` });
    else { await box.uncheck(); await page.getByText('Nobody will be reminded automatically', { exact: true }).waitFor({ timeout: 15000 }); }
    await d.getByLabel('Email address').fill('lee@acme.com');
    await d.getByRole('button', { name: 'Add' }).click();
    await d.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Sharing updated').waitFor({ timeout: 15000 });
    const v = (await api(page, 'GET', `/files/${id}/viewers`)).body;
    if (v.auto_remind !== keep || (keep && v.auto_remind_days !== 7)) throw new Error(`${name}: ${JSON.stringify([v.auto_remind, v.auto_remind_days])}`);
    if (keep && v.auto_remind_note !== 'A quick look, please') throw new Error(`${name}: the note from Settings did not come along (${v.auto_remind_note})`);
    // Opened again, the dialog says beside Lee when the reminder goes out (or nothing of it, unticked).
    await page.getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('menuitem', { name: 'Share' }).click();
    const lrow = d.locator('li', { hasText: 'Lee Later' });
    await lrow.locator('.share-opened', { hasText: 'not opened yet' }).waitFor({ timeout: 15000 });
    const at = await lrow.locator('.share-remind-at').count() ? await lrow.locator('.share-remind-at').textContent() : '';
    if (keep ? !/^ · reminder (?!within)\S/.test(at) : at) throw new Error(`${name}: “${at}”`);
    if (keep) await page.screenshot({ path: `${SP}/shots/share-remind-at.png` });
    await page.keyboard.press('Escape');
  }
  const lee = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Lee Later').id;
  const notes = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Launch notes' })).body;
  await api(page, 'PUT', `/files/${notes.id}/shares`, { shares: [{ user_id: lee, role: 'viewer' }] });
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Launch notes' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const seen = page.getByRole('region', { name: 'Who has seen it' });
  await until(async () => seen.getByLabel('Remind people who haven’t opened it automatically').isChecked().catch(() => false), 15000);
  if (await seen.getByLabel('Days before the automatic reminder').inputValue() !== '7') throw new Error('not the seven days from Settings');
  // Nobody has opened it yet, but as it reminds by itself the people waiting are listed, with when theirs goes out.
  await seen.getByText('Nobody has opened it yet.').waitFor({ timeout: 15000 });
  const waitingFor = seen.getByRole('group', { name: 'Not opened yet', exact: true });
  const when = await waitingFor.locator('li', { hasText: 'Lee Later' }).locator('.auto-due').textContent({ timeout: 15000 });
  if (!/^ · reminder (?!within)\S/.test(when)) throw new Error(when);
  await page.screenshot({ path: `${SP}/shots/auto-due-nobody.png` });
  // Unticked for this file, it stays off when someone else is added to it (and the list goes again).
  await seen.getByLabel('Remind people who haven’t opened it automatically').uncheck();
  await until(async () => (await waitingFor.count()) === 0);
  await page.getByText('Nobody will be reminded automatically', { exact: true }).waitFor({ timeout: 15000 });
  const nia = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Nia Next').id;
  await api(page, 'PUT', `/files/${notes.id}/shares`, { shares: [{ user_id: lee, role: 'viewer' }, { user_id: nia, role: 'viewer' }] });
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Details' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Actions for Launch notes' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await seen.getByLabel('Remind people who haven’t opened it automatically').waitFor({ timeout: 15000 });
  await page.waitForTimeout(600); // (what the server says has arrived)
  if (await seen.getByLabel('Remind people who haven’t opened it automatically').isChecked()) throw new Error('back on though it was switched off for this file');
  await page.keyboard.press('Escape');
  // Kept after a reload, and off again: the next file doesn't get it.
  await page.goto(`${B}/settings`);
  await until(async () => page.getByLabel('Remind people automatically about files I share, after').isChecked().catch(() => false), 15000);
  if (await page.getByLabel('Days before files I share remind people').inputValue() !== '7') throw new Error('the setting is not kept');
  if (await page.getByLabel('Note for reminders about files I share (optional)').inputValue() !== 'A quick look, please') throw new Error('the note is not kept');
  await page.getByLabel('Remind people automatically about files I share, after').uncheck();
  await page.getByText('Files you share won’t remind people by themselves', { exact: true }).waitFor({ timeout: 15000 });
  const other = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Other notes' })).body;
  await api(page, 'PUT', `/files/${other.id}/shares`, { shares: [{ user_id: lee, role: 'viewer' }] });
  if ((await api(page, 'GET', `/files/${other.id}/viewers`)).body.auto_remind !== false) throw new Error('on though the setting is off');
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Price list' }).waitFor({ timeout: 15000 });
});
await step('Given to Kim, a file no longer reminds in Olivia’s name, and Kim’s own reminder starts without Olivia’s note', async () => {
  const people = (await api(page, 'GET', '/users/directory')).body;
  const hand = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Handover plan' })).body;
  await api(page, 'PUT', `/files/${hand.id}/shares`, { shares: [{ user_id: people.find((u) => u.name === 'Kim Park').id, role: 'editor' }, { user_id: people.find((u) => u.name === 'Lee Later').id, role: 'viewer' }] });
  await api(page, 'PUT', `/files/${hand.id}/auto-remind`, { on: true, days: 5, note: 'Olivia’s words' });
  const moved = await api(page, 'POST', `/files/${hand.id}/transfer`, { user_id: people.find((u) => u.name === 'Kim Park').id });
  if (moved.status !== 200) throw new Error(JSON.stringify(moved));
  await kim.goto(`${B}/drive`);
  await kim.getByRole('button', { name: 'Actions for Handover plan' }).click();
  await kim.getByRole('menuitem', { name: 'Details' }).click();
  const hers = kim.getByRole('region', { name: 'Who has seen it' });
  const box = hers.getByLabel('Remind people who haven’t opened it automatically');
  await box.waitFor({ timeout: 15000 });
  await kim.waitForTimeout(600); // (what the server says has arrived)
  if (await box.isChecked()) throw new Error('still reminding after the handover');
  await box.check();
  await kim.getByText(/People who haven’t opened it .* will be reminded once/).waitFor({ timeout: 15000 });
  const words = await hers.getByLabel('Note for the automatic reminder (optional)').inputValue();
  if (words) throw new Error(`Olivia’s note came along: ${words}`);
  // Opened again: still no note of Olivia's (what the server kept).
  await kim.keyboard.press('Escape');
  await kim.getByRole('dialog', { name: 'Details' }).waitFor({ state: 'detached' });
  await kim.getByRole('button', { name: 'Actions for Handover plan' }).click();
  await kim.getByRole('menuitem', { name: 'Details' }).click();
  await until(async () => box.isChecked().catch(() => false), 15000);
  if (await hers.getByLabel('Note for the automatic reminder (optional)').inputValue()) throw new Error('Olivia’s note is back after reopening');
  await kim.keyboard.press('Escape');
  await api(kim, 'PUT', `/files/${hand.id}/auto-remind`, { on: false });
}, kim);
await step('Kim, a viewer, does not see the list', async () => {
  await kim.goto(`${B}/drive/shared`);
  await kim.getByRole('button', { name: 'Actions for Price list' }).click();
  await kim.getByRole('menuitem', { name: 'Details' }).click();
  await kim.getByRole('dialog', { name: 'Details' }).getByText('Type').waitFor();
  if (await kim.getByRole('region', { name: 'Who has seen it' }).count()) throw new Error('viewers should not see it');
});
await step('Kim hides her openings in Settings; the company can turn it off', async () => {
  await kim.goto(`${B}/settings`);
  await kim.getByLabel("Show the owners and editors of files when I've opened them").uncheck();
  await kim.getByText(/Your openings are hidden/).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await page.getByRole('region', { name: 'Who has seen it' }).getByText('Nobody has opened it yet.').waitFor();
  await page.keyboard.press('Escape');
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: /Company settings/ }).or(page.getByRole('button', { name: /Company settings/ })).first().click();
  await page.getByLabel(/Show owners and editors who has opened their files/).uncheck();
  await page.getByText('Nobody sees who has opened files').waitFor();
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Price list' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await page.getByRole('dialog', { name: 'Details' }).getByText('Type').waitFor();
  await page.waitForTimeout(500);
  if (await page.getByRole('region', { name: 'Who has seen it' }).count()) throw new Error('turned off');
});
if (errors.length) { failed++; console.log('FAIL page errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `${failed} failed` : 'all passed');
await browser.close();
