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
const signIn = async (p, email) => {
  await p.goto(B);
  await p.getByLabel('Email address').fill(email);
  await p.getByLabel('Password').fill('password123');
  await p.getByRole('button', { name: 'Sign in' }).click();
  await p.getByRole('link', { name: 'Mail' }).click();
};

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
  await page.getByRole('link', { name: 'Mail' }).click();
  await page.getByText('Inbox is empty').waitFor({ timeout: 30000 });
});
await step('two visitors book through a page; one cancels', async () => {
  const pg = (await api(page, 'POST', '/bookings', { title: 'Showroom visit', duration: 30, days: [0, 1, 2, 3, 4, 5, 6], from_min: 0, to_min: 1440, tz: 'UTC', notice_hours: 0, days_ahead: 3 })).body;
  const tk = pg.url.split('/b/')[1];
  const slots = (await api(page, 'GET', `/public/book/${tk}`)).body.days.flatMap((d) => d.slots);
  const book = async (i, name, email) => { const r = await api(page, 'POST', `/public/book/${tk}`, { start: slots[i], name, email }); if (r.status >= 300) throw new Error(JSON.stringify(r.body)); return r.body; };
  await book(2, 'Vera Visitor', 'vera@visit.example');
  await book(6, 'Walt Walkin', 'walt@visit.example');
  const gone = await book(10, 'Xena Cancel', 'xena@visit.example');
  const ct = gone.cancel_url.split('/').pop();
  const c = await api(page, 'POST', `/public/book/cancel/${ct}`, {});
  if (c.status >= 300) throw new Error(JSON.stringify(c.body));
});
await step('Booking pages → Email the people who booked: a new email to those whose booking stands', async () => {
  await page.goto(`${B}/calendar`);
  await page.getByRole('button', { name: 'Booking pages' }).click();
  const dlg = page.getByRole('dialog', { name: 'Booking pages' });
  await dlg.getByRole('button', { name: 'Email the people who booked Showroom visit' }).click();
  await page.waitForURL(/\/mail/);
  const compose = page.getByRole('dialog', { name: /New message|Showroom visit/ });
  const to = await compose.getByLabel('To', { exact: true }).inputValue();
  if (!/Vera Visitor <vera@visit\.example>/.test(to) || !/Walt Walkin <walt@visit\.example>/.test(to) || /xena@/.test(to)) throw new Error(`To: ${to}`);
  if ((await compose.getByLabel('Subject').inputValue()) !== 'Showroom visit') throw new Error('subject');
});
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
process.exit(failed ? 1 : 0);
