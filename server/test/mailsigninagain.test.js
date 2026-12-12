import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withSignInAgain } from '../src/mail/importer.js';

test('a mail import whose sign-in ran out signs in again and carries on; other failures are not retried', async () => {
  // The connection goes twice (as when an hour of access ends); the work is run again each time and finishes.
  let usable = true, signIns = 0, runs = 0;
  const copied = [];
  const conn = { usable: () => usable, again: async () => { signIns++; usable = true; } };
  const out = await withSignInAgain(conn, async () => {
    runs++;
    for (const m of [1, 2, 3, 4, 5, 6]) {
      if (copied.includes(m)) continue; // what was copied isn't copied again
      if ((m === 3 && signIns === 0) || (m === 5 && signIns === 1)) { usable = false; throw new Error('Connection not available'); }
      copied.push(m);
    }
    return 'done';
  });
  assert.deepEqual([out, runs, signIns, copied], ['done', 3, 2, [1, 2, 3, 4, 5, 6]]);
  // A failure with the connection still open (a broken message, a full mailbox) is passed on, not retried.
  let tries = 0;
  await assert.rejects(withSignInAgain(conn, async () => { tries++; throw new Error('Mailbox is full'); }), /Mailbox is full/);
  assert.deepEqual([tries, signIns], [1, 2]);
  // The server saying the sign-in is no longer good counts, even with the connection open.
  let once = 0;
  assert.equal(await withSignInAgain(conn, async () => { if (!once++) throw Object.assign(new Error('Invalid credentials'), { authenticationFailed: true }); return 'ok'; }), 'ok');
  assert.equal(signIns, 3);
  // With no way to sign in again (a password import), the failure is passed on as before.
  usable = false;
  await assert.rejects(withSignInAgain({ usable: () => false, again: null }, async () => { throw new Error('Connection not available'); }), /Connection not available/);
  // And it gives up after the limit rather than going round for ever.
  let n = 0;
  await assert.rejects(withSignInAgain({ usable: () => false, again: async () => { n++; } }, async () => { throw new Error('gone'); }, 3), /gone/);
  assert.equal(n, 3);
});
