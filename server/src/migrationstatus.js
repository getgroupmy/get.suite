// Admin → Moving here: how far each person in the company has got bringing their things over — their
// latest mail import (from another account, an .mbox, Microsoft 365 or Google) and the last time they
// (or an admin, for them) brought in an export .zip, with what came in.
import { q } from './db.js';

// google_welcome_seen: when someone dismissed Home's "Your things from Google are here" (shown once, until then).
if (!q('PRAGMA table_info(users)').all().some((c) => c.name === 'google_welcome_seen')) q('ALTER TABLE users ADD COLUMN google_welcome_seen INTEGER').run();

/**
 * What came over from Google for someone and is here now (calendar events, contacts and Drive files, each once), for Home's welcome:
 * { at, files, events, contacts, forms } — null when nothing came from Google for them, or they dismissed it.
 */
export function fromGoogleFor(userId) {
  const u = q('SELECT username, org_id, google_welcome_seen FROM users WHERE id = ?').get(userId);
  if (!u || u.google_welcome_seen) return null;
  const rows = q(`SELECT details, at FROM audit_log WHERE org_id = ? AND action = 'takeout.restore'
                  AND (lower(target) = lower(?) OR (target IS NULL AND actor_id = ?)) ORDER BY at`).all(u.org_id, u.username, userId);
  const out = { at: null, files: 0, events: 0, contacts: 0, forms: 0 };
  for (const r of rows) {
    let d = {}; try { d = JSON.parse(r.details || '{}') || {}; } catch { /* keep {} */ }
    if (d.from !== 'Google') continue;
    out.at = r.at; out.forms += d.forms?.forms || 0;
  }
  if (!out.at) return null;
  // What is here from Google now, each once (a later run that brings a file again doesn't count it twice; one
  // deleted here since isn't counted).
  const count = (sql) => { try { return q(sql).get(userId).n; } catch { return 0; } };
  out.files = count('SELECT COUNT(*) AS n FROM google_files_brought b JOIN files f ON f.id = b.file_id WHERE b.user_id = ? AND f.trashed = 0');
  out.events = count('SELECT COUNT(*) AS n FROM google_events_brought WHERE user_id = ?');
  out.contacts = count('SELECT COUNT(*) AS n FROM google_contacts_brought b JOIN contacts c ON c.id = b.contact_id WHERE b.user_id = ?');
  return out;
}
/** They have seen it: not shown again. */
export const sawFromGoogle = (userId) => q('UPDATE users SET google_welcome_seen = ? WHERE id = ?').run(Date.now(), userId);

/** “2 files didn’t fit in the storage here (a, b…): …” for files left at Google for want of room. */
export const noRoom = (k, names = []) => `${k} ${k === 1 ? 'file' : 'files'} didn’t fit in the storage here (${names.join(', ')}${k > names.length ? '…' : ''}): with more storage, the next run brings ${k === 1 ? 'it' : 'them'}`;
/** The same for files brought before, whose newer copy at Google doesn't fit: the copy here stays. */
export const noRoomNewer = (k, names = []) => `${k} changed ${k === 1 ? 'file' : 'files'} didn’t fit in the storage here (${names.join(', ')}${k > names.length ? '…' : ''}): the ${k === 1 ? 'copy' : 'copies'} here ${k === 1 ? 'stays' : 'stay'}; with more storage, the next run brings the newer ${k === 1 ? 'one' : 'ones'}`;
/** A short line for what an export brought in ("120 files, 35 events, 80 contacts…"). */
export function broughtIn(d = {}) {
  const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  return [
    d.drive?.files ? `${n(d.drive.files, d.drive.already ? 'new file' : 'file', d.drive.already ? 'new files' : 'files')}${d.drive.shared ? ` (${d.drive.shared} shared as at Google)` : ''}` : d.drive?.already ? 'no new files' : null,
    d.drive?.from_others ? `${d.drive.from_others} of them ${d.drive.from_others === 1 ? 'a copy of a file' : 'copies of files'} shared by people with no account here` : null,
    d.drive?.failed ? `${n(d.drive.failed, 'file', 'files')} couldn’t be downloaded from Google (${(d.drive.failed_names || []).join(', ')}${d.drive.failed > (d.drive.failed_names || []).length ? '…' : ''}): tried again on the next run` : null,
    d.drive?.updated ? n(d.drive.updated, 'file updated', 'files updated') : null,
    d.drive?.no_room ? noRoom(d.drive.no_room, d.drive.no_room_names) : null,
    d.drive?.update_failed ? `${n(d.drive.update_failed, 'changed file', 'changed files')} couldn’t be downloaded from Google (${(d.drive.update_failed_names || []).join(', ')}${d.drive.update_failed > (d.drive.update_failed_names || []).length ? '…' : ''}): tried again on the next run` : null,
    d.drive?.update_no_room ? noRoomNewer(d.drive.update_no_room, d.drive.update_no_room_names) : null,
    d.drive?.changed_here ? `${n(d.drive.changed_here, 'file', 'files')} changed here too (left as here)` : null,
    d.drive?.binned ? `${n(d.drive.binned, 'file', 'files')} moved to the bin (gone at Google)` : null,
    d.drive?.renamed ? `${n(d.drive.renamed, 'file', 'files')} renamed (as at Google)` : null,
    d.drive?.shared_more ? `${n(d.drive.shared_more, 'file', 'files')} shared with more people (as at Google)` : null,
    d.drive?.comments ? n(d.drive.comments, 'comment', 'comments') : null,
    d.mail?.folders ? `${n(d.mail.folders, 'mail folder', 'mail folders')}${d.mail.started ? '' : ' (not started)'}` : null,
    d.calendar?.added ? n(d.calendar.added, 'event', 'events') : null,
    d.calendar?.updated ? n(d.calendar.updated, 'event updated', 'events updated') : null,
    d.calendar?.settings ? 'calendar settings' : null,
    d.calendar?.locations ? 'working locations' : null,
    d.calendar?.changed_here ? `${n(d.calendar.changed_here, 'event', 'events')} changed here too (left as here)` : null,
    d.calendar?.removed ? `${n(d.calendar.removed, 'event', 'events')} removed (gone at Google)` : null,
    d.calendar?.made_private ? `${n(d.calendar.made_private, 'event', 'events')} made private (as at Google)` : null,
    d.calendar?.settings_changed ? `${d.calendar.settings_changed === 1 ? '1 event’s' : `${d.calendar.settings_changed} events’`} reminders, colour and free/busy brought up to date` : null,
    d.calendar?.rooms ? `${n(d.calendar.rooms, 'room', 'rooms')} booked` : null,
    d.calendar?.rooms_changed ? `${d.calendar.rooms_changed === 1 ? '1 meeting’s' : `${d.calendar.rooms_changed} meetings’`} rooms brought up to date` : null,
    d.calendar?.guests ? `${d.calendar.guests === 1 ? '1 meeting with its guests' : `${d.calendar.guests} meetings with their guests`}` : null,
    d.calendar?.guests_changed ? `${d.calendar.guests_changed === 1 ? '1 meeting’s' : `${d.calendar.guests_changed} meetings’`} guests brought up to date` : null,
    d.calendar?.shared ? `${n(d.calendar.shared, 'calendar', 'calendars')} shared as at Google` : null,
    d.calendar?.sharing_unread ? `${d.calendar.sharing_unread === 1 ? '1 calendar’s' : `${d.calendar.sharing_unread} calendars’`} sharing couldn’t be read` : null,
    d.contacts?.added ? n(d.contacts.added, 'contact', 'contacts') : null,
    d.contacts?.photos ? n(d.contacts.photos, 'contact photo', 'contact photos') : null,
    d.contacts?.updated ? n(d.contacts.updated, 'contact updated', 'contacts updated') : null,
    d.contacts?.changed_here ? `${n(d.contacts.changed_here, 'contact', 'contacts')} changed here too (left as here)` : null,
    d.contacts?.groups ? n(d.contacts.groups, 'contact group', 'contact groups') : null,
    d.contacts?.groups_grown ? `${n(d.contacts.groups_grown, 'contact group', 'contact groups')} brought up to date` : null,
    d.other_contacts ? n(d.other_contacts, 'other contact', 'other contacts') : null,
    d.tasks?.tasks ? n(d.tasks.tasks, 'task', 'tasks') : null,
    d.tasks?.ticked ? `${n(d.tasks.ticked, 'task', 'tasks')} ticked off` : null,
    d.notes?.added ? `${n(d.notes.added, 'note', 'notes')}${d.notes.shared ? ` (${d.notes.shared} shared as at Google)` : ''}` : null,
    d.notes?.pictures ? `${n(d.notes.pictures, 'picture', 'pictures')} on notes` : null,
    d.notes?.updated ? n(d.notes.updated, 'note updated', 'notes updated') : null,
    d.notes?.changed_here ? `${n(d.notes.changed_here, 'note', 'notes')} changed here too (left as here)` : null,
    d.signatures ? n(d.signatures, 'email signature', 'email signatures') : null,
    d.auto_reply ? 'vacation auto-reply' : null,
    d.delegates ? `${n(d.delegates, 'colleague', 'colleagues')} given access to their mail (as at Google)` : null,
    d.forwarding === 'on' ? 'mail forwarding' : d.forwarding === 'not_allowed' ? 'mail forwarding left out (the company allows it only to its own addresses)' : null,
    d.filters?.added ? n(d.filters.added, 'mail filter', 'mail filters') : null,
    d.filters?.left_out ? `${n(d.filters.left_out, 'mail filter', 'mail filters')} left out (can’t be said here)` : null,
    d.filters?.waiting ? `${n(d.filters.waiting, 'mail filter', 'mail filters')} waiting for mail to be set up here (${d.filters.waiting === 1 ? 'it files' : 'they file'} under a label)` : null,
    d.forms?.forms ? `${n(d.forms.forms, 'form', 'forms')}${d.forms.responses ? ` (${n(d.forms.responses, 'response', 'responses')})` : ''}` : null,
    d.forms?.shared ? `${n(d.forms.shared, 'form', 'forms')} shared with ${d.forms.shared === 1 ? 'its' : 'their'} editors` : null,
    d.forms?.new_responses ? n(d.forms.new_responses, 'new form response', 'new form responses') : null,
  ].filter(Boolean).join(', ') || 'nothing new';
}

/** Everyone in the company: { people: [{ id, name, email, mail, data }], counts }. */
export function migrationOf(orgId) {
  const people = q('SELECT id, name, username FROM users WHERE org_id = ? AND disabled = 0 ORDER BY name COLLATE NOCASE').all(orgId);
  const imports = new Map(q(`SELECT m.* FROM mail_imports m JOIN users u ON u.id = m.user_id WHERE u.org_id = ?
                             AND m.started_at = (SELECT MAX(started_at) FROM mail_imports x WHERE x.user_id = m.user_id)`).all(orgId).map((m) => [m.user_id, m]));
  const byName = new Map(people.map((p) => [p.username.toLowerCase(), p.id]));
  const restores = new Map();
  for (const a of q("SELECT actor_id, target, details, at FROM audit_log WHERE org_id = ? AND action = 'takeout.restore' ORDER BY at").all(orgId)) {
    const who = a.target ? byName.get(String(a.target).toLowerCase()) : a.actor_id; // an admin's for someone names them
    if (!who) continue;
    let d = {}; try { d = JSON.parse(a.details || '{}') || {}; } catch { /* keep {} */ }
    restores.set(who, { at: a.at, from: d.from || (d.source ? null : 'Workspace'), summary: broughtIn(d), by_admin: !!a.target });
  }
  const out = people.map((p) => {
    const m = imports.get(p.id);
    return {
      id: p.id, name: p.name, email: p.username,
      mail: m ? { status: m.status, from: m.host === 'file' ? `${m.username} (file)` : m.username, host: m.host, copied: m.copied, skipped: m.skipped, total: m.total, error: m.error, started_at: m.started_at, finished_at: m.finished_at } : null,
      data: restores.get(p.id) || null,
    };
  });
  const counts = {
    people: out.length,
    mail_done: out.filter((p) => p.mail?.status === 'done').length,
    mail_running: out.filter((p) => p.mail?.status === 'running').length,
    mail_failed: out.filter((p) => p.mail?.status === 'failed').length,
    data: out.filter((p) => p.data).length,
    nothing: out.filter((p) => !p.mail && !p.data).length,
  };
  return { people: out, counts };
}
