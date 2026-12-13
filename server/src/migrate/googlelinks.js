// After a move from Google Workspace: links to Google Docs, Sheets, Slides and Drive files that people had written
// in their chat messages, event descriptions, notes and tasks are pointed at the copies of those files here, so
// nobody is sent back to Google for a file that now lives in this Drive. Only links to files that were brought are
// changed; anything else (a file that wasn't brought, somebody else's Drive) is left exactly as written.
import { q, tx } from '../db.js';
import { uid } from '../util.js';
import { roleFor } from '../access.js';
import { eventSig } from '../mail/googleimport.js';
import { shareAttachments } from '../routes/calendar.js';

const LINK = /https?:\/\/(?:docs|drive)\.google\.com\/[^\s<>"')\]]+/g;
/** The Google file id in a Docs/Drive link, or null. */
export const googleIdIn = (url) => /\/(?:d|folders)\/([\w-]+)/.exec(url)?.[1] || /[?&]id=([\w-]+)/.exec(url)?.[1] || null;
const PATH = { doc: 'docs', sheet: 'sheets', slides: 'slides' };

/** The address here of a file. */
export const localLink = (base, f) => f.kind === 'folder' ? `${base}/drive/folder/${f.id}` : PATH[f.kind] ? `${base}/${PATH[f.kind]}/${f.id}` : `${base}/drive?preview=${f.id}`;

/** Where the address of this site is known from: the configured one, or the one the admin is using right now. */
export function baseOf(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  try { const host = req?.get?.('host'); return host ? `${req.protocol}://${host}` : ''; } catch { return ''; }
}

/** What the files of these people (and the company's shared drives) at Google became here: (Google id, whose) → file or null. */
function broughtFiles(orgId, ids) {
  const marks = ids.map(() => '?').join(',');
  const own = new Map(), any = new Map(); // gid → (person → file), gid → the files it became
  for (const r of q(`SELECT b.gid, b.user_id, f.id, f.kind, f.name, f.mime FROM google_files_brought b JOIN files f ON f.id = b.file_id WHERE f.trashed = 0 AND b.user_id IN (${marks})`).all(...ids)) {
    const f = { id: r.id, kind: r.kind, name: r.name, mime: r.mime };
    if (!own.has(r.gid)) own.set(r.gid, new Map());
    own.get(r.gid).set(r.user_id, f);
    if (!any.has(r.gid)) any.set(r.gid, new Map());
    any.get(r.gid).set(f.id, f);
  }
  const shared = new Map();
  for (const r of q('SELECT b.gid, f.id, f.kind, f.name, f.mime FROM google_drive_files_brought b JOIN files f ON f.id = b.file_id WHERE f.trashed = 0 AND b.org_id = ?').all(orgId)) shared.set(r.gid, { id: r.id, kind: r.kind, name: r.name, mime: r.mime });
  for (const r of q('SELECT b.drive_id AS gid, f.id, f.kind, f.name, f.mime FROM google_drives_brought b JOIN files f ON f.id = b.file_id WHERE f.trashed = 0 AND b.org_id = ?').all(orgId)) shared.set(r.gid, { id: r.id, kind: r.kind, name: r.name, mime: r.mime });
  // Folders too (for links and shortcuts to them): a person's own, and the shared drives'.
  for (const r of q(`SELECT b.gid, b.whose, f.id, f.kind, f.name FROM google_folders_brought b JOIN files f ON f.id = b.file_id WHERE f.trashed = 0 AND b.whose IN (${marks})`).all(...ids)) {
    const f = { id: r.id, kind: r.kind, name: r.name, mime: null };
    if (!own.has(r.gid)) own.set(r.gid, new Map());
    own.get(r.gid).set(r.whose, f);
    if (!any.has(r.gid)) any.set(r.gid, new Map());
    any.get(r.gid).set(f.id, f);
  }
  for (const r of q('SELECT b.gid, f.id, f.kind, f.name FROM google_folders_brought b JOIN files f ON f.id = b.file_id WHERE f.trashed = 0 AND b.whose = ?').all(`drive:${orgId}`)) shared.set(r.gid, { id: r.id, kind: r.kind, name: r.name, mime: null });
  if (!any.size && !shared.size) return null;
  // Their own copy first, then the company's shared drives, then a copy only one person has.
  return (gid, userId) => own.get(gid)?.get(userId) || shared.get(gid) || (any.get(gid)?.size === 1 ? [...any.get(gid).values()][0] : null);
}

/**
 * The shortcuts these people had in their Google Drive are made here, each to what it pointed at, now that this
 * has been brought and they may open it: in the folder the shortcut was in, or their My Drive. Each is made once
 * (one removed here isn't made again); one whose target hasn't come, or isn't theirs to open yet, waits for the
 * next run. → how many were made
 */
export function makeGoogleShortcuts(orgId, ids) {
  if (!ids?.length) return 0;
  const fileFor = broughtFiles(orgId, ids);
  if (!fileFor) return 0;
  let n = 0;
  for (const s of q(`SELECT * FROM google_shortcuts WHERE done IS NULL AND user_id IN (${ids.map(() => '?').join(',')})`).all(...ids)) {
    const f = fileFor(s.target, s.user_id);
    if (!f || !roleFor(f.id, s.user_id)) continue;
    const parent = s.parent_id && q("SELECT id FROM files WHERE id = ? AND kind = 'folder' AND trashed = 0 AND owner_id = ?").get(s.parent_id, s.user_id) ? s.parent_id : null;
    const dup = parent ? q('SELECT 1 FROM file_shortcuts WHERE parent_id = ? AND target_id = ?').get(parent, f.id)
      : q('SELECT 1 FROM file_shortcuts WHERE parent_id IS NULL AND owner_id = ? AND target_id = ?').get(s.user_id, f.id);
    // (A folder can't hold a shortcut to itself, or to a folder it is in.)
    let inside = false;
    for (let at = parent, i = 0; at && i < 100; i++) { if (at === f.id) { inside = true; break; } at = q('SELECT parent_id FROM files WHERE id = ?').get(at)?.parent_id; }
    if (!dup && !inside && q('SELECT COUNT(*) AS n FROM file_shortcuts WHERE owner_id = ?').get(s.user_id).n < 500) {
      q('INSERT INTO file_shortcuts (id, owner_id, parent_id, target_id, created_at) VALUES (?, ?, ?, ?, ?)').run(uid(), s.user_id, parent, f.id, Date.now());
      n++;
    }
    q('UPDATE google_shortcuts SET done = 1 WHERE user_id = ? AND gid = ?').run(s.user_id, s.gid);
  }
  return n;
}

const MAX_ATTACHED = 20;
/**
 * The Drive files that were attached to these people's events at Google are attached to the events here, now that
 * the files have been brought (and shown to the guests, as attaching one here does). Each is attached once: one
 * taken off here afterwards stays off; one whose file hasn't come yet is tried again next run. → how many were attached
 */
export function attachGoogleFiles(orgId, ids) {
  if (!ids?.length) return 0;
  const fileFor = broughtFiles(orgId, ids);
  if (!fileFor) return 0;
  let n = 0;
  for (const r of q(`SELECT * FROM google_event_files WHERE user_id IN (${ids.map(() => '?').join(',')})`).all(...ids)) {
    let gids, done;
    try { gids = JSON.parse(r.gids); done = JSON.parse(r.done || '[]'); } catch { continue; }
    const todo = gids.filter((g) => !done.includes(g));
    if (!todo.length) continue;
    const ev = q('SELECT id, attachments FROM events WHERE owner_id = ? AND ical_uid = ? AND recur_parent IS NULL').get(r.user_id, r.uid);
    if (!ev) continue;
    const have = ev.attachments ? JSON.parse(ev.attachments) : [];
    let added = 0;
    for (const g of todo) {
      const f = fileFor(g, r.user_id);
      if (!f || f.kind === 'folder') continue;
      done.push(g);
      if (have.some((a) => a.id === f.id) || have.length >= MAX_ATTACHED) continue;
      have.push({ id: f.id, name: f.name, kind: f.kind, mime: f.mime || null });
      added++;
    }
    tx(() => {
      if (added) q('UPDATE events SET attachments = ? WHERE id = ?').run(JSON.stringify(have), ev.id);
      q('UPDATE google_event_files SET done = ? WHERE user_id = ? AND uid = ?').run(JSON.stringify(done), r.user_id, r.uid);
    });
    if (added) { n += added; try { shareAttachments(q('SELECT * FROM users WHERE id = ?').get(r.user_id), ev.id); } catch { /* attached all the same */ } }
  }
  return n;
}

/**
 * Point the Google file links in what these people (`ids`, user ids of one company) brought at the copies here.
 * Safe to run again: a link that was changed is no longer a Google link. → how many links were changed
 */
export function relinkGoogle(orgId, ids, base) {
  if (!base || !ids?.length) return 0;
  const marks = ids.map(() => '?').join(',');
  const fileFor = broughtFiles(orgId, ids);
  if (!fileFor) return 0;
  let n = 0;
  const fix = (text, userId) => String(text).replace(LINK, (url) => {
    const tail = /[.,;:!?]+$/.exec(url)?.[0] || '', gid = googleIdIn(url), f = gid && fileFor(gid, userId);
    if (!f) return url;
    n++;
    return localLink(base, f) + tail;
  });
  const like = '%.google.com/%';
  tx(() => {
    for (const m of q(`SELECT id, user_id, body FROM messages WHERE user_id IN (${marks}) AND body LIKE ?`).all(...ids, like)) {
      const body = fix(m.body, m.user_id);
      if (body !== m.body) q('UPDATE messages SET body = ? WHERE id = ?').run(body, m.id);
    }
    for (const e of q(`SELECT * FROM events WHERE owner_id IN (${marks}) AND description LIKE ?`).all(...ids, like)) {
      const description = fix(e.description, e.owner_id);
      if (description === e.description) continue;
      q('UPDATE events SET description = ? WHERE id = ?').run(description, e.id);
      // Still "as it came from Google" for the next run, which would otherwise take the event for one edited here.
      if (e.ical_uid && !e.recur_parent) q('UPDATE google_events_brought SET sig = ? WHERE user_id = ? AND uid = ? AND sig = ?').run(eventSig({ ...e, description }), e.owner_id, e.ical_uid, eventSig(e));
    }
    // (A note's "last changed" is left alone: it is how a later run tells a note changed here from one that wasn't.)
    for (const x of q(`SELECT id, owner_id, body FROM notes WHERE owner_id IN (${marks}) AND body LIKE ?`).all(...ids, like)) {
      const body = fix(x.body, x.owner_id);
      if (body !== x.body) q('UPDATE notes SET body = ? WHERE id = ?').run(body, x.id);
    }
    for (const x of q(`SELECT t.id, t.notes, l.owner_id FROM tasks t JOIN task_lists l ON l.id = t.list_id WHERE l.owner_id IN (${marks}) AND t.notes LIKE ?`).all(...ids, like)) {
      const notes = fix(x.notes, x.owner_id);
      if (notes !== x.notes) q('UPDATE tasks SET notes = ? WHERE id = ?').run(notes, x.id);
    }
  });
  return n;
}
