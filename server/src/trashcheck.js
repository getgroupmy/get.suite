// Only the outermost thing put in the Trash is marked: a file inside a trashed folder is in the Trash with it.
import { q } from './db.js';

/** A function saying whether a file is in the Trash (itself, or with a folder it is in), or gone. Answers are remembered, so make one per request. */
export function trashChecker() {
  const known = new Map();
  return (id) => {
    if (!known.has(id)) {
      let p = q('SELECT parent_id, trashed FROM files WHERE id = ?').get(id), n = 0;
      while (p && !p.trashed && p.parent_id && n++ < 100) p = q('SELECT parent_id, trashed FROM files WHERE id = ?').get(p.parent_id);
      known.set(id, !p || !!p.trashed);
    }
    return known.get(id);
  };
}
