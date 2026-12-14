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
let ids = {};
await step('pick several people and set their department', async () => {
  for (const [local, name] of [['ann', 'Ann Lee'], ['bo', 'Bo Chen'], ['cy', 'Cy Diaz']]) ids[local] = (await api(page, 'POST', '/users', { local, domain: 'acme.com', name, password: 'password123' })).body.id;
  await api(page, 'POST', '/groups', { name: 'Field team' });
  await page.goto(`${B}/admin`);
  await page.getByLabel('Select Ann Lee').check();
  await page.getByLabel('Select Bo Chen').check();
  const bar = page.getByRole('toolbar', { name: 'Selected people' });
  await bar.getByText('2 selected').waitFor();
  await bar.getByRole('button', { name: 'Set department…' }).click();
  await page.getByRole('dialog').getByLabel('Department', { exact: true }).fill('Field sales');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('2 people updated').waitFor();
  const card = (await api(page, 'GET', `/users/${ids.bo}/card`)).body;
  if (card.department !== 'Field sales') throw new Error(JSON.stringify(card));
});
await step('add them to a group, then suspend and restore them together', async () => {
  await page.getByLabel('Select Ann Lee').check();
  await page.getByLabel('Select Cy Diaz').check();
  const bar = page.getByRole('toolbar', { name: 'Selected people' });
  await bar.getByRole('button', { name: 'Add to group…' }).click();
  await page.getByRole('dialog', { name: /Add 2 people to a group/ }).getByRole('button', { name: 'Add' }).click();
  await page.getByText('Added to Field team').waitFor();
  const g = (await api(page, 'GET', '/groups')).body.find((x) => x.name === 'Field team');
  if (g.members.map((m) => m.id).sort().join() !== [ids.ann, ids.cy].sort().join()) throw new Error(JSON.stringify(g.members));
  await page.getByLabel('Select Bo Chen').check();
  await page.getByLabel('Select Cy Diaz').check();
  await bar.getByRole('button', { name: 'Suspend' }).click();
  await page.getByRole('dialog', { name: 'Suspend 2 people?' }).getByRole('button', { name: 'Suspend' }).click();
  await page.getByText('Bo Chen (disabled)').waitFor();
  await page.getByText('Cy Diaz (disabled)').waitFor();
  await page.getByLabel('Select Bo Chen').check();
  await page.getByLabel('Select Cy Diaz').check();
  await bar.getByRole('button', { name: 'Restore' }).click();
  await until(async () => !(await page.getByText('(disabled)').count()));
});
await step('select everyone shown, then clear the selection', async () => {
  await page.getByLabel('Select everyone shown').check();
  const bar = page.getByRole('toolbar', { name: 'Selected people' });
  await bar.getByText('4 selected').waitFor();
  await bar.getByRole('button', { name: 'Clear' }).click();
  if (await bar.count()) throw new Error('still selected');
});
await step('someone suspended: Give their files to… hands their Drive to a colleague, their manager offered first', async () => {
  const bo = await mk('bo');
  await signIn(bo, 'bo@acme.com');
  const doc = (await api(bo, 'POST', '/files/new', { kind: 'doc', name: 'Bo’s plan', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Q3' }] }] } })).body;
  if (!doc?.id) throw new Error(`Bo's doc: ${JSON.stringify(doc)}`);
  const at = Date.now() + 2 * 864e5;
  const ev = (await api(bo, 'POST', '/events', { title: 'Field team sync', start: at, end: at + 36e5, guests: ['cy@acme.com'] })).body;
  if (!ev?.id) throw new Error(`Bo's meeting: ${JSON.stringify(ev)}`);
  await bo.context().close();
  await api(page, 'PATCH', `/users/${ids.bo}`, { manager_id: ids.ann });
  await page.reload();
  // (not offered while they can still sign in)
  await page.getByRole('button', { name: 'Actions for Bo Chen' }).click();
  if (await page.getByRole('menuitem', { name: 'Give their files to…' }).count()) throw new Error('offered for someone not suspended');
  await page.keyboard.press('Escape');
  await api(page, 'PATCH', `/users/${ids.bo}`, { disabled: true });
  await page.reload();
  await page.getByRole('button', { name: 'Actions for Bo Chen' }).click();
  await page.getByRole('menuitem', { name: 'Give their files to…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Hand over Bo Chen’s work?' });
  const to = dlg.getByLabel('Give them to');
  if (await to.inputValue() !== ids.ann) throw new Error(`chosen first: ${await to.inputValue()}`);
  if (await dlg.getByLabel('Upcoming meetings they organise').inputValue() !== ids.ann) throw new Error('the meetings don’t go to Ann first');
  const mailTo = dlg.getByLabel('Email still arriving for bo@acme.com');
  if (await mailTo.inputValue() !== ids.ann) throw new Error('the email doesn’t go to Ann first');
  await mailTo.selectOption({ label: 'Also send a copy to Cy Diaz' });
  await dlg.getByRole('option', { name: 'Ann Lee (their manager)', exact: true }).waitFor({ state: 'attached' });
  await page.screenshot({ path: `${SP}/shots/give-files.png` });
  await dlg.getByRole('button', { name: 'Give them' }).click();
  await page.getByText('1 item given to Ann Lee; 1 meeting now organised by Ann Lee; their email also goes to cy@acme.com').waitFor();
  const ann = await mk('ann');
  await signIn(ann, 'ann@acme.com');
  const top = (await api(ann, 'GET', '/files')).body;
  const folder = (Array.isArray(top) ? top : top.files || []).find((f) => f.name === 'Files from Bo Chen');
  if (!folder) throw new Error(`Ann's Drive: ${JSON.stringify(top).slice(0, 300)}`);
  const inside = (await api(ann, 'GET', `/files?parent=${folder.id}`)).body;
  if (!(Array.isArray(inside) ? inside : inside.files || []).some((f) => f.name === 'Bo’s plan')) throw new Error(`in the folder: ${JSON.stringify(inside).slice(0, 300)}`);
  // Bo's email from now on: a copy to Cy (kept with his account; the mail server's rules for him say so).
  const listed = (await api(page, 'GET', '/users')).body.find((u) => u.id === ids.bo);
  if (listed.left_mail_to !== ids.cy) throw new Error(`Bo's mail goes to: ${listed.left_mail_to}`);
  // Bo's meeting is Ann's to change now, with Cy still invited.
  const evs = (await api(ann, 'GET', `/events?from=${at - 36e5}&to=${at + 2 * 36e5}`)).body;
  const sync = (Array.isArray(evs) ? evs : evs.events || []).find((e) => e.title === 'Field team sync');
  if (!sync || sync.owner_id !== ids.ann) throw new Error(`the meeting: ${JSON.stringify(sync || evs).slice(0, 400)}`);
  await ann.context().close();
  // Admin → Users says where Bo's email goes, and it can be stopped there.
  await page.getByText('Bo Chen (disabled) · email → Cy Diaz').waitFor();
  await page.getByRole('button', { name: 'Actions for Bo Chen' }).click();
  await page.getByRole('menuitem', { name: 'Stop sending their email to Cy Diaz' }).click();
  await page.getByText('Their email now stays in their mailbox only').waitFor();
  await page.getByText('Bo Chen (disabled) · email →').waitFor({ state: 'detached' });
  if ((await api(page, 'GET', '/users')).body.find((u) => u.id === ids.bo).left_mail_to) throw new Error('still sent on');
});
if (errors.length) { failed++; console.log('FAIL page errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `${failed} failed` : 'all passed');
await browser.close();
