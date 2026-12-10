// Who would be reminded right away, in words, for the question Settings asks before switching reminders on for files
// already shared: the names the server gives (up to five) and how many people in all.

/** "Lee Later has", "Lee Later and Nia Next have", "A, B and C have", "A, B and 3 more have"; "2 people have" with no names. */
// “A”, “B” and 2 more files — the files a reminder would be about (names: the few the server gave; total: how many in all).
export function dueFilesWords(names, total) {
  const f = (Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && n.trim()).map((n) => `“${n}”`);
  const n = Math.max(Number(total) || 0, f.length);
  if (!f.length) return n === 1 ? '1 file' : `${n} files`;
  const more = n - f.length;
  if (more > 0) return `${f.join(', ')} and ${more} more ${more === 1 ? 'file' : 'files'}`;
  return f.length > 1 ? `${f.slice(0, -1).join(', ')} and ${f[f.length - 1]}` : f[0];
}

// “Lee Later is reminded within the hour” — after switching reminders on for files someone has had a while.
export function dueSoonWords(names, total) {
  const w = duePeopleWords(names, total);
  return `${w.replace(/ has$/, ' is').replace(/ have$/, ' are')} reminded within the hour`;
}

export function duePeopleWords(names, total) {
  const p = [...new Set((Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && n.trim()))];
  const n = Math.max(Number(total) || 0, p.length);
  const verb = n === 1 ? 'has' : 'have';
  if (!p.length) return `${n === 1 ? '1 person' : `${n} people`} ${verb}`;
  const more = n - p.length;
  const who = more > 0 ? `${p.join(', ')} and ${more} more` : p.length > 1 ? `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}` : p[0];
  return `${who} ${verb}`;
}
