import { useEffect, useState } from 'react';
import { get } from './api.js';
import { statusWatcher } from './mailstatuscore.js';
import { giveUpAfter } from './slowcore.js';

// If the answer takes more than 10 seconds, carry on as if mail isn't set up (asked again on the next page load).
const watcher = statusWatcher(() => giveUpAfter(get('/mail/status'), 10000, null));
/** { enabled, address, identities } — fetched once per page load. */
export function useMailStatus() {
  const [status, setStatus] = useState(watcher.now());
  useEffect(() => watcher.watch(setStatus), []);
  return status;
}
