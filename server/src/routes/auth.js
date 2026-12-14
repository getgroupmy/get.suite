import { Router } from 'express';
import { sweepSoon } from '../livesessions.js';
import { rulesOf, rulesText, breachCount } from '../passwordrules.js';
import { networkAllowed, NETWORK_REFUSED } from '../netrules.js';
import { q, tx } from '../db.js';
import { str, bad, HttpError } from '../util.js';
import {
  verifyPassword, createSession, destroySession, setSessionCookie, clearSessionCookie, tokenFromReq,
  requireAuth, validateNewPassword, hashPassword, userFromToken, idleOf, sessionId, describeDevice,
  newUserRow,
} from '../auth.js';
import { validAddress, orgMemberIds } from '../tenancy.js';
import { sendTo } from '../hub.js';
import * as guard from '../security/guard.js';
import { securityActivity } from '../securityactivity.js';
import { createOrg } from '../tenancy.js';
import { setMailPassword, setMailAppPassword, mailEnabled, MAIL_HOSTNAME } from '../mail/config.js';
import crypto from 'node:crypto';
import * as twoFactor from '../twofactor.js';
import { verifyRegistration, verifyAssertion, b64url, ALLOWED_ALGS } from '../webauthn.js';
import { newChallenge, takeChallenge, passkeysOf, passkeyById, MAX_PASSKEYS } from '../passkeys.js';
import { otpauthUrl } from '../totp.js';
import { audit } from '../audit.js';
import { newDeviceSignIn, passkeyChanged, accountChanged } from '../alerts.js';
import { smtpFor } from '../mail/imap.js';
import { ssoOf, orgForEmail, discover, newAttempt, takeAttempt, verifyIdToken, emailOf, ssoRequiredFor, ssoRequiredMessage, nameOf } from '../sso.js';
import { baseUrl } from './calendar.js';
import { isWelcome } from '../migrate/signinlinks.js';

// "Forgot password?": a link (valid for an hour, once) sent to the personal recovery address someone
// added in Settings. The reply never says whether the account exists or has an address.
if (!q('PRAGMA table_info(users)').all().some((c) => c.name === 'recovery_email')) q('ALTER TABLE users ADD COLUMN recovery_email TEXT').run();
q(`CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
)`).run();
const RESET_MINUTES = 60;
const resetHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const EMAIL_RE = /^[^\s@"<>]+@[^\s@"<>]+\.[^\s@"<>]+$/;
const resetAsks = new Map(); // "user:<id>" / "ip:<ip>" -> times asked in the last hour
function tooMany(key, max) {
  const t = Date.now();
  const list = (resetAsks.get(key) || []).filter((x) => x > t - 36e5);
  resetAsks.set(key, [...list, t]);
  return list.length >= max;
}
/** How the link is sent (replaceable in tests): from the person's own address, to their recovery address. */
let resetMailer = async (user, to, link) => {
  await smtpFor(user).sendMail({
    from: { name: 'Workspace', address: user.username }, to, subject: 'Reset your Workspace password',
    text: [`Someone (hopefully you) asked to reset the password for ${user.username}.`, '', `Choose a new password here (the link works once, for ${RESET_MINUTES} minutes):`, link, '',
      'If it wasn’t you, ignore this email: your password stays as it is.'].join('\n'),
  });
};
export const setResetMailer = (fn) => { resetMailer = fn; };

/**
 * At sign-in, with the password right: when the company refuses passwords known from data breaches, look
 * this one up too (passwords chosen before the rule, or that leaked since). Found: they choose a new one
 * before going on, and it's in the activity log. → true when it was found.
 */
async function checkLeakedAtSignIn(req, userId, password) {
  const u = q('SELECT id, org_id, username, pw_leaked FROM users WHERE id = ?').get(userId);
  if (!u || !rulesOf(u.org_id).breached) return false;
  const n = await breachCount(password, { timeout: 2500 });
  if (!(n > 0)) return false;
  if (!u.pw_leaked) audit(req, 'password.leaked', { actor: null, org: u.org_id, target: u.username, details: { breaches: n } });
  q('UPDATE users SET must_change_password = 1, pw_leaked = COALESCE(pw_leaked, ?) WHERE id = ?').run(Date.now(), userId);
  return true;
}

export default function authRoutes({ secureCookies }) {
  const r = Router();
  const startSession = (req, res, userId, method = 'password') => {
    const token = createSession(userId, { userAgent: req.headers['user-agent'] || '', ip: req.ip, method });
    newDeviceSignIn(userId, describeDevice(req.headers['user-agent'] || ''), req.ip);
    setSessionCookie(res, token, secureCookies === true || (secureCookies === 'auto' && req.secure));
    return userFromToken(token);
  };

  // This site, as passkeys see it: its address and host name.
  const site = (req) => {
    const origin = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    return { origin, rpId: new URL(origin).hostname };
  };

  r.get('/status', (req, res) => {
    const count = q('SELECT COUNT(*) AS n FROM users').get().n;
    res.json({ needsSetup: count === 0, can_reset: mailEnabled(), user: userFromToken(tokenFromReq(req), { idleMs: idleOf(req) }) });
  });

  // First run: create the first company, its domain and the platform owner.
  r.post('/setup', (req, res) => {
    const { userId } = tx(() => {
      if (q('SELECT COUNT(*) AS n FROM users').get().n > 0) throw new HttpError(409, 'Already set up');
      const b = req.body;
      return createOrg({ name: b.org_name, domain: b.domain, adminName: b.name, adminLocal: b.local, adminPassword: b.password, isSuper: true });
    });
    res.json({ user: startSession(req, res, userId) });
  });

  // Sign in with the full email address.
  r.post('/login', async (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const verdict = guard.check(req.ip, username);
    if (verdict.action === 'reject') throw new HttpError(429, 'Too many failed sign-ins from your network. Try again later.');
    if (verdict.action === 'delay') await new Promise((r) => setTimeout(r, verdict.seconds * 1000));
    const row = q('SELECT id, password_hash, mail_hash, disabled FROM users WHERE username = ?').get(username);
    if (!row || row.disabled || !verifyPassword(password, row.password_hash)) {
      guard.recordFailure({ ip: req.ip, login: username, fp: guard.passwordFingerprint(password), service: 'web' });
      if (row) audit(req, 'sign-in.failed', { actor: null, org: q('SELECT org_id FROM users WHERE id = ?').get(row.id)?.org_id ?? null, target: username, details: { reason: row.disabled ? 'disabled' : 'password' } });
      throw new HttpError(401, 'Wrong email address or password');
    }
    // Only from the company's own networks, when it says so (the password was right: not a failed guess).
    { const u = q('SELECT id, org_id, is_super FROM users WHERE id = ?').get(row.id); if (!networkAllowed(u, req.ip)) throw new HttpError(403, NETWORK_REFUSED); }
    // The company signs in through its identity provider only (admins keep their password).
    { const label = ssoRequiredFor(row.id); if (label) throw new HttpError(403, ssoRequiredMessage(label)); }
    // Accounts created before email existed get their mailbox password on next sign-in.
    if (!row.mail_hash) setMailPassword(row.id, password);
    // A password known from data breaches (when the company says so): a new one before going on.
    await checkLeakedAtSignIn(req, row.id, password);
    // Two-step verification: the password was right; now ask for the code (no session yet).
    if (twoFactor.isEnabled(row.id)) return res.json({ twoFactor: true, ticket: twoFactor.newTicket(row.id) });
    // No app, but passkeys, and the company requires two steps: the passkey is the second step.
    if (q('SELECT o.require_2fa FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.id = ?').get(row.id)?.require_2fa && passkeysOf(row.id).length) {
      const ticket = b64url(crypto.randomBytes(18));
      const challenge = newChallenge(`login:${ticket}`, row.id);
      return res.json({ passkeyStep: true, ticket, options: { challenge, rpId: site(req).rpId, userVerification: 'required', timeout: 120000, allowCredentials: passkeysOf(row.id).map((p) => ({ type: 'public-key', id: p.id })) } });
    }
    const u = startSession(req, res, row.id);
    audit(req, 'sign-in', { actor: u, target: u.username });
    res.json({ user: u });
  });

  // ---- Single sign-on with the company's identity provider (sso.js) ----
  // Whether an address's company signs in that way: { sso: "Microsoft" } or { sso: null }. By domain only.
  r.get('/sso/check', (req, res) => {
    const orgId = orgForEmail(req.query.email);
    const sso = orgId && ssoOf(orgId);
    res.json({ sso: sso ? sso.label : null, required: !!(sso && q('SELECT sso_required FROM orgs WHERE id = ?').get(orgId)?.sso_required) });
  });
  // Off to the provider, with a one-time state, a nonce and a PKCE challenge.
  r.get('/sso/start', async (req, res) => {
    const email = String(req.query.email || '').trim().toLowerCase();
    const orgId = orgForEmail(email);
    const sso = orgId && ssoOf(orgId);
    if (!sso) return res.redirect(`/login?sso_error=${encodeURIComponent('Your company doesn’t sign in that way: use your password')}`);
    let d;
    try { d = await discover(sso.issuer); } catch (e) { return res.redirect(`/login?sso_error=${encodeURIComponent(`${sso.label} can’t be reached right now (${e.message}). Try again, or use your password.`)}`); }
    const next = /^\/(?![/\\])[\w\-./?=&%#]*$/.test(String(req.query.next || '')) ? String(req.query.next) : null; // only a page here
    const a = newAttempt(orgId, Date.now(), next);
    const u = new URL(d.authorization_endpoint);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: sso.clientId, redirect_uri: `${baseUrl(req)}/api/auth/sso/callback`, scope: 'openid email profile',
      state: a.state, nonce: a.nonce, code_challenge: a.challenge, code_challenge_method: 'S256', ...(email.includes('@') && { login_hint: email }) })) u.searchParams.set(k, v);
    res.redirect(u.toString());
  });
  // Back from the provider: the code swapped for an ID token, checked, and the person signed in.
  r.get('/sso/callback', async (req, res) => {
    const fail = (why) => res.redirect(`/login?sso_error=${encodeURIComponent(why)}`);
    if (req.query.error) return fail(`Your company’s sign-in said no: ${String(req.query.error_description || req.query.error).slice(0, 200)}`);
    const a = takeAttempt(req.query.state);
    if (!a) return fail('That sign-in took too long or was used already. Try again.');
    const sso = ssoOf(a.org_id);
    if (!sso) return fail('Your company no longer signs in that way: use your password');
    let claims;
    try {
      const d = await discover(sso.issuer);
      const r2 = await fetch(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code || ''), redirect_uri: `${baseUrl(req)}/api/auth/sso/callback`, client_id: sso.clientId, client_secret: sso.secret, code_verifier: a.verifier }) });
      const tok = await r2.json().catch(() => ({}));
      if (!r2.ok || !tok.id_token) throw new Error(tok.error_description || tok.error || `the provider answered ${r2.status}`);
      const jwks = await (await fetch(d.jwks_uri, { signal: AbortSignal.timeout(10000) })).json();
      claims = verifyIdToken(tok.id_token, { issuer: sso.issuer, clientId: sso.clientId, nonce: a.nonce, jwks });
    } catch (e) {
      audit(req, 'sign-in.failed', { actor: null, org: a.org_id, target: null, details: { reason: 'sso', error: String(e.message).slice(0, 200) } });
      return fail(`Signing in with ${sso.label} didn’t work: ${e.message}`);
    }
    const email = emailOf(claims);
    let row = email && q('SELECT id, username, disabled FROM users WHERE username = ? AND org_id = ?').get(email, a.org_id);
    // New to Workspace, and the company creates accounts on first sign-in: on one of its domains, an address
    // nobody (or no alias or shared mailbox) has yet. A random password they never need (they sign in this way).
    if (!row && email && q('SELECT sso_create FROM orgs WHERE id = ?').get(a.org_id)?.sso_create) {
      try {
        const [local, domain] = email.split('@');
        const username = validAddress(local, domain, a.org_id);
        const id = newUserRow({ orgId: a.org_id, username, name: nameOf(claims, username), password: crypto.randomBytes(24).toString('base64url') });
        audit(req, 'user.create', { actor: null, org: a.org_id, target: username, details: { sso: sso.label } });
        sendTo(orgMemberIds(a.org_id), { type: 'directory-changed' });
        row = { id, username, disabled: 0 };
      } catch (e) {
        audit(req, 'sign-in.failed', { actor: null, org: a.org_id, target: email, details: { reason: 'sso', error: `not created: ${e.message}` } });
        return fail(`An account for ${email} couldn’t be made here (${e.message}). Ask your admin.`);
      }
    }
    if (!row || row.disabled) {
      audit(req, 'sign-in.failed', { actor: null, org: a.org_id, target: email || null, details: { reason: 'sso', error: row ? 'disabled' : 'no such account' } });
      return fail(email ? `${email} has no Workspace account here. Ask your admin.` : `${sso.label} didn’t say which email address you have`);
    }
    { const u = q('SELECT id, org_id, is_super FROM users WHERE id = ?').get(row.id); if (!networkAllowed(u, req.ip)) return fail(NETWORK_REFUSED); }
    // Workspace's own two-step verification still applies to those who have it.
    if (twoFactor.isEnabled(row.id)) return res.redirect(`/login?sso_ticket=${encodeURIComponent(twoFactor.newTicket(row.id, 'sso'))}`);
    // The company requires two steps and their second is a passkey: sign in with it (it's both steps).
    if (q('SELECT o.require_2fa FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.id = ?').get(row.id)?.require_2fa && passkeysOf(row.id).length) {
      audit(req, 'sign-in.failed', { actor: null, org: a.org_id, target: row.username, details: { reason: 'sso', error: 'passkey needed' } });
      return fail(`Your company asks for two steps, and yours is a passkey: use “Use a passkey” below to sign in.`);
    }
    const u = startSession(req, res, row.id, 'sso');
    audit(req, 'sign-in', { actor: u, target: u.username, details: { sso: sso.label } });
    res.redirect(a.next_path || '/');
  });

  // Second step: a code from the authenticator app, or a recovery code.
  r.post('/login/code', async (req, res) => {
    const verdict = guard.check(req.ip, '');
    if (verdict.action === 'reject') throw new HttpError(429, 'Too many failed sign-ins from your network. Try again later.');
    if (verdict.action === 'delay') await new Promise((r) => setTimeout(r, verdict.seconds * 1000));
    const t = twoFactor.ticketUser(req.body.ticket);
    if (!t) throw new HttpError(401, 'That took too long. Sign in again.');
    const user = q('SELECT id, username, disabled FROM users WHERE id = ?').get(t.userId);
    if (!user || user.disabled) { twoFactor.endTicket(req.body.ticket); throw new HttpError(401, 'Sign in again.'); }
    const how = twoFactor.verifySecondStep(user.id, req.body.code);
    if (!how) {
      // Wrong codes count like wrong passwords (blocking guessing), and a sign-in gets 5 tries.
      guard.recordFailure({ ip: req.ip, login: user.username, fp: guard.passwordFingerprint(`2fa:${req.body.code}`), service: 'web-2fa' });
      audit(req, 'sign-in.failed', { actor: null, org: q('SELECT org_id FROM users WHERE id = ?').get(user.id)?.org_id ?? null, target: user.username, details: { reason: 'code' } });
      if (++t.tries >= 5) { twoFactor.endTicket(req.body.ticket); throw new HttpError(401, 'Too many wrong codes. Sign in again.'); }
      throw new HttpError(401, 'That code is not right. Check the time on your phone, or use a recovery code.');
    }
    twoFactor.endTicket(req.body.ticket);
    const left = how === 'recovery' ? twoFactor.status(user.id).recoveryLeft : undefined;
    const u = startSession(req, res, user.id, `${t.via === 'sso' ? 'sso-' : ''}${how === 'recovery' ? 'recovery' : 'code'}`);
    audit(req, 'sign-in', { actor: u, target: u.username, details: { twoStep: how } });
    res.json({ user: u, ...(how === 'recovery' && { recoveryLeft: left }) });
  });

  r.post('/logout', (req, res) => {
    const t = tokenFromReq(req);
    const u = t && userFromToken(t);
    if (u) audit(req, 'sign-out', { actor: u, target: u.username });
    if (t) destroySession(t);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  r.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

  // Your recovery address (or null to remove it); your password is asked for, as it's a way into the account.
  r.put('/recovery-email', requireAuth, (req, res) => {
    const row = q('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!verifyPassword(String(req.body?.password || ''), row.password_hash)) throw bad('Your password is not right');
    const email = req.body?.email ? String(req.body.email).trim().toLowerCase() : null;
    if (email && (!EMAIL_RE.test(email) || email.length > 200)) throw bad('Enter an email address');
    if (email && email === req.user.username) throw bad('Use a personal address, not this account’s own: you couldn’t read it without signing in');
    const previous = q('SELECT recovery_email FROM users WHERE id = ?').get(req.user.id)?.recovery_email || null;
    q('UPDATE users SET recovery_email = ? WHERE id = ?').run(email, req.user.id);
    accountChanged(req.user.id, 'recovery', { previousRecovery: previous, newRecovery: email });
    audit(req, email ? 'recovery.set' : 'recovery.remove', { target: req.user.username });
    res.json({ recovery_email: email });
  });
  // Ask for a reset link. Always the same answer, whether or not anything is sent.
  r.post('/forgot', async (req, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const answer = { ok: true, message: 'If that account has a recovery address, a link to choose a new password is on its way to it.' };
    if (!username || tooMany(`ip:${req.ip}`, 10)) return res.json(answer);
    const user = q('SELECT id, username, name, org_id, recovery_email, disabled, is_super FROM users WHERE username = ?').get(username);
    if (!user || user.disabled || !user.recovery_email || tooMany(`user:${user.id}`, 3) || !networkAllowed(user, req.ip)) return res.json(answer);
    const token = crypto.randomBytes(32).toString('base64url');
    const t = Date.now();
    q('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(resetHash(token), user.id, t, t + RESET_MINUTES * 6e4);
    const base = process.env.PUBLIC_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
    try { await resetMailer(user, user.recovery_email, `${base}/reset/${token}`); } catch (e) { console.error('[auth] reset email:', e.message); }
    audit(req, 'password.reset_requested', { target: user.username, actor: user });
    res.json(answer);
  });
  // Is a reset link still good? (for the page, before typing a password)
  r.get('/reset/:token', (req, res) => {
    const row = q('SELECT r.*, u.username FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?').get(resetHash(req.params.token));
    if (!row || row.used_at || row.expires_at < Date.now()) throw new HttpError(410, 'This link has expired or been used. Ask for a new one from the sign-in page.');
    res.json({ username: row.username, ...(isWelcome(row.token_hash) && { welcome: true }) });
  });
  r.post('/reset/:token', async (req, res) => {
    const row = q('SELECT * FROM password_resets WHERE token_hash = ?').get(resetHash(req.params.token));
    if (!row || row.used_at || row.expires_at < Date.now()) throw new HttpError(410, 'This link has expired or been used. Ask for a new one from the sign-in page.');
    const user = q('SELECT id, username, name, org_id, disabled FROM users WHERE id = ?').get(row.user_id);
    if (!user || user.disabled) throw new HttpError(410, 'This account is turned off');
    const pw = String(req.body?.password || '');
    await validateNewPassword(pw, { orgId: user.org_id, email: user.username, name: user.name });
    tx(() => {
      q('UPDATE users SET password_hash = ?, must_change_password = 0, password_set_at = ?, pw_leaked = NULL WHERE id = ?').run(hashPassword(pw), Date.now(), user.id);
      q('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(Date.now(), user.id); // every other link stops working too
      q('DELETE FROM sessions WHERE user_id = ?').run(user.id); sweepSoon(); // signed out everywhere
    });
    setMailPassword(user.id, pw);
    q('UPDATE users SET mail_app_hash = NULL, mail_app_created = NULL WHERE id = ?').run(user.id); // as with an admin's reset
    audit(req, 'password.reset', { target: user.username, actor: user });
    res.json({ ok: true, username: user.username });
  });
  // The company's password rules, to show where a new password is chosen.
  r.get('/password-rules', requireAuth, (req, res) => { const rules = rulesOf(req.user.org_id); res.json({ ...rules, text: rulesText(rules) }); });

  r.patch('/me', requireAuth, async (req, res) => {
    const { name, currentPassword, newPassword } = req.body;
    if (name !== undefined) q('UPDATE users SET name = ? WHERE id = ?').run(str(name, { required: true, name: 'Name', max: 100 }), req.user.id);
    if (newPassword !== undefined) {
      const row = q('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
      if (!verifyPassword(String(currentPassword || ''), row.password_hash)) throw bad('Current password is wrong');
      await validateNewPassword(newPassword, { orgId: req.user.org_id, email: req.user.username, name: req.user.name });
      if (req.user.must_change_password && verifyPassword(newPassword, row.password_hash)) throw bad('Choose a new password, not the one you were given');
      q('UPDATE users SET password_hash = ?, must_change_password = 0, password_set_at = ?, pw_leaked = NULL WHERE id = ?').run(hashPassword(newPassword), Date.now(), req.user.id);
      setMailPassword(req.user.id, newPassword);
      // Sign out every other session for this user.
      q('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, tokenFromReq(req)); sweepSoon();
      audit(req, 'password.change', { target: req.user.username });
      accountChanged(req.user.id, 'password');
    }
    res.json({ user: userFromToken(tokenFromReq(req)) });
  });

  // ---- two-step verification settings (your own account) ----
  const needPassword = (req) => {
    const row = q('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!verifyPassword(String(req.body.password || ''), row.password_hash)) throw bad('Your password is not right');
  };
  r.get('/2fa', requireAuth, (req, res) => res.json(twoFactor.status(req.user.id)));
  r.post('/2fa/setup', requireAuth, (req, res) => {
    needPassword(req);
    const secret = twoFactor.startSetup(req.user.id);
    res.json({ secret, otpauth: otpauthUrl(secret, req.user.username, req.user.org_name || 'Workspace') });
  });
  r.post('/2fa/confirm', requireAuth, (req, res) => {
    const codes = twoFactor.confirmSetup(req.user.id, req.body.code);
    if (!codes) throw bad('That code is not right. Enter the 6-digit code your app shows now.');
    // Other devices signed in with just the password are signed out.
    q('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, tokenFromReq(req)); sweepSoon();
    audit(req, '2fa.on', { target: req.user.username });
    res.json({ recoveryCodes: codes, ...twoFactor.status(req.user.id) });
  });
  r.post('/2fa/recovery-codes', requireAuth, (req, res) => {
    needPassword(req);
    const codes = twoFactor.newCodes(req.user.id);
    if (!codes) throw bad('Two-step verification is off');
    res.json({ recoveryCodes: codes, ...twoFactor.status(req.user.id) });
  });
  r.post('/2fa/disable', requireAuth, (req, res) => {
    if (q('SELECT require_2fa FROM orgs WHERE id = ?').get(req.user.org_id)?.require_2fa && !passkeysOf(req.user.id).length) throw bad('Your company requires two-step verification, so it can\'t be turned off (add a passkey first, and it can)');
    needPassword(req);
    if (twoFactor.isEnabled(req.user.id) && !twoFactor.verifySecondStep(req.user.id, req.body.code)) {
      throw bad('Enter a current code from your app (or a recovery code) to turn it off');
    }
    twoFactor.disable(req.user.id);
    audit(req, '2fa.off', { target: req.user.username });
    accountChanged(req.user.id, '2fa-off');
    res.json(twoFactor.status(req.user.id));
  });

  // ---- passkeys: sign in with a fingerprint, face, PIN or security key instead of a password ----
  r.get('/passkeys', requireAuth, (req, res) => res.json(passkeysOf(req.user.id)));
  // Making one: your password first, then the browser makes the key and we keep its public half.
  r.post('/passkeys/options', requireAuth, (req, res) => {
    needPassword(req);
    if (passkeysOf(req.user.id).length >= MAX_PASSKEYS) throw bad(`At most ${MAX_PASSKEYS} passkeys`);
    const { rpId } = site(req);
    res.json({
      challenge: newChallenge(`reg:${req.user.id}`, req.user.id),
      rp: { name: req.user.org_name || 'Workspace', id: rpId },
      user: { id: b64url(Buffer.from(req.user.id)), name: req.user.username, displayName: req.user.name || req.user.username },
      pubKeyCredParams: ALLOWED_ALGS.map((alg) => ({ type: 'public-key', alg })),
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      excludeCredentials: passkeysOf(req.user.id).map((p) => ({ type: 'public-key', id: p.id })),
      attestation: 'none', timeout: 120000,
    });
  });
  r.post('/passkeys', requireAuth, (req, res) => {
    const w = takeChallenge(`reg:${req.user.id}`);
    if (!w) throw bad('That took too long. Try adding the passkey again.');
    let made;
    try { made = verifyRegistration(req.body?.credential?.response || {}, { challenge: w.challenge, ...site(req) }); } catch (e) { throw bad(e.message); }
    if (passkeyById(made.id)) throw bad('That passkey is already added');
    const name = str(req.body?.name || 'Passkey', { name: 'Name', max: 60 }) || 'Passkey';
    q('INSERT INTO passkeys (id, user_id, name, public_key, alg, sign_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(made.id, req.user.id, name, made.publicKey, made.alg, made.signCount, Date.now());
    audit(req, 'passkey.added', { target: req.user.username, details: { name } });
    passkeyChanged(req.user.id, { added: true, name, device: describeDevice(req.headers['user-agent'] || '') });
    res.status(201).json(passkeysOf(req.user.id));
  });
  r.patch('/passkeys/:id', requireAuth, (req, res) => {
    const p = passkeyById(req.params.id);
    if (!p || p.user_id !== req.user.id) throw new HttpError(404, 'Passkey not found');
    const name = str(req.body?.name, { required: true, name: 'Name', max: 60 });
    q('UPDATE passkeys SET name = ? WHERE id = ?').run(name, p.id);
    res.json(passkeysOf(req.user.id));
  });
  r.delete('/passkeys/:id', requireAuth, (req, res) => {
    const p = passkeyById(req.params.id);
    if (!p || p.user_id !== req.user.id) throw new HttpError(404, 'Passkey not found');
    q('DELETE FROM passkeys WHERE id = ?').run(p.id);
    audit(req, 'passkey.removed', { target: req.user.username, details: { name: p.name } });
    passkeyChanged(req.user.id, { added: false, name: p.name });
    res.json(passkeysOf(req.user.id));
  });
  // Signing in with one: the browser offers the passkeys it has for this site (no name typed first).
  r.post('/login/passkey/options', (req, res) => {
    const ticket = b64url(crypto.randomBytes(18));
    res.json({ ticket, options: { challenge: newChallenge(`login:${ticket}`), rpId: site(req).rpId, userVerification: 'required', timeout: 120000, allowCredentials: [] } });
  });
  r.post('/login/passkey', async (req, res) => {
    const verdict = guard.check(req.ip, '');
    if (verdict.action === 'reject') throw new HttpError(429, 'Too many failed sign-ins from your network. Try again later.');
    if (verdict.action === 'delay') await new Promise((r2) => setTimeout(r2, verdict.seconds * 1000));
    const w = takeChallenge(`login:${String(req.body?.ticket || '')}`);
    if (!w) throw new HttpError(401, 'That took too long. Try again.');
    const cred = req.body?.credential || {};
    const p = passkeyById(cred.id);
    const user = p && q('SELECT id, username, disabled, org_id, is_super FROM users WHERE id = ?').get(p.user_id);
    const fail = (why, msg) => {
      guard.recordFailure({ ip: req.ip, login: user?.username || '', fp: guard.passwordFingerprint(`passkey:${cred.id || ''}`), service: 'web-passkey' });
      if (user) audit(req, 'sign-in.failed', { actor: null, org: user.org_id ?? null, target: user.username, details: { reason: why } });
      throw new HttpError(401, msg);
    };
    if (!p || !user) fail('passkey', 'That passkey isn’t on any account here. Sign in with your password, then add it in Settings.');
    if (w.userId && w.userId !== user.id) fail('passkey', 'That passkey is for another account');
    if (user.disabled) fail('disabled', 'That account is suspended');
    let ok;
    try { ok = verifyAssertion(cred.response || {}, { publicKey: p.public_key, alg: p.alg, signCount: p.sign_count }, { challenge: w.challenge, ...site(req) }); } catch (e) { fail('passkey', e.message); }
    // The passkey belongs to this person (when the browser says whose it is, it must agree).
    if (cred.response?.userHandle && cred.response.userHandle !== b64url(Buffer.from(user.id))) fail('passkey', 'That passkey doesn’t match its account');
    if (!networkAllowed(user, req.ip)) throw new HttpError(403, NETWORK_REFUSED);
    { const label = ssoRequiredFor(user.id); if (label) throw new HttpError(403, ssoRequiredMessage(label)); }
    q('UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?').run(ok.signCount, Date.now(), p.id);
    // A passkey is two steps in one (the device, and your fingerprint, face or PIN): no code after it.
    const u = startSession(req, res, user.id, w.userId ? 'password-passkey' : 'passkey');
    audit(req, 'sign-in', { actor: u, target: u.username, details: { how: 'passkey' } });
    res.json({ user: u });
  });

  // ---- signed-in devices (web sessions) ----
  // Your own sign-ins, attempts and sign-in changes over the last 30 days (Settings).
  r.get('/security-activity', requireAuth, (req, res) => res.json(securityActivity(req.user, { limit: Math.min(200, Math.max(1, Number(req.query.limit) || 100)) })));
  r.get('/sessions', requireAuth, (req, res) => {
    const mine = tokenFromReq(req);
    const rows = q('SELECT token, created_at, last_seen, user_agent, ip, method FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC').all(req.user.id, Date.now());
    res.json(rows.map((s) => ({
      id: sessionId(s.token), current: s.token === mine, device: describeDevice(s.user_agent || ''),
      ip: s.ip || null, created_at: s.created_at, last_seen: s.last_seen, method: s.method || null,
    })));
  });
  // Sign out one device (your own sessions only), or every device except this one.
  r.delete('/sessions/:id', requireAuth, (req, res) => {
    const rows = q('SELECT token FROM sessions WHERE user_id = ?').all(req.user.id);
    const hit = rows.find((s) => sessionId(s.token) === req.params.id);
    if (!hit) throw new HttpError(404, 'That device is already signed out');
    destroySession(hit.token);
    audit(req, 'session.revoke', { target: req.user.username });
    if (hit.token === tokenFromReq(req)) clearSessionCookie(res);
    res.json({ ok: true });
  });
  r.post('/sessions/sign-out-others', requireAuth, (req, res) => {
    const n = q('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, tokenFromReq(req)).changes;
    sweepSoon();
    if (n) audit(req, 'session.revoke', { target: req.user.username, details: { devices: n } });
    res.json({ signedOut: n });
  });

  // ---- mail-app password (phones, Outlook): replaces the account password for IMAP/SMTP ----
  const mailApp = (userId) => {
    const row = q('SELECT mail_app_created FROM users WHERE id = ?').get(userId);
    return { enabled: mailEnabled(), hostname: MAIL_HOSTNAME, twoFactor: twoFactor.isEnabled(userId), appPassword: row?.mail_app_created ? { created: row.mail_app_created } : null };
  };
  r.get('/mail-app', requireAuth, (req, res) => res.json(mailApp(req.user.id)));
  // A mail-app password asks for the account password, or (for someone who signs in with the company's
  // identity provider and may not know it) a sign-in through it in the last 15 minutes.
  const SSO_FRESH_MS = 15 * 60e3;
  const needPasswordOrSso = (req) => {
    if (!req.body?.password) {
      const s2 = q('SELECT method, created_at FROM sessions WHERE token = ?').get(tokenFromReq(req));
      if (s2 && String(s2.method || '').startsWith('sso') && Date.now() - s2.created_at < SSO_FRESH_MS) return;
      const sso = ssoOf(req.user.org_id);
      if (sso) throw new HttpError(403, `Type your password, or confirm with ${sso.label} first`);
    }
    needPassword(req);
  };
  r.post('/mail-app', requireAuth, (req, res) => {
    // Also for calendar and contacts sync (CalDAV/CardDAV), so it works with email turned off too.
    needPasswordOrSso(req);
    // 16 letters in 4 groups: easy to type on a phone, ~75 bits of randomness.
    const letters = 'abcdefghijkmnopqrstuvwxyz';
    const pw = Array.from(crypto.randomBytes(16), (b) => letters[b % letters.length]).join('').match(/.{4}/g).join('-');
    setMailAppPassword(req.user.id, pw); // exactly as shown, dashes included
    audit(req, 'mail-app.create', { target: req.user.username });
    res.json({ password: pw, ...mailApp(req.user.id) });
  });
  r.delete('/mail-app', requireAuth, (req, res) => {
    needPasswordOrSso(req);
    setMailAppPassword(req.user.id, null);
    audit(req, 'mail-app.remove', { target: req.user.username });
    res.json(mailApp(req.user.id));
  });

  return r;
}
