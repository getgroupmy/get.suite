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
const page = await mk("olivia");
const step = async (name, fn, p = page) => {
  try { await fn(); console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0], (String(e.stack).match(/e2e[\w-]*\.mjs:\d+/g) || []).slice(0, 2).join(' ')); await p.screenshot({ path: `${SP}/shots/fail-${name}.png` }); }
};
const api = (p, method, url, body) => p.evaluate(async ([m, u, b]) => {
  const r = await fetch('/api' + u, { method: m, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, url, body]);
const cell = (k) => page.locator(`.grid td[data-k="${k}"]`);
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; for (;;) { if (await fn()) return; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 150)); } };
const saved = () => page.getByText('All changes saved').waitFor({ timeout: 10000 });
let sheet;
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
  sheet = (await api(page, 'POST', '/files/new', { kind: 'sheet', name: 'Launch plan', content: { sheets: [{ name: 'Plan', colWidths: {}, cells: {
    A1: 'Task', B1: 'Owner', C1: 'Start', D1: 'Due', E1: 'Notes',
    A2: 'Build', B2: 'Ben', C2: '2027-03-03', D2: '2027-03-31', E2: 'The new shop',
    A3: 'Plan', B3: 'Ana', C3: '2027-03-01', D3: '=C3+4',
    A4: 'Test', B4: 'Ana', C4: '2027-03-04', D4: '2027-03-10',
    A5: 'Launch', B5: 'Ben' } }] } })).body;
  await page.goto(`${B}/sheets/${sheet.id}`);
  await cell('B2').waitFor();
});
const content = async () => (await api(page, 'GET', `/files/${sheet.id}/content`)).body.content;
const tl = page.getByRole('region', { name: 'Timeline' });
const card = (name) => tl.getByRole('button', { name: new RegExp(`^${name},`) });
await step('a timeline of the table around the cursor, its columns guessed', async () => {
  await cell('B3').click();
  await page.getByRole('button', { name: 'Timeline view' }).click();
  await tl.waitFor();
  await page.locator('.sheet-tab.on', { hasText: 'Timeline 1' }).waitFor();
  await until(async () => JSON.stringify((await content()).sheets[1]?.timeline) === JSON.stringify({ source: 'Plan', c1: 0, c2: 4, r1: 0, title: 0, start: 2, end: 3, group: 1, scale: 'week' }));
  // (no grid, no formula bar, no format bar on a timeline)
  if (await page.locator('.grid').isVisible()) throw new Error('grid shown');
  if (await page.getByLabel('Cell contents').isVisible()) throw new Error('formula bar shown');
  await tl.getByText('4 cards'.replace('4', '3') + ' in 2 groups by Owner').waitFor();
});
await step('cards in a band per owner, as long as their dates, the undated listed', async () => {
  await tl.getByRole('group', { name: 'Ana' }).getByRole('button', { name: 'Plan, Mon 1 Mar 2027 to Fri 5 Mar 2027' }).waitFor(); // (its due date a formula)
  await tl.getByRole('group', { name: 'Ana' }).getByRole('button', { name: /^Test, Thu 4 Mar 2027 to Wed 10 Mar 2027/ }).waitFor();
  await tl.getByRole('group', { name: 'Ben' }).getByRole('button', { name: /^Build, Wed 3 Mar 2027 to Wed 31 Mar 2027/ }).waitFor();
  const w = async (n) => (await card(n).boundingBox()).width;
  if (!(await w('Build') > 3 * await w('Plan'))) throw new Error(`widths ${await w('Build')} ${await w('Plan')}`);
  // Plan and Test overlap: one above the other
  const yPlan = (await card('Plan').boundingBox()).y, yTest = (await card('Test').boundingBox()).y;
  if (Math.abs(yPlan - yTest) < 20) throw new Error('overlapping cards on one lane');
  await tl.getByText('Without a start date (1): Launch').waitFor();
  await tl.getByText('22 Feb').waitFor();
  await page.screenshot({ path: `${SP}/shots/timeline.png` });
});
await step('zoom to months, and the columns changed in its settings', async () => {
  await tl.getByRole('button', { name: 'Months' }).click();
  await tl.getByRole('button', { name: 'Months', pressed: true }).waitFor();
  await tl.getByText('Mar 2027').first().waitFor();
  await until(async () => (await content()).sheets[1].timeline.scale === 'month');
  await tl.getByRole('button', { name: 'Timeline settings' }).click();
  await tl.getByLabel('Card group').selectOption({ label: 'None' });
  await tl.getByRole('group', { name: 'All cards' }).waitFor();
  await tl.getByLabel('Card title').selectOption({ label: 'Notes (E)' });
  await tl.getByRole('button', { name: /^The new shop,/ }).waitFor();
  await tl.getByRole('button', { name: /^Row 3,/ }).waitFor(); // (no note: its row)
  await tl.getByLabel('Card title').selectOption({ label: 'Task (A)' });
  await tl.getByLabel('Card group').selectOption({ label: 'Owner (B)' });
  await tl.getByRole('group', { name: 'Ben' }).waitFor();
  await tl.getByRole('button', { name: 'Weeks' }).click();
  await until(async () => { const t = (await content()).sheets[1].timeline; return t.group === 1 && t.title === 0 && t.scale === 'week'; });
});
await step('a card shows its row, and goes to it', async () => {
  await card('Build').click();
  const d = tl.getByRole('dialog', { name: 'Build' });
  await d.getByText('Wed 3 Mar 2027 – Wed 31 Mar 2027 (29 days)').waitFor();
  await d.getByText('The new shop').waitFor();
  await d.getByText('Owner').waitFor();
  await d.getByRole('button', { name: 'Go to row 2' }).click();
  await page.locator('.sheet-tab.on', { hasText: 'Plan' }).waitFor();
  await until(async () => (await page.getByLabel('Name box').inputValue()) === 'A2');
});
await step('changing the table moves the cards', async () => {
  await cell('D2').click();
  await page.keyboard.type('2027-04-30');
  await page.keyboard.press('Enter');
  await cell('A6').click();
  await page.keyboard.type('Party'); await page.keyboard.press('Tab');
  await page.keyboard.type('Ana'); await page.keyboard.press('Tab');
  await page.keyboard.type('2027-05-01'); await page.keyboard.press('Enter');
  await saved();
  await page.locator('.sheet-tab button', { hasText: /^Timeline 1$/ }).click();
  await card('Build').and(page.getByRole('button', { name: /to Fri 30 Apr 2027/ })).waitFor();
  await tl.getByRole('group', { name: 'Ana' }).getByRole('button', { name: /^Party, Sat 1 May 2027$/ }).waitFor();
});
await step('renaming the table’s sheet keeps the timeline', async () => {
  await page.locator('.sheet-tab button', { hasText: /^Plan$/ }).click();
  await page.getByRole('button', { name: 'Options for Plan' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByLabel('Sheet name').fill('Roadmap');
  await page.keyboard.press('Enter');
  await until(async () => (await content()).sheets[1].timeline.source === 'Roadmap');
  await page.locator('.sheet-tab button', { hasText: /^Timeline 1$/ }).click();
  await card('Build').waitFor();
  await tl.getByText('Rows of Roadmap').waitFor();
});
await step('downloads give the timeline as a table of its cards', async () => {
  const csv = await page.evaluate(async (id) => (await fetch(`/api/files/${id}/export?format=csv&sheet=1`)).text(), sheet.id);
  const lines = csv.replace(/^﻿/, '').trim().split(/\r?\n/);
  if (lines[0] !== 'Task,Start,Due,Owner') throw new Error(lines[0]);
  if (!/^Plan,/.test(lines[1]) || !/^Build,.*Ben$/.test(lines[2]) || !/^Launch,,,Ben$/.test(lines.at(-1))) throw new Error(lines.join(' | '));
});
await step('a table without dates is refused', async () => {
  await page.locator('.sheet-tab button', { hasText: /^Roadmap$/ }).click();
  await cell('H1').click();
  await page.keyboard.type('Name'); await page.keyboard.press('Enter');
  await page.keyboard.type('Kim'); await page.keyboard.press('Enter');
  await cell('H2').click();
  await page.getByRole('button', { name: 'Timeline view' }).click();
  await page.getByText('This table has no column of dates to put on a timeline').waitFor();
});
await step('no page errors', async () => { if (errors.length) throw new Error(errors.join(' | ')); });
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
