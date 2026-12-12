// Home's "Waiting on others": the approvals you asked for and the documents you sent for signature that
// nobody has finished yet, the most pressing first.

const names = (list) => (list.length <= 2 ? list.join(' and ') : `${list[0]} and ${list.length - 1} others`);
// One approval is enough: it waits for any one of them, not all.
const anyOf = (list) => (list.length <= 2 ? list.join(' or ') : `any of ${list.length} people`);

/**
 * One line each: { key, kind, id, name, file, who, due, overdue, at, remindable, remindedAt }.
 * remindable: a reminder would reach someone now (a reviewer at most once a day, a signature request once an hour);
 * remindedAt: when the last one went, while no other can go yet.
 * away: which of the people it waits for are out today, in words ('' when none): see outNote.
 * Order: overdue first (longest overdue on top), then those with a day (soonest first), then the rest, oldest first.
 */
export function waitingOn(approvals = [], signatures = [], today = '', me = null, now = Date.now(), out = []) {
  const lines = [
    ...approvals.filter((a) => a.status === 'pending' && a.file).map((a) => {
      const still = a.reviewers.filter((r) => !r.decision);
      const left = still.map((r) => r.name);
      const remindable = still.some((r) => !(r.reminded_at > now - 864e5));
      return { key: `a${a.id}`, kind: 'approval', id: a.id, remindable, remindedAt: !remindable && still.length ? Math.max(...still.map((r) => r.reminded_at)) : null, away: outNote(still.map((r) => r.id), out, undefined, still.length === 1), name: a.file.name, file: a.file, who: left.length ? `${a.any_one && left.length > 1 ? anyOf(left) : names(left)} to approve` : 'to be approved', due: a.due || null, at: a.created_at };
    }),
    ...signatures.filter((s) => s.status === 'pending').map((s) => {
      const others = s.signers.filter((g) => !g.signed_at && g.user_id !== me);
      const left = others.map((g) => g.name || g.email);
      const mine = s.signers.some((g) => !g.signed_at && me && g.user_id === me);
      const lately = s.reminded_at > now - 3600e3;
      return { key: `s${s.id}`, kind: 'signature', id: s.id, remindable: left.length > 0 && !lately, remindedAt: left.length && lately ? s.reminded_at : null, away: outNote(others.map((g) => g.user_id), out, undefined, others.length === 1), name: s.title, file: { id: s.file_id, kind: s.pdf ? 'file' : 'doc' }, pdf: !!s.pdf,
        who: left.length ? `${names(left)} to sign` : mine ? 'you to sign' : 'to be signed', due: s.due || null, at: s.created_at };
    }),
  ].map((l) => ({ ...l, overdue: !!(l.due && today && l.due < today) }));
  const rank = (l) => (l.overdue ? 0 : l.due ? 1 : 2);
  return lines.sort((x, y) => rank(x) - rank(y) || (x.due && y.due ? x.due.localeCompare(y.due) : 0) || (x.at || 0) - (y.at || 0));
}

/**
 * Which of these people (user ids) are out the whole of today, said shortly for a line: '' | 'Kim Park is out, back Thu, Dec 17'
 * (just 'out, back Thu, Dec 17' when `sole`: the line waits for nobody else) | 'Kim Park and Bo Lind are out' | '3 of them are out'. `out` is what GET /time-off/out gives; half days are left unsaid.
 */
export function outNote(ids = [], out = [], locale, sole = false) {
  const set = new Set(ids.filter(Boolean));
  const gone = out.filter((o) => set.has(o.user_id) && !o.half);
  if (!gone.length) return '';
  if (gone.length > 2) return `${gone.length} of them are out`;
  if (gone.length === 2) return `${gone[0].name} and ${gone[1].name} are out`;
  const back = gone[0].back ? `, back ${new Date(`${gone[0].back}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })}` : '';
  return sole ? `out${back}` : `${gone[0].name} is out${back}`; // the only one it waits for is named just before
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

/** How long something has waited, said only from the second day on: '' | 'waiting 2 days' … (whole days since it was asked). */
export function waitedSaying(at, now = Date.now()) {
  const days = Math.floor((now - at) / 864e5);
  return at > 0 && days >= 2 ? `waiting ${days} days` : '';
}
