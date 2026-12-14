// Sign-in links for people whose accounts were made for them (Move the whole company here makes everyone's at once):
// instead of the admin handing out the passwords shown once, each person gets a one-time link to choose their own,
// which the admin can copy, or have emailed to the person's home address (the recovery address Google had for them).
import crypto from 'node:crypto';
import { q, tx } from '../db.js';
import { smtpFor } from '../mail/imap.js';
import { mailEnabled } from '../mail/config.js';

export const LINK_DAYS = 7;
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
let ready = false;
const ensure = () => {
  if (ready) return;
  // (the table is made with "Forgot password?"; a link made here is marked as a welcome, for the page it opens)
  q(`CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER)`).run();
  if (!q('PRAGMA table_info(password_resets)').all().some((c) => c.name === 'welcome')) q('ALTER TABLE password_resets ADD COLUMN welcome INTEGER').run();
  // (the last time each person was reminded to sign in: by email from here, or asked directly by an admin)
  q(`CREATE TABLE IF NOT EXISTS signin_nudges (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, how TEXT NOT NULL, by_id TEXT)`).run();
  ready = true;
};

/** How a link is emailed (replaceable in tests): from the person's own new address, to their home address. */
let welcomeMailer = async (user, to, link, company) => {
  await smtpFor(user).sendMail({
    from: { name: company || 'Workspace', address: user.username }, to, subject: `Your new ${company || 'Workspace'} account is ready`,
    text: [`${company || 'Your company'} has moved to Workspace, and your account ${user.username} is ready.`, '',
      `Choose your password here (the link works once, for ${LINK_DAYS} days):`, link, '',
      'Your calendars, contacts, files and Chat are already there.'].join('\n'),
  });
};
export const setWelcomeMailer = (fn) => { welcomeMailer = fn; };

/** Those who haven't chosen a password of their own yet (the accounts made for them), other than `exceptId`. */
export const waitingForPassword = (orgId, exceptId) => q('SELECT id, username, name, recovery_email FROM users WHERE org_id = ? AND disabled = 0 AND must_change_password = 1 AND id != ? ORDER BY name')
  .all(orgId, exceptId || '');

/**
 * A fresh one-time link for each of them (any earlier link of theirs stops working), and with `send` (when this
 * server sends mail) each one emailed to their home address. → { people: [{ name, username, link, sent?, send_error?,
 * no_address? }], expires_at, can_email }. The links are only ever in this answer: what is kept is their hash.
 */
export async function makeSignInLinks(orgId, { base, exceptId, send = false, company = null, mail = mailEnabled() } = {}) {
  ensure();
  const t = Date.now(), expires = t + LINK_DAYS * 864e5;
  const people = waitingForPassword(orgId, exceptId).map((u) => ({ ...u, token: crypto.randomBytes(32).toString('base64url') }));
  tx(() => {
    for (const p of people) {
      q('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(t, p.id); // (only the newest works)
      q('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, welcome) VALUES (?, ?, ?, ?, 1)').run(hash(p.token), p.id, t, expires);
    }
  });
  const out = [];
  for (const p of people) {
    const link = `${base}/reset/${p.token}`;
    const row = { name: p.name, username: p.username, link, ...(!p.recovery_email && { no_address: true }) };
    if (send && mail && p.recovery_email) {
      try { await welcomeMailer(p, p.recovery_email, link, company); row.sent = p.recovery_email; }
      catch (e) { row.send_error = String(e.message || e).slice(0, 200); }
    }
    out.push(row);
  }
  return { people: out, expires_at: expires, can_email: !!mail && out.some((p) => !p.no_address) };
}
/** How a reminder to sign in is emailed to someone who has a password already (replaceable in tests). */
let reminderMailer = async (user, to, address, company) => {
  await smtpFor(user).sendMail({
    from: { name: company || 'Workspace', address: user.username }, to, subject: `${company || 'Your company'} has moved: sign in to your new account`,
    text: [`${company || 'Your company'} has moved to Workspace, and you haven't signed in to your new account yet.`, '',
      `Sign in at ${address} as ${user.username}, with the password you chose.`, '',
      'Your mail, calendars, contacts, files and Chat are all there now.'].join('\n'),
  });
};
export const setReminderMailer = (fn) => { reminderMailer = fn; };

/**
 * A reminder to sign in, emailed to the home address of each of `ids` (active people of the company, never
 * `exceptId`): someone still to choose a password gets a fresh one-time link (any earlier one stops working), anyone
 * else where to sign in. Someone emailed so in the last day isn't emailed again (`already`).
 * → { sent, no_address, failed, already } (counts only: the links are never kept or returned).
 */
export async function remindToSignIn(orgId, ids, { base, exceptId, company = null } = {}) {
  ensure();
  const want = new Set((Array.isArray(ids) ? ids : []).map(String));
  const people = q('SELECT id, username, name, recovery_email, must_change_password FROM users WHERE org_id = ? AND disabled = 0 AND id != ? ORDER BY name')
    .all(orgId, exceptId || '').filter((u) => want.has(u.id));
  const out = { sent: 0, no_address: 0, failed: 0, already: 0 };
  const lately = nudgedSince(orgId, Date.now() - 864e5);
  for (const p of people) {
    if (!p.recovery_email) { out.no_address++; continue; }
    if (lately.get(p.id)?.how === 'email') { out.already++; continue; }
    try {
      if (p.must_change_password) {
        const token = crypto.randomBytes(32).toString('base64url'), t = Date.now();
        tx(() => {
          q('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(t, p.id);
          q('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, welcome) VALUES (?, ?, ?, ?, 1)').run(hash(token), p.id, t, t + LINK_DAYS * 864e5);
        });
        await welcomeMailer(p, p.recovery_email, `${base}/reset/${token}`, company);
      } else await reminderMailer(p, p.recovery_email, base, company);
      nudged(p.id, 'email', exceptId);
      out.sent++;
    } catch { out.failed++; }
  }
  return out;
}
const nudged = (id, how, by) => q('INSERT INTO signin_nudges (user_id, at, how, by_id) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET at = excluded.at, how = excluded.how, by_id = excluded.by_id')
  .run(id, Date.now(), how, by || null);
/** Those of `ids` (the company's active people) an admin has asked directly to sign in: kept as reminded now. → how many */
export function markAsked(orgId, ids, byId) {
  ensure();
  const want = new Set((Array.isArray(ids) ? ids : []).map(String));
  const people = q('SELECT id FROM users WHERE org_id = ? AND disabled = 0').all(orgId).filter((u) => want.has(u.id));
  tx(() => { for (const p of people) nudged(p.id, 'asked', byId); });
  return people.length;
}
/** The company's people reminded (by email or asked directly) since `since`: Map id → { at, how }. */
export function nudgedSince(orgId, since) {
  ensure();
  return new Map(q('SELECT n.user_id, n.at, n.how FROM signin_nudges n JOIN users u ON u.id = n.user_id WHERE u.org_id = ? AND n.at >= ?').all(orgId, since).map((r) => [r.user_id, { at: r.at, how: r.how }]));
}
/** Is this reset link one made as a welcome? (the page then says "choose your password") */
export const isWelcome = (tokenHash) => { ensure(); return !!q('SELECT welcome FROM password_resets WHERE token_hash = ?').get(tokenHash)?.welcome; };
