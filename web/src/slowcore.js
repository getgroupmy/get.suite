// A request that never answers shouldn't hold a whole page on "Loading…": after a while, carry on without it.

/**
 * `promise`'s answer, or `empty` when it fails or hasn't answered within `ms`. `onSlow` is called if it was given up on for
 * being slow (not when it failed). The timer is cleared as soon as the answer is in.
 */
export function giveUpAfter(promise, ms, empty, onSlow) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { onSlow?.(); resolve(empty); }, ms);
    Promise.resolve(promise).then((v) => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(empty); });
  });
}
