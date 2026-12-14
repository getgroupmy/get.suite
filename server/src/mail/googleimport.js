// Importing mail from Gmail and Google Workspace by signing in at Google (OAuth), for accounts where
// app passwords are off (common in Google Workspace). The person is sent to Google's own sign-in page,
// says yes to Workspace reading their mail, and comes back; the usual IMAP import (imap.gmail.com, with
// XOAUTH2) runs with the access Google gives, which isn't kept. Their Google password never comes here.
//
// Each company makes an OAuth client in Google Cloud once (a "Web application", with this server's
// /api/mail/import/google/callback as its redirect URI) and gives its ID and secret in Admin → Company
// settings. The secret is stored on this server and never sent back to the browser.
import crypto, { createHash } from 'node:crypto';
import { contactsFromFile } from '../contactfiles.js';
import { Router } from 'express';
import { audit } from '../audit.js';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { q, tx, FILES_DIR } from '../db.js';
import { checkQuota } from '../tenancy.js';
import { snapshot } from '../routes/files.js';
import { bad } from '../util.js';
import { startImport } from './importer.js';
import { setRooms } from '../routes/rooms.js';
import { setReminders, remindersOf, readReminders } from '../reminders.js';
import { cleanCalPrefs } from '../calprefs.js';
import { setPhoto } from '../contactphotos.js';
import '../routes/location.js';
import { googleCalendars, googleCalendarSettings, googleContactPhoto, googleEventColor, googleEventKind, googleContacts, googleContactGroups, googleDriveItems, googleComments, calendarIcs, eventToIcs, personToVcard } from '../migrate/googleapi.js';
import { intoDrive } from '../routes/takeout.js';
import { importCalendar } from '../calimport.js';
import { addCalendar } from '../mycalendars.js';
import { importContacts, makeGroup } from '../routes/contacts.js';
import { sendTo } from '../hub.js';
import { sync as syncShares } from '../groups.js';

for (const col of ['g_client_id', 'g_client_secret']) {
  if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === col)) q(`ALTER TABLE orgs ADD COLUMN ${col} TEXT`).run();
}
const AUTH = () => process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const IMAP_HOST = () => process.env.GOOGLE_IMAP_HOST || 'imap.gmail.com';
export const GOOGLE_SCOPE = 'openid email https://mail.google.com/';
/** For bringing calendars and contacts (Settings → Move here): read-only, nothing else. */
export const GOOGLE_DATA_SCOPE = 'openid email https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/contacts.readonly https://www.googleapis.com/auth/drive.readonly';
const STATE_TTL = 10 * 60e3;

/** The company's Google client, or null: { clientId, secret }. */
export function googleAppOf(orgId) {
  const o = q('SELECT g_client_id, g_client_secret FROM orgs WHERE id = ?').get(orgId);
  return o?.g_client_id && o?.g_client_secret ? { clientId: o.g_client_id, secret: o.g_client_secret } : null;
}
/** An admin's settings, checked: Google client IDs end in .apps.googleusercontent.com. */
export function cleanGoogleApp({ client_id: clientId, client_secret: secret }) {
  const id = String(clientId ?? '').trim();
  if (id && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) throw bad('A Google client ID ends in .apps.googleusercontent.com');
  const s = secret === undefined ? undefined : String(secret).trim();
  if (s !== undefined && s && !/^[\w-]{10,100}$/.test(s)) throw bad('That doesn’t look like a Google client secret');
  return { clientId: id || null, secret: s };
}
export const redirectUri = (base) => `${base.replace(/\/$/, '')}/api/mail/import/google/callback`;

// Sign-ins on their way (by state): { userId, verifier, email, at }.
const states = new Map();
const b64url = (b) => Buffer.from(b).toString('base64url');

/** Where to send the person: Google's sign-in, for this company's client, with PKCE and a one-time state. */
export function googleSignInUrl(user, { email = '', base, what = 'mail' }) {
  const app = googleAppOf(user.org_id);
  if (!app) throw bad('Your company hasn’t set up importing from Google yet (Admin → Company settings)');
  for (const [k, v] of states) if (Date.now() - v.at > STATE_TTL) states.delete(k);
  const state = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  states.set(state, { userId: user.id, verifier, at: Date.now(), what: what === 'data' ? 'data' : 'mail' });
  const u = new URL(AUTH());
  for (const [k, v] of Object.entries({
    client_id: app.clientId, redirect_uri: redirectUri(base), response_type: 'code', scope: what === 'data' ? GOOGLE_DATA_SCOPE : GOOGLE_SCOPE, access_type: 'online', prompt: 'consent',
    state, code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', ...(email && { login_hint: String(email).trim() }),
  })) u.searchParams.set(k, v);
  return u.toString();
}

/** The address in an ID token Google just gave us (over TLS, straight from Google: its payload is enough here). */
function emailOf(idToken) {
  try { const p = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url')); return p.email_verified === false ? null : String(p.email || '').toLowerCase() || null; } catch { return null; }
}

/** Google sent the person back: swap the code, then start the import. → the import, or throws (with a message for the person). */
export async function finishGoogleSignIn(user, { code, state, error, base }, { start = startImport, bringData = null } = {}) {
  const s = states.get(String(state || ''));
  states.delete(String(state || ''));
  if (error) throw bad(error === 'access_denied' ? 'You didn’t let Workspace read your Google mail, so nothing was imported' : `Google said: ${String(error).slice(0, 100)}`);
  if (!s || s.userId !== user.id || Date.now() - s.at > STATE_TTL) throw bad('That sign-in link has expired or isn’t yours: start the import again');
  const app = googleAppOf(user.org_id);
  if (!app) throw bad('Your company hasn’t set up importing from Google');
  const r = await fetch(TOKEN(), {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code || ''), client_id: app.clientId, client_secret: app.secret, redirect_uri: redirectUri(base), code_verifier: s.verifier }),
  }).catch((e) => ({ ok: false, json: async () => ({ error_description: e.message }) }));
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) throw bad(`Google didn’t complete the sign-in: ${String(t.error_description || t.error || 'no access given').slice(0, 200)}`);
  if (s.what === 'data') {
    // Calendars and contacts (whichever of the two the person allowed): brought in now. → { what: 'data', result }
    const scope = String(t.scope || GOOGLE_DATA_SCOPE);
    if (!/calendar\.readonly|contacts\.readonly|drive\.readonly/.test(scope)) throw bad('Google didn’t give access to your calendar, contacts or Drive (tick their boxes when asked)');
    // A whole Drive can take a while: in the background, its progress on the Settings page (googleJobOf).
    const what = { calendar: /calendar\.readonly/.test(scope), contacts: /contacts\.readonly/.test(scope), drive: /drive\.readonly/.test(scope) };
    const job = { status: 'importing', step: null, started_at: Date.now() };
    jobs.set(user.id, job);
    const tell = () => sendTo([user.id], { type: 'google-import', job: googleJobOf(user.id) });
    (bringData || bringGoogleData)(user, t.access_token, what, (step) => { job.step = step; tell(); })
      .then((result) => { Object.assign(job, { status: 'done', result, finished_at: Date.now() }); audit(null, 'takeout.restore', { actor: user, details: { from: 'Google', ...result } }); tell(); })
      .catch((e) => { Object.assign(job, { status: 'error', error: String(e.message || e).slice(0, 300), finished_at: Date.now() }); tell(); });
    return { what: 'data', started: true };
  }
  if (!String(t.scope || GOOGLE_SCOPE).includes('https://mail.google.com/')) throw bad('Google didn’t give access to the mail (tick the box for Gmail when asked)');
  const email = emailOf(t.id_token);
  if (!email) throw bad('Google didn’t say which address signed in');
  return start(user, { host: IMAP_HOST(), port: 993, username: email, accessToken: t.access_token });
}

// The events brought from someone's Google calendars: when each was last changed there, and how it was here when
// brought (so a later run can tell one changed at Google from one changed here).
q(`CREATE TABLE IF NOT EXISTS google_events_brought (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, uid TEXT NOT NULL, updated INTEGER, sig TEXT, PRIMARY KEY (user_id, uid))`).run();
// The guests a meeting was given from Google, with what each had answered there (so a later run can tell an answer
// changed at Google from one given here, and a guest taken off there from one added here).
q(`CREATE TABLE IF NOT EXISTS google_guests_brought (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, email TEXT NOT NULL, status TEXT, PRIMARY KEY (event_id, email))`).run();
// The rooms a meeting was given from Google (so a later run can tell a room it left there from one added here).
q('CREATE TABLE IF NOT EXISTS google_event_rooms_brought (event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, room_id TEXT NOT NULL, PRIMARY KEY (event_id, room_id))').run();
// (extra: whether it was shown as free and its reminders, as Google had them when it was brought)
try { q('ALTER TABLE google_events_brought ADD COLUMN extra TEXT').run(); } catch { /* there already */ }
// The labels of someone's Google Contacts already made groups here: the group made from each (none when a group of
// that name was here already) and the addresses it was given from Google, so a later run adds only who is new.
q('CREATE TABLE IF NOT EXISTS google_contact_groups_brought (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, group_id TEXT, emails TEXT, PRIMARY KEY (user_id, gid))').run();
// The Google contacts already brought: the contact here made from each, the card as Google had it (card), and the
// contact here as the move left it (sig), so one changed at Google since can be updated unless it was changed here too.
q(`CREATE TABLE IF NOT EXISTS google_contacts_brought (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, contact_id TEXT, card TEXT, sig TEXT, PRIMARY KEY (user_id, gid))`).run();
const CONTACT_COLS = ['name', 'email', 'phone', 'company', 'title', 'address', 'website', 'notes', 'birthday', 'more_emails', 'more_phones'];
const contactSig = (c) => JSON.stringify(CONTACT_COLS.map((k) => c[k] ?? null));
const cardHash = (card) => createHash('sha1').update(card).digest('hex');
// The Drive files attached to an event at Google (their ids there), and which of them were attached here since
// (once the files themselves had been brought): one taken off the event here afterwards isn't put back.
q(`CREATE TABLE IF NOT EXISTS google_event_files (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, uid TEXT NOT NULL, gids TEXT NOT NULL, done TEXT, PRIMARY KEY (user_id, uid))`).run();
// The shortcuts a person had in their Google Drive: what each points at (its id at Google), the folder here it was
// in (when that folder came in the same run; else their My Drive), and whether it has been made here (done).
q(`CREATE TABLE IF NOT EXISTS google_shortcuts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, target TEXT NOT NULL, parent_id TEXT, done INTEGER, PRIMARY KEY (user_id, gid))`).run();
// The folders that came from Google (by their id there) and the folders here they became: whose is a person's id,
// or drive:<company id> for the folders of the company's shared drives. (For links and shortcuts to them.)
q('CREATE TABLE IF NOT EXISTS google_folders_brought (whose TEXT NOT NULL, gid TEXT NOT NULL, file_id TEXT NOT NULL, PRIMARY KEY (whose, gid))').run();
/** Remember which folders here the folders among these items became (ids: each one's path → its id here). */
export const rememberFolders = (whose, items, ids) => tx(() => { for (const x of items) if (x.dir && x.gid && ids.get(x.path)) q('INSERT OR REPLACE INTO google_folders_brought (whose, gid, file_id) VALUES (?, ?, ?)').run(whose, x.gid, ids.get(x.path)); });
// Whose Google Calendar settings were looked at (and taken, when they had set none here): once each.
q('CREATE TABLE IF NOT EXISTS google_calprefs_seen (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE)').run();
// The contacts whose photo at Google was looked at (and taken, when they had one and none here): once each.
q('CREATE TABLE IF NOT EXISTS google_contact_photos_seen (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, PRIMARY KEY (user_id, gid))').run();
export const eventSig = (e) => JSON.stringify([e.title, e.description || '', e.location || '', e.start, e.end, e.all_day ? 1 : 0, e.rrule || '', e.exdates || '[]']);
// The files of someone's Google Drive already brought here, by their id at Google (so a later run brings only new ones).
q(`CREATE TABLE IF NOT EXISTS google_files_brought (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, file_id TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (user_id, gid))`).run();
if (!q('PRAGMA table_info(google_files_brought)').all().some((c) => c.name === 'modified')) q('ALTER TABLE google_files_brought ADD COLUMN modified INTEGER').run(); // when it was last changed at Google, as brought

/**
 * A calendar shared by name at Google is shared the same way here, with colleagues who have an account (and the
 * members of a Google group brought here): to see it, or to change it too. Nobody is taken off. → did anyone get it
 */
function shareCalendarAsAtGoogle(user, calId, shared) {
  const want = new Map(); // user id → may change it
  for (const s of shared || []) {
    const ids = s.group
      ? q('SELECT m.user_id AS id FROM group_members m WHERE m.group_id = ?').all(groupFromGoogle(user.org_id, s.group) || '').map((r) => r.id)
      : [q('SELECT id FROM users WHERE org_id = ? AND username = ? COLLATE NOCASE AND disabled = 0').get(user.org_id, s.email)?.id];
    for (const id of ids) if (id && id !== user.id) want.set(id, want.get(id) || !!s.edit);
  }
  let got = 0;
  for (const [id, edit] of want) {
    const had = q('SELECT can_edit FROM user_calendar_shares WHERE calendar_id = ? AND user_id = ?').get(calId, id);
    if (!had) { q('INSERT INTO user_calendar_shares (calendar_id, user_id, can_edit, hidden, created_at) VALUES (?, ?, ?, 0, ?)').run(calId, id, edit ? 1 : 0, Date.now()); got++; }
    else if (edit && !had.can_edit) q('UPDATE user_calendar_shares SET can_edit = 1 WHERE calendar_id = ? AND user_id = ?').run(calId, id);
  }
  if (want.size) sendTo([...want.keys()], { type: 'events-changed' });
  return got > 0;
}

/**
 * What Google knows about each file and folder just brought (items → ids, their ids here) is kept: a file's days
 * (last changed and made, so Drive sorts by date as it did at Google), its description, and, with `starFor`
 * (the person whose Drive it is), their stars.
 */
export function detailsAsAtGoogle(items, ids, starFor = null) {
  tx(() => {
    for (const x of items) {
      const id = ids.get(x.path);
      if (!id) continue;
      if (!x.dir && x.modified > 0) q('UPDATE files SET updated_at = ?, created_at = ? WHERE id = ?').run(x.modified, x.created > 0 && x.created <= x.modified ? x.created : x.modified, id);
      if (x.description?.trim()) q('UPDATE files SET description = ? WHERE id = ?').run(x.description.slice(0, 2000), id);
      if (starFor && x.starred) q('INSERT OR IGNORE INTO file_stars (user_id, file_id, created_at) VALUES (?, ?, ?)').run(starFor, id, Date.now());
    }
  });
}

/**
 * Files brought before that have changed at Google since: the copy here becomes the newer one, with what was here
 * kept as an earlier version. One changed here as well since it was brought is left as it is here (counted).
 * A newer copy Google won't give is left for the next run (the one here stays): its name is in `failed`.
 * So is one whose newer copy doesn't fit in the storage here: its name is in `tight`.
 * → { updated, left, failed: [names], tight: [names] }
 */
export async function updateChanged(user, items, kept = null) {
  // (kept: for a shared drive, its own record of what was brought: { rows: gid → { file_id, modified, at }, mark(gid, modified, at) })
  const rows = kept?.rows || new Map(q('SELECT gid, file_id, modified, at FROM google_files_brought WHERE user_id = ?').all(user.id).map((r) => [r.gid, r]));
  const mark = kept?.mark || ((gid, modified, t) => q('UPDATE google_files_brought SET modified = ?, at = ? WHERE user_id = ? AND gid = ?').run(modified, t, user.id, gid));
  let updated = 0, left = 0;
  const failed = [], tight = [];
  for (const x of items) {
    const r = !x.dir && x.gid ? rows.get(x.gid) : null;
    if (!r || !r.modified || !x.modified || x.modified <= r.modified) continue;
    const f = q("SELECT id, parent_id, updated_at FROM files WHERE id = ? AND kind = 'file' AND trashed = 0").get(r.file_id);
    if (!f) continue; // deleted here: not brought back
    if (f.updated_at > r.at) { left++; continue; }
    // (a newer copy whose listed size already can't fit isn't downloaded at all)
    if (x.size > 0) { try { checkQuota(user.org_id, x.size, user.id); } catch { tight.push(x.path.split('/').pop()); continue; } }
    const storage = crypto.randomUUID();
    const at = path.join(FILES_DIR, storage);
    try { await pipeline(x.stream(), fs.createWriteStream(at)); }
    catch { fs.rmSync(at, { force: true }); failed.push(x.path.split('/').pop()); continue; }
    try {
      const size = fs.statSync(at).size;
      try { checkQuota(user.org_id, size, user.id); }
      catch { fs.rmSync(at, { force: true }); tight.push(x.path.split('/').pop()); continue; }
      const t = Date.now();
      tx(() => {
        snapshot(f.id);
        q('UPDATE files SET storage = ?, size = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?').run(storage, size, x.modified, user.id, f.id); // (its day at Google)
        mark(x.gid, x.modified, t);
      });
      updated++;
    } catch (e) { fs.rmSync(at, { force: true }); throw bad(`Couldn’t read “${x.path}” from Google Drive: ${e.message}`); }
  }
  return { updated, left, failed, tight };
}
const CAL_COLORS = ['#039be5', '#7986cb', '#33b679', '#8e24aa', '#e67c73', '#f6bf26', '#f4511e', '#616161'];
/**
 * Bring the person's Google calendars (the main one into theirs, each other as a calendar of its own, the
 * same one again next time) and contacts (people already here are skipped). → { calendar, contacts }
 */
/**
 * The events of someone's own Google calendars that a move brings, by their iCal ids: a series once, without the
 * cancelled ones and those that can't be made into an event. (For counting what is at Google against what is here.)
 */
export const eventsAtGoogle = (cals) => [...new Set(cals.flatMap((c) => c.events).filter((ev) => !ev.recurringEventId && ev.status !== 'cancelled' && eventToIcs(ev)).map((ev) => ev.iCalUID || `${ev.id}@google.com`))];
/**
 * How many of those are here for this person: brought into their calendar (also when deleted here since), in it
 * already, or a colleague's meeting here they are a guest of (their own copy of it isn't brought).
 */
export const eventsHere = (user, uids) => {
  const got = new Set(q('SELECT uid FROM google_events_brought WHERE user_id = ?').all(user.id).map((r) => r.uid));
  return uids.filter((uid) => got.has(uid) || !!q('SELECT 1 FROM events WHERE owner_id = ? AND ical_uid = ?').get(user.id, uid)
    || !!q('SELECT 1 FROM events e JOIN event_guests g ON g.event_id = e.id AND g.user_id = ? WHERE e.ical_uid = ? AND e.recur_parent IS NULL').get(user.id, uid)).length;
};
export async function bringGoogleData(user, token, { calendar = true, contacts = true, drive = false, aclToken = null, sayUnshared = false, seen = null } = {}, onStep = () => {}) {
  // (seen: filled with what was listed at Google — files: [{ gid, name }], contacts: [gid], events: [uid] — for the run's own count afterwards)
  const out = {};
  if (calendar) {
    onStep('calendar');
    const cals = await googleCalendars(token, { aclToken }).catch((e) => { throw bad(`Couldn’t read your Google calendars: ${e.message}`); });
    const res = { added: 0, skipped: 0, calendars: [] };
    if (seen) seen.events = eventsAtGoogle(cals);
    const known = new Map(q('SELECT uid, updated, sig, extra FROM google_events_brought WHERE user_id = ?').all(user.id).map((r) => [r.uid, r]));
    const fresh = new Set(); // the events added or updated this time
    const me = String(user.username).toLowerCase();
    // (an occurrence of a repeating event changed or deleted on its own is listed apart, and goes by its series' id)
    const uidOf = (ev) => ev.iCalUID || `${ev.recurringEventId || ev.id}@google.com`;
    const mains = cals.flatMap((c) => c.events).filter((ev) => !ev.recurringEventId);
    const colleagues = new Map(q('SELECT id, username FROM users WHERE org_id = ? AND disabled = 0').all(user.org_id).map((u) => [u.username.toLowerCase(), u.id]));
    const mine = (ev) => !ev.organizer || !!ev.organizer.self || String(ev.organizer.email || '').toLowerCase() === me;
    // Their copy of a meeting a colleague organised isn't brought when that colleague's meeting is here already
    // with them as a guest: they see that one (it would show twice).
    const guestCopy = (ev) => {
      const by = mine(ev) ? null : colleagues.get(String(ev.organizer.email || '').toLowerCase());
      return !!by && by !== user.id && !!q('SELECT 1 FROM events e JOIN event_guests g ON g.event_id = e.id AND g.user_id = ? WHERE e.owner_id = ? AND e.ical_uid = ? AND e.recur_parent IS NULL').get(user.id, by, uidOf(ev));
    };
    for (const [i, c] of cals.entries()) {
      let calId = null;
      if (!c.primary) {
        const name = String(c.name).slice(0, 60) || 'Google calendar';
        calId = q('SELECT id FROM user_calendars WHERE owner_id = ? AND name = ? COLLATE NOCASE').get(user.id, name)?.id;
        if (!calId) { try { calId = addCalendar(user.id, { name, color: c.color || CAL_COLORS[i % CAL_COLORS.length] }).id; } catch { calId = null; } }
        if (calId) res.calendars.push(name);
        if (calId && shareCalendarAsAtGoogle(user, calId, c.shared)) res.shared = (res.shared || 0) + 1;
        if (calId && c.shared === null && sayUnshared) res.sharing_unread = (res.sharing_unread || 0) + 1; // Google wouldn't say who it is shared with
      }
      // An event brought before and changed at Google since is made as it is there now, unless it was changed here too.
      // (a series counts as changed when any occurrence changed on its own was)
      const stamp = new Map();
      for (const ev of c.events) stamp.set(uidOf(ev), Math.max(stamp.get(uidOf(ev)) || 0, Date.parse(ev.updated) || 0));
      const r = importCalendar(user.id, calendarIcs(c.events.filter((ev) => !guestCopy(ev))), 'UTC', calId, null, {
        update: (uid, row) => { const k = known.get(uid), at = stamp.get(uid); return !k?.updated || !at || at <= k.updated ? null : eventSig(row) === k.sig ? 'update' : 'leave'; },
        saved: (uid, row) => { fresh.add(uid); q('INSERT OR REPLACE INTO google_events_brought (user_id, uid, updated, sig) VALUES (?, ?, ?, ?)').run(user.id, uid, stamp.get(uid) || null, eventSig(row)); },
      });
      for (const ev of c.events) {
        const gids = ev.recurringEventId || ev.status === 'cancelled' ? [] : [...new Set((ev.attachments || []).map((a) => a?.fileId).filter((x) => typeof x === 'string' && x))].slice(0, 20);
        if (gids.length && !guestCopy(ev)) q('INSERT INTO google_event_files (user_id, uid, gids) VALUES (?, ?, ?) ON CONFLICT(user_id, uid) DO UPDATE SET gids = excluded.gids').run(user.id, uidOf(ev), JSON.stringify(gids));
      }
      if (!r.error) { res.added += r.added; res.skipped += r.skipped; if (r.updated) res.updated = (res.updated || 0) + r.updated; if (r.changed_here) res.changed_here = (res.changed_here || 0) + r.changed_here; }
    }
    // An event brought before that Google no longer has (deleted there since) is removed here too, when it is as it
    // was brought; one changed here is kept. Only when every calendar was read in full and Google still has events.
    const still = new Set(mains.map(uidOf));
    if (still.size && !cals.some((c) => c.partial)) {
      for (const [uid, k] of known) {
        if (still.has(uid) || !k.sig) continue;
        const row = q('SELECT * FROM events WHERE owner_id = ? AND ical_uid = ? AND recur_parent IS NULL').get(user.id, uid);
        if (row && eventSig(row) === k.sig) { q('DELETE FROM events WHERE id = ? OR recur_parent = ?').run(row.id, row.id); res.removed = (res.removed || 0) + 1; }
        q('DELETE FROM google_events_brought WHERE user_id = ? AND uid = ?').run(user.id, uid);
      }
    }
    // Private at Google, private here: also for an event brought earlier (before that was kept, or made private
    // there since), whether or not it was changed here. Never the other way: what is private here stays private.
    for (const ev of mains) {
      if (ev.status === 'cancelled' || (ev.visibility !== 'private' && ev.visibility !== 'confidential')) continue;
      if (q('UPDATE events SET private = 1 WHERE owner_id = ? AND ical_uid = ? AND COALESCE(private, 0) = 0').run(user.id, uidOf(ev)).changes) res.made_private = (res.made_private || 0) + 1;
    }
    // Out of office and focus time at Google are the same kind of event here (so invitations during time off are
    // declined, and focus time counts as such), when they came this time.
    for (const ev of mains) {
      const kind = googleEventKind(ev);
      if (kind && fresh.has(uidOf(ev)) && ev.status !== 'cancelled') q('UPDATE events SET kind = ? WHERE owner_id = ? AND ical_uid = ? AND kind IS NULL').run(kind, user.id, uidOf(ev));
    }
    // Free or busy, reminders and colour: an event changed at Google since it was brought has them as they are there now,
    // each unless it was changed here meanwhile (reminders left on Google's default aren't carried).
    const extrasOf = (ev) => [ev.transparency === 'transparent' ? 'free' : null,
      ev.reminders && ev.reminders.useDefault === false ? readReminders([...new Set((ev.reminders.overrides || []).map((o) => Number(o?.minutes)).filter((m) => Number.isInteger(m) && m >= 0 && m <= 40320))].slice(0, 5)) : null, googleEventColor(ev)];
    for (const ev of mains) {
      const uid = uidOf(ev);
      if (!fresh.has(uid) || ev.status === 'cancelled') continue;
      const row = q('SELECT * FROM events WHERE owner_id = ? AND ical_uid = ? AND recur_parent IS NULL').get(user.id, uid);
      if (!row) continue;
      const g = extrasOf(ev);
      let b = null;
      try { b = JSON.parse(known.get(uid)?.extra || 'null'); } catch { b = null; }
      if (Array.isArray(b)) {
        let n = 0;
        if (g[0] !== b[0] && (row.show_as || null) === b[0]) n += q('UPDATE events SET show_as = ? WHERE id = ?').run(g[0], row.id).changes;
        if (g[1] && JSON.stringify(g[1]) !== JSON.stringify(b[1] || []) && JSON.stringify(remindersOf(row.id, user.id)) === JSON.stringify(b[1] || [])) { setReminders(row.id, user.id, g[1]); n++; }
        if (b.length > 2 && g[2] !== b[2] && (row.color || null) === b[2]) n += q('UPDATE events SET color = ? WHERE id = ?').run(g[2], row.id).changes; // (its colour, the same way)
        if (n) res.settings_changed = (res.settings_changed || 0) + 1;
      }
      q('UPDATE google_events_brought SET extra = ? WHERE user_id = ? AND uid = ?').run(JSON.stringify(g), user.id, uid);
    }
    // Rooms: a meeting this person organised at Google, in a room that was brought over with the company's rooms
    // (migrate/googledomain.js), has that room booked here when it came (or changed) this time and has no room here
    // yet: booked when the room is free then, as when someone adds it by hand.
    let roomOf = new Map();
    try { roomOf = new Map(q('SELECT email, room_id FROM google_rooms_brought WHERE org_id = ?').all(user.org_id).map((r) => [r.email, r.room_id])); } catch { /* no rooms were ever brought */ }
    if (roomOf.size) {
      for (const ev of mains) {
        const uid = uidOf(ev);
        if (!fresh.has(uid) || ev.status === 'cancelled' || !mine(ev)) continue;
        const want = [...new Set((ev.attendees || []).filter((a) => a?.resource && a.responseStatus !== 'declined').map((a) => roomOf.get(String(a.email || '').toLowerCase())).filter(Boolean))];
        const row = q('SELECT * FROM events WHERE owner_id = ? AND ical_uid = ? AND recur_parent IS NULL').get(user.id, uid);
        if (!row) continue;
        const here = q('SELECT room_id, status FROM event_rooms WHERE event_id = ?').all(row.id);
        const had = new Set(q('SELECT room_id FROM google_event_rooms_brought WHERE event_id = ?').all(row.id).map((r) => r.room_id));
        // (a room it was given here, or booked before the rooms from Google were remembered: left as it is)
        if (!had.size && (here.length || !want.length)) continue;
        // The meeting changed at Google since: a room it left there is given up here, one it took there is booked,
        // and the rooms it keeps are asked for again (it may be at another time now). Rooms added here by hand stay.
        const ids = [...new Set([...here.map((r) => r.room_id).filter((id) => !had.has(id) || want.includes(id)), ...want.filter((id) => !had.has(id))])];
        try {
          const now = setRooms(user, row, ids);
          tx(() => {
            q('DELETE FROM google_event_rooms_brought WHERE event_id = ?').run(row.id);
            for (const id of want) if (ids.includes(id)) q('INSERT OR IGNORE INTO google_event_rooms_brought (event_id, room_id) VALUES (?, ?)').run(row.id, id);
          });
          if (!had.size) { if (now.some((r) => r.status === 'yes')) res.rooms = (res.rooms || 0) + 1; }
          else if (JSON.stringify(here.map((r) => `${r.room_id} ${r.status}`).sort()) !== JSON.stringify(q('SELECT room_id, status FROM event_rooms WHERE event_id = ?').all(row.id).map((r) => `${r.room_id} ${r.status}`).sort())) res.rooms_changed = (res.rooms_changed || 0) + 1;
        } catch { /* the room has gone since */ }
      }
    }
    // Guests: a meeting this person organised at Google keeps its guests here, with what each answered there:
    // colleagues who have an account here as guests (their own copy of it, brought earlier and unchanged, is taken
    // away: they see this one), anyone else by email address. Nobody is sent an invitation for it.
    // When the meeting changed at Google since (and wasn't changed here), its guests are made as they are there now:
    // someone invited since is added, someone taken off is taken off, and an answer changed there is changed here
    // unless that guest answered here meanwhile. Guests added here by hand stay.
    const ANSWER = { accepted: 'yes', tentative: 'maybe', declined: 'no' };
    const told = new Set();
    for (const ev of mains) {
      const uid = uidOf(ev);
      if (!fresh.has(uid) || ev.status === 'cancelled' || !mine(ev)) continue;
      const people = (ev.attendees || []).filter((a) => a && !a.resource && !a.self && a.email && String(a.email).toLowerCase() !== me).slice(0, 200);
      const row = q('SELECT * FROM events WHERE owner_id = ? AND ical_uid = ? AND recur_parent IS NULL').get(user.id, uid);
      if (!row) continue;
      const had = new Map(q('SELECT email, status FROM google_guests_brought WHERE event_id = ?').all(row.id).map((g) => [g.email, g.status]));
      // (guests it was given here, or brought before they were remembered: left as they are)
      if (!had.size && (!people.length || q('SELECT 1 FROM event_guests WHERE event_id = ?').get(row.id) || q('SELECT 1 FROM event_outside_guests WHERE event_id = ?').get(row.id))) continue;
      let outside = q('SELECT COUNT(*) AS n FROM event_outside_guests WHERE event_id = ?').get(row.id).n, changed = 0;
      tx(() => {
        const now = new Set();
        for (const a of people) {
          const email = String(a.email).toLowerCase(), status = ANSWER[a.responseStatus] || 'needs', id = colleagues.get(email);
          now.add(email);
          if (had.has(email)) {
            const before = had.get(email);
            if (status === before) continue;
            const n = id ? q('UPDATE event_guests SET status = ? WHERE event_id = ? AND user_id = ? AND status = ?').run(status, row.id, id, before).changes
              : q('UPDATE event_outside_guests SET status = ? WHERE event_id = ? AND email = ? AND status = ?').run(status, row.id, email, before).changes;
            changed += n;
            if (n && id) told.add(id);
            q('UPDATE google_guests_brought SET status = ? WHERE event_id = ? AND email = ?').run(status, row.id, email);
            continue;
          }
          if (id) {
            changed += q('INSERT OR IGNORE INTO event_guests (event_id, user_id, status) VALUES (?, ?, ?)').run(row.id, id, status).changes;
            const copy = q('SELECT * FROM events WHERE owner_id = ? AND ical_uid = ? AND recur_parent IS NULL').get(id, uid);
            const k = copy && q('SELECT sig FROM google_events_brought WHERE user_id = ? AND uid = ?').get(id, uid);
            if (k?.sig && eventSig(copy) === k.sig && !q('SELECT 1 FROM event_guests WHERE event_id = ?').get(copy.id) && !q('SELECT 1 FROM event_rooms WHERE event_id = ?').get(copy.id)) {
              q('DELETE FROM events WHERE id = ? OR recur_parent = ?').run(copy.id, copy.id);
              q('DELETE FROM google_events_brought WHERE user_id = ? AND uid = ?').run(id, uid);
            }
            told.add(id);
          } else if (/^[^\s@"\\<>,;]+@[^\s@"\\<>,;]+\.[^\s@"\\<>,;]+$/.test(email) && email.length <= 254 && outside < 50) {
            const n = q('INSERT OR IGNORE INTO event_outside_guests (event_id, email, status, token) VALUES (?, ?, ?, ?)').run(row.id, email, status, crypto.randomBytes(18).toString('base64url')).changes;
            outside += n; changed += n;
          } else continue;
          q('INSERT OR REPLACE INTO google_guests_brought (event_id, email, status) VALUES (?, ?, ?)').run(row.id, email, status);
        }
        for (const email of had.keys()) { // not a guest at Google any more
          if (now.has(email)) continue;
          const id = colleagues.get(email);
          changed += id ? q('DELETE FROM event_guests WHERE event_id = ? AND user_id = ?').run(row.id, id).changes : q('DELETE FROM event_outside_guests WHERE event_id = ? AND email = ?').run(row.id, email).changes;
          if (id) told.add(id);
          q('DELETE FROM google_guests_brought WHERE event_id = ? AND email = ?').run(row.id, email);
        }
      });
      if (!had.size) res.guests = (res.guests || 0) + 1;
      else if (changed) res.guests_changed = (res.guests_changed || 0) + 1;
    }
    if (told.size) sendTo([...told], { type: 'events-changed' });
    // How they had Calendar set at Google (the week's first day, weekends, a new event's length and reminders,
    // declined events) is how it is set here, once, when they haven't set anything here themselves.
    if (!q('SELECT 1 FROM google_calprefs_seen WHERE user_id = ?').get(user.id)) {
      const set = await googleCalendarSettings(token).catch(() => null);
      if (set) {
        q('INSERT OR IGNORE INTO google_calprefs_seen (user_id) VALUES (?)').run(user.id);
        const defaults = cals.find((c) => c.primary)?.defaults;
        if (defaults) set.reminders = defaults;
        if (Object.keys(set).length && q('SELECT cal_prefs FROM users WHERE id = ?').get(user.id)?.cal_prefs == null) {
          q('UPDATE users SET cal_prefs = ? WHERE id = ?').run(JSON.stringify(cleanCalPrefs(set)), user.id);
          res.settings = true;
        }
      }
    }
    // Where they said they work (the working locations on their Google calendar): their usual week here when they
    // have set none, and the particular days ahead that aren't set here.
    const where = cals.find((c) => c.primary)?.locations;
    if (where) {
      let n = 0;
      if (Object.keys(where.week).length) n += q('UPDATE users SET workloc_week = ? WHERE id = ? AND workloc_week IS NULL').run(JSON.stringify(where.week), user.id).changes;
      for (const d of where.days) n += q('INSERT OR IGNORE INTO work_locations (user_id, date, place, label) VALUES (?, ?, ?, ?)').run(user.id, d.date, d.place, d.label).changes;
      if (n) { res.locations = true; sendTo([user.id], { type: 'location-changed' }); }
    }
    out.calendar = res;
    sendTo([user.id], { type: 'events-changed' });
  }
  if (contacts) {
    onStep('contacts');
    const people = await googleContacts(token).catch((e) => { throw bad(`Couldn’t read your Google contacts: ${e.message}`); });
    const withCard = people.map((p) => ({ gid: p.resourceName ? String(p.resourceName) : null, card: personToVcard(p) })).filter((x) => x.card);
    if (seen) seen.contacts = withCard.filter((x) => x.gid).map((x) => x.gid);
    const at = new Map(), inLabel = (p, gid) => (p?.memberships || []).some((m) => m?.contactGroupMembership?.contactGroupResourceName === gid);
    { let i = 0; for (const [n, p] of people.entries()) if (personToVcard(p)) at.set(withCard[i++], n); }
    let starred = 0;
    const cards = withCard.map((x) => x.card);
    // A contact brought before and changed at Google since gets its new details, unless it was changed here too.
    const known = new Map(q('SELECT gid, contact_id, card, sig FROM google_contacts_brought WHERE user_id = ?').all(user.id).map((r) => [r.gid, r]));
    let updated = 0, changedHere = 0;
    for (const x of withCard) {
      const k = x.gid && known.get(x.gid);
      if (!k?.contact_id || k.card === cardHash(x.card)) continue;
      const row = q('SELECT * FROM contacts WHERE id = ? AND owner_id = ?').get(k.contact_id, user.id);
      const c = row ? contactsFromFile(x.card).contacts?.[0] : null;
      if (!c) continue;
      if (contactSig(row) === k.sig) {
        const cut = (v, n) => (v ? String(v).slice(0, n) : null);
        q('UPDATE contacts SET name = ?, email = ?, phone = ?, company = ?, title = ?, address = ?, website = ?, notes = ?, birthday = ?, more_emails = ?, more_phones = ? WHERE id = ?')
          .run(String(c.name).slice(0, 200), c.email ? c.email.toLowerCase() : null, cut(c.phone, 50), cut(c.company, 200), cut(c.title, 200), cut(c.address, 500), cut(c.website, 300), cut(c.notes, 5000), c.birthday || null,
            c.more_emails?.length ? JSON.stringify(c.more_emails) : null, c.more_phones?.length ? JSON.stringify(c.more_phones) : null, row.id);
        q('UPDATE google_contacts_brought SET card = ?, sig = ? WHERE user_id = ? AND gid = ?').run(cardHash(x.card), contactSig(q('SELECT * FROM contacts WHERE id = ?').get(row.id)), user.id, x.gid);
        updated += 1;
      } else {
        q('UPDATE google_contacts_brought SET card = ? WHERE user_id = ? AND gid = ?').run(cardHash(x.card), user.id, x.gid); // (said once)
        changedHere += 1;
      }
    }
    const done = cards.length ? importContacts(user, cards.join('\r\n'), { withIds: true }) : { added: 0, skipped: 0 };
    if (done.ids?.length === withCard.length) withCard.forEach((x, i) => {
      if (!x.gid || known.has(x.gid)) return;
      // (starred at Google, starred here)
      if (done.ids[i] && inLabel(people[at.get(x)], 'contactGroups/starred')) starred += q('UPDATE contacts SET starred = 1 WHERE id = ? AND owner_id = ?').run(done.ids[i], user.id).changes;
      const row = done.ids[i] ? q('SELECT * FROM contacts WHERE id = ?').get(done.ids[i]) : null;
      q('INSERT OR REPLACE INTO google_contacts_brought (user_id, gid, contact_id, card, sig) VALUES (?, ?, ?, ?, ?)').run(user.id, x.gid, row?.id || null, cardHash(x.card), row ? contactSig(row) : null);
    });
    // Labels: each of the person's labels in Google Contacts becomes a group here, of the people in it who have an
    // email address, once (a group of that name here already is left as it is). On a later run, people given the
    // label at Google since are added to the group; nobody is taken out, and a group deleted here stays deleted.
    let groups = 0, grown = 0;
    const labels = await googleContactGroups(token).catch(() => []); // (not readable: the contacts still come)
    const keptLabels = new Map(q('SELECT gid, group_id, emails FROM google_contact_groups_brought WHERE user_id = ?').all(user.id).map((r) => [r.gid, r]));
    for (const l of labels) {
      const members = people.filter((p) => inLabel(p, l.gid)).map((p) => ({ name: String(p.names?.[0]?.displayName || ''), email: String((p.emailAddresses || []).find((e) => e?.value)?.value || '').trim().toLowerCase() }))
        .filter((m) => /^[^\s@<>"(),;:\\]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(m.email)).slice(0, 500);
      const k = keptLabels.get(l.gid);
      if (!k) {
        if (!members.length) continue; // (nobody in it yet: looked at again next time)
        let id = null;
        try { id = makeGroup(user.id, l.name, members).id; groups++; } catch { /* a group of that name is here already (or too many groups) */ }
        q('INSERT OR REPLACE INTO google_contact_groups_brought (user_id, gid, group_id, emails) VALUES (?, ?, ?, ?)').run(user.id, l.gid, id, JSON.stringify([...new Set(members.map((m) => m.email))]));
        continue;
      }
      let before = [];
      try { before = JSON.parse(k.emails || '[]'); } catch { before = []; }
      const more = members.filter((m) => !before.includes(m.email));
      if (!more.length) continue;
      const g = k.group_id ? q('SELECT * FROM contact_groups WHERE id = ? AND owner_id = ?').get(k.group_id, user.id) : null;
      if (g) {
        const cur = JSON.parse(g.members), add = more.filter((m, i) => !cur.some((c) => c.email === m.email) && more.findIndex((o) => o.email === m.email) === i);
        if (add.length && cur.length + add.length <= 500) { q('UPDATE contact_groups SET members = ? WHERE id = ?').run(JSON.stringify([...cur, ...add.map((m) => ({ name: m.name.trim().slice(0, 200), email: m.email }))]), g.id); grown++; }
      }
      q('UPDATE google_contact_groups_brought SET emails = ? WHERE user_id = ? AND gid = ?').run(JSON.stringify([...new Set([...before, ...more.map((m) => m.email)])]), user.id, l.gid);
    }
    // The photos they gave their contacts at Google are on the contacts here: once each, for a contact that came
    // from Google and has no photo here (up to 2,000 a run).
    let photos = 0;
    {
      const seen = new Set(q('SELECT gid FROM google_contact_photos_seen WHERE user_id = ?').all(user.id).map((r) => r.gid));
      const here = new Map(q('SELECT b.gid, b.contact_id FROM google_contacts_brought b JOIN contacts c ON c.id = b.contact_id WHERE b.user_id = ? AND c.owner_id = ?').all(user.id, user.id).map((r) => [r.gid, r.contact_id]));
      let asked = 0;
      for (const p of people) {
        const gid = p.resourceName ? String(p.resourceName) : null, id = gid && here.get(gid);
        if (!id || seen.has(gid) || asked >= 2000 || !(p.photos || []).some((x) => x?.url && !x.default)) continue;
        asked++;
        const data = q('SELECT 1 FROM contact_photos WHERE contact_id = ?').get(id) ? null : await googleContactPhoto(p);
        if (data) { try { setPhoto(id, data); photos++; } catch { /* not a picture kept here */ } }
        q('INSERT OR IGNORE INTO google_contact_photos_seen (user_id, gid) VALUES (?, ?)').run(user.id, gid);
      }
    }
    out.contacts = { added: done.added, skipped: done.skipped, ...(photos && { photos }), ...(updated && { updated }), ...(changedHere && { changed_here: changedHere }), ...(starred && { starred }), ...(groups && { groups }), ...(grown && { groups_grown: grown }) };
    sendTo([user.id], { type: 'contacts-changed' });
  }
  if (drive) {
    onStep('drive');
    // (whose files shared with them are copied: anyone with no account here — another company's people, and a
    // former colleague whose Google account is suspended, so isn't moved)
    const inside = new Set(q('SELECT username FROM users WHERE org_id = ?').all(user.org_id).map((u) => String(u.username).toLowerCase()));
    const all = await googleDriveItems(token, { outsider: (email) => !inside.has(email) }).catch((e) => { throw bad(`Couldn’t read your Google Drive: ${e.message}`); });
    if (seen) seen.files = all.filter((x) => !x.dir && x.gid && !x.theirs).map((x) => ({ gid: x.gid, name: x.path.split('/').pop() }));
    // Files brought before (by their id at Google) don't come a second time: only the new ones, in the folders they are in.
    const had = new Set(q('SELECT gid FROM google_files_brought WHERE user_id = ?').all(user.id).map((r) => r.gid));
    const fresh = all.filter((x) => !x.dir && !(x.gid && had.has(x.gid)));
    const already = all.filter((x) => !x.dir).length - fresh.length;
    const items = already ? all.filter((x) => (x.dir ? fresh.some((f) => f.path.startsWith(`${x.path}/`)) : fresh.includes(x))) : all;
    const changed = already ? await updateChanged(user, all) : { updated: 0, left: 0, failed: [], tight: [] };
    // A file brought before that isn't in their Google Drive any more (deleted there since) goes to the bin here, where
    // it can be put back, when it wasn't changed here since. Only when Google still lists files, and all of them.
    let binned = 0;
    const gidsNow = new Set(all.filter((x) => !x.dir && x.gid).map((x) => x.gid));
    if (already && gidsNow.size && all.length < 20000) {
      for (const r of q('SELECT gid, file_id, at, theirs FROM google_files_brought WHERE user_id = ?').all(user.id)) {
        if (gidsNow.has(r.gid)) continue;
        // (a copy of an outsider's file stays when they stop sharing it, or Google stops listing it: it was never theirs to delete)
        if (r.theirs) continue;
        const f = q("SELECT id, updated_at FROM files WHERE id = ? AND owner_id = ? AND kind = 'file' AND trashed = 0").get(r.file_id, user.id);
        if (f && f.updated_at <= r.at) { q('UPDATE files SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?').run(Date.now(), Date.now(), f.id); binned += 1; }
        q('DELETE FROM google_files_brought WHERE user_id = ? AND gid = ?').run(user.id, r.gid);
      }
      if (binned) sendTo([user.id], { type: 'files-changed' });
    }
    const more = { already, ...(changed.updated && { updated: changed.updated }), ...(changed.left && { changed_here: changed.left }), ...(changed.failed.length && { update_failed: changed.failed.length, update_failed_names: changed.failed.slice(0, 3) }), ...(changed.tight.length && { update_no_room: changed.tight.length, update_no_room_names: changed.tight.slice(0, 3) }), ...(binned && { binned }) };
    // A file brought before and shared with more people at Google since (or with a colleague who has an account only
    // now) is shared with them here too. Nobody is taken off, and someone taken off here isn't put back.
    if (already) {
      const mine = new Map(q("SELECT b.gid, b.file_id FROM google_files_brought b JOIN files f ON f.id = b.file_id WHERE b.user_id = ? AND f.owner_id = ? AND f.trashed = 0").all(user.id, user.id).map((r) => [r.gid, r.file_id]));
      const old = all.filter((x) => !x.dir && x.gid && mine.has(x.gid));
      const got = shareAsAtGoogle(user, old, new Map(old.map((x) => [x.path, mine.get(x.gid)])), { later: true });
      if (got.shared) more.shared_more = got.shared;
      // A file renamed at Google since it was brought gets its new name here, when it still has the name it came with
      // (renamed here too: left as it is here) and nothing beside it has that name.
      const names = new Map(q('SELECT gid, name FROM google_files_brought WHERE user_id = ?').all(user.id).map((r) => [r.gid, r.name]));
      let renamed = 0;
      for (const x of old) {
        const now = x.path.split('/').pop(), was = names.get(x.gid);
        if (was === now) continue;
        if (was) {
          const f = q('SELECT id, name, parent_id FROM files WHERE id = ?').get(mine.get(x.gid));
          if (f && f.name === was && !q('SELECT 1 FROM files WHERE parent_id IS ? AND owner_id = ? AND name = ? COLLATE NOCASE AND trashed = 0').get(f.parent_id, user.id, now)) {
            q('UPDATE files SET name = ? WHERE id = ?').run(now, f.id);
            renamed++;
          }
        }
        q('UPDATE google_files_brought SET name = ? WHERE user_id = ? AND gid = ?').run(now, user.id, x.gid);
      }
      if (renamed) { more.renamed = renamed; sendTo([user.id], { type: 'files-changed' }); }
    }
    if (already && !fresh.length) out.drive = { files: 0, ...more };
    const ids = new Map(); // each one's path → its id here
    if (fresh.length) {
      // A file Google won't give (too big to export, gone meanwhile…) is left out and said; the rest comes, and it is
      // tried again on the next run (it isn't remembered as brought).
      const failed = [];
      Object.assign(out, await intoDrive(user, { drive: items.map((x) => ({ e: { stream: x.stream }, path: x.path, dir: x.dir, size: x.size })), mail: [], rootName: `From Google ${new Date().toISOString().slice(0, 10)}`, ids, failed }));
      const base = (l) => l.slice(0, 3).map((f) => f.path.split('/').pop());
      const tight = failed.filter((f) => f.room), refused = failed.filter((f) => !f.room); // (no room for it here / Google wouldn't give it)
      if (failed.length) out.drive = { ...(out.drive || { files: 0, ...more }), ...(refused.length && { failed: refused.length, failed_names: base(refused) }), ...(tight.length && { no_room: tight.length, no_room_names: base(tight) }) };
      if (out.drive) {
        const t = Date.now();
        tx(() => { for (const x of items) if (!x.dir && x.gid && ids.get(x.path)) q('INSERT OR REPLACE INTO google_files_brought (user_id, gid, file_id, at, modified, name, theirs) VALUES (?, ?, ?, ?, ?, ?, ?)').run(user.id, x.gid, ids.get(x.path), t, x.modified || null, x.path.split('/').pop(), x.theirs ? 1 : 0); });
        rememberFolders(user.id, items, ids);
        detailsAsAtGoogle(items, ids, user.id);
        Object.assign(out.drive, already && more, shareAsAtGoogle(user, items, ids), await commentsAsAtGoogle(user, token, items, ids));
        const theirs = items.filter((x) => x.theirs && ids.get(x.path)).length;
        if (theirs) out.drive.from_others = theirs;
      }
    }
    // Their shortcuts are noted, to be made at the end of the company's run (what they point at may be a colleague's).
    for (const s of all.shortcuts || []) q('INSERT OR IGNORE INTO google_shortcuts (user_id, gid, target, parent_id) VALUES (?, ?, ?, ?)').run(user.id, s.gid, s.target, (s.folder && ids.get(s.folder)) || null);
  }
  return out;
}

/**
 * Files and folders shared by name at Google are shared the same way here, with colleagues who have an account
 * (the same address, in the person's company): viewer, commenter or editor. Quietly: nobody is notified of each.
 * People with no account here (other companies, or colleagues not added yet) are counted, not shared with.
 * → { shared: files and folders that got someone, not_here: addresses left out }
 */
// Google's groups already made here by a company move: their Google address → the group here.
q(`CREATE TABLE IF NOT EXISTS google_groups_brought (
  org_id TEXT NOT NULL, email TEXT NOT NULL, group_id TEXT NOT NULL,
  PRIMARY KEY (org_id, email)
)`).run();
/** The group here that a Google group (by its address) was brought as, if it was. */
export const groupFromGoogle = (orgId, email) => q('SELECT b.group_id FROM google_groups_brought b JOIN groups g ON g.id = b.group_id WHERE b.org_id = ? AND b.email = ?').get(orgId, String(email).toLowerCase())?.group_id || null;

// (name: what the file was called at Google when brought, or when last looked at)
if (!q('PRAGMA table_info(google_files_brought)').all().some((c) => c.name === 'name')) q('ALTER TABLE google_files_brought ADD COLUMN name TEXT').run();
// (theirs: a copy of something a person outside the company shared with them, not a file of their own)
if (!q('PRAGMA table_info(google_files_brought)').all().some((c) => c.name === 'theirs')) q('ALTER TABLE google_files_brought ADD COLUMN theirs INTEGER NOT NULL DEFAULT 0').run();
// What each file was shared with from Google (an address, group:address, or * for the whole company), so a later run
// shares it only with who is new there: someone taken off here since isn't put back.
q('CREATE TABLE IF NOT EXISTS google_shares_brought (file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, who TEXT NOT NULL, PRIMARY KEY (file_id, who))').run();

// What was shared outside the company at Google (with an address at another domain, or `link`: anyone with the
// link). Never shared that way here by a move: kept so the run's report can list what to share again by hand.
q('CREATE TABLE IF NOT EXISTS google_shared_outside (file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, who TEXT NOT NULL, role TEXT, PRIMARY KEY (file_id, who))').run();

// (told: its owner has been told about it)
if (!q('PRAGMA table_info(google_shared_outside)').all().some((c) => c.name === 'told')) q('ALTER TABLE google_shared_outside ADD COLUMN told INTEGER NOT NULL DEFAULT 0').run();
/** The company's own email domains: those of its people's addresses here (a company can have more than one). */
export const companyDomains = (orgId) => new Set(q('SELECT username FROM users WHERE org_id = ?').all(orgId).map((u) => String(u.username).split('@')[1]?.toLowerCase()).filter(Boolean));

/**
 * Notes what, in a shared drive brought from Google, was shared outside the company there: by link, or with an
 * address at another domain that isn't one of `skip` (the drive's own members, who are noted on the drive itself).
 */
export function noteSharedOutside(domains, items, ids, skip = new Set()) {
  if (!domains.size) return;
  for (const x of items) {
    const id = ids.get(x.path);
    for (const s of (id && x.shared) || []) {
      const who = s.link ? 'link' : s.email && !domains.has(s.email.split('@')[1]) && !skip.has(s.email) ? s.email : null;
      if (who) q('INSERT OR IGNORE INTO google_shared_outside (file_id, who, role) VALUES (?, ?, ?)').run(id, who, s.role);
    }
  }
}

export function shareAsAtGoogle(user, items, ids, { later = false } = {}) {
  const domains = companyDomains(user.org_id);
  const outside = (id, who, role) => q('INSERT OR IGNORE INTO google_shared_outside (file_id, who, role) VALUES (?, ?, ?)').run(id, who, role);
  const seen = (id, who) => !!q('SELECT 1 FROM google_shares_brought WHERE file_id = ? AND who = ?').get(id, who);
  const note = (id, who) => q('INSERT OR IGNORE INTO google_shares_brought (file_id, who) VALUES (?, ?)').run(id, who);
  const colleagues = new Map(q('SELECT id, username FROM users WHERE org_id = ? AND disabled = 0').all(user.org_id).map((u) => [u.username.toLowerCase(), u.id]));
  const missing = new Set();
  const touched = new Set();
  let shared = 0, everyone = false;
  for (const x of items) {
    const id = ids.get(x.path);
    if (!id || !x.shared?.length) continue;
    let any = false;
    for (const s of x.shared) {
      if (s.link) { outside(id, 'link', s.role); continue; }
      if (seen(id, s.everyone ? '*' : s.group ? `group:${s.group}` : s.email)) continue; // (done on an earlier run)
      if (s.everyone) {
        // Shared with the whole company at Google (its domain): shared with everyone in the company here.
        if (q('UPDATE files SET org_role = ? WHERE id = ? AND org_role IS NULL').run(s.role, id).changes) { any = true; everyone = true; }
        note(id, '*');
        continue;
      }
      if (s.group) {
        // Shared with a Google group that a company move made here: shared with that group.
        const g = groupFromGoogle(user.org_id, s.group);
        if (g) { if (q(`INSERT OR ${later ? 'IGNORE' : 'REPLACE'} INTO group_shares (file_id, group_id, role) VALUES (?, ?, ?)`).run(id, g, s.role).changes) any = true; note(id, `group:${s.group}`); } else missing.add(s.group);
        continue;
      }
      const to = colleagues.get(s.email);
      if (to === user.id) continue;
      if (!to) { missing.add(s.email); if (domains.size && !domains.has(s.email.split('@')[1])) outside(id, s.email, s.role); continue; }
      // (on a later run, someone who has it here already keeps what they have)
      const had = later && q('SELECT 1 FROM shares WHERE file_id = ? AND user_id = ? AND direct_role IS NOT NULL').get(id, to);
      if (!had) {
        q(`INSERT INTO shares (file_id, user_id, role, direct_role, shared_at, shared_by) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(file_id, user_id) DO UPDATE SET direct_role = excluded.direct_role`).run(id, to, s.role, s.role, Date.now(), user.id);
        touched.add(to);
        any = true;
      }
      note(id, s.email);
    }
    if (any) { syncShares(id); shared++; }
  }
  if (everyone) for (const id of colleagues.values()) touched.add(id);
  touched.delete(user.id);
  if (touched.size) sendTo([...touched], { type: 'files-changed' });
  return { ...(shared && { shared }), ...(missing.size && { not_here: missing.size }) };
}

/**
 * The comments on the files just brought from Google are put on them here, in their threads, at the times they were
 * written, resolved ones resolved. A comment is by the colleague who wrote it when they have an account here (the
 * person themselves, or the one colleague with that name: Google gives names, rarely addresses); anyone else's
 * keeps their name in front of the words. The words a comment was about are quoted above it.
 * A file whose comments Google won't give is passed over. → { comments: how many (replies included) }
 */
export async function commentsAsAtGoogle(user, token, items, ids, { me = user.id, read = googleComments } = {}) {
  const byName = new Map(), byEmail = new Map();
  for (const u of q('SELECT id, name, username FROM users WHERE org_id = ? AND disabled = 0').all(user.org_id)) {
    byEmail.set(u.username.toLowerCase(), u.id);
    const k = String(u.name || '').trim().toLowerCase();
    if (k) byName.set(k, byName.has(k) ? null : u.id); // two people with one name: nobody's
  }
  const by = (c) => (c.me && me ? me : byEmail.get(c.email) || byName.get(c.author.trim().toLowerCase()) || null);
  const add = q('INSERT INTO file_comments (id, file_id, thread_id, author_id, body, anchor, resolved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  let comments = 0;
  const touched = [];
  for (const x of items) {
    const fileId = ids.get(x.path);
    if (!fileId || x.dir || !x.gid) continue;
    let threads;
    try { threads = await read(token, x.gid); } catch { continue; }
    if (!threads.length) continue;
    for (const t of threads) {
      const put = (c, threadId, extra = '') => {
        const author = by(c), id = crypto.randomUUID();
        const body = `${extra}${author ? '' : `${c.author || 'Someone at Google'}: `}${c.body}`.slice(0, 5000);
        add.run(id, fileId, threadId, author, body, threadId ? null : '{}', threadId ? 0 : Number(t.resolved), c.at);
        comments++;
        return id;
      };
      const root = put(t, null, t.quote ? `“${t.quote.slice(0, 300)}”\n` : '');
      for (const r of t.replies) put(r, root);
    }
    touched.push(fileId);
  }
  if (touched.length) sendTo([user.id], { type: 'files-changed' });
  return comments ? { comments } : {};
}

/** Background imports from Google (calendars, contacts, Drive), the latest per person. */
const jobs = new Map();
export const googleJobOf = (userId) => jobs.get(userId) || null;

/** Under /api/mail/import/google (signed in), mounted ahead of Mail: calendars and contacts work without mail set up. */
export function googleImportRoutes() {
  const r = Router();
  const baseOf = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  r.get('/', (req, res) => res.json({ available: !!googleAppOf(req.user.org_id), job: googleJobOf(req.user.id) }));
  r.post('/start', (req, res) => res.json({ url: googleSignInUrl(req.user, { email: req.body?.email, base: baseOf(req), what: req.body?.what === 'data' ? 'data' : 'mail' }) }));
  // Google sends the person back here (a page, not a call).
  r.get('/callback', async (req, res) => {
    const st = states.get(String(req.query.state || ''));
    const back = st?.what === 'data' ? '/settings' : '/mail?import=1&from=imap.gmail.com';
    try {
      const done = await finishGoogleSignIn(req.user, { code: req.query.code, state: req.query.state, error: req.query.error, base: baseOf(req) });
      if (done?.what === 'data') return res.redirect(302, '/settings?google=started#move-here'); // carries on in the background
      res.redirect(302, back);
    } catch (e) {
      res.redirect(302, `${back}${back.includes('?') ? '&' : '?'}import_error=${encodeURIComponent(String(e.message || e).slice(0, 300))}${st?.what === 'data' ? '#move-here' : ''}`);
    }
  });
  return r;
}
