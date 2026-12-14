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
