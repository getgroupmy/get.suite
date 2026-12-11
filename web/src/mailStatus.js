import { useEffect, useState } from 'react';
import { get } from './api.js';
import { statusWatcher } from './mailstatuscore.js';

const watcher = statusWatcher(() => get('/mail/status'));
/** { enabled, address, identities } — fetched once per page load. */
export function useMailStatus() {
  const [status, setStatus] = useState(watcher.now());
  useEffect(() => watcher.watch(setStatus), []);
  return status;
}
