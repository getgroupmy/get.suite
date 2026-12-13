// Before the whole company is moved from Google: what "Check what Google allows" found that needs setting
// first (not what is merely left out here, like mail on a server without mail).
export const needSetting = (checks) => (checks || []).filter((c) => !c.ok && !c.skipped);

/** "2 things need setting first, or they are left out of the move" */
export const holdLine = (checks) => {
  const k = needSetting(checks).length;
  return k ? `${k} ${k === 1 ? 'thing needs' : 'things need'} setting first, or ${k === 1 ? 'it is' : 'they are'} left out of the move` : '';
};
