import { signatureHtml } from '../mail/forwardhtml.js';
import { storageByType } from '../drivetypes.js';
import { TEMPLATES, sendPractice, practiceFor, setAutoPractice, autoPracticeOf } from '../phishpractice.js';
import { phishingFor, setHandled, blockValue, blockedFor, addBlock, removeBlock } from '../phishing.js';
import { migrationOf } from '../migrationstatus.js';
import { googleDomainOf, saveGoogleDomain, clearGoogleDomain, directoryPeople, directoryForMove, directoryPlan, bringEveryone, stillToLook, switchDayPlan, setSwitchDay, switchDayReminders, finishedNote, stopEveryone, checkGoogle, runReport, setNightly, switchChecklist, switchAnnouncement, stopCounting, verifyMove, lastVerified, lastChecked, rememberCheck } from '../migrate/googledomain.js';
import { cleanMsApp } from '../mail/msimport.js';
import { makeSignInLinks, remindToSignIn, markAsked } from '../migrate/signinlinks.js';
import { baseUrl } from './calendar.js';
import { cleanGoogleApp } from '../mail/googleimport.js';
import { sweepInboxes } from '../mail/sweep.js';
import { checkup, remind } from '../checkup.js';
import { SIGNATURE_MODES } from '../mail/companysig.js';
import { MAIL_EMPTY_CHOICES } from '../mail/config.js';
import { IDLE_CHOICES, MAX_HOURS_CHOICES } from '../auth.js';
import { rulesOf, EXPIRY_CHOICES } from '../passwordrules.js';
import { readNets, inNets } from '../netrules.js';
import { normalizeIp } from '../security/guard.js';
import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { FILES_DIR } from '../db.js';
import { uid } from '../util.js';
import { audit } from '../audit.js';
import { q, tx } from '../db.js';
import { str, int, bad, notFound, HttpError } from '../util.js';
import { requireAdmin, requireSuper } from '../auth.js';
import { createOrg, addDomain, orgStorageUsed, blobsOwnedBy, removeBlobs } from '../tenancy.js';
import { scheduleMailConfig, blockProgramsMap } from '../mail/config.js';
import { companyMail } from '../mail/storage.js';
import { collectHealth } from '../health.js';
import { roleFor, audienceFor, subtreeIds } from '../access.js';
import { notify as bell } from '../notifications.js';
import { backupDatabase, listBackups, backupPath } from '../backup.js';
import { requestRestore } from '../restore.js';
import { checkBlobs, removeUnused } from '../blobcheck.js';
import { DATA_DIR } from '../db.js';
import { readQueue, requestQueueAction, MAIL_STATUS_DIR } from '../mail/queue.js';
import { mailEnabled } from '../mail/config.js';
import '../mail/external.js'; // orgs.ask_outside
import { TOOLS, ADDITIVE, REACHES_OTHERS } from '../mcp.js';
import { cleanIssuer, ssoOf } from '../sso.js';
import { sheetFromRows } from '../office/tablesheet.js';
import { insertFile } from './files.js';
// orgs.assistant_off: the assistant tools (mcp.js) the company's admins turned off, as a JSON list of names.
if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === 'assistant_off')) q("ALTER TABLE orgs ADD COLUMN assistant_off TEXT NOT NULL DEFAULT '[]'").run();
export const assistantOff = (orgId) => { try { return new Set(JSON.parse(q('SELECT assistant_off FROM orgs WHERE id = ?').get(orgId)?.assistant_off || '[]')); } catch { return new Set(); } };

const domainsOf = (orgId) => q('SELECT name FROM domains WHERE org_id = ? ORDER BY created_at').all(orgId).map((d) => d.name);

function describe(full) {
  const { g_client_secret: _secret, sso_secret: _ssoSecret, g_sa_key: _saKey, g_sa_email: _saEmail, g_sa_client_id: _saId, g_sa_admin: _saAdmin, ...org } = full; // never sent back (googleimport.js, sso.js, googledomain.js)
  return {
    ...org,
    allow_external: !!org.allow_external,
    allow_links: !!org.allow_links,
    link_max_days: org.link_max_days || null,
    external_share_days: org.external_share_days || null,
    link_password: !!org.link_password,
    meet_guests: org.meet_guests === undefined ? true : !!org.meet_guests,
    allow_publish: org.allow_publish === undefined ? true : !!org.allow_publish,
    allow_api_tokens: !!org.allow_api_tokens,
    sso_issuer: org.sso_issuer || null, sso_client_id: org.sso_client_id || null, sso_label: org.sso_label || null, sso_has_secret: !!full.sso_secret, sso_required: !!org.sso_required, sso_create: !!org.sso_create, // single sign-on (sso.js)
    assistant_off: (() => { try { return JSON.parse(org.assistant_off || '[]'); } catch { return []; } })(), // assistant tools turned off
    ms_client_id: org.ms_client_id || null, ms_tenant: org.ms_tenant || null, // importing mail from Microsoft 365 (msimport.js)
    g_client_id: org.g_client_id || null, g_has_secret: !!full.g_client_secret, // importing mail from Google (googleimport.js); the secret itself is never sent
    require_2fa: !!org.require_2fa,
    password_rules: rulesOf(org.id),
    view_history: org.view_history === undefined ? true : !!org.view_history,
    push_private: !!org.push_private,
    allow_forwarding: org.allow_forwarding === undefined ? true : !!org.allow_forwarding,
    ask_outside: !!org.ask_outside,
    mark_external: !!org.mark_external,
    voice_typing: !org.voice_off,
    block_programs: !!org.block_programs,
    // People who still have to set up two-step verification (when it's required).
    without_2fa: q(`SELECT COUNT(*) AS n FROM users u WHERE u.org_id = ? AND u.disabled = 0
                    AND NOT EXISTS (SELECT 1 FROM two_factor t WHERE t.user_id = u.id AND t.enabled = 1)
                    AND NOT EXISTS (SELECT 1 FROM passkeys pk WHERE pk.user_id = u.id)`).get(org.id).n,
    domains: domainsOf(org.id),
    users: q('SELECT COUNT(*) AS n FROM users WHERE org_id = ?').get(org.id).n,
    storage_used: orgStorageUsed(org.id),
    logo: org.logo ? `/api/public/brand/logo/${org.id}?v=${org.logo.slice(0, 8)}` : null,
    logo_mime: undefined,
  };
}

function updateOrg(orgId, body, { asSuper, user }) {
  if (body.name !== undefined) q('UPDATE orgs SET name = ? WHERE id = ?').run(str(body.name, { required: true, name: 'Company name', max: 100 }), orgId);
  if (body.allow_external !== undefined) q('UPDATE orgs SET allow_external = ? WHERE id = ?').run(body.allow_external ? 1 : 0, orgId);
  if (body.allow_publish !== undefined) q('UPDATE orgs SET allow_publish = ? WHERE id = ?').run(body.allow_publish ? 1 : 0, orgId);
  if (body.meet_guests !== undefined) q('UPDATE orgs SET meet_guests = ? WHERE id = ?').run(body.meet_guests ? 1 : 0, orgId);
  if (body.allow_links !== undefined) q('UPDATE orgs SET allow_links = ? WHERE id = ?').run(body.allow_links ? 1 : 0, orgId);
  // Rules for new and changed links (existing ones are left as they are).
  if (body.link_max_days !== undefined) {
    const d = body.link_max_days === null ? null : Number(body.link_max_days);
    if (d !== null && (!Number.isInteger(d) || d < 1 || d > 365)) throw bad('Links can be limited to between 1 and 365 days');
    q('UPDATE orgs SET link_max_days = ? WHERE id = ?').run(d, orgId);
  }
  // Shares with people at other companies: made or changed from now on end within this many days.
  if (body.external_share_days !== undefined) {
    const d = body.external_share_days === null ? null : Number(body.external_share_days);
    if (d !== null && (!Number.isInteger(d) || d < 1 || d > 365)) throw bad('Shares with other companies can be limited to between 1 and 365 days');
    q('UPDATE orgs SET external_share_days = ? WHERE id = ?').run(d, orgId);
  }
  if (body.link_password !== undefined) q('UPDATE orgs SET link_password = ? WHERE id = ?').run(body.link_password ? 1 : 0, orgId);
  if (body.allow_api_tokens !== undefined) q('UPDATE orgs SET allow_api_tokens = ? WHERE id = ?').run(body.allow_api_tokens ? 1 : 0, orgId);
  // Single sign-on: the provider's address, the app's client ID and secret (kept, never shown), and its name on the sign-in page.
  if (body.sso_issuer !== undefined) q('UPDATE orgs SET sso_issuer = ? WHERE id = ?').run(cleanIssuer(body.sso_issuer), orgId);
  if (body.sso_client_id !== undefined) q('UPDATE orgs SET sso_client_id = ? WHERE id = ?').run(String(body.sso_client_id || '').trim().slice(0, 300) || null, orgId);
  if (body.sso_secret !== undefined) q('UPDATE orgs SET sso_secret = ? WHERE id = ?').run(String(body.sso_secret || '').trim().slice(0, 500) || null, orgId);
  if (body.sso_required !== undefined) {
    if (body.sso_required && !ssoOf(orgId)) throw bad('Set up single sign-on first: the issuer address, client ID and secret');
    q('UPDATE orgs SET sso_required = ? WHERE id = ?').run(body.sso_required ? 1 : 0, orgId);
    scheduleMailConfig(); // the mail server's passwords follow (mail apps: mail-app passwords only)
  }
  if (body.sso_issuer !== undefined || body.sso_client_id !== undefined || body.sso_secret !== undefined) scheduleMailConfig(); // whether single sign-on counts as set up
  if (body.sso_create !== undefined) q('UPDATE orgs SET sso_create = ? WHERE id = ?').run(body.sso_create ? 1 : 0, orgId); // accounts made on first sign-in
  if (body.sso_label !== undefined) q('UPDATE orgs SET sso_label = ? WHERE id = ?').run(String(body.sso_label || '').trim().slice(0, 40) || null, orgId);
  if (body.assistant_off !== undefined) {
    if (!Array.isArray(body.assistant_off)) throw bad('assistant_off is a list of tool names');
    const known = new Set(TOOLS.map((t) => t.name));
    const off = [...new Set(body.assistant_off.map(String))];
    const unknown = off.filter((n) => !known.has(n));
    if (unknown.length) throw bad(`No assistant tool called ${unknown.join(', ')}`);
    q('UPDATE orgs SET assistant_off = ? WHERE id = ?').run(JSON.stringify(off.sort()), orgId);
  }
  if (body.ms_client_id !== undefined || body.ms_tenant !== undefined) {
    const cur = q('SELECT ms_client_id, ms_tenant FROM orgs WHERE id = ?').get(orgId);
    const m = cleanMsApp({ client_id: body.ms_client_id !== undefined ? body.ms_client_id : cur.ms_client_id, tenant: body.ms_tenant !== undefined ? body.ms_tenant : cur.ms_tenant });
    q('UPDATE orgs SET ms_client_id = ?, ms_tenant = ? WHERE id = ?').run(m.clientId, m.tenant, orgId);
  }
  if (body.g_client_id !== undefined || body.g_client_secret !== undefined) {
    const g = cleanGoogleApp({ client_id: body.g_client_id !== undefined ? body.g_client_id : q('SELECT g_client_id FROM orgs WHERE id = ?').get(orgId).g_client_id, client_secret: body.g_client_secret });
    q('UPDATE orgs SET g_client_id = ? WHERE id = ?').run(g.clientId, orgId);
    if (g.secret !== undefined) q('UPDATE orgs SET g_client_secret = ? WHERE id = ?').run(g.secret || null, orgId); // left out: kept
    if (!g.clientId) q('UPDATE orgs SET g_client_secret = NULL WHERE id = ?').run(orgId);
  }
  if (body.allow_forwarding !== undefined) {
    q('UPDATE orgs SET allow_forwarding = ? WHERE id = ?').run(body.allow_forwarding ? 1 : 0, orgId);
    scheduleMailConfig(); // forwarding (and filters' copies) to outside addresses stops, or starts again
  }
  if (body.ask_outside !== undefined) q('UPDATE orgs SET ask_outside = ? WHERE id = ?').run(body.ask_outside ? 1 : 0, orgId);
  if (body.mark_external !== undefined) q('UPDATE orgs SET mark_external = ? WHERE id = ?').run(body.mark_external ? 1 : 0, orgId);
  if (body.block_programs !== undefined) {
    blockProgramsMap(); // makes the column, the first time
    q('UPDATE orgs SET block_programs = ? WHERE id = ?').run(body.block_programs ? 1 : 0, orgId);
    scheduleMailConfig(); // the mail server's list of companies refusing programs
  }
  if (body.voice_typing !== undefined) q('UPDATE orgs SET voice_off = ? WHERE id = ?').run(body.voice_typing ? 0 : 1, orgId);
  if (body.push_private !== undefined) q('UPDATE orgs SET push_private = ? WHERE id = ?').run(body.push_private ? 1 : 0, orgId);
  if (body.require_2fa !== undefined) {
    // Requiring it without having it yourself would lock you out of these settings at once.
    const own = q('SELECT 1 FROM two_factor WHERE user_id = ? AND enabled = 1').get(user.id) || q('SELECT 1 FROM passkeys WHERE user_id = ?').get(user.id);
    if (body.require_2fa && user.org_id === orgId && !own) throw bad('Turn on two-step verification for your own account first (or add a passkey, in Settings), then require it for everyone');
    q('UPDATE orgs SET require_2fa = ? WHERE id = ?').run(body.require_2fa ? 1 : 0, orgId);
  }
  if (body.trash_days !== undefined) {
    const d = Number(body.trash_days);
    if (!Number.isInteger(d) || d < 0 || d > 3650) throw bad('Days in the trash must be a whole number from 0 (never empty) to 3650');
    q('UPDATE orgs SET trash_days = ? WHERE id = ?').run(d, orgId);
  }
  if (body.allowed_nets !== undefined) {
    let nets;
    try { nets = readNets(body.allowed_nets); } catch (e) { throw bad(e.message); }
    // Don't let an admin shut themselves out: where they are now must be in the list.
    if (nets.length && !user.is_super && user.org_id === orgId && !inNets(user.ip, nets)) throw bad(`Your own address now (${user.ip}) isn't in the list: add it, or you'd be signed out at once`);
    q('UPDATE orgs SET allowed_nets = ? WHERE id = ?').run(nets.length ? nets.join('\n') : null, orgId);
  }
  // Password rules: { min, mix, symbol, common, max_days, breached }; they apply to passwords chosen from now on
  // (and an expiry, to everyone's current one).
  if (body.password_rules !== undefined) {
    const pr = body.password_rules || {};
    const min = Number(pr.min ?? 8), days = Number(pr.max_days ?? 0);
    if (!Number.isInteger(min) || min < 8 || min > 64) throw bad('The minimum length must be from 8 to 64 characters');
    if (!EXPIRY_CHOICES.includes(days)) throw bad(`Passwords can expire after ${EXPIRY_CHOICES.filter(Boolean).join(', ')} days, or never`);
    q('UPDATE orgs SET pw_min = ?, pw_mix = ?, pw_symbol = ?, pw_common = ?, pw_max_days = ?, pw_breached = ? WHERE id = ?').run(min, pr.mix ? 1 : 0, pr.symbol ? 1 : 0, pr.common ? 1 : 0, days, pr.breached ? 1 : 0, orgId);
  }
  for (const key of ['mail_trash_days', 'mail_junk_days']) {
    if (body[key] === undefined) continue;
    const d = Number(body[key]);
    if (!MAIL_EMPTY_CHOICES.includes(d)) throw bad('Choose after how many days, or never');
    q(`UPDATE orgs SET ${key} = ? WHERE id = ?`).run(d, orgId);
    scheduleMailConfig();
  }
  if (body.session_idle_min !== undefined) {
    const m = Number(body.session_idle_min);
    if (!IDLE_CHOICES.includes(m)) throw bad('Choose how long without activity before signing out');
    q('UPDATE orgs SET session_idle_min = ? WHERE id = ?').run(m, orgId);
  }
  if (body.session_max_hours !== undefined) {
    const h = Number(body.session_max_hours);
    if (!MAX_HOURS_CHOICES.includes(h)) throw bad('Choose the longest a sign-in lasts');
    q('UPDATE orgs SET session_max_hours = ? WHERE id = ?').run(h, orgId);
  }
  if (body.chat_days !== undefined) {
    const d = Number(body.chat_days);
    if (![0, 30, 90, 365, 1825].includes(d)) throw bad('Keep chat messages forever, or for 30 days, 90 days, a year or 5 years');
    q('UPDATE orgs SET chat_days = ? WHERE id = ?').run(d, orgId);
  }
  // The company signature: a template ({name}, {job_title}…) and whether it's a default or for everyone.
  if (body.signature_template !== undefined) {
    const t = String(body.signature_template ?? '');
    if (t.length > 20000) throw bad('The signature is too long');
    const clean = signatureHtml(t); // shown in everyone's Mail settings and in their mail: no scripts or event handlers
    q('UPDATE orgs SET signature_template = ? WHERE id = ?').run(clean.trim() ? clean : null, orgId);
  }
  if (body.signature_mode !== undefined) {
    if (!SIGNATURE_MODES.includes(body.signature_mode)) throw bad('signature_mode must be off, default or always');
    q('UPDATE orgs SET signature_mode = ? WHERE id = ?').run(body.signature_mode, orgId);
  }
  if (body.view_history !== undefined) q('UPDATE orgs SET view_history = ? WHERE id = ?').run(body.view_history ? 1 : 0, orgId); // "who has seen it" in Drive
  if (body.accent !== undefined) {
    if (body.accent !== null && !/^#[0-9a-f]{6}$/i.test(String(body.accent))) throw bad('Pick a colour like #1a73e8');
    q('UPDATE orgs SET accent = ? WHERE id = ?').run(body.accent ? String(body.accent).toLowerCase() : null, orgId);
  }
  if (body.quota_mb !== undefined) {
    if (!asSuper) throw bad('Only the platform owner can change storage quotas');
    const mb = int(body.quota_mb, 'quota_mb');
    if (mb < 0) throw bad('Quota cannot be negative');
    q('UPDATE orgs SET quota_mb = ? WHERE id = ?').run(mb, orgId);
  }
}

export default function orgRoutes() {
  const r = Router();

  // ---- company admins: their own company ----
  // The assistant tools (Claude, ChatGPT…), for choosing which ones the company allows.
  r.get('/current/assistant-tools', requireAdmin, (req, res) => {
    const off = assistantOff(req.user.org_id);
    res.json(TOOLS.map((t) => ({ name: t.name, title: t.title, read_only: t.readOnly, off: off.has(t.name), ...(!t.readOnly && { replaces: !ADDITIVE.has(t.name), reaches_others: REACHES_OTHERS.has(t.name) }) })));
  });

  r.get('/current', requireAdmin, (req, res) => {
    res.json({ ...describe(q('SELECT * FROM orgs WHERE id = ?').get(req.user.org_id)), your_ip: normalizeIp(req.ip) });
  });
  r.patch('/current', requireAdmin, (req, res) => {
    updateOrg(req.user.org_id, req.body, { asSuper: req.user.is_super, user: { ...req.user, ip: normalizeIp(req.ip) } });
    audit(req, 'company.update', { org: req.user.org_id, details: Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => !/password|secret/i.test(k))) }); // never a password or secret in the log
    res.json(describe(q('SELECT * FROM orgs WHERE id = ?').get(req.user.org_id)));
  });

  // Branding: the company's logo (a PNG, JPEG or WebP picture up to 1 MB; no SVG, which can carry scripts).
  r.put('/current/logo', requireAdmin, express.raw({ type: () => true, limit: '1mb' }), (req, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const mime = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png'
      : buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg'
      : buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null;
    if (!mime) throw bad('The logo must be a PNG, JPEG or WebP picture');
    const old = q('SELECT logo FROM orgs WHERE id = ?').get(req.user.org_id)?.logo;
    const name = `logo-${uid()}`;
    fs.writeFileSync(path.join(FILES_DIR, name), buf);
    q('UPDATE orgs SET logo = ?, logo_mime = ? WHERE id = ?').run(name, mime, req.user.org_id);
    if (old) fs.rm(path.join(FILES_DIR, old), { force: true }, () => {});
    audit(req, 'company.update', { org: req.user.org_id, details: { logo: 'changed' } });
    res.json(describe(q('SELECT * FROM orgs WHERE id = ?').get(req.user.org_id)));
  });
  r.delete('/current/logo', requireAdmin, (req, res) => {
    const old = q('SELECT logo FROM orgs WHERE id = ?').get(req.user.org_id)?.logo;
    q('UPDATE orgs SET logo = NULL, logo_mime = NULL WHERE id = ?').run(req.user.org_id);
    if (old) fs.rm(path.join(FILES_DIR, old), { force: true }, () => {});
    res.json(describe(q('SELECT * FROM orgs WHERE id = ?').get(req.user.org_id)));
  });

  // Mailboxes: how much each person's mail takes, against their mailbox size limit (from the mail server).
  r.get('/current/mail-storage', requireAdmin, async (req, res) => {
    const orgId = req.query.org_id && req.user.is_super ? String(req.query.org_id) : req.user.org_id;
    if (!q('SELECT 1 FROM orgs WHERE id = ?').get(orgId)) throw notFound('Company not found');
    if (!mailEnabled()) throw new HttpError(503, 'Email is not set up on this server');
    res.json(await companyMail(orgId, { fresh: req.query.fresh === '1' }));
  });

  // Storage: the company's total (and quota), how much each person uses (files, earlier versions,
  // the trash), and the largest files. The platform owner may ask about any company (?org_id=).
  // Security checkup (Admin → Security checkup): the company's open security points.
  // Remind the people a checkup item is about: recovery (no recovery email) or two-step (password only).
  r.post('/current/checkup/remind-:kind', requireAdmin, (req, res) => {
    let n;
    try { n = remind(req.user.org_id, req.params.kind); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    audit(req, 'checkup.remind', { target: `${n} people`, details: { what: req.params.kind } });
    res.json({ reminded: n });
  });
  r.get('/current/checkup', requireAdmin, async (req, res) => res.json({ items: await checkup(req.user.org_id) }));
  // Phishing reports from people in the company (Admin → Phishing).
  r.get('/current/phishing', requireAdmin, (req, res) => res.json(phishingFor(req.user.org_id)));
  // Practice phishing emails: the rounds so far with each person's result, and sending a new one.
  r.get('/current/phish-practice', requireAdmin, (req, res) => res.json({ templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, name: t.name, from: t.from, subject: t.subject })), rounds: practiceFor(req.user.org_id), auto: { ...autoPracticeOf(req.user.org_id), ready: !!process.env.PUBLIC_URL } }));
  r.put('/current/phish-practice/auto', requireAdmin, (req, res) => {
    const auto = setAutoPractice(req.user, req.body?.every);
    audit(req, 'phishing.practice_auto', { details: { every: auto.every } });
    res.json(auto);
  });
  r.post('/current/phish-practice', requireAdmin, async (req, res) => {
    const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const out = await sendPractice(req.user, { template: req.body?.template, userIds: req.body?.user_ids, base, custom: req.body?.custom });
    audit(req, 'phishing.practice', { target: TEMPLATES[req.body?.template]?.name || (req.body?.template === 'custom' ? `Custom: ${String(req.body?.custom?.subject || '').slice(0, 60)}` : null), details: { sent: out.sent, failed: out.failed } });
    res.status(201).json(out);
  });
  r.post('/current/phishing/handled', requireAdmin, (req, res) => {
    setHandled(req.user.org_id, req.body?.sender, req.user.id, req.body?.handled !== false);
    res.json(phishingFor(req.user.org_id));
  });
  // Senders blocked for everyone in the company: their mail goes to Junk (marked read) for all.
  r.get('/current/blocked', requireAdmin, (req, res) => res.json(blockedFor(req.user.org_id)));
  r.post('/current/blocked', requireAdmin, (req, res) => {
    const value = blockValue(req.body?.value, domainsOf(req.user.org_id));
    addBlock(req.user.org_id, value, req.user.id);
    scheduleMailConfig();
    audit(req, 'mail.blocked', { target: value });
    res.status(201).json({ blocked: blockedFor(req.user.org_id), reports: phishingFor(req.user.org_id) });
  });
  // Take mail from a sender (or domain) out of everyone's Inbox in the company, to Junk (marked read).
  r.post('/current/phishing/sweep', requireAdmin, async (req, res) => {
    if (!mailEnabled()) throw bad('Email is not set up on this server');
    const value = blockValue(req.body?.value, domainsOf(req.user.org_id));
    const people = q('SELECT id, username, org_id FROM users WHERE org_id = ? AND disabled = 0').all(req.user.org_id);
    const r = await sweepInboxes(people, value);
    audit(req, 'mail.swept', { target: value, details: { people: r.people, messages: r.messages, failed: r.failed.length } });
    res.json(r);
  });
  r.delete('/current/blocked/:value', requireAdmin, (req, res) => {
    removeBlock(req.user.org_id, req.params.value);
    scheduleMailConfig();
    audit(req, 'mail.unblocked', { target: String(req.params.value).toLowerCase() });
    res.json({ blocked: blockedFor(req.user.org_id) });
  });
  // Admin → Moving here: each person's latest mail import and export brought in (migrationstatus.js).
  r.get('/current/migration', requireAdmin, (req, res) => res.json(migrationOf(req.user.org_id)));
  // A reminder to those who haven't brought anything over yet (or the people picked): a notification with the steps.
  r.post('/current/migration/remind', requireAdmin, (req, res) => {
    const { people } = migrationOf(req.user.org_id);
    const picked = Array.isArray(req.body?.ids) ? new Set(req.body.ids.map(String)) : null;
    const to = people.filter((p) => (picked ? picked.has(p.id) : !p.mail && !p.data) && p.id !== req.user.id).map((p) => p.id);
    if (!to.length) throw bad('There’s nobody to remind');
    const note = String(req.body?.message || '').trim().slice(0, 300);
    bell(to, { kind: 'company', title: 'Bring your mail and files over to Workspace', body: note || 'Your email, files, calendar and contacts from the service you used before: the steps are in Settings → Move here from another service.', link: '/settings#move-here', actor: req.user.name });
    audit(req, 'migration.remind', { target: `${to.length} ${to.length === 1 ? 'person' : 'people'}` });
    res.json({ reminded: to.length });
  });
  // Moving the whole company from Google Workspace (migrate/googledomain.js): the company's Google service account,
  // saved once ({ key: the .json file's text, admin: a Google administrator's address }); the key is never sent back.
  r.get('/current/migration/google', requireAdmin, (req, res) => res.json(googleDomainOf(req.user.org_id)));
  r.put('/current/migration/google', requireAdmin, (req, res) => {
    if (req.body?.clear === true) {
      clearGoogleDomain(req.user.org_id);
      audit(req, 'migration.google_off', {});
      return res.json(googleDomainOf(req.user.org_id));
    }
    let saved;
    try { saved = saveGoogleDomain(req.user.org_id, { key: req.body?.key, admin: req.body?.admin }); } catch (e) { throw bad(e.message); }
    audit(req, 'migration.google', { target: saved.client_email, details: { admin: saved.admin } }); // (never the key)
    res.json(saved);
  });
  // Google's list of people set against who is here: { people: [{ name, email, admin, suspended, here… }], csv, counts }.
  // The csv (those not here yet, less the suspended) goes to POST /users/import, which makes the accounts.
  r.get('/current/migration/google/people', requireAdmin, async (req, res) => {
    let people;
    // (?move=1: part of one click of the move — the list the check just read is used, and kept for the run)
    try { people = req.query.move === '1' ? await directoryForMove(req.user.org_id) : await directoryPeople(req.user.org_id); } catch (e) { throw new HttpError(e.status === 502 ? 502 : 400, e.message); }
    res.json(directoryPlan(req.user.org_id, people));
  });
  // Everyone's calendars, contacts and Drive from Google, in the background ({ again: true } to include people already done).
  // GET …/migration/google carries the run: { status, people: [{ name, email, status, step, summary, error }] }.
  // A whole-company move (not { again: true }) looks first at what Google allows: when something needs setting it
  // answers 412 with { error, checks } and nothing is moved, unless { anyway: true }. A check that passed in the
  // last ten minutes (GET …/check) isn't made again.
  r.post('/current/migration/google/bring', requireAdmin, async (req, res) => {
    if (req.body?.again !== true && req.body?.anyway !== true && req.body?.retry !== true) {
      const orgId = req.user.org_id;
      const failing = (c) => c.checks.filter((x) => !x.ok && !x.skipped);
      let c = lastChecked(orgId); // (remembered in the database: a restart between checking and clicking doesn't ask again)
      if (!c || Date.now() - c.at > 10 * 60e3 || failing(c).length) {
        try { c = rememberCheck(orgId, await checkGoogle(orgId)); } catch (e) { throw new HttpError(e.status || 400, e.message); }
      }
      const k = failing(c).length;
      if (k) { res.status(412).json({ error: `Nothing was moved: ${k} ${k === 1 ? 'thing needs' : 'things need'} setting first (${failing(c).map((x) => x.label).slice(0, 4).join(', ')}${k > 4 ? '…' : ''}). Check what Google allows says how; Move anyway leaves ${k === 1 ? 'it' : 'them'} out`, checks: c.checks }); return; }
    }
    let run;
    // { retry: true }: only the people and shared drives the last verification found short.
    if (req.body?.retry === true) {
      const v = lastVerified(req.user.org_id);
      if (!v || (!v.short_emails?.length && !v.short_drives && !v.short_groups && !v.short_rooms && !v.short_chat)) throw new HttpError(400, 'Nothing was found short: Verify the move first');
      try { run = bringEveryone(req, { only: { emails: new Set(v.short_emails || []), drives: !!v.short_drives, groups: !!v.short_groups, rooms: !!v.short_rooms, chat: !!v.short_chat, mail: !!v.short_mail }, onDone: (done) => finishedNote(req.user.id, done) }); } catch (e) { throw new HttpError(e.status || 400, e.message); }
      audit(req, 'migration.google_bring', { target: `${run.people.filter((p) => p.status !== 'skipped').length} people`, details: { retry: true } });
      res.status(202).json(run);
      return;
    }
    try { run = bringEveryone(req, { again: req.body?.again === true, onDone: (done) => finishedNote(req.user.id, done) }); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    audit(req, 'migration.google_bring', { target: `${run.people.filter((p) => p.status !== 'skipped').length} people` });
    res.status(202).json(run);
  });
  // Look again for the Google Forms, Tasks and Keep notes of the people they were never looked for (GET …/google's
  // to_look): just those, for just those (once their scopes are delegated); what came before isn't brought again.
  r.post('/current/migration/google/look-again', requireAdmin, (req, res) => {
    const look = stillToLook(req.user.org_id);
    const emails = new Set(Object.values(look || {}).flatMap((x) => x.emails));
    if (!emails.size) throw new HttpError(400, 'Everyone’s Forms, Tasks and Keep notes have been looked for');
    let run;
    try { run = bringEveryone(req, { only: { emails, extras: true }, onDone: (done) => finishedNote(req.user.id, done) }); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    audit(req, 'migration.google_bring', { target: `${emails.size} ${emails.size === 1 ? 'person' : 'people'}`, details: { look_again: Object.keys(look) } });
    res.status(202).json(run);
  });
  // The switch-over day ({ day: 'YYYY-MM-DD' | null }): the admins are reminded the day before, on it and after.
  r.put('/current/migration/google/switch-day', requireAdmin, (req, res) => {
    let day;
    try { day = setSwitchDay(req.user.org_id, req.body?.day ?? null); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    audit(req, 'migration.google_switch_day', { target: day || 'none' });
    switchDayReminders({ orgId: req.user.org_id }); // (picked for tomorrow: the first reminder is now)
    // (the announcement waiting for the day's morning, moved with it: when it now goes up)
    const waiting = switchAnnouncement(req.user.org_id).posted;
    res.json({ switch_day: day, ...(waiting?.starts_at > Date.now() && { announcement_at: waiting.starts_at }) });
  });
  // Bring what is new from Google every night ({ on: true | false }), until it is turned off.
  r.put('/current/migration/google/nightly', requireAdmin, (req, res) => {
    let out;
    try { out = setNightly(req.user.org_id, req.body?.on === true, req.user.id); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    audit(req, 'migration.google_nightly', { details: { on: out.nightly } });
    res.json(out);
  });
  // Before a move: what Google allows of each kind of access the move uses (nothing is brought).
  r.get('/current/migration/google/check', requireAdmin, async (req, res) => {
    try { const checks = await checkGoogle(req.user.org_id); rememberCheck(req.user.org_id, checks); res.json({ checks }); } catch (e) { throw new HttpError(e.status || 400, e.message); }
  });
  // What is left before switching over from Google: { steps: [{ key, label, ok, skipped, detail, at }] }.
  r.get('/current/migration/google/switch', requireAdmin, async (req, res) => {
    try { res.json({ steps: await switchChecklist(req.user.org_id) }); } catch (e) { throw new HttpError(e.status || 400, e.message); }
  });
  // Proof that it arrived: each person's files and contacts at Google, counted against what was brought here.
  r.get('/current/migration/google/verify', requireAdmin, async (req, res) => {
    try { res.json(await verifyMove(req.user.org_id)); } catch (e) { throw new HttpError(e.status || 400, e.message); }
  });
  // Stop a count against Google that is going (it ends after the people it is on; nothing of it is kept).
  r.post('/current/migration/google/verify/stop', requireAdmin, (req, res) => {
    if (!stopCounting(req.user.org_id)) throw new HttpError(409, 'No count is going');
    res.json({ stopping: true });
  });
  // The announcement that tells everyone the company has moved, drafted from the latest run, to edit and post.
  r.get('/current/migration/google/announcement', requireAdmin, (req, res) => { res.json(switchAnnouncement(req.user.org_id)); });
  // Sign-in links for those whose accounts were made for them and who haven't chosen a password yet: a one-time link
  // each (7 days), to hand out, or ({ send: true }, when this server sends mail) emailed to their home address.
  // Making them again stops the earlier ones. The links are only in this answer; the activity log has the count.
  r.post('/current/migration/signin-links', requireAdmin, async (req, res) => {
    const company = q('SELECT name FROM orgs WHERE id = ?').get(req.user.org_id)?.name || null;
    const out = await makeSignInLinks(req.user.org_id, { base: baseUrl(req), exceptId: req.user.id, send: req.body?.send === true, company });
    audit(req, 'user.signin_links', { details: { people: out.people.length, emailed: out.people.filter((p) => p.sent).length } });
    res.json(out);
  });
  // On the switch-over day, those not signed in here since it began are reminded at their home address ({ ids }):
  // a fresh sign-in link for someone still to choose a password, where to sign in for anyone else. Only where this
  // server sends mail; the answer and the activity log have the counts, never a link.
  r.post('/current/migration/google/remind-signin', requireAdmin, async (req, res) => {
    if (!mailEnabled()) throw new HttpError(409, 'This server doesn’t send mail');
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 5000) throw new HttpError(400, 'Say who to remind');
    const company = q('SELECT name FROM orgs WHERE id = ?').get(req.user.org_id)?.name || null;
    const out = await remindToSignIn(req.user.org_id, ids, { base: baseUrl(req), exceptId: req.user.id, company });
    audit(req, 'migration.google_signin_reminder', { target: `${out.sent} people`, details: out });
    res.json(out);
  });
  // Those the admin has asked directly to sign in ({ ids }): Ready to switch? counts them as reminded for a day.
  r.post('/current/migration/google/asked', requireAdmin, (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 5000) throw new HttpError(400, 'Say who you asked');
    const asked = markAsked(req.user.org_id, ids, req.user.id);
    audit(req, 'migration.google_signin_asked', { target: `${asked} people` });
    res.json({ asked });
  });
  // The latest run as a CSV (a row a person, then groups, shared drives, Chat, and what couldn't be done).
  // The switch-over day as a checklist to print: { name, text } (from Ready to switch? and the real state).
  r.get('/current/migration/google/switch-plan', requireAdmin, async (req, res) => {
    let text;
    try { text = await switchDayPlan(req.user.org_id); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    res.json({ name: `switch-over-day-${new Date().toISOString().slice(0, 10)}.txt`, text });
  });
  r.get('/current/migration/google/report', requireAdmin, (req, res) => {
    const csv = runReport(req.user.org_id);
    if (!csv) throw new HttpError(404, 'Nothing has been brought over yet');
    res.json({ name: `move-from-google-${new Date().toISOString().slice(0, 10)}.csv`, csv });
  });
  // Stop it: the person (or shared drive, or conversation) it is on is finished, and it goes no further.
  r.post('/current/migration/google/stop', requireAdmin, (req, res) => {
    let run;
    try { run = stopEveryone(req.user.org_id); } catch (e) { throw new HttpError(e.status || 400, e.message); }
    audit(req, 'migration.google_stop');
    res.json(run);
  });
  // Each person's Drive storage (files, trash, old versions, how many files), biggest first.
  const storagePeople = (orgId) => q(`SELECT u.id, u.name, u.username,
        COALESCE((SELECT SUM(f.size) FROM files f WHERE f.owner_id = u.id AND f.trashed = 0), 0) AS files,
        COALESCE((SELECT SUM(f.size) FROM files f WHERE f.owner_id = u.id AND f.trashed = 1), 0) AS trash,
        COALESCE((SELECT SUM(v.size) FROM file_versions v JOIN files f ON f.id = v.file_id WHERE f.owner_id = u.id), 0) AS versions,
        (SELECT COUNT(*) FROM files f WHERE f.owner_id = u.id AND f.kind != 'folder') AS count
      FROM users u WHERE u.org_id = ? ORDER BY u.name COLLATE NOCASE`).all(orgId)
      .map((p) => ({ ...p, total: p.files + p.trash + p.versions })).sort((a, b) => b.total - a.total);
  const storageOrg = (req, orgId0) => {
    const orgId = orgId0 && req.user.is_super ? String(orgId0) : req.user.org_id;
    const org = q('SELECT * FROM orgs WHERE id = ?').get(orgId);
    if (!org) throw notFound('Company not found');
    return org;
  };
  r.get('/current/storage', requireAdmin, (req, res) => {
    const org = storageOrg(req, req.query.org_id), orgId = org.id;
    const people = storagePeople(orgId);
    const largest = q(`SELECT f.id, f.name, f.kind, f.mime, f.size, f.trashed, f.updated_at, u.name AS owner_name,
        COALESCE((SELECT SUM(v.size) FROM file_versions v WHERE v.file_id = f.id), 0) AS versions_size
      FROM files f JOIN users u ON u.id = f.owner_id WHERE u.org_id = ? AND f.kind != 'folder' ORDER BY f.size + versions_size DESC LIMIT 25`).all(orgId)
      .map((f) => ({ ...f, trashed: !!f.trashed }));
    const byType = storageByType(q("SELECT f.kind, f.mime, f.name, f.size FROM files f JOIN users u ON u.id = f.owner_id WHERE u.org_id = ? AND f.trashed = 0 AND f.kind != 'folder'").all(orgId)); // (everyone's files, trash and versions aside)
    res.json({ used: orgStorageUsed(orgId), quota_mb: org.quota_mb || null, people, largest, by_type: byType });
  });

  // The storage report in a new spreadsheet of the admin's: a row per person, sizes in MB as numbers (biggest first),
  // then the company's total and limit.
  r.post('/current/storage/sheet', requireAdmin, (req, res) => {
    const org = storageOrg(req, req.body?.org_id);
    const mb = (b) => String(Math.round((b / 1048576) * 100) / 100);
    const people = storagePeople(org.id);
    const rows = [['Name', 'Email', 'Total (MB)', 'Files (MB)', 'Trash (MB)', 'Old versions (MB)', 'Files'],
      ...people.map((p) => [p.name, p.username, mb(p.total), mb(p.files), mb(p.trash), mb(p.versions), String(p.count)]),
      ['Everyone', '', mb(people.reduce((n, p) => n + p.total, 0)), '', '', '', ''],
      ...(org.quota_mb ? [['Company limit', '', String(org.quota_mb), '', '', '', '']] : [])];
    const json = JSON.stringify(sheetFromRows(rows, { header: true, name: 'Storage' }));
    const id = insertFile({ owner: req.user.id, parentId: null, name: `Storage ${new Date().toISOString().slice(0, 10)}`, kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, people: people.length });
  });

  // Shared drives in the company (admins): who owns each, how many are in it, how big it is, and
  // the admin's own access. An admin can add themselves as an editor, to look after a drive whose
  // people have moved on; its owner is told.
  const companyOf = (req) => (req.query.org_id && req.user.is_super ? String(req.query.org_id) : req.user.org_id);
  r.get('/current/drives', requireAdmin, (req, res) => {
    const drives = q(`SELECT f.id, f.name, f.owner_id, f.created_at, u.name AS owner_name FROM files f JOIN users u ON u.id = f.owner_id
                      WHERE f.is_drive = 1 AND f.trashed = 0 AND u.org_id = ? ORDER BY f.name COLLATE NOCASE`).all(companyOf(req));
    res.json(drives.map((d) => {
      const ids = JSON.stringify(subtreeIds(d.id).filter((id) => id !== d.id));
      const c = q("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size FROM files WHERE trashed = 0 AND kind != 'folder' AND id IN (SELECT value FROM json_each(?))").get(ids);
      return { ...d, members: audienceFor(d.id).length, items: c.n, size: c.size, my_role: roleFor(d.id, req.user.id) };
    }));
  });
  r.post('/current/drives/:id/join', requireAdmin, (req, res) => {
    const d = q('SELECT f.id, f.name, f.owner_id, u.org_id FROM files f JOIN users u ON u.id = f.owner_id WHERE f.id = ? AND f.is_drive = 1').get(req.params.id);
    if (!d || (d.org_id !== req.user.org_id && !req.user.is_super)) throw notFound('Shared drive not found');
    if (d.owner_id === req.user.id) throw bad('You own this shared drive');
    q(`INSERT INTO shares (file_id, user_id, role, direct_role) VALUES (?, ?, 'editor', 'editor')
       ON CONFLICT(file_id, user_id) DO UPDATE SET role = 'editor', direct_role = 'editor', expires_at = NULL`).run(d.id, req.user.id);
    audit(req, 'drive.join', { org: d.org_id, target: d.name });
    bell([d.owner_id], { kind: 'share', title: `${req.user.name} (an admin) added themselves to the shared drive “${d.name}”`, body: 'They can edit it and manage its members', link: `/drive/folder/${d.id}`, actor: req.user.name });
    res.json({ ok: true, role: roleFor(d.id, req.user.id) });
  });

  // ---- platform owner: all companies ----
  r.use(requireSuper);
  // System health: disk, snapshots, mail server and certificate, sizes (health.js).
  r.get('/system/health', async (req, res) => res.json(await collectHealth({ connection: { secure: req.secure, ip: req.ip, proxied: !!req.get('x-forwarded-for') } })));
  // Database snapshots: the ones kept, one taken now (today's is replaced), and downloading one.
  // The outgoing mail queue: what's waiting, and asking the mail server to retry or delete it.
  r.get('/system/mail-queue', (req, res) => {
    const qd = mailEnabled() ? readQueue() : null;
    res.json(qd ? { available: true, ...qd } : { available: false, reason: !mailEnabled() ? 'no-mail' : !MAIL_STATUS_DIR ? 'not-set-up' : 'no-report' });
  });
  r.post('/system/mail-queue', (req, res) => {
    if (!mailEnabled() || !MAIL_STATUS_DIR) throw bad('The mail queue isn’t available on this server');
    const op = str(req.body?.op), id = req.body?.id ? str(req.body.id) : null;
    let seq;
    try { seq = requestQueueAction(op, id); } catch (e) { throw bad(e.message); }
    if (op === 'delete') audit(req, 'mail-queue.delete', { target: id });
    res.json({ seq });
  });
  r.get('/system/backups', (req, res) => res.json(listBackups()));
  r.post('/system/backups', (req, res) => {
    const name = path.basename(backupDatabase());
    audit(req, 'backup.create', { target: name });
    res.json(listBackups());
  });
  // Uploaded files against the database: unused ones (removable) and missing ones (blobcheck.js).
  r.get('/system/files-check', (req, res) => { const { unused: { names, ...unused }, ...rest } = checkBlobs(); res.json({ ...rest, unused }); });
  r.post('/system/files-check/clean', (req, res) => {
    const done = removeUnused();
    audit(req, 'files.clean', { details: done });
    res.json(done);
  });
  // Put a snapshot back: the app stops, Docker starts it again, and the snapshot is in place before
  // the database opens (restore.js). { confirm: <the snapshot's name> }, so it's never by accident.
  r.post('/system/backups/:name/restore', (req, res) => {
    const name = req.params.name;
    if (!backupPath(name)) throw notFound('No such snapshot');
    if (req.body?.confirm !== name) throw bad('Confirm with the snapshot’s name');
    requestRestore(DATA_DIR, name, { id: req.user.id, name: req.user.name });
    audit(req, 'backup.restore', { target: name }); // kept in the copy of the database as it was
    const restart = process.env.NW_RESTORE_EXIT !== '0';
    res.on('finish', () => { if (restart) setTimeout(() => process.kill(process.pid, 'SIGTERM'), 300); });
    res.json({ ok: true, restarting: restart });
  });
  r.get('/system/backups/:name', (req, res) => {
    const f = backupPath(req.params.name);
    if (!f) throw notFound('No such snapshot');
    audit(req, 'backup.download', { target: req.params.name });
    res.download(f, req.params.name);
  });

  r.get('/', (req, res) => {
    res.json(q('SELECT * FROM orgs ORDER BY name COLLATE NOCASE').all().map(describe));
  });

  r.post('/', (req, res) => {
    const b = req.body;
    const created = tx(() => createOrg({ name: b.name, domain: b.domain, adminName: b.admin_name, adminLocal: b.admin_local, adminPassword: b.admin_password }));
    res.status(201).json(created);
  });

  const loadOrg = (id) => { const o = q('SELECT * FROM orgs WHERE id = ?').get(id); if (!o) throw notFound('Company not found'); return o; };

  r.patch('/:id', (req, res) => {
    loadOrg(req.params.id);
    updateOrg(req.params.id, req.body, { asSuper: true, user: req.user });
    audit(req, 'company.update', { org: req.params.id, details: Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => !/password|secret/i.test(k))) }); // never a password or secret in the log
    res.json(describe(loadOrg(req.params.id)));
  });

  r.post('/:id/domains', (req, res) => {
    loadOrg(req.params.id);
    addDomain(req.params.id, req.body.name);
    scheduleMailConfig();
    res.status(201).json(describe(loadOrg(req.params.id)));
  });

  r.delete('/:id/domains/:name', (req, res) => {
    const org = loadOrg(req.params.id);
    const name = req.params.name.toLowerCase();
    if (!q('SELECT 1 FROM domains WHERE name = ? AND org_id = ?').get(name, org.id)) throw notFound('Domain not found');
    if (domainsOf(org.id).length === 1) throw bad('A company needs at least one domain');
    const inUse = q("SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND username LIKE '%@' || ?").get(org.id, name).n;
    if (inUse) throw bad(`${inUse} user(s) still have an address on ${name}`);
    if (q("SELECT COUNT(*) AS n FROM aliases WHERE org_id = ? AND address LIKE '%@' || ?").get(org.id, name).n) throw bad(`Aliases still use ${name}`);
    q('DELETE FROM domains WHERE name = ?').run(name);
    scheduleMailConfig();
    res.json(describe(org));
  });

  // Delete a company with all its users, files, calendars and chat.
  r.delete('/:id', (req, res) => {
    const org = loadOrg(req.params.id);
    if (org.id === req.user.org_id) throw bad('You cannot delete your own company');
    const blobs = tx(() => {
      const list = blobsOwnedBy('SELECT id FROM users WHERE org_id = ?', org.id);
      q('DELETE FROM orgs WHERE id = ?').run(org.id);
      return list;
    });
    removeBlobs(blobs);
    scheduleMailConfig();
    res.json({ ok: true });
  });

  return r;
}
