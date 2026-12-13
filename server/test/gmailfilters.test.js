import test from 'node:test';
import assert from 'node:assert/strict';
import { gmailFilterRules } from '../src/migrate/gmailfilters.js';
import { normalizeRules } from '../src/mail/sieve.js';

test('Gmail filters become rules here; what can’t be said here is left out', () => {
  const labels = new Map([['Label_1', 'Clients/Acme']]);
  const out = gmailFilterRules([
    { criteria: { from: 'news@shop.example' }, action: { removeLabelIds: ['INBOX', 'UNREAD'] } }, // skip the Inbox, read
    { criteria: { from: 'acme.example', subject: 'Invoice', hasAttachment: true }, action: { addLabelIds: ['Label_1'], removeLabelIds: ['INBOX'] } },
    { criteria: { from: 'a@x.example OR b@y.example' }, action: { addLabelIds: ['STARRED'] } },
    { criteria: { query: 'unsubscribe', negatedQuery: 'invoice', size: 5 * 1024 * 1024, sizeComparison: 'larger' }, action: { addLabelIds: ['TRASH'] } },
    { criteria: { to: 'jobs@acme.com' }, action: { forward: 'HR@acme.com' } },
    { criteria: { from: 'spammy.example' }, action: { addLabelIds: ['SPAM'] } },
    // Left out: a label kept in the Inbox, search operators, a forward that isn't allowed, a category, an unknown label, nothing to do.
    { criteria: { from: 'boss@acme.com' }, action: { addLabelIds: ['Label_1'] } },
    { criteria: { query: 'has:drive OR list:x' }, action: { removeLabelIds: ['INBOX'] } },
    { criteria: { from: 'x@x.example' }, action: { forward: 'me@elsewhere.example' } },
    { criteria: { from: 'promo@x.example' }, action: { addLabelIds: ['CATEGORY_PROMOTIONS'] } },
    { id: 'f11', criteria: { from: 'y@x.example' }, action: { addLabelIds: ['Label_9'], removeLabelIds: ['INBOX'] } },
    { criteria: {}, action: { removeLabelIds: ['INBOX'] } },
  ], { labels, canForward: (a) => a.endsWith('@acme.com') });
  assert.equal(out.left_out, 6);
  assert.deepEqual(out.need_label, ['f11']); // (only its label's name is missing)
  assert.deepEqual(out.rules.map((r) => [r.name, r.match, r.conditions.map((c) => `${c.field} ${c.op} ${c.value}`.trim()).join('; '), Object.entries(r.actions).filter(([, v]) => v).map(([k, v]) => (v === true ? k : `${k}=${v}`)).join(' ')]), [
    ['From Gmail: from news@shop.example', 'all', 'from contains news@shop.example', 'moveTo=Archive markRead'],
    ['From Gmail: from acme.example, subject Invoice, has an attachment', 'all', 'from contains acme.example; subject contains Invoice; attachment has', 'moveTo=Clients/Acme'],
    ['From Gmail: from a@x.example or from b@y.example', 'any', 'from contains a@x.example; from contains b@y.example', 'star'],
    ['From Gmail: has unsubscribe, without invoice, over 5120 KB', 'all', 'body contains unsubscribe; body not_contains invoice; size over 5120 KB', 'delete'],
    ['From Gmail: to jobs@acme.com', 'all', 'to contains jobs@acme.com', 'forwardTo=hr@acme.com'],
    ['From Gmail: from spammy.example', 'all', 'from contains spammy.example', 'moveTo=Junk'],
  ]);
  // Every one is a rule the filters here accept as it is.
  assert.equal(normalizeRules(out.rules).length, 6);
  assert.deepEqual(gmailFilterRules(null), { rules: [], left_out: 0, need_label: [] });
});
