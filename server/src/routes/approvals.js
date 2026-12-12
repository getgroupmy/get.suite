// Approvals: ask colleagues to approve a file (a contract, a press release, a budget). Each reviewer
// approves or rejects it, with a comment if they like. The file shows Pending, Approved (everyone
// approved) or Rejected (anyone rejected), and changes made after it was approved are flagged.
// Mounted at /api/approvals.
import { trashChecker } from '../trashcheck.js';
import { Router } from 'express';
import { q, tx } from '../db.js';
import { uid, now, str, bad, notFound, forbidden } from '../util.js';
import { roleFor, atLeast } from '../access.js';
import { canReach } from '../tenancy.js';
import { notify as bell } from '../notifications.js';
import { sendTo } from '../hub.js';
import { recordActivity } from '../fileactivity.js';

q(`CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  message TEXT NOT NULL DEFAULT '',
  due TEXT,                         -- YYYY-MM-DD, optional
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected | cancelled
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  version_at INTEGER                -- the file's updated_at when it was asked for
)`).run();
q(`CREATE TABLE IF NOT EXISTS approval_reviewers (
  approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  decision TEXT,                    -- null (waiting) | approved | rejected
  comment TEXT,
  decided_at INTEGER,
  PRIMARY KEY (approval_id, user_id)
)`).run();
q('CREATE INDEX IF NOT EXISTS approvals_file ON approvals(file_id, created_at)').run();
// reminded_at: when whoever asked last reminded this reviewer (at most once a day each).
if (!q('PRAGMA table_info(approval_reviewers)').all().some((c) => c.name === 'reminded_at')) q('ALTER TABLE approval_reviewers ADD COLUMN reminded_at INTEGER').run();
// passed_by: the reviewer who handed it to this one (Pass on…), so whoever asked can see why someone else is deciding.
if (!q('PRAGMA table_info(approval_reviewers)').all().some((c) => c.name === 'passed_by')) q('ALTER TABLE approval_reviewers ADD COLUMN passed_by TEXT').run();

const MAX_REVIEWERS = 20;
const LINK = { doc: (f) => `/docs/${f.id}`, sheet: (f) => `/sheets/${f.id}`, slides: (f) => `/slides/${f.id}` };
const linkOf = (f) => (LINK[f.kind] ? LINK[f.kind](f) : `/drive?preview=${f.id}`); // an uploaded file: Drive with its preview open, where the banner is

/** An approval with its reviewers, and whether the file has changed since it was decided. */
export function describe(a) {
  if (!a) return null;
  const f = q('SELECT id, name, kind, updated_at FROM files WHERE id = ?').get(a.file_id);
  const reviewers = q(`SELECT r.user_id AS id, u.name, u.username, r.decision, r.comment, r.decided_at, r.reminded_at, (SELECT name FROM users WHERE id = r.passed_by) AS passed_by FROM approval_reviewers r JOIN users u ON u.id = r.user_id
                       WHERE r.approval_id = ? ORDER BY u.name`).all(a.id).map(({ passed_by, ...r }) => ({ ...r, ...(passed_by && { passed_by }) })); // passed_by: who handed it to them, when someone did
  const by = q('SELECT id, name FROM users WHERE id = ?').get(a.requested_by);
  return { id: a.id, file: f, message: a.message, due: a.due, status: a.status, created_at: a.created_at, decided_at: a.decided_at,
    ...(a.any_one && { any_one: true }), // one approval is enough
    let_go: !!a.let_go, // rejected, and whoever asked left it at that (off Home)
    asked_again: !!q("SELECT 1 FROM approvals WHERE file_id = ? AND created_at > ? AND status != 'cancelled'").get(a.file_id, a.created_at), // a later request took its place
    requested_by: by, reviewers, changed_since: a.status === 'approved' && f && a.decided_at && f.updated_at > (a.baseline_at ?? a.decided_at) };
}
/** The latest approval of a file (any status but cancelled). */
export const latestFor = (fileId) => describe(q("SELECT * FROM approvals WHERE file_id = ? AND status != 'cancelled' ORDER BY created_at DESC LIMIT 1").get(fileId));
// any_one: asked of several, and the first approval settles it (a rejection still ends it).
if (!q('PRAGMA table_info(approvals)').all().some((c) => c.name === 'any_one')) q('ALTER TABLE approvals ADD COLUMN any_one INTEGER NOT NULL DEFAULT 0').run();
// let_go: rejected, and whoever asked has left it at that (off Home's "Came back to you").
if (!q('PRAGMA table_info(approvals)').all().some((c) => c.name === 'let_go')) q('ALTER TABLE approvals ADD COLUMN let_go INTEGER NOT NULL DEFAULT 0').run();
// due_nudged: the needed-by day the reviewers were told about by themselves when it came (a moved day tells again).
if (!q('PRAGMA table_info(approvals)').all().some((c) => c.name === 'due_nudged')) q('ALTER TABLE approvals ADD COLUMN due_nudged TEXT').run();

/** "Fri 12 Feb" (with the year when it isn't this one) for a YYYY-MM-DD day, as notifications say it. */
export function dayWords(day, at = Date.now()) {
  const d = new Date(`${day}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC', ...(d.getUTCFullYear() !== new Date(at).getUTCFullYear() && { year: 'numeric' }) }).replace(',', '');
}

/**
 * The day a waiting request is needed by has come: the reviewers still to decide are told once (unless whoever asked
 * reminded them in the last day), and so is whoever asked. Returns how many requests were told about.
 */
export function nudgeDueApprovals(at = Date.now()) {
  const today = new Date(at).toISOString().slice(0, 10);
  const rows = q(`SELECT a.*, f.name, f.kind, u.name AS asker FROM approvals a JOIN files f ON f.id = a.file_id LEFT JOIN users u ON u.id = a.requested_by
                  WHERE a.status = 'pending' AND a.due IS NOT NULL AND a.due <= ? AND (a.due_nudged IS NULL OR a.due_nudged != a.due) AND f.trashed = 0`).all(today);
  for (const a of rows) {
    q('UPDATE approvals SET due_nudged = due WHERE id = ?').run(a.id);
    const waiting = q(`SELECT r.user_id, r.reminded_at, u.name FROM approval_reviewers r JOIN users u ON u.id = r.user_id
                       WHERE r.approval_id = ? AND r.decision IS NULL AND u.disabled = 0 ORDER BY u.name`).all(a.id);
    const fresh = waiting.filter((w) => !w.reminded_at || w.reminded_at <= at - 864e5);
    const when = a.due === today ? 'today' : `by ${dayWords(a.due, at)}`;
    const file = { id: a.file_id, kind: a.kind };
    if (fresh.length) {
      q(`UPDATE approval_reviewers SET reminded_at = ? WHERE approval_id = ? AND user_id IN (${fresh.map(() => '?').join(', ')})`).run(at, a.id, ...fresh.map((w) => w.user_id));
      bell(fresh.map((w) => w.user_id), { kind: 'share', title: a.due === today ? `“${a.name}” needs your approval today` : `“${a.name}” needed your approval ${when}`,
        body: [a.asker && `${a.asker} asked`, a.message && `“${String(a.message).slice(0, 200)}”`].filter(Boolean).join(' · ') || null, link: linkOf(file), actor: a.asker || undefined });
    }
    if (a.requested_by && waiting.length) bell([a.requested_by], { kind: 'share', title: a.due === today ? `“${a.name}” is still waiting for approval, needed today` : `“${a.name}” is still waiting for approval, needed ${when}`,
      body: `Waiting for ${waiting.map((w) => w.name).join(', ')}. Move the day or cancel it in Drive → Approvals.`, link: '/drive/approvals' });
    sendTo(everyone(a), { type: 'approvals-changed', file_id: a.file_id });
  }
  return rows.length;
}
// baseline_at: see approvalkeep.js (a trip to the Trash and back is not a change).
if (!q('PRAGMA table_info(approvals)').all().some((c) => c.name === 'baseline_at')) q('ALTER TABLE approvals ADD COLUMN baseline_at INTEGER').run();
// changed_told: whoever asked and the reviewers were told the file changed after it was approved (once).
if (!q('PRAGMA table_info(approvals)').all().some((c) => c.name === 'changed_told')) q('ALTER TABLE approvals ADD COLUMN changed_told INTEGER').run();

/**
 * A file edited after it was approved: whoever asked and those who approved it are told once (not whoever made the
 * change), so an approval doesn't quietly cover words nobody saw. Returns how many approvals were told about.
 */
export function tellChangedAfterApproval() {
  const rows = q(`SELECT a.*, f.name, f.kind, f.updated_by, f.owner_id, (SELECT name FROM users WHERE id = COALESCE(f.updated_by, f.owner_id)) AS editor FROM approvals a JOIN files f ON f.id = a.file_id
                  WHERE a.status = 'approved' AND a.changed_told IS NULL AND a.decided_at IS NOT NULL AND f.updated_at > COALESCE(a.baseline_at, a.decided_at) AND f.trashed = 0
                    AND a.id = (SELECT a2.id FROM approvals a2 WHERE a2.file_id = a.file_id AND a2.status != 'cancelled' ORDER BY a2.created_at DESC LIMIT 1)`).all();
  for (const a of rows) {
    q('UPDATE approvals SET changed_told = 1 WHERE id = ?').run(a.id);
    const by = a.updated_by || a.owner_id;
    const to = everyone(a).filter((u) => u !== by && !q('SELECT disabled FROM users WHERE id = ?').get(u)?.disabled);
    if (to.length) bell(to, { kind: 'share', title: `“${a.name}” was changed after it was approved`, body: `${a.editor || 'Someone'} edited it. Whoever asked can ask for approval again.`, link: linkOf({ id: a.file_id, kind: a.kind }), actor: a.editor || undefined });
    sendTo(everyone(a), { type: 'approvals-changed', file_id: a.file_id });
  }
  return rows.length;
}
export function startApprovalNudges() {
  setInterval(() => { try { nudgeDueApprovals(); tellChangedAfterApproval(); } catch (e) { console.error('[approval nudges]', e.message); } }, 60e3).unref();
}

function loadFile(id, user) {
  const f = q('SELECT * FROM files WHERE id = ? AND trashed = 0').get(String(id));
  const role = f && roleFor(f.id, user.id);
  if (!role || f.kind === 'folder') throw notFound('File not found');
  return { f, role };
}
const everyone = (a) => [a.requested_by, ...q('SELECT user_id FROM approval_reviewers WHERE approval_id = ?').all(a.id).map((r) => r.user_id)].filter(Boolean);
const tell = (a) => sendTo(everyone(a), { type: 'approvals-changed', file_id: a.file_id });

/** Remind the reviewers of one waiting request who haven't decided and weren't reminded in the last day. */
function remindOne(user, a) {
  const f = q('SELECT * FROM files WHERE id = ?').get(a.file_id);
  const waiting = q(`SELECT r.user_id, r.reminded_at, u.name FROM approval_reviewers r JOIN users u ON u.id = r.user_id
                     WHERE r.approval_id = ? AND r.decision IS NULL AND u.disabled = 0 ORDER BY u.name`).all(a.id);
  const t = now();
  const due = waiting.filter((w) => !w.reminded_at || w.reminded_at <= t - 864e5);
  if (due.length) {
    q(`UPDATE approval_reviewers SET reminded_at = ? WHERE approval_id = ? AND user_id IN (${due.map(() => '?').join(', ')})`).run(t, a.id, ...due.map((w) => w.user_id));
    bell(due.map((w) => w.user_id), { kind: 'share', title: `${user.name} is waiting for your approval of “${f.name}”`,
      body: [a.due && `Needed by ${dayWords(a.due)}`, a.message && `“${String(a.message).slice(0, 200)}”`].filter(Boolean).join(' · ') || null, link: linkOf(f), actor: user.name });
    recordActivity(f.id, user.id, 'approval', { reminded: due.map((w) => w.name) });
    tell(a);
  }
  return { reminded: due.map((w) => w.name), already_today: waiting.length - due.length };
}

export default function approvalRoutes() {
  const r = Router();

  // The file's current approval and its history.
  r.get('/file/:fileId', (req, res) => {
    const { f } = loadFile(req.params.fileId, req.user);
    res.json({ current: latestFor(f.id), history: q('SELECT * FROM approvals WHERE file_id = ? ORDER BY created_at DESC LIMIT 20').all(f.id).map(describe) });
  });

  // Waiting for you, and what you asked for.
  r.get('/', (req, res) => {
    // A file in the Trash (itself, or with a folder it is in) can't be opened, so its requests are left out, and come back if it is restored.
    const inTrash = trashChecker();
    const forMe = q(`SELECT a.* FROM approvals a JOIN approval_reviewers r ON r.approval_id = a.id
                     WHERE r.user_id = ? AND a.status = 'pending' AND r.decision IS NULL ORDER BY a.due IS NULL, a.due, a.created_at`).all(req.user.id); // soonest-needed first, then the longest waiting
    // ?status=pending|approved|rejected narrows what you asked for, so an old request still waiting isn't lost behind 50 newer ones.
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : null;
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(req.query.limit)) || 50)); // the newest 50 unless more are asked for (Show all)
    // ?order=pressing: the earliest needed-by day first (so overdue ones lead), then those with no day, oldest first — Home's "Waiting on others".
    const pressing = req.query.order === 'pressing';
    const mine = q(`SELECT * FROM approvals WHERE requested_by = ? AND status ${status ? '= ?' : "!= 'cancelled'"} ORDER BY ${pressing ? 'due IS NULL, due, created_at' : 'created_at DESC'}`).all(...[req.user.id, status].filter(Boolean))
      .filter((a) => !inTrash(a.file_id)).slice(0, limit);
    const counts = { pending: 0, approved: 0, rejected: 0 };
    for (const c of q("SELECT status, file_id FROM approvals WHERE requested_by = ? AND status != 'cancelled'").all(req.user.id)) if (!inTrash(c.file_id)) counts[c.status]++;
    // came_back: rejected in the last 30 days and not asked again since: yours to fix and send round again (Home lists them).
    const cameBack = q("SELECT * FROM approvals WHERE requested_by = ? AND status = 'rejected' AND let_go = 0 AND decided_at > ? ORDER BY decided_at DESC").all(req.user.id, Date.now() - 30 * 864e5)
      .filter((a) => !inTrash(a.file_id)).map(describe).filter((a) => a.file && !a.asked_again).slice(0, 20);
    res.json({ waiting: forMe.filter((a) => !inTrash(a.file_id)).map(describe).filter((a) => a.file), requested: mine.map(describe).filter((a) => a.file), counts, came_back: cameBack });
  });

  // Before asking: which of these reviewers can't open the file yet, and whether whoever asks could share it with them.
  r.post('/check', (req, res) => {
    const { f, role } = loadFile(req.body?.file_id, req.user);
    if (!atLeast(role, 'editor')) throw forbidden('Only people who can edit the file can ask for approval');
    const ids = Array.isArray(req.body?.reviewers) ? [...new Set(req.body.reviewers.map(String))].filter((x) => x !== req.user.id).slice(0, MAX_REVIEWERS) : [];
    const cant = ids.filter((id) => canReach(req.user, id) && !roleFor(f.id, id)).map((id) => ({ id, name: q('SELECT name FROM users WHERE id = ?').get(id)?.name }));
    res.json({ cant_open: cant, can_share: f.owner_id === req.user.id });
  });

  // Ask for approval: { file_id, reviewers: [user ids], message, due }.
  r.post('/', (req, res) => {
    const { f, role } = loadFile(req.body?.file_id, req.user);
    if (!atLeast(role, 'editor')) throw forbidden('Only people who can edit the file can ask for approval');
    const ids = Array.isArray(req.body?.reviewers) ? [...new Set(req.body.reviewers.map(String))].filter((x) => x !== req.user.id) : [];
    if (!ids.length) throw bad('Choose at least one reviewer');
    if (ids.length > MAX_REVIEWERS) throw bad(`Up to ${MAX_REVIEWERS} reviewers`);
    for (const id of ids) {
      if (!canReach(req.user, id)) throw bad('You can only ask colleagues you can share with');
      if (!roleFor(f.id, id)) throw bad(`${q('SELECT name FROM users WHERE id = ?').get(id)?.name || 'A reviewer'} can't open this file yet. Share it with them first.`);
    }
    const due = req.body?.due ? String(req.body.due) : null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw bad('Bad due date');
    const id = uid(), t = now();
    tx(() => {
      // A new request replaces one still waiting.
      q("UPDATE approvals SET status = 'cancelled' WHERE file_id = ? AND status = 'pending'").run(f.id);
      // Asked for today (or a day already gone): they're being told now, so the day's own notice is skipped.
      q('INSERT INTO approvals (id, file_id, requested_by, message, due, status, created_at, version_at, due_nudged) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, f.id, req.user.id, str(req.body?.message ?? '', { max: 1000 }) || '', due, 'pending', t, f.updated_at, due && due <= new Date(t).toISOString().slice(0, 10) ? due : null);
      for (const u of ids) q('INSERT INTO approval_reviewers (approval_id, user_id) VALUES (?, ?)').run(id, u);
      if (req.body?.any_one === true && ids.length > 1) q('UPDATE approvals SET any_one = 1 WHERE id = ?').run(id); // one approval is enough: only means something with several asked
    });
    recordActivity(f.id, req.user.id, 'approval', { asked: ids.map((x) => q('SELECT name FROM users WHERE id = ?').get(x)?.name) });
    bell(ids, { kind: 'share', title: `${req.user.name} asked you to approve “${f.name}”`, body: req.body?.message ? String(req.body.message).slice(0, 200) : (due ? `By ${dayWords(due)}` : null), link: linkOf(f), actor: req.user.name });
    const a = q('SELECT * FROM approvals WHERE id = ?').get(id);
    tell(a);
    res.status(201).json(describe(a));
  });

  // A reviewer who hasn't decided can be swapped for a colleague (they're away, it went to the wrong person): { from, to }, both user ids.
  // With { to, add: true } nobody is swapped: the colleague is asked as well (a second opinion), and must approve too.
  // With { from, remove: true } the reviewer is taken off and nobody takes their place: only while someone else is still asked;
  // if everyone left has approved already, that settles it.
  r.post('/:id/reviewer', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    if (a.requested_by !== req.user.id) throw forbidden('Only the person who asked can change the reviewers');
    if (a.status !== 'pending') throw bad('This approval is already finished');
    const from = String(req.body?.from || ''), to = String(req.body?.to || '');
    const add = req.body?.add === true && !from;
    if (req.body?.remove === true && !to) {
      const gone = q('SELECT r.*, u.name FROM approval_reviewers r JOIN users u ON u.id = r.user_id WHERE r.approval_id = ? AND r.user_id = ?').get(a.id, from);
      if (!gone) throw bad('That person isn’t one of the reviewers');
      if (gone.decision) throw bad(`${gone.name} has already decided`);
      if (q('SELECT COUNT(*) AS n FROM approval_reviewers WHERE approval_id = ?').get(a.id).n < 2) throw bad('They are the only reviewer: change them for someone else, or withdraw the request');
      const file = q('SELECT * FROM files WHERE id = ?').get(a.file_id);
      const before = everyone(a);
      tx(() => {
        q('DELETE FROM approval_reviewers WHERE approval_id = ? AND user_id = ?').run(a.id, from);
        if (!q('SELECT COUNT(*) AS n FROM approval_reviewers WHERE approval_id = ? AND decision IS NULL').get(a.id).n) q("UPDATE approvals SET status = 'approved', decided_at = ? WHERE id = ?").run(now(), a.id);
      });
      const after = q('SELECT * FROM approvals WHERE id = ?').get(a.id);
      recordActivity(file.id, req.user.id, 'approval', { taken_off: gone.name });
      bell([from], { kind: 'share', title: `${req.user.name} no longer needs your approval of “${file.name}”`, body: null, link: '/drive/approvals', actor: req.user.name });
      if (after.status === 'approved') bell(everyone(after).filter((x) => x !== req.user.id), { kind: 'share', title: `“${file.name}” is approved`, body: null, link: linkOf(file), actor: req.user.name });
      sendTo(before, { type: 'approvals-changed', file_id: a.file_id });
      if (after.status !== 'pending') tell(after);
      return res.json(describe(after));
    }
    const old = add ? null : q('SELECT r.*, u.name FROM approval_reviewers r JOIN users u ON u.id = r.user_id WHERE r.approval_id = ? AND r.user_id = ?').get(a.id, from);
    if (!add && !old) throw bad('That person isn’t one of the reviewers');
    if (old?.decision) throw bad(`${old.name} has already decided`);
    if (add && q('SELECT COUNT(*) AS n FROM approval_reviewers WHERE approval_id = ?').get(a.id).n >= MAX_REVIEWERS) throw bad(`Up to ${MAX_REVIEWERS} reviewers`);
    const next = q('SELECT id, name FROM users WHERE id = ? AND disabled = 0').get(to);
    if (!next || to === req.user.id || !canReach(req.user, to)) throw bad('You can only ask colleagues you can share with');
    if (q('SELECT 1 FROM approval_reviewers WHERE approval_id = ? AND user_id = ?').get(a.id, to)) throw bad(`${next.name} is already one of the reviewers`);
    const f = q('SELECT * FROM files WHERE id = ?').get(a.file_id);
    if (!roleFor(f.id, to)) throw bad(`${next.name} can't open this file yet. Share it with them first.`);
    if (add) q('INSERT INTO approval_reviewers (approval_id, user_id) VALUES (?, ?)').run(a.id, to);
    else q('UPDATE approval_reviewers SET user_id = ?, reminded_at = NULL, passed_by = NULL WHERE approval_id = ? AND user_id = ?').run(to, a.id, from);
    recordActivity(f.id, req.user.id, 'approval', { asked: [next.name] });
    bell([to], { kind: 'share', title: `${req.user.name} asked you to approve “${f.name}”`, body: a.message ? a.message.slice(0, 200) : (a.due ? `By ${dayWords(a.due)}` : null), link: linkOf(f), actor: req.user.name });
    if (!add) bell([from], { kind: 'share', title: `${req.user.name} no longer needs your approval of “${f.name}”`, body: `${next.name} reviews it instead`, link: '/drive/approvals', actor: req.user.name });
    sendTo([...everyone(a), ...(add ? [] : [from])], { type: 'approvals-changed', file_id: a.file_id });
    res.json(describe(a));
  });

  // A reviewer who can't decide (away, or not theirs to judge) passes it to a colleague who can open the file: { to, note }.
  // The colleague takes their place and is asked; whoever asked is told. Decisions already made stay.
  // Who a reviewer could pass it to: colleagues who can already open the file, less whoever asked and the other reviewers.
  // → { people: [{ id, name }], cant_open: n } (cant_open: colleagues left out only because the file isn't shared with them).
  r.get('/:id/pass-to', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    const me = q('SELECT * FROM approval_reviewers WHERE approval_id = ? AND user_id = ?').get(a.id, req.user.id);
    if (!me) throw forbidden('You are not a reviewer of this');
    const taken = new Set([a.requested_by, ...q('SELECT user_id FROM approval_reviewers WHERE approval_id = ?').all(a.id).map((r) => r.user_id)]);
    const others = q('SELECT id, name FROM users WHERE org_id = ? AND disabled = 0 ORDER BY name').all(req.user.org_id).filter((u) => !taken.has(u.id) && canReach(req.user, u.id));
    const people = others.filter((u) => roleFor(a.file_id, u.id));
    res.json({ people, cant_open: others.length - people.length });
  });

  r.post('/:id/pass', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    const me = q('SELECT * FROM approval_reviewers WHERE approval_id = ? AND user_id = ?').get(a.id, req.user.id);
    if (!me) throw forbidden('You are not a reviewer of this');
    if (a.status !== 'pending') throw bad('This approval is already finished');
    if (me.decision) throw bad('You have already decided');
    if (trashChecker()(a.file_id)) throw bad('This file is in the Trash for now, so it can’t be passed on until it’s taken back out');
    const to = String(req.body?.to || '');
    const next = q('SELECT id, name FROM users WHERE id = ? AND disabled = 0').get(to);
    if (!next || to === req.user.id || !canReach(req.user, to)) throw bad('You can only pass it to a colleague you can share with');
    if (to === a.requested_by) throw bad(`${next.name} asked for it, so can’t be the one to approve it`);
    if (q('SELECT 1 FROM approval_reviewers WHERE approval_id = ? AND user_id = ?').get(a.id, to)) throw bad(`${next.name} is already one of the reviewers`);
    const f = q('SELECT * FROM files WHERE id = ?').get(a.file_id);
    const asker = q('SELECT id, name FROM users WHERE id = ?').get(a.requested_by);
    if (!roleFor(f.id, to)) throw bad(`${next.name} can’t open this file. Ask ${asker?.name || 'whoever asked'} to share it with them, or to change the reviewer.`);
    const note = str(req.body?.note ?? '', { max: 300 }) || null;
    q('UPDATE approval_reviewers SET user_id = ?, reminded_at = NULL, passed_by = ? WHERE approval_id = ? AND user_id = ?').run(to, req.user.id, a.id, req.user.id);
    recordActivity(f.id, req.user.id, 'approval', { passed: next.name });
    bell([to], { kind: 'share', title: `${req.user.name} passed you ${asker?.name ? `${asker.name}’s` : 'a'} request to approve “${f.name}”`, body: note || a.message?.slice(0, 200) || (a.due ? `By ${dayWords(a.due)}` : null), link: linkOf(f), actor: req.user.name });
    bell([a.requested_by], { kind: 'share', title: `${req.user.name} passed your approval of “${f.name}” to ${next.name}`, body: note, link: linkOf(f), actor: req.user.name });
    sendTo([...everyone(a), req.user.id], { type: 'approvals-changed', file_id: a.file_id });
    res.json({ ok: true, passed_to: next.name });
  });

  // Approve or reject: { decision: 'approved' | 'rejected', comment }.
  r.post('/:id/decide', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    const me = q('SELECT * FROM approval_reviewers WHERE approval_id = ? AND user_id = ?').get(a.id, req.user.id);
    if (!me) throw forbidden('You are not a reviewer of this');
    if (a.status !== 'pending') throw bad('This approval is already finished');
    // In the Trash (itself, or with its folder) the request is set aside: nothing to decide until it is taken back out.
    if (trashChecker()(a.file_id)) throw bad('This file is in the Trash for now, so it can’t be approved or rejected until it’s taken back out');
    const decision = ['approved', 'rejected'].includes(req.body?.decision) ? req.body.decision : null;
    if (!decision) throw bad('decision must be approved or rejected');
    const comment = str(req.body?.comment ?? '', { max: 1000 }) || null;
    const t = now();
    const f = q('SELECT * FROM files WHERE id = ?').get(a.file_id);
    tx(() => {
      q('UPDATE approval_reviewers SET decision = ?, comment = ?, decided_at = ? WHERE approval_id = ? AND user_id = ?').run(decision, comment, t, a.id, req.user.id);
      const left = q('SELECT COUNT(*) AS n FROM approval_reviewers WHERE approval_id = ? AND decision IS NULL').get(a.id).n;
      const status = decision === 'rejected' ? 'rejected' : left === 0 || a.any_one ? 'approved' : 'pending'; // one approval is enough, when it was asked that way
      if (status !== 'pending') q('UPDATE approvals SET status = ?, decided_at = ? WHERE id = ?').run(status, t, a.id);
    });
    const after = q('SELECT * FROM approvals WHERE id = ?').get(a.id);
    recordActivity(a.file_id, req.user.id, 'approval', { decision, ...(comment && { comment }) });
    const word = decision === 'approved' ? 'approved' : 'rejected';
    const others = everyone(a).filter((x) => x !== req.user.id);
    bell(others, { kind: 'share', title: after.status === 'approved' ? `“${f.name}” is approved` : `${req.user.name} ${word} “${f.name}”`, body: comment, link: linkOf(f), actor: req.user.name });
    tell(after);
    res.json(describe(after));
  });

  // Whoever asked changes how a waiting request is settled: { any_one: true } (one approval is enough) or { any_one: false }
  // (everyone must approve). Turned on when someone has approved already, that approval settles it there and then.
  r.post('/:id/any-one', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    if (a.requested_by !== req.user.id) throw forbidden('Only the person who asked can change this');
    if (a.status !== 'pending') throw bad('This approval is already finished');
    if (typeof req.body?.any_one !== 'boolean') throw bad('Say any_one: true or false');
    const on = req.body.any_one;
    const rs = q('SELECT user_id, decision FROM approval_reviewers WHERE approval_id = ?').all(a.id);
    if (on && rs.length < 2) throw bad('With one reviewer, their approval already settles it');
    if (!!a.any_one === on) return res.json(describe(a));
    const f = q('SELECT * FROM files WHERE id = ?').get(a.file_id);
    const settled = on && rs.some((x) => x.decision === 'approved');
    if (settled) q("UPDATE approvals SET any_one = 1, status = 'approved', decided_at = ? WHERE id = ?").run(now(), a.id);
    else q('UPDATE approvals SET any_one = ? WHERE id = ?').run(on ? 1 : 0, a.id);
    const after = q('SELECT * FROM approvals WHERE id = ?').get(a.id);
    recordActivity(f.id, req.user.id, 'approval', { any_one: on });
    if (settled) bell(everyone(after).filter((x) => x !== req.user.id), { kind: 'share', title: `“${f.name}” is approved`, body: null, link: linkOf(f), actor: req.user.name });
    else bell(rs.filter((x) => !x.decision && x.user_id !== req.user.id).map((x) => x.user_id), { kind: 'share', title: on ? `${req.user.name} now needs only one approval of “${f.name}”` : `${req.user.name} now needs everyone to approve “${f.name}”`, body: null, link: linkOf(f), actor: req.user.name });
    tell(after);
    res.json(describe(after));
  });

  // The person who asked can cancel it while it's waiting.
  // Remind the reviewers who haven't decided yet: only whoever asked, and each reviewer at most once a day.
  // → { reminded: [names], already_today: n }
  r.post('/:id/remind', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    if (a.requested_by !== req.user.id) throw forbidden('Only the person who asked can remind the reviewers');
    if (a.status !== 'pending') throw bad('This approval is already finished');
    if (trashChecker()(a.file_id)) throw bad('It’s in the Trash, where it can’t be approved: take it back out first');
    res.json(remindOne(req.user, a));
  });

  // Everything you asked for that is still waiting, in one go: each reviewer still to decide is reminded (once a day each, as above).
  r.post('/remind-all', (req, res) => {
    const inTrash = trashChecker();
    const names = new Set();
    let requests = 0, already = 0;
    for (const a of q("SELECT * FROM approvals WHERE requested_by = ? AND status = 'pending' ORDER BY created_at").all(req.user.id)) {
      if (inTrash(a.file_id)) continue;
      const r1 = remindOne(req.user, a);
      if (r1.reminded.length) requests++;
      r1.reminded.forEach((n) => names.add(n));
      already += r1.already_today;
    }
    res.json({ requests, reminded: [...names].sort(), already_today: already });
  });

  // Whoever asked moves (or drops) the day it's needed by while it waits; those still to decide are told.
  r.post('/:id/due', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    if (a.requested_by !== req.user.id) throw forbidden('Only the person who asked can change when it is needed');
    if (a.status !== 'pending') throw bad('This approval is already finished');
    const due = req.body?.due ? String(req.body.due) : null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw bad('Bad due date');
    let told = [];
    if (due !== (a.due || null)) {
      q('UPDATE approvals SET due = ?, due_nudged = ? WHERE id = ?').run(due, due && due <= new Date().toISOString().slice(0, 10) ? due : null, a.id); // moved to today: this tells them
      const f = q('SELECT * FROM files WHERE id = ?').get(a.file_id);
      const waiting = q(`SELECT r.user_id, u.name FROM approval_reviewers r JOIN users u ON u.id = r.user_id
                         WHERE r.approval_id = ? AND r.decision IS NULL AND u.disabled = 0 ORDER BY u.name`).all(a.id);
      told = waiting.map((w) => w.name);
      if (waiting.length) bell(waiting.map((w) => w.user_id), { kind: 'share', title: due ? `${req.user.name} now needs your approval of “${f.name}” by ${dayWords(due)}` : `${req.user.name} no longer needs your approval of “${f.name}” by a set day`,
        body: a.due ? `It was ${dayWords(a.due)}` : null, link: linkOf(f), actor: req.user.name });
      recordActivity(f.id, req.user.id, 'approval', { due, was: a.due || null });
      tell(a);
    }
    res.json({ due, told });
  });

  // Rejected, and whoever asked leaves it at that: it comes off Home's "Came back to you" ({ undo: true } puts it back).
  r.post('/:id/let-go', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    if (a.requested_by !== req.user.id) throw forbidden('Only the person who asked can do that');
    if (a.status !== 'rejected') throw bad('Only a rejected request can be left as it is');
    q('UPDATE approvals SET let_go = ? WHERE id = ?').run(req.body?.undo ? 0 : 1, a.id);
    sendTo(new Set([req.user.id]), { type: 'approvals-changed', file_id: a.file_id });
    res.json({ ok: true, let_go: !req.body?.undo });
  });

  r.post('/:id/cancel', (req, res) => {
    const a = q('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!a) throw notFound('Approval not found');
    if (a.requested_by !== req.user.id) throw forbidden('Only the person who asked can cancel it');
    if (a.status !== 'pending') throw bad('This approval is already finished');
    q("UPDATE approvals SET status = 'cancelled', decided_at = ? WHERE id = ?").run(now(), a.id);
    tell(a);
    res.json({ ok: true });
  });

  return r;
}
