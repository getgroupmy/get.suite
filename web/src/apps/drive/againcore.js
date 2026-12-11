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

/**
 * Before asking: which of the people ticked are out today, in words. `out` is what GET /time-off/out gives
 * ([{ user_id, name, back, half }]); '' when none of them is. "Kim Park is out, back Mon, Dec 21."
 */
export function awaySaying(out = [], chosen = new Set(), locale) {
  const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' });
  return out.filter((o) => chosen.has(o.user_id)).map((o) => (o.half ? `${o.name} is out for part of today.` : `${o.name} is out${o.back ? `, back ${day(o.back)}` : ''}.`)).join(' ');
}
