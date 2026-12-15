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
const menu = async (title, item) => {
  const card = page.locator('article.note-card', { hasText: title });
  await card.hover();
  await card.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: item }).click();
};
await step('Show tick boxes turns a note’s lines into a checklist', async () => {
  await api(page, 'POST', '/notes', { title: 'Trip', body: 'Passport\n- Tickets\n  Visa copy' });
  await page.goto(`${B}/notes`);
  const card = page.locator('article.note-card', { hasText: 'Trip' });
  await card.getByText('Passport').waitFor();
  await menu('Trip', 'Show tick boxes');
  await card.getByRole('checkbox', { name: /Tickets/ }).waitFor();
  if (await card.getByRole('checkbox').count() !== 3) throw new Error(`${await card.getByRole('checkbox').count()} boxes`);
  await card.getByRole('checkbox', { name: /Tickets/ }).click();
  await page.screenshot({ path: `${SP}/shots/note-checklist.png` });
});
await step('Hide tick boxes turns it back into text, ticked ones marked ✓', async () => {
  await page.waitForTimeout(800);
  await menu('Trip', 'Hide tick boxes');
  const card = page.locator('article.note-card', { hasText: 'Trip' });
  await card.getByText('✓ Tickets').waitFor();
  if (await card.getByRole('checkbox').count()) throw new Error('still boxes');
  const n = (await api(page, 'GET', '/notes')).body.find((x) => x.title === 'Trip');
  if (n.items !== null || n.body !== 'Passport\n✓ Tickets\n  ✓ Visa copy') throw new Error(JSON.stringify(n.body));
});
await step('a note’s length at the bottom of its window, as you type', async () => {
  await api(page, 'POST', '/notes', { title: 'Plan', body: 'Book the venue' });
  await page.goto(`${B}/notes`);
  await page.locator('article.note-card', { hasText: 'Plan' }).getByText('Book the venue').click();
  const d = page.getByRole('dialog', { name: 'Plan' });
  await d.getByText('· 4 words · 1 min read').waitFor();
  await d.getByRole('textbox').last().fill('Book the venue and send the invitations');
  await d.getByText('· 8 words · 1 min read').waitFor();
  await page.screenshot({ path: `${SP}/shots/note-length.png` });
});
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
process.exit(failed ? 1 : 0);
