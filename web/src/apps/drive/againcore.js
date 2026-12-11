// Asking or sending again: what carries over from the request before.

const pad = (n) => String(n).padStart(2, '0');

/** The needed-by day (YYYY-MM-DD) of the earlier request, kept only while it is today or still to come; '' otherwise. */
export function keptDay(due, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due || '')) return '';
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return due >= today ? due : '';
}

/** Who was reminded, for a message: one or two by name, more as a count; without names, the count alone ("2 people"). */
export function whoSaying(names = [], count = names.length) {
  const who = [...new Set(names)];
  if (who.length && who.length <= 2) return who.join(' and ');
  const n = who.length || count || 0;
  return n === 1 ? '1 person' : `${n} people`;
}
