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
