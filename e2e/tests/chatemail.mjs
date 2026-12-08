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
  catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); await p.screenshot({ path: `${SP}/shots/fail-${name}.png` }); }
};
const api = (p, method, url, body) => p.evaluate(async ([m, u, b]) => {
  const r = await fetch('/api' + u, { method: m, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, url, body]);
const refreshUntil = async (p, locator, tries = 30) => {
  for (let i = 0; i < tries; i++) {
    if (await locator.count()) return;
    await p.getByRole('button', { name: 'Refresh' }).click();
    await p.waitForTimeout(700);
  }
  throw new Error('not found after refreshing');
};
const editor = (p) => p.getByRole('textbox', { name: 'Message' });

const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;) { if (await fn()) return; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 150)); } };
let kim;
await step('setup', async () => {
  await page.goto(B);
  await page.getByLabel('Your company name').fill('Acme Trading');
  await page.getByLabel('Company domain').fill('acme.com');
  await page.getByLabel('Your full name').fill('Olivia Owner');
  await page.getByLabel('Address before @').fill('olivia');
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByLabel('Confirm password').fill('password123');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.getByRole('link', { name: 'Mail' }).waitFor();
  await api(page, 'POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' });
});
await step('chat emails are turned on and off in Settings, and stay as set', async () => {
  await page.goto(`${B}/settings`);
  const box = page.getByRole('checkbox', { name: 'Email me about unread direct messages, mentions and keywords' });
  await box.waitFor();
  if (await box.isChecked()) throw new Error('off to start');
  await page.getByText(/waited half an hour/).waitFor();
  await box.check();
  await page.getByText(/You'll get an email about chat messages/).waitFor();
  await page.reload();
  await box.waitFor();
  if (!(await box.isChecked())) throw new Error('not kept');
  if (!(await api(page, 'GET', '/chat/me/chat-email')).body.on) throw new Error('server says off');
  await box.uncheck();
  await page.getByText('No more chat emails').waitFor();
  if ((await api(page, 'GET', '/chat/me/chat-email')).body.on) throw new Error('server says on');
});
await step('private channel settings → Email the members: a new email to everyone in it but you', async () => {
  await api(page, 'POST', '/users', { local: 'lee', domain: 'acme.com', name: 'Lee Long', password: 'password123' });
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const ids = ['kim@acme.com', 'lee@acme.com'].map((e) => dir.find((u) => u.username === e).id);
  const ch = (await api(page, 'POST', '/chat/channels', { name: 'offsite-crew', private: true, members: ids })).body;
  await page.goto(`${B}/chat/${ch.id}`);
  await page.getByRole('button', { name: 'Channel settings' }).click();
  const dlg = page.getByRole('dialog', { name: '#offsite-crew' });
  await dlg.getByRole('button', { name: 'Email the members' }).click();
  await page.waitForURL(/\/mail/);
  const compose = page.getByRole('dialog', { name: /New message|#offsite-crew/ });
  const to = await compose.getByLabel('To', { exact: true }).inputValue();
  if (!/Kim Park <kim@acme\.com>/.test(to) || !/Lee Long <lee@acme\.com>/.test(to) || /olivia@/.test(to)) throw new Error(`To: ${to}`);
  if ((await compose.getByLabel('Subject').inputValue()) !== '#offsite-crew') throw new Error('subject');
});
if (errors.length) { failed++; console.log('FAIL page errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `${failed} failed` : 'all passed');
await browser.close();
