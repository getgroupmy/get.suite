// Signatures: sending a document out for signing, the banner on it while it's out (and once it's
// signed), and the signing page each signer opens from their private link (no account needed).
import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { get, post, onLive } from '../../api.js';
import { Modal, useToast } from '../../components/ui.jsx';
import AddressInput from '../../components/AddressInput.jsx';
import { DocPreview } from './DocEditor.jsx';
import { SignaturePad } from '../../components/SignaturePad.jsx';
import { NeededBy, useOutToday } from '../drive/Approvals.jsx';
import { dueLabel, localToday } from '../tasks/taskmath.js';
import { useAuth } from '../../App.jsx';
import { keptDay, whoSaying, awaySaying } from '../drive/againcore.js';
import { waitedSaying, outNote } from '../home/waitingon.js';

export { SignaturePad };

const PdfPages = lazy(() => import('../drive/PdfPages.jsx')); // pdf.js only for PDFs
const PdfBoxesDialog = lazy(() => import('../drive/PdfBoxes.jsx'));

/** Reminded within the hour: no second reminder yet, so the time is said where the button would be. */
const remindedJust = (s) => s.reminded_at > Date.now() - 3600e3;
const clock = (t) => new Date(t).toLocaleTimeString([], { timeStyle: 'short' });
const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const api = async (method, url, body) => {
  const r = await fetch(`/api${url}`, { method, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
};

/** Send the document for signature: who signs, and a message. */
/** `again`: an earlier request for it (declined or withdrawn) to start from: the same signers, message and order, to change before sending. */
export function SendForSignature({ file, onClose, again = null }) {
  const toast = useToast();
  const [to, setTo] = useState(() => (again ? again.signers.map((x) => x.email).join(', ') : ''));
  const [message, setMessage] = useState(again?.message || '');
  const [due, setDue] = useState(() => keptDay(again?.due)); // the day it was needed by before, unless that has passed
  const [inOrder, setInOrder] = useState(!!again?.in_order);
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState([]); // a PDF's boxes: where each signer signs
  const [placing, setPlacing] = useState(false);
  const isPdf = file.kind === 'file' && /\.pdf$/i.test(file.name || '');
  const emails = to.split(/[,;\s]+/).map((x) => x.replace(/^.*<|>$/g, '').trim().toLowerCase()).filter((x) => x.includes('@'));
  const usable = fields.filter((f) => emails.includes(f.email));
  // Colleagues among the signers who are out today: said before it goes, as when asking for an approval.
  const [people, setPeople] = useState([]);
  const [out, setOut] = useState([]);
  useEffect(() => {
    get('/users/directory').then(setPeople).catch(() => {});
    get(`/time-off/out?date=${localToday()}`).then((r) => setOut(r.out || [])).catch(() => {});
  }, []);
  const away = awaySaying(out, new Set(people.filter((p) => emails.includes(String(p.username).toLowerCase())).map((p) => p.id)));
  const send = async () => {
    setBusy(true);
    try { await post('/signatures', { file_id: file.id, signers: emails, message, due: due || null, in_order: inOrder, ...(isPdf && usable.length ? { fields: usable } : again && { again_of: again.id }) }); toast(`Sent to ${emails.length} ${emails.length === 1 ? 'person' : 'people'} to sign`); onClose(true); }
    catch (e) { toast(e.message, 'error'); setBusy(false); }
  };
  return (
    <Modal title="Send for signature" onClose={() => onClose(false)} footer={<>
      <button type="button" className="btn" onClick={() => onClose(false)}>Cancel</button>
      <button type="button" className="btn primary" disabled={!emails.length || busy} onClick={send}>Send</button></>}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>Each person gets a private link to read “{file.name}” and sign it (drawn or typed). The document is locked until it's signed or you cancel.</p>
        <label className="field"><span>Signers (in order)</span><AddressInput label="Signers" value={to} onChange={setTo} placeholder="Names or email addresses" /></label>
        {away && <p className="small approval-away" role="status" style={{ margin: 0 }}>{away} You can still send it; it waits for them.</p>}
        <label className="check small"><input type="checkbox" checked={inOrder} onChange={(e) => setInOrder(e.target.checked)} /> One after another, in this order (each is asked once the one before has signed)</label>
        <label className="field"><span>Message</span><textarea rows={3} value={message} maxLength={1000} onChange={(e) => setMessage(e.target.value)} placeholder="What is it, and anything they should know" /></label>
        <label className="field" style={{ maxWidth: 220 }}><span>Needed by (optional)</span><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
        {isPdf && <div className="row wrap">
          <button type="button" className="btn small" disabled={!emails.length} onClick={() => setPlacing(true)}>Place where they sign…</button>
          <span className="muted small">{usable.length ? `${usable.length} box${usable.length === 1 ? '' : 'es'} placed: their signatures and dates go there (and on a page at the end)` : 'Optional: otherwise signatures go on a page at the end'}</span>
        </div>}
      </div>
      {placing && <Suspense fallback={null}><PdfBoxesDialog file={file} signers={emails} fields={usable} onClose={() => setPlacing(false)} onSave={(f) => { setFields(f); setPlacing(false); }} /></Suspense>}
    </Modal>
  );
}

/** The file a request is for, as far as the sending window needs it. */
const fileOf = (s) => ({ id: s.file_id, name: s.title, kind: s.pdf ? 'file' : 'doc' });

/** The document's signing: who has signed, a link for you to sign, and the record once it's done. */
export function SignatureBanner({ fileId, me, onChanged }) {
  const toast = useToast();
  const [s, setS] = useState(null);
  const [record, setRecord] = useState(false);
  const [again, setAgain] = useState(false);
  const load = () => get(`/signatures/file/${fileId}`).then((r) => setS(r.current)).catch(() => {});
  useEffect(() => { load(); return onLive((m) => { if (m.type === 'signatures-changed' && m.file_id === fileId) load(); }); }, [fileId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return null;
  const signed = s.signers.filter((x) => x.signed_at).length;
  const mine = s.signers.find((x) => x.my_link);
  const cancel = async () => { try { await post(`/signatures/${s.id}/cancel`); toast('Cancelled; the document is unlocked'); load(); onChanged?.(); } catch (e) { toast(e.message, 'error'); } };
  const sender = s.requested_by?.id === me?.id;
  const others = s.signers.filter((x) => !x.signed_at && x.user_id !== me?.id); // still to sign, besides the sender
  const remind = async () => { try { const r = await post(`/signatures/${s.id}/remind`); toast(r.reminded ? `Reminded ${whoSaying(r.names, r.reminded)}` : 'Nobody else to remind'); load(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <div className={`banner sign-banner row wrap ${s.status}`} role="region" aria-label="Signatures">
      <span aria-hidden="true">✍️</span>
      <span className="grow">{s.status === 'declined'
        ? <><strong>Declined</strong> by {s.declined_by}{s.decline_reason ? `: “${s.decline_reason}”` : ''} · it can be sent again</>
        : s.status === 'complete'
        ? <><strong>Signed by everyone</strong> · {when(s.completed_at)}{s.changed_since && <> · <strong className="error">changed since it was signed</strong></>}</>
        : <><strong>Out for signature</strong>{s.in_order ? ' in order' : ''} · {signed} of {s.signers.length} signed<NeededBy approval={s} />{s.requested_by ? ` · sent by ${s.requested_by.id === me?.id ? 'you' : s.requested_by.name}` : ''}{sender && remindedJust(s) ? ` · reminded ${clock(s.reminded_at)}` : ''}</>}</span>
      {mine && <a className="btn small primary" href={mine.my_link}>Sign now</a>}
      <button type="button" className="btn small" onClick={() => setRecord(true)}>{s.status === 'complete' ? 'Signature record' : 'Details'}</button>
      {s.status === 'pending' && sender && others.length > 0 && !remindedJust(s) && <button type="button" className="btn small" onClick={remind}>Remind</button>}
      {s.status === 'pending' && sender && <button type="button" className="btn small" onClick={cancel}>Cancel</button>}
      {s.status === 'declined' && s.requested_by?.id === me?.id && <button type="button" className="btn small primary" onClick={() => setAgain(true)}>Send again…</button>}
      {record && <SignatureRecord s={s} canChange={s.requested_by?.id === me?.id} onClose={() => setRecord(false)} />}
      {again && <SendForSignature file={fileOf(s)} again={s} onClose={(sent) => { setAgain(false); if (sent) { load(); onChanged?.(); } }} />}
    </div>
  );
}

/** Who signed, when, from where, with their signatures, and the document's fingerprint. */
function SignatureRecord({ s, onClose, canChange = false }) {
  const toast = useToast();
  const [swap, setSwap] = useState(null); // the signer being changed: { from, to }
  const out = useOutToday(); // a colleague still to sign who is out today: said under their name, where they can be changed for someone else
  const change = async (e) => {
    e.preventDefault();
    try { await post(`/signatures/${s.id}/signer`, swap); toast(`${swap.to.trim()} signs instead`); setSwap(null); }
    catch (err) { toast(err.message, 'error'); }
  };
  return (
    <Modal title={`Signatures: ${s.title}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={() => window.print()}>Print</button><button type="button" className="btn primary" onClick={onClose}>Close</button></>}>
      <div className="stack sign-record">
        <p className="small" style={{ margin: 0 }}>Sent {when(s.created_at)}{s.requested_by ? ` by ${s.requested_by.name} (${s.requested_by.username})` : ''}{s.message ? `: “${s.message}”` : ''}</p>
        <ul className="sign-list" aria-label="Signers">
          {s.signers.map((x) => (
            <li key={x.email}>
              <div className="sign-mark">{x.signed_at ? (x.image ? <img src={x.image} alt={`Signature of ${x.name}`} /> : <span className="sign-typed">{x.name}</span>) : <span className="muted">{s.status !== 'pending' ? 'Not signed' : x.opened_at ? 'Opened, not signed yet' : 'Not opened yet'}</span>}</div>
              <div className="small"><strong>{x.name || x.email}</strong> · {x.email}{x.signed_at ? <><br />Signed {when(x.signed_at)}{x.ip ? ` from ${x.ip}` : ''} · {x.image ? 'drawn' : 'typed'}</> : x.opened_at ? <><br />Opened {when(x.opened_at)}</> : null}
                {canChange && !x.signed_at && s.status === 'pending' && outNote([x.user_id], out, undefined, true) && <><br /><span className="sign-out">{outNote([x.user_id], out, undefined, true).replace(/^o/, 'O')}</span></>}
                {/* Whoever sent it can swap someone who hasn't signed (away, or the wrong person) for someone else. */}
                {canChange && !x.signed_at && s.status === 'pending' && (swap?.from === x.email ? (
                  <form className="row wrap sign-swap" onSubmit={change}>
                    <input type="email" required autoFocus aria-label={`Who signs instead of ${x.name || x.email}`} placeholder="Their email address" value={swap.to} onChange={(e) => setSwap({ from: x.email, to: e.target.value })} />
                    <button type="submit" className="btn small primary">Change</button>
                    <button type="button" className="btn small" onClick={() => setSwap(null)}>Cancel</button>
                  </form>
                ) : <> · <button type="button" className="link-btn" aria-label={`Change signer ${x.name || x.email}`} onClick={() => setSwap({ from: x.email, to: '' })}>Change…</button></>)}</div>
            </li>
          ))}
        </ul>
        <p className="muted small" style={{ margin: 0, wordBreak: 'break-all' }}>Document fingerprint (SHA-256): {s.hash}</p>
      </div>
    </Modal>
  );
}


/** The signing page (from a private link). */
export function SignPage({ token }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [mode, setMode] = useState('draw');
  const [image, setImage] = useState(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(null); // the reason being typed
  useEffect(() => { api('GET', `/public/sign/${token}`).then((r) => { setD(r); setName(r.me.name || ''); }).catch((e) => setError(e.message)); }, [token]);
  if (error && !d) return <div className="auth-page"><div className="auth-card"><h1>Signing</h1><p>{error}</p></div></div>;
  if (!d) return <div className="auth-page"><p className="muted">Loading…</p></div>;
  const sign = async () => {
    setBusy(true); setError('');
    try { setD(await api('POST', `/public/sign/${token}`, { name, image: mode === 'draw' ? image : null, agree })); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const ready = name.trim() && agree && (mode === 'type' || image);
  const decline = async () => {
    setBusy(true); setError('');
    try { setD(await api('POST', `/public/sign/${token}/decline`, { reason: declining })); setDeclining(null); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="sign-page">
      <header className="sign-head">
        <h1>{d.title}</h1>
        <p className="muted">{d.requested_by ? `${d.requested_by} has asked you (${d.me.email}) to sign this document.` : `For ${d.me.email} to sign.`}{d.message && <><br />“{d.message}”</>}{d.due && !d.me.signed_at && d.status === 'pending' && (() => { const l = dueLabel(d.due); const day = /^(Today|Tomorrow|Yesterday)/.test(l.text) ? l.text.toLowerCase() : l.text; const late = l.tone === 'late' && day !== 'today'; return <><br /><span className={`sign-due${late ? ' approval-late' : ''}`}>{late ? `Overdue: it was needed by ${day}.` : `Needed by ${day}.`}</span></>; })()}</p>
        <p className="small sign-who"><span className="muted">{d.signers.length === 1 ? 'To sign: ' : `To sign${d.in_order ? ', in this order' : ''}: `}</span>{d.signers.map((x) => `${x.name || x.email}${x.signed ? ' ✓' : ''}`).join(' · ')}</p>
      </header>
      {d.content?.pdf ? <Suspense fallback={<p className="muted">Opening the PDF…</p>}><PdfPages url={`/api/public/sign/${token}/pdf`} boxes={(d.me.signed_at || d.status !== 'pending' ? [] : d.my_boxes || []).map((b, i) => ({ ...b, key: `b${i}`, label: b.type === 'date' ? 'Date (filled in when you sign)' : 'Your signature goes here', className: 'mine' }))} /></Suspense> : <DocPreview content={d.content} />}
      <section className="sign-box card stack" aria-label="Sign">
        {d.me.signed_at ? (
          <p role="status"><strong>You signed this</strong> as {d.me.name} on {when(d.me.signed_at)}.{d.status === 'complete' ? ' Everyone has signed.' : ' The others are still to sign.'}</p>
        ) : d.status === 'declined' ? (
          <p role="status"><strong>Declined</strong> by {d.declined_by}{d.decline_reason ? `: “${d.decline_reason}”` : ''}. It is no longer waiting for signatures.</p>
        ) : d.status !== 'pending' ? <p>This is no longer waiting for signatures.</p> : d.on_hold ? (
          <p role="status"><strong>On hold.</strong> {d.requested_by || 'The sender'} has put this in the Trash, so it can’t be signed for now. If they take it back out, this link works again.</p>
        ) : declining !== null ? <>
          <h2 style={{ margin: 0 }}>Decline to sign</h2>
          <label className="field"><span>Why? (optional, {d.requested_by || 'the sender'} sees it)</span><textarea rows={3} maxLength={500} value={declining} onChange={(e) => setDeclining(e.target.value)} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="row"><button type="button" className="btn danger" disabled={busy} onClick={decline}>Decline</button><button type="button" className="btn" onClick={() => setDeclining(null)}>Back</button></div>
        </> : d.waiting_for ? (
          <p role="status">It's signed in order: <strong>{d.waiting_for}</strong> signs before you. You'll be asked when it's your turn.</p>
        ) : <>
          <h2 style={{ margin: 0 }}>Sign</h2>
          <label className="field"><span>Your full name</span><input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
          <div className="tabs" role="tablist" aria-label="How to sign">
            <button type="button" role="tab" aria-selected={mode === 'draw'} className={mode === 'draw' ? 'on' : ''} onClick={() => setMode('draw')}>Draw</button>
            <button type="button" role="tab" aria-selected={mode === 'type'} className={mode === 'type' ? 'on' : ''} onClick={() => setMode('type')}>Type</button>
          </div>
          {mode === 'draw' ? <SignaturePad onChange={setImage} /> : <div className="sign-typed big" aria-label="Your typed signature">{name || ' '}</div>}
          <label className="check small"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I agree to sign this document electronically, and that this is my signature.</label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="row"><button type="button" className="btn primary" disabled={!ready || busy} onClick={sign}>{busy ? 'Signing…' : 'Sign'}</button>
            <span className="grow" /><button type="button" className="link-btn small" onClick={() => setDeclining('')}>Decline to sign…</button></div>
          <p className="muted small" style={{ margin: 0 }}>The time, your address and this exact text (fingerprint {d.hash.slice(0, 12)}…) are recorded with your signature.</p>
        </>}
      </section>
    </div>
  );
}

/** Drive → Signatures: documents waiting for your signature, and the ones you've sent. */
export function SignaturesView() {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [show, setShow] = useState(''); // which of what you sent: '' (all), pending, complete or declined
  const [again, setAgain] = useState(null); // a declined one being sent again
  const out = useOutToday(); // a colleague still to sign who is out today is said so, with the day they are back
  const [signersOf, setSignersOf] = useState(null); // the id of a waiting one whose signers are shown (and can be changed)
  const [all, setAll] = useState(false); // past the newest 50 of what you sent
  const load = useCallback(() => get(`/signatures?limit=${all ? 500 : 50}${show ? `&status=${show}` : ''}${show === 'pending' ? '&order=pressing' : ''}`).then(setD).catch(() => setD({ waiting: [], sent: [] })), [show, all]);
  useEffect(() => { load(); return onLive((m) => { if (m.type === 'signatures-changed' || m.type === 'files-changed' || m.type === 'live-connected') load(); }); }, [load]); // files too: one put in the Trash leaves the lists
  if (!d) return <p className="muted">Loading…</p>;
  const counts = d.counts || { pending: 0, complete: 0, declined: 0 };
  const total = counts.pending + counts.complete + counts.declined;
  // Everything still waiting, in one go (each request at most once an hour, as with Remind).
  const remindAll = async () => {
    try {
      const r = await post('/signatures/remind-all');
      toast(r.requests ? `Reminded ${whoSaying(r.names, r.reminded)} about ${r.requests} ${r.requests === 1 ? 'request' : 'requests'}${r.recently ? ` · ${r.recently} reminded less than an hour ago left alone` : ''}` : r.recently ? 'All of them were reminded less than an hour ago' : 'Nobody else to remind');
    } catch (e) { toast(e.message, 'error'); }
  };
  const remind = async (s) => { try { const r = await post(`/signatures/${s.id}/remind`); toast(r.reminded ? `Reminded ${whoSaying(r.names, r.reminded)}` : 'Nobody else to remind'); load(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <div className="stack">
      <section aria-label="Waiting for your signature">
        <h2 className="small">Waiting for your signature</h2>
        {!d.waiting.length ? <p className="muted small">Nothing to sign.</p> : (
          <ul className="approval-list">{d.waiting.map((s) => (
            <li key={s.id} className="row"><span className="grow"><strong>{s.title}</strong> <span className="muted small">from {s.requested_by?.name} · {when(s.created_at)}<NeededBy approval={s} />{s.message ? ` · “${s.message}”` : ''}</span></span>
              <a className="btn small primary" href={s.link}>Sign</a></li>
          ))}</ul>
        )}
      </section>
      <section aria-label="Sent for signature">
        <h2 className="small">Sent for signature</h2>
        {total > 0 && (
          <div className="row wrap approval-tools">
          <div className="seg approval-show" role="group" aria-label="Show what you sent for signature">
            {[['', 'All', total], ['pending', 'Waiting', counts.pending], ['complete', 'Signed', counts.complete], ['declined', 'Declined', counts.declined]].map(([k, label, n]) => (
              <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{label} <span className="muted">{n}</span></button>
            ))}
          </div>
          {counts.pending > 1 && <button type="button" className="btn small" onClick={remindAll}>Remind all waiting</button>}
          {show === 'pending' && counts.pending > 1 && <span className="muted small approval-order">most pressing first</span>}
          </div>
        )}
        {!d.sent.length && show ? <p className="muted small">{{ pending: 'Nothing you sent is waiting.', complete: 'Nothing you sent has been signed by everyone yet.', declined: 'Nothing you sent was declined.' }[show]}</p>
          : !d.sent.length ? <p className="muted small">Documents and PDFs you send for signature (⋮ → Send for signature… in a document, or on a PDF in Drive) are listed here.</p> : (
          <><ul className="approval-list">{d.sent.map((s) => {
            const n = s.signers.filter((x) => x.signed_at).length;
            return (
              <li key={s.id} className="row sign-sent"><span className="grow"><a href={s.pdf ? `/api/files/${s.signed_file_id || s.file_id}/raw` : `/docs/${s.file_id}`} {...(s.pdf && { target: '_blank', rel: 'noreferrer' })}><strong>{s.pdf && s.signed_file_id ? `${s.title.replace(/\.pdf$/i, '')} (signed).pdf` : s.title}</strong></a> <span className="muted small">{s.status === 'complete' ? `signed by everyone · ${when(s.completed_at)}` : s.status === 'declined' ? `declined by ${s.declined_by || 'a signer'}${s.decline_reason ? `: “${s.decline_reason}”` : ''} · ${when(s.completed_at)}` : `${n} of ${s.signers.length} signed · waiting for ${s.signers.filter((x) => !x.signed_at).map((x) => { const away = outNote([x.user_id], out, undefined, true); return `${x.name || x.email} (${x.opened_at ? 'opened it' : 'not opened yet'}${away ? ` · ${away}` : ''})`; }).join(', ')}`}{s.status === 'pending' && <NeededBy approval={s} />}{s.status === 'pending' && !s.due && waitedSaying(s.created_at) && ` · ${waitedSaying(s.created_at)}`}</span></span>
                {s.status === 'pending' && (
                  <label className="row small muted approval-due">Needed by
                    <input type="date" aria-label={`Needed by, for ${s.title}`} value={s.due || ''} onChange={async (e) => {
                      try { const r = await post(`/signatures/${s.id}/due`, { due: e.target.value || null }); toast(`${r.due ? 'Needed-by day changed' : 'No needed-by day now'}${r.told.length ? ` · ${r.told.join(', ')} told` : ''}`); load(); }
                      catch (err) { toast(err.message, 'error'); }
                    }} />
                  </label>
                )}
                {s.status === 'pending' && <button type="button" className="btn small" aria-label={`Signers of ${s.title}`} onClick={() => setSignersOf(s.id)}>Signers…</button>}
                {s.status === 'pending' && (remindedJust(s) ? <span className="muted small sign-reminded">reminded {clock(s.reminded_at)}</span> : <button type="button" className="btn small" onClick={() => remind(s)}>Remind</button>)}
                {s.status === 'declined' && !s.sent_again && s.let_go && <span className="muted small approval-letgo">left as it is · <button type="button" className="link-btn small" aria-label={`Put ${s.title} back on Home`} onClick={async () => {
                  try { await post(`/signatures/${s.id}/let-go`, { undo: true }); toast('Back on Home, under “Came back to you”'); load(); } catch (e) { toast(e.message, 'error'); }
                }}>Put back on Home</button></span>}
                {s.status === 'declined' && !s.sent_again && !s.let_go && s.completed_at > Date.now() - 30 * 864e5 && <button type="button" className="link-btn small approval-letgo" aria-label={`Leave ${s.title} as it is`} onClick={async () => {
                  try { await post(`/signatures/${s.id}/let-go`); toast(`“${s.title}” left as it is: off Home`); load(); } catch (e) { toast(e.message, 'error'); }
                }}>Leave as it is</button>}
                {s.status === 'declined' && !s.sent_again && <button type="button" className="btn small" aria-label={`Send ${s.title} again`} onClick={() => setAgain(s)}>Send again…</button>}</li>
            );
          })}</ul>
          {!all && d.sent.length < (show ? counts[show] : total) && <button type="button" className="link-btn small" onClick={() => setAll(true)}>Show all {show ? counts[show] : total}</button>}</>
        )}
      </section>
      {signersOf && d.sent.some((x) => x.id === signersOf) && <SignatureRecord s={d.sent.find((x) => x.id === signersOf)} canChange onClose={() => setSignersOf(null)} />}
      {again && <SendForSignature file={fileOf(again)} again={again} onClose={(sent) => { setAgain(null); if (sent) load(); }} />}
    </div>
  );
}

/** A file's Details: every signature request there has been for it, newest first, with who signed and when. */
export function SignatureHistory({ fileId, file = null }) {
  const { user } = useAuth();
  const [again, setAgain] = useState(null); // the latest request, withdrawn or declined, being sent again
  const [list, setList] = useState([]);
  const [all, setAll] = useState(false);
  const load = useCallback(() => get(`/signatures/file/${fileId}`).then((r) => setList(r.history || [])).catch(() => setList([])), [fileId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLive((m) => { if (m.type === 'signatures-changed' && m.file_id === fileId) load(); }), [fileId, load]);
  if (!list.length) return null;
  const TEXT = { pending: 'Out for signature', complete: 'Signed', declined: 'Declined', cancelled: 'Withdrawn' };
  const tone = { pending: 'pending', complete: 'approved', declined: 'rejected', cancelled: 'waiting' };
  return (
    <section className="stack-tight approval-history" aria-label="Signatures">
      <span className="muted small">Signatures</span>
      <ul className="approval-history-list">
        {(all ? list : list.slice(0, 3)).map((s) => (
          <li key={s.id}>
            <div className="row wrap"><span className={`pill approval-${tone[s.status]}`}>{TEXT[s.status]}</span>
              <span className="muted small grow">{s.requested_by?.name || 'Someone'} sent it {when(s.created_at)}{s.in_order ? ' · in order' : ''}{s.status === 'pending' && <NeededBy approval={s} />}</span></div>
            {s.message && <div className="small">“{s.message}”</div>}
            {s.signers.filter((g) => !(s.status === 'declined' && !g.signed_at && [g.name, g.email].includes(s.declined_by))).map((g) => <div key={g.email} className="small">{g.name || g.email} {g.signed_at ? `signed ${when(g.signed_at)}` : s.status === 'pending' ? (g.opened_at ? `opened it ${when(g.opened_at)}, hasn’t signed yet` : 'hasn’t opened it yet') : 'didn’t sign'}</div>)}
            {s.status === 'declined' && <div className="small">{s.declined_by || 'A signer'} declined{s.decline_reason ? <span className="muted">: “{s.decline_reason}”</span> : ''}</div>}
            {/* The latest one, withdrawn or declined: whoever sent it can send it again from here, starting from the same signers and message. */}
            {file && s === list[0] && ['cancelled', 'declined'].includes(s.status) && s.requested_by?.id === user?.id && <div style={{ marginTop: 4 }}><button type="button" className="btn small" onClick={() => setAgain(s)}>Send again…</button></div>}
          </li>
        ))}
      </ul>
      {list.length > 3 && !all && <button type="button" className="link-btn small" onClick={() => setAll(true)}>Show all {list.length}</button>}
      {again && <SendForSignature file={file} again={again} onClose={(sent) => { setAgain(null); if (sent) load(); }} />}
    </section>
  );
}

/** The signatures, printed on a page of their own after a signed document (hidden on screen). */
export function SignedPrintPage({ fileId }) {
  const [s, setS] = useState(null);
  useEffect(() => {
    const load = () => get(`/signatures/file/${fileId}`).then((r) => setS(r.current)).catch(() => {});
    load();
    return onLive((m) => { if (m.type === 'signatures-changed' && m.file_id === fileId) load(); });
  }, [fileId]);
  if (!s || s.status !== 'complete' || s.changed_since) return null;
  return (
    <section className="signed-print" aria-hidden="true">
      <h1>Signatures</h1>
      {s.signers.map((x) => (
        <div key={x.email} className="signed-print-one">
          <div className="sign-mark">{x.image ? <img src={x.image} alt="" /> : <span className="sign-typed">{x.name}</span>}</div>
          <p><strong>{x.name}</strong> {x.email}<br /><small>Signed {when(x.signed_at)}{x.ip ? ` from ${x.ip}` : ''} · {x.image ? 'drawn' : 'typed'} signature</small></p>
        </div>
      ))}
      <p><small>Signed electronically in Workspace; completed {when(s.completed_at)}. Document fingerprint (SHA-256): {s.hash}</small></p>
    </section>
  );
}
