import { cleanCalPrefs, colorRulesOf } from '../calprefs.js';
import { handOverBin } from '../recyclebin.js';
import { sweepSoon } from '../livesessions.js';
import { securityActivity } from '../securityactivity.js';
import { checkFull } from '../mail/storage.js';
import { activePerDay } from '../activedays.js';
import { syncCompanyGroupAliases } from '../groups.js';
import { mailEnabled } from '../mail/config.js';
import { digestFor, sendDigest, digestOff, setDigestOff, DIGEST_PARTS } from '../digest.js';
import { zoneOrUtc } from '../ics.js';
import { disable as disableTwoFactor } from '../twofactor.js';
import { audit } from '../audit.js';
import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../db.js';
import { orgMemberIds } from '../tenancy.js';
import { q, tx } from '../db.js';
import { str, bad, notFound, forbidden } from '../util.js';
import { setHold, keepIfHeld } from '../hold.js';
import { requireAdmin, validateNewPassword, hashPassword, newUserRow, sessionId, describeDevice, destroySession, tokenFromReq, driveView, homeLayout, HOME_CARDS } from '../auth.js';
import { validAddress, canReach, blobsOwnedBy, removeBlobs, mailHomeOf, retireMailHome } from '../tenancy.js';
import { uid } from '../util.js';
import { planImport, readablePassword, usersCsv, usersTable } from '../userimport.js';
import { sheetFromRows } from '../office/tablesheet.js';
import { sendTo } from '../hub.js';
import { hoursOf, setHours, readHours, hoursText, withinHours, quietUntil } from '../workhours.js';
import { insertFile, uniqueName, keepDriveFiles, sheetAsCsv, AUTO_REMIND_CHOICES } from './files.js';
import { rehomeSharedMedia } from '../mediahome.js';
import { focusUntil, calendarStatus, baseUrl } from './calendar.js';
import { placeOn } from './location.js';
import { awayOfIds, afterHoursOfIds } from '../mail/afterhours.js';
import { csvCell } from '../csvcell.js';
import { fromGoogleFor, sawFromGoogle } from '../migrationstatus.js';

// Who's who: a job title, department and work phone for each person, and who they report to (set by
// an admin). The Directory shows them, with an org chart.
for (const c of ['job_title TEXT', 'department TEXT', 'work_phone TEXT', 'manager_id TEXT REFERENCES users(id) ON DELETE SET NULL']) {
  if (!q('PRAGMA table_info(users)').all().some((x) => x.name === c.split(' ')[0])) q(`ALTER TABLE users ADD COLUMN ${c}`).run();
}
/** The profile fields in a request body that were given, cleaned ({ job_title, department, work_phone }). */
function readProfile(b) {
  const out = {};
  if (b.job_title !== undefined) out.job_title = str(b.job_title ?? '', { max: 100, name: 'Job title' }) || null;
  if (b.department !== undefined) out.department = str(b.department ?? '', { max: 100, name: 'Department' }) || null;
  if (b.work_phone !== undefined) {
    const p = str(b.work_phone ?? '', { max: 40, name: 'Phone' }) || null;
    if (p && !/^[+()\d\s.\-\/x]+$/i.test(p)) throw bad('A phone number has digits, spaces and + ( ) - only');
    out.work_phone = p;
  }
  return out;
}
const saveProfile = (id, fields) => { for (const [k, v] of Object.entries(fields)) q(`UPDATE users SET ${k} = ? WHERE id = ?`).run(v, id); };
/** Set who someone reports to: a colleague, never themselves or someone who reports to them. */
function setManager(u, managerId) {
  if (!managerId) { q('UPDATE users SET manager_id = NULL WHERE id = ?').run(u.id); return; }
  const m = q('SELECT id, org_id FROM users WHERE id = ?').get(String(managerId));
  if (!m || m.org_id !== u.org_id) throw bad('Their manager must be in the same company');
  for (let cur = m.id, i = 0; cur && i < 200; i++) {
    if (cur === u.id) throw bad('That would make a loop: they can’t report to someone who reports to them');
    cur = q('SELECT manager_id FROM users WHERE id = ?').get(cur)?.manager_id;
  }
  q('UPDATE users SET manager_id = ? WHERE id = ?').run(m.id, u.id);
}

/** A status as shown, or null once it has cleared. */
export function statusOf(row, at = Date.now()) {
  if (!row || (!row.status_emoji && !row.status_text) || (row.status_until && row.status_until <= at)) return null;
  return { emoji: row.status_emoji || null, text: row.status_text || null, until: row.status_until || null };
}
/** Colleagues (and the person's other tabs) see a status change at once. */
const statusChanged = (user) => sendTo(q('SELECT id FROM users WHERE org_id = ? AND disabled = 0').all(user.org_id).map((u) => u.id), { type: 'status-changed', user_id: user.id });
import { forgetConnection } from '../mail/imap.js';
import { setMailPassword, scheduleMailConfig } from '../mail/config.js';

/** Which company an admin request acts on: their own, or any (platform owner, via ?org_id=). */
function targetOrg(req) {
  const id = req.query.org_id || req.body?.org_id;
  if (id && id !== req.user.org_id) {
    if (!req.user.is_super) throw forbidden('You can only manage your own company');
    if (!q('SELECT 1 FROM orgs WHERE id = ?').get(id)) throw notFound('Company not found');
    return id;
  }
  return req.user.org_id;
}

// Everything someone owns in their Drive becomes a colleague's, under a "Files from <name>" folder at the top of it
// (the rest of the tree as it was). → how many items changed hands. (Inside a transaction of the caller's.)
function giveFiles(fromId, toId) {
  const roots = q('SELECT id, name FROM files WHERE owner_id = ? AND parent_id IS NULL').all(fromId);
  if (roots.length) {
    const folder = insertFile({ owner: toId, parentId: null, name: `Files from ${q('SELECT name FROM users WHERE id = ?').get(fromId).name}`.slice(0, 255), kind: 'folder' });
    for (const f of roots) q('UPDATE files SET parent_id = ?, name = ? WHERE id = ?').run(folder, uniqueName(folder, toId, f.name), f.id);
  }
  q('UPDATE files SET tell_opened = NULL WHERE tell_opened = ?').run(fromId);
  // Their automatic reminders stop, and their notes and "switched off" marks go too (also on files where it was off).
  q('UPDATE files SET auto_remind = NULL, auto_remind_note = NULL, auto_remind_off = NULL WHERE auto_remind = ? OR owner_id = ?').run(fromId, fromId);
  const moved = q('UPDATE files SET owner_id = ? WHERE owner_id = ?').run(toId, fromId).changes;
  q('DELETE FROM shares WHERE user_id = ? AND file_id IN (SELECT id FROM files WHERE owner_id = ?)').run(toId, toId);
  return moved;
}

// The upcoming meetings someone organises (and repeating ones still going) get a colleague as organiser, keeping
// the guests; past ones stay as they were. → how many. (Inside a transaction of the caller's.)
function giveMeetings(fromId, toId) {
  const t = Date.now();
  const ids = q(`SELECT id FROM events WHERE owner_id = ? AND (end > ? OR (rrule IS NOT NULL AND (repeat_until IS NULL OR repeat_until > ?)))`).all(fromId, t, t).map((e) => e.id);
  for (const id of ids) {
    q('UPDATE events SET owner_id = ? WHERE id = ?').run(toId, id);
    q('DELETE FROM event_guests WHERE event_id = ? AND user_id = ?').run(id, toId); // the organiser isn't their own guest
  }
  return ids.length;
}

function loadManagedUser(req) {
  const u = q('SELECT id, org_id, is_super, username, mail_home FROM users WHERE id = ?').get(req.params.id);
  if (!u || (u.org_id !== req.user.org_id && !req.user.is_super)) throw notFound();
  return u;
}

/**
 * Give someone a new address. Their mailbox, files, calendar and chats stay theirs (all linked by
 * account, not address); aliases, catch-alls and signatures follow the new address. The old address
 * can stay as an alias, so mail sent to it still arrives (and they can still send as it).
 */
function renameAddress(u, address, keepOld) {
  const old = u.username;
  tx(() => {
    q('UPDATE users SET username = ?, email = ?, mail_home = ? WHERE id = ?').run(address, address, mailHomeOf(u), u.id);
    for (const a of q('SELECT id, targets FROM aliases WHERE org_id = ?').all(u.org_id)) {
      const targets = a.targets.split(',').map((t) => t.trim());
      if (targets.some((t) => t.toLowerCase() === old)) {
        q('UPDATE aliases SET targets = ? WHERE id = ?').run([...new Set(targets.map((t) => (t.toLowerCase() === old ? address : t)))].join(', '), a.id);
      }
    }
    q('UPDATE domains SET catchall = ? WHERE catchall = ?').run(address, old);
    q('UPDATE identity_signatures SET address = ? WHERE user_id = ? AND address = ?').run(address, u.id, old);
    if (keepOld) q('INSERT INTO aliases (id, org_id, address, targets, created_at) VALUES (?, ?, ?, ?, ?)').run(uid(), u.org_id, old, address, Date.now());
  });
  forgetConnection(u.id); // webmail reconnects under the new address
  u.username = address;
}

// Profile photos: a small picture instead of your initials, for your colleagues to see. The browser
// makes it a square JPEG first; it's kept as DATA_DIR/photos/<user id>.jpg, versioned for caching.
const PHOTOS = path.join(DATA_DIR, 'photos');
fs.mkdirSync(PHOTOS, { recursive: true });
if (!q('PRAGMA table_info(users)').all().some((c) => c.name === 'photo_v')) q('ALTER TABLE users ADD COLUMN photo_v INTEGER').run();
const photoFile = (id) => path.join(PHOTOS, `${id.replace(/[^\w-]/g, '')}.jpg`);
const isPicture = (b) => b.length > 8 && ((b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'));
const MAX_PHOTO = 1024 * 1024;
/** Give someone a profile photo (a JPEG, PNG or WebP of up to 1 MB), as a move from elsewhere does. → whether it was kept */
export function setPhotoOf(userId, buf) {
  if (!Buffer.isBuffer(buf) || buf.length > MAX_PHOTO || !isPicture(buf)) return false;
  fs.writeFileSync(photoFile(userId), buf);
  q('UPDATE users SET photo_v = ? WHERE id = ?').run(Date.now(), userId);
  return true;
}

// The statuses you set lately (with how soon you had each cleared), to set again in one click.
q(`CREATE TABLE IF NOT EXISTS status_recent (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  clear TEXT NOT NULL DEFAULT '',
  used_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, emoji, text)
)`).run();
export const MAX_RECENT_STATUSES = 5;
export const STATUS_CLEARS = ['', '30m', '1h', '4h', 'today', 'week'];
function rememberStatus(userId, emoji, text, clear) {
  const c = STATUS_CLEARS.includes(clear) ? clear : '';
  q(`INSERT INTO status_recent (user_id, emoji, text, clear, used_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, emoji, text) DO UPDATE SET clear = excluded.clear, used_at = excluded.used_at`)
    .run(userId, emoji || '', text || '', c, Math.max(Date.now(), (q('SELECT MAX(used_at) AS t FROM status_recent WHERE user_id = ?').get(userId).t || 0) + 1));
  q(`DELETE FROM status_recent WHERE user_id = ? AND rowid NOT IN (SELECT rowid FROM status_recent WHERE user_id = ? ORDER BY used_at DESC LIMIT ${MAX_RECENT_STATUSES})`).run(userId, userId);
}
/** Your recent statuses, latest first: [{ emoji, text, clear }]. */
export const recentStatuses = (userId) => q('SELECT emoji, text, clear FROM status_recent WHERE user_id = ? ORDER BY used_at DESC').all(userId)
  .map((r) => ({ emoji: r.emoji || null, text: r.text || null, clear: r.clear }));

// Shared work goes on when its owner's account is deleted: a task list with members, a form with co-editors
// and a note shared with colleagues go to the colleague given their files (who joins in), or else to someone
// it's shared with; the others keep their access. What nobody else has goes with the account, unless there's
// a colleague to give it to.
// A calendar shared with colleagues goes the same way, with all its events; contacts shared with the whole
// company go to that colleague, or else to the admin deleting the account.
function handOverWork(userId, heirId, adminId) {
  const n = { lists: 0, forms: 0, notes: 0, calendars: 0, contacts: 0 };
  for (const { id } of q('SELECT id FROM user_calendars WHERE owner_id = ?').all(userId)) {
    const to = heirId || q('SELECT user_id FROM user_calendar_shares WHERE calendar_id = ? AND user_id != ? ORDER BY rowid').get(id, userId)?.user_id;
    if (!to) continue;
    q('UPDATE user_calendars SET owner_id = ? WHERE id = ?').run(to, id);
    q('UPDATE events SET owner_id = ? WHERE calendar_id = ? AND owner_id = ?').run(to, id, userId);
    q('DELETE FROM user_calendar_shares WHERE calendar_id = ? AND user_id = ?').run(id, to);
    n.calendars++;
  }
  n.contacts = q('UPDATE contacts SET owner_id = ? WHERE owner_id = ? AND shared = 1').run(heirId || adminId, userId).changes;
  const kinds = [
    ['lists', 'task_lists', 'task_list_members', 'list_id', 'SELECT user_id FROM task_list_members WHERE list_id = ? AND user_id != ? ORDER BY rowid'],
    ['forms', 'forms', 'form_editors', 'form_id', 'SELECT user_id FROM form_editors WHERE form_id = ? AND user_id != ? ORDER BY added_at'],
    ['notes', 'notes', 'note_shares', 'note_id', 'SELECT user_id FROM note_shares WHERE note_id = ? AND user_id != ? ORDER BY rowid'],
  ];
  for (const [key, table, members, col, others] of kinds) {
    for (const { id } of q(`SELECT id FROM ${table} WHERE owner_id = ?`).all(userId)) {
      const firstOther = q(others).get(id, userId)?.user_id;
      const to = heirId || firstOther;
      if (!to) continue;
      q(`UPDATE ${table} SET owner_id = ? WHERE id = ?`).run(to, id);
      q(`DELETE FROM ${members} WHERE ${col} = ? AND user_id = ?`).run(id, to); // the owner isn't also a member
      n[key]++;
    }
  }
  return n;
}

/** Everyone in a company with what the people export shows. */
const peopleRows = (orgId) => q(`SELECT u.username, u.name, u.is_admin, u.disabled, u.created_at, u.job_title, u.department, u.work_phone,
                      (SELECT m.username FROM users m WHERE m.id = u.manager_id) AS manager_email,
                      (SELECT COALESCE(SUM(size), 0) FROM files f WHERE f.owner_id = u.id) AS storage_used,
                      (SELECT COUNT(*) FROM two_factor t WHERE t.user_id = u.id AND t.enabled = 1) AS two_factor, (SELECT COUNT(*) FROM passkeys pk WHERE pk.user_id = u.id) AS passkeys,
                      MAX(COALESCE(u.last_active, 0), COALESCE((SELECT MAX(s.last_seen) FROM sessions s WHERE s.user_id = u.id), 0)) AS last_active
                    FROM users u WHERE u.org_id = ? ORDER BY u.name COLLATE NOCASE`).all(orgId);

export default function userRoutes() {
  const r = Router();

  // Everyone: your own company's directory (for sharing, chat, contacts).
  r.get('/directory', (req, res) => {
    const now = Date.now();
    res.json(q('SELECT id, username, name, job_title, department, work_phone, manager_id, status_emoji, status_text, status_until, paused_until FROM users WHERE org_id = ? AND disabled = 0 ORDER BY name')
      .all(req.user.org_id).map(({ status_emoji, status_text, status_until, paused_until, ...u }) => ({ ...u, status: statusOf({ status_emoji, status_text, status_until }) || calendarStatus(u.id), paused_until: Math.max(paused_until > now ? paused_until : 0, quietUntil(u.id, now) || 0) || null })));
  });

  // The Directory in a new spreadsheet of yours (anyone in the company): a phone list of what the Directory shows —
  // name, address, job title, department, work phone and who they report to; nothing only admins see.
  r.post('/directory/sheet', (req, res) => {
    const people = q('SELECT id, username, name, job_title, department, work_phone, manager_id FROM users WHERE org_id = ? AND disabled = 0 ORDER BY name COLLATE NOCASE').all(req.user.org_id);
    const names = new Map(people.map((p) => [p.id, p.name]));
    const phone = (v) => (v && /^[\d\s()+.-]{6,}$/.test(v) && /\d/.test(v) ? `'${v}` : v || ''); // (a phone stays as written)
    const rows = [['Name', 'Email', 'Job title', 'Department', 'Work phone', 'Reports to'],
      ...people.map((p) => [p.name, p.username, p.job_title || '', p.department || '', phone(p.work_phone), names.get(p.manager_id) || ''])];
    const json = JSON.stringify(sheetFromRows(rows, { header: true, name: 'Directory' }));
    const id = insertFile({ owner: req.user.id, parentId: null, name: `Directory ${new Date().toISOString().slice(0, 10)}`, kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, people: people.length });
  });

  // Photos: who has one (your company), yours to set or remove, and each one's picture.
  r.get('/photos', (req, res) => {
    res.json(q('SELECT id, username AS email, photo_v AS v FROM users WHERE org_id = ? AND photo_v IS NOT NULL AND disabled = 0').all(req.user.org_id));
  });
  r.put('/me/photo', express.raw({ type: () => true, limit: MAX_PHOTO }), (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!isPicture(body)) throw bad('Choose a JPEG, PNG or WebP picture');
    fs.writeFileSync(photoFile(req.user.id), body);
    const v = Date.now();
    q('UPDATE users SET photo_v = ? WHERE id = ?').run(v, req.user.id);
    sendTo(orgMemberIds(req.user.org_id), { type: 'photos-changed' });
    res.json({ v });
  });
  r.delete('/me/photo', (req, res) => {
    fs.rmSync(photoFile(req.user.id), { force: true });
    q('UPDATE users SET photo_v = NULL WHERE id = ?').run(req.user.id);
    sendTo(orgMemberIds(req.user.org_id), { type: 'photos-changed' });
    res.json({ ok: true });
  });
  // A colleague's card: who they are, who they report to and who reports to them, how to reach them,
  // whether it's working time for them now, and where they're working today.
  // Whether a colleague can be reached now: away (their vacation reply is on today), and/or outside the working
  // hours they've set (their local time, when they start again). { away, after } (null when not).
  // Several at once (?ids=a,b,c, up to 50): [{ id, name, away, after }] for those away or outside their hours.
  r.get('/availability', (req, res) => {
    const ids = [...new Set(String(req.query.ids || '').split(',').filter(Boolean))].slice(0, 50);
    const away = new Map(awayOfIds(req.user, ids).map((x) => [x.id, x]));
    const after = new Map(afterHoursOfIds(req.user, ids).map((x) => [x.id, x]));
    res.json(ids.filter((id) => away.has(id) || after.has(id)).map((id) => {
      const a = away.get(id), h = after.get(id);
      return { id, name: (a || h).name, away: a ? { until: a.until, subject: a.subject } : null, after: h ? { local: h.local, tz: h.tz, next: h.next } : null };
    }));
  });
  r.get('/:id/availability', (req, res) => {
    const u = q('SELECT id, org_id FROM users WHERE id = ? AND disabled = 0').get(req.params.id);
    if (!u || u.org_id !== req.user.org_id) throw notFound();
    const [away] = awayOfIds(req.user, [u.id]);
    const [after] = afterHoursOfIds(req.user, [u.id]);
    res.json({ away: away ? { until: away.until, subject: away.subject } : null, after: after ? { local: after.local, tz: after.tz, next: after.next } : null });
  });

  r.get('/:id/card', (req, res) => {
    const u = q(`SELECT id, username, name, job_title, department, work_phone, manager_id, status_emoji, status_text, status_until, paused_until, org_id, photo_v
                 FROM users WHERE id = ? AND disabled = 0`).get(String(req.params.id));
    if (!u || u.org_id !== req.user.org_id) throw notFound('No such person');
    const brief = (x) => x && { id: x.id, name: x.name, job_title: x.job_title || null };
    const now = Date.now();
    const hours = hoursOf(u.id, 'UTC');
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: hours.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
    const p = placeOn(u.id, day);
    res.json({
      id: u.id, name: u.name, email: u.username, job_title: u.job_title || null, department: u.department || null, work_phone: u.work_phone || null,
      has_photo: !!u.photo_v,
      manager: brief(u.manager_id && q('SELECT id, name, job_title FROM users WHERE id = ? AND disabled = 0').get(u.manager_id)),
      reports: q('SELECT id, name, job_title FROM users WHERE manager_id = ? AND disabled = 0 ORDER BY name').all(u.id).map(brief),
      status: statusOf(u, now) || calendarStatus(u.id),
      paused_until: u.paused_until > now ? u.paused_until : null,
      hours: hours.own ? { tz: hours.tz, text: hoursText(hours), working_now: withinHours(now, now + 6e4, hours) } : null,
      where_today: p ? { place: p.place, label: p.label } : null,
    });
  });

  r.get('/:id/photo', (req, res) => {
    const u = q('SELECT id, org_id, photo_v FROM users WHERE id = ?').get(String(req.params.id));
    if (!u || !u.photo_v || (u.org_id !== req.user.org_id && !canReach(req.user, u.id))) throw notFound();
    const data = fs.readFileSync(photoFile(u.id));
    const type = data[0] === 0xff ? 'image/jpeg' : data[0] === 0x89 ? 'image/png' : 'image/webp';
    res.setHeader('Content-Type', type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable'); // the address carries ?v=
    res.send(data);
  });

  // Your working hours (Find a time keeps to them); null puts back the usual Monday–Friday, 9–5.
  r.get('/me/work-hours', (req, res) => {
    const h = hoursOf(req.user.id, String(req.query.tz || 'UTC'));
    res.json({ ...h, text: hoursText(h) });
  });
  r.put('/me/work-hours', (req, res) => {
    setHours(req.user.id, req.body.hours === null ? null : readHours(req.body.hours));
    const h = hoursOf(req.user.id, String(req.body.hours?.tz || 'UTC'));
    res.json({ ...h, text: hoursText(h) });
  });

  // A second time zone for Calendar: { tz: 'Asia/Tokyo' } or { tz: null }.
  r.put('/me/second-tz', (req, res) => {
    const tz = req.body?.tz ? String(req.body.tz).slice(0, 64) : null;
    if (tz) { try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { throw bad('Unknown time zone'); } }
    q('UPDATE users SET second_tz = ? WHERE id = ?').run(tz, req.user.id);
    res.json({ second_tz: tz });
  });

  // What documents, spreadsheets and presentations download as in a .zip or your data: { format: 'office' | 'odf' }.
  r.put('/me/file-format', (req, res) => {
    const format = req.body?.format;
    if (format !== 'office' && format !== 'odf') throw bad('Choose Microsoft Office or OpenDocument');
    q('UPDATE users SET file_format = ? WHERE id = ?').run(format, req.user.id);
    res.json({ file_format: format });
  });

  // How Drive lists your files (sort, order, list or grid), the same on every computer: { sort?, desc?, layout? }.
  r.put('/me/drive-view', (req, res) => {
    const b = req.body || {};
    if (b.sort !== undefined && !['name', 'modified', 'size'].includes(b.sort)) throw bad('Sort by name, modified or size');
    if (b.layout !== undefined && !['list', 'grid'].includes(b.layout)) throw bad('Show a list or a grid');
    const cur = driveView(q('SELECT drive_view FROM users WHERE id = ?').get(req.user.id)?.drive_view);
    const next = driveView({ ...cur, ...(b.sort !== undefined && { sort: b.sort }), ...(b.desc !== undefined && { desc: !!b.desc }), ...(b.layout !== undefined && { layout: b.layout }) });
    q('UPDATE users SET drive_view = ? WHERE id = ?').run(JSON.stringify(next), req.user.id);
    res.json(next);
  });

  // Home's one-time welcome for someone whose things came over from Google: what came ({ welcome: null } when nothing
  // did, or once they've dismissed it); POST …/seen dismisses it for good.
  r.get('/me/from-google', (req, res) => { res.json({ welcome: fromGoogleFor(req.user.id) }); });
  r.post('/me/from-google/seen', (req, res) => { sawFromGoogle(req.user.id); res.json({ ok: true }); });
  // Home's cards: their order and which are hidden ({ order: [cards], hidden: [cards] }); { reset: true } goes back to the usual.
  r.put('/me/home-layout', (req, res) => {
    const b = req.body || {};
    if (b.reset) { q('UPDATE users SET home_layout = NULL WHERE id = ?').run(req.user.id); return res.json(homeLayout(null)); }
    const known = (list) => Array.isArray(list) && list.every((k) => HOME_CARDS.includes(k));
    if (b.order !== undefined && !known(b.order)) throw bad('Unknown card in the order');
    if (b.hidden !== undefined && !known(b.hidden)) throw bad('Unknown card to hide');
    const cur = homeLayout(q('SELECT home_layout FROM users WHERE id = ?').get(req.user.id)?.home_layout);
    const next = homeLayout({ order: b.order ?? cur.order, hidden: b.hidden ?? cur.hidden });
    if (next.hidden.length === HOME_CARDS.length) throw bad('Keep at least one card on Home');
    q('UPDATE users SET home_layout = ? WHERE id = ?').run(JSON.stringify(next), req.user.id);
    res.json(next);
  });

  // Your recent searches in the top bar (newest first, at most 8, the same on every computer).
  if (!q('PRAGMA table_info(users)').all().some((c) => c.name === 'recent_searches')) q('ALTER TABLE users ADD COLUMN recent_searches TEXT').run();
  const recentOf = (id) => { try { return JSON.parse(q('SELECT recent_searches FROM users WHERE id = ?').get(id)?.recent_searches || '[]'); } catch { return []; } };
  r.get('/me/recent-searches', (req, res) => res.json(recentOf(req.user.id)));
  r.post('/me/recent-searches', (req, res) => {
    const text = String(req.body?.q ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (text.length < 2) throw bad('Search for at least two letters');
    const list = [text, ...recentOf(req.user.id).filter((x) => x.toLowerCase() !== text.toLowerCase())].slice(0, 8);
    q('UPDATE users SET recent_searches = ? WHERE id = ?').run(JSON.stringify(list), req.user.id);
    res.json(list);
  });
  r.delete('/me/recent-searches', (req, res) => {
    const one = req.query.q !== undefined ? String(req.query.q).toLowerCase() : null;
    const list = one === null ? [] : recentOf(req.user.id).filter((x) => x.toLowerCase() !== one);
    q('UPDATE users SET recent_searches = ? WHERE id = ?').run(list.length ? JSON.stringify(list) : null, req.user.id);
    res.json(list);
  });

  // Calendar's world clock: the time zones to show, in order ({ zones: ['Asia/Tokyo', …] }, at most 8).
  r.put('/me/world-clocks', (req, res) => {
    const list = Array.isArray(req.body?.zones) ? req.body.zones.map(String) : null;
    if (!list) throw bad('Give a list of time zones');
    if (list.length > 8) throw bad('At most 8 clocks');
    const zones = [];
    for (const z of list) {
      let real;
      try { real = new Intl.DateTimeFormat('en-US', { timeZone: z }).resolvedOptions().timeZone; } catch { throw bad(`“${z}” isn’t a time zone`); }
      if (!zones.includes(real)) zones.push(real);
    }
    q('UPDATE users SET world_clocks = ? WHERE id = ?').run(zones.length ? JSON.stringify(zones) : null, req.user.id);
    res.json({ zones });
  });

  // Your writing this week (Home): Docs sprints in the last `days` (7 by default, up to 31): how many, the words and
  // minutes in all, and the documents written most in (ones still there).
  r.get('/me/writing', (req, res) => {
    const days = Math.min(31, Math.max(1, Number(req.query.days) || 7));
    const since = Date.now() - days * 864e5;
    let t = { n: 0, words: 0, minutes: 0 }, files = [];
    try {
      t = q('SELECT COUNT(*) AS n, COALESCE(SUM(words), 0) AS words, COALESCE(SUM(minutes), 0) AS minutes FROM doc_sprints WHERE user_id = ? AND started >= ?').get(req.user.id, since);
      files = q(`SELECT f.id, f.name, SUM(s.words) AS words, COUNT(*) AS count FROM doc_sprints s JOIN files f ON f.id = s.file_id AND f.trashed = 0
        WHERE s.user_id = ? AND s.started >= ? GROUP BY f.id ORDER BY SUM(s.words) DESC LIMIT 5`).all(req.user.id, since);
    } catch { /* no sprints yet */ }
    res.json({ days, count: t.n, words: t.words, minutes: t.minutes, files });
  });

  // Calendar settings: { length, speedy, reminders } (calprefs.js); { reset: true } goes back to the defaults.
  r.put('/me/calendar-prefs', (req, res) => {
    // Only what's given changes (the sidebar sets one switch; the settings dialog sends them all).
    const cur = JSON.parse(q('SELECT cal_prefs FROM users WHERE id = ?').get(req.user.id)?.cal_prefs || 'null') || {};
    if (req.body?.colorRules !== undefined) { try { colorRulesOf(req.body.colorRules, { strict: true }); } catch (e) { throw bad(e.message); } }
    const p = req.body?.reset ? null : cleanCalPrefs({ ...cur, ...(req.body || {}) });
    q('UPDATE users SET cal_prefs = ? WHERE id = ?').run(p ? JSON.stringify(p) : null, req.user.id);
    res.json(p || cleanCalPrefs(null));
  });

  // Calls: pop up on screen (📞 … is calling you, with Join) or not; either way they reach the bell.
  r.put('/me/ring', (req, res) => {
    const on = req.body?.on !== false;
    q('UPDATE users SET ring_off = ? WHERE id = ?').run(on ? 0 : 1, req.user.id);
    res.json({ ring: on });
  });

  // Tips while writing mail (Include …?, after their working hours, away, full mailbox, many people, outside the company): on or off.
  r.put('/me/mail-tips', (req, res) => {
    const on = req.body?.on !== false;
    q('UPDATE users SET mail_tips_off = ? WHERE id = ?').run(on ? 0 : 1, req.user.id);
    res.json({ mail_tips: on });
  });

  // The search box's tips ("Type to make things": event …, task …, note …): shown in the empty box, or hidden.
  r.put('/me/search-tips', (req, res) => {
    const on = req.body?.on !== false;
    q('UPDATE users SET search_tips_off = ? WHERE id = ?').run(on ? 0 : 1, req.user.id);
    res.json({ search_tips: on });
  });

  // Single-key shortcuts (C to write, J/K, G then M, ? for the list): on or off. Shortcuts with Ctrl or ⌘ stay.
  r.put('/me/keys', (req, res) => {
    const on = req.body?.on !== false;
    q('UPDATE users SET keys_off = ? WHERE id = ?').run(on ? 0 : 1, req.user.id);
    res.json({ keys: on });
  });

  // Mail: what opens after you archive, delete, move or snooze the message you're reading:
  // { advance: 'newer' | 'older' | 'list' } (the next newer one, the next older one, or back to the list).
  r.put('/me/mail-advance', (req, res) => {
    const a = req.body?.advance;
    if (!['newer', 'older', 'list'].includes(a)) throw bad('Choose newer, older or list');
    q('UPDATE users SET mail_advance = ? WHERE id = ?').run(a === 'list' ? null : a, req.user.id);
    res.json({ advance: a });
  });

  // Mail: the default text style emails are written and sent in: { font, size } (names from Mail's toolbar), or null.
  r.put('/me/mail-style', (req, res) => {
    const FONTS = ['Sans Serif', 'Georgia', 'Times New Roman', 'Garamond', 'Courier New', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Calibri', 'Comic Sans MS'];
    const SIZES = ['Small', 'Normal', 'Large', 'Huge'];
    const b = req.body || {};
    const font = b.font ?? 'Sans Serif', size = b.size ?? 'Normal';
    if (!FONTS.includes(font)) throw bad('Pick one of the fonts offered');
    if (!SIZES.includes(size)) throw bad('Small, Normal, Large or Huge');
    const style = font === 'Sans Serif' && size === 'Normal' ? null : { font, size };
    q('UPDATE users SET mail_style = ? WHERE id = ?').run(style ? JSON.stringify(style) : null, req.user.id);
    res.json({ style });
  });

  // Mail: when an opened email is marked read: { after: 0 (at once) | 5 | 20 (seconds) | -1 (never: only by hand) }.
  r.put('/me/mail-read-after', (req, res) => {
    const v = req.body?.after;
    if (![0, 5, 20, -1].includes(v)) throw bad('Choose 0, 5, 20 or -1');
    q('UPDATE users SET mail_read_after = ? WHERE id = ?').run(v || null, req.user.id);
    res.json({ after: v });
  });

  // Mail: what Reply (and R) does by default: { reply: 'sender' | 'all' }.
  r.put('/me/mail-reply', (req, res) => {
    const v = req.body?.reply;
    if (!['sender', 'all'].includes(v)) throw bad('Choose sender or all');
    q('UPDATE users SET mail_reply = ? WHERE id = ?').run(v === 'all' ? 'all' : null, req.user.id);
    res.json({ reply: v });
  });

  // Mail's reading pane: { pane: 'right' | 'below' | 'off' } (beside the list, under it, or none: a message
  // you open takes the whole width, with a way back to the list).
  r.put('/me/mail-pane', (req, res) => {
    const p = req.body?.pane;
    if (!['right', 'below', 'off'].includes(p)) throw bad('Choose right, below or off');
    q('UPDATE users SET mail_pane = ? WHERE id = ?').run(p === 'right' ? null : p, req.user.id);
    res.json({ pane: p });
  });

  // How wide Mail's list is beside the reading pane (dragging the line between them): { width } in pixels,
  // 260 to 800, or null for the usual.
  r.put('/me/mail-list-width', (req, res) => {
    const w = req.body?.width;
    if (w !== null && !(Number.isFinite(w) && w >= 260 && w <= 800)) throw bad('The list can be 260 to 800 pixels wide');
    const width = w === null ? null : Math.round(w);
    q('UPDATE users SET mail_list_width = ? WHERE id = ?').run(width, req.user.id);
    res.json({ width });
  });

  // How Mail's message list looks: { pictures, compact } (each optional: what's left out stays as it was).
  // Sender pictures (a colleague's photo, or initials) beside each message; compact rows fit more on the screen.
  r.put('/me/mail-list', (req, res) => {
    let now; try { now = JSON.parse(q('SELECT mail_list FROM users WHERE id = ?').get(req.user.id)?.mail_list || '{}'); } catch { now = {}; }
    const next = { pictures: !!now.pictures, compact: !!now.compact };
    for (const k of ['pictures', 'compact']) {
      if (req.body?.[k] === undefined) continue;
      if (typeof req.body[k] !== 'boolean') throw bad(`${k} must be true or false`);
      next[k] = req.body[k];
    }
    q('UPDATE users SET mail_list = ? WHERE id = ?').run(JSON.stringify(next), req.user.id);
    res.json(next);
  });

  // Convert Office, OpenDocument and Markdown files you upload in Drive: { on: true | false }.
  r.put('/me/convert-uploads', (req, res) => {
    const on = !!req.body?.on;
    q('UPDATE users SET convert_uploads = ? WHERE id = ?').run(on ? 1 : 0, req.user.id);
    res.json({ convert_uploads: on });
  });

  // Where Workspace opens for you: { page: 'drive' | 'home' }.
  // Your own job title, department and phone ({ job_title, department, work_phone }).
  r.put('/me/profile', (req, res) => {
    saveProfile(req.user.id, readProfile(req.body || {}));
    sendTo(orgMemberIds(req.user.org_id), { type: 'directory-changed' });
    res.json(q('SELECT job_title, department, work_phone, manager_id FROM users WHERE id = ?').get(req.user.id));
  });

  // Whether owners and editors see when you open their files (Drive → Details → Who has seen it).
  r.get('/me/view-history', (req, res) => res.json({ show: !q('SELECT hide_views FROM users WHERE id = ?').get(req.user.id)?.hide_views }));
  r.put('/me/view-history', (req, res) => {
    const show = req.body?.show !== false;
    q('UPDATE users SET hide_views = ? WHERE id = ?').run(show ? 0 : 1, req.user.id);
    if (!show) q('DELETE FROM file_views WHERE user_id = ?').run(req.user.id); // and forget the ones already kept
    res.json({ show });
  });

  // Your default for what you share: { days } (one of 1, 2, 3, 5, 7, 14; null for off). Files you share with people by name
  // from then on get the automatic reminder after that many days (Drive → Details → Who has seen it shows it ticked).
  // note (optional, up to 200 characters): words sent along with those reminders; '' takes them away; left out, they stay.
  const shareReminders = (id) => { const u = q('SELECT share_remind_days AS days, share_remind_note AS note FROM users WHERE id = ?').get(id) || {}; return { days: u.days || null, ...(u.days && u.note && { note: u.note }) }; };
  r.get('/me/share-reminders', (req, res) => res.json(shareReminders(req.user.id)));
  r.put('/me/share-reminders', (req, res) => {
    const days = req.body?.days ?? null;
    if (days !== null && !AUTO_REMIND_CHOICES.includes(days)) throw bad(`days: one of ${AUTO_REMIND_CHOICES.join(', ')}, or null`);
    q('UPDATE users SET share_remind_days = ? WHERE id = ?').run(days, req.user.id);
    if (typeof req.body?.note === 'string') q('UPDATE users SET share_remind_note = ? WHERE id = ?').run(req.body.note.replace(/\s+/g, ' ').trim().slice(0, 200) || null, req.user.id);
    res.json(shareReminders(req.user.id));
  });
  // The files you already share with people by name that don't remind by themselves (and weren't switched off by hand):
  // GET says how many; POST …/apply switches the reminder on for them, with your days and note. → { files }
  const sharedUnreminded = (u) => (q('SELECT view_history FROM orgs WHERE id = ?').get(u.org_id)?.view_history
    ? q(`SELECT f.id FROM files f WHERE f.owner_id = ? AND f.trashed = 0 AND f.is_drive = 0 AND f.kind != 'folder' AND f.auto_remind IS NULL AND f.auto_remind_off IS NULL
           AND EXISTS (SELECT 1 FROM shares s JOIN users p ON p.id = s.user_id WHERE s.file_id = f.id AND s.direct_role IS NOT NULL AND s.user_id != ? AND p.disabled = 0 AND (s.expires_at IS NULL OR s.expires_at > ?))
         LIMIT 5000`).all(u.id, u.id, Date.now()).map((x) => x.id) : []);
  // due_now: with your days, how many people would hear within the hour (they have had one that long, unopened, never reminded);
  // due_people: the names of up to five of them, by name; due_files: how many files that is about, due_file_names: up to three of them.
  r.get('/me/share-reminders/already-shared', (req, res) => {
    const ids = sharedUnreminded(req.user);
    const days = q('SELECT share_remind_days AS d FROM users WHERE id = ?').get(req.user.id)?.d;
    const due = new Map(), about = [];
    if (days) {
      const t = Date.now();
      for (const fid of ids) {
        const before = due.size; let any = false;
        for (const x of q(`SELECT s.user_id, p.name, p.username FROM shares s JOIN users p ON p.id = s.user_id
                           WHERE s.file_id = ? AND s.direct_role IS NOT NULL AND s.user_id != ? AND p.disabled = 0 AND p.hide_views = 0 AND (s.expires_at IS NULL OR s.expires_at > ?)
                             AND s.reminded_at IS NULL AND s.shared_at IS NOT NULL AND s.shared_at <= ?
                             AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id)`).all(fid, req.user.id, t, t - days * 864e5)) { due.set(x.user_id, x.name || x.username); any = true; }
        if (any || due.size > before) about.push(q('SELECT name FROM files WHERE id = ?').get(fid)?.name || 'Untitled');
      }
    }
    res.json({ files: ids.length, ...(days && { due_now: due.size, ...(due.size && { due_people: [...due.values()].sort((a, b) => a.localeCompare(b)).slice(0, 5), due_files: about.length, due_file_names: about.sort((a, b) => a.localeCompare(b)).slice(0, 3) }) }) });
  });
  r.post('/me/share-reminders/apply', (req, res) => {
    const mine = q('SELECT share_remind_days AS days, share_remind_note AS note FROM users WHERE id = ?').get(req.user.id);
    if (!mine?.days) throw bad('Turn on reminders for files you share first');
    const ids = sharedUnreminded(req.user);
    tx(() => { for (const fid of ids) q('UPDATE files SET auto_remind = ?, auto_remind_days = ?, auto_remind_note = COALESCE(auto_remind_note, ?) WHERE id = ?').run(req.user.id, mine.days, mine.note || null, fid); });
    res.json({ files: ids.length, ...(ids.length && { ids }) });
  });
  // Undo of that ({ ids: what it switched on }): those files stop reminding again, without counting as switched off by
  // hand (so the setting's link offers them again). The note it gave them goes too. Reminders already sent stay sent.
  r.post('/me/share-reminders/apply/undo', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids)].filter((i) => typeof i === 'string').slice(0, 5000) : [];
    if (!ids.length) throw bad('ids: the files it switched on');
    const note = q('SELECT share_remind_note AS note FROM users WHERE id = ?').get(req.user.id)?.note || null;
    let files = 0;
    tx(() => { for (const fid of ids) files += q('UPDATE files SET auto_remind = NULL, auto_remind_note = CASE WHEN auto_remind_note IS ? THEN NULL ELSE auto_remind_note END WHERE id = ? AND owner_id = ? AND auto_remind = ?').run(note, fid, req.user.id, req.user.id).changes; });
    res.json({ files });
  });

  r.put('/me/start-page', (req, res) => {
    const page = req.body?.page === 'home' ? 'home' : req.body?.page === 'drive' ? 'drive' : null;
    if (!page) throw bad('page must be drive or home');
    q('UPDATE users SET start_page = ? WHERE id = ?').run(page === 'drive' ? null : page, req.user.id);
    res.json({ start_page: page });
  });

  // Your status: what colleagues see next to your name, until it clears by itself.
  // Pause notifications ("do not disturb") until a time, or stop pausing (until: null).
  r.get('/me/pause', (req, res) => {
    const until = q('SELECT paused_until FROM users WHERE id = ?').get(req.user.id).paused_until;
    const focus = focusUntil(req.user.id); // in focus time: paused until it ends
    const quiet = quietUntil(req.user.id); // outside working hours, with quiet hours on
    const best = Math.max(until > Date.now() ? until : 0, focus || 0, quiet || 0);
    res.json({ paused_until: best || null, focus: !!focus && focus >= Math.max(until || 0, quiet || 0), quiet: !!quiet && quiet === best && quiet > (until || 0) && quiet > (focus || 0) });
  });
  // The morning summary email: { hour: 0–23 or null (off), tz }; and one now ({ preview } without email).
  r.get('/me/digest', (req, res) => {
    const u = q('SELECT digest_hour, digest_tz FROM users WHERE id = ?').get(req.user.id);
    res.json({ hour: u.digest_hour, tz: u.digest_tz, mail: mailEnabled(), off: digestOff(req.user.id), ...(({ digest_weekdays: w, digest_skip_empty: e }) => ({ weekdays: !!w, skip_empty: !!e }))(q('SELECT digest_weekdays, digest_skip_empty FROM users WHERE id = ?').get(req.user.id)) });
  });
  // When it comes: { weekdays: true } Monday to Friday only; { skip_empty: true } only when there's something in it.
  r.put('/me/digest/days', (req, res) => {
    if ('weekdays' in (req.body || {})) q('UPDATE users SET digest_weekdays = ? WHERE id = ?').run(req.body.weekdays ? 1 : 0, req.user.id);
    if ('skip_empty' in (req.body || {})) q('UPDATE users SET digest_skip_empty = ? WHERE id = ?').run(req.body.skip_empty ? 1 : 0, req.user.id);
    const u = q('SELECT digest_weekdays, digest_skip_empty FROM users WHERE id = ?').get(req.user.id);
    res.json({ weekdays: !!u.digest_weekdays, skip_empty: !!u.digest_skip_empty });
  });
  // Which parts to leave out of it: { off: ['chat', 'drive'] } (events, tasks, chat, comments, drive).
  r.put('/me/digest/parts', (req, res) => {
    if (!Array.isArray(req.body?.off)) throw bad('Say which parts to leave out');
    if (req.body.off.length >= DIGEST_PARTS.length && DIGEST_PARTS.every((p) => req.body.off.includes(p))) throw bad('Keep at least one part in the summary');
    res.json({ off: setDigestOff(req.user.id, req.body.off) });
  });
  r.put('/me/digest', (req, res) => {
    const hour = req.body?.hour === null || req.body?.hour === undefined || req.body?.hour === '' ? null : Number(req.body.hour);
    if (hour !== null && (!Number.isInteger(hour) || hour < 0 || hour > 23)) throw bad('Pick an hour from 0 to 23');
    if (hour !== null && !mailEnabled()) throw bad('Email is off on this server, so summaries can’t be sent');
    q('UPDATE users SET digest_hour = ?, digest_tz = ? WHERE id = ?').run(hour, zoneOrUtc(String(req.body?.tz || 'UTC')), req.user.id);
    res.json({ hour });
  });
  r.post('/me/digest/send', async (req, res) => {
    const base = baseUrl(req); // links in it go to where this was asked from, unless PUBLIC_URL says otherwise
    const zone = req.body?.tz ? zoneOrUtc(String(req.body.tz)) : null; // the browser's: today there, until the summary has a zone of its own
    if (req.body?.preview || !mailEnabled()) return res.json({ sent: false, ...digestFor(req.user.id, Date.now(), base, zone) });
    res.json({ sent: true, ...(await sendDigest(req.user.id, Date.now(), base, zone)) });
  });

  if (!q('PRAGMA table_info(users)').all().some((c) => c.name === 'focus_quiet')) q('ALTER TABLE users ADD COLUMN focus_quiet INTEGER NOT NULL DEFAULT 0').run();
  // Quiet hours: pause notifications outside your working hours (set in Calendar → Working hours).
  // ({ focus }: notifications held during focus sessions on tasks too, as during focus time in Calendar.)
  r.get('/me/quiet-hours', (req, res) => {
    const h = hoursOf(req.user.id);
    const u = q('SELECT quiet_hours, focus_quiet FROM users WHERE id = ?').get(req.user.id);
    res.json({ on: !!u.quiet_hours, focus: !!u.focus_quiet, hours: h.own ? hoursText(h) : null, tz: h.own ? h.tz : null });
  });
  r.put('/me/quiet-hours', (req, res) => {
    if (req.body && 'focus' in req.body) {
      q('UPDATE users SET focus_quiet = ? WHERE id = ?').run(req.body.focus ? 1 : 0, req.user.id);
      statusChanged(req.user);
      if (!('on' in req.body)) return res.json({ focus: !!req.body.focus });
    }
    const on = !!req.body?.on;
    if (on && !hoursOf(req.user.id).own) throw bad('Set your working hours first (Calendar → Working hours)');
    q('UPDATE users SET quiet_hours = ? WHERE id = ?').run(on ? 1 : 0, req.user.id);
    statusChanged(req.user);
    res.json({ on });
  });
  r.put('/me/pause', (req, res) => {
    let until = req.body.until == null ? null : Number(req.body.until);
    if (until !== null && (!Number.isFinite(until) || until <= Date.now())) throw bad('Pick a time in the future');
    if (until !== null && until > Date.now() + 31 * 864e5) throw bad('Notifications can be paused for up to a month');
    q('UPDATE users SET paused_until = ? WHERE id = ?').run(until, req.user.id);
    statusChanged(req.user); // colleagues see 🔕; your other tabs pause too
    res.json({ paused_until: until });
  });

  r.get('/me/status', (req, res) => {
    res.json({ status: statusOf(q('SELECT status_emoji, status_text, status_until FROM users WHERE id = ?').get(req.user.id)), recent: recentStatuses(req.user.id) });
  });
  // Forget one of your recent statuses.
  r.post('/me/status/recent/forget', (req, res) => {
    q('DELETE FROM status_recent WHERE user_id = ? AND emoji = ? AND text = ?').run(req.user.id, String(req.body.emoji || ''), String(req.body.text || ''));
    res.json({ recent: recentStatuses(req.user.id) });
  });
  r.put('/me/status', (req, res) => {
    const text = str(req.body.text, { max: 100, name: 'Status' }) || null;
    const emoji = String(req.body.emoji || '').trim() || null;
    if (emoji && (emoji.length > 16 || /[\s<>]/.test(emoji))) throw bad('Choose an emoji');
    if (!text && !emoji) throw bad('Type a status or choose an emoji');
    let until = req.body.until == null ? null : Number(req.body.until);
    if (until !== null && (!Number.isFinite(until) || until <= Date.now())) throw bad('Pick a time in the future to clear it');
    if (until !== null && until > Date.now() + 366 * 864e5) throw bad('A status can last up to a year');
    q('UPDATE users SET status_emoji = ?, status_text = ?, status_until = ? WHERE id = ?').run(emoji, text, until, req.user.id);
    rememberStatus(req.user.id, emoji, text, req.body.clear);
    statusChanged(req.user);
    res.json({ status: statusOf({ status_emoji: emoji, status_text: text, status_until: until }), recent: recentStatuses(req.user.id) });
  });
  r.delete('/me/status', (req, res) => {
    q('UPDATE users SET status_emoji = NULL, status_text = NULL, status_until = NULL WHERE id = ?').run(req.user.id);
    statusChanged(req.user);
    res.json({ status: null });
  });

  // Find someone in another company by exact address (only if both companies allow it).
  r.get('/lookup', (req, res) => {
    const address = String(req.query.email || '').trim().toLowerCase();
    const u = q(`SELECT u.id, u.username, u.name, o.name AS org_name FROM users u JOIN orgs o ON o.id = u.org_id
                 WHERE u.username = ? AND u.disabled = 0`).get(address);
    if (!u || !canReach(req.user, u.id)) throw notFound(`No reachable person has the address ${address}`);
    res.json(u);
  });

  r.use(requireAdmin);

  r.get('/', (req, res) => {
    const orgId = targetOrg(req);
    res.json(q(`SELECT u.id, u.username, u.name, u.is_admin, u.is_super, u.disabled, u.left_mail_to, u.created_at, u.legal_hold, u.hold_note, u.hold_at, (SELECT name FROM users b WHERE b.id = u.hold_by) AS hold_by_name, u.mail_quota_mb, u.drive_quota_mb, u.last_active, u.job_title, u.department, u.work_phone, u.manager_id,
                  (SELECT COALESCE(SUM(size), 0) FROM files f WHERE f.owner_id = u.id) AS storage_used,
                  (SELECT COUNT(*) FROM two_factor t WHERE t.user_id = u.id AND t.enabled = 1) AS two_factor, (SELECT COUNT(*) FROM passkeys pk WHERE pk.user_id = u.id) AS passkeys, (SELECT COUNT(*) FROM passkeys pk WHERE pk.user_id = u.id) AS passkeys
                FROM users u WHERE u.org_id = ? ORDER BY u.name`).all(orgId));
  });

  // Everyone in the company as a spreadsheet (CSV), for audits or moving elsewhere.
  // Open in Sheets: the same as a new spreadsheet in the admin's own Drive (the heading row bold and kept in view).
  r.post('/sheet', (req, res) => {
    const orgId = targetOrg(req);
    const rows = peopleRows(orgId);
    audit(req, 'user.export', { org: orgId, details: { people: rows.length, as: 'spreadsheet' } });
    const table = usersTable(rows).map((r, i) => (i ? r.map((v, c) => (c === 10 && /\d/.test(v) ? `'${v}` : v)) : r)); // (a work phone stays as written)
    const json = JSON.stringify(sheetFromRows(table, { header: true, name: 'People' }));
    const id = insertFile({ owner: req.user.id, parentId: null, name: 'People', kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, people: rows.length });
  });
  r.get('/export', (req, res) => {
    const orgId = targetOrg(req);
    const rows = peopleRows(orgId);
    audit(req, 'user.export', { org: orgId, details: { people: rows.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="people.csv"');
    res.send(usersCsv(rows));
  });

  r.post('/', async (req, res) => {
    const orgId = targetOrg(req);
    const username = validAddress(req.body.local, req.body.domain, orgId);
    const name = str(req.body.name, { required: true, name: 'Name', max: 100 });
    await validateNewPassword(req.body.password, { orgId, email: username, name });
    const id = newUserRow({ orgId, username, name, password: req.body.password, is_admin: !!req.body.is_admin });
    if (req.body.must_change_password) q('UPDATE users SET must_change_password = 1 WHERE id = ?').run(id);
    audit(req, 'user.create', { org: orgId, target: username, details: { admin: !!req.body.is_admin, must_change_password: !!req.body.must_change_password } });
    res.status(201).json({ id, username });
  });

  // Many people from a CSV: { csv, domain, dry_run }. A dry run only checks; otherwise the good rows
  // are created (all or nothing per row) and the results list each row, with made-up passwords.
  // Or { sheet_file, sheet }: a spreadsheet in Drive the admin can open (its first sheet unless one is named), read as the CSV.
  r.post('/import', async (req, res) => {
    const orgId = targetOrg(req);
    const text = req.body.sheet_file ? await sheetAsCsv(req.body.sheet_file, req.body.sheet ?? 0, req.user) : String(req.body.csv || '');
    let plan;
    try { plan = planImport(text, { orgId, domain: String(req.body.domain || '').trim().toLowerCase() || null }); }
    catch (e) { throw bad(e.message); }
    if (req.body.dry_run) return res.json({ rows: plan.map(({ password, update, ...p }) => ({ ...p, has_password: !!password, ...(update && { update: true }) })) });
    const rows = [];
    const details = (p) => ({ job_title: p.job_title, department: p.department, work_phone: p.work_phone });
    const given = (p) => Object.fromEntries(Object.entries(details(p)).filter(([, v]) => v !== null)); // empty cells leave what's there
    for (const p of plan) {
      if (p.error) { rows.push({ line: p.line, name: p.name, email: p.email, error: p.error }); continue; }
      if (p.update) {
        saveProfile(p.update, given(p));
        rows.push({ line: p.line, name: p.name, email: p.email, updated: true });
        continue;
      }
      const made = !p.password;
      const password = p.password || readablePassword();
      try {
        const id = newUserRow({ orgId, username: p.email, name: p.name, password, is_admin: p.admin });
        q("UPDATE users SET must_change_password = 1 WHERE id = ?").run(id); // made-up password: they choose their own at first sign-in
        saveProfile(typeof id === 'string' ? id : q('SELECT id FROM users WHERE username = ?').get(p.email).id, given(p));
        audit(req, 'user.create', { org: orgId, target: p.email, details: { admin: p.admin, imported: true } });
        rows.push({ line: p.line, name: p.name, email: p.email, admin: p.admin, created: true, ...(made && { password }) });
      } catch (e) { rows.push({ line: p.line, name: p.name, email: p.email, error: e.message }); }
    }
    // Managers last, once everyone in the file exists (by their address, in this company).
    for (const p of plan) {
      if (p.error || !p.manager) continue;
      const row = rows.find((x) => x.line === p.line);
      const u = q('SELECT id, org_id FROM users WHERE username = ? AND org_id = ?').get(p.email, orgId);
      const m = q('SELECT id FROM users WHERE username = ? AND org_id = ?').get(p.manager, orgId);
      if (!u || !row || row.error) continue;
      if (!m) { row.warning = `No one called ${p.manager} here, so no manager was set`; continue; }
      try { setManager(u, m.id); } catch (e) { row.warning = e.message; }
    }
    if (rows.some((x) => x.created || x.updated)) sendTo(orgMemberIds(orgId), { type: 'directory-changed' });
    res.json({ rows, created: rows.filter((x) => x.created).length, updated: rows.filter((x) => x.updated).length });
  });

  // Usage over the last N days (7, 30 or 90) for everyone in the company: when each was last active,
  // files created and edited, chat messages sent, meetings organised (events with guests that took
  // place), tasks completed, and video meetings joined with the minutes spent in them. ?format=csv to download.
  r.get('/report', (req, res) => {
    const orgId = targetOrg(req);
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const to = Date.now(), from = to - days * 864e5;
    const people = q('SELECT id, name, username, last_active, disabled FROM users WHERE org_id = ? ORDER BY name').all(orgId);
    const count = (sql, ...args) => new Map(q(sql).all(...args).map((r) => [r.user_id, r.n]));
    const created = count(`SELECT user_id, COUNT(*) AS n FROM file_activity WHERE at >= ? AND action IN ('create', 'upload', 'copy') GROUP BY user_id`, from);
    const edited = count(`SELECT user_id, COUNT(DISTINCT file_id) AS n FROM file_activity WHERE at >= ? AND action IN ('edit', 'version') GROUP BY user_id`, from);
    const chats = count('SELECT user_id, COUNT(*) AS n FROM messages WHERE created_at >= ? GROUP BY user_id', from);
    const meetings = count(`SELECT e.owner_id AS user_id, COUNT(*) AS n FROM events e WHERE e.start >= ? AND e.start < ?
                            AND EXISTS (SELECT 1 FROM event_guests g WHERE g.event_id = e.id) GROUP BY e.owner_id`, from, to);
    const tasks = count(`SELECT COALESCE(t.done_by, t.assignee_id, t.created_by) AS user_id, COUNT(*) AS n FROM tasks t WHERE t.done_at >= ? GROUP BY 1`, from);
    // Meet: the video meetings each joined, and the minutes they were in them (within the period; one still going counts up to now).
    const calls = count('SELECT user_id, COUNT(DISTINCT code) AS n FROM meeting_attendance WHERE COALESCE(left_at, ?) >= ? AND joined_at < ? AND user_id IS NOT NULL GROUP BY user_id', to, from, to);
    const callMs = count(`SELECT user_id, SUM(MAX(0, MIN(COALESCE(left_at, ?), ?) - MAX(joined_at, ?))) AS n FROM meeting_attendance
                          WHERE COALESCE(left_at, ?) >= ? AND joined_at < ? AND user_id IS NOT NULL GROUP BY user_id`, to, to, from, to, from, to);
    const rows = people.map((u) => ({ id: u.id, name: u.name, email: u.username, disabled: !!u.disabled, last_active: u.last_active || null,
      files_created: created.get(u.id) || 0, files_edited: edited.get(u.id) || 0, chat_messages: chats.get(u.id) || 0, meetings: meetings.get(u.id) || 0, tasks_done: tasks.get(u.id) || 0,
      video_meetings: calls.get(u.id) || 0, video_minutes: Math.round((callMs.get(u.id) || 0) / 60e3) }));
    const active = rows.filter((r) => r.last_active && r.last_active >= from).length;
    if (req.query.format === 'csv') {
      const cell = (v) => csvCell(v); // (csvcell.js: quoted as needed, kept from running as a formula)
      const lines = [['Name', 'Email', 'Last active (UTC)', 'Files created', 'Files edited', 'Chat messages', 'Meetings organised', 'Tasks done', 'Video meetings joined', 'Minutes in video meetings', 'Suspended'],
        ...rows.map((r) => [r.name, r.email, r.last_active ? new Date(r.last_active).toISOString().slice(0, 16).replace('T', ' ') : 'never', r.files_created, r.files_edited, r.chat_messages, r.meetings, r.tasks_done, r.video_meetings, r.video_minutes, r.disabled ? 'yes' : ''])];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="usage-${days}-days.csv"`);
      return res.send(`\ufeff${lines.map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`);
    }
    // The company's video meetings in the period: how many were held, the time people spent in them, how long
    // a meeting lasted on average (first in to last out), and how many guests without an account came.
    const spans = q(`SELECT a.code, MIN(MAX(a.joined_at, ?)) AS first, MAX(MIN(COALESCE(a.left_at, ?), ?)) AS last,
                       SUM(MAX(0, MIN(COALESCE(a.left_at, ?), ?) - MAX(a.joined_at, ?))) AS ms, SUM(a.user_id IS NULL) AS guests
                     FROM meeting_attendance a JOIN meetings m ON m.code = a.code
                     WHERE m.org_id = ? AND COALESCE(a.left_at, ?) >= ? AND a.joined_at < ? GROUP BY a.code`).all(from, to, to, to, to, from, orgId, to, from, to);
    const meet = { meetings: spans.length, minutes: Math.round(spans.reduce((n, x) => n + x.ms, 0) / 60e3),
      avg_minutes: spans.length ? Math.round(spans.reduce((n, x) => n + Math.max(0, x.last - x.first), 0) / spans.length / 60e3) : 0,
      guests: spans.reduce((n, x) => n + x.guests, 0) };
    res.json({ days, from, to, active, people: rows, per_day: activePerDay(orgId, from, to), meet });
  });

  // Someone's recent security activity (sign-ins, failed attempts, sign-in changes; 30 days), for an admin.
  r.get('/:id/security-activity', (req, res) => {
    const u = loadManagedUser(req);
    if (u.is_super && !req.user.is_super) throw forbidden('Only the platform owner can see this account’s activity');
    res.json(securityActivity(u, { about: true, limit: 50 }));
  });
  // Someone's signed-in devices (web sessions), for an admin: see them and sign one or all out.
  r.get('/:id/sessions', (req, res) => {
    const u = loadManagedUser(req);
    if (u.is_super && !req.user.is_super) throw forbidden('Only the platform owner can see this account’s devices');
    const mine = tokenFromReq(req);
    res.json(q('SELECT token, created_at, last_seen, user_agent, ip FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC').all(u.id, Date.now())
      .map((s) => ({ id: sessionId(s.token), device: describeDevice(s.user_agent || ''), ip: s.ip || null, created_at: s.created_at, last_seen: s.last_seen, yours: s.token === mine })));
  });
  r.delete('/:id/sessions/:sid', (req, res) => {
    const u = loadManagedUser(req);
    if (u.is_super && !req.user.is_super) throw forbidden('Only the platform owner can change this account');
    const rows = q('SELECT token FROM sessions WHERE user_id = ?').all(u.id);
    const hit = req.params.sid === 'all' ? null : rows.find((x) => sessionId(x.token) === req.params.sid);
    if (req.params.sid !== 'all' && !hit) throw notFound('That device is already signed out');
    const mine = tokenFromReq(req);
    const gone = hit ? [hit] : rows.filter((x) => x.token !== mine); // "all" never signs you out of the page you're on
    for (const x of gone) destroySession(x.token);
    if (gone.length) audit(req, 'session.revoke', { org: u.org_id, target: u.username, details: { devices: gone.length, by_admin: true } });
    res.json({ signedOut: gone.length });
  });

  // The same change for several people at once: { ids, action: suspend | restore | signout | department, value }.
  // Each is checked as for one (not yourself, not the platform owner unless you are it); returns
  // { done, skipped: [{ name, reason }] }.
  r.post('/bulk', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))].slice(0, 500) : [];
    const action = String(req.body?.action || '');
    if (!['suspend', 'restore', 'signout', 'department'].includes(action)) throw bad('Unknown action');
    if (!ids.length) throw bad('Choose people first');
    const department = action === 'department' ? String(req.body?.value ?? '').trim().slice(0, 100) : null;
    const done = [], skipped = [];
    const orgs = new Set();
    for (const id of ids) {
      const u = q('SELECT id, org_id, is_super, username, name, disabled FROM users WHERE id = ?').get(id);
      if (!u || (u.org_id !== req.user.org_id && !req.user.is_super)) { skipped.push({ name: id, reason: 'Not found' }); continue; }
      if (u.is_super && !req.user.is_super) { skipped.push({ name: u.name, reason: 'Only the platform owner can change this account' }); continue; }
      if (u.id === req.user.id && ['suspend', 'signout'].includes(action)) { skipped.push({ name: u.name, reason: action === 'suspend' ? 'You cannot suspend yourself' : 'Not your own account (use Settings → Signed-in devices)' }); continue; }
      if (action === 'suspend') { q('UPDATE users SET disabled = 1 WHERE id = ?').run(u.id); q('DELETE FROM sessions WHERE user_id = ?').run(u.id); sweepSoon(); }
      if (action === 'restore') q('UPDATE users SET disabled = 0, left_mail_to = NULL WHERE id = ?').run(u.id); // (back: their mail is theirs alone again)
      if (action === 'signout') { q('DELETE FROM sessions WHERE user_id = ?').run(u.id); sweepSoon(); }
      if (action === 'department') q('UPDATE users SET department = ? WHERE id = ?').run(department || null, u.id);
      orgs.add(u.org_id);
      done.push(u.username);
    }
    if (['suspend', 'restore'].includes(action)) { for (const o of orgs) syncCompanyGroupAliases(o); scheduleMailConfig(); }
    for (const o of orgs) sendTo(orgMemberIds(o), { type: 'directory-changed' });
    if (done.length) audit(req, `user.bulk.${action}`, { target: `${done.length} people`, details: { people: done.slice(0, 50), ...(action === 'department' && { department }) } });
    res.json({ done: done.length, skipped });
  });

  r.patch('/:id', async (req, res) => {
    const u = loadManagedUser(req);
    const self = u.id === req.user.id;
    const { name, is_admin, disabled, password, mail_quota_mb, reset_two_factor, drive_quota_mb } = req.body;
    if (u.is_super && !req.user.is_super) throw forbidden('Only the platform owner can change this account');
    // A new address (another name, or another of the company's domains). Mail stays where it is.
    if (req.body.local !== undefined || req.body.domain !== undefined) {
      const [oldLocal, oldDomain] = u.username.split('@');
      const local = String(req.body.local ?? oldLocal).trim().toLowerCase(), domain = String(req.body.domain ?? oldDomain).trim().toLowerCase();
      if (`${local}@${domain}` !== u.username) renameAddress(u, validAddress(local, domain, u.org_id), req.body.keep_old_address !== false);
    }
    if (name !== undefined) q('UPDATE users SET name = ? WHERE id = ?').run(str(name, { required: true, name: 'Name', max: 100 }), u.id);
    if (is_admin !== undefined) {
      if (self && !is_admin) throw bad('You cannot remove your own admin rights');
      q('UPDATE users SET is_admin = ? WHERE id = ?').run(is_admin ? 1 : 0, u.id);
    }
    if (disabled !== undefined) {
      if (self) throw bad('You cannot disable yourself');
      q('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, u.id);
      if (!disabled) q('UPDATE users SET left_mail_to = NULL WHERE id = ?').run(u.id); // (back: their mail is theirs alone again)
      if (disabled) { q('DELETE FROM sessions WHERE user_id = ?').run(u.id); sweepSoon(); }
      syncCompanyGroupAliases(u.org_id); // group email addresses reach active people only
    }
    if (password !== undefined) {
      await validateNewPassword(password, { orgId: u.org_id, email: u.username, name: u.name });
      q('UPDATE users SET password_hash = ?, must_change_password = ?, password_set_at = ?, pw_leaked = NULL WHERE id = ?').run(hashPassword(password), req.body.must_change_password && !self ? 1 : 0, Date.now(), u.id);
      setMailPassword(u.id, password);
      // A reset (e.g. after a break-in) also removes the mail-app password, so only the new password works anywhere.
      q('UPDATE users SET mail_app_hash = NULL, mail_app_created = NULL WHERE id = ?').run(u.id);
      q('DELETE FROM sessions WHERE user_id = ?').run(u.id); sweepSoon();
    }
    // Lost phone: turn off their two-step verification so they can sign in with the password and set
    // it up again. Their sessions end, so the change is noticed.
    if (reset_two_factor) {
      if (self) throw bad('Turn off your own two-step verification in Settings');
      disableTwoFactor(u.id);
      q('DELETE FROM passkeys WHERE user_id = ?').run(u.id); // a lost phone may hold their passkey too
      q('DELETE FROM sessions WHERE user_id = ?').run(u.id); sweepSoon();
    }
    // Who's who (admins): title, department, phone and manager.
    const profile = readProfile(req.body);
    saveProfile(u.id, profile);
    if (req.body.manager_id !== undefined) setManager(u, req.body.manager_id);
    if (Object.keys(profile).length || req.body.manager_id !== undefined) sendTo(orgMemberIds(u.org_id), { type: 'directory-changed' });
    // Their own Drive storage limit in MB (null: only the company's).
    if (drive_quota_mb !== undefined) {
      const mb = drive_quota_mb === null || drive_quota_mb === '' ? null : Math.trunc(Number(drive_quota_mb));
      if (mb !== null && (!Number.isFinite(mb) || mb < 1 || mb > 10_000_000)) throw bad('Storage limit: a number of MB from 1, or none');
      q('UPDATE users SET drive_quota_mb = ? WHERE id = ?').run(mb, u.id);
    }
    // Legal hold: nothing of theirs is deleted for good until it's lifted (hold.js). A note says why.
    let hold;
    if (req.body.legal_hold !== undefined) {
      hold = !!req.body.legal_hold;
      const note = hold ? str(req.body.hold_note ?? '', { name: 'Reason', max: 300 }) || null : null;
      setHold(u.id, hold, { note, by: req.user.id });
      audit(req, hold ? 'user.hold' : 'user.release', { org: u.org_id, target: u.username, details: note ? { reason: note } : undefined });
    }
    if (mail_quota_mb !== undefined) {
      const mb = Math.trunc(Number(mail_quota_mb));
      if (!Number.isFinite(mb) || mb < 0) throw bad('Mailbox size must be 0 (unlimited) or more');
      q('UPDATE users SET mail_quota_mb = ? WHERE id = ?').run(mb, u.id);
      // A new limit can leave them nearly full: tell them now, not at the next hourly check.
      if (mb > 0) checkFull(q('SELECT * FROM users WHERE id = ?').get(u.id)).catch((e) => console.error('[mail] full:', e.message));
    }
    scheduleMailConfig();
    const changed = Object.fromEntries(Object.entries({ name, is_admin, disabled, mail_quota_mb, drive_quota_mb, reset_two_factor, ...profile, manager_id: req.body.manager_id, password: password !== undefined ? 'reset' : undefined,
      address: req.body.local !== undefined || req.body.domain !== undefined ? q('SELECT username FROM users WHERE id = ?').get(u.id)?.username : undefined }).filter(([, v]) => v !== undefined));
    if (Object.keys(changed).length) audit(req, 'user.update', { org: u.org_id, target: u.username, details: changed });
    res.json({ ok: true });
  });

  // Someone suspended (they left) keeps their account, but their Drive goes to a colleague, as Google's transfer of
  // ownership does: { to: user id } → { moved } (into a "Files from …" folder of the colleague's; links and shares
  // to colleagues keep working, now the colleague's). They stay suspended.
  r.post('/:id/give-files', (req, res) => {
    const u = loadManagedUser(req);
    const row = q('SELECT disabled, name FROM users WHERE id = ?').get(u.id);
    if (!row.disabled) throw bad('Suspend them first: their files go to a colleague when they have left');
    // (either may be left out: { to } for their Drive, { events_to } for the meetings they organise)
    const colleague = (id, what) => {
      if (!id) return null;
      const c = q('SELECT id, name, org_id, disabled FROM users WHERE id = ?').get(String(id));
      if (!c || c.disabled || c.org_id !== u.org_id || c.id === u.id) throw bad(`Choose someone else in the same company to give their ${what} to`);
      return c;
    };
    const heir = colleague(req.body?.to, 'files'), eventsHeir = colleague(req.body?.events_to, 'meetings'), mailHeir = colleague(req.body?.mail_to, 'email');
    if (!heir && !eventsHeir && !mailHeir) throw bad('Choose someone else in the same company to give their files to');
    const kept = heir ? keepDriveFiles(u.id, heir.id, req.user.id) : 0;
    const [moved, meetings] = tx(() => {
      let n = 0;
      if (heir) {
        n = giveFiles(u.id, heir.id);
        q(`UPDATE share_links SET created_by = ? WHERE created_by = ? AND (SELECT owner_id FROM files WHERE files.id = share_links.file_id) = ?`).run(heir.id, u.id, heir.id);
      }
      // (their mail from now on: a copy to the colleague, while they stay suspended)
      if (mailHeir) q('UPDATE users SET left_mail_to = ? WHERE id = ?').run(mailHeir.id, u.id);
      return [n, eventsHeir ? giveMeetings(u.id, eventsHeir.id) : 0];
    });
    if (mailHeir) scheduleMailConfig();
    audit(req, 'user.give_files', { org: u.org_id, target: u.username, details: { ...(heir && { to: heir.name, items: moved }), ...(eventsHeir && { meetings_to: eventsHeir.name, meetings }), ...(mailHeir && { mail_to: mailHeir.name }) } });
    res.json({ moved, drive_items_kept: kept, meetings_moved: meetings, mail_to: mailHeir ? q('SELECT username FROM users WHERE id = ?').get(mailHeir.id).username : null });
  });

  // Stop the copy of a suspended person's email going to a colleague (their mailbox keeps getting it).
  r.delete('/:id/left-mail', (req, res) => {
    const u = loadManagedUser(req);
    const was = q('SELECT c.name FROM users x JOIN users c ON c.id = x.left_mail_to WHERE x.id = ?').get(u.id);
    if (!was) throw bad('Their email isn’t going to anyone else');
    q('UPDATE users SET left_mail_to = NULL WHERE id = ?').run(u.id);
    scheduleMailConfig();
    audit(req, 'user.left_mail_off', { org: u.org_id, target: u.username, details: { was: was.name } });
    res.json({ ok: true });
  });

  // Permanently delete a user and everything they own.
  r.delete('/:id', (req, res) => {
    const u = loadManagedUser(req);
    if (u.id === req.user.id) throw bad('You cannot delete yourself');
    if (u.is_super) throw bad('The platform owner account cannot be deleted');
    keepIfHeld(u.id, `The account ${u.username}`);
    // Their Drive can go to a colleague first (into a "Files from …" folder), instead of being deleted.
    let heir = null;
    if (req.query.transfer_to) {
      heir = q('SELECT id, name, org_id, disabled FROM users WHERE id = ?').get(String(req.query.transfer_to));
      if (!heir || heir.disabled || heir.org_id !== u.org_id || heir.id === u.id) throw bad('Choose someone else in the same company to give their files to');
    }
    // Their email from now on, and the meetings they organise, can go to a colleague too.
    const colleague = (id, what) => {
      if (!id) return null;
      const c = q('SELECT id, name, username, org_id, disabled FROM users WHERE id = ?').get(String(id));
      if (!c || c.disabled || c.org_id !== u.org_id || c.id === u.id) throw bad(`Choose someone else in the same company to give their ${what} to`);
      return c;
    };
    const mailHeir = colleague(req.query.mail_to, 'email');
    const eventsHeir = colleague(req.query.events_to, 'meetings');
    const kept = keepDriveFiles(u.id, heir?.id, req.user.id); // what they added to shared drives stays there
    const media = rehomeSharedMedia(u.id); // pictures in colleagues' files stay there, now those colleagues'
    const blobs = tx(() => {
      let moved = 0;
      if (heir) moved = giveFiles(u.id, heir.id);
      req.moved = moved;
      req.handedOver = handOverWork(u.id, heir?.id, req.user.id);
      handOverBin(u.id, heir?.id); // their Recently deleted: the colleague's to put back, else gone with the account
      // Links they made to files that stay (given to a colleague, or someone else's they could share) keep
      // working, now the file owner's (who is told before one ends, and can stop it).
      req.handedOver.links = q(`UPDATE share_links SET created_by = (SELECT owner_id FROM files WHERE files.id = share_links.file_id)
        WHERE created_by = ? AND (SELECT owner_id FROM files WHERE files.id = share_links.file_id) != ?`).run(u.id, u.id).changes;
      // Upcoming meetings they organise (and repeating ones still going): the colleague becomes the organiser,
      // keeping the guests; past ones go with the account.
      if (eventsHeir) req.eventsMoved = giveMeetings(u.id, eventsHeir.id);
      const list = blobsOwnedBy('?', u.id);
      q('UPDATE domains SET catchall = NULL WHERE catchall = (SELECT username FROM users WHERE id = ?)').run(u.id);
      // Their mail stays on the mail server; whoever gets this address next starts with an empty mailbox.
      retireMailHome(q('SELECT username, mail_home FROM users WHERE id = ?').get(u.id));
      q('DELETE FROM users WHERE id = ?').run(u.id);
      // Their address keeps working, into the colleague's inbox.
      if (mailHeir) q('INSERT INTO aliases (id, org_id, address, targets, created_at) VALUES (?, ?, ?, ?, ?)').run(uid(), u.org_id, u.username, mailHeir.username, Date.now());
      fs.rmSync(photoFile(u.id), { force: true });
      return list;
    });
    removeBlobs(blobs);
    syncCompanyGroupAliases(u.org_id); // their groups' email addresses no longer include them
    scheduleMailConfig();
    audit(req, 'user.delete', { org: u.org_id, target: u.username, details: { ...(heir && { files_to: heir.name, items: req.moved }), ...(mailHeir && { mail_to: mailHeir.username }), ...(eventsHeir && { meetings_to: eventsHeir.name, meetings: req.eventsMoved }) } });
    res.json({ ok: true, handed_over: req.handedOver, files_moved: req.moved || 0, drive_items_kept: kept, pictures_kept: media.given + media.copied, mail_to: mailHeir?.username || null, meetings_moved: req.eventsMoved || 0 });
  });

  return r;
}
