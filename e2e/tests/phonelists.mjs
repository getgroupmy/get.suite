// Drive's lists on a phone-width screen: nothing runs off the side, and the name column uses the room the hidden columns leave.
import { chromium } from 'playwright';
const SP = process.argv[2];
const B = process.env.BASE || 'http://localhost:8080';
const browser = await chromium.launch();
const errors = [];
let failed = 0;
const page = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
page.on('pageerror', (e) => errors.push(e.message));
// A second person's Home has now and then stayed on "Loading…": note what their page is still waiting for, and say so when a wait there fails.
const waitingOn = (pg) => { const open = new Map(), seen = []; pg.on('request', (r) => open.set(r, Date.now())); const done = (r) => open.delete(r); pg.on('requestfinished', done); pg.on('requestfailed', (r) => { seen.push(`request failed: ${r.url()} ${r.failure()?.errorText}`); done(r); });
  pg.on('console', (m) => { if (m.type() === 'error') seen.push(`console: ${m.text().slice(0, 200)}`); });
  return async (what) => { try { return await what; } catch (e) { e.message += ` | still waiting on: ${[...open].map(([r, t]) => `${r.method()} ${new URL(r.url()).pathname} (${Math.round((Date.now() - t) / 1000)}s)`).join(', ') || 'no requests'} | ${seen.slice(-6).join(' ; ')} | page says: ${(await pg.locator('main, body').first().innerText().catch(() => '?')).slice(0, 120).replace(/\n/g, ' / ')}`; throw e; } };
};
const others = async (name, main) => { let i = 0; for (const c of browser.contexts()) for (const pg of c.pages()) if (pg !== main) await pg.screenshot({ path: `${SP}/shots/fail-${name.replace(/\W+/g, '_')}-other${++i}.png` }).catch(() => {}); };
const step = async (name, fn) => {
  try { await fn(); console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); await page.screenshot({ path: `${SP}/shots/fail-${name.replace(/\W+/g, '_')}.png` }); await others(name, page); }
};
const api = (method, url, body) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch('/api' + u, { method: m, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, url, body]);
const LONG = 'Quarterly supplier price comparison and renegotiation notes for the northern region';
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
  const kim = (await api('POST', '/users', { local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' })).body.id;
  const long = (await api('POST', '/files/new', { kind: 'doc', name: LONG })).body;
  const short = (await api('POST', '/files/new', { kind: 'sheet', name: 'Rota' })).body;
  const gone = (await api('POST', '/files/new', { kind: 'doc', name: `${LONG} (old copy)` })).body;
  for (const f of [long, short]) await api('PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kim, role: 'viewer' }] });
  await api('PUT', `/files/${long.id}/auto-remind`, { on: true, days: 5, note: 'Needed before the Friday supplier call, please' });
  if ((await api('PUT', `/files/${long.id}/star`, { starred: true })).status !== 200) throw new Error('star');
  const bin = await api('PATCH', `/files/${gone.id}`, { trashed: true });
  if (bin.status !== 200) throw new Error(`trash: ${bin.status} ${JSON.stringify(bin.body)}`);
});
// The list in each view: no sideways scroll on the page, each name cell inside the table, the name column most of the width.
let W = 390;
const check = async (name, path, { rows = true } = {}) => step(`${name} at ${W === 390 ? 'phone' : 'desktop'} width`, async () => {
  await page.goto(`${B}${path}`);
  if (rows) await page.locator('.files tbody tr').first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SP}/shots/${W === 390 ? 'phone' : 'desktop'}-${name.replace(/\W+/g, '-').toLowerCase()}.png` });
  const m = await page.evaluate(() => {
    const t = document.querySelector('.files');
    const td = t?.querySelector('tbody td.name');
    const tr = t?.getBoundingClientRect();
    return { side: document.documentElement.scrollWidth - document.documentElement.clientWidth, table: tr ? Math.round(tr.right) : null, share: td && tr ? td.getBoundingClientRect().width / tr.width : null, actions: [...(t?.querySelectorAll('tbody td.actions button') || [])].map((b) => Math.round(b.getBoundingClientRect().right)) };
  });
  // What follows a name in its cell (a star, a badge) is shown whole.
  const after = await page.evaluate(() => [...document.querySelectorAll('.files tbody td.name > .name-text ~ *')].filter((el) => el.getBoundingClientRect().width > 1 && !el.classList.contains('sr-only')).map((el) => [el.className?.baseVal ?? el.className, Math.round(el.getBoundingClientRect().right), Math.round(el.closest('td').getBoundingClientRect().right)]));
  for (const [cls, right, cell] of after) if (right > cell + 1) throw new Error(`“${cls}” after a name ends at ${right}px of ${cell}px`);
  if (name === 'Starred' && !after.length) throw new Error('no star after the name?');
  if (m.side > 1) throw new Error(`the page scrolls sideways by ${m.side}px`);
  if (rows && m.table > W + 1) throw new Error(`the table ends at ${m.table}px`);
  // A name too long for its line ends in … (its box clips with an ellipsis), and stays inside its cell.
  const cut = await page.evaluate(() => [...document.querySelectorAll('.files tbody td.name .name-main')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => [getComputedStyle(el).textOverflow, Math.round(el.getBoundingClientRect().right), Math.round(el.closest('td').getBoundingClientRect().right)]));
  // The notes under a name too: a line too long for the row ends in … (on the phone they wrap instead).
  const notes = await page.evaluate(() => [...document.querySelectorAll('.files tbody td.name .name-text > span.small')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => [el.className, getComputedStyle(el).textOverflow]));
  for (const [cls, how] of notes) if (how !== 'ellipsis') throw new Error(`“${cls}” is cut off without …`);
  if (W !== 390 && name === 'Shared by me' && !notes.length) throw new Error('the long note fits?');
  if (W === 390 && !cut.length) throw new Error('the long name fits?');
  for (const [how, right, cell] of cut) if (how !== 'ellipsis' || right > cell + 1) throw new Error(`a long name: ${how}, ends at ${right}px of ${cell}px`);
  if (rows && W === 390 && m.share < 0.6) throw new Error(`the name column is ${Math.round(m.share * 100)}% of the table`);
  if (m.actions.some((r) => r > W + 1)) throw new Error(`a row's ⋮ button ends at ${Math.max(...m.actions)}px`);
});
await check('My Drive', '/drive');
await check('Shared by me', '/drive/sharedbyme');
await check('Recent', '/drive/recent');
await check('Starred', '/drive/starred');
await check('Trash', '/drive/trash');
await check('Search', `/drive/search?q=${encodeURIComponent('supplier')}`);
// As a grid on the phone: every tile inside the screen, its name ending in … when too long.
await step('My Drive as a grid at phone width', async () => {
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await page.locator('.file-grid li').first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SP}/shots/phone-grid.png` });
  const g = await page.evaluate(() => ({ side: document.documentElement.scrollWidth - document.documentElement.clientWidth, tiles: [...document.querySelectorAll('.file-grid li')].map((li) => [Math.round(li.getBoundingClientRect().left), Math.round(li.getBoundingClientRect().right)]) }));
  if (g.side > 1) throw new Error(`the page scrolls sideways by ${g.side}px`);
  for (const [l, r] of g.tiles) if (l < 0 || r > 391) throw new Error(`a tile spans ${l}–${r}px`);
  await page.getByRole('button', { name: 'List', exact: true }).click();
});
await step('Shared by me as a grid at phone width', async () => {
  await page.goto(`${B}/drive/sharedbyme`);
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await page.locator('.file-grid li').first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SP}/shots/phone-grid-sharedbyme.png` });
  const g = await page.evaluate(() => ({ side: document.documentElement.scrollWidth - document.documentElement.clientWidth, tiles: [...document.querySelectorAll('.file-grid li')].map((li) => [Math.round(li.getBoundingClientRect().left), Math.round(li.getBoundingClientRect().right)]) }));
  if (g.side > 1) throw new Error(`the page scrolls sideways by ${g.side}px`);
  for (const [l, r] of g.tiles) if (l < 0 || r > 391) throw new Error(`a tile spans ${l}–${r}px`);
  await page.getByRole('button', { name: 'List', exact: true }).click();
});
// The file's dialogs on the phone: inside the screen, with nothing in them running past their edge.
const dialogFits = async (dlg, shot) => {
  await dlg.waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SP}/shots/${shot}.png` });
  const d = await dlg.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const out = [...el.querySelectorAll('*')].filter((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.right > box.right + 1 || r.left < box.left - 1) && !c.closest('.sr-only') && !(() => { for (let p = c.parentElement; p && p !== el; p = p.parentElement) { const pr = p.getBoundingClientRect(); if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX) && pr.right <= box.right + 1 && pr.left >= box.left - 1) return true; } return false; })(); }).slice(0, 3).map((c) => `${c.tagName.toLowerCase()}.${String(c.className?.baseVal ?? c.className).split(' ')[0]} ${Math.round(c.getBoundingClientRect().left)}–${Math.round(c.getBoundingClientRect().right)}`);
    return { left: Math.round(box.left), right: Math.round(box.right), out, side: el.scrollWidth - el.clientWidth };
  });
  if (d.left < 0 || d.right > page.viewportSize().width + 1) throw new Error(`the dialog spans ${d.left}–${d.right}px`);
  if (d.out.length) throw new Error(`runs past the dialog (${d.left}–${d.right}): ${d.out.join('; ')}`);
};
await step('Details of a long-named shared file at phone width', async () => {
  await page.goto(`${B}/drive/sharedbyme`);
  await page.getByRole('button', { name: `Actions for ${LONG}` }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await dialogFits(page.getByRole('dialog', { name: 'Details' }), 'phone-details');
  await page.keyboard.press('Escape');
});
await step('Share dialog of a long-named file at phone width', async () => {
  await page.goto(`${B}/drive/sharedbyme`);
  await page.getByRole('button', { name: `Actions for ${LONG}` }).click();
  await page.getByRole('menuitem', { name: 'Share', exact: true }).click();
  await dialogFits(page.getByRole('dialog').first(), 'phone-share');
  // (and the rest of it, further down)
  await page.getByRole('dialog').first().evaluate((el) => { const sc = [el, ...el.querySelectorAll('*')].find((c) => c.scrollHeight > c.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(c).overflowY)); if (sc) sc.scrollTop = sc.scrollHeight; });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SP}/shots/phone-share-lower.png` });
  // The box for adding people has a line to itself, wide enough for its hint.
  const addBox = await page.getByRole('combobox', { name: 'Email address' }).evaluate((el) => { const c = document.createElement('canvas').getContext('2d'); const st = getComputedStyle(el); c.font = `${st.fontSize} ${st.fontFamily}`; return { hint: c.measureText(el.placeholder).width, room: el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) }; });
  if (addBox.hint > addBox.room) throw new Error(`the hint needs ${Math.round(addBox.hint)}px and has ${Math.round(addBox.room)}px`);
  // The reminder's note has the dialog's width to itself (it used to stop two-thirds across, hiding the end of the note).
  const noteShare = await page.getByLabel('Note for the automatic reminder (optional)').evaluate((el) => el.getBoundingClientRect().width / el.closest('[role=dialog]').getBoundingClientRect().width);
  if (noteShare < 0.8) throw new Error(`the note box is ${Math.round(noteShare * 100)}% of the dialog`);
  await page.keyboard.press('Escape');
});
// Home and Settings on the phone, with the long-named shared file and the reminder setting on: nothing past the screen's edge.
const pageFits = async (shot, scrollTo, pg = page) => {
  await pg.waitForTimeout(500);
  if (scrollTo) await scrollTo.scrollIntoViewIfNeeded();
  await pg.screenshot({ path: `${SP}/shots/${shot}.png` });
  const m = await pg.evaluate(() => ({ side: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    out: [...document.querySelectorAll('main *')].filter((c) => { const r = c.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0 && r.right > innerWidth + 1)) return false; for (let p = c.parentElement; p; p = p.parentElement) { if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX) && p.getBoundingClientRect().right <= innerWidth + 1) return false; } return true; }).slice(0, 3).map((c) => `${c.tagName.toLowerCase()}.${String(c.className?.baseVal ?? c.className).split(' ')[0]} ends at ${Math.round(c.getBoundingClientRect().right)}`) }));
  if (m.side > 1) throw new Error(`the page scrolls sideways by ${m.side}px`);
  if (m.out.length) throw new Error(`past the screen's edge: ${m.out.join('; ')}`);
};
await step('Home at phone width: Waiting to be opened', async () => {
  await page.goto(`${B}/home`);
  const card = page.getByRole('region', { name: 'Waiting to be opened' });
  await card.waitFor({ timeout: 15000 });
  await pageFits('phone-home', card);
  // The long-named file still says who hasn't opened it: its name gives way, not the person's.
  const who = card.locator('li', { hasText: 'Quarterly supplier' }).locator('.home-waiting-who');
  if ((await who.textContent()) !== ' · not opened by Kim Park') throw new Error(await who.textContent());
  const seen = await who.evaluate((el) => { const n = el.parentElement.querySelector('.home-waiting-name').getBoundingClientRect(); return { whole: el.scrollWidth <= el.clientWidth + 1, right: Math.round(el.getBoundingClientRect().right), row: Math.round(el.closest('li').getBoundingClientRect().right), under: el.getBoundingClientRect().top >= n.bottom - 2, name: Math.round(n.width), words: el.innerText }; });
  if (!seen.whole || seen.right > seen.row) throw new Error(`who hasn’t opened it: ${JSON.stringify(seen)}`);
  // On the phone it sits under the name, which so keeps most of the row.
  if (!seen.under || seen.name < 200 || seen.words !== 'not opened by Kim Park') throw new Error(`under the name: ${JSON.stringify(seen)}`);
});
await step('Settings at phone width: reminders about files I share', async () => {
  await api('PUT', '/users/me/share-reminders', { days: 5, note: 'A quick look before the Friday supplier call would be a great help, thank you' });
  await page.goto(`${B}/settings`);
  const box = page.getByLabel('Remind people automatically about files I share, after');
  await box.waitFor({ timeout: 15000 });
  await pageFits('phone-settings-reminders', box);
  await api('PUT', '/users/me/share-reminders', { days: null });
});
// Kim's side on a phone: what was shared with her and what she was asked to look at, with the long name.
await step('Kim’s Home and Shared with me at phone width', async () => {
  const long = (await api('GET', '/files?view=sharedbyme')).body.find((f) => f.name === LONG);
  await api('POST', `/files/${long.id}/remind-unopened`, { note: 'Could you look at this before the Friday supplier call? It matters for the renewal.' });
  const kim = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
  kim.on('pageerror', (e) => errors.push(`kim: ${e.message}`));
  await kim.goto(B);
  await kim.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const stuck = waitingOn(kim);
  await kim.goto(`${B}/home`);
  await stuck(kim.getByText('Quarterly supplier').first().waitFor({ timeout: 15000 }));
  await pageFits('phone-kim-home', kim.getByText('Quarterly supplier').first(), kim);
  // “Asked of you”: who asks, and their words, sit under the long name rather than being pushed out by it.
  const asked = kim.getByRole('region', { name: 'Asked of you' });
  await asked.scrollIntoViewIfNeeded();
  await kim.screenshot({ path: `${SP}/shots/phone-kim-asked.png` });
  const aw = await asked.locator('li', { hasText: 'Quarterly supplier' }).locator('.home-waiting-who').evaluate((el) => { const n = el.parentElement.querySelector('.home-waiting-name').getBoundingClientRect(), r = el.getBoundingClientRect(); return { words: el.innerText, under: r.top >= n.bottom - 2, width: Math.round(r.width), name: Math.round(n.width), whole: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 }; });
  if (!aw.words.startsWith('Olivia Owner asks you to look at it: “Could you look') || !aw.under || aw.width < 150 || aw.name < 150 || !aw.whole) throw new Error(JSON.stringify(aw));
  // The card's heading opens Shared with me narrowed to what she was asked to look at.
  await asked.getByRole('link', { name: 'Asked of you' }).click();
  await kim.waitForURL(/\/drive\/shared\?asked=1$/);
  const chipA = kim.getByRole('button', { name: 'Asked of you · 1' });
  await chipA.waitFor({ timeout: 15000 });
  if ((await chipA.getAttribute('aria-pressed')) !== 'true' || (await kim.locator('.files tbody tr').count()) !== 1) throw new Error('Shared with me is not narrowed to the ask');
  await kim.goto(`${B}/drive/shared`);
  await kim.locator('.files tbody tr').first().waitFor({ timeout: 15000 });
  await pageFits('phone-kim-shared', null, kim);
  // “Asked” after the long name is shown whole.
  const pill = await kim.locator('.files tbody tr', { hasText: 'Quarterly supplier' }).locator('.asked-pill').evaluate((el) => [Math.round(el.getBoundingClientRect().right), Math.round(el.closest('td').getBoundingClientRect().right)]);
  if (pill[0] > pill[1] + 1) throw new Error(`“Asked” ends at ${pill[0]}px of ${pill[1]}px`);
  await kim.getByRole('button', { name: 'Notifications' }).first().click();
  await kim.waitForTimeout(600);
  await kim.screenshot({ path: `${SP}/shots/phone-kim-notifications.png` });
  await kim.context().close();
});
// The same lists on a desktop screen (a narrower window than most, so the long name still has to give way).
W = 1100;
await page.setViewportSize({ width: W, height: 800 });
await check('My Drive', '/drive');
await check('Shared by me', '/drive/sharedbyme');
await check('Starred', '/drive/starred');
await check('Search', `/drive/search?q=${encodeURIComponent('supplier')}`);

// More waiting than the card lists: “and N more” leads to the whole of it in Shared by me.
await step('Home → Waiting to be opened → “and N more”', async () => {
  const kim = (await api('GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  for (let i = 1; i <= 6; i++) { const f = (await api('POST', '/files/new', { kind: 'doc', name: `Extra ${i}` })).body; await api('PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kim, role: 'viewer' }] }); }
  const waiting = (await api('GET', '/files/waiting-open')).body.length;
  if (waiting <= 6) throw new Error(`only ${waiting} waiting`);
  await page.goto(`${B}/home`);
  const card = page.getByRole('region', { name: 'Waiting to be opened' });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/desktop-home-more.png` });
  // On this wider screen each row says in full who hasn't opened it (it used to be cut short with room to spare).
  const cutWho = await card.locator('.home-waiting-who').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
  if (cutWho.length) throw new Error(`cut short: ${cutWho.join(' | ')}`);
  await card.getByRole('link', { name: `and ${waiting - 6} more` }).click();
  await page.waitForURL(/\/drive\/sharedbyme\?waiting=1$/);
  await page.locator('.files tbody tr').first().waitFor({ timeout: 15000 });
  const rows = await page.locator('.files tbody tr .not-opened-by').count();
  if (rows !== waiting) throw new Error(`${rows} waiting rows listed, ${waiting} on the card`);
});

// A shared drive on the phone: its list, the drive itself with its Members button, and the Members dialog.
const DRIVE = 'Northern region supplier contracts and renegotiation archive';
await step('A shared drive at phone width: the list, the drive and its Members dialog', async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  const users = (await api('GET', '/users')).body;
  const kim = (users.users || users).find((u) => u.name === 'Kim Park').id;
  const ava = (await api('POST', '/users', { local: 'ava.montgomery-fitzwilliam', domain: 'acme.com', name: 'Ava Montgomery-Fitzwilliam', password: 'password123' })).body.id;
  const g = (await api('POST', '/groups', { name: 'Northern region purchasing and contracts team' })).body;
  await api('PUT', `/groups/${g.id}/members`, { user_ids: [kim, ava] });
  const d = await api('POST', '/files/drives', { name: DRIVE });
  if (d.status !== 200 && d.status !== 201) throw new Error(`drive: ${d.status} ${JSON.stringify(d.body)}`);
  const sh = await api('PUT', `/files/${d.body.id}/shares`, { shares: [{ user_id: kim, role: 'editor' }, { user_id: ava, role: 'viewer' }] });
  if (sh.status !== 200) throw new Error(`members: ${sh.status} ${JSON.stringify(sh.body)}`);
  await api('PUT', `/files/${d.body.id}/groups`, { groups: [{ group_id: g.id, role: 'viewer' }] });
  await api('POST', '/files/new', { kind: 'doc', name: 'Framework agreement with the northern hauliers, signed copy', parent_id: d.body.id });
  await page.goto(`${B}/drive/drives`);
  await page.getByText(DRIVE).first().waitFor({ timeout: 15000 });
  await pageFits('phone-drives', null);
  await page.goto(`${B}/drive/folder/${d.body.id}`);
  const members = page.getByRole('button', { name: 'Members', exact: true });
  await members.waitFor({ timeout: 15000 });
  await pageFits('phone-drive-inside', null);
  const mb = await members.boundingBox();
  if (mb.x < 0 || mb.x + mb.width > 391) throw new Error(`the Members button spans ${Math.round(mb.x)}–${Math.round(mb.x + mb.width)}px`);
  const crumbAlign = await page.locator('.crumbs .crumb').last().evaluate((el) => getComputedStyle(el).textAlign);
  if (!/left|start/.test(crumbAlign)) throw new Error(`the drive's name is aligned ${crumbAlign}`);
  await members.click();
  const dlg = page.getByRole('dialog').first();
  await dialogFits(dlg, 'phone-members');
  // The group's row: its round badge shows (it used to be white on nothing), its name has a line to itself with "group · 2 people" under it, and its controls share one line.
  const grp = await dlg.locator('li.share-group').evaluate((li) => { const b = li.querySelector('.company-avatar'); const sel = li.querySelector('select').getBoundingClientRect(); const x = li.querySelector('button').getBoundingClientRect(); const kind = li.querySelector('.grow > .muted.small'); const k = kind.getBoundingClientRect(); return { bg: getComputedStyle(b).backgroundColor, w: b.getBoundingClientRect().width, sameLine: Math.abs((sel.top + sel.bottom) / 2 - (x.top + x.bottom) / 2) < 6, kindCut: kind.scrollWidth > kind.clientWidth + 1, kindRight: k.right, right: li.getBoundingClientRect().right }; });
  if (grp.w < 20 || /rgba\(0, 0, 0, 0\)|transparent/.test(grp.bg)) throw new Error(`the group's badge: ${grp.w}px wide, ${grp.bg}`);
  if (!grp.sameLine) throw new Error('the group’s remove button is on a line of its own');
  if (grp.kindCut || grp.kindRight > grp.right + 1) throw new Error('“group · 2 people” is cut short');
  const own = await dlg.locator('.share-list li').first().evaluate((li) => { const [a, b] = [li.querySelector('.grow'), li.lastElementChild].map((x) => x.getBoundingClientRect()); return Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2); });
  if (own > 6) throw new Error('“Owner” is on a line under the owner’s name');
  for (const who of ['Kim Park', 'Ava Montgomery-Fitzwilliam']) if (!(await dlg.getByText(who).first().isVisible())) throw new Error(`${who} is not listed`);
  await dlg.evaluate((el) => { const sc = [el, ...el.querySelectorAll('*')].find((c) => c.scrollHeight > c.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(c).overflowY)); if (sc) sc.scrollTop = sc.scrollHeight; });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SP}/shots/phone-members-lower.png` });
  await page.keyboard.press('Escape');
});

// The same dialog with a second group still to add (its own row with a picker), on the phone and at desktop width; and the dialog for making a drive.
await step('Members dialog: the add-a-group row on the phone, the whole dialog at desktop width, and New shared drive', async () => {
  await api('POST', '/groups', { name: 'Finance and accounts payable for the southern region' });
  const open = async (shot) => {
    await page.goto(`${B}/drive/drives`);
    await page.getByRole('button', { name: `Actions for ${DRIVE}` }).click();
    await page.getByRole('menuitem', { name: 'Manage members' }).click();
    const dlg = page.getByRole('dialog').first();
    await dlg.locator('li.share-group-add').waitFor({ timeout: 15000 });
    await dlg.locator('li.share-group-add').scrollIntoViewIfNeeded();
    await dialogFits(dlg, shot);
    const add = await dlg.locator('li.share-group-add').evaluate((li) => { const r = li.getBoundingClientRect(); return { badge: getComputedStyle(li.querySelector('.company-avatar')).backgroundColor, out: [...li.querySelectorAll('select, button')].filter((c) => c.getBoundingClientRect().right > r.right + 1 || c.getBoundingClientRect().width < 60).map((c) => `${c.tagName} ${Math.round(c.getBoundingClientRect().width)}px`) }; });
    if (/rgba\(0, 0, 0, 0\)|transparent/.test(add.badge)) throw new Error('the add-a-group badge has no colour');
    if (add.out.length) throw new Error(`in the add-a-group row: ${add.out.join('; ')}`);
    await page.keyboard.press('Escape');
  };
  await page.setViewportSize({ width: 390, height: 800 });
  await open('phone-members-addgroup');
  await page.setViewportSize({ width: 1100, height: 800 });
  await open('desktop-members');
  // At desktop width too: a person's access, end date and remove button share one line, and the add-people box shows its whole hint.
  await page.getByRole('button', { name: `Actions for ${DRIVE}` }).click();
  await page.getByRole('menuitem', { name: 'Manage members' }).click();
  const wide = page.getByRole('dialog').first();
  await wide.getByLabel('Access for Kim Park ends').waitFor({ timeout: 15000 });
  const line = await wide.locator('li', { has: page.getByLabel('Access for Kim Park ends') }).evaluate((li) => [...li.querySelectorAll('select, input, button')].map((c) => { const r = c.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2); }));
  if (Math.max(...line) - Math.min(...line) > 6) throw new Error(`Kim's controls are on different lines: ${line.join(', ')}`);
  const hint = await wide.getByRole('combobox', { name: 'Email address' }).evaluate((el) => { const c = document.createElement('canvas').getContext('2d'); const st = getComputedStyle(el); c.font = `${st.fontSize} ${st.fontFamily}`; return { hint: c.measureText(el.placeholder).width, room: el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) }; });
  if (hint.hint > hint.room) throw new Error(`at desktop width the hint needs ${Math.round(hint.hint)}px and has ${Math.round(hint.room)}px`);
  await page.screenshot({ path: `${SP}/shots/desktop-members-after.png` });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${B}/drive/drives`);
  await page.getByRole('button', { name: 'New shared drive' }).click();
  await dialogFits(page.getByRole('dialog').first(), 'phone-new-drive');
  await page.keyboard.press('Escape');
});

// A file's Share dialog and its Details at desktop width, with the reminder set and a group on it.
await step('Share and Details of a long-named file at desktop width', async () => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(`${B}/drive/sharedbyme`);
  const id = (await api('GET', '/files?view=sharedbyme')).body.find((f) => f.name === LONG).id;
  const g = (await api('GET', '/groups')).body.find((x) => x.name.startsWith('Northern'));
  await api('PUT', `/files/${id}/groups`, { groups: [{ group_id: g.id, role: 'commenter' }] });
  await page.goto(`${B}/drive/sharedbyme`);
  await page.getByRole('button', { name: `Actions for ${LONG}` }).click();
  await page.getByRole('menuitem', { name: 'Share', exact: true }).click();
  const dlg = page.getByRole('dialog').first();
  await dlg.getByLabel('Access for Kim Park ends').waitFor({ timeout: 15000 });
  await dialogFits(dlg, 'desktop-share');
  const line = await dlg.locator('li', { has: page.getByLabel('Access for Kim Park ends') }).evaluate((li) => [...li.querySelectorAll('select, input, button')].map((c) => { const r = c.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2); }));
  if (Math.max(...line) - Math.min(...line) > 6) throw new Error(`Kim's controls are on different lines: ${line.join(', ')}`);
  await dlg.evaluate((el) => { const sc = [el, ...el.querySelectorAll('*')].find((c) => c.scrollHeight > c.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(c).overflowY)); if (sc) sc.scrollTop = sc.scrollHeight; });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SP}/shots/desktop-share-lower.png` });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: `Actions for ${LONG}` }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await dialogFits(page.getByRole('dialog', { name: 'Details' }), 'desktop-details');
  // Access names the group too, not only the people added one by one.
  const access = await page.getByRole('dialog', { name: 'Details' }).locator('dt', { hasText: /^Access$/ }).evaluate((dt) => dt.nextElementSibling.textContent);
  if (access !== 'Northern region purchasing and contracts team (group, can comment), Kim Park (can view)') throw new Error(`Access reads: ${access}`);
  await page.keyboard.press('Escape');
  // …and the whole company, when it has the file.
  if ((await api('PUT', `/files/${id}/company`, { role: 'viewer' })).status !== 200) throw new Error('company access');
  await page.goto(`${B}/drive/sharedbyme`);
  await page.getByRole('button', { name: `Actions for ${LONG}` }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await page.getByRole('dialog', { name: 'Details' }).getByText('Everyone at Acme Trading (can view), Northern region').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/desktop-details-company.png` });
  await page.keyboard.press('Escape');
  // A link for people without an account is one more way in, and Access says so; an ended one is not.
  const link = await api('POST', '/links', { file_id: id });
  if (link.status !== 200) throw new Error(`link: ${link.status} ${JSON.stringify(link.body)}`);
  await page.goto(`${B}/drive/sharedbyme`);
  await page.getByRole('button', { name: `Actions for ${LONG}` }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await page.getByRole('dialog', { name: 'Details' }).getByText('Kim Park (can view), anyone with its link').waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/desktop-details-link.png` });
  await page.keyboard.press('Escape');
  await api('DELETE', `/links/${link.body.id}`);
  await page.goto(`${B}/drive/sharedbyme`);
  await page.getByRole('button', { name: `Actions for ${LONG}` }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const after = page.getByRole('dialog', { name: 'Details' }).locator('dt', { hasText: /^Access$/ }).locator('+ dd');
  await after.getByText('Kim Park (can view)').waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  if ((await after.textContent()).includes('link')) throw new Error(`after the link is removed: ${await after.textContent()}`);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 800 });
});

// The lower half of Details (who hasn't opened it, through a long-named group) on both widths.
await step('Details → Who has seen it, with a long-named group, at desktop and phone width', async () => {
  for (const [w, shot] of [[1100, 'desktop-details-seen'], [390, 'phone-details-seen']]) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.goto(`${B}/drive/sharedbyme`);
    await page.getByRole('button', { name: `Actions for ${LONG}` }).click();
    await page.getByRole('menuitem', { name: 'Details' }).click();
    const dlg = page.getByRole('dialog', { name: 'Details' });
    const via = dlg.getByRole('group', { name: 'Not opened yet, through a group' });
    await via.waitFor({ timeout: 15000 });
    await via.scrollIntoViewIfNeeded();
    await dlg.evaluate((el) => { const sc = [el, ...el.querySelectorAll('*')].find((c) => c.scrollHeight > c.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(c).overflowY)); const g = el.querySelector('[role=group][aria-label^="Not opened yet, through"]'); if (sc && g) sc.scrollTop += g.getBoundingClientRect().top - sc.getBoundingClientRect().top - 40; });
    await dialogFits(dlg, shot);
    // Each person's name is whole on one line; the group's name beside or under it gives way first.
    const rows = await via.locator('li').evaluateAll((lis) => lis.map((li) => { const n = li.querySelector('.grow, span:not(.avatar)'); return { text: li.textContent.slice(0, 40), h: Math.round(li.getBoundingClientRect().height), lines: Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)) }; }));
    for (const r of rows) if (r.lines > 1) throw new Error(`at ${w}px a name takes ${r.lines} lines: ${r.text}`);
    // …and nothing is written over anything else.
    const over = await via.locator('li').evaluateAll((lis) => lis.flatMap((li) => { const [a, b] = [li.querySelector('.grow'), li.querySelector('.grow + .muted')].map((x) => x?.getBoundingClientRect()); return a && b && a.right > b.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1 ? [li.textContent.slice(0, 30)] : []; }));
    if (over.length) throw new Error(`at ${w}px written over each other: ${over.join(' | ')}`);
    // What is cut short beside a name can be read in full by pointing at it.
    const tip = await via.locator('li .grow + .muted').first().getAttribute('title');
    if (tip !== 'Northern region purchasing and contracts team') throw new Error(`the note's title: ${tip}`);
    const cut = await via.locator('li .grow').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
    if (cut.length) throw new Error(`at ${w}px a name is cut short: ${cut.join(' | ')}`);
    await page.keyboard.press('Escape');
  }
});

// Drive's other lists on the phone, with something long in each: Shared by link, Activity, Approvals, Signatures.
await step('Shared by link, Activity, Approvals and Signatures at phone width', async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  const id = (await api('GET', '/files?view=sharedbyme')).body.find((f) => f.name === LONG).id;
  const link = await api('POST', '/links', { file_id: id, expires_at: Date.now() + 5 * 864e5 });
  if (link.status !== 200) throw new Error(`link: ${link.status}`);
  for (const [path, shot] of [['/drive/links', 'phone-links'], ['/drive/activity', 'phone-activity'], ['/drive/approvals', 'phone-approvals'], ['/drive/signatures', 'phone-signatures']]) {
    await page.goto(`${B}${path}`);
    await page.locator('main h1').first().waitFor({ timeout: 15000 });
    if (path === '/drive/links') await page.getByText('Quarterly supplier').first().waitFor({ timeout: 15000 });
    await pageFits(shot, null);
    if (path === '/drive/links') {
      // The name has most of the row (it used to be squeezed to a word by the Kind column), with what the hidden columns say under it.
      const row = await page.locator('.files tbody tr').first().evaluate((tr) => ({ name: tr.querySelector('.name-main').getBoundingClientRect().width, row: tr.getBoundingClientRect().width, under: tr.querySelector('.link-summary')?.textContent, cut: tr.querySelector('.link-summary').scrollWidth > tr.querySelector('.link-summary').clientWidth + 1, shown: getComputedStyle(tr.querySelector('.link-summary')).display !== 'none' }));
      if (row.name < row.row * 0.35) throw new Error(`the name has ${Math.round(row.name)}px of ${Math.round(row.row)}px`);
      if (row.cut) throw new Error('the line under the name is cut short');
      if (!row.shown || !/^View and download · until .+ · opened 0×$/.test(row.under)) throw new Error(`under the name: ${row.under} (shown: ${row.shown})`);
    }
  }
  // At desktop width the columns say it, and the line under the name is not there.
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(`${B}/drive/links`);
  await page.getByText('Quarterly supplier').first().waitFor({ timeout: 15000 });
  await pageFits('desktop-links', null);
  if (await page.locator('.link-summary').first().isVisible()) throw new Error('the phone summary shows at desktop width');
  if (!(await page.getByRole('columnheader', { name: 'Kind' }).isVisible())) throw new Error('no Kind column at desktop width');
  await page.setViewportSize({ width: 390, height: 800 });
  await api('DELETE', `/links/${link.body.id}`);
});

// Approvals with something in it, for who asked and who is asked, on the phone.
await step('Approvals at phone width: what you asked for, and what is asked of you', async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  const id = (await api('GET', '/files?view=sharedbyme')).body.find((f) => f.name === LONG).id;
  const kimId = (await api('GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  const asked = await api('POST', '/approvals', { file_id: id, reviewers: [kimId], message: 'Please check the renegotiated prices for the northern region before Friday’s supplier call, especially the haulage surcharge.', due: '2026-01-05' });
  if (asked.status !== 200 && asked.status !== 201) throw new Error(`approval: ${asked.status} ${JSON.stringify(asked.body)}`);
  await page.goto(`${B}/drive/approvals`);
  await page.getByText('Quarterly supplier').first().waitFor({ timeout: 15000 });
  await page.locator('.approval-late', { hasText: 'overdue: was needed by' }).waitFor();
  await page.getByRole('button', { name: /^Remind the reviewers of / }).waitFor();
  await pageFits('phone-approvals-asked', null);
  const kim = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
  kim.on('pageerror', (e) => errors.push(`kim: ${e.message}`));
  await kim.goto(B);
  await kim.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  await kim.goto(`${B}/drive/approvals`);
  await kim.getByText('Quarterly supplier').first().waitFor({ timeout: 15000 });
  await pageFits('phone-approvals-waiting', null, kim);
  // A rejected one, on the asker's phone: Ask again sits inside its card, under the reviewer, big enough to tap.
  const other = await page.evaluate(async () => (await fetch('/api/files/upload?name=parking-plan-for-the-northern-depot-revised-after-the-site-visit.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x' })).json());
  await api('PUT', `/files/${other.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const rej = await api('POST', '/approvals', { file_id: other.id, reviewers: [kimId], message: 'bays by the gate' });
  const said = await kim.evaluate(async (aid) => (await fetch(`/api/approvals/${aid}/decide`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'rejected', comment: 'too few bays for the vans' }) })).status, rej.body.id);
  if (said !== 200) throw new Error(`decide: ${said}`);
  await page.reload();
  const againBtn = page.getByRole('button', { name: /^Ask again for approval of parking-plan/ });
  await againBtn.waitFor({ timeout: 15000 });
  await againBtn.scrollIntoViewIfNeeded();
  const fit = await againBtn.evaluate((b) => { const r = b.getBoundingClientRect(), c = b.closest('li').getBoundingClientRect(); return { h: r.height, inside: r.left >= c.left && r.right <= c.right + 1 && r.bottom <= c.bottom + 1, w: r.width }; });
  if (!fit.inside || fit.h < 28 || fit.w > 200) throw new Error(`Ask again on the phone: ${JSON.stringify(fit)}`);
  await pageFits('phone-approvals-rejected', null);
  // Approve and Reject sit together, under the comment box.
  const ys = await Promise.all(['✓ Approve', '✕ Reject'].map(async (n) => { const b = await kim.getByRole('button', { name: n }).boundingBox(); return b.y + b.height / 2; }));
  const box = await kim.getByLabel('Comment (optional)').boundingBox();
  if (Math.abs(ys[0] - ys[1]) > 6) throw new Error(`Approve at ${Math.round(ys[0])}px, Reject at ${Math.round(ys[1])}px`);
  if (box.width < 250) throw new Error(`the comment box is ${Math.round(box.width)}px wide`);
  // At desktop width all three share one line.
  await kim.setViewportSize({ width: 1100, height: 800 });
  await kim.waitForTimeout(300);
  await kim.screenshot({ path: `${SP}/shots/desktop-approvals-waiting.png` });
  const wide = await Promise.all([kim.getByLabel('Comment (optional)'), kim.getByRole('button', { name: '✓ Approve' }), kim.getByRole('button', { name: '✕ Reject' })].map(async (l) => { const b = await l.boundingBox(); return b.y + b.height / 2; }));
  if (Math.max(...wide) - Math.min(...wide) > 6) throw new Error(`at desktop width they are on different lines: ${wide.map(Math.round).join(', ')}`);
  await kim.context().close();
});

// Signatures with something in it, for who sent it and who is to sign, on the phone.
await step('Signatures at phone width: what you sent (with its day and Remind), and what waits for you', async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  const doc = (await api('POST', '/files/new', { kind: 'doc', name: 'Framework agreement for haulage and warehousing services in the northern region 2027' })).body;
  const sent = await api('POST', '/signatures', { file_id: doc.id, signers: ['kim@acme.com'], message: 'Please read clause 7 on liability carefully before you sign; it changed since the draft.', due: '2026-01-05' });
  if (sent.status >= 300) throw new Error(`signature: ${sent.status} ${JSON.stringify(sent.body)}`);
  await page.goto(`${B}/drive/signatures`);
  const row = page.getByRole('region', { name: 'Sent for signature' }).locator('.approval-list > li', { hasText: 'Framework agreement' });
  await row.waitFor({ timeout: 15000 });
  await row.locator('.approval-late', { hasText: 'overdue: was needed by' }).waitFor();
  await pageFits('phone-signatures-sent', null);
  // The name and what it is waiting for have the row's width; the day sits under them, and Signers… and Remind under that.
  const m = await row.evaluate((li) => { const r = (el) => el.getBoundingClientRect(); const text = li.querySelector('.grow'), by = (t) => [...li.querySelectorAll('button')].find((b) => b.textContent === t), btn = by('Remind'), who = by('Signers…'), day = li.querySelector('input[type=date]');
    return { row: r(li).width, text: r(text).width, textBottom: r(text).bottom, btnTop: r(btn).top, whoTop: r(who).top, dayTop: r(day).top, dayBottom: r(day).bottom, btnRight: r(btn).right, rowRight: r(li).right }; });
  if (m.text < m.row * 0.9) throw new Error(`the text has ${Math.round(m.text)}px of ${Math.round(m.row)}px`);
  if (m.btnTop < m.textBottom - 2 || m.dayTop < m.textBottom - 2) throw new Error('the day and Remind are beside the text, not under it');
  if (m.btnTop < m.dayBottom - 2 || Math.abs(m.btnTop - m.whoTop) > 4) throw new Error('Signers… and Remind are not together on a line under the day');
  if (m.btnRight > m.rowRight + 1) throw new Error('Remind runs past the row');
  const kim = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
  kim.on('pageerror', (e) => errors.push(`kim: ${e.message}`));
  await kim.goto(B);
  await kim.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  await kim.goto(`${B}/drive/signatures`);
  const hers = kim.getByRole('region', { name: 'Waiting for your signature' }).locator('.approval-list > li', { hasText: 'Framework agreement' });
  await hers.waitFor({ timeout: 15000 });
  await pageFits('phone-signatures-waiting', null, kim);
  const w = await hers.evaluate((li) => { const r = (el) => el.getBoundingClientRect(); const text = li.querySelector('.grow'), sign = li.querySelector('a.btn'); return { row: r(li).width, text: r(text).width, signRight: r(sign).right, rowRight: r(li).right }; });
  if (w.text < w.row * 0.6) throw new Error(`what is to be signed has ${Math.round(w.text)}px of ${Math.round(w.row)}px`);
  if (w.signRight > w.rowRight + 1) throw new Error('Sign runs past the row');
  // Her signing page on the phone: everything within the screen, the pad and the buttons usable, declining too.
  const link = (await kim.evaluate(async () => (await (await fetch('/api/signatures', { headers: { 'x-requested-with': 'nas-workspace' } })).json()))).waiting.find((x) => /Framework agreement/.test(x.title)).link;
  await kim.goto(`${B}${link}`);
  await kim.getByRole('heading', { name: /Framework agreement/ }).waitFor({ timeout: 15000 });
  await kim.getByText(/Overdue: it was needed by /).waitFor();
  if ((await kim.locator('.sign-who').textContent()) !== 'To sign: Kim Park') throw new Error(await kim.locator('.sign-who').textContent()); // the line of names says what it is
  const fits = async (shot) => {
    await kim.waitForTimeout(400);
    await kim.screenshot({ path: `${SP}/shots/${shot}.png`, fullPage: true });
    const m = await kim.evaluate(() => ({ side: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      out: [...document.querySelectorAll('body *')].filter((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.right > innerWidth + 1 || r.left < -1); }).slice(0, 4).map((c) => `${c.tagName.toLowerCase()}.${String(c.className).slice(0, 30)} ${Math.round(c.getBoundingClientRect().left)}…${Math.round(c.getBoundingClientRect().right)}`) }));
    if (m.side > 1) throw new Error(`${shot}: the page scrolls sideways by ${m.side}px`);
    if (m.out.length) throw new Error(`${shot}: past the screen's edge: ${m.out.join('; ')}`);
  };
  await fits('phone-sign-page');
  const pad = await kim.locator('.sign-box canvas').first().boundingBox();
  if (!pad || pad.width < 280) throw new Error(`the pad to draw on is ${pad ? Math.round(pad.width) : 0}px wide`);
  const name = await kim.getByLabel('Your full name').boundingBox();
  if (name.width < 300) throw new Error(`the name box is ${Math.round(name.width)}px wide`);
  await kim.getByRole('tab', { name: 'Type' }).click();
  await kim.getByLabel('Your full name').fill('Kim Park');
  await fits('phone-sign-page-typed');
  await kim.getByRole('button', { name: 'Decline to sign…' }).click();
  await kim.getByLabel(/Why\?/).fill('Clause 7 still has last year’s liability cap, which we agreed to raise.');
  await fits('phone-sign-page-decline');
  const why = await kim.getByLabel(/Why\?/).boundingBox();
  if (why.width < 300) throw new Error(`the reason box is ${Math.round(why.width)}px wide`);
  await kim.getByRole('button', { name: 'Decline', exact: true }).click();
  await kim.getByText(/Declined.*Clause 7 still has/).waitFor({ timeout: 15000 });
  await fits('phone-sign-page-declined');
  await kim.context().close();
  // Declined, as the sender sees it on the phone: who and why, with nothing to remind about.
  await page.goto(`${B}/drive/signatures`);
  await row.getByText(/declined by Kim Park: “Clause 7 still has/).waitFor({ timeout: 15000 });
  await pageFits('phone-signatures-declined', null);
  if (await row.getByRole('button', { name: 'Remind' }).count()) throw new Error('Remind is offered for a declined request');
  if (/needed by/.test(await row.innerText())) throw new Error('a declined request still says when it was needed by'); // it's finished: the day means nothing now
});
await step('Signatures at phone width: sending a declined one again, and its history in Details', async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${B}/drive/signatures`);
  const row = page.getByRole('region', { name: 'Sent for signature' }).locator('.approval-list > li', { hasText: 'Framework agreement' });
  const btn = row.getByRole('button', { name: /^Send .* again$/ });
  await btn.waitFor({ timeout: 15000 });
  // The reason has the row's width; Send again… sits under it, inside the row.
  const m = await row.evaluate((li) => { const r = (el) => el.getBoundingClientRect(); const text = li.querySelector('.grow'), b = li.querySelector('button'); return { row: r(li).width, text: r(text).width, textBottom: r(text).bottom, btnTop: r(b).top, btnRight: r(b).right, rowRight: r(li).right }; });
  if (m.text < m.row * 0.9) throw new Error(`the text has ${Math.round(m.text)}px of ${Math.round(m.row)}px`);
  if (m.btnTop < m.textBottom - 2) throw new Error('Send again… is beside the text, not under it');
  if (m.btnRight > m.rowRight + 1) throw new Error('Send again… runs past the row');
  await btn.click();
  const dlg = page.getByRole('dialog', { name: 'Send for signature' });
  await dlg.getByLabel('Signers').waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SP}/shots/phone-sign-again.png` });
  const box = await dlg.boundingBox();
  if (box.x < -1 || box.x + box.width > 391) throw new Error(`the window is ${Math.round(box.width)}px wide at ${Math.round(box.x)}`);
  for (const label of ['Signers', /Message/]) { const b = await dlg.getByLabel(label).boundingBox(); if (b.width < 280 || b.x + b.width > box.x + box.width) throw new Error(`${label}: ${Math.round(b.width)}px`); }
  await dlg.getByRole('button', { name: 'Send', exact: true }).click();
  await row.first().getByText(/0 of 1 signed · waiting for Kim Park \(not opened yet\)/).waitFor({ timeout: 15000 });
  await pageFits('phone-signatures-sent-again', null);
  // Its Details on the phone: both requests, each line within the window.
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: /^Actions for Framework agreement/ }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const hist = page.getByRole('region', { name: 'Signatures', exact: true });
  await hist.getByText(/Kim Park declined/).waitFor({ timeout: 15000 });
  await hist.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SP}/shots/phone-signature-history.png` });
  const out = await hist.evaluate((el) => [...el.querySelectorAll('*')].filter((c) => { const r = c.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).length);
  if (out) throw new Error(`${out} parts of the history run past the screen's edge`);
  const pills = await hist.locator('.pill').allTextContents();
  if (pills.join('|') !== 'Out for signature|Declined') throw new Error(pills.join('|'));
});

// Home on wider screens, for both people: nothing cut short that has room, nothing past the edge.
await step('Home at desktop widths, for the sharer and the person shared with', async () => {
  const cutShort = (pg) => pg.evaluate(() => [...document.querySelectorAll('.home-waiting-who')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
  await page.setViewportSize({ width: 1700, height: 900 });
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: 'Waiting to be opened' }).waitFor({ timeout: 15000 });
  await pageFits('wide-home', null);
  if ((await cutShort(page)).length) throw new Error(`cut short at 1700px: ${(await cutShort(page)).join(' | ')}`);
  const kim = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
  kim.on('pageerror', (e) => errors.push(`kim: ${e.message}`));
  await kim.goto(B);
  await kim.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const stuck = waitingOn(kim);
  await kim.goto(`${B}/home`);
  await stuck(kim.getByRole('region', { name: 'Asked of you' }).waitFor({ timeout: 15000 }));
  await pageFits('desktop-kim-home', null, kim);
  await kim.context().close();
});

await step('Home at phone width: what you are waiting on others for, and what came back to you', async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${B}/home`);
  const waiting = page.getByRole('region', { name: 'Waiting on others' });
  await waiting.locator('li').first().waitFor({ timeout: 15000 });
  // The overdue request with the long name leads; its name wraps inside the card, with who and the day under it.
  const first = waiting.locator('li').first();
  await first.getByText(/Kim Park to approve · overdue: /).waitFor();
  const fit = await waiting.evaluate((c) => { const r = c.getBoundingClientRect(); const h = c.querySelector('h2'); const i = h.querySelector('svg').getBoundingClientRect(), b = h.querySelector('button').getBoundingClientRect();
    return { inside: [...c.querySelectorAll('li a, li span, h2 button')].every((e) => e.getBoundingClientRect().right <= r.right + 1), headOneLine: Math.abs((i.top + i.bottom) / 2 - (b.top + b.bottom) / 2) < 6, tap: b.height }; });
  if (!fit.inside || !fit.headOneLine) throw new Error(`Waiting on others on a phone: ${JSON.stringify(fit)}`);
  await pageFits('phone-home-waiting-on', waiting);
  const back = page.getByRole('region', { name: 'Came back to you' });
  await back.getByText(/Kim Park rejected it: “too few bays for the vans”/).waitFor({ timeout: 15000 });
  const x = await back.locator('li').first().evaluate((li) => { const c = li.closest('section').getBoundingClientRect(), b = li.querySelector('button').getBoundingClientRect(), t = li.querySelector('.home-cameback-text').getBoundingClientRect(); return { inside: b.right <= c.right + 1, beside: b.left >= t.right - 1 }; });
  if (!x.inside || !x.beside) throw new Error(`Came back to you on a phone: ${JSON.stringify(x)}`);
  await pageFits('phone-home-came-back', back);
});
await step('with the reviewer out today, the notes saying so fit a phone: Home, Approvals and Signatures', async () => {
  const kim = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
  await kim.goto(B);
  await kim.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'kim@acme.com', password: 'password123' }) }));
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const off = await kim.evaluate(async ([from, to]) => { const r = await fetch('/api/time-off', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ start_date: from, end_date: to }) }); return { status: r.status, body: await r.json().catch(() => null) }; }, [day(0), day(4)]);
  await kim.context().close();
  if (off.status >= 300 || (await api('POST', `/time-off/${off.body.id}/decide`, { approve: true })).status >= 300) throw new Error(`time off: ${JSON.stringify(off.body)}`);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${B}/home`);
  const waiting = page.getByRole('region', { name: 'Waiting on others' });
  await waiting.locator('li').first().getByText(/Kim Park to approve · overdue: .* · out, back \w{3}, \w{3} \d+$/).waitFor({ timeout: 15000 });
  const inside = await waiting.evaluate((c) => { const r = c.getBoundingClientRect(); return [...c.querySelectorAll('li a, li span, li button')].every((e) => e.getBoundingClientRect().right <= r.right + 1); });
  if (!inside) throw new Error('a line of Waiting on others runs past the card');
  await pageFits('phone-home-waiting-on-away', waiting);
  await page.goto(`${B}/drive/approvals`);
  const note = page.locator('.approval-out').first();
  await note.waitFor({ timeout: 15000 });
  if (!/^ · out, back \w{3}, \w{3} \d+$/.test(await note.textContent())) throw new Error(`the note beside the reviewer: ${await note.textContent()}`);
  await pageFits('phone-approvals-away', note);
  await page.goto(`${B}/drive/signatures`);
  const row = page.getByRole('region', { name: 'Sent for signature' }).locator('.approval-list > li', { hasText: /· out, back \w{3}, \w{3} \d+\)/ }).first();
  await row.waitFor({ timeout: 15000 });
  await pageFits('phone-signatures-away', row);
  if ((await api('POST', `/time-off/${off.body.id}/decide`, { approve: false })).status >= 500) throw new Error('taking the approval back');
});
await step('asked of two at phone width: the switch under the reviewers and the bar on the file fit, and switching works by touch', async () => {
  let dir = (await api('GET', '/users/directory')).body;
  if (!dir.some((u) => u.name === 'Bo Lind')) { await api('POST', '/users', { local: 'bo', domain: 'acme.com', name: 'Bo Lind', password: 'password123' }); dir = (await api('GET', '/users/directory')).body; }
  const ids = ['Kim Park', 'Bo Lind'].map((n) => dir.find((u) => u.name === n).id);
  const f = (await api('POST', '/files/new', { kind: 'doc', name: 'Either at phone width' })).body;
  await api('PUT', `/files/${f.id}/shares`, { shares: ids.map((user_id) => ({ user_id, role: 'viewer' })) });
  if ((await api('POST', '/approvals', { file_id: f.id, reviewers: ids })).status >= 300) throw new Error('asking');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${B}/drive/approvals`);
  const row = page.getByRole('listitem', { name: 'Approval: Either at phone width' });
  const line = row.locator('.approval-anyone');
  await line.getByText('Everyone must approve').waitFor({ timeout: 15000 });
  await pageFits('phone-approval-switch-everyone', line);
  await line.getByRole('button', { name: 'Make one approval enough' }).click();
  await line.getByRole('button', { name: 'Need everyone’s approval' }).waitFor({ timeout: 15000 });
  await pageFits('phone-approval-switch-one', line);
  const h = await line.evaluate((e) => e.getBoundingClientRect().height);
  if (h > 48) throw new Error(`the line under the reviewers is ${h}px tall`);
  // The bar on the file says it instead of a count, without pushing the page sideways.
  await page.goto(`${B}/docs/${f.id}`);
  const bar = page.getByRole('region', { name: 'Approval' });
  await bar.getByText('One approval is enough · asked 2 people').waitFor({ timeout: 15000 });
  await pageFits('phone-approval-bar-one', bar);
  await bar.getByRole('button', { name: 'Details' }).click();
  await bar.getByRole('button', { name: 'Need everyone’s approval' }).click();
  await bar.getByText('0 of 2 approved').waitFor({ timeout: 15000 });
  await pageFits('phone-approval-bar-everyone', bar);
});
if (errors.length) { console.log('PAGE ERRORS', errors.slice(0, 5)); failed++; }
console.log(failed ? `${failed} failed` : 'all passed');
await browser.close();
process.exit(failed ? 1 : 0);
