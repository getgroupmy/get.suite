import { chromium } from 'playwright';
const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, ''); // the repository
const SP = process.argv[2];
const B = process.env.BASE || 'http://localhost:8080';
const nodemailer = (await import('module')).createRequire(`${ROOT}/server/package.json`)('nodemailer');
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
const inboxRow = (subject) => page.locator('.mail-list').getByText(subject, { exact: true });
const compose = async (subject, text) => {
  await page.getByRole('button', { name: 'Compose' }).click();
  await page.getByLabel('To', { exact: true }).fill('olivia@acme.com');
  await page.getByLabel('Subject').fill(subject);
  await page.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.type(text);
};
const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: 25, secure: false, ignoreTLS: true, name: 'test.acme.com' });
await step('someone you email shows under Other contacts and is suggested next time', async () => {
  await page.getByRole('button', { name: 'Compose' }).click();
  await page.getByLabel('To', { exact: true }).fill('raj@globex.example.com');
  await page.getByLabel('Subject').fill('Quote');
  await page.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.type('Here it is.');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText('Sent to 1 recipient').waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: 'Compose' }).click();
  await page.getByLabel('To', { exact: true }).fill('raj');
  const opt = page.getByRole('listbox', { name: 'Suggestions for To' }).getByRole('option', { name: /raj@globex\.example\.com/ });
  await opt.getByText('Emailed before').waitFor();
  await page.keyboard.press('Escape');
  await page.goto(`${B}/contacts`);
  await page.getByRole('tab', { name: 'Other contacts' }).click();
  const row = page.locator('tbody tr', { hasText: 'raj@globex.example.com' });
  await row.getByText(/^once, last /).waitFor();
});
await step('Add to contacts moves them to My contacts', async () => {
  await page.locator('tbody tr', { hasText: 'raj@globex.example.com' }).getByRole('button', { name: 'Add to contacts' }).click();
  await page.getByText('raj@globex.example.com added to your contacts').waitFor();
  await page.getByText('No other contacts').waitFor();
  await page.getByRole('tab', { name: 'My contacts' }).click();
  await page.locator('tbody tr', { hasText: 'raj@globex.example.com' }).waitFor();
});
await step('tick several Other contacts to add to My contacts, or forget them', async () => {
  await page.goto(`${B}/mail`);
  await page.getByRole('button', { name: 'Compose' }).waitFor();
  await page.waitForTimeout(800); // a draft left open earlier comes back in its window
  if (!(await page.getByRole('dialog', { name: 'New message' }).count())) await page.getByRole('button', { name: 'Compose' }).click();
  await page.getByLabel('To', { exact: true }).fill('ann@one.example.com, bo@two.example.com, cy@three.example.com');
  await page.getByLabel('Subject').fill('Hello all');
  await page.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.type('Hi.');
  await page.getByRole('dialog', { name: 'New message' }).getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Sent to 3 recipients').waitFor({ timeout: 20000 });
  await page.goto(`${B}/contacts`);
  await page.getByRole('tab', { name: 'Other contacts' }).click();
  await page.getByLabel('Select ann@one.example.com').check();
  await page.getByLabel('Select cy@three.example.com').check();
  const bar = page.getByRole('toolbar', { name: 'Change the selected other contacts' });
  await bar.getByText('2 selected').waitFor();
  await bar.getByRole('button', { name: 'Add to contacts' }).click();
  await page.locator('.toast', { hasText: '2 contacts added to your contacts' }).last().waitFor();
  await page.locator('tbody tr', { hasText: 'ann@one.example.com' }).waitFor({ state: 'detached' });
  await page.getByLabel('Select all other contacts shown').check();
  await bar.getByRole('button', { name: 'Forget' }).click();
  await page.locator('.toast', { hasText: '1 address forgotten' }).last().waitFor();
  await page.getByText('No other contacts').waitFor();
  await page.getByRole('tab', { name: 'My contacts' }).click();
  await page.locator('tbody tr', { hasText: 'cy@three.example.com' }).waitFor();
  if (await page.locator('tbody tr', { hasText: 'bo@two.example.com' }).count()) throw new Error('forgotten one was added');
});
await step('no errors in the browser', async () => { if (errors.length) throw new Error(errors.join(' | ')); });
await browser.close();
process.exit(failed ? 1 : 0);
