// Moving a whole company here from Google Workspace: the company's Google service account (with domain-wide
// delegation, set up once in Google's admin console) lets an admin here read Google's list of people, so
// everyone's account can be made in one go (Admin → Moving here). The key stays on the server.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { q, tx, FILES_DIR } from '../db.js';
import { orgSettings, orgStorageUsed, userStorageUsed } from '../tenancy.js';
import { csvText } from '../csvcell.js';
import { csvCell } from '../csvcell.js';
import { audit } from '../audit.js';
import { notify } from '../notifications.js';
import { setPhotoOf } from '../routes/users.js';
import { cleanFeatures } from '../routes/rooms.js';
import { sendTo } from '../hub.js';
import { rememberFolders, noteSharedOutside, companyDomains, bringGoogleData, commentsAsAtGoogle, groupFromGoogle, detailsAsAtGoogle, updateChanged, eventsAtGoogle, eventsHere } from '../mail/googleimport.js';
import '../othercontacts.js';
import { googleCalendars, googleContacts, personToVcard, googleDriveUsage, googleOtherContacts, googleSharedDrives, googleDriveMembers, googleDriveItems, googleTaskLists, googleProbe, googleSignatures, googleVacation, googleAutoForwarding, googleMailDelegates, googleMailFilters, googleMailLabels } from './googleapi.js';
import { gmailFilterRules } from './gmailfilters.js';
import { forwardingAllowed, cleanAddress, rowOf as forwardingOf } from '../mail/forwarding.js';
import { setVacation } from '../mail/vacation.js';
import { htmlText } from '../mail/emlview.js';
import { importSignatures, importMailRules } from '../routes/webmail.js';
import { signatureHtml } from '../mail/forwardhtml.js';
import { importGoogleTasks, addGoogleTasksTo } from '../routes/tasks.js';
import { KEEP_SCOPE, bringKeep, keepCount } from './googlekeep.js';
import { intoDrive } from '../routes/takeout.js';
import { insertFile } from '../routes/files.js';
import { sync as syncShares, syncGroups, syncGroupAlias, MAX_GROUPS } from '../groups.js';
import { startImport } from '../mail/importer.js';
import { mailEnabled, scheduleMailConfig } from '../mail/config.js';
import { isSharedAddress, delegatesOf, MAX_DELEGATES } from '../mail/shared.js';
import { broughtIn, noRoom, noRoomNewer } from '../migrationstatus.js';
import { bringChat, chatCount, CHAT_SCOPES } from './googlechat.js';
import { moveSummary } from './movesummary.js';
import { waitingForPassword, nudgedSince } from './signinlinks.js';
import { bringForms, FORMS_SCOPES } from './googleforms.js';
import { relinkGoogle, attachGoogleFiles, makeGoogleShortcuts, baseOf } from './googlelinks.js';

for (const col of ['g_sa_email', 'g_sa_key', 'g_sa_client_id', 'g_sa_admin']) {
  if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === col)) q(`ALTER TABLE orgs ADD COLUMN ${col} TEXT`).run();
}
// Every night: g_nightly (1 when on), g_nightly_by (the admin who turned it on), g_nightly_at (when it last started).
for (const [col, type] of [['g_nightly', 'INTEGER'], ['g_nightly_by', 'TEXT'], ['g_nightly_at', 'INTEGER']]) {
  if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === col)) q(`ALTER TABLE orgs ADD COLUMN ${col} ${type}`).run();
}
// The switch-over day the admin picked: g_switch_day ('YYYY-MM-DD', by the server's calendar), g_switch_told (JSON:
// the reminders already sent for it: 'before', 'day', 'after').
for (const col of ['g_switch_day', 'g_switch_told']) if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === col)) q(`ALTER TABLE orgs ADD COLUMN ${col} TEXT`).run();
// The last "Verify the move": g_verified (JSON: { at, ok, files, contacts, drive_files, short: ['who (what)'] }).
if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === 'g_verified')) q('ALTER TABLE orgs ADD COLUMN g_verified TEXT').run();
/** The last verification of the move, as remembered: { at, ok, files, contacts, drive_files, short } or null. */
// What Google allowed when last asked ("Check what Google allows"): g_checked (JSON: { at, checks }), kept across restarts.
if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === 'g_checked')) q('ALTER TABLE orgs ADD COLUMN g_checked TEXT').run();
/** The last check of what Google allows, as remembered: { at, checks } or null. */
export const lastChecked = (orgId) => { try { return JSON.parse(q('SELECT g_checked FROM orgs WHERE id = ?').get(orgId)?.g_checked || 'null'); } catch { return null; } };
export const rememberCheck = (orgId, checks, at = Date.now()) => { q('UPDATE orgs SET g_checked = ? WHERE id = ?').run(JSON.stringify({ at, checks: checks.map((c) => ({ key: c.key, label: c.label, ok: !!c.ok, ...(c.skipped && { skipped: true }), ...(c.problem && { problem: String(c.problem).slice(0, 600) }), ...(c.note && { note: String(c.note).slice(0, 300) }) })) }), orgId); return { at, checks }; };
export const lastVerified = (orgId) => { try { return JSON.parse(q('SELECT g_verified FROM orgs WHERE id = ?').get(orgId)?.g_verified || 'null'); } catch { return null; } };
const TOKEN = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const ADMIN = () => (process.env.GOOGLE_ADMIN_URL || 'https://admin.googleapis.com').replace(/\/$/, '');
export const DIRECTORY_SCOPE = 'https://www.googleapis.com/auth/admin.directory.user.readonly';
// To read each person's own calendars, contacts and Drive as them (bringing everyone's things over).
export const DATA_SCOPES = ['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/contacts.readonly', 'https://www.googleapis.com/auth/drive.readonly'];
// To copy each person's Gmail into their mailbox here (when this server has mail set up).
export const MAIL_SCOPE = 'https://mail.google.com/';
const IMAP_HOST = () => process.env.GOOGLE_IMAP_HOST || 'imap.gmail.com';
const MAIL_AT_ONCE = 3;
// The most people read from Google's directory (a guard against a list without end; GOOGLE_MAX_PEOPLE sets another).
// A directory with more is cut there, and said to be: the list carries `cut` (the limit), and so does the plan.
const maxPeople = () => Math.max(1, Number(process.env.GOOGLE_MAX_PEOPLE) || 100000);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The key file Google gives for a service account (.json), checked: { email, key, clientId }. */
export function cleanServiceAccount(text) {
  let j;
  try { j = JSON.parse(String(text || '')); } catch { throw fail('That isn’t the key file Google gave (a .json file)'); }
  if (!j || j.type !== 'service_account' || !EMAIL.test(String(j.client_email || '')) || !/BEGIN (RSA )?PRIVATE KEY/.test(String(j.private_key || ''))) {
    throw fail('That isn’t a service account key: it should be the .json file from Google Cloud → Service accounts → Keys');
  }
  try { crypto.createPrivateKey(j.private_key); } catch { throw fail('The private key in that file can’t be read'); }
  return { email: String(j.client_email).toLowerCase(), key: String(j.private_key), clientId: String(j.client_id || '').slice(0, 64) || null };
}

/**
 * The README's seven steps for a whole company, each done or not from the real state: connected, checked, moved
 * (a run finished), kept fresh (nightly on, or a run in the last day), the switch-over day picked, told on the day
 * (the announcement up, the day come) and, two days after, verified. → [{ key, label, done }]
 */
function moveSteps(orgId, o, checked, now = Date.now()) {
  const run = JSON.parse(JSON.stringify(latestRun(orgId) || null)), v = lastVerified(orgId), day = o.g_switch_day; // (a run going on is read as it would be kept)
  const told = !!q("SELECT 1 FROM announcements WHERE org_id = ? AND text LIKE 'We’ve moved from Google%' AND COALESCE(starts_at, created_at) <= ?").get(orgId, now);
  return [
    { key: 'connect', label: 'Connect', done: !!(o.g_sa_email && o.g_sa_key && o.g_sa_admin) },
    { key: 'check', label: 'Check', done: !!checked },
    { key: 'move', label: 'Move', done: !!run?.finished_at && run.status === 'done' },
    { key: 'fresh', label: 'Keep it fresh', done: !!o.g_nightly || run?.finished_at > now - 864e5 },
    { key: 'day', label: 'Pick the day', done: !!day },
    { key: 'told', label: 'On the day', done: !!day && dayOf(now) >= day && told },
    { key: 'after', label: 'Two days after', done: !!day && !!v && v.at >= Date.parse(`${dayOf(Date.parse(`${day}T12:00:00`), 2)}T00:00:00`) },
  ];
}
/** What the company has saved, without the key: { configured, client_email, client_id, admin, scope }. */
export function googleDomainOf(orgId) {
  const o = q('SELECT g_sa_email, g_sa_key, g_sa_client_id, g_sa_admin, g_nightly, g_nightly_at, g_switch_day FROM orgs WHERE id = ?').get(orgId) || {};
  const c = lastChecked(orgId), failing = c ? c.checks.filter((x) => !x.ok && !x.skipped) : [];
  const look = runs.get(orgId)?.status === 'running' ? null : stillToLook(orgId);
  if (look) for (const k of Object.keys(look)) delete look[k].emails; // (the names are enough here: a big company's list isn't sent each time)
  return { steps: moveSteps(orgId, o, c), ...(look && { to_look: look }), ...(countingNow(orgId) && { counting: countingNow(orgId) }), ...(c && { checked: { at: c.at, failing: failing.length, labels: failing.slice(0, 4).map((x) => x.label) } }), nightly: !!o.g_nightly, nightly_at: o.g_nightly_at || null, switch_day: o.g_switch_day || null, configured: !!(o.g_sa_email && o.g_sa_key && o.g_sa_admin), client_email: o.g_sa_email || null, client_id: o.g_sa_client_id || null, admin: o.g_sa_admin || null, scope: DIRECTORY_SCOPE, data_scopes: DATA_SCOPES, mail: mailEnabled(), mail_scope: MAIL_SCOPE, chat_scopes: CHAT_SCOPES, forms_scopes: FORMS_SCOPES.slice(1), groups_scope: GROUPS_SCOPE, tasks_scope: TASKS_SCOPE, keep_scope: KEEP_SCOPE, rooms_scope: ROOMS_SCOPE, mail_settings_scope: MAIL_SETTINGS_SCOPE, other_contacts_scope: OTHER_CONTACTS_SCOPE, cal_sharing_scope: CAL_SHARING_SCOPE, run: latestRun(orgId) };
}
/**
 * The people whose calendars, contacts and Drive came from Google, but whose Google Forms, Tasks or Keep notes were
 * never looked for (a run couldn't: those scopes weren't delegated, or the API was off) → { forms|tasks|keep:
 * { count, names (the first 20), emails, scope } } for those with anyone, or null. "Look again" runs just them.
 */
export function stillToLook(orgId) {
  const rows = q(`SELECT lower(COALESCE(a.target, u.username)) AS who,
      MAX(COALESCE(json_extract(a.details, '$.forms_checked'), 0)) AS f, MAX(COALESCE(json_extract(a.details, '$.tasks_checked'), 0)) AS t,
      MAX(COALESCE(json_extract(a.details, '$.keep_checked'), 0)) AS k
    FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
    WHERE a.org_id = ? AND a.action = 'takeout.restore' AND json_valid(a.details) AND json_extract(a.details, '$.from') = 'Google'
    GROUP BY who`).all(orgId);
  const here = new Map(q('SELECT lower(username) AS e, name FROM users WHERE org_id = ? AND disabled = 0').all(orgId).map((u) => [u.e, u.name]));
  const out = {};
  for (const [key, col, scope] of [['forms', 'f', FORMS_SCOPES.slice(1).join(', ')], ['tasks', 't', TASKS_SCOPE], ['keep', 'k', KEEP_SCOPE]]) {
    const who = rows.filter((r) => !r[col] && here.has(r.who)).map((r) => r.who).sort();
    if (who.length) out[key] = { count: who.length, names: who.slice(0, 20).map((e) => here.get(e)), emails: who, scope };
  }
  return Object.keys(out).length ? out : null;
}
export function saveGoogleDomain(orgId, { key, admin }) {
  const a = String(admin || '').trim().toLowerCase();
  if (!EMAIL.test(a)) throw fail('Give the address of an administrator of your Google Workspace');
  const sa = cleanServiceAccount(key);
  q('UPDATE orgs SET g_sa_email = ?, g_sa_key = ?, g_sa_client_id = ?, g_sa_admin = ?, g_checked = NULL WHERE id = ?').run(sa.email, sa.key, sa.clientId, a, orgId);
  keptDirectory.delete(orgId); // (another connection: its own list)
  return googleDomainOf(orgId);
}
export function clearGoogleDomain(orgId) {
  keptDirectory.delete(orgId);
  q('UPDATE orgs SET g_sa_email = NULL, g_sa_key = NULL, g_sa_client_id = NULL, g_sa_admin = NULL, g_nightly = NULL, g_nightly_by = NULL, g_nightly_at = NULL, g_verified = NULL, g_checked = NULL WHERE id = ?').run(orgId);
  q('DELETE FROM google_runs WHERE org_id = ?').run(orgId);
}
// Google's shared drives already brought here (so a later run doesn't bring one twice).
// A brought shared drive's files, by their id at Google (so a later run brings only the new ones).
q(`CREATE TABLE IF NOT EXISTS google_drive_files_brought (
  org_id TEXT NOT NULL, drive_id TEXT NOT NULL, gid TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (org_id, drive_id, gid))`).run();
for (const c of ['file_id TEXT', 'modified INTEGER']) if (!q('PRAGMA table_info(google_drive_files_brought)').all().some((x) => x.name === c.split(' ')[0])) q(`ALTER TABLE google_drive_files_brought ADD COLUMN ${c}`).run();
q(`CREATE TABLE IF NOT EXISTS google_drives_brought (
  org_id TEXT NOT NULL, drive_id TEXT NOT NULL, file_id TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (org_id, drive_id))`).run();

/**
 * The company's Google shared drives, each as a shared drive here with its folders and files (Google Docs, Sheets
 * and Slides as Office files) and its members who have an account here (managers and contributors can edit;
 * commenters and viewers as they were). The drives and their members are listed as the Google administrator; each
 * drive's files are read as one of its members. Here it belongs to its first manager with an account, or else
 * to the admin who runs this. One already brought (and still here) is skipped. Each: { name, status, summary|error }.
 */
export async function bringSharedDrives(req, sa, onDrive = () => {}, stopped = () => false, seen = null, onlyIds = null) {
  // (onlyIds: a Set of drive ids — just those drives are gone through: a second try for the ones with refused files)
  // (seen: a Map filled with each drive's files as listed at Google, drive id → [{ gid, name }], for the run's own count)
  const orgId = req.user.org_id;
  const adminToken = await tokenFor(sa, sa.admin, DATA_SCOPES[2]);
  const drives = (await googleSharedDrives(adminToken)).filter((d) => !onlyIds || onlyIds.has(d.id)).map((d) => ({ id: d.id, name: d.name, status: 'waiting' }));
  onDrive(drives);
  const here = new Map(q('SELECT id, username FROM users WHERE org_id = ? AND disabled = 0').all(orgId).map((u) => [u.username.toLowerCase(), u.id]));
  for (const d of drives) {
    if (stopped()) break;
    const had = q('SELECT b.file_id FROM google_drives_brought b JOIN files f ON f.id = b.file_id WHERE b.org_id = ? AND b.drive_id = ? AND f.trashed = 0').get(orgId, d.id);
    // One brought before: only its files not brought then come now (when its files were remembered; else it is left).
    const known = had ? new Map(q('SELECT gid, file_id, modified, at FROM google_drive_files_brought WHERE org_id = ? AND drive_id = ?').all(orgId, d.id).map((r) => [r.gid, r])) : null;
    if (had && !known.size) { d.status = 'skipped'; onDrive(drives); continue; }
    if (!had) { d.status = 'running'; onDrive(drives); }
    const domains = companyDomains(orgId);
    let theirs = new Set(); // (its members' addresses: not said again on each file)
    const remember = (items, ids) => { rememberFolders(`drive:${orgId}`, items, ids); rememberFiles(items, ids); noteSharedOutside(domains, items, ids, theirs); };
    const rememberFiles = (items, ids) => tx(() => { for (const x of items) if (!x.dir && x.gid && ids.get(x.path)) q('INSERT OR REPLACE INTO google_drive_files_brought (org_id, drive_id, gid, at, file_id, modified) VALUES (?, ?, ?, ?, ?, ?)').run(orgId, d.id, x.gid, Date.now(), ids.get(x.path), x.modified || null); });
    // Its members at Google who have an account here get the drive (a role changed at Google is changed here); Google
    // groups that are members, the same groups here. Nobody is taken off. → how many people it wasn't shared with before
    const shareWith = (root, ownerId, members) => {
      let added = 0;
      for (const m of members) {
        const to = here.get(m.email);
        // (a member from outside the company isn't given the drive here: noted, for the run's report)
        if (!to && domains.size && !domains.has(m.email.split('@')[1])) q('INSERT OR IGNORE INTO google_shared_outside (file_id, who, role) VALUES (?, ?, ?)').run(root, m.email, m.role);
        if (!to || to === ownerId) continue;
        if (!q('SELECT 1 FROM shares WHERE file_id = ? AND user_id = ? AND direct_role IS NOT NULL').get(root, to)) added++;
        q(`INSERT INTO shares (file_id, user_id, role, direct_role, shared_at, shared_by) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(file_id, user_id) DO UPDATE SET direct_role = excluded.direct_role`).run(root, to, m.role, m.role, Date.now(), ownerId);
      }
      for (const g of members.groups || []) {
        const gid = groupFromGoogle(orgId, g.group);
        if (gid) q('INSERT OR REPLACE INTO group_shares (file_id, group_id, role) VALUES (?, ?, ?)').run(root, gid, g.role);
      }
      syncShares(root);
      return added;
    };
    try {
      const members = await googleDriveMembers(adminToken, d.id);
      theirs = new Set(members.map((m) => m.email));
      if (!members.length) throw fail('It has no members to read it as');
      // Read as a member: a manager first.
      let items = null, last = null, memberToken = null, reader = null;
      for (const m of [...members].sort((a, b) => Number(b.manager) - Number(a.manager)).slice(0, 5)) {
        try { memberToken = await tokenFor(sa, m.email, DATA_SCOPES[2]); reader = here.get(m.email) || null; items = await googleDriveItems(memberToken, { drive: d.id }); break; } catch (e) { last = e; }
      }
      if (!items) throw last;
      if (had) {
        seen?.set(d.id, items.filter((x) => !x.dir && x.gid).map((x) => ({ gid: x.gid, name: x.path.split('/').pop() })));
        const fresh = items.filter((x) => !x.dir && !known.has(x.gid));
        const root = q('SELECT * FROM files WHERE id = ?').get(had.file_id);
        const owner = q('SELECT * FROM users WHERE id = ?').get(root.owner_id);
        d.status = 'running'; onDrive(drives);
        // Who is a member at Google now; and its files changed there since (what was here kept as a version).
        const joined = shareWith(root.id, owner.id, members);
        const changed = await updateChanged(owner, items, { rows: known,
          mark: (gid, modified, t) => q('UPDATE google_drive_files_brought SET modified = ?, at = ? WHERE org_id = ? AND drive_id = ? AND gid = ?').run(modified, t, orgId, d.id, gid) });
        // A file brought before that isn't in the drive at Google any more goes to the bin here (it can be put back),
        // unless it was changed here since. Only when Google still lists files in the drive, and all of them.
        let binned = 0;
        const gidsNow = new Set(items.filter((x) => !x.dir && x.gid).map((x) => x.gid));
        if (gidsNow.size && items.length < 20000) {
          for (const [gid, r] of known) {
            if (gidsNow.has(gid)) continue;
            const f = q("SELECT id, updated_at FROM files WHERE id = ? AND kind = 'file' AND trashed = 0").get(r.file_id);
            if (f && f.updated_at <= r.at) { q('UPDATE files SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?').run(Date.now(), Date.now(), f.id); binned += 1; }
            q('DELETE FROM google_drive_files_brought WHERE org_id = ? AND drive_id = ? AND gid = ?').run(orgId, d.id, gid);
          }
        }
        let noted = 0;
        const failed = []; // (new files Google wouldn't give: left for the next run)
        if (fresh.length) {
          // The new files, with the folders they are in, in a folder of their own inside the drive here.
          const part = items.filter((x) => (x.dir ? fresh.some((f) => f.path.startsWith(`${x.path}/`)) : fresh.includes(x)));
          const ids = new Map();
          const out = await intoDrive(owner, { drive: part.map((x) => ({ e: { stream: x.stream }, path: x.path, dir: x.dir, size: x.size })), mail: [], rootName: `New from Google ${new Date().toISOString().slice(0, 10)}`, ids, failed });
          if (out.drive?.folder_id) q('UPDATE files SET parent_id = ? WHERE id = ?').run(root.id, out.drive.folder_id);
          syncShares(root.id);
          remember(part, ids);
          detailsAsAtGoogle(part, ids);
          noted = (await commentsAsAtGoogle(owner, memberToken, part, ids, { me: reader })).comments || 0;
        }
        const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
        const tight = failed.filter((f) => f.room), refused = failed.filter((f) => !f.room); // (no room for it here / Google wouldn't give it)
        const names = (l) => `${l.slice(0, 3).map((f) => (f.path || f).split('/').pop()).join(', ')}${l.length > 3 ? '…' : ''}`;
        const what = [fresh.length - failed.length > 0 && n(fresh.length - failed.length, 'new file', 'new files'), changed.updated && n(changed.updated, 'file updated', 'files updated'),
          refused.length + changed.failed.length > 0 && `${n(refused.length + changed.failed.length, 'file', 'files')} couldn’t be downloaded from Google (${names([...refused, ...changed.failed])}): tried again on the next run`,
          changed.tight.length > 0 && noRoomNewer(changed.tight.length, changed.tight.slice(0, 3)),
          tight.length > 0 && noRoom(tight.length, tight.slice(0, 3).map((f) => f.path.split('/').pop())),
          changed.left && `${n(changed.left, 'file', 'files')} changed here too (left as here)`, binned && `${n(binned, 'file', 'files')} moved to the bin (gone at Google)`, joined && n(joined, 'new member', 'new members'), noted && n(noted, 'comment', 'comments')].filter(Boolean);
        const lost = [...failed, ...changed.failed, ...changed.tight].map((f) => (f.path || f).split('/').pop());
        if (lost.length) Object.assign(d, { missing: lost.length, missing_names: lost.slice(0, 3) });
        if (refused.length + changed.failed.length) d.refused = refused.length + changed.failed.length;
        if (fresh.length - failed.length > 0) d.came = fresh.length - failed.length;
        if (what.length) sendTo([owner.id, ...members.map((m) => here.get(m.email)).filter(Boolean)], { type: 'files-changed' });
        Object.assign(d, what.length ? { status: 'done', summary: what.join(', ') } : { status: 'skipped' });
        onDrive(drives);
        continue;
      }
      const ownerId = members.filter((m) => m.manager).map((m) => here.get(m.email)).find(Boolean) || req.user.id;
      const owner = q('SELECT * FROM users WHERE id = ?').get(ownerId);
      const name = d.name.replace(/[\\/]/g, '_').slice(0, 200) || 'Shared drive';
      const ids = new Map();
      const failed = []; // (files Google wouldn't give: left out and said; they come on a later run, as new ones)
      seen?.set(d.id, items.filter((x) => !x.dir && x.gid).map((x) => ({ gid: x.gid, name: x.path.split('/').pop() })));
      const out = await intoDrive(owner, { drive: items.map((x) => ({ e: { stream: x.stream }, path: x.path, dir: x.dir, size: x.size })), mail: [], rootName: name, ids, failed });
      remember(items, ids);
      detailsAsAtGoogle(items, ids);
      const noted = out.drive ? (await commentsAsAtGoogle(owner, memberToken, items, ids, { me: reader })).comments || 0 : 0;
      const root = out.drive?.folder_id || insertFile({ owner: owner.id, parentId: null, name, kind: 'folder' }); // (an empty one comes as an empty drive)
      q('UPDATE files SET is_drive = 1 WHERE id = ?').run(root);
      const people = shareWith(root, owner.id, members);
      q('INSERT OR REPLACE INTO google_drives_brought (org_id, drive_id, file_id, at) VALUES (?, ?, ?, ?)').run(orgId, d.id, root, Date.now());
      audit(req, 'drive.create', { target: name, details: { from: 'Google', files: out.drive?.files || 0, members: people } });
      sendTo([owner.id, ...members.map((m) => here.get(m.email)).filter(Boolean)], { type: 'files-changed' });
      const files = out.drive?.files || 0;
      const tight = failed.filter((f) => f.room), refused = failed.filter((f) => !f.room);
      if (failed.length) Object.assign(d, { missing: failed.length, missing_names: failed.slice(0, 3).map((f) => f.path.split('/').pop()) });
      if (refused.length) d.refused = refused.length;
      Object.assign(d, { status: 'done', summary: `${files} ${files === 1 ? 'file' : 'files'}, ${people + 1} ${people === 0 ? 'member' : 'members'}${noted ? `, ${noted} ${noted === 1 ? 'comment' : 'comments'}` : ''}${refused.length ? `, ${refused.length} ${refused.length === 1 ? 'file' : 'files'} couldn’t be downloaded from Google (${refused.slice(0, 3).map((f) => f.path.split('/').pop()).join(', ')}${refused.length > 3 ? '…' : ''}): tried again on the next run` : ''}${tight.length ? `, ${noRoom(tight.length, tight.slice(0, 3).map((f) => f.path.split('/').pop()))}` : ''}` });
    } catch (e) { Object.assign(d, { status: 'error', error: String(e.message || e).slice(0, 300) }); }
    onDrive(drives);
  }
  return drives;
}

/** The read-only scope for people's Google Tasks. */
/** The read-only scope for who a calendar is shared with (without it, the calendars' own scope is tried). */
export const CAL_SHARING_SCOPE = 'https://www.googleapis.com/auth/calendar.acls.readonly';
export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks.readonly';
/** The person's Google Tasks lists that have tasks, each as a new list of theirs here. → { lists, tasks } */
q(`CREATE TABLE IF NOT EXISTS google_tasklists_brought (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, gid))`).run();
if (!q('PRAGMA table_info(google_tasklists_brought)').all().some((c) => c.name === 'list_id')) q('ALTER TABLE google_tasklists_brought ADD COLUMN list_id TEXT').run(); // the list here
q('CREATE TABLE IF NOT EXISTS google_tasks_brought (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, PRIMARY KEY (user_id, gid))').run();
try { q('ALTER TABLE google_tasks_brought ADD COLUMN done INTEGER').run(); } catch { /* already there */ }
/** The tasks in someone's Google Tasks that a move brings, by their ids at Google (not the deleted or untitled ones). */
const tasksAtGoogle = (data) => [...new Set(data.items.flatMap((l) => l.items || []).filter((t) => t && !t.deleted && String(t.title ?? '').trim() && t.id).map((t) => String(t.id)))];
export async function bringTasks(user, token, listedFor = null) {
  const data = await googleTaskLists(token);
  if (listedFor) listedFor.tasks = tasksAtGoogle(data); // (kept for the run's own count afterwards)
  // A list brought before (by its id at Google) doesn't come a second time: the tasks added to it at Google since
  // are added to the list here (when its tasks were remembered, and the list is still here).
  const had = new Map(q('SELECT gid, list_id FROM google_tasklists_brought WHERE user_id = ?').all(user.id).map((r) => [r.gid, r.list_id]));
  // (done: whether it was ticked at Google when last looked at; null for tasks remembered before that was kept)
  const seen = new Map(q('SELECT gid, done FROM google_tasks_brought WHERE user_id = ?').all(user.id).map((r) => [r.gid, r.done]));
  const real = (t) => t && !t.deleted && String(t.title ?? '').trim();
  const isDone = (t) => (t.status === 'completed' ? 1 : 0);
  const note = (l) => tx(() => { for (const t of (l.items || []).filter(real)) if (t.id) q('INSERT INTO google_tasks_brought (user_id, gid, done) VALUES (?, ?, ?) ON CONFLICT(user_id, gid) DO UPDATE SET done = excluded.done').run(user.id, String(t.id), isDone(t)); });
  let added = 0, ticked = 0;
  for (const l of data.items) {
    const listId = had.get(l.id);
    if (!listId || !(l.items || []).some((t) => t?.id && seen.has(String(t.id)))) continue;
    // A task ticked off at Google since is ticked here too (found by its title on the list here, when still open
    // here; steps under a task, and tasks set to repeat here, are left alone).
    const known = (l.items || []).filter((t) => real(t) && t.id && seen.has(String(t.id)));
    for (const t of known) {
      if (seen.get(String(t.id)) !== 0 || !isDone(t) || t.parent) continue;
      const row = q('SELECT id FROM tasks WHERE list_id = ? AND title = ? AND done_at IS NULL AND repeat IS NULL ORDER BY position LIMIT 1').get(listId, String(t.title).trim());
      if (!row) continue;
      const at = Date.parse(t.completed) || Date.now();
      q('UPDATE tasks SET done_at = ?, done_by = ?, updated_at = ? WHERE id = ?').run(at, user.id, Date.now(), row.id);
      ticked += 1;
    }
    note({ items: known });
    const fresh = (l.items || []).filter((t) => real(t) && t.id && !seen.has(String(t.id)));
    if (!fresh.length) continue;
    added += addGoogleTasksTo(user, listId, { ...l, items: fresh });
    note({ items: fresh });
  }
  const lists = data.items.filter((l) => !had.has(l.id) && (l.items || []).some(real));
  if (ticked) sendTo([user.id], { type: 'tasks-changed' });
  if (!lists.length) return { lists: 0, tasks: added, ticked };
  const made = importGoogleTasks(user, { ...data, items: lists });
  lists.forEach((l, i) => {
    q('INSERT OR REPLACE INTO google_tasklists_brought (user_id, gid, at, list_id) VALUES (?, ?, ?, ?)').run(user.id, l.id, Date.now(), made.length === lists.length ? made[i].id : null);
    note(l);
  });
  return { lists: made.length, tasks: made.reduce((n, l) => n + l.tasks, 0) + added, ticked };
}

/** The scope that reads a person's Gmail settings (their signatures). */
export const MAIL_SETTINGS_SCOPE = 'https://www.googleapis.com/auth/gmail.settings.basic';
// To read each person's "Other contacts" (people they have written to), for address suggestions here.
export const OTHER_CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts.other.readonly';
/**
 * The person's "Other contacts" at Google (people they have written to who aren't in their contacts) are suggested
 * here as an address is typed, as there. Not colleagues, their own contacts or themselves; ones already here are
 * left as they are. → how many came
 */
export async function bringOtherContacts(user, token) {
  const people = await googleOtherContacts(token);
  const OK = /^[^\s@"\\<>,;]+@[^\s@"\\<>,;]+\.[^\s@"\\<>,;]+$/;
  let n = 0;
  tx(() => {
    for (const p of people) {
      if (!OK.test(p.email) || p.email.length > 254 || p.email === String(user.username).toLowerCase()) continue;
      if (q('SELECT 1 FROM users WHERE LOWER(username) = ? AND org_id = ?').get(p.email, user.org_id)) continue; // a colleague
      if (q('SELECT 1 FROM contacts WHERE owner_id = ? AND LOWER(email) = ?').get(user.id, p.email)) continue; // a contact of theirs
      n += q('INSERT OR IGNORE INTO other_contacts (owner_id, email, name, times, last_at) VALUES (?, ?, ?, 1, ?)').run(user.id, p.email, p.name.slice(0, 200) || null, Date.now()).changes;
    }
  });
  return n;
}
/**
 * The person's Gmail signatures, as their signatures in Mail here: the one for their own address, and one for each
 * other address they send as there that is theirs here too (an alias); what isn't theirs here goes to their own
 * address if that has none. Cleaned as one typed here is (formatting and links only). One already set here is kept.
 * → how many came
 */
export async function bringSignatures(user, token) {
  const sigs = (await googleSignatures(token)).map((s) => ({ address: s.address, html: signatureHtml(s.html.slice(0, 20000)) }));
  return sigs.length ? importSignatures(user, sigs).added : 0;
}

/**
 * The person's Gmail vacation responder, when it is on there and hasn't ended: their auto-reply in Mail here, with
 * its subject, message (as plain text) and first and last day. Not when they have one here already (on, or written).
 * → whether it came
 */
export async function bringVacation(user, token, now = Date.now()) {
  const v = await googleVacation(token);
  const end = Number(v?.endTime) || null, start = Number(v?.startTime) || null;
  if (!v?.enableAutoReply || (end && end <= now)) return false;
  const body = (String(v.responseBodyPlainText || '').trim() || htmlText(v.responseBodyHtml)).slice(0, 5000);
  if (!body.trim()) return false;
  const here = q('SELECT enabled, body FROM vacations WHERE user_id = ?').get(user.id);
  if (here && (here.enabled || String(here.body || '').trim())) return false;
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  setVacation(user.id, { enabled: true, subject: String(v.responseSubject || '').trim().slice(0, 200) || 'Out of office', body, start_date: start ? day(start) : null, end_date: end ? day(end - 1) : null });
  return true;
}

// The Gmail delegates already looked at for each person (by address): one taken off here since doesn't come back.
q('CREATE TABLE IF NOT EXISTS google_delegates_seen (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, email TEXT NOT NULL, PRIMARY KEY (user_id, email))').run();
/**
 * The colleagues the person lets read and answer their Gmail (an assistant, a stand-in) can do so here: each who
 * has an account here gets their mailbox under Mailbox in Mail, and is told. Each is looked at once.
 * → how many got it
 */
export async function bringDelegates(user, token) {
  let emails;
  try { emails = await googleMailDelegates(token); } catch { return 0; } // (not readable: the rest still comes)
  const seen = new Set(q('SELECT email FROM google_delegates_seen WHERE user_id = ?').all(user.id).map((r) => r.email));
  let got = 0;
  for (const email of emails) {
    if (seen.has(email)) continue;
    const d = q('SELECT id, username FROM users WHERE org_id = ? AND username = ? COLLATE NOCASE AND disabled = 0').get(user.org_id, email);
    if (!d || d.id === user.id) continue; // (no account here yet: looked at again next time)
    q('INSERT OR IGNORE INTO google_delegates_seen (user_id, email) VALUES (?, ?)').run(user.id, email);
    if (delegatesOf(user.id).length >= MAX_DELEGATES) continue;
    if (!q('INSERT OR IGNORE INTO mail_delegates (owner_id, delegate_id, created_at) VALUES (?, ?, ?)').run(user.id, d.id, Date.now()).changes) continue;
    audit({ user, ip: null }, 'mail.delegate', { target: d.username, details: { from: 'Google' } });
    notify([d.id], { kind: 'share', title: `${user.name || user.username} gave you access to their mail`, body: 'As at Google. Pick it under Mailbox in Mail.', link: '/mail', actor: user.name });
    got++;
  }
  return got;
}

// Whose Gmail forwarding was looked at and dealt with (brought, or left out and said so): once each.
q('CREATE TABLE IF NOT EXISTS google_forwarding_seen (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE)').run();
/**
 * The person's automatic forwarding in Gmail, when it is on there: all their mail goes on to the same address here,
 * with their own copy kept, marked read, archived or binned as it was there. The address was confirmed at Google, so
 * no code is asked for again. Not when they have forwarding here already, and not to an address the company doesn't
 * allow forwarding to (said once). → 'on', 'not_allowed', or null
 */
export async function bringForwarding(user, token) {
  if (forwardingOf(user.id) || q('SELECT 1 FROM google_forwarding_seen WHERE user_id = ?').get(user.id)) return null;
  let f;
  try { f = await googleAutoForwarding(token); } catch { return null; } // (not readable: the rest still comes)
  const address = f?.enabled ? cleanAddress(f.emailAddress) : null;
  if (!address || address === String(user.username).toLowerCase()) return null;
  q('INSERT OR IGNORE INTO google_forwarding_seen (user_id) VALUES (?)').run(user.id);
  if (!forwardingAllowed(user.org_id, address)) return 'not_allowed';
  const keep = { leaveInInbox: 'inbox', markRead: 'read', archive: 'archive', trash: 'trash' }[f.disposition] || 'inbox';
  q("INSERT INTO mail_forwarding (user_id, address, code_hash, code_sent_at, tries, confirmed, enabled, keep, sends) VALUES (?, ?, NULL, NULL, 0, 1, 1, ?, '[]')").run(user.id, address, keep);
  scheduleMailConfig();
  audit({ user, ip: null }, 'mail.forwarding_on', { target: address, details: { from: 'Google' } });
  return 'on';
}

/**
 * The person's Gmail filters, as filters in Mail here (after the ones they have; one that is here already isn't
 * added twice). A filter that files under a label needs the label's name: read with `labelsToken()` (Gmail's own
 * scope, when mail is brought), else those are left out, as is whatever can't be said here (gmailfilters.js).
 * Each filter is looked at once (remembered by its id at Google): one removed here since doesn't come back, and
 * what was left out is said once.
 * → { added, left_out }
 */
q('CREATE TABLE IF NOT EXISTS google_filters_waiting (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, waiting INTEGER NOT NULL)').run(); // (how many waited last time: said once)
q('CREATE TABLE IF NOT EXISTS google_filters_brought (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, PRIMARY KEY (user_id, gid))').run();
export async function bringFilters(user, token, labelsToken = null) {
  const seen = new Set(q('SELECT gid FROM google_filters_brought WHERE user_id = ?').all(user.id).map((r) => r.gid));
  const list = (await googleMailFilters(token)).filter((f) => f && f.id && !seen.has(String(f.id)));
  if (!list.length) return { added: 0, left_out: 0 };
  let labels = new Map(), named = true;
  try { labels = await googleMailLabels(token); } catch { try { if (!labelsToken) throw new Error('no way to read them'); labels = await googleMailLabels(await labelsToken()); } catch { named = false; /* without the names */ } }
  const { rules, left_out: left, need_label } = gmailFilterRules(list, { labels, canForward: (a) => forwardingAllowed(user.org_id, a) });
  // Filters that only lack their label's name, when the names couldn't be read: looked at again next time.
  const waiting = named ? [] : need_label, left_out = left - waiting.length;
  const room = Math.max(0, 100 - JSON.parse(q('SELECT rules FROM mail_rules WHERE user_id = ?').get(user.id)?.rules || '[]').length);
  const fit = rules.slice(0, room);
  tx(() => { for (const f of list) if (!waiting.includes(String(f.id))) q('INSERT OR IGNORE INTO google_filters_brought (user_id, gid) VALUES (?, ?)').run(user.id, String(f.id)); });
  const before = q('SELECT waiting FROM google_filters_waiting WHERE user_id = ?').get(user.id)?.waiting || 0;
  q('INSERT OR REPLACE INTO google_filters_waiting (user_id, waiting) VALUES (?, ?)').run(user.id, waiting.length);
  return { ...(waiting.length && waiting.length !== before && { waiting: waiting.length }), added: fit.length ? importMailRules(user, { rules: fit }).added : 0, left_out: left_out + rules.length - fit.length };
}

/**
 * Directory details for people who already have an account here: the job title, department, work phone and manager
 * Google's directory gives (`people`, from directoryPeople) fill in what is empty here. What is set here is never
 * changed. → how many people got something
 */
/**
 * Recovery addresses: someone with none here gets the one they had at Google, so "Forgot your password?" can email
 * them a reset link as there. One set here is never changed. → how many people got one
 */
export function fillRecovery(orgId, people) {
  let n = 0;
  for (const p of people) if (p.recovery) n += q("UPDATE users SET recovery_email = ? WHERE org_id = ? AND LOWER(username) = ? AND (recovery_email IS NULL OR recovery_email = '')").run(p.recovery, orgId, p.email).changes;
  return n;
}
export function fillProfiles(orgId, people) {
  const here = new Map(q('SELECT id, username, job_title, department, work_phone, manager_id FROM users WHERE org_id = ?').all(orgId).map((u) => [u.username.toLowerCase(), u]));
  let n = 0;
  for (const p of people) {
    const u = here.get(p.email);
    if (!u) continue;
    const set = {};
    if (!u.job_title && p.job_title) set.job_title = p.job_title;
    if (!u.department && p.department) set.department = p.department;
    if (!u.work_phone && p.phone) set.work_phone = p.phone;
    const m = !u.manager_id && p.manager ? here.get(p.manager) : null;
    // (not when that manager already reports to them here, directly: no loops)
    if (m && m.id !== u.id && m.manager_id !== u.id) set.manager_id = m.id;
    const cols = Object.keys(set);
    if (!cols.length) continue;
    q(`UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => set[c]), u.id);
    Object.assign(u, set);
    n += 1;
  }
  if (n) sendTo([...here.values()].map((u) => u.id), { type: 'directory-changed' });
  return n;
}

const extraAddresses = (u, email) => {
  const list = [...new Set([...(Array.isArray(u.aliases) ? u.aliases : []), ...(Array.isArray(u.nonEditableAliases) ? u.nonEditableAliases : [])].map((a) => String(a || '').toLowerCase()).filter((a) => EMAIL.test(a) && a !== email))].slice(0, 30);
  return list.length ? { aliases: list } : {};
};
/**
 * People's other addresses at Google (`people`, from directoryPeople), for those who have an account here: each
 * becomes a mail alias here that delivers to them (and that they can send as), when it is at one of the company's
 * domains here and nobody has it (no person, alias, group or shared mailbox). → how many were added
 */
export function bringAliases(req, people) {
  const orgId = req.user.org_id;
  const here = new Set(q('SELECT username FROM users WHERE org_id = ?').all(orgId).map((u) => u.username.toLowerCase()));
  const domains = new Set(q('SELECT name FROM domains WHERE org_id = ?').all(orgId).map((d) => d.name.toLowerCase()));
  let n = 0;
  for (const p of people) {
    if (!here.has(p.email)) continue;
    for (const a of p.aliases || []) {
      const [local, domain] = a.split('@');
      if (!domains.has(domain) || !/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/.test(local) || local.includes('..')) continue;
      if (q('SELECT 1 FROM users WHERE username = ?').get(a) || q('SELECT 1 FROM aliases WHERE address = ?').get(a) || isSharedAddress(a)) continue;
      q('INSERT INTO aliases (id, org_id, address, targets, created_at) VALUES (?, ?, ?, ?, ?)').run(crypto.randomUUID(), orgId, a, p.email, Date.now());
      audit(req, 'alias.create', { target: a, details: { targets: [p.email], from: 'Google' } });
      n += 1;
    }
  }
  if (n) scheduleMailConfig();
  return n;
}

/**
 * Profile photos: each of `people` ([{ id, email }]) who has no photo here gets the one they have at Google (read
 * with the directory's own scope, as the administrator). A photo set here is never replaced. → how many came
 */
export async function bringPhotos(req, sa, people) {
  const token = await tokenFor(sa, sa.admin, DIRECTORY_SCOPE);
  let n = 0;
  for (const p of people) {
    if (q('SELECT photo_v FROM users WHERE id = ?').get(p.id)?.photo_v) continue;
    let r;
    try { r = await fetch(`${ADMIN()}/admin/directory/v1/users/${encodeURIComponent(p.email)}/photos/thumbnail`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) }); } catch { break; }
    if (r.status === 401 || r.status === 403) break; // not allowed: nobody's
    if (!r.ok) continue; // (404: they have none)
    const j = await r.json().catch(() => ({}));
    // (Google's web-safe base64: - for +, _ for /, * or . for =)
    if (setPhotoOf(p.id, Buffer.from(String(j.photoData || '').replace(/-/g, '+').replace(/_/g, '/').replace(/[*.]/g, '='), 'base64'))) n += 1;
  }
  if (n) sendTo(q('SELECT id FROM users WHERE org_id = ? AND disabled = 0').all(req.user.org_id).map((u) => u.id), { type: 'photos-changed' });
  return n;
}

/** The read-only scope for the domain's rooms and other things to book (Google's "resource calendars"). */
export const ROOMS_SCOPE = 'https://www.googleapis.com/auth/admin.directory.resource.calendar.readonly';
q('CREATE TABLE IF NOT EXISTS google_rooms_brought (org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, email TEXT NOT NULL, room_id TEXT NOT NULL, PRIMARY KEY (org_id, email))').run();
/**
 * The company's meeting rooms and other things to book at Google, each as a room here (Admin → Rooms) with its
 * name, seats, where it is (building, floor, section) and what's in it. A room already here under that name is
 * used as it is. Each is remembered by its calendar address at Google. → { status, rooms, created }
 */
/** The domain's rooms and other things to book at Google, as its directory lists them (up to 1,000). */
const googleRooms = async (token) => {
  const list = [];
  let page = '';
  do {
    let r, j;
    try { r = await fetch(`${ADMIN()}/admin/directory/v1/customer/my_customer/resources/calendars?maxResults=500${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) }); j = await r.json().catch(() => ({})); }
    catch { throw fail('Google couldn’t be reached. Try again in a moment.', 502); }
    if (!r.ok) throw Object.assign(fail(`Google wouldn’t list the rooms (${j.error?.message || r.status})`), { status: r.status });
    list.push(...(j.items || []));
    page = j.nextPageToken || '';
  } while (page && list.length < 1000);
  return list;
};
const roomName = (g) => String(g.resourceName || '').trim().replace(/\s+/g, ' ').slice(0, 100);
export async function bringRooms(req, sa) {
  const orgId = req.user.org_id;
  const list = await googleRooms(await tokenFor(sa, sa.admin, ROOMS_SCOPE));
  const st = { status: 'done', rooms: 0, created: 0 };
  for (const g of list) {
    const name = roomName(g), email = String(g.resourceEmail || '').toLowerCase();
    if (!name) continue;
    let id = q('SELECT id FROM rooms WHERE org_id = ? AND lower(name) = lower(?)').get(orgId, name)?.id;
    if (!id) {
      if (q('SELECT COUNT(*) AS n FROM rooms WHERE org_id = ?').get(orgId).n >= 200) continue; // (the company's limit)
      const seats = Number(g.capacity);
      const where = [g.buildingId, g.floorName && `floor ${g.floorName}`, g.floorSection].map((x) => String(x || '').trim()).filter(Boolean).join(', ').slice(0, 100) || null;
      let features = [];
      try { features = cleanFeatures((Array.isArray(g.featureInstances) ? g.featureInstances : []).map((f) => f?.feature?.name).filter(Boolean).slice(0, 10)); } catch { /* none */ }
      id = crypto.randomUUID();
      q('INSERT INTO rooms (id, org_id, name, capacity, location, features, admins_only, check_in, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)').run(id, orgId, name, Number.isInteger(seats) && seats >= 1 && seats <= 10000 ? seats : null, where, JSON.stringify(features), Date.now());
      st.created++;
    }
    if (email) q('INSERT OR REPLACE INTO google_rooms_brought (org_id, email, room_id) VALUES (?, ?, ?)').run(orgId, email, id);
    st.rooms++;
  }
  if (st.created) audit(req, 'room.import', { details: { from: 'Google', rooms: st.created } });
  return st;
}

/** The read-only scope for the domain's groups and who is in them. */
export const GROUPS_SCOPE = 'https://www.googleapis.com/auth/admin.directory.group.readonly';
/**
 * The company's Google groups, each as a group here with the same name and description and the members who have an
 * account here (people only: groups inside groups, and addresses outside the company, are left out). A group already
 * here under that name is used, and gets the members it lacks; nobody is taken off. Remembered by its Google address,
 * so files and shared drives shared with the group at Google are shared with it here.
 * A group with no email address here gets the one it has at Google (when at one of the company's domains here, and free).
 * → { status, groups, created, members (added), left_out (addresses with no account here), addresses (given, when any) }
 */
const groupsGet = (token) => async (url) => {
  let r, j;
  try { r = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) }); j = await r.json().catch(() => ({})); }
  catch { throw fail('Google couldn’t be reached. Try again in a moment.', 502); }
  if (!r.ok) throw fail(`Google wouldn’t list the groups (${j.error?.message || r.status})`);
  return j;
};
/** The company's groups at Google (not their members): [{ id, email, name, description }], up to 2,000. */
const googleGroupList = async (get) => {
  const list = [];
  let page = '';
  do {
    const j = await get(`${ADMIN()}/admin/directory/v1/groups?customer=my_customer&maxResults=200${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
    for (const g of j.groups || []) if (g.id && EMAIL.test(String(g.email || ''))) list.push({ id: String(g.id), email: String(g.email).toLowerCase(), name: String(g.name || g.email).trim().slice(0, 80), description: String(g.description || '').trim().slice(0, 300) });
    page = j.nextPageToken || '';
  } while (page && list.length < 2000);
  return list;
};
/** A Google group's members' addresses (people, not groups inside it), lowercased, up to 10,000. */
const googleGroupMembers = async (get, id) => {
  const emails = [];
  let mp = '';
  do {
    const j = await get(`${ADMIN()}/admin/directory/v1/groups/${encodeURIComponent(id)}/members?maxResults=200${mp ? `&pageToken=${encodeURIComponent(mp)}` : ''}`);
    for (const m of j.members || []) if (m.type !== 'GROUP' && m.email) emails.push(String(m.email).toLowerCase());
    mp = j.nextPageToken || '';
  } while (mp && emails.length < 10000);
  return emails;
};
export async function bringGroups(req, sa) {
  const orgId = req.user.org_id;
  const get = groupsGet(await tokenFor(sa, sa.admin, GROUPS_SCOPE));
  const list = await googleGroupList(get);
  const here = new Map(q('SELECT id, username FROM users WHERE org_id = ? AND disabled = 0').all(orgId).map((u) => [u.username.toLowerCase(), u.id]));
  const domains = new Set(q('SELECT name FROM domains WHERE org_id = ?').all(orgId).map((d) => d.name.toLowerCase()));
  const st = { status: 'done', groups: 0, created: 0, members: 0, left_out: 0 };
  const missing = new Set(), changed = [];
  for (const g of list) {
    const emails = await googleGroupMembers(get, g.id);
    let id = groupFromGoogle(orgId, g.email) || q('SELECT id FROM groups WHERE org_id = ? AND lower(name) = lower(?)').get(orgId, g.name)?.id;
    if (!id) {
      if (q('SELECT COUNT(*) AS n FROM groups WHERE org_id = ?').get(orgId).n >= MAX_GROUPS) continue; // (the company's limit)
      id = crypto.randomUUID();
      q('INSERT INTO groups (id, org_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)').run(id, orgId, g.name, g.description, Date.now());
      st.created++;
    }
    q('INSERT OR REPLACE INTO google_groups_brought (org_id, email, group_id) VALUES (?, ?, ?)').run(orgId, g.email, id);
    st.groups++;
    let added = 0;
    for (const e of emails) {
      const u = here.get(e);
      if (!u) { missing.add(e); continue; }
      added += q('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)').run(id, u).changes;
    }
    if (added) { st.members += added; changed.push(id); }
    // Its address at Google becomes its email address here (mail to it reaches every member), when the group has
    // none here yet, the address is at one of the company's domains here, and nobody has it.
    const [local, domain] = g.email.split('@');
    if (!q('SELECT 1 FROM aliases WHERE group_id = ?').get(id) && domains.has(domain) && /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/.test(local) && !local.includes('..')
      && !q('SELECT 1 FROM users WHERE username = ?').get(g.email) && !q('SELECT 1 FROM aliases WHERE address = ?').get(g.email) && !isSharedAddress(g.email)) {
      q('INSERT INTO aliases (id, org_id, address, targets, created_at, group_id) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), orgId, g.email, '', Date.now(), id);
      audit(req, 'group.email', { target: g.name, details: { email: g.email, from: 'Google' } });
      st.addresses = (st.addresses || 0) + 1;
      if (!changed.includes(id)) changed.push(id);
    }
  }
  st.left_out = missing.size;
  if (changed.length) { syncGroups(changed); for (const id of changed) syncGroupAlias(id); }
  if (st.created || st.members) audit(req, 'group.import', { details: { from: 'Google', groups: st.created, members: st.members } });
  sendTo(q('SELECT id FROM users WHERE org_id = ?').all(orgId).map((u) => u.id), { type: 'groups-changed' });
  return st;
}

/**
 * Stop the company's run: it finishes the person, shared drive or conversation it is on and goes no further. What
 * was brought stays; whoever was still waiting is done by the next run. → the run
 */
export function stopEveryone(orgId) {
  const run = runs.get(orgId);
  if (!run || run.status !== 'running') throw fail('Nothing is running', 409);
  run.stop();
  return run;
}

/** Each company's latest run of bringing everyone's things over (in memory: a restart forgets a run, not what it brought). */
const runs = new Map();
// The latest run as last seen, kept so its outcome is still shown after the server restarts.
q('CREATE TABLE IF NOT EXISTS google_runs (org_id TEXT PRIMARY KEY, run TEXT NOT NULL, at INTEGER NOT NULL)').run();
/** The company's latest run: the one going on, or the last one as it was kept (one a restart cut short says so). */
export function latestRun(orgId) {
  if (runs.has(orgId)) return runs.get(orgId);
  const row = q('SELECT run, at FROM google_runs WHERE org_id = ?').get(orgId);
  if (!row) return null;
  let run; try { run = JSON.parse(row.run); } catch { return null; }
  if (run.status === 'running') { Object.assign(run, { status: 'interrupted', stopping: false, finished_at: row.at }); run.how = moveSummary(run); }
  return run;
}
/**
 * The latest run as a CSV to keep or pass on: a row for each person (what came, or why not), then the groups, each
 * shared drive and the Chat history, and what the run couldn't do at all. Null when there has been no run.
 */
/** The files and folders people here had shared outside the company at Google (up to 5,000): [{ name, owner, who: [{ who, role }] }]. */
export function sharedOutside(orgId) {
  const out = new Map();
  for (const r of q(`SELECT f.id, f.name, u.username AS owner, o.who, o.role FROM google_shared_outside o JOIN files f ON f.id = o.file_id JOIN users u ON u.id = f.owner_id
                     WHERE u.org_id = ? AND f.trashed = 0 ORDER BY u.username, f.name COLLATE NOCASE, f.id, o.who = 'link' DESC, o.who LIMIT 20000`).all(orgId)) {
    if (!out.has(r.id)) { if (out.size >= 5000) break; out.set(r.id, { name: r.name, owner: r.owner, who: [] }); }
    out.get(r.id).who.push({ who: r.who, role: r.role });
  }
  return [...out.values()];
}
/**
 * Each owner is told, once, which of their files and folders were shared outside the company at Google (they aren't
 * here), so they can share them again where still needed. → how many people were told
 */
export function tellSharedOutside(orgId) {
  const mine = new Map();
  for (const r of q(`SELECT DISTINCT f.id, f.name, f.owner_id FROM google_shared_outside o JOIN files f ON f.id = o.file_id JOIN users u ON u.id = f.owner_id
                     WHERE u.org_id = ? AND u.disabled = 0 AND o.told = 0 AND f.trashed = 0 ORDER BY f.name COLLATE NOCASE`).all(orgId)) {
    if (!mine.has(r.owner_id)) mine.set(r.owner_id, []);
    mine.get(r.owner_id).push(r);
  }
  for (const [owner, files] of mine) {
    const names = files.slice(0, 5).map((f) => f.name).join(', ');
    notify([owner], { kind: 'system', title: files.length === 1 ? `“${files[0].name}” was shared outside the company at Google` : `${files.length} of your files and folders were shared outside the company at Google`,
      body: `${files.length === 1 ? 'It isn’t' : `${names}${files.length > 5 ? ` and ${files.length - 5} more` : ''}: they aren’t`} shared outside here (with people at other companies, or by link). Share again where it’s still needed.`,
      link: files.length === 1 ? `/drive?preview=${files[0].id}` : '/drive', actor: null });
  }
  q('UPDATE google_shared_outside SET told = 1 WHERE told = 0 AND file_id IN (SELECT f.id FROM files f JOIN users u ON u.id = f.owner_id WHERE u.org_id = ?)').run(orgId);
  return mine.size;
}
export function runReport(orgId) {
  const live = latestRun(orgId);
  if (!live) return null;
  const run = JSON.parse(JSON.stringify(live));
  const STATUS = { done: 'Brought over', error: 'Couldn’t be read', skipped: 'Already brought over', waiting: 'Not reached', running: 'Being read' };
  const join = (...parts) => parts.filter(Boolean).join('; ');
  const rows = [['Kind', 'Name', 'Email', 'Result', 'What came', 'Problems']];
  const how = run.how || moveSummary(run);
  if (how) rows.push(['Summary', 'How the move went', '', how.ok ? 'Everything is here' : 'Something left to do', how.text, how.ok ? '' : how.next]);
  const more2 = (x) => x.second_files && `${x.second_files} more ${x.second_files === 1 ? 'file' : 'files'} came on a second try`;
  for (const p of run.people || []) {
    rows.push(['Person', p.name, p.email, STATUS[p.status] || p.status, p.status === 'done' ? join(p.summary || 'nothing new', p.mail === 'started' && 'mail importing', p.second_try && 'read on a second try', more2(p)) : '',
      join(p.error, p.mail_error && `mail: ${p.mail_error}`, p.forms_error && `forms: ${p.forms_error}`, p.tasks_error && `tasks: ${p.tasks_error}`, p.keep_error && `notes: ${p.keep_error}`)]);
  }
  const g = run.groups;
  if (g || run.groups_error) rows.push(['Groups', 'Google groups', '', run.groups_error ? 'Not brought' : 'Brought over',
    g && !run.groups_error ? `${g.groups} ${g.groups === 1 ? 'group' : 'groups'} (${g.created} new), ${g.members} ${g.members === 1 ? 'member' : 'members'} added${g.addresses ? `, ${g.addresses} given ${g.addresses === 1 ? 'its' : 'their'} email address` : ''}` : '',
    join(run.groups_error, g?.left_out && `${g.left_out} ${g.left_out === 1 ? 'address' : 'addresses'} with no account here left out`)]);
  if (run.profiles) rows.push(['Directory', 'Job titles, departments, phones and managers', '', 'Brought over', `filled in for ${run.profiles} ${run.profiles === 1 ? 'person' : 'people'}`, '']);
  if (run.recovery) rows.push(['Directory', 'Recovery addresses (for a forgotten password)', '', 'Brought over', `set for ${run.recovery} ${run.recovery === 1 ? 'person' : 'people'}`, '']);
  if (run.rooms) rows.push(['Rooms', 'Meeting rooms', '', 'Brought over', `${run.rooms.rooms} ${run.rooms.rooms === 1 ? 'room' : 'rooms'} (${run.rooms.created} new)`, '']);
  if (run.aliases) rows.push(['Email addresses', 'People’s other addresses, as mail aliases', '', 'Brought over', `${run.aliases} ${run.aliases === 1 ? 'address' : 'addresses'}`, '']);
  if (run.photos) rows.push(['Photos', 'Profile photos', '', 'Brought over', `${run.photos} ${run.photos === 1 ? 'photo' : 'photos'}`, '']);
  // The files Google wouldn't give, gathered: what a further run still has to fetch.
  const miss = missingIn(run);
  if (miss.n) rows.push(['Still at Google', `${miss.n} ${miss.n === 1 ? 'file' : 'files'} that didn’t come`, '', 'Not brought', '', `${miss.names.join('; ')}${miss.n > miss.names.length ? '; and more' : ''}. Bring what’s new since tries ${miss.n === 1 ? 'it' : 'them'} again`]);
  // What was shared outside the company at Google: not shared that way here, so listed to be shared again by hand.
  const SAY = { viewer: 'view', commenter: 'comment', editor: 'edit' };
  for (const f of sharedOutside(orgId)) rows.push(['Shared outside', f.name, f.owner, 'Not shared outside here', '',
    `At Google: ${f.who.map((w) => `${w.who === 'link' ? 'anyone with the link' : w.who}${SAY[w.role] ? ` (${SAY[w.role]})` : ''}`).join('; ')}`]);
  for (const d of run.drives || []) rows.push(['Shared drive', d.name, '', STATUS[d.status] || d.status, join(d.summary, more2(d)), d.error || '']);
  if (run.drives_error) rows.push(['Shared drive', 'Shared drives', '', 'Not brought', '', run.drives_error]);
  const c = run.chat;
  if (c || run.chat_error) rows.push(['Chat', 'Google Chat history', '', run.chat_error ? 'Not brought' : 'Brought over',
    c && !run.chat_error ? `${c.spaces} ${c.spaces === 1 ? 'conversation' : 'conversations'}, ${c.messages} ${c.messages === 1 ? 'message' : 'messages'}${c.skipped ? ` (${c.skipped} already brought over${c.updated ? `, ${c.updated} with new messages` : ''})` : ''}${c.joined ? `, ${c.joined} ${c.joined === 1 ? 'person' : 'people'} who joined since added` : ''}${c.second_spaces ? `; ${c.second_spaces} more ${c.second_spaces === 1 ? 'conversation' : 'conversations'} (${c.second_messages} ${c.second_messages === 1 ? 'message' : 'messages'}) came on a second try` : ''}` : '',
    join(run.chat_error, c?.left_out && `${c.left_out} with people who have no account here left out`, c?.refused > 0 && `${c.refused} ${c.refused === 1 ? 'conversation' : 'conversations'} Google wouldn’t give: tried again on the next run`)]);
  for (const note of run.notes || []) rows.push(['Everyone', note.split(/ weren’t brought/)[0], '', 'Not brought', '', note]);
  for (const [what, e] of [['Gmail', run.mail_error], ['Google Forms', run.forms_error], ['Google Tasks', run.tasks_error], ['Google Keep notes', run.keep_error]]) if (e) rows.push(['Everyone', what, '', 'Not brought', '', e]);
  // Forms, Tasks or Keep notes no run could look for yet, across every run: who (every address, for whoever sets
  // Google's Admin console), and the scope to add there.
  const look = live.status === 'running' ? null : stillToLook(orgId);
  for (const [k, what] of [['forms', 'Google Forms'], ['tasks', 'Google Tasks'], ['keep', 'Google Keep notes']]) {
    const x = look?.[k];
    if (x) rows.push(['Still to look for', what, '', 'Not looked for yet', '', `${x.count} ${x.count === 1 ? 'person' : 'people'} (${x.emails.join('; ')}): add the ${k === 'forms' ? 'scopes' : 'scope'} ${x.scope} to the service account’s domain-wide delegation in Google’s Admin console, then Admin → Moving here → Look again`]);
  }
  const END = { done: 'Finished', stopped: 'Stopped before the end', interrupted: 'Cut short by a server restart', running: 'Still going' };
  const v = lastVerified(orgId);
  if (v) rows.push(['Verified', 'What is at Google against what is here', '', v.ok ? 'Everything is here' : 'Short', `${v.files[0]} of ${v.files[1]} files, ${v.contacts[0]} of ${v.contacts[1]} contacts, ${v.events ? `${v.events[0]} of ${v.events[1]} events, ` : ''}${v.tasks ? `${v.tasks[0]} of ${v.tasks[1]} tasks, ` : ''}${v.notes ? `${v.notes[0]} of ${v.notes[1]} notes, ` : ''}${v.drive_files[0]} of ${v.drive_files[1]} files in shared drives${v.groups ? `, ${v.groups[0]} of ${v.groups[1]} groups` : ''}${v.group_members ? ` (${v.group_members[0]} of ${v.group_members[1]} members)` : ''}${v.rooms ? `, ${v.rooms[0]} of ${v.rooms[1]} rooms` : ''}${v.chat ? `, ${v.chat[0]} of ${v.chat[1]} Chat conversations` : ''}${v.mail ? `, ${v.mail[0]} of ${v.mail[1]} messages (as the mail imports recorded)` : ''}; verified ${new Date(v.at).toISOString()}${v.at < (run.finished_at || 0) ? ' (before this run)' : ''}`, v.short.join('; ')]);
  rows.push(['Run', 'The whole run', '', END[run.status] || run.status, `${run.started_at ? new Date(run.started_at).toISOString() : ''}${run.finished_at ? ` to ${new Date(run.finished_at).toISOString()}` : ''}`, run.error || '']);
  return csvText(rows);
}
/** (For tests: forget what is in memory, as a restart does.) */
export const forgetRunsInMemory = () => runs.clear();
const saved = (orgId) => {
  const o = q('SELECT g_sa_email, g_sa_key, g_sa_admin FROM orgs WHERE id = ?').get(orgId);
  if (!o?.g_sa_email || !o.g_sa_key || !o.g_sa_admin) throw fail('Connect your Google Workspace first');
  return { email: o.g_sa_email, key: o.g_sa_key, admin: o.g_sa_admin };
};

const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
/** The signed request for a token to act as `subject` (a person in the Google domain) with `scope`. */
export function assertion({ email, key }, subject, scope, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: email, sub: subject, scope, aud: TOKEN(), iat, exp: iat + 3600 })}`;
  return `${head}.${crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url')}`;
}
/** A short-lived access token to act as `subject`. Google's refusals are said in words an admin can act on. */
export async function tokenFor(sa, subject, scope) {
  let r, j;
  try {
    r = await fetch(TOKEN(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(20000),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: assertion(sa, subject, scope) }) });
    j = await r.json().catch(() => ({}));
  } catch { throw fail('Google couldn’t be reached. Try again in a moment.', 502); }
  if (r.ok && j.access_token) return j.access_token;
  if (j.error === 'unauthorized_client') throw fail('Google hasn’t allowed this service account to act for your domain yet: in Google Admin → Security → API controls → Domain-wide delegation, add its Client ID with the scope shown here (it can take a few minutes to apply).');
  if (j.error === 'invalid_grant') throw fail(`Google refused: ${j.error_description || 'the key is no longer valid, or the administrator’s address isn’t in your Google Workspace'}`);
  throw fail(`Google refused (${j.error || r.status})${j.error_description ? `: ${j.error_description}` : ''}`);
}

/**
 * Before a move: asks Google for each kind of access the move uses, as the administrator, and makes one small read
 * of each, without bringing anything. → [{ key, label, ok, problem }] in the order the move does them; `problem`
 * says what to set (the scopes to delegate, or the API to turn on). Forms can only be checked as far as its scopes.
 */
export async function checkGoogle(orgId) {
  const sa = saved(orgId);
  const out = [];
  const token = async (scopes) => {
    try { return await tokenFor(sa, sa.admin, scopes.join(' ')); }
    catch (e) { throw fail(/Domain-wide delegation/.test(e.message) ? `Not delegated yet. Scopes to add: ${scopes.join(', ')}` : e.message); }
  };
  const step = async (key, label, fn) => {
    try { const note = await fn(); out.push({ key, label, ok: true, ...(typeof note === 'string' && { note }) }); }
    catch (e) { out.push({ key, label, ok: false, problem: String(e.message || e).slice(0, 400) }); }
  };
  const api = (name) => (e) => { throw fail(`${e.message}${e.status === 403 || e.status === 404 ? ` (turn on the ${name} in the service account’s Google Cloud project)` : ''}`); };
  const admin = async (path, scope, what) => {
    const t = await token([scope]);
    let r, j;
    try { r = await fetch(`${ADMIN()}${path}`, { headers: { authorization: `Bearer ${t}` }, signal: AbortSignal.timeout(30000) }); j = await r.json().catch(() => ({})); }
    catch { throw fail('Google couldn’t be reached. Try again in a moment.'); }
    if (!r.ok) throw fail(`${j.error?.message || `Google answered ${r.status}`} (${sa.admin} must be an administrator at Google, and the Admin SDK API turned on, to list ${what})`);
  };
  await step('people', 'The list of people', () => admin('/admin/directory/v1/users?customer=my_customer&maxResults=1', DIRECTORY_SCOPE, 'people'));
  // Everyone in it, once (the room check below uses the same list). More people than the server reads: said before
  // anything is moved, as something to set (Move anyway moves the people read).
  let everyone = null;
  if (out.at(-1).ok) {
    try { everyone = await directoryForMove(orgId); } catch { /* (the list itself was readable above: left to the move) */ }
    if (everyone?.cut) out.push({ key: 'everyone', label: 'Everyone at Google can be read', ok: false, problem: `Google lists more than ${everyone.cut} people, and only the first ${everyone.cut} (by address) would be moved. Set GOOGLE_MAX_PEOPLE higher on the server and start it again; Move anyway moves those ${everyone.cut}` });
  }
  await step('groups', 'Groups', () => admin('/admin/directory/v1/groups?customer=my_customer&maxResults=1', GROUPS_SCOPE, 'groups'));
  let data = null;
  await step('data', 'Calendars, contacts and Drive: delegated', async () => { data = await token(DATA_SCOPES); });
  if (data) {
    await step('calendar', 'Calendars', () => googleProbe('calendar', data).catch(api('Google Calendar API')));
    await step('contacts', 'Contacts', () => googleProbe('contacts', data).catch(api('People API')));
    await step('drive', 'Drive, sharing and comments', () => googleProbe('drive', data).catch(api('Google Drive API')));
    await step('drives', 'Shared drives', () => googleProbe('drives', data).catch((e) => { throw fail(`${e.message} (${sa.admin} needs to be a super administrator to list the shared drives)`); }));
  }
  // Will everyone's Drive fit here? What each person's Drive holds at Google (read as them), against the storage
  // limits here (theirs and the company's) and the room on this server's disk.
  if (data) await step('room', 'Room here for everyone’s Drive', async () => {
    const MB = 1024 * 1024, size = (b) => (b >= 1024 * MB ? `${(b / 1024 / MB).toFixed(1)} GB` : b >= MB ? `${(b / MB).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);
    const people = (everyone || await directoryPeople(orgId)).filter((p) => !p.suspended); // (everyone: it used to stop at the first 500)
    let total = 0, read = 0;
    const tight = [];
    for (let i = 0; i < people.length; i += 8) {
      await Promise.all(people.slice(i, i + 8).map(async (p) => {
        let used;
        try { used = await googleDriveUsage(await tokenFor(sa, p.email, DATA_SCOPES.join(' '))); } catch { return; } // (no Drive, or not readable: not counted)
        total += used; read += 1;
        const u = q('SELECT id, name, drive_quota_mb FROM users WHERE org_id = ? AND username = ? COLLATE NOCASE').get(orgId, p.email);
        if (u && u.drive_quota_mb != null) { const free = Math.max(0, u.drive_quota_mb * MB - userStorageUsed(u.id)); if (used > free) tight.push(`${u.name}’s Drive holds about ${size(used)} at Google, with ${size(free)} free of their ${u.drive_quota_mb} MB here`); }
      }));
    }
    // The shared drives too: each one's files, listed as one of its members (the sizes Google lists; nothing is downloaded).
    let drivesRead = 0;
    try {
      const adminToken = await tokenFor(sa, sa.admin, DATA_SCOPES[2]);
      for (const d of (await googleSharedDrives(adminToken)).slice(0, 50)) {
        try {
          const members = await googleDriveMembers(adminToken, d.id);
          for (const m of [...members].sort((a, b) => Number(b.manager) - Number(a.manager)).slice(0, 3)) {
            let items;
            try { items = await googleDriveItems(await tokenFor(sa, m.email, DATA_SCOPES[2]), { drive: d.id }); } catch { continue; }
            total += items.reduce((sum, x) => sum + (x.dir ? 0 : x.size || 0), 0); drivesRead += 1;
            break;
          }
        } catch { /* this one can't be sized: not counted */ }
      }
    } catch { /* shared drives can't be listed: said on their own line */ }
    const what = `${read} ${read === 1 ? 'person’s Drive' : 'people’s Drives'}${drivesRead ? ` and ${drivesRead} shared ${drivesRead === 1 ? 'drive' : 'drives'}` : ''}`;
    const problems = [];
    const org = orgSettings(orgId);
    if (org?.quota_mb) { const free = Math.max(0, org.quota_mb * MB - orgStorageUsed(orgId)); if (total > free) problems.push(`${what} hold about ${size(total)} at Google, with ${size(free)} free of the company’s ${org.quota_mb} MB here`); }
    try { const d = fs.statfsSync(FILES_DIR); const free = Number(d.bavail) * Number(d.bsize); if (total > free) problems.push(`${what} hold about ${size(total)} at Google, and this server’s disk has ${size(free)} free`); } catch { /* not knowable here */ }
    problems.push(...tight.slice(0, 5), ...(tight.length > 5 ? [`and ${tight.length - 5} more people`] : []));
    if (problems.length) throw fail(`${problems.join('; ')}. Give more storage here first (Admin → Storage): what doesn’t fit is left at Google, and named`);
    return `${what} ${read === 1 && !drivesRead ? 'holds' : 'hold'} about ${size(total)} at Google: it fits here`;
  });
  await step('calsharing', 'Who calendars are shared with', async () => {
    // Its own scope, or else the calendars' scope, must be let read it.
    let own = null, why = null;
    try { own = await token([CAL_SHARING_SCOPE]); } catch (e) { why = e; }
    for (const t of [own, data].filter(Boolean)) { try { await googleProbe('acl', t); return; } catch (e) { why = why || e; } }
    throw fail(`${why.message} (without it, shared calendars come unshared)`);
  });
  await step('tasks', 'Google Tasks', async () => googleProbe('tasks', await token([TASKS_SCOPE])).catch(api('Google Tasks API')));
  await step('signatures', 'Email signatures', async () => googleSignatures(await token([MAIL_SETTINGS_SCOPE])).catch(api('Gmail API')));
  await step('keep', 'Google Keep notes', async () => googleProbe('keep', await token([KEEP_SCOPE])).catch(api('Google Keep API')));
  await step('forms', 'Google Forms (its scopes only: the Forms API is checked when a form is read)', () => token(FORMS_SCOPES));
  if (mailEnabled()) await step('mail', 'Gmail', () => token([MAIL_SCOPE]));
  else out.push({ key: 'mail', label: 'Gmail', ok: false, skipped: true, problem: 'Mail isn’t set up on this server, so mail would be left out' });
  await step('chat', 'Google Chat history', async () => googleProbe('chat', await token(CHAT_SCOPES)).catch(api('Google Chat API, with a Chat app configured,')));
  await step('rooms', 'Meeting rooms', () => admin('/admin/directory/v1/customer/my_customer/resources/calendars?maxResults=1', ROOMS_SCOPE, 'rooms'));
  await step('others', 'Other contacts (people written to)', async () => googleProbe('others', await token([OTHER_CONTACTS_SCOPE])).catch(api('People API')));
  return out;
}

/**
 * Everyone in the company's Google Workspace, by name:
 * [{ name, email, admin, suspended, job_title, department }] (up to 5,000).
 */
// Google's list of people, kept a short while for one click of the move: the check of what Google allows reads it,
// the accounts are made from the same list, and the run that follows takes it (so one click doesn't list a big
// company three or four times over). Kept for GOOGLE_DIRECTORY_KEEP_MS (two minutes; 0: never kept); forgotten when
// the connection changes, and taken (not kept on) by the run.
const keptDirectory = new Map();
const keepFor = () => Number(process.env.GOOGLE_DIRECTORY_KEEP_MS ?? 120000);
const keptFresh = (orgId) => { const k = keptDirectory.get(orgId); return k && Date.now() - k.at < keepFor() && k.most === maxPeople() ? k.list : null; };
/** The list of people as kept for this click when there is one, else read from Google (and kept). */
export async function directoryForMove(orgId) {
  const had = keptFresh(orgId);
  if (had) return had;
  const list = await directoryPeople(orgId);
  if (keepFor() > 0) keptDirectory.set(orgId, { list, at: Date.now(), most: maxPeople() });
  return list;
}
const takeDirectory = (orgId) => { const l = keptFresh(orgId); keptDirectory.delete(orgId); return l; };
export async function directoryPeople(orgId) {
  const sa = saved(orgId);
  const token = await tokenFor(sa, sa.admin, DIRECTORY_SCOPE);
  const people = [], most = maxPeople();
  let page = '';
  do {
    const url = `${ADMIN()}/admin/directory/v1/users?customer=my_customer&maxResults=500&orderBy=email&projection=full${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`;
    let r, j;
    try { r = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) }); j = await r.json().catch(() => ({})); }
    catch { throw fail('Google couldn’t be reached. Try again in a moment.', 502); }
    if (r.status === 403) throw fail(`Google wouldn’t list the people: ${j.error?.message || `${sa.admin} must be an administrator there, and the Admin SDK API turned on for the service account’s project`}`);
    if (!r.ok) throw fail(`Google wouldn’t list the people (${j.error?.message || r.status})`);
    for (const u of j.users || []) {
      const email = String(u.primaryEmail || '').toLowerCase();
      if (!EMAIL.test(email)) continue;
      const org = (u.organizations || []).find((o) => o.primary) || (u.organizations || [])[0] || {};
      people.push({ gid: u.id ? String(u.id) : null, name: String(u.name?.fullName || [u.name?.givenName, u.name?.familyName].filter(Boolean).join(' ') || email.split('@')[0]).slice(0, 100), email,
        admin: !!u.isAdmin, suspended: !!u.suspended || !!u.archived, job_title: org.title ? String(org.title).slice(0, 100) : null, department: org.department ? String(org.department).slice(0, 100) : null,
        // The address Google would send them a password reset to (not their own here).
        recovery: [String(u.recoveryEmail || '').trim().toLowerCase()].find((v) => EMAIL.test(v) && v.length <= 200 && v !== email) || null,
        // Their work phone (else the first one given), when it is written as a phone number; and who they report to.
        phone: [((u.phones || []).find((x) => x.type === 'work') || (u.phones || [])[0])?.value].map((v) => String(v || '').trim()).find((v) => v && v.length <= 40 && /^[+()\d\s.\-/x]+$/i.test(v)) || null,
        manager: [String((u.relations || []).find((x) => x.type === 'manager')?.value || '').toLowerCase()].find((v) => EMAIL.test(v) && v !== email) || null,
        // Their other addresses there (aliases, and the same at the company's other domains).
        ...extraAddresses(u, email) });
    }
    page = j.nextPageToken || '';
  } while (page && people.length < most);
  const cut = !!page || people.length > most; // (Google had more to give)
  const list = people.slice(0, most).sort((a, b) => a.name.localeCompare(b.name));
  if (cut) list.cut = most;
  return list;
}

/**
 * Google's people set against the company here: each marked `here` when that address already has an account,
 * with a CSV (Admin → Users → Import's columns) of those to add: not here yet, not suspended at Google, and at
 * one of the company's own domains (`elsewhere` marks an address at a domain that isn't the company's here).
 */
export function directoryPlan(orgId, people) {
  const have = new Set(q('SELECT username FROM users WHERE org_id = ?').all(orgId).map((u) => u.username.toLowerCase()));
  const domains = new Set(q('SELECT name FROM domains WHERE org_id = ?').all(orgId).map((d) => d.name.toLowerCase()));
  const rows = people.map((p) => ({ ...p, here: have.has(p.email), ...(!domains.has(p.email.split('@')[1]) && { elsewhere: true }) }));
  const add = rows.filter((p) => !p.here && !p.suspended && !p.elsewhere);
  // (a manager is named only when they are here or being added too)
  const known = new Set([...have, ...add.map((p) => p.email)]);
  const csv = [['Name', 'Email', 'Admin', 'Job title', 'Department', 'Phone', 'Manager'], ...add.map((p) => [p.name, p.email, p.admin ? 'yes' : '', p.job_title || '', p.department || '', p.phone || '', p.manager && known.has(p.manager) ? p.manager : ''])].map((l) => l.map((v) => csvCell(v)).join(',')).join('\r\n');
  return { people: rows, csv, counts: { at_google: rows.length, here: rows.filter((p) => p.here).length, suspended: rows.filter((p) => p.suspended && !p.here).length,
    elsewhere: rows.filter((p) => p.elsewhere && !p.here && !p.suspended).length, elsewhere_domains: [...new Set(rows.filter((p) => p.elsewhere && !p.here && !p.suspended).map((p) => p.email.split('@')[1]))].sort().slice(0, 10), to_add: add.length, ...(people.cut && { cut: people.cut }) } };
}

/**
 * Everyone's calendars, contacts and Drive from Google, and their mail when this server has mail set up, one person
 * after another in the background, each read as that person with the service account (the read-only scopes, and
 * Gmail's for mail, must be delegated too). Someone whose calendars, contacts and Drive already came from Google is
 * not read again unless `again` (their Drive would come in a second time); someone whose mail was imported or is
 * importing is not started again. Someone Google refuses (no account there under that address) is marked and the
 * rest carry on. Mail imports carry on in the background (Admin → Moving here shows each); at most three at once.
 * → the run, as GET …/google gives it.
 */
export function bringEveryone(req, { again = false, mail = mailEnabled(), bring = bringGoogleData, start = startImport, drives = bringSharedDrives, chat = bringChat, forms = bringForms, groups = bringGroups, tasks = bringTasks, keep = bringKeep, photos = bringPhotos, signatures = bringSignatures, vacation = bringVacation, forwarding = bringForwarding, delegates = bringDelegates, filters = bringFilters, rooms = bringRooms, others = bringOtherContacts, pause = (ms) => new Promise((r) => setTimeout(r, ms)), onDone = null, verify = verifyMove, only = null, resumed = 0, carried = null, retryAfter = Number(process.env.GOOGLE_RETRY_AFTER_MS ?? 5000), nightly = false } = {}) {
  // (nightly: started by the nightly timer, not by a person — kept with the run, so one picked up after a restart is told of the same way)
  // (carried: user id → what a run cut short by a restart had finished for them: kept as done, not read again)
  const asked = again; // (as it was asked for: kept with the run, so one cut short by a restart is picked up the same way)
  // (only: { emails: Set, drives: bool } — just these people again, and the shared drives if any was short; the
  // company-wide parts (groups, rooms, photos, Chat, mail) are left alone)
  // (only.extras: just their Forms, Tasks and Keep, looked for again: what came before isn't brought a second time)
  if (only) { again = !only.extras; if (!only.mail) mail = false; if (!only.groups) groups = null; if (!only.rooms) rooms = null; photos = null; if (!only.chat) chat = null; if (!only.drives) drives = null; }
  const orgId = req.user.org_id;
  const sa = saved(orgId);
  if (runs.get(orgId)?.status === 'running') throw fail('It’s already running', 409);
  const done = new Set(), formsDone = new Set(), tasksDone = new Set(), keepDone = new Set(), last = new Map(); // last: what each person's latest bring from Google brought
  // Google's list of people, read once for the run (directory details, Chat, the count at the end all use the same
  // list: a big company isn't listed again for each, and the people counted are the people the run saw).
  // (one kept by the click that started this run is taken: the same list the accounts were made from)
  const handed = takeDirectory(orgId);
  let dirOnce = handed ? Promise.resolve(handed) : null;
  const directory = () => (dirOnce ||= directoryPeople(orgId).catch((e) => { dirOnce = null; throw e; }));
  const byName = new Map(q('SELECT id, username FROM users WHERE org_id = ?').all(orgId).map((u) => [u.username.toLowerCase(), u.id]));
  for (const a of q("SELECT actor_id, target, details FROM audit_log WHERE org_id = ? AND action = 'takeout.restore' ORDER BY at").all(orgId)) {
    let d = {}; try { d = JSON.parse(a.details || '{}') || {}; } catch { /* keep {} */ }
    if (d.from !== 'Google') continue;
    const who = a.target ? byName.get(String(a.target).toLowerCase()) : a.actor_id;
    done.add(who);
    last.set(who, d);
    if (d.forms_checked) formsDone.add(who);
    if (d.tasks_checked) tasksDone.add(who);
    if (d.keep_checked) keepDone.add(who);
  }
  const mailed = new Set(q("SELECT DISTINCT m.user_id FROM mail_imports m JOIN users u ON u.id = m.user_id WHERE u.org_id = ? AND m.status IN ('running', 'done')").all(orgId).map((m) => m.user_id));
  const people = q('SELECT * FROM users WHERE org_id = ? AND disabled = 0 ORDER BY name COLLATE NOCASE').all(orgId).map((u) => {
    // (Forms and Tasks are looked for once per person: someone brought over before those were, gets just them.)
    const was = carried?.get(u.id);
    if (was) return { ...was, id: u.id, name: u.name, email: u.username, status: 'done', carried: true, needs: { data: false, mail: false, forms: false, tasks: false, keep: false }, user: u };
    if (only && !only.emails.has(u.username.toLowerCase())) return { id: u.id, name: u.name, email: u.username, status: 'skipped', needs: { data: false, mail: false, forms: false, tasks: false, keep: false }, user: u };
    const data = again || !done.has(u.id), post = mail && !mailed.has(u.id);
    const f = !!forms && (data || !formsDone.has(u.id)), t = !!tasks && (data || !tasksDone.has(u.id)), k = !!keep && (data || !keepDone.has(u.id));
    return { id: u.id, name: u.name, email: u.username, status: data || post || f || t || k ? 'waiting' : 'skipped', needs: { data, mail: post, forms: f, tasks: t, keep: k }, user: u };
  });
  // (With nobody left to do, the run still looks for shared drives not brought yet.)
  const listed = { people: new Map(), drives: new Map() }; // what this run lists at Google, kept for its own count at the end
  const run = { status: 'running', started_at: Date.now(), finished_at: null, error: null, mail, mail_error: null, people, drives: null, drives_error: null, chat: null, chat_error: null, forms_error: null, groups: null, groups_error: null, tasks_error: null, keep_error: null, notes: [], stop: false };
  const view = { get status() { return run.status; }, get people() { return run.people.map(({ user: _u, needs: _n, ...p }) => p); },
    stop() { run.stop = true; tell(); },
    toJSON() { const o = { ...(only && { retry: true }), ...(nightly && { nightly: true }), by: req.user.id, again: asked, ...(resumed && { resumed }), status: run.status, stopping: run.stop && run.status === 'running', started_at: run.started_at, finished_at: run.finished_at, error: run.error, mail: run.mail, mail_error: run.mail_error, people: this.people, drives: run.drives, drives_error: run.drives_error, chat: run.chat, chat_error: run.chat_error, forms_error: run.forms_error, groups: run.groups, groups_error: run.groups_error, ...(run.photos && { photos: run.photos }), ...(run.profiles && { profiles: run.profiles }), ...(run.recovery && { recovery: run.recovery }), ...(run.aliases && { aliases: run.aliases }), ...(run.rooms && { rooms: run.rooms }), ...(run.links && { links: run.links }), ...(run.attached && { attached: run.attached }), ...(run.shortcuts && { shortcuts: run.shortcuts, outside: run.outside }), ...(run.verified && { verified: run.verified }), ...(run.verifying && { verifying: true }), tasks_error: run.tasks_error, keep_error: run.keep_error, ...(run.notes.length && { notes: run.notes }) }; if (run.status !== 'running') o.how = moveSummary(o); return o; } };
  runs.set(orgId, view);
  const admins = q('SELECT id FROM users WHERE org_id = ? AND is_admin = 1 AND disabled = 0').all(orgId).map((u) => u.id);
  const tell = () => {
    q('INSERT INTO google_runs (org_id, run, at) VALUES (?, ?, ?) ON CONFLICT(org_id) DO UPDATE SET run = excluded.run, at = excluded.at').run(orgId, JSON.stringify(view), Date.now());
    sendTo(admins, { type: 'migration-run' });
  };
  const importing = () => q("SELECT COUNT(*) AS n FROM mail_imports m JOIN users u ON u.id = m.user_id WHERE u.org_id = ? AND m.status = 'running'").get(orgId).n;
  const scopesHint = (e, scopes) => `${e.message} For this, the scopes to add are: ${scopes.join(', ')}`;
  (async () => {
    let mailOn = mail, formsOn = !!forms, tasksOn = !!tasks, keepOn = !!keep, sigOn = !!signatures, othersOn = !!others;
    // First the company's groups, so what is shared with a group at Google can be shared with it here.
    if (groups) {
      try { run.groups = await groups(req, sa); tell(); }
      catch (e) { run.groups_error = /Domain-wide delegation/.test(e.message) ? `Groups weren’t brought. ${scopesHint(e, [GROUPS_SCOPE])}` : `Groups weren’t brought: ${String(e.message || e).slice(0, 300)}`; }
    }
    // The company's meeting rooms (their own scope: without it the rest still comes).
    if (rooms) { try { const got = await rooms(req, sa); if (got.rooms) { run.rooms = got; tell(); } } catch (e) { if (/Domain-wide delegation/.test(e.message)) { run.notes.push(`Meeting rooms weren’t brought. ${scopesHint(e, [ROOMS_SCOPE])}`); tell(); } } }
    // What Google's directory says of people already here (title, department, phone, manager), where it is empty here.
    // And their other addresses there, as mail aliases here, so mail sent to those still reaches them.
    if (photos) {
      try {
        const dir = await directory();
        const n = fillProfiles(orgId, dir); if (n) { run.profiles = n; tell(); }
        const rec = fillRecovery(orgId, dir); if (rec) { run.recovery = rec; audit(req, 'user.update', { details: { from: 'Google', recovery_addresses: rec } }); tell(); }
        const a = bringAliases(req, dir); if (a) { run.aliases = a; tell(); }
      } catch { /* the rest still comes */ }
    }
    // Profile photos, for those who have none here yet.
    if (photos) { try { const n = await photos(req, sa, run.people); if (n) { run.photos = n; tell(); } } catch { /* the rest still comes */ } }
    // Everyone in turn. Then, once, whoever couldn't be read (Google answered with an error, or not at all) is
    // tried a second time by the run itself, a little later: nobody has to click again for a passing fault.
    for (let pass = 0; pass < 2 && !run.stop && !run.error; pass++) {
    if (pass) {
      const failed = run.people.filter((p) => p.status === 'error');
      // (and whoever was read, but had files Google wouldn't give: just their Drive again, which brings only what isn't here yet)
      const refused = run.people.filter((p) => p.status === 'done' && p.refused > 0);
      if (!failed.length && !refused.length) break;
      await pause(retryAfter);
      if (run.stop) break;
      for (const p of refused) {
        if (run.stop) break;
        try {
          const again2 = await bring(p.user, await tokenFor(sa, p.email, DATA_SCOPES.join(' ')), { calendar: false, contacts: false, drive: true, sayUnshared: true, seen: null }, () => {});
          const came = again2?.drive?.files || 0;
          if (!came) continue;
          const still = new Set([...(again2.drive.failed_names || []), ...(again2.drive.update_failed_names || []), ...(again2.drive.no_room_names || []), ...(again2.drive.update_no_room_names || [])]);
          Object.assign(p, { second_files: came, missing: Math.max(0, (p.missing || 0) - came), missing_names: (p.missing_names || []).filter((n) => still.has(n)) });
          audit(req, 'migration.google_bring', { target: p.email, details: { second_try: true, files: came } });
          tell();
        } catch { /* as it was: the next run tries them again */ }
      }
      if (!failed.length) break;
      for (const p of failed) { p.first_error = p.error; delete p.error; Object.assign(p, { status: 'waiting', second_try: true }); }
      tell();
    }
    for (const p of run.people) {
      if (run.stop) break; // asked to stop: whoever is waiting stays waiting, for the next run
      if (p.status !== 'waiting') continue;
      p.status = 'running'; tell();
      try {
        if (p.needs.data || (p.needs.forms && formsOn) || (p.needs.tasks && tasksOn) || (p.needs.keep && keepOn)) {
          // Their calendars, contacts and Drive; or, for someone who has those already, what that brought, to add to.
          const { from: _f, forms: _fo, tasks: _ta, ...before } = last.get(p.id) || {};
          const result = p.needs.data ? await bring(p.user, await tokenFor(sa, p.email, DATA_SCOPES.join(' ')), { calendar: true, contacts: true, drive: true, sayUnshared: true, seen: listed.people.set(p.email.toLowerCase(), {}).get(p.email.toLowerCase()), aclToken: await tokenFor(sa, p.email, CAL_SHARING_SCOPE).catch(() => null) }, (step) => { p.step = step; tell(); })
            : { ...before, ...(last.get(p.id)?.forms && { forms: last.get(p.id).forms }), ...(last.get(p.id)?.tasks && { tasks: last.get(p.id).tasks }) };
          // Their Google forms, with the responses they got (its own scopes: without them the rest still comes).
          if (formsOn && p.needs.forms) {
            p.step = 'forms'; tell();
            try {
              const got = await forms(p.user, await tokenFor(sa, p.email, FORMS_SCOPES.join(' ')));
              if (got.forms || got.new_responses) result.forms = got;
              result.forms_checked = true;
            } catch (e) {
              if (/Domain-wide delegation/.test(e.message)) { formsOn = false; run.forms_error = `Google Forms weren’t brought. ${scopesHint(e, FORMS_SCOPES.slice(1))}`; }
              else if (e.status === 403) { formsOn = false; run.forms_error = `Google Forms weren’t brought: ${String(e.message || e).slice(0, 300)} (the Google Forms API needs to be turned on in the service account’s project)`; }
              else p.forms_error = String(e.message || e).slice(0, 300);
            }
          }
          // Their Google Tasks lists (its own scope too).
          if (tasksOn && p.needs.tasks) {
            p.step = 'tasks'; tell();
            try {
              const got = await tasks(p.user, await tokenFor(sa, p.email, TASKS_SCOPE), listed.people.get(p.email.toLowerCase()) || listed.people.set(p.email.toLowerCase(), {}).get(p.email.toLowerCase()));
              if (got.tasks || got.ticked) result.tasks = got;
              result.tasks_checked = true;
            } catch (e) {
              if (/Domain-wide delegation/.test(e.message)) { tasksOn = false; run.tasks_error = `Google Tasks weren’t brought. ${scopesHint(e, [TASKS_SCOPE])}`; }
              else if (e.status === 403) { tasksOn = false; run.tasks_error = `Google Tasks weren’t brought: ${String(e.message || e).slice(0, 300)} (the Google Tasks API needs to be turned on in the service account’s project)`; }
              else p.tasks_error = String(e.message || e).slice(0, 300);
            }
          }
          // Their Google Keep notes (its own scope too).
          if (keepOn && p.needs.keep) {
            p.step = 'keep'; tell();
            try {
              const got = await keep(p.user, await tokenFor(sa, p.email, KEEP_SCOPE), listed.people.get(p.email.toLowerCase()) || listed.people.set(p.email.toLowerCase(), {}).get(p.email.toLowerCase()));
              if (got.added || got.updated || got.changed_here) result.notes = got;
              result.keep_checked = true;
            } catch (e) {
              if (/Domain-wide delegation/.test(e.message)) { keepOn = false; run.keep_error = `Google Keep notes weren’t brought. ${scopesHint(e, [KEEP_SCOPE])}`; }
              else if (e.status === 403) { keepOn = false; run.keep_error = `Google Keep notes weren’t brought: ${String(e.message || e).slice(0, 300)} (the Google Keep API needs to be turned on in the service account’s project)`; }
              else p.keep_error = String(e.message || e).slice(0, 300);
            }
          }
          // Their Gmail signatures (its own scope: without it, or with the Gmail API off, the rest still comes).
          if (sigOn && p.needs.data) {
            try {
              const t = await tokenFor(sa, p.email, MAIL_SETTINGS_SCOPE);
              const n = await signatures(p.user, t); if (n) result.signatures = n;
              // And their vacation responder, when it is on there.
              if (vacation && await vacation(p.user, t)) result.auto_reply = true;
              // And their automatic forwarding, when it is on there.
              const fwd = forwarding ? await forwarding(p.user, t) : null;
              if (fwd) result.forwarding = fwd;
              // And the colleagues who may read and answer their mail.
              const dels = delegates ? await delegates(p.user, t) : 0;
              if (dels) result.delegates = dels;
              // And their filters (those that can be said here).
              if (filters) { const got = await filters(p.user, t, mailOn ? () => tokenFor(sa, p.email, MAIL_SCOPE) : null); if (got.added || got.left_out || got.waiting) result.filters = got; }
            }
            catch (e) {
              if (/Domain-wide delegation/.test(e.message)) { sigOn = false; run.notes.push(`Email signatures, vacation replies and mail filters weren’t brought. ${scopesHint(e, [MAIL_SETTINGS_SCOPE])}`); }
              else if (e.status === 403) { sigOn = false; run.notes.push(`Email signatures, vacation replies and mail filters weren’t brought: ${String(e.message || e).slice(0, 300)} (the Gmail API needs to be turned on in the service account’s project)`); }
            }
          }
          // The people they have written to ("Other contacts"), for address suggestions (its own scope: without it the rest still comes).
          if (othersOn && p.needs.data) {
            try { const n = await others(p.user, await tokenFor(sa, p.email, OTHER_CONTACTS_SCOPE)); if (n) result.other_contacts = n; }
            catch (e) { if (/Domain-wide delegation/.test(e.message)) { othersOn = false; run.notes.push(`Other contacts (people written to, for address suggestions) weren’t brought. ${scopesHint(e, [OTHER_CONTACTS_SCOPE])}`); } }
          }
          // Someone whose calendars, contacts and Drive came before, visited only for Forms, Tasks or Keep: recorded only
          // when that found something or could be looked for at last (marked as carrying the earlier summary), not
          // again on every run as if all of it had been brought once more.
          const prev = last.get(p.id) || {};
          const same = (k) => JSON.stringify(result[k] ?? null) === JSON.stringify(prev[k] ?? null);
          if (p.needs.data || !['forms', 'tasks', 'notes', 'forms_checked', 'tasks_checked', 'keep_checked'].every(same)) {
            audit(req, 'takeout.restore', { target: p.email, details: { from: 'Google', ...result, ...(!p.needs.data && { carried: true }) } });
          }
          p.summary = broughtIn(result);
          const lost = (result.drive?.failed || 0) + (result.drive?.update_failed || 0) + (result.drive?.no_room || 0) + (result.drive?.update_no_room || 0);
          if (result.drive?.failed) p.refused = result.drive.failed;
          if (lost) Object.assign(p, { missing: lost, missing_names: [...(result.drive.failed_names || []), ...(result.drive.update_failed_names || []), ...(result.drive.no_room_names || []), ...(result.drive.update_no_room_names || [])] });
        }
        if (p.needs.mail && mailOn) {
          p.step = 'mail'; tell();
          try {
            for (let i = 0; i < 1800 && importing() >= MAIL_AT_ONCE; i++) await pause(2000); // a few mailboxes at a time
            const token = await tokenFor(sa, p.email, MAIL_SCOPE);
            await start(p.user, { host: IMAP_HOST(), port: 993, username: p.email, accessToken: token, renew: () => tokenFor(sa, p.email, MAIL_SCOPE) }); // (Google's access lasts an hour: signed in again as needed)
            p.mail = 'started';
          } catch (e) {
            // Gmail's scope not delegated: no mailbox will work, so say it once and carry on with the rest.
            if (/Domain-wide delegation/.test(e.message)) { mailOn = false; run.mail_error = scopesHint(e, [MAIL_SCOPE]); } else p.mail_error = String(e.message || e).slice(0, 300);
          }
        }
        Object.assign(p, { status: 'done', step: null });
      } catch (e) {
        // Not allowed for the domain at all: nobody will work, so stop and say what to set.
        if (/Domain-wide delegation/.test(e.message)) { p.status = 'waiting'; run.error = scopesHint(e, DATA_SCOPES); break; }
        Object.assign(p, { status: 'error', step: null, error: String(e.message || e).slice(0, 300) });
      }
      tell();
    }
    }
    // Then the company's shared drives (once everyone's account and own things are in, so their members are here).
    if (!run.error && !run.stop && drives) {
      try {
        await drives(req, sa, (list) => { run.drives = list.map((d) => ({ ...d })); tell(); }, () => run.stop, listed.drives);
        // A shared drive with files Google wouldn't give is gone through once more, a little later (as people are):
        // only what isn't here yet is downloaded, and what comes then is said on the drive's line.
        if (!run.stop && run.drives?.some((d) => d.refused > 0)) {
          await pause(retryAfter);
          const second = run.stop ? [] : await drives(req, sa, () => {}, () => run.stop, listed.drives, new Set(run.drives.filter((d) => d.refused > 0).map((d) => d.id))).catch(() => []);
          for (const d of run.drives) {
            const s = (second || []).find((x) => x.id === d.id);
            if (d.refused > 0 && s?.came) { Object.assign(d, { second_files: s.came, missing: s.missing || 0, missing_names: s.missing_names || [] }); audit(req, 'migration.google_bring', { target: `Shared drive: ${d.name}`, details: { second_try: true, files: s.came } }); }
          }
          tell();
        }
      }
      catch (e) { run.drives_error = /Domain-wide delegation/.test(e.message) ? scopesHint(e, [DATA_SCOPES[2]]) : `The shared drives couldn’t be listed: ${String(e.message || e).slice(0, 300)} (the Google administrator needs to be a super admin, with the Drive API turned on for the service account’s project)`; }
    }
    // And everyone's Google Chat history: spaces, group conversations and direct messages, once each.
    if (!run.error && !run.stop && chat) {
      try {
        const gids = new Map((await directory()).filter((x) => x.gid).map((x) => [`users/${x.gid}`, x.email]));
        const atGoogle = new Set(gids.values());
        const chatWith = { people: run.people.filter((x) => atGoogle.has(x.email.toLowerCase())).map((x) => ({ id: x.id, email: x.email })), gids,
          tokenOf: (email) => tokenFor(sa, email, CHAT_SCOPES.join(' ')), stopped: () => run.stop, onListed: (m) => { listed.chat = m; } };
        let again2 = null; // (the conversations Google wouldn't give, and who they were asked for as)
        await chat(req, { ...chatWith, onChange: (st) => { run.chat = st; tell(); }, onRefused: (names, emails) => { again2 = { names, emails }; } });
        // Conversations Google wouldn't give this time are tried once more, a little later (as people and drives are).
        if (!run.stop && run.chat?.refused > 0) {
          await pause(retryAfter);
          // (only those conversations, asked for as the people they were refused to — not everyone's Chat again)
          const { onListed: _l, ...rest } = chatWith;
          const second = run.stop ? null : await chat(req, again2 ? { ...rest, people: rest.people.filter((x) => again2.emails.has(x.email)), only: again2.names } : rest).catch(() => null);
          if (second) { run.chat = { ...run.chat, refused: second.refused || 0 }; tell(); } // (one that turned out empty, or left out, isn't refused any more)
          if (second?.spaces) {
            run.chat = { ...run.chat, second_spaces: second.spaces, second_messages: second.messages };
            audit(req, 'migration.google_bring', { target: 'Google Chat', details: { second_try: true, conversations: second.spaces, messages: second.messages } });
            tell();
          }
        }
      } catch (e) {
        run.chat_error = /Domain-wide delegation/.test(e.message) ? `Chat history wasn’t brought. ${scopesHint(e, CHAT_SCOPES)}`
          : `Chat history wasn’t brought: ${String(e.message || e).slice(0, 300)} (the Google Chat API needs to be turned on, and a Chat app configured, in the service account’s project)`;
      }
    }
    // Last: links to Google files in what was brought (chat, events, notes, tasks) now lead to the copies here.
    try { const n = attachGoogleFiles(orgId, run.people.map((x) => x.id).filter(Boolean)); if (n) run.attached = n; } catch (e) { console.error('[google move] attachments', e.message); }
    try { const n = makeGoogleShortcuts(orgId, run.people.map((x) => x.id).filter(Boolean)); if (n) run.shortcuts = n; } catch (e) { console.error('[google move] shortcuts', e.message); }
    try { const n = sharedOutside(orgId).length; if (n) run.outside = n; tellSharedOutside(orgId); } catch (e) { console.error('[google move] shared outside', e.message); }
    try { const n = relinkGoogle(orgId, run.people.map((x) => x.id).filter(Boolean), baseOf(req)); if (n) run.links = n; } catch (e) { console.error('[google move] links', e.message); }
    // A run that got to the end verifies itself: what is at Google is counted against what is here, and remembered.
    run.finished_at = Date.now();
    if (!run.stop && verify) {
      run.verifying = true; tell();
      try { await verify(orgId, { listed, reuse: only, directory }); const v = lastVerified(orgId); if (v && v.at >= run.finished_at) run.verified = { ok: v.ok, files: v.files, contacts: v.contacts, events: v.events, ...(v.tasks && { tasks: v.tasks }), ...(v.notes && { notes: v.notes }), drive_files: v.drive_files, short: v.short.slice(0, 20), ...(v.reused && { reused: v.reused }), ...(v.groups && { groups: v.groups }), ...(v.rooms && { rooms: v.rooms }), ...(v.chat && { chat: v.chat }), ...(v.mail && { mail: v.mail }), ...(v.cut && { cut: v.cut }), can_retry: v.short_emails.length > 0 || v.short_drives || !!v.short_groups || !!v.short_rooms || !!v.short_chat }; }
      catch (e) { console.error('[google move] verifying', e.message); }
    }
    run.verifying = false;
    run.status = run.stop ? 'stopped' : 'done'; tell();
    try { await onDone?.(JSON.parse(JSON.stringify(view))); } catch (e) { console.error('[google move]', e.message); }
  })();
  return view;
}

/** Turn "bring what is new from Google every night" on or off for the company (by an admin of it). */
export function setNightly(orgId, on, userId) {
  saved(orgId); // (connected first)
  q('UPDATE orgs SET g_nightly = ?, g_nightly_by = ? WHERE id = ?').run(on ? 1 : 0, on ? userId : null, orgId);
  return googleDomainOf(orgId);
}
/**
 * For each company that has it on: between 1 and 5 in the morning (the server's clock), once a night, everyone is
 * run again for what is new and changed at Google since, as the admin who turned it on (another admin if they are
 * gone). People new at Google aren't given accounts by this: that is done by an admin, who is shown their passwords.
 * → the companies a run was started for
 */
export function runNightly({ now = Date.now(), bring = bringEveryone } = {}) {
  const hour = new Date(now).getHours();
  if (hour < 1 || hour >= 5) return [];
  const started = [];
  for (const o of q('SELECT id, g_nightly_by, g_nightly_at FROM orgs WHERE g_nightly = 1 AND g_sa_key IS NOT NULL').all()) {
    if (o.g_nightly_at && now - o.g_nightly_at < 12 * 3600e3) continue; // done tonight
    const admin = q('SELECT * FROM users WHERE id = ? AND org_id = ? AND is_admin = 1 AND disabled = 0').get(o.g_nightly_by, o.id)
      || q('SELECT * FROM users WHERE org_id = ? AND is_admin = 1 AND disabled = 0 ORDER BY created_at').get(o.id);
    if (!admin) continue;
    try {
      const run = bring({ user: admin, ip: null }, { again: true, nightly: true, onDone: (done) => nightlyNote(o.id, done) });
      q('UPDATE orgs SET g_nightly_at = ? WHERE id = ?').run(now, o.id);
      audit({ user: admin, ip: null }, 'migration.google_bring', { target: `${run.people.filter((p) => p.status !== 'skipped').length} people`, details: { nightly: true } });
      started.push(o.id);
    } catch (e) { if (e.status !== 409) console.error('[google nightly]', e.message); } // (409: one is running already)
  }
  return started;
}
/**
 * After a nightly run: the company's admins are told when something couldn't be brought, or when people new at
 * Google have no account here yet (the nightly run doesn't make accounts), or when files didn't come (no room
 * for them here, or Google wouldn't give them). Nothing is sent when all went well.
 */
/** When a move an admin started has finished: they are told how it went, in the words of its card, with the next thing to do. */
export function finishedNote(userId, run) {
  if (run?.status !== 'done') return; // (stopped by them, or cut short: the card says so)
  const how = run.how || moveSummary(run);
  notify([userId], { kind: 'system', title: `The move from Google has finished: ${how.text}`.slice(0, 300), body: how.next, link: '/admin?tab=moving&ready=1', actor: null }); // (Ready to switch? opened: what is left)
}
export async function nightlyNote(orgId, run) {
  const problems = (run.people || []).filter((p) => p.status === 'error').length + (run.drives || []).filter((d) => d.status === 'error').length
    + ['error', 'mail_error', 'drives_error', 'chat_error', 'forms_error', 'groups_error', 'tasks_error', 'keep_error'].filter((k) => run[k]).length;
  let fresh = 0;
  try { fresh = directoryPlan(orgId, await directoryPeople(orgId)).counts.to_add; } catch { /* Google couldn't be asked: the problems alone */ }
  const miss = missingIn(run);
  const short = run.verified && !run.verified.ok ? run.verified.short : []; // (the run's own count of Google against here)
  if (!problems && !fresh && !miss.n && !short.length) return;
  const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  const said = [problems && n(problems, 'problem', 'problems'), fresh && `${n(fresh, 'person', 'people')} new at Google with no account here`, miss.n && `${n(miss.n, 'file', 'files')} that didn’t come`, short.length && `${short.length} short of what ${short.length === 1 ? 'it has' : 'they have'} at Google`].filter(Boolean).join(', ');
  notify(q('SELECT id FROM users WHERE org_id = ? AND is_admin = 1 AND disabled = 0').all(orgId).map((u) => u.id), { kind: 'system', title: `Last night’s move from Google: ${said}`,
    body: `${problems ? 'Admin → Moving here shows what couldn’t be brought, and Download report (.csv) lists it. ' : ''}${fresh ? 'Move the whole company here makes their accounts and shows their passwords. ' : ''}${miss.n ? `Still at Google: ${miss.names.slice(0, 5).join(', ')}${miss.n > Math.min(5, miss.names.length) ? '…' : ''}. If there was no room here, give more storage (Admin → Storage): tonight’s run tries again. ` : ''}${short.length ? `Counted against Google after the run, short: ${short.slice(0, 5).join('; ')}${short.length > 5 ? '…' : ''}.` : ''}`.trim(), link: '/admin?tab=moving&ready=1', actor: null });
}
/**
 * Proof that it arrived: for each person at Google with an account here, the files they own in Google Drive and
 * their contacts are listed again (as them; nothing is downloaded) and held against what was brought here.
 * The shared drives' files likewise (drives: [{ name, files: { google, here, missing }, ok } | { name, error }]).
 * → { ok, checked_at, drives, people: [{ name, email, files: { google, here, missing: [names] }, contacts: { google, here }, ok } | { name, email, error }] }
 */
// How far a count against Google has got, while it is going: company → { done, total } people (shown on the card).
const counting = new Map();
export const countingNow = (orgId) => { const c = counting.get(orgId); return c ? { done: c.done, total: c.total, ...(c.stop && { stopping: true }) } : null; };
/** Stop a count that is going: it ends after the people it is on, and saves nothing. False when none is going. */
export function stopCounting(orgId) { const c = counting.get(orgId); if (c) c.stop = true; return !!c; }
export async function verifyMove(orgId, opts = {}) {
  try { return await verifyEveryone(orgId, opts); } finally { counting.delete(orgId); }
}
async function verifyEveryone(orgId, { listed = null, reuse = null, directory = null } = {}) {
  // (reuse: { emails: Set, drives: bool } after a retry of just those — everyone else, found complete by the last
  // verification, keeps the counts it remembered instead of being listed at Google again)
  const before = reuse ? lastVerified(orgId) : null;
  let reused = 0;
  // (listed: what a run that just finished already listed at Google — people: email → { files, contacts }, drives: id → files —
  // so those aren't asked for a second time)
  const sa = saved(orgId);
  const dir = await (directory ? directory() : directoryPeople(orgId)), cut = dir.cut || 0; // (cut: Google lists more people than are read — then not everything can be said to be here)
  const at = dir.filter((p) => !p.suspended); // (everyone the directory gave: no cap of its own)
  const tally = { done: 0, total: at.length, stop: false };
  counting.set(orgId, tally);
  const people = [], domains = companyDomains(orgId);
  for (let i = 0; i < at.length; i += 4) {
    if (tally.stop) throw fail(`The count was stopped after ${tally.done} of ${tally.total} ${tally.total === 1 ? 'person' : 'people'}; nothing of it was kept.`);
    people.push(...(await Promise.all(at.slice(i, i + 4).map(async (p) => {
      const u = q('SELECT id, name FROM users WHERE org_id = ? AND username = ? COLLATE NOCASE AND disabled = 0').get(orgId, p.email);
      if (!u) return domains.size && !domains.has(String(p.email).split('@')[1]?.toLowerCase()) ? null : { name: p.name, email: p.email, error: 'No account here yet' }; // (someone of another domain isn't moved)
      const was = reuse && !reuse.emails.has(p.email.toLowerCase()) && before?.per?.[p.email.toLowerCase()];
      if (was) { reused++; return { name: u.name, email: p.email, files: { google: was[0], here: was[0], missing: [] }, contacts: { google: was[1], here: was[1] }, events: { google: was[2], here: was[2] }, ...(was[3] != null && { tasks: { google: was[3], here: was[3] } }), ...(was[4] != null && { notes: { google: was[4], here: was[4] } }), ok: true, reused: true }; }
      try {
        const had0 = listed?.people.get(p.email.toLowerCase());
        const token = had0?.files && had0?.contacts && had0?.events ? null : await tokenFor(sa, p.email, DATA_SCOPES.join(' '));
        const files = had0?.files || (await googleDriveItems(token)).filter((x) => !x.dir && x.gid).map((x) => ({ gid: x.gid, name: x.path.split('/').pop() }));
        const got = new Set(q('SELECT gid FROM google_files_brought WHERE user_id = ?').all(u.id).map((r) => r.gid));
        const lost = files.filter((x) => !got.has(x.gid));
        const cards = had0?.contacts || (await googleContacts(token)).filter((c) => c.resourceName && personToVcard(c)).map((c) => String(c.resourceName));
        const had = new Set(q('SELECT gid FROM google_contacts_brought WHERE user_id = ?').all(u.id).map((r) => r.gid));
        const contactsHere = cards.filter((g) => had.has(g)).length;
        // Their calendars: the events of the calendars they own (a series once), against what is in their calendar here.
        const uids = had0?.events || eventsAtGoogle(await googleCalendars(token));
        const eventsGot = eventsHere(u, uids);
        // Their Google Tasks, when the move may read them (its own scope: left out of the count when Google refuses).
        let taskIds = had0?.tasks || null;
        if (!taskIds) try { taskIds = tasksAtGoogle(await googleTaskLists(await tokenFor(sa, p.email, TASKS_SCOPE))); } catch { taskIds = null; }
        const tasksGot = taskIds && new Set(q('SELECT gid FROM google_tasks_brought WHERE user_id = ?').all(u.id).map((r) => r.gid));
        const tasksHere = taskIds ? taskIds.filter((g) => tasksGot.has(g)).length : 0;
        // Their Google Keep notes likewise (its own scope and API: left out of the count when Google refuses).
        let notes = null;
        try { notes = await keepCount({ id: u.id, username: p.email, org_id: orgId }, had0?.notes ? null : await tokenFor(sa, p.email, KEEP_SCOPE), had0?.notes || null); } catch { notes = null; }
        return { name: u.name, email: p.email, files: { google: files.length, here: files.length - lost.length, missing: lost.slice(0, 5).map((x) => x.name) }, ...(notes && { notes }),
          contacts: { google: cards.length, here: contactsHere }, events: { google: uids.length, here: eventsGot }, ...(taskIds && { tasks: { google: taskIds.length, here: tasksHere } }),
          ok: !lost.length && contactsHere === cards.length && eventsGot === uids.length && (!taskIds || tasksHere === taskIds.length) && (!notes || notes.here === notes.google) };
      } catch (e) { return { name: u.name, email: p.email, error: String(e.message || e).slice(0, 200) }; }
    }).map((one) => one.finally(() => { tally.done++; })))).filter(Boolean));
  }
  if (tally.stop) throw fail(`The count was stopped after ${tally.done} of ${tally.total} ${tally.total === 1 ? 'person' : 'people'}; nothing of it was kept.`);
  // Their mail: not counted at Google a second time. Each person's latest import from Gmail recorded how many
  // messages it found there and how many it dealt with (copied, or already here); one that stopped, or dealt with
  // fewer than it found, is short. Left out for someone whose mail wasn't brought, or is being brought right now.
  for (const p of people) {
    if (p.error) continue;
    const m = q('SELECT m.status, m.total, m.copied, m.skipped, m.error FROM mail_imports m JOIN users u ON u.id = m.user_id WHERE u.org_id = ? AND u.username = ? COLLATE NOCASE AND m.host = ? ORDER BY m.started_at DESC LIMIT 1').get(orgId, p.email, IMAP_HOST());
    if (!m || m.status === 'running') continue;
    const here = Math.min(m.total, m.copied + m.skipped);
    p.mail = { google: m.total, here, ...(m.status === 'failed' && { error: String(m.error || 'The mail import stopped').slice(0, 200) }) };
    if (p.mail.error || here < m.total) p.ok = false;
  }
  // The shared drives the same way: each one's files, listed as one of its members, against what was brought of it.
  const drives = [];
  if (reuse && !reuse.drives && before?.per_drives) for (const d of before.per_drives) { reused++; drives.push({ name: d.name, files: { google: d.n, here: d.n, missing: [] }, ok: true, reused: true }); }
  else try {
    const adminToken = await tokenFor(sa, sa.admin, DATA_SCOPES[2]);
    for (const d of (await googleSharedDrives(adminToken)).slice(0, 100)) {
      let items = listed?.drives.get(d.id) || null, why = null, members = null;
      try { members = await googleDriveMembers(adminToken, d.id); } catch (e) { why = e; }
      if (!items && members) try {
        for (const m of [...members].sort((a, b) => Number(b.manager) - Number(a.manager)).slice(0, 5)) {
          try { items = (await googleDriveItems(await tokenFor(sa, m.email, DATA_SCOPES[2]), { drive: d.id })).filter((x) => !x.dir && x.gid).map((x) => ({ gid: x.gid, name: x.path.split('/').pop() })); break; } catch (e) { why = e; }
        }
      } catch (e) { why = e; }
      if (!items) { drives.push({ name: d.name, error: String(why?.message || 'None of its members could read it').slice(0, 200) }); continue; }
      const files = items;
      const got = new Set(q('SELECT gid FROM google_drive_files_brought WHERE org_id = ? AND drive_id = ?').all(orgId, d.id).map((r) => r.gid));
      const lost = files.filter((x) => !got.has(x.gid));
      // Who can open it: its members at Google who have an account here, against who has the drive here (its owner
      // here, and the people it is shared with by name). Left out when the drive isn't here or its members can't be read.
      const root = q('SELECT f.id, f.owner_id FROM google_drives_brought b JOIN files f ON f.id = b.file_id WHERE b.org_id = ? AND b.drive_id = ? AND f.trashed = 0').get(orgId, d.id);
      let who = null;
      if (root && members) {
        const accounts = new Map(q('SELECT id, username FROM users WHERE org_id = ? AND disabled = 0').all(orgId).map((u) => [u.username.toLowerCase(), u.id]));
        const at = [...new Set(members.map((m) => m.email))].filter((e) => accounts.has(e));
        const out = at.filter((e) => accounts.get(e) !== root.owner_id && !q('SELECT 1 FROM shares WHERE file_id = ? AND user_id = ? AND direct_role IS NOT NULL').get(root.id, accounts.get(e)));
        who = { google: at.length, here: at.length - out.length, missing: out.slice(0, 5) };
      }
      drives.push({ name: d.name, files: { google: files.length, here: files.length - lost.length, missing: lost.slice(0, 5).map((x) => x.name) }, ...(who && { members: who }), ok: !lost.length && (!who || who.here === who.google) });
    }
  } catch { /* the shared drives can't be listed: the people alone */ }
  // The company's groups: each one at Google against the group made (or found) for it here. Left out when Google
  // won't list the groups (their own scope).
  let groups = null;
  if (reuse && !reuse.groups && before?.groups) { groups = { google: before.groups[1], here: before.groups[0], missing: [], ...(before.group_members && { members: { google: before.group_members[1], here: before.group_members[0], missing: [] } }) }; }
  else try {
    const get = groupsGet(await tokenFor(sa, sa.admin, GROUPS_SCOPE));
    const at = await googleGroupList(get);
    const lost = at.filter((g) => !groupFromGoogle(orgId, g.email));
    groups = { google: at.length, here: at.length - lost.length, missing: lost.slice(0, 5).map((g) => g.name) };
    // Who is in them: each group's members at Google who have an account here, against the group's members here
    // (the first 300 groups that are here).
    const accounts = new Map(q('SELECT id, username FROM users WHERE org_id = ? AND disabled = 0').all(orgId).map((u) => [u.username.toLowerCase(), u.id]));
    const members = { google: 0, here: 0, missing: [] };
    for (const g of at.filter((x) => groupFromGoogle(orgId, x.email)).slice(0, 300)) {
      const id = groupFromGoogle(orgId, g.email);
      const inIt = new Set(q('SELECT user_id FROM group_members WHERE group_id = ?').all(id).map((r) => r.user_id));
      for (const e of new Set(await googleGroupMembers(get, g.id))) {
        if (!accounts.has(e)) continue; // (no account here: nobody to put in the group)
        members.google++;
        if (inIt.has(accounts.get(e))) members.here++; else if (members.missing.length < 5) members.missing.push(`${e} in ${g.name}`);
      }
    }
    groups.members = members;
  } catch { groups = null; }
  const groupsOk = !groups || (groups.here === groups.google && (!groups.members || groups.members.here === groups.members.google));
  const groupsSay = !groups || groupsOk ? '' : [groups.here < groups.google && `${groups.here} of ${groups.google}: ${groups.missing.join(', ')}${groups.google - groups.here > groups.missing.length ? '…' : ''} not here`,
    groups.members && groups.members.here < groups.members.google && `${groups.members.here} of ${groups.members.google} members: ${groups.members.missing.join(', ')}${groups.members.google - groups.members.here > groups.members.missing.length ? '…' : ''} not in it here`].filter(Boolean).join('; ');
  // The rooms to book: each one named at Google against a room of that name here. Left out when Google won't list them.
  let rooms = null;
  if (reuse && !reuse.rooms && before?.rooms) rooms = { google: before.rooms[1], here: before.rooms[0], missing: [] };
  else try {
    const names = [...new Set((await googleRooms(await tokenFor(sa, sa.admin, ROOMS_SCOPE))).map(roomName).filter(Boolean).map((x) => x.toLowerCase()))];
    const lost = names.filter((x) => !q('SELECT 1 FROM rooms WHERE org_id = ? AND lower(name) = ?').get(orgId, x));
    rooms = { google: names.length, here: names.length - lost.length, missing: lost.slice(0, 5) };
  } catch { rooms = null; }
  const roomsOk = !rooms || rooms.here === rooms.google;
  // Google Chat: the conversations people are in there (without those deliberately left out) against the ones brought.
  // Left out when Google won't list anyone's (the Chat API is off, or its scopes aren't allowed).
  let chat = null;
  if (reuse && !reuse.chat && before?.chat) chat = { google: before.chat[1], here: before.chat[0], missing: [] };
  else try {
    chat = await chatCount(orgId, people.filter((p) => !p.error).map((p) => p.email), (email) => tokenFor(sa, email, CHAT_SCOPES.join(' ')), listed?.chat || null);
  } catch { chat = null; }
  const chatOk = !chat || chat.here === chat.google;
  const out = { ok: people.every((p) => p.ok) && drives.every((d) => d.ok) && groupsOk && roomsOk && chatOk && !cut, checked_at: Date.now(), people, drives, ...(cut && { cut }), ...(groups && { groups }), ...(rooms && { rooms }), ...(chat && { chat }) };
  // Remembered (for Ready to switch? and the report): the totals, and who is short of what.
  const of = (x) => x.error || [x.files.here < x.files.google && `${x.files.here} of ${x.files.google} files`, x.contacts && x.contacts.here < x.contacts.google && `${x.contacts.here} of ${x.contacts.google} contacts`, x.events && x.events.here < x.events.google && `${x.events.here} of ${x.events.google} events`, x.tasks && x.tasks.here < x.tasks.google && `${x.tasks.here} of ${x.tasks.google} tasks`, x.notes && x.notes.here < x.notes.google && `${x.notes.here} of ${x.notes.google} notes`, x.mail && (x.mail.error || x.mail.here < x.mail.google) && `${x.mail.here} of ${x.mail.google} messages${x.mail.error ? ` (the mail import stopped: ${x.mail.error})` : ''}`, x.members && x.members.here < x.members.google && `${x.members.here} of ${x.members.google} members: ${x.members.missing.join(', ')}${x.members.google - x.members.here > x.members.missing.length ? '…' : ''} without it here`].filter(Boolean).join(', ');
  const sum = (l, part, k) => l.filter((x) => !x.error).reduce((a, x) => a + (x[part]?.[k] || 0), 0);
  q('UPDATE orgs SET g_verified = ? WHERE id = ?').run(JSON.stringify({ at: out.checked_at, ok: out.ok, ...(cut && { cut }), files: [sum(people, 'files', 'here'), sum(people, 'files', 'google')], contacts: [sum(people, 'contacts', 'here'), sum(people, 'contacts', 'google')], events: [sum(people, 'events', 'here'), sum(people, 'events', 'google')], ...(people.some((x) => x.tasks) && { tasks: [sum(people, 'tasks', 'here'), sum(people, 'tasks', 'google')] }), ...(people.some((x) => x.notes) && { notes: [sum(people, 'notes', 'here'), sum(people, 'notes', 'google')] }),
    drive_files: [sum(drives, 'files', 'here'), sum(drives, 'files', 'google')], short: [...[...people, ...drives].filter((x) => !x.ok).slice(0, 50).map((x) => `${x.name} (${of(x)})`), ...(groupsOk ? [] : [`Groups (${groupsSay})`]), ...(roomsOk ? [] : [`Rooms (${rooms.here} of ${rooms.google}: ${rooms.missing.join(', ')}${rooms.google - rooms.here > rooms.missing.length ? '…' : ''} not here)`]), ...(chatOk ? [] : [`Chat (${chat.here} of ${chat.google} conversations: ${chat.missing.join(', ')}${chat.google - chat.here > chat.missing.length ? '…' : ''} not here)`]), ...(cut ? [`Google’s directory (it lists more than ${cut} people; only the first ${cut} were read)`] : [])],
    ...(rooms && { rooms: [rooms.here, rooms.google] }), short_rooms: !roomsOk, ...(chat && { chat: [chat.here, chat.google] }), short_chat: !chatOk,
    ...(people.some((x) => x.mail) && { mail: [sum(people, 'mail', 'here'), sum(people, 'mail', 'google')] }), short_mail: people.some((x) => x.mail && (x.mail.error || x.mail.here < x.mail.google)),
    ...(groups && { groups: [groups.here, groups.google] }), ...(groups?.members && { group_members: [groups.members.here, groups.members.google] }), short_groups: !groupsOk,
    // (who to bring again for Retry what's missing: the people short with an account here, and whether a shared drive is)
    // (what was found complete, to be kept by a retry of the others: email → [files, contacts, events]; drives: [{ name, n }])
    per: Object.fromEntries(people.filter((x) => x.ok).slice(0, 10000).map((x) => [x.email.toLowerCase(), [x.files.google, x.contacts.google, x.events.google, x.tasks ? x.tasks.google : null, x.notes ? x.notes.google : null]])), per_drives: drives.filter((d) => d.ok).map((d) => ({ name: d.name, n: d.files.google })),
    ...(reused && { reused }), people_counted: people.length, short_emails: people.filter((x) => !x.ok && x.files).slice(0, 5000).map((x) => x.email.toLowerCase()), short_drives: drives.some((d) => !d.ok) }), orgId);
  return out;
}
/**
 * The files Google wouldn't give in a run, across people and shared drives (the next run tries them again).
 * → { n, names: ['file (whose)'] } (up to three names for each person or drive)
 */
export const missingIn = (run) => {
  const names = []; let n = 0;
  for (const x of [...(run.people || []), ...(run.drives || [])]) if (x.missing) { n += x.missing; for (const f of x.missing_names || []) names.push(`${f} (${x.name})`); }
  return { n, names };
};
const problemsIn = (run) => (run.people || []).filter((p) => p.status === 'error').length + (run.drives || []).filter((d) => d.status === 'error').length
  + ['error', 'mail_error', 'drives_error', 'chat_error', 'forms_error', 'groups_error', 'tasks_error', 'keep_error'].filter((k) => run[k]).length + (run.notes || []).length;
/** Is mail for this domain delivered to this server (its MX record)? */
const mxHere = async (domain) => {
  const { recordsFor, checkRecord } = await import('../routes/mailAdmin.js');
  const rec = recordsFor(domain).find((r) => r.type === 'MX');
  return !!rec && (await checkRecord(rec)).ok;
};
/**
 * What is left before the company stops using Google and works here: [{ key, label, ok, skipped?, detail }], in
 * the order to do them. `mx(domain)` says whether a domain's mail is delivered here (for tests).
 */
export async function switchChecklist(orgId, { mail = mailEnabled(), mx = mxHere, now = Date.now() } = {}) {
  saved(orgId);
  const steps = [], n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  try {
    const plan = directoryPlan(orgId, await directoryPeople(orgId)), c = plan.counts;
    // More people at Google than are read: nobody past the limit is moved or counted, so the switch isn't ready.
    if (c.cut) steps.push({ key: 'directory', label: 'Everyone at Google was read', ok: false, detail: `Google lists more than ${c.cut} people, and only the first ${c.cut} (by address) are read: the rest are not moved, and not counted here. Set GOOGLE_MAX_PEOPLE higher on the server and start it again` });
    steps.push({ key: 'accounts', label: 'Everyone at Google has an account here', ok: c.to_add === 0, detail: c.to_add ? `${n(c.to_add, 'person', 'people')} at Google ${c.to_add === 1 ? 'has' : 'have'} no account here yet: Move the whole company here makes them` : `All ${c.here} at Google` });
    // Suspended accounts aren't moved (Google lets nobody read as them): said, so what they hold isn't lost unnoticed.
    const gone = plan.people.filter((p) => p.suspended && !p.here);
    if (gone.length) steps.push({ key: 'suspended', label: 'Suspended accounts at Google aren’t moved', ok: false, skipped: true,
      detail: `${n(gone.length, 'account', 'accounts')} (${gone.slice(0, 5).map((p) => p.email).join(', ')}${gone.length > 5 ? ` and ${gone.length - 5} more` : ''}): Google lets nobody read a suspended account, so ${gone.length === 1 ? 'its' : 'their'} own files, calendar and mail stay at Google. To keep them, transfer the files to someone else at Google or un-suspend the account, then run the move again. What they shared with colleagues has come, as copies` });
    // Someone suspended at Google after their account here was made (they left, say) can still sign in here: said,
    // with their ids, so they can be suspended here too in one go (what they have here stays, as for anyone suspended).
    const on = q('SELECT id, lower(username) AS e, is_super FROM users WHERE org_id = ? AND disabled = 0').all(orgId);
    const active = new Map(on.filter((u) => !u.is_super).map((u) => [u.e, u.id])), anyone = new Map(on.map((u) => [u.e, u.id]));
    const left = plan.people.filter((p) => p.suspended && active.has(p.email));
    // (and whose manager, by Google's directory, is here and still on: their files can go to them, as Google's transfer does)
    const heirs = Object.fromEntries(left.filter((p) => anyone.has(p.manager) && !left.some((x) => x.email === p.manager)).map((p) => [active.get(p.email), anyone.get(p.manager)]));
    if (left.length) steps.push({ key: 'left', label: 'People suspended at Google are suspended here too', ok: false, ids: left.map((p) => active.get(p.email)), heirs,
      detail: `${n(left.length, 'person is', 'people are')} suspended at Google but can still sign in here (${left.slice(0, 5).map((p) => p.email).join(', ')}${left.length > 5 ? ` and ${left.length - 5} more` : ''}): Suspend them here too keeps what they have here, as for anyone suspended` });
  } catch (e) { steps.push({ key: 'accounts', label: 'Everyone at Google has an account here', ok: false, detail: String(e.message || e).slice(0, 300) }); }
  // Accounts made for people who haven't chosen a password of their own yet: until they do, they can't sign in
  // without the password the admin was shown (Sign-in links gives each a link to choose theirs).
  const waiting = waitingForPassword(orgId);
  if (waiting.length) steps.push({ key: 'passwords', label: 'Everyone has chosen their own password', ok: false, detail: `${n(waiting.length, 'person hasn’t', 'people haven’t')} yet (${waiting.slice(0, 3).map((u) => u.name).join(', ')}${waiting.length > 3 ? '…' : ''}): Sign-in links gives each a link to choose theirs` });
  const run = JSON.parse(JSON.stringify(latestRun(orgId) || null)); // (as it is shown: a run in memory answers through toJSON)
  if (!run || run.status !== 'done') steps.push({ key: 'run', label: 'Everything was brought over', ok: false, detail: !run ? 'Nothing has been brought over yet' : run.status === 'running' ? 'A run is going on now' : 'The last run didn’t finish' });
  else {
    const bad = problemsIn(run), waiting = (run.people || []).filter((p) => p.status === 'waiting').length;
    steps.push({ key: 'run', label: 'Everything was brought over', ok: !bad && !waiting, at: run.finished_at, detail: bad ? `${n(bad, 'thing', 'things')} couldn’t be brought in the last run: Download report (.csv) lists ${bad === 1 ? 'it' : 'them'}` : waiting ? `${n(waiting, 'person', 'people')} still to do` : 'The last run had no problems' });
    const miss = missingIn(run); // (Google wouldn't give them, or there was no room for them here)
    if (miss.n) steps.push({ key: 'missing', label: 'Every file came from Google', ok: false, at: run.finished_at, detail: `${n(miss.n, 'file', 'files')} didn’t come from Google in the last run (${miss.names.slice(0, 5).join(', ')}${miss.n > Math.min(5, miss.names.length) ? '…' : ''}): Bring what’s new since tries ${miss.n === 1 ? 'it' : 'them'} again (the report says why ${miss.n === 1 ? 'it' : 'each'} didn’t come)` });
    // Chat conversations Google wouldn't give, even on the run's own second try.
    if (run.chat?.refused > 0) steps.push({ key: 'chat', label: 'Every Chat conversation came from Google', ok: false, at: run.finished_at, detail: `${n(run.chat.refused, 'conversation', 'conversations')} in Google Chat couldn’t be read in the last run, even on its second try: Bring what’s new since tries ${run.chat.refused === 1 ? 'it' : 'them'} again` });
    // Forms, Tasks or Keep notes no run could look for yet (their scope wasn't delegated): who, and the scope to add.
    const look = stillToLook(orgId);
    if (look) {
      const kinds = [['forms', 'Google Forms'], ['tasks', 'Google Tasks'], ['keep', 'Google Keep notes']].filter(([k]) => look[k]).map(([k, label]) => { const x = look[k]; return `${label} for ${n(x.count, 'person', 'people')} (${x.names.slice(0, 3).join(', ')}${x.count > 3 ? '…' : ''}; scope ${x.scope})`; });
      steps.push({ key: 'looked', label: 'Everyone’s Forms, Tasks and Keep notes were looked for', ok: false, detail: `Not yet: ${kinds.join('; ')}. Add ${kinds.length === 1 && !look.forms ? 'the scope' : 'the scopes'} to the service account’s domain-wide delegation in Google’s Admin console, then Still to look for → Look again` });
    }
    const fresh = now - (run.finished_at || 0) < 24 * 3600e3;
    // The last Verify the move: proof that it arrived, if it was made after the last run.
    const v = lastVerified(orgId), day = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
    const counted = v && `${v.files[0]} of ${n(v.files[1], 'file', 'files')}, ${v.contacts[0]} of ${n(v.contacts[1], 'contact', 'contacts')}${v.events ? `, ${v.events[0]} of ${n(v.events[1], 'event', 'events')}` : ''}${v.tasks ? `, ${v.tasks[0]} of ${n(v.tasks[1], 'task', 'tasks')}` : ''}${v.notes ? `, ${v.notes[0]} of ${n(v.notes[1], 'note', 'notes')}` : ''}${v.drive_files[1] ? `, ${v.drive_files[0]} of ${n(v.drive_files[1], 'file', 'files')} in shared drives` : ''}${v.groups ? `, ${v.groups[0]} of ${n(v.groups[1], 'group', 'groups')}` : ''}${v.rooms ? `, ${v.rooms[0]} of ${n(v.rooms[1], 'room', 'rooms')}` : ''}${v.chat ? `, ${v.chat[0]} of ${n(v.chat[1], 'Chat conversation', 'Chat conversations')}` : ''}${v.mail ? `, ${v.mail[0]} of ${n(v.mail[1], 'message', 'messages')} of mail` : ''}`;
    // (what to do about it: Retry what's missing when the short things can be brought again just by themselves)
    const retryable = v && (v.short_emails?.length > 0 || v.short_drives || v.short_groups || v.short_rooms || v.short_chat);
    const verifiedStep = !v ? { ok: false, skipped: true, detail: 'Not verified yet: Verify the move counts what is at Google against what is here' }
      : v.at < (run.finished_at || 0) ? { ok: false, skipped: true, at: v.at, detail: `Verified ${day(v.at)} UTC, before the last run: Verify the move again` }
        : v.ok ? { ok: true, at: v.at, detail: `Verified ${day(v.at)} UTC: everything at Google is here (${counted})` }
          : { ok: false, at: v.at, detail: `Verified ${day(v.at)} UTC: ${n(v.short.length, 'is', 'are')} short (${v.short.slice(0, 5).join('; ')}${v.short.length > 5 ? '…' : ''}). ${retryable ? 'Retry what’s missing brings just that again, and counts again by itself' : 'Bring what’s new since, then Verify the move again'}` };
    steps.push({ key: 'fresh', label: 'What changed at Google lately is here too', ok: fresh, at: run.finished_at, detail: fresh ? 'Brought within the last day' : 'The last run was more than a day ago: Bring what’s new since, just before you switch' });
    steps.push({ key: 'verified', label: 'Verified against Google', ...verifiedStep });
  }
  const people = q('SELECT id, name, last_active FROM users WHERE org_id = ? AND disabled = 0 ORDER BY name COLLATE NOCASE').all(orgId);
  if (!mail) steps.push({ key: 'mail', label: 'Everyone’s Gmail was copied', ok: false, skipped: true, detail: 'Mail isn’t set up on this server, so mail stays at Google' });
  else {
    const done = new Set(q("SELECT DISTINCT m.user_id FROM mail_imports m JOIN users u ON u.id = m.user_id WHERE u.org_id = ? AND m.status = 'done'").all(orgId).map((m) => m.user_id));
    const going = q("SELECT COUNT(DISTINCT m.user_id) AS n FROM mail_imports m JOIN users u ON u.id = m.user_id WHERE u.org_id = ? AND m.status = 'running'").get(orgId).n;
    const have = people.filter((p) => done.has(p.id)).length;
    // (whose latest import from Gmail stopped part-way: named, with what starts it again)
    const stopped = q(`SELECT u.name FROM mail_imports m JOIN users u ON u.id = m.user_id WHERE u.org_id = ? AND u.disabled = 0 AND m.status = 'failed' AND m.host = ?
                       AND m.started_at = (SELECT MAX(started_at) FROM mail_imports x WHERE x.user_id = m.user_id) ORDER BY u.name COLLATE NOCASE`).all(orgId, IMAP_HOST()).map((r) => r.name);
    steps.push({ key: 'mail', label: 'Everyone’s Gmail was copied', ok: have === people.length && !stopped.length, detail: `${have} of ${n(people.length, 'mailbox', 'mailboxes')} copied${going ? `, ${going} copying now` : ''}${stopped.length ? `; ${n(stopped.length, 'import', 'imports')} stopped part-way (${stopped.slice(0, 5).join(', ')}${stopped.length > 5 ? '…' : ''}): Bring what’s new since starts ${stopped.length === 1 ? 'it' : 'them'} again` : ''}` });
    for (const d of q('SELECT name FROM domains WHERE org_id = ? ORDER BY name').all(orgId)) {
      let here = false;
      try { here = await mx(d.name); } catch { /* couldn't be looked up */ }
      steps.push({ key: `mx:${d.name}`, label: `New mail for ${d.name} arrives here`, ok: here, detail: here ? 'Its MX record points to this server' : 'Its MX record still points elsewhere: change it last, when the rest is done (Admin → Email shows the records)' });
    }
  }
  // Once the switch-over day has come: who has been here since it began (the rest named, to remind).
  const notYet = notHereSince(orgId, now);
  if (notYet) {
    const { day, people: not } = notYet;
    const lately = nudgedSince(orgId, now - 864e5), told = not.filter((p) => lately.has(p.id)).length;
    steps.push({ key: 'signedin', label: 'People have signed in here since the switch-over day began', ok: !not.length, ids: not.map((p) => p.id),
      contacts: not.map((p) => `${p.name} <${p.username}>${p.recovery_email ? ` (home: ${p.recovery_email})` : ''}`), // (to ask them directly)
      detail: `${people.length - not.length} of ${n(people.length, 'person', 'people')} since ${day}${not.length ? `; not yet: ${not.slice(0, 5).map((p) => p.name).join(', ')}${not.length > 5 ? '…' : ''}${told ? ` (${told === not.length ? (told === 1 ? 'reminded' : 'all reminded') : `${told} reminded`} in the last day)` : ''}` : ''}` });
  } else {
    const been = people.filter((p) => p.last_active).length;
    steps.push({ key: 'signedin', label: 'People have signed in here', ok: been === people.length, detail: `${been} of ${n(people.length, 'person', 'people')} so far` });
  }
  return steps;
}
/**
 * Once the switch-over day has come (by the server's clock): the company's active people who haven't been here since
 * it began, by name. → { day, people: [{ id, name }] }, or null before the day (or with none picked).
 */
export function notHereSince(orgId, now = Date.now()) {
  const day = q('SELECT g_switch_day FROM orgs WHERE id = ?').get(orgId)?.g_switch_day;
  const since = day ? Date.parse(`${day}T00:00:00`) : NaN;
  if (!(since <= now)) return null;
  return { day, people: q('SELECT id, name, username, recovery_email FROM users WHERE org_id = ? AND disabled = 0 AND (last_active IS NULL OR last_active < ?) ORDER BY name COLLATE NOCASE').all(orgId, since) };
}
const someNames = (people, most = 5) => `${people.slice(0, most).map((p) => p.name).join(', ')}${people.length > most ? ` and ${people.length - most} more` : ''}`;
/**
 * A run cut short by a server restart is picked up again by itself, as the admin who started it (another admin if
 * they are gone), the way it was asked for: people it had finished are skipped, the rest and the company-wide parts
 * are done. At most three times for one run (a run that takes the server down isn't started for ever); a Retry
 * what's missing run isn't picked up (its Verify says what is still short). → the companies a run was started for
 */
export function resumeInterrupted({ bring = bringEveryone } = {}) {
  const started = [];
  for (const row of q('SELECT r.org_id, r.run FROM google_runs r JOIN orgs o ON o.id = r.org_id WHERE o.g_sa_key IS NOT NULL').all()) {
    if (runs.get(row.org_id)?.status === 'running') continue;
    let was; try { was = JSON.parse(row.run); } catch { continue; }
    if (was?.status !== 'running' || was.retry || (was.resumed || 0) >= 3) continue;
    const admin = q('SELECT * FROM users WHERE id = ? AND org_id = ? AND is_admin = 1 AND disabled = 0').get(was.by || '', row.org_id)
      || q('SELECT * FROM users WHERE org_id = ? AND is_admin = 1 AND disabled = 0 ORDER BY created_at').get(row.org_id);
    if (!admin) continue;
    try {
      // (A "Bring what's new" run reads everyone again: who it had finished before the restart stays finished.)
      const kept = was.again ? new Map((was.people || []).filter((p) => p.status === 'done' && p.id).map((p) => [p.id, p])) : null;
      const run = bring({ user: admin, ip: null }, { again: !!was.again, resumed: (was.resumed || 0) + 1, ...(kept?.size && { carried: kept }), ...(was.nightly && { nightly: true }),
        onDone: (done) => (was.nightly ? nightlyNote(row.org_id, done) : finishedNote(admin.id, done)) }); // (they are told when it finally finishes; the nightly one only when something needs attention)
      audit({ user: admin, ip: null }, 'migration.google_bring', { target: `${run.people.filter((p) => p.status !== 'skipped').length} people`, details: { resumed: true } });
      started.push(row.org_id);
    } catch (e) { if (e.status !== 409) console.error('[google move] picking up', e.message); }
  }
  return started;
}
export function scheduleGoogleNightly() {
  setTimeout(() => { try { resumeInterrupted(); } catch (e) { console.error('[google move] picking up', e.message); } }, Number(process.env.GOOGLE_RESUME_AFTER_MS) || 20e3).unref(); // (once the server is up)
  setInterval(() => {
    try { runNightly(); } catch (e) { console.error('[google nightly]', e.message); }
    try { switchDayReminders(); } catch (e) { console.error('[google switch day]', e.message); }
  }, 20 * 60e3).unref();
}

/**
 * The announcement that tells the company it has moved, drafted from the latest run (what came over, for how many),
 * for the admin to edit and post (POST /api/announcements). → { text, link, posted }: `posted` is such an
 * announcement still up, when there is one (so it isn't posted twice by mistake).
 */
export function switchAnnouncement(orgId) {
  const run = JSON.parse(JSON.stringify(latestRun(orgId) || null));
  const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  const people = (run?.people || []).filter((p) => p.status === 'done').length;
  const what = ['calendars', 'contacts', 'Drive files', ...((run?.drives || []).length ? ['shared drives'] : []), ...(run?.chat ? ['Chat history'] : [])];
  const list = `${what.slice(0, -1).join(', ')} and ${what.at(-1)}`;
  const text = `We’ve moved from Google: ${people ? `everyone’s ${list} (${n(people, 'person', 'people')})` : `your ${list}`} are here in Workspace. From now on, please use Workspace, not Google. Sign in with your usual address.`;
  const posted = q("SELECT id, text, created_at, starts_at FROM announcements WHERE org_id = ? AND text LIKE 'We’ve moved from Google%' AND (until IS NULL OR until > ?) ORDER BY created_at DESC").get(orgId, Date.now()) || null;
  // (a switch-over day picked, still to come: it can go up by itself that morning, at 7 by the server's clock)
  const day = q('SELECT g_switch_day FROM orgs WHERE id = ?').get(orgId)?.g_switch_day;
  const morning = day ? new Date(`${day}T07:00:00`).getTime() : null;
  return { text: text.slice(0, 300), link: '/', posted, ...(morning > Date.now() && { on_day: { day, starts_at: morning } }) };
}

/**
 * The switch-over day, written out for the admin to print or keep beside them: what is still open (from Ready to
 * switch?), then the day itself in order, from the real state (the last run, each domain's mail records to set, the
 * announcement, the nightly run, the Client ID to remove at Google). → plain text.
 */
export async function switchDayPlan(orgId, { steps, mail = mailEnabled(), now = Date.now() } = {}) {
  steps ||= await switchChecklist(orgId, { mail, now });
  const o = q('SELECT name, g_sa_client_id, g_nightly FROM orgs WHERE id = ?').get(orgId) || {};
  const run = JSON.parse(JSON.stringify(latestRun(orgId) || null));
  const day = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const picked = q('SELECT g_switch_day FROM orgs WHERE id = ?').get(orgId)?.g_switch_day;
  const out = [`Switch-over day: ${o.name || 'the company'} leaves Google Workspace`, ...(picked ? [`The day: ${longDay(picked)}.`] : []), `Written ${day(now)} by Workspace (Admin → Moving here).`, ''];
  const open = steps.filter((s) => !s.ok && !s.skipped && !s.key.startsWith('mx:') && s.key !== 'signedin');
  out.push('BEFORE THE DAY');
  if (open.length) open.forEach((s, i) => out.push(`  [ ] ${i + 1}. ${s.label}: ${s.detail}`));
  else out.push('  Everything in Ready to switch? is done.');
  if (mail) out.push('  [ ] The day before: lower the TTL of each domain\'s MX record (to 300 seconds, say), so the change below takes hold quickly.');
  out.push('', 'ON THE DAY, IN THIS ORDER');
  let k = 0;
  const step = (t) => out.push(`  [ ] ${++k}. ${t}`);
  step(`Admin → Moving here → Bring what’s new since: what changed at Google since the last run comes over${run?.finished_at ? ` (the last finished ${day(run.finished_at)})` : ''}.`);
  const domains = q('SELECT name FROM domains WHERE org_id = ? ORDER BY name').all(orgId).map((d) => d.name);
  if (mail && domains.length) {
    const { recordsFor } = await import('../routes/mailAdmin.js');
    for (const d of domains) {
      step(`At the company that holds the DNS for ${d}, set these (replacing Google’s MX records: aspmx.l.google.com and the rest):`);
      for (const r of recordsFor(d).filter((x) => ['MX', 'TXT'].includes(x.type))) out.push(`        ${r.type.padEnd(4)} ${r.host}  →  ${r.value}`);
    }
    step('Check: Ready to switch? says “New mail for … arrives here” for each domain (Admin → Email checks the records too).');
  } else if (!mail) step('Mail isn’t set up on this server: leave the MX records as they are, and the company’s mail stays at Google.');
  const told = q("SELECT starts_at FROM announcements WHERE org_id = ? AND text LIKE 'We’ve moved from Google%' AND (until IS NULL OR until > ?) ORDER BY created_at DESC").get(orgId, now);
  step(!told ? 'Ready to switch? → Tell everyone: an announcement everyone sees at the top of Workspace.'
    : told.starts_at > now ? `The announcement goes up by itself at ${day(told.starts_at)}: check it is there, and send the same words by email if some don’t sign in often.`
      : 'Everyone has been told (the announcement is up): send the same words by email if some don’t sign in often.');
  const notYet = notHereSince(orgId, now);
  if (notYet?.people.length) step(`Not signed in here since the day began (${notYet.people.length}): ${someNames(notYet.people, 10)}. Ready to switch? reminds them at home (where this server sends mail); otherwise ask them directly.`);
  out.push('', 'TWO DAYS LATER (once mail sent during the change has arrived)');
  step(`Bring what’s new since once more${mail ? ': mail that still reached Gmail while the change spread comes over too' : ''}.`);
  if (o.g_nightly) step('Untick “Bring what’s new every night”: nothing new arrives at Google any more.');
  step('Verify the move: everything at Google is counted against what is here.');
  step(`In Google’s Admin console → Security → API controls → Domain-wide delegation, delete the client${o.g_sa_client_id ? ` with Client ID ${o.g_sa_client_id}` : ''}; then Disconnect here (the key is forgotten).`);
  step('Keep the Google accounts (suspended, not deleted) until nobody has asked for something from there for a while; then end the Google subscription.');
  return out.join('\n') + '\n';
}

// A calendar day ('YYYY-MM-DD') by the server's clock, a number of days from `now`.
const dayOf = (now, plus = 0) => { const d = new Date(now); d.setDate(d.getDate() + plus); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const longDay = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/**
 * Pick the switch-over day ('YYYY-MM-DD', today or later; null: none). The reminders start again for it, and the
 * "We've moved" announcement put up for the old day's morning and not shown yet moves to the new day's (7 by the
 * server's clock; today with 7 gone by: now), keeping how long it stays up. With no day it stays as it is.
 */
export function setSwitchDay(orgId, day, { now = Date.now() } = {}) {
  if (day === null || day === '') { q('UPDATE orgs SET g_switch_day = NULL, g_switch_told = NULL WHERE id = ?').run(orgId); return null; }
  const d = String(day);
  if (!/^\d{4}-\d\d-\d\d$/.test(d) || Number.isNaN(Date.parse(`${d}T12:00:00Z`))) throw fail('Choose a day');
  if (d < dayOf(now)) throw fail('Choose today or a day to come');
  q('UPDATE orgs SET g_switch_day = ?, g_switch_told = NULL WHERE id = ?').run(d, orgId);
  const start = Math.max(new Date(`${d}T07:00:00`).getTime(), now);
  for (const a of q("SELECT id, starts_at FROM announcements WHERE org_id = ? AND text LIKE 'We’ve moved from Google%' AND starts_at > ?").all(orgId, now)) {
    q('UPDATE announcements SET starts_at = ?, until = CASE WHEN until IS NULL THEN NULL ELSE until + ? END WHERE id = ?').run(start, start - a.starts_at, a.id);
  }
  return d;
}
/**
 * The company's admins are reminded of the switch-over day they picked: the day before (lower the MX records' TTL,
 * bring what's new that evening), on the day (follow the plan), and two days after (the last run, then end the
 * connection with Google). Each once. `orgId` limits it to one company (when the day is just picked).
 * → [[orgId, which]] sent.
 */
export function switchDayReminders({ now = Date.now(), orgId = null } = {}) {
  const sent = [];
  const rows = q(`SELECT id, g_switch_day, g_switch_told FROM orgs WHERE g_switch_day IS NOT NULL${orgId ? ' AND id = ?' : ''}`).all(...(orgId ? [orgId] : []));
  for (const o of rows) {
    let told = [];
    try { told = JSON.parse(o.g_switch_told || '[]'); } catch { /* none */ }
    const today = dayOf(now);
    const which = today >= dayOf(Date.parse(`${o.g_switch_day}T12:00:00`), 2) ? 'after' : today === o.g_switch_day ? 'day' : today === dayOf(Date.parse(`${o.g_switch_day}T12:00:00`), -1) ? 'before' : null;
    if (!which || told.includes(which)) continue;
    const note = {
      before: { title: 'Switch-over day is tomorrow', body: 'Today: lower the TTL of each domain’s MX record (to 300 seconds, say), and this evening Bring what’s new since. Tomorrow’s steps: Ready to switch? → Switch-over day plan.' },
      day: { title: 'Today is switch-over day', body: 'Bring what’s new since, then change each domain’s mail records and tell everyone, in the order the Switch-over day plan gives (Ready to switch?).' },
      after: { title: 'Two days since switch-over day', body: 'Bring what’s new since once more (mail that still reached Gmail comes over), untick the nightly run, Verify the move, then remove the Client ID at Google and Disconnect here.' },
    }[which];
    const admins = q('SELECT id FROM users WHERE org_id = ? AND is_admin = 1 AND disabled = 0').all(o.id).map((u) => u.id);
    // (two days on: who still hasn't been here since the day, by name: they may be using Google still)
    const still = which === 'after' ? notHereSince(o.id, now)?.people || [] : [];
    if (still.length) note.body += ` Not signed in here since the switch-over day: ${someNames(still)}; they may still be using Google (Ready to switch? reminds them).`;
    if (admins.length) notify(admins, { kind: 'system', ...note, link: '/admin?tab=moving&ready=1', actor: null }); // (Ready to switch? opened)
    // (a day passed over, say the server was off: the later reminder stands for it too)
    const done = which === 'after' ? ['before', 'day', 'after'] : which === 'day' ? ['before', 'day'] : ['before'];
    q('UPDATE orgs SET g_switch_told = ? WHERE id = ?').run(JSON.stringify([...new Set([...told, ...done])]), o.id);
    sent.push([o.id, which]);
  }
  return sent;
}
