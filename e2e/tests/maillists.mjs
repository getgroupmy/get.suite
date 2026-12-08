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
  const r = await api(page, 'POST', '/orgs', { name: 'Globex Shipping', domain: 'globex.com', admin_name: 'Gina Globex', admin_local: 'gina', admin_password: 'password123' });
  if (r.status !== 201) throw new Error(JSON.stringify(r));
  await page.getByRole('link', { name: 'Mail' }).click();
  await page.getByText('Inbox is empty').waitFor({ timeout: 30000 });
});

const looks = (loc) => loc.evaluate((el) => getComputedStyle(el).listStyleType);
await step('compose: a numbered list in i. ii. iii., a bulleted one with ✓', async () => {
  await page.getByRole('button', { name: 'Compose' }).click();
  await page.getByLabel('To', { exact: true }).fill('gina@globex.com');
  await page.getByLabel('Subject').fill('Agenda');
  await page.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.type('Agenda:');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Numbered list' }).click();
  await page.keyboard.type('Welcome');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Budget');
  if (await page.getByLabel('Numbering style').inputValue() !== 'decimal') throw new Error('starts as 1.');
  await page.getByLabel('Numbering style').selectOption({ label: 'i. ii. iii.' });
  await page.locator('.compose-editor li', { hasText: 'Budget' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); // out of the list
  await page.keyboard.type('Done:');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Bulleted list' }).click();
  await page.keyboard.type('Minutes sent');
  await page.getByLabel('Bullet style').selectOption({ label: '✓ Tick' });
  if (await looks(page.locator('.compose-editor ol')) !== 'lower-roman') throw new Error('ol');
  if (await looks(page.locator('.compose-editor ul')) !== '"✓ "') throw new Error('ul');
  await page.screenshot({ path: `${SP}/shots/mail-list-styles.png` });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Sent to 1 recipient').waitFor();
});
const gina = await mk('gina');
await step('Gina sees them so in the message', async () => {
  await signIn(gina, 'gina@globex.com');
  const row = gina.locator('.msg-list li', { hasText: 'Agenda' });
  await refreshUntil(gina, row);
  await row.locator('.msg-row').click();
  const frame = gina.frameLocator('iframe.mail-html');
  await frame.locator('li', { hasText: 'Budget' }).waitFor();
  if (await looks(frame.locator('ol')) !== 'lower-roman') throw new Error('ol');
  if (await looks(frame.locator('ul')) !== '"✓ "') throw new Error('ul');
  const uid = Number(gina.url().split('/').pop());
  const msg = (await api(gina, 'GET', `/mail/messages/${uid}?folder=INBOX`)).body;
  if (!msg.text.includes('i. Welcome\nii. Budget')) throw new Error('plain-text part: ' + JSON.stringify(msg.text));
}, gina);
await step('…and forwarding keeps them in the message she writes', async () => {
  await gina.getByRole('button', { name: 'Forward', exact: true }).click();
  const ol = gina.locator('.compose-editor ol', { hasText: 'Budget' });
  await ol.waitFor();
  if (await looks(ol) !== 'lower-roman') throw new Error(`ol: ${await looks(ol)}`);
  if (await looks(gina.locator('.compose-editor ul', { hasText: 'Minutes sent' })) !== '"✓ "') throw new Error('ul');
  // (closed, so it waits in Drafts and doesn't come back over the next steps)
  const fwd = gina.getByRole('dialog', { name: 'Fwd: Agenda' });
  await fwd.getByRole('button', { name: 'Close', exact: true }).click();
  await fwd.waitFor({ state: 'detached' });
}, gina);
await step('⋮ → Save to Drive as a document: an editable document with its lists as they look', async () => {
  await gina.goto(`${B}/mail`);
  const row = gina.locator('.msg-list li', { hasText: 'Agenda' }).first();
  await refreshUntil(gina, row);
  await row.locator('.msg-row').click();
  await gina.getByRole('button', { name: 'More for this message' }).click();
  await gina.getByRole('menuitem', { name: 'Save to Drive as a document' }).click();
  await gina.getByText(/^Saved to Drive: Saved emails \/ Agenda \(\d{4}-\d\d-\d\d\)$/).waitFor();
  await gina.getByRole('button', { name: 'Open', exact: true }).click();
  await gina.waitForURL(/\/docs\//);
  const ed = gina.locator('.paper .tiptap');
  await ed.locator('h2', { hasText: 'Agenda' }).waitFor();
  await ed.getByText(/^From:/).waitFor();
  const ol = ed.locator('ol', { hasText: 'Budget' });
  if (await looks(ol) !== 'lower-roman') throw new Error(`ol: ${await looks(ol)}`);
  if (await looks(ed.locator('ul', { hasText: 'Minutes sent' })) !== '"✓ "') throw new Error('ul');
}, gina);
await step('Docs ⋮ → Send as email: the document is the email, its lists and picture with it', async () => {
  const picId = await page.evaluate(async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const r = await fetch('/api/files/upload?name=dot.png', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: png });
    return (await r.json()).id;
  });
  const T = (text) => ({ type: 'text', text });
  const content = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 1 }, content: [T('Weekly update')] },
    { type: 'paragraph', content: [T('Where we are:')] },
    { type: 'orderedList', attrs: { start: 1, listStyle: 'upper-alpha' }, content: ['Hiring', 'Office move'].map((t) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [T(t)] }] })) },
    { type: 'image', attrs: { fileId: picId, alt: 'Team photo' } },
  ] };
  const doc = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Weekly update', content })).body;
  await page.goto(`${B}/docs/${doc.id}`);
  await page.locator('.paper .tiptap li', { hasText: 'Office move' }).waitFor();
  await page.locator('.paper .tiptap img[alt="Team photo"]').waitFor();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Send as email' }).click();
  await page.waitForURL(/\/mail/);
  const ed = page.locator('.compose-editor');
  await ed.locator('li', { hasText: 'Office move' }).waitFor();
  if (await page.getByLabel('Subject').inputValue() !== 'Weekly update') throw new Error('subject');
  const title = ed.locator('span', { hasText: 'Weekly update' });
  if (await title.evaluate((el) => getComputedStyle(el).fontSize) !== '24px') throw new Error('the title as Huge bold text');
  if (await looks(ed.locator('ol')) !== 'upper-alpha') throw new Error(`ol: ${await looks(ed.locator('ol'))}`);
  await ed.locator('img[alt="Team photo"]').waitFor();
  await page.getByLabel('To', { exact: true }).fill('gina@globex.com');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Sent to 1 recipient').waitFor();
  // Gina gets it as written, the picture inside the email.
  await gina.goto(`${B}/mail`);
  const row = gina.locator('.msg-list li', { hasText: 'Weekly update' }).first();
  await refreshUntil(gina, row);
  await row.locator('.msg-row').click();
  const frame = gina.frameLocator('iframe.mail-html');
  await frame.locator('li', { hasText: 'Office move' }).waitFor();
  if (await looks(frame.locator('ol')) !== 'upper-alpha') throw new Error('received ol');
  const img = frame.locator('img[alt="Team photo"]');
  await img.waitFor();
  if (!(await img.evaluate((el) => el.complete && el.naturalWidth === 1))) throw new Error('picture not shown: ' + await img.getAttribute('src'));
});
await step('Sheets ⋮ → Send as email: the sheet as a table in the email, values and look as shown', async () => {
  const sh = (await api(page, 'POST', '/files/new', { kind: 'sheet', name: 'Quote', content: { sheets: [{ name: 'Sheet1', colWidths: {},
    cells: { A1: 'Item', B1: 'Price', C1: 'Cost code', A2: 'Bolts', B2: '1.5', C2: 'x', A3: 'Nuts', B3: '2', A4: 'Total', B4: '=B2+B3' },
    formats: { A1: { b: true }, B1: { b: true }, B2: { num: 'currency', cur: 'USD', dp: 2 }, B3: { num: 'currency', cur: 'USD', dp: 2 }, B4: { num: 'currency', cur: 'USD', dp: 2, b: true, color: '#c00000' } }, hide: { cols: [2] } }] } })).body;
  await page.goto(`${B}/sheets/${sh.id}`);
  await page.locator('[data-k="B4"]', { hasText: '$3.50' }).waitFor();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Send as email' }).click();
  await page.waitForURL(/\/mail/);
  const ed = page.locator('.compose-editor');
  const total = ed.locator('td', { hasText: '$3.50' });
  await total.waitFor();
  if (await page.getByLabel('Subject').inputValue() !== 'Quote') throw new Error('subject');
  const rows = await ed.locator('table tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent).join('|')));
  if (JSON.stringify(rows) !== JSON.stringify(['Item|Price', 'Bolts|$1.50', 'Nuts|$2.00', 'Total|$3.50'])) throw new Error('rows: ' + JSON.stringify(rows));
  const look = await total.locator('span').evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el.querySelector('strong') || el).fontWeight]);
  if (look[0] !== 'rgb(192, 0, 0)' || Number(look[1]) < 600) throw new Error('look: ' + look);
  await page.getByRole('textbox', { name: 'Message' }).locator('p').first().click();
  await page.keyboard.type('Here is the quote:');
  await page.getByLabel('To', { exact: true }).fill('gina@globex.com');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Sent to 1 recipient').waitFor();
  await gina.goto(`${B}/mail`);
  const row = gina.locator('.msg-list li', { hasText: 'Quote' }).first();
  await refreshUntil(gina, row);
  await row.locator('.msg-row').click();
  const frame = gina.frameLocator('iframe.mail-html');
  await frame.getByText('Here is the quote:').waitFor();
  const got = await frame.locator('table tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent).join('|')));
  if (JSON.stringify(got) !== JSON.stringify(rows)) throw new Error('received: ' + JSON.stringify(got));
});
await step('an AI assistant’s draft from a document (draft_email with body_from_document) opens in Mail as the document', async () => {
  const o = await api(page, 'PATCH', '/orgs/current', { allow_api_tokens: true });
  const made = await api(page, 'POST', '/tokens', { password: 'password123', name: 'Assistant', scope: 'write', days: 30 });
  const tok = made.body?.token;
  if (!tok) throw new Error(`token: ${o.status} ${JSON.stringify(made)}`);
  const T = (text) => ({ type: 'text', text });
  const doc = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Team news', content: { type: 'doc', content: [
    { type: 'paragraph', content: [T('This month:')] },
    { type: 'orderedList', attrs: { start: 1, listStyle: 'lower-roman' }, content: ['New office', 'Two hires'].map((t) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [T(t)] }] })) },
  ] } })).body;
  const r = await page.evaluate(async ([t, id]) => (await (await fetch('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'draft_email', arguments: { to: 'gina@globex.com', body: 'Hello Gina,', body_from_document: `file:${id}` } } }) })).text()), [tok, doc.id]).then((x) => { try { return JSON.parse(x).result; } catch { return x; } });
  if (r?.isError || r?.structuredContent?.subject !== 'Team news') throw new Error(`${String(tok).slice(0, 4)} ${typeof r === 'string' ? r.slice(0, 300) : JSON.stringify(r)}`);
  await page.goto(`${B}/mail`);
  await page.getByRole('button', { name: /^Drafts/ }).click();
  const row = page.locator('.msg-list li', { hasText: 'Team news' });
  await refreshUntil(page, row);
  await row.locator('.msg-row').click();
  const ed = page.locator('.compose-editor');
  await ed.getByText('Hello Gina,').waitFor();
  const ol = ed.locator('ol', { hasText: 'Two hires' });
  await ol.waitFor();
  if (await looks(ol) !== 'lower-roman') throw new Error(`ol: ${await looks(ol)}`);
  if (await page.getByLabel('Subject').inputValue() !== 'Team news') throw new Error('subject');
});
await step('Drive ⋮ → Send as email on a presentation: a heading a slide, its points as lists; the Slides menu has it too', async () => {
  const deck = { theme: 'light', slides: [
    { id: 'a', items: [{ id: 't', type: 'text', role: 'title', x: 8, y: 30, w: 84, h: 20, size: 44, text: 'Board deck' }] },
    { id: 'b', notes: 'Not for the email', items: [{ id: 't', type: 'text', role: 'title', x: 6, y: 6, w: 88, h: 16, size: 36, text: 'Wins' }, { id: 'p', type: 'text', role: 'body', x: 6, y: 26, w: 88, h: 64, size: 22, list: 'upper-alpha', text: 'Two new clients\nRecord month' }] },
  ] };
  const f = (await api(page, 'POST', '/files/new', { kind: 'slides', name: 'Board deck', content: deck })).body;
  await page.goto(`${B}/slides/${f.id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Send as email' }).waitFor();
  await page.keyboard.press('Escape');
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for Board deck' }).first().click();
  await page.getByRole('menuitem', { name: 'Send as email' }).click();
  await page.waitForURL(/\/mail/);
  const ed = page.locator('.compose-editor');
  const ol = ed.locator('ol', { hasText: 'Record month' });
  await ol.waitFor();
  if (await looks(ol) !== 'upper-alpha') throw new Error(`ol: ${await looks(ol)}`);
  await ed.getByText('Wins', { exact: true }).waitFor();
  if (await ed.getByText('Not for the email').count()) throw new Error('speaker notes in the email');
  if (await page.getByLabel('Subject').inputValue() !== 'Board deck') throw new Error('subject');
});
await step('Chat → Send as email: the conversation in a new email, who and when in bold, its subject the channel', async () => {
  const ch = (await api(page, 'POST', '/chat/channels', { name: 'supplier-call' })).body;
  await api(page, 'POST', `/chat/channels/${ch.id}/messages`, { body: 'Prices go up 3% in January' });
  await page.goto(`${B}/chat/${ch.id}`);
  await page.getByText('Prices go up 3% in January').waitFor();
  // (offered once Workspace knows this server has email: the menu is opened again until it says so)
  for (let i = 0; ; i++) {
    await page.getByRole('button', { name: 'Download conversation' }).click();
    if (await page.getByRole('menuitem', { name: 'Send as email' }).isVisible().catch(() => false)) break;
    if (i > 20) throw new Error('Send as email never offered');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
  await page.getByRole('menuitem', { name: 'Send as email' }).click();
  await page.waitForURL(/\/mail/);
  const ed = page.locator('.compose-editor');
  await ed.getByText('Prices go up 3% in January').waitFor();
  await ed.locator('strong', { hasText: 'Olivia Owner' }).waitFor();
  if (await page.getByLabel('Subject').inputValue() !== '#supplier-call') throw new Error('subject');
});
await step('Mail ⋮ → Save to Notes: a note with what the email says and a link back to it', async () => {
  await gina.goto(`${B}/mail`);
  const row = gina.locator('.msg-list li', { hasText: 'Agenda' }).first();
  await refreshUntil(gina, row);
  await row.locator('.msg-row').click();
  await gina.getByRole('button', { name: 'More for this message' }).click();
  await gina.getByRole('menuitem', { name: 'Save to Notes' }).click();
  await gina.getByText('Saved to Notes: Agenda').waitFor();
  await gina.getByRole('button', { name: 'Open', exact: true }).click();
  await gina.waitForURL(/\/notes/);
  const notes = (await api(gina, 'GET', '/notes')).body;
  const n = (notes.notes || notes).find((x) => x.title === 'Agenda');
  if (!n) throw new Error('no note');
  if (!/^From: Olivia Owner <olivia@acme\.com> · /.test(n.body) || !/ii\. Budget/.test(n.body) || !/Open the email: http:\/\/localhost:8080\/mail\?open=/.test(n.body)) throw new Error(n.body);
  // The link opens the email again.
  const link = n.body.match(/Open the email: (\S+)/)[1];
  await gina.goto(link);
  await gina.frameLocator('iframe.mail-html').locator('li', { hasText: 'Budget' }).waitFor();
}, gina);
await step('an AI assistant files an email in Notes (create_note with from_email): the note opens with it', async () => {
  await api(page, 'PATCH', '/orgs/current', { allow_api_tokens: true });
  const tok = (await api(page, 'POST', '/tokens', { password: 'password123', name: 'Notes helper', scope: 'write', days: 30 })).body.token;
  const call = (name, args) => page.evaluate(async ([t, n, a]) => (await (await fetch('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: n, arguments: a } }) })).json()).result, [tok, name, args]);
  const sent = (await call('list_mail', { folder: 'Sent', query: 'Agenda' })).structuredContent.messages;
  const r = await call('create_note', { from_email: sent[0].id });
  if (r.isError || r.structuredContent.title !== 'Agenda') throw new Error(JSON.stringify(r));
  await page.goto(new URL(r.structuredContent.url, B).href);
  await page.getByText(/Open the email: http/).first().waitFor();
  await page.getByText(/ii\. Budget/).first().waitFor();
});
await step('several ticked → Save to Drive as documents: a document each in Saved emails', async () => {
  await gina.goto(`${B}/mail`);
  await refreshUntil(gina, gina.locator('.msg-list li', { hasText: 'Quote' }));
  await gina.getByLabel('Select Agenda').first().check();
  await gina.getByLabel('Select Quote').first().check();
  await gina.locator('.mail-bulk').getByRole('button', { name: 'Save to Drive as documents' }).click();
  await gina.getByText('Saved 2 documents to Drive: Saved emails').waitFor();
  await gina.getByRole('button', { name: 'Show', exact: true }).click();
  await gina.waitForURL(/\/drive\/folder\//);
  await gina.getByText(/^Quote \(\d{4}-\d\d-\d\d\)$/).first().waitFor();
  await gina.getByText(/^Agenda \(\d{4}-\d\d-\d\d\)$/).first().waitFor();
}, gina);
await step('compose ⋮ → Table from a spreadsheet: the cells as shown, in the email Gina gets', async () => {
  await page.goto(`${B}/mail`);
  // (the conversation emailed in an earlier step is still open, unsent: closed, it waits in Drafts)
  const left = page.getByRole('dialog', { name: '#supplier-call' });
  if (await left.waitFor({ timeout: 5000 }).then(() => true).catch(() => false)) {
    await left.getByRole('button', { name: 'Close', exact: true }).click();
    await left.waitFor({ state: 'detached' });
  }
  await page.getByRole('button', { name: 'Compose' }).click();
  await page.getByLabel('To', { exact: true }).fill('gina@globex.com');
  await page.getByLabel('Subject').fill('Quote table');
  await page.getByRole('textbox', { name: 'Message' }).click();
  await page.keyboard.type('Prices below.');
  await page.getByRole('button', { name: 'More formatting' }).click();
  await page.getByRole('menuitem', { name: 'Table from a spreadsheet…' }).click();
  await page.getByRole('dialog', { name: 'Table from a spreadsheet' }).getByRole('button', { name: /^Quote/ }).click();
  await page.getByRole('dialog', { name: 'Table from “Quote”' }).getByRole('button', { name: 'Insert table' }).click();
  const rowsOf = (loc) => loc.locator('table tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent).join('|')));
  const ed = page.locator('.compose-editor');
  await ed.locator('table').waitFor();
  const want = JSON.stringify(['Item|Price', 'Bolts|$1.50', 'Nuts|$2.00', 'Total|$3.50']);
  if (JSON.stringify(await rowsOf(ed)) !== want) throw new Error(JSON.stringify(await rowsOf(ed)));
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Sent to 1 recipient').waitFor();
  await gina.goto(`${B}/mail`);
  const row = gina.locator('.msg-list li', { hasText: 'Quote table' }).first();
  await refreshUntil(gina, row);
  await row.locator('.msg-row').click();
  const frame = gina.frameLocator('iframe.mail-html');
  await frame.locator('table').waitFor();
  if (JSON.stringify(await rowsOf(frame.locator('body'))) !== want) throw new Error('received: ' + JSON.stringify(await rowsOf(frame.locator('body'))));
});
await step('Mail ⋮ → Open tables in Sheets: the email’s table as a spreadsheet in Saved emails, values as numbers', async () => {
  await gina.goto(`${B}/mail`);
  const row = gina.locator('.msg-list li', { hasText: 'Quote table' }).first();
  await refreshUntil(gina, row);
  await row.locator('.msg-row').click();
  await gina.frameLocator('iframe.mail-html').locator('table').waitFor();
  await gina.getByRole('button', { name: 'More for this message' }).click();
  await gina.getByRole('menuitem', { name: 'Open tables in Sheets' }).click();
  await gina.getByText('Made “Quote table (tables)” in Saved emails').waitFor();
  await gina.getByRole('button', { name: 'Open', exact: true }).click();
  await gina.waitForURL(/\/sheets\//);
  await gina.locator('[data-k="B4"]', { hasText: '$3.50' }).waitFor();
  const id = gina.url().split('/').pop().split('?')[0];
  const sh = (await api(gina, 'GET', `/files/${id}/content`)).body.content.sheets[0];
  if (sh.cells.B2 !== '1.5' || sh.cells.A4 !== 'Total' || !sh.formats?.A1?.b) throw new Error(JSON.stringify(sh));
  // An email without a table doesn't offer it.
  await gina.goto(`${B}/mail`);
  const plain = gina.locator('.msg-list li', { hasText: 'Agenda' }).first();
  await plain.locator('.msg-row').click();
  await gina.getByRole('button', { name: 'More for this message' }).click();
  await gina.getByRole('menuitem', { name: 'Save to Notes' }).waitFor();
  if (await gina.getByRole('menuitem', { name: 'Open tables in Sheets' }).count()) throw new Error('offered without a table');
  await gina.keyboard.press('Escape');
}, gina);
await step('an AI assistant makes a spreadsheet from an email’s tables (create_spreadsheet with from_email)', async () => {
  const tok = (await api(page, 'POST', '/tokens', { password: 'password123', name: 'Sheets helper', scope: 'write', days: 30 })).body.token;
  const call = (name, args) => page.evaluate(async ([t, n, a]) => (await (await fetch('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: n, arguments: a } }) })).json()).result, [tok, name, args]);
  const sent = (await call('list_mail', { folder: 'Sent', query: 'Quote table' })).structuredContent.messages;
  const r = await call('create_spreadsheet', { from_email: sent[0].id, name: 'Quote figures' });
  if (r.isError || r.structuredContent.name !== 'Quote figures') throw new Error(JSON.stringify(r));
  await page.goto(new URL(r.structuredContent.url, B).href);
  await page.locator('[data-k="B4"]', { hasText: '$3.50' }).waitFor();
  await page.locator('[data-k="A1"]', { hasText: 'Item' }).waitFor();
});
await step('Inbox ⋮ → List messages in Sheets, and a search’s results the same way', async () => {
  await gina.goto(`${B}/mail`);
  await refreshUntil(gina, gina.locator('.msg-list li', { hasText: 'Quote table' }));
  await gina.getByRole('button', { name: 'Options for Inbox' }).click();
  await gina.getByRole('menuitem', { name: 'List messages in Sheets' }).click();
  await gina.getByText(/^Made “Mail Inbox” \(\d+ emails\)$/).waitFor();
  await gina.getByRole('button', { name: 'Open', exact: true }).click();
  await gina.waitForURL(/\/sheets\//);
  await gina.locator('[data-k="E1"]', { hasText: 'Subject' }).waitFor();
  await gina.getByText('Agenda', { exact: true }).first().waitFor();
  await gina.goto(`${B}/mail?q=${encodeURIComponent('Quote table')}`);
  await gina.getByRole('button', { name: 'List these in Sheets' }).click();
  await gina.getByText(/^Made “Mail Inbox \(Quote table\)” \(2 emails\)$/).waitFor();
}, gina);
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
process.exit(failed ? 1 : 0);
