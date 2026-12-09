// Comments on a line of a text file in Drive: started by clicking a line (or typing its number), shown as a marker beside
// the line, and following the line when lines are added above it.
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
  p.on('console', (m) => m.type() === 'error' && !/40[0-49]|503|Content Security|sandboxed/.test(m.text()) && errors.push(`${who}: ${m.text()}`));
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
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; for (;;) { v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 150)); } };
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
  await page.getByRole('link', { name: 'Drive' }).waitFor();
});
const AXE = (await import('node:fs')).readFileSync(`${ROOT}/e2e/node_modules/axe-core/axe.min.js`, 'utf8');
const upload = (p, name, text) => p.evaluate(async ([n, t]) => (await fetch(`/api/files/upload?name=${encodeURIComponent(n)}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: t })).json(), [name, text]);
let json;
const SRC = ['# Sums', 'a = 1', 'b = 2', '', 'def total():', '    return a + b', '', 'print(total())'].join('\n') + '\n';
let f, first, second;
const dlg = () => page.getByRole('dialog', { name: 'report.py' });
await step('“Comment on a line”: click a line, write the comment; a marker shows on that line and the comment says “Line 3”', async () => {
  f = await upload(page, 'report.py', SRC);
  await page.goto(`${B}/drive`);
  await page.getByText('report.py').dblclick();
  const d = dlg();
  await d.getByLabel('Text of report.py').waitFor({ timeout: 15000 });
  if (await d.locator('.code-mark').count()) throw new Error('markers before any comment');
  await d.getByRole('button', { name: 'Comments' }).click();
  await d.getByRole('button', { name: 'Comment on a line' }).click();
  await d.getByRole('button', { name: 'Click a line…' }).waitFor();
  await d.locator('.code-line').nth(2).click();
  await d.getByLabel('New comment').fill('Why 2?');
  await d.getByRole('button', { name: 'Comment', exact: true }).click();
  await d.getByRole('button', { name: 'Comment on line 3', exact: true }).waitFor();
  await d.getByRole('button', { name: 'Line 3', exact: true }).waitFor();
  const list = (await api(page, 'GET', `/comments/${f.id}`)).body;
  first = list.find((c) => c.body === 'Why 2?');
  if (JSON.stringify(first.anchor) !== JSON.stringify({ line: 3, text: 'b = 2' })) throw new Error(JSON.stringify(first.anchor));
  // Picking is over: a click on another line starts nothing.
  await d.locator('.code-line').nth(0).click();
  if (await d.getByLabel('New comment').count()) throw new Error('a click on a line started a comment without being asked');
  await page.screenshot({ path: `${SP}/shots/line-comment.png` });
});
await step('by keyboard: “Comment on a line”, then the line’s number in “Go to line” and Enter', async () => {
  const d = dlg();
  await d.getByRole('button', { name: 'Comment on a line' }).click();
  await d.getByLabel('Go to line').fill('6');
  await d.getByLabel('Go to line').press('Enter');
  await d.getByLabel('New comment').fill('Name this better');
  await d.getByRole('button', { name: 'Comment', exact: true }).click();
  await d.getByRole('button', { name: 'Comment on line 6', exact: true }).waitFor();
  second = (await api(page, 'GET', `/comments/${f.id}`)).body.find((c) => c.body === 'Name this better');
  if (JSON.stringify(second.anchor) !== JSON.stringify({ line: 6, text: '    return a + b' })) throw new Error(JSON.stringify(second.anchor));
  await d.getByRole('button', { name: /Comments \(2\)/ }).waitFor();
});
await step('clicking a marker opens its comment; clicking the comment’s “Line 6” brings that line into view', async () => {
  const d = dlg();
  await d.getByRole('button', { name: 'Comment on line 3', exact: true }).click();
  await d.locator('.comment-thread.active').getByText('Why 2?').waitFor();
  if (!(await d.getByRole('button', { name: 'Comment on line 3', exact: true }).evaluate((el) => el.classList.contains('on')))) throw new Error('the marker of the open comment is not picked out');
  await d.getByRole('button', { name: 'Line 6', exact: true }).click();
  await until(() => d.locator('.code-line.target').evaluate((el) => el.textContent.includes('return a + b')).catch(() => false));
  await page.keyboard.press('Escape');
});
await step('lines added above: the comments follow their lines (5 and 8), and what is kept follows too; a line then rewritten stays where it is and says it changed', async () => {
  const v = (await api(page, 'GET', `/files/${f.id}/source-text`)).body.version;
  const r = await api(page, 'PUT', `/files/${f.id}/source-text`, { text: `#!/usr/bin/env python3\n# Written by Olivia\n${SRC}`, version: v });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  await page.goto(`${B}/drive?preview=${f.id}&comment=${second.id}`);
  const d = dlg();
  await d.getByRole('button', { name: 'Comment on line 8', exact: true }).waitFor({ timeout: 15000 });
  await d.getByRole('button', { name: 'Comment on line 5', exact: true }).waitFor();
  if (await d.locator('.code-mark').count() !== 2) throw new Error('not two markers');
  await d.getByRole('button', { name: 'Line 8', exact: true }).waitFor();
  await d.getByRole('button', { name: 'Line 5', exact: true }).waitFor();
  // The link was to the second comment: its marker is picked out and its line is the one gone to.
  await until(() => d.locator('.code-line.target').evaluate((el) => el.textContent.includes('return a + b')).catch(() => false));
  if (!(await d.getByRole('button', { name: 'Comment on line 8', exact: true }).evaluate((el) => el.classList.contains('on')))) throw new Error('linked comment not picked out');
  // What is kept follows the line too, so a later rewrite of that line leaves the comment where the line is.
  const kept = (await api(page, 'GET', `/comments/${f.id}`)).body.find((c) => c.id === first.id).anchor;
  if (kept.line !== 5 || kept.text !== 'b = 2') throw new Error(JSON.stringify(kept));
  await page.screenshot({ path: `${SP}/shots/line-comment-moved.png` });
  await page.keyboard.press('Escape');
  const v2 = (await api(page, 'GET', `/files/${f.id}/source-text`)).body.version;
  await api(page, 'PUT', `/files/${f.id}/source-text`, { text: `#!/usr/bin/env python3\n# Written by Olivia\n${SRC.replace('b = 2', 'b = 3')}`, version: v2 });
  await page.goto(`${B}/drive?preview=${f.id}&comment=${first.id}`);
  await dlg().getByRole('button', { name: 'Line 5 (since changed)', exact: true }).waitFor({ timeout: 15000 });
  await dlg().getByRole('button', { name: 'Comment on line 5', exact: true }).waitFor();
  await dlg().getByRole('button', { name: 'Comment on line 8', exact: true }).waitFor();
  // The comment says how its line read when it was made; the one whose line is unchanged says nothing more.
  const was = dlg().locator('.comment-thread').filter({ hasText: 'Why 2?' }).locator('.comment-was');
  if ((await was.textContent()) !== 'It read: b = 2') throw new Error(JSON.stringify(await was.textContent()));
  if (await dlg().locator('.comment-was').count() !== 1) throw new Error('“It read” on a line that did not change');
  await until(() => dlg().locator('.code-line.target').evaluate((el) => el.textContent.includes('b = 3')).catch(() => false));
  await page.screenshot({ path: `${SP}/shots/line-comment-rewritten.png` });
});
await step('a resolved comment’s marker goes; the view passes an accessibility check', async () => {
  const d = dlg();
  const r = await api(page, 'PATCH', `/comments/${f.id}/${first.id}`, { resolved: true });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  await until(async () => (await d.locator('.code-mark').count()) === 1);
  await page.evaluate(AXE);
  const v = await page.evaluate(async () => (await window.axe.run(document.querySelector('[role=dialog]'), { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } })).violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).join(', ')}`));
  if (v.length) throw new Error(v.join(' | '));
  await page.keyboard.press('Escape');
});
await step('someone who may only view sees the markers and comments, but has no “Comment on a line”', async () => {
  const kim = (await api(page, 'POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' })).body;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kim.id, role: 'viewer' }] });
  const k = await mk('kim');
  await k.goto(B);
  await k.getByLabel('Email address').fill('kim@acme.com');
  await k.getByLabel('Password').fill('password123');
  await k.getByRole('button', { name: 'Sign in' }).click();
  await k.getByRole('link', { name: 'Drive' }).first().waitFor();
  await k.goto(`${B}/drive?preview=${f.id}`);
  const d = k.getByRole('dialog', { name: 'report.py' });
  await d.getByRole('button', { name: 'Comment on line 8', exact: true }).click({ timeout: 15000 });
  await d.locator('.comment-thread.active').getByText('Name this better').waitFor();
  if (await d.getByRole('button', { name: 'Comment on a line' }).count()) throw new Error('a viewer is offered “Comment on a line”');
  await d.locator('.code-line').nth(0).click();
  if (await d.getByLabel('New comment').count()) throw new Error('a viewer started a comment');
});
await step('a link to a line: click a line’s number (or Go to line), “Copy link to line 7”; the link opens the file at that line', async () => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: B });
  await page.goto(`${B}/drive?preview=${f.id}`);
  const d = dlg();
  await d.getByLabel('Text of report.py').waitFor({ timeout: 15000 });
  if (await d.getByRole('button', { name: /Copy link to line/ }).count()) throw new Error('offered before a line is chosen');
  await d.locator('.code-line').nth(6).locator('.code-num').click();
  await d.getByRole('button', { name: 'Copy link to line 7' }).click();
  await d.getByText('Link to line 7 copied').waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  if (link !== `${B}/drive?preview=${f.id}&line=7`) throw new Error(link);
  if (await d.getByLabel('New comment').count()) throw new Error('clicking a number started a comment');
  // Clicking the number again lets go of the line.
  await d.locator('.code-line').nth(6).locator('.code-num').click();
  if (await d.locator('.code-line.target').count()) throw new Error('still picked out');
  await d.getByLabel('Go to line').fill('2');
  await d.getByLabel('Go to line').press('Enter');
  await d.getByRole('button', { name: 'Copy link to line 2' }).waitFor();
  // Opening the link: the line is the one picked out, and the address is tidied.
  await page.goto(link);
  await until(() => dlg().locator('.code-line.target').evaluate((el) => el.textContent.includes('def total')).catch(() => false), 15000);
  await dlg().getByRole('button', { name: 'Copy link to line 7' }).waitFor();
  await until(() => !page.url().includes('line='));
  // A line the file doesn't have, or nonsense: the file just opens.
  await page.goto(`${B}/drive?preview=${f.id}&line=999`);
  await dlg().getByLabel('Text of report.py').waitFor({ timeout: 15000 });
  if (await dlg().locator('.code-line.target').count()) throw new Error('a line picked out for line 999');
  await page.goto(`${B}/drive?preview=${f.id}&line=abc`);
  await dlg().getByLabel('Text of report.py').waitFor({ timeout: 15000 });
});
await step('the link pasted in Chat shows as a card with the line as it reads; the card opens the file at that line', async () => {
  const kim = (await api(page, 'GET', '/users/directory')).body.find((u) => u.username === 'kim@acme.com');
  const dm = (await api(page, 'POST', '/chat/dm', { user_id: kim.id })).body.id;
  const sent = await api(page, 'POST', `/chat/channels/${dm}/messages`, { body: `Look at this: ${B}/drive?preview=${f.id}&line=7` });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  await page.goto(`${B}/chat/${dm}`);
  const card = page.locator('.file-card').filter({ hasText: 'report.py' });
  await card.getByText('Line 7: “def total():”').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/line-card.png` });
  await card.click();
  await until(() => dlg().locator('.code-line.target').evaluate((el) => el.textContent.includes('def total')).catch(() => false), 15000);
});
await step('searching Drive for words inside a text file says the line, and opens the file there', async () => {
  await page.goto(`${B}/drive/search?q=${encodeURIComponent('def total')}`);
  const row = page.locator('.files tbody tr').filter({ hasText: 'report.py' });
  await until(async () => { if (await row.getByText('Line 7').count()) return true; await page.reload(); await page.waitForTimeout(700); return false; }, 20000);
  await row.locator('.name-text').dblclick();
  await until(() => dlg().locator('.code-line.target').evaluate((el) => el.textContent.includes('def total')).catch(() => false), 15000);
  await page.screenshot({ path: `${SP}/shots/line-search.png` });
  await page.keyboard.press('Escape');
  // Found by its name: it opens at the top, with no line picked out.
  await page.goto(`${B}/drive/search?q=report`);
  await page.locator('.files tbody tr').filter({ hasText: 'report.py' }).locator('.name-text').dblclick();
  await dlg().getByLabel('Text of report.py').waitFor({ timeout: 15000 });
  if (await dlg().locator('.code-line.target').count()) throw new Error('a line picked out for a name match');
});
await step('“Search everything” at the top: a match inside a text file says the line and opens the file there', async () => {
  await page.goto(`${B}/drive`);
  const box = page.getByRole('combobox', { name: 'Search everything' }).or(page.getByPlaceholder('Search everything')).first();
  await box.fill('def total');
  const hit = page.getByRole('option').filter({ hasText: 'report.py' }).first();
  await hit.getByText(/Line 7/).waitFor({ timeout: 15000 });
  await hit.click();
  await until(() => dlg().locator('.code-line.target').evaluate((el) => el.textContent.includes('def total')).catch(() => false), 15000);
});
await step('an older link to an uploaded file (/drive?file=…, as the assistant and Email collaborators gave) opens the file too', async () => {
  await page.goto(`${B}/drive?file=${f.id}`);
  await dlg().getByLabel('Text of report.py').waitFor({ timeout: 15000 });
  await until(() => !page.url().includes('file='));
});
await step('“Search everything”: an uploaded file found by its name opens its preview (not a Drive search for the name)', async () => {
  await page.goto(`${B}/drive`);
  const box = page.getByRole('combobox', { name: 'Search everything' }).or(page.getByPlaceholder('Search everything')).first();
  await box.fill('report.py');
  await page.getByRole('option').filter({ hasText: 'report.py' }).first().click();
  await dlg().getByLabel('Text of report.py').waitFor({ timeout: 15000 });
  if (page.url().includes('/drive/search')) throw new Error(page.url());
  if (await dlg().locator('.code-line.target').count()) throw new Error('a line picked out for a name match');
});
await step('a run of lines: Shift+click a second number (or 2-4 in Go to line), “Copy link to lines 7–8”; the link and its Chat card open the file at those lines', async () => {
  await page.goto(`${B}/drive?preview=${f.id}`);
  const d = dlg();
  await d.getByLabel('Text of report.py').waitFor({ timeout: 15000 });
  await d.locator('.code-line').nth(6).locator('.code-num').click();
  await d.locator('.code-line').nth(7).locator('.code-num').click({ modifiers: ['Shift'] });
  if (await d.locator('.code-line.target').count() !== 2) throw new Error(`picked out: ${await d.locator('.code-line.target').count()}`);
  await d.getByRole('button', { name: 'Copy link to lines 7–8' }).click();
  await d.getByText('Link to lines 7–8 copied').waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  if (link !== `${B}/drive?preview=${f.id}&line=7-8`) throw new Error(link);
  // Shift+click above the run stretches it upwards; a plain click goes back to one line.
  await d.locator('.code-line').nth(4).locator('.code-num').click({ modifiers: ['Shift'] });
  await d.getByRole('button', { name: 'Copy link to lines 5–8' }).waitFor();
  await d.locator('.code-line').nth(1).locator('.code-num').click();
  await d.getByRole('button', { name: 'Copy link to line 2', exact: true }).waitFor();
  await d.getByLabel('Go to line').fill('2-4');
  await d.getByLabel('Go to line').press('Enter');
  await d.getByRole('button', { name: 'Copy link to lines 2–4' }).waitFor();
  if (await d.locator('.code-line.target').count() !== 3) throw new Error('2-4 is not three lines');
  await page.screenshot({ path: `${SP}/shots/line-range.png` });
  // The link.
  await page.goto(link);
  await dlg().getByRole('button', { name: 'Copy link to lines 7–8' }).waitFor({ timeout: 15000 });
  const picked = await dlg().locator('.code-line.target').evaluateAll((els) => els.map((el) => el.textContent.replace(/^\s*\d+/, '').trim()));
  if (JSON.stringify(picked) !== JSON.stringify(['def total():', 'return a + b'])) throw new Error(JSON.stringify(picked));
  // A run past the end of the file stops at its last line.
  await page.goto(`${B}/drive?preview=${f.id}&line=9-500`);
  await dlg().getByRole('button', { name: 'Copy link to lines 9–10' }).waitFor({ timeout: 15000 });
  // In Chat.
  const kim = (await api(page, 'GET', '/users/directory')).body.find((u) => u.username === 'kim@acme.com');
  const dm = (await api(page, 'POST', '/chat/dm', { user_id: kim.id })).body.id;
  await api(page, 'POST', `/chat/channels/${dm}/messages`, { body: `These two: ${link}` });
  await page.goto(`${B}/chat/${dm}`);
  const card = page.locator('.file-card').filter({ hasText: 'Lines 7–8: “def total():”' });
  await card.waitFor({ timeout: 15000 });
  await card.click();
  await dlg().getByRole('button', { name: 'Copy link to lines 7–8' }).waitFor({ timeout: 15000 });
});
await step('the lines picked out: “Copy lines 7–8” copies their text; with one line picked out, “New comment on line 9” starts a comment on it', async () => {
  await page.goto(`${B}/drive?preview=${f.id}&line=7-8`);
  const d = dlg();
  await d.getByRole('button', { name: 'Copy lines 7–8', exact: true }).click({ timeout: 15000 });
  await d.getByText('Lines 7–8 copied').waitFor();
  const got = await page.evaluate(() => navigator.clipboard.readText());
  if (got !== 'def total():\n    return a + b') throw new Error(JSON.stringify(got));
  await d.getByRole('button', { name: 'Comments' }).click();
  await d.getByRole('button', { name: 'New comment on lines 7–8', exact: true }).waitFor(); // (made in a step of its own below)
  await d.locator('.code-line').nth(9).locator('.code-num').click();
  await d.getByRole('button', { name: 'Copy line 10', exact: true }).click();
  if (await page.evaluate(() => navigator.clipboard.readText()) !== 'print(total())') throw new Error('line 10 not copied');
  await d.getByRole('button', { name: 'New comment on line 10' }).click();
  await d.getByLabel('New comment').fill('Log this instead');
  await d.getByRole('button', { name: 'Comment', exact: true }).click();
  await d.getByRole('button', { name: 'Comment on line 10', exact: true }).waitFor();
  const made = (await api(page, 'GET', `/comments/${f.id}`)).body.find((c) => c.body === 'Log this instead');
  if (JSON.stringify(made.anchor) !== JSON.stringify({ line: 10, text: 'print(total())' })) throw new Error(JSON.stringify(made.anchor));
});
await step('a view-only file (downloading off): no “Copy lines” for the viewer, as there is no “Copy all”', async () => {
  await api(page, 'PATCH', `/files/${f.id}`, { no_download: true });
  const k = await mk('kim2');
  await k.goto(B);
  await k.getByLabel('Email address').fill('kim@acme.com');
  await k.getByLabel('Password').fill('password123');
  await k.getByRole('button', { name: 'Sign in' }).click();
  await k.getByRole('link', { name: 'Drive' }).first().waitFor();
  await k.goto(`${B}/drive?preview=${f.id}&line=7-8`);
  const d = k.getByRole('dialog', { name: 'report.py' });
  await d.getByRole('button', { name: 'Copy link to lines 7–8' }).waitFor({ timeout: 15000 });
  if (await d.getByRole('button', { name: /^Copy lines?/ }).count()) throw new Error('a view-only viewer is offered Copy lines');
});
await step('Edit with a line picked out puts the caret on that line; “Line 7, column 1” follows the caret', async () => {
  await page.goto(`${B}/drive?preview=${f.id}&line=7`);
  const d = dlg();
  await d.getByRole('button', { name: 'Copy link to line 7' }).waitFor({ timeout: 15000 });
  await d.getByRole('button', { name: 'Edit', exact: true }).click();
  const box = d.getByLabel('Edit report.py');
  await box.waitFor();
  await d.getByText('Line 7, column 1').waitFor();
  const sel = await box.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
  if (sel !== 'def total():') throw new Error(JSON.stringify(sel));
  if (!(await box.evaluate((el) => document.activeElement === el))) throw new Error('the editor is not focused');
  await page.keyboard.press('End');
  await d.getByText('Line 7, column 13').waitFor();
  await page.keyboard.press('ArrowDown');
  await d.getByText('Line 8, column 13').waitFor();
  await page.keyboard.type('  # sum');
  await d.getByText('Line 8, column 20').waitFor();
  await page.screenshot({ path: `${SP}/shots/line-edit.png` });
  await d.getByRole('button', { name: 'Cancel' }).click();
  // With no line picked out, the editor opens at the top.
  await d.locator('.code-line').nth(6).locator('.code-num').click();
  if (await d.locator('.code-line.target').count()) throw new Error('line 7 still picked out');
  await d.getByRole('button', { name: 'Edit', exact: true }).click();
  await d.getByText('Line 1, column 1').waitFor();
  await d.getByRole('button', { name: 'Cancel' }).click();
});
await step('“Upload new version” over the file and restoring the earlier one: the comment stays on its own “}”, not the nearest', async () => {
  const first = 'server {\n  listen 80;\n}\nserver {\n  listen 443;\n}\n';
  const conf = await page.evaluate(async (t) => (await fetch('/api/files/upload?name=site.conf', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: t })).json(), first);
  const c = await api(page, 'POST', `/comments/${conf.id}`, { body: 'Close this one too?', anchor: { line: 6, text: '}' } });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body));
  await page.goto(B + '/drive');
  await page.getByLabel('Actions for site.conf').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Upload new version' }).click()]);
  // A block added in the middle: line 6 of the new text is that block's “}”.
  await chooser.setFiles({ name: 'site.conf', mimeType: 'text/plain', buffer: Buffer.from('server {\n  listen 80;\n}\nupstream app {\n  server 10.0.0.2;\n}\n\n\nserver {\n  listen 443;\n}\n') });
  await page.getByText('New version of site.conf uploaded').waitFor();
  await page.goto(`${B}/drive?preview=${conf.id}&comment=${c.body.comment.id}`);
  const d = page.getByRole('dialog', { name: 'site.conf' });
  await d.getByRole('button', { name: 'Comment on line 11', exact: true }).waitFor({ timeout: 15000 });
  await d.getByRole('button', { name: 'Line 11', exact: true }).waitFor();
  if (await d.locator('.code-mark').count() !== 1) throw new Error('more than the one marker');
  await page.screenshot({ path: `${SP}/shots/line-comment-new-version.png` });
  await page.keyboard.press('Escape');
  // Back to the first version from Version history: the comment is on line 6 again.
  await page.goto(B + '/drive');
  await page.getByLabel('Actions for site.conf').click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  const vh = page.getByRole('dialog', { name: 'Version history: site.conf' });
  await vh.getByRole('button', { name: /^Restore/ }).first().click();
  await page.getByRole('button', { name: 'Restore', exact: true }).last().click();
  await page.getByText(/^Restored the version from/).waitFor();
  const kept = (await api(page, 'GET', `/comments/${conf.id}`)).body.find((x) => x.id === c.body.comment.id).anchor;
  if (kept.line !== 6 || kept.changed) throw new Error(JSON.stringify(kept));
  await page.goto(`${B}/drive?preview=${conf.id}`);
  await page.getByRole('dialog', { name: 'site.conf' }).getByRole('button', { name: 'Comment on line 6', exact: true }).waitFor({ timeout: 15000 });
  await page.keyboard.press('Escape');
});
await step('a comment on a run of lines: Shift+click to pick them out, “New comment on lines 2–4”; its marker shows the whole run, and it grows when a line is added inside', async () => {
  const run = await upload(page, 'run.py', 'def main():\n    a = 1\n    b = 2\n    return a + b\n\nmain()\n');
  await page.goto(`${B}/drive?preview=${run.id}`);
  const d = page.getByRole('dialog', { name: 'run.py' });
  await d.getByLabel('Text of run.py').waitFor({ timeout: 15000 });
  await d.getByRole('button', { name: 'Comments' }).click();
  await d.locator('.code-line').nth(1).locator('.code-num').click();
  await d.getByRole('button', { name: 'New comment on line 2', exact: true }).waitFor();
  await d.locator('.code-line').nth(3).locator('.code-num').click({ modifiers: ['Shift'] });
  await d.getByRole('button', { name: 'New comment on lines 2–4', exact: true }).click();
  await d.getByLabel('New comment').fill('One line would do');
  await d.getByRole('button', { name: 'Comment', exact: true }).click();
  await d.getByRole('button', { name: 'Lines 2–4', exact: true }).waitFor();
  const made = (await api(page, 'GET', `/comments/${run.id}`)).body.find((c) => c.body === 'One line would do');
  if (JSON.stringify(made.anchor) !== JSON.stringify({ line: 2, text: '    a = 1', lines: 3 })) throw new Error(JSON.stringify(made.anchor));
  // Pick another line, then the marker: the whole run is picked out again.
  await d.locator('.code-line').nth(5).locator('.code-num').click();
  if (await d.locator('.code-line.target').count() !== 1) throw new Error('line 6 not the one picked out');
  // Every line of the run carries the comment's bar, before it is opened; the marker names the run.
  if (await d.locator('.code-line.commented').count() !== 3) throw new Error(`${await d.locator('.code-line.commented').count()} lines marked as commented`);
  await d.getByRole('button', { name: 'Comment on lines 2–4', exact: true }).click();
  await until(async () => (await d.locator('.code-line.target').count()) === 3);
  if (!(await d.locator('.code-line.target').first().evaluate((el) => el.textContent.includes('a = 1')))) throw new Error('the run does not start at line 2');
  await page.screenshot({ path: `${SP}/shots/line-comment-run.png` });
  await page.evaluate(AXE);
  const v = await page.evaluate(async () => (await window.axe.run(document.querySelector('[role=dialog]'), { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } })).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 120)}`));
  if (v.length) throw new Error(v.join(' | '));
  await page.keyboard.press('Escape');
  // A line added at the top and one inside the run (saved in the editor's way): lines 3–6.
  const ver = (await api(page, 'GET', `/files/${run.id}/source-text`)).body.version;
  const r = await api(page, 'PUT', `/files/${run.id}/source-text`, { text: '# sums\ndef main():\n    a = 1\n    # the second\n    b = 2\n    return a + b\n\nmain()\n', version: ver });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  await page.goto(`${B}/drive?preview=${run.id}&comment=${made.id}`);
  const d2 = page.getByRole('dialog', { name: 'run.py' });
  await d2.getByRole('button', { name: 'Lines 3–6', exact: true }).waitFor({ timeout: 15000 });
  await until(async () => (await d2.locator('.code-line.target').count()) === 4); // the link to the comment shows its lines
  await d2.getByRole('button', { name: 'Comment on lines 3–6', exact: true }).waitFor();
  if (await d2.locator('.code-line.commented').count() !== 4) throw new Error('not four lines marked as commented');
  await d2.getByRole('button', { name: 'Lines 3–6', exact: true }).click();
  if (await d2.locator('.code-line.target').count() !== 4) throw new Error('the comment’s “Lines 3–6” does not show its lines');
  await page.keyboard.press('Escape');
});
await step('the bell says which lines: “assigned you a comment on lines 2–3 of …”; opening it shows those lines, and the task is named for them', async () => {
  const kimId = (await api(page, 'GET', '/users')).body.find((u) => u.username === 'kim@acme.com').id;
  const yaml = await upload(page, 'rollout.yaml', 'name: shop\nreplicas: 3\nimage: shop\nport: 80\n');
  await api(page, 'PUT', `/files/${yaml.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }] });
  const c = await api(page, 'POST', `/comments/${yaml.id}`, { body: 'Pin these two', anchor: { line: 2, text: 'replicas: 3', lines: 2 }, assign: kimId });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body));
  const k = await mk('kim2');
  await k.goto(B);
  await k.getByLabel('Email address').fill('kim@acme.com');
  await k.getByLabel('Password').fill('password123');
  await k.getByRole('button', { name: 'Sign in' }).click();
  await k.getByRole('button', { name: /^Notifications/ }).click({ timeout: 15000 });
  await k.getByText('Olivia Owner assigned you a comment on lines 2–3 of “rollout.yaml”').click();
  const d = k.getByRole('dialog', { name: 'rollout.yaml' });
  await d.getByRole('button', { name: 'Lines 2–3', exact: true }).waitFor({ timeout: 15000 });
  await until(async () => (await d.locator('.code-line.target').count()) === 2);
  await k.screenshot({ path: `${SP}/shots/line-comment-notified.png` });
  await k.goto(`${B}/tasks`);
  await k.getByText('Pin these two').first().click();
  await k.getByText('Comment on lines 2–3 of rollout.yaml').first().waitFor();
}, page);
await step('“Who changed line N?”: the colleague who rewrote the line, or that it is as the file was added; not offered for a run of lines', async () => {
  const kimId = (await api(page, 'GET', '/users')).body.find((u) => u.username === 'kim@acme.com').id;
  const who = await upload(page, 'who.py', 'a = 1\nb = 2\nprint(a + b)\n');
  await api(page, 'PUT', `/files/${who.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }] });
  const k = await mk('kim3');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const v = (await api(k, 'GET', `/files/${who.id}/source-text`)).body.version;
  const r = await api(k, 'PUT', `/files/${who.id}/source-text`, { text: '# sums\na = 1\nb = 3\nprint(a + b)\n', version: v });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  // Olivia saves too (a last line), so Kim's change is an earlier version.
  const v2 = (await api(page, 'GET', `/files/${who.id}/source-text`)).body.version;
  await api(page, 'PUT', `/files/${who.id}/source-text`, { text: '# sums\n\na = 1\nb = 3\nprint(a + b)\nprint(a)\n', version: v2 });
  await page.goto(`${B}/drive?preview=${who.id}`);
  const d = page.getByRole('dialog', { name: 'who.py' });
  await d.getByLabel('Text of who.py').waitFor({ timeout: 15000 });
  if (await d.getByRole('button', { name: /^Who changed line/ }).count()) throw new Error('offered with no line picked out');
  await d.locator('.code-line').nth(3).locator('.code-num').click();
  await d.getByRole('button', { name: 'Who changed line 4?', exact: true }).click();
  const said = d.locator('.code-who > p > span').first();
  await said.waitFor();
  if (!/^Line 4 was last changed by Kim Park, .+\. It was line 3 then\. Before, it read “b = 2”\.$/.test(await said.textContent())) throw new Error(await said.textContent());
  // …and its earlier wording, with who wrote that.
  const earlier = d.locator('.code-who-earlier li');
  if (await earlier.count() !== 1 || !/^“b = 2”: as the file was added by Olivia Owner, .+$/.test(await earlier.first().textContent())) throw new Error(`earlier: ${await earlier.allTextContents()}`);
  await page.screenshot({ path: `${SP}/shots/who-changed-line.png` });
  // “See that change”: everything Kim's save changed (a line added on top, b rewritten), not what came after.
  await d.locator('.code-who').getByRole('button', { name: 'See that change' }).click();
  const kimsChange = page.getByRole('dialog', { name: 'What changed: who.py' });
  await kimsChange.getByText('2 lines added').waitFor();
  const kimsText = (await kimsChange.locator('.version-diff').textContent()).replace(/\s+/g, ' ');
  for (const t of ['Added: # sums', 'Removed: b = 2', 'Added: b = 3']) if (!kimsText.includes(t)) throw new Error(`no “${t}” in: ${kimsText}`);
  if (kimsText.includes('print(a)')) throw new Error('shows the later save too');
  await kimsChange.getByRole('button', { name: '← Back to the file' }).click();
  await page.evaluate(AXE);
  const viol = await page.evaluate(async () => (await window.axe.run(document.querySelector('[role=dialog]'), { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } })).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 120)}`));
  if (viol.length) throw new Error(viol.join(' | '));
  // Another line: the earlier answer goes; this one is as the file was added.
  await d.locator('.code-line').nth(2).locator('.code-num').click();
  if (await d.locator('.code-who').count()) throw new Error('the answer for line 4 stays under line 3');
  await d.getByRole('button', { name: 'Who changed line 3?', exact: true }).click();
  await until(async () => /^Line 3 is as it was when the file was added by Olivia Owner, .+\.$/.test(await said.textContent().catch(() => '')));
  if (await earlier.count()) throw new Error('earlier wordings for a line never changed');
  await d.locator('.code-line').nth(5).locator('.code-num').click();
  await d.getByRole('button', { name: 'Who changed line 6?', exact: true }).click();
  await until(async () => /^Line 6 was added by Olivia Owner, .+ \(the latest save\)\.$/.test(await said.textContent().catch(() => '')));
  await d.locator('.code-line').nth(3).locator('.code-num').click({ modifiers: ['Shift'] });
  if (await d.getByRole('button', { name: /^Who changed line/ }).count()) throw new Error('offered for a run of lines');
  await page.keyboard.press('Escape');
});
await step('opening a text file a colleague changed since you last opened it: a line says who and how much, the changed lines are marked, once; the file list marks it “Changed” until then, or until “Mark as seen”', async () => {
  const who = (await api(page, 'GET', '/files?view=search&q=who.py')).body.find((x) => x.name === 'who.py');
  const k = await mk('kim4');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const v = (await api(k, 'GET', `/files/${who.id}/source-text`)).body.version;
  // (Olivia last opened it in the step before: # sums / blank / a = 1 / b = 3 / print(a + b) / print(a).)
  const r = await api(k, 'PUT', `/files/${who.id}/source-text`, { text: '# sums\n\na = 10\nb = 3\nprint(a + b)\n# done\n', version: v });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  // Search: the “Changes” filter set to “Changed since I opened it” finds just that file.
  await page.goto(`${B}/drive/search?q=.py`);
  await page.locator('tbody tr .name-text').nth(1).waitFor({ timeout: 15000 });
  await page.getByLabel('Changes', { exact: true }).selectOption({ label: 'Changed since I opened it' });
  await until(async () => (await page.locator('tbody tr .name-text').count()) === 1);
  if (!(await page.locator('tbody tr .name-text').first().textContent()).startsWith('who.py')) throw new Error(await page.locator('tbody tr .name-text').first().textContent());
  if (!page.url().includes('changed=1')) throw new Error(page.url());
  // On Home, Recent files marks it too.
  await page.goto(`${B}/home`);
  const homePill = page.getByRole('region', { name: 'Recent files' }).locator('li', { hasText: 'who.py' }).locator('.changed-pill');
  await homePill.waitFor({ timeout: 15000 });
  if (await homePill.getAttribute('title') !== 'Kim Park changed this since you last opened it') throw new Error(await homePill.getAttribute('title'));
  if (await page.getByRole('region', { name: 'Recent files' }).locator('.changed-pill').count() !== 1) throw new Error('Home marks more than the one');
  // …and a card of its own lists every changed file, with who changed it.
  const card = page.getByRole('region', { name: 'Changed since you opened them' });
  const row = card.locator('li', { hasText: 'who.py' });
  await row.waitFor({ timeout: 15000 });
  if (!(await row.textContent()).includes('· Kim Park')) throw new Error(await row.textContent());
  if (await card.locator('li').count() !== 1) throw new Error(`card lists: ${await card.locator('li').allTextContents()}`);
  await page.screenshot({ path: `${SP}/shots/changed-on-home.png` });
  // In the file list first: “Changed” beside the name, and who by; not on a file nobody else touched.
  if (who.parent_id) throw new Error('who.py is expected in My Drive itself');
  await page.goto(`${B}/drive`);
  const pill = page.locator('tr', { hasText: 'who.py' }).locator('.changed-pill');
  await pill.waitFor({ timeout: 15000 });
  if (await pill.getAttribute('title') !== 'Kim Park changed this since you last opened it') throw new Error(await pill.getAttribute('title'));
  if (await page.locator('.changed-pill').count() !== 1) throw new Error(`marked: ${await page.locator('tr:has(.changed-pill)').allTextContents()}`);
  // Beside Recent in the sidebar: how many there are.
  const beside = page.locator('a.subnav-item', { hasText: 'Recent' }).locator('.count');
  await until(async () => (await beside.count()) && (await beside.textContent()) === '1');
  if (await beside.getAttribute('aria-label') !== '1 changed since you opened it') throw new Error(await beside.getAttribute('aria-label'));
  // “Changed since you opened them · 1” above the list leaves only that file; pressed again, all are back. In tiles it is marked too.
  const only = page.getByRole('button', { name: 'Changed since you opened them · 1' });
  const names = () => page.locator('tbody tr .name-text').allTextContents();
  const all = (await names()).length;
  if (all < 2) throw new Error(`only ${all} files listed`);
  await only.click();
  await until(async () => (await names()).length === 1);
  if (!(await names())[0].startsWith('who.py') || await only.getAttribute('aria-pressed') !== 'true') throw new Error(`left: ${await names()}`);
  await page.screenshot({ path: `${SP}/shots/changed-in-list.png` });
  await only.click();
  await until(async () => (await names()).length === all);
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await page.locator('.file-grid .changed-pill').waitFor();
  if (await page.locator('.file-grid .changed-pill').count() !== 1) throw new Error('tiles: not just the one marked');
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await page.locator('tbody tr .name-text').first().waitFor();
  await page.goto(`${B}/drive?preview=${who.id}`);
  const d = page.getByRole('dialog', { name: 'who.py' });
  const note = d.locator('.code-since');
  await note.waitFor({ timeout: 15000 });
  const said = await note.locator('span').first().textContent();
  if (!/^Kim Park changed 2 lines since you last opened this file \(.+\): their numbers are marked\.$/.test(said)) throw new Error(said);
  const marked = await d.locator('.code-line.changed .code-num').allTextContents();
  if (marked.join() !== '3,6') throw new Error(`marked: ${marked}`);
  await note.getByRole('button', { name: 'Go to the first' }).click();
  await until(() => d.locator('.code-line.target').evaluate((el) => el.textContent.includes('a = 10')).catch(() => false));
  await page.screenshot({ path: `${SP}/shots/changed-since.png` });
  await page.evaluate(AXE);
  const viol = await page.evaluate(async () => (await window.axe.run(document.querySelector('[role=dialog]'), { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } })).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 120)}`));
  if (viol.length) throw new Error(viol.join(' | '));
  // “See what changed”: the file as she last saw it compared with now.
  await note.getByRole('button', { name: 'See what changed' }).click();
  const diff = page.getByRole('dialog', { name: 'What changed: who.py' });
  await diff.getByText('2 lines added').waitFor();
  await diff.getByText('2 removed').waitFor();
  const shown = (await diff.locator('.version-diff').textContent()).replace(/\s+/g, ' ');
  for (const t of ['Removed: a = 1', 'Added: a = 10', 'Removed: print(a)', 'Added: # done']) if (!shown.includes(t)) throw new Error(`no “${t}” in: ${shown}`);
  await page.screenshot({ path: `${SP}/shots/changed-since-diff.png` });
  await diff.getByRole('button', { name: '← Back to the file' }).click();
  if (await diff.count()) throw new Error('the comparison stays open');
  await note.getByRole('button', { name: 'Hide' }).click();
  if (await note.count() || await d.locator('.code-line.changed').count()) throw new Error('still shown after Hide');
  // Opened again: she has seen it now.
  await page.goto(`${B}/drive?preview=${who.id}`);
  await page.getByRole('dialog', { name: 'who.py' }).getByLabel('Text of who.py').waitFor({ timeout: 15000 });
  if (await page.locator('.code-since').count()) throw new Error('told a second time');
  await page.keyboard.press('Escape');
  await page.goto(`${B}/drive`);
  await page.locator('tr', { hasText: 'who.py' }).first().waitFor({ timeout: 15000 });
  if (await page.locator('.changed-pill').count()) throw new Error('still marked in the list after opening it');
  if (await page.locator('a.subnav-item', { hasText: 'Recent' }).locator('.count').count()) throw new Error('still counted beside Recent');
  if (await page.getByRole('button', { name: /Changed since you opened them/ }).count()) throw new Error('the button stays with nothing changed');
  // Kim saves again: “Mark as seen” in the file's menu takes the marker off without opening it, and opening it then says nothing.
  if (await page.getByRole('button', { name: 'Actions for who.py', exact: true }).click().then(() => page.getByRole('menuitem', { name: 'Mark as seen' }).count())) throw new Error('“Mark as seen” offered with nothing changed');
  await page.keyboard.press('Escape');
  const v2 = (await api(k, 'GET', `/files/${who.id}/source-text`)).body.version;
  const r2 = await api(k, 'PUT', `/files/${who.id}/source-text`, { text: '# sums\n\na = 10\nb = 4\nprint(a + b)\n# done\n', version: v2 });
  if (r2.status !== 200) throw new Error(JSON.stringify(r2.body));
  // (No reload: the marker and the number beside Recent turn up by themselves.)
  await until(async () => (await page.locator('a.subnav-item', { hasText: 'Recent' }).locator('.count').count()) === 1, 15000);
  await page.locator('tr', { hasText: 'who.py' }).locator('.changed-pill').waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Actions for who.py', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Mark as seen' }).click();
  await page.getByText('No longer marked as changed').waitFor();
  await until(async () => !(await page.locator('.changed-pill').count()));
  await page.goto(`${B}/drive?preview=${who.id}`);
  await page.getByRole('dialog', { name: 'who.py' }).getByLabel('Text of who.py').waitFor({ timeout: 15000 });
  if (await page.locator('.code-since').count()) throw new Error('told on opening what was marked as seen');
  await page.keyboard.press('Escape');
  // …and again: “Mark all as seen” beside the button above the list does it for every one listed.
  const v3 = (await api(k, 'GET', `/files/${who.id}/source-text`)).body.version;
  const r3 = await api(k, 'PUT', `/files/${who.id}/source-text`, { text: '# sums\n\na = 10\nb = 5\nprint(a + b)\n# done\n', version: v3 });
  if (r3.status !== 200) throw new Error(JSON.stringify(r3.body));
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Mark all as seen' }).click();
  await page.getByText('1 file no longer marked as changed').waitFor();
  await until(async () => !(await page.locator('.changed-pill').count()) && !(await page.getByRole('button', { name: 'Mark all as seen' }).count()));
  await page.reload();
  await page.locator('tr', { hasText: 'who.py' }).first().waitFor({ timeout: 15000 });
  if (await page.locator('.changed-pill').count()) throw new Error('marked again after reloading');
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: 'Recent files' }).waitFor({ timeout: 15000 });
  await new Promise((r) => setTimeout(r, 800));
  if (await page.getByRole('region', { name: 'Changed since you opened them' }).count()) throw new Error('Home still has the card with nothing changed');
  // On Home's card: the tick beside a file marks just that one as seen; “Mark all as seen” does the rest. (Home is open while Kim saves: the card turns up by itself.)
  const homeCard = page.getByRole('region', { name: 'Changed since you opened them' });
  for (const [n, press] of [[6, () => homeCard.getByRole('button', { name: 'Mark who.py as seen' })], [7, () => homeCard.getByRole('button', { name: 'Mark all as seen' })]]) {
    const vn = (await api(k, 'GET', `/files/${who.id}/source-text`)).body.version;
    const rn = await api(k, 'PUT', `/files/${who.id}/source-text`, { text: `# sums\n\na = 10\nb = ${n}\nprint(a + b)\n# done\n`, version: vn });
    if (rn.status !== 200) throw new Error(JSON.stringify(rn.body));
    await homeCard.locator('li', { hasText: 'who.py' }).waitFor({ timeout: 15000 });
    await press().click();
    await until(async () => !(await homeCard.count()));
    await until(async () => !(await page.getByRole('region', { name: 'Recent files' }).locator('.changed-pill').count()));
    if ((await api(page, 'GET', '/files/changed-count')).body.count !== 0) throw new Error('still counted after marking on Home');
  }
});
await step('a picture two colleagues replaced since you last opened it: its preview names both, once, and offers the one you saw', async () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const send = (p, url) => p.evaluate(async ([u, b64]) => { const r = await fetch(u, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'image/png' }, body: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }); return { status: r.status, body: await r.json().catch(() => null) }; }, [url, PNG]);
  const pic = (await send(page, '/api/files/upload?name=logo.png')).body;
  if (!pic?.id) throw new Error(JSON.stringify(pic));
  const k = await mk('kim5');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  // (Ava too: when two people changed it, both are named, the latest first.)
  const ava = (await api(page, 'POST', '/users', { local: 'ava', domain: 'acme.com', name: 'Ava Lee', password: 'password123' })).body;
  const a = await mk('ava');
  await a.goto(B);
  await a.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ava@acme.com', password: 'password123' }) }));
  await api(page, 'PUT', `/files/${pic.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }, { user_id: ava.id, role: 'editor' }] });
  // Olivia opens it: nothing to say the first time.
  await page.goto(`${B}/drive?preview=${pic.id}`);
  const d = page.getByRole('dialog', { name: 'logo.png' });
  await d.locator('img').first().waitFor({ timeout: 15000 });
  if (await d.locator('.preview-changed').count()) throw new Error('said the first time');
  await page.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 50));
  const up = await send(k, `/api/files/${pic.id}/versions`);
  if (up.status !== 200 && up.status !== 201) throw new Error(JSON.stringify(up));
  await new Promise((r) => setTimeout(r, 50));
  const up2 = await send(a, `/api/files/${pic.id}/versions`);
  if (up2.status !== 200 && up2.status !== 201) throw new Error(JSON.stringify(up2));
  await page.goto(`${B}/drive`);
  const pill = page.locator('tr', { hasText: 'logo.png' }).locator('.changed-pill');
  await pill.waitFor({ timeout: 15000 });
  if (await pill.getAttribute('title') !== 'Ava Lee and Kim Park changed this since you last opened it') throw new Error(await pill.getAttribute('title'));
  await page.goto(`${B}/drive?preview=${pic.id}`);
  const note = d.locator('.preview-changed');
  await note.waitFor({ timeout: 15000 });
  const said = await note.locator('span').first().textContent();
  if (!/^Ava Lee and Kim Park changed this file since you last opened it \(.+\)\.$/.test(said)) throw new Error(said);
  // “Open it as you saw it”: the kept version that was current then.
  const href = await note.getByRole('link', { name: 'Open it as you saw it' }).getAttribute('href');
  if (!new RegExp(`^/api/files/${pic.id}/versions/[^/]+/raw$`).test(href)) throw new Error(href);
  const got = await page.evaluate(async (u) => { const r = await fetch(u); return [r.status, r.headers.get('content-type')]; }, href);
  if (got[0] !== 200 || !String(got[1]).startsWith('image/png')) throw new Error(got.join());
  await page.screenshot({ path: `${SP}/shots/changed-picture.png` });
  await note.getByRole('button', { name: 'Hide' }).click();
  if (await note.count()) throw new Error('still shown after Hide');
  await page.goto(`${B}/drive?preview=${pic.id}`);
  await d.locator('img').first().waitFor({ timeout: 15000 });
  if (await d.locator('.preview-changed').count()) throw new Error('said a second time');
  await page.keyboard.press('Escape');
});
await step('a document a colleague edited since you opened it: the editor says who, and “See what changed” opens Version history on the one you saw', async () => {
  const para = (t) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
  const doc = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Seen plan' })).body;
  const save = async (p, t) => { const c = (await api(p, 'GET', `/files/${doc.id}/content`)).body; const r = await api(p, 'PUT', `/files/${doc.id}/content`, { version: c.file.version, content: para(t) }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); };
  await save(page, 'First draft of the plan');
  const k = await mk('kim6');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  await api(page, 'PUT', `/files/${doc.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }] });
  // (Her first opening is asked of the server as the editor does: the editor itself is opened once, below, so its copy kept on this device doesn't meet a save made behind its back.)
  if ((await api(page, 'GET', `/files/${doc.id}?open`)).body.changed_since_seen) throw new Error('said the first time');
  await new Promise((r) => setTimeout(r, 50));
  await save(k, 'Second draft of the plan');
  await page.goto(`${B}/docs/${doc.id}`);
  const note = page.locator('.doc-since');
  await note.waitFor({ timeout: 15000 });
  const said = await note.locator('span').first().textContent();
  if (!/^Kim Park changed this document since you last opened it \(.+\)\.$/.test(said)) throw new Error(said);
  await page.screenshot({ path: `${SP}/shots/changed-doc.png`, animations: 'disabled', timeout: 8000 }).catch(() => {}); // (the editor's blinking caret can hold a screenshot up)
  await note.getByRole('button', { name: 'See what changed' }).click();
  const h = page.getByRole('dialog', { name: 'Version history' });
  await h.locator('.version-item.on').waitFor();
  if (!(await h.getByLabel('Show changes since then').isChecked())) throw new Error('changes not shown');
  await until(async () => /Since then: 1 word added, 1 taken out\..*First.*Second.* draft of the plan/.test((await h.locator('.versions-body').textContent()).replace(/\s+/g, ' '))).catch(async () => { throw new Error(`shown: ${(await h.locator('.versions-body').textContent()).slice(0, 300)}`); });
  await page.screenshot({ path: `${SP}/shots/changed-doc-history.png`, animations: 'disabled', timeout: 8000 }).catch(() => {}); // (the editor's blinking caret can hold a screenshot up)
  await page.keyboard.press('Escape');
  await note.getByRole('button', { name: 'Hide' }).click();
  if (await note.count()) throw new Error('still shown after Hide');
  if ((await api(page, 'GET', `/files/${doc.id}?open`)).body.changed_since_seen) throw new Error('said a second time');
});
await step('a spreadsheet and a presentation say it in their editors too, with “See what changed”', async () => {
  const k = await mk('kim7');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  for (const [kind, path, what] of [['sheet', 'sheets', 'spreadsheet'], ['slides', 'slides', 'presentation']]) {
    const f = (await api(page, 'POST', '/files/new', { kind, name: `Seen ${what}` })).body;
    const save = async (p) => { const c = (await api(p, 'GET', `/files/${f.id}/content`)).body; const r = await api(p, 'PUT', `/files/${f.id}/content`, { version: c.file.version, content: c.content }); if (r.status !== 200) throw new Error(`${kind}: ${JSON.stringify(r.body)}`); };
    await save(page);
    await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }] });
    if ((await api(page, 'GET', `/files/${f.id}?open`)).body.changed_since_seen) throw new Error(`${kind}: said the first time`);
    await new Promise((r) => setTimeout(r, 50));
    await save(k);
    await page.goto(`${B}/${path}/${f.id}`);
    const note = page.locator('.doc-since');
    await note.waitFor({ timeout: 20000 });
    const said = await note.locator('span').first().textContent();
    if (!new RegExp(`^Kim Park changed this ${what} since you last opened it \\(.+\\)\\.$`).test(said)) throw new Error(said);
    await note.getByRole('button', { name: 'See what changed' }).click();
    const h = page.getByRole('dialog', { name: 'Version history' });
    await h.locator('.version-item.on').waitFor();
    await page.keyboard.press('Escape');
    await note.getByRole('button', { name: 'Hide' }).click();
    if (await note.count()) throw new Error(`${kind}: still shown after Hide`);
  }
});
await step('a folder says how many files inside it changed since you opened them, and marks what a colleague added as new', async () => {
  const folder = (await api(page, 'POST', '/files/folder', { name: 'Team notes' })).body;
  const inner = await page.evaluate(async (pid) => (await fetch(`/api/files/upload?name=minutes.txt&parent=${pid}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'Monday: plan\n' })).json(), folder.id);
  if (inner.parent_id !== folder.id) throw new Error(JSON.stringify(inner));
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  await api(page, 'PUT', `/files/${folder.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }] });
  await api(page, 'GET', `/files/${inner.id}/source-text`); // Olivia opens it
  await page.goto(`${B}/drive`);
  const row = page.locator('tr', { hasText: 'Team notes' });
  await row.first().waitFor({ timeout: 15000 });
  if (await row.locator('.changed-pill').count()) throw new Error('marked before anything changed');
  const k = await mk('kim8');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  await new Promise((r) => setTimeout(r, 50));
  const v = (await api(k, 'GET', `/files/${inner.id}/source-text`)).body.version;
  const put = await api(k, 'PUT', `/files/${inner.id}/source-text`, { text: 'Monday: plan\nTuesday: build\n', version: v });
  if (put.status !== 200) throw new Error(JSON.stringify(put.body));
  await page.goto(`${B}/drive`);
  const pill = row.locator('.changed-pill');
  await pill.waitFor({ timeout: 15000 });
  if ((await pill.textContent()).replace(/\s+/g, ' ') !== '1 changed inside since you last opened it' || await pill.getAttribute('title') !== '1 file in here changed since you last opened it') throw new Error(`${await pill.textContent()} / ${await pill.getAttribute('title')}`);
  await page.screenshot({ path: `${SP}/shots/changed-inside-folder.png` });
  await page.goto(`${B}/drive/folder/${folder.id}`);
  await page.locator('tr', { hasText: 'minutes.txt' }).locator('.changed-pill').waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Mark all as seen' }).click();
  await page.goto(`${B}/drive`);
  await row.first().waitFor({ timeout: 15000 });
  if (await row.locator('.changed-pill').count()) throw new Error('folder still marked after marking its file as seen');
  // Kim adds a file to the folder: “New” beside it when Olivia looks in again, until she opens it; not on what was there.
  const added = await k.evaluate(async (pid) => (await fetch(`/api/files/upload?name=agenda.txt&parent=${pid}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'Agenda\n' })).json(), folder.id);
  if (!added.id) throw new Error(JSON.stringify(added));
  // In My Drive the folder says so first: “1 new”.
  await page.goto(`${B}/drive`);
  const newIn = row.locator('.new-pill');
  await newIn.waitFor({ timeout: 15000 });
  if ((await newIn.textContent()).replace(/\s+/g, ' ') !== '1 new inside since you last looked' || await newIn.getAttribute('title') !== '1 added in here since you last looked') throw new Error(`${await newIn.textContent()} / ${await newIn.getAttribute('title')}`);
  await page.screenshot({ path: `${SP}/shots/new-inside-folder.png` });
  await page.goto(`${B}/drive/folder/${folder.id}`);
  const fresh = page.locator('tr', { hasText: 'agenda.txt' }).locator('.new-pill');
  await fresh.waitFor({ timeout: 15000 });
  if (await fresh.getAttribute('title') !== 'Kim Park added this since you were last here') throw new Error(await fresh.getAttribute('title'));
  if (await page.locator('.new-pill').count() !== 1) throw new Error('more than the new file marked');
  // “New since you last looked · 1” narrows the list to it, and back.
  const all = await page.locator('tbody tr').count();
  const only = page.getByRole('button', { name: 'New since you last looked · 1' });
  await only.click();
  await until(async () => (await page.locator('tbody tr').count()) === 1);
  if (await only.getAttribute('aria-pressed') !== 'true' || !(await page.locator('tbody tr').first().textContent()).includes('agenda.txt')) throw new Error('not narrowed to the new one');
  await only.click();
  await until(async () => (await page.locator('tbody tr').count()) === all);
  if (all < 2) throw new Error('nothing else was in the list');
  await page.screenshot({ path: `${SP}/shots/new-in-folder.png` });
  await page.goto(`${B}/drive?preview=${added.id}`);
  await page.getByRole('dialog', { name: 'agenda.txt' }).getByLabel('Text of agenda.txt').waitFor({ timeout: 15000 });
  await page.goto(`${B}/drive/folder/${folder.id}`);
  await page.locator('tr', { hasText: 'agenda.txt' }).first().waitFor({ timeout: 15000 });
  if (await page.locator('.new-pill').count()) throw new Error('still new after opening it');
  await page.goto(`${B}/drive`);
  await row.first().waitFor({ timeout: 15000 });
  if (await row.locator('.new-pill').count()) throw new Error('folder still says new after looking in');
  // A file Kim moves in is new too: “Kim Park moved this here…”.
  const kims = await k.evaluate(async () => (await fetch('/api/files/upload?name=floorplan.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'plan\n' })).json());
  const mv = await api(k, 'PATCH', `/files/${kims.id}`, { parent_id: folder.id });
  if (mv.status !== 200) throw new Error(JSON.stringify(mv.body));
  await page.goto(`${B}/drive/folder/${folder.id}`);
  const movedIn = page.locator('tr', { hasText: 'floorplan.txt' }).locator('.new-pill');
  await movedIn.waitFor({ timeout: 15000 });
  if (await movedIn.getAttribute('title') !== 'Kim Park moved this here since you were last here') throw new Error(await movedIn.getAttribute('title'));
});
await step('Shared with me marks what was shared since you last looked, with who shared it, until you open it', async () => {
  const k = await mk('kim8');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const me = (await api(page, 'GET', '/auth/me')).body; const meId = (me.user ?? me).id;
  await page.goto(`${B}/drive/shared`);
  await page.getByRole('heading', { name: 'Shared with me' }).first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  await page.goto(`${B}/drive`); // (the open list would take the share in by itself: that's a look)
  await page.locator('a.subnav-item', { hasText: 'Shared with me' }).waitFor({ timeout: 15000 });
  const f = await k.evaluate(async () => (await fetch('/api/files/upload?name=handover.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'keys\n' })).json());
  const sh = await api(k, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: meId, role: 'viewer' }] });
  if (sh.status !== 200) throw new Error(JSON.stringify(sh.body));
  // From elsewhere in Drive, the sidebar says how many beside Shared with me (no reload).
  const beside = page.locator('a.subnav-item', { hasText: 'Shared with me' }).locator('.count');
  await beside.waitFor({ timeout: 15000 });
  if ((await beside.textContent()).trim() !== '1' || await beside.getAttribute('aria-label') !== '1 shared since you last looked') throw new Error(`${await beside.textContent()} / ${await beside.getAttribute('aria-label')}`);
  await page.screenshot({ path: `${SP}/shots/new-shared-count.png` });
  await page.goto(`${B}/drive/shared`);
  const pill = page.locator('tr', { hasText: 'handover.txt' }).locator('.new-pill');
  await pill.waitFor({ timeout: 15000 });
  await until(async () => !(await beside.count()));
  if (await pill.getAttribute('title') !== 'Kim Park shared this since you last looked here') throw new Error(await pill.getAttribute('title'));
  if (await page.locator('.new-pill').count() !== 1) throw new Error('more than the newly shared file marked');
  if (await page.getByRole('button', { name: /New since you last looked/ }).count()) throw new Error('a filter offered though everything listed is new');
  await page.screenshot({ path: `${SP}/shots/new-shared.png` });
  await page.goto(`${B}/drive?preview=${f.id}`);
  await page.getByRole('dialog', { name: 'handover.txt' }).getByLabel('Text of handover.txt').waitFor({ timeout: 15000 });
  await page.goto(`${B}/drive/shared`);
  await page.locator('tr', { hasText: 'handover.txt' }).first().waitFor({ timeout: 15000 });
  if (await page.locator('.new-pill').count()) throw new Error('still new after opening it');
  // A second share she leaves unopened: “Not opened yet · 1” narrows the list to it.
  const f2 = await k.evaluate(async () => (await fetch('/api/files/upload?name=rota.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'rota\n' })).json());
  await api(k, 'PUT', `/files/${f2.id}/shares`, { shares: [{ user_id: meId, role: 'viewer' }] });
  await page.goto(`${B}/drive/shared`);
  const not = page.getByRole('button', { name: 'Not opened yet · 1' });
  await not.click();
  await until(async () => (await page.locator('tbody tr').count()) === 1);
  if (!(await page.locator('tbody tr').first().textContent()).includes('rota.txt')) throw new Error('not narrowed to the unopened one');
  await page.screenshot({ path: `${SP}/shots/shared-not-opened.png` });
  await not.click();
  await until(async () => (await page.locator('tbody tr').count()) === 2);
});
await step('a CSV shown as a table says it too, and “Show the changed lines” gives the text with them marked', async () => {
  const kimId = (await api(page, 'GET', '/users')).body.find((u) => u.username === 'kim@acme.com').id;
  const csv = await upload(page, 'prices.csv', 'item,price\ntea,3\ncoffee,4\n');
  await api(page, 'PUT', `/files/${csv.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }] });
  await page.goto(`${B}/drive?preview=${csv.id}`);
  const d = page.getByRole('dialog', { name: 'prices.csv' });
  await d.getByRole('cell', { name: 'coffee', exact: true }).waitFor({ timeout: 15000 });
  if (await d.locator('.code-since').count()) throw new Error('said the first time it is opened');
  await page.keyboard.press('Escape');
  const k = await mk('kim5');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  await new Promise((r) => setTimeout(r, 50));
  const v = (await api(k, 'GET', `/files/${csv.id}/source-text`)).body.version;
  const r = await api(k, 'PUT', `/files/${csv.id}/source-text`, { text: 'item,price\ntea,3\ncoffee,5\n', version: v });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  await page.goto(`${B}/drive?preview=${csv.id}`);
  const note = d.locator('.code-since');
  await note.waitFor({ timeout: 15000 });
  if (!/^Kim Park changed 1 line since you last opened this file \(.+\): their row numbers are marked\.$/.test(await note.locator('span').first().textContent())) throw new Error(await note.textContent());
  await d.getByRole('cell', { name: '5', exact: true }).waitFor();
  const rowsMarked = await d.locator('tr.changed').allTextContents();
  if (rowsMarked.join('|') !== '3coffee5') throw new Error(`rows marked: ${rowsMarked.join('|')}`);
  await page.evaluate(AXE);
  const viol = await page.evaluate(async () => (await window.axe.run(document.querySelector('[role=dialog]'), { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } })).violations.map((x) => `${x.id}: ${x.nodes[0].html.slice(0, 120)}`));
  if (viol.length) throw new Error(viol.join(' | '));
  await page.screenshot({ path: `${SP}/shots/changed-since-table.png` });
  await note.getByRole('button', { name: 'Show the changed lines' }).click();
  await d.getByLabel('Text of prices.csv').waitFor();
  const marked = await d.locator('.code-line.changed .code-num').allTextContents();
  if (marked.join() !== '3') throw new Error(`marked: ${marked}`);
  await d.getByRole('button', { name: 'Show as a table' }).click();
  await d.locator('.code-since').getByRole('button', { name: 'Hide' }).click();
  if (await d.locator('.code-since').count() || await d.locator('tr.changed').count()) throw new Error('still shown after Hide');
  await page.keyboard.press('Escape');
});
await step('“Put back” beside an earlier wording makes just that line read so again, kept as a new version; a viewer has no “Put back”', async () => {
  const kimId = (await api(page, 'GET', '/users')).body.find((u) => u.username === 'kim@acme.com').id;
  const f2 = await upload(page, 'limits.yaml', 'name: shop\ntimeout: 30\nretries: 2\n');
  await api(page, 'PUT', `/files/${f2.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const v = (await api(page, 'GET', `/files/${f2.id}/source-text`)).body.version;
  await api(page, 'PUT', `/files/${f2.id}/source-text`, { text: 'name: shop\ntimeout: 300\nretries: 5\n', version: v });
  await page.goto(`${B}/drive?preview=${f2.id}`);
  const d = page.getByRole('dialog', { name: 'limits.yaml' });
  await d.getByLabel('Text of limits.yaml').waitFor({ timeout: 15000 });
  await d.locator('.code-line').nth(1).locator('.code-num').click();
  await d.getByRole('button', { name: 'Who changed line 2?', exact: true }).click();
  const earlier = d.locator('.code-who-earlier li');
  await earlier.first().waitFor();
  if (!/^“timeout: 30”: as the file was added by Olivia Owner, .+ Put back$/.test(await earlier.first().textContent())) throw new Error(await earlier.first().textContent());
  await earlier.first().getByRole('button', { name: 'Put back' }).click();
  await d.getByText('Line 2 put back to how it read').waitFor();
  await until(async () => (await d.locator('.code-line').nth(1).textContent()).includes('timeout: 30') && !(await d.locator('.code-line').nth(1).textContent()).includes('300'));
  const now = (await api(page, 'GET', `/files/${f2.id}/source-text`)).body;
  if (now.text !== 'name: shop\ntimeout: 30\nretries: 5\n') throw new Error(JSON.stringify(now.text));
  if (now.version !== v + 2) throw new Error(`version ${now.version}`);
  if (await d.locator('.code-who').count()) throw new Error('the old answer stays');
  // Kim may only view: she gets the answer and the earlier wordings, without “Put back”.
  const k = await mk('kim6');
  await k.goto(B);
  await k.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  await k.goto(`${B}/drive?preview=${f2.id}`);
  const kd = k.getByRole('dialog', { name: 'limits.yaml' });
  await kd.locator('.code-line').nth(1).locator('.code-num').click({ timeout: 15000 });
  await kd.getByRole('button', { name: 'Who changed line 2?', exact: true }).click();
  await kd.locator('.code-who-earlier li').first().waitFor();
  if (await kd.getByRole('button', { name: 'Put back' }).count()) throw new Error('a viewer is offered “Put back”');
}, page);
console.log(errors.length ? `ERRORS\n${errors.join('\n')}` : 'no page errors');
await browser.close();
process.exit(failed ? 1 : 0);
