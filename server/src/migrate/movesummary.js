// How a finished whole-company move went, said once: on the run's card, in the admin's notification and in the report.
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
