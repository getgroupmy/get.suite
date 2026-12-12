// Approvals: ask colleagues to approve a file, see what's waiting for you, and approve or reject.
// RequestApproval is the window from a file's menu; ApprovalsView is Drive → Approvals; ApprovalBanner
// sits at the top of a document, spreadsheet or presentation.
import PeopleTicks from '../../components/PeopleTicks.jsx';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { get, post, put, onLive, refreshOn, formatDate } from '../../api.js';
import Icon, { fileIcon } from '../../components/Icon.jsx';
import { Avatar, Empty, Modal, useToast } from '../../components/ui.jsx';
import { useAuth } from '../../App.jsx';
import { keptDay, awaySaying } from './againcore.js';
import { dueLabel, localToday } from '../tasks/taskmath.js';
import { outNote } from '../home/waitingon.js';

// Who is out today, asked for once and shared by every list of reviewers on the page (kept a minute).
let outCache = { at: 0, promise: null };
export function useOutToday() {
  const [out, setOut] = useState([]);
  useEffect(() => {
    if (!outCache.promise || Date.now() - outCache.at > 60000) outCache = { at: Date.now(), promise: get(`/time-off/out?date=${localToday()}`).then((r) => r.out || []).catch(() => []) };
    let on = true;
    outCache.promise.then((o) => { if (on) setOut(o); });
    return () => { on = false; };
  }, []);
  return out;
}

/** "needed by Tomorrow", or in red "overdue: was needed by Mon 7 Dec" while it is still waiting. */
export function NeededBy({ approval: a, short }) {
  if (!a.due) return null;
  const d = dueLabel(a.due);
  const day = /^(Today|Tomorrow|Yesterday)/.test(d.text) ? d.text.toLowerCase() : d.text;
  if (a.status === 'pending' && d.tone === 'late' && day !== 'today') return <> · <span className="approval-late">{short ? `overdue: ${day}` : `overdue: was needed by ${day}`}</span></>;
  return <> · {short ? 'by' : 'needed by'} {day}</>;
}

const OPEN = { doc: (f) => `/docs/${f.id}`, sheet: (f) => `/sheets/${f.id}`, slides: (f) => `/slides/${f.id}` };
export const STATUS_TEXT = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected' };

/** Ask colleagues (who can open the file) to approve it. */
export function RequestApproval({ file, files, onClose, onDone }) {
  const all = files?.length ? files : [file]; // one file from its menu, or several picked in Drive
  const one = all.length === 1 ? all[0] : null;
  const toast = useToast();
  const { user } = useAuth();
  const [people, setPeople] = useState([]);
  const [chosen, setChosen] = useState(new Set());
  const [message, setMessage] = useState('');
  const [due, setDue] = useState('');
  const [anyOne, setAnyOne] = useState(false); // asked of several: the first approval settles it
  useEffect(() => { get('/users/directory').then((l) => setPeople(l.filter((p) => p.id !== user.id))).catch(() => {}); }, [user.id]);
  // Who is out today (time off, or their vacation reply is on): said once one of them is ticked, before the request goes out.
  const [out, setOut] = useState([]);
  useEffect(() => { get(`/time-off/out?date=${localToday()}`).then((r) => setOut(r.out || [])).catch(() => {}); }, []);
  const away = awaySaying(out, chosen);
  const [blocked, setBlocked] = useState(null); // reviewers who can't open a file yet: { cant_open, can_share, files }
  const names = (l) => (l.length < 3 ? l.join(' and ') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
  const send = async (share) => {
    try {
      // Each file is checked first: nothing is sent while a reviewer can't open one of them.
      const checks = [];
      for (const f of all) checks.push({ f, ...(await post('/approvals/check', { file_id: f.id, reviewers: [...chosen] })) });
      const short = checks.filter((c) => c.cant_open.length);
      const cant = [...new Map(short.flatMap((c) => c.cant_open).map((u) => [u.id, u])).values()];
      const canShare = short.every((c) => c.can_share);
      if (short.length && !(share && canShare)) { setBlocked({ cant_open: cant, can_share: canShare, files: short.length }); return; }
      for (const c of short) {
        // Share it with them to view, keeping everyone it is already shared with.
        const current = await get(`/files/${c.f.id}/shares`);
        await put(`/files/${c.f.id}/shares`, { shares: [...current.map((s) => ({ user_id: s.user_id, role: s.role, ...(s.expires_at && { expires_at: s.expires_at }) })), ...c.cant_open.map((u) => ({ user_id: u.id, role: 'viewer' }))] });
      }
      for (const f of all) await post('/approvals', { file_id: f.id, reviewers: [...chosen], message, due: due || null, ...(anyOne && chosen.size > 1 && { any_one: true }) });
      toast(`Asked ${chosen.size === 1 ? '1 person' : `${chosen.size} people`} to approve ${one ? `“${one.name}”` : `${all.length} files`}${cant.length ? ` · shared with ${names(cant.map((u) => u.name))} to view` : ''}`); onDone?.(); onClose();
    } catch (e) { toast(e.message, 'error'); onDone?.(); }
  };
  return (
    <Modal title={one ? `Request approval: ${one.name}` : `Request approval: ${all.length} files`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!chosen.size} onClick={() => send(false)}>Send request</button></>}>
      <div className="stack">
        {!one && <p className="small approval-many" style={{ margin: 0 }}>{names(all.map((f) => f.name))}</p>}
        <p className="muted small" style={{ margin: 0 }}>Each reviewer approves or rejects {one ? 'it' : 'each file on its own'}. {anyOne && chosen.size > 1 ? 'It’s approved as soon as one of them approves' : 'It’s approved when everyone has approved'}, and rejected if anyone rejects it. They need to be able to open the file (share it with them first).</p>
        <fieldset className="stack-tight" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small"><strong>Reviewers</strong></legend>
          <PeopleTicks people={people} chosen={chosen} label="Reviewers" onToggle={(id, on) => { const n = new Set(chosen); on ? n.add(id) : n.delete(id); setChosen(n); setBlocked(null); }} />
        </fieldset>
        {chosen.size > 1 && <label className="check small"><input type="checkbox" checked={anyOne} onChange={(e) => setAnyOne(e.target.checked)} /> One approval is enough</label>}
        {away && <p className="small approval-away" role="status" style={{ margin: 0 }}>{away} You can still ask; it waits for them, unless they pass it on.</p>}
        <label className="field"><span>Message (optional)</span><textarea rows={2} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What should they look at?" /></label>
        {blocked && (
          <div className="banner approval-cant-open" role="alert">
            <span className="grow">{names(blocked.cant_open.map((u) => u.name))} can’t open {one ? 'this file' : blocked.files === all.length ? 'these files' : `${blocked.files} of these files`} yet.{!blocked.can_share && (one ? ' Ask its owner to share it with them first.' : ' Ask the owners to share them first.')}</span>
            {blocked.can_share && <button type="button" className="btn small" onClick={() => send(true)}>Share to view and send</button>}
          </div>
        )}
        <label className="field" style={{ maxWidth: 220 }}><span>Needed by (optional)</span><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
      </div>
    </Modal>
  );
}

/** Approve or reject, with an optional comment. */
function Decide({ approval, onDone }) {
  const toast = useToast();
  const [comment, setComment] = useState('');
  const [passing, setPassing] = useState(false);
  const decide = async (decision) => {
    try { await post(`/approvals/${approval.id}/decide`, { decision, comment }); toast(decision === 'approved' ? 'Approved' : 'Rejected'); onDone?.(); }
    catch (e) { toast(e.message, 'error'); }
  };
  return (
    <div className="row wrap approval-decide">
      <input className="grow" aria-label="Comment (optional)" placeholder="Comment (optional)" value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} />
      <button type="button" className="btn primary" onClick={() => decide('approved')}>✓ Approve</button>
      <button type="button" className="btn" onClick={() => decide('rejected')}>✕ Reject</button>
      <button type="button" className="link-btn small" title="Hand it to a colleague to decide instead of you" onClick={() => setPassing(true)}>Pass on…</button>
      {passing && <PassOn approval={approval} onClose={() => setPassing(false)} onDone={onDone} />}
    </div>
  );
}

/** A reviewer who can't decide hands it to a colleague who can open the file; whoever asked is told. */
function PassOn({ approval: a, onClose, onDone }) {
  const toast = useToast();
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [people, setPeople] = useState(null); // only colleagues who can already open the file
  const [cant, setCant] = useState(0); // how many were left out because it isn't shared with them
  const [error, setError] = useState('');
  // Colleagues who are out today are marked, and choosing one says when they are back: passing it to someone away helps nobody.
  const out = useOutToday();
  const isOut = (id) => (out.some((o) => o.user_id === id) ? ' (out today)' : '');
  const away = awaySaying(out, new Set(to ? [to] : []));
  useEffect(() => { get(`/approvals/${a.id}/pass-to`).then((r) => { setPeople(r.people); setCant(r.cant_open); }).catch((e) => { setPeople([]); setError(e.message); }); }, [a.id]);
  const pass = async () => {
    try { const r = await post(`/approvals/${a.id}/pass`, { to, note }); toast(`Passed to ${r.passed_to}`); onDone?.(); onClose(); }
    catch (e) { setError(e.message); }
  };
  return (
    <Modal title={`Pass on: ${a.file?.name || 'approval'}`} onClose={onClose} footer={<>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="button" className="btn primary" disabled={!to} onClick={pass}>Pass on</button></>}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>When you are away, or it isn’t yours to judge. They are asked in your place, and {a.requested_by?.name || 'whoever asked'} is told.</p>
        <label className="stack-tight">Pass to
          <select value={to} disabled={!people?.length} onChange={(e) => { setTo(e.target.value); setError(''); }}><option value="">{people && !people.length ? 'Nobody else can open this file' : 'Choose a colleague…'}</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}{isOut(p.id)}</option>)}</select>
        </label>
        {away && <p className="small approval-away" role="status" style={{ margin: 0 }}>{away} You can still pass it to them, or choose someone else.</p>}
        {people && cant > 0 && <p className="muted small approval-pass-hint" style={{ margin: 0 }}>Only colleagues who can open the file are listed. For anyone else, ask {a.requested_by?.name || 'whoever asked'} to share it with them first.</p>}
        <label className="stack-tight">Note (optional)
          <input value={note} maxLength={300} placeholder="Why, for both of them" onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && <p className="small" role="alert" style={{ margin: 0 }}>{error}</p>}
      </div>
    </Modal>
  );
}

function Reviewers({ approval }) {
  const { user } = useAuth();
  const toast = useToast();
  // Whoever asked can change how a waiting request with several reviewers is settled.
  const canSwitch = approval.status === 'pending' && approval.requested_by?.id === user.id && approval.reviewers.length > 1;
  const switchTo = async (on) => {
    try { const r = await post(`/approvals/${approval.id}/any-one`, { any_one: on }); toast(r.status === 'approved' ? 'One approval is enough: it’s approved' : on ? 'One approval is now enough' : 'Everyone must approve now'); }
    catch (e) { toast(e.message, 'error'); }
  };
  const out = useOutToday();
  // Someone still to decide who is out today: said beside their name, with the day they are back.
  const away = (r) => (approval.status === 'pending' && !r.decision && r.id !== user.id ? outNote([r.id], out, undefined, true) : '');
  return (
    <ul className="approval-reviewers">
      {approval.reviewers.map((r) => (
        <li key={r.id} className="row">
          <Avatar name={r.name} size={20} userId={r.id} />
          <span className="grow">{r.name}{r.passed_by && <span className="muted small approval-passed"> · passed on by {r.passed_by}</span>}{r.comment && <span className="muted small"> · “{r.comment}”</span>}{away(r) && <span className="muted small approval-out"> · {away(r)}</span>}{!r.decision && r.id !== user.id && r.reminded_at > Date.now() - 864e5 && <span className="muted small approval-reminded"> · reminded today</span>}</span>
          {/* Settled (or withdrawn) without them: nobody is waiting for them any more. */}
          <span className={`pill approval-${r.decision || (approval.status === 'pending' ? 'waiting' : 'notneeded')}`}>{r.decision === 'approved' ? 'Approved' : r.decision === 'rejected' ? 'Rejected' : approval.status === 'pending' ? 'Waiting' : 'Not needed'}</span>
        </li>
      ))}
      {approval.any_one && approval.reviewers.length > 1 && <li className="muted small approval-anyone">One approval is enough{canSwitch && <> · <button type="button" className="link-btn small" onClick={() => switchTo(false)}>Need everyone’s approval</button></>}</li>}
      {!approval.any_one && canSwitch && <li className="muted small approval-anyone">Everyone must approve · <button type="button" className="link-btn small" onClick={() => switchTo(true)}>Make one approval enough</button></li>}
    </ul>
  );
}

/** At the top of a file: what it's waiting for, or how it was decided. */
export function ApprovalBanner({ fileId }) {
  const { user } = useAuth();
  const toast = useToast();
  const [a, setA] = useState(null);
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const load = useCallback(() => get(`/approvals/file/${fileId}`).then((r) => setA(r.current)).catch(() => {}), [fileId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLive((m) => { if (m.type === 'live-connected' || (m.type === 'approvals-changed' && m.file_id === fileId)) load(); }), [fileId, load]);
  if (!a) return null;
  const me = a.reviewers.find((r) => r.id === user.id);
  const myTurn = a.status === 'pending' && me && !me.decision;
  return (
    <div className={`banner approval-banner approval-${a.status}`} role="region" aria-label="Approval">
      <div className="row wrap">
        <strong>{a.status === 'approved' ? '✓ Approved' : a.status === 'rejected' ? '✕ Rejected' : myTurn ? `${a.requested_by?.name} asked you to approve this` : 'Waiting for approval'}</strong>
        <span className="muted small grow">
          {/* Asked so that one approval settles it: a count of "0 of 3" would read as if all three were needed. */}
          {a.status !== 'pending' ? `${formatDate(a.decided_at)}`
            : a.any_one && a.reviewers.length > 1 ? <span className="approval-banner-anyone">{myTurn ? 'Your approval alone is enough' : `One approval is enough · asked ${a.reviewers.length} people`}</span>
            : `${a.reviewers.filter((r) => r.decision === 'approved').length} of ${a.reviewers.length} approved`}
          {a.status === 'pending' && <NeededBy approval={a} />}
          {a.changed_since && ' · changed since it was approved'}
        </span>
        <button type="button" className="link-btn small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>
        {a.status === 'pending' && a.requested_by?.id === user.id && <button type="button" className="link-btn small" onClick={async () => { await post(`/approvals/${a.id}/cancel`); load(); }}>Cancel request</button>}
        {/* Whoever asked chases it from the file itself too: a reminder (once a day each), or someone else to review it. */}
        {a.status === 'pending' && a.requested_by?.id === user.id && a.reviewers.some((r) => !r.decision && r.id !== user.id && !(r.reminded_at > Date.now() - 864e5)) && <button type="button" className="link-btn small" aria-label="Remind the reviewers" onClick={async () => {
          try { const r = await post(`/approvals/${a.id}/remind`); toast(r.reminded.length ? `Reminded ${r.reminded.join(', ')}` : 'Everyone still to decide was reminded today'); load(); }
          catch (e) { toast(e.message, 'error'); }
        }}>Remind</button>}
        {a.status === 'pending' && a.requested_by?.id === user.id && a.file && a.reviewers.some((r) => !r.decision) && <button type="button" className="link-btn small" onClick={() => setChanging(true)}>Change a reviewer…</button>}
        {/* Changed after it was approved (or rejected): whoever asked sends it round the same reviewers again. */}
        {(a.changed_since || a.status === 'rejected') && a.requested_by?.id === user.id && <button type="button" className="link-btn small" onClick={async () => {
          try { await post('/approvals', { file_id: fileId, reviewers: a.reviewers.map((r) => r.id), message: a.message || '', due: keptDay(a.due) || null, ...(a.any_one && { any_one: true }) }); toast(`Asked ${a.reviewers.map((r) => r.name).join(', ')} again`); load(); }
          catch (e) { toast(e.message, 'error'); }
        }}>Ask again</button>}
      </div>
      {a.message && (open || myTurn) && <p className="small" style={{ margin: '4px 0 0' }}>“{a.message}”</p>}
      {open && <Reviewers approval={a} />}
      {myTurn && <Decide approval={a} onDone={load} />}
      {changing && <ChangeReviewer approval={a} onClose={() => setChanging(false)} onDone={load} />}
    </div>
  );
}

/** In a file's Details: every approval request it has had, newest first, with who decided what. */
export function ApprovalHistory({ fileId }) {
  const { user } = useAuth();
  const toast = useToast();
  const [list, setList] = useState([]);
  const [all, setAll] = useState(false);
  const load = useCallback(() => get(`/approvals/file/${fileId}`).then((r) => setList(r.history || [])).catch(() => setList([])), [fileId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLive((m) => { if (m.type === 'approvals-changed' && m.file_id === fileId) load(); }), [fileId, load]);
  if (!list.length) return null;
  const said = { approved: 'approved it', rejected: 'rejected it' };
  return (
    <section className="stack-tight approval-history" aria-label="Approvals">
      <span className="muted small">Approvals</span>
      <ul className="approval-history-list">
        {(all ? list : list.slice(0, 3)).map((a) => (
          <li key={a.id}>
            <div className="row wrap"><span className={`pill approval-${a.status === 'cancelled' ? 'waiting' : a.status}`}>{a.status === 'cancelled' ? 'Withdrawn' : STATUS_TEXT[a.status]}</span>
              <span className="muted small grow">{a.requested_by?.name || 'Someone'} asked {formatDate(a.created_at)}{a.status === 'pending' && <NeededBy approval={a} />}{a.changed_since ? ' · changed since it was approved' : ''}</span></div>
            {a.message && <div className="small">“{a.message}”</div>}
            {a.reviewers.map((r) => <div key={r.id} className="small">{r.name} {said[r.decision] || (a.status === 'pending' ? 'hasn’t decided yet' : 'didn’t decide')}{r.comment && <span className="muted">: “{r.comment}”</span>}</div>)}
            {/* The latest one, withdrawn or rejected: whoever asked sends it round the same reviewers again, with the same note. */}
            {a === list[0] && ['cancelled', 'rejected'].includes(a.status) && a.requested_by?.id === user?.id && <div style={{ marginTop: 4 }}><button type="button" className="btn small" onClick={async () => {
              try { await post('/approvals', { file_id: fileId, reviewers: a.reviewers.map((r) => r.id), message: a.message || '', due: keptDay(a.due) || null, ...(a.any_one && { any_one: true }) }); toast(`Asked ${a.reviewers.map((r) => r.name).join(', ')} again`); load(); }
              catch (e) { toast(e.message, 'error'); }
            }}>Ask again</button></div>}
          </li>
        ))}
      </ul>
      {list.length > 3 && !all && <button type="button" className="link-btn small" onClick={() => setAll(true)}>Show all {list.length}</button>}
    </section>
  );
}

/** Drive → Approvals: waiting for you, and what you asked for. */
/** Whoever asked swaps a reviewer who hasn't decided for a colleague: who goes, and who reviews instead. */
const ADD = '+', REMOVE = '-';
function ChangeReviewer({ approval: a, onClose, onDone }) {
  const toast = useToast();
  const { user } = useAuth();
  const waiting = a.reviewers.filter((r) => !r.decision);
  const [from, setFrom] = useState(waiting[0]?.id || ADD);
  const adding = from === ADD; // nobody is swapped: the colleague is asked as well
  const [to, setTo] = useState('');
  const removing = !adding && to === REMOVE; // taken off, with nobody in their place (only while someone else is asked too)
  const [people, setPeople] = useState([]);
  useEffect(() => { get('/users/directory').then((l) => setPeople(l.filter((p) => p.id !== user.id && !a.reviewers.some((r) => r.id === p.id)))).catch(() => {}); }, [user.id, a.reviewers]);
  const [blocked, setBlocked] = useState(null); // the new reviewer can't open the file yet: { name, can_share }
  // Who is out today: marked in both lists, and said for the colleague chosen, so the request isn't moved to someone who is away too.
  const [out, setOut] = useState([]);
  useEffect(() => { get(`/time-off/out?date=${localToday()}`).then((r) => setOut(r.out || [])).catch(() => {}); }, []);
  const isOut = (id) => (out.some((o) => o.user_id === id) ? ' (out today)' : '');
  const away = awaySaying(out, new Set(to ? [to] : []));
  const change = async (share) => {
    const name = people.find((p) => p.id === to)?.name || 'They';
    try {
      if (removing) {
        await post(`/approvals/${a.id}/reviewer`, { from, remove: true });
        toast(`${waiting.find((r) => r.id === from)?.name || 'They'} is no longer asked`); onDone(); onClose();
        return;
      }
      // Checked first, as when asking: nothing changes while the new reviewer couldn't open the file.
      const c = await post('/approvals/check', { file_id: a.file.id, reviewers: [to] });
      if (c.cant_open.length && !(share && c.can_share)) { setBlocked({ name, can_share: c.can_share }); return; }
      if (c.cant_open.length) {
        const current = await get(`/files/${a.file.id}/shares`); // shared with them to view, keeping everyone it is already shared with
        await put(`/files/${a.file.id}/shares`, { shares: [...current.map((s) => ({ user_id: s.user_id, role: s.role, ...(s.expires_at && { expires_at: s.expires_at }) })), { user_id: to, role: 'viewer' }] });
      }
      await post(`/approvals/${a.id}/reviewer`, adding ? { to, add: true } : { from, to });
      toast(`${name} ${adding ? 'is asked as well' : 'reviews it instead'}${c.cant_open.length ? ' · shared with them to view' : ''}`); onDone(); onClose();
    } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={`Change a reviewer: ${a.file.name}`} onClose={onClose} footer={<>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      {blocked?.can_share
        ? <button type="button" className="btn primary" onClick={() => change(true)}>{adding ? 'Share to view and ask' : 'Share to view and change'}</button>
        : <button type="button" className="btn primary" disabled={!from || !to || !!blocked} onClick={() => change(false)}>{adding ? 'Ask as well' : removing ? 'Take off' : 'Change'}</button>}</>}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>{removing ? 'They are told it no longer needs them. The others still decide; if everyone left has approved already, it is approved.' : adding ? 'For a second opinion: they are asked as well, and it is approved once everyone asked has approved.' : 'For someone who is away, or when it went to the wrong person. Both are told; decisions already made stay.'}</p>
        <label className="stack-tight">Instead of
          <select value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value === ADD && to === REMOVE) setTo(''); }}>{waiting.map((r) => <option key={r.id} value={r.id}>{r.name}{isOut(r.id)}</option>)}<option value={ADD}>Nobody: add a reviewer</option></select>
        </label>
        <label className="stack-tight">Ask
          <select value={to} onChange={(e) => { setTo(e.target.value); setBlocked(null); }}><option value="">Choose a colleague…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}{isOut(p.id)}</option>)}{!adding && a.reviewers.length > 1 && <option value={REMOVE}>Nobody: take them off</option>}</select>
        </label>
        {away && <p className="small approval-away" role="status" style={{ margin: 0 }}>{away} You can still ask them, or choose someone else.</p>}
        {blocked && <p className="small" role="alert" style={{ margin: 0 }}>{blocked.name} can’t open this file yet. {blocked.can_share ? 'Share it with them to view, and ask them?' : 'Ask its owner to share it with them first, or choose someone else.'}</p>}
      </div>
    </Modal>
  );
}

export function ApprovalsView() {
  const navigate = useNavigate();
  const toast = useToast();
  const [changing, setChanging] = useState(null); // the id of a request whose reviewer is being changed
  const [data, setData] = useState(null);
  const [show, setShow] = useState(''); // which of what you asked for: '' (all), pending, approved or rejected
  const [all, setAll] = useState(false); // past the newest 50 of what you asked for
  const load = useCallback(() => get(`/approvals?limit=${all ? 500 : 50}${show ? `&status=${show}` : ''}${show === 'pending' ? '&order=pressing' : ''}`).then(setData).catch(() => setData({ waiting: [], requested: [] })), [show, all]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLive((m) => { if (refreshOn(m, 'approvals-changed') || m.type === 'files-changed') load(); }), [load]); // files too: one put in the Trash leaves the lists
  if (!data) return null;
  const counts = data.counts || { pending: 0, approved: 0, rejected: 0 };
  const asked = counts.pending + counts.approved + counts.rejected;
  // Everything still waiting, in one go (each reviewer at most once a day, as with Remind).
  const remindAll = async () => {
    try {
      const r = await post('/approvals/remind-all');
      toast(r.reminded.length ? `Reminded ${r.reminded.join(', ')} about ${r.requests} ${r.requests === 1 ? 'request' : 'requests'}` : 'Everyone still to decide was reminded today');
      load();
    } catch (e) { toast(e.message, 'error'); }
  };
  const row = (a, mine) => (
    <li key={a.id} className="card approval-row" aria-label={`Approval: ${a.file.name}`}>
      <div className="row">
        <Icon name={fileIcon(a.file)} />
        <button type="button" className="link-btn grow approval-file" onClick={() => navigate(OPEN[a.file.kind]?.(a.file) || `/drive?preview=${a.file.id}`)}>{a.file.name}</button>
        <span className={`pill approval-${a.status}`}>{STATUS_TEXT[a.status]}</span>
      </div>
      <p className="muted small" style={{ margin: 0 }}>{mine ? 'You asked' : `${a.requested_by?.name} asked`} {formatDate(a.created_at)}<NeededBy approval={a} />{a.message ? ` · “${a.message}”` : ''}{a.changed_since ? ' · changed since it was approved' : ''}</p>
      <Reviewers approval={a} />
      {!mine && <Decide approval={a} onDone={load} />}
      {/* Rejected, and not asked again since: the same reviewers and note go round once more (fix what they objected to first). */}
      {mine && a.status === 'rejected' && !a.asked_again && (
        <div className="row wrap approval-mine">
          <button type="button" className="btn small" aria-label={`Ask again for approval of ${a.file.name}`} onClick={async () => {
            try { await post('/approvals', { file_id: a.file.id, reviewers: a.reviewers.map((r) => r.id), message: a.message || '', due: keptDay(a.due) || null, ...(a.any_one && { any_one: true }) }); toast(`Asked ${a.reviewers.map((r) => r.name).join(', ')} again`); load(); }
            catch (e) { toast(e.message, 'error'); }
          }}>Ask again</button>
          {/* Taken off Home's "Came back to you" earlier: said here, with the way back. */}
          {a.let_go && <span className="muted small approval-letgo">left as it is · <button type="button" className="link-btn small" aria-label={`Put ${a.file.name} back on Home`} onClick={async () => {
            try { await post(`/approvals/${a.id}/let-go`, { undo: true }); toast('Back on Home, under “Came back to you”'); load(); } catch (e) { toast(e.message, 'error'); }
          }}>Put back on Home</button></span>}
          {/* Still on Home (rejected in the last 30 days): it can be taken off from here too. */}
          {!a.let_go && a.decided_at > Date.now() - 30 * 864e5 && <button type="button" className="link-btn small approval-letgo" aria-label={`Leave ${a.file.name} as it is`} onClick={async () => {
            try { await post(`/approvals/${a.id}/let-go`); toast(`“${a.file.name}” left as it is: off Home`); load(); } catch (e) { toast(e.message, 'error'); }
          }}>Leave as it is</button>}
        </div>
      )}
      {/* Whoever asked can remind those still to decide, once a day each. */}
      {mine && a.status === 'pending' && (
        <div className="row wrap approval-mine">
          {a.reviewers.some((r) => !r.decision && !(r.reminded_at > Date.now() - 864e5)) && (
            <button type="button" className="btn small" aria-label={`Remind the reviewers of ${a.file.name}`} onClick={async () => {
              try { const r = await post(`/approvals/${a.id}/remind`); toast(r.reminded.length ? `Reminded ${r.reminded.join(', ')}` : 'Everyone still to decide was reminded today'); load(); }
              catch (e) { toast(e.message, 'error'); }
            }}><Icon name="bell" size={16} /> Remind</button>
          )}
          <button type="button" className="btn small" aria-label={`Change a reviewer of ${a.file.name}`} onClick={() => setChanging(a.id)}>Change a reviewer…</button>
          {changing === a.id && <ChangeReviewer approval={a} onClose={() => setChanging(null)} onDone={load} />}
          {/* …and move the day it's needed by; those still to decide are told. */}
          <label className="row small muted approval-due">Needed by
            <input type="date" aria-label={`Needed by, for ${a.file.name}`} value={a.due || ''} onChange={async (e) => {
              try { const r = await post(`/approvals/${a.id}/due`, { due: e.target.value || null }); toast(`${r.due ? 'Needed-by day changed' : 'No needed-by day now'}${r.told.length ? ` · ${r.told.join(', ')} told` : ''}`); load(); }
              catch (err) { toast(err.message, 'error'); }
            }} />
          </label>
        </div>
      )}
    </li>
  );
  return (
    <div className="stack approvals-view">
      <h2 className="small muted">Waiting for you</h2>
      {data.waiting.length ? <ul className="approval-list">{data.waiting.map((a) => row(a, false))}</ul> : <p className="muted small">Nothing to approve.</p>}
      <h2 className="small muted">You asked</h2>
      {asked > 0 && (
        <div className="row wrap approval-tools">
        <div className="seg approval-show" role="group" aria-label="Show requests you asked for">
          {[['', 'All', asked], ['pending', 'Waiting', counts.pending], ['approved', 'Approved', counts.approved], ['rejected', 'Rejected', counts.rejected]].map(([k, label, n]) => (
            <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{label} <span className="muted">{n}</span></button>
          ))}
        </div>
        {counts.pending > 1 && <button type="button" className="btn small" onClick={remindAll}><Icon name="bell" size={16} /> Remind all waiting</button>}
        {show === 'pending' && counts.pending > 1 && <span className="muted small approval-order">most pressing first</span>}
        </div>
      )}
      {data.requested.length ? <><ul className="approval-list">{data.requested.map((a) => row(a, true))}</ul>
        {!all && data.requested.length < (show ? counts[show] : asked) && <button type="button" className="link-btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setAll(true)}>Show all {show ? counts[show] : asked}</button>}</>
        : show ? <p className="muted small">{{ pending: 'Nothing you asked for is waiting.', approved: 'Nothing you asked for has been approved yet.', rejected: 'Nothing you asked for was rejected.' }[show]}</p>
        : <Empty icon="check" title="No approval requests">Use “Request approval…” in a file's menu.</Empty>}
    </div>
  );
}
