import { chromium } from 'playwright';
const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, ''); // the repository
const SP = process.argv[2];
const B = process.env.BASE || 'http://localhost:8080';
const browser = await chromium.launch();
let errors = [];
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
  catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0], (String(e.stack).match(/e2e[\w-]*\.mjs:\d+/g) || []).slice(0, 2).join(' ')); await p.screenshot({ path: `${SP}/shots/fail-${name.replace(/\W+/g, '_')}.png` }); }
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
const AXE = (await import('node:fs')).readFileSync(`${ROOT}/e2e/node_modules/axe-core/axe.min.js`, 'utf8');
const axe = async (p, label) => {
  for (const scheme of ['light', 'dark']) {
    await p.emulateMedia({ colorScheme: scheme });
    await p.evaluate(AXE);
    const r = await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } })).violations.filter((x) => x.impact === 'serious' || x.impact === 'critical').map((x) => `${x.id}: ${x.nodes[0]?.html.slice(0, 120)}`));
    if (r.length) throw new Error(`${label} ${scheme}: ${r.join(' | ')}`);
  }
  await p.emulateMedia({ colorScheme: 'light' });
};
let token;
await step('Settings → API tokens shows how to use Workspace from an assistant, with this server’s address', async () => {
  await api(page, 'PATCH', '/orgs/current', { allow_api_tokens: true });
  await page.goto(`${B}/settings`);
  const card = page.getByRole('region', { name: 'API tokens' });
  await card.getByRole('button', { name: 'New token' }).click();
  await card.getByLabel('What it\'s for').fill('Claude');
  await card.getByLabel('Access').selectOption('write');
  await card.getByLabel('Your password').fill('password123');
  await card.getByRole('button', { name: 'Make token' }).click();
  token = (await card.getByLabel('New API token').innerText()).trim();
  await card.getByText('Use Workspace from an AI assistant (Claude, ChatGPT…)').click();
  await card.getByText(`${B}/mcp`, { exact: true }).waitFor();
  const cmd = await card.getByLabel('Command for Claude Code').innerText();
  if (!cmd.includes(`claude mcp add --transport http workspace ${B}/mcp`)) throw new Error(cmd);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/mcp-help.png` });
  await axe(page, 'mcp help');
});
await step('that token works at /mcp: the tools are listed, and a note made by the assistant shows in Notes', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  if (init.result?.serverInfo?.name !== 'workspace') throw new Error(JSON.stringify(init));
  const tools = (await rpc('tools/list')).result.tools.map((t) => t.name);
  if (!tools.includes('search') || !tools.includes('draft_email')) throw new Error(tools.join());
  // The ready-made requests the server offers are the ones Settings names.
  const prompts = (await rpc('prompts/list')).result.prompts.map((p) => p.title);
  const named = await page.locator('.mcp-prompts em').allInnerTexts();
  for (const t of prompts) if (!named.includes(t)) throw new Error(`Settings doesn’t name “${t}”: ${named.join(', ')}`);
  const got = (await rpc('prompts/get', { name: 'plan_my_day', arguments: {} })).result;
  if (!/list_events/.test(got?.messages?.[0]?.content?.text || '')) throw new Error(JSON.stringify(got));
  const made = await rpc('tools/call', { name: 'create_note', arguments: { title: 'From Claude', items: ['Check the numbers'] } });
  if (made.result?.isError) throw new Error(JSON.stringify(made));
  await page.goto(`${B}/notes`);
  await page.getByRole('heading', { name: 'From Claude' }).waitFor();
  await page.goto(`${B}/settings`);
  await page.getByRole('region', { name: 'API tokens' }).getByText(/last used/).first().waitFor();
  // What it changed: listed under the token, and in the company's activity log.
  await page.getByRole('group', { name: /^Recent changes by / }).getByText('Add a note “From Claude”').waitFor();
  await page.goto(`${B}/admin?tab=activity`);
  await page.getByText('From Claude').first().waitFor();
});
await step('an assistant makes a form; it is in Forms, someone fills it in, and the assistant reads what they answered', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const made = (await rpc('tools/call', { name: 'create_form', arguments: { title: 'Lunch poll', questions: [{ title: 'Where shall we go?', type: 'choice', options: ['Noodle bar', 'Pizzeria'], required: true }, { title: 'Any requests?', type: 'paragraph' }] } })).result;
  if (made.isError) throw new Error(JSON.stringify(made));
  const { link } = made.structuredContent;
  await page.goto(`${B}/forms`);
  await page.getByText('Lunch poll').first().waitFor();
  await page.goto(link.startsWith('/') ? `${B}${link}` : link); // relative without PUBLIC_URL, as here
  await page.getByRole('heading', { name: 'Lunch poll' }).waitFor();
  await page.getByRole('group', { name: 'Where shall we go? (required)' }).getByLabel('Pizzeria').check();
  await page.getByLabel('Any requests?').fill('Somewhere with a garden');
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.getByText(/response has been recorded/i).waitFor();
  const read = (await rpc('tools/call', { name: 'read_form_responses', arguments: { form: 'lunch poll' } })).result.structuredContent;
  if (read.responses !== 1 || read.summary[0].counts.Pizzeria !== 1 || !/Any requests\?: Somewhere with a garden/.test(read.text)) throw new Error(JSON.stringify(read));
  const listed = (await rpc('tools/call', { name: 'list_forms', arguments: {} })).result.structuredContent.forms;
  if (!listed.some((f) => f.title === 'Lunch poll' && f.responses === 1)) throw new Error(JSON.stringify(listed));
  await page.goto(`${B}/settings`);
  await page.getByRole('group', { name: /^Recent changes by / }).getByText('Make a form “Lunch poll”').waitFor();
});
await step('an assistant asks for a day off; it is in Calendar’s Time off', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const d = new Date(); d.setDate(d.getDate() + 14); while (d.getDay() !== 3) d.setDate(d.getDate() + 1); // a Wednesday two weeks or more ahead
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const r = (await rpc('tools/call', { name: 'request_time_off', arguments: { first_day: day, kind: 'personal', note: 'Dentist' } })).result;
  if (r.isError || r.structuredContent.working_days !== 1) throw new Error(JSON.stringify(r));
  await page.goto(`${B}/calendar`);
  await page.getByRole('button', { name: /Time off/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Time off' });
  const mine = dlg.getByRole('region', { name: 'Your time off' });
  const shown = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); // as the list writes it: Wed, Dec 2
  await mine.getByText(new RegExp(`Personal: ${shown}`)).waitFor();
  await mine.getByText('(1 working day)').waitFor();
  const listed = (await rpc('tools/call', { name: 'list_time_off', arguments: {} })).result.structuredContent;
  if (!listed.requests.some((x) => x.first_day === day && x.status === r.structuredContent.status)) throw new Error(JSON.stringify(listed));
});
await step('an assistant thanks a colleague; it is on Home and in #general', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  await page.evaluate(async () => fetch('/api/users', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: JSON.stringify({ local: 'kim', domain: 'acme.com', name: 'Kim Park', password: 'password123' }) }));
  const r = (await rpc('tools/call', { name: 'thank_colleague', arguments: { to: 'kim@acme.com', message: 'Thanks for the budget review', emoji: '🏆', channel: '#general' } })).result;
  if (r.isError || r.structuredContent.posted_in !== '#general') throw new Error(JSON.stringify(r));
  await page.goto(`${B}/home`);
  const home = page.getByRole('region', { name: 'Thanks' });
  await home.getByText('Thanks for the budget review').waitFor({ timeout: 10000 });
  await page.goto(`${B}/chat`);
  await page.getByRole('button', { name: /general/ }).first().click();
  await page.getByText('🏆 Thanks, Kim Park: Thanks for the budget review').first().waitFor({ timeout: 10000 });
  const recent = (await rpc('tools/call', { name: 'recent_thanks', arguments: { person: 'kim@acme.com' } })).result.structuredContent.thanks;
  if (recent[0]?.message !== 'Thanks for the budget review') throw new Error(JSON.stringify(recent));
});
await step('an assistant adds to Today’s note; Notes → Today’s note opens it with that line', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const r = (await rpc('tools/call', { name: 'add_to_todays_note', arguments: { text: 'Called the bank about the card', time_zone: tz } })).result;
  if (r.isError || !r.structuredContent.made) throw new Error(JSON.stringify(r));
  await page.goto(`${B}/notes`);
  await page.getByRole('button', { name: 'Today’s note' }).click();
  await until(async () => (await page.getByRole('dialog').locator('textarea, [contenteditable="true"]').evaluateAll((els) => els.map((e) => e.value ?? e.textContent)).catch(() => [])).some((v) => v.includes('Called the bank about the card')), 10000);
  await page.keyboard.press('Escape');
});
await step('an assistant books focus time; it is in Calendar as focus time', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const r = (await rpc('tools/call', { name: 'book_focus_time', arguments: { hours: 2, block_minutes: 60, days: 7, time_zone: tz, title: 'Write the brief' } })).result;
  if (r.isError || r.structuredContent.booked.length !== 2) throw new Error(JSON.stringify(r));
  const first = r.structuredContent.booked[0];
  const evs = (await api(page, 'GET', `/events?from=${Date.parse(first.start) - 1}&to=${Date.parse(first.end) + 1}`)).body;
  const ev = evs.find((e) => `event:${e.id}` === first.id);
  if (ev?.kind !== 'focus' || ev.title !== 'Write the brief') throw new Error(JSON.stringify(ev));
  await page.goto(`${B}/calendar`);
  await page.getByText('Write the brief').first().waitFor({ timeout: 10000 });
});
await step('an assistant reads the bell and marks it read; the bell on the page clears', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  await api(page, 'POST', '/notifications/read', { all: true });
  const kim = await mk('kim');
  await signIn(kim, 'kim@acme.com');
  const doc = (await api(kim, 'POST', '/files/new', { kind: 'doc', name: 'Budget notes' })).body;
  const oliviaId = (await api(kim, 'GET', '/users/directory')).body.find((u) => u.name === 'Olivia Owner').id;
  await api(kim, 'PUT', `/files/${doc.id}/shares`, { shares: [{ user_id: oliviaId, role: 'editor' }], message: 'Numbers for Friday' });
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Notifications, 1 new' }).waitFor();
  const got = (await rpc('tools/call', { name: 'list_notifications', arguments: { unread_only: true } })).result.structuredContent;
  const n = got.notifications[0];
  if (got.unread !== 1 || n.from !== 'Kim Park' || !/Budget notes/.test(n.title) || n.read || !n.url.endsWith(`/docs/${doc.id}`)) throw new Error(JSON.stringify(got));
  const done = (await rpc('tools/call', { name: 'mark_notifications_read', arguments: { ids: [n.id] } })).result;
  if (done.isError || done.structuredContent.unread !== 0) throw new Error(JSON.stringify(done));
  await page.getByRole('button', { name: 'Notifications', exact: true }).waitFor(); // live, without reloading
  await kim.context().close();
});
await step('claude.ai-style sign-in: the consent page offers read only or read and add; the assistant shows in Settings and can be removed', async () => {
  const crypto = await import('node:crypto');
  const reg = await (await fetch(`${B}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) })).json();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  let landed = null;
  const catcher = async (route) => { landed = route.request().url(); await route.fulfill({ status: 200, contentType: 'text/html', body: '<p>back at claude</p>' }); };
  await page.route('https://claude.ai/**', catcher);
  await page.goto(`${B}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', state: 'xyz', code_challenge: challenge, code_challenge_method: 'S256', scope: 'mcp:read mcp:write' })}`);
  await page.getByRole('heading', { name: 'Connect Claude to Workspace' }).waitFor();
  await page.getByText('(at claude.ai)').waitFor();
  await page.screenshot({ path: `${SP}/shots/mcp-consent.png` });
  await axe(page, 'mcp consent');
  await page.getByRole('radio', { name: 'Read only' }).check();
  await page.getByLabel('Your Workspace password').fill('wrong-password');
  await page.getByRole('button', { name: 'Allow' }).click();
  await page.getByRole('alert').getByText('Your password is not right').waitFor();
  await page.getByLabel('Your Workspace password').fill('password123');
  await page.getByRole('button', { name: 'Allow' }).click();
  await until(() => landed);
  const u = new URL(landed);
  if (u.searchParams.get('state') !== 'xyz' || !u.searchParams.get('code')) throw new Error(landed);
  await page.unroute('https://claude.ai/**', catcher);
  const tok = await (await fetch(`${B}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: u.searchParams.get('code'), redirect_uri: 'https://claude.ai/api/mcp/auth_callback', client_id: reg.client_id, code_verifier: verifier }) })).json();
  if (tok.scope !== 'mcp:read') throw new Error(JSON.stringify(tok));
  await page.goto(`${B}/settings`);
  const apps = page.getByRole('region', { name: 'Apps you sign in to' });
  await apps.getByText(/AI assistant, read only/).waitFor();
  await apps.getByRole('button', { name: 'Remove Claude' }).click();
  await page.getByText('Claude removed').waitFor();
  const after = await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.access_token}` }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
  if (after.status !== 401) throw new Error(`still works: ${after.status}`);
});
await step('an assistant signed in with read and add: what it changes is in the activity log under its own name', async () => {
  const crypto = await import('node:crypto');
  const reg = await (await fetch(`${B}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] }) })).json();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  let landed = null;
  const catcher = async (route) => { landed = route.request().url(); await route.fulfill({ status: 200, contentType: 'text/html', body: 'back' }); };
  await page.route('https://chatgpt.com/**', catcher);
  await page.goto(`${B}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', state: 's1', code_challenge: challenge, code_challenge_method: 'S256', scope: 'mcp:read mcp:write' })}`);
  await page.getByRole('radio', { name: /^Read, and add/ }).check();
  await page.getByLabel('Your Workspace password').fill('password123');
  await page.getByRole('button', { name: 'Allow' }).click();
  await until(() => landed);
  await page.unroute('https://chatgpt.com/**', catcher);
  await page.goto(`${B}/settings`);
  const code = new URL(landed).searchParams.get('code');
  const tok = await (await fetch(`${B}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', client_id: reg.client_id, code_verifier: verifier }) })).json();
  const r = await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_task', arguments: { title: 'Renew the domain' } } }) })).json();
  if (r.result?.isError) throw new Error(JSON.stringify(r));
  const log = await api(page, 'GET', '/audit?action=assistant.action');
  if (!/"assistant":"ChatGPT"/.test(JSON.stringify(log.body)) || !/Renew the domain/.test(JSON.stringify(log.body))) throw new Error(JSON.stringify(log.body).slice(0, 400));
  await page.goto(`${B}/settings`); // back from the stand-in for chatgpt.com
});
await step('on a phone the command wraps and nothing slides sideways', async () => {
  await page.setViewportSize({ width: 375, height: 760 });
  await page.reload();
  const card = page.getByRole('region', { name: 'API tokens' });
  await card.getByText('Use Workspace from an AI assistant (Claude, ChatGPT…)').click();
  await card.getByLabel('Command for Claude Code').waitFor();
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error('wider than the phone');
  if (await card.evaluate((el) => el.scrollWidth > el.clientWidth + 1)) throw new Error('card overflows');
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/mcp-help-phone.png` });
});
await step('an assistant reads a shared list’s workload; it matches Tasks → Workload', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const api = (m, u, b) => page.evaluate(async ([m2, u2, b2]) => (await fetch('/api' + u2, { method: m2, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: b2 ? JSON.stringify(b2) : undefined })).json(), [m, u, b]);
  const kimId = (await api('GET', '/users')).find((u) => u.name === 'Kim Park').id;
  const list = await api('POST', '/tasks/lists', { name: 'Office move' });
  await api('PUT', `/tasks/lists/${list.id}/members`, { user_ids: [kimId] });
  await api('POST', `/tasks/lists/${list.id}/tasks`, { title: 'Pack the archive', assignee_id: kimId });
  await api('POST', `/tasks/lists/${list.id}/tasks`, { title: 'Label the boxes', assignee_id: kimId });
  const w = (await rpc('tools/call', { name: 'task_workload', arguments: { list: 'Office move' } })).result.structuredContent;
  const kim = w.people.find((x) => x.name === 'Kim Park');
  if (kim?.open !== 2 || kim.no_date !== 2) throw new Error(JSON.stringify(w));
  await page.goto(`${B}/tasks/${list.id}`);
  await page.getByRole('button', { name: 'List actions' }).click();
  await page.getByRole('menuitem', { name: 'Workload…' }).click();
  const row = page.getByRole('table', { name: 'Workload' }).getByRole('row', { name: /^Kim Park/ });
  if ((await row.getByRole('cell').first().textContent()).trim() !== '2') throw new Error('Workload shows otherwise');
});
await step('an assistant lists who to catch up with; the same people as Contacts → Keep in touch', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const api = (m, u, b) => page.evaluate(async ([m2, u2, b2]) => (await fetch('/api' + u2, { method: m2, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: b2 ? JSON.stringify(b2) : undefined })).json(), [m, u, b]);
  const c = await api('POST', '/contacts', { name: 'Rosa Catchup', email: 'rosa@example.org' });
  await api('PATCH', `/contacts/${c.id}`, { touch_days: 14 });
  const r = (await rpc('tools/call', { name: 'keep_in_touch', arguments: {} })).result.structuredContent.contacts;
  const rosa = r.find((x) => x.name === 'Rosa Catchup');
  if (rosa?.meant_to_be !== 'every 2 weeks' || rosa.last_in_touch !== null) throw new Error(JSON.stringify(r));
  await page.goto(`${B}/contacts?tab=touch`);
  await page.getByText('Rosa Catchup').first().waitFor({ timeout: 10000 });
});
await step('an assistant makes a presentation: its points show as a bulleted list; it sets a reminder, under Reminders in Chat', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const made = (await rpc('tools/call', { name: 'create_presentation', arguments: { name: 'Pitch', slides: [{ title: 'Pitch' }, { title: 'Why us', points: ['Fast', 'Friendly'] }] } })).result;
  if (made.isError) throw new Error(JSON.stringify(made));
  await page.goto(`${B}/slides/${made.structuredContent.id.replace('file:', '')}`);
  await page.getByRole('button', { name: 'Slide 2', exact: true }).click();
  const stage = page.locator('.slide-stage > .slide');
  await stage.getByText('Friendly').waitFor();
  if ((await stage.locator('.slide-mark').allInnerTexts()).join() !== '●,●') throw new Error('not a bulleted list');
  if (await stage.getByText(/• Fast/).count()) throw new Error('bullets typed into the text');
  const at = new Date(Date.now() + 2 * 36e5).toISOString();
  const r = (await rpc('tools/call', { name: 'remind_me', arguments: { text: 'rehearse the pitch', at, repeat: 'weekdays' } })).result;
  if (r.isError) throw new Error(JSON.stringify(r));
  await page.goto(`${B}/chat`);
  await page.locator('aside.subnav').getByRole('button', { name: /Reminders/ }).click();
  await page.getByRole('list', { name: 'Reminders' }).getByText('rehearse the pitch').waitFor();
  await page.getByRole('list', { name: 'Reminders' }).getByText(/your reminder · 🔁 Weekly on weekdays/).waitFor();
});
await step('an assistant lists what colleagues changed since you last opened it; Drive still marks the file “Changed”', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const f = await page.evaluate(async () => (await fetch('/api/files/upload?name=handover.md', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/octet-stream' }, body: '# Handover\n\n- keys\n' })).json());
  if (!f.id) throw new Error(JSON.stringify(f));
  await api(page, 'GET', `/files/${f.id}/source-text`); // Olivia opens it
  const kim = await mk('kim-changes');
  await signIn(kim, 'kim@acme.com');
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }] });
  const none = (await rpc('tools/call', { name: 'list_files', arguments: { changed_only: true } })).result;
  if (none.isError || none.structuredContent.files.some((x) => x.name === 'handover.md')) throw new Error(JSON.stringify(none));
  await new Promise((r) => setTimeout(r, 30));
  const v = (await api(kim, 'GET', `/files/${f.id}/source-text`)).body.version;
  const put = await api(kim, 'PUT', `/files/${f.id}/source-text`, { text: '# Handover\n\n- keys\n- alarm code\n', version: v });
  if (put.status !== 200) throw new Error(JSON.stringify(put.body));
  const got = (await rpc('tools/call', { name: 'list_files', arguments: { changed_only: true } })).result;
  const hit = got.structuredContent?.files.find((x) => x.name === 'handover.md');
  if (!hit || hit.changed_since_last_opened !== true || hit.changed_by !== 'Kim Park') throw new Error(JSON.stringify(got));
  // Reading the file itself says so too (and isn't an opening: Drive still marks it, below).
  const read = (await rpc('tools/call', { name: 'fetch', arguments: { id: hit.id } })).result;
  if (read.isError || read.structuredContent.metadata.changed_since_last_opened !== true || read.structuredContent.metadata.changed_by !== 'Kim Park' || !read.structuredContent.text.includes('alarm code')) throw new Error(JSON.stringify(read).slice(0, 400));
  await page.goto(`${B}/drive`);
  const pill = page.locator('tr', { hasText: 'handover.md' }).locator('.changed-pill');
  await pill.waitFor({ timeout: 15000 });
  if (await pill.getAttribute('title') !== 'Kim Park changed this since you last opened it') throw new Error(await pill.getAttribute('title'));
});
await step('an assistant lists what a colleague added to a folder since you last looked in; Drive still marks it “New”', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const folder = (await api(page, 'POST', '/files/folder', { name: 'Handover pack' })).body;
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  await api(page, 'PUT', `/files/${folder.id}/shares`, { shares: [{ user_id: kimId, role: 'editor' }] });
  await api(page, 'GET', `/files?parent=${folder.id}`); // Olivia looks in
  const kim = await mk('kim-adds');
  await signIn(kim, 'kim@acme.com');
  await new Promise((r) => setTimeout(r, 30));
  const added = await kim.evaluate(async (pid) => (await fetch(`/api/files/upload?name=door-codes.txt&parent=${pid}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'front: ask Kim\n' })).json(), folder.id);
  if (!added.id) throw new Error(JSON.stringify(added));
  const top = (await rpc('tools/call', { name: 'list_files', arguments: {} })).result.structuredContent.files.find((x) => x.name === 'Handover pack');
  if (top?.new_inside !== 1) throw new Error(JSON.stringify(top));
  const inside = (await rpc('tools/call', { name: 'list_files', arguments: { folder: top.id } })).result.structuredContent.files;
  if (inside.length !== 1 || inside[0].new_since_last_visit !== true || inside[0].added_by !== 'Kim Park') throw new Error(JSON.stringify(inside));
  await page.goto(`${B}/drive/folder/${folder.id}`);
  const pill = page.locator('tr', { hasText: 'door-codes.txt' }).locator('.new-pill');
  await pill.waitFor({ timeout: 15000 });
  if (await pill.getAttribute('title') !== 'Kim Park added this since you were last here') throw new Error(await pill.getAttribute('title'));
});
await step('an assistant lists what you shared and who hasn’t opened it yet, as Shared by me shows, and reminds them when asked', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  const f = await page.evaluate(async () => (await fetch('/api/files/upload?name=alarm-codes.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: '1234\n' })).json());
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const got = (await rpc('tools/call', { name: 'list_files', arguments: { shared_by_me: true } })).result.structuredContent.files.find((x) => x.name === 'alarm-codes.txt');
  if (JSON.stringify([got?.shared_with, got?.not_opened_by]) !== JSON.stringify([['Kim Park'], ['Kim Park']])) throw new Error(JSON.stringify(got));
  await page.goto(`${B}/drive/sharedbyme`);
  const says = page.locator('tr', { hasText: 'alarm-codes.txt' }).locator('.not-opened-by');
  await says.waitFor({ timeout: 15000 });
  if ((await says.textContent()).trim() !== '· Kim Park hasn’t opened it yet') throw new Error(await says.textContent());
  // Asked to, it reminds her with a note: she is told, and her Shared with me marks the file “Asked”.
  const sent = (await rpc('tools/call', { name: 'remind_unopened', arguments: { file: got.id, note: 'the codes changed' } })).result.structuredContent;
  if (JSON.stringify(sent) !== JSON.stringify({ reminded: ['Kim Park'] })) throw new Error(JSON.stringify(sent));
  const waitingFor = (await rpc('tools/call', { name: 'who_has_seen', arguments: { file: got.id } })).result.structuredContent;
  if (waitingFor.opened_by.length || waitingFor.not_opened_by.length !== 1 || waitingFor.not_opened_by[0].name !== 'Kim Park' || waitingFor.not_opened_by[0].reminded_today !== true) throw new Error(JSON.stringify(waitingFor));
  // … with when (just now), and not as an automatic reminder: it was asked for.
  if (!(Math.abs(Date.parse(waitingFor.not_opened_by[0].reminded_at) - Date.now()) < 120000) || waitingFor.not_opened_by[0].reminded_automatically) throw new Error(JSON.stringify(waitingFor.not_opened_by[0]));
  const kim = await mk('kim-asked');
  await signIn(kim, 'kim@acme.com');
  await kim.goto(`${B}/drive/shared`);
  const pill = kim.locator('tr', { hasText: 'alarm-codes.txt' }).locator('.asked-pill');
  await pill.waitFor({ timeout: 15000 });
  if (await pill.getAttribute('title') !== 'Olivia Owner asks you to look at this: “the codes changed”') throw new Error(await pill.getAttribute('title'));
  // who_has_access says who can open it, as Details says under Access.
  const access = (await rpc('tools/call', { name: 'who_has_access', arguments: { file: got.id } })).result.structuredContent;
  if (access.file !== 'alarm-codes.txt' || access.people?.length !== 1 || access.people[0].name !== 'Kim Park' || access.people[0].email !== 'kim@acme.com' || !['viewer', 'commenter', 'editor'].includes(access.people[0].role) || access.only_the_owner) throw new Error(JSON.stringify(access));
  // …and a link made for people without an account shows there as one more way in (not the link itself).
  const link = await api(page, 'POST', '/links', { file_id: f.id });
  if (link.status !== 200) throw new Error(`link: ${link.status} ${JSON.stringify(link.body)}`);
  const withLink = (await rpc('tools/call', { name: 'who_has_access', arguments: { file: got.id } })).result.structuredContent;
  if (withLink.links?.length !== 1 || withLink.links[0].for !== 'viewing' || withLink.links[0].opened !== 0 || JSON.stringify(withLink).includes(link.body.token)) throw new Error(JSON.stringify(withLink));
  await api(page, 'DELETE', `/links/${link.body.id}`);
  // stop_sharing: asked to, the assistant takes everyone's access to another file away, its link too; Shared by me no longer lists it.
  const tmp = await page.evaluate(async () => (await fetch('/api/files/upload?name=old-rota.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'mon\n' })).json());
  await api(page, 'PUT', `/files/${tmp.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const tmpLink = await api(page, 'POST', '/links', { file_id: tmp.id });
  await page.goto(`${B}/drive/sharedbyme`);
  await page.locator('tr', { hasText: 'old-rota.txt' }).getByText('· with Kim Park, Anyone with the link').waitFor({ timeout: 15000 });
  const stoppedAll = (await rpc('tools/call', { name: 'stop_sharing', arguments: { file: `file:${tmp.id}`, and_links: true } })).result.structuredContent;
  if (stoppedAll.stopped_for_everyone !== true || stoppedAll.people !== 1 || stoppedAll.links_stopped !== 1) throw new Error(JSON.stringify(stoppedAll));
  await page.locator('tr', { hasText: 'old-rota.txt' }).waitFor({ state: 'detached', timeout: 15000 }); // (the list follows by itself)
  if (await page.evaluate(async (t) => (await fetch(`/api/public/links/${t}`)).status, tmpLink.body.token) === 200) throw new Error('the link still works');
  // …and puts it all back with the code it was given: the row and the same link return.
  const putBack = (await rpc('tools/call', { name: 'stop_sharing', arguments: { undo: stoppedAll.undo } })).result.structuredContent;
  if (putBack.put_back !== true || putBack.files !== 1) throw new Error(JSON.stringify(putBack));
  await page.locator('tr', { hasText: 'old-rota.txt' }).getByText('· with Kim Park, Anyone with the link').waitFor({ timeout: 15000 });
  if (await page.evaluate(async (t) => (await fetch(`/api/public/links/${t}`)).status, tmpLink.body.token) !== 200) throw new Error('the link did not come back');
  await api(page, 'PATCH', `/files/${tmp.id}`, { trashed: true });
  // Once she opens it, who_has_seen says so, as Details does.
  await kim.goto(`${B}/drive?preview=${f.id}`);
  await kim.getByRole('dialog', { name: 'alarm-codes.txt' }).waitFor({ timeout: 15000 });
  const now = (await rpc('tools/call', { name: 'who_has_seen', arguments: { file: got.id } })).result.structuredContent;
  if (now.not_opened_by.length || now.opened_by.length !== 1 || now.opened_by[0].name !== 'Kim Park' || now.opened_by[0].times !== 1) throw new Error(JSON.stringify(now));
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for alarm-codes.txt' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await page.getByRole('region', { name: 'Who has seen it' }).getByText('Kim Park').waitFor({ timeout: 15000 });
});
await step('an assistant turns on “Tell me when someone opens it”; Details shows it ticked', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const got = (await rpc('tools/call', { name: 'list_files', arguments: { shared_by_me: true } })).result.structuredContent.files.find((x) => x.name === 'alarm-codes.txt');
  const on = (await rpc('tools/call', { name: 'tell_when_opened', arguments: { file: got.id } })).result.structuredContent;
  if (JSON.stringify(on) !== JSON.stringify({ telling_when_opened: true })) throw new Error(JSON.stringify(on));
  if ((await rpc('tools/call', { name: 'who_has_seen', arguments: { file: got.id } })).result.structuredContent.telling_when_opened !== true) throw new Error('who_has_seen does not say so');
  if ((await rpc('tools/call', { name: 'list_files', arguments: { shared_by_me: true } })).result.structuredContent.files.find((x) => x.name === 'alarm-codes.txt').telling_when_opened !== true) throw new Error('list_files does not say so');
  // Shared by me says the same on the row.
  await page.goto(`${B}/drive/sharedbyme`);
  await page.locator('tr', { hasText: 'alarm-codes.txt' }).locator('.telling-note').waitFor({ timeout: 15000 });
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for alarm-codes.txt' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const box = page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Tell me when someone opens it');
  await box.waitFor({ timeout: 15000 });
  await until(async () => box.isChecked());
  // The automatic reminder the same way: on through the assistant, ticked in Details.
  const auto = (await rpc('tools/call', { name: 'remind_automatically', arguments: { file: got.id, after_days: 5 } })).result.structuredContent;
  if (JSON.stringify(auto) !== JSON.stringify({ reminding_automatically: true, after_days: 5 })) throw new Error(JSON.stringify(auto));
  // Several at once (files): off and on again in one call each; the file keeps its five days.
  const manyOff = (await rpc('tools/call', { name: 'remind_automatically', arguments: { files: [got.id], on: false } })).result.structuredContent;
  if (JSON.stringify(manyOff) !== JSON.stringify({ reminding_automatically: false, files_changed: 1 })) throw new Error(JSON.stringify(manyOff));
  const manyOn = (await rpc('tools/call', { name: 'remind_automatically', arguments: { files: [got.id] } })).result.structuredContent;
  if (JSON.stringify(manyOn) !== JSON.stringify({ reminding_automatically: true, files_changed: 1 })) throw new Error(JSON.stringify(manyOn));
  const kept = (await rpc('tools/call', { name: 'who_has_seen', arguments: { file: got.id } })).result.structuredContent;
  if (kept.after_days !== 5) throw new Error(`days after switching several: ${kept.after_days}`);
  // The assistant's list of what the person shared says when the next reminder goes out, as the row in Shared by me does.
  // (Kim opened it earlier; her openings and any reminder are set aside for this check and put back after.)
  const { DatabaseSync: Dbn } = await import('node:sqlite');
  const dbn = new Dbn(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
  const fidn = got.id.replace(/^file:/, '');
  dbn.exec('CREATE TEMP TABLE keep_views AS SELECT * FROM file_views WHERE 0');
  dbn.prepare('INSERT INTO keep_views SELECT * FROM file_views WHERE file_id = ?').run(fidn);
  const wasRem = dbn.prepare('SELECT user_id, reminded_at FROM shares WHERE file_id = ?').all(fidn);
  dbn.prepare('DELETE FROM file_views WHERE file_id = ?').run(fidn);
  dbn.prepare('UPDATE shares SET reminded_at = NULL WHERE file_id = ?').run(fidn);
  const putBack = () => { dbn.exec('INSERT INTO file_views SELECT * FROM keep_views'); for (const x of wasRem) dbn.prepare('UPDATE shares SET reminded_at = ? WHERE file_id = ? AND user_id = ?').run(x.reminded_at, fidn, x.user_id); dbn.close(); };
  try {
    const mineRow = (await rpc('tools/call', { name: 'list_files', arguments: { shared_by_me: true } })).result.structuredContent.files.find((f) => f.id === got.id);
    if (!mineRow.next_reminder_at) throw new Error(JSON.stringify(mineRow));
    if (Math.abs(Date.parse(mineRow.next_reminder_at) - (Date.now() + 5 * 864e5)) > 10 * 60000) throw new Error(mineRow.next_reminder_at);
    const day = new Date(mineRow.next_reminder_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    await page.goto(`${B}/drive/sharedbyme`);
    const nx = page.locator('.files tbody tr', { hasText: 'alarm-codes.txt' }).locator('.auto-next');
    await nx.waitFor({ timeout: 15000 });
    if ((await nx.textContent()) !== ` · next reminder ${day}`) throw new Error(`${await nx.textContent()} (assistant: ${mineRow.next_reminder_at})`);
    // On this narrow screen the words wrap rather than being cut off.
    if (await nx.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > el.closest('td').getBoundingClientRect().right + 1)) throw new Error('the next reminder is cut off');
    // …and the name column takes the room the hidden columns leave (it used to stop at half the table).
    const share = await nx.evaluate((el) => el.closest('td').getBoundingClientRect().width / el.closest('table').getBoundingClientRect().width);
    if (share < 0.6) throw new Error(`the name column is ${Math.round(share * 100)}% of the table`);
    await page.screenshot({ path: `${SP}/shots/mcp-next-reminder.png` });
    await page.goto(`${B}/drive`);
    await page.locator('.files tbody tr').first().waitFor({ timeout: 15000 });
    await page.screenshot({ path: `${SP}/shots/mcp-drive-phone.png` });
  } finally { putBack(); }
  await page.goto(`${B}/drive`);
  await page.getByRole('button', { name: 'Actions for alarm-codes.txt' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const abox = page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Remind people who haven’t opened it automatically');
  await abox.waitFor({ timeout: 15000 });
  await until(async () => abox.isChecked());
  if (await page.getByRole('region', { name: 'Who has seen it' }).getByLabel('Days before the automatic reminder').inputValue() !== '5') throw new Error('Details does not show the five days the assistant set');
  const off = (await rpc('tools/call', { name: 'tell_when_opened', arguments: { file: got.id, on: false } })).result.structuredContent;
  if (off.telling_when_opened !== false) throw new Error(JSON.stringify(off));
  // For everything the person shares from now on: the assistant switches their setting, and Settings shows it.
  // (alarm-codes.txt was shared before the setting; its reminder is switched off here so that it counts as “already shared”)
  await api(page, 'PUT', `/files/${got.id.replace(/^file:/, '')}/auto-remind`, { on: false });
  {
    const { DatabaseSync } = await import('node:sqlite');
    const dbm = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 }); // (waits while the server is writing, rather than failing with "database is locked")
    dbm.prepare('UPDATE files SET auto_remind_off = NULL WHERE id = ?').run(got.id.replace(/^file:/, ''));
    dbm.close();
  }
  const { already_shared_files_not_reminding: waitingFiles, people_reminded_within_the_hour_if_included: dueNow, ...all } = (await rpc('tools/call', { name: 'remind_automatically', arguments: { everything_i_share: true, after_days: 5, note: 'A quick look, please' } })).result.structuredContent;
  if (JSON.stringify(all) !== JSON.stringify({ reminding_about_everything_shared: true, after_days: 5, note: 'A quick look, please' })) throw new Error(JSON.stringify(all));
  // It says what was shared before and is left alone, and that nobody would hear right away; Settings offers the same.
  if (!(waitingFiles >= 1) || dueNow !== 0) throw new Error(JSON.stringify({ waitingFiles, dueNow }));
  await page.goto(`${B}/settings`);
  await page.getByRole('button', { name: waitingFiles === 1 ? 'Also switch it on for the file I already share' : `Also switch it on for the ${waitingFiles} files I already share` }).waitFor({ timeout: 15000 });
  // Told to include them, the assistant switches them on; Settings no longer offers it.
  const incl = (await rpc('tools/call', { name: 'remind_automatically', arguments: { everything_i_share: true, including_already_shared: true } })).result.structuredContent;
  if (incl.already_shared_files_switched_on !== waitingFiles || incl.already_shared_files_not_reminding !== undefined) throw new Error(JSON.stringify(incl));
  // The person changes their mind: taken back, Settings offers them again; then switched on once more.
  const back = (await rpc('tools/call', { name: 'remind_automatically', arguments: { everything_i_share: true, take_back: incl.switched_on_files } })).result.structuredContent;
  if (back.files_taken_back !== waitingFiles) throw new Error(JSON.stringify(back));
  await page.reload();
  await page.getByRole('button', { name: waitingFiles === 1 ? 'Also switch it on for the file I already share' : `Also switch it on for the ${waitingFiles} files I already share` }).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/mcp-took-back.png` });
  const again = (await rpc('tools/call', { name: 'remind_automatically', arguments: { everything_i_share: true, including_already_shared: true } })).result.structuredContent;
  if (again.already_shared_files_switched_on !== waitingFiles) throw new Error(JSON.stringify(again));
  await page.reload();
  await until(async () => page.getByLabel('Remind people automatically about files I share, after').isChecked().catch(() => false), 15000);
  await page.waitForTimeout(800); // (the count has arrived)
  if (await page.getByRole('button', { name: /Also switch it on for/ }).count()) throw new Error('Settings still offers it after the assistant did it');
  if (await page.getByLabel('Days before files I share remind people').inputValue() !== '5') throw new Error('Settings does not show the five days');
  if (await page.getByLabel('Note for reminders about files I share (optional)').inputValue() !== 'A quick look, please') throw new Error('Settings does not show the assistant’s note');
  // Changed in Settings by the person: the assistant reads the new number without touching it.
  await page.getByLabel('Days before files I share remind people').selectOption('14');
  await page.getByText('Files you share from now on remind people who haven’t opened them after 14 days', { exact: true }).waitFor({ timeout: 15000 });
  const read = (await rpc('tools/call', { name: 'list_files', arguments: { shared_by_me: true } })).result.structuredContent;
  if (JSON.stringify(read.reminding_about_everything_shared) !== JSON.stringify({ after_days: 14, note: 'A quick look, please' })) throw new Error(JSON.stringify(read.reminding_about_everything_shared));
  const none = (await rpc('tools/call', { name: 'remind_automatically', arguments: { everything_i_share: true, on: false } })).result.structuredContent;
  if (none.reminding_about_everything_shared !== false) throw new Error(JSON.stringify(none));
  await page.goto(`${B}/drive`);
  await page.keyboard.press('Escape');
});
await step('an assistant lists what colleagues asked you to look at, as Home’s “Asked of you” shows', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const me = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Olivia Owner').id;
  const kim = await mk('kim-asks');
  await signIn(kim, 'kim@acme.com');
  const f = await kim.evaluate(async () => (await fetch('/api/files/upload?name=stocktake.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: '12\n' })).json());
  await api(kim, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: me, role: 'viewer' }] });
  await api(kim, 'POST', `/files/${f.id}/remind-unopened`, { note: 'count again, please' });
  await kim.context().close();
  const got = (await rpc('tools/call', { name: 'asked_of_me', arguments: {} })).result.structuredContent.files;
  if (got.length !== 1 || got[0].name !== 'stocktake.txt' || got[0].asked_by !== 'Kim Park' || got[0].note !== 'count again, please' || got[0].id !== `file:${f.id}`) throw new Error(JSON.stringify(got));
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: 'Asked of you' }).getByText('· Kim Park asks you to look at it: “count again, please”').waitFor({ timeout: 15000 });
  // A second file she asked about: “Not now” through the assistant takes it off the list and off Home.
  const kim2 = await mk('kim-asks-2');
  await signIn(kim2, 'kim@acme.com');
  const g = await kim2.evaluate(async () => (await fetch('/api/files/upload?name=float.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: '50\n' })).json());
  await api(kim2, 'PUT', `/files/${g.id}/shares`, { shares: [{ user_id: me, role: 'viewer' }] });
  await api(kim2, 'POST', `/files/${g.id}/remind-unopened`, {});
  await kim2.context().close();
  const off = (await rpc('tools/call', { name: 'dismiss_ask', arguments: { file: `file:${g.id}` } })).result.structuredContent;
  if (off.dismissed !== true) throw new Error(JSON.stringify(off));
  await page.reload();
  const card = page.getByRole('region', { name: 'Asked of you' });
  await card.getByText('stocktake.txt').waitFor({ timeout: 15000 });
  if (await card.getByText('float.txt').count()) throw new Error('still on Home after the assistant dismissed it');
  // The assistant reading it isn't you opening it: still asked. Opening it yourself clears it for both.
  await rpc('tools/call', { name: 'fetch', arguments: { id: `file:${f.id}` } });
  if ((await rpc('tools/call', { name: 'asked_of_me', arguments: {} })).result.structuredContent.files.length !== 1) throw new Error('the assistant reading it counted as opening it');
  await page.goto(`${B}/drive?preview=${f.id}`);
  await page.getByRole('dialog', { name: 'stocktake.txt' }).waitFor({ timeout: 15000 });
  await until(async () => (await rpc('tools/call', { name: 'asked_of_me', arguments: {} })).result.structuredContent.files.length === 0);
  await page.keyboard.press('Escape');
});
await step('asked to chase everything, an assistant reminds about every file still waiting, and each person is told once', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  for (const n of ['rota-a.txt', 'rota-b.txt']) {
    const f = await page.evaluate(async (name) => (await fetch(`/api/files/upload?name=${name}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x\n' })).json(), n);
    await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  }
  const due = (await api(page, 'GET', '/files/waiting-open')).body.filter((f) => !f.reminded_today).length;
  if (due < 2) throw new Error(`due ${due}`);
  const sent = (await rpc('tools/call', { name: 'remind_unopened', arguments: { all: true, note: 'rotas are out' } })).result.structuredContent;
  if (sent?.files !== due || !(sent.people >= 1)) throw new Error(JSON.stringify(sent));
  const kim = await mk('kim-all');
  await signIn(kim, 'kim@acme.com');
  const told = (await api(kim, 'GET', '/notifications')).body.items.filter((n) => /^Olivia Owner asks you to look at \d+ files$/.test(n.title) && n.body === '“rotas are out”');
  if (told.length !== 1) throw new Error(JSON.stringify(told));
  // Home's card now says each was reminded today, and a second go sends nothing.
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: 'Waiting to be opened' }).locator('li', { hasText: 'rota-a.txt' }).getByText('reminded today').waitFor({ timeout: 15000 });
  const again = (await rpc('tools/call', { name: 'remind_unopened', arguments: { all: true } })).result.structuredContent;
  if (JSON.stringify(again) !== JSON.stringify({ files: 0, people: 0 })) throw new Error(JSON.stringify(again));
  await kim.context().close();
});
await step('an assistant lists the approval waiting for you and, asked to, approves it: Drive → Approvals follows', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const me = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Olivia Owner').id;
  const kim = await mk('kim-approval');
  await signIn(kim, 'kim@acme.com');
  const f = await kim.evaluate(async () => (await fetch('/api/files/upload?name=price-rise.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: '4%\n' })).json());
  await api(kim, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: me, role: 'viewer' }] });
  const asked = await api(kim, 'POST', '/approvals', { file_id: f.id, reviewers: [me], message: 'fine to announce?', due: null });
  if (![200, 201].includes(asked.status)) throw new Error(`approval: ${asked.status} ${JSON.stringify(asked.body)}`);
  await page.goto(`${B}/drive/approvals`);
  await page.locator('.approval-row', { hasText: 'price-rise.txt' }).waitFor({ timeout: 15000 });
  const list = (await rpc('tools/call', { name: 'list_approvals', arguments: {} })).result.structuredContent;
  const w = list.waiting_for_me.find((x) => x.name === 'price-rise.txt');
  if (!w || w.asked_by !== 'Kim Park' || w.message !== 'fine to announce?') throw new Error(JSON.stringify(list));
  const done = (await rpc('tools/call', { name: 'decide_approval', arguments: { approval: w.approval, decision: 'approved', comment: 'go ahead' } })).result.structuredContent;
  if (done.decision !== 'approved' || done.request_now !== 'approved' || done.asked_by !== 'Kim Park') throw new Error(JSON.stringify(done));
  // Olivia's page no longer has it waiting; Kim's says Approved, with the comment.
  await page.reload();
  await page.getByText('Nothing to approve.').waitFor({ timeout: 15000 });
  await kim.goto(`${B}/drive/approvals`);
  const row = kim.locator('.approval-row', { hasText: 'price-rise.txt' });
  await row.getByText('Approved').first().waitFor({ timeout: 15000 });
  await row.getByText('go ahead').waitFor({ timeout: 15000 });
  await kim.screenshot({ path: `${SP}/shots/approval-by-assistant.png` });
  // Asked to, the assistant asks Kim to approve a file of Olivia's: it shows on Kim's page as waiting for her; withdrawn, it goes.
  const mineF = await page.evaluate(async () => (await fetch('/api/files/upload?name=new-terms.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 't\n' })).json());
  const kimId2 = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  await api(page, 'PUT', `/files/${mineF.id}/shares`, { shares: [{ user_id: kimId2, role: 'viewer' }] });
  // Kim is out today (approved time off, taken back right after): the assistant's answer says so, as the dialog in Drive does.
  const dayN = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const off = await api(kim, 'POST', '/time-off', { start_date: dayN(0), end_date: dayN(4) });
  if (off.status >= 300 || (await api(page, 'POST', `/time-off/${off.body.id}/decide`, { approve: true })).status >= 300) throw new Error(`time off: ${JSON.stringify(off.body)}`);
  const req = (await rpc('tools/call', { name: 'request_approval', arguments: { file: `file:${mineF.id}`, reviewers: ['kim@acme.com'], message: 'new terms ok?' } })).result.structuredContent;
  if (req.name !== 'new-terms.txt' || JSON.stringify(req.asked) !== '["Kim Park"]') throw new Error(JSON.stringify(req));
  if (req.out_today?.[0]?.name !== 'Kim Park' || !/^\d{4}-\d{2}-\d{2}$/.test(req.out_today[0].back)) throw new Error(`out today: ${JSON.stringify(req)}`);
  // Asked for a second opinion, it adds Bo to the same request: both are reviewers now, and Bo is told.
  const boId = (await api(page, 'POST', '/users', { local: 'bo', domain: 'acme.com', name: 'Bo Lind', password: 'password123' })).body.id;
  // (On a request of its own, withdrawn again, so the one above stays Kim's alone.)
  const kimIdNow = (await api(kim, 'GET', '/auth/me')).body.user.id;
  const opinionF = await page.evaluate(async () => (await fetch('/api/files/upload?name=second-opinion.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x\n' })).json());
  await api(page, 'PUT', `/files/${opinionF.id}/shares`, { shares: [{ user_id: kimIdNow, role: 'viewer' }, { user_id: boId, role: 'viewer' }] });
  const first = (await rpc('tools/call', { name: 'request_approval', arguments: { file: `file:${opinionF.id}`, reviewers: ['kim@acme.com'] } })).result.structuredContent;
  const second = (await rpc('tools/call', { name: 'request_approval', arguments: { approval: first.approval, add: 'bo@acme.com' } })).result.structuredContent;
  if (second.added !== 'Bo Lind' || [...second.reviewers].sort().join() !== 'Bo Lind,Kim Park' || 'out_today' in second) throw new Error(`add a reviewer: ${JSON.stringify(second)}`);
  const boTold = await mk('bo-second');
  await signIn(boTold, 'bo@acme.com');
  if (!(await api(boTold, 'GET', '/approvals')).body.waiting.some((x) => x.file.name === 'second-opinion.txt')) throw new Error('Bo has nothing waiting');
  // Asked to drop the second opinion again, it takes Bo off: Kim alone is left, and nothing waits for Bo any more.
  const dropped = (await rpc('tools/call', { name: 'request_approval', arguments: { approval: first.approval, remove: 'bo@acme.com' } })).result.structuredContent;
  if (dropped.taken_off !== 'Bo Lind' || dropped.reviewers.join() !== 'Kim Park' || dropped.request_now !== 'waiting') throw new Error(`take a reviewer off: ${JSON.stringify(dropped)}`);
  if ((await api(boTold, 'GET', '/approvals')).body.waiting.some((x) => x.file.name === 'second-opinion.txt')) throw new Error('still waiting for Bo');
  await boTold.context().close();
  await rpc('tools/call', { name: 'request_approval', arguments: { cancel: true, approval: first.approval } });
  // Asked so that one approval is enough: the answer and the list say so, and Home reads "or" where it would read "and".
  const either = (await rpc('tools/call', { name: 'request_approval', arguments: { file: `file:${opinionF.id}`, reviewers: ['kim@acme.com', 'bo@acme.com'], any_one: true, due: dayN(-50) } })).result.structuredContent; // long overdue, so it leads Home's six
  if (either.any_one !== true) throw new Error(`one approval is enough: ${JSON.stringify(either)}`);
  if ((await rpc('tools/call', { name: 'list_approvals', arguments: { status: 'waiting' } })).result.structuredContent.i_asked.find((x) => x.approval === either.approval)?.any_one !== true) throw new Error('the list does not say one approval is enough');
  const wasAt = page.url(); // what follows expects this page where it was
  await page.goto(`${B}/home`);
  await page.getByRole('region', { name: 'Waiting on others' }).locator('li', { hasText: 'second-opinion.txt' }).getByText(/^Bo Lind or Kim Park to approve/).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/mcp-home-either.png` });
  await page.goto(wasAt);
  // Switched back to everyone, Home stops saying "or"; switched on again, it says it again.
  const everyone = (await rpc('tools/call', { name: 'request_approval', arguments: { approval: either.approval, any_one: false } })).result.structuredContent;
  if (everyone.any_one !== false || everyone.request_now !== 'waiting') throw new Error(`switch off: ${JSON.stringify(everyone)}`);
  await page.goto(`${B}/home`);
  const homeLine = page.getByRole('region', { name: 'Waiting on others' }).locator('li', { hasText: 'second-opinion.txt' });
  await homeLine.waitFor({ timeout: 15000 });
  if (await homeLine.getByText(/^Bo Lind or Kim Park to approve/).count()) throw new Error('Home still says either will do');
  const oneAgain = (await rpc('tools/call', { name: 'request_approval', arguments: { approval: either.approval, any_one: true } })).result.structuredContent;
  if (oneAgain.any_one !== true) throw new Error(`switch on: ${JSON.stringify(oneAgain)}`);
  await homeLine.getByText(/^Bo Lind or Kim Park to approve/).waitFor({ timeout: 15000 }); // without reloading
  await page.goto(wasAt);
  await rpc('tools/call', { name: 'request_approval', arguments: { cancel: true, approval: either.approval } });
  // Looking people up says it too, so it can be checked before asking.
  const lookedUp = (await rpc('tools/call', { name: 'find_people', arguments: { query: 'kim' } })).result.structuredContent.people.find((x) => x.email === 'kim@acme.com');
  if (lookedUp?.out_today !== true || lookedUp.back !== req.out_today[0].back) throw new Error(`find_people, out today: ${JSON.stringify(lookedUp)}`);
  // The list of what the person asked for marks her as out, on the request still waiting for her.
  const awayRow = (await rpc('tools/call', { name: 'list_approvals', arguments: { status: 'waiting' } })).result.structuredContent.i_asked.find((x) => x.approval === req.approval);
  if (awayRow?.reviewers?.[0]?.out_today !== true || awayRow.reviewers[0].back !== req.out_today[0].back) throw new Error(`list, out today: ${JSON.stringify(awayRow)}`);
  // Sending for signature says it as well (withdrawn again at once).
  const awayDoc = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Away signing' })).body;
  const awaySig = (await rpc('tools/call', { name: 'send_for_signature', arguments: { file: `file:${awayDoc.id}`, signers: ['kim@acme.com'] } })).result.structuredContent;
  if (awaySig.out_today?.[0]?.name !== 'Kim Park' || awaySig.out_today[0].back !== req.out_today[0].back) throw new Error(`signature, out today: ${JSON.stringify(awaySig)}`);
  const awaySent = (await rpc('tools/call', { name: 'list_signatures', arguments: { status: 'waiting' } })).result.structuredContent.i_sent.find((x) => x.name === 'Away signing');
  if (awaySent?.signers?.[0]?.out_today !== true || awaySent.signers[0].back !== req.out_today[0].back) throw new Error(`signatures list, out today: ${JSON.stringify(awaySent)}`);
  await rpc('tools/call', { name: 'send_for_signature', arguments: { file: `file:${awayDoc.id}`, cancel: true } });
  if ((await api(kim, 'DELETE', `/time-off/${off.body.id}`)).status >= 300) throw new Error('taking the time off back');
  await kim.reload();
  const waitingRow = kim.locator('.approval-row', { hasText: 'new-terms.txt' });
  await waitingRow.getByText('new terms ok?').waitFor({ timeout: 15000 });
  await waitingRow.getByRole('button', { name: '✓ Approve' }).waitFor();
  // Asked whether it is approved yet, the assistant reads it off the file.
  const read = (await rpc('tools/call', { name: 'fetch', arguments: { id: `file:${mineF.id}` } })).result.structuredContent;
  if (read.metadata.approval !== 'waiting') throw new Error(JSON.stringify(read.metadata));
  // Asked what is still waiting of what you asked for, it lists only those, with the counts Drive → Approvals shows.
  const still = (await rpc('tools/call', { name: 'list_approvals', arguments: { status: 'waiting' } })).result.structuredContent;
  if (!still.i_asked.some((x) => x.name === 'new-terms.txt') || still.i_asked.some((x) => x.status !== 'waiting') || still.i_asked.length !== still.i_asked_counts.waiting) throw new Error(JSON.stringify(still));
  await page.reload();
  await page.getByRole('group', { name: 'Show requests you asked for' }).getByRole('button', { name: `Waiting ${still.i_asked_counts.waiting}` }).waitFor({ timeout: 15000 });
  // Asked to chase it, the assistant reminds her: a second notification about the file reaches her bell.
  const nudged = (await rpc('tools/call', { name: 'request_approval', arguments: { remind: true, approval: req.approval } })).result.structuredContent;
  if (JSON.stringify(nudged.reminded) !== '["Kim Park"]') throw new Error(JSON.stringify(nudged));
  await kim.reload();
  await kim.getByRole("button", { name: /Notifications/ }).first().click();
  await kim.getByText('Olivia Owner is waiting for your approval of “new-terms.txt”').first().waitFor({ timeout: 15000 });
  await kim.screenshot({ path: `${SP}/shots/approval-reminded-by-assistant.png` });
  await kim.keyboard.press('Escape');
  // Asked to have Bo review it instead of Kim: it leaves her page without a reload, and is put back.
  await api(page, 'PUT', `/files/${mineF.id}/shares`, { shares: [kimId2, boId].map((user_id) => ({ user_id, role: 'viewer' })) });
  const swap = async (from, to) => (await rpc('tools/call', { name: 'request_approval', arguments: { approval: req.approval, replace: { from, to } } })).result.structuredContent;
  await kim.goto(`${B}/drive/approvals`);
  await waitingRow.waitFor({ timeout: 15000 });
  const swapped = await swap('kim@acme.com', 'bo@acme.com');
  if (swapped.replaced !== 'Kim Park' || swapped.with !== 'Bo Lind' || JSON.stringify(swapped.reviewers) !== '["Bo Lind"]') throw new Error(JSON.stringify(swapped));
  await waitingRow.waitFor({ state: 'detached', timeout: 15000 });
  await swap('bo@acme.com', 'kim@acme.com');
  await waitingRow.waitFor({ timeout: 15000 });
  const gone = (await rpc('tools/call', { name: 'request_approval', arguments: { cancel: true, approval: req.approval } })).result.structuredContent;
  if (gone.withdrawn !== true) throw new Error(JSON.stringify(gone));
  await kim.reload();
  await kim.getByText('Nothing to approve.').waitFor({ timeout: 15000 });
  // Asked to pass one on instead of deciding, the assistant hands it to Bo: Kim's page shows him as the reviewer, and he is told why.
  const g = await kim.evaluate(async () => (await fetch('/api/files/upload?name=pass-along.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x\n' })).json());
  await api(kim, 'PUT', `/files/${g.id}/shares`, { shares: [{ user_id: me, role: 'viewer' }, { user_id: boId, role: 'viewer' }] });
  if (![200, 201].includes((await api(kim, 'POST', '/approvals', { file_id: g.id, reviewers: [me] })).status)) throw new Error('ask');
  const toPass = (await rpc('tools/call', { name: 'list_approvals', arguments: {} })).result.structuredContent.waiting_for_me.find((x) => x.name === 'pass-along.txt');
  // Bo is out today (approved time off, taken back right after): the answer says so.
  const boOut = await mk('bo-out');
  await signIn(boOut, 'bo@acme.com');
  const boOff = await api(boOut, 'POST', '/time-off', { start_date: dayN(0), end_date: dayN(4) });
  if (boOff.status >= 300 || (await api(page, 'POST', `/time-off/${boOff.body.id}/decide`, { approve: true })).status >= 300) throw new Error(`time off: ${JSON.stringify(boOff.body)}`);
  const passed = (await rpc('tools/call', { name: 'decide_approval', arguments: { approval: toPass.approval, pass_to: 'bo@acme.com', note: 'Bo runs pricing now' } })).result.structuredContent;
  if (passed.passed_to !== 'Bo Lind' || passed.asked_by !== 'Kim Park' || passed.name !== 'pass-along.txt') throw new Error(JSON.stringify(passed));
  if (passed.out_today?.[0]?.name !== 'Bo Lind' || !/^\d{4}-\d{2}-\d{2}$/.test(passed.out_today[0].back)) throw new Error(`passed on, out today: ${JSON.stringify(passed)}`);
  if ((await api(boOut, 'DELETE', `/time-off/${boOff.body.id}`)).status >= 300) throw new Error('taking the time off back');
  await boOut.context().close();
  await kim.goto(`${B}/drive/approvals`);
  const passedRow = kim.locator('.approval-row', { hasText: 'pass-along.txt' });
  await passedRow.getByText('Bo Lind · passed on by Olivia Owner').waitFor({ timeout: 15000 }); // Bo decides now, and the row says who handed it to him
  const mineNow = (await api(kim, 'GET', '/approvals')).body.requested.find((x) => x.file.name === 'pass-along.txt').reviewers.map((v) => v.name);
  if (mineNow.join() !== 'Bo Lind') throw new Error(`reviewers: ${mineNow.join()}`);
  await kim.screenshot({ path: `${SP}/shots/mcp-approval-passed.png` });
  const bo = await mk('bo-passed');
  await signIn(bo, 'bo@acme.com');
  const told = (await api(bo, 'GET', '/notifications')).body.items.find((n) => n.title === 'Olivia Owner passed you Kim Park’s request to approve “pass-along.txt”');
  if (told?.body !== 'Bo runs pricing now') throw new Error(JSON.stringify(told));
  await bo.context().close();
  await kim.context().close();
});
await step('an assistant lists what waits for your signature, with the link to your signing page, and where what you sent stands', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const kim = await mk('kim-signature');
  await signIn(kim, 'kim@acme.com');
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const doc = (await api(kim, 'POST', '/files/new', { kind: 'doc', name: 'Reseller terms' })).body;
  const sent = await api(kim, 'POST', '/signatures', { file_id: doc.id, signers: ['olivia@acme.com'], message: 'before the launch', due: day(-2) });
  if (sent.status >= 300) throw new Error(JSON.stringify(sent.body));
  const mineDoc = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Agency contract' })).body;
  await api(page, 'POST', '/signatures', { file_id: mineDoc.id, signers: ['kim@acme.com'], due: day(3) });
  const list = (await rpc('tools/call', { name: 'list_signatures', arguments: {} })).result.structuredContent;
  const w = list.waiting_for_me.find((x) => x.name === 'Reseller terms');
  if (!w || w.sent_by !== 'Kim Park' || w.message !== 'before the launch' || w.overdue !== true || w.due !== day(-2)) throw new Error(JSON.stringify(list.waiting_for_me));
  const s = list.i_sent.find((x) => x.name === 'Agency contract');
  if (!s || s.status !== 'waiting' || s.due !== day(3) || s.overdue || s.signers[0].email !== 'kim@acme.com' || s.signers[0].signed) throw new Error(JSON.stringify(list.i_sent));
  // The link it gives is the person's own signing page, which says the same.
  await page.goto(`${B}${new URL(w.sign_url, B).pathname}`);
  await page.getByRole('heading', { name: 'Reseller terms' }).waitFor({ timeout: 15000 });
  await page.getByText(/Overdue: it was needed by /).waitFor();
  await page.getByRole('button', { name: 'Sign', exact: true }).waitFor();
  // Drive → Signatures agrees with the counts it reports.
  await page.goto(`${B}/drive/signatures`);
  const seg = page.getByRole('group', { name: 'Show what you sent for signature' });
  await seg.getByRole('button', { name: `Waiting ${list.i_sent_counts.waiting}` }).waitFor({ timeout: 15000 });
  const only = (await rpc('tools/call', { name: 'list_signatures', arguments: { status: 'waiting' } })).result.structuredContent;
  if (only.i_sent.length !== list.i_sent_counts.waiting || only.i_sent.some((x) => x.status !== 'waiting')) throw new Error(JSON.stringify(only.i_sent));
  // Asked to, it sends a document for signature: Kim sees it waiting, with the day; the document says it is out for signature.
  const minutes = (await api(page, 'POST', '/files/new', { kind: 'doc', name: 'Board minutes' })).body;
  const made = (await rpc('tools/call', { name: 'send_for_signature', arguments: { file: `file:${minutes.id}`, signers: ['kim@acme.com'], message: 'as agreed on Tuesday', due: day(1) } })).result.structuredContent;
  if (made.name !== 'Board minutes' || JSON.stringify(made.sent_to) !== '["kim@acme.com"]' || made.due !== day(1)) throw new Error(JSON.stringify(made));
  await kim.goto(`${B}/drive/signatures`);
  const hers = kim.getByRole('region', { name: 'Waiting for your signature' }).locator('li', { hasText: 'Board minutes' });
  await hers.getByText(/needed by tomorrow · “as agreed on Tuesday”/).waitFor({ timeout: 15000 });
  await page.goto(`${B}/docs/${minutes.id}`);
  await page.getByRole('region', { name: 'Signatures' }).getByText(/Out for signature/).waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/signature-by-assistant.png` });
  // Asked what is still out for signature, it finds the same files Drive's search does with its Signature filter.
  const out = (await rpc('tools/call', { name: 'find_files', arguments: { signature: 'waiting' } })).result.structuredContent.files;
  if (!out.some((f) => f.name === 'Board minutes') || out.some((f) => f.signature !== 'waiting')) throw new Error(JSON.stringify(out));
  await page.goto(`${B}/drive/search?q=&signature=pending`);
  await page.locator('.files tbody tr', { hasText: 'Board minutes' }).locator('.file-signature', { hasText: /^Out for signature$/ }).waitFor({ timeout: 15000 });
  const shown = await page.locator('.files tbody tr .name-main').allTextContents();
  if (JSON.stringify([...shown].sort()) !== JSON.stringify(out.map((f) => f.name).sort())) throw new Error(`${shown} vs ${out.map((f) => f.name)}`);
  await page.goto(`${B}/docs/${minutes.id}`);
  // Asked to move the day and then to withdraw it: Kim's list follows without a reload.
  const moved = (await rpc('tools/call', { name: 'send_for_signature', arguments: { file: `file:${minutes.id}`, due: day(8) } })).result.structuredContent;
  if (moved.was !== day(1) || JSON.stringify(moved.told) !== '["Kim Park"]') throw new Error(JSON.stringify(moved));
  await hers.getByText(/needed by tomorrow/).waitFor({ state: 'detached', timeout: 15000 });
  // Asked to have someone else sign instead of Kim: it leaves her list at once, and comes back when she is put back.
  const swap = async (from, to) => (await rpc('tools/call', { name: 'send_for_signature', arguments: { file: `file:${minutes.id}`, replace: { from, to } } })).result.structuredContent;
  const swapped = await swap('kim@acme.com', 'olivia@acme.com');
  if (swapped.replaced !== 'kim@acme.com' || JSON.stringify(swapped.still_to_sign) !== '["Olivia Owner"]') throw new Error(JSON.stringify(swapped));
  await hers.waitFor({ state: 'detached', timeout: 15000 });
  await page.getByRole('region', { name: 'Signatures' }).getByRole('link', { name: 'Sign now' }).waitFor({ timeout: 15000 }); // it is Olivia's to sign now, on her open document
  await swap('olivia@acme.com', 'kim@acme.com');
  await hers.waitFor({ timeout: 15000 });
  const gone = (await rpc('tools/call', { name: 'send_for_signature', arguments: { file: `file:${minutes.id}`, cancel: true } })).result.structuredContent;
  if (!gone.withdrawn) throw new Error(JSON.stringify(gone));
  await hers.waitFor({ state: 'detached', timeout: 15000 });
  await page.reload();
  await page.getByRole('region', { name: 'Signatures' }).getByText(/Out for signature/).waitFor({ state: 'detached', timeout: 15000 });
});
await step('asked to chase everything, an assistant reminds everyone still to sign and still to approve in one go: it reaches Kim’s bell', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
  const kim = await mk('kim-chased');
  await signIn(kim, 'kim@acme.com');
  const kimId = (await api(page, 'GET', '/users/directory')).body.find((u) => u.name === 'Kim Park').id;
  // Two documents out for Kim's signature and one file waiting for her approval.
  for (const name of ['Lease renewal', 'Supplier pledge']) {
    const d = (await api(page, 'POST', '/files/new', { kind: 'doc', name })).body;
    const s = await api(page, 'POST', '/signatures', { file_id: d.id, signers: ['kim@acme.com'] });
    if (s.status >= 300) throw new Error(JSON.stringify(s.body));
  }
  const f = await page.evaluate(async () => (await fetch('/api/files/upload?name=chase-me.txt', { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: 'x\n' })).json());
  await api(page, 'PUT', `/files/${f.id}/shares`, { shares: [{ user_id: kimId, role: 'viewer' }] });
  const asked = (await call('request_approval', { file: `file:${f.id}`, reviewers: ['kim@acme.com'] })).structuredContent;
  if (!asked.approval) throw new Error(JSON.stringify(asked));
  // One call each, with nothing named: every request counted, Kim counted once.
  const sig = (await call('send_for_signature', { remind: true })).structuredContent;
  if (!(sig.requests >= 2) || !(sig.people_reminded >= 1) || sig.people_reminded >= sig.requests + 1) throw new Error(JSON.stringify(sig));
  if (!sig.people?.includes('Kim Park') || sig.people.length !== sig.people_reminded) throw new Error(`who was reminded: ${JSON.stringify(sig)}`); // by name, each once
  const app = (await call('request_approval', { remind: true })).structuredContent;
  if (!(app.requests >= 1) || !app.reminded.includes('Kim Park')) throw new Error(JSON.stringify(app));
  // Asked again straight away it reminds nobody twice, and says how many were left alone.
  const sig2 = (await call('send_for_signature', { remind: true })).structuredContent;
  if (sig2.requests !== 0 || sig2.people_reminded !== 0 || 'people' in sig2 || !(sig2.recently >= 2)) throw new Error(JSON.stringify(sig2));
  const app2 = (await call('request_approval', { remind: true })).structuredContent;
  if (app2.requests !== 0 || app2.reminded.length || !(app2.already_today >= 1)) throw new Error(JSON.stringify(app2));
  // Its list says when they were reminded and when it could remind again; Drive → Signatures shows the same time on the row.
  const row = (await call('list_signatures', { status: 'waiting' })).structuredContent.i_sent.find((x) => x.name === 'Lease renewal');
  if (!(Math.abs(Date.parse(row.reminded_at) - Date.now()) < 120000) || Date.parse(row.remind_again_after) - Date.parse(row.reminded_at) !== 3600e3) throw new Error(JSON.stringify(row));
  // Sent days ago (set in the database, then put back): the assistant says how long it has waited, as Home does; fresh, it says nothing.
  if ('waiting_days' in row) throw new Error(`fresh, yet ${JSON.stringify(row)}`);
  {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(`${SP}/data/workspace.db`, { timeout: 5000 });
    const was = db.prepare("SELECT id, created_at FROM sign_requests WHERE title = 'Lease renewal' AND status = 'pending'").get();
    db.prepare('UPDATE sign_requests SET created_at = ? WHERE id = ?').run(Date.now() - 6.3 * 864e5, was.id);
    const old = (await call('list_signatures', { status: 'waiting' })).structuredContent.i_sent.find((x) => x.name === 'Lease renewal');
    db.prepare('UPDATE sign_requests SET created_at = ? WHERE id = ?').run(was.created_at, was.id);
    db.close();
    if (old.waiting_days !== 6) throw new Error(JSON.stringify(old));
  }
  await page.goto(`${B}/drive/signatures`);
  const mineRow = page.getByRole('region', { name: 'Sent for signature' }).locator('li', { hasText: 'Lease renewal' });
  const shown = await mineRow.locator('.sign-reminded').innerText({ timeout: 15000 });
  const expect = new Date(row.reminded_at).toLocaleTimeString([], { timeStyle: 'short' });
  if (shown.replace(/\s/g, ' ') !== `reminded ${expect}`.replace(/\s/g, ' ')) throw new Error(`the row says “${shown}”, the assistant ${expect}`);
  if (await mineRow.getByRole('button', { name: 'Remind' }).count()) throw new Error('Remind is offered within the hour');
  await mineRow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/chased-signatures-list.png` });
  // Kim's bell has each of them.
  await kim.goto(`${B}/drive/signatures`);
  await kim.getByRole('button', { name: /Notifications/ }).first().click();
  await kim.getByText('Reminder: Olivia Owner is waiting for you to sign “Lease renewal”').first().waitFor({ timeout: 15000 });
  await kim.getByText('Reminder: Olivia Owner is waiting for you to sign “Supplier pledge”').first().waitFor();
  await kim.getByText('Olivia Owner is waiting for your approval of “chase-me.txt”').first().waitFor();
  await kim.screenshot({ path: `${SP}/shots/chased-by-assistant.png` });
  await kim.keyboard.press('Escape');
  // Olivia's own lists say so: the approval row shows Kim as reminded.
  await page.goto(`${B}/drive/approvals`);
  await page.locator('li', { hasText: 'chase-me.txt' }).getByText(/reminded/i).first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/chased-approvals-list.png` });
});
await step('what came back rejected: the assistant names it with who and why, as Home does; left as it is on Home, the assistant drops it too', async () => {
  const rpc = async (method, params) => (await (await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const list = async () => (await rpc('tools/call', { name: 'list_approvals', arguments: {} })).result.structuredContent;
  const kim = await mk('kim-rejects');
  await signIn(kim, 'kim@acme.com');
  const mine = (await list()).i_asked.find((x) => x.name === 'chase-me.txt' && x.status === 'waiting');
  if ((await list()).came_back.some((x) => x.name === 'chase-me.txt')) throw new Error('listed while it still waits');
  const said = await api(kim, 'POST', `/approvals/${mine.approval.replace('approval:', '')}/decide`, { decision: 'rejected', comment: 'nothing in it yet' });
  if (said.status !== 200) throw new Error(JSON.stringify(said.body));
  const back = (await list()).came_back.find((x) => x.name === 'chase-me.txt');
  if (!back || back.rejected_by !== 'Kim Park' || back.comment !== 'nothing in it yet' || back.approval !== mine.approval) throw new Error(JSON.stringify(back));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${B}/home`);
  const card = page.getByRole('region', { name: 'Came back to you' });
  const line = card.locator('li', { hasText: 'chase-me.txt' });
  await line.getByText('Kim Park rejected it: “nothing in it yet”').waitFor({ timeout: 15000 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/came-back-home-and-assistant.png` });
  await line.getByRole('button', { name: 'Leave chase-me.txt as it is' }).click();
  await line.waitFor({ state: 'detached', timeout: 15000 });
  const after = await list();
  if (after.came_back.some((x) => x.name === 'chase-me.txt')) throw new Error('the assistant still lists it');
  if (!after.i_asked.some((x) => x.name === 'chase-me.txt' && x.status === 'rejected' && x.asked_again === false)) throw new Error('gone from what was asked for');
  await kim.context().close();
});
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
process.exit(failed ? 1 : 0);
