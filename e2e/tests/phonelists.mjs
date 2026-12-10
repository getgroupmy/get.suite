// Drive's lists on a phone-width screen: nothing runs off the side, and the name column uses the room the hidden columns leave.
import { chromium } from 'playwright';
const SP = process.argv[2];
const B = process.env.BASE || 'http://localhost:8080';
const browser = await chromium.launch();
const errors = [];
let failed = 0;
const page = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
page.on('pageerror', (e) => errors.push(e.message));
const step = async (name, fn) => {
  try { await fn(); console.log('PASS', name); }
  catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); await page.screenshot({ path: `${SP}/shots/fail-${name.replace(/\W+/g, '_')}.png` }); }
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
const check = async (name, path, { rows = true } = {}) => step(`${name} at phone width`, async () => {
  await page.goto(`${B}${path}`);
  if (rows) await page.locator('.files tbody tr').first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SP}/shots/phone-${name.replace(/\W+/g, '-').toLowerCase()}.png` });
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
  if (rows && m.table > 391) throw new Error(`the table ends at ${m.table}px`);
  // A name too long for its line ends in … (its box clips with an ellipsis), and stays inside its cell.
  const cut = await page.evaluate(() => [...document.querySelectorAll('.files tbody td.name .name-main')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => [getComputedStyle(el).textOverflow, Math.round(el.getBoundingClientRect().right), Math.round(el.closest('td').getBoundingClientRect().right)]));
  if (name !== 'Rota' && !cut.length) throw new Error('the long name fits?');
  for (const [how, right, cell] of cut) if (how !== 'ellipsis' || right > cell + 1) throw new Error(`a long name: ${how}, ends at ${right}px of ${cell}px`);
  if (rows && m.share < 0.6) throw new Error(`the name column is ${Math.round(m.share * 100)}% of the table`);
  if (m.actions.some((r) => r > 391)) throw new Error(`a row's ⋮ button ends at ${Math.max(...m.actions)}px`);
});
await check('My Drive', '/drive');
await check('Shared by me', '/drive/sharedbyme');
await check('Recent', '/drive/recent');
await check('Starred', '/drive/starred');
await check('Trash', '/drive/trash');
await check('Search', `/drive/search?q=${encodeURIComponent('supplier')}`);

if (errors.length) { console.log('PAGE ERRORS', errors.slice(0, 5)); failed++; }
console.log(failed ? `${failed} failed` : 'all passed');
await browser.close();
process.exit(failed ? 1 : 0);
