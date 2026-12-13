import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventToIcs, calendarIcs, personToVcard, chatMessageText, chatMentions, googleContactPhoto, googleWorkLocations, googleDriveItems, exportLink } from '../src/migrate/googleapi.js';
import { parseIcsEvent } from '../src/ics.js';
import { contactsFromFile } from '../src/contactfiles.js';

test('a repeating event’s occurrences changed or deleted on their own at Google come with the series', () => {
  const series = { id: 's1', summary: 'Standup', updated: '2026-01-01T00:00:00Z', start: { dateTime: '2026-12-07T09:00:00Z', timeZone: 'Europe/London' }, end: { dateTime: '2026-12-07T09:15:00Z', timeZone: 'Europe/London' }, recurrence: ['RRULE:FREQ=DAILY;COUNT=5'] };
  const moved = { id: 's1_20261208T090000Z', recurringEventId: 's1', originalStartTime: { dateTime: '2026-12-08T09:00:00Z', timeZone: 'Europe/London' }, summary: 'Standup (late)', start: { dateTime: '2026-12-08T11:00:00Z' }, end: { dateTime: '2026-12-08T11:15:00Z' } };
  const gone = { id: 's1_20261209T090000Z', recurringEventId: 's1', originalStartTime: { dateTime: '2026-12-09T09:00:00Z' }, status: 'cancelled' };
  const e = parseIcsEvent(calendarIcs([moved, series, gone]), { tz: 'UTC' });
  assert.equal(e.uid, 's1@google.com');
  assert.equal(e.title, 'Standup');
  assert.deepEqual(e.overrides.map((o) => [o.recurrenceId, !!o.cancelled, o.cancelled ? null : o.title, o.cancelled ? null : o.start]),
    [[Date.UTC(2026, 11, 8, 9), false, 'Standup (late)', Date.UTC(2026, 11, 8, 11)], [Date.UTC(2026, 11, 9, 9), true, null, null]]);
  // All-day ones the same way, by their day.
  const days = parseIcsEvent(calendarIcs([{ id: 'r1', summary: 'On call', start: { date: '2026-12-07' }, end: { date: '2026-12-08' }, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'] },
    { id: 'r1_20261214', recurringEventId: 'r1', originalStartTime: { date: '2026-12-14' }, summary: 'On call: Kim', start: { date: '2026-12-15' }, end: { date: '2026-12-16' } },
    { id: 'r1_20261221', recurringEventId: 'r1', originalStartTime: { date: '2026-12-21' }, status: 'cancelled' }]), { tz: 'UTC' });
  assert.deepEqual(days.overrides.map((o) => [o.recurrenceId, !!o.cancelled, o.cancelled ? null : o.start]), [[Date.UTC(2026, 11, 14), false, Date.UTC(2026, 11, 15)], [Date.UTC(2026, 11, 21), true, null]]);
  // Working locations and birthdays Google makes from contacts aren't events: left out.
  for (const eventType of ['workingLocation', 'birthday']) assert.equal(eventToIcs({ id: 'w', eventType, summary: 'Home', start: { date: '2026-12-07' }, end: { date: '2026-12-08' } }), null);
  // A cancelled event that isn't an occurrence is still left out.
  assert.equal(eventToIcs({ id: 'x', status: 'cancelled' }), null);
});

test('Google Calendar events become calendar entries: timed, all-day, repeating, cancelled left out', () => {
  const timed = eventToIcs({ id: 'a1', iCalUID: 'a1@google.com', summary: 'Board, Q4', location: 'Room 2', description: 'Agenda<br>1. Budget', start: { dateTime: '2026-12-03T09:00:00+08:00' }, end: { dateTime: '2026-12-03T10:00:00+08:00' } });
  const e = parseIcsEvent(timed, { tz: 'UTC' });
  assert.equal(e.title, 'Board, Q4');
  assert.equal(e.start, Date.UTC(2026, 11, 3, 1));
  assert.equal(e.location, 'Room 2');
  assert.match(e.description, /Agenda\n1\. Budget/);
  assert.equal(e.uid, 'a1@google.com');
  const allDay = parseIcsEvent(eventToIcs({ id: 'b', summary: 'Holiday', start: { date: '2026-12-25' }, end: { date: '2026-12-26' } }), { tz: 'UTC' });
  assert.equal(!!allDay.all_day, true);
  const rep = parseIcsEvent(eventToIcs({ id: 'c', summary: 'Standup', start: { dateTime: '2026-12-07T09:00:00+01:00', timeZone: 'Europe/Berlin' }, end: { dateTime: '2026-12-07T09:15:00+01:00', timeZone: 'Europe/Berlin' }, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'] }), { tz: 'UTC' });
  assert.equal(rep.rrule.freq, 'weekly');
  assert.equal(rep.start, Date.UTC(2026, 11, 7, 8));
  assert.equal(eventToIcs({ id: 'd', status: 'cancelled', start: { date: '2026-01-01' }, end: { date: '2026-01-02' } }), null);
  // Private, "free" and the reminders set on the event are kept; the calendar's default reminders aren't made up.
  const priv = parseIcsEvent(eventToIcs({ id: 'p', summary: 'Doctor', visibility: 'private', transparency: 'transparent', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }, { method: 'email', minutes: 1440 }, { method: 'popup', minutes: 30 }] }, start: { dateTime: '2026-12-07T09:00:00Z' }, end: { dateTime: '2026-12-07T10:00:00Z' } }));
  assert.deepEqual([priv.private, priv.show_as, priv.reminders], [1, 'free', [30, 1440]]);
  const plainEv = parseIcsEvent(eventToIcs({ id: 'q', summary: 'Open', visibility: 'default', reminders: { useDefault: true }, start: { dateTime: '2026-12-07T09:00:00Z' }, end: { dateTime: '2026-12-07T10:00:00Z' } }));
  assert.deepEqual([plainEv.private, plainEv.show_as, plainEv.reminders?.length || 0], [0, null, 0]);
  const cal = calendarIcs([{ id: 'x', summary: 'X', start: { date: '2026-01-01' }, end: { date: '2026-01-02' } }, { status: 'cancelled' }]);
  assert.equal((cal.match(/BEGIN:VEVENT/g) || []).length, 1);
});

test('an event’s video call (Google Meet or another) is kept as a link at the end of its description', () => {
  const ev = { id: 'v1', summary: 'Sync', start: { dateTime: '2026-12-03T09:00:00Z' }, end: { dateTime: '2026-12-03T10:00:00Z' } };
  const about = (e) => parseIcsEvent(eventToIcs({ ...ev, ...e }), { tz: 'UTC' }).description || null;
  assert.equal(about({ hangoutLink: 'https://meet.google.com/abc-defg-hij' }), 'Video call: https://meet.google.com/abc-defg-hij');
  assert.equal(about({ description: 'Agenda<br>1. Budget', hangoutLink: 'https://meet.google.com/abc-defg-hij' }), 'Agenda\n1. Budget\n\nVideo call: https://meet.google.com/abc-defg-hij');
  // Another service's call added to the event; the phone entry isn't a link to join by.
  assert.equal(about({ conferenceData: { entryPoints: [{ entryPointType: 'phone', uri: 'tel:+15550100' }, { entryPointType: 'video', uri: 'https://calls.example/j/123' }] } }), 'Video call: https://calls.example/j/123');
  // Already written in the description or the place: not said twice. Not a web link: left out.
  assert.equal(about({ description: 'Join https://meet.google.com/abc-defg-hij', hangoutLink: 'https://meet.google.com/abc-defg-hij' }), 'Join https://meet.google.com/abc-defg-hij');
  assert.equal(about({ location: 'https://meet.google.com/abc-defg-hij', hangoutLink: 'https://meet.google.com/abc-defg-hij' }), null);
  assert.equal(about({ hangoutLink: 'javascript:alert(1)' }), null);
  assert.equal(about({ conferenceData: { entryPoints: 'x' } }), null);
});

test('what was attached to a Chat message is said under it: a Drive file by its link, an upload by its name', () => {
  assert.equal(chatMessageText({ text: 'Here' }), 'Here');
  assert.equal(chatMessageText({ text: 'Here', attachment: [{ contentName: 'Plan', driveDataRef: { driveFileId: 'abc-1_2' } }] }), 'Here\nPlan: https://drive.google.com/file/d/abc-1_2/view');
  assert.equal(chatMessageText({ attachment: [{ contentName: 'photo\n.png', attachmentDataRef: { resourceName: 'r' } }, { driveDataRef: { driveFileId: 'x y' } }] }), '[Attachment: photo .png]\n[Attachment: file]');
  assert.equal(chatMessageText({ text: 'x', attachment: 'no' }), 'x');
  assert.equal(chatMessageText(null), '');
});

test('people mentioned in a Chat message are mentioned here by their address, when they have an account', () => {
  const who = (g) => ({ 'users/1': 'kim@acme.com', 'users/2': 'bo@acme.com' }[g] || null);
  const at = (startIndex, length, user) => ({ type: 'USER_MENTION', startIndex, length, userMention: { user: { name: user } } });
  const m = { text: '@Kim Park and @Bo Lind, see @Chris Client', annotations: [at(0, 9, 'users/1'), at(14, 8, 'users/2'), at(28, 13, 'users/9'), { type: 'SLASH_COMMAND', startIndex: 0, length: 3 }] };
  assert.equal(chatMentions(m, who), '@kim@acme.com and @bo@acme.com, see @Chris Client');
  assert.equal(chatMessageText({ ...m, attachment: [{ contentName: 'a.png', attachmentDataRef: { resourceName: 'r' } }] }, { mention: who }), '@kim@acme.com and @bo@acme.com, see @Chris Client\n[Attachment: a.png]');
  assert.equal(chatMentions(m, null), m.text);
  // A place that isn't a mention in the text, one past the end, and ones that overlap: left as written.
  assert.equal(chatMentions({ text: 'Hi Kim Park', annotations: [at(3, 8, 'users/1')] }, who), 'Hi Kim Park');
  assert.equal(chatMentions({ text: '@Kim', annotations: [at(0, 40, 'users/1')] }, who), '@kim@acme.com');
  assert.equal(chatMentions({ text: '@Kim Park', annotations: [at(0, 9, 'users/1'), at(0, 4, 'users/2')] }, who), '@kim@acme.com');
  assert.equal(chatMentions({ text: '@Kim', annotations: 'x' }, who), '@Kim');
});

test('Google contacts become contacts', () => {
  const card = personToVcard({ resourceName: 'people/c123', names: [{ displayName: 'Grace Hopper', givenName: 'Grace', familyName: 'Hopper' }], emailAddresses: [{ value: 'grace@navy.mil', type: 'work' }, { value: 'grace@home.example' }],
    phoneNumbers: [{ value: '+1 555 0100', type: 'mobile' }], organizations: [{ name: 'US Navy', title: 'Rear Admiral' }], birthdays: [{ date: { year: 1906, month: 12, day: 9 } }], biographies: [{ value: 'COBOL' }] });
  const [c] = contactsFromFile(card).contacts;
  assert.equal(c.name, 'Grace Hopper');
  assert.equal(c.email, 'grace@navy.mil');
  assert.equal(c.company, 'US Navy');
  assert.equal(c.title, 'Rear Admiral');
  assert.equal(c.birthday, '1906-12-09');
  assert.equal(c.notes, 'COBOL');
  assert.ok(c.more_emails?.length >= 1 || JSON.stringify(c).includes('grace@home.example'));
  assert.equal(personToVcard({ resourceName: 'people/x' }), null, 'nothing to call them');
  // Related people come with them.
  const [r] = contactsFromFile(personToVcard({ names: [{ displayName: 'Ada Byron' }], relations: [{ person: 'William King', type: 'spouse', formattedType: 'Spouse' }, { person: 'Mary Somerville', type: 'friend' }] })).contacts;
  assert.deepEqual(r.related, [{ label: 'Spouse', name: 'William King' }, { label: 'Friend', name: 'Mary Somerville' }]);
});

test('Google saying "slow down" is waited out and tried again; a real refusal is not', async () => {
  const http = await import('node:http');
  const { googleFetch, googleWaits, googleTaskLists } = await import('../src/migrate/googleapi.js');
  const hits = {}, waits = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const n = hits[u.pathname] = (hits[u.pathname] || 0) + 1;
    const send = (code, body, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/tasks/v1/users/@me/lists') return n < 3 ? send(429, { error: { message: 'Quota exceeded' } }, n === 1 ? { 'retry-after': '7' } : {}) : send(200, { items: [{ id: 'L', title: 'List' }] });
    if (u.pathname === '/tasks/v1/lists/L/tasks') return n < 2 ? send(503, {}) : send(200, { items: [{ id: 't', title: 'Task' }] });
    if (u.pathname === '/fast') return n < 2 ? send(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }], message: 'User Rate Limit Exceeded' } }) : send(200, { ok: true });
    if (u.pathname === '/off') return send(403, { error: { message: 'Google Tasks API has not been used in project 1 before or it is disabled', status: 'PERMISSION_DENIED' } });
    if (u.pathname === '/denied') return send(403, { error: { message: 'The caller does not have permission' } });
    if (u.pathname === '/always') return send(429, {});
    return send(404, {});
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const real = { ...googleWaits };
  googleWaits.pause = async (ms) => { waits.push(ms); };
  process.env.GOOGLE_TASKS_URL = base;
  try {
    // Through a real reader: the list came on the third try (waiting what Google asked, then a second or so), its tasks on the second.
    assert.deepEqual(await googleTaskLists('tok'), { items: [{ id: 'L', title: 'List', items: [{ id: 't', title: 'Task' }] }] });
    assert.deepEqual([hits['/tasks/v1/users/@me/lists'], hits['/tasks/v1/lists/L/tasks']], [3, 2]);
    assert.equal(waits[0], 7000);
    assert.ok(waits[1] >= 2000 && waits[1] < 2500 && waits[2] >= 1000 && waits[2] < 1500, String(waits));
    // Drive's "too fast" comes as a 403: tried again. An API that is off, or no permission, is answered at once.
    assert.equal((await googleFetch(`${base}/fast`)).status, 200);
    assert.equal((await googleFetch(`${base}/off`)).status, 403);
    assert.equal((await googleFetch(`${base}/denied`)).status, 403);
    assert.deepEqual([hits['/fast'], hits['/off'], hits['/denied']], [2, 1, 1]);
    // It gives up after five tries, with Google's answer.
    assert.equal((await googleFetch(`${base}/always`)).status, 429);
    assert.equal(hits['/always'], 5);
  } finally { Object.assign(googleWaits, real); delete process.env.GOOGLE_TASKS_URL; srv.close(); }
});

test('a contact’s photo is only fetched from Google’s picture servers, and never the letter Google draws', async () => {
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = async (u) => { asked.push(String(u)); return new Response(Buffer.from('pic'), { status: 200 }); };
  try {
    assert.equal(await googleContactPhoto({ photos: [{ url: 'https://lh3.googleusercontent.com/a/letter=s100', default: true }] }), null);
    assert.equal(await googleContactPhoto({ photos: [{ url: 'https://evil.example.com/p.png' }] }), null);
    assert.equal(await googleContactPhoto({ photos: [{ url: 'http://lh3.googleusercontent.com/p' }] }), null);
    assert.equal(await googleContactPhoto({}), null);
    assert.deepEqual(asked, []);
    assert.equal(String(await googleContactPhoto({ photos: [{ url: 'https://lh3.googleusercontent.com/contacts/abc=s100' }] })), 'pic');
    assert.deepEqual(asked, ['https://lh3.googleusercontent.com/contacts/abc=s256']);
    assert.equal(await googleContactPhoto({ photos: [{ url: 'https://lh3.googleusercontent.com/contacts/abc' }] }, { max: 2 }), null); // (too big)
  } finally { globalThis.fetch = real; }
});

test('working locations on a Google calendar: the usual week from weekly entries, and the whole days ahead', () => {
  const wl = (type, start, end, more = {}) => ({ eventType: 'workingLocation', workingLocationProperties: { type, ...more.props }, start: { date: start }, end: { date: end }, ...more });
  const got = googleWorkLocations([
    wl('homeOffice', '2026-01-05', '2026-01-06', { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,FR'] }),
    wl('officeLocation', '2026-01-06', '2026-01-07', { recurrence: ['RRULE:FREQ=WEEKLY'], props: { officeLocation: { label: 'HQ' } } }), // (a Tuesday)
    wl('homeOffice', '2026-01-07', '2026-01-08', { recurrence: ['RRULE:FREQ=WEEKLY;UNTIL=20260201'] }), // ended
    wl('homeOffice', '2026-01-08', '2026-01-09', { recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2'] }), // every other week: can't be said
    wl('customLocation', '2026-12-14', '2026-12-16', { props: { customLocation: { label: ' Client site ' } } }),
    wl('homeOffice', '2026-12-01', '2026-12-02'), // past
    wl('officeLocation', '2028-12-01', '2028-12-02'), // too far ahead
    wl('homeOffice', '2026-12-17', '2026-12-18', { status: 'cancelled' }),
    { eventType: 'workingLocation', workingLocationProperties: { type: 'homeOffice' }, start: { dateTime: '2026-12-18T09:00:00Z' }, end: { dateTime: '2026-12-18T12:00:00Z' } }, // part of a day
    { eventType: 'default', start: { date: '2026-12-19' }, end: { date: '2026-12-20' } },
  ], '2026-12-13');
  assert.deepEqual(got, { week: { 1: 'home', 5: 'home', 2: 'office' }, days: [{ date: '2026-12-14', place: 'other', label: 'Client site' }, { date: '2026-12-15', place: 'other', label: 'Client site' }] });
  assert.deepEqual(googleWorkLocations(null), { week: {}, days: [] });
});

test('a Google Doc too big for Google’s export (over 10 MB) is downloaded from its own export address instead', async () => {
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  // Only Google's own addresses are asked (the person's token goes with the request).
  assert.equal(exportLink({ exportLinks: { [DOCX]: 'https://docs.google.com/feeds/download/documents/export/Export?id=d1&exportFormat=docx' } }, DOCX), 'https://docs.google.com/feeds/download/documents/export/Export?id=d1&exportFormat=docx');
  for (const bad of ['https://evil.example.com/x', 'http://docs.google.com/x', 'https://docs.google.com.evil.example/x', '', undefined]) assert.equal(exportLink({ exportLinks: { [DOCX]: bad } }, DOCX), null);
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    const url = new URL(String(u));
    asked.push(`${url.hostname}${url.pathname}`);
    assert.equal(init.headers.authorization, 'Bearer tok');
    if (url.pathname === '/drive/v3/files') return Response.json(url.searchParams.get('q').startsWith("'root'") ? { files: [
      { id: 'big', name: 'Handbook', mimeType: 'application/vnd.google-apps.document', exportLinks: { [DOCX]: 'https://docs.google.com/feeds/download/documents/export/Export?id=big&exportFormat=docx' } },
      { id: 'big2', name: 'No way round', mimeType: 'application/vnd.google-apps.document' }] } : { files: [] });
    if (url.pathname.endsWith('/export')) return Response.json({ error: { message: 'This file is too large to be exported.', errors: [{ reason: 'exportSizeLimitExceeded' }] } }, { status: 403 });
    if (url.hostname === 'docs.google.com') return new Response('the whole handbook');
    return new Response('', { status: 404 });
  };
  try {
    const items = await googleDriveItems('tok');
    assert.deepEqual(items.map((x) => x.path), ['Handbook.docx', 'No way round.docx']);
    const read = async (x) => { let s = ''; for await (const c of x.stream()) s += c; return s; };
    assert.equal(await read(items[0]), 'the whole handbook');
    assert.deepEqual(asked.slice(-2), ['www.googleapis.com/drive/v3/files/big/export', 'docs.google.com/feeds/download/documents/export/Export']);
    await assert.rejects(read(items[1]), /Couldn’t download No way round\.docx \(403\)/); // (no address for it: said as before)
  } finally { globalThis.fetch = real; }
});
