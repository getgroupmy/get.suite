// What to say after moving things to the Trash that had requests still waiting on them.
const n = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`;

/** { signatures, approvals } (how many were still waiting) → a sentence for the toast, or '' when none. */
export function heldText(held) {
  const s = Math.max(0, held?.signatures | 0), a = Math.max(0, held?.approvals | 0);
  if (!s && !a) return '';
  const parts = [s && n(s, 'signature request'), a && n(a, 'approval request')].filter(Boolean);
  return `${parts.join(' and ')} ${s + a === 1 ? 'is' : 'are'} set aside until ${s + a === 1 ? 'it’s' : 'they’re'} restored`;
}

/** Add up what several trashed things held. */
export const addHeld = (list) => list.reduce((t, h) => ({ signatures: t.signatures + (h?.signatures | 0), approvals: t.approvals + (h?.approvals | 0) }), { signatures: 0, approvals: 0 });
