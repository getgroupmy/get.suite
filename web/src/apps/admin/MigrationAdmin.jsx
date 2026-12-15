// Admin → Moving here: who has brought their mail and files over from the old service, who is part-way,
// and whose import stopped (server: migrationstatus.js).
import { useEffect, useState } from 'react';
import { get, post, put, patch } from '../../api.js';
import { Empty, Modal, useToast } from '../../components/ui.jsx';
import { csvCell } from '../../csvcell.js';
import { needSetting, holdLine, checkedLine, endedLine } from './movecheck.js';

const when = (t) => (t ? new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const SHOW = [['all', 'Everyone'], ['nothing', 'Not started'], ['failed', 'Import stopped'], ['running', 'Importing now'], ['done', 'Mail imported']];

/**
 * The whole company from Google Workspace, first step: connect the company's Google service account once, then
 * make an account here for everyone in Google's list of people who doesn't have one (server: migrate/googledomain.js).
 */
function GoogleWorkspace({ onActivity }) {
  const toast = useToast();
  const [g, setG] = useState(null);
  const [key, setKey] = useState('');
  const [keyName, setKeyName] = useState('');
  const [admin, setAdmin] = useState('');
  const [plan, setPlan] = useState(null); // Google's people against who is here
  const [done, setDone] = useState(null); // what adding them made
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(false);
  const [checks, setChecks] = useState(null); // what Google allows, when asked
  const [checking, setChecking] = useState(false); // the one click is looking at what Google allows
  const [hold, setHold] = useState(false); // the move waits: the check found things to set first
  const [tallying, setTallying] = useState(false); // a count against Google, asked for here, is going
  const [tell, setTell] = useState(null); // the announcement telling everyone of the move, being written: { text, posted, done }
  const [links, setLinks] = useState(null); // one-time sign-in links for those who haven't chosen a password yet, when made
  const [proof, setProof] = useState(null); // what is at Google against what arrived here, when asked
  const [ready, setReady] = useState(null); // what is left before switching over, when asked
  const [giveToManager, setGiveToManager] = useState(true); // (Ready to switch: a leaver's files go to their manager)
  const [movedTo, setMovedTo] = useState(null); // (the switch-over day picked again: when the waiting announcement now goes up)
  const [reminded, setReminded] = useState(null); // (Ready to switch, on the day: those not here yet, reminded at home)
  useEffect(() => { get('/orgs/current/migration/google').then(setG).catch(() => setG({ configured: false })); }, []);
  // On the switch-over day and after, Ready to switch? (while open, and the page in view) reads itself again every
  // minute, so who has signed in since the day began goes up as they do. (?refresh=<seconds> for a check)
  const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const liveDay = !!ready && !!g?.switch_day && g.switch_day <= today;
  useEffect(() => {
    if (!liveDay) return undefined;
    const every = Math.max(2, Number(new URLSearchParams(window.location.search).get('refresh')) || 60) * 1000;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      get('/orgs/current/migration/google/switch').then((r) => setReady(r.steps)).catch(() => {});
    }, every);
    return () => clearInterval(t);
  }, [liveDay]);
  // (?ready=1, from a switch-over day reminder, or open before a reload in this tab: Ready to switch? opens by itself)
  useEffect(() => {
    let before = false;
    try { before = sessionStorage.getItem('gws-ready-open') === '1'; } catch { /* no storage: not remembered */ }
    if (new URLSearchParams(window.location.search).get('ready') !== '1' && !before) return;
    get('/orgs/current/migration/google/switch').then((r) => setReady(r.steps)).catch(() => {});
  }, []);
  // While everyone's things are being brought over, the progress is read again every two seconds.
  // (Also while a run cut short by a server restart waits to pick itself up: the page then shows it going again.)
  const running = g?.run?.status === 'running';
  const waking = g?.run?.status === 'interrupted' && !g.run.retry && (g.run.resumed || 0) < 3;
  useEffect(() => {
    if (!running && !waking) return undefined;
    const t = setInterval(() => get('/orgs/current/migration/google').then(setG).catch(() => {}), running ? 2000 : 4000);
    return () => clearInterval(t);
  }, [running, waking]);
  // While a count against Google is going (asked for here), how far it has got is read every second.
  useEffect(() => {
    if (!tallying) return undefined;
    const t = setInterval(() => get('/orgs/current/migration/google').then(setG).catch(() => {}), 1000);
    return () => clearInterval(t);
  }, [tallying]);
  if (!g) return null;
  const scopes = [g.scope, ...(g.data_scopes || []), ...(g.mail && g.mail_scope ? [g.mail_scope] : []), ...(g.chat_scopes || []), ...(g.forms_scopes || []), ...(g.groups_scope ? [g.groups_scope] : []), ...(g.tasks_scope ? [g.tasks_scope] : []), ...(g.keep_scope ? [g.keep_scope] : []), ...(g.rooms_scope ? [g.rooms_scope] : []), ...(g.mail_settings_scope ? [g.mail_settings_scope] : []), ...(g.cal_sharing_scope ? [g.cal_sharing_scope] : []), ...(g.other_contacts_scope ? [g.other_contacts_scope] : [])].join(', ');
  const STEP = { calendar: 'calendars', contacts: 'contacts', drive: 'Drive', forms: 'forms', tasks: 'tasks', keep: 'notes', mail: 'mail' };
  // The whole company in one go: find the people at Google, make the accounts that are missing, then bring everyone's things.
  // (everyone: also those brought over before, for what is new and changed at Google since)
  // (check: look first at what Google allows; if something needs setting, wait for Move anyway or Fix first)
  const moveAll = (everyone = again, check = false) => run(async () => {
    setHold(false);
    if (check) {
      let list = null;
      setChecking(true);
      try { list = (await get('/orgs/current/migration/google/check')).checks; } catch { /* the move itself says what is wrong */ }
      setChecking(false);
      if (needSetting(list).length) { setChecks(list); setHold(true); return; }
    }
    setDone(null);
    let found = await get('/orgs/current/migration/google/people?move=1'); // (the list the check just read, kept for the run)
    setPlan(found);
    if (found.counts.to_add > 0) {
      const r = await post('/users/import', { csv: found.csv });
      setDone(r);
      found = await get('/orgs/current/migration/google/people?move=1');
      setPlan(found);
    }
    await post('/orgs/current/migration/google/bring', { again: everyone, anyway: !check }); // (the server looks again unless it was told Move anyway)
    setG(await get('/orgs/current/migration/google'));
    toast(everyone ? 'Bringing over what’s new: it carries on in the background' : 'Moving everyone over: it carries on in the background');
  });
  // Only the people and shared drives the last verification found short of files, not everyone.
  const retryShort = () => run(async () => {
    await post('/orgs/current/migration/google/bring', { retry: true });
    setProof(null);
    setG(await get('/orgs/current/migration/google'));
    toast('Bringing again only what was found short: it carries on in the background');
  });
  const canRetry = g.run && !running && (proof ? !proof.ok : !!(g.run.verified && !g.run.verified.ok && g.run.verified.can_retry));
  const tried = g.run ? g.run.people.filter((p) => p.status !== 'skipped') : [];
  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(false); };
  const find = () => run(async () => { setDone(null); setPlan(await get('/orgs/current/migration/google/people')); });
  const add = () => run(async () => {
    const r = await post('/users/import', { csv: plan.csv });
    setDone(r);
    toast(`${r.created} ${r.created === 1 ? 'account' : 'accounts'} made`);
    setPlan(await get('/orgs/current/migration/google/people'));
  });
  const download = () => {
    const lines = [['Name', 'Email', 'Password'], ...done.rows.filter((r) => r.created).map((r) => [csvCell(r.name), csvCell(r.email), csvCell(r.password || '', { guard: false })])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.map((l) => l.join(',')).join('\r\n')], { type: 'text/csv' }));
    a.download = 'new-users.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  // The latest run as a file to keep: who came with what, and what couldn't be brought.
  const report = () => run(async () => {
    const r = await get('/orgs/current/migration/google/report');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff', r.csv], { type: 'text/csv' }));
    a.download = r.name;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  const failed = done?.rows.filter((r) => r.error) || [];
  // A step of the strip: to the part of the card for it (Ready to switch? opened first for the day's steps).
  const goStep = async (key) => {
    if (['day', 'told'].includes(key) && !ready) {
      try { setReady((await get('/orgs/current/migration/google/switch')).steps); } catch (e) { setError(e.message); return; }
    }
    setTimeout(() => {
      const el = key === 'connect' ? document.getElementById('gws-h') : document.querySelector(`.gws-card [data-step="${key}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      if (el.focus) el.focus();
    }, 50);
  };
  return (
    <section className="card stack gws-card" aria-labelledby="gws-h">
      <h2 id="gws-h">Everyone from Google Workspace</h2>
      {g.steps && (
        <ol className="row wrap small" aria-label="The move, step by step" style={{ gap: 6, listStyle: 'none', padding: 0, margin: 0 }}>
          {g.steps.map((s, i) => <li key={s.key} aria-label={`${i + 1}. ${s.label}: ${s.done ? 'done' : 'not yet'}`}>
            {s.key === 'connect' ? <span className={s.done ? 'pill' : 'pill muted'}>{s.done ? '✓' : `${i + 1}.`} {s.label}</span> /* (nothing to go to: the card is it) */
              : <button type="button" className={s.done ? 'pill' : 'pill muted'} style={{ border: 0, cursor: 'pointer' }} title={`Go to: ${s.label}`} onClick={() => goStep(s.key)}>{s.done ? '✓' : `${i + 1}.`} {s.label}</button>}</li>)}
        </ol>
      )}
      {!g.configured ? (
        <>
          <p className="muted small" style={{ margin: 0 }}>Connect your company’s Google Workspace once and an account is made here for everyone in it, without a spreadsheet. In Google Cloud, make a <strong>service account</strong>, turn on the <strong>Admin SDK API</strong> for its project and download a key (.json). Then in Google Admin → Security → API controls → <strong>Domain-wide delegation</strong>, add the service account’s Client ID with these scopes: <code>{scopes}</code>. The first reads the list of people; the others read each person’s calendars, contacts and Drive when you bring those over. Nothing at Google is changed.</p>
          <div className="row wrap">
            <label className="btn" style={{ cursor: 'pointer' }}>Choose key file (.json)
              <input type="file" accept=".json,application/json" hidden aria-label="Service account key file (.json)" onChange={async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; setKeyName(f.name); setKey(await f.text()); }} /></label>
            <span className="muted small">{keyName || 'No file chosen'}</span>
          </div>
          <label className="field" style={{ maxWidth: 360 }}><span>A Google Workspace administrator’s address</span>
            <input type="email" value={admin} onChange={(e) => setAdmin(e.target.value)} placeholder="you@yourcompany.com" /></label>
          <button type="button" className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={busy || !key || !admin.trim()} onClick={() => run(async () => { setG(await put('/orgs/current/migration/google', { key, admin })); setKey(''); setKeyName(''); toast('Google Workspace connected'); })}>Connect</button>
        </>
      ) : (
        <>
          <p className="small" style={{ margin: 0 }}>Connected as <strong>{g.client_email}</strong>, reading the list of people as <strong>{g.admin}</strong>.{g.client_id && <span className="muted"> Client ID for domain-wide delegation: <code>{g.client_id}</code>, scopes <code>{scopes}</code>.</span>}</p>
          <div className="stack gws-all">
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn primary" data-step="move" disabled={busy || running} onClick={() => moveAll(again, true)}>{checking ? 'Checking what Google allows…' : 'Move the whole company here'}</button>
              {checking && <span className="muted small" role="status">Looking at what Google allows and whether everyone’s Drive fits here, before anything is moved. With many people this takes a minute or two.</span>}
              {g.run && !running && <button type="button" className="btn" disabled={busy} onClick={() => moveAll(true)}>Bring what’s new since</button>}
            </div>
            {g.checked && !checking && <p className="muted small" style={{ margin: 0 }} aria-label="Last check of what Google allows">{checkedLine(g.checked)}.</p>}
            {hold && checks && (
              <div className="stack" role="group" aria-label="Before the move" style={{ gap: 6 }}>
                <p role="alert" style={{ margin: 0 }}><strong>Nothing has been moved yet.</strong> {holdLine(checks)}: What Google allows, below, says what and how.</p>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn" disabled={busy} onClick={() => setHold(false)}>Fix first</button>
                  <button type="button" className="btn" disabled={busy || running} onClick={() => moveAll(again)}>Move anyway</button>
                </div>
              </div>
            )}
            {(g.run || g.nightly) && (
              <label className="row small" style={{ gap: 6, alignItems: 'baseline' }}>
                <input type="checkbox" data-step="fresh" checked={!!g.nightly} disabled={busy} onChange={(e) => { const on = e.target.checked; run(async () => { setG(await put('/orgs/current/migration/google/nightly', { on })); toast(on ? 'What’s new at Google will be brought over every night' : 'Not every night any more'); }); }} />
                <span>Bring what’s new every night, until this is unticked <span className="muted">(between 1 and 5 in the morning by the server’s clock; people new at Google still need Move the whole company here, which shows their passwords{g.nightly_at ? `; last ran ${new Date(g.nightly_at).toLocaleString()}` : ''})</span></span>
              </label>
            )}
            <p className="muted small" style={{ margin: 0 }}>One click does all of it: makes an account for everyone at Google who has none (their passwords are shown below, once), then brings each person’s calendars, contacts and Drive, the company’s shared drives and everyone’s Chat history{g.mail ? ' and starts copying their mail' : ''}, in the background.{g.run && !running ? ' Later (just before you switch over, say), Bring what’s new since does it again for everyone: people new at Google get accounts, and what was added or changed there since comes over, without anything coming twice.' : ''} Or take it a step at a time:</p>
          </div>
          <div className="row wrap">
            <button type="button" className="btn" disabled={busy} onClick={find}>{plan ? 'Look again' : 'Find people at Google'}</button>
            <button type="button" className="btn" data-step="check" disabled={busy} onClick={() => run(async () => { setChecks(null); setChecks((await get('/orgs/current/migration/google/check')).checks); setG(await get('/orgs/current/migration/google')); })}>Check what Google allows</button>
            <button type="button" className="btn" disabled={busy} onClick={() => run(async () => { setLinks(await post('/orgs/current/migration/signin-links', {})); })}>Sign-in links</button>
            <button type="button" className="btn" disabled={busy} onClick={() => run(async () => {
              setReady(null); setReady((await get('/orgs/current/migration/google/switch')).steps);
              try { sessionStorage.setItem('gws-ready-open', '1'); } catch { /* not remembered */ }
            })}>Ready to switch?</button>
            {g.run && <button type="button" className="btn" data-step="after" disabled={busy || running} onClick={() => run(async () => { setProof(null); setTallying(true); try { setProof(await get('/orgs/current/migration/google/verify')); } finally { setTallying(false); get('/orgs/current/migration/google').then(setG).catch(() => {}); } })}>Verify the move</button>}
            {canRetry && <button type="button" className="btn" disabled={busy} title="Brings again only the people and shared drives found short of files, not everyone" onClick={retryShort}>Retry what’s missing</button>}
            <button type="button" className="link-btn small" disabled={busy} onClick={() => run(async () => { setG(await put('/orgs/current/migration/google', { clear: true })); setPlan(null); setDone(null); toast('Disconnected: the key is forgotten'); })}>Disconnect</button>
          </div>
          {links && (
            <div className="stack" role="group" aria-label="Sign-in links" style={{ gap: 4 }}>
              {links.people.length === 0 ? <p style={{ margin: 0 }}><strong>Everyone has chosen their own password.</strong> No links needed.</p> : <>
                <p style={{ margin: 0 }}><strong>{links.people.length}</strong> {links.people.length === 1 ? 'person hasn’t' : 'people haven’t'} chosen a password yet. Each link below lets one person choose theirs: it works once, until {new Date(links.expires_at).toLocaleDateString()}. Making links again stops these.</p>
                <ul className="gws-people small" style={{ maxHeight: 'none' }}>
                  {links.people.slice(0, 200).map((p) => <li key={p.username}>{p.name} <span className="muted">· {p.username}</span> <input readOnly className="input small" style={{ width: '100%' }} aria-label={`Sign-in link for ${p.name}`} value={p.link} onFocus={(e) => e.target.select()} />
                    {p.sent ? <span className="muted"> · emailed to {p.sent}</span> : p.send_error ? <span className="error"> · couldn’t be emailed: {p.send_error}</span> : p.no_address ? <span className="muted"> · no home address known: hand this one out</span> : null}</li>)}
                </ul>
                {links.can_email && !links.people.some((p) => p.sent) && <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => run(async () => { setLinks(await post('/orgs/current/migration/signin-links', { send: true })); })}>Email each their link at home ({links.people.filter((p) => !p.no_address).length})</button>}
              </>}
            </div>
          )}
          {proof && (() => {
            const seen = proof.people.filter((p) => !p.error), short = proof.people.filter((p) => !p.ok);
            const drives = proof.drives || [], readDrives = drives.filter((d) => !d.error), shortDrives = drives.filter((d) => !d.ok);
            const inDrives = (k) => readDrives.reduce((a, d) => a + d.files[k], 0);
            const roomsShort = !!proof.rooms && proof.rooms.here < proof.rooms.google;
            const chatShort = !!proof.chat && proof.chat.here < proof.chat.google;
            const groupsShort = !!proof.groups && (proof.groups.here < proof.groups.google || (!!proof.groups.members && proof.groups.members.here < proof.groups.members.google));
            const sum = (k, part) => seen.reduce((a, p) => a + (p[part]?.[k] || 0), 0);
            const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
            return (
              <div className="stack" role="group" aria-label="What arrived" style={{ gap: 4 }}>
                {proof.cut > 0 && <p className="error small" role="alert" style={{ margin: 0 }}>Google lists more than {proof.cut} people, and only the first {proof.cut} (by address) were read: the rest are not counted here, and were not moved.</p>}
                <p style={{ margin: 0 }}>{proof.ok
                  ? <strong>Everything at Google is here: {n(sum('here', 'files'), 'file', 'files')}, {n(sum('here', 'contacts'), 'contact', 'contacts')} and {n(sum('here', 'events'), 'event', 'events')}{sum('google', 'tasks') > 0 && ` (with ${n(sum('here', 'tasks'), 'task', 'tasks')})`}, for {n(seen.length, 'person', 'people')}{readDrives.length > 0 && `, and ${n(inDrives('here'), 'file', 'files')} in ${n(readDrives.length, 'shared drive', 'shared drives')}`}.</strong>
                  : <><strong>{short.length}</strong> of {n(proof.people.length, 'person', 'people')}{drives.length > 0 && <> and <strong>{shortDrives.length}</strong> of {n(drives.length, 'shared drive', 'shared drives')}</>} {short.length + shortDrives.length === 1 ? 'has' : 'have'} things at Google that aren’t here. For everyone together: {sum('here', 'files')} of {n(sum('google', 'files'), 'file', 'files')}, {sum('here', 'contacts')} of {n(sum('google', 'contacts'), 'contact', 'contacts')} and {sum('here', 'events')} of {n(sum('google', 'events'), 'event', 'events')} arrived{sum('google', 'tasks') > 0 && `, with ${sum('here', 'tasks')} of ${n(sum('google', 'tasks'), 'task', 'tasks')}`}{sum('google', 'notes') > 0 && `${sum('google', 'tasks') > 0 ? ' and' : ', with'} ${sum('here', 'notes')} of ${n(sum('google', 'notes'), 'note', 'notes')}`}{readDrives.length > 0 && `; in the shared drives, ${inDrives('here')} of ${n(inDrives('google'), 'file', 'files')}`}.</>}
                  {proof.groups && <span> Of the company’s groups, {proof.groups.here} of {proof.groups.google} {proof.groups.google === 1 ? 'is' : 'are'} here{proof.groups.members && `, with ${proof.groups.members.here} of ${n(proof.groups.members.google, 'member', 'members')}`}.</span>}
                  {proof.rooms && <span> Of the rooms to book, {proof.rooms.here} of {proof.rooms.google} {proof.rooms.google === 1 ? 'is' : 'are'} here.</span>}
                  {sum('google', 'mail') > 0 && <span> Of the mail, {sum('here', 'mail')} of {n(sum('google', 'mail'), 'message', 'messages')} {sum('google', 'mail') === 1 ? 'is' : 'are'} here (as each person’s mail import recorded; not counted at Google again).</span>}
                  {proof.chat && <span> Of the Google Chat conversations, {proof.chat.here} of {proof.chat.google} {proof.chat.google === 1 ? 'is' : 'are'} here.</span>}
                  <span className="muted small"> Counted just now from Google (files each person owns, their contacts, the events of their own calendars, their Google Tasks and Keep notes where the move may read them, the shared drives’ files and members, and the groups with theirs); nothing was downloaded.</span></p>
                {short.length + shortDrives.length + (groupsShort ? 1 : 0) + (roomsShort ? 1 : 0) + (chatShort ? 1 : 0) > 0 && (
                  <ul className="gws-people small" style={{ maxHeight: 'none' }}>
                    {short.map((p) => <li key={p.email}>✗ {p.name} <span className="error">· {p.error || `${p.files.here} of ${n(p.files.google, 'file', 'files')}${p.files.missing.length ? ` (not here: ${p.files.missing.join(', ')}${p.files.google - p.files.here > p.files.missing.length ? '…' : ''})` : ''}, ${p.contacts.here} of ${n(p.contacts.google, 'contact', 'contacts')}${p.events ? `, ${p.events.here} of ${n(p.events.google, 'event', 'events')}` : ''}${p.tasks?.google ? `, ${p.tasks.here} of ${n(p.tasks.google, 'task', 'tasks')}` : ''}${p.notes?.google ? `, ${p.notes.here} of ${n(p.notes.google, 'note', 'notes')}` : ''}${p.mail && (p.mail.error || p.mail.here < p.mail.google) ? `, ${p.mail.here} of ${n(p.mail.google, 'message', 'messages')}${p.mail.error ? ` (the mail import stopped: ${p.mail.error})` : ''}` : ''}`}</span></li>)}
                    {roomsShort && <li key="rooms">✗ Rooms <span className="error">· {proof.rooms.here} of {n(proof.rooms.google, 'room', 'rooms')} (not here: {proof.rooms.missing.join(', ')}{proof.rooms.google - proof.rooms.here > proof.rooms.missing.length ? '…' : ''})</span></li>}
                    {chatShort && <li key="chat">✗ Google Chat <span className="error">· {proof.chat.here} of {n(proof.chat.google, 'conversation', 'conversations')} (not here: {proof.chat.missing.join(', ')}{proof.chat.google - proof.chat.here > proof.chat.missing.length ? '…' : ''})</span></li>}
                    {groupsShort && <li key="groups">✗ Groups <span className="error">· {proof.groups.here} of {n(proof.groups.google, 'group', 'groups')}{proof.groups.missing.length > 0 && ` (not here: ${proof.groups.missing.join(', ')}${proof.groups.google - proof.groups.here > proof.groups.missing.length ? '…' : ''})`}{proof.groups.members && proof.groups.members.here < proof.groups.members.google && `, ${proof.groups.members.here} of ${n(proof.groups.members.google, 'member', 'members')} (not in it here: ${proof.groups.members.missing.join(', ')}${proof.groups.members.google - proof.groups.members.here > proof.groups.members.missing.length ? '…' : ''})`}</span></li>}
                    {shortDrives.map((d) => <li key={`drive:${d.name}`}>✗ {d.name} (shared drive) <span className="error">· {d.error || `${d.files.here} of ${n(d.files.google, 'file', 'files')}${d.files.missing.length ? ` (not here: ${d.files.missing.join(', ')}${d.files.google - d.files.here > d.files.missing.length ? '…' : ''})` : ''}${d.members ? `, ${d.members.here} of ${n(d.members.google, 'member', 'members')}${d.members.missing.length ? ` (without it here: ${d.members.missing.join(', ')}${d.members.google - d.members.here > d.members.missing.length ? '…' : ''})` : ''}` : ''}`}</span></li>)}
                  </ul>
                )}
              </div>
            );
          })()}
          {ready && (
            <div className="stack" role="group" aria-label="Before you switch" style={{ gap: 4 }}>
              <p style={{ margin: 0 }}>{ready.every((c) => c.ok || c.skipped) ? <strong>Everything is here: the company can stop using Google.</strong> : <><strong>{ready.filter((c) => !c.ok && !c.skipped).length}</strong> of {ready.length} still to do before the company stops using Google.</>}</p>
              <ul className="gws-people small" style={{ maxHeight: 'none' }}>
                {ready.map((c) => <li key={c.key}>{c.ok ? '✓' : c.skipped ? '–' : '✗'} {c.label} <span className={c.ok || c.skipped ? 'muted' : 'error'}>· {c.detail}</span>
                  {c.key === 'signedin' && c.ids?.length > 0 && g.mail && <> <button type="button" className="btn small" disabled={busy} onClick={() => run(async () => {
                    setReminded(await post('/orgs/current/migration/google/remind-signin', { ids: c.ids }));
                  })}>Remind them at home ({c.ids.length})</button></>}
                  {c.key === 'signedin' && c.contacts?.length > 0 && <> <button type="button" className="btn small" onClick={async () => {
                    try { await navigator.clipboard.writeText(c.contacts.join('\n') + '\n'); setReminded({ copied: c.contacts.length }); } catch { setError('Copying didn’t work here: the names are in the Switch-over day plan too'); }
                  }}>Copy their names and addresses</button>
                  {' '}<button type="button" className="btn small" disabled={busy} onClick={() => run(async () => {
                    const r = await post('/orgs/current/migration/google/asked', { ids: c.ids });
                    setReminded({ asked: r.asked });
                    setReady((await get('/orgs/current/migration/google/switch')).steps);
                  })}>I’ve asked them</button></>}
                  {c.key === 'signedin' && reminded?.asked != null && <span className="muted" role="status"> · Kept: {reminded.asked === 1 ? '1 person' : `${reminded.asked} people`} asked today</span>}
                  {c.key === 'signedin' && reminded?.copied && <span className="muted" role="status"> · Copied {reminded.copied === 1 ? '1 line' : `${reminded.copied} lines`}: a name and address each, to ask them directly</span>}
                  {c.key === 'signedin' && reminded && !reminded.copied && reminded.asked == null && <span className="muted"> · Reminded {reminded.sent}{reminded.no_address ? `; ${reminded.no_address} have no home address here` : ''}{reminded.failed ? `; ${reminded.failed} couldn’t be sent` : ''}</span>}
                  {c.key === 'left' && c.ids?.length > 0 && <> <button type="button" className="btn small" disabled={busy} onClick={() => run(async () => {
                    await post('/users/bulk', { ids: c.ids, action: 'suspend' });
                    if (giveToManager) for (const [id, to] of Object.entries(c.heirs || {})) await post(`/users/${id}/give-files`, { to, events_to: to, mail_to: to });
                    setReady((await get('/orgs/current/migration/google/switch')).steps);
                  })}>Suspend them here too</button>
                  {Object.keys(c.heirs || {}).length > 0 && <label className="row small" style={{ gap: 6, display: 'inline-flex' }}><input type="checkbox" checked={giveToManager} onChange={(e) => setGiveToManager(e.target.checked)} /> and give their files, the meetings they organise and a copy of their email to their manager ({Object.keys(c.heirs).length === c.ids.length ? 'each has one here' : `${Object.keys(c.heirs).length} of ${c.ids.length} have one here`}), as Google’s transfer of ownership does</label>}</>}</li>)}
              </ul>
              <label className="row small" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><span>Switch-over day</span>
                <input type="date" className="input" data-step="day" style={{ width: 'auto' }} value={g.switch_day || ''} disabled={busy} onChange={(e) => { const day = e.target.value || null; run(async () => {
                  const r = await put('/orgs/current/migration/google/switch-day', { day });
                  setMovedTo(r.announcement_at || null);
                  if (tell) { const fresh = await get('/orgs/current/migration/google/announcement'); setTell({ ...fresh, ...(!tell.done && { text: tell.text }) }); }
                  setG(await get('/orgs/current/migration/google'));
                }); }} />
                {movedTo && <span role="status"><strong>The announcement moved with it: it goes up on {new Date(movedTo).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</strong>, at {new Date(movedTo).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</span>}
                <span className="muted">{g.switch_day ? 'The admins are reminded the day before (to lower the MX records’ TTL), on the day and two days after; the plan names the day.' : 'Pick one, and the admins are reminded the day before, on the day and two days after.'}</span></label>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {!tell && <button type="button" className="btn" data-step="told" disabled={busy} onClick={() => run(async () => { const t = await get('/orgs/current/migration/google/announcement'); setTell(t.posted ? { ...t, text: t.posted.text } : t); })}>Tell everyone</button>}
                <button type="button" className="btn" disabled={busy} onClick={() => run(async () => {
                  const r = await get('/orgs/current/migration/google/switch-plan');
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(new Blob([r.text], { type: 'text/plain' }));
                  a.download = r.name;
                  a.click();
                  URL.revokeObjectURL(a.href);
                })}>Switch-over day plan (.txt)</button>
                {onActivity && <button type="button" className="btn" onClick={() => onActivity('google-move')}>What was done (activity)</button>}
              </div>
              {tell && (
                <div className="stack" role="group" aria-label="Tell everyone" style={{ gap: 6 }}>
                  {tell.done ? <p role="status" style={{ margin: 0 }}>{tell.done === 'day'
                    ? <><strong>It goes up on {new Date(tell.on_day.starts_at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</strong>, at {new Date(tell.on_day.starts_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}: everyone sees it at the top of Workspace from then (Admin → Announcements changes or takes it down).</>
                    : tell.done === 'changed' ? <><strong>Changed.</strong> Everyone sees the new words{tell.posted?.starts_at > Date.now() ? ' when it goes up' : ''}; nothing was posted twice.</>
                    : <><strong>Posted.</strong> Everyone sees it at the top of Workspace until they dismiss it (Admin → Announcements takes it down).</>}</p> : <>
                    {tell.posted && <p className="muted small" style={{ margin: 0 }}>{tell.posted.starts_at > Date.now() ? `One goes up on ${new Date(tell.posted.starts_at).toLocaleDateString()}` : `One is already up, from ${new Date(tell.posted.created_at).toLocaleDateString()}`}: “{tell.posted.text}”</p>}
                    <label className="field"><span>An announcement to everyone in the company</span>
                      <textarea className="input" rows={3} maxLength={300} value={tell.text} onChange={(e) => setTell({ ...tell, text: e.target.value })} /></label>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      {tell.posted && <button type="button" className="btn primary" disabled={busy || !tell.text.trim()} onClick={() => run(async () => { await patch(`/announcements/${tell.posted.id}`, { text: tell.text.trim() }); setTell({ ...tell, done: 'changed' }); })}>Change it</button>}
                      <button type="button" className={tell.posted ? 'btn' : 'btn primary'} disabled={busy || !tell.text.trim()} onClick={() => run(async () => { await post('/announcements', { text: tell.text.trim(), link: tell.link || null, tone: 'info' }); setTell({ ...tell, done: true }); })}>{tell.posted ? 'Post another now' : 'Post to everyone now'}</button>
                      {tell.on_day && <button type="button" className="btn" disabled={busy || !tell.text.trim()} onClick={() => run(async () => { await post('/announcements', { text: tell.text.trim(), link: tell.link || null, tone: 'info', starts_at: tell.on_day.starts_at }); setTell({ ...tell, done: 'day' }); })}>{tell.posted ? 'Another on' : 'On'} the switch-over day ({new Date(`${tell.on_day.day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })})</button>}
                      <button type="button" className="btn" disabled={busy} onClick={() => setTell(null)}>Cancel</button>
                    </div>
                  </>}
                </div>
              )}
            </div>
          )}
          {checks && (
            <div className="stack" role="group" aria-label="What Google allows" style={{ gap: 4 }}>
              <p style={{ margin: 0 }}>{checks.every((c) => c.ok || c.skipped) ? <strong>Google allows everything the move uses.</strong> : <><strong>{checks.filter((c) => !c.ok && !c.skipped).length}</strong> of {checks.length} need setting first. The rest would still be brought.</>}</p>
              <ul className="gws-people small" style={{ maxHeight: "none" }}>
                {checks.map((c) => <li key={c.key}>{c.ok ? '✓' : c.skipped ? '–' : '✗'} {c.label}{!c.ok && <span className={c.skipped ? 'muted' : 'error'}> · {c.problem}</span>}{c.ok && c.note && <span className="muted"> · {c.note}</span>}</li>)}
              </ul>
            </div>
          )}
          {plan && (
            <div className="stack" role="status" aria-label="People at Google">
              <p style={{ margin: 0 }}><strong>{plan.counts.at_google}</strong> {plan.counts.at_google === 1 ? 'person' : 'people'} at Google · <strong>{plan.counts.here}</strong> already here{plan.counts.suspended > 0 && <> · <strong>{plan.counts.suspended}</strong> suspended there (left out)</>}</p>
              {plan.counts.cut > 0 && <p className="error small" role="alert" style={{ margin: 0 }}>Google lists more than {plan.counts.cut} people, and only the first {plan.counts.cut} (by address) were read: the rest are not shown here and would not be moved. Set GOOGLE_MAX_PEOPLE higher on the server, start it again, and look again.</p>}
              {/* Addresses at a domain this company doesn't have here can't be made: said, with the way to bring them. */}
              {plan.counts.elsewhere > 0 && <p className="muted small gws-elsewhere" style={{ margin: 0 }}><strong>{plan.counts.elsewhere}</strong> at {plan.counts.elsewhere_domains.join(', ')}, which {plan.counts.elsewhere_domains.length === 1 ? 'isn’t a domain' : 'aren’t domains'} of this company here (left out). Once that domain is added to this company, look again to bring them.</p>}
              {plan.counts.to_add > 0 ? (
                <>
                  <ul className="gws-people small">
                    {plan.people.filter((p) => !p.here && !p.suspended && !p.elsewhere).slice(0, 50).map((p) => <li key={p.email}>{p.name} <span className="muted">· {p.email}{p.admin ? ' · admin' : ''}{p.job_title ? ` · ${p.job_title}` : ''}</span></li>)}
                    {plan.counts.to_add > 50 && <li className="muted">and {plan.counts.to_add - 50} more</li>}
                  </ul>
                  <p className="muted small" style={{ margin: 0 }}>Each gets an account at the same address with a made-up password, shown once below to pass on; they choose their own when they first sign in. Google administrators become administrators here.</p>
                  <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={add}>Add {plan.counts.to_add} {plan.counts.to_add === 1 ? 'person' : 'people'}</button>
                </>
              ) : !done && <p className="muted small" style={{ margin: 0 }}>Everyone at Google has an account here.</p>}
            </div>
          )}
          <div className="stack gws-bring" role="group" aria-label="Calendars, contacts and Drive">
            <h3 style={{ margin: 0 }}>Their calendars, contacts and Drive</h3>
            <p className="muted small" style={{ margin: 0 }}>Brings each person’s own Google calendars, contacts and the files they own in My Drive into their account here, one person after another in the background, after the company’s Google groups are made here with their members (Google Docs, Sheets and Slides as Word, Excel and PowerPoint files, in a <em>From Google</em> folder), with who each was shared with and the comments on it, and their Google forms with the responses they got and their Google Tasks lists and Google Keep notes. People already brought over from Google are skipped. The company’s shared drives come last, each as a shared drive here with the same members, then everyone’s Google Chat history (spaces as private channels, direct messages between colleagues). {g.mail ? 'Each person’s Gmail is copied into their mailbox here too (a few mailboxes at a time; the table below shows how far each has got).' : 'Mail isn’t set up on this server, so mail is left out; once it is, run this again and everyone’s Gmail is copied too.'}</p>
            <div className="row wrap">
              <button type="button" className="btn" disabled={busy || running} onClick={() => run(async () => { await post('/orgs/current/migration/google/bring', { again, anyway: true }); setG(await get('/orgs/current/migration/google')); })}>{running ? 'Bringing them over…' : 'Bring them over'}</button>
              {running && <button type="button" className="btn" disabled={busy || g.run.stopping} onClick={() => run(async () => { await post('/orgs/current/migration/google/stop', {}); setG(await get('/orgs/current/migration/google')); })}>{g.run.stopping ? 'Stopping…' : 'Stop'}</button>}
              {g.run && !running && <button type="button" className="btn" disabled={busy} onClick={report}>Download report (.csv)</button>}
              <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={again} disabled={running} onChange={(e) => setAgain(e.target.checked)} /> Include people already brought over (for what is new at Google since: files and task lists already here don’t come twice)</label>
            </div>
            {g.run && (
              <div className="stack" role="status" aria-label="Bringing everyone over">
                {(() => { const how = g.run.status !== 'running' && g.run.how; return how && <p style={{ margin: 0 }} aria-label="How the move went"><strong>{how.ok ? '✓ ' : ''}{how.text}</strong> <span className="muted small">{how.next}</span></p>; })()}
                <p style={{ margin: 0 }}><strong>{tried.filter((p) => p.status === 'done').length}</strong> of {tried.length} done{tried.some((p) => p.status === 'error') && <> · <strong className="error">{tried.filter((p) => p.status === 'error').length}</strong> couldn’t be read</>}{g.run.people.length > tried.length && <> · {g.run.people.length - tried.length} skipped ({g.run.retry ? 'not short' : 'already brought over'})</>}{running ? (g.run.stopping ? ' · stopping once this one is done…' : '') : endedLine(g.run)}</p>
                {running && <progress max={tried.length || 1} value={tried.filter((p) => p.status === 'done' || p.status === 'error').length} aria-label="People done" />}
                {g.run.error && <p className="error small" role="alert" style={{ margin: 0 }}>{g.run.error}</p>}
                {g.run.mail_error && <p className="error small" role="alert" style={{ margin: 0 }}>Mail wasn’t copied: {g.run.mail_error}</p>}
                <ul className="gws-people small">
                  {tried.map((p) => <li key={p.id}>{p.name} {p.status === 'error' ? <span className="error">· {p.error}{p.second_try && ' (tried twice)'}</span> : <span className="muted">· {p.status === 'done' ? `✓ ${[p.summary, p.mail === 'started' && 'mail importing'].filter(Boolean).join(' · ') || 'nothing new'}${p.carried ? ' (done before the restart)' : ''}${p.second_try ? ' (read on a second try)' : ''}${p.second_files ? ` (${p.second_files} more ${p.second_files === 1 ? 'file' : 'files'} came on a second try)` : ''}${p.mail_error ? ` · mail: ${p.mail_error}` : ''}${p.forms_error ? ` · forms: ${p.forms_error}` : ''}${p.tasks_error ? ` · tasks: ${p.tasks_error}` : ''}${p.keep_error ? ` · notes: ${p.keep_error}` : ''}` : p.status === 'running' ? `reading their ${STEP[p.step] || 'things'}…` : 'waiting'}</span>}</li>)}
                </ul>
                {g.run.drives_error && <p className="error small" role="alert" style={{ margin: 0 }}>{g.run.drives_error}</p>}
                {g.run.groups_error && <p className="error small" role="alert" style={{ margin: 0 }}>{g.run.groups_error}</p>}
                {g.run.rooms && <p style={{ margin: 0 }} aria-label="Rooms from Google"><strong>Meeting rooms</strong> <span className="muted small">· ✓ {g.run.rooms.rooms} {g.run.rooms.rooms === 1 ? 'room' : 'rooms'} ({g.run.rooms.created} new) (Admin → Rooms)</span></p>}
                {g.run.aliases > 0 && <p style={{ margin: 0 }} aria-label="Email addresses from Google"><strong>Other email addresses</strong> <span className="muted small">· ✓ {g.run.aliases} added as mail {g.run.aliases === 1 ? 'alias' : 'aliases'} (Admin → Email)</span></p>}
                {g.run.profiles > 0 && <p style={{ margin: 0 }} aria-label="Directory details from Google"><strong>Directory details</strong> <span className="muted small">· ✓ job title, department, phone or manager filled in for {g.run.profiles}</span></p>}
                {g.run.recovery > 0 && <p style={{ margin: 0 }} aria-label="Recovery addresses from Google"><strong>Recovery addresses</strong> <span className="muted small">· ✓ {g.run.recovery} {g.run.recovery === 1 ? 'person' : 'people'} can be emailed a link for a forgotten password, at the address they had for that at Google</span></p>}
                {g.run.photos > 0 && <p style={{ margin: 0 }} aria-label="Profile photos from Google"><strong>Profile photos</strong> <span className="muted small">· ✓ {g.run.photos} brought</span></p>}
                {g.run.groups && (
                  <p style={{ margin: 0 }} aria-label="Groups from Google"><strong>Groups</strong> <span className="muted small">· ✓ {g.run.groups.groups} {g.run.groups.groups === 1 ? 'group' : 'groups'} ({g.run.groups.created} new), {g.run.groups.members} {g.run.groups.members === 1 ? 'member' : 'members'} added{g.run.groups.addresses > 0 && `, ${g.run.groups.addresses} given ${g.run.groups.addresses === 1 ? 'its' : 'their'} email address`}{g.run.groups.left_out > 0 && ` · ${g.run.groups.left_out} ${g.run.groups.left_out === 1 ? 'address' : 'addresses'} with no account here left out`}</span></p>
                )}
                {g.run.attached > 0 && <p style={{ margin: 0 }} aria-label="Files attached to events"><strong>Files attached to events</strong> <span className="muted small">· ✓ {g.run.attached} Drive {g.run.attached === 1 ? 'file' : 'files'} attached to the same events here</span></p>}
                {g.run.shortcuts > 0 && <p style={{ margin: 0 }} aria-label="Drive shortcuts"><strong>Drive shortcuts</strong> <span className="muted small">· ✓ {g.run.shortcuts} made here, to the {g.run.shortcuts === 1 ? 'file it pointed' : 'files they pointed'} at</span></p>}
                {(() => { const lost = [...(g.run.people || []), ...(g.run.drives || [])].reduce((a, x) => a + (x.missing || 0), 0); return lost > 0 && <p style={{ margin: 0 }} aria-label="Still at Google"><strong>Still at Google</strong> <span className="muted small">· {lost} {lost === 1 ? 'file' : 'files'} didn’t come from Google in this run (Google wouldn’t give {lost === 1 ? 'it' : 'them'}, or there was no room here); everything else came. Bring what’s new since tries {lost === 1 ? 'it' : 'them'} again, and Download report (.csv) names {lost === 1 ? 'it' : 'them'}.</span></p>; })()}
                {g.run.verifying && <p style={{ margin: 0 }} className="muted small">Everything is brought; now counting what is at Google against what is here…</p>}
                {g.counting && <p style={{ margin: 0 }} className="muted small" role="status" aria-label="Counting against Google">Counting what is at Google against what is here: {g.counting.done} of {g.counting.total} {g.counting.total === 1 ? 'person' : 'people'} so far… {g.counting.stopping ? 'Stopping after the people it is on.' : <button type="button" className="btn" style={{ marginLeft: 6 }} onClick={() => post('/orgs/current/migration/google/verify/stop').then(() => get('/orgs/current/migration/google')).then(setG).catch(() => {})}>Stop counting</button>}</p>}
                {g.run.verified && <p style={{ margin: 0 }} aria-label="Verified against Google"><strong>Verified against Google</strong> <span className="muted small">· {g.run.verified.ok ? `✓ everything at Google is here (${g.run.verified.files[0]} files, ${g.run.verified.contacts[0]} contacts${g.run.verified.events ? `, ${g.run.verified.events[0]} events` : ''}${g.run.verified.tasks ? `, ${g.run.verified.tasks[0]} tasks` : ''}${g.run.verified.notes ? `, ${g.run.verified.notes[0]} notes` : ''}${g.run.verified.drive_files[1] ? `, ${g.run.verified.drive_files[0]} files in shared drives` : ''})` : `${g.run.verified.short.length} short of what ${g.run.verified.short.length === 1 ? 'it has' : 'they have'} at Google: ${g.run.verified.short.slice(0, 5).join('; ')}${g.run.verified.short.length > 5 ? '…' : ''}`}. Counted when the run finished (files, contacts, calendar events, tasks, notes, shared drives, groups, rooms and Chat conversations).{g.run.verified.reused > 0 && ` Only who was brought again was counted anew at Google; the other ${g.run.verified.reused} as counted before.`}</span></p>}
                {g.run.outside > 0 && <p style={{ margin: 0 }} aria-label="Shared outside the company"><strong>Shared outside the company</strong> <span className="muted small">· {g.run.outside} {g.run.outside === 1 ? 'file or folder was' : 'files and folders were'} shared with people outside the company or by link at Google; {g.run.outside === 1 ? 'it isn’t' : 'they aren’t'} shared outside here. The report lists {g.run.outside === 1 ? 'it' : 'them'}, to share again where still needed</span></p>}
                {g.run.links > 0 && <p style={{ margin: 0 }} aria-label="Links to Google files"><strong>Links to Google files</strong> <span className="muted small">· ✓ {g.run.links} in chat, events, notes and tasks now open the {g.run.links === 1 ? 'copy' : 'copies'} here</span></p>}
                {g.run.tasks_error && <p className="error small" role="alert" style={{ margin: 0 }}>{g.run.tasks_error}</p>}
                {(g.run.notes || []).map((n) => <p key={n} className="error small" role="alert" style={{ margin: 0 }}>{n}</p>)}
                {g.run.keep_error && <p className="error small" role="alert" style={{ margin: 0 }}>{g.run.keep_error}</p>}
                {g.run.forms_error && <p className="error small" role="alert" style={{ margin: 0 }}>{g.run.forms_error}</p>}
                {g.to_look && (
                  <div className="stack" role="group" aria-label="Still to look for" style={{ gap: 4 }}>
                    <p style={{ margin: 0 }}><strong>Still to look for</strong> <span className="muted small">· these weren’t looked for at Google yet. Add the scope shown to the service account’s domain-wide delegation in Google’s Admin console (Security → API controls), then Look again: just these, for just these people.</span></p>
                    <ul className="gws-people small">
                      {[['forms', 'Google Forms'], ['tasks', 'Google Tasks'], ['keep', 'Google Keep notes']].filter(([k]) => g.to_look[k]).map(([k, label]) => { const x = g.to_look[k]; return <li key={k}><strong>{label}</strong> · {x.count} {x.count === 1 ? 'person' : 'people'} ({x.names.join(', ')}{x.count > x.names.length ? '…' : ''}) <span className="muted">· scope: <code>{x.scope}</code></span></li>; })}
                    </ul>
                    <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} disabled={busy || running} onClick={() => run(async () => { await post('/orgs/current/migration/google/look-again', {}); setG(await get('/orgs/current/migration/google')); })}>Look again</button>
                  </div>
                )}
                {g.run.chat_error && <p className="error small" role="alert" style={{ margin: 0 }}>{g.run.chat_error}</p>}
                {g.run.chat && (
                  <p style={{ margin: 0 }} aria-label="Chat history from Google"><strong>Chat history</strong> <span className="muted small">· {g.run.chat.status === 'running' ? 'reading conversations… ' : '✓ '}{g.run.chat.spaces} {g.run.chat.spaces === 1 ? 'conversation' : 'conversations'}, {g.run.chat.messages} {g.run.chat.messages === 1 ? 'message' : 'messages'}{g.run.chat.reactions > 0 && `, ${g.run.chat.reactions} ${g.run.chat.reactions === 1 ? 'reaction' : 'reactions'}`}{g.run.chat.files > 0 && `, ${g.run.chat.files} ${g.run.chat.files === 1 ? 'file' : 'files'}`}{g.run.chat.skipped > 0 && ` · ${g.run.chat.skipped} already brought over${g.run.chat.updated > 0 ? ` (${g.run.chat.updated} with new messages)` : ''}`}{g.run.chat.joined > 0 && ` · ${g.run.chat.joined} ${g.run.chat.joined === 1 ? 'person' : 'people'} who joined since added`}{g.run.chat.left_out > 0 && ` · ${g.run.chat.left_out} direct ${g.run.chat.left_out === 1 ? 'conversation' : 'conversations'} with someone who has no account here left out`}{g.run.chat.second_spaces > 0 && ` · ${g.run.chat.second_spaces} more ${g.run.chat.second_spaces === 1 ? 'conversation' : 'conversations'} came on a second try`}{g.run.chat.refused > 0 && ` · ${g.run.chat.refused} ${g.run.chat.refused === 1 ? 'conversation' : 'conversations'} Google wouldn’t give: tried again on the next run`}</span></p>
                )}
                {g.run.drives?.length > 0 && (
                  <div className="stack" role="group" aria-label="Shared drives from Google" style={{ gap: 4 }}>
                    <p style={{ margin: 0 }}><strong>Shared drives</strong> <span className="muted small">· {g.run.drives.filter((d) => d.status === 'done' || d.status === 'skipped').length} of {g.run.drives.length} here</span></p>
                    <ul className="gws-people small">
                      {g.run.drives.map((d) => <li key={d.id}>{d.name} {d.status === 'error' ? <span className="error">· {d.error}</span> : <span className="muted">· {d.status === 'done' ? `✓ ${d.summary}${d.second_files ? ` (${d.second_files} more ${d.second_files === 1 ? 'file' : 'files'} came on a second try)` : ''}` : d.status === 'skipped' ? 'already brought over' : d.status === 'running' ? 'reading its files…' : 'waiting'}</span>}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
          {done && (
            <div className="stack" aria-label="Accounts made">
              <p style={{ margin: 0 }}><strong>{done.created}</strong> {done.created === 1 ? 'account' : 'accounts'} made. The passwords are shown only now:</p>
              {done.created > 0 && <ul className="gws-people small">{done.rows.filter((r) => r.created).slice(0, 50).map((r) => <li key={r.email}>{r.name} <span className="muted">· {r.email} ·</span> <code>{r.password}</code></li>)}</ul>}
              {done.created > 0 && <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={download}>Download sign-in details (CSV)</button>}
              {done.created > 0 && <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><span className="muted small">Or, instead of handing out passwords, give each person a link to choose their own:</span> <button type="button" className="btn" disabled={busy} onClick={() => run(async () => { setLinks(await post('/orgs/current/migration/signin-links', {})); })}>Make sign-in links instead</button></div>}
              {failed.length > 0 && <><p className="error small" style={{ margin: 0 }}>{failed.length} couldn’t be added:</p>
                <ul className="gws-people small">{failed.slice(0, 50).map((r) => <li key={r.line}>{r.email || r.name} <span className="muted">· {r.error}</span></li>)}</ul></>}
            </div>
          )}
        </>
      )}
      {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
    </section>
  );
}

export default function MigrationAdmin({ onActivity }) {
  const [data, setData] = useState(null);
  const [show, setShow] = useState('all');
  const [reminding, setReminding] = useState(null); // the note being written, or null
  const toast = useToast();
  useEffect(() => {
    let live = true;
    const load = () => get('/orgs/current/migration').then((d) => live && setData(d)).catch(() => live && setData({ people: [], counts: {} }));
    load();
    const t = setInterval(load, 15000); // imports carry on in the background
    return () => { live = false; clearInterval(t); };
  }, []);
  if (!data) return <p className="muted">Loading…</p>;
  const c = data.counts;
  const list = data.people.filter((p) => show === 'all' || (show === 'nothing' ? !p.mail && !p.data : p.mail?.status === show));
  return (
    <div className="stack">
      <section className="card stack" aria-labelledby="moving-h">
        <h2 id="moving-h">Moving here</h2>
        <p className="muted small" style={{ margin: 0 }}>How far each person has got bringing their mail and files over. People find the steps for Google, Microsoft 365 and Zoho in <strong>Settings → Move here from another service</strong>, and their mail in <strong>Mail → Import mail</strong>; you can bring an export in for someone with <strong>Users → ⋮ → Bring in their data…</strong>.</p>
        <div className="row wrap migration-counts" role="list" aria-label="So far">
          <span role="listitem"><strong>{c.mail_done}</strong> of {c.people} mail imported</span>
          <span role="listitem"><strong>{c.mail_running}</strong> importing now</span>
          <span role="listitem" className={c.mail_failed ? 'bad' : ''}><strong>{c.mail_failed}</strong> stopped</span>
          <span role="listitem"><strong>{c.data}</strong> brought in an export</span>
          <span role="listitem"><strong>{c.nothing}</strong> not started</span>
        </div>
        {c.nothing > 0 && <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setReminding('')}>Remind those who haven’t started ({c.nothing})</button>}
        <label className="field" style={{ maxWidth: 260 }}><span>Show</span>
          <select value={show} onChange={(e) => setShow(e.target.value)}>{SHOW.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      </section>
      <GoogleWorkspace onActivity={onActivity} />
      {!list.length ? <Empty icon="people" title="Nobody here" /> : (
        <div className="table-scroll">
          <table className="data-table migration-table" aria-label="People">
            <thead><tr><th scope="col">Person</th><th scope="col">Mail</th><th scope="col">Export brought in</th></tr></thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td><strong>{p.name}</strong><br /><span className="muted small">{p.email}</span></td>
                  <td>{!p.mail ? <span className="muted">Not started</span>
                    : p.mail.status === 'running' ? <>Importing from {p.mail.from}: {p.mail.copied + p.mail.skipped} of {p.mail.total || '…'}<progress max={p.mail.total || 1} value={p.mail.copied + p.mail.skipped} aria-label={`${p.name}: import progress`} /></>
                    : p.mail.status === 'done' ? <>✓ {p.mail.copied} from {p.mail.from}<br /><span className="muted small">{when(p.mail.finished_at)}</span></>
                    : <span className="error">Stopped ({p.mail.from}, {p.mail.copied} copied): {p.mail.error}</span>}</td>
                  <td>{p.data ? <>{p.data.from ? `From ${p.data.from}: ` : ''}{p.data.summary}<br /><span className="muted small">{when(p.data.at)}{p.data.by_admin ? ' · by an admin' : ''}</span></> : <span className="muted">None</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {reminding !== null && (
        <Modal title="Remind those who haven’t started" onClose={() => setReminding(null)} footer={<>
          <button type="button" className="btn" onClick={() => setReminding(null)}>Cancel</button>
          <button type="button" className="btn primary" onClick={async () => {
            try { const r = await post('/orgs/current/migration/remind', { message: reminding }); toast(`Reminded ${r.reminded} ${r.reminded === 1 ? 'person' : 'people'}`); setReminding(null); } catch (e) { toast(e.message, 'error'); }
          }}>Send reminder</button>
        </>}>
          <p className="small" style={{ marginTop: 0 }}>The {c.nothing} {c.nothing === 1 ? 'person' : 'people'} who haven’t imported mail or brought in an export get a notification (on their phones too, if they’ve turned that on) linking to the steps in Settings.</p>
          <label className="field"><span>A note from you (optional)</span><textarea rows={3} maxLength={300} value={reminding} onChange={(e) => setReminding(e.target.value)} placeholder="e.g. Please bring your mail over by Friday: the old accounts close next week." /></label>
        </Modal>
      )}
    </div>
  );
}
