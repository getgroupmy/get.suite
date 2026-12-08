// “Who changed this line?” in a text file's preview: what the server found (see /files/:id/line-history), in words.
const whenOf = (ms) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** r: { line, by, at, version, line_then, earliest, original, was }; when: how a time is written. */
export function whoChangedWords(r, when = whenOf) {
  const by = r.by || 'someone no longer here', n = Number(r.line).toLocaleString('en'), at = when(r.at);
  if (r.original) return `Line ${n} is as it was when the file was added by ${by}, ${at}.`;
  if (r.earliest) return `Line ${n} hasn’t changed since the earliest version kept (${at}, saved by ${by}).`;
  const moved = r.line_then && r.line_then !== r.line ? ` It was line ${Number(r.line_then).toLocaleString('en')} then.` : '';
  const was = typeof r.was === 'string' ? (r.was.trim() ? ` Before, it read “${r.was.trim()}”.` : ' Before, it was a blank line.') : '';
  return `Line ${n} was ${r.was === null ? 'added' : 'last changed'} by ${by}, ${at}${r.version ? '' : ' (the latest save)'}.${moved}${was}`;
}

/** The line's earlier wordings (r.earlier, latest first), a sentence each: what it read, who wrote that and when. */
export function earlierWords(r, when = whenOf) {
  return (r.earlier || []).map((e) => {
    const by = e.by || 'someone no longer here', text = String(e.text || '').trim() ? `“${String(e.text).trim()}”` : 'A blank line';
    if (e.original) return `${text}: as the file was added by ${by}, ${when(e.at)}`;
    if (e.earliest) return `${text}: in the earliest version kept (${when(e.at)}, saved by ${by})`;
    return `${text}: ${e.was === null ? 'added' : 'written'} by ${by}, ${when(e.at)}`;
  });
}

/** “Kim Park changed 3 lines since you last opened this file (8 Dec, 18:35)”: since is { at, by: [names], lines, removed }. */
export function sinceWords(since, when = whenOf) {
  const by = since.by || [], who = !by.length ? 'Someone' : by.length === 1 ? by[0] : by.length === 2 ? `${by[0]} and ${by[1]}` : `${by[0]} and ${by.length - 1} others`;
  const n = (since.lines || []).length, gone = since.removed || 0, count = (k) => `${k.toLocaleString('en')} line${k === 1 ? '' : 's'}`;
  const what = n && gone ? `changed ${count(n)} and took out ${count(gone)}` : n ? `changed ${count(n)}` : `took out ${count(gone)}`;
  return `${who} ${what} since you last opened this file (${when(since.at)})`;
}

/** The file's text with line n (1-based) reading `line` instead; null when there's no such line. */
export function withLine(text, n, line) {
  const all = String(text).split('\n');
  if (!Number.isInteger(n) || n < 1 || n > all.length || (n === all.length && all[n - 1] === '' && all.length > 1)) return null;
  const cr = all[n - 1].endsWith('\r') && !String(line).endsWith('\r') ? '\r' : ''; // a Windows line end stays
  all[n - 1] = `${line}${cr}`;
  return all.join('\n');
}
