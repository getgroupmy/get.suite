import { userById } from '../auth.js';
import { sheetFromRows } from '../office/tablesheet.js';
import { namesIn } from '../meet.js';
import { canEditCalendar, seesDetails } from '../calshare.js';
import { audit } from '../audit.js';
import { notify as bell } from '../notifications.js';
import { Router } from 'express';
import { wallClock, fromWallClock } from '../calmath.js';
import { expand } from '../calserver.js';
import { q, tx, fold } from '../db.js';
import { uid, str, int, bad, notFound, HttpError, forbidden } from '../util.js';
import { canReach } from '../tenancy.js';
import { sendTo } from '../hub.js';
import crypto from 'node:crypto';
import { mailEnabled, MAIL_HOSTNAME } from '../mail/config.js';
import { smtpFor } from '../mail/imap.js';
import { buildIcs, zoneOrUtc } from '../ics.js';
import { remindersFor, remindersOf, setReminders } from '../reminders.js';
import { setRooms, roomsOf } from './rooms.js';
import express from 'express';
import { importCalendar, exportCalendar, exportCalendarCsv, calendarRows } from '../calimport.js';
import { roleFor, audienceFor } from '../access.js';
import { recordActivity } from '../fileactivity.js';
import { meetingFor } from '../meet.js';
import { addFeed, feedsOf, feedOf, feedEvents, refreshFeed, orderFeeds } from '../calfeeds.js';
import { calendarsOf, ownCalendar, calendarFor, addCalendar, changeCalendar, eventsIn, shareOf, setMembers, peopleOf, membersOf, orderCalendars } from '../mycalendars.js';
import { insertFile } from './files.js';
import { notesContent, notesName } from '../meetingnotes.js';
import { setVacation, vacationForAway } from '../mail/vacation.js';

q(`CREATE TABLE IF NOT EXISTS event_guests (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'needs',   -- needs | yes | maybe | no
  PRIMARY KEY (event_id, user_id)
)`).run();
q('CREATE INDEX IF NOT EXISTS event_guests_user ON event_guests(user_id)').run();
// A guest's suggestion of another time (the organizer can take it); gone when the time changes.
// join_how: how a guest who's coming will be there: in the room, or on video.
for (const [col, type] of [['proposed_start', 'INTEGER'], ['proposed_end', 'INTEGER'], ['proposal_note', 'TEXT'], ['answer_note', 'TEXT'], ['join_how', 'TEXT']]) {
  if (!q('PRAGMA table_info(event_guests)').all().some((c) => c.name === col)) q(`ALTER TABLE event_guests ADD COLUMN ${col} ${type}`).run();
}
// A note with an answer ("Yes, but 10 minutes late"), for the organizer; people outside the server too.
const answerNote = (v) => { const n = String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 300); return n || null; };
// Guests outside the server: invited by email with a calendar file, answering on a web page.
q(`CREATE TABLE IF NOT EXISTS event_outside_guests (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  status TEXT NOT NULL DEFAULT 'needs',   -- needs | yes | maybe | no
  token TEXT NOT NULL UNIQUE,             -- the secret in their answer link
  answered_at INTEGER,
  PRIMARY KEY (event_id, email)
)`).run();
const hasColumn = (t, c) => q(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
if (!hasColumn('event_outside_guests', 'answer_note')) q('ALTER TABLE event_outside_guests ADD COLUMN answer_note TEXT').run();
if (!hasColumn('events', 'sequence')) q('ALTER TABLE events ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0').run(); // bumped when details change
if (!hasColumn('events', 'tz')) q('ALTER TABLE events ADD COLUMN tz TEXT').run(); // the organizer's time zone, for calendar files
// Files from Drive attached to an event: [{ id, name, kind, mime }]. Guests are given view access to the
// ones the organizer owns; each person sees whether they can open each one.
if (!hasColumn('events', 'attachments')) q('ALTER TABLE events ADD COLUMN attachments TEXT').run();
if (!hasColumn('events', 'meet_code')) q('ALTER TABLE events ADD COLUMN meet_code TEXT').run(); // a Meet video meeting for it
if (!hasColumn('events', 'notes_id')) q('ALTER TABLE events ADD COLUMN notes_id TEXT').run(); // its meeting notes document
if (!hasColumn('events', 'kind')) q('ALTER TABLE events ADD COLUMN kind TEXT').run();
const SPECIAL = ['ooo', 'focus']; // out of office, focus time: just you (no guests, rooms or video meeting); invitations then are declined // null, or 'ooo': out of office (invitations then are declined)
const ANSWERS = ['yes', 'maybe', 'no'];
const MAX_GUESTS = 50;

const COLOR_RE = /^#[0-9a-f]{6}$/i;
const FREQS = ['daily', 'weekly', 'monthly', 'yearly'];
// Which of a weekday in the month: the 1st–5th, or counted from the end (-1 the last, -2 the second-to-last…).
const NTHS = [1, 2, 3, 4, 5, -1, -2, -3, -4, -5];

/**
 * A repeat rule: { freq, interval?, byday? (weekly: 0=Sun..6), nth? + wd? (monthly: the 2nd Monday), until? (ms), count? }. The
 * browser works out the dates in the user's local time; the server only checks the rule.
 */
export function readRule(rule) {
  if (rule === null || rule === undefined || rule === '') return null;
  if (typeof rule !== 'object' || !FREQS.includes(rule.freq)) throw bad('Unknown repeat rule');
  const out = { freq: rule.freq };
  const interval = rule.interval === undefined ? 1 : Number(rule.interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > 99) throw bad('Repeat every 1 to 99');
  if (interval !== 1) out.interval = interval;
  if (rule.byday !== undefined) {
    if (rule.freq !== 'weekly') throw bad('Weekdays only apply to weekly repeats');
    const days = [...new Set([].concat(rule.byday).map(Number))].sort();
    if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw bad('Pick at least one weekday');
    out.byday = days;
  }
  // The day weeks start on (1 = Monday … 6; Sunday when not set), for every other week on several days.
  if (rule.wkst !== undefined && rule.wkst !== null && rule.wkst !== 0) {
    const ws = Number(rule.wkst);
    if (!Number.isInteger(ws) || ws < 1 || ws > 6) throw bad('Unknown week start');
    if (out.freq === 'weekly' && out.interval > 1 && out.byday?.length) out.wkst = ws;
  }
  // Monthly on a weekday: { nth: 1–5 or -1 (the last), wd: 0=Sun..6 } (a fifth: months without one are skipped).
  // Or several of one weekday: { nths: [1, 3], wd: 1 } (the first and third Monday).
  // Or weekdays of the month, mixed: { mdays: [[1, 1], [3, 2]] } (the first Monday and the third Tuesday).
  // Monthly on days of the month: { monthdays: [1, 15] } (-1 the last day); yearly in some months: { months: [2, 5, 8, 11] }.
  if (rule.monthdays !== undefined && rule.monthdays !== null) {
    const md = Array.isArray(rule.monthdays) ? [...new Set(rule.monthdays.map(Number))] : [];
    if (out.freq !== 'monthly' || !md.length || md.length > 31 || md.some((d) => !Number.isInteger(d) || d === 0 || d < -31 || d > 31)) throw bad('Pick days of the month');
    out.monthdays = md.sort((a, b) => (a < 0) - (b < 0) || a - b);
  }
  if (rule.months !== undefined && rule.months !== null) {
    const ms = Array.isArray(rule.months) ? [...new Set(rule.months.map(Number))] : [];
    if (out.freq !== 'yearly' || !ms.length || ms.some((m) => !Number.isInteger(m) || m < 0 || m > 11)) throw bad('Pick months of the year');
    out.months = ms.sort((a, b) => a - b);
  }
  // The first or last (say) of some weekdays each month: { setpos: 1–4 or -1, setdays: [1, 2, 3, 4, 5] } (the last weekday).
  if (rule.setpos !== undefined && rule.setpos !== null) {
    const pos = Number(rule.setpos), sd = Array.isArray(rule.setdays) ? [...new Set(rule.setdays.map(Number))].sort((a, b) => a - b) : [];
    if (out.freq !== 'monthly' || ![1, 2, 3, 4, -1].includes(pos) || sd.length < 2 || sd.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw bad('Pick which weekday of the month');
    out.setpos = pos; out.setdays = sd;
  } else if (rule.mdays !== undefined && rule.mdays !== null) {
    if (out.freq !== 'monthly') throw bad('Pick weekdays of the month');
    const list = Array.isArray(rule.mdays) ? rule.mdays : [];
    const seen = new Set(), mdays = [];
    for (const x of list) {
      const k = Number(x?.[0]), wd = Number(x?.[1]);
      if (!NTHS.includes(k) || !Number.isInteger(wd) || wd < 0 || wd > 6) throw bad('Pick weekdays of the month');
      if (!seen.has(`${k}:${wd}`)) { seen.add(`${k}:${wd}`); mdays.push([k, wd]); }
    }
    if (!mdays.length || mdays.length > 35) throw bad('Pick weekdays of the month');
    out.mdays = mdays.sort((a, b) => a[1] - b[1] || (a[0] < 0) - (b[0] < 0) || a[0] - b[0]);
  } else if (rule.nths !== undefined && rule.nths !== null) {
    if (rule.freq !== 'monthly') throw bad('"The first and third Monday" only applies to monthly repeats');
    const nths = Array.isArray(rule.nths) ? [...new Set(rule.nths.map(Number))] : [];
    const wd = Number(rule.wd);
    if (!nths.length || nths.length > 10 || nths.some((k) => !NTHS.includes(k)) || !Number.isInteger(wd) || wd < 0 || wd > 6) throw bad('Pick weekdays of the month');
    out.nths = nths.sort((a, b) => (a < 0) - (b < 0) || a - b); out.wd = wd;
  } else if (rule.freq === 'yearly' && (rule.nth !== undefined || rule.wd !== undefined)) {
    // Yearly on a weekday of a month: { nth, wd, month: 0–11 } (the fourth Thursday of November).
    const nth = Number(rule.nth), wd = Number(rule.wd), month = Number(rule.month);
    if (!NTHS.includes(nth) || !Number.isInteger(wd) || wd < 0 || wd > 6 || !Number.isInteger(month) || month < 0 || month > 11) throw bad('Pick a weekday of the month');
    out.nth = nth; out.wd = wd; out.month = month;
  } else if (rule.nth !== undefined || rule.wd !== undefined) {
    if (rule.freq !== 'monthly') throw bad('"The second Monday" only applies to monthly repeats');
    const nth = Number(rule.nth), wd = Number(rule.wd);
    if (!NTHS.includes(nth) || !Number.isInteger(wd) || wd < 0 || wd > 6) throw bad('Pick a weekday of the month');
    out.nth = nth; out.wd = wd;
  }
  if (rule.until !== undefined && rule.until !== null) out.until = int(rule.until, 'until');
  if (rule.count !== undefined && rule.count !== null) {
    const n = Number(rule.count);
    if (!Number.isInteger(n) || n < 1 || n > 999) throw bad('Repeat 1 to 999 times');
    out.count = n;
  }
  if (out.until !== undefined && out.count !== undefined) throw bad('Choose an end date or a number of times, not both');
  return out;
}
const readExdates = (list) => {
  if (!Array.isArray(list)) throw bad('Invalid skipped dates');
  return [...new Set(list.map((x) => int(x, 'exdate')))].slice(-1000);
};

/** The video meeting asked for an event: null (none), or a Meet code this person can use. */
function readMeet(body, user, existing = null) {
  if (body.meet_code === undefined) return existing ?? null;
  if (!body.meet_code) return null;
  if (body.meet_code === existing) return existing;
  if (!meetingFor(String(body.meet_code), user)) throw bad('That video meeting does not exist');
  return String(body.meet_code);
}

// Show as free (doesn't block your time for colleagues, booking pages or finding a time) and private
// (people your calendar is shared with to look at see only that you're busy, not what it is).
for (const [col, type] of [['show_as', 'TEXT'], ['private', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!q('PRAGMA table_info(events)').all().some((c) => c.name === col)) q(`ALTER TABLE events ADD COLUMN ${col} ${type}`).run();
}

/** A private event as people who may only look at the calendar see it: busy, nothing more. */
export const maskPrivate = (ev) => ({ ...ev, title: 'Busy', description: null, location: null, attachments: [], guests: [], rooms: [], meet_code: null, notes_id: null, private: 1, masked: true });

function readEvent(body, existing = {}) {
  const e = { ...existing };
  if (body.title !== undefined || !existing.id) e.title = str(body.title, { required: true, name: 'Title', max: 200 });
  if (body.description !== undefined) e.description = str(body.description, { max: 5000 });
  if (body.location !== undefined) e.location = str(body.location, { max: 300 });
  if (body.start !== undefined || !existing.id) e.start = int(body.start, 'start');
  if (body.end !== undefined || !existing.id) e.end = int(body.end, 'end');
  if (body.all_day !== undefined) e.all_day = body.all_day ? 1 : 0;
  if (body.color !== undefined) {
    if (body.color && !COLOR_RE.test(body.color)) throw bad('Invalid color');
    e.color = body.color || null;
  }
  if (body.rrule !== undefined) e.rrule = readRule(body.rrule);
  if (body.kind !== undefined) {
    if (body.kind && !SPECIAL.includes(body.kind)) throw bad('Unknown kind of event');
    e.kind = body.kind || null;
  }
  if (body.exdates !== undefined) e.exdates = readExdates(body.exdates);
  if (body.show_as !== undefined) {
    if (!['busy', 'free'].includes(body.show_as)) throw bad('Show as busy or free');
    e.show_as = body.show_as === 'free' ? 'free' : null;
  }
  if (body.private !== undefined) e.private = body.private ? 1 : 0;
  if (e.end < e.start) throw bad('End must be after start');
  if (e.rrule?.until !== undefined && e.rrule.until < e.start) throw bad('The repeat ends before the event starts');
  return e;
}

export const outEvent = (row) => ({ ...row, rrule: row.rrule ? JSON.parse(row.rrule) : null, exdates: JSON.parse(row.exdates || '[]'), repeat_until: undefined,
  attachments: row.attachments ? JSON.parse(row.attachments) : [], ext_organizer: row.ext_organizer ? JSON.parse(row.ext_organizer) : null });
const MAX_ATTACHMENTS = 20;
/** Attachments as asked ([file ids]): ones you can open, or ones already on the event (kept even if you can't any more). */
function readAttachments(user, ids, existing = []) {
  if (!Array.isArray(ids)) throw bad('attachments must be a list of files');
  const unique = [...new Set(ids.map(String))];
  if (unique.length > MAX_ATTACHMENTS) throw bad(`At most ${MAX_ATTACHMENTS} attachments`);
  return unique.map((id) => {
    const kept = existing.find((a) => a.id === id);
    const f = q('SELECT id, name, kind, mime FROM files WHERE id = ? AND trashed = 0').get(id);
    if (!f || f.kind === 'folder' || (!kept && !roleFor(f.id, user.id))) throw bad('A file is not available to attach');
    return { id: f.id, name: f.name, kind: f.kind, mime: f.mime || null };
  });
}
/** Guests (on the server) can view the attachments the organizer owns, and edit its meeting notes; nobody loses access they had. */
export function shareAttachments(owner, eventId) {
  const ev = q('SELECT attachments, notes_id FROM events WHERE id = ?').get(eventId);
  const files = ev?.attachments ? JSON.parse(ev.attachments) : [];
  const guests = q('SELECT user_id FROM event_guests WHERE event_id = ?').all(eventId).map((g) => g.user_id);
  for (const a of files) {
    if (roleFor(a.id, owner.id) !== 'owner') continue;
    const notes = a.id === ev.notes_id;
    const given = [];
    for (const g of guests) {
      const had = roleFor(a.id, g);
      if (!canReach(owner, g) || (had && !(notes && !['editor', 'owner'].includes(had)))) continue;
      if (notes) {
        q(`INSERT INTO shares (file_id, user_id, role, direct_role) VALUES (?, ?, 'editor', 'editor')
           ON CONFLICT(file_id, user_id) DO UPDATE SET role = 'editor', direct_role = 'editor'`).run(a.id, g);
      } else q('INSERT INTO shares (file_id, user_id, role, direct_role) VALUES (?, ?, ?, ?) ON CONFLICT(file_id, user_id) DO NOTHING').run(a.id, g, 'viewer', 'viewer');
      given.push(q('SELECT name FROM users WHERE id = ?').get(g)?.name || 'someone');
    }
    if (given.length) {
      recordActivity(a.id, owner.id, 'share', { added: given.map((n) => `${n} (can ${notes ? 'edit' : 'view'}, guest of an event)`), removed: [] });
      const parent = q('SELECT parent_id FROM files WHERE id = ?').get(a.id)?.parent_id;
      sendTo(new Set(audienceFor(a.id)), { type: 'files-changed', parent_id: parent });
    }
  }
}
/** Each attachment with whether this person can open it. */
const attachmentsFor = (ev, userId) => (ev.attachments || []).map((a) => ({ ...a, can_open: !!roleFor(a.id, userId) }));
// When a series ends, for the range query: its last possible end (null = never, or "after N times").
const repeatUntil = (e) => (e.rrule ? (e.rrule.until !== undefined ? e.rrule.until + (e.end - e.start) : null) : null);

// The event's own Chat channel (Chat with guests), once made.
if (!q('PRAGMA table_info(events)').all().some((c) => c.name === 'chat_channel_id')) q('ALTER TABLE events ADD COLUMN chat_channel_id TEXT').run();
const guestsOf = (eventId) => q(`SELECT u.id, u.username AS email, u.name, g.status, g.proposed_start, g.proposed_end, g.proposal_note, g.answer_note, g.join_how FROM event_guests g JOIN users u ON u.id = g.user_id
                                  WHERE g.event_id = ? ORDER BY u.name`).all(eventId);

// Who said they're running late, per time of an event (the occurrence's start).
q(`CREATE TABLE IF NOT EXISTS event_late (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  occurrence INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  minutes INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (event_id, occurrence, user_id)
)`).run();
const lateOf = (eventId, occurrence) => q(`SELECT l.user_id, u.name, l.minutes, l.at FROM event_late l JOIN users u ON u.id = l.user_id
  WHERE l.event_id = ? AND l.occurrence = ? ORDER BY l.at`).all(eventId, occurrence).map((x) => ({ ...x }));

const EMAIL_RE = /^[^\s@<>"(),;:\\]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const ourDomain = (email) => !!q('SELECT 1 FROM domains WHERE name = ?').get(email.split('@')[1]);

/**
 * Guests from a list of addresses (not the organizer): people on this server the organizer can
 * work with, and, when email is on, anyone else by email address. An address on one of this
 * server's own domains must belong to someone (a typo there shouldn't email a stranger).
 */
function readGuests(user, list) {
  if (!Array.isArray(list)) throw bad('Guests must be a list of email addresses');
  const emails = [...new Set(list.map((x) => String(x).trim().toLowerCase()).filter(Boolean))].filter((e) => e !== user.username);
  if (emails.length > MAX_GUESTS) throw bad(`At most ${MAX_GUESTS} guests`);
  const inside = [], outside = [];
  for (const email of emails) {
    const u = q('SELECT id, username, name FROM users WHERE username = ? AND disabled = 0').get(email);
    if (u && canReach(user, u.id)) { inside.push(u); continue; }
    if (u || !EMAIL_RE.test(email) || email.length > 254 || ourDomain(email)) {
      throw bad(`${email} can't be invited: there's no one with that address you can work with`);
    }
    if (!mailEnabled()) throw bad(`${email} can't be invited: email is turned off on this server, so people outside it can't get invitations`);
    outside.push(email);
  }
  return { inside, outside };
}

/** Set the guest list, keeping the answers of people who stay invited. Returns who was added and removed. */
function setGuests(eventId, guests) {
  const before = new Map(q('SELECT user_id, status FROM event_guests WHERE event_id = ?').all(eventId).map((g) => [g.user_id, g.status]));
  const want = new Set(guests.map((g) => g.id));
  tx(() => {
    q('DELETE FROM event_guests WHERE event_id = ?').run(eventId);
    for (const g of guests) q('INSERT INTO event_guests (event_id, user_id, status) VALUES (?, ?, ?)').run(eventId, g.id, before.get(g.id) || 'needs');
  });
  return { added: guests.filter((g) => !before.has(g.id)), removed: [...before.keys()].filter((id) => !want.has(id)) };
}

const outsideOf = (eventId) => q('SELECT email, status, token, answer_note FROM event_outside_guests WHERE event_id = ? ORDER BY email').all(eventId);
/** The guest list shown in the calendar: colleagues, then people outside (marked external). */
/** People outside are named as the person looking has them in their contacts (by main or other address); otherwise by address alone. */
function contactNames(viewerId, emails) {
  const names = new Map();
  if (!viewerId || !emails.length) return names;
  const want = new Set(emails.map((e) => e.toLowerCase()));
  for (const c of q("SELECT name, email, more_emails FROM contacts WHERE owner_id = ? AND name != ''").all(viewerId)) {
    let more = [];
    try { more = (JSON.parse(c.more_emails || '[]') || []).map((m) => m?.value); } catch { /* not a list: none */ }
    for (const e of [c.email, ...more]) { const k = String(e || '').toLowerCase(); if (want.has(k) && !names.has(k)) names.set(k, c.name); }
  }
  return names;
}
const allGuests = (eventId, viewerId = null) => {
  const outside = outsideOf(eventId);
  const names = contactNames(viewerId, outside.map((g) => g.email));
  return [...guestsOf(eventId).map(({ id, ...g }) => g), ...outside.map(({ token, ...g }) => ({ ...g, name: names.get(g.email.toLowerCase()) || null, external: true }))];
};

/** Set the outside guests, keeping answers and links. Returns the added, kept and removed rows. */
export function setOutside(eventId, emails) {
  const before = new Map(outsideOf(eventId).map((g) => [g.email, g]));
  const want = new Set(emails);
  tx(() => {
    for (const [email] of before) if (!want.has(email)) q('DELETE FROM event_outside_guests WHERE event_id = ? AND email = ?').run(eventId, email);
    for (const email of emails) if (!before.has(email)) q('INSERT INTO event_outside_guests (event_id, email, token) VALUES (?, ?, ?)').run(eventId, email, crypto.randomBytes(18).toString('base64url'));
  });
  const after = outsideOf(eventId);
  return { added: after.filter((g) => !before.has(g.email)), kept: after.filter((g) => before.has(g.email)), removed: [...before.values()].filter((g) => !want.has(g.email)) };
}

/** Did anything a guest's calendar shows change? */
const DETAILS = ['title', 'description', 'location', 'start', 'end', 'all_day', 'meet_code'];
const detailsChanged = (a, b) => DETAILS.some((k) => (a[k] ?? null) !== (b[k] ?? null))
  || JSON.stringify(a.rrule ?? null) !== JSON.stringify(b.rrule ?? null) || JSON.stringify(a.exdates || []) !== JSON.stringify(b.exdates || []);

export const icsUid = (e) => `${e.id}@${MAIL_HOSTNAME || 'workspace'}`;
export const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

/**
 * Email people outside the server: an invitation, an update or a cancellation, each with the
 * calendar file their mail app understands and a personal link to answer (best effort).
 */
/**
 * A group session from a booking page (several people booking the same time): each visitor is a guest,
 * and none of them is shown the others (their addresses) or the session's notes, which list who's coming.
 */
export function isGroupBooking(eventId) {
  try { return !!q('SELECT 1 FROM bookings b JOIN booking_pages p ON p.id = b.page_id WHERE b.event_id = ? AND p.seats > 1').get(eventId); } catch { return false; }
}

/**
 * The emails an event sends people outside the server ({ to, subject, text, method, ics } each): an
 * invitation, an update or a cancellation. A group session's (see isGroupBooking) list only the one it
 * goes to and leave out the notes.
 */
export function outsideEmails(organizer, e, recipients, kind, { base, tz }) {
  const zone = zoneOrUtc(tz || e.tz);
  const group = isGroupBooking(e.id);
  if (group) e = { ...e, description: null };
  const everyone = [...guestsOf(e.id).map((g) => ({ email: g.email, name: g.name, status: g.status })), ...outsideOf(e.id).map((g) => ({ email: g.email, status: g.status }))];
  return recipients.map((g) => {
    const method = kind === 'cancel' ? 'CANCEL' : 'REQUEST';
    const ics = buildIcs(e, { method, uid: icsUid(e), sequence: e.sequence || 0, tz: zone, organizer: { name: organizer.name, email: organizer.username },
      attendees: kind === 'cancel' || group ? [{ email: g.email, status: g.status }] : everyone });
    const subject = `${{ invite: 'Invitation', update: 'Updated invitation', cancel: 'Cancelled' }[kind]}: ${e.title}`;
    const link = `${base}/i/${g.token}`;
    const lines = kind === 'cancel'
      ? [`${organizer.name} cancelled this event:`, '', e.title, whenText(e, zone)]
      : [`${organizer.name} ${kind === 'update' ? 'changed this event' : 'invited you to'}:`, '', e.title, whenText(e, zone),
        ...(e.location ? [`Where: ${e.location}`] : []), ...(e.description ? ['', e.description] : []),
        '', `Answer Yes, Maybe or No: ${link}`, '', 'The attached invitation can be added to Outlook, Gmail or your phone\'s calendar.'];
    return { to: g.email, subject, text: lines.join('\n'), method, ics };
  });
}

export function notifyOutside(organizer, e, recipients, kind, opts) {
  if (!mailEnabled() || !recipients.length) return;
  for (const m of outsideEmails(organizer, e, recipients, kind, opts)) {
    smtpFor(organizer).sendMail({
      from: { name: organizer.name, address: organizer.username },
      to: m.to, subject: m.subject, text: m.text,
      icalEvent: { method: m.method, filename: kind === 'cancel' ? 'cancel.ics' : 'invite.ics', content: m.ics },
    }).catch((err) => console.error('[calendar] outside invitation failed:', err.message));
  }
}

/** When an event happens, written in the organizer's time zone (the browser tells us which). */
function whenText(e, tz) {
  const zone = (() => { try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz }).resolvedOptions().timeZone; } catch { return 'UTC'; } })();
  const fmt = (ms, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, ...opts }).format(new Date(ms));
  const day = (ms) => fmt(ms, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const time = (ms) => fmt(ms, { hour: '2-digit', minute: '2-digit' });
  const repeats = e.rrule ? ` (repeats ${e.rrule.freq}${e.rrule.interval > 1 ? `, every ${e.rrule.interval}` : ''})` : '';
  if (e.all_day) return `${day(e.start)}, all day${repeats}`;
  return `${day(e.start)}, ${time(e.start)} – ${time(e.end)} (${zone})${repeats}`;
}

/** Email the guests (best effort: a failed email never fails the change). */
function notify(organizer, e, recipients, kind, tz, base = process.env.PUBLIC_URL || '') {
  if (recipients.length && kind !== 'update') bell(recipients.map((g) => g.id).filter(Boolean), { kind: 'invite', title: kind === 'cancel' ? `${organizer.name} cancelled “${e.title}”` : `${organizer.name} invited you to “${e.title}”`, body: whenText(e, tz), link: '/calendar', actor: organizer.name });
  if (!mailEnabled() || !recipients.length) return;
  const subject = `${{ cancel: 'Cancelled', update: 'Updated' }[kind] || 'Invitation'}: ${e.title}`;
  const lines = kind === 'cancel'
    ? [`${organizer.name} cancelled this event:`, '', e.title, whenText(e, tz)]
    : [`${organizer.name} ${kind === 'update' ? 'changed this event' : 'invited you to'}:`, '', e.title, whenText(e, tz), ...(e.location ? [`Where: ${e.location}`] : []),
      ...(e.meet_code ? [`Video meeting: ${base.replace(/\/+$/, '')}/meet/${e.meet_code}`] : []), ...(e.description ? ['', e.description] : []),
      '', kind === 'update' ? 'Your Workspace calendar already shows the change.' : 'Open Calendar in Workspace to answer Yes, Maybe or No.'];
  smtpFor(organizer).sendMail({
    from: { name: organizer.name, address: organizer.username },
    to: recipients.map((g) => ({ name: g.name, address: g.username || g.email })),
    subject, text: lines.join('\n'),
  }).catch((err) => console.error('[calendar] invitation email failed:', err.message));
}

/**
 * The out-of-office event of this person's that overlaps an event's first time, if any (their own
 * repeating ones included). Used to decline invitations for them while they're away.
 */
export function awayDuring(userId, ev) {
  const rows = q(`SELECT * FROM events WHERE owner_id = ? AND kind IN ('ooo', 'focus') AND start < ?
                  AND (end > ? OR (rrule IS NOT NULL AND (repeat_until IS NULL OR repeat_until > ?)))`).all(userId, ev.end, ev.start, ev.start);
  return rows.find((r) => expand(outEvent(r), ev.start, ev.end).some((o) => o.start < ev.end && o.end > ev.start)) || null;
}

/** New guests who are out of office then answer No at once; the organizer is told (with their message). */
function declineAway(organizer, ev, added) {
  if (SPECIAL.includes(ev.kind)) return;
  for (const g of added) {
    const away = awayDuring(g.id, ev);
    if (!away) continue;
    q("UPDATE event_guests SET status = 'no' WHERE event_id = ? AND user_id = ?").run(ev.id, g.id);
    const why = away.kind === 'focus' ? 'is in focus time' : 'is out of office';
    bell([organizer.id], { kind: 'invite', title: `${g.name} ${why} and declined “${ev.title}”`, body: away.description || away.title, link: '/calendar', actor: g.name });
  }
}

/** Tell everyone involved to refresh (organizer's other tabs, and guests). */
/**
 * An Out of office event saved with { auto_reply: true }: the email auto-reply is turned on for the
 * same days, with its description as the message. Returns what was set, or null.
 */
function awayReply(req, ev, tz) {
  if (!req.body?.auto_reply || ev.kind !== 'ooo') return null;
  if (!mailEnabled()) throw bad('Email is off on this server, so there is no auto-reply to turn on');
  const v = vacationForAway(ev, tz || req.body.tz);
  setVacation(req.user.id, v);
  return v;
}

/** The task a time block is for (from Tasks → Schedule time), if it's still there and on one of your lists. */
function taskOfBlock(taskId, userId) {
  const t = q(`SELECT t.id, t.list_id, t.title, t.done_at FROM tasks t JOIN task_lists l ON l.id = t.list_id
               WHERE t.id = ? AND (l.owner_id = ? OR l.id IN (SELECT list_id FROM task_list_members WHERE user_id = ?))`).get(taskId, userId, userId);
  return t ? { id: t.id, list_id: t.list_id, title: t.title, done: !!t.done_at } : null;
}
export const touch = (ids) => sendTo([...new Set(ids)], { type: 'events-changed' });

/**
 * What someone's calendar says they're doing right now, as a status for colleagues (no titles):
 * out of office, focus time or a meeting (an event with other people they haven't declined).
 * { emoji, text, until, auto: true } or null.
 */
export function calendarStatus(userId, t = Date.now()) {
  const rows = q(`SELECT DISTINCT e.* FROM events e LEFT JOIN event_guests g ON g.event_id = e.id AND g.user_id = ?
                  WHERE (e.owner_id = ? OR (g.user_id IS NOT NULL AND COALESCE(g.status, '') != 'no')) AND e.start <= ?
                  AND (e.end > ? OR (e.rrule IS NOT NULL AND (e.repeat_until IS NULL OR e.repeat_until > ?)))`).all(userId, userId, t, t, t);
  let best = null;
  const rank = { ooo: 3, focus: 2, meeting: 1 };
  for (const r of rows) {
    const kind = r.kind === 'ooo' ? 'ooo' : r.kind === 'focus' ? 'focus' : r.all_day || r.show_as === 'free' ? null
      : (r.owner_id !== userId || q('SELECT 1 FROM event_guests WHERE event_id = ? AND user_id != ? AND COALESCE(status, \'\') != \'no\'').get(r.id, userId)
        || q('SELECT 1 FROM event_outside_guests WHERE event_id = ?').get(r.id)) ? 'meeting' : null;
    if (!kind) continue;
    for (const o of expand(outEvent(r), t - 31 * 864e5, t + 1)) {
      if (!(o.start <= t && o.end > t)) continue;
      if (!best || rank[kind] > rank[best.kind] || (rank[kind] === rank[best.kind] && o.end > best.until)) best = { kind, until: o.end };
    }
  }
  // A focus session on a task (Tasks: ◎ Focus) counts as focus time, until it ends.
  try {
    const run = q('SELECT until FROM task_time WHERE user_id = ? AND ended_at IS NULL AND until > ?').get(userId, t);
    if (run && (!best || rank.focus > rank[best.kind])) best = { kind: 'focus', until: run.until };
  } catch { /* no task timers yet */ }
  if (!best) {
    // Nothing on the calendar right now, but their vacation reply (Mail) is on today: away, until its last day.
    const today = new Date(t).toISOString().slice(0, 10);
    const v = q('SELECT start_date, end_date FROM vacations WHERE user_id = ? AND enabled = 1').get(userId);
    if (v && !(v.start_date && v.start_date > today) && !(v.end_date && v.end_date < today)) {
      return { emoji: '🌴', text: 'Away', until: v.end_date ? Date.parse(`${v.end_date}T23:59:59Z`) : null, auto: true };
    }
    return null;
  }
  const say = { ooo: ['🌴', 'Out of office'], focus: ['🎯', 'Focusing'], meeting: ['📅', 'In a meeting'] }[best.kind];
  return { emoji: say[0], text: say[1], until: best.until, auto: true };
}

/** The end of the focus time this person is in right now (their own repeating ones too), or null. */
export function focusUntil(userId, t = Date.now()) {
  const rows = q(`SELECT * FROM events WHERE owner_id = ? AND kind = 'focus' AND start <= ?
                  AND (end > ? OR (rrule IS NOT NULL AND (repeat_until IS NULL OR repeat_until > ?)))`).all(userId, t, t, t);
  let until = null;
  for (const r of rows) for (const o of expand(outEvent(r), t - 864e5, t + 1)) if (o.start <= t && o.end > t) until = Math.max(until ?? 0, o.end);
  // A focus session on a task holds notifications too, for those who asked (Settings → Quiet hours).
  try {
    if (q('SELECT focus_quiet FROM users WHERE id = ?').get(userId)?.focus_quiet) {
      const run = q('SELECT until FROM task_time WHERE user_id = ? AND ended_at IS NULL AND until > ?').get(userId, t);
      if (run) until = Math.max(until ?? 0, run.until);
    }
  } catch { /* no task timers yet */ }
  return until;
}

/** Delete one of your events (a series with its changed occurrences); its guests are told it's cancelled. */
// Deleted events of your own with nobody else in them (no guests, no rooms) wait 30 days, so Undo (or Recently
// deleted) can bring them back as they were (with changed occurrences and your reminders). Events with guests
// are cancelled for them.
q(`CREATE TABLE IF NOT EXISTS event_trash (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deleted_at INTEGER NOT NULL,
  rows TEXT NOT NULL,        -- JSON: the event and its changed occurrences
  reminders TEXT NOT NULL    -- JSON: their reminders
)`).run();
export const JOIN_HOW = ['room', 'video'];
export const EVENT_UNDO_MS = 30 * 864e5;
/** Keep an event to put back with Undo, when it has nobody else in it. True when kept. */
function keepForUndo(ev, userId) {
  if (ev.owner_id !== userId) return false;
  if (q('SELECT 1 FROM event_guests WHERE event_id = ?').get(ev.id) || q('SELECT 1 FROM event_outside_guests WHERE event_id = ?').get(ev.id) || q('SELECT 1 FROM event_rooms WHERE event_id = ?').get(ev.id)) return false;
  const rows = [ev, ...q('SELECT * FROM events WHERE recur_parent = ? AND owner_id = ?').all(ev.id, userId)];
  const reminders = q(`SELECT * FROM event_reminders WHERE event_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(rows.map((r) => r.id)));
  q('DELETE FROM event_trash WHERE deleted_at < ?').run(Date.now() - EVENT_UNDO_MS);
  q('INSERT OR REPLACE INTO event_trash (id, owner_id, deleted_at, rows, reminders) VALUES (?, ?, ?, ?, ?)').run(ev.id, userId, Date.now(), JSON.stringify(rows), JSON.stringify(reminders));
  return true;
}
const insertRow = (table, row) => {
  const cols = new Set(q(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  const keys = Object.keys(row).filter((k) => cols.has(k));
  q(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => row[k]));
};

function removeEvent(req, ev) {
  const guests = guestsOf(ev.id);
  const outside = outsideOf(ev.id);
  const gone = { ...outEvent(ev), sequence: ev.sequence + 1 };
  notifyOutside(req.user, gone, outside, 'cancel', { base: baseUrl(req), tz: req.query.tz || ev.tz }); // before the guest list goes
  q('DELETE FROM events WHERE id = ?').run(ev.id);
  q('DELETE FROM events WHERE recur_parent = ? AND owner_id = ?').run(ev.id, req.user.id); // its changed occurrences go with the series
  notify(req.user, outEvent(ev), guests.map((g) => ({ id: g.id, username: g.email, name: g.name })), 'cancel', req.query.tz, baseUrl(req));
  touch([req.user.id, ...guests.map((g) => g.id)]);
}

/**
 * A colleague's calendar shared with you to make changes in: from here on the request is theirs (as when
 * managing someone's calendar), and they're told what you did. False when it isn't shared that way.
 */
function actAsSharer(req, calId) {
  const s = calId && shareOf(req.user.id, calId);
  if (!s || !s.can_edit) return false;
  const owner = userById(s.owner_id);
  if (!owner || owner.disabled) return false;
  const by = req.user;
  req.sharedEditor = by;
  req.user = owner;
  delete req.body?.reminders; // yours stay yours; theirs aren't replaced
  const calName = q('SELECT name FROM user_calendars WHERE id = ?').get(calId)?.name;
  const what = req.method === 'POST' ? 'added' : req.method === 'DELETE' ? 'deleted' : 'changed';
  const title = req.method === 'DELETE' || !req.body?.title ? q('SELECT title FROM events WHERE id = ?').get(req.params.id || '')?.title : req.body.title;
  req.res.on('finish', () => {
    if (req.res.statusCode >= 300) return;
    bell([owner.id], { kind: 'invite', title: `${by.name} ${what} ${title ? `“${title}”` : 'an event'} in ${calName || 'your calendar'}`, body: null, link: '/calendar', actor: by.name });
    audit(req, `calendar.${what}_shared`, { target: `${owner.username}: ${title || ''}`, actor: by, org: by.org_id });
  });
  return true;
}
/** Events in calendars colleagues share with you (role 'shared'; can_edit when you may change them). */
function sharedEvents(userId, from, to) {
  const rows = q(`SELECT e.*, s.can_edit AS share_edit, o.name AS organizer_name, o.username AS organizer_email FROM events e
    JOIN user_calendar_shares s ON s.calendar_id = e.calendar_id AND s.user_id = ? JOIN users o ON o.id = e.owner_id
    WHERE e.owner_id != ? AND o.disabled = 0 AND e.start < ? AND (e.end >= ? OR (e.rrule IS NOT NULL AND (e.repeat_until IS NULL OR e.repeat_until >= ?)))
    AND NOT EXISTS (SELECT 1 FROM event_guests g WHERE g.event_id = e.id AND g.user_id = ?) ORDER BY e.start`).all(userId, userId, to, from, from, userId);
  return rows.map(({ share_edit, organizer_name, organizer_email, ...row }) => {
    const ev = outEvent(row);
    const full = { ...ev, attachments: attachmentsFor(ev, userId), role: 'shared', can_edit: !!share_edit, guests: allGuests(ev.id, userId), rooms: roomsOf(ev.id), reminders: [], organizer: { name: organizer_name, email: organizer_email } };
    return row.private && !share_edit ? maskPrivate(full) : full; // shared to look at: a private one is just "Busy"
  });
}
const ownsCalendar = (userId, calId) => !!q('SELECT 1 FROM user_calendars WHERE id = ? AND owner_id = ?').get(String(calId || ''), userId);

// Event templates: each person's own starting points for events they make often ("Weekly 1:1", "Client call"),
// keeping what such an event has (title, length, place, notes, guests, reminders, colour, calendar) but not when.
q(`CREATE TABLE IF NOT EXISTS event_templates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`).run();
export const MAX_EVENT_TEMPLATES = 30;
// When each was last used to start an event (the menu offers the latest first).
if (!q("SELECT 1 FROM pragma_table_info('event_templates') WHERE name = 'used_at'").get()) q('ALTER TABLE event_templates ADD COLUMN used_at INTEGER').run();
/** What a template keeps, cleaned: { title, minutes, all_day, location, description, color, guests, reminders, calendar_id }. */
export function cleanTemplate(e) {
  if (!e || typeof e !== 'object') throw bad('Nothing to keep');
  const minutes = Number(e.minutes);
  if (!e.all_day && !(Number.isInteger(minutes) && minutes >= 5 && minutes <= 24 * 60)) throw bad('A length from 5 minutes to a day');
  const guests = [...new Set((Array.isArray(e.guests) ? e.guests : []).map((g) => String(g?.email ?? g ?? '').trim().toLowerCase()).filter((g) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(g)))].slice(0, 100);
  const reminders = (Array.isArray(e.reminders) ? e.reminders : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 40320).slice(0, 5);
  return {
    title: String(e.title ?? '').slice(0, 300), minutes: e.all_day ? null : minutes, all_day: e.all_day ? 1 : 0,
    location: String(e.location ?? '').slice(0, 500), description: String(e.description ?? '').slice(0, 10000),
    color: /^#[0-9a-f]{6}$/i.test(String(e.color || '')) ? e.color : null, guests, reminders, calendar_id: e.calendar_id ? String(e.calendar_id) : null,
  };
}

/** Event templates ({ templates }, as Calendar templates.json has them): new ones added. { added, skipped } */
export function importEventTemplates(user, body) {
  const list = Array.isArray(body?.templates) ? body.templates.slice(0, MAX_EVENT_TEMPLATES) : [];
  if (!list.length) throw bad('There are no templates in that file');
  const incoming = list.map((t) => {
    const name = str(t?.name, { required: true, name: 'Template name', max: 60 });
    const data = cleanTemplate(t);
    if (data.calendar_id && !q('SELECT 1 FROM user_calendars WHERE id = ? AND owner_id = ?').get(data.calendar_id, user.id)) data.calendar_id = null;
    return { name, data };
  });
  let added = 0, skipped = 0;
  tx(() => {
    for (const t of incoming) {
      if (q('SELECT 1 FROM event_templates WHERE user_id = ? AND LOWER(name) = LOWER(?) AND data = ?').get(user.id, t.name, JSON.stringify(t.data))) { skipped++; continue; }
      if (q('SELECT COUNT(*) AS n FROM event_templates WHERE user_id = ?').get(user.id).n >= MAX_EVENT_TEMPLATES) throw bad(`At most ${MAX_EVENT_TEMPLATES} templates`);
      let name = t.name, n = 1;
      while (q('SELECT 1 FROM event_templates WHERE user_id = ? AND LOWER(name) = LOWER(?)').get(user.id, name)) name = `${t.name.slice(0, 54)} (${++n})`;
      q('INSERT INTO event_templates (id, user_id, name, data, created_at) VALUES (?, ?, ?, ?, ?)').run(uid(), user.id, name, JSON.stringify(t.data), Date.now());
      added++;
    }
  });
  return { added, skipped };
}

export default function calendarRoutes() {
  const r = Router();

  r.get('/templates', (req, res) => {
    res.json(q('SELECT id, name, data, used_at FROM event_templates WHERE user_id = ? ORDER BY name COLLATE NOCASE').all(req.user.id).map((t) => ({ id: t.id, name: t.name, used_at: t.used_at ?? null, ...JSON.parse(t.data) })));
  });
  // A template was used to start an event: your own only.
  r.post('/templates/:id/used', (req, res) => {
    if (!q('UPDATE event_templates SET used_at = ? WHERE id = ? AND user_id = ?').run(Date.now(), String(req.params.id), req.user.id).changes) throw notFound('Template not found');
    res.json({ ok: true });
  });
  r.post('/templates', (req, res) => {
    const name = str(req.body?.name, { required: true, name: 'Template name', max: 60 });
    const data = cleanTemplate(req.body?.event);
    if (q('SELECT COUNT(*) AS n FROM event_templates WHERE user_id = ?').get(req.user.id).n >= MAX_EVENT_TEMPLATES) throw bad(`At most ${MAX_EVENT_TEMPLATES} templates`);
    // The same name again replaces that template.
    const same = q('SELECT id FROM event_templates WHERE user_id = ? AND LOWER(name) = LOWER(?)').get(req.user.id, name);
    const id = same?.id || uid();
    if (same) q('UPDATE event_templates SET name = ?, data = ? WHERE id = ?').run(name, JSON.stringify(data), id);
    else q('INSERT INTO event_templates (id, user_id, name, data, created_at) VALUES (?, ?, ?, ?, ?)').run(id, req.user.id, name, JSON.stringify(data), Date.now());
    res.status(same ? 200 : 201).json({ id, name, ...data });
  });
  // Import templates (as Download your data's Calendar templates.json, or Export, gives them: [{ name, ...event }]).
  // One already here as it is is skipped; a name taken by a different one gets a number. A calendar that isn't one
  // of yours here is left out (the template goes on your main calendar): { added, skipped }.
  r.post('/templates/import', (req, res) => {
    res.json(importEventTemplates(req.user, req.body));
  });
  // Rename one of your templates: { name } (not one another of yours has).
  r.patch('/templates/:tid', (req, res) => {
    const name = str(req.body?.name, { required: true, name: 'Template name', max: 60 });
    const cur = q('SELECT id FROM event_templates WHERE id = ? AND user_id = ?').get(String(req.params.tid), req.user.id);
    if (!cur) throw notFound('Template not found');
    if (q('SELECT 1 FROM event_templates WHERE user_id = ? AND LOWER(name) = LOWER(?) AND id != ?').get(req.user.id, name, cur.id)) throw bad('You already have a template with that name');
    q('UPDATE event_templates SET name = ? WHERE id = ?').run(name, cur.id);
    res.json({ id: cur.id, name });
  });
  r.delete('/templates/:tid', (req, res) => {
    const n = q('DELETE FROM event_templates WHERE id = ? AND user_id = ?').run(String(req.params.tid), req.user.id).changes;
    if (!n) throw notFound('Template not found');
    res.json({ ok: true });
  });

  // A colleague's calendar they let you manage (x-calendar: their id): seeing, making, changing and
  // deleting their events, as them. Everything else stays your own. They're told what changed.
  const ON_THEIRS = [['GET', /^\/$/], ['GET', /^\/search$/], ['GET', /^\/feeds$/], ['POST', /^\/$/], ['PATCH', /^\/[\w-]+$/], ['DELETE', /^\/[\w-]+$/]];
  r.use((req, res, next) => {
    const id = req.get('x-calendar');
    if (!id || id === req.user.id) return next();
    const owner = userById(id);
    if (!owner || owner.org_id !== req.user.org_id || !canEditCalendar(owner.id, req.user.id)) return next(new HttpError(404, 'Calendar not found'));
    if (!ON_THEIRS.some(([m, re]) => m === req.method && re.test(req.path))) return next(bad('That isn’t available on a colleague’s calendar'));
    if (req.path === '/feeds') return res.json([]); // their subscriptions are theirs
    const by = req.user;
    req.calendarDelegate = { id: by.id, name: by.name };
    req.user = owner;
    if (req.method !== 'GET') {
      const what = req.method === 'POST' ? 'added' : req.method === 'DELETE' ? 'deleted' : 'changed';
      const title = req.method === 'DELETE' ? q('SELECT title FROM events WHERE id = ?').get(req.path.slice(1))?.title : req.body?.title;
      res.on('finish', () => {
        if (res.statusCode >= 300) return;
        bell([owner.id], { kind: 'invite', title: `${by.name} ${what} ${title ? `“${title}”` : 'an event'} on your calendar`, body: null, link: '/calendar', actor: by.name });
        audit(req, `calendar.${what}_for`, { target: `${owner.username}: ${title || ''}`, actor: by, org: by.org_id });
      });
    }
    next();
  });

  // Events overlapping [from, to)
  r.get('/', (req, res) => {
    const from = int(req.query.from ?? 0, 'from');
    const to = int(req.query.to ?? 8.64e15, 'to');
    // Repeating events count from their first date; the browser expands them in local time.
    // Your own events and the ones you're invited to.
    const rows = q(`SELECT e.*, g.status AS my_status, g.answer_note AS my_note, g.join_how AS my_join, o.name AS organizer_name, o.username AS organizer_email, o.org_id AS organizer_org_id, (SELECT og.name FROM orgs og WHERE og.id = o.org_id) AS organizer_org
                    FROM events e JOIN users o ON o.id = e.owner_id
                    LEFT JOIN event_guests g ON g.event_id = e.id AND g.user_id = ?
                    WHERE (e.owner_id = ? OR g.user_id IS NOT NULL) AND e.start < ?
                    AND (e.end >= ? OR (e.rrule IS NOT NULL AND (e.repeat_until IS NULL OR e.repeat_until >= ?))) ORDER BY e.start`)
      .all(req.user.id, req.user.id, to, from, from);
    const reminders = remindersFor(req.user.id, rows.map((row) => row.id));
    res.json([...rows.map((row) => {
      const mine = row.owner_id === req.user.id;
      const { my_status, my_note, my_join, organizer_name, organizer_email, organizer_org_id, organizer_org, ...ev } = row;
      const out = outEvent(ev);
      return { ...out, attachments: attachmentsFor(out, req.user.id), role: mine ? 'organizer' : 'guest', guests: allGuests(row.id, req.user.id), rooms: roomsOf(row.id), reminders: reminders.get(row.id) || [],
        ...(row.meet_code && { meet_live: namesIn(row.meet_code) }), // who's in its video meeting now
        ...(mine && row.task_id && { task: taskOfBlock(row.task_id, req.user.id) }),
        ...(mine ? {} : { my_status, my_note: my_note || null, my_join: my_join || null, organizer: { name: organizer_name, email: organizer_email, org_id: organizer_org_id, org: organizer_org } }) };
    }), ...sharedEvents(req.user.id, from, to), ...(req.query.feeds === '0' ? [] : feedEvents(req.user.id, from, to))]);
  });

  // Calendars you subscribe to by address (read-only): list, add { url, name?, color? }, refresh, rename/recolour, remove.
  // Meetings with someone (by email): yours they're invited to, theirs you're invited to, and
  // invitations from them by email. The last 5 and the next 5 (repeating ones by their next date).
  r.get('/with', (req, res) => {
    const a = String(req.query.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) throw bad('Give an email address');
    const me = req.user.id, t = Date.now();
    const rows = q(`SELECT DISTINCT e.* FROM events e
      LEFT JOIN users o ON o.id = e.owner_id
      WHERE e.recur_parent IS NULL AND (
        (e.owner_id = ? AND (EXISTS (SELECT 1 FROM event_outside_guests x WHERE x.event_id = e.id AND x.email = ?)
                          OR EXISTS (SELECT 1 FROM event_guests g JOIN users u ON u.id = g.user_id WHERE g.event_id = e.id AND u.username = ? COLLATE NOCASE)
                          OR LOWER(json_extract(e.ext_organizer, '$.email')) = ?))
        OR (o.username = ? COLLATE NOCASE AND EXISTS (SELECT 1 FROM event_guests g WHERE g.event_id = e.id AND g.user_id = ?)))
      ORDER BY e.start DESC LIMIT 500`).all(me, a, a, a, a, me);
    const when = (r) => {
      if (!r.rrule) return r.start;
      const occ = expand(outEvent(r), t, t + 400 * 864e5)[0]; // the next one, if any
      return occ ? occ.start : r.start;
    };
    const items = rows.map((r) => ({ id: r.id, title: r.title, start: when(r), end: when(r) + (r.end - r.start), all_day: !!r.all_day, location: r.location || null, repeats: !!r.rrule }));
    res.json({
      upcoming: items.filter((e) => e.end >= t).sort((x, y) => x.start - y.start).slice(0, 5),
      past: items.filter((e) => e.end < t).sort((x, y) => y.start - x.start).slice(0, 5),
    });
  });
  // Your own calendars besides the main one: list, add { name, color }, change { name?, color?, hidden? },
  // delete (with its events, or ?keep=1 to move them to your main calendar).
  r.get('/calendars', (req, res) => res.json(calendarsOf(req.user.id)));
  r.put('/calendars/order', (req, res) => { const list = orderCalendars(req.user.id, req.body?.ids); touch([req.user.id]); res.json(list); });
  r.post('/calendars', (req, res) => { const c = addCalendar(req.user.id, req.body || {}); touch([req.user.id]); res.status(201).json(c); });
  r.patch('/calendars/:id', (req, res) => {
    // Someone else's, shared with you: only whether you see it is yours to change.
    if (!ownsCalendar(req.user.id, req.params.id) && shareOf(req.user.id, req.params.id)) {
      if (req.body?.hidden !== undefined) q('UPDATE user_calendar_shares SET hidden = ? WHERE calendar_id = ? AND user_id = ?').run(req.body.hidden ? 1 : 0, req.params.id, req.user.id);
      touch([req.user.id]);
      return res.json(calendarsOf(req.user.id).find((c) => c.id === req.params.id));
    }
    const c = changeCalendar(req.user.id, req.params.id, req.body || {});
    touch([req.user.id, ...membersOf(c.id).map((m) => m.id)]);
    res.json(c);
  });
  // Share it: the whole list of colleagues ([{ id, can_edit }]). New ones are told.
  r.put('/calendars/:id/members', (req, res) => {
    const { calendar, added, removed } = setMembers(req.user.id, req.params.id, req.body?.members, (id) => {
      const u = userById(id);
      return !!u && !u.disabled && u.org_id === req.user.org_id;
    });
    const note = req.body?.message ? String(req.body.message).trim().slice(0, 500) : ''; // a message for the people added now
    if (added.length) bell(added, { kind: 'invite', title: `${req.user.name} shared the calendar “${calendar.name}” with you`, body: `${note ? `“${note}” · ` : ''}It’s under My calendars → Shared with me`, link: '/calendar', actor: req.user.name });
    touch([req.user.id, ...added, ...removed]);
    res.json(calendarsOf(req.user.id).find((c) => c.id === calendar.id));
  });
  r.delete('/calendars/:id', (req, res) => {
    // Someone else's, shared with you: take it off your list.
    if (!ownsCalendar(req.user.id, req.params.id) && shareOf(req.user.id, req.params.id)) {
      q('DELETE FROM user_calendar_shares WHERE calendar_id = ? AND user_id = ?').run(req.params.id, req.user.id);
      touch([req.user.id]);
      return res.json({ ok: true, left: true });
    }
    const c = ownCalendar(req.user.id, req.params.id);
    const members = membersOf(c.id).map((m) => m.id);
    res.on('finish', () => touch(members));
    const events = eventsIn(req.user.id, c.id);
    if (req.query.keep === '1') q('UPDATE events SET calendar_id = NULL WHERE calendar_id = ? AND owner_id = ?').run(c.id, req.user.id);
    else for (const ev of events) removeEvent(req, ev);
    q('DELETE FROM events WHERE calendar_id = ? AND owner_id = ?').run(c.id, req.user.id); // changed occurrences left over
    q('DELETE FROM user_calendars WHERE id = ?').run(c.id);
    touch([req.user.id]);
    res.json({ ok: true, events: events.length, kept: req.query.keep === '1' });
  });
  r.get('/feeds', (req, res) => res.json(feedsOf(req.user.id)));
  r.post('/feeds', async (req, res) => res.status(201).json(await addFeed(req.user.id, req.body || {})));
  r.post('/feeds/:id/refresh', async (req, res) => {
    const f = q('SELECT * FROM calendar_feeds WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!f) throw notFound();
    await refreshFeed(f);
    res.json(feedOf(f.id));
  });
  r.put('/feeds/order', (req, res) => { const list = orderFeeds(req.user.id, req.body?.ids); touch([req.user.id]); res.json(list); });
  r.patch('/feeds/:id', (req, res) => {
    const f = q('SELECT id FROM calendar_feeds WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!f) throw notFound();
    if (req.body?.name !== undefined) q('UPDATE calendar_feeds SET name = ? WHERE id = ?').run(String(req.body.name).trim().slice(0, 100) || 'Calendar', f.id);
    if (req.body?.color !== undefined) { if (!/^#[0-9a-f]{6}$/i.test(req.body.color)) throw bad('Pick a colour'); q('UPDATE calendar_feeds SET color = ? WHERE id = ?').run(req.body.color, f.id); }
    if (req.body?.hidden !== undefined) q('UPDATE calendar_feeds SET hidden = ? WHERE id = ?').run(req.body.hidden ? 1 : 0, f.id);
    touch([req.user.id]);
    res.json(feedOf(f.id));
  });
  r.delete('/feeds/:id', (req, res) => {
    const n = q('DELETE FROM calendar_feeds WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id).changes;
    if (!n) throw notFound();
    touch([req.user.id]);
    res.json({ ok: true });
  });

  // Search your events (and invitations) by words in the title, place or notes. Each result is
  // dated by its next time (repeating events) or its own; coming ones first, then past ones, newest first.
  r.get('/search', (req, res) => {
    const words = fold(String(req.query.q || '')).match(/[\p{L}\p{N}@._'-]+/gu)?.slice(0, 8) || []; // (accents don't matter)
    if (!words.length) return res.json([]);
    const like = words.map(() => "fold(COALESCE(e.title, '') || ' ' || COALESCE(e.location, '') || ' ' || COALESCE(e.description, '')) LIKE ? ESCAPE '!'");
    const rows = q(`SELECT e.*, g.status AS my_status FROM events e LEFT JOIN event_guests g ON g.event_id = e.id AND g.user_id = ?
                    WHERE (e.owner_id = ? OR g.user_id IS NOT NULL) AND ${like.join(' AND ')} ORDER BY e.start DESC LIMIT 500`)
      .all(req.user.id, req.user.id, ...words.map((w) => `%${w.replace(/[%_!]/g, (x) => `!${x}`)}%`));
    const now = Date.now();
    const found = rows.map((row) => {
      const ev = outEvent(row);
      let at = { start: ev.start, end: ev.end };
      if (ev.rrule) {
        const next = expand(ev, now, now + 3 * 366 * 864e5)[0];
        const last = next ? null : expand(ev, ev.start, now).pop();
        at = next || last || at;
      }
      return { id: ev.id, title: ev.title, location: ev.location, all_day: ev.all_day, color: ev.color, repeats: !!ev.rrule,
        role: ev.owner_id === req.user.id ? 'organizer' : 'guest', my_status: row.my_status || undefined, start: at.start, end: at.end, upcoming: at.end >= now };
    });
    const coming = found.filter((e) => e.upcoming).sort((a, b) => a.start - b.start);
    const past = found.filter((e) => !e.upcoming).sort((a, b) => b.start - a.start);
    res.json([...coming, ...past].slice(0, 50));
  });

  // A calendar file (.ics) from another calendar app: its events are added to yours.
  r.post('/import', express.text({ type: () => true, limit: '20mb' }), (req, res) => {
    const cal = req.query.calendar ? ownCalendar(req.user.id, req.query.calendar) : null;
    const r2 = importCalendar(req.user.id, req.body, String(req.query.tz || 'UTC'), cal?.id ?? null, cal?.color ?? null);
    if (r2.error) throw bad(r2.error);
    if (r2.added) touch([req.user.id]);
    res.json(r2);
  });
  // Your own events as one calendar file.
  r.get('/export', (req, res) => {
    if (req.query.ids !== undefined) {
      // ?ids=a,b,…: just those events (any you may open), in one file, each time zone once.
      const ids = [...new Set(String(req.query.ids).split(',').map((x) => x.trim()).filter(Boolean))];
      if (!ids.length || ids.length > 200) throw bad('Choose up to 200 events');
      const rows = ids.map((id) => { const row = q('SELECT * FROM events WHERE id = ?').get(id); if (!mayOpenEvent(row, req.user.id)) throw notFound(); return row; });
      const zones = new Map(), bodies = [];
      for (const row of rows) {
        const one = icsOfRow(row).replace(/\r\n[ \t]/g, '\u0000'); // folded lines kept whole while splitting
        for (const z of one.match(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/g) || []) { const tzid = /TZID:([^\r\n]*)/.exec(z)?.[1]; if (tzid && !zones.has(tzid)) zones.set(tzid, z); }
        bodies.push(...(one.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || []));
      }
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="events.ics"`);
      return res.send(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Workspace//Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', ...zones.values(), ...bodies, 'END:VCALENDAR', ''].join('\r\n').replace(/\u0000/g, '\r\n '));
    }
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    // ?calendar=<id> (or main) downloads just that one.
    const which = req.query.calendar === 'main' ? { id: null, name: req.user.name } : req.query.calendar ? ownCalendar(req.user.id, req.query.calendar) : undefined;
    const file = which ? `${String(which.name).replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'calendar'}.ics` : 'calendar.ics';
    if (req.query.format === 'csv') {
      // The same events as a spreadsheet (?tz= for the times), in the layout Outlook and Google Calendar use.
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      const name = file.replace(/\.ics$/, '.csv');
      res.setHeader('Content-Disposition', `attachment; filename="calendar.csv"; filename*=UTF-8''${encodeURIComponent(name)}`);
      return res.send(exportCalendarCsv(req.user.id, which, zoneOrUtc(String(req.query.tz || 'UTC'))));
    }
    res.setHeader('Content-Disposition', `attachment; filename="calendar.ics"; filename*=UTF-8''${encodeURIComponent(file)}`);
    res.send(exportCalendar(req.user.id, which));
  });

  // Open in Sheets: the rows Export as CSV gives (?tz for the times), as a spreadsheet in your Drive. { calendar: id | 'main' } for one.
  r.post('/sheet', (req, res) => {
    const which = req.body?.calendar === 'main' ? { id: null, name: req.user.name } : req.body?.calendar ? ownCalendar(req.user.id, req.body.calendar) : undefined;
    const rows = calendarRows(req.user.id, which, zoneOrUtc(String(req.body?.tz || 'UTC')));
    if (rows.length < 2) throw bad('There are no events to put in a spreadsheet');
    const name = `${which ? which.name : 'My calendar'} (events)`.slice(0, 200);
    const json = JSON.stringify(sheetFromRows(rows, { header: true, name: 'Events' }));
    const id = insertFile({ owner: req.user.id, parentId: null, name, kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, events: rows.length - 1 });
  });
  r.post('/', (req, res) => {
    // An id chosen by the app (an event made offline): sending it again returns the event made the first time.
    const want = typeof req.body?.id === 'string' && /^[A-Za-z0-9_-]{16,40}$/.test(req.body.id) ? req.body.id : null;
    if (want) {
      const had = q('SELECT * FROM events WHERE id = ?').get(want);
      if (had) {
        if (had.owner_id !== req.user.id) throw bad('That id is taken');
        const made = outEvent(had);
        return res.json({ ...made, attachments: attachmentsFor(made, req.user.id), role: 'organizer', guests: allGuests(want, req.user.id), rooms: roomsOf(want), reminders: remindersOf(want, req.user.id) });
      }
    }
    if (req.body?.calendar_id && !ownsCalendar(req.user.id, req.body.calendar_id)) actAsSharer(req, req.body.calendar_id); // a colleague's, shared to change
    const e = readEvent(req.body);
    // Check the guests before saving anything, so a refused invitation leaves no event behind.
    const guests = req.body.guests !== undefined && !SPECIAL.includes(e.kind) ? readGuests(req.user, req.body.guests) : null;
    const attachments = req.body.attachments !== undefined ? readAttachments(req.user, req.body.attachments) : [];
    const id = want || uid();
    const tz = req.body.tz ? zoneOrUtc(req.body.tz) : null;
    // "This event" of a repeating one: remember which series and occurrence it replaces (phones show it as part of the series).
    const of = req.body.recurrence_of;
    const parent = of && !e.rrule ? q('SELECT id FROM events WHERE id = ? AND owner_id = ? AND rrule IS NOT NULL').get(String(of.id || ''), req.user.id) : null;
    e.meet_code = SPECIAL.includes(e.kind) ? null : readMeet(req.body, req.user);
    const calendarId = calendarFor(req.user.id, req.body.calendar_id ?? (parent ? q('SELECT calendar_id FROM events WHERE id = ?').get(parent.id).calendar_id : null));
    q(`INSERT INTO events (id, owner_id, title, description, location, start, end, all_day, color, rrule, exdates, repeat_until, tz, recur_parent, recur_id, kind, meet_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, req.user.id, e.title, e.description ?? null, e.location ?? null, e.start, e.end, e.all_day ?? 0, e.color ?? null,
        e.rrule ? JSON.stringify(e.rrule) : null, JSON.stringify(e.exdates || []), repeatUntil(e), tz, parent?.id ?? null, parent ? int(of.occurrence, 'occurrence') : null, e.kind ?? null, e.meet_code);
    const reminders = setReminders(id, req.user.id, req.body.reminders);
    if (attachments.length) q('UPDATE events SET attachments = ? WHERE id = ?').run(JSON.stringify(attachments), id);
    if (calendarId) q('UPDATE events SET calendar_id = ? WHERE id = ?').run(calendarId, id);
    if (e.show_as || e.private) q('UPDATE events SET show_as = ?, private = ? WHERE id = ?').run(e.show_as ?? null, e.private ?? 0, id);
    if (guests) {
      const { added } = setGuests(id, guests.inside);
      const outside = setOutside(id, guests.outside);
      const saved = outEvent(q('SELECT * FROM events WHERE id = ?').get(id));
      shareAttachments(req.user, id); // before they're told, so the files open from the invitation
      notify(req.user, saved, added, 'invite', req.body.tz, baseUrl(req));
      declineAway(req.user, saved, added);
      notifyOutside(req.user, saved, outside.added, 'invite', { base: baseUrl(req), tz });
      touch(added.map((g) => g.id));
    }
    if (req.body.rooms !== undefined && !SPECIAL.includes(e.kind)) setRooms(req.user, q('SELECT * FROM events WHERE id = ?').get(id), req.body.rooms);
    touch([req.user.id, ...peopleOf(calendarId)]); // your other tabs (and their reminders) see it too, and whoever shares its calendar
    const made = outEvent(q('SELECT * FROM events WHERE id = ?').get(id));
    const autoReply = awayReply(req, made, tz);
    res.status(201).json({ ...made, attachments: attachmentsFor(made, req.user.id), role: 'organizer', guests: allGuests(id, req.user.id), rooms: roomsOf(id), reminders, ...(autoReply && { auto_reply: autoReply }) });
  });

  // Copy a week: { from (when the week starts), weeks: [1..8] (how many weeks on: each gets a copy), guests, tz }.
  // Your own one-off events starting that week (not repeating ones, nor a changed time of one), each moved by whole
  // days in its own time zone (9:00 stays 9:00 across a clock change), with its details, colour, calendar and your
  // reminders. Guests come too only with { guests: true } (they're invited); rooms never (book them again).
  r.post('/copy-week', (req, res) => {
    const from = Number(req.body?.from);
    if (!Number.isFinite(from)) throw bad('Say which week: from');
    const weeks = [...new Set((Array.isArray(req.body?.weeks) ? req.body.weeks : [req.body?.weeks]).map(Number))];
    if (!weeks.length || weeks.some((w) => !Number.isInteger(w) || w < 1 || w > 8)) throw bad('Copy to 1 to 8 weeks later');
    const tz = zoneOrUtc(req.body?.tz || 'UTC');
    const src = q(`SELECT * FROM events WHERE owner_id = ? AND start >= ? AND start < ? AND rrule IS NULL AND recur_parent IS NULL ORDER BY start`)
      .all(req.user.id, from, from + 7 * 864e5 + 3600e3); // (an hour's grace for a week with a clock change)
    if (!src.length) return res.json({ copied: 0, ids: [] });
    if (src.length * weeks.length > 300) throw bad('That would make over 300 events: copy fewer weeks');
    const withGuests = !!req.body?.guests;
    const ids = [];
    const shift = (t, zone, days) => { const w = wallClock(t, zone); return fromWallClock(w.y, w.m, w.d + days, w.h, w.mi, w.s, w.ms, zone); };
    for (const k of weeks.sort((a, b) => a - b)) for (const ev of src) {
      const zone = ev.all_day ? tz : zoneOrUtc(ev.tz || tz);
      const start = shift(ev.start, zone, 7 * k), end = shift(ev.end, zone, 7 * k);
      const id = uid();
      q(`INSERT INTO events (id, owner_id, title, description, location, start, end, all_day, color, rrule, exdates, repeat_until, tz, kind, meet_code, calendar_id, show_as, private, attachments)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', NULL, ?, ?, NULL, ?, ?, ?, ?)`)
        .run(id, req.user.id, ev.title, ev.description, ev.location, start, end, ev.all_day, ev.color, ev.tz, ev.kind, ev.calendar_id, ev.show_as, ev.private ?? 0, ev.attachments);
      setReminders(id, req.user.id, remindersOf(ev.id, req.user.id));
      if (withGuests && !SPECIAL.includes(ev.kind)) {
        // As they'd be invited now: colleagues still here and reachable; people outside only while email is on.
        const inside = guestsOf(ev.id).map((g) => q('SELECT id, username, name FROM users WHERE id = ? AND disabled = 0').get(g.id)).filter((u) => u && canReach(req.user, u.id));
        const outsideEmails = mailEnabled() ? outsideOf(ev.id).map((g) => g.email) : [];
        if (inside.length || outsideEmails.length) {
          const { added } = setGuests(id, inside);
          const outside = setOutside(id, outsideEmails);
          const saved = outEvent(q('SELECT * FROM events WHERE id = ?').get(id));
          notify(req.user, saved, added, 'invite', ev.tz || tz, baseUrl(req));
          declineAway(req.user, saved, added);
          notifyOutside(req.user, saved, outside.added, 'invite', { base: baseUrl(req), tz: ev.tz || tz });
          touch(added.map((g) => g.id));
        }
      }
      ids.push(id);
    }
    touch([req.user.id, ...[...new Set(src.map((e) => e.calendar_id).filter(Boolean))].flatMap((c) => peopleOf(c))]);
    audit(req, 'event.copy_week', { target: `${src.length} event${src.length === 1 ? '' : 's'}`, details: { weeks, guests: withGuests } });
    res.status(201).json({ copied: ids.length, events: src.length, ids });
  });

  r.patch('/:id', (req, res) => {
    let existing = q('SELECT * FROM events WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
    if (!existing) { // in a colleague's calendar shared with you to change
      const ev = q('SELECT * FROM events WHERE id = ?').get(req.params.id);
      if (ev?.calendar_id && actAsSharer(req, ev.calendar_id)) existing = ev;
    }
    if (!existing) throw notFound();
    if (req.sharedEditor && req.body.calendar_id !== undefined && req.body.calendar_id !== existing.calendar_id) throw bad('Only its owner can move it to another calendar');
    const before = outEvent(existing);
    const e = readEvent(req.body, before);
    const guests = req.body.guests !== undefined ? readGuests(req.user, SPECIAL.includes(e.kind) ? [] : req.body.guests) : null; // before changing anything
    const attachments = req.body.attachments !== undefined ? readAttachments(req.user, req.body.attachments, before.attachments) : null;
    const tz = req.body.tz ? zoneOrUtc(req.body.tz) : existing.tz;
    e.meet_code = SPECIAL.includes(e.kind) ? null : readMeet(req.body, req.user, before.meet_code);
    const changed = detailsChanged(before, e);
    if (before.start !== e.start || before.end !== e.end) q('UPDATE event_guests SET proposed_start = NULL, proposed_end = NULL, proposal_note = NULL WHERE event_id = ?').run(e.id);
    q(`UPDATE events SET title = ?, description = ?, location = ?, start = ?, end = ?, all_day = ?, color = ?, rrule = ?, exdates = ?, repeat_until = ?,
       tz = ?, sequence = sequence + ?, kind = ?, meet_code = ? WHERE id = ?`)
      .run(e.title, e.description, e.location, e.start, e.end, e.all_day, e.color, e.rrule ? JSON.stringify(e.rrule) : null, JSON.stringify(e.exdates || []), repeatUntil(e),
        tz, changed ? 1 : 0, e.kind ?? null, e.meet_code, e.id);
    if (attachments) q('UPDATE events SET attachments = ? WHERE id = ?').run(attachments.length ? JSON.stringify(attachments) : null, e.id);
    if (req.body.show_as !== undefined || req.body.private !== undefined) q('UPDATE events SET show_as = ?, private = ? WHERE id = ?').run(e.show_as ?? null, e.private ?? 0, e.id);
    if (req.body.calendar_id !== undefined) { // moving it to another of your calendars (its changed occurrences go along)
      const to = calendarFor(req.user.id, req.body.calendar_id);
      q('UPDATE events SET calendar_id = ? WHERE (id = ? OR recur_parent = ?) AND owner_id = ?').run(to, e.id, e.id, req.user.id);
    }
    const saved = outEvent(q('SELECT * FROM events WHERE id = ?').get(e.id));
    if (req.body.reminders !== undefined) setReminders(e.id, req.user.id, req.body.reminders);
    let removed = [];
    let added = [];
    let outside = { added: [], kept: outsideOf(e.id), removed: [] };
    if (guests) {
      const change = setGuests(e.id, guests.inside);
      removed = change.removed;
      added = change.added;
      outside = setOutside(e.id, guests.outside);
      shareAttachments(req.user, e.id);
      notify(req.user, saved, change.added, 'invite', req.body.tz, baseUrl(req));
      declineAway(req.user, saved, change.added);
      notify(req.user, saved, removed.map((id) => q('SELECT id, username, name FROM users WHERE id = ?').get(id)).filter(Boolean), 'cancel', req.body.tz, baseUrl(req));
    }
    // People outside only see what we email them: new guests are invited, the others get the update.
    const opts = { base: baseUrl(req), tz };
    notifyOutside(req.user, saved, outside.added, 'invite', opts);
    if (changed) notifyOutside(req.user, saved, outside.kept, 'update', opts);
    // Colleagues see the change in their calendar at once; an email tells them it happened.
    if (changed) notify(req.user, saved, guestsOf(e.id).filter((g) => !added.some((a) => a.id === g.id)).map((g) => ({ username: g.email, name: g.name })), 'update', tz, baseUrl(req));
    notifyOutside(req.user, saved, outside.removed, 'cancel', opts);
    touch([req.user.id, ...guestsOf(e.id).map((g) => g.id), ...removed, ...peopleOf(existing.calendar_id), ...peopleOf(q('SELECT calendar_id FROM events WHERE id = ?').get(e.id)?.calendar_id)]);
    // Rooms: as asked, or (when the time changed) the same ones checked again.
    if (req.body.rooms !== undefined || (changed && roomsOf(e.id).length)) setRooms(req.user, q('SELECT * FROM events WHERE id = ?').get(e.id), req.body.rooms ?? roomsOf(e.id).map((x) => x.id));
    if (attachments && !guests) shareAttachments(req.user, e.id);
    const autoReply = awayReply(req, saved, saved.tz);
    res.json({ ...saved, attachments: attachmentsFor(saved, req.user.id), role: 'organizer', guests: allGuests(e.id, req.user.id), rooms: roomsOf(e.id), reminders: remindersOf(e.id, req.user.id), ...(autoReply && { auto_reply: autoReply }) });
  });

  // Meeting notes: the organizer makes a document for the event (or gets the one already made). It's
  // attached to the event, and colleagues invited can edit it.
  // One event as a calendar file (.ics), for adding it to another calendar app or passing it on: for its
  // organiser, its guests, and people who can see its calendar (shared, or the owner's details).
  // Who may open one event (its .ics, or a card for a link to it): its organiser, its guests, and people
  // who can see its calendar (shared, or the owner's details). A private event only for those who could
  // change it or are in it: someone who may only look at the calendar would learn what it is.
  const mayOpenEvent = (row, me) => {
    if (!row) return false;
    const guest = !!q('SELECT 1 FROM event_guests WHERE event_id = ? AND user_id = ?').get(row.id, me);
    const may = row.owner_id === me || guest
      || (row.calendar_id && q('SELECT 1 FROM user_calendar_shares WHERE calendar_id = ? AND user_id = ?').get(row.calendar_id, me))
      || (!row.calendar_id && seesDetails(row.owner_id, me));
    if (!may) return false;
    if (row.private && row.owner_id !== me && !guest
      && !(row.calendar_id ? q('SELECT 1 FROM user_calendar_shares WHERE calendar_id = ? AND user_id = ? AND can_edit = 1').get(row.calendar_id, me) : canEditCalendar(row.owner_id, me))) return false;
    return true;
  };

  // A link to an event, pasted in Chat: what, when, where, who organises it and your answer, for a card.
  // Chat with guests: the event's own private channel (the organiser and the colleagues invited; people outside
  // the company aren't in Chat). Made the first time, the same one after, with anyone invited since added.
  // For the organiser and the guests. { id, created, added }.
  r.post('/:id/chat', async (req, res) => {
    const row = q('SELECT * FROM events WHERE id = ?').get(req.params.id);
    const me = req.user.id;
    if (!mayOpenEvent(row, me)) throw notFound();
    const guests = guestsOf(row.id);
    if (row.owner_id !== me && !guests.some((g) => g.id === me)) throw forbidden('Only the organiser and the guests can chat about it');
    const { eventChannel } = await import('./chat.js');
    const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    const when = new Date(row.start).toISOString().slice(0, 10);
    const out = eventChannel(req.user, { aboutId: row.id, existingId: row.chat_channel_id, title: row.title, when, people: [row.owner_id, ...guests.map((g) => g.id)], link: `${base}/calendar?event=${row.id}` });
    if (out.id !== row.chat_channel_id) q('UPDATE events SET chat_channel_id = ? WHERE id = ?').run(out.id, row.id);
    res.json(out);
  });

  r.get('/:id/preview', (req, res) => {
    const row = q('SELECT * FROM events WHERE id = ?').get(req.params.id);
    const me = req.user.id;
    if (!mayOpenEvent(row, me)) throw notFound();
    const guests = guestsOf(row.id);
    res.json({
      id: row.id, title: row.title || '(No title)', start: row.start, end: row.end, all_day: !!row.all_day, tz: row.tz || null,
      location: row.location || null, repeats: !!row.rrule,
      organizer_name: q('SELECT name FROM users WHERE id = ?').get(row.owner_id)?.name || null, mine: row.owner_id === me,
      my_status: guests.find((g) => g.id === me)?.status || null,
      guests: guests.length + outsideOf(row.id).length, yes: guests.filter((g) => g.status === 'yes').length,
    });
  });

  /** One event (a row) as a calendar file: its changed occurrences, organiser and guests too. */
  const icsOfRow = (row) => {
    const e = outEvent(row);
    const overrides = e.rrule ? q('SELECT * FROM events WHERE recur_parent = ? ORDER BY recur_id').all(e.id).map((o) => ({ ...o, recurrenceId: o.recur_id })) : [];
    const organizer = q('SELECT name, username AS email FROM users WHERE id = ?').get(row.owner_id);
    const attendees = [...guestsOf(e.id).map((g) => ({ name: g.name, email: g.email || g.username, status: g.status })), ...outsideOf(e.id).map((o) => ({ email: o.email, status: o.status }))];
    return buildIcs(e, { method: 'PUBLISH', uid: row.ical_uid || icsUid(e), sequence: row.sequence || 0, tz: row.tz, overrides, organizer, attendees: attendees.filter((a) => a.email) });
  };
  r.get('/:id/ics', (req, res) => {
    const row = q('SELECT * FROM events WHERE id = ?').get(req.params.id);
    if (!mayOpenEvent(row, req.user.id)) throw notFound();
    const ics = icsOfRow(row);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    const name = `${String(row.title || 'Event').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim().slice(0, 80) || 'Event'}.ics`;
    res.setHeader('Content-Disposition', `attachment; filename="event.ics"; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.send(ics);
  });

  // Guest list in Sheets: who's invited to one of your events and how they've answered, as a new spreadsheet (a row each:
  // name, email, answer, their note, colleague or from outside), you first as the organizer.
  r.post('/:id/guests-sheet', (req, res) => {
    const row = q('SELECT * FROM events WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
    if (!row) throw notFound();
    const guests = guestsOf(row.id), outside = outsideOf(row.id);
    if (!guests.length && !outside.length) throw bad('This event has no guests');
    const said = (st) => ({ yes: 'Going', no: 'Not going', maybe: 'Maybe' }[st] || 'Not answered');
    const rows = [['Name', 'Email', 'Answer', 'Note', 'Guest'],
      [req.user.name, req.user.email || req.user.username, 'Organizer', '', 'Colleague'],
      ...guests.filter((g) => g.id !== req.user.id).map((g) => [g.name, g.email, said(g.status), g.answer_note || '', 'Colleague']),
      ...outside.map((g) => ['', g.email, said(g.status), g.answer_note || '', 'From outside'])];
    const json = JSON.stringify(sheetFromRows(rows, { header: true, name: 'Guests' }));
    const id = insertFile({ owner: req.user.id, parentId: null, name: `${row.title || 'Event'} (guests)`.slice(0, 200), kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, guests: guests.length + outside.length });
  });

  r.post('/:id/notes', (req, res) => {
    const row = q('SELECT * FROM events WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
    if (!row) throw notFound();
    if (SPECIAL.includes(row.kind)) throw bad('Out of office and focus time have no meeting notes');
    const ev = outEvent(row);
    const kept = row.notes_id && q('SELECT id FROM files WHERE id = ? AND trashed = 0').get(row.notes_id);
    let id = kept?.id;
    if (!id) {
      if (ev.attachments.length >= MAX_ATTACHMENTS) throw bad(`At most ${MAX_ATTACHMENTS} attachments`);
      const tz = zoneOrUtc(req.body?.tz || row.tz || 'UTC');
      const content = JSON.stringify(notesContent(ev, { organizer: { id: req.user.id, name: req.user.name, email: req.user.email }, guests: guestsOf(ev.id), outside: outsideOf(ev.id), tz }));
      id = insertFile({ owner: req.user.id, parentId: null, name: notesName(ev, tz), kind: 'doc', content, size: Buffer.byteLength(content) });
    }
    // Attached (again, if someone took it off the event).
    if (!ev.attachments.some((a) => a.id === id)) {
      if (ev.attachments.length >= MAX_ATTACHMENTS) throw bad(`At most ${MAX_ATTACHMENTS} attachments`);
      const attachments = [...ev.attachments.filter((a) => a.id !== row.notes_id), { id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, kind: 'doc', mime: null }];
      q('UPDATE events SET notes_id = ?, attachments = ? WHERE id = ?').run(id, JSON.stringify(attachments), ev.id);
    }
    shareAttachments(req.user, ev.id); // colleagues invited can write in it
    touch([req.user.id, ...guestsOf(ev.id).map((g) => g.id)]);
    res.status(kept ? 200 : 201).json({ id, created: !kept });
  });

  // Your own reminders of an event you organise or are invited to.
  r.put('/:id/reminders', (req, res) => {
    const ev = q(`SELECT e.id, e.owner_id FROM events e LEFT JOIN event_guests g ON g.event_id = e.id AND g.user_id = ?
                  WHERE e.id = ? AND (e.owner_id = ? OR g.user_id IS NOT NULL)`).get(req.user.id, req.params.id, req.user.id);
    if (!ev) throw notFound();
    const reminders = setReminders(ev.id, req.user.id, req.body.reminders);
    touch([req.user.id]);
    res.json({ reminders });
  });

  // Deleted for good before the 30 days are up: one, or all of yours (never by someone managing your calendar).
  const ownBin = (req) => { if (req.calendarDelegate) throw bad('That isn’t available on a colleague’s calendar'); };
  r.delete('/trash/:id', (req, res) => {
    ownBin(req);
    if (!q('DELETE FROM event_trash WHERE id = ? AND owner_id = ?').run(String(req.params.id), req.user.id).changes) throw notFound('Not in your recently deleted events');
    res.json({ deleted: 1 });
  });
  r.delete('/trash', (req, res) => { ownBin(req); res.json({ deleted: q('DELETE FROM event_trash WHERE owner_id = ?').run(req.user.id).changes }); });
  r.delete('/:id', (req, res) => {
    let ev = q('SELECT * FROM events WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
    if (!ev) { const other = q('SELECT * FROM events WHERE id = ?').get(req.params.id); if (other?.calendar_id && actAsSharer(req, other.calendar_id)) ev = other; }
    if (!ev) throw notFound();
    const people = peopleOf(ev.calendar_id);
    const undo = keepForUndo(ev, req.user.id);
    removeEvent(req, ev);
    touch(people);
    res.json({ ok: true, undo });
  });
  // Several of your own events deleted at once (from search results): every one checked first; guests are told
  // as for one. undo: the ones that can come back (as for one: not those with guests, who were told).
  r.post('/delete-many', (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))];
    if (!ids.length) throw bad('Choose some events');
    if (ids.length > 100) throw bad('100 events at a time at most');
    const evs = ids.map((id) => { const ev = q('SELECT * FROM events WHERE id = ? AND owner_id = ?').get(id, req.user.id); if (!ev) throw notFound('Only your own events can be deleted here'); return ev; });
    const undo = [];
    for (const ev of evs) {
      const people = peopleOf(ev.calendar_id);
      if (keepForUndo(ev, req.user.id)) undo.push(ev.id);
      removeEvent(req, ev);
      touch(people);
    }
    res.json({ deleted: evs.length, undo });
  });
  // One colour for several of your own events at once (their changed occurrences too). Every one checked first.
  r.post('/color-many', (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))];
    if (!ids.length) throw bad('Choose some events');
    if (ids.length > 100) throw bad('100 events at a time at most');
    const color = String(req.body?.color || '');
    if (!COLOR_RE.test(color)) throw bad('Invalid color');
    const evs = ids.map((id) => { const ev = q('SELECT * FROM events WHERE id = ? AND owner_id = ?').get(id, req.user.id); if (!ev) throw notFound('Only your own events can be changed here'); return ev; });
    const people = new Set([req.user.id]);
    tx(() => { for (const ev of evs) {
      for (const p of peopleOf(ev.calendar_id)) people.add(p);
      q('UPDATE events SET color = ? WHERE (id = ? OR recur_parent = ?) AND owner_id = ?').run(color, ev.id, ev.id, req.user.id);
    } });
    touch([...people]);
    res.json({ changed: evs.length });
  });
  // Several of your own events moved to another of your calendars at once (null: My calendar); their changed
  // occurrences go along, as moving one does. Every one checked first.
  r.post('/move-many', (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))];
    if (!ids.length) throw bad('Choose some events');
    if (ids.length > 100) throw bad('100 events at a time at most');
    const to = calendarFor(req.user.id, req.body?.calendar_id ?? null);
    const evs = ids.map((id) => { const ev = q('SELECT * FROM events WHERE id = ? AND owner_id = ?').get(id, req.user.id); if (!ev) throw notFound('Only your own events can be moved here'); return ev; });
    const people = new Set([req.user.id, ...peopleOf(to)]);
    tx(() => { for (const ev of evs) {
      for (const p of peopleOf(ev.calendar_id)) people.add(p);
      q('UPDATE events SET calendar_id = ? WHERE (id = ? OR recur_parent = ?) AND owner_id = ?').run(to, ev.id, ev.id, req.user.id);
    } });
    touch([...people]);
    res.json({ moved: evs.length });
  });
  // Your recently deleted events (kept 30 days), newest first: { id, name, start, deleted_at, until }.
  r.get('/trash', (req, res) => {
    q('DELETE FROM event_trash WHERE deleted_at < ?').run(Date.now() - EVENT_UNDO_MS);
    res.json(q('SELECT id, deleted_at, rows FROM event_trash WHERE owner_id = ? ORDER BY deleted_at DESC').all(req.user.id).map((t) => {
      const ev = JSON.parse(t.rows)[0] || {};
      return { id: t.id, name: ev.title || '(No title)', start: ev.start, all_day: !!ev.all_day, deleted_at: t.deleted_at, until: t.deleted_at + EVENT_UNDO_MS };
    }));
  });
  // Undo a delete (within 30 days): the event comes back as it was.
  r.post('/trash/:id/restore', (req, res) => {
    const t = q('SELECT * FROM event_trash WHERE id = ? AND owner_id = ? AND deleted_at >= ?').get(String(req.params.id), req.user.id, Date.now() - EVENT_UNDO_MS);
    if (!t) throw notFound('Not in your recently deleted events');
    tx(() => {
      for (const row of JSON.parse(t.rows)) if (!q('SELECT 1 FROM events WHERE id = ?').get(row.id)) insertRow('events', row);
      for (const r0 of JSON.parse(t.reminders)) q('INSERT OR IGNORE INTO event_reminders (event_id, user_id, minutes) VALUES (?, ?, ?)').run(r0.event_id, r0.user_id, r0.minutes);
      q('DELETE FROM event_trash WHERE id = ?').run(t.id);
    });
    touch([req.user.id, ...peopleOf(JSON.parse(t.rows)[0].calendar_id)]);
    res.json({ ok: true, id: t.id });
  });

  // A guest suggests another time (answering maybe or no as well), or takes their suggestion back
  // (start: null). The organizer is told, and can move the event to it.
  r.post('/:id/propose', (req, res) => {
    const ev = q('SELECT * FROM events WHERE id = ?').get(req.params.id);
    const mine = ev && q('SELECT 1 FROM event_guests WHERE event_id = ? AND user_id = ?').get(ev.id, req.user.id);
    if (!ev || !mine) throw notFound();
    if (ev.rrule) throw bad('For a repeating event, message the organizer instead');
    if (req.body.start === null) {
      q('UPDATE event_guests SET proposed_start = NULL, proposed_end = NULL, proposal_note = NULL WHERE event_id = ? AND user_id = ?').run(ev.id, req.user.id);
      touch([ev.owner_id, req.user.id]);
      return res.json({ ok: true });
    }
    const start = int(req.body.start, 'start'), end = int(req.body.end, 'end');
    if (end <= start || end - start > 31 * 864e5) throw bad('The new time must end after it starts');
    if (start === ev.start && end === ev.end) throw bad('That is the time it already has');
    const status = ['maybe', 'no'].includes(req.body.status) ? req.body.status : 'maybe';
    const note = str(req.body.note, { max: 500, name: 'Note' }) || null;
    q('UPDATE event_guests SET status = ?, proposed_start = ?, proposed_end = ?, proposal_note = ? WHERE event_id = ? AND user_id = ?').run(status, start, end, note, ev.id, req.user.id);
    bell([ev.owner_id], { kind: 'invite', title: `${req.user.name || req.user.username} proposed a new time for “${ev.title}”`,
      body: `${whenText({ ...outEvent(ev), start, end, all_day: 0 }, req.body.tz || ev.tz || 'UTC')}${note ? ` · “${note}”` : ''}`, link: '/calendar', actor: req.user.name });
    touch([ev.owner_id, req.user.id]);
    res.json({ ok: true, status });
  });

  // A guest's answer: yes, maybe or no.
  // Running late (from half an hour before until it ends): the organiser or a guest says by how much; everyone
  // else on the event is told (bell and a pop-up), and the event shows it for that time of it. at: the start of
  // the time of it (for a repeating event, the occurrence).
  r.get('/:id/late', (req, res) => {
    const ev = q('SELECT * FROM events WHERE id = ?').get(req.params.id);
    if (!ev || !mayOpenEvent(ev, req.user.id)) throw notFound();
    const at = Number(req.query.at) || ev.start;
    res.json(lateOf(ev.id, at));
  });
  r.post('/:id/late', async (req, res) => {
    const ev = q('SELECT * FROM events WHERE id = ?').get(req.params.id);
    if (!ev) throw notFound();
    const guests = q("SELECT user_id FROM event_guests WHERE event_id = ? AND status != 'no'").all(ev.id).map((g) => g.user_id);
    if (ev.owner_id !== req.user.id && !guests.includes(req.user.id)) throw notFound();
    const minutes = Number(req.body?.minutes);
    if (![5, 10, 15, 30].includes(minutes)) throw bad('Running 5, 10, 15 or 30 minutes late');
    const at = Number(req.body?.at) || ev.start;
    const t = Date.now();
    if (t < at - 30 * 60e3 || t > at + (ev.end - ev.start)) throw bad('You can say you’re running late from half an hour before it starts until it ends');
    q(`INSERT INTO event_late (event_id, occurrence, user_id, minutes, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (event_id, occurrence, user_id) DO UPDATE SET minutes = excluded.minutes, at = excluded.at`).run(ev.id, at, req.user.id, minutes, t);
    const others = [...new Set([ev.owner_id, ...guests])].filter((id) => id !== req.user.id);
    const text = `${req.user.name} is running ${minutes} minutes late for “${ev.title}”`;
    bell(others, { kind: 'invite', title: `⏱ ${text}`, body: '', link: `/calendar?event=${ev.id}`, actor: req.user.name });
    sendTo(others, { type: 'running-late', text, event_id: ev.id, at });
    // The event's own channel (Chat with guests), if it has one: said there too, as a message from you.
    if (ev.chat_channel_id) {
      try { (await import('./chat.js')).postToChannel(ev.chat_channel_id, req.user, `⏱ Running ${minutes} minutes late`); } catch { /* archived, or you've left it */ }
    }
    // Guests outside Workspace (invited by email) get an email from you, when this server has email.
    if (mailEnabled()) {
      const outside = outsideOf(ev.id).filter((g) => g.status !== 'no');
      const when = whenText({ ...ev, start: at, end: at + (ev.end - ev.start), rrule: null }, req.body?.tz || ev.tz);
      for (const g of outside) {
        smtpFor(req.user).sendMail({ from: { name: req.user.name, address: req.user.username }, to: g.email, subject: `Running ${minutes} minutes late: ${ev.title}`,
          text: [`${req.user.name} is running ${minutes} minutes late for:`, '', ev.title, when, '', 'This was sent from their calendar.'].join('\n') })
          .catch((err) => console.error('[calendar] running-late email failed:', err.message));
      }
    }
    res.json(lateOf(ev.id, at));
  });

  r.post('/:id/rsvp', (req, res) => {
    const status = String(req.body.status || '');
    if (!ANSWERS.includes(status)) throw bad('Answer yes, maybe or no');
    const ev = q('SELECT owner_id, title FROM events WHERE id = ?').get(req.params.id);
    const note = req.body.note !== undefined ? answerNote(req.body.note) : undefined;
    // How they'll be there (only when coming): 'room' or 'video'; left as it was when not given.
    if (req.body.how !== undefined && req.body.how !== null && !JOIN_HOW.includes(req.body.how)) throw bad('Join in the room or on video');
    if (status === 'no') q('UPDATE event_guests SET join_how = NULL WHERE event_id = ? AND user_id = ?').run(req.params.id, req.user.id);
    else if (req.body.how !== undefined) q('UPDATE event_guests SET join_how = ? WHERE event_id = ? AND user_id = ?').run(req.body.how, req.params.id, req.user.id);
    const info = note !== undefined
      ? q('UPDATE event_guests SET status = ?, answer_note = ? WHERE event_id = ? AND user_id = ?').run(status, note, req.params.id, req.user.id)
      : q('UPDATE event_guests SET status = ? WHERE event_id = ? AND user_id = ?').run(status, req.params.id, req.user.id);
    if (!ev || !info.changes) throw notFound();
    if (note) bell([ev.owner_id], { kind: 'invite', title: `${req.user.name || req.user.username} answered ${{ yes: 'Yes', maybe: 'Maybe', no: 'No' }[status]} to “${ev.title}”`, body: note, link: '/calendar', actor: req.user.name });
    touch([ev.owner_id, req.user.id]);
    res.json({ ok: true, status });
  });

  return r;
}

/** No account needed: people outside the server answer their invitation. Mounted at /api/public/invites. */
export function publicInviteRoutes() {
  const r = Router();
  r.use((req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); res.setHeader('Cache-Control', 'private, no-store'); next(); });
  const find = (token) => {
    const g = q(`SELECT g.email, g.status, g.token, g.answer_note, e.*, o.name AS organizer_name, o.username AS organizer_email, o.disabled AS organizer_disabled
                 FROM event_outside_guests g JOIN events e ON e.id = g.event_id JOIN users o ON o.id = e.owner_id WHERE g.token = ?`).get(String(token || ''));
    if (!g || g.organizer_disabled) throw new HttpError(404, 'This invitation is no longer valid. The event may have been cancelled, or you were taken off the guest list.');
    return g;
  };
  const shown = (g) => ({
    title: g.title, start: g.start, end: g.end, all_day: !!g.all_day, location: g.location, description: isGroupBooking(g.id) ? null : g.description,
    rrule: g.rrule ? JSON.parse(g.rrule) : null, when: whenText(outEvent(g), g.tz), email: g.email, status: g.status, note: g.answer_note || null,
    organizer: { name: g.organizer_name, email: g.organizer_email },
  });

  r.get('/:token', (req, res) => res.json(shown(find(req.params.token))));

  r.post('/:token/answer', (req, res) => {
    const g = find(req.params.token);
    const status = String(req.body.status || '');
    if (!ANSWERS.includes(status)) throw bad('Answer yes, maybe or no');
    const note = answerNote(req.body.note);
    q('UPDATE event_outside_guests SET status = ?, answered_at = ?, answer_note = ? WHERE token = ?').run(status, Date.now(), note, g.token);
    if (note) bell([g.owner_id], { kind: 'invite', title: `${g.email} answered ${{ yes: 'Yes', maybe: 'Maybe', no: 'No' }[status]} to “${g.title}”`, body: note, link: '/calendar', actor: null });
    touch([g.owner_id]);
    res.json(shown({ ...g, status, answer_note: note }));
  });

  // "Add to my calendar" for apps that didn't pick up the emailed invitation.
  r.get('/:token/ics', (req, res) => {
    const g = find(req.params.token);
    const e = isGroupBooking(g.id) ? { ...outEvent(g), description: null } : outEvent(g);
    const ics = buildIcs(e, { method: 'PUBLISH', uid: icsUid(e), sequence: g.sequence || 0, tz: g.tz,
      organizer: { name: g.organizer_name, email: g.organizer_email }, attendees: [{ email: g.email, status: g.status }] });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${String(g.title).replace(/[^\w .-]+/g, '').trim().slice(0, 60) || 'event'}.ics"`);
    res.send(ics);
  });
  return r;
}
