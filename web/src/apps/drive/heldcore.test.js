import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldText, addHeld } from './heldcore.js';

test('what trashing set aside, in words', () => {
  assert.equal(heldText(null), '');
  assert.equal(heldText({ signatures: 0, approvals: 0 }), '');
  assert.equal(heldText({ signatures: 1, approvals: 0 }), '1 signature request is set aside until it’s restored');
  assert.equal(heldText({ signatures: 0, approvals: 2 }), '2 approval requests are set aside until they’re restored');
  assert.equal(heldText({ signatures: 1, approvals: 1 }), '1 signature request and 1 approval request are set aside until they’re restored');
  assert.equal(heldText({ signatures: -3, approvals: 'x' }), '');
});
test('several trashed at once are added up', () => {
  assert.deepEqual(addHeld([{ signatures: 1, approvals: 0 }, undefined, { signatures: 2, approvals: 1 }]), { signatures: 3, approvals: 1 });
  assert.deepEqual(addHeld([]), { signatures: 0, approvals: 0 });
});
