// After a move from Google Workspace: links to Google Docs, Sheets, Slides and Drive files that people had written
// in their chat messages, event descriptions, notes and tasks are pointed at the copies of those files here, so
// nobody is sent back to Google for a file that now lives in this Drive. Only links to files that were brought are
// changed; anything else (a file that wasn't brought, somebody else's Drive) is left exactly as written.
import { q, tx } from '../db.js';
import { eventSig } from '../mail/googleimport.js';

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

/**
 * Point the Google file links in what these people (`ids`, user ids of one company) brought at the copies here.
 * Safe to run again: a link that was changed is no longer a Google link. → how many links were changed
 */
export function relinkGoogle(orgId, ids, base) {
  if (!base || !ids?.length) return 0;
  const marks = ids.map(() => '?').join(',');
  const own = new Map(), any = new Map(); // gid → (person → file), gid → the files it became
  const note = (gid, userId, f) => {
    if (userId) { if (!own.has(gid)) own.set(gid, new Map()); own.get(gid).set(userId, f); }
    if (!any.has(gid)) any.set(gid, new Map());
    any.get(gid).set(f.id, f);
  };
  for (const r of q(`SELECT b.gid, b.user_id, f.id, f.kind FROM google_files_brought b JOIN files f ON f.id = b.file_id WHERE f.trashed = 0 AND b.user_id IN (${marks})`).all(...ids)) note(r.gid, r.user_id, { id: r.id, kind: r.kind });
  const shared = new Map();
  for (const r of q('SELECT b.gid, f.id, f.kind FROM google_drive_files_brought b JOIN files f ON f.id = b.file_id WHERE f.trashed = 0 AND b.org_id = ?').all(orgId)) shared.set(r.gid, { id: r.id, kind: r.kind });
  for (const r of q('SELECT b.drive_id AS gid, f.id, f.kind FROM google_drives_brought b JOIN files f ON f.id = b.file_id WHERE f.trashed = 0 AND b.org_id = ?').all(orgId)) shared.set(r.gid, { id: r.id, kind: r.kind });
  if (!any.size && !shared.size) return 0;
  // The writer's own copy first, then the company's shared drives, then a copy only one person has.
  const fileFor = (gid, userId) => own.get(gid)?.get(userId) || shared.get(gid) || (any.get(gid)?.size === 1 ? [...any.get(gid).values()][0] : null);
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
