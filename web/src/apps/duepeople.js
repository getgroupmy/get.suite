// Who would be reminded right away, in words, for the question Settings asks before switching reminders on for files
// already shared: the names the server gives (up to five) and how many people in all.

/** "Lee Later has", "Lee Later and Nia Next have", "A, B and C have", "A, B and 3 more have"; "2 people have" with no names. */
export function duePeopleWords(names, total) {
  const p = [...new Set((Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && n.trim()))];
  const n = Math.max(Number(total) || 0, p.length);
  const verb = n === 1 ? 'has' : 'have';
  if (!p.length) return `${n === 1 ? '1 person' : `${n} people`} ${verb}`;
  const more = n - p.length;
  const who = more > 0 ? `${p.join(', ')} and ${more} more` : p.length > 1 ? `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}` : p[0];
  return `${who} ${verb}`;
}
