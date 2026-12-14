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

/** "2 things need setting first, or they are left out of the move" */
export const holdLine = (checks) => {
  const k = needSetting(checks).length;
  return k ? `${k} ${k === 1 ? 'thing needs' : 'things need'} setting first, or ${k === 1 ? 'it is' : 'they are'} left out of the move` : '';
};
