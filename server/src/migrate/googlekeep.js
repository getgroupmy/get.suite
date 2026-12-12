// Google Keep notes for a company move: each person's notes, read as them (domain-wide delegation), into their Notes.
import { q } from '../db.js';
import { importNotes } from '../routes/notes.js';
import { googleKeepNotes } from './googleapi.js';

/** The read-only scope for someone's Google Keep notes. */
export const KEEP_SCOPE = 'https://www.googleapis.com/auth/keep.readonly';

// The Keep notes already brought here, by their name at Google (so a later run brings only new ones).
q(`CREATE TABLE IF NOT EXISTS google_notes_brought (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, gid))`).run();

/**
 * A note as Google's Keep API gives it → as Keep's Takeout writes one (which Notes' import reads): text or a
 * checklist (a list's sub-items follow their item), with the days it was made and last changed.
 */
export function keepFromApi(n) {
  const usec = (iso) => (Date.parse(iso) > 0 ? Date.parse(iso) * 1000 : undefined);
  const rows = (list) => (Array.isArray(list) ? list : []).flatMap((i) => [{ text: String(i?.text?.text ?? ''), isChecked: !!i?.checked }, ...rows(i?.childListItems)]);
  const list = n?.body?.list ? rows(n.body.list.listItems) : null;
  return { title: String(n?.title ?? ''), ...(list ? { listContent: list } : { textContent: String(n?.body?.text?.text ?? '') }), isTrashed: !!n?.trashed,
    createdTimestampUsec: usec(n?.createTime), userEditedTimestampUsec: usec(n?.updateTime) };
}

/**
 * The person's own Google Keep notes (not ones in Keep's bin) as notes of theirs here: text notes and checklists,
 * with their dates. One brought before isn't brought again. Keep's API gives no colours, labels, pins or reminders,
 * and pictures and drawings on a note aren't brought. → { added }
 */
export async function bringKeep(user, token) {
  const had = new Set(q('SELECT gid FROM google_notes_brought WHERE user_id = ?').all(user.id).map((r) => r.gid));
  const fresh = (await googleKeepNotes(token)).filter((n) => n?.name && !n.trashed && !had.has(String(n.name)));
  let added = 0;
  for (let i = 0; i < fresh.length; i += 1000) {
    const part = fresh.slice(i, i + 1000);
    added += (await importNotes(user, { files: part.map((n, k) => ({ name: `keep-${i + k}.json`, text: JSON.stringify(keepFromApi(n)) })) })).added;
    for (const n of part) q('INSERT OR REPLACE INTO google_notes_brought (user_id, gid, at) VALUES (?, ?, ?)').run(user.id, String(n.name), Date.now());
  }
  return { added };
}
