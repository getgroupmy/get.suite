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
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
let list, t;
await step('Snooze until tomorrow: out of the list, under Snoozed', async () => {
  list = (await api(page, 'POST', '/tasks/lists', { name: 'Errands' })).body.id;
  await api(page, 'POST', `/tasks/lists/${list}/tasks`, { title: 'Buy stamps' });
  t = (await api(page, 'POST', `/tasks/lists/${list}/tasks`, { title: 'Renew passport' })).body;
  await page.goto(`${B}/tasks/${list}?task=${t.id}`);
  const details = page.getByRole('complementary', { name: 'Task details' });
  await details.getByRole('button', { name: 'Tomorrow', exact: true }).click();
  await page.getByText(/^Snoozed until .*: it comes back then$/).waitFor();
  await until(async () => (await titles()).join('|') === 'Buy stamps');
  await details.getByRole('button', { name: 'Wake it now' }).waitFor();
  const saved = (await api(page, 'GET', `/tasks/lists/${list}/tasks`)).body.find((x) => x.id === t.id);
  if (saved.snoozed_until !== day(1)) throw new Error(saved.snoozed_until);
  await page.reload();
  const count = page.locator('nav, aside').getByText('Errands', { exact: true }).locator('..').locator('.count');
  await until(async () => (await count.innerText()) === '1'); // (the snoozed one isn't counted)
  await page.getByRole('button', { name: 'Snoozed (1)' }).click();
  await page.getByRole('list', { name: 'Snoozed tasks' }).getByText('Renew passport').waitFor();
  await page.screenshot({ path: `${SP}/shots/task-snoozed.png` });
});
await step('Wake it now: back in the list', async () => {
  await page.getByRole('complementary', { name: 'Task details' }).getByRole('button', { name: 'Wake it now' }).click();
  await until(async () => (await titles()).sort().join('|') === 'Buy stamps|Renew passport');
  if (await page.getByRole('button', { name: /^Snoozed \(/ }).count()) throw new Error('still a Snoozed section');
});
await step('a day picked; and back by itself on its day', async () => {
  const details = page.getByRole('complementary', { name: 'Task details' });
  await details.getByLabel('Snooze until').fill(day(10));
  await until(async () => (await titles()).join('|') === 'Buy stamps');
  // its day has come (as if days had passed): back in the list
  await page.evaluate(async ([id, d]) => fetch(`/api/tasks/tasks/${id}`, { method: 'PATCH', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ snoozed_until: d }) }), [t.id, day(0)]);
  await page.reload();
  await until(async () => (await titles()).sort().join('|') === 'Buy stamps|Renew passport');
});
await step('Z snoozes the task in focus until tomorrow, and wakes a snoozed one', async () => {
  await page.locator('li.task', { hasText: 'Buy stamps' }).locator('.task-main').focus();
  await page.keyboard.press('z');
  await page.getByText('Snoozed “Buy stamps” until tomorrow').waitFor();
  await until(async () => (await titles()).join('|') === 'Renew passport');
  const saved = (await api(page, 'GET', `/tasks/lists/${list}/tasks`)).body.find((x) => x.title === 'Buy stamps');
  if (saved.snoozed_until !== day(1)) throw new Error(saved.snoozed_until);
  await page.getByRole('button', { name: 'Snoozed (1)' }).click();
  await page.getByRole('list', { name: 'Snoozed tasks' }).locator('li.task', { hasText: 'Buy stamps' }).locator('.task-main').focus();
  await page.keyboard.press('z');
  await page.getByText('“Buy stamps” is back').waitFor();
  await until(async () => (await titles()).sort().join('|') === 'Buy stamps|Renew passport');
});
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
process.exit(failed ? 1 : 0);
