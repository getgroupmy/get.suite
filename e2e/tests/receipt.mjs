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
let kim;
await step('ask for a read receipt when sending', async () => {
  await api(page, 'POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' });
  kim = await mk('kim'); await signIn(kim, 'kim@acme.com');
  await kim.getByText('Inbox is empty').waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: 'Compose' }).click();
  await page.getByLabel('To', { exact: true }).fill('kim@acme.com');
  await page.getByLabel('Subject').fill('Contract signed?');
  await page.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.type('Please confirm.');
  await page.getByLabel('Read receipt').check();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Sent to 1 recipient').waitFor({ timeout: 20000 });
});
await step('the recipient is asked, and sends it', async () => {
  const row = kim.locator('.mail-list').getByText('Contract signed?', { exact: true });
  await refreshUntil(kim, row);
  await row.click();
  const ask = kim.getByRole('region', { name: 'Read receipt' });
  await ask.getByText('Olivia Owner asked to be told when you\'ve opened this message.').waitFor();
  await ask.getByRole('button', { name: 'Send receipt' }).click();
  await kim.getByText('Read receipt sent to olivia@acme.com').waitFor();
  await ask.waitFor({ state: 'detached' });
  await kim.reload();
  await kim.locator('.reader').getByText('Contract signed?').first().waitFor();
  await kim.waitForTimeout(500);
  if (await kim.getByRole('region', { name: 'Read receipt' }).count()) throw new Error('asked again');
}, kim);
await step('the sender gets the receipt', async () => {
  await refreshUntil(page, inboxRow('Read: Contract signed?'));
});
await step('the recipient reacts 🎉: it shows on the email as theirs', async () => {
  const reactions = kim.getByRole('group', { name: 'Reactions' });
  await reactions.getByRole('button', { name: /React/ }).click();
  await kim.getByRole('group', { name: 'Choose a reaction' }).getByRole('button', { name: 'React 🎉' }).click();
  await kim.getByText(/^Reacted 🎉/).waitFor({ timeout: 20000 });
  await reactions.locator('.reaction.mine', { hasText: '🎉' }).waitFor();
  await kim.screenshot({ path: `${SP}/shots/mail-react.png` });
  await kim.reload(); // kept
  await kim.getByRole('group', { name: 'Reactions' }).locator('.reaction.mine', { hasText: '🎉' }).waitFor();
}, kim);
await step('the sender gets it as a reaction, and sees it on their sent email', async () => {
  const row = page.locator('.mail-list').getByText(/Re: Contract signed\?$/); // (after its emoji)
  await refreshUntil(page, row);
  await page.locator('.mail-list').getByLabel('Reaction 🎉:').waitFor(); // marked in the list, with its emoji
  await row.click();
  const note = page.getByRole('note').filter({ hasText: 'Kim Park reacted 🎉 to your email.' });
  await note.waitFor();
  if (await page.locator('.reader').getByText(/^Attachments|reaction\.txt/).count()) throw new Error('shown as an attachment');
  await page.screenshot({ path: `${SP}/shots/mail-reaction-got.png` });
  await note.getByRole('link', { name: 'Open that email' }).click();
  await page.waitForURL(/\/mail\/Sent\/\d+/);
  await page.getByRole('group', { name: 'Reactions' }).getByLabel('🎉 from Kim Park').waitFor({ timeout: 20000 });
  if (await page.getByRole('button', { name: /React/ }).count()) throw new Error('can’t react to your own sent email');
  await page.screenshot({ path: `${SP}/shots/mail-reaction-on-sent.png` });
});
await step('no errors in the browser', async () => { if (errors.length) throw new Error(errors.join(' | ')); });
await browser.close();
process.exit(failed ? 1 : 0);
