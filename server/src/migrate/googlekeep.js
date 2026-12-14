// Google Keep notes for a company move: each person's notes, read as them (domain-wide delegation), into their Notes.
import { q } from '../db.js';
import { importNotes, keepNote, cleanItems } from '../routes/notes.js';
import { sendTo } from '../hub.js';
import { googleKeepNotes, googleKeepPictures } from './googleapi.js';

/** The read-only scope for someone's Google Keep notes. */
export const KEEP_SCOPE = 'https://www.googleapis.com/auth/keep.readonly';

// The Keep notes already brought here, by their name at Google (so a later run brings only new ones).
q(`CREATE TABLE IF NOT EXISTS google_notes_brought (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, gid))`).run();
// note_id: the note here made from it; updated: when it was last changed at Google, as last seen; here_at: the note's
// "last changed" here as the move left it (a later one means it was changed here since).
for (const col of ['note_id TEXT', 'updated TEXT', 'here_at INTEGER']) { try { q(`ALTER TABLE google_notes_brought ADD COLUMN ${col}`).run(); } catch { /* already there */ } }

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
 * with their dates. One brought before isn't brought again: when it was changed at Google since, the note here gets
 * its new title and text, unless it was changed here too (then it is left as it is here). Keep's API gives no
 * colours, labels, pins or reminders, and pictures and drawings on a note aren't brought.
 * A note they share at Google with colleagues who have an account here is shared with them here; a note a colleague
 * with an account here owns isn't brought as a copy of theirs (they get it shared, from its owner).
 * → { added, updated, changed_here }
 */
const emailOf = (p) => String(p?.email || p?.user?.email || '').toLowerCase();
const ownerOf = (n) => emailOf((n.permissions || []).find((p) => p?.role === 'OWNER' && !p.deleted));
/** Of the notes Google's Keep lists for someone, the ones a move brings as theirs: not binned, not a colleague's with an account here. */
const theirNotes = (user, notes) => {
  const me = String(user.username).toLowerCase();
  const colleagues = new Set(q('SELECT username FROM users WHERE org_id = ? AND disabled = 0').all(user.org_id).map((u) => u.username.toLowerCase()));
  return notes.filter((n) => n?.name && !n.trashed).filter((n) => { const o = ownerOf(n); return !(o && o !== me && colleagues.has(o)); });
};
/** For counting what is at Google against what is here: { google, here } of someone's Keep notes (read as them). */
export async function keepCount(user, token, listed = null) {
  const gids = listed || theirNotes(user, await googleKeepNotes(token)).map((n) => String(n.name));
  const got = new Set(q('SELECT gid FROM google_notes_brought WHERE user_id = ?').all(user.id).map((r) => r.gid));
  return { google: gids.length, here: gids.filter((g) => got.has(g)).length };
}
export async function bringKeep(user, token, listedFor = null) {
  const had = new Map(q('SELECT gid, note_id, updated, here_at FROM google_notes_brought WHERE user_id = ?').all(user.id).map((r) => [r.gid, r]));
  const me = String(user.username).toLowerCase();
  const colleagues = new Map(q('SELECT id, username FROM users WHERE org_id = ? AND disabled = 0').all(user.org_id).map((u) => [u.username.toLowerCase(), u.id]));
  const all = theirNotes(user, await googleKeepNotes(token));
  if (listedFor) listedFor.notes = all.map((n) => String(n.name)); // (kept for the run's own count afterwards)
  const told = new Set();
  let shared = 0;
  const share = (n, noteId) => {
    if (!noteId || (ownerOf(n) && ownerOf(n) !== me)) return;
    let got = 0;
    for (const p of n.permissions || []) {
      const id = p?.role === 'WRITER' && !p.deleted ? colleagues.get(emailOf(p)) : null;
      if (id && id !== user.id && q('INSERT OR IGNORE INTO note_shares (note_id, user_id) VALUES (?, ?)').run(noteId, id).changes) { got++; told.add(id); }
    }
    if (got) shared++;
  };
  const fresh = all.filter((n) => !had.has(String(n.name)));
  let added = 0, updated = 0, changedHere = 0, pictures = 0;
  for (const n of all) {
    const was = had.get(String(n.name));
    if (!was?.note_id || !was.updated || !n.updateTime || was.updated === String(n.updateTime)) continue;
    const here = q('SELECT id, updated_at FROM notes WHERE id = ? AND owner_id = ?').get(was.note_id, user.id);
    if (!here) continue;
    const k = here.updated_at === was.here_at ? keepNote(keepFromApi(n)) : null;
    if (k) {
      const at = k.updated_at || Date.now();
      q('UPDATE notes SET title = ?, body = ?, items = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(k.title, k.body, k.items ? JSON.stringify(cleanItems(k.items)) : null, at, user.id, here.id);
      q('UPDATE google_notes_brought SET updated = ?, here_at = ? WHERE user_id = ? AND gid = ?').run(String(n.updateTime), at, user.id, String(n.name));
      share(n, here.id); // (someone it was shared with at Google since)
      updated += 1;
    } else {
      // (said once: the change at Google is counted as seen)
      q('UPDATE google_notes_brought SET updated = ? WHERE user_id = ? AND gid = ?').run(String(n.updateTime), user.id, String(n.name));
      changedHere += 1;
    }
  }
  if (updated) sendTo([user.id], { type: 'notes-changed' });
  for (let i = 0; i < fresh.length; i += 1000) {
    const part = fresh.slice(i, i + 1000);
    // (Their pictures come with them: asked for one note at a time, before the notes are written.)
    const pics = [];
    for (const n of part) { const got = Array.isArray(n.attachments) && n.attachments.length ? await googleKeepPictures(token, n) : []; pics.push(got); pictures += got.length; }
    let done;
    try { done = await importNotes(user, { files: part.map((n, k) => ({ name: `keep-${i + k}.json`, text: JSON.stringify(keepFromApi(n)), pictures: pics[k] })) }, { withIds: true }); }
    catch (e) { // (no room for the pictures, say: the notes still come, without them)
      if (!pics.some((x) => x.length)) throw e;
      pictures -= pics.reduce((s, x) => s + x.length, 0);
      done = await importNotes(user, { files: part.map((n, k) => ({ name: `keep-${i + k}.json`, text: JSON.stringify(keepFromApi(n)) })) }, { withIds: true });
    }
    added += done.added;
    part.forEach((n, k) => {
      const id = done.ids?.length === part.length ? done.ids[k] : null;
      const at = id ? q('SELECT updated_at FROM notes WHERE id = ?').get(id)?.updated_at ?? null : null;
      q('INSERT OR REPLACE INTO google_notes_brought (user_id, gid, at, note_id, updated, here_at) VALUES (?, ?, ?, ?, ?, ?)').run(user.id, String(n.name), Date.now(), id, n.updateTime ? String(n.updateTime) : null, at);
      share(n, id);
    });
  }
  if (told.size) sendTo([...told], { type: 'notes-changed' });
  return { added, updated, changed_here: changedHere, ...(shared && { shared }), ...(pictures && { pictures }) };
}
