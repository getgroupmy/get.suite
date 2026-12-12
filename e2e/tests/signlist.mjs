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
  p.on('console', (m) => m.type() === 'error' && !/40[0-4]|429|503|Content Security|sandboxed/.test(m.text()) && errors.push(`${who}: ${m.text()}`));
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
await step('setup: a colleague', async () => {
  await page.goto(B);
  await page.getByLabel('Your company name').fill('Acme Trading');
  await page.getByLabel('Company domain').fill('acme.com');
  await page.getByLabel('Your full name').fill('Olivia Owner');
  await page.getByLabel('Address before @').fill('olivia');
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByLabel('Confirm password').fill('password123');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.getByRole('link', { name: 'Drive', exact: true }).first().waitFor();
  await api(page, 'POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' });
  kim = await mk('kim'); await signIn(kim, 'kim@acme.com');
});
let doc;
await step('Kim sees what is waiting for her signature on Home and in Drive → Signatures', async () => {
  doc = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Supplier NDA' })).body;
  const r = await api(page, 'POST', '/signatures', { file_id: doc.id, signers: ['kim@acme.com'], message: 'Before Monday' });
  if (r.status !== 201) throw new Error(JSON.stringify(r));
  await kim.goto(`${B}/home`);
  await kim.getByRole('region', { name: 'Waiting for your signature' }).getByRole('link', { name: 'Supplier NDA' }).waitFor();
  await kim.goto(`${B}/drive/signatures`);
  await kim.getByRole('link', { name: /Signatures/ }).getByLabel('1 waiting for your signature').waitFor();
  const w = kim.getByRole('region', { name: 'Waiting for your signature' });
  await w.getByText('Supplier NDA').waitFor();
  await w.getByText(/“Before Monday”/).waitFor();
  await w.getByRole('link', { name: 'Sign' }).click();
  await kim.getByLabel('Your full name').waitFor();
}, kim);
await step('Olivia sees it sent, waiting for Kim, and reminds her once', async () => {
  await page.goto(`${B}/drive/signatures`);
  const s = page.getByRole('region', { name: 'Sent for signature' });
  await s.getByText(/0 of 1 signed · waiting for Kim Park \((not opened yet|opened it)\)/).waitFor();
  await s.getByRole('button', { name: 'Remind' }).click();
  await page.getByText('Reminded Kim Park', { exact: true }).waitFor(); // by name, not “1 person”
  await page.screenshot({ path: `${SP}/shots/sign-reminded-who.png` });
  // No second reminder within the hour: the row says when she was reminded where the button was.
  await s.getByText(/^reminded \d/).waitFor({ timeout: 15000 });
  if (await s.getByRole('button', { name: 'Remind' }).count()) throw new Error('Remind is still offered');
  await page.screenshot({ path: `${SP}/shots/sign-row-reminded.png` });
  await until(async () => (await api(kim, 'GET', '/notifications')).body.items.some((n) => /Reminder: .* is waiting for you to sign “Supplier NDA”/.test(n.title)));
});
await step('once signed, it leaves Kim\'s list and shows as signed for Olivia', async () => {
  await kim.getByLabel('Your full name').fill('Kim Park');
  await kim.getByRole('tab', { name: 'Type' }).click();
  await kim.getByLabel(/I agree to sign/).check();
  await kim.getByRole('button', { name: 'Sign', exact: true }).click();
  await kim.getByText(/You signed this/).waitFor();
  await page.getByRole('region', { name: 'Sent for signature' }).getByText(/signed by everyone/).waitFor();
  await kim.goto(`${B}/drive/signatures`);
  await kim.getByText('Nothing to sign.').waitFor();
});
await step('Kim declines with a reason: Olivia sees it on the document, which is unlocked', async () => {
  const d3 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Offer letter' })).body;
  await api(page, 'POST', '/signatures', { file_id: d3.id, signers: ['kim@acme.com'] });
  const w = await until(async () => (await api(kim, 'GET', '/signatures')).body.waiting.find((x) => x.title === 'Offer letter'));
  await kim.goto(`${B}${w.link}`);
  await kim.getByRole('button', { name: 'Decline to sign…' }).click();
  await kim.getByLabel(/Why\?/).fill('The start date is wrong');
  await kim.getByRole('button', { name: 'Decline', exact: true }).click();
  await kim.getByText(/Declined.*The start date is wrong/).waitFor();
  await page.goto(`${B}/docs/${d3.id}`);
  await page.getByRole('region', { name: 'Signatures' }).getByText(/Declined.*by Kim Park.*The start date is wrong/).waitFor();
  if (await page.getByRole('region', { name: 'Locked' }).count()) throw new Error('still locked');
}, kim);
await step('what you sent can be narrowed to Waiting, Signed or Declined, each with its count; a declined one says who and why', async () => {
  const d4 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Lease' })).body;
  await api(page, 'POST', '/signatures', { file_id: d4.id, signers: ['kim@acme.com'] });
  await page.goto(`${B}/drive/signatures`);
  const { counts } = (await api(page, 'GET', '/signatures')).body;
  if (!counts.pending || !counts.complete || !counts.declined) throw new Error(JSON.stringify(counts));
  const s = page.getByRole('region', { name: 'Sent for signature' });
  const seg = s.getByRole('group', { name: 'Show what you sent for signature' });
  const rows = s.locator('.approval-list > li');
  const total = counts.pending + counts.complete + counts.declined;
  await seg.getByRole('button', { name: `All ${total}`, pressed: true }).waitFor();
  await until(async () => (await rows.count()) === total);
  for (const [label, n, text] of [['Signed', counts.complete, /signed by everyone/], ['Declined', counts.declined, /declined by Kim Park: “The start date is wrong”/], ['Waiting', counts.pending, /0 of 1 signed · waiting for/]]) {
    await seg.getByRole('button', { name: `${label} ${n}` }).click();
    await seg.getByRole('button', { name: `${label} ${n}`, pressed: true }).waitFor();
    await until(async () => { const l = await rows.allTextContents(); return l.length === n && l.every((t) => text.test(t)); });
    if (label === 'Declined') { await rows.filter({ hasText: 'Offer letter' }).waitFor(); await page.screenshot({ path: `${SP}/shots/signatures-declined.png` }); }
  }
  await rows.filter({ hasText: 'Lease' }).waitFor();
  // Kim sent nothing: no choice to make.
  await kim.goto(`${B}/drive/signatures`);
  await kim.getByRole('region', { name: 'Sent for signature' }).waitFor();
  if (await kim.getByRole('group', { name: 'Show what you sent for signature' }).count()) throw new Error('Kim sent nothing but is offered a choice');
});
await step('a document put in the Trash leaves both people’s signature lists, and is back when it is restored', async () => {
  await page.goto(`${B}/drive/signatures`);
  const s = page.getByRole('region', { name: 'Sent for signature' });
  const seg = s.getByRole('group', { name: 'Show what you sent for signature' });
  const got = (await api(page, 'GET', '/signatures')).body;
  const before = got.counts.pending;
  const lease = got.sent.find((x) => x.title === 'Lease');
  await seg.getByRole('button', { name: `Waiting ${before}` }).waitFor();
  await s.locator('li', { hasText: 'Lease' }).waitFor();
  await kim.goto(`${B}/drive/signatures`);
  const hers = kim.getByRole('region', { name: 'Waiting for your signature' });
  await hers.getByText('Lease').waitFor({ timeout: 15000 });
  const link = (await api(kim, 'GET', '/signatures')).body.waiting.find((x) => x.title === 'Lease').link;
  // Kim has her signing page open in another tab when Olivia puts the document in the Trash.
  const open = await kim.context().newPage();
  await open.goto(`${B}${link}`);
  await open.getByRole('button', { name: 'Decline to sign…' }).waitFor({ timeout: 15000 });
  await api(page, 'PATCH', `/files/${lease.file_id}`, { trashed: true });
  // Declining from that stale page is refused, with why: it's on hold, not hers to settle now.
  await open.getByRole('button', { name: 'Decline to sign…' }).click();
  await open.getByLabel(/Why\?/).fill('Too late');
  await open.getByRole('button', { name: 'Decline', exact: true }).click();
  await open.getByText(/Olivia Owner has put this in the Trash, so it’s on hold for now/).first().waitFor({ timeout: 15000 });
  await open.screenshot({ path: `${SP}/shots/sign-decline-on-hold.png` });
  await open.close();
  // Nor can Olivia send reminders for it meanwhile.
  const rem = await api(page, 'POST', `/signatures/${lease.id}/remind`);
  if (rem.status !== 400 || !/in the Trash/.test(rem.body.error)) throw new Error(JSON.stringify(rem));
  await seg.getByRole('button', { name: `Waiting ${before - 1}` }).waitFor({ timeout: 15000 }); // no reload: it goes live
  if (await s.locator('li', { hasText: 'Lease' }).count()) throw new Error('still listed as sent');
  await kim.reload();
  await kim.getByText('Nothing to sign.').waitFor({ timeout: 15000 });
  // Her signing link (from the email) is on hold meanwhile: it says so, with nothing to sign.
  await kim.goto(`${B}${link}`);
  await kim.getByRole('region', { name: 'Sign' }).getByText(/On hold\. Olivia Owner has put this in the Trash/).waitFor({ timeout: 15000 });
  if (await kim.getByRole('button', { name: 'Sign', exact: true }).count()) throw new Error('it can still be signed');
  await kim.screenshot({ path: `${SP}/shots/sign-on-hold.png` });
  await api(page, 'PATCH', `/files/${lease.file_id}`, { trashed: false });
  await kim.reload();
  await kim.getByRole('button', { name: 'Sign', exact: true }).waitFor({ timeout: 15000 });
  await kim.goto(`${B}/drive/signatures`);
  await seg.getByRole('button', { name: `Waiting ${before}` }).waitFor({ timeout: 15000 });
  await kim.reload();
  await hers.getByText('Lease').waitFor({ timeout: 15000 });
});
await step('My Drive says where each document stands beside its name (list and grid), and search can be narrowed by it', async () => {
  await page.goto(`${B}/drive`);
  const row = (name) => page.locator('.files tbody tr', { hasText: name }).locator('.file-signature');
  await row('Supplier NDA').filter({ hasText: /^Signed$/ }).waitFor({ timeout: 15000 });
  await row('Offer letter').filter({ hasText: /^Signing declined$/ }).waitFor();
  await row('Lease').filter({ hasText: /^Out for signature$/ }).waitFor();
  await page.screenshot({ path: `${SP}/shots/signature-in-list.png` });
  // Withdrawn while the list is open: the pill goes without a reload; sent again, it is back.
  const lease = (await api(page, 'GET', '/signatures?status=pending')).body.sent.find((x) => x.title === 'Lease');
  await api(page, 'POST', `/signatures/${lease.id}/cancel`);
  await row('Lease').waitFor({ state: 'detached', timeout: 15000 });
  const again = await api(page, 'POST', '/signatures', { file_id: lease.file_id, signers: ['kim@acme.com'] });
  if (again.status >= 300) throw new Error(JSON.stringify(again.body));
  await row('Lease').filter({ hasText: /^Out for signature$/ }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Grid' }).click();
  await page.locator('.tile-face', { hasText: 'Supplier NDA' }).locator('.file-signature', { hasText: /^Signed$/ }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'List' }).click();
  // Search, narrowed to what is out for signature.
  await page.goto(`${B}/drive/search?q=`);
  await page.getByLabel('Signature', { exact: true }).selectOption('pending');
  await page.locator('.files tbody tr', { hasText: 'Lease' }).waitFor({ timeout: 15000 });
  if (await page.locator('.files tbody tr', { hasText: 'Supplier NDA' }).count()) throw new Error('a signed one is listed as out for signature');
  await page.getByLabel('Signature', { exact: true }).selectOption('complete');
  await page.locator('.files tbody tr', { hasText: 'Supplier NDA' }).waitFor({ timeout: 15000 });
  await page.locator('.files tbody tr', { hasText: 'Lease' }).waitFor({ state: 'detached' });
});
await step('a day it is needed by: set when sending, said to the signer in her list, on Home and on the signing page; overdue once it has passed', async () => {
  const d5 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Framework agreement' })).body;
  await page.goto(`${B}/docs/${d5.id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Send for signature…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Send for signature' });
  await dlg.getByLabel('Signers').fill('kim@acme.com');
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  await dlg.getByLabel('Needed by (optional)').fill(day(1));
  await dlg.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('region', { name: 'Signatures' }).getByText(/0 of 1 signed · needed by tomorrow/).waitFor({ timeout: 15000 });
  await page.goto(`${B}/drive/signatures`);
  await page.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Framework agreement' }).getByText(/needed by tomorrow/).waitFor({ timeout: 15000 });
  // The signer: her list, her Home, her signing page, and the notification.
  await kim.goto(`${B}/drive/signatures`);
  const hers = kim.getByRole('region', { name: 'Waiting for your signature' }).locator('li', { hasText: 'Framework agreement' });
  await hers.getByText(/needed by tomorrow/).waitFor({ timeout: 15000 });
  await kim.screenshot({ path: `${SP}/shots/sign-needed-by.png` });
  await until(async () => (await api(kim, 'GET', '/notifications')).body.items.some((n) => n.title === 'Olivia Owner asked you to sign “Framework agreement”' && /^Needed by \w{3} \d/.test(n.body || '')));
  await kim.goto(`${B}/home`);
  await kim.getByRole('region', { name: 'Waiting for your signature' }).locator('li', { hasText: 'Framework agreement' }).getByText(/by tomorrow/).waitFor({ timeout: 15000 });
  const link = (await api(kim, 'GET', '/signatures')).body.waiting.find((x) => x.title === 'Framework agreement').link;
  await kim.goto(`${B}${link}`);
  await kim.getByText('Needed by tomorrow.').waitFor({ timeout: 15000 });
  // Olivia moves the day from Drive → Signatures: Kim is told, and her list follows without a reload.
  await kim.goto(`${B}/drive/signatures`);
  await hers.getByText(/needed by tomorrow/).waitFor({ timeout: 15000 });
  await page.getByLabel('Needed by, for Framework agreement').fill(day(9));
  await page.getByText(/Needed-by day changed · Kim Park told/).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/sign-move-day.png` });
  await hers.getByText(/needed by tomorrow/).waitFor({ state: 'detached', timeout: 15000 });
  await hers.getByText(/needed by /).waitFor();
  await until(async () => (await api(kim, 'GET', '/notifications')).body.items.some((n) => /^Olivia Owner now needs “Framework agreement” signed by /.test(n.title)));
  // One whose day has passed is marked overdue, in red.
  const d6 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Late addendum' })).body;
  const sent = await api(page, 'POST', '/signatures', { file_id: d6.id, signers: ['kim@acme.com'], due: day(-3) });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  await kim.goto(`${B}/drive/signatures`);
  const late = kim.getByRole('region', { name: 'Waiting for your signature' }).locator('li', { hasText: 'Late addendum' }).locator('.approval-late');
  await late.getByText(/overdue: was needed by /).waitFor({ timeout: 15000 });
  const link2 = (await api(kim, 'GET', '/signatures')).body.waiting.find((x) => x.title === 'Late addendum').link;
  await kim.goto(`${B}${link2}`);
  await kim.locator('.sign-due.approval-late').getByText(/Overdue: it was needed by /).waitFor({ timeout: 15000 });
  await kim.screenshot({ path: `${SP}/shots/sign-overdue.png` });
}, kim);
await step('a document’s Details keep its signature history: withdrawn, declined and signed requests, newest first, with who signed', async () => {
  const d7 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Reseller terms' })).body;
  const send = async (body) => { const r = await api(page, 'POST', '/signatures', { file_id: d7.id, signers: ['kim@acme.com'], ...body }); if (r.status >= 300) throw new Error(JSON.stringify(r.body)); return r.body; };
  const first = await send({ message: 'First draft' });
  if ((await api(page, 'POST', `/signatures/${first.id}/cancel`)).status !== 200) throw new Error('cancel');
  await send({ message: 'Second draft' });
  const link = () => api(kim, 'GET', '/signatures').then((r) => r.body.waiting.find((x) => x.title === 'Reseller terms').link);
  await kim.goto(`${B}${await link()}`);
  await kim.getByRole('button', { name: 'Decline to sign…' }).click();
  await kim.getByLabel(/Why\?/).fill('Clause 2 is missing');
  await kim.getByRole('button', { name: 'Decline', exact: true }).click();
  await kim.getByText(/Declined.*Clause 2 is missing/).waitFor({ timeout: 15000 });
  await send({ message: 'Final' });
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Reseller terms' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const hist = page.getByRole('region', { name: 'Signatures', exact: true });
  await hist.getByText('Kim Park hasn’t opened it yet').waitFor({ timeout: 15000 });
  // Drive → Signatures says so too; once Kim opens her link (and doesn't sign), both follow without a reload.
  const olivia2 = await page.context().newPage();
  await olivia2.goto(`${B}/drive/signatures`);
  const sentRow = olivia2.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Reseller terms' });
  await sentRow.getByText(/waiting for Kim Park \(not opened yet\)/).waitFor({ timeout: 15000 });
  await kim.goto(`${B}${await link()}`);
  await kim.getByLabel('Your full name').waitFor({ timeout: 15000 });
  await sentRow.getByText(/waiting for Kim Park \(opened it\)/).waitFor({ timeout: 15000 });
  await olivia2.screenshot({ path: `${SP}/shots/signature-opened.png` });
  await olivia2.close();
  await hist.getByText(/Kim Park opened it .*, hasn’t signed yet/).waitFor({ timeout: 15000 });
  await hist.getByText(/Kim Park declined: “Clause 2 is missing”/).waitFor();
  let pills = await hist.locator('.pill').allTextContents();
  if (pills.join('|') !== 'Out for signature|Declined|Withdrawn') throw new Error(pills.join('|'));
  await hist.getByText('“First draft”').waitFor();
  // Kim signs while Details is open: it follows without a reload.
  await kim.getByLabel('Your full name').fill('Kim Park');
  await kim.getByRole('tab', { name: 'Type' }).click();
  await kim.getByLabel(/I agree to sign/).check();
  await kim.getByRole('button', { name: 'Sign', exact: true }).click();
  await kim.getByText(/You signed this/).waitFor({ timeout: 15000 });
  await hist.getByText(/Kim Park signed /).waitFor({ timeout: 15000 });
  pills = await hist.locator('.pill').allTextContents();
  if (pills[0] !== 'Signed') throw new Error(pills.join('|'));
  await hist.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/signature-history.png` });
  await page.keyboard.press('Escape');
});
await step('moving a document that is out for signature to the Trash says its request is set aside; Undo brings it back', async () => {
  const d8 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Held contract' })).body;
  const sent = await api(page, 'POST', '/signatures', { file_id: d8.id, signers: ['kim@acme.com'] });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Nothing waiting' });
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Held contract' }).click();
  await page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await page.getByText('Moved to trash · 1 signature request is set aside until it’s restored').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/trash-held.png` });
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText('Restored', { exact: true }).waitFor({ timeout: 15000 });
  await page.locator('.files tbody tr', { hasText: 'Held contract' }).locator('.file-signature', { hasText: /^Out for signature$/ }).waitFor({ timeout: 15000 });
  // Something with nothing waiting on it says only that it moved.
  await page.getByRole('button', { name: 'Actions for Nothing waiting' }).click();
  await page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await page.getByText('Moved to trash', { exact: true }).waitFor({ timeout: 15000 });
});
await step('a declined request can be sent again from Drive → Signatures: the same signers and message are filled in, ready to change', async () => {
  const d9 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Agency terms' })).body;
  const sent = await api(page, 'POST', '/signatures', { file_id: d9.id, signers: ['kim@acme.com'], message: 'Please sign by Friday', in_order: true });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  const link = (await api(kim, 'GET', '/signatures')).body.waiting.find((x) => x.title === 'Agency terms').link;
  await kim.goto(`${B}${link}`);
  await kim.getByRole('button', { name: 'Decline to sign…' }).click();
  await kim.getByLabel(/Why\?/).fill('Fee is wrong');
  await kim.getByRole('button', { name: 'Decline', exact: true }).click();
  await kim.getByText(/Declined.*Fee is wrong/).waitFor({ timeout: 15000 });
  // On the document itself, the declined banner offers it too.
  await page.goto(`${B}/docs/${d9.id}`);
  await page.getByRole('region', { name: 'Signatures' }).getByRole('button', { name: 'Send again…' }).click();
  const onDoc = page.getByRole('dialog', { name: 'Send for signature' });
  if ((await onDoc.getByLabel('Signers').inputValue()) !== 'kim@acme.com') throw new Error('signers not filled in on the document');
  await onDoc.getByRole('button', { name: 'Cancel' }).click();
  await page.goto(`${B}/drive/signatures`);
  const row = page.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Agency terms' });
  await row.getByText(/declined by Kim Park: “Fee is wrong”/).waitFor({ timeout: 15000 });
  await row.getByRole('button', { name: 'Send Agency terms again' }).click();
  const dlg = page.getByRole('dialog', { name: 'Send for signature' });
  if ((await dlg.getByLabel('Signers').inputValue()) !== 'kim@acme.com') throw new Error(await dlg.getByLabel('Signers').inputValue());
  if ((await dlg.getByLabel(/Message/).inputValue()) !== 'Please sign by Friday') throw new Error('message not kept');
  await page.screenshot({ path: `${SP}/shots/sign-again.png` });
  await dlg.getByLabel(/Message/).fill('Fee corrected');
  await dlg.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Sent to 1 person to sign').waitFor({ timeout: 15000 });
  // Now it's out again (in order, as before); the declined entry stays in the list but no longer offers it.
  const rows = page.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Agency terms' });
  await rows.getByText(/0 of 1 signed · waiting for Kim Park/).waitFor({ timeout: 15000 });
  if (await rows.getByRole('button', { name: 'Send Agency terms again' }).count()) throw new Error('still offered');
  const now = (await api(page, 'GET', `/signatures/file/${d9.id}`)).body.current;
  if (now.status !== 'pending' || !now.in_order || now.message !== 'Fee corrected') throw new Error(JSON.stringify(now));
  await until(async () => (await api(kim, 'GET', '/signatures')).body.waiting.some((x) => x.title === 'Agency terms'));
}, kim);
await step('a withdrawn request can be sent again from the document’s Details: the same signers and message, ready to change', async () => {
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const d = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Hall hire' })).body;
  const sent = await api(page, 'POST', '/signatures', { file_id: d.id, signers: ['kim@acme.com'], message: 'For the gala', due: day(3) });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Hall hire' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const hist = page.getByRole('region', { name: 'Signatures', exact: true });
  await hist.getByText('Kim Park hasn’t opened it yet').waitFor({ timeout: 15000 });
  if (await hist.getByRole('button', { name: 'Send again…' }).count()) throw new Error('offered while it is still out');
  // Withdrawn: Details follow without a reload, and offer it.
  if ((await api(page, 'POST', `/signatures/${sent.body.id}/cancel`)).status !== 200) throw new Error('cancel');
  await hist.getByText('Withdrawn').waitFor({ timeout: 15000 });
  await hist.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/sign-again-withdrawn.png` });
  const wide = await hist.getByRole('button', { name: 'Send again…' }).evaluate((b) => b.getBoundingClientRect().width);
  if (wide > 200) throw new Error(`Send again… is stretched across Details (${Math.round(wide)}px)`);
  await hist.getByRole('button', { name: 'Send again…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Send for signature' });
  if ((await dlg.getByLabel('Signers').inputValue()) !== 'kim@acme.com') throw new Error(await dlg.getByLabel('Signers').inputValue());
  if ((await dlg.getByLabel(/Message/).inputValue()) !== 'For the gala') throw new Error('message not kept');
  if ((await dlg.getByLabel('Needed by (optional)').inputValue()) !== day(3)) throw new Error(`the day wasn’t kept: ${await dlg.getByLabel('Needed by (optional)').inputValue()}`);
  await dlg.getByLabel(/Message/).fill('For the gala, new date');
  await dlg.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Sent to 1 person to sign').waitFor({ timeout: 15000 });
  await until(async () => (await hist.locator('.pill').allTextContents()).join('|') === 'Out for signature|Withdrawn');
  if (await hist.getByRole('button', { name: 'Send again…' }).count()) throw new Error('still offered once it is out again');
  await until(async () => (await api(kim, 'GET', '/signatures')).body.waiting.some((x) => x.title === 'Hall hire' && x.message === 'For the gala, new date' && x.due === day(3)));
  // Kim can see the file's history only if she can open it; she is never offered to send it.
  if ((await api(kim, 'GET', `/signatures/file/${d.id}`)).status === 200) throw new Error('Kim can read the history of a file not shared with her');
}, kim);
await step('the sender swaps a signer who has not signed for someone else: the old link stops working and the new person is asked', async () => {
  const made = await api(page, 'POST', '/users', { local: 'bo', domain: 'acme.com', name: 'Bo Lind', password: 'password123' });
  if (made.status !== 201) throw new Error(JSON.stringify(made.body));
  const d10 = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Venue hire' })).body;
  const sent = await api(page, 'POST', '/signatures', { file_id: d10.id, signers: ['kim@acme.com'] });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  const kimLink = (await api(kim, 'GET', '/signatures')).body.waiting.find((x) => x.title === 'Venue hire').link;
  await page.goto(`${B}/drive/signatures`);
  const row = page.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Venue hire' });
  await row.getByRole('button', { name: 'Signers of Venue hire' }).click();
  const dlg = page.getByRole('dialog', { name: 'Signatures: Venue hire' });
  await dlg.getByRole('button', { name: 'Change signer Kim Park' }).click();
  await dlg.getByLabel('Who signs instead of Kim Park').fill('kim@acme.com');
  await dlg.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByText('kim@acme.com is already one of the signers').waitFor({ timeout: 15000 }); // said, nothing changed
  await dlg.getByLabel('Who signs instead of Kim Park').fill('bo@acme.com');
  await page.screenshot({ path: `${SP}/shots/sign-change-signer.png` });
  await dlg.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByText('bo@acme.com signs instead').waitFor({ timeout: 15000 });
  await dlg.getByRole('list', { name: 'Signers' }).getByText('Bo Lind').first().waitFor({ timeout: 15000 }); // the window follows
  if (await dlg.getByRole('list', { name: 'Signers' }).getByText('Kim Park').count()) throw new Error('Kim is still listed');
  await dlg.getByRole('button', { name: 'Close' }).last().click();
  await row.getByText(/waiting for Bo Lind \(not opened yet\)/).waitFor({ timeout: 15000 });
  // Kim's old link says it's no longer valid; she is told why, and it has left her list.
  await kim.goto(`${B}${kimLink}`);
  await kim.getByText(/no longer valid/).first().waitFor({ timeout: 15000 });
  await kim.screenshot({ path: `${SP}/shots/sign-old-link.png` });
  await until(async () => (await api(kim, 'GET', '/notifications')).body.items.some((n) => n.title === 'Olivia Owner no longer needs you to sign “Venue hire”' && n.body === 'Bo Lind signs instead'));
  if ((await api(kim, 'GET', '/signatures')).body.waiting.some((x) => x.title === 'Venue hire')) throw new Error('still in Kim’s list');
  // Bo finds it waiting for him.
  const bo = await mk('bo');
  await signIn(bo, 'bo@acme.com');
  await bo.goto(`${B}/drive/signatures`);
  await bo.getByRole('region', { name: 'Waiting for your signature' }).getByText('Venue hire').waitFor({ timeout: 15000 });
  await bo.context().close();
}, kim);
await step('Remind all waiting in Drive → Signatures: each request once, and not again within the hour', async () => {
  await page.goto(`${B}/drive/signatures`);
  const pending = (await api(page, 'GET', '/signatures')).body.counts.pending;
  if (pending < 2) throw new Error(`only ${pending} waiting`);
  await page.getByRole('button', { name: 'Remind all waiting' }).click();
  await page.getByText(new RegExp(`^Reminded Bo Lind and Kim Park about ${pending} requests$`)).waitFor({ timeout: 15000 }); // Kim and Bo, each counted once
  await page.screenshot({ path: `${SP}/shots/signatures-remind-all.png` });
  await page.getByRole('button', { name: 'Remind all waiting' }).click();
  await page.getByText('All of them were reminded less than an hour ago').waitFor({ timeout: 15000 });
});
await step('Home lists what came back to you: a declined signature and a rejected approval, until each is sent round again', async () => {
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const d = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Catering contract' })).body;
  const sent = await api(page, 'POST', '/signatures', { file_id: d.id, signers: ['kim@acme.com'] });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Seating plan' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId] });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: "Today's events" }).waitFor({ timeout: 15000 });
  const card = page.getByRole('region', { name: 'Came back to you' });
  const mine = card.locator('li').filter({ hasText: /Catering contract|Seating plan/ });
  await page.waitForTimeout(1500);
  if (await mine.count()) throw new Error('listed while they still wait');
  // Kim declines one and rejects the other: both arrive on Olivia's Home without a reload, the latest first.
  const link = (await api(kim, 'GET', '/signatures')).body.waiting.find((x) => x.title === 'Catering contract').link;
  const declined = await api(kim, 'POST', `/public/sign/${link.split('/').pop()}/decline`, { reason: 'No vegetarian menu' });
  if (declined.status !== 200) throw new Error(JSON.stringify(declined.body));
  await card.getByText('Kim Park declined to sign: “No vegetarian menu”').waitFor({ timeout: 15000 });
  if ((await api(kim, 'POST', `/approvals/${asked.body.id}/decide`, { decision: 'rejected', comment: 'table 4 is too close to the door' })).status !== 200) throw new Error('decide');
  await card.getByText('Kim Park rejected it: “table 4 is too close to the door”').waitFor({ timeout: 15000 });
  const order = await mine.evaluateAll((els) => els.map((li) => li.querySelector('a').textContent));
  if (order.join('|') !== 'Seating plan|Catering contract') throw new Error(order.join('|'));
  await card.scrollIntoViewIfNeeded();
  const under = await mine.first().evaluate((li) => li.querySelector('.home-cameback-text > span').getBoundingClientRect().top >= li.querySelector('a').getBoundingClientRect().bottom - 1);
  if (!under) throw new Error('the reason is beside the name, not under it');
  await page.screenshot({ path: `${SP}/shots/home-came-back.png` });
  // “Offer letter”, declined earlier in this run and not worth sending again: left as it is, with Undo.
  const old = card.locator('li', { hasText: 'Offer letter' });
  await old.waitFor();
  await old.getByRole('button', { name: 'Leave Offer letter as it is' }).click();
  await old.waitFor({ state: 'detached', timeout: 15000 });
  await page.getByText('“Offer letter” left as it is').waitFor();
  await page.screenshot({ path: `${SP}/shots/home-came-back-left.png` });
  await page.getByRole('button', { name: 'Undo' }).click();
  await old.waitFor({ timeout: 15000 });
  await old.getByRole('button', { name: 'Leave Offer letter as it is' }).click();
  await old.waitFor({ state: 'detached', timeout: 15000 });
  // It stays in Drive → Signatures, where it can still be sent again.
  if (!(await api(page, 'GET', '/signatures?status=declined')).body.sent.some((x) => x.title === 'Offer letter')) throw new Error('gone from Drive → Signatures too');
  // On a phone the card fits: the name and reason wrap, the ✕ stays inside.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(700); // the side rail slides away
  await card.scrollIntoViewIfNeeded();
  const phone = await card.evaluate((c) => { const r = c.getBoundingClientRect(); return { page: document.documentElement.scrollWidth, ok: [...c.querySelectorAll('li button, li a, li span')].every((e) => e.getBoundingClientRect().right <= r.right + 1) }; });
  if (phone.page > 390 || !phone.ok) throw new Error(`the card on a phone: ${JSON.stringify(phone)}`);
  await page.screenshot({ path: `${SP}/shots/home-came-back-phone.png` });
  await page.setViewportSize({ width: 1280, height: 900 });
  // Kim asked for neither: her Home has nothing of them.
  await kim.goto(`${B}/home`);
  await kim.getByRole('region', { name: "Today's events" }).waitFor({ timeout: 15000 });
  await kim.waitForTimeout(1000);
  if (await kim.getByRole('region', { name: 'Came back to you' }).getByText(/Catering contract|Seating plan/).count()) throw new Error('shown to the reviewer');
  // Each opens the document, where it can be sent round again; once it is, it leaves the card.
  await card.getByRole('link', { name: 'Seating plan' }).click();
  await page.getByRole('region', { name: 'Approval' }).getByRole('button', { name: 'Ask again' }).click();
  await page.getByText('Asked Kim Park again', { exact: true }).waitFor({ timeout: 15000 });
  await page.goto(`${B}/home`);
  await card.getByText('Catering contract').waitFor({ timeout: 15000 });
  if (await card.getByText('Seating plan').count()) throw new Error('still listed after asking again');
  await card.getByRole('link', { name: 'Catering contract' }).click();
  await page.getByRole('region', { name: 'Signatures' }).getByRole('button', { name: 'Send again…' }).waitFor({ timeout: 15000 });
});
await step('what was left as it is says so in Drive, where it can be put back on Home', async () => {
  // “Offer letter” was taken off Home in the step before: its row in Drive → Signatures says so.
  await page.goto(`${B}/drive/signatures`);
  const row = page.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Offer letter' });
  await row.getByText('left as it is ·').waitFor({ timeout: 15000 });
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/sign-left-as-it-is.png` });
  await row.getByRole('button', { name: 'Put Offer letter back on Home' }).click();
  await page.getByText('Back on Home, under “Came back to you”').waitFor({ timeout: 15000 });
  await row.getByText('left as it is ·').waitFor({ state: 'detached', timeout: 15000 });
  await row.getByRole('button', { name: 'Send Offer letter again' }).waitFor(); // still there to send again
  // The same for a rejected approval.
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Stage plan' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId] });
  if ((await api(kim, 'POST', `/approvals/${asked.body.id}/decide`, { decision: 'rejected', comment: 'no ramp' })).status !== 200) throw new Error('decide');
  if ((await api(page, 'POST', `/approvals/${asked.body.id}/let-go`)).status !== 200) throw new Error('let go');
  await page.goto(`${B}/drive/approvals`);
  const arow = page.getByRole('listitem', { name: 'Approval: Stage plan' });
  await arow.getByText('left as it is ·').waitFor({ timeout: 15000 });
  await arow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-left-as-it-is.png` });
  await arow.getByRole('button', { name: 'Put Stage plan back on Home' }).click();
  await arow.getByText('left as it is ·').waitFor({ state: 'detached', timeout: 15000 });
  // Home has both again.
  await page.goto(`${B}/home`);
  const card = page.getByRole('region', { name: 'Came back to you' });
  await card.getByText('Offer letter').waitFor({ timeout: 15000 });
  await card.getByText('Kim Park rejected it: “no ramp”').waitFor();
}, kim);
await step('Drive can leave a returned request as it is too, which takes it off Home', async () => {
  await page.goto(`${B}/drive/approvals`);
  const arow = page.getByRole('listitem', { name: 'Approval: Stage plan' });
  await arow.getByRole('button', { name: 'Leave Stage plan as it is' }).waitFor({ timeout: 15000 });
  await arow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-leave-as-it-is.png` });
  await arow.getByRole('button', { name: 'Leave Stage plan as it is' }).click();
  await page.getByText('“Stage plan” left as it is: off Home').waitFor({ timeout: 15000 });
  await arow.getByText('left as it is ·').waitFor({ timeout: 15000 });
  if (await arow.getByRole('button', { name: 'Leave Stage plan as it is' }).count()) throw new Error('still offered once left');
  await arow.getByRole('button', { name: 'Ask again for approval of Stage plan' }).waitFor(); // still there to ask again
  await page.goto(`${B}/drive/signatures`);
  const row = page.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Offer letter' });
  await row.getByRole('button', { name: 'Leave Offer letter as it is' }).waitFor({ timeout: 15000 });
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/sign-leave-as-it-is.png` });
  await row.getByRole('button', { name: 'Leave Offer letter as it is' }).click();
  await page.getByText('“Offer letter” left as it is: off Home').waitFor({ timeout: 15000 });
  await row.getByText('left as it is ·').waitFor({ timeout: 15000 });
  // One that was signed, or already sent again, isn't offered it.
  const sect = page.getByRole('region', { name: 'Sent for signature' });
  const offered = await sect.getByRole('button', { name: /^Leave .* as it is$/ }).count();
  const open = (await api(page, 'GET', '/signatures')).body.came_back.length;
  if (offered !== open) throw new Error(`offered on ${offered} rows, ${open} are on Home`);
  // Home has neither now.
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: "Today's events" }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(1000);
  if (await page.getByRole('region', { name: 'Came back to you' }).getByText(/Offer letter|Stage plan/).count()) throw new Error('still on Home');
});
await step('Home lists what you are waiting on others for, overdue first, and lets go of each as it is finished', async () => {
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Fire rota' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId], due: day(-40) });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  const d = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Urgent lease' })).body;
  const sent = await api(page, 'POST', '/signatures', { file_id: d.id, signers: ['kim@acme.com'], due: day(-30) });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  await page.goto(`${B}/home`);
  const card = page.getByRole('region', { name: 'Waiting on others' });
  const lines = card.locator('li');
  await lines.filter({ hasText: 'Fire rota' }).getByText(/Kim Park to approve · overdue: /).waitFor({ timeout: 15000 });
  await lines.filter({ hasText: 'Urgent lease' }).getByText(/Kim Park to sign · overdue: /).waitFor();
  const order = await lines.evaluateAll((els) => els.map((li) => li.querySelector('a').textContent));
  if (order[0] !== 'Fire rota' || order[1] !== 'Urgent lease' || order.length !== 6) throw new Error(order.join('|')); // the longest overdue on top; six shown
  // The rest are counted, with the way to them.
  const total = (await api(page, 'GET', '/approvals')).body.counts.pending + (await api(page, 'GET', '/signatures')).body.counts.pending;
  await card.getByText(`and ${total - 6} more in`).waitFor();
  await card.scrollIntoViewIfNeeded();
  const head = await card.locator('h2').evaluate((h) => { const i = h.querySelector('svg').getBoundingClientRect(), b = h.querySelector('button').getBoundingClientRect(); return { h: h.getBoundingClientRect().height, sameLine: Math.abs((i.top + i.bottom) / 2 - (b.top + b.bottom) / 2) < 6 }; });
  if (!head.sameLine || head.h > 32) throw new Error(`the card’s heading is on two lines: ${JSON.stringify(head)}`);
  await page.screenshot({ path: `${SP}/shots/home-waiting-on.png` });
  // Each line has its own Remind; once it has gone the line says so, and offers no second one yet.
  // Kim is out today (approved time off, taken back right after): the lines waiting for her say so, with the day she is back.
  const dayOff = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  if (await card.getByText(/· out/).count()) throw new Error('nobody is out, yet a line says so');
  const off = await api(kim, 'POST', '/time-off', { start_date: dayOff(0), end_date: dayOff(4) });
  if (off.status >= 300 || (await api(page, 'POST', `/time-off/${off.body.id}/decide`, { approve: true })).status >= 300) throw new Error(`time off: ${JSON.stringify(off.body)}`);
  await page.reload();
  await lines.filter({ hasText: 'Fire rota' }).getByText(/Kim Park to approve · overdue: .* · out, back \w{3}, \w{3} \d+$/).waitFor({ timeout: 15000 });
  await lines.filter({ hasText: 'Urgent lease' }).getByText(/Kim Park to sign · overdue: .* · out, back \w{3}, \w{3} \d+$/).waitFor();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/home-waiting-on-away.png` });
  // Drive → Signatures says it too, beside her name on what waits for her.
  await page.goto(`${B}/drive/signatures`);
  const awayRow = page.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Urgent lease' });
  await awayRow.getByText(/waiting for Kim Park \(not opened yet · out, back \w{3}, \w{3} \d+\)/).waitFor({ timeout: 15000 });
  await awayRow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/signatures-sent-away.png` });
  // Signers… says it under her name, next to Change…, where she can be swapped for someone who is in.
  await awayRow.getByRole('button', { name: /Signers/ }).click();
  const record = page.getByRole('dialog', { name: 'Signatures: Urgent lease' });
  await record.getByRole('list', { name: 'Signers' }).getByText(/^Out, back \w{3}, \w{3} \d+$/).waitFor({ timeout: 15000 });
  await record.getByRole('button', { name: 'Change signer Kim Park' }).waitFor();
  await page.screenshot({ path: `${SP}/shots/signatures-signers-away.png` });
  await record.getByRole('button', { name: 'Close' }).first().click();
  await page.goto(`${B}/home`);
  await lines.filter({ hasText: 'Fire rota' }).waitFor({ timeout: 15000 });
  if ((await api(kim, 'DELETE', `/time-off/${off.body.id}`)).status >= 300) throw new Error('taking the time off back');
  await page.reload();
  await lines.filter({ hasText: 'Fire rota' }).waitFor({ timeout: 15000 });
  if (await card.getByText(/· out/).count()) throw new Error('she is back, yet the line still says she is out');
  const rota = lines.filter({ hasText: 'Fire rota' }), lease = lines.filter({ hasText: 'Urgent lease' });
  await rota.getByRole('button', { name: 'Remind about Fire rota' }).click();
  await page.getByText('Reminded Kim Park', { exact: true }).waitFor({ timeout: 15000 });
  await rota.getByText('reminded today').waitFor({ timeout: 15000 });
  if (await rota.getByRole('button', { name: 'Remind about Fire rota' }).count()) throw new Error('offered again the same day');
  await lease.getByRole('button', { name: 'Remind about Urgent lease' }).click();
  await lease.getByText(/^reminded \d/).waitFor({ timeout: 15000 });
  const fits = await card.evaluate((c) => { const r = c.getBoundingClientRect(); return [...c.querySelectorAll('li > *')].every((e) => e.getBoundingClientRect().right <= r.right + 1); });
  if (!fits) throw new Error('a line runs past the card');
  await page.screenshot({ path: `${SP}/shots/home-waiting-on-reminded.png` });
  // Remind all, from the card: everyone still to approve or sign, within the usual limits; asked again at once, nobody is told twice.
  await card.getByRole('button', { name: 'Remind everyone you are waiting on' }).click();
  await page.getByText(/^Reminded (Bo Lind and )?Kim Park about \d+ requests?$/).waitFor({ timeout: 15000 }); // who, each once, not only how many
  await page.screenshot({ path: `${SP}/shots/home-reminded-who.png` });
  await until(async () => { const t = (await api(kim, 'GET', '/notifications')).body.items.map((n) => n.title); return t.includes('Olivia Owner is waiting for your approval of “Fire rota”') && t.some((x) => /^Reminder: Olivia Owner is waiting for you to sign “Urgent lease”/.test(x)); });
  await card.getByRole('button', { name: 'Remind everyone you are waiting on' }).click();
  await page.getByText('Everyone was reminded a short while ago').waitFor({ timeout: 15000 });
  // Kim approves one: it leaves the card without a reload, and the next moves up.
  if ((await api(kim, 'POST', `/approvals/${asked.body.id}/decide`, { decision: 'approved' })).status !== 200) throw new Error('decide');
  await lines.filter({ hasText: 'Fire rota' }).waitFor({ state: 'detached', timeout: 15000 });
  await until(async () => (await lines.first().locator('a').textContent()) === 'Urgent lease');
  await card.getByText(`and ${total - 7} more in`).waitFor({ timeout: 15000 });
  // Its name opens the document. Kim, who asked for nothing, has no such card.
  await lines.first().getByRole('link', { name: 'Urgent lease' }).click();
  await page.getByRole('region', { name: 'Signatures' }).getByText(/Out for signature/).waitFor({ timeout: 15000 });
  await kim.goto(`${B}/home`);
  await kim.getByRole('region', { name: "Today's events" }).waitFor({ timeout: 15000 });
  await kim.waitForTimeout(1000);
  if (await kim.getByRole('region', { name: 'Waiting on others' }).count()) throw new Error('Kim has the card with nothing asked');
  // Drive → Signatures, narrowed to Waiting, is in the same order and says so; All stays newest first.
  await page.goto(`${B}/drive/signatures`);
  const sentBox = page.getByRole('region', { name: 'Sent for signature' });
  const titles = () => sentBox.locator('.approval-list > li a').evaluateAll((as) => as.map((a) => a.textContent));
  await until(async () => (await titles()).length > 2);
  const before = await titles();
  await sentBox.getByRole('button', { name: /^Waiting \d+/ }).click();
  await sentBox.getByText('most pressing first').waitFor({ timeout: 15000 });
  await until(async () => { const t = await titles(); return t[0] === 'Urgent lease' && t[1] === 'Late addendum'; }); // the two overdue ones, longest overdue first
  await page.screenshot({ path: `${SP}/shots/signatures-pressing.png` });
  if (before[1] === 'Late addendum') throw new Error('All was already in that order, so this shows nothing');
});
await step('with more than six waiting for you, Home counts the rest and says where they are', async () => {
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  // Olivia asks Kim for approvals and signatures until Kim has eight of each waiting.
  for (let i = 0; (await api(kim, 'GET', '/approvals')).body.waiting.length < 8 && i < 10; i++) {
    const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: `Stock count ${i + 1}` })).body;
    await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
    if ((await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId] })).status !== 201) throw new Error('ask');
  }
  for (let i = 0; (await api(kim, 'GET', '/signatures')).body.waiting.length < 8 && i < 10; i++) {
    const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: `Delivery note ${i + 1}` })).body;
    if ((await api(page, 'POST', '/signatures', { file_id: f.id, signers: ['kim@acme.com'] })).status >= 300) throw new Error('send');
  }
  const toApprove = (await api(kim, 'GET', '/approvals')).body.waiting.length, toSign = (await api(kim, 'GET', '/signatures')).body.waiting.length;
  if (toApprove < 8 || toSign < 8) throw new Error(`${toApprove} to approve, ${toSign} to sign`);
  // Two of them were asked days ago (set in the database: the run itself is minutes old).
  {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 });
    const a = db.prepare("UPDATE approvals SET created_at = ? WHERE file_id = (SELECT id FROM files WHERE name = 'Stock count 1')").run(Date.now() - 3.2 * 864e5);
    const s = db.prepare("UPDATE sign_requests SET created_at = ? WHERE title = 'Delivery note 1' AND status = 'pending'").run(Date.now() - 5.2 * 864e5);
    db.close();
    if (a.changes !== 1 || s.changes !== 1) throw new Error(`backdated ${a.changes} and ${s.changes}`);
  }
  await kim.goto(`${B}/home`);
  const approve = kim.getByRole('region', { name: 'Waiting for your approval' }), sign = kim.getByRole('region', { name: 'Waiting for your signature' });
  await approve.getByText(`and ${toApprove - 6} more in`).waitFor({ timeout: 15000 });
  await sign.getByText(`and ${toSign - 6} more in`).waitFor({ timeout: 15000 });
  if ((await approve.locator('li').count()) !== 6 || (await sign.locator('li').count()) !== 6) throw new Error('not six lines each');
  // With no needed-by day the longest waiting come first, so the newest are the ones counted as “more”.
  const shown = await approve.locator('li a').evaluateAll((as) => as.map((a) => a.textContent)).then((t) => t.filter((n) => n.startsWith('Stock count')));
  if (shown[0] !== 'Stock count 1' || shown.join() !== [...shown].sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).join()) throw new Error(`order: ${shown.join(', ')}`);
  const notes = await sign.locator('li a').evaluateAll((as) => as.map((a) => a.textContent)).then((t) => t.filter((n) => n.startsWith('Delivery note')));
  if (notes.length > 1 && notes[0] !== 'Delivery note 1') throw new Error(`order: ${notes.join(', ')}`);
  // Without a needed-by day, a line says how long it has waited once that is two days or more; a fresh one says nothing.
  await approve.locator('li', { hasText: 'Stock count 1' }).getByText('Olivia Owner · waiting 3 days').waitFor();
  await sign.locator('li', { hasText: 'Delivery note 1' }).getByText('Olivia Owner · waiting 5 days').waitFor();
  if (await approve.locator('li', { hasText: 'Stock count 2' }).getByText(/waiting/).count()) throw new Error('a request from today says it has waited');
  if (await sign.locator('li', { hasText: 'Urgent lease' }).getByText(/waiting \d/).count()) throw new Error('one with a day says both');
  await sign.scrollIntoViewIfNeeded();
  await kim.screenshot({ path: `${SP}/shots/home-waiting-for-you-more.png` });
  // Olivia's side says the same on “Waiting on others”.
  await page.goto(`${B}/home`);
  const mine = page.getByRole('region', { name: 'Waiting on others' });
  await mine.locator('li', { hasText: 'Delivery note 1' }).getByText('Kim Park to sign · waiting 5 days').waitFor({ timeout: 15000 });
  await mine.locator('li', { hasText: 'Stock count 1' }).getByText('Kim Park to approve · waiting 3 days').waitFor();
  await mine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/home-waiting-on-days.png` });
  // Drive → Signatures says it on the row too (a waiting row had no date at all); a fresh one, or one with a day, doesn't.
  await page.goto(`${B}/drive/signatures`);
  const sentRows = page.getByRole('region', { name: 'Sent for signature' }).locator('.approval-list > li');
  await sentRows.filter({ hasText: 'Delivery note 1' }).getByText(/waiting for Kim Park \(.*\) · waiting 5 days$/).waitFor({ timeout: 15000 });
  if (await sentRows.filter({ hasText: 'Delivery note 2' }).getByText(/· waiting \d/).count()) throw new Error('sent today, yet it says how long');
  if (await sentRows.filter({ hasText: 'Late addendum' }).getByText(/· waiting \d/).count()) throw new Error('one with a day says both');
  await sentRows.filter({ hasText: 'Delivery note 1' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/signatures-waiting-days.png` });
  await sign.getByRole('link', { name: 'Signatures', exact: true }).click();
  await kim.getByRole('region', { name: 'Waiting for your signature' }).getByText('Delivery note 1').waitFor({ timeout: 15000 });
  await kim.goto(`${B}/home`);
  await approve.getByRole('link', { name: 'Approvals', exact: true }).click();
  await kim.getByRole('heading', { name: 'Approvals' }).waitFor({ timeout: 15000 });
  await kim.getByText('Stock count 1', { exact: true }).first().waitFor({ timeout: 15000 });
}, kim);
if (errors.length) { failed++; console.log('FAIL page errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `${failed} failed` : 'all passed');
await browser.close();
