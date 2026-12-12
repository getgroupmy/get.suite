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
  catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0], (String(e.stack).match(/[\w-]+\.mjs:\d+/g) || []).slice(0, 2).join(' ')); await p.screenshot({ path: `${SP}/shots/fail-${name.replace(/\W+/g, '_')}.png` }); }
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
let doc, kim;
const banner = (p) => p.getByRole('region', { name: 'Approval' });
await step('a shared document', async () => {
  const kimId = (await api(page, 'POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' })).body.id;
  doc = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Supplier contract' })).body;
  await api(page, 'PUT', `/files/${doc.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
});
await step('ask for approval from the document', async () => {
  await page.goto(`${B}/docs/${doc.id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Request approval…' }).click();
  const d = page.getByRole('dialog', { name: /Request approval/ });
  await d.getByRole('list', { name: 'Reviewers' }).getByLabel(/Kim Park/).check();
  await d.getByLabel('Message (optional)').fill('Please check clause 4');
  await d.getByRole('button', { name: 'Send request' }).click();
  await banner(page).getByText('Waiting for approval').waitFor();
  await banner(page).getByText('0 of 1 approved').waitFor();
});
await step('the reviewer is notified and approves from the banner', async () => {
  kim = await mk('kim'); await signIn(kim, 'kim@acme.com');
  await kim.goto(`${B}/drive`);
  await kim.getByRole('link', { name: /Approvals/ }).getByLabel('1 waiting for you').waitFor();
  await kim.goto(`${B}/home`);
  await kim.getByRole('region', { name: 'Waiting for your approval' }).getByText('Supplier contract').waitFor();
  await kim.getByRole('button', { name: /Notifications, \d+ new/ }).click();
  await kim.getByText('Olivia Owner asked you to approve “Supplier contract”').click();
  await kim.waitForURL(/\/docs\//);
  await banner(kim).getByText('Olivia Owner asked you to approve this').waitFor();
  await banner(kim).getByText('“Please check clause 4”').waitFor();
  await banner(kim).getByLabel('Comment (optional)').fill('Looks good');
  await banner(kim).getByRole('button', { name: '✓ Approve' }).click();
  await banner(kim).getByText('✓ Approved').waitFor();
});
await step('the owner sees it approved, live', async () => {
  await banner(page).getByText('✓ Approved').waitFor();
  await banner(page).getByRole('button', { name: 'Details' }).click();
  await banner(page).getByText('“Looks good”').waitFor();
});
await step('Drive → Approvals lists it', async () => {
  await page.goto(`${B}/drive/approvals`);
  const row = page.getByRole('listitem', { name: 'Approval: Supplier contract' });
  await row.getByText('Approved', { exact: true }).first().waitFor();
});
await step('an edit afterwards is flagged', async () => {
  await page.goto(`${B}/docs/${doc.id}`);
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('Clause 5 added.');
  await page.getByText('All changes saved').waitFor();
  await until(async () => (await api(page, 'GET', `/approvals/file/${doc.id}`)).body.current.changed_since, 15000);
  await page.reload();
  await banner(page).getByText(/changed since it was approved/).waitFor();
  // Whoever asked sends it round again from the banner, with the same reviewer and note.
  await banner(page).getByRole('button', { name: 'Ask again' }).click();
  await page.getByText('Asked Kim Park again', { exact: true }).waitFor({ timeout: 15000 });
  await banner(page).getByText('Waiting for approval').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-asked-again.png` });
  const againId = (await api(page, 'GET', `/approvals/file/${doc.id}`)).body.current;
  if (againId.message !== 'Please check clause 4' || againId.reviewers.length !== 1) throw new Error(JSON.stringify(againId));
  // (Kim approves it and Olivia edits once more, for the label below.)
  await api(kim, 'POST', `/approvals/${againId.id}/decide`, { decision: 'approved' });
  await page.locator('.ProseMirror').click();
  await page.keyboard.type(' And 6.');
  await page.getByText('All changes saved').waitFor();
  await until(async () => (await api(page, 'GET', `/approvals/file/${doc.id}`)).body.current.changed_since, 15000);
  // My Drive says so beside its name.
  await page.goto(`${B}/drive`);
  await page.locator('.files tbody tr', { hasText: 'Supplier contract' }).locator('.file-approval', { hasText: /^Approved, changed since$/ }).waitFor({ timeout: 15000 });
});
await step('whoever asked reminds the reviewer from Drive → Approvals: she is told, and the row says so until tomorrow', async () => {
  await api(page, 'POST', '/approvals', { file_id: doc.id, reviewers: [(await api(kim, 'GET', '/auth/me')).body.user.id], message: 'second look' });
  await page.goto(`${B}/drive/approvals`);
  const mineRow = page.getByRole('listitem', { name: 'Approval: Supplier contract' }).first();
  await mineRow.getByRole('button', { name: 'Remind the reviewers of Supplier contract' }).click();
  await page.getByText('Reminded Kim Park', { exact: true }).waitFor({ timeout: 15000 });
  await mineRow.getByText('· reminded today').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-reminded.png` });
  // She moves the day it's needed by from the same row: the row says so, and Kim is told.
  const day = new Date(Date.now() + 864e5); const tomorrow = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  await mineRow.getByLabel('Needed by, for Supplier contract').fill(tomorrow);
  await page.getByText('Needed-by day changed · Kim Park told', { exact: true }).waitFor({ timeout: 15000 });
  await mineRow.getByText('needed by tomorrow').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-due-moved.png` });
  if (!(await api(kim, 'GET', '/notifications')).body.items.some((n) => /^Olivia Owner now needs your approval of “Supplier contract” by [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}( \d{4})?$/.test(n.title))) throw new Error('Kim was not told about the new day');
  // The bell says days in words.
  await kim.goto(`${B}/drive/approvals`);
  await kim.getByRole('button', { name: /Notifications/ }).first().click();
  await kim.getByText(/now needs your approval of “Supplier contract” by [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}/).first().waitFor({ timeout: 15000 });
  await kim.keyboard.press('Escape');
  // Not offered again today.
  if (await mineRow.getByRole('button', { name: 'Remind the reviewers of Supplier contract' }).count()) throw new Error('Remind is still offered');
  // Kim's bell has it.
  await kim.goto(`${B}/drive/approvals`);
  await kim.getByRole('button', { name: /Notifications/ }).first().click();
  await kim.getByText('is waiting for your approval of “Supplier contract”').first().waitFor({ timeout: 15000 });
  await kim.keyboard.press('Escape');
  // The file's activity says who was reminded (it used to read as a rejection).
  const acts = (await api(page, 'GET', `/files/${doc.id}/activity`)).body;
  if (!JSON.stringify(acts).includes('"reminded":["Kim Park"]')) throw new Error(JSON.stringify(acts).slice(0, 400));
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Supplier contract' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await page.getByText('Olivia Owner reminded Kim Park to approve', { exact: false }).first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-reminded-activity.png` });
  await page.keyboard.press('Escape');
});
await step('one needed by a day that has passed is marked overdue and comes first, in Drive → Approvals and on Home; the reviewer is not told about her own reminder', async () => {
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const day = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  for (const [name, due] of [['Late rota', day(-3)], ['Next rota', day(1)]]) {
    const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name })).body;
    await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
    const r = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId], due });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  }
  await kim.goto(`${B}/drive/approvals`);
  const rows = kim.locator('.approval-row');
  await rows.first().locator('.approval-late').waitFor({ timeout: 15000 });
  const firstText = await rows.first().innerText();
  if (!/Late rota/.test(firstText) || !/overdue: was needed by /.test(firstText)) throw new Error(firstText);
  await rows.nth(1).getByText('needed by tomorrow').waitFor();
  if (await kim.getByText('reminded today').count()) throw new Error('the reviewer is shown her own reminder');
  if (await rows.nth(1).locator('.approval-late').count()) throw new Error('tomorrow is marked late');
  await kim.screenshot({ path: `${SP}/shots/approval-overdue.png` });
  await kim.goto(`${B}/home`);
  const card = kim.getByRole('region', { name: 'Waiting for your approval' });
  await card.locator('.approval-late', { hasText: /^overdue: / }).waitFor({ timeout: 15000 });
  await card.getByText('by tomorrow').first().waitFor();
  await card.screenshot({ path: `${SP}/shots/approval-overdue-home.png` });
  // The banner at the top of the file says it too.
  await card.getByRole('link', { name: 'Late rota' }).click();
  await banner(kim).locator('.approval-late', { hasText: /^overdue: was needed by / }).waitFor({ timeout: 15000 });
  // Approve and Reject share the comment's line in the banner.
  const ys = await Promise.all(['✓ Approve', '✕ Reject'].map(async (n) => { const b = await banner(kim).getByRole('button', { name: n }).boundingBox(); return Math.round(b.y); }));
  if (Math.abs(ys[0] - ys[1]) > 4) throw new Error(`Approve at ${ys[0]}px, Reject at ${ys[1]}px`);
  await kim.screenshot({ path: `${SP}/shots/approval-overdue-banner.png` });
  // Decided, they leave the list for the next step.
  for (const a of (await api(kim, 'GET', '/approvals')).body.waiting.filter((x) => /rota/.test(x.file.name))) await api(kim, 'POST', `/approvals/${a.id}/decide`, { decision: 'approved' });
});
await step('asking someone who cannot open the file yet: the window says so and offers to share it to view and send', async () => {
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Unshared plan' })).body;
  await page.goto(`${B}/docs/${f.id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Request approval…' }).click();
  const d = page.getByRole('dialog', { name: /Request approval/ });
  await d.getByRole('list', { name: 'Reviewers' }).getByLabel(/Kim Park/).check();
  await d.getByRole('button', { name: 'Send request' }).click();
  await d.getByRole('alert').getByText('Kim Park can’t open this file yet.').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-cant-open.png` });
  if ((await api(page, 'GET', `/approvals/file/${f.id}`)).body.current) throw new Error('asked before she could open it');
  await d.getByRole('button', { name: 'Share to view and send' }).click();
  await page.getByText('Asked 1 person to approve “Unshared plan” · shared with Kim Park to view', { exact: true }).waitFor({ timeout: 15000 });
  const shares = (await api(page, 'GET', `/files/${f.id}/shares`)).body;
  if (shares.length !== 1 || shares[0].name !== 'Kim Park' || shares[0].role !== 'viewer') throw new Error(JSON.stringify(shares));
  const mine = (await api(kim, 'GET', '/approvals')).body.waiting.find((x) => x.file.name === 'Unshared plan');
  if (!mine) throw new Error('not waiting for Kim');
  await api(kim, 'POST', `/approvals/${mine.id}/decide`, { decision: 'approved' });
});
await step('an uploaded file (not a document) opens in its preview from Drive → Approvals, and is approved there', async () => {
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const f = await page.evaluate(async () => (await fetch('/api/files/upload?name=signed-terms.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'Terms as signed.\n' })).json());
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const r = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId], message: 'as signed?' });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  await kim.goto(`${B}/drive/approvals`);
  await kim.getByRole('listitem', { name: 'Approval: signed-terms.txt' }).getByRole('button', { name: 'signed-terms.txt' }).click();
  const d = kim.getByRole('dialog');
  await d.getByText('Terms as signed.').first().waitFor({ timeout: 15000 });
  await d.getByRole('region', { name: 'Approval' }).getByText('Olivia Owner asked you to approve this').waitFor({ timeout: 15000 });
  await kim.screenshot({ path: `${SP}/shots/approval-in-preview.png` });
  await d.getByLabel('Comment (optional)').fill('matches the paper copy');
  await d.getByRole('button', { name: '✓ Approve' }).click();
  await d.getByText('✓ Approved').waitFor({ timeout: 15000 });
  await until(async () => (await api(page, 'GET', `/approvals/file/${f.id}`)).body.current.status === 'approved', 15000);
  // Olivia's My Drive says where each file stands.
  await page.goto(`${B}/drive`);
  const tr = (name) => page.locator('.files tbody tr', { hasText: name });
  await tr('signed-terms.txt').locator('.file-approval', { hasText: /^Approved$/ }).waitFor({ timeout: 15000 });
  await tr('Supplier contract').locator('.file-approval', { hasText: /^Waiting for approval$/ }).waitFor();
  await page.screenshot({ path: `${SP}/shots/approval-in-list.png` });
  // Search narrows to what is waiting for approval.
  await page.goto(`${B}/drive/search?q=`);
  await page.getByLabel('Approval', { exact: true }).selectOption({ label: 'Waiting for approval' });
  await until(async () => (await page.locator('tbody tr .name-main').allTextContents()).join('|') === 'Supplier contract', 15000);
  if (!page.url().includes('approval=pending')) throw new Error(page.url());
  await page.screenshot({ path: `${SP}/shots/approval-search-filter.png` });
  // Her notification about it leads to the same preview.
  const n = (await api(kim, 'GET', '/notifications')).body.items.find((x) => x.title === 'Olivia Owner asked you to approve “signed-terms.txt”');
  if (n?.link !== `/drive?preview=${f.id}`) throw new Error(JSON.stringify(n));
});
await step('several files picked in Drive go for approval together: one window, one note, each file its own request', async () => {
  for (const name of ['Batch A', 'Batch B']) await api(page, 'POST', '/files/new', { kind: 'doc', name });
  await page.goto(`${B}/drive`);
  for (const name of ['Batch A', 'Batch B']) await page.getByLabel(`Select ${name}`, { exact: true }).check();
  await page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Request approval…' }).click();
  const d = page.getByRole('dialog', { name: 'Request approval: 2 files' });
  await d.getByText('Batch A and Batch B').waitFor();
  await d.getByRole('list', { name: 'Reviewers' }).getByLabel(/Kim Park/).check();
  await d.getByLabel('Message (optional)').fill('both for Monday');
  await d.getByRole('button', { name: 'Send request' }).click();
  // Kim can't open either yet: nothing is sent until it is shared.
  await d.getByRole('alert').getByText('Kim Park can’t open these files yet.').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-many.png` });
  if ((await api(kim, 'GET', '/approvals')).body.waiting.some((x) => /^Batch/.test(x.file.name))) throw new Error('sent before sharing');
  await d.getByRole('button', { name: 'Share to view and send' }).click();
  await page.getByText('Asked 1 person to approve 2 files · shared with Kim Park to view', { exact: true }).waitFor({ timeout: 15000 });
  // The list says both are waiting, and the selection is cleared.
  for (const name of ['Batch A', 'Batch B']) await page.locator('.files tbody tr', { hasText: name }).locator('.file-approval', { hasText: 'Waiting for approval' }).waitFor({ timeout: 15000 });
  if (await page.getByRole('toolbar', { name: 'Selected files' }).count()) throw new Error('still selected');
  const waiting = (await api(kim, 'GET', '/approvals')).body.waiting.filter((x) => /^Batch/.test(x.file.name));
  if (waiting.length !== 2 || waiting.some((x) => x.message !== 'both for Monday')) throw new Error(JSON.stringify(waiting.map((x) => [x.file.name, x.message])));
  for (const a of waiting) await api(kim, 'POST', `/approvals/${a.id}/decide`, { decision: 'approved' });
});
await step('a rejection from Drive → Approvals', async () => {
  await kim.goto(`${B}/drive/approvals`);
  const row = kim.getByRole('listitem', { name: 'Approval: Supplier contract' });
  await row.getByLabel('Comment (optional)').fill('Clause 5 is wrong');
  await row.getByRole('button', { name: '✕ Reject' }).click();
  await kim.getByText('Nothing to approve.').waitFor();
  await page.goto(`${B}/docs/${doc.id}`);
  await banner(page).getByText('✕ Rejected').waitFor();
  // My Drive says Rejected, in the list and on the tile in grid view.
  await page.goto(`${B}/drive`);
  // Its Details keep the whole story: rejected now, withdrawn or approved before, with each comment.
  await page.getByRole('button', { name: 'Actions for Supplier contract' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const hist = page.getByRole('region', { name: 'Approvals' });
  await hist.getByText('Kim Park rejected it: “Clause 5 is wrong”').waitFor({ timeout: 15000 });
  await hist.getByText('Kim Park approved it: “Looks good”').waitFor();
  const pills = await hist.locator('.pill').allTextContents();
  if (pills[0] !== 'Rejected' || pills.at(-1) !== 'Approved') throw new Error(pills.join('|'));
  await hist.scrollIntoViewIfNeeded();
  // The activity under it says the moved day in words, not as 2026-12-12.
  await page.getByText(/Olivia Owner now needs it approved by [A-Z][a-z]{2},? /).first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-history.png` });
  await page.keyboard.press('Escape');
  await page.locator('.files tbody tr', { hasText: 'Supplier contract' }).locator('.file-approval', { hasText: /^Rejected$/ }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Grid' }).click();
  await page.locator('.tile-face', { hasText: 'Supplier contract' }).locator('.file-approval', { hasText: /^Rejected$/ }).waitFor({ timeout: 15000 });
  await page.locator('.tile-face', { hasText: 'signed-terms.txt' }).locator('.file-approval', { hasText: /^Approved$/ }).waitFor();
  await page.screenshot({ path: `${SP}/shots/approval-in-grid.png` });
  await page.getByRole('button', { name: 'List' }).click();
});
await step('what you asked for can be narrowed to Waiting, Approved or Rejected, each with its count', async () => {
  // One more that is still waiting, so there is some of each.
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  const dayAt = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const pressing = [];
  for (const [name, due] of [['Pressing soon', dayAt(2)], ['Pressing late', dayAt(-5)]]) { // two with a day, asked before the one without
    const pf = (await api(page, 'POST', '/files/new', { kind: 'doc', name })).body;
    await api(page, 'PUT', `/files/${pf.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
    const r = await api(page, 'POST', '/approvals', { file_id: pf.id, reviewers: [kimId], due });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    pressing.push(r.body.id);
  }
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Price list' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId] });
  if (asked.status >= 300) throw new Error(`could not ask: ${asked.status} ${JSON.stringify(asked.body)}`);
  await page.goto(`${B}/drive/approvals`);
  const { counts } = (await api(page, 'GET', '/approvals')).body;
  if (!counts.pending || !counts.approved || !counts.rejected) throw new Error(JSON.stringify(counts));
  const seg = page.getByRole('group', { name: 'Show requests you asked for' });
  const mine = page.locator('.approval-list').last().locator('.approval-row');
  const pills = () => mine.locator('.approval-file + .pill').allTextContents();
  const total = counts.pending + counts.approved + counts.rejected;
  await seg.getByRole('button', { name: `All ${total}`, pressed: true }).waitFor();
  await until(async () => (await mine.count()) === total);
  for (const [label, n, text] of [['Rejected', counts.rejected, 'Rejected'], ['Approved', counts.approved, 'Approved'], ['Waiting', counts.pending, 'Waiting for approval']]) {
    await seg.getByRole('button', { name: `${label} ${n}` }).click();
    await seg.getByRole('button', { name: `${label} ${n}`, pressed: true }).waitFor();
    await until(async () => { const l = await pills(); return l.length === n && l.every((t) => t === text); });
    if (label === 'Rejected') await mine.filter({ hasText: 'Supplier contract' }).waitFor();
  }
  // Waiting is in order of urgency, and says so: the overdue one leads, then the one with a day, then the one without; All stays newest first.
  await page.getByText('most pressing first').waitFor();
  const names = () => mine.locator('.approval-file').allTextContents();
  const waitingNames = await names();
  if (waitingNames.join('|') !== 'Pressing late|Pressing soon|Price list') throw new Error(waitingNames.join('|'));
  await page.screenshot({ path: `${SP}/shots/approvals-narrowed.png` });
  await seg.getByRole('button', { name: `All ${total}` }).click();
  await until(async () => (await names())[0] === 'Price list');
  if (await page.getByText('most pressing first').count()) throw new Error('said of the whole list too');
  await seg.getByRole('button', { name: `Waiting ${counts.pending}` }).click();
  await until(async () => (await names())[0] === 'Pressing late');
  for (const pid of pressing) if ((await api(page, 'POST', `/approvals/${pid}/cancel`)).status !== 200) throw new Error('withdraw'); // the steps after this one expect only Price list to wait
  // What waits for the reviewer is not narrowed, and with nothing asked for there is nothing to choose.
  await kim.goto(`${B}/drive/approvals`);
  await kim.getByRole('heading', { name: 'You asked' }).waitFor();
  if (await kim.getByRole('group', { name: 'Show requests you asked for' }).count()) throw new Error('Kim asked for nothing but is offered a choice');
});
await step('a file put in the Trash leaves both people’s approval lists at once, and comes back when it is restored', async () => {
  await kim.goto(`${B}/drive/approvals`);
  const hers = kim.getByRole('listitem', { name: 'Approval: Price list' });
  await hers.waitFor({ timeout: 15000 });
  await page.goto(`${B}/drive/approvals`);
  const seg = page.getByRole('group', { name: 'Show requests you asked for' });
  const before = (await api(page, 'GET', '/approvals')).body.counts.pending;
  await seg.getByRole('button', { name: `Waiting ${before}` }).waitFor();
  const asked = (await api(page, 'GET', '/approvals')).body.requested.find((a) => a.file.name === 'Price list');
  const f = asked.file;
  await api(page, 'PATCH', `/files/${f.id}`, { trashed: true });
  await hers.waitFor({ state: 'detached', timeout: 15000 }); // no reload: it goes live
  await seg.getByRole('button', { name: `Waiting ${before - 1}` }).waitFor({ timeout: 15000 });
  if (await page.getByRole('listitem', { name: 'Approval: Price list' }).count()) throw new Error('still listed for whoever asked');
  await api(page, 'PATCH', `/files/${f.id}`, { trashed: false });
  await hers.waitFor({ timeout: 15000 });
  await seg.getByRole('button', { name: `Waiting ${before}` }).waitFor({ timeout: 15000 });
  // The same when the folder it is in goes to the Trash.
  const folder = (await api(page, 'POST', '/files/folder', { name: 'Old prices' })).body;
  await api(page, 'PATCH', `/files/${f.id}`, { parent_id: folder.id });
  await hers.waitFor();
  await api(page, 'PATCH', `/files/${folder.id}`, { trashed: true });
  await seg.getByRole('button', { name: `Waiting ${before - 1}` }).waitFor({ timeout: 15000 });
  // Kim's page still shows it (she isn't in the folder, so isn't told live): deciding from there is refused, with why, and so are reminders.
  if (!(await hers.count())) throw new Error('her page was told after all');
  const no = await api(kim, 'POST', `/approvals/${asked.id}/decide`, { decision: 'approved' });
  if (no.status !== 400 || !/in the Trash for now, so it can’t be approved or rejected/.test(no.body.error)) throw new Error(JSON.stringify(no));
  const noRemind = await api(page, 'POST', `/approvals/${asked.id}/remind`);
  if (noRemind.status !== 400 || !/in the Trash/.test(noRemind.body.error)) throw new Error(JSON.stringify(noRemind));
  await kim.reload(); // on her next look it is gone
  await kim.getByText('Nothing to approve.').waitFor({ timeout: 15000 });
  await api(page, 'PATCH', `/files/${folder.id}`, { trashed: false });
  await kim.reload();
  await hers.waitFor({ timeout: 15000 });
});
await step('an approved file that goes to the Trash and back is still just Approved, not “changed since”', async () => {
  await page.goto(`${B}/drive`);
  const pill = page.locator('.files tbody tr', { hasText: 'signed-terms.txt' }).locator('.file-approval');
  await pill.filter({ hasText: /^Approved$/ }).waitFor({ timeout: 15000 });
  const f = (await api(page, 'GET', '/files?view=search&q=signed-terms')).body.find((x) => x.name === 'signed-terms.txt');
  await new Promise((r) => setTimeout(r, 1100)); // so the Trash stamps it later than the approval
  await api(page, 'PATCH', `/files/${f.id}`, { trashed: true });
  await page.locator('.files tbody tr', { hasText: 'signed-terms.txt' }).waitFor({ state: 'detached', timeout: 15000 });
  await api(page, 'PATCH', `/files/${f.id}`, { trashed: false });
  await pill.waitFor({ timeout: 15000 });
  const text = await pill.textContent();
  if (text !== 'Approved') throw new Error(text);
  await page.goto(`${B}/drive?preview=${f.id}`);
  await banner(page).getByText('Approved').first().waitFor({ timeout: 15000 });
  if (await banner(page).getByText(/changed since/i).count()) throw new Error('the banner says it changed');
});
await step('whoever asked swaps a reviewer who has not decided for a colleague: it leaves one list and joins the other', async () => {
  const bo = (await api(page, 'POST', '/users', { local: 'bo', domain: 'acme.com', name: 'Bo Lind', password: 'password123' })).body;
  if (!bo.id) throw new Error(JSON.stringify(bo));
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Holiday rota' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId], message: 'before Friday' });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  await kim.goto(`${B}/drive/approvals`);
  const hers = kim.getByRole('listitem', { name: 'Approval: Holiday rota' });
  await hers.waitFor({ timeout: 15000 });
  await page.goto(`${B}/drive/approvals`);
  const mine = page.getByRole('listitem', { name: 'Approval: Holiday rota' });
  await mine.getByRole('button', { name: 'Change a reviewer of Holiday rota' }).click();
  const dlg = page.getByRole('dialog', { name: 'Change a reviewer: Holiday rota' });
  await dlg.getByLabel('Ask').selectOption({ label: 'Bo Lind' });
  const head = await dlg.getByRole('heading', { name: /Change a reviewer/ }).evaluate((h) => getComputedStyle(h).textTransform);
  if (head !== 'none') throw new Error(`the window's title is ${head}`); // the list's section-heading style must not reach into it
  await page.screenshot({ path: `${SP}/shots/approval-change-reviewer.png` });
  await dlg.getByRole('button', { name: 'Change', exact: true }).click();
  // Bo can't open it yet: said, nothing changes, and it offers to share it with him to view.
  await dlg.getByRole('alert').getByText('Bo Lind can’t open this file yet. Share it with them to view, and ask them?').waitFor({ timeout: 15000 });
  if ((await api(page, 'GET', `/approvals/file/${f.id}`)).body.current?.reviewers?.[0]?.name === 'Bo Lind') throw new Error('changed before it was shared');
  await page.screenshot({ path: `${SP}/shots/approval-change-share.png` });
  await dlg.getByRole('button', { name: 'Share to view and change' }).click();
  await page.getByText('Bo Lind reviews it instead · shared with them to view').waitFor({ timeout: 15000 });
  const shares = (await api(page, 'GET', `/files/${f.id}/shares`)).body.map((s) => `${s.user_id === bo.id ? 'bo' : s.user_id === kimId ? 'kim' : '?'}:${s.role}`).sort();
  if (shares.join() !== 'bo:viewer,kim:viewer') throw new Error(shares.join()); // Kim keeps her access; Bo can view
  await mine.getByText('Bo Lind').waitFor({ timeout: 15000 });
  if (await mine.getByText('Kim Park').count()) throw new Error('Kim is still shown as a reviewer');
  await page.screenshot({ path: `${SP}/shots/approval-reviewer-changed.png` });
  // Kim's list lets go of it without a reload, and she is told who reviews instead; Bo finds it waiting.
  await hers.waitFor({ state: 'detached', timeout: 15000 });
  await until(async () => (await api(kim, 'GET', '/notifications')).body.items.some((n) => n.title === 'Olivia Owner no longer needs your approval of “Holiday rota”' && n.body === 'Bo Lind reviews it instead'));
  const boPage = await mk('bo');
  await signIn(boPage, 'bo@acme.com');
  await boPage.goto(`${B}/drive/approvals`);
  await boPage.getByRole('listitem', { name: 'Approval: Holiday rota' }).getByText('“before Friday”').waitFor({ timeout: 15000 });
  await boPage.context().close();
}, kim);
await step('from the document itself, whoever asked reminds the reviewer and then hands it to a colleague: the reviewer’s open copy follows', async () => {
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const boId = dir.find((u) => u.name === 'Bo Lind').id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Venue booking' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [kimId, boId].map((user_id) => ({ user_id, role: 'viewer' })) });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId] });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  await kim.goto(`${B}/docs/${f.id}`);
  const hers = kim.getByRole('region', { name: 'Approval' });
  await hers.getByText('Olivia Owner asked you to approve this').waitFor({ timeout: 15000 });
  if (await hers.getByRole('button', { name: /Remind|Change a reviewer/ }).count()) throw new Error('the reviewer is offered the sender’s buttons');
  await page.goto(`${B}/docs/${f.id}`);
  const banner = page.getByRole('region', { name: 'Approval' });
  await banner.getByRole('button', { name: 'Remind the reviewers' }).click();
  await page.getByText('Reminded Kim Park', { exact: true }).waitFor({ timeout: 15000 });
  await banner.getByRole('button', { name: 'Remind the reviewers' }).waitFor({ state: 'detached', timeout: 15000 }); // once a day: not offered again
  await banner.getByRole('button', { name: 'Details' }).click();
  await banner.getByText('· reminded today').waitFor();
  await page.screenshot({ path: `${SP}/shots/approval-banner-reminded.png` });
  await until(async () => (await api(kim, 'GET', '/notifications')).body.items.some((n) => n.title === 'Olivia Owner is waiting for your approval of “Venue booking”'));
  // Someone else instead: the same window as in Drive → Approvals.
  await banner.getByRole('button', { name: 'Change a reviewer…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Change a reviewer: Venue booking' });
  await dlg.getByLabel('Ask').selectOption({ label: 'Bo Lind' });
  await dlg.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByText('Bo Lind reviews it instead', { exact: true }).waitFor({ timeout: 15000 });
  await banner.getByText('Bo Lind').waitFor({ timeout: 15000 });
  if (await banner.getByText('Kim Park').count()) throw new Error('Kim is still shown as a reviewer');
  await banner.getByRole('button', { name: 'Remind the reviewers' }).waitFor(); // Bo hasn't been reminded: offered again
  await page.screenshot({ path: `${SP}/shots/approval-banner-changed.png` });
  // Kim's open copy stops asking her, without a reload.
  await hers.getByText('Olivia Owner asked you to approve this').waitFor({ state: 'detached', timeout: 15000 });
  if (await hers.getByRole('button', { name: /^Approve/ }).count()) throw new Error('Kim can still decide');
  await kim.screenshot({ path: `${SP}/shots/approval-banner-kim-after.png` });
}, kim);
await step('a request you withdrew can be asked again from the file’s Details: the same reviewer and note', async () => {
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Bus timetable' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId], message: 'new winter times', due: day(2) });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Bus timetable' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const hist = page.getByRole('region', { name: 'Approvals' });
  await hist.getByText('Kim Park hasn’t decided yet').waitFor({ timeout: 15000 });
  if (await hist.getByRole('button', { name: 'Ask again' }).count()) throw new Error('offered while it still waits');
  if ((await api(page, 'POST', `/approvals/${asked.body.id}/cancel`)).status !== 200) throw new Error('cancel');
  await hist.getByText('Withdrawn').waitFor({ timeout: 15000 }); // without a reload
  await hist.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-ask-again-details.png` });
  const btn = hist.getByRole('button', { name: 'Ask again' });
  if ((await btn.evaluate((b) => b.getBoundingClientRect().width)) > 200) throw new Error('Ask again is stretched across Details');
  await btn.click();
  await page.getByText('Asked Kim Park again', { exact: true }).waitFor({ timeout: 15000 });
  await until(async () => (await hist.locator('.pill').allTextContents()).join('|') === 'Waiting for approval|Withdrawn');
  if (await hist.getByRole('button', { name: 'Ask again' }).count()) throw new Error('still offered once it waits again');
  await until(async () => (await api(kim, 'GET', '/approvals')).body.waiting.some((x) => x.file.name === 'Bus timetable' && x.message === 'new winter times' && x.due === day(2))); // the day it is needed by carries over while it hasn’t passed
  await page.keyboard.press('Escape');
}, kim);
await step('a rejected request can be asked again from Drive → Approvals: once, with the same reviewer and note', async () => {
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Parking plan' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId], message: 'bays by the gate' });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  if ((await api(kim, 'POST', `/approvals/${asked.body.id}/decide`, { decision: 'rejected', comment: 'too few bays' })).status !== 200) throw new Error('decide');
  await page.goto(`${B}/drive/approvals`);
  const rows = page.getByRole('listitem', { name: 'Approval: Parking plan' });
  await rows.getByText('“too few bays”').waitFor({ timeout: 15000 });
  await rows.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-ask-again-list.png` });
  await rows.getByRole('button', { name: 'Ask again for approval of Parking plan' }).click();
  await page.getByText('Asked Kim Park again', { exact: true }).waitFor({ timeout: 15000 });
  // Two entries now: the new one waiting, the rejected one kept but no longer offering it.
  await until(async () => (await rows.count()) === 2);
  await rows.filter({ hasText: 'Waiting for approval' }).getByText('“bays by the gate”').waitFor();
  if (await page.getByRole('button', { name: 'Ask again for approval of Parking plan' }).count()) throw new Error('still offered after asking again');
  await until(async () => (await api(kim, 'GET', '/approvals')).body.waiting.some((x) => x.file.name === 'Parking plan'));
}, kim);
await step('Remind all waiting: every reviewer still to decide is reminded once, and not again the same day', async () => {
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  for (const name of ['Stock count', 'Fire drill plan']) {
    const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name })).body;
    await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
    const r = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId] });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  }
  const bells = async () => (await api(kim, 'GET', '/notifications')).body.items.filter((n) => /^Olivia Owner is waiting for your approval of “(Stock count|Fire drill plan)”$/.test(n.title)).length;
  if (await bells()) throw new Error('reminded before asking');
  await page.goto(`${B}/drive/approvals`);
  await page.getByRole('button', { name: 'Remind all waiting' }).click();
  await page.getByText(/^Reminded .*Kim Park.* about \d+ requests$/).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approvals-remind-all.png` });
  await until(async () => (await bells()) === 2);
  // The rows' own Remind buttons go (reminded today), and asking again tells nobody twice.
  await until(async () => !(await page.getByRole('listitem', { name: 'Approval: Stock count' }).getByRole('button', { name: /^Remind the reviewers/ }).count()));
  await page.getByRole('button', { name: 'Remind all waiting' }).click();
  await page.getByText('Everyone still to decide was reminded today').waitFor({ timeout: 15000 });
  if ((await bells()) !== 2) throw new Error('reminded twice');
}, kim);
await step('asking someone who is out today says so before the request goes', async () => {
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const k = await mk('kim-away');
  await signIn(k, 'kim@acme.com');
  const off = await api(k, 'POST', '/time-off', { start_date: day(0), end_date: day(4) }); // five days, so it holds a working day whatever today is
  if (off.status >= 300) throw new Error(JSON.stringify(off.body));
  const ok = await api(page, 'POST', `/time-off/${off.body.id}/decide`, { approve: true });
  if (ok.status >= 300) throw new Error(JSON.stringify(ok.body));
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Away check' })).body;
  await page.goto(`${B}/docs/${f.id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Request approval…' }).click();
  const d = page.getByRole('dialog', { name: /Request approval/ });
  const ticks = d.getByRole('list', { name: 'Reviewers' });
  await ticks.getByLabel(/Bo Lind/).check();
  await page.waitForTimeout(500);
  if (await d.getByText(/is out/).count()) throw new Error('Bo is not out, yet it says someone is');
  await ticks.getByLabel(/Kim Park/).check();
  await d.getByText(/^Kim Park is out, back \w{3}, \w{3} \d+\. You can still ask; it waits for them, unless they pass it on\.$/).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-reviewer-away.png` });
  await ticks.getByLabel(/Kim Park/).uncheck();
  await d.getByText(/is out/).waitFor({ state: 'detached', timeout: 15000 });
  await d.getByRole('button', { name: 'Cancel' }).click();
  // Change a reviewer… says it too: she is marked in the list of colleagues, and choosing her says when she is back.
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const kimId = dir.find((u) => u.name === 'Kim Park').id, boId = dir.find((u) => u.name === 'Bo Lind').id;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }, { user_id: boId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [boId] });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  await page.goto(`${B}/drive/approvals`);
  const awayItem = page.getByRole('listitem', { name: 'Approval: Away check' });
  await awayItem.getByText('Bo Lind').waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  if (await awayItem.getByText(/· out/).count()) throw new Error('Bo is in, yet the list says he is out');
  await page.getByRole('listitem', { name: 'Approval: Away check' }).getByRole('button', { name: 'Change a reviewer of Away check' }).click();
  const c = page.getByRole('dialog', { name: 'Change a reviewer: Away check' });
  await c.getByLabel('Ask').locator('option', { hasText: 'Kim Park (out today)' }).waitFor({ state: 'attached', timeout: 15000 });
  if (await c.getByText(/is out/).count()) throw new Error('says someone is out before anyone is chosen');
  if (!(await c.getByLabel('Instead of').locator('option').allTextContents()).includes('Bo Lind')) throw new Error('Bo, who is in, is marked or missing');
  await c.getByLabel('Ask').selectOption(kimId);
  await c.getByText(/^Kim Park is out, back \w{3}, \w{3} \d+\. You can still ask them, or choose someone else\.$/).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-change-reviewer-away.png` });
  // Changed all the same: now she is the one waited on, and the dialog marks her as out there.
  await c.getByRole('button', { name: 'Change', exact: true }).click();
  await c.waitFor({ state: 'detached', timeout: 15000 });
  // The list of reviewers says so beside her name, here and on the document itself.
  await awayItem.getByText(/^Kim Park · out, back \w{3}, \w{3} \d+$/).waitFor({ timeout: 15000 });
  await awayItem.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-reviewer-out-list.png` });
  await page.getByRole('listitem', { name: 'Approval: Away check' }).getByRole('button', { name: 'Change a reviewer of Away check' }).click();
  await c.getByLabel('Instead of').locator('option', { hasText: 'Kim Park (out today)' }).waitFor({ state: 'attached', timeout: 15000 });
  await c.getByRole('button', { name: 'Cancel' }).click();
  await api(page, 'POST', `/approvals/${asked.body.id}/cancel`);
  // Her time off is taken back, so the steps after this one find her in.
  if ((await api(k, 'DELETE', `/time-off/${off.body.id}`)).status >= 300) throw new Error('cancel time off');
  await k.context().close();
});
await step('whoever asked adds a second reviewer to a waiting request: both are asked, and both must approve', async () => {
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const kimId = dir.find((u) => u.name === 'Kim Park').id, boId = dir.find((u) => u.name === 'Bo Lind').id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Second opinion' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId], message: 'two pairs of eyes' });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  await page.goto(`${B}/drive/approvals`);
  const mine = page.getByRole('listitem', { name: 'Approval: Second opinion' });
  await mine.getByRole('button', { name: 'Change a reviewer of Second opinion' }).click();
  const dlg = page.getByRole('dialog', { name: 'Change a reviewer: Second opinion' });
  await dlg.getByLabel('Instead of').selectOption({ label: 'Nobody: add a reviewer' });
  await dlg.getByText('For a second opinion: they are asked as well, and it is approved once everyone asked has approved.').waitFor();
  if (!(await dlg.getByRole('button', { name: 'Ask as well' }).isDisabled())) throw new Error('offered before anyone is chosen');
  await dlg.getByLabel('Ask').selectOption({ label: 'Bo Lind' });
  await page.screenshot({ path: `${SP}/shots/approval-add-reviewer.png` });
  await dlg.getByRole('button', { name: 'Ask as well' }).click();
  // Bo can't open it yet: said, nothing changes, and it offers to share it with him to view.
  await dlg.getByRole('alert').getByText('Bo Lind can’t open this file yet. Share it with them to view, and ask them?').waitFor({ timeout: 15000 });
  await dlg.getByRole('button', { name: 'Share to view and ask' }).click();
  await page.getByText('Bo Lind is asked as well · shared with them to view').waitFor({ timeout: 15000 });
  // Both are listed, both waiting; Bo is told with the message, and Kim keeps hers.
  await mine.getByText('Bo Lind').waitFor({ timeout: 15000 });
  await mine.getByText('Kim Park').waitFor();
  await mine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-reviewer-added.png` });
  const k = await mk('kim-second'), b = await mk('bo-second');
  await signIn(k, 'kim@acme.com'); await signIn(b, 'bo@acme.com');
  await until(async () => (await api(b, 'GET', '/notifications')).body.items.some((n) => n.title === 'Olivia Owner asked you to approve “Second opinion”' && n.body === 'two pairs of eyes'));
  // Kim approves: still waiting, for Bo. Then Bo does, and it is approved.
  if ((await api(k, 'POST', `/approvals/${asked.body.id}/decide`, { decision: 'approved' })).status !== 200) throw new Error('Kim approves');
  await mine.locator('.approval-reviewers li', { hasText: 'Kim Park' }).getByText('Approved').waitFor({ timeout: 15000 });
  await mine.locator('.approval-reviewers li', { hasText: 'Bo Lind' }).getByText('Waiting').waitFor();
  // Once Kim has decided, only Bo could be swapped; adding stays possible.
  await mine.getByRole('button', { name: 'Change a reviewer of Second opinion' }).click();
  const opts = await dlg.getByLabel('Instead of').locator('option').allTextContents();
  if (opts.join('|') !== 'Bo Lind|Nobody: add a reviewer') throw new Error(`offered to swap: ${opts.join('|')}`);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  if ((await api(b, 'POST', `/approvals/${asked.body.id}/decide`, { decision: 'approved' })).status !== 200) throw new Error('Bo approves');
  await until(async () => (await api(page, 'GET', `/approvals/file/${f.id}`)).body.current.status === 'approved');
  await k.context().close(); await b.context().close();
});
await step('whoever asked takes a reviewer off a waiting request: they are told, and the others decide it', async () => {
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const kimId = dir.find((u) => u.name === 'Kim Park').id, boId = dir.find((u) => u.name === 'Bo Lind').id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Trim the list' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [kimId, boId].map((user_id) => ({ user_id, role: 'viewer' })) });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId, boId] });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  await page.goto(`${B}/drive/approvals`);
  const mine = page.getByRole('listitem', { name: 'Approval: Trim the list' });
  await mine.getByRole('button', { name: 'Change a reviewer of Trim the list' }).click();
  const dlg = page.getByRole('dialog', { name: 'Change a reviewer: Trim the list' });
  await dlg.getByLabel('Instead of').selectOption({ label: 'Kim Park' });
  await dlg.getByLabel('Ask').selectOption({ label: 'Nobody: take them off' });
  await dlg.getByText('They are told it no longer needs them. The others still decide; if everyone left has approved already, it is approved.').waitFor();
  await page.screenshot({ path: `${SP}/shots/approval-take-off.png` });
  // Adding and taking off don't go together: choosing to add clears it.
  await dlg.getByLabel('Instead of').selectOption({ label: 'Nobody: add a reviewer' });
  if (await dlg.getByLabel('Ask').locator('option', { hasText: 'take them off' }).count()) throw new Error('offers to take nobody off');
  if (!(await dlg.getByRole('button', { name: 'Ask as well' }).isDisabled())) throw new Error('nobody chosen, yet it can be sent');
  await dlg.getByLabel('Instead of').selectOption({ label: 'Kim Park' });
  await dlg.getByLabel('Ask').selectOption({ label: 'Nobody: take them off' });
  await dlg.getByRole('button', { name: 'Take off' }).click();
  await page.getByText('Kim Park is no longer asked', { exact: true }).waitFor({ timeout: 15000 });
  await mine.getByText('Bo Lind').waitFor({ timeout: 15000 });
  await mine.getByText('Kim Park').waitFor({ state: 'detached', timeout: 15000 });
  const k = await mk('kim-off'), b = await mk('bo-off');
  await signIn(k, 'kim@acme.com'); await signIn(b, 'bo@acme.com');
  await until(async () => (await api(k, 'GET', '/notifications')).body.items.some((n) => n.title === 'Olivia Owner no longer needs your approval of “Trim the list”'));
  if ((await api(k, 'GET', '/approvals')).body.waiting.some((x) => x.id === asked.body.id)) throw new Error('still waiting for Kim');
  // With one reviewer left there is nobody to take off: the dialog stops offering it.
  await mine.getByRole('button', { name: 'Change a reviewer of Trim the list' }).click();
  await dlg.getByLabel('Ask').locator('option', { hasText: 'Kim Park' }).waitFor({ state: 'attached', timeout: 15000 }); // she can be asked again
  if (await dlg.getByLabel('Ask').locator('option', { hasText: 'take them off' }).count()) throw new Error('offers to take the only reviewer off');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  // Bo's approval settles it; Drive → Activity says who was taken off.
  if ((await api(b, 'POST', `/approvals/${asked.body.id}/decide`, { decision: 'approved' })).status !== 200) throw new Error('Bo approves');
  await until(async () => (await api(page, 'GET', `/approvals/file/${f.id}`)).body.current.status === 'approved');
  await b.goto(`${B}/drive/activity`); // Activity lists what others did, so it is Bo who sees Olivia's change
  await b.getByText(/Olivia Owner no longer asks Kim Park to approve/).first().waitFor({ timeout: 15000 });
  await b.screenshot({ path: `${SP}/shots/approval-taken-off-activity.png` });
  await k.context().close(); await b.context().close();
});
await step('asked of two with one approval enough: the first approval settles it, and the other is no longer needed', async () => {
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const kimId = dir.find((u) => u.name === 'Kim Park').id, boId = dir.find((u) => u.name === 'Bo Lind').id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Either of you' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [kimId, boId].map((user_id) => ({ user_id, role: 'viewer' })) });
  await page.goto(`${B}/docs/${f.id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Request approval…' }).click();
  const d = page.getByRole('dialog', { name: /Request approval/ });
  const ticks = d.getByRole('list', { name: 'Reviewers' });
  await ticks.getByLabel(/Kim Park/).check();
  if (await d.getByLabel('One approval is enough').count()) throw new Error('offered with one reviewer');
  await ticks.getByLabel(/Bo Lind/).check();
  await d.getByText('It’s approved when everyone has approved, and rejected if anyone rejects it.', { exact: false }).waitFor();
  await d.getByLabel('One approval is enough').check();
  await d.getByText('It’s approved as soon as one of them approves, and rejected if anyone rejects it.', { exact: false }).waitFor();
  await page.screenshot({ path: `${SP}/shots/approval-any-one.png` });
  await d.getByRole('button', { name: 'Send request' }).click();
  await page.getByText('Asked 2 people to approve “Either of you”').waitFor({ timeout: 15000 });
  // The bar on the file says so too, rather than "0 of 2 approved".
  const bar = page.getByRole('region', { name: 'Approval' });
  await bar.getByText('One approval is enough · asked 2 people').waitFor({ timeout: 15000 });
  if (await bar.getByText('of 2 approved').count()) throw new Error('the bar still counts towards two');
  await page.screenshot({ path: `${SP}/shots/approval-any-one-bar.png` });
  // Drive → Approvals says how it was asked, for whoever asked and for a reviewer.
  await page.goto(`${B}/drive/approvals`);
  const mine = page.getByRole('listitem', { name: 'Approval: Either of you' });
  await mine.getByText('One approval is enough').waitFor({ timeout: 15000 });
  const k = await mk('kim-any'), b = await mk('bo-any');
  await signIn(k, 'kim@acme.com'); await signIn(b, 'bo@acme.com');
  // A reviewer opening the file is told hers alone settles it.
  await k.goto(`${B}/docs/${f.id}`);
  const kbar = k.getByRole('region', { name: 'Approval' });
  await kbar.getByText('Olivia Owner asked you to approve this').waitFor({ timeout: 15000 });
  await kbar.getByText('Your approval alone is enough').waitFor();
  await k.screenshot({ path: `${SP}/shots/approval-any-one-bar-reviewer.png` });
  await k.goto(`${B}/drive/approvals`);
  const hers = k.getByRole('listitem', { name: 'Approval: Either of you' });
  await hers.getByText('One approval is enough').waitFor({ timeout: 15000 });
  // Bo approves: it is approved at once; Kim's row shows she is no longer needed, and she is told.
  await b.goto(`${B}/drive/approvals`);
  await b.getByRole('listitem', { name: 'Approval: Either of you' }).getByRole('button', { name: '✓ Approve' }).click();
  await mine.locator('.approval-reviewers li', { hasText: 'Bo Lind' }).getByText('Approved').waitFor({ timeout: 15000 });
  await mine.locator('.approval-reviewers li', { hasText: 'Kim Park' }).getByText('Not needed').waitFor();
  await mine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-any-one-approved.png` });
  await hers.waitFor({ state: 'detached', timeout: 15000 }); // nothing left for her to decide
  await until(async () => (await api(k, 'GET', '/notifications')).body.items.some((n) => n.title === '“Either of you” is approved'));
  if ((await api(page, 'GET', `/approvals/file/${f.id}`)).body.current.status !== 'approved') throw new Error('not approved');
  await k.context().close(); await b.context().close();
});
await step('asking again keeps “one approval is enough”: from the bar on the file and from Drive → Approvals', async () => {
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const kimId = dir.find((u) => u.name === 'Kim Park').id, boId = dir.find((u) => u.name === 'Bo Lind').id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Either again' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [kimId, boId].map((user_id) => ({ user_id, role: 'viewer' })) });
  const first = (await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId, boId], any_one: true })).body;
  const k = await mk('kim-again');
  await signIn(k, 'kim@acme.com');
  await api(k, 'POST', `/approvals/${first.id}/decide`, { decision: 'rejected' });
  // From the bar on the file.
  await page.goto(`${B}/docs/${f.id}`);
  const bar = page.getByRole('region', { name: 'Approval' });
  await bar.getByRole('button', { name: 'Ask again' }).click();
  await page.getByText(/^Asked (Kim Park, Bo Lind|Bo Lind, Kim Park) again$/).waitFor({ timeout: 15000 });
  await bar.getByText('One approval is enough · asked 2 people').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/approval-any-one-again.png` });
  const second = (await api(page, 'GET', `/approvals/file/${f.id}`)).body.current;
  if (second.id === first.id || second.any_one !== true) throw new Error(JSON.stringify(second));
  // And from Drive → Approvals, once that one is rejected too.
  await api(k, 'POST', `/approvals/${second.id}/decide`, { decision: 'rejected' });
  await page.goto(`${B}/drive/approvals`);
  // Rejected by Kim before Bo decided: nobody waits for Bo any more, so his row doesn't say "Waiting".
  const rejected = page.getByRole('listitem', { name: 'Approval: Either again' }).first();
  await rejected.locator('.approval-reviewers li', { hasText: 'Kim Park' }).getByText('Rejected').waitFor({ timeout: 15000 });
  await rejected.locator('.approval-reviewers li', { hasText: 'Bo Lind' }).getByText('Not needed').waitFor();
  if (await rejected.locator('.approval-reviewers').getByText('Waiting', { exact: true }).count()) throw new Error('a finished request still shows someone as waiting');
  await rejected.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-rejected-not-needed.png` });
  await page.getByRole('button', { name: 'Ask again for approval of Either again' }).click();
  await page.getByText(/^Asked (Kim Park, Bo Lind|Bo Lind, Kim Park) again$/).waitFor({ timeout: 15000 });
  const third = (await api(page, 'GET', `/approvals/file/${f.id}`)).body.current;
  if (third.id === second.id || third.any_one !== true) throw new Error(JSON.stringify(third));
  // One approval settles the one asked again.
  await api(k, 'POST', `/approvals/${third.id}/decide`, { decision: 'approved' });
  if ((await api(page, 'GET', `/approvals/file/${f.id}`)).body.current.status !== 'approved') throw new Error('not approved by one');
  await k.context().close();
});
await step('whoever asked switches a waiting request to one approval and back; with an approval already in, switching on approves it', async () => {
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const kimId = dir.find((u) => u.name === 'Kim Park').id, boId = dir.find((u) => u.name === 'Bo Lind').id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Switch plan' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [kimId, boId].map((user_id) => ({ user_id, role: 'viewer' })) });
  const a = (await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId, boId] })).body;
  const k = await mk('kim-switch');
  await signIn(k, 'kim@acme.com');
  await k.goto(`${B}/drive/approvals`);
  const hers = k.getByRole('listitem', { name: 'Approval: Switch plan' });
  await hers.waitFor({ timeout: 15000 });
  if (await hers.getByRole('button', { name: 'Make one approval enough' }).count()) throw new Error('a reviewer is offered the switch');
  await page.goto(`${B}/drive/approvals`);
  const mine = page.getByRole('listitem', { name: 'Approval: Switch plan' });
  await mine.getByText('Everyone must approve').waitFor({ timeout: 15000 });
  await mine.getByRole('button', { name: 'Make one approval enough' }).click();
  await page.getByText('One approval is now enough', { exact: true }).waitFor({ timeout: 15000 });
  await mine.getByText('One approval is enough').waitFor();
  await mine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-switch-on.png` });
  // The reviewer sees it change without reloading, and is told.
  await hers.getByText('One approval is enough').waitFor({ timeout: 15000 });
  await until(async () => (await api(k, 'GET', '/notifications')).body.items.some((n) => n.title === 'Olivia Owner now needs only one approval of “Switch plan”'));
  // Back to everyone: Kim's approval then leaves it waiting.
  await mine.getByRole('button', { name: 'Need everyone’s approval' }).click();
  await page.getByText('Everyone must approve now', { exact: true }).waitFor({ timeout: 15000 });
  await mine.getByText('Everyone must approve ·').waitFor();
  await api(k, 'POST', `/approvals/${a.id}/decide`, { decision: 'approved' });
  await mine.locator('.approval-reviewers li', { hasText: 'Kim Park' }).getByText('Approved').waitFor({ timeout: 15000 });
  if ((await api(page, 'GET', `/approvals/file/${f.id}`)).body.current.status !== 'pending') throw new Error('settled by one while everyone was needed');
  // On again with her approval in: approved there and then.
  await mine.getByRole('button', { name: 'Make one approval enough' }).click();
  await page.getByText('One approval is enough: it’s approved', { exact: true }).waitFor({ timeout: 15000 });
  await mine.locator('.approval-reviewers li', { hasText: 'Bo Lind' }).getByText('Not needed').waitFor({ timeout: 15000 });
  if (await mine.getByRole('button', { name: 'Need everyone’s approval' }).count()) throw new Error('still offered once approved');
  await mine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-switch-approved.png` });
  await k.context().close();
});
await step('a reviewer passes an approval on to a colleague: he is asked in her place, and whoever asked is told', async () => {
  const dir = (await api(page, 'GET', '/users/directory')).body;
  const kimId = dir.find((u) => u.name === 'Kim Park').id, boId = dir.find((u) => u.name === 'Bo Lind').id;
  const f = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Hand-over plan' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }, { user_id: boId, role: 'viewer' }] });
  const asked = await api(page, 'POST', '/approvals', { file_id: f.id, reviewers: [kimId], message: 'before the move' });
  if (asked.status !== 201) throw new Error(JSON.stringify(asked.body));
  if (!(await api(page, 'POST', '/users', { local: 'pat', domain: 'acme.com', name: 'Pat Hand', password: 'password123' })).body.id) throw new Error('Pat');
  const k = await mk('kim-pass'), b = await mk('bo-pass');
  await signIn(k, 'kim@acme.com'); await signIn(b, 'bo@acme.com');
  // While Bo is out today (approved time off, taken back right after), the dialog marks him and says when he is back.
  const dayN = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const boOff = await api(b, 'POST', '/time-off', { start_date: dayN(0), end_date: dayN(4) });
  if (boOff.status >= 300 || (await api(page, 'POST', `/time-off/${boOff.body.id}/decide`, { approve: true })).status >= 300) throw new Error(`time off: ${JSON.stringify(boOff.body)}`);
  await k.goto(`${B}/drive/approvals`);
  const row = k.getByRole('listitem', { name: 'Approval: Hand-over plan' });
  await row.getByRole('button', { name: 'Pass on…' }).click();
  const dlg = k.getByRole('dialog');
  await dlg.getByLabel('Pass to').locator('option', { hasText: 'Bo Lind (out today)' }).waitFor({ state: 'attached', timeout: 15000 });
  if (await dlg.getByText(/is out/).count()) throw new Error('says someone is out before anyone is chosen');
  await dlg.getByLabel('Pass to').selectOption(boId);
  await dlg.getByText(/^Bo Lind is out, back \w{3}, \w{3} \d+\. You can still pass it to them, or choose someone else\.$/).waitFor({ timeout: 15000 });
  await k.screenshot({ path: `${SP}/shots/approval-pass-on-away.png` });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  if ((await api(b, 'DELETE', `/time-off/${boOff.body.id}`)).status >= 300) throw new Error('taking the time off back');
  await k.goto(`${B}/drive/approvals`); // loaded afresh: who is out is asked for again
  await row.getByRole('button', { name: 'Pass on…' }).click();
  await dlg.getByText('Olivia Owner is told', { exact: false }).waitFor({ timeout: 15000 });
  await until(async () => (await dlg.getByLabel('Pass to').locator('option').allTextContents()).includes('Bo Lind'));
  const offered = await dlg.getByLabel('Pass to').locator('option').allTextContents();
  if (offered.includes('Olivia Owner') || offered.includes('Kim Park')) throw new Error(`offered: ${offered.join(', ')}`); // not whoever asked, nor herself
  // Only colleagues who can open the file: Pat, just hired and with nothing shared, isn't offered, and the dialog says why.
  if (offered.includes('Pat Hand') || offered.join() !== 'Choose a colleague…,Bo Lind') throw new Error(`offered: ${offered.join(', ')}`);
  await dlg.getByText('Only colleagues who can open the file are listed. For anyone else, ask Olivia Owner to share it with them first.').waitFor();
  if (!(await dlg.getByRole('button', { name: 'Pass on', exact: true }).isDisabled())) throw new Error('Pass on before anyone is chosen');
  await dlg.getByLabel('Pass to').selectOption({ label: 'Bo Lind' });
  await dlg.getByLabel('Note (optional)').fill('Out until the 20th');
  const noteBox = await dlg.getByLabel('Note (optional)').boundingBox();
  if (noteBox.height > 60) throw new Error(`the note box is ${Math.round(noteBox.height)}px tall`); // one line, not stretched by the comment box's rule
  await k.screenshot({ path: `${SP}/shots/approval-pass-on.png` });
  await dlg.getByRole('button', { name: 'Pass on', exact: true }).click();
  await k.getByText('Passed to Bo Lind', { exact: true }).waitFor({ timeout: 15000 });
  await row.waitFor({ state: 'detached', timeout: 15000 }); // no longer hers to decide
  // Bo is told, with her note, and decides in her place.
  await until(async () => (await api(b, 'GET', '/notifications')).body.items.some((n) => n.title === 'Kim Park passed you Olivia Owner’s request to approve “Hand-over plan”' && n.body === 'Out until the 20th'));
  await b.goto(`${B}/drive/approvals`);
  const brow = b.getByRole('listitem', { name: 'Approval: Hand-over plan' });
  await brow.getByRole('button', { name: '✓ Approve' }).waitFor({ timeout: 15000 });
  await b.screenshot({ path: `${SP}/shots/approval-passed-to-bo.png` });
  // Olivia is told too, sees Bo as the reviewer, and the file's activity says what happened.
  await until(async () => (await api(page, 'GET', '/notifications')).body.items.some((n) => n.title === 'Kim Park passed your approval of “Hand-over plan” to Bo Lind'));
  await page.goto(`${B}/drive/approvals`);
  const mine = page.getByRole('listitem', { name: 'Approval: Hand-over plan' });
  await mine.getByText('Bo Lind · passed on by Kim Park').waitFor({ timeout: 15000 }); // and why he is the one deciding
  await mine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approval-passed-on-by.png` });
  if (!JSON.stringify((await api(page, 'GET', `/files/${f.id}/activity`)).body).includes('"passed":"Bo Lind"')) throw new Error('activity');
  // The bar inside the document offers it too. On a phone Approve and Reject stay side by side, Pass on… stays inside the bar, and the dialog fits.
  await b.setViewportSize({ width: 390, height: 800 });
  await b.goto(`${B}/docs/${f.id}`);
  const bar = b.getByRole('region', { name: 'Approval' });
  await bar.getByRole('button', { name: 'Pass on…' }).waitFor({ timeout: 15000 });
  await b.waitForTimeout(700);
  const fit = await bar.evaluate((el) => {
    const r = el.getBoundingClientRect(), btn = (t) => [...el.querySelectorAll('button')].find((x) => x.textContent.includes(t)).getBoundingClientRect();
    const a = btn('Approve'), j = btn('Reject'), p = btn('Pass on');
    return { page: document.documentElement.scrollWidth, together: Math.abs(a.top - j.top) < 4, inside: p.right <= r.right + 1 && p.left >= r.left - 1, count: Math.round(el.querySelector('.row > .grow').getBoundingClientRect().height) };
  });
  if (fit.page > 390 || !fit.together || !fit.inside) throw new Error(`the bar on a phone: ${JSON.stringify(fit)}`);
  if (fit.count > 30) throw new Error(`“0 of 1 approved” is squeezed over ${fit.count}px of lines`); // one line, not a word a line
  await b.screenshot({ path: `${SP}/shots/approval-bar-pass-on-phone.png` });
  await bar.getByRole('button', { name: 'Pass on…' }).click();
  const bdlg = b.getByRole('dialog');
  await until(async () => (await bdlg.getByLabel('Pass to').locator('option').allTextContents()).includes('Kim Park')); // Kim is no longer a reviewer, so she can be asked again
  await bdlg.getByLabel('Pass to').selectOption({ label: 'Kim Park' });
  const box = await bdlg.boundingBox();
  if (box.x < 0 || box.x + box.width > 390 || (await b.evaluate(() => document.documentElement.scrollWidth)) > 390) throw new Error(`the dialog on a phone: ${JSON.stringify(box)}`);
  await b.screenshot({ path: `${SP}/shots/approval-pass-on-phone.png` });
  await bdlg.getByRole('button', { name: 'Pass on', exact: true }).click();
  await b.getByText('Passed to Kim Park', { exact: true }).waitFor({ timeout: 15000 });
  await bar.getByRole('button', { name: 'Pass on…' }).waitFor({ state: 'detached', timeout: 15000 }); // no longer his: the bar stops asking him
  if ((await api(k, 'POST', `/approvals/${asked.body.id}/decide`, { decision: 'approved' })).status !== 200) throw new Error('Kim decides after all');
  await until(async () => (await api(page, 'GET', '/approvals')).body.requested.find((x) => x.id === asked.body.id)?.status === 'approved');
  await k.context().close(); await b.context().close();
});
await step('with more than 50 requests asked for, the newest 50 are listed and Show all brings the rest', async () => {
  const kimId = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const before = (await api(page, 'GET', '/approvals')).body.counts;
  const had = before.pending + before.approved + before.rejected;
  const made = await page.evaluate(async ([n, kimId]) => {
    const h = { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' };
    let ok = 0;
    for (let i = 0; i < n; i++) {
      const f = await (await fetch(`/api/files/upload?name=bulk-${String(i).padStart(2, '0')}.txt`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x' })).json();
      await fetch(`/api/files/${f.id}/shares`, { method: 'PUT', headers: h, body: JSON.stringify({ shares: [{ user_id: kimId, role: 'viewer' }] }) });
      if ((await fetch('/api/approvals', { method: 'POST', headers: h, body: JSON.stringify({ file_id: f.id, reviewers: [kimId] }) })).status === 201) ok++;
    }
    return ok;
  }, [Math.max(0, 53 - had), kimId]);
  const total = had + made;
  if (total < 53) throw new Error(`only ${total} requests`);
  await page.goto(`${B}/drive/approvals`);
  const rows = page.getByRole('listitem', { name: /^Approval: / });
  await page.getByRole('group', { name: 'Show requests you asked for' }).getByRole('button', { name: `All ${total}` }).waitFor({ timeout: 15000 });
  await until(async () => (await rows.count()) === 50);
  const more = page.getByRole('button', { name: `Show all ${total}` });
  await more.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/approvals-show-all.png` });
  await more.click();
  await until(async () => (await rows.count()) === total);
  if (await more.count()) throw new Error('Show all is still offered');
  // Narrowed to the few that were rejected, there is nothing more to show.
  await page.getByRole('group', { name: 'Show requests you asked for' }).getByRole('button', { name: `Rejected ${before.rejected}` }).click();
  await until(async () => (await rows.count()) === before.rejected);
  if (await page.getByRole('button', { name: /^Show all/ }).count()) throw new Error('Show all offered with nothing more');
});
if (errors.length) { failed++; console.log('FAIL page errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `${failed} failed` : 'all passed');
await browser.close();
