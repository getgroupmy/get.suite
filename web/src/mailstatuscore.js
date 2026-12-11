// Whether mail is set up, asked for once per page load and handed to everything that wants to know.
// Kept apart from React so the timing can be tested: an answer that arrives between a component drawing and its
// effect running used to be missed, which left Home on "Loading…" for good now and then.

/** Makes a watcher around `fetcher` (a function returning a promise of the status). */
export function statusWatcher(fetcher) {
  let cached = null, asking = null;
  return {
    /** What is known right now (null until the answer is in). */
    now: () => cached,
    /** Calls `set` with the status: at once when it is known, otherwise when the one shared request answers. Returns a function to stop listening. */
    watch(set) {
      if (cached) { set(cached); return () => {}; }
      let here = true;
      asking ||= Promise.resolve().then(fetcher).then((s) => { cached = s || null; return s; }).finally(() => { asking = null; });
      asking.then((s) => { if (here) set(s || { enabled: false }); }, () => { if (here) set({ enabled: false }); });
      return () => { here = false; };
    },
  };
}
