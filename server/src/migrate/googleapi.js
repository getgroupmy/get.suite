// Google Calendar and Google Contacts read through Google's APIs (with the access a person gives when
// they sign in at Google: googleimport.js), turned into an .ics and a vCard for the usual imports.
const API = () => (process.env.GOOGLE_API_URL || 'https://www.googleapis.com').replace(/\/$/, '');
const PEOPLE = () => (process.env.GOOGLE_PEOPLE_URL || 'https://people.googleapis.com').replace(/\/$/, '');
const FORMS = () => (process.env.GOOGLE_FORMS_URL || 'https://forms.googleapis.com').replace(/\/$/, '');
const KEEP = () => (process.env.GOOGLE_KEEP_URL || 'https://keep.googleapis.com').replace(/\/$/, '');
const TASKS = () => (process.env.GOOGLE_TASKS_URL || 'https://tasks.googleapis.com').replace(/\/$/, '');
const GMAIL = () => (process.env.GOOGLE_GMAIL_URL || 'https://gmail.googleapis.com').replace(/\/$/, '');
const CHAT = () => (process.env.GOOGLE_CHAT_URL || 'https://chat.googleapis.com').replace(/\/$/, '');

import { fieldsToLines } from '../contactfields.js';

const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
/** "2026-12-03T09:00:00+08:00" → "20261203T010000Z"; "2026-12-03" → "20261203". */
const icsTime = (t) => (t.date ? t.date.replace(/-/g, '') : new Date(t.dateTime).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''));

/** One Google Calendar event (API JSON) as a VEVENT, or null for cancelled ones. */
// The colours an event can be given at Google (its colorId), as they look there.
const EVENT_COLORS = { 1: '#7986cb', 2: '#33b679', 3: '#8e24aa', 4: '#e67c73', 5: '#f6bf26', 6: '#f4511e', 7: '#039be5', 8: '#616161', 9: '#3f51b5', 10: '#0b8043', 11: '#d50000' };
/** What kind of event it is here: 'ooo' (out of office at Google), 'focus' (focus time), or null for an ordinary one. */
export const googleEventKind = (e) => ({ outOfOffice: 'ooo', focusTime: 'focus' })[e?.eventType] || null;
/** The colour an event was given at Google ('#rrggbb'), or null when it just has its calendar's. */
export const googleEventColor = (e) => EVENT_COLORS[e?.colorId] || null;
/** The link of the video call on a Google Calendar event (Meet's, or the conference's video entry), or null. */
export function googleVideoCall(e) {
  const link = e?.hangoutLink || (Array.isArray(e?.conferenceData?.entryPoints) ? e.conferenceData.entryPoints.find((p) => p?.entryPointType === 'video')?.uri : null);
  return typeof link === 'string' && /^https:\/\/[^\s<>"]{4,300}$/.test(link) ? link : null;
}

/**
 * Where they said they work, from the working-location entries on their Google calendar: the usual week (an entry
 * repeating every week with no end: { weekday 0..6: place }) and particular whole days from `today` (YYYY-MM-DD) on,
 * up to a year ahead: [{ date, place, label }]. A place is home, office or other. Part-day entries are left out.
 */
export function googleWorkLocations(events, today = new Date().toISOString().slice(0, 10)) {
  const PLACE = { homeOffice: 'home', officeLocation: 'office', customLocation: 'other' }, DOW = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const DAY = /^\d{4}-\d{2}-\d{2}$/, week = {}, days = new Map();
  const last = new Date(`${today}T12:00:00Z`); last.setUTCDate(last.getUTCDate() + 366);
  const until = last.toISOString().slice(0, 10);
  for (const e of events || []) {
    if (e?.eventType !== 'workingLocation' || e.status === 'cancelled') continue;
    const p = e.workingLocationProperties || {}, place = PLACE[p.type];
    if (!place || !DAY.test(e.start?.date || '') || !DAY.test(e.end?.date || '')) continue;
    const label = place === 'home' ? null : String(p.officeLocation?.label || p.customLocation?.label || '').trim().slice(0, 60) || null;
    const rule = (Array.isArray(e.recurrence) ? e.recurrence : []).map(String).find((r) => /^RRULE:/i.test(r));
    if (rule) {
      const part = Object.fromEntries(rule.replace(/^RRULE:/i, '').split(';').map((x) => x.toUpperCase().split('=')));
      if (part.FREQ !== 'WEEKLY' || part.COUNT || (part.INTERVAL && part.INTERVAL !== '1') || (part.UNTIL && part.UNTIL.slice(0, 8) < today.replace(/-/g, ''))) continue;
      const on = part.BYDAY ? part.BYDAY.split(',').map((d) => DOW[d]).filter((d) => d !== undefined) : [new Date(`${e.start.date}T12:00:00Z`).getUTCDay()];
      for (const d of on) week[d] = place;
      continue;
    }
    const d = new Date(`${e.start.date}T12:00:00Z`);
    for (let i = 0; i < 62 && d.toISOString().slice(0, 10) < e.end.date; i++, d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10);
      if (date >= today && date <= until) days.set(date, { date, place, label });
    }
  }
  return { week, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

export function eventToIcs(e) {
  // One occurrence of a repeating event changed on its own at Google (moved, renamed) or deleted there: Google lists
  // it apart, pointing at the series (recurringEventId) and at when it would have been (originalStartTime). It goes
  // with the series, under its id, as that occurrence (RECURRENCE-ID): changed the same way here, or left out.
  // Where someone works that day (home, the office) and birthdays Google makes from contacts are entries Google
  // draws on the calendar, not events of theirs: left out.
  if (e?.eventType === 'workingLocation' || e?.eventType === 'birthday') return null;
  const once = e?.recurringEventId && (e.originalStartTime?.date || e.originalStartTime?.dateTime) ? e.originalStartTime : null;
  const uid = e && (e.iCalUID || `${once ? e.recurringEventId : e.id}@google.com`);
  const rid = once && (once.date ? `RECURRENCE-ID;VALUE=DATE:${icsTime(once)}` : `RECURRENCE-ID:${icsTime(once)}`);
  if (once && e.status === 'cancelled') {
    return ['BEGIN:VEVENT', `UID:${uid}`, rid, 'SUMMARY:(deleted)', once.date ? `DTSTART;VALUE=DATE:${icsTime(once)}` : `DTSTART:${icsTime(once)}`, once.date ? `DTEND;VALUE=DATE:${icsTime(once)}` : `DTEND:${icsTime(once)}`, 'STATUS:CANCELLED', 'END:VEVENT'].join('\r\n');
  }
  if (!e || e.status === 'cancelled' || !e.start || !e.end) return null;
  const allDay = !!e.start.date;
  const lines = ['BEGIN:VEVENT', `UID:${uid}`, ...(rid ? [rid] : []), `SUMMARY:${esc(e.summary || '(No title)')}`,
    allDay ? `DTSTART;VALUE=DATE:${icsTime(e.start)}` : e.start.timeZone ? `DTSTART;TZID=${e.start.timeZone}:${localIcs(e.start)}` : `DTSTART:${icsTime(e.start)}`,
    allDay ? `DTEND;VALUE=DATE:${icsTime(e.end)}` : e.end.timeZone ? `DTEND;TZID=${e.end.timeZone}:${localIcs(e.end)}` : `DTEND:${icsTime(e.end)}`];
  if (e.location) lines.push(`LOCATION:${esc(e.location)}`);
  // The video call it had (Google Meet, or another service added to the event) isn't a field here: its link is
  // kept at the end of the description, so people can still join the call until meetings are set up here.
  const call = googleVideoCall(e);
  let about = e.description ? String(e.description).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '') : '';
  if (call && !about.includes(call) && !String(e.location || '').includes(call)) about = `${about}${about ? '\n\n' : ''}Video call: ${call}`;
  if (about) lines.push(`DESCRIPTION:${esc(about)}`);
  for (const r of e.recurrence || []) if (/^(RRULE|EXDATE|RDATE)[:;]/.test(r)) lines.push(r);
  // Private there is private here; "free" there doesn't block the time here; the reminders they set on it are kept.
  if (e.visibility === 'private' || e.visibility === 'confidential') lines.push('CLASS:PRIVATE');
  if (e.transparency === 'transparent') lines.push('TRANSP:TRANSPARENT');
  if (googleEventColor(e)) lines.push(`X-WORKSPACE-COLOR:${googleEventColor(e)}`);
  if (e.reminders && e.reminders.useDefault === false) {
    for (const m of [...new Set((e.reminders.overrides || []).map((o) => Number(o?.minutes)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 40320))].slice(0, 5)) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', `TRIGGER:-PT${m}M`, 'END:VALARM');
  }
  lines.push('END:VEVENT');
  return lines.join('\r\n');
}
/** A repeating event's start written in its own zone (so repeats keep their time across clock changes). */
function localIcs(t) {
  const d = new Date(t.dateTime);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: t.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}`;
}
export const calendarIcs = (events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Workspace//Google import//EN', ...events.map(eventToIcs).filter(Boolean), 'END:VCALENDAR'].join('\r\n');

/** One Google contact (People API JSON) as a vCard, or null when it has no name, address or number. */
export function personToVcard(p) {
  const name = p.names?.[0]?.displayName || p.organizations?.[0]?.name || p.emailAddresses?.[0]?.value;
  if (!name) return null;
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${esc(name)}`];
  const n = p.names?.[0];
  if (n) lines.push(`N:${esc(n.familyName || '')};${esc(n.givenName || '')};;;`);
  for (const e of p.emailAddresses || []) if (e.value) lines.push(`EMAIL;TYPE=${String(e.type || 'other').toUpperCase()}:${e.value}`);
  for (const t of p.phoneNumbers || []) if (t.value) lines.push(`TEL;TYPE=${String(t.type || 'other').toUpperCase()}:${t.value}`);
  const o = p.organizations?.[0];
  if (o?.name) lines.push(`ORG:${esc(o.name)}`);
  if (o?.title) lines.push(`TITLE:${esc(o.title)}`);
  const a = p.addresses?.[0];
  if (a?.formattedValue) lines.push(`ADR;TYPE=${String(a.type || 'home').toUpperCase()}:;;${esc(a.formattedValue.replace(/\n/g, ', '))};;;;`);
  const b = p.birthdays?.find((x) => x.date?.month && x.date?.day)?.date;
  if (b) lines.push(`BDAY:${b.year ? String(b.year).padStart(4, '0') : '--'}${String(b.month).padStart(2, '0')}${String(b.day).padStart(2, '0')}`);
  if (p.biographies?.[0]?.value) lines.push(`NOTE:${esc(p.biographies[0].value)}`);
  // Related people (spouse, manager…): as iPhones keep them, which Contacts reads.
  lines.push(...fieldsToLines([], [], (p.relations || []).map((r) => ({ label: r.formattedType || r.type || 'Other', name: r.person }))));
  if (p.resourceName) lines.push(`UID:google-${p.resourceName.replace(/^people\//, '')}`);
  lines.push('END:VCARD');
  return lines.join('\r\n');
}

/**
 * A request to Google that waits and tries again when Google says to slow down (429, or 403 "rate limit exceeded")
 * or stumbles (500, 502, 503, 504): up to five tries, waiting as long as Google asks (Retry-After) or 1, 2, 4, 8
 * seconds with a little added at random. Anything else is answered at once. `googleWaits.pause` is for tests.
 */
export const googleWaits = { pause: (ms) => new Promise((r) => setTimeout(r, ms)), tries: 5 };
export async function googleFetch(url, init = {}) {
  for (let i = 1; ; i++) {
    let r;
    try { r = await fetch(url, init.signal ? init : { ...init, signal: AbortSignal.timeout(120000) }); }
    catch (e) { if (i >= googleWaits.tries) throw e; await googleWaits.pause(1000 * 2 ** (i - 1)); continue; } // the connection dropped
    let slow = r.status === 429 || [500, 502, 503, 504].includes(r.status);
    if (r.status === 403) { // 403 is also how Drive says "too fast": told apart by its reason
      const text = await r.clone().text().catch(() => '');
      slow = /rateLimitExceeded|userRateLimitExceeded|RATE_LIMIT_EXCEEDED|quota/i.test(text) && !/accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(text);
    }
    if (!slow || i >= googleWaits.tries) return r;
    const asked = Number(r.headers.get('retry-after'));
    await r.arrayBuffer().catch(() => {});
    await googleWaits.pause(asked > 0 ? Math.min(asked, 120) * 1000 : 1000 * 2 ** (i - 1) + Math.floor(Math.random() * 500));
  }
}
const getJson = async (url, token) => {
  const r = await googleFetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error?.message || `Google answered ${r.status}`), { status: r.status });
  return j;
};

/** One small read of each kind, to see whether Google's API for it is turned on and answers (throws Google's words if not). */
/** How many bytes the person's own files in Google Drive take up (Docs, Sheets and Slides count for little there). */
export const googleDriveUsage = async (token) => Number((await getJson(`${API()}/drive/v3/about?fields=storageQuota(usageInDrive)`, token)).storageQuota?.usageInDrive) || 0;
export const googleProbe = (kind, token) => getJson({
  calendar: `${API()}/calendar/v3/users/me/calendarList?maxResults=1`,
  contacts: `${PEOPLE()}/v1/people/me/connections?personFields=names&pageSize=1`,
  drive: `${API()}/drive/v3/files?q=${encodeURIComponent('trashed = false')}&pageSize=1&fields=files(id)`,
  drives: `${API()}/drive/v3/drives?useDomainAdminAccess=true&pageSize=1`,
  chat: `${CHAT()}/v1/spaces?pageSize=1`,
  tasks: `${TASKS()}/tasks/v1/users/@me/lists?maxResults=1`,
  others: `${PEOPLE()}/v1/otherContacts?readMask=emailAddresses&pageSize=1`,
  keep: `${KEEP()}/v1/notes?pageSize=1`,
  acl: `${API()}/calendar/v3/calendars/primary/acl?maxResults=1`,
}[kind], token);

/** The person's own calendars (not ones only shared to read), each with its events: [{ name, primary, events }]. */
/**
 * How the person had Google Calendar set: { weekStart (0 Sunday, 1 Monday, 6 Saturday), weekends (shown or not),
 * length (minutes of a new event), declined (declined events shown or not) }: only what Google says and this
 * calendar has a setting for.
 */
export async function googleCalendarSettings(token) {
  const r = await getJson(`${API()}/calendar/v3/users/me/settings?maxResults=250`, token);
  const v = new Map((r.items || []).filter((x) => typeof x?.id === 'string').map((x) => [x.id, String(x.value)]));
  const out = {};
  if (['0', '1', '6'].includes(v.get('weekStart'))) out.weekStart = Number(v.get('weekStart'));
  if (['true', 'false'].includes(v.get('hideWeekends'))) out.weekends = v.get('hideWeekends') === 'false';
  if ([15, 20, 30, 45, 60, 90, 120].includes(Number(v.get('defaultEventLength')))) out.length = Number(v.get('defaultEventLength'));
  if (['true', 'false'].includes(v.get('showDeclinedEvents'))) out.declined = v.get('showDeclinedEvents') === 'true';
  return out;
}

export async function googleCalendars(token, { maxEvents = 20000, aclToken = null } = {}) {
  const list = await getJson(`${API()}/calendar/v3/users/me/calendarList?minAccessRole=owner&maxResults=250`, token);
  const out = [];
  let total = 0;
  for (const c of list.items || []) {
    const events = [];
    let page = null;
    do {
      const qs = new URLSearchParams({ maxResults: '2500', singleEvents: 'false', showDeleted: 'false', ...(page && { pageToken: page }) });
      const r = await getJson(`${API()}/calendar/v3/calendars/${encodeURIComponent(c.id)}/events?${qs}`, token);
      events.push(...(r.items || []));
      page = r.nextPageToken;
      total += (r.items || []).length;
    } while (page && total < maxEvents);
    // Who a calendar of their own (not the main one) is shared with by name at Google: people and groups who can see
    // its events (not ones who see only free/busy). null when Google wouldn't say.
    let shared = null;
    if (!c.primary) {
      // (asked with the token for calendar sharing when there is one, else with the calendars' own)
      for (const t of [aclToken, token].filter(Boolean)) {
        let acl;
        try { acl = await getJson(`${API()}/calendar/v3/calendars/${encodeURIComponent(c.id)}/acl?maxResults=250`, t); } catch { continue; }
        shared = (acl.items || []).filter((a) => (a.scope?.type === 'user' || a.scope?.type === 'group') && a.scope.value && ['reader', 'writer', 'owner'].includes(a.role))
          .map((a) => ({ [a.scope.type === 'group' ? 'group' : 'email']: String(a.scope.value).toLowerCase(), edit: a.role !== 'reader' }));
        break;
      }
    }
    // (partial: not every event, or not every calendar, was read)
    out.push({ ...(c.primary && { locations: googleWorkLocations(events) }), name: c.summaryOverride || c.summary || c.id, primary: !!c.primary, color: /^#[0-9a-f]{6}$/i.test(c.backgroundColor || '') ? c.backgroundColor.toLowerCase() : null, defaults: Array.isArray(c.defaultReminders) ? c.defaultReminders.filter((x) => x?.method === 'popup').map((x) => Number(x.minutes)).filter((m) => Number.isInteger(m) && m >= 0 && m <= 40320) : null, events, shared, partial: !!page || !!list.nextPageToken });
  }
  return out;
}

/**
 * Google's "Other contacts": people they have written to who aren't in their contacts (what Gmail suggests as an
 * address is typed). → [{ name, email }], up to `max`.
 */
export async function googleOtherContacts(token, { max = 2000 } = {}) {
  const out = [];
  let page = null;
  do {
    const qs = new URLSearchParams({ readMask: 'names,emailAddresses', pageSize: '1000', ...(page && { pageToken: page }) });
    const r = await getJson(`${PEOPLE()}/v1/otherContacts?${qs}`, token);
    for (const p of r.otherContacts || []) {
      const email = String(p.emailAddresses?.[0]?.value || '').trim().toLowerCase();
      if (email && out.length < max) out.push({ name: String(p.names?.[0]?.displayName || '').trim(), email });
    }
    page = r.nextPageToken;
  } while (page && out.length < max);
  return out;
}

/**
 * The photo a contact was given in Google Contacts (not the letter Google draws when there is none), small: its
 * bytes, or null. Only from Google's picture servers; nothing over `max` bytes.
 */
export async function googleContactPhoto(person, { max = 300 * 1024 } = {}) {
  const ph = (Array.isArray(person?.photos) ? person.photos : []).find((x) => x?.url && !x.default);
  const url = String(ph?.url || '');
  const ours = process.env.GOOGLE_PEOPLE_URL && url.startsWith(`${PEOPLE()}/`); // (a stand-in for Google, in tests)
  if (!/^https:\/\/lh\d\.googleusercontent\.com\/[^\s]+$/.test(url) && !ours) return null;
  try {
    const r = await googleFetch(ours ? url : `${url.replace(/=[sw]\d+[^/]*$/, '')}=s256`, { signal: AbortSignal.timeout(60000) });
    if (!r.ok || Number(r.headers.get('content-length')) > max) return null;
    const data = Buffer.from(await r.arrayBuffer());
    return data.length && data.length <= max ? data : null;
  } catch { return null; }
}
/** The person's Google contacts (People API connections). */
export async function googleContacts(token, { max = 10000 } = {}) {
  const fields = 'names,emailAddresses,phoneNumbers,organizations,addresses,birthdays,biographies,relations,memberships,photos';
  const out = [];
  let page = null;
  do {
    const qs = new URLSearchParams({ personFields: fields, pageSize: '1000', ...(page && { pageToken: page }) });
    const r = await getJson(`${PEOPLE()}/v1/people/me/connections?${qs}`, token);
    out.push(...(r.connections || []));
    page = r.nextPageToken;
  } while (page && out.length < max);
  return out;
}

/** The person's own labels in Google Contacts: [{ gid, name }] (Google's built-in ones, such as *starred*, aside). */
export async function googleContactGroups(token) {
  const out = [];
  let page = null;
  do {
    const qs = new URLSearchParams({ pageSize: '1000', ...(page && { pageToken: page }) });
    const r = await getJson(`${PEOPLE()}/v1/contactGroups?${qs}`, token);
    out.push(...(r.contactGroups || []));
    page = r.nextPageToken;
  } while (page && out.length < 2000);
  return out.filter((g) => g?.groupType === 'USER_CONTACT_GROUP' && g.resourceName).map((g) => ({ gid: String(g.resourceName), name: String(g.name || g.formattedName || '').trim().slice(0, 100) })).filter((g) => g.name);
}

// Google's own documents, saved as Office files (they open and edit here); other Google kinds (Forms, Sites,
// shortcuts, maps) have no file to bring and are left out.
const EXPORTS = {
  'application/vnd.google-apps.document': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  'application/vnd.google-apps.spreadsheet': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  'application/vnd.google-apps.presentation': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  'application/vnd.google-apps.drawing': ['image/png', 'png'],
};
const FOLDER = 'application/vnd.google-apps.folder';

/**
 * The address Google gives for downloading a Doc, Sheet or Slides in a format (a file's exportLinks), when it is one
 * of Google's own (the person's token is sent to it), else null.
 */
export function exportLink(f, mime) {
  const url = String(f?.exportLinks?.[mime] || '');
  if (process.env.GOOGLE_API_URL && url.startsWith(`${API()}/`)) return url; // (a stand-in for Google, in tests)
  try { const u = new URL(url); return u.protocol === 'https:' && /^(docs\.google\.com|[\w-]+\.googleusercontent\.com|www\.googleapis\.com)$/.test(u.hostname) ? url : null; } catch { return null; }
}
/** A stream that reads an address when asked (one file at a time, never all in memory). */
function lazyStream(url, token, name, big = null) {
  return async () => {
    let r = await googleFetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30 * 60 * 1000) });
    // Google's export refuses a Doc, Sheet or Slides over 10 MB (403): its own download address for that format
    // (which has no such limit) is asked instead.
    if (r.status === 403 && big) r = await googleFetch(big, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30 * 60 * 1000) });
    if (!r.ok) throw new Error(`Couldn’t download ${name} (${r.status})`);
    return r.body;
  };
}

/** The domain's shared drives, as an administrator sees them: [{ id, name }] (up to 1,000). */
/**
 * The comment threads on one file at Google, oldest first:
 * [{ body, author, email, me, at, resolved, quote, replies: [{ body, author, email, me, at }] }].
 * Deleted comments and empty replies (a bare "resolved" or "reopened") are left out.
 */
export async function googleComments(token, fileId, { max = 500 } = {}) {
  const who = (a = {}) => ({ author: String(a.displayName || '').slice(0, 100), email: String(a.emailAddress || '').toLowerCase(), me: !!a.me });
  const at = (t) => Date.parse(t) || Date.now();
  const out = [];
  let page = null;
  do {
    const qs = new URLSearchParams({ pageSize: '100', fields: 'nextPageToken, comments(content, createdTime, resolved, deleted, author(displayName, emailAddress, me), quotedFileContent(value), replies(content, createdTime, deleted, author(displayName, emailAddress, me)))', ...(page && { pageToken: page }) });
    const r = await getJson(`${API()}/drive/v3/files/${encodeURIComponent(fileId)}/comments?${qs}`, token);
    for (const c of r.comments || []) {
      if (c.deleted || !String(c.content || '').trim()) continue;
      out.push({ body: String(c.content), ...who(c.author), at: at(c.createdTime), resolved: !!c.resolved, quote: String(c.quotedFileContent?.value || '').trim(),
        replies: (c.replies || []).filter((x) => !x.deleted && String(x.content || '').trim()).map((x) => ({ body: String(x.content), ...who(x.author), at: at(x.createdTime) })) });
    }
    page = r.nextPageToken;
  } while (page && out.length < max);
  return out.sort((a, b) => a.at - b.at);
}

/** The person's Google Tasks lists with their tasks (done ones too), shaped as Google Takeout's Tasks.json: { items: [{ title, items }] }. */
/** The person's Google Keep notes that aren't in its bin, as Keep's API gives them (up to `max`). */
/** The person's Gmail signatures, one per address they send as there: [{ address, html }] (those with one). */
export async function googleSignatures(token) {
  const r = await getJson(`${GMAIL()}/gmail/v1/users/me/settings/sendAs`, token);
  return (r.sendAs || []).filter((s) => s && s.sendAsEmail && String(s.signature || '').trim()).slice(0, 50).map((s) => ({ address: String(s.sendAsEmail).toLowerCase(), html: String(s.signature) }));
}
/** The person's Gmail automatic forwarding, as Google gives it ({ enabled, emailAddress, disposition }). */
export const googleAutoForwarding = (token) => getJson(`${GMAIL()}/gmail/v1/users/me/settings/autoForwarding`, token);
/** The addresses of the people the person lets read and answer their Gmail (delegates who accepted). */
export async function googleMailDelegates(token) {
  const r = await getJson(`${GMAIL()}/gmail/v1/users/me/settings/delegates`, token);
  return (r.delegates || []).filter((d) => d?.delegateEmail && (!d.verificationStatus || d.verificationStatus === 'accepted')).map((d) => String(d.delegateEmail).toLowerCase()).slice(0, 100);
}
/** The person's Gmail vacation responder, as Google gives it ({ enableAutoReply, responseSubject, responseBodyPlainText, responseBodyHtml, startTime, endTime }). */
export const googleVacation = (token) => getJson(`${GMAIL()}/gmail/v1/users/me/settings/vacation`, token);
/** The person's Gmail filters, as Google gives them ([{ id, criteria, action }]). */
export const googleMailFilters = async (token) => (await getJson(`${GMAIL()}/gmail/v1/users/me/settings/filters`, token)).filter || [];
/** The person's own Gmail labels: Map of id → name. */
export const googleMailLabels = async (token) => new Map(((await getJson(`${GMAIL()}/gmail/v1/users/me/labels`, token)).labels || []).filter((l) => l && l.id && l.name && l.type !== 'system').map((l) => [String(l.id), String(l.name)]));
const KEEP_PICTURES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/**
 * The pictures on a Keep note (as the API gives it): [{ mime, data }], up to 10 of at most `max` bytes each.
 * One that can't be had (or isn't a picture, a drawing or recording say) is left out.
 */
export async function googleKeepPictures(token, note, { max = 10 * 1024 * 1024 } = {}) {
  const out = [];
  for (const a of Array.isArray(note?.attachments) ? note.attachments : []) {
    if (out.length >= 10) break;
    const mime = (Array.isArray(a?.mimeType) ? a.mimeType : [a?.mimeType]).map((m) => String(m).toLowerCase().replace('image/jpg', 'image/jpeg')).find((m) => KEEP_PICTURES.includes(m));
    if (!mime || !/^notes\/[\w-]+\/attachments\/[\w-]+$/.test(String(a.name))) continue;
    try {
      const r = await googleFetch(`${KEEP()}/v1/${a.name}?${new URLSearchParams({ mimeType: mime, alt: 'media' })}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5 * 60 * 1000) });
      if (!r.ok || Number(r.headers.get('content-length')) > max) continue;
      const data = Buffer.from(await r.arrayBuffer());
      if (data.length && data.length <= max) out.push({ line: null, mime, data });
    } catch { /* without it */ }
  }
  return out;
}
export async function googleKeepNotes(token, { max = 5000 } = {}) {
  const out = [];
  let page = null;
  do {
    const r = await getJson(`${KEEP()}/v1/notes?pageSize=100&filter=${encodeURIComponent('trashed = false')}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, token);
    out.push(...(r.notes || []));
    page = r.nextPageToken;
  } while (page && out.length < max);
  return out.slice(0, max);
}

export async function googleTaskLists(token) {
  const paged = async (url, max) => {
    const out = [];
    let page = null;
    do {
      const r = await getJson(`${url}${url.includes('?') ? '&' : '?'}maxResults=100${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, token);
      out.push(...(r.items || []));
      page = r.nextPageToken;
    } while (page && out.length < max);
    return out;
  };
  const lists = await paged(`${TASKS()}/tasks/v1/users/@me/lists`, 200);
  const items = [];
  for (const l of lists) items.push({ id: String(l.id), title: l.title, items: await paged(`${TASKS()}/tasks/v1/lists/${encodeURIComponent(l.id)}/tasks?showCompleted=true&showHidden=true`, 5000) });
  return { items };
}

/** The Google forms the person owns (they are files in their Drive): [{ id, editors: the addresses that may edit it }]. */
export async function googleFormIds(token) {
  const out = [];
  let page = null;
  do {
    const qs = new URLSearchParams({ q: "mimeType = 'application/vnd.google-apps.form' and trashed = false and 'me' in owners", fields: 'nextPageToken, files(id, permissions(type, role, emailAddress))', pageSize: '1000', ...(page && { pageToken: page }) });
    const r = await getJson(`${API()}/drive/v3/files?${qs}`, token);
    out.push(...(r.files || []).map((f) => ({ id: String(f.id), editors: (f.permissions || []).filter((p) => p?.type === 'user' && p.role === 'writer' && p.emailAddress).map((p) => String(p.emailAddress).toLowerCase()) })));
    page = r.nextPageToken;
  } while (page && out.length < 500);
  return out.slice(0, 500);
}
/** A Google form as the Forms API gives it: { info, items, settings }. */
export const googleForm = (token, id) => getJson(`${FORMS()}/v1/forms/${encodeURIComponent(id)}`, token);
/** The responses a Google form got: [{ createTime, lastSubmittedTime, respondentEmail, answers }]. */
export async function googleFormResponses(token, id, { max = 20000 } = {}) {
  const out = [];
  let page = null;
  do {
    const r = await getJson(`${FORMS()}/v1/forms/${encodeURIComponent(id)}/responses?${new URLSearchParams({ pageSize: '5000', ...(page && { pageToken: page }) })}`, token);
    out.push(...(r.responses || []));
    page = r.nextPageToken;
  } while (page && out.length < max);
  return out;
}

/** The Chat conversations the person is in: [{ name: "spaces/…", title, type: SPACE | GROUP_CHAT | DIRECT_MESSAGE }]. */
export async function googleChatSpaces(token) {
  const out = [];
  let page = null;
  do {
    const r = await getJson(`${CHAT()}/v1/spaces?${new URLSearchParams({ pageSize: '1000', ...(page && { pageToken: page }) })}`, token);
    out.push(...(r.spaces || []).filter((s) => /^spaces\/[\w-]+$/.test(String(s.name))).map((s) => ({ name: s.name, title: String(s.displayName || ''), about: String(s.spaceDetails?.description || '').replace(/\s+/g, ' ').trim(), type: s.spaceType || (s.type === 'DM' ? 'DIRECT_MESSAGE' : 'SPACE') })));
    page = r.nextPageToken;
  } while (page && out.length < 5000);
  return out;
}
/** The people in a Chat conversation: [{ id: "users/…", name }] (apps are left out). */
export async function googleChatMembers(token, space) {
  const out = [];
  let page = null;
  do {
    const r = await getJson(`${CHAT()}/v1/${space}/members?${new URLSearchParams({ pageSize: '1000', ...(page && { pageToken: page }) })}`, token);
    out.push(...(r.memberships || []).filter((m) => m.member?.name && m.member.type !== 'BOT').map((m) => ({ id: String(m.member.name), name: String(m.member.displayName || '') })));
    page = r.nextPageToken;
  } while (page && out.length < 5000);
  return out;
}
/** Who reacted to a Chat message (its name, spaces/…/messages/…) with what: [{ user: "users/…", emoji }] (plain emoji only). */
export async function googleChatReactions(token, message, { max = 200 } = {}) {
  if (!/^spaces\/[\w-]+\/messages\/[\w.-]+$/.test(String(message))) return [];
  const out = [];
  let page = null;
  do {
    const r = await getJson(`${CHAT()}/v1/${message}/reactions?${new URLSearchParams({ pageSize: '200', ...(page && { pageToken: page }) })}`, token);
    for (const x of r.reactions || []) {
      const emoji = x?.emoji?.unicode, user = x?.user?.name;
      if (typeof emoji === 'string' && emoji && emoji.length <= 16 && !/[\s<>]/.test(emoji) && typeof user === 'string') out.push({ user, emoji });
    }
    page = r.nextPageToken;
  } while (page && out.length < max);
  return out.slice(0, max);
}
const chatUploadRef = (a) => (!a?.driveDataRef?.driveFileId && typeof a?.attachmentDataRef?.resourceName === 'string' && /^[\w./=+-]{1,2000}$/.test(a.attachmentDataRef.resourceName) ? a.attachmentDataRef.resourceName : null);
/** The files uploaded into a Chat message (not the Drive files attached to it): [{ name, mime, ref }]. */
export const chatUploads = (m) => (Array.isArray(m?.attachment) ? m.attachment.slice(0, 20) : []).filter(chatUploadRef)
  .map((a) => ({ name: String(a.contentName || 'file').replace(/[\s\\/]+/g, ' ').trim().slice(0, 200) || 'file', mime: /^[\w.+-]+\/[\w.+-]+$/.test(String(a.contentType)) ? String(a.contentType) : 'application/octet-stream', ref: chatUploadRef(a) }));
/** One file uploaded into Chat (by its ref), as bytes; refused over `max` bytes. */
export async function googleChatMedia(token, ref, { max = 50 * 1024 * 1024 } = {}) {
  const r = await googleFetch(`${CHAT()}/v1/media/${ref}?alt=media`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!r.ok) throw new Error(`Couldn’t download it (${r.status})`);
  if (Number(r.headers.get('content-length')) > max) throw new Error('Too large');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > max) throw new Error('Too large');
  return buf;
}
/**
 * What a Chat message says, with what was attached to it said under it: a Drive file as its link at Google (which
 * the end of a company's run points at the copy here), a file uploaded into Chat by its name (those aren't brought).
 */
/**
 * A Chat message's words with the people mentioned in it written as mentions are here (@their address), for those
 * `mention` knows ("users/…" → an address, or null): Google writes "@Kim Park" and says apart where it is and who.
 */
export function chatMentions(m, mention) {
  let text = String(m?.text || '');
  if (!mention || !Array.isArray(m?.annotations)) return text;
  const spots = m.annotations.filter((a) => a?.type === 'USER_MENTION' && Number.isInteger(a.startIndex) && Number.isInteger(a.length) && a.length > 0 && typeof a.userMention?.user?.name === 'string')
    .sort((a, b) => b.startIndex - a.startIndex);
  let before = Infinity;
  for (const a of spots) {
    const end = a.startIndex + a.length, email = mention(a.userMention.user.name);
    if (!email || a.startIndex < 0 || end > before || text[a.startIndex] !== '@' || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email)) continue;
    text = `${text.slice(0, a.startIndex)}@${email}${text.slice(end)}`;
    before = a.startIndex;
  }
  return text;
}
export function chatMessageText(m, { uploads = true, mention = null } = {}) {
  const lines = [];
  for (const a of Array.isArray(m?.attachment) ? m.attachment.slice(0, 20) : []) {
    const name = String(a?.contentName || 'file').replace(/\s+/g, ' ').slice(0, 200), gid = a?.driveDataRef?.driveFileId;
    if (!uploads && chatUploadRef(a)) continue; // (brought as a file of the message instead)
    lines.push(typeof gid === 'string' && /^[\w-]+$/.test(gid) ? `${name}: https://drive.google.com/file/d/${gid}/view` : `[Attachment: ${name}]`);
  }
  const text = chatMentions(m, mention);
  return lines.length ? `${text}${text ? '\n' : ''}${lines.join('\n')}` : text;
}
/** A Chat conversation's messages, oldest first: [{ sender: "users/…", sender_name, text, at, thread, reply }]. */
/** (since: only messages made after that time, ms) */
export async function googleChatMessages(token, space, { max = 100000, since = null, mention = null } = {}) {
  const out = [];
  let page = null;
  do {
    const r = await getJson(`${CHAT()}/v1/${space}/messages?${new URLSearchParams({ pageSize: '1000', orderBy: 'createTime asc', ...(since && { filter: `createTime > "${new Date(since).toISOString()}"` }), ...(page && { pageToken: page }) })}`, token);
    // (A message deleted at Google, or one with nothing to read (an app's card, say), would be a blank line here: left out.)
    out.push(...(r.messages || []).filter((m) => !m.deleteTime && !m.deletionMetadata && chatMessageText(m).trim()).map((m) => ({ sender: String(m.sender?.name || ''), sender_name: String(m.sender?.displayName || ''), name: String(m.name || ''), reacted: Array.isArray(m.emojiReactionSummaries) && m.emojiReactionSummaries.length > 0, text: chatMessageText(m, { uploads: false, mention }), uploads: chatUploads(m), edited: Date.parse(m.lastUpdateTime) > Date.parse(m.createTime) ? Date.parse(m.lastUpdateTime) : null, at: Date.parse(m.createTime) || Date.now(), thread: m.thread?.name || null, reply: !!m.threadReply })));
    page = r.nextPageToken;
  } while (page && out.length < max);
  return out.filter((m) => !since || m.at > since).sort((a, b) => a.at - b.at);
}

export async function googleSharedDrives(token) {
  const out = [];
  let page = null;
  do {
    const qs = new URLSearchParams({ useDomainAdminAccess: 'true', pageSize: '100', fields: 'nextPageToken, drives(id, name)', ...(page && { pageToken: page }) });
    const r = await getJson(`${API()}/drive/v3/drives?${qs}`, token);
    out.push(...(r.drives || []).map((d) => ({ id: String(d.id), name: String(d.name || 'Shared drive') })));
    page = r.nextPageToken;
  } while (page && out.length < 1000);
  return out;
}
/** A shared drive's members by name, as an administrator sees them: [{ email, role: 'viewer'|'commenter'|'editor', manager }]. */
export async function googleDriveMembers(token, driveId) {
  const ROLE = { reader: 'viewer', commenter: 'commenter', writer: 'editor', fileOrganizer: 'editor', organizer: 'editor' };
  const out = [], groups = [];
  out.groups = groups; // the Google groups that are members too: [{ group: its address, role }]
  let page = null;
  do {
    const qs = new URLSearchParams({ supportsAllDrives: 'true', useDomainAdminAccess: 'true', pageSize: '100', fields: 'nextPageToken, permissions(type, role, emailAddress)', ...(page && { pageToken: page }) });
    const r = await getJson(`${API()}/drive/v3/files/${encodeURIComponent(driveId)}/permissions?${qs}`, token);
    for (const p of r.permissions || []) {
      if (!p.emailAddress || !ROLE[p.role]) continue;
      if (p.type === 'user') out.push({ email: String(p.emailAddress).toLowerCase(), role: ROLE[p.role], manager: p.role === 'organizer' });
      else if (p.type === 'group') groups.push({ group: String(p.emailAddress).toLowerCase(), role: ROLE[p.role] });
    }
    page = r.nextPageToken;
  } while (page);
  return out;
}

/**
 * Your Google Drive (files you own, in My Drive), folder by folder: [{ path, dir, size, stream() }]. Up to `max` items.
 * With `drive` (a shared drive's id, read as one of its members): everything in that shared drive instead.
 */
export const SHARED_WITH_ME = 'Shared with me at Google';
export async function googleDriveItems(token, { max = 20000, drive = null, outsider = null } = {}) {
  const { Readable } = await import('node:stream');
  const out = [];
  let others = false; // (reading what people outside shared with them: whoever owns each thing in it)
  const list = async (parent) => {
    const items = [];
    let page = null;
    do {
      const qs = new URLSearchParams({ q: drive || others ? `'${parent}' in parents and trashed = false` : `'${parent}' in parents and trashed = false and 'me' in owners`,
        ...(drive && { corpora: 'drive', driveId: drive, includeItemsFromAllDrives: 'true', supportsAllDrives: 'true' }), fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, createdTime, starred, description, exportLinks, shortcutDetails(targetId), permissions(type, role, emailAddress))', pageSize: '1000', ...(page && { pageToken: page }) });
      const r = await getJson(`${API()}/drive/v3/files?${qs}`, token);
      items.push(...(r.files || []));
      page = r.nextPageToken;
    } while (page);
    return items;
  };
  // Who it is shared with at Google: people and groups by name, and the whole company (its domain); not the owner,
  // and not anyone with the link.
  const ROLE = { reader: 'viewer', commenter: 'commenter', writer: 'editor', fileOrganizer: 'editor', organizer: 'editor' };
  const sharedWith = (f) => [...(f.permissions || []).filter((p) => (p.type === 'user' || p.type === 'group') && p.emailAddress && ROLE[p.role])
    .map((p) => ({ [p.type === 'group' ? 'group' : 'email']: String(p.emailAddress).toLowerCase(), role: ROLE[p.role] })),
  ...(f.permissions || []).filter((p) => p.type === 'domain' && ROLE[p.role]).slice(0, 1).map((p) => ({ everyone: true, role: ROLE[p.role] })),
  // (anyone with the link: never opened up here, only noted so the run's report can list it)
  ...(f.permissions || []).filter((p) => p.type === 'anyone' && ROLE[p.role]).slice(0, 1).map((p) => ({ link: true, role: ROLE[p.role] }))];
  const walk = async (parent, prefix, given = null) => {
    for (const f of given || await list(parent)) {
      if (out.length >= max) return;
      if (others && out.some((x) => x.gid === String(f.id))) continue; // (theirs already: their own, inside the outsider's folder)
      const base = String(f.name || 'untitled').replace(/[\\/]/g, '_');
      if (f.mimeType === FOLDER) { const path = prefix ? `${prefix}/${base}` : base; out.push({ path, dir: true, gid: String(f.id), shared: others ? [] : sharedWith(f), starred: !!f.starred, description: String(f.description || '') }); await walk(f.id, path); continue; }
      // A shortcut has no file of its own: where it is and what it points at are kept (out.shortcuts), to be made
      // a shortcut here once what it points at has been brought.
      if (f.mimeType === 'application/vnd.google-apps.shortcut') { if (f.shortcutDetails?.targetId && out.shortcuts.length < 500) out.shortcuts.push({ gid: String(f.id), target: String(f.shortcutDetails.targetId), folder: prefix }); continue; }
      let url, name = base, big = null;
      if (EXPORTS[f.mimeType]) {
        const [mime, ext] = EXPORTS[f.mimeType];
        big = exportLink(f, mime);
        url = `${API()}/drive/v3/files/${encodeURIComponent(f.id)}/export?mimeType=${encodeURIComponent(mime)}`; // (export reaches shared drives as it is)
        if (!name.toLowerCase().endsWith(`.${ext}`)) name = `${name}.${ext}`;
      } else if (String(f.mimeType).startsWith('application/vnd.google-apps.')) continue;
      else url = `${API()}/drive/v3/files/${encodeURIComponent(f.id)}?alt=media${drive ? '&supportsAllDrives=true' : ''}`;
      const get = lazyStream(url, token, name, big);
      out.push({
        path: prefix ? `${prefix}/${name}` : name, dir: false, size: Number(f.size) || 0, shared: others ? [] : sharedWith(f), ...(others && { theirs: true }),
        gid: String(f.id), modified: Date.parse(f.modifiedTime) || 0, // (when it was last changed at Google)
        created: Date.parse(f.createdTime) || 0, starred: !!f.starred, description: String(f.description || ''),
        stream: () => {
          const s = new Readable({ read() {} });
          get().then(async (body) => { for await (const c of body) s.push(Buffer.from(c)); s.push(null); }).catch((e) => s.destroy(e));
          return s;
        },
      });
    }
  };
  out.shortcuts = [];
  await walk(drive || 'root', '');
  // Files and folders someone outside the company shared with them (not a colleague's: those are shared here as at
  // Google): a copy of each, with what is in the folders, in a folder of their own. `outsider(email)` says who is outside.
  if (!drive && outsider && out.length < max) {
    const theirs = [];
    let page = null;
    do {
      const qs = new URLSearchParams({ q: "sharedWithMe = true and trashed = false and not 'me' in owners", fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, createdTime, starred, description, exportLinks, owners(emailAddress))', pageSize: '1000', ...(page && { pageToken: page }) });
      let r;
      try { r = await getJson(`${API()}/drive/v3/files?${qs}`, token); } catch { break; } // (Google wouldn't list them: their own files still come)
      for (const f of r.files || []) {
        const owner = String(f.owners?.[0]?.emailAddress || '').toLowerCase();
        if (f.mimeType !== 'application/vnd.google-apps.shortcut' && owner && outsider(owner) && theirs.length < 2000) theirs.push(f);
      }
      page = r.nextPageToken;
    } while (page && theirs.length < 2000);
    if (theirs.length) {
      const seen = new Set();
      // (two of the same name: the later one says whose it is)
      for (const f of theirs) { const n = String(f.name || 'untitled'); if (seen.has(n.toLowerCase())) f.name = `${n} (${f.owners[0].emailAddress})`; seen.add(String(f.name).toLowerCase()); }
      const at = out.length;
      others = true;
      try { await walk(null, SHARED_WITH_ME, theirs); } catch { /* a folder of theirs couldn't be read: what was read so far comes */ }
      others = false;
      if (out.length > at) out.splice(at, 0, { path: SHARED_WITH_ME, dir: true, shared: [], starred: false, description: '' });
    }
  }
  return out;
}
