// Before the whole company is moved from Google: what "Check what Google allows" found that needs setting
// first (not what is merely left out here, like mail on a server without mail).
export const needSetting = (checks) => (checks || []).filter((c) => !c.ok && !c.skipped);

/** "Checked 3 min ago: Google allows everything the move uses" (checked: { at, failing, labels } from the server) */
export const checkedLine = (checked, now = Date.now()) => {
  if (!checked?.at) return '';
  const m = Math.max(0, Math.round((now - checked.at) / 60e3));
  const when = m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  const k = checked.failing || 0;
  return `Checked ${when}: ${k ? `${k} ${k === 1 ? 'thing' : 'things'} needed setting (${(checked.labels || []).join(', ')}${k > (checked.labels || []).length ? '…' : ''})` : 'Google allows everything the move uses'}${m >= 10 ? '. The one click checks again first' : ''}`;
};

/** How a run that isn't going ended, for the progress line: " · finished", or what cut it short and what happens next. */
export const endedLine = (run) => (run.status === 'stopped' ? ' · stopped (run it again for the rest)'
  : run.status === 'interrupted' ? ((run.resumed || 0) >= 3 || run.retry ? ' · cut short by a server restart (run it again for the rest)' : ' · cut short by a server restart: it picks itself up within a minute of the server being back')
    : ` · finished${run.resumed ? ` (picked up again after ${run.resumed === 1 ? 'a server restart' : `${run.resumed} server restarts`})` : ''}`);

/** "2 things need setting first, or they are left out of the move" */
export const holdLine = (checks) => {
  const k = needSetting(checks).length;
  return k ? `${k} ${k === 1 ? 'thing needs' : 'things need'} setting first, or ${k === 1 ? 'it is' : 'they are'} left out of the move` : '';
};

/**
 * How a finished move went, in a sentence or two, with the one next thing to do (from the run and its own count
 * against Google). → { ok, text, next } — null while it is going, or when it was stopped or cut short.
 */
export const moveSummary = (run) => {
  if (!run || run.status !== 'done') return null;
  const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  const people = run.people || [], tried = people.filter((p) => p.status !== 'skipped');
  const unread = people.filter((p) => p.status === 'error').length;
  const drives = (run.drives || []).filter((d) => d.status !== 'error').length;
  const v = run.verified || null;
  const chat = v?.chat ? v.chat[0] : 0;
  // What a setting at Google kept out (the card's red lines say which).
  const blocked = [run.error, run.mail_error, run.drives_error, run.chat_error, run.forms_error, run.groups_error, run.tasks_error, run.keep_error, ...(run.notes || [])].filter(Boolean).length;
  const second = people.filter((p) => p.second_try && p.status === 'done').length + people.reduce((a, p) => a + (p.second_files || 0), 0)
    + (run.drives || []).reduce((a, d) => a + (d.second_files || 0), 0) + (run.chat?.second_spaces || 0);
  const scope = [n(people.length, 'person', 'people'), drives > 0 && n(drives, 'shared drive', 'shared drives'), chat > 0 && n(chat, 'Chat conversation', 'Chat conversations')].filter(Boolean).join(', ');
  const ok = !!v?.ok && !unread && !blocked;
  const text = `${v?.ok ? `Everything at Google is here: ${scope}.`
    : v ? `Not everything is here yet: ${n(v.short.length, 'is', 'are')} short of what ${v.short.length === 1 ? 'it has' : 'they have'} at Google (${v.short.slice(0, 2).join('; ')}${v.short.length > 2 ? '…' : ''}).`
      : `The move went through ${n(tried.length, 'person', 'people')}; it wasn’t counted against Google.`}${unread ? ` ${n(unread, 'person', 'people')} couldn’t be read, even on a second try.` : ''}${second ? ` ${n(second, 'thing', 'things')} came on the run’s own second try.` : ''}`;
  const next = blocked ? `Next: ${n(blocked, 'thing was', 'things were')} left out because of a setting at Google. The red ${blocked === 1 ? 'line says' : 'lines say'} what to set; then Bring what’s new since.`
    : v && !v.ok ? (v.can_retry ? 'Next: Retry what’s missing brings just that again.' : 'Next: Bring what’s new since, then Verify the move.')
      : unread ? 'Next: Bring what’s new since tries them again.'
        : !v ? 'Next: Verify the move counts what is at Google against what is here.'
          : 'Nothing left to do here: Ready to switch? lists what remains before you stop using Google.';
  return { ok, text, next };
};
