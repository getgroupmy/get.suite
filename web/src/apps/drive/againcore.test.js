import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keptDay } from './againcore.js';

test('the needed-by day carries over only while it has not passed', () => {
  const now = new Date(2026, 11, 11, 15, 0); // 11 Dec 2026, local
  assert.equal(keptDay('2026-12-14', now), '2026-12-14');
  assert.equal(keptDay('2026-12-11', now), '2026-12-11', 'today still counts');
  assert.equal(keptDay('2026-12-10', now), '', 'yesterday is dropped');
  assert.equal(keptDay('2027-01-02', now), '2027-01-02');
  assert.equal(keptDay(null, now), '');
  assert.equal(keptDay('', now), '');
  assert.equal(keptDay('next week', now), '');
  assert.equal(keptDay('2026-12-11', new Date(2026, 11, 11, 23, 59)), '2026-12-11', 'late in the day too');
});
