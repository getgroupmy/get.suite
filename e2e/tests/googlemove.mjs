// e2e-env: GOOGLE_TOKEN_URL=http://127.0.0.1:8192/token GOOGLE_ADMIN_URL=http://127.0.0.1:8192 GOOGLE_API_URL=http://127.0.0.1:8192 GOOGLE_PEOPLE_URL=http://127.0.0.1:8192 GOOGLE_CHAT_URL=http://127.0.0.1:8192 GOOGLE_FORMS_URL=http://127.0.0.1:8192 GOOGLE_TASKS_URL=http://127.0.0.1:8192 GOOGLE_KEEP_URL=http://127.0.0.1:8192 GOOGLE_GMAIL_URL=http://127.0.0.1:8192
import { chromium } from 'playwright';
const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, ''); // the repository
const SP = process.argv[2];
let bigAsked = 0;
const SOON = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10), SOON_END = new Date(Date.now() + 8 * 864e5).toISOString().slice(0, 10);
const B = process.env.BASE || 'http://localhost:8080';
const browser = await chromium.launch();
let errors = [];
let failed = 0;
const mk = async (who) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && !/40[0-4]|412|503|Content Security|sandboxed/.test(m.text()) && errors.push(`${who}: ${m.text()}`));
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
// A stand-in for Google: the token endpoint for a service account, and the Admin SDK's list of users.
const http = await import('node:http');
const crypto = await import('node:crypto');
const fs = await import('node:fs');
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const keyPath = `${SP}/acme-mover-key.json`;
fs.writeFileSync(keyPath, JSON.stringify({ type: 'service_account', client_email: 'mover@acme-project.iam.gserviceaccount.com', client_id: '1234567890', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
fs.writeFileSync(`${SP}/not-a-key.json`, '{"hello":"there"}');
let kimContactsAsked = 0; // (how often Kim's contacts were listed)
let videoAsked = 0; // (how often Bo's big file was downloaded)
let bigDrives = false; // (Bo's Drive at Google holds more than the company's storage here)
let delegated = true, slow = 0, chatOff = false, more = false, noOptional = false;
const g = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/token') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (!delegated) return json(401, { error: 'unauthorized_client' });
      const { sub, scope } = JSON.parse(Buffer.from(String(new URLSearchParams(body).get('assertion')).split('.')[1], 'base64url'));
      if (noOptional && /resource\.calendar|gmail\.settings/.test(scope)) return json(401, { error: 'unauthorized_client' });
      if (sub === 'lou@acme.com') return json(400, { error: 'invalid_grant', error_description: 'Invalid email or User ID' }); // not at Google
      json(200, { access_token: `tok:${sub}`, expires_in: 3600 });
    });
    return undefined;
  }
  // Each person's own things, read as them.
  const me = String(req.headers.authorization || '').replace('Bearer tok:', '');
  if (u.pathname === '/calendar/v3/users/me/settings') return json(200, { items: me === 'olivia@acme.com' ? [{ id: 'weekStart', value: '1' }, { id: 'hideWeekends', value: 'true' }, { id: 'defaultEventLength', value: '30' }] : [] });
  if (u.pathname === '/calendar/v3/users/me/calendarList') return setTimeout(() => json(200, { items: [{ id: 'main', summary: me, primary: true }, ...(me === 'olivia@acme.com' ? [{ id: 'team', summary: 'Team rota' }] : [])] }), slow);
  // Olivia's Team rota: Kim may change it, Bo sees it.
  if (u.pathname === '/calendar/v3/calendars/team/events') return json(200, { items: more ? [] : [{ id: 'rota1', summary: 'On call: Bo', start: { date: '2026-12-07' }, end: { date: '2026-12-08' }, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'] },
      // (it repeats for three weeks: the second week was moved a day and is Kim's, the third was deleted)
      { id: 'rota1_20261214', recurringEventId: 'rota1', originalStartTime: { date: '2026-12-14' }, summary: 'On call: Kim', start: { date: '2026-12-15' }, end: { date: '2026-12-16' } },
      { id: 'rota1_20261221', recurringEventId: 'rota1', originalStartTime: { date: '2026-12-21' }, status: 'cancelled' }] });
  if (u.pathname === '/calendar/v3/calendars/primary/acl') return json(200, { items: [] });
  if (u.pathname === '/calendar/v3/calendars/team/acl') return json(200, { items: [{ scope: { type: 'user', value: 'olivia@acme.com' }, role: 'owner' }, { scope: { type: 'user', value: 'kim@acme.com' }, role: 'writer' }, { scope: { type: 'user', value: 'bo@acme.com' }, role: 'reader' }, { scope: { type: 'default' }, role: 'freeBusyReader' }] });
  if (u.pathname === '/calendar/v3/calendars/main/events') return json(200, { items: [more ? { id: `e-${me}`, summary: `Review for ${me}`, ...(me === 'kim@acme.com' && { visibility: 'private' }), updated: '2025-06-01T00:00:00Z', start: { dateTime: '2026-12-10T09:00:00Z' }, end: { dateTime: '2026-12-10T10:00:00Z' },
      // (Olivia's meeting isn't in the Harbour room at Google any more, and its guests changed too: Kim now says no, the agent was taken off, Bo and a new partner were invited)
      ...(me === 'olivia@acme.com' && { reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] }, organizer: { email: me, self: true }, attendees: [{ email: 'kim@acme.com', responseStatus: 'declined' }, { email: 'bo@acme.com' }, { email: 'new@partner.example', responseStatus: 'accepted' }] }) }
    : { id: `e-${me}`, summary: `Review for ${me}`, updated: '2025-01-01T00:00:00Z', hangoutLink: 'https://meet.google.com/abc-defg-hij', attachments: [{ fileId: 'f1', title: 'Plan', fileUrl: 'https://docs.google.com/document/d/f1/edit' }, { fileId: 'gone', title: 'Not brought' }], start: { dateTime: '2026-12-03T09:00:00Z' }, end: { dateTime: '2026-12-03T10:00:00Z' }, ...(me === 'olivia@acme.com' && { colorId: '11', visibility: 'private', transparency: 'transparent', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 45 }] }, organizer: { email: me, self: true }, attendees: [{ email: 'harbour@resource.calendar.google.com', resource: true, responseStatus: 'accepted' }, { email: 'kim@acme.com', responseStatus: 'accepted' }, { email: 'agent@partner.example', responseStatus: 'tentative' }] }) },
    // (Olivia also has focus time, and her calendar shows where she works that day)
    ...(me === 'olivia@acme.com' ? [{ id: 'focus-o', eventType: 'focusTime', summary: 'Deep work', start: { dateTime: '2026-12-16T13:00:00Z' }, end: { dateTime: '2026-12-16T15:00:00Z' } }, { id: 'wl-o', eventType: 'workingLocation', workingLocationProperties: { type: 'homeOffice' }, summary: 'Home', start: { date: '2026-12-16' }, end: { date: '2026-12-17' }, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE'] }, { id: 'wl-o2', eventType: 'workingLocation', workingLocationProperties: { type: 'customLocation', customLocation: { label: 'Client site' } }, summary: 'Client site', start: { date: SOON }, end: { date: SOON_END } }] : [])] });
  if (u.pathname === '/v1/people/me/connections' && me === 'kim@acme.com') kimContactsAsked += 1;
  if (u.pathname === '/v1/people/me/connections') return json(200, { connections: [{ resourceName: 'people/1', names: [{ displayName: `Supplier of ${me}` }], emailAddresses: [{ value: 'supplier@example.com' }], photos: [me === 'olivia@acme.com' ? { url: 'http://127.0.0.1:8192/photo/p1' } : { url: 'http://127.0.0.1:8192/photo/letter', default: true }], ...(more && { phoneNumbers: [{ value: '+1 555 0100', type: 'work' }] }),
    // (Bo keeps his under a label, Clients, and starred)
    ...(me === 'bo@acme.com' && { memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/c1' } }, { contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] }) }] });
  if (u.pathname === '/v1/otherContacts') return json(200, me === 'olivia@acme.com' ? { otherContacts: [{ names: [{ displayName: 'Dana Dealer' }], emailAddresses: [{ value: 'dana@dealer.example' }] }, { emailAddresses: [{ value: 'kim@acme.com' }] }] } : {});
  if (u.pathname === '/v1/contactGroups') return json(200, { contactGroups: me === 'bo@acme.com' ? [{ resourceName: 'contactGroups/c1', name: 'Clients', groupType: 'USER_CONTACT_GROUP' }, { resourceName: 'contactGroups/starred', name: 'starred', groupType: 'SYSTEM_CONTACT_GROUP' }] : [] });
  // One shared drive, listed for the administrator; Kim manages it, Bo edits, and a client outside the company views.
  // Comments: a thread on Olivia's own document (Kim asked, Olivia answered), and one from Bo on the shared drive's file.
  if (u.pathname === '/drive/v3/files/f1/comments') return json(200, { comments: me === 'olivia@acme.com' ? [{ content: 'Can we move the date?', createdTime: '2025-04-01T09:00:00Z', author: { displayName: 'Kim Park' }, quotedFileContent: { value: 'Launch on 3 May' }, replies: [{ content: 'Yes, to the 10th.', createdTime: '2025-04-01T11:00:00Z', author: { displayName: 'Olivia Owner', me: true } }] }] : [] });
  if (u.pathname === '/drive/v3/files/s1/comments') return json(200, { comments: [{ content: 'Add the budget table', createdTime: '2025-04-02T09:00:00Z', author: { displayName: 'Bo Lind' } }] });
  // The domain's groups: one, with all three in it and someone outside.
  if (u.pathname === '/admin/directory/v1/customer/my_customer/resources/calendars') return json(200, { items: [{ resourceId: 'r1', resourceName: 'Harbour room', resourceEmail: 'harbour@resource.calendar.google.com', capacity: 10, buildingId: 'Quay House', floorName: '3', featureInstances: [{ feature: { name: 'Video' } }] }] });
  if (u.pathname === '/admin/directory/v1/groups') return json(200, { groups: [{ id: 'g1', email: 'sales@acme.com', name: 'Sales team', description: 'Everyone who sells' }] });
  if (u.pathname === '/admin/directory/v1/groups/g1/members') return json(200, { members: [{ email: 'olivia@acme.com', type: 'USER' }, { email: 'kim@acme.com', type: 'USER' }, { email: 'bo@acme.com', type: 'USER' }, { email: 'agent@partner.example', type: 'USER' }] });
  // Gmail signatures: Kim has one.
  if (u.pathname === '/gmail/v1/users/me/settings/sendAs') return json(200, { sendAs: [{ sendAsEmail: me, isPrimary: true, signature: me === 'kim@acme.com' ? '<div>Kim Park<br><b>Buyer</b>, Acme Trading</div>' : '' }] });
  // Gmail's vacation responder: Bo's is on.
  // (Bo's mail is forwarded on to the company's records address at Google, his own copy marked read)
  if (u.pathname === '/gmail/v1/users/me/settings/autoForwarding') return json(200, me === 'bo@acme.com' ? { enabled: true, emailAddress: 'records@acme.com', disposition: 'markRead' } : { enabled: false });
  // (Bo lets Olivia read and answer his mail)
  if (u.pathname === '/gmail/v1/users/me/settings/delegates') return json(200, me === 'bo@acme.com' ? { delegates: [{ delegateEmail: 'olivia@acme.com', verificationStatus: 'accepted' }] } : {});
  if (u.pathname === '/gmail/v1/users/me/settings/vacation') return json(200, me === 'bo@acme.com' ? { enableAutoReply: true, responseSubject: 'Away this month', responseBodyPlainText: 'I am away. Kim covers for me.', endTime: '4102444800000' } : { enableAutoReply: false });
  // Gmail filters: Kim has one that skips the Inbox, and one that can't be said here.
  if (u.pathname === '/gmail/v1/users/me/settings/filters') return json(200, me === 'kim@acme.com' ? { filter: [{ id: 'f1', criteria: { from: 'news@shop.example' }, action: { removeLabelIds: ['INBOX', 'UNREAD'] } }, { id: 'f2', criteria: { query: 'has:drive' }, action: { addLabelIds: ['STARRED'] } }, { id: 'f3', criteria: { subject: 'Invoice' }, action: { addLabelIds: ['Label_7'], removeLabelIds: ['INBOX'] } }] } : {});
  if (u.pathname === '/gmail/v1/users/me/labels') return json(403, { error: { message: 'Request had insufficient authentication scopes.' } }); // (label names need Gmail's own scope)
  // Google Keep: Olivia has a checklist.
  // (she shares it with Kim, so Keep lists it for Kim too)
  if (u.pathname === '/v1/notes/k1/attachments/a1') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')); }
  if (u.pathname === '/v1/notes') return json(200, me === 'olivia@acme.com' || me === 'kim@acme.com' ? { notes: [{ name: 'notes/k1', attachments: [{ name: 'notes/k1/attachments/a1', mimeType: ['image/png'] }], permissions: [{ role: 'OWNER', email: 'olivia@acme.com' }, { role: 'WRITER', email: 'kim@acme.com' }], title: 'Launch day kit', createTime: '2025-04-01T08:00:00Z', updateTime: more ? '2025-07-02T08:00:00Z' : '2025-04-02T08:00:00Z', body: { list: { listItems: [{ text: { text: 'Banner' }, checked: true }, { text: { text: 'Badges' }, checked: more }, ...(more ? [{ text: { text: 'Lanyards' } }] : [])] } } }] } : {});
  // Google Tasks: Olivia has one list with an open task and a done one.
  if (u.pathname === '/tasks/v1/users/@me/lists') return json(200, { items: me === 'olivia@acme.com' ? [{ id: 'L1', title: 'Launch checklist' }] : [] });
  if (u.pathname === '/tasks/v1/lists/L1/tasks') return json(200, { items: [{ id: 't1', title: 'Book the venue', notes: 'Ask for the big room', due: '2027-01-15T00:00:00.000Z', status: more ? 'completed' : 'needsAction', position: '1' }, { id: 't2', title: 'Send invitations', status: 'completed', completed: '2025-06-01T09:00:00.000Z', position: '2' }, ...(more ? [{ id: 't3', title: 'Order the banner', status: 'needsAction', position: '3' }] : [])] });
  // Google Forms: Olivia owns one, with a response from Kim.
  if (u.pathname === '/drive/v3/files' && /google-apps\.form/.test(u.searchParams.get('q'))) return json(200, { files: me === 'olivia@acme.com' ? [{ id: 'form1', permissions: [{ type: 'user', role: 'owner', emailAddress: me }, { type: 'user', role: 'writer', emailAddress: 'kim@acme.com' }] }] : [] });
  if (u.pathname === '/v1/forms/form1') return json(200, { info: { title: 'Team lunch', description: 'Pick a day' }, items: [
    { itemId: 'a1', title: 'Which day suits you?', questionItem: { question: { questionId: 'q1', required: true, choiceQuestion: { type: 'RADIO', options: [{ value: 'Tuesday' }, { value: 'Thursday' }] } } } },
    { itemId: 'a2', title: 'Anything we should know?', questionItem: { question: { questionId: 'q2', textQuestion: { paragraph: true } } } }] });
  if (u.pathname === '/v1/forms/form1/responses') return json(200, { responses: [...(more ? [{ responseId: 'r2', createTime: '2025-07-01T10:00:00Z', lastSubmittedTime: '2025-07-01T10:00:00Z', respondentEmail: 'bo@acme.com', answers: { q1: { textAnswers: { answers: [{ value: 'Tuesday' }] } } } }] : []), { responseId: 'r1', createTime: '2025-06-01T10:00:00Z', lastSubmittedTime: '2025-06-01T10:00:00Z', respondentEmail: 'kim@acme.com', answers: { q1: { textAnswers: { answers: [{ value: 'Thursday' }] } }, q2: { textAnswers: { answers: [{ value: 'No nuts for me' }] } } } }] });
  // Google Chat: one space with all three in it, and Olivia's direct messages with Kim.
  if (u.pathname === '/v1/spaces' && chatOff) return json(403, { error: { message: 'Google Chat API has not been used in project 1234 before or it is disabled' } });
  if (u.pathname === '/v1/spaces') return json(200, { spaces: [{ name: 'spaces/S1', displayName: 'Launch team', spaceType: 'SPACE', spaceDetails: { description: 'Everything for the launch' } }, ...(me === 'bo@acme.com' ? [] : [{ name: 'spaces/D1', spaceType: 'DIRECT_MESSAGE' }])] });
  const human = (id, displayName) => ({ member: { name: `users/${id}`, displayName, type: 'HUMAN' } });
  if (u.pathname === '/v1/spaces/S1/members') return json(200, { memberships: [human(1, 'Olivia Owner'), human(2, 'Kim Park'), human(3, 'Bo Lind')] });
  if (u.pathname === '/v1/spaces/D1/members') return json(200, { memberships: [human(1, 'Olivia Owner'), human(2, 'Kim Park')] });
  if (u.pathname.startsWith('/photo/')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')); }
  if (u.pathname === '/v1/media/r1') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')); }
  if (u.pathname === '/v1/spaces/S1/messages/m1/reactions') return json(200, { reactions: [{ user: { name: 'users/1' }, emoji: { unicode: '👍' } }, { user: { name: 'users/3' }, emoji: { unicode: '👍' } }, { user: { name: 'users/777' }, emoji: { unicode: '👍' } }, { user: { name: 'users/3' }, emoji: { customEmoji: { uid: 'x' } } }] });
  if (u.pathname === '/v1/spaces/S1/messages') return json(200, { messages: [
    { name: 'spaces/S1/messages/m1', emojiReactionSummaries: [{ emoji: { unicode: '👍' }, reactionCount: 3 }], sender: { name: 'users/2' }, createTime: '2025-05-01T08:00:00Z', lastUpdateTime: '2025-05-01T08:10:00Z', text: 'Kickoff is on Monday, the plan: https://docs.google.com/document/d/f1/edit', attachment: [{ contentName: 'Launch plan.txt', driveDataRef: { driveFileId: 's1' } }, { contentName: 'whiteboard.png', contentType: 'image/png', attachmentDataRef: { resourceName: 'r1' } }], thread: { name: 'spaces/S1/threads/T1' } },
    { sender: { name: 'users/2' }, createTime: '2025-05-01T08:30:00Z', text: 'Wrong channel, sorry', deleteTime: '2025-05-01T08:31:00Z', deletionMetadata: { deletionType: 'CREATOR' } }, { sender: { name: 'users/2' }, createTime: '2025-05-01T08:40:00Z', text: '', cardsV2: [{ cardId: 'c' }] },
    { sender: { name: 'users/3' }, createTime: '2025-05-01T09:00:00Z', text: 'I will book the room', thread: { name: 'spaces/S1/threads/T1' }, threadReply: true },
    { sender: { name: 'users/777', displayName: 'Chris Client' }, createTime: '2025-05-02T09:00:00Z', text: 'Thanks, see you there @Kim Park', annotations: [{ type: 'USER_MENTION', startIndex: 22, length: 9, userMention: { user: { name: 'users/2' } } }], thread: { name: 'spaces/S1/threads/T2' } },
    ...(more ? [{ sender: { name: 'users/3' }, createTime: '2025-07-02T08:00:00Z', text: 'Room is booked', thread: { name: 'spaces/S1/threads/T1' }, threadReply: true }] : [])] });
  if (u.pathname === '/v1/spaces/D1/messages') return json(200, { messages: [{ sender: { name: 'users/2' }, createTime: '2025-05-03T08:00:00Z', text: 'Lunch on Friday?' }, { sender: { name: 'users/1' }, createTime: '2025-05-03T08:05:00Z', text: 'Yes please' }, ...(more ? [{ sender: { name: 'users/2' }, createTime: '2025-07-01T08:00:00Z', text: 'Same place as last time' }] : [])] });
  if (u.pathname === '/drive/v3/drives') return me === 'olivia@acme.com' ? json(200, { drives: [{ id: 'd1', name: 'Marketing' }] }) : json(403, { error: { message: 'not an admin' } });
  if (u.pathname === '/drive/v3/files/d1/permissions') return json(200, { permissions: [{ type: 'user', role: 'organizer', emailAddress: 'kim@acme.com' }, { type: 'user', role: 'writer', emailAddress: 'bo@acme.com' }, { type: 'user', role: 'reader', emailAddress: 'client@elsewhere.example' }, ...(more ? [{ type: 'user', role: 'writer', emailAddress: 'olivia@acme.com' }] : [])] });
  if (u.pathname === '/drive/v3/files' && u.searchParams.get('driveId')) return json(200, { files: u.searchParams.get('q').startsWith("'d1'") ? [{ id: 's1', name: 'Launch plan.txt', permissions: [{ type: 'anyone', role: 'reader' }, { type: 'user', role: 'reader', emailAddress: 'client@elsewhere.example' }], mimeType: 'text/plain', size: '5', modifiedTime: more ? '2025-07-01T00:00:00Z' : '2025-02-01T00:00:00Z' }, ...(more ? [{ id: 's2', name: 'Launch budget.txt', mimeType: 'text/plain', size: '4' }, { id: 's3', name: 'Lost.txt', mimeType: 'text/plain', size: '4' }] : [])] : [] });
  if (u.pathname === '/drive/v3/files/s3') return json(404, { error: { message: 'File not found' } }); // (a new file in the shared drive that Google won't give)
  if (u.pathname === '/drive/v3/files/s2') { res.writeHead(200); return res.end('900\n'); }
  if (u.pathname === '/drive/v3/files/s2/comments') return json(200, { comments: [] });
  if (u.pathname === '/drive/v3/files/s1') { res.writeHead(200); return res.end(more ? 'plan, second draft\n' : 'plan\n'); }
  if (u.pathname === '/drive/v3/files/x6') { res.writeHead(200); return res.end('terms\n'); }
  if (u.pathname === '/drive/v3/files/x6/comments') return json(200, { comments: [] });
  if (u.pathname === '/drive/v3/files' && u.searchParams.get('q') === "'x5' in parents and trashed = false") return json(200, { files: [{ id: 'x6', name: 'Terms.txt', mimeType: 'text/plain', size: '6', owners: [{ emailAddress: 'dana@dealer.example' }] }] });
  if (u.pathname === '/drive/v3/files/x8') { res.writeHead(200); return res.end('handover\n'); }
  if (u.pathname === '/drive/v3/files/x8/comments') return json(200, { comments: [] });
  // (one of Bo's files can't be downloaded at first: Google answers 404 for it; later it can)
  if (u.pathname === '/drive/v3/files/bad1') { if (!more) return json(404, { error: { message: 'File not found' } }); res.writeHead(200); return res.end('mended\n'); }
  if (u.pathname === '/drive/v3/about') return json(200, { storageQuota: { usageInDrive: bigDrives && me === 'bo@acme.com' ? String(8 * 1024 * 1024) : '2048' } });
  if (u.pathname === '/drive/v3/files/vid1') { videoAsked += 1; res.writeHead(200); return res.end(Buffer.alloc(6000000, 1)); } // (too big for the storage here)
  if (u.pathname === '/drive/v3/files/bad1/comments') return json(200, { comments: [] });
  if (u.pathname === '/drive/v3/files/x1') { res.writeHead(200); return res.end('prices\n'); }
  if (u.pathname === '/drive/v3/files/x1/comments') return json(200, { comments: [] });
  if (u.pathname === '/drive/v3/files' && u.searchParams.get('q').startsWith('sharedWithMe')) return json(200, { files: me === 'olivia@acme.com' && !more ? [{ id: 'x1', name: 'Price list.txt', mimeType: 'text/plain', size: '7', modifiedTime: '2025-02-02T00:00:00Z', owners: [{ emailAddress: 'dana@dealer.example' }] }, { id: 'x2', name: 'From Kim.txt', mimeType: 'text/plain', size: '3', owners: [{ emailAddress: 'kim@acme.com' }] }, { id: 'x5', name: 'Dealer pack', mimeType: 'application/vnd.google-apps.folder', owners: [{ emailAddress: 'dana@dealer.example' }] }, { id: 'x8', name: 'Handover.txt', mimeType: 'text/plain', size: '9', owners: [{ emailAddress: 'left@acme.com' }] }] : [] });
  if (u.pathname === '/drive/v3/files') return json(200, u.searchParams.get('q').startsWith("'root'") ? { files: [...(me === 'bo@acme.com' ? [{ id: 'bad1', name: 'Broken.txt', mimeType: 'text/plain', size: '7' }, ...(more ? [] : [{ id: 'vid1', name: 'Video.bin', mimeType: 'application/octet-stream', size: '6000000' }])] : []), ...(me === 'olivia@acme.com' ? [{ id: 'sc1', name: 'My plan', mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'f1' } }, { id: 'fo1', name: 'Archive', mimeType: 'application/vnd.google-apps.folder' }, { id: 'sc2', name: 'Old things', mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'fo1' } }] : []), { id: 'f1', name: more && me === 'bo@acme.com' ? 'Plan B of bo@acme.com' : `Plan of ${me}`, mimeType: 'application/vnd.google-apps.document', exportLinks: { 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'http://127.0.0.1:8192/big/f1' }, modifiedTime: more ? '2025-06-01T00:00:00Z' : '2025-01-01T00:00:00Z', createdTime: '2024-12-01T00:00:00Z', starred: me === 'olivia@acme.com', description: 'The launch plan', permissions: [{ type: 'user', role: 'owner', emailAddress: me }, { type: 'user', role: 'writer', emailAddress: 'kim@acme.com' }, ...(me === 'olivia@acme.com' ? [{ type: 'anyone', role: 'reader' }, { type: 'user', role: 'writer', emailAddress: 'agency@elsewhere.example' }] : []), ...(me === 'bo@acme.com' ? [{ type: 'domain', role: 'commenter', domain: 'acme.com' }, ...(more ? [{ type: 'user', role: 'writer', emailAddress: 'olivia@acme.com' }] : [])] : [])] }, ...(more && me === 'olivia@acme.com' ? [{ id: 'f2', name: 'Budget notes.txt', mimeType: 'text/plain', size: '4' }] : [])] } : { files: [] });
  if (u.pathname === '/drive/v3/files/f2') { res.writeHead(200); return res.end('500\n'); }
  if (u.pathname === '/drive/v3/files/f2/comments') return json(200, { comments: [] });
  // (Kim's plan is over Google's 10 MB export limit: the export refuses it, and its own download address is used)
  if (u.pathname === '/drive/v3/files/f1/export' && me === 'kim@acme.com') { bigAsked += 1; return json(403, { error: { message: 'This file is too large to be exported.', errors: [{ reason: 'exportSizeLimitExceeded' }] } }); }
  // (Bo's plan, changed at Google later, is bigger than the company's storage here by then)
  if (u.pathname === '/drive/v3/files/f1/export' && more && me === 'bo@acme.com') { res.writeHead(200); return res.end(Buffer.alloc(6000000, 2)); }
  if (u.pathname === '/drive/v3/files/f1/export' || u.pathname === '/big/f1') { res.writeHead(200); return res.end(more ? 'docx bytes, second draft' : 'docx bytes'); }
  // Kim has a profile photo at Google.
  if (decodeURIComponent(u.pathname) === '/admin/directory/v1/users/kim@acme.com/photos/thumbnail') return json(200, { mimeType: 'image/png', photoData: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' });
  if (u.pathname === '/admin/directory/v1/users') return json(200, { users: [
    { id: '1', primaryEmail: 'olivia@acme.com', name: { fullName: 'Olivia Owner' }, isAdmin: true, organizations: [{ title: 'Founder', primary: true }] },
    { id: '2', primaryEmail: 'kim@acme.com', recoveryEmail: 'kim.park@home.example', name: { fullName: 'Kim Park' }, organizations: [{ title: 'Buyer', department: 'Purchasing', primary: true }], aliases: ['kim.park@acme.com', 'buying@acme.com', 'kim@old.example'] },
    { id: '3', primaryEmail: 'bo@acme.com', name: { fullName: 'Bo Lind' }, isAdmin: true },
    { primaryEmail: 'left@acme.com', name: { fullName: 'Lee Left' }, suspended: true },
    { primaryEmail: 'cy@partner.example', name: { fullName: 'Cy Partner' } },
  ] });
  json(404, {});
});
await new Promise((r) => g.listen(8192, '127.0.0.1', r));
const card = page.getByRole('region', { name: 'Everyone from Google Workspace' });
await step('one click moves the whole company: accounts made, then everyone’s calendars, contacts and Drive brought over', async () => {
  const saved = await api(page, 'PUT', '/orgs/current/migration/google', { key: fs.readFileSync(keyPath, 'utf8'), admin: 'olivia@acme.com' });
  if (saved.status !== 200) throw new Error(`connecting: ${JSON.stringify(saved.body)}`);
  // (the company has 5 MB of storage here: one of Bo's files at Google is bigger than that)
  const cap = await api(page, 'PATCH', '/orgs/current', { quota_mb: 5 });
  if (cap.status !== 200) throw new Error(`the storage limit: ${JSON.stringify(cap.body)}`);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
  await card.getByText('Mail isn’t set up on this server, so mail is left out').waitFor();
  await page.screenshot({ path: `${SP}/shots/move-before.png` });
  await card.getByRole('button', { name: 'Move the whole company here' }).click();
  // The accounts, with their passwords shown once.
  const made = card.getByLabel('Accounts made');
  await made.getByText('2 accounts made.').waitFor({ timeout: 20000 });
  if (!/[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(await made.locator('li', { hasText: 'kim@acme.com' }).textContent())) throw new Error('no password shown for Kim');
  // Then everyone's things, the new people's included, without another click.
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByText('3 of 3 done · finished').waitFor({ timeout: 30000 });
  // The accounts were made first, so what Bo and Olivia shared with Kim at Google is shared with her here (Kim's own isn't shared with herself).
  await prog.locator('li', { hasText: 'Bo Lind' }).getByText('✓ 1 file (1 shared as at Google), 1 file couldn’t be downloaded from Google (Broken.txt): tried again on the next run, 1 file didn’t fit in the storage here (Video.bin): with more storage, the next run brings it, 1 event, 1 contact, 1 contact group, vacation auto-reply, 1 colleague given access to their mail (as at Google), mail forwarding').waitFor();
  // (from what it had listed while bringing: nobody's contacts were asked for a second time just to count them)
  if (kimContactsAsked !== 1) throw new Error(`Kim’s contacts were listed ${kimContactsAsked} times`);
  // When it finished the run counted what is at Google against what is here, by itself: Bo is short two files.
  await prog.getByLabel('Verified against Google').getByText('1 short of what it has at Google: Bo Lind (1 of 3 files). Counted when the run finished').waitFor({ timeout: 30000 });
  // Olivia's document had a comment thread at Google: it came with the file.
  await prog.locator('li', { hasText: 'Olivia Owner' }).getByText('✓ 4 files (1 shared as at Google), 3 of them copies of files shared by people with no account here, 2 comments, 3 events, calendar settings, working locations, 1 room booked, 1 meeting with its guests, 1 calendar shared as at Google, 1 contact, 1 contact photo, 1 other contact, 2 tasks, 1 note (1 shared as at Google), 1 picture on notes, 1 form (1 response), 1 form shared with its editors').waitFor();
  await prog.locator('li', { hasText: 'Kim Park' }).getByText('✓ 1 file, 1 event, 1 contact, 1 email signature, 1 mail filter, 1 mail filter left out (can’t be said here), 1 mail filter waiting for mail to be set up here (it files under a label)').waitFor();
  // The company's shared drive came last, with its file; Kim's here, with Bo in it (the outside client is left out).
  const sd = prog.getByRole('group', { name: 'Shared drives from Google' });
  await sd.locator('li', { hasText: 'Marketing' }).getByText('✓ 1 file, 2 members, 1 comment').waitFor({ timeout: 20000 });
  await sd.getByText('1 of 1 here').waitFor();
  // The company's group was made first, with the three who have an account here.
  await prog.getByLabel('Groups from Google').getByText('✓ 1 group (1 new), 3 members added, 1 given its email address · 1 address with no account here left out').waitFor();
  const groups = (await api(page, 'GET', '/groups')).body;
  const sales = groups.find((x) => x.name === 'Sales team');
  if (!sales || sales.members.length !== 3 || sales.description !== 'Everyone who sells' || sales.email !== 'sales@acme.com') throw new Error(`the group: ${JSON.stringify(groups).slice(0, 300)}`);
  // And the Chat history: the space and Olivia's direct messages with Kim, five messages.
  await prog.getByLabel('Chat history from Google').getByText('✓ 2 conversations, 5 messages, 2 reactions, 1 file').waitFor({ timeout: 20000 });
  // Olivia, here already, gets the job title Google's directory has for her.
  await prog.getByLabel('Directory details from Google').getByText('filled in for 1').waitFor();
  // Kim's plan was too big for Google's export: it came all the same (her line above says 1 file), by its own download address.
  if (!bigAsked) throw new Error('the export that refuses a big file was never asked');
  // Bo's file too big for the storage here was turned away by the size Google lists: never downloaded.
  if (videoAsked) throw new Error(`the file too big for the storage here was downloaded ${videoAsked} time(s)`);
  // Kim's recovery address at Google is hers here, for a forgotten password.
  await prog.getByLabel('Recovery addresses from Google').getByText('✓ 1 person can be emailed a link for a forgotten password').waitFor();
  const me1 = ((await api(page, 'GET', '/users')).body.users || (await api(page, 'GET', '/users')).body).find((x) => x.username === 'olivia@acme.com');
  if (me1?.job_title !== 'Founder') throw new Error(`her job title: ${me1?.job_title}`);
  // Kim's other addresses at Google (at the company's domain) are mail aliases to her here.
  await prog.getByLabel('Email addresses from Google').getByText('✓ 2 added as mail aliases').waitFor();
  const al = (await api(page, 'GET', '/mail-admin/aliases')).body;
  if (al.map((a) => `${a.address}>${a.targets.join()}`).join(' ') !== 'buying@acme.com>kim@acme.com kim.park@acme.com>kim@acme.com sales@acme.com>bo@acme.com,kim@acme.com,olivia@acme.com') throw new Error(`the aliases: ${JSON.stringify(al)}`);
  // The company's meeting room at Google is a room here, with its seats, place and equipment.
  await prog.getByLabel('Rooms from Google').getByText('✓ 1 room (1 new)').waitFor();
  const rooms = (await api(page, 'GET', '/rooms')).body;
  const hr = (rooms.rooms || rooms).find((x) => x.name === 'Harbour room');
  if (!hr || hr.capacity !== 10 || hr.location !== 'Quay House, floor 3' || hr.features.join() !== 'Video') throw new Error(`the room: ${JSON.stringify(rooms).slice(0, 300)}`);
  // Kim's profile photo at Google is hers here.
  await prog.getByLabel('Profile photos from Google').getByText('✓ 1 brought').waitFor();
  // Kim's chat message linked to her Google Doc: the link now leads to the copy here.
  await prog.getByLabel('Files attached to events').getByText(/✓ \d+ Drive files? attached to the same events here/).waitFor();
  const myReview = (await api(page, 'GET', '/events')).body;
  const rv = myReview.find((e) => e.title === 'Review for olivia@acme.com');
  if (!rv || rv.attachments.length !== 1 || !/^Plan of olivia@acme.com/.test(rv.attachments[0].name)) throw new Error(`the review's attachment: ${JSON.stringify(rv && rv.attachments)}`);
  // How Olivia had Google Calendar set (weeks from Monday, weekends hidden, half-hour events) is how hers is set here.
  const cp = (await api(page, 'GET', '/auth/me')).body.user.cal_prefs;
  if (cp.weekStart !== 1 || cp.weekends !== false || cp.length !== 30) throw new Error(`calendar settings: ${JSON.stringify(cp)}`);
  // She has been told that her plan was shared outside the company at Google (it isn't here), with a link to it.
  const bell = (await api(page, 'GET', '/notifications')).body, told = (bell.items || bell.notifications || bell).filter((n) => /shared outside the company at Google$/.test(n.title));
  if (told.length !== 1 || told[0].title !== '“Plan of olivia@acme.com.docx” was shared outside the company at Google' || !/^\/drive\?preview=/.test(told[0].link)) throw new Error(`told about sharing outside: ${JSON.stringify(told)}`);
  // A file someone outside the company had shared with her at Google is hers here: a copy, in a folder of its own; so is one from a former colleague suspended at Google (who isn't moved). Not a colleague's who is here.
  const rootNow = (await api(page, 'GET', '/files')).body, fromG = (rootNow.files || rootNow).find((x) => /^From Google/.test(x.name));
  const inG = (await api(page, 'GET', `/files?parent=${fromG.id}`)).body, swm = (inG.files || inG).find((x) => x.name === 'Shared with me at Google');
  if (!swm) throw new Error('no “Shared with me at Google” folder');
  const inS = (await api(page, 'GET', `/files?parent=${swm.id}`)).body;
  const pack = (inS.files || inS).find((x) => x.name === 'Dealer pack' && x.kind === 'folder');
  const inPack = pack ? (await api(page, 'GET', `/files?parent=${pack.id}`)).body : [];
  if ((inPack.files || inPack).map((x) => x.name).join('|') !== 'Terms.txt') throw new Error(`in the outsider's folder: ${JSON.stringify(inPack).slice(0, 300)}`);
  if ((inS.files || inS).map((x) => x.name).sort().join('|') !== 'Dealer pack|Handover.txt|Price list.txt') throw new Error(`shared by people outside: ${JSON.stringify((inS.files || inS).map((x) => x.name))}`);
  // Where she said she works on her Google calendar is her working location here: home on Wednesdays, a client's on a day next week.
  const loc = (await api(page, 'GET', `/location?from=${SOON}&to=${SOON}`)).body;
  if (JSON.stringify(loc.week) !== JSON.stringify({ 3: 'home' }) || loc.days[SOON]?.place !== 'other' || loc.days[SOON]?.label !== 'Client site' || loc.days[SOON]?.from !== 'day') throw new Error(`working locations: ${JSON.stringify(loc)}`);
  // Someone she had written to at Google (one of her Other contacts) is suggested here; a colleague isn't kept as one.
  const others = (await api(page, 'GET', '/contacts/other')).body;
  if (JSON.stringify((others.contacts || others).map((o) => [o.email, o.name])) !== JSON.stringify([['dana@dealer.example', 'Dana Dealer']])) throw new Error(`other contacts: ${JSON.stringify(others)}`);
  // The photo she gave her supplier in Google Contacts is on the contact here.
  const mine = (await api(page, 'GET', '/contacts')).body, sup = (mine.contacts || mine).find((c) => /^Supplier of olivia/.test(c.name));
  if (!sup || !sup.photo_at) throw new Error(`the supplier's photo: ${JSON.stringify(sup)}`);
  const pic = await page.evaluate(async (id) => { const r = await fetch(`/api/contacts/${id}/photo`, { credentials: 'include' }); return [r.status, r.headers.get('content-type')]; }, sup.id);
  if (pic[0] !== 200 || pic[1] !== 'image/png') throw new Error(`the supplier's photo, read: ${pic}`);
  // Olivia's shortcut in her Google Drive is a shortcut in her My Drive here, to her plan.
  await prog.getByLabel('Drive shortcuts').getByText('✓ 2 made here, to the files they pointed at').waitFor();
  // Olivia's plan was open to anyone with the link and to an agency at Google, the Marketing drive had a client
  // as a member and a file in it was open by link: none of that here, and the card says so.
  await prog.getByLabel('Shared outside the company').getByText('3 files and folders were shared with people outside the company or by link at Google').waitFor();
  const myDrive = (await api(page, 'GET', '/files')).body, cut = (myDrive.files || myDrive).find((f) => f.shortcut_id);
  if (!cut || !/^Plan of olivia@acme.com/.test(cut.name)) throw new Error(`the shortcut: ${JSON.stringify(cut)}`);
  // And her shortcut to a folder of hers is a shortcut to that folder here.
  if (!(myDrive.files || myDrive).some((f) => f.shortcut_id && f.kind === 'folder' && f.name === 'Archive')) throw new Error(`the folder shortcut: ${JSON.stringify((myDrive.files || myDrive).map((f) => [f.name, f.kind, !!f.shortcut_id]))}`);
  await prog.getByLabel('Links to Google files').getByText('✓ 2 in chat, events, notes and tasks now open the copies here').waitFor();
  const withPhoto = (await api(page, 'GET', '/users/photos')).body;
  if (withPhoto.map((x) => x.email).join() !== 'kim@acme.com') throw new Error(`who has a photo: ${JSON.stringify(withPhoto)}`);
  await card.getByText('5 people at Google · 3 already here').waitFor();
  await axe(page, 'moved');
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/move-done.png`, fullPage: true });
  const table = page.getByRole('table', { name: 'People' });
  for (const who of ['kim@acme.com', 'bo@acme.com', 'olivia@acme.com']) await table.locator('tr', { hasText: who }).getByText(/From Google: (1 file|4 files)( \(1 shared as at Google\))?(, 3 of them copies of files shared by people with no account here)?(, 1 file couldn’t be downloaded from Google \(Broken\.txt\): tried again on the next run)?(, 1 file didn’t fit in the storage here \(Video\.bin\): with more storage, the next run brings it)?(, 2 comments)?, (1 event|3 events, calendar settings, working locations, 1 room booked, 1 meeting with its guests, 1 calendar shared as at Google), 1 contact(, 1 contact photo)?(, 1 contact group)?(, 1 other contact)?(, 2 tasks, 1 note \(1 shared as at Google\), 1 picture on notes, 1 form \(1 response\), 1 form shared with its editors)?/).waitFor({ timeout: 25000 });
  // The activity log has it, and never the key.
  const log = JSON.stringify((await api(page, 'GET', '/audit?limit=50')).body);
  if (!log.includes('migration.google_bring') || /PRIVATE KEY/.test(log)) throw new Error(`the activity log: ${log.slice(0, 300)}`);
});
await step('Check what Google allows: everything at first; with the Chat API off it says what to turn on', async () => {
  await card.getByRole('button', { name: 'Check what Google allows' }).click();
  const list = card.getByRole('group', { name: 'What Google allows' });
  await list.getByText('Google allows everything the move uses.').waitFor({ timeout: 20000 });
  for (const t of ['✓ The list of people', '✓ Groups', '✓ Calendars', '✓ Shared drives', '✓ Room here for everyone’s Drive', '✓ Who calendars are shared with', '✓ Google Tasks', '✓ Email signatures', '✓ Google Keep notes', '✓ Google Chat history', '✓ Meeting rooms', '✓ Other contacts (people written to)']) await list.getByText(t, { exact: false }).first().waitFor();
  await list.locator('li', { hasText: 'Gmail' }).getByText('Mail isn’t set up on this server, so mail would be left out').waitFor();
  // The card remembers the check (on the server, so a restart keeps it) and says when it was.
  await card.getByLabel('Last check of what Google allows').getByText('Checked just now: Google allows everything the move uses.').waitFor();
  // Everyone's Drive at Google was sized up against the storage here: it fits.
  await list.locator('li', { hasText: 'Room here for everyone’s Drive' }).getByText(/\d people’s Drives and 1 shared drive hold about \d+ KB at Google: it fits here/).waitFor();
  chatOff = true; bigDrives = true;
  await card.getByRole('button', { name: 'Check what Google allows' }).click();
  await list.getByText('of 17 need setting first. The rest would still be brought.').waitFor({ timeout: 20000 });
  // Bo's Drive at Google has grown past the company's 5 MB here: said before anything is moved, with what to do.
  await list.locator('li', { hasText: 'Room here for everyone’s Drive' }).getByText(/\d people’s Drives and 1 shared drive hold about 8\.0 MB at Google, with [\d.]+ (KB|MB) free of the company’s 5 MB here\. Give more storage here first \(Admin → Storage\): what doesn’t fit is left at Google, and named/).waitFor();
  bigDrives = false;
  await card.getByLabel('Last check of what Google allows').getByText(/^Checked just now: \d things needed setting \(.*Google Chat history.*\)\.$/).waitFor();
  await page.reload();
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByLabel('Last check of what Google allows').getByText(/^Checked (just now|1 min ago): \d things needed setting/).waitFor({ timeout: 15000 }); // (still there after a reload)
  await card.getByRole('button', { name: 'Check what Google allows' }).click();
  await list.getByText('of 17 need setting first. The rest would still be brought.').waitFor({ timeout: 20000 });
  await list.locator('li', { hasText: 'Google Chat history' }).getByText(/Google Chat API has not been used.*turn on the Google Chat API, with a Chat app configured/).waitFor();
  chatOff = false;
  // Ready to switch?: what is left before the company stops using Google.
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  const left = card.getByRole('group', { name: 'Before you switch' });
  await left.getByText('still to do before the company stops using Google.').waitFor({ timeout: 20000 });
  await left.locator('li', { hasText: 'Everyone at Google has an account here' }).getByText('✓').waitFor();
  await left.locator('li', { hasText: 'Everything was brought over' }).getByText('The last run had no problems').waitFor();
  // The files that didn't come (one Google wouldn't give, one too big for the storage here), gathered in one line.
  await left.locator('li', { hasText: 'Every file came from Google' }).getByText('2 files didn’t come from Google in the last run (Broken.txt (Bo Lind), Video.bin (Bo Lind)): Bring what’s new since tries them again (the report says why each didn’t come)').waitFor();
  // Lee is suspended at Google, so isn't moved: said, with what to do to keep what Lee has there.
  await left.locator('li', { hasText: 'Suspended accounts at Google aren’t moved' }).getByText(/1 account \(left@acme\.com\): Google lets nobody read a suspended account.*un-suspend the account, then run the move again/).waitFor();
  await left.locator('li', { hasText: 'Everyone’s Gmail was copied' }).getByText('Mail isn’t set up on this server, so mail stays at Google').waitFor();
  await left.locator('li', { hasText: 'People have signed in here' }).getByText(/\d of 3 people so far/).waitFor();
  // Verify the move: what each person has at Google is counted again and held against what arrived. Bo's two files
  // that didn't come are named; everyone else's files and contacts are all here.
  await card.getByRole('button', { name: 'Verify the move' }).click();
  const arrived = card.getByRole('group', { name: 'What arrived' });
  await arrived.waitFor({ timeout: 20000 });
  const said = await arrived.textContent();
  if (!/^1 of 3 people and 0 of 1 shared drive has things at Google that aren’t here\. For everyone together: \d+ of \d+ files, \d+ of \d+ contacts and (\d+) of \1 events arrived, with 2 of 2 tasks and 1 of 1 note; in the shared drives, 1 of 1 file\. Of the company’s groups, 1 of 1 is here, with 3 of 3 members\./.test(said)) throw new Error(`what arrived: ${said}`);
  await arrived.getByText(/Of the rooms to book, ([1-9]\d*) of \1 (is|are) here\./).waitFor(); // (the company's rooms at Google are all here)
  await arrived.getByText(/Of the Google Chat conversations, 2 of 2 are here\./).waitFor(); // (the space and the direct messages)
  await arrived.locator('li', { hasText: 'Bo Lind' }).getByText(/1 of 3 files \(not here: Broken\.txt, Video\.bin\), \d of \d contacts?, (\d) of \1 events?/).waitFor(); // (his calendar is all here: the events are counted too)
  if (await arrived.locator('li').count() !== 1) throw new Error(`who is short: ${await arrived.textContent()}`);
  await axe(page, 'checks');
  await list.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/move-checks.png` });
});
await step('the comments from Google are on the file here: Kim’s question with the words it was about, and Olivia’s answer', async () => {
  // Bo's plan was shared with the whole company at Google, to comment: Olivia, not named on it, has it under Shared with me.
  const sharedWithMe = (await api(page, 'GET', '/files?view=shared')).body;
  const bos = (sharedWithMe.files || sharedWithMe).find((x) => /^Plan of bo@acme\.com/.test(x.name));
  if (!bos || bos.role !== 'commenter') throw new Error(`Bo’s plan for everyone: ${JSON.stringify(bos && [bos.name, bos.role])}`);
  const top = (await api(page, 'GET', '/files')).body;
  const folder = (top.files || top).find((x) => /^From Google/.test(x.name));
  const mine = (await api(page, 'GET', `/files?parent=${folder.id}`)).body;
  const f = (mine.files || mine).find((x) => /^Plan of olivia/.test(x.name));
  if (!f) throw new Error(`no file: ${JSON.stringify(mine).slice(0, 300)}`);
  // It keeps its day at Google (not today), her star and its description.
  if (f.updated_at !== Date.parse('2025-01-01T00:00:00Z') || !f.starred || f.description !== 'The launch plan') throw new Error(`as at Google: ${JSON.stringify({ updated_at: f.updated_at, starred: f.starred, description: f.description })}`);
  const cs = (await api(page, 'GET', `/comments/${f.id}`)).body;
  const flat = JSON.stringify(cs);
  if (!flat.includes('“Launch on 3 May”\\nCan we move the date?') || !flat.includes('Yes, to the 10th.') || !flat.includes('Kim Park') || !flat.includes('Olivia Owner')) throw new Error(`the comments: ${flat.slice(0, 500)}`);
  await page.goto(`${B}/drive`);
  await page.getByRole('row', { name: /From Google/ }).dblclick();
  await page.getByRole('row', { name: /Plan of olivia/ }).dblclick();
  const d = page.getByRole('dialog', { name: /Plan of olivia/ });
  await d.getByRole('button', { name: /Comments/ }).first().click();
  await d.getByText('Can we move the date?').first().waitFor({ timeout: 15000 });
  await d.getByText('Yes, to the 10th.').first().waitFor();
  await page.screenshot({ path: `${SP}/shots/move-comments.png` });
  await page.keyboard.press('Escape');
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
});
await step('Forms has the form from Google with its questions, and Kim’s response as hers', async () => {
  // Kim could edit the form at Google: she is one of its editors here.
  const formsNow = (await api(page, 'GET', '/forms')).body;
  const theForm = (formsNow.forms || formsNow)[0];
  const formEditors = JSON.stringify((await api(page, 'GET', `/forms/${theForm.id}`)).body.editors || []);
  if (!/kim@acme\.com/.test(formEditors)) throw new Error(`the form’s editors: ${formEditors}`);
  await page.goto(`${B}/forms`);
  await page.getByText('Team lunch').first().click();
  await page.getByText('Responses (1)').first().waitFor({ timeout: 15000 });
  if (await page.locator('input').evaluateAll((els) => els.some((e) => e.value === 'Which day suits you?')) !== true) throw new Error('the question isn’t in the editor');
  await page.screenshot({ path: `${SP}/shots/move-form.png` });
  const mine = (await api(page, 'GET', '/forms')).body;
  const f = (mine.forms || mine).find((x) => x.title === 'Team lunch');
  if (!f) throw new Error(`no form: ${JSON.stringify(mine).slice(0, 300)}`);
  const rs = JSON.stringify((await api(page, 'GET', `/forms/${f.id}/responses`)).body);
  if (!rs.includes('Thursday') || !rs.includes('No nuts for me') || !rs.includes('kim@acme.com')) throw new Error(`the responses: ${rs.slice(0, 400)}`);
  await page.getByRole('tab', { name: /Responses/ }).or(page.getByRole('button', { name: /Responses/ })).first().click();
  await page.getByText('No nuts for me').first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/move-form-responses.png` });
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
});
await step('Tasks has the list from Google Tasks, with the open task and its day', async () => {
  await page.goto(`${B}/tasks`);
  await page.getByText('Launch checklist').first().click();
  await page.getByText('Book the venue').first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/move-tasks.png` });
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
});
await step('Notes has the checklist from Google Keep, with what was ticked there ticked here', async () => {
  // She shared it with Kim at Google: shared with Kim here (who has no copy of her own: her line names no note).
  const kit = (await api(page, 'GET', '/notes')).body;
  const kitNote = (kit.notes || kit).find((x) => x.title === 'Launch day kit');
  if (!/kim@acme\.com/.test(JSON.stringify(kitNote?.shared_with || kitNote?.shares || kitNote || {}))) throw new Error(`the note’s sharing: ${JSON.stringify(kitNote).slice(0, 300)}`);
  // The picture on it at Google is on it here.
  if ((kitNote.pictures || []).length !== 1) throw new Error(`the note’s pictures: ${JSON.stringify(kitNote.pictures)}`);
  await page.goto(`${B}/notes`);
  const note = page.locator('article.note-card', { hasText: 'Launch day kit' }).first();
  await note.locator('img').first().waitFor({ timeout: 10000 });
  await note.waitFor({ timeout: 15000 });
  await note.getByText('Badges').waitFor();
  await note.getByText('1 ticked item').waitFor(); // (Banner, ticked at Google)
  const mine = (await api(page, 'GET', '/notes')).body;
  const n = (mine.notes || mine).find((x) => x.title === 'Launch day kit');
  if (JSON.stringify((n.items || []).map((i) => [i.text, !!i.done])) !== '[["Banner",true],["Badges",false]]') throw new Error(`the checklist: ${JSON.stringify(n.items)}`);
  await page.screenshot({ path: `${SP}/shots/move-notes.png` });
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
});
await step('Calendar has the Team rota from Google, shared as it was there: Kim may change it, Bo sees it', async () => {
  const cals = (await api(page, 'GET', '/events/calendars')).body;
  const rota = cals.find((c) => c.name === 'Team rota');
  const who = JSON.stringify((rota?.members || []).map((m) => [m.email, m.can_edit]).sort());
  if (who !== '[["bo@acme.com",false],["kim@acme.com",true]]') throw new Error(`shared with: ${who}`);
  // The rota repeats for three weeks; at Google the second week was moved a day and is Kim's, the third was deleted.
  const dec = (await api(page, 'GET', `/events?from=${Date.parse('2026-12-01T00:00:00Z')}&to=${Date.parse('2026-12-31T00:00:00Z')}`)).body;
  const onCall = JSON.stringify((dec.events || dec).filter((x) => /^On call/.test(x.title)).map((x) => [x.title, new Date(x.start).toISOString().slice(0, 10)]).sort());
  if (onCall !== '[["On call: Bo","2026-12-07"],["On call: Kim","2026-12-15"]]') throw new Error(`the rota: ${onCall}`);
  // Her focus time at Google is focus time here; where she works that day isn't an event here.
  const kinds = JSON.stringify((dec.events || dec).filter((x) => ['Deep work', 'Home'].includes(x.title)).map((x) => [x.title, x.kind]));
  if (kinds !== '[["Deep work","focus"]]') throw new Error(`focus time and working location: ${kinds}`);
  // Olivia's review keeps its guests with their answers (Kim said yes, the partner maybe) and its room, booked.
  const review = (await api(page, 'GET', '/events')).body.find((e) => e.title === 'Review for olivia@acme.com');
  // It had a Google Meet call: the link to join it is kept in the description.
  if (!String(review?.description || '').endsWith('Video call: https://meet.google.com/abc-defg-hij')) throw new Error(`the review's description: ${review?.description}`);
  const guests = JSON.stringify((review?.guests || []).map((x) => [x.email || x.username, x.status]).sort());
  if (guests !== '[["agent@partner.example","maybe"],["kim@acme.com","yes"]]') throw new Error(`the guests: ${JSON.stringify(review?.guests)}`);
  // It was red (Tomato) at Google: red here.
  if (review.color !== '#d50000') throw new Error(`its colour: ${review.color}`);
  // It was private there, marked free, with a reminder 45 minutes before: the same here.
  if (!review.private || review.show_as !== 'free' || JSON.stringify(review.reminders) !== '[45]') throw new Error(`private/free/reminders: ${JSON.stringify([review.private, review.show_as, review.reminders])}`);
  if (JSON.stringify((review.rooms || []).map((x) => [x.name, x.status])) !== '[["Harbour room","yes"]]') throw new Error(`the rooms: ${JSON.stringify(review.rooms)}`);
  await page.goto(`${B}/calendar`);
  await page.getByText('Team rota').first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/move-calendar.png` });
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
});
await step('Chat has the space from Google as a private channel with its messages and thread, and the direct messages with Kim', async () => {
  await page.goto(`${B}/chat`);
  await page.getByText('launch-team').first().click();
  await page.getByText('Kickoff is on Monday').first().waitFor({ timeout: 15000 });
  await page.getByText('Thanks, see you there').first().waitFor();
  // Kim was mentioned in it at Google: she is mentioned in it here.
  await page.locator('.mention', { hasText: '@kim@acme.com' }).first().waitFor({ timeout: 10000 });
  // The thumbs-up Olivia and Bo gave Kim's message at Google is on it here (the client's, who has no account, isn't).
  await page.getByRole('button', { name: /👍/ }).filter({ hasText: '2' }).first().waitFor({ timeout: 10000 });
  if (await page.getByText('Wrong channel, sorry').count()) throw new Error('a message deleted at Google was brought');
  // The link Kim had pasted to her Google Doc opens her document here instead.
  // (Her Google Doc came as a Word file, so it opens in Drive's preview.)
  const planLink = await page.locator(`a[href^="${B}/drive?preview="]`).first().getAttribute('href', { timeout: 10000 });
  if (await page.getByText('docs.google.com').count()) throw new Error(`the link in chat: ${planLink}`);
  // What was attached to her message: the shared drive's file as a link to it here, the picture by its name.
  const kickoff = (await api(page, 'GET', `/chat/channels/${((x) => x.channels || x)((await api(page, 'GET', '/chat/channels')).body).find((c) => c.name === 'launch-team').id}/messages`)).body;
  const sentFiles = (kickoff.messages || kickoff).find((m) => m.body.startsWith('Kickoff is on Monday')).files;
  if (sentFiles.length !== 1 || sentFiles[0].name !== 'whiteboard.png' || sentFiles[0].gone) throw new Error(`the picture on the message: ${JSON.stringify(sentFiles)}`);
  await page.getByText('Launch plan.txt:').first().waitFor();
  if (await page.locator(`a[href^="${B}/drive?preview="]`).count() < 2 || await page.getByText('drive.google.com').count()) throw new Error('the attached Drive file isn’t a link to the copy here');
  await page.getByText('Chris Client').first().waitFor();
  await page.screenshot({ path: `${SP}/shots/move-chat.png` });
  const chans = (await api(page, 'GET', '/chat/channels')).body;
  const list = chans.channels || chans;
  const space = list.find((c) => c.name === 'launch-team');
  if (!space || !space.private || space.unread) throw new Error(`the channel: ${JSON.stringify(space)}`);
  // What the space said it was for at Google is in the channel's topic, and Kim's edited message says it was edited.
  if (space.topic !== 'From Google Chat: Launch team · Everything for the launch') throw new Error(`the topic: ${space.topic}`);
  if (!(kickoff.messages || kickoff).some((m) => m.body.startsWith('Kickoff is on Monday') && m.edited_at === Date.parse('2025-05-01T08:10:00Z'))) throw new Error('the edited message isn’t marked edited');
  await page.getByText('Kim Park').first().click();
  await page.getByText('Lunch on Friday?').first().waitFor({ timeout: 15000 });
  await page.getByText('Yes please').first().waitFor();
  await page.screenshot({ path: `${SP}/shots/move-chat-dm.png` });
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
});
await step('Admin → Shared drives lists the drive from Google: Kim’s, with two people and its file', async () => {
  await page.getByRole('tab', { name: 'Shared drives' }).or(page.getByRole('button', { name: 'Shared drives' })).first().click();
  const row = page.getByRole('table', { name: 'Shared drives' }).locator('tr', { hasText: 'Marketing' });
  await row.waitFor({ timeout: 15000 });
  if (!/Kim Park/.test(await row.textContent())) throw new Error(`the row: ${await row.textContent()}`);
  await page.screenshot({ path: `${SP}/shots/move-shared-drives.png` });
  const all = (await api(page, 'GET', '/orgs/current/drives')).body;
  const d = (all.drives || all).find((x) => x.name === 'Marketing');
  if (!d || JSON.stringify(d).includes('client@elsewhere')) throw new Error(`the drive: ${JSON.stringify(all).slice(0, 300)}`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
});
await step('a second click brings nothing twice: everyone and the shared drive are skipped; at phone width the card fits', async () => {
  // The one click looks first at what Google allows: with the Chat API off, it waits and says so, and nothing is moved.
  chatOff = true; slow = 1500; // (Google answers slowly: the button says what it is doing meanwhile)
  await card.getByRole('button', { name: 'Move the whole company here' }).click();
  await card.getByRole('button', { name: 'Checking what Google allows…' }).waitFor();
  await card.getByText('Looking at what Google allows and whether everyone’s Drive fits here, before anything is moved.').waitFor();
  slow = 0;
  const wait = card.getByRole('group', { name: 'Before the move' });
  await wait.getByText('1 thing needs setting first, or it is left out of the move: What Google allows, below, says what and how.').waitFor({ timeout: 20000 });
  await card.getByRole('group', { name: 'What Google allows' }).locator('li', { hasText: 'Google Chat history' }).getByText(/turn on the Google Chat API/).waitFor();
  await axe(page, 'held');
  await page.screenshot({ path: `${SP}/shots/move-held.png` });
  const before = (await api(page, 'GET', '/orgs/current/migration/google')).body.run.started_at;
  await wait.getByRole('button', { name: 'Fix first' }).click();
  await wait.waitFor({ state: 'hidden' });
  if ((await api(page, 'GET', '/orgs/current/migration/google')).body.run.started_at !== before) throw new Error('a run was started all the same');
  // The server holds the same rule for a move asked of it directly: refused, with what needs setting.
  const direct = await api(page, 'POST', '/orgs/current/migration/google/bring', {});
  if (direct.status !== 412 || !/^Nothing was moved: 1 thing needs setting first \(Google Chat history\)/.test(direct.body.error) || !Array.isArray(direct.body.checks)) throw new Error(`asked directly: ${direct.status} ${JSON.stringify(direct.body).slice(0, 300)}`);
  // Again, and this time Move anyway: the move goes ahead (Chat was turned on at Google in the meantime).
  await card.getByRole('button', { name: 'Move the whole company here' }).click();
  await wait.getByRole('button', { name: 'Move anyway' }).waitFor({ timeout: 20000 });
  chatOff = false;
  await wait.getByRole('button', { name: 'Move anyway' }).click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByText('3 skipped (already brought over) · finished').waitFor({ timeout: 20000 });
  await prog.getByRole('group', { name: 'Shared drives from Google' }).locator('li', { hasText: 'Marketing' }).getByText('already brought over').waitFor({ timeout: 15000 });
  await prog.getByLabel('Chat history from Google').getByText('✓ 0 conversations, 0 messages · 2 already brought over').waitFor({ timeout: 15000 });
  await prog.getByLabel('Groups from Google').getByText('✓ 1 group (0 new), 0 members added').waitFor();
  const twice = (await api(page, 'GET', '/orgs/current/drives')).body;
  if (JSON.stringify(twice).split('"name":"Marketing"').length !== 2) throw new Error(`the shared drive list: ${JSON.stringify(twice).slice(0, 300)}`);
  await page.setViewportSize({ width: 390, height: 800 });
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const past = await card.evaluate((c) => { const edge = c.getBoundingClientRect().right; return [...c.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > edge + 1).map((e) => e.tagName).slice(0, 3); });
  if (past.length) throw new Error(`runs past the card: ${past.join(', ')}`);
  await page.screenshot({ path: `${SP}/shots/move-phone.png` });
});
await step('a run can be stopped: the person it is on is finished, the rest are left for the next run', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  slow = 2500; // Google answers slowly now, so there is time to stop
  await card.getByLabel(/Include people already brought over/).check();
  await card.getByRole('button', { name: 'Bring them over' }).click();
  await card.getByRole('button', { name: 'Stop', exact: true }).click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByText('stopping once this one is done…').waitFor({ timeout: 10000 });
  await page.screenshot({ path: `${SP}/shots/move-stopping.png` });
  await prog.getByText('1 of 3 done · stopped (run it again for the rest)').waitFor({ timeout: 30000 });
  if (await prog.locator('li', { hasText: 'waiting' }).count() !== 2) throw new Error('two people should still be waiting');
  if (await card.getByRole('button', { name: 'Stop', exact: true }).count()) throw new Error('Stop is still offered');
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/move-stopped.png`, fullPage: true });
  slow = 0;
  const log = JSON.stringify((await api(page, 'GET', '/audit?limit=20')).body);
  if (!log.includes('migration.google_stop')) throw new Error('not in the activity log');
});
await step('run again later for what is new at Google: the new file comes, in a folder of its own, and nothing comes twice', async () => {
  more = true; // Olivia made one more file at Google since
  // One click, whatever the tick box says: everyone again, for what is new and changed.
  await card.getByLabel(/Include people already brought over/).uncheck();
  await card.getByText('Bring what’s new since does it again for everyone').waitFor();
  await card.getByRole('button', { name: 'Bring what’s new since' }).click();
  await page.getByText('Bringing over what’s new: it carries on in the background').waitFor();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.locator('li', { hasText: 'Olivia' }).getByText(/1 new file, 1 file updated, 1 event updated, 1 event removed \(gone at Google\), 1 event’s reminders, colour and free\/busy brought up to date, 1 meeting’s rooms brought up to date, 1 meeting’s guests brought up to date, 1 contact updated, 1 task, 1 task ticked off, 1 note updated, 1 new form response/).waitFor({ timeout: 30000 }); // (her Plan was changed at Google too, her Review moved a week, her On call was deleted there, her supplier got a phone number, Book the venue was ticked off there, Bo answered her form there, and her Keep checklist got an item)
  await prog.getByText(/3 of 3 done/).waitFor({ timeout: 30000 });
  await prog.locator('li', { hasText: 'Kim' }).getByText(/no new files, 1 file updated, 1 event updated, 1 event made private \(as at Google\)/).waitFor();
  // Bo shared his plan with Olivia by name at Google since, to edit: it is shared with her here now too.
  await prog.locator('li', { hasText: 'Bo Lind' }).getByText(/1 file shared with more people \(as at Google\)/).waitFor();
  const boPlan = (await api(page, 'GET', '/files?view=shared')).body;
  // (he also renamed it there: it has its new name here)
  await prog.locator('li', { hasText: 'Bo Lind' }).getByText(/1 file renamed \(as at Google\)/).waitFor();
  // The newer copy of his plan doesn't fit in the storage here: the copy here stays, his line says so, and the rest still comes.
  await prog.locator('li', { hasText: 'Bo Lind' }).getByText(/1 changed file didn’t fit in the storage here \(Plan B of bo@acme\.com\.docx\): the copy here stays; with more storage, the next run brings the newer one/).waitFor();
  // The file of Bo's that Google wouldn't give the first time (the rest of his Drive came all the same) has come now.
  await prog.locator('li', { hasText: 'Bo Lind' }).getByText(/✓ 1 new file/).waitFor();
  const boRole = (boPlan.files || boPlan).find((x) => /^Plan B of bo@acme\.com/.test(x.name))?.role;
  if (boRole !== 'editor') throw new Error(`Bo’s plan for Olivia: ${boRole}`); // (Kim made hers private at Google since)
  // What was written in Google Chat since comes into the conversation already here.
  await prog.getByLabel('Chat history from Google').getByText('✓ 0 conversations, 2 messages · 2 already brought over (2 with new messages)').waitFor({ timeout: 20000 });
  // Bo's new reply at Google is under the thread it answers here.
  const chans = (await api(page, 'GET', '/chat/channels')).body;
  const space = (chans.channels || chans).find((c) => c.name === 'launch-team');
  const msgs = (await api(page, 'GET', `/chat/channels/${space.id}/messages`)).body;
  const kick = (msgs.messages || msgs).find((m) => m.body.startsWith('Kickoff is on Monday'));
  if (kick?.reply_count !== 2) throw new Error(`the thread: ${JSON.stringify(kick).slice(0, 300)}`);
  await prog.getByRole('group', { name: 'Shared drives from Google' }).locator('li', { hasText: 'Marketing' }).getByText('✓ 1 new file, 1 file updated, 1 file couldn’t be downloaded from Google (Lost.txt): tried again on the next run, 1 new member').waitFor({ timeout: 20000 }); // the shared drive: its new file, the one changed at Google, the new one Google wouldn't give (named; the rest came all the same), and Olivia who joined it there
  // The run verified itself when it finished: the shared drive is short the file Google wouldn't give.
  await prog.getByLabel('Verified against Google').getByText('1 short of what it has at Google: Marketing (2 of 3 files). Counted when the run finished').waitFor();
  // What Google wouldn't give, gathered in one line for the whole run.
  await prog.getByLabel('Still at Google').getByText('2 files didn’t come from Google in this run (Google wouldn’t give them, or there was no room here); everything else came. Bring what’s new since tries them again, and Download report (.csv) names them.').waitFor();
  // Verify the move, now: Bo's files are all here; the shared drive is short the one Google wouldn't give, by name.
  await card.getByRole('button', { name: 'Verify the move' }).click();
  const arrivedNow = card.getByRole('group', { name: 'What arrived' });
  await arrivedNow.locator('li', { hasText: 'Marketing (shared drive)' }).getByText(/2 of 3 files \(not here: Lost\.txt\), (\d) of \1 members$/).waitFor({ timeout: 20000 }); // (everyone in it at Google with an account here has it here)
  await arrivedNow.getByText(/^0 of 3 people and 1 of 1 shared drive has things at Google that aren’t here\./).waitFor();
  if (await arrivedNow.locator('li').count() !== 1) throw new Error(`who is short now: ${await arrivedNow.textContent()}`);
  // The verification is remembered: Ready to switch? has it as a line, with when and who is short.
  await card.getByRole('button', { name: 'Ready to switch?' }).click();
  await card.getByRole('group', { name: 'Before you switch' }).locator('li', { hasText: 'Verified against Google' }).getByText(/Verified \d{4}-\d\d-\d\d \d\d:\d\d UTC: 1 is short \(Marketing \(2 of 3 files\)\)\. Retry what’s missing brings just that again, and counts again by itself/).waitFor({ timeout: 20000 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/move-new-only.png`, fullPage: true });
  const top = (await api(page, 'GET', '/files')).body;
  const folders = (top.files || top).filter((x) => /^From Google/.test(x.name));
  if (folders.length !== 2) throw new Error(`From Google folders: ${folders.length}`);
  const names = [];
  for (const f of folders) { const l = (await api(page, 'GET', `/files?parent=${f.id}`)).body; names.push((l.files || l).map((x) => x.name).sort().join('|')); }
  if (names.sort().join(' / ') !== 'Archive|Plan of olivia@acme.com.docx|Shared with me at Google / Budget notes.txt') throw new Error(`what is in them: ${names.join(' / ')}`);
  // The outsider stopped sharing with her at Google since: her copies stay where they are, not in the bin.
  const bin = (await api(page, 'GET', '/files?view=trash')).body;
  if ((bin.files || bin).some((x) => /Price list|Terms/.test(x.name))) throw new Error('a copy of an outsider’s file went to the bin');
  const stillG = folders.find((f) => f.id); // (the first From Google folder holds it)
  let kept = false;
  for (const f of folders) { const l = (await api(page, 'GET', `/files?parent=${f.id}`)).body, s = (l.files || l).find((x) => x.name === 'Shared with me at Google'); if (s) { const inS = (await api(page, 'GET', `/files?parent=${s.id}`)).body; kept = (inS.files || inS).some((x) => x.name === 'Price list.txt'); } }
  if (!kept || !stillG) throw new Error('the copy of the outsider’s file is gone');
  // Her Plan here is now the newer one, with the one brought first kept as an earlier version.
  let plan = null;
  for (const f of folders) { const l = (await api(page, 'GET', `/files?parent=${f.id}`)).body; plan = plan || (l.files || l).find((x) => /^Plan of olivia/.test(x.name)); }
  const body = await page.evaluate(async (id) => (await fetch(`/api/files/${id}/raw`)).text(), plan.id);
  if (body !== 'docx bytes, second draft') throw new Error(`the Plan here: ${body.slice(0, 80)}`);
  const vs = (await api(page, 'GET', `/files/${plan.id}/versions`)).body;
  if ((vs.versions || vs).length < 1) throw new Error(`no earlier version kept: ${JSON.stringify(vs).slice(0, 200)}`);
  // Her Review is on the 10th now, once (moved, not added again).
  await page.goto(`${B}/calendar`);
  await page.getByText(/Revie/).first().waitFor({ timeout: 15000 });
  await page.screenshot({ path: `${SP}/shots/move-event-moved.png` });
  const evs = (await api(page, 'GET', `/events?from=${Date.parse('2026-12-01T00:00:00Z')}&to=${Date.parse('2026-12-31T00:00:00Z')}`)).body;
  const reviews = (evs.events || evs).filter((x) => /^Review for olivia/.test(x.title));
  if (reviews.length !== 1 || reviews[0].start !== Date.parse('2026-12-10T09:00:00Z')) throw new Error(`her Review: ${JSON.stringify(reviews.map((x) => [x.title, x.start]))}`);
  // It has no colour of its own at Google any more: none here.
  if (reviews[0].color) throw new Error(`its colour now: ${reviews[0].color}`);
  // At Google it now blocks the time and reminds 10 minutes before: the same here.
  if (reviews[0].show_as === 'free' || JSON.stringify(reviews[0].reminders) !== '[10]') throw new Error(`free/reminders now: ${JSON.stringify([reviews[0].show_as, reviews[0].reminders])}`);
  // It left the Harbour room at Google: the room is free of it here too.
  if ((reviews[0].rooms || []).length) throw new Error(`still in a room: ${JSON.stringify(reviews[0].rooms)}`);
  // Its guests are as at Google now: Kim says no, the agent is off it, Bo and the new partner are on it.
  const guestsNow = JSON.stringify((reviews[0].guests || []).map((x) => [x.email || x.username, x.status]).sort());
  if (guestsNow !== '[["bo@acme.com","needs"],["kim@acme.com","no"],["new@partner.example","yes"]]') throw new Error(`the guests now: ${guestsNow}`);
  await page.goto(`${B}/admin`);
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
  // Olivia, a member of the shared drive at Google now, has it in her shared drives here, with the newer Launch plan.
  const drives = (await api(page, 'GET', '/files?view=drives')).body;
  const mk = (drives.files || drives).find((x) => x.name === 'Marketing');
  if (!mk) throw new Error(`Marketing isn’t among her shared drives: ${JSON.stringify(drives).slice(0, 300)}`);
  const inMk = (await api(page, 'GET', `/files?parent=${mk.id}`)).body;
  const lp = (inMk.files || inMk).find((x) => x.name === 'Launch plan.txt');
  const lpText = await page.evaluate(async (id) => (await fetch(`/api/files/${id}/raw`)).text(), lp.id);
  if (lpText !== 'plan, second draft\n') throw new Error(`the Launch plan here: ${lpText}`);
  const lists = (await api(page, 'GET', '/tasks/lists')).body;
  if (JSON.stringify(lists).split('Launch checklist').length !== 2) throw new Error(`the task list came twice: ${JSON.stringify(lists).slice(0, 300)}`);
  // The task added to it at Google since is in the same list here, once, with the two that were there.
  const launch = (lists.lists || lists).find((l) => l.name === 'Launch checklist');
  const inList = (await api(page, 'GET', `/tasks/lists/${launch.id}/tasks`)).body;
  const titles = (inList.tasks || inList).map((t) => t.title).sort().join('|');
  if (titles !== 'Book the venue|Order the banner|Send invitations') throw new Error(`the list’s tasks: ${titles}`);
  more = false;
});
await step('Download report gives the run as a CSV: each person with what came, the shared drive, Chat and how it ended', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: 'Download report (.csv)' }).click()]);
  if (!/^move-from-google-\d{4}-\d\d-\d\d\.csv$/.test(dl.suggestedFilename())) throw new Error(`the file name: ${dl.suggestedFilename()}`);
  const fs = await import('node:fs');
  const text = fs.readFileSync(await dl.path(), 'utf8');
  for (const want of ['Kind,Name,Email,Result,What came,Problems', 'Person,Olivia Owner,olivia@acme.com,Brought over,"1 new file, 1 file updated', 'Person,Kim Park,kim@acme.com,Brought over,"no new files, 1 file updated, 1 event updated, 1 event made private (as at Google), 1 contact updated",', 'Shared drive,Marketing,,Brought over,"1 new file, 1 file updated, 1 file couldn’t be downloaded from Google (Lost.txt): tried again on the next run, 1 new member",', 'Chat,Google Chat history,,Brought over,', 'Verified,What is at Google against what is here,,Short,', 'files in shared drives, 1 of 1 groups (3 of 3 members), ', ' rooms, 2 of 2 Chat conversations; verified 20', ',Marketing (2 of 3 files)', 'Still at Google,2 files that didn’t come,,Not brought,,Plan B of bo@acme.com.docx (Bo Lind); Lost.txt (Marketing). Bring what’s new since tries them again', 'Shared outside,Marketing,kim@acme.com,Not shared outside here,,At Google: client@elsewhere.example (view)', 'Shared outside,Launch plan.txt,kim@acme.com,Not shared outside here,,At Google: anyone with the link (view)', 'Shared outside,Plan of olivia@acme.com.docx,olivia@acme.com,Not shared outside here,,At Google: anyone with the link (view); agency@elsewhere.example (edit)', 'Run,The whole run,,Finished,']) {
    if (!text.includes(want)) throw new Error(`not in the report: ${want}\n${text.slice(0, 900)}`);
  }
  if (text.charCodeAt(0) !== 0xfeff) throw new Error('no byte-order mark (Excel would misread names with accents)');
  await card.getByRole('button', { name: 'Download report (.csv)' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/move-report.png` });
});
await step('a file deleted at Google since goes to the bin here on the next run, where it can be put back', async () => {
  // (Budget notes.txt isn't in Olivia's Google Drive any more)
  await card.getByRole('button', { name: 'Bring what’s new since' }).click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.locator('li', { hasText: 'Olivia' }).getByText(/1 file moved to the bin \(gone at Google\)/).waitFor({ timeout: 30000 });
  await prog.getByText(/3 of 3 done/).waitFor({ timeout: 30000 });
  // The shared drive too: Launch budget.txt isn't in it at Google any more.
  await prog.getByRole('group', { name: 'Shared drives from Google' }).locator('li', { hasText: 'Marketing' }).getByText('✓ 1 file moved to the bin (gone at Google)').waitFor({ timeout: 20000 });
  await prog.locator('li', { hasText: 'Olivia' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/move-binned.png` });
  const bin = (await api(page, 'GET', '/files?view=trash')).body;
  if (!(bin.files || bin).some((x) => x.name === 'Budget notes.txt')) throw new Error(`not in the bin: ${JSON.stringify(bin).slice(0, 300)}`);
  const top = (await api(page, 'GET', '/files')).body;
  let plans = 0;
  for (const f of (top.files || top).filter((x) => /^From Google/.test(x.name))) { const l = (await api(page, 'GET', `/files?parent=${f.id}`)).body; plans += (l.files || l).filter((x) => /^Plan of olivia/.test(x.name)).length; }
  if (plans !== 1) throw new Error(`her Plan, still at Google, should stay: ${plans}`);
});
await step('without the scopes for rooms and Gmail settings the rest still comes, and the card says which to add', async () => {
  noOptional = true;
  await card.getByRole('button', { name: 'Bring what’s new since' }).click();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByText(/Meeting rooms weren’t brought\. .*admin\.directory\.resource\.calendar\.readonly/).waitFor({ timeout: 30000 });
  await prog.getByText(/Email signatures, vacation replies and mail filters weren’t brought\. .*gmail\.settings\.basic/).waitFor({ timeout: 30000 });
  await prog.getByText(/3 of 3 done/).waitFor({ timeout: 30000 });
  noOptional = false;
  await axe(page, 'left-out');
});
await step('Bring what’s new every night can be turned on, stays on after a reload, and can be turned off', async () => {
  const box = card.getByLabel(/Bring what’s new every night/);
  await box.click(); // (it shows ticked once the server has said so)
  await page.getByText('What’s new at Google will be brought over every night').waitFor();
  await page.reload();
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
  if (!(await box.isChecked())) throw new Error('not kept after a reload');
  await axe(page, 'nightly');
  await box.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/move-nightly.png` });
  const log = (await api(page, 'GET', '/orgs/current/migration/google')).body;
  if (log.nightly !== true) throw new Error(`what the server says: ${JSON.stringify(log).slice(0, 200)}`);
  await box.click();
  await page.getByText('Not every night any more').waitFor();
});
await step('Retry what’s missing brings again only who the verification found short, not everyone', async () => {
  more = true; // (the shared drive has a file Google won't give, again)
  const st = async () => (await api(page, 'GET', '/orgs/current/migration/google')).body.run?.status;
  for (let i = 0; i < 60 && (await st()) === 'running'; i++) await page.waitForTimeout(500); // (the run before has finished)
  await page.reload();
  await page.getByRole('tab', { name: 'Moving here' }).or(page.getByRole('button', { name: 'Moving here' })).first().click();
  await card.getByText('One click does all of it').waitFor({ timeout: 15000 });
  await card.getByRole('button', { name: 'Verify the move' }).click({ timeout: 10000 }).catch(async (e) => { throw new Error(`${e.message.slice(0, 200)} :: ${(await card.textContent()).slice(0, 1200)}`); });
  await card.getByRole('group', { name: 'What arrived' }).locator('li', { hasText: 'Marketing (shared drive)' }).getByText(/not here: .*Lost\.txt/).waitFor({ timeout: 30000 }).catch(async (e) => { throw new Error(`what arrived: ${(await card.getByRole('group', { name: 'What arrived' }).textContent().catch(() => 'no such group')).slice(0, 1500)}`); });
  await card.getByRole('button', { name: 'Retry what’s missing' }).click();
  await page.getByText('Bringing again only what was found short').waitFor();
  const prog = card.getByRole('status', { name: 'Bringing everyone over' });
  await prog.getByText(/2 skipped \(not short\).*finished/).waitFor({ timeout: 40000 });
  // The retry's own count listed only Olivia and the shared drives again; Kim and Bo keep the counts remembered.
  await prog.getByLabel('Verified against Google').getByText(/Only who was brought again was counted anew at Google; the other 2 as counted before\./).waitFor({ timeout: 30000 });
  await prog.getByRole('group', { name: 'Shared drives from Google' }).locator('li', { hasText: 'Marketing' }).getByText(/Lost\.txt/).waitFor({ timeout: 20000 });
  const now = (await api(page, 'GET', '/orgs/current/migration/google')).body.run;
  const went = now.people.filter((p) => p.status !== 'skipped').map((p) => p.email);
  if (JSON.stringify(went) !== '["olivia@acme.com"]') // (the one person short of a file by now; Kim and Bo are skipped)
    throw new Error(`who was brought again: ${JSON.stringify(went)}`);
  if (now.drives?.[0]?.status !== 'done' || now.groups || now.chat) throw new Error(`the rest of the run: ${JSON.stringify([now.drives, now.groups, now.chat]).slice(0, 300)}`);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/shots/move-retry.png`, fullPage: true });
  await axe(page, 'retry');
  more = false;
});
g.close();
if (errors.length) { failed++; console.log('FAIL console errors', errors.slice(0, 5).join(' | ')); }
console.log(failed ? `FAILED ${failed}` : 'ALL PASSED');
await browser.close();
process.exit(failed ? 1 : 0);
