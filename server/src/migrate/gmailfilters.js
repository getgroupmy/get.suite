// Gmail's filters (users.settings.filters) as mail filter rules here (mail/sieve.js). What can't be said here
// (search operators, a label kept in the Inbox, categories) leaves that filter out rather than guessing.

const plain = (v) => { const s = String(v ?? '').trim().replace(/^"(.*)"$/, '$1').trim(); return s && s.length <= 200 && !/[():{}"]|(^|\s)-\S|\sOR\s|\sAND\s|\sAROUND\s/.test(s) ? s : null; };
/** "a@x.com OR b@y.com" (also in brackets or braces) → ['a@x.com', 'b@y.com']; null when it is more than that. */
const anyOf = (v) => {
  const parts = String(v ?? '').trim().replace(/^[({](.*)[)}]$/, '$1').split(/\s+OR\s+|\s*,\s*/).map((x) => plain(x));
  return parts.length > 1 && parts.length <= 10 && parts.every(Boolean) ? parts : null;
};

/**
 * `filters` (Gmail's: [{ criteria, action }]) → { rules, left_out, need_label: [the ids of filters left out only
 * because their label's name isn't known] }. `labels` maps Gmail's label ids to their
 * names (user labels; none known: filters that file under a label are left out). `canForward(address)` says
 * whether a copy may go there.
 */
export function gmailFilterRules(filters, { labels = new Map(), canForward = () => true } = {}) {
  const rules = [];
  let left = 0;
  const needLabel = [];
  for (const f of Array.isArray(filters) ? filters.slice(0, 100) : []) {
    const c = f?.criteria || {}, a = f?.action || {};
    const conditions = [];
    let match = 'all', ok = true, unnamed = false;
    const text = [['from', c.from], ['to', c.to], ['subject', c.subject], ['body', c.query]].filter(([, v]) => String(v ?? '').trim());
    for (const [field, v] of text) {
      const one = plain(v), many = one ? null : anyOf(v);
      if (one) conditions.push({ field, op: 'contains', value: one });
      // (several senders: "any of", which only says the same when nothing else is asked)
      else if (many && text.length === 1 && !c.negatedQuery && !c.hasAttachment && !c.size) { match = 'any'; for (const value of many) conditions.push({ field, op: 'contains', value }); }
      else ok = false;
    }
    if (String(c.negatedQuery ?? '').trim()) { const v = plain(c.negatedQuery); if (v) conditions.push({ field: 'body', op: 'not_contains', value: v }); else ok = false; }
    if (c.hasAttachment) conditions.push({ field: 'attachment', op: 'has', value: '' });
    if (c.size) {
      const kb = Math.ceil(Number(c.size) / 1024);
      if (kb >= 1 && kb <= 100 * 1024 && ['larger', 'smaller'].includes(c.sizeComparison)) conditions.push({ field: 'size', op: c.sizeComparison === 'larger' ? 'over' : 'under', value: `${kb} KB` });
      else ok = false;
    }
    if (c.excludeChats && !conditions.length) ok = false;
    const add = (a.addLabelIds || []).map(String), remove = (a.removeLabelIds || []).map(String);
    const actions = { moveTo: null, markRead: remove.includes('UNREAD'), star: add.includes('STARRED'), forwardTo: null, delete: add.includes('TRASH'), stop: false };
    const own = add.filter((id) => !/^(STARRED|TRASH|SPAM|IMPORTANT|INBOX|UNREAD|CATEGORY_\w+)$/.test(id));
    const skipsInbox = remove.includes('INBOX');
    if (!actions.delete) {
      if (add.includes('SPAM')) actions.moveTo = 'Junk';
      else if (own.length === 1 && skipsInbox && labels.get(own[0])) actions.moveTo = labels.get(own[0]);
      else if (own.length === 1 && skipsInbox) unnamed = true;
      else if (own.length) ok = false; // a label kept in the Inbox, several labels, or a label whose name isn't known
      else if (skipsInbox) actions.moveTo = 'Archive';
    }
    if (a.forward) { if (canForward(String(a.forward).toLowerCase())) actions.forwardTo = String(a.forward).toLowerCase(); else ok = false; }
    if (ok && unnamed && conditions.length) { left += 1; if (f.id) needLabel.push(String(f.id)); continue; }
    if (!ok || unnamed || !conditions.length || !(actions.moveTo || actions.markRead || actions.star || actions.forwardTo || actions.delete)) { left += 1; continue; }
    const said = conditions.map((x) => (x.field === 'attachment' ? 'has an attachment' : x.field === 'size' ? `${x.op} ${x.value}` : `${x.field === 'body' ? (x.op === 'not_contains' ? 'without' : 'has') : x.field} ${x.value}`)).join(match === 'any' ? ' or ' : ', ');
    rules.push({ name: `From Gmail: ${said}`.slice(0, 100), enabled: true, match, conditions, actions });
  }
  return { rules, left_out: left, need_label: needLabel };
}
