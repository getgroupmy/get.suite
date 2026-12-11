// Home's "Waiting on others": the approvals you asked for and the documents you sent for signature that
// nobody has finished yet, the most pressing first.

const names = (list) => (list.length <= 2 ? list.join(' and ') : `${list[0]} and ${list.length - 1} others`);

/**
 * One line each: { key, kind, name, file, who, due, overdue, at }.
 * Order: overdue first (longest overdue on top), then those with a day (soonest first), then the rest, oldest first.
 */
export function waitingOn(approvals = [], signatures = [], today = '', me = null) {
  const lines = [
    ...approvals.filter((a) => a.status === 'pending' && a.file).map((a) => {
      const left = a.reviewers.filter((r) => !r.decision).map((r) => r.name);
      return { key: `a${a.id}`, kind: 'approval', name: a.file.name, file: a.file, who: left.length ? `${names(left)} to approve` : 'to be approved', due: a.due || null, at: a.created_at };
    }),
    ...signatures.filter((s) => s.status === 'pending').map((s) => {
      const left = s.signers.filter((g) => !g.signed_at && g.user_id !== me).map((g) => g.name || g.email);
      const mine = s.signers.some((g) => !g.signed_at && me && g.user_id === me);
      return { key: `s${s.id}`, kind: 'signature', name: s.title, file: { id: s.file_id, kind: s.pdf ? 'file' : 'doc' }, pdf: !!s.pdf,
        who: left.length ? `${names(left)} to sign` : mine ? 'you to sign' : 'to be signed', due: s.due || null, at: s.created_at };
    }),
  ].map((l) => ({ ...l, overdue: !!(l.due && today && l.due < today) }));
  const rank = (l) => (l.overdue ? 0 : l.due ? 1 : 2);
  return lines.sort((x, y) => rank(x) - rank(y) || (x.due && y.due ? x.due.localeCompare(y.due) : 0) || (x.at || 0) - (y.at || 0));
}

/**
 * What "Remind all" says afterwards, from the two answers (approvals: { requests, reminded: [names] };
 * signatures: { requests, names: [names] }): who was reminded, each person once, and about how many requests.
 */
export function remindedSaying(a = {}, s = {}) {
  const n = (a.requests || 0) + (s.requests || 0);
  if (!n) return 'Everyone was reminded a short while ago';
  const who = [...new Set([...(a.reminded || []), ...(s.names || [])])].sort();
  const people = !who.length ? 'Reminders sent' : who.length <= 2 ? `Reminded ${who.join(' and ')}` : `Reminded ${who.length} people`;
  return `${people} about ${n === 1 ? '1 request' : `${n} requests`}`;
}
