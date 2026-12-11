// Putting a file in the Trash, or taking it back out, stamps it as updated, but its content hasn't changed:
// an approval that still held before must still hold after (no "changed since it was approved").
import { q } from './db.js';

/**
 * Call after such a stamp, with the file's `updated_at` from before it. Approvals of the file that were still good then
 * get the new stamp as their baseline (approvals.baseline_at, compared instead of decided_at from then on).
 */
export function keepApproved(fileId, before) {
  const f = q('SELECT updated_at FROM files WHERE id = ?').get(fileId);
  if (!f || before == null) return;
  q("UPDATE approvals SET baseline_at = ? WHERE file_id = ? AND status = 'approved' AND decided_at IS NOT NULL AND ? <= COALESCE(baseline_at, decided_at)").run(f.updated_at, fileId, before);
}
