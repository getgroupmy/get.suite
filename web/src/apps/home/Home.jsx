import { giveUpAfter } from '../../slowcore.js';
import { changedByWords } from '../changedby.js';
import { linkIcon } from '../tasks/listprint.js';
// Home: the day at a glance. Today's events, tasks due (and overdue), unread mail and chat, files you
// worked on lately and your pinned notes, each linking to where it lives. It updates as things change.
import { newNoteComments } from './notecomments.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { get, post, put, patch, del, onLive, formatDate } from '../../api.js';
import { savedText } from './savedtext.js';
import { whenText as remindWhen } from '../../components/schedule.jsx';
import Icon from '../../components/Icon.jsx';
import { SITE_COLOURS } from '../sites/sitetext.js';
import { Avatar, Menu, Modal, useToast } from '../../components/ui.jsx';
import { useAuth } from '../../App.jsx';
import { NeededBy } from '../drive/Approvals.jsx';
import { useMailStatus } from '../../mailStatus.js';
import { expandAll } from '../calendar/calmath.js';
import { dueLabel, localToday } from '../tasks/taskmath.js';
import { waitingOn, remindedSaying, waitedSaying } from './waitingon.js';
import { whoSaying } from '../drive/againcore.js';

const FILE_LINK = { doc: (f) => `/docs/${f.id}`, sheet: (f) => `/sheets/${f.id}`, slides: (f) => `/slides/${f.id}`, folder: (f) => `/drive/folder/${f.id}` };
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

import { placeText } from '../../components/workloc.js';
import { greeting } from './greeting.js';
import { Attendance, KeptChat } from '../../components/MeetHistory.jsx';
import { upcoming, addDays, sinceText } from './dates.js';
import Clap from '../../components/Clap.jsx';

/** "tomorrow", "Mon 16 Nov" for a YYYY-MM-DD. */
function dayText(d) {
  const t = new Date(`${d}T00:00:00`), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((t - today) / 864e5);
  return diff === 1 ? 'tomorrow' : t.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

/** "1 h 50 min", "45 min". */
const formatHours = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** Home's cards, by key, as the Customize window names them. */
/** Whether "Running late" fits an event now: timed, with someone else on it, from half an hour before until it ends. */
export const lateOk = (e, now) => !e.all_day && e.my_status !== 'no' && now >= e.start - 30 * 60e3 && now <= e.end
  && ((e.guests?.length || 0) > 0 || e.my_status != null); // guests on yours, or you're a guest
const SLOW_MS = 10000;
export const CARD_NAMES = { events: "Today's events", tasks: 'Tasks for today', unread: 'Unread', approvals: 'Waiting for your approval', out: "Who's out",
  signing: 'Waiting for your signature', apps: 'Company apps', recent: 'Recent files', notes: 'Pinned notes', dates: 'Birthdays and dates', touch: 'Keep in touch', office: 'In the office today', followups: 'Waiting for a reply', nudges: 'Not answered yet', people: 'People you email most', comments: 'Comments for you', suggestions: 'Suggestions to review', accessrequests: 'Access requests', saved: 'Saved in Chat', waitingopen: 'Waiting to be opened', askedofyou: 'Asked of you', reminders: 'Chat reminders', notereminders: 'Note reminders', notecomments: 'New note comments', meetings: 'Recent video meetings', sharedwithyou: 'Shared with you', writing: 'Writing this week', tasktime: 'Time this week', kudos: 'Thanks', daily: 'Today’s note', changed: 'Changed since you opened them', cameback: 'Came back to you', waitingon: 'Waiting on others' };
const DEFAULT_LAYOUT = { order: Object.keys(CARD_NAMES), hidden: [] };

export default function Home() {
  const { user, setUser } = useAuth();
  const [layout, setLayout] = useState(() => user.home_layout || DEFAULT_LAYOUT);
  const [customizing, setCustomizing] = useState(false);
  // Each card takes its place in your order (CSS order in the grid), or stays out when hidden.
  const cardProps = (key) => ({ style: { order: Math.max(0, layout.order.indexOf(key)) }, hidden: layout.hidden.includes(key), 'data-card': key });
  // Quick clicks make several changes: one save is sent at a time, always the latest, so an older one can't undo a newer move.
  const layoutSave = useRef({ busy: false, next: null });
  const saveLayout = async (next) => {
    setLayout(next);
    const q = layoutSave.current;
    q.next = next;
    if (q.busy) return;
    q.busy = true;
    while (q.next) {
      const send = q.next;
      q.next = null;
      try {
        const saved = await put('/users/me/home-layout', send.reset ? { reset: true } : { order: send.order, hidden: send.hidden });
        if (!q.next) { setLayout(saved); setUser?.({ ...user, home_layout: saved }); }
      } catch { /* kept here */ }
    }
    q.busy = false;
  };
  const navigate = useNavigate();
  const toast = useToast();
  const mail = useMailStatus();
  const [data, setData] = useState(null);
  const [fromGoogle, setFromGoogle] = useState(null); // what came over from Google for them, until they dismiss it
  const [homeSite, setHomeSite] = useState(null); // the company's home site (Sites), when an admin has picked one
  useEffect(() => { get('/sites/home').then(setHomeSite).catch(() => {}); }, []);
  useEffect(() => { get('/users/me/from-google').then((r) => setFromGoogle(r?.welcome || null)).catch(() => {}); }, []);
  const [slow, setSlow] = useState(false); // some part didn't answer in time and was left out
  const [failed, setFailed] = useState(false); // the first load went wrong: say so and offer to try again, rather than “Loading…” for good
  // Files someone else changed since you last opened them (everything you can open, not only the recent ones), asked for again whenever Home is.
  const [changed, setChanged] = useState([]);
  // Your files that someone you shared them with by name hasn't opened yet.
  const [waitingOpen, setWaitingOpen] = useState([]);
  const [askedOfMe, setAskedOfMe] = useState([]); // what colleagues asked you to look at and you haven't opened
  const loadAsked = useCallback(() => get('/files/asked-of-me').then((r) => setAskedOfMe(Array.isArray(r) ? r : [])).catch(() => {}), []);
  useEffect(() => { loadAsked(); }, [data, loadAsked]);
  const loadWaiting = useCallback(() => get('/files/waiting-open').then((r) => setWaitingOpen(Array.isArray(r) ? r : [])).catch(() => {}), []);
  useEffect(() => { loadWaiting(); }, [data, loadWaiting]);
  useEffect(() => { get('/files?view=search&q=&changed=1').then((r) => setChanged(Array.isArray(r) ? r : [])).catch(() => {}); }, [data]);
  const [meetOpen, setMeetOpen] = useState(null); // { m, what: 'people' | 'chat' }: a recent meeting's Who joined or chat
  // An access request answered here (as asked), as in Drive's Access requests; the card then refreshes.
  const answerAccess = async (a, yes) => {
    try {
      await post(`/files/access-requests/${a.id}`, { approve: yes });
      toast(yes ? `${a.user_name} can now ${a.role === 'editor' ? 'edit' : a.role === 'commenter' ? 'comment on' : 'view'} ${a.file_name}` : `Declined: ${a.user_name} is told`);
      load();
    } catch (e) { toast(e.message, 'error'); }
  };
  const load = useCallback(async () => {
    try {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const from = start.getTime(), to = from + 864e5 - 1;
    // Each part gets 10 seconds: one that never answers is left out (and said so) rather than holding all of Home on “Loading…”.
    let late = false;
    const safe = (p, empty) => giveUpAfter(p, SLOW_MS, empty, () => { late = true; });
    const [events, due, channels, recent, notes, unread, approvals, where, signing, away, apps, dates, touch, office, followups, nudges, people, comments, suggestions, accessRequests, saved, reminders, noteReminders, meetings, sharedNew, writing, taskTime, kudos, dailyNote, noteTemplates] = await Promise.all([
      safe(get(`/events?from=${from}&to=${to}`), []), safe(get(`/tasks/today?today=${localToday()}`), []),
      safe(get('/chat/channels'), { channels: [] }), safe(get('/files?view=recent'), []), safe(get('/notes'), []),
      mail?.enabled ? safe(get('/mail/unread'), null) : Promise.resolve(null), safe(get('/approvals?status=pending&order=pressing'), { waiting: [] }),
      safe(get(`/location?from=${localToday()}&to=${localToday()}`), { days: {} }), safe(get('/signatures?status=pending&order=pressing'), { waiting: [] }),
      safe(get(`/time-off/out?date=${localToday()}`), { out: [], holiday: null, waiting: 0 }),
      safe(get('/oauth/launcher'), []),
      safe(get(`/contacts/birthdays?from=${localToday()}&to=${addDays(localToday(), 13)}`), []),
      safe(get('/contacts/keep-in-touch'), []),
      safe(get(`/location/office?date=${localToday()}`), []),
      mail?.enabled ? safe(get('/mail/followups'), []) : Promise.resolve([]),
      mail?.enabled ? safe(get('/mail/nudges'), { items: [], total: 0 }) : Promise.resolve({ items: [], total: 0 }),
      mail?.enabled ? safe(get('/contacts/frequent'), []) : Promise.resolve([]),
      Promise.all([safe(get('/comments/for-me'), []), safe(get('/tasks/mentions'), []), safe(get('/notes/mentions'), [])]).then(([docs, tasks, notes]) => [...docs, ...tasks, ...notes].sort((x, y) => y.at - x.at)), // and task and note comments that mention you
      safe(get('/files/suggestions/for-me'), []),
      safe(get('/files/access-requests'), []),
      safe(get('/chat/saved'), []),
      safe(get('/chat/reminders'), []),
      safe(get('/notes?reminders=1'), []),
      safe(get('/meet'), []),
      safe(get('/files/shared-recently'), []),
      safe(get('/users/me/writing'), { count: 0, files: [] }),
      safe(get('/tasks/time/mine'), { minutes: 0, tasks: [] }),
      safe(get('/kudos?limit=5'), []),
      safe(get(`/notes/daily?date=${localToday()}`), null),
      safe(get('/notes/templates'), []),
    ]);
    setData({
      events: expandAll(events, from, to).filter((e) => e.my_status !== 'no'),
      due,
      chats: channels.channels.filter((c) => (c.muted ? c.mentions : c.unread) > 0).sort((a, b) => (b.last_at || 0) - (a.last_at || 0)),
      recent: (Array.isArray(recent) ? recent : []).filter((f) => f.kind !== 'folder').slice(0, 6),
      notes: notes.filter((n) => n.pinned).slice(0, 4),
      approvals: approvals.waiting,
      signing: signing.waiting,
      // What you asked others for and nobody has finished: the most pressing first, with how many there are in all.
      waitingon: waitingOn(approvals.requested, signing.sent, localToday(), user.id, Date.now(), away.out || []),
      waitingonTotal: (approvals.counts?.pending || 0) + (signing.counts?.pending || 0),
      // Rejected or declined, and not sent round again yet: the asker's to fix.
      cameback: [...(approvals.came_back || []).map((a) => ({ key: `a${a.id}`, letGo: `/approvals/${a.id}/let-go`, at: a.decided_at, name: a.file.name, to: FILE_LINK[a.file.kind]?.(a.file) || `/drive?preview=${a.file.id}`, said: (() => { const r = a.reviewers.find((x) => x.decision === 'rejected'); return `${r?.name || 'A reviewer'} rejected it${r?.comment ? `: “${r.comment}”` : ''}`; })() })),
        ...(signing.came_back || []).map((s) => ({ key: `s${s.id}`, letGo: `/signatures/${s.id}/let-go`, at: s.completed_at, name: s.title, to: s.pdf ? '/drive/signatures' : `/docs/${s.file_id}`, said: `${s.declined_by || 'A signer'} declined to sign${s.decline_reason ? `: “${s.decline_reason}”` : ''}` }))].sort((x, y) => (y.at || 0) - (x.at || 0)),
      where: where.days?.[localToday()] || null,
      unread: unread?.unseen ?? null,
      away,
      apps,
      dates: upcoming(dates, localToday()).slice(0, 6),
      touch: touch.slice(0, 5), touchMore: Math.max(0, touch.length - 5),
      office,
      followups: followups.slice(0, 6), followupsMore: Math.max(0, followups.length - 6),
      nudges: nudges.items, nudgesMore: Math.max(0, nudges.total - nudges.items.length),
      people: people.slice(0, 5),
      comments: comments.slice(0, 6), commentsMore: Math.max(0, comments.length - 6),
      suggestions: suggestions.slice(0, 6), suggestionsMore: Math.max(0, suggestions.length - 6),
      accessRequests: accessRequests.slice(0, 6), accessRequestsMore: Math.max(0, accessRequests.length - 6),
      saved: saved.slice(0, 5), savedMore: Math.max(0, saved.length - 5),
      reminders: reminders.slice(0, 5), remindersMore: Math.max(0, reminders.length - 5),
      // Notes with comments new to you (others' since you last opened the note), the most new first.
      noteComments: newNoteComments(notes).items, noteCommentsMore: newNoteComments(notes).more,
      noteReminders: noteReminders.filter((n) => n.remind_at).slice(0, 5), noteRemindersMore: Math.max(0, noteReminders.length - 5),
      // Video meetings used in the last week (yours, and ones you've been in), newest first.
      sharedNew: Array.isArray(sharedNew) ? sharedNew : [],
      writing, // Docs sprints in the last week
      taskTime, // time tracked on tasks in the last week
      kudos: Array.isArray(kudos) ? kudos : [], // the company's latest thanks
      // Today's note (Notes): shown when there is one, or when a template is chosen for it (to start it from here).
      daily: dailyNote || null, dailyTemplate: (Array.isArray(noteTemplates) ? noteTemplates : []).find((t) => t.daily)?.name || null,
      meetings: (Array.isArray(meetings) ? meetings : []).filter((m) => m.people > 0 || m.last_used >= Date.now() - 7 * 864e5).slice(0, 4),
    });
    setFailed(false); setSlow(late);
    } catch (e) { console.warn('Home could not load', e); setFailed(true); }
  }, [mail?.enabled]);
  useEffect(() => { if (mail) load(); }, [load, mail]);
  // Ticking a task off right here (with Undo).
  const tickOff = async (t) => {
    setData((d) => ({ ...d, due: d.due.filter((x) => x.id !== t.id) }));
    try {
      await patch(`/tasks/tasks/${t.id}`, { done: true, today: localToday() });
      toast(`“${t.title}” done`, 'info', { action: { label: 'Undo', onClick: () => patch(`/tasks/tasks/${t.id}`, { done: false }).then(load).catch(() => {}) } });
    } catch (e) { toast(e.message, 'error'); load(); }
  };
  useEffect(() => onLive((m) => {
    if (['mail-followups', 'events-changed', 'tasks-changed', 'message', 'chat-read', 'notes-changed', 'files-changed', 'mail-new', 'mail-unread', 'approvals-changed', 'signatures-changed', 'location-changed', 'comments-changed', 'access-requests', 'chat-saved', 'chat-reminders', 'kudos-changed', 'notes-changed', 'live-connected'].includes(m.type) || m.type === 'notification') load();
  }), [load]);
  useEffect(() => { document.title = 'Home'; return () => { document.title = 'Workspace'; }; }, []);

  const now = Date.now();
  const first = user.name.split(' ')[0];
  return (
    <div className="page home">
      <div className="home-hello">
        <button type="button" className="btn small home-customize" onClick={() => setCustomizing(true)}><Icon name="settings" size={16} /> Customize</button>
        <h1>{greeting()}, {first}</h1>
        <p className="muted" style={{ margin: 0 }}>{new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}{data?.where && ` · ${placeText(data.where)} today`}</p>
      </div>
      {data && slow && <div className="banner home-slow" role="status" style={{ margin: 0 }}><span className="grow">Some of Home took too long to load and is left out for now.</span><button type="button" className="btn small" onClick={load}>Try again</button></div>}
      {!data ? (failed ? <div className="banner" role="alert" style={{ margin: 0 }}><span className="grow">Home couldn’t load just now.</span><button type="button" className="btn small" onClick={load}>Try again</button></div> : <p className="muted">Loading…</p>) : (
        <div className="home-grid">
          {homeSite && (
            <section className="card home-card home-site" aria-label="The company’s site" style={{ '--site-colour': SITE_COLOURS[homeSite.theme] || SITE_COLOURS.blue }}>
              <h2><a href={homeSite.url}>{homeSite.name}</a></h2>
              {homeSite.pages.length > 1 && <ul className="home-site-pages">{homeSite.pages.slice(1).map((p) => <li key={p.url}><a href={p.url}>{p.title}</a></li>)}</ul>}
            </section>
          )}
          {fromGoogle && (() => {
            const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
            const items = [
              fromGoogle.events > 0 && { to: '/calendar', icon: 'calendar', text: `${n(fromGoogle.events, 'event', 'events')} in your Calendar` },
              fromGoogle.contacts > 0 && { to: '/contacts', icon: 'person', text: `${n(fromGoogle.contacts, 'contact', 'contacts')} in Contacts` },
              fromGoogle.files > 0 && { to: '/drive', icon: 'folder', text: `${n(fromGoogle.files, 'file', 'files')} in your Drive` },
              fromGoogle.forms > 0 && { to: '/forms', icon: 'doc', text: `${n(fromGoogle.forms, 'form', 'forms')} in Forms` },
            ].filter(Boolean);
            if (!items.length) return null;
            return (
              <section className="card home-card" aria-label="Your things from Google">
                <h2>👋 Your things from Google are here</h2>
                <p className="muted small" style={{ margin: 0 }}>Your company moved to Workspace, and brought your things with you:</p>
                <ul className="home-list">{items.map((x) => <li key={x.to}><Icon name={x.icon} size={16} /><Link className="grow home-item" to={x.to}>{x.text}</Link></li>)}</ul>
                <button type="button" className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => { setFromGoogle(null); post('/users/me/from-google/seen').catch(() => {}); }}>Got it</button>
              </section>
            );
          })()}
          <section className="card home-card" aria-label="Today's events" {...cardProps('events')}>
            <h2><Link to="/calendar"><Icon name="calendar" size={18} /> Today</Link></h2>
            {!data.events.length ? <p className="muted small">Nothing on your calendar today.</p> : (
              <ul className="home-list">
                {data.events.map((e) => {
                  const nowOn = !e.all_day && e.start <= now && now < e.end;
                  return (
                    <li key={`${e.id}:${e.start}`} className={e.end < now && !e.all_day ? 'past' : ''}>
                      <span className="home-dot" style={{ background: e.color || 'var(--accent)' }} />
                      <span className="home-when">{e.all_day ? 'All day' : time(e.start)}</span>
                      <button type="button" className="link-btn grow home-item" onClick={() => navigate('/calendar', { state: { openEvent: e } })}>{e.title}</button>
                      {nowOn && <span className="pill doing">Now</span>}
                      {e.meet_live?.length > 0 && <span className="meet-live small" title={e.meet_live.join(', ')}><span className="chat-live-dot" aria-hidden="true" /> {e.meet_live.length} in it</span>}
                      {e.meet_code && <a className="btn small" href={`/meet/${e.meet_code}`} target="_blank" rel="noreferrer" aria-label={`Join ${e.title}`}>Join</a>}
                      {lateOk(e, now) && <Menu align="right" trigger={(p) => <button type="button" className="btn small" aria-label={`Running late for ${e.title}`} title="Running late" {...p}>⏱ Late</button>}
                        items={[5, 10, 15, 30].map((n) => ({ label: `${n} minutes late`, onClick: async () => { try { await post(`/events/${e.id}/late`, { minutes: n, at: e.start }); toast(`Everyone on “${e.title}” knows you’re running ${n} minutes late`); } catch (err) { toast(err.message, 'error'); } } }))} />}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section className="card home-card" aria-label="Tasks for today" {...cardProps('tasks')}>
            <h2><Link to="/tasks/myday"><Icon name="check" size={18} /> Tasks for today</Link></h2>
            {!data.due.length ? <p className="muted small">Nothing in My Day or due today. 🎉</p> : (
              <ul className="home-list">
                {data.due.slice(0, 8).map((t) => {
                  const d = t.due ? dueLabel(t.due, new Date(), t.due_time) : null;
                  return (
                    <li key={t.id}>
                      <input type="checkbox" aria-label={`Done: ${t.title}`} onChange={() => tickOff(t)} />
                      <Link className="grow home-item" to={`/tasks/${t.list_id}?task=${t.id}`}>{t.my_day && <span className="home-sun" title="In My Day" aria-label="In My Day">☀ </span>}{t.title}</Link>
                      {t.link_url && <Link to={t.link_url} className="home-task-about" aria-label={`Open ${t.link_label || 'what it is about'}`} title={`Open ${t.link_label || 'what it is about'}`}>{linkIcon(t.link_url)}</Link>}
                      {t.comments_new > 0 && <span className="small nowrap home-task-new" title={`${t.comments_new} new comment${t.comments_new === 1 ? '' : 's'}`}>💬 {t.comments_new} new</span>}
                      {d && <span className={`pill due ${d.tone}`}>{d.text}</span>}
                    </li>
                  );
                })}
                {data.due.length > 8 && <li className="muted small">and {data.due.length - 8} more</li>}
              </ul>
            )}
          </section>
          <section className="card home-card" aria-label="Unread" {...cardProps('unread')}>
            <h2><Icon name="bell" size={18} /> Unread</h2>
            <ul className="home-list">
              {mail?.enabled && <li><Icon name="mail" size={16} /><Link className="grow home-item" to="/mail">{data.unread ? `${data.unread} unread ${data.unread === 1 ? 'email' : 'emails'}` : 'No unread email'}</Link></li>}
              {!data.chats.length && <li className="muted small">No unread chat messages.</li>}
              {data.chats.slice(0, 6).map((c) => (
                <li key={c.id}><Icon name="chat" size={16} /><Link className="grow home-item" to={`/chat/${c.id}`}>{c.dm_key ? c.dm_name || 'Notes to self' : `#${c.name}`}</Link>
                  <span className="count">{c.muted ? c.mentions : c.unread}</span></li>
              ))}
            </ul>
          </section>
          {data.approvals.length > 0 && (
            <section className="card home-card" aria-label="Waiting for your approval" {...cardProps('approvals')}>
              <h2><Link to="/drive/approvals"><Icon name="check" size={18} /> Waiting for your approval</Link></h2>
              <ul className="home-list">
                {data.approvals.slice(0, 6).map((a) => (
                  <li key={a.id}><Icon name={{ doc: 'doc', sheet: 'sheet', slides: 'slides' }[a.file.kind] || 'file'} size={16} />
                    <Link className="grow home-item" to={FILE_LINK[a.file.kind]?.(a.file) || `/drive?preview=${a.file.id}`}>{a.file.name}</Link>
                    <span className="muted small nowrap">{a.requested_by?.name}<NeededBy approval={{ ...a, status: 'pending' }} short />{!a.due && waitedSaying(a.created_at) && ` · ${waitedSaying(a.created_at)}`}</span></li>
                ))}
              </ul>
              {/* Six are shown, the soonest needed first: the rest are counted, with the way to them. */}
              {data.approvals.length > 6 && <p className="muted small home-more" style={{ margin: '6px 0 0' }}>and {data.approvals.length - 6} more in <Link to="/drive/approvals">Approvals</Link></p>}
            </section>
          )}
          {data.comments.length > 0 && (
            <section className="card home-card" aria-label="Comments for you" {...cardProps('comments')}>
              <h2><Icon name="chat" size={18} /> Comments for you</h2>
              <ul className="home-list">
                {data.comments.map((c) => (
                  <li key={c.thread_id}><Icon name={{ doc: 'doc', sheet: 'sheet', slides: 'slides', task: 'check', note: 'note' }[c.file.kind] || 'file'} size={16} />
                    <Link className="grow home-item" to={c.link} title={c.body}><strong>{c.file.name}</strong> <span className="muted">· {c.author_name || 'Someone'}{c.assigned ? ' assigned you' : ''}: {c.body.length > 80 ? `${c.body.slice(0, 80)}…` : c.body}</span></Link>
                    <span className="muted small nowrap">{formatDate(c.at)}</span>
                    {/* a task's or note's: read without opening it (a document's thread stays until it's answered or resolved) */}
                    {(c.task_id || c.note_id) && (
                      <button type="button" className="icon-btn" aria-label={`Mark as read: ${c.file.name}`} title="Mark as read"
                        onClick={async () => {
                          await get(c.task_id ? `/tasks/tasks/${c.task_id}/comments` : `/notes/${c.note_id}/comments`).catch(() => {});
                          const done = (x) => (c.task_id ? x.task_id === c.task_id : x.note_id === c.note_id); // (reading one reads all of that task's or note's)
                          setData((d) => ({ ...d, comments: d.comments.filter((x) => !done(x)) }));
                        }}><Icon name="check" size={16} /></button>
                    )}</li>
                ))}
                {data.commentsMore > 0 && <li className="muted small">and {data.commentsMore} more</li>}
              </ul>
            </section>
          )}
          {data.accessRequests.length > 0 && (
            <section className="card home-card" aria-label="Access requests" {...cardProps('accessrequests')}>
              <h2><Link to="/drive?requests=1">🔑 Access requests</Link></h2>
              <ul className="home-list">
                {data.accessRequests.map((a) => (
                  <li key={a.id}><Avatar name={a.user_name} userId={a.user_id} size={20} />
                    <Link className="grow home-item" to="/drive?requests=1"><strong>{a.user_name}</strong> <span className="muted">asks {a.longer ? 'to keep' : `to ${a.role === 'editor' ? 'edit' : a.role === 'commenter' ? 'comment on' : 'view'}`} {a.file_name}{a.longer ? ' longer' : ''}{a.has && !a.longer ? ` (can ${a.has === 'commenter' ? 'comment' : 'view'} now)` : ''}</span></Link>
                    {!a.longer && <span className="row nowrap">
                      <button type="button" className="btn small primary" aria-label={`Share ${a.file_name} with ${a.user_name}`} onClick={() => answerAccess(a, true)}>Share</button>
                      <button type="button" className="btn small" aria-label={`Decline ${a.user_name}’s request`} onClick={() => answerAccess(a, false)}>Decline</button>
                    </span>}
                    <span className="muted small nowrap">{formatDate(a.created_at)}</span></li>
                ))}
                {data.accessRequestsMore > 0 && <li className="muted small">and {data.accessRequestsMore} more</li>}
              </ul>
            </section>
          )}
          {data.suggestions.length > 0 && (
            <section className="card home-card" aria-label="Suggestions to review" {...cardProps('suggestions')}>
              <h2>💡 Suggestions to review</h2>
              <ul className="home-list">
                {data.suggestions.map((sg) => (
                  <li key={sg.file.id}><Icon name="doc" size={16} />
                    <Link className="grow home-item" to={sg.link}><strong>{sg.file.name}</strong> <span className="muted">· {sg.count} suggestion{sg.count === 1 ? '' : 's'} from {sg.from.length > 2 ? `${sg.from.slice(0, 2).join(', ')} and ${sg.from.length - 2} more` : sg.from.join(' and ')}</span></Link>
                    <span className="muted small nowrap">{formatDate(sg.at)}</span></li>
                ))}
                {data.suggestionsMore > 0 && <li className="muted small">and {data.suggestionsMore} more</li>}
              </ul>
            </section>
          )}
          {(data.away.out.length > 0 || data.away.holiday || data.away.waiting > 0) && (
            <section className="card home-card" aria-label="Who's out" {...cardProps('out')}>
              <h2><Link to="/calendar?timeoff=1">🏖 Who's out</Link></h2>
              <ul className="home-list">
                {data.away.waiting > 0 && <li><Link className="grow home-item" to="/calendar?timeoff=1"><strong>{data.away.waiting} time-off request{data.away.waiting === 1 ? '' : 's'} waiting for your answer</strong></Link></li>}
                {data.away.out.map((p) => (
                  <li key={p.user_id}><Avatar name={p.name} userId={p.user_id} size={20} /><span className="grow home-item">{p.name}</span>
                    <span className="muted small nowrap" title={p.vacation_reply ? 'Their vacation reply is on' : undefined}>{p.half ? `${p.half === 'am' ? 'morning' : 'afternoon'} off` : p.back ? `back ${dayText(p.back)}` : p.until ? `out until ${dayText(p.until)}` : 'away'}</span></li>
                ))}
                {data.away.out.length === 0 && data.away.waiting === 0 && <li className="muted small">Everyone's in today.</li>}
                {data.away.holiday && <li className="small">🏳 {data.away.holiday.date === localToday() ? 'Today' : dayText(data.away.holiday.date)}: {data.away.holiday.name}</li>}
              </ul>
            </section>
          )}
          {data.cameback?.length > 0 && (
            <section className="card home-card" aria-label="Came back to you" {...cardProps('cameback')}>
              <h2><Icon name="refresh" size={18} /> Came back to you</h2>
              <ul className="home-list">
                {data.cameback.slice(0, 6).map((c) => (
                  <li key={c.key} className="home-cameback"><span className="grow home-cameback-text"><Link className="home-item" to={c.to}>{c.name}</Link>
                    <span className="muted small">{c.said}</span></span>
                    <button type="button" className="icon-btn" title="Leave it as it is: take it off this list (nobody is told)" aria-label={`Leave ${c.name} as it is`} onClick={async () => {
                      try { await post(c.letGo); load(); toast(`“${c.name}” left as it is`, 'info', { action: { label: 'Undo', onClick: () => post(c.letGo, { undo: true }).then(load).catch(() => {}) } }); }
                      catch (e) { toast(e.message, 'error'); }
                    }}><Icon name="close" size={16} /></button></li>
                ))}
              </ul>
              {data.cameback.length > 6 && <p className="muted small" style={{ margin: '6px 0 0' }}>and {data.cameback.length - 6} more in <Link to="/drive/approvals">Approvals</Link> and <Link to="/drive/signatures">Signatures</Link></p>}
            </section>
          )}
          {data.waitingon?.length > 0 && (
            <section className="card home-card" aria-label="Waiting on others" {...cardProps('waitingon')}>
              <h2><Icon name="clock" size={18} /> <span className="grow">Waiting on others</span>
                <button type="button" className="link-btn small" title="Remind everyone still to approve or sign (reviewers once a day, signers once an hour)" aria-label="Remind everyone you are waiting on" onClick={async () => {
                  try {
                    const [a, s] = await Promise.all([post('/approvals/remind-all'), post('/signatures/remind-all')]);
                    toast(remindedSaying(a, s));
                    load();
                  } catch (e) { toast(e.message, 'error'); }
                }}>Remind all</button></h2>
              <ul className="home-list">
                {data.waitingon.slice(0, 6).map((w) => (
                  <li key={w.key} className="home-cameback"><span className="grow home-cameback-text">
                    <Link className="home-item" to={w.kind === 'signature' && w.pdf ? '/drive/signatures' : FILE_LINK[w.file.kind]?.(w.file) || `/drive?preview=${w.file.id}`}>{w.name}</Link>
                    <span className="muted small">{w.who}<NeededBy approval={{ status: 'pending', due: w.due }} short />{!w.due && waitedSaying(w.at) && ` · ${waitedSaying(w.at)}`}{w.away && <span className="home-away"> · {w.away}</span>}</span></span>
                    {/* One line's own reminder, within the same limits as Remind all; once it has gone the line says so instead. */}
                    {w.remindable && <button type="button" className="link-btn small nowrap" aria-label={`Remind about ${w.name}`} onClick={async () => {
                      try {
                        const r = await post(`/${w.kind === 'approval' ? 'approvals' : 'signatures'}/${w.id}/remind`);
                        const names = w.kind === 'approval' ? r.reminded : r.names || [];
                        toast(names.length ? `Reminded ${whoSaying(names)}` : 'Nobody else to remind');
                        load();
                      } catch (e) { toast(e.message, 'error'); }
                    }}>Remind</button>}
                    {!w.remindable && w.remindedAt && <span className="muted small nowrap home-reminded">reminded {w.kind === 'approval' ? 'today' : new Date(w.remindedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>}</li>
                ))}
              </ul>
              {Math.max(data.waitingonTotal, data.waitingon.length) > 6 && <p className="muted small" style={{ margin: '6px 0 0' }}>and {Math.max(data.waitingonTotal, data.waitingon.length) - 6} more in <Link to="/drive/approvals">Approvals</Link> and <Link to="/drive/signatures">Signatures</Link></p>}
            </section>
          )}
          {data.signing?.length > 0 && (
            <section className="card home-card" aria-label="Waiting for your signature" {...cardProps('signing')}>
              <h2><Link to="/drive/signatures">✍️ Waiting for your signature</Link></h2>
              <ul className="home-list">
                {data.signing.slice(0, 6).map((s) => (
                  <li key={s.id}><Icon name="doc" size={16} />
                    <a className="grow home-item" href={s.link}>{s.title}</a>
                    <span className="muted small nowrap">{s.requested_by?.name}<NeededBy approval={s} short />{!s.due && waitedSaying(s.created_at) && ` · ${waitedSaying(s.created_at)}`}</span></li>
                ))}
              </ul>
              {data.signing.length > 6 && <p className="muted small home-more" style={{ margin: '6px 0 0' }}>and {data.signing.length - 6} more in <Link to="/drive/signatures">Signatures</Link></p>}
            </section>
          )}
          {data.apps.length > 0 && (
            <section className="card home-card" aria-label="Company apps" {...cardProps('apps')}>
              <h2><Icon name="apps" size={18} /> Company apps</h2>
              <ul className="home-apps">
                {data.apps.map((a) => (
                  <li key={a.id}><a href={a.url} target="_blank" rel="noopener noreferrer" title={`Open ${a.name} (you sign in with Workspace)`}>
                    <span className="home-app-icon" aria-hidden="true">{a.name.trim()[0]?.toUpperCase()}</span><span className="ellipsis">{a.name}</span></a></li>
                ))}
              </ul>
            </section>
          )}
          <section className="card home-card" aria-label="Recent files" {...cardProps('recent')}>
            <h2><Link to="/drive/recent"><Icon name="folder" size={18} /> Recent files</Link></h2>
            {!data.recent.length ? <p className="muted small">Files you open or change show up here.</p> : (
              <ul className="home-list">
                {data.recent.map((f) => (
                  <li key={f.id}><Icon name={{ doc: 'doc', sheet: 'sheet', slides: 'slides' }[f.kind] || 'file'} size={16} />
                    <Link className="grow home-item ellipsis" to={FILE_LINK[f.kind]?.(f) || '/drive/recent'}>{f.name}{f.parent_name && <span className="muted small"> · in {f.parent_name}</span>}</Link>{f.changed_since_seen && <span className="changed-pill" title={`${changedByWords(f)} changed this since you last opened it`}>Changed<span className="sr-only"> by {changedByWords(f)} since you last opened it</span></span>}<span className="muted small nowrap">{formatDate(f.updated_at)}</span></li>
                ))}
              </ul>
            )}
          </section>
          {waitingOpen.length > 0 && (
            <section className="card home-card" aria-label="Waiting to be opened" {...cardProps('waitingopen')}>
              <h2><Link className="grow" to="/drive/sharedbyme?waiting=1"><Icon name="people" size={18} /> Waiting to be opened</Link>
                {waitingOpen.filter((f) => !f.reminded_today).length > 1 && (
                  <button type="button" className="link-btn small" title="Send a reminder about each of them" onClick={async () => {
                    try {
                      const r = await post('/files/remind-unopened', { all: true });
                      toast(r.people ? `Reminded ${r.people === 1 ? '1 person' : `${r.people} people`} about ${r.files === 1 ? '1 file' : `${r.files} files`}` : 'Already reminded today');
                      loadWaiting();
                    } catch (e) { toast(e.message, 'error'); }
                  }}>Remind all</button>
                )}</h2>
              <ul className="home-list">
                {waitingOpen.slice(0, 6).map((f) => (
                  <li key={f.id}><Icon name={{ doc: 'doc', sheet: 'sheet', slides: 'slides' }[f.kind] || 'file'} size={16} />
                    {/* the name and who; under it, when they were last reminded and when the file reminds by itself (a line of its own, so neither squeezes the names) */}
                    <span className="grow home-waiting-col">
                      <Link className="home-item home-waiting-item" title={`${f.name} · not opened by ${f.not_opened_by.join(', ')}`} to={FILE_LINK[f.kind]?.(f) || `/drive?preview=${f.id}`}>{/* a long name gives way first, so who hasn't opened it stays in view */}<span className="ellipsis home-waiting-name">{f.name}</span><span className="muted small home-waiting-who"><span className="home-waiting-dot"> · </span>not opened by {f.not_opened_by.length === 1 ? f.not_opened_by[0] : `${f.not_opened_by.length} people`}</span></Link>
                      {(f.remind_at || f.reminded_today || f.reminded_at) && <span className="muted small ellipsis home-status">
                        {f.reminded_today && <span className="nowrap home-reminded-today">reminded today{f.reminded_auto ? ', by itself' : ''}</span>}
                        {!f.reminded_today && f.reminded_at && <span className="muted small nowrap home-reminded" title={f.reminded_auto ? 'The file’s automatic reminder went out then' : 'You last reminded them then'}>reminded {new Date(f.reminded_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}{f.reminded_auto ? ', by itself' : ''}</span>}
                        {(f.reminded_today || f.reminded_at) && f.remind_at && ' · '}
                        {f.remind_at && <span className="muted small nowrap home-remind-at" title="The automatic reminder goes out then">{f.remind_at <= Date.now() ? 'reminds within the hour' : `reminds ${new Date(f.remind_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`}</span>}
                      </span>}
                    </span>
                    {!f.reminded_today && (
                      <button type="button" className="link-btn small" aria-label={`Remind who hasn’t opened ${f.name}`} onClick={async () => {
                        try {
                          const r = await post(`/files/${f.id}/remind-unopened`, {});
                          toast(r.reminded.length ? `Reminded ${r.reminded.length === 1 ? r.reminded[0] : `${r.reminded.length} people`}` : 'Already reminded today');
                          loadWaiting();
                        } catch (e) { toast(e.message, 'error'); }
                      }}>Remind</button>
                    )}</li>
                ))}
                {waitingOpen.length > 6 && <li className="small"><Link to="/drive/sharedbyme?waiting=1">and {waitingOpen.length - 6} more</Link></li>}
              </ul>
            </section>
          )}
          {askedOfMe.length > 0 && (
            <section className="card home-card" aria-label="Asked of you" {...cardProps('askedofyou')}>
              <h2><Link to="/drive/shared?asked=1"><Icon name="bell" size={18} /> Asked of you</Link></h2>
              <ul className="home-list">
                {askedOfMe.slice(0, 6).map((f) => (
                  <li key={f.id}><Icon name={{ doc: 'doc', sheet: 'sheet', slides: 'slides' }[f.kind] || 'file'} size={16} />
                    <span className="grow home-waiting-col"><Link className="home-item home-waiting-item" title={`${f.name} · ${f.asked_by} asks you to look at it${f.asked_note ? `: “${f.asked_note}”` : ''}`} to={FILE_LINK[f.kind]?.(f) || `/drive?preview=${f.id}`}><span className="ellipsis home-waiting-name">{f.name}</span><span className="muted small home-waiting-who home-asked-who"><span className="home-waiting-dot"> · </span>{f.asked_by} asks you to look at it{f.asked_note ? `: “${f.asked_note}”` : ''}</span></Link></span>
                    <span className="muted small nowrap">{formatDate(f.asked_at)}</span>
                    <button type="button" className="icon-btn" title="Not now: take it off this list (they aren’t told)" aria-label={`Not now: ${f.name}`} onClick={async () => {
                      try { await del(`/files/${f.id}/asked`); loadAsked(); } catch (e) { toast(e.message, 'error'); }
                    }}><Icon name="close" size={16} /></button></li>
                ))}
                {askedOfMe.length > 6 && <li className="small"><Link to="/drive/shared?asked=1">and {askedOfMe.length - 6} more</Link></li>}
              </ul>
            </section>
          )}
          {changed.length > 0 && (
            <section className="card home-card" aria-label="Changed since you opened them" {...cardProps('changed')}>
              <h2><Link to="/drive/search?q=&changed=1"><Icon name="clock" size={18} /> Changed since you opened them</Link></h2>
              <ul className="home-list">
                {changed.slice(0, 6).map((f) => (
                  <li key={f.id}><Icon name={{ doc: 'doc', sheet: 'sheet', slides: 'slides' }[f.kind] || 'file'} size={16} />
                    <Link className="grow home-item ellipsis" to={FILE_LINK[f.kind]?.(f) || `/drive?preview=${f.id}`}>{f.name}<span className="muted small"> · {changedByWords(f)}</span></Link><span className="muted small nowrap">{formatDate(f.updated_at)}</span>
                    <button type="button" className="icon-btn" aria-label={`Mark ${f.name} as seen`} title="Mark as seen, without opening it" onClick={async () => {
                      try { await post(`/files/${f.id}/mark-seen`, {}); setChanged((l) => l.filter((x) => x.id !== f.id)); load(); } catch (e) { toast(e.message, 'error'); }
                    }}><Icon name="check" size={16} /></button></li>
                ))}
                {changed.length > 6 && <li className="muted small">and {changed.length - 6} more</li>}
              </ul>
              <button type="button" className="btn small" title="Stop marking them as changed, without opening them" onClick={async () => {
                try { await post('/files/mark-seen', { ids: changed.slice(0, 500).map((f) => f.id) }); setChanged([]); load(); } catch (e) { toast(e.message, 'error'); }
              }}>Mark all as seen</button>
            </section>
          )}
          {data.sharedNew.length > 0 && (
            <section className="card home-card" aria-label="Shared with you" {...cardProps('sharedwithyou')}>
              <h2><Link to="/drive/shared"><Icon name="share" size={18} /> Shared with you</Link></h2>
              <ul className="home-list">
                {data.sharedNew.map((f) => (
                  <li key={f.id}><Icon name={f.kind === 'folder' ? 'folder' : { doc: 'doc', sheet: 'sheet', slides: 'slides' }[f.kind] || 'file'} size={16} />
                    <span className="grow" style={{ minWidth: 0 }}><Link className="home-item ellipsis" style={{ display: 'block' }} to={FILE_LINK[f.kind]?.(f) || '/drive/shared'}>{f.name}</Link>
                      <span className="muted small">{f.by_name ? `${f.by_name} · ` : ''}{f.role === 'editor' ? 'can edit' : f.role === 'commenter' ? 'can comment' : 'can view'}</span></span>
                    {f.asked_by ? <span className="changed-pill asked-pill" title={`${f.asked_by} asks you to look at this`}>Asked<span className="sr-only">: {f.asked_by} asks you to look at this</span></span>
                      : f.unopened && <span className="changed-pill new-pill" title="You haven’t opened this since it was shared with you">New<span className="sr-only">: not opened yet</span></span>}
                    <span className="muted small nowrap">{formatDate(f.shared_at)}</span></li>
                ))}
              </ul>
            </section>
          )}
          {data.dates.length > 0 && (
            <section className="card home-card" aria-label="Birthdays and dates" {...cardProps('dates')}>
              <h2><Link to="/contacts"><span aria-hidden="true">🎂</span> Birthdays and dates</Link></h2>
              <ul className="home-list home-dates">
                {data.dates.map((b) => (
                  <li key={b.key} className={b.today ? 'today' : ''}>
                    <span className={`nowrap small ${b.today ? 'home-date-today' : 'muted'}`}>{b.when}</span>
                    <span className="grow ellipsis"><strong>{b.name}</strong> <span className="muted small">{b.what}</span></span>
                    {b.email && mail?.enabled && <button type="button" className="btn small" aria-label={`Email ${b.name}`} title={`Write to ${b.email}`} onClick={() => navigate(`/mail?compose=${encodeURIComponent(b.email)}`)}>✉ Email</button>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.office.length > 0 && (
            <section className="card home-card" aria-label="In the office today" {...cardProps('office')}>
              <h2><Link to="/contacts?tab=dir"><span aria-hidden="true">🏢</span> In the office today</Link></h2>
              <p className="muted small" style={{ margin: '0 0 8px' }}>{data.where?.place === 'office' ? `You’ll see ${data.office.length === 1 ? 'one colleague' : `${data.office.length} colleagues`} there.` : `${data.office.length === 1 ? 'One colleague is' : `${data.office.length} colleagues are`} in today.`}</p>
              <ul className="home-office" aria-label="Colleagues in the office">
                {data.office.slice(0, 12).map((u) => <li key={u.id} title={u.name}><Avatar name={u.name} userId={u.id} size={28} /><span className="ellipsis small">{u.name}</span></li>)}
              </ul>
              {data.office.length > 12 && <Link className="small" to="/contacts?tab=dir">and {data.office.length - 12} more</Link>}
            </section>
          )}
          {data.touch.length > 0 && (
            <section className="card home-card" aria-label="Keep in touch" {...cardProps('touch')}>
              <h2><Link to="/contacts?tab=touch"><span aria-hidden="true">🤝</span> Keep in touch</Link></h2>
              <ul className="home-list">
                {data.touch.map((c) => (
                  <li key={c.id}>
                    <span className="grow ellipsis"><strong>{c.name}</strong> <span className="muted small">last in touch {sinceText(c.last_contact)}</span></span>
                    {c.email && mail?.enabled && <button type="button" className="btn small" aria-label={`Email ${c.name}`} onClick={() => navigate(`/mail?compose=${encodeURIComponent(c.email)}`)}>✉ Email</button>}
                    <button type="button" className="btn small" aria-label={`In touch with ${c.name}`} title="You've talked another way: start the clock again"
                      onClick={async () => { try { await post(`/contacts/${c.id}/contacted`, {}); load(); } catch (e) { toast(e.message, 'error'); } }}>✓</button>
                  </li>
                ))}
              </ul>
              {data.touchMore > 0 && <Link className="small" to="/contacts?tab=touch">and {data.touchMore} more</Link>}
            </section>
          )}
          {data.saved.length > 0 && (
            <section className="card home-card" aria-label="Saved in Chat" {...cardProps('saved')}>
              <h2><Link to="/chat?saved=1"><span aria-hidden="true">🔖</span> Saved in Chat</Link></h2>
              <ul className="home-list">
                {data.saved.map((x) => {
                  const text = savedText(x);
                  return (
                    <li key={x.message_id}>
                      <Link className="grow ellipsis" to={`/chat/${x.channel_id}?msg=${x.parent_id || x.message_id}${x.parent_id ? `&thread=${x.parent_id}` : ''}`} title={text}>
                        <strong>{x.author || 'Someone'}</strong> <span className="muted small">{x.dm ? 'direct message' : `#${x.channel}`}</span> {text}
                      </Link>
                      <button type="button" className="btn small" aria-label={`Done with: ${text.slice(0, 40)}`} title="Done with it: take it off Saved"
                        onClick={async () => { try { await put(`/chat/messages/${x.message_id}/saved`, { saved: false }); load(); } catch (e) { toast(e.message, 'error'); } }}>✓</button>
                    </li>
                  );
                })}
              </ul>
              {data.savedMore > 0 && <Link className="small" to="/chat?saved=1">and {data.savedMore} more</Link>}
            </section>
          )}
          {data.meetings.length > 0 && (
            <section className="card home-card" aria-label="Recent video meetings" {...cardProps('meetings')}>
              <h2><Link to="/meet"><span aria-hidden="true">📹</span> Recent video meetings</Link></h2>
              <ul className="home-list">
                {data.meetings.map((m) => (
                  <li key={m.code}>
                    <span className="grow ellipsis" title={m.title || m.code}>{m.title || m.code}
                      <span className="muted small"> · {m.people > 0 ? <span className="meet-live">● {m.people} in it</span> : formatDate(m.last_used)}</span></span>
                    {m.chat_count > 0 && <button type="button" className="btn small" aria-label={`Chat from ${m.title || m.code}`} onClick={() => setMeetOpen({ m, what: 'chat' })}>💬 {m.chat_count}</button>}
                    <button type="button" className="btn small" aria-label={`Who joined ${m.title || m.code}`} onClick={() => setMeetOpen({ m, what: 'people' })}>👥</button>
                    <a className="btn small primary" href={`/meet/${m.code}`} target="_blank" rel="noreferrer" aria-label={`Join ${m.title || m.code}`}>Join</a>
                  </li>
                ))}
              </ul>
              {meetOpen?.what === 'people' && <Attendance meeting={meetOpen.m} onClose={() => setMeetOpen(null)} />}
              {meetOpen?.what === 'chat' && <KeptChat meeting={meetOpen.m} onClose={() => setMeetOpen(null)} onDeleted={() => load()} />}
            </section>
          )}
          {data.noteComments.length > 0 && (
            <section className="card home-card" aria-label="New note comments" {...cardProps('notecomments')}>
              <h2><Link to="/notes"><span aria-hidden="true">💬</span> New note comments</Link></h2>
              <ul className="home-list">
                {data.noteComments.map((n) => {
                  const text = n.title || (n.body || '').split('\n')[0] || (n.items?.[0]?.text) || 'A note';
                  return (
                    <li key={n.id}>
                      <Link className="grow ellipsis" to={`/notes?note=${n.id}`} title={text}>{text}</Link>
                      <span className="muted small nowrap">{n.comments_new} new</span>
                    </li>
                  );
                })}
              </ul>
              {data.noteCommentsMore > 0 && <Link className="small" to="/notes">and {data.noteCommentsMore} more</Link>}
            </section>
          )}
          {data.noteReminders.length > 0 && (
            <section className="card home-card" aria-label="Note reminders" {...cardProps('notereminders')}>
              <h2><Link to="/notes?reminders=1"><span aria-hidden="true">🔔</span> Note reminders</Link></h2>
              <ul className="home-list">
                {data.noteReminders.map((n) => {
                  const text = n.title || (n.body || '').split('\n')[0] || (n.items?.[0]?.text) || 'A note';
                  return (
                    <li key={n.id}>
                      <Link className="grow ellipsis" to="/notes?reminders=1" title={text}>
                        <span className="muted small">{remindWhen(n.remind_at)}{n.remind_repeat && <span aria-label={`repeats ${n.remind_repeat}`}> 🔁</span>}</span> {text}
                      </Link>
                      <button type="button" className="btn small" aria-label={`Remove reminder: ${text.slice(0, 40)}`} title="Remove the reminder"
                        onClick={async () => { try { await patch(`/notes/${n.id}`, { remind_at: null }); load(); } catch (e) { toast(e.message, 'error'); } }}>✕</button>
                    </li>
                  );
                })}
              </ul>
              {data.noteRemindersMore > 0 && <Link className="small" to="/notes?reminders=1">and {data.noteRemindersMore} more</Link>}
            </section>
          )}
          {data.reminders.length > 0 && (
            <section className="card home-card" aria-label="Chat reminders" {...cardProps('reminders')}>
              <h2><Link to="/chat?reminders=1"><span aria-hidden="true">⏰</span> Chat reminders</Link></h2>
              <ul className="home-list">
                {data.reminders.map((x) => {
                  const text = savedText(x);
                  return (
                    <li key={x.message_id}>
                      <Link className="grow ellipsis" to={`/chat/${x.channel_id}?msg=${x.parent_id || x.message_id}${x.parent_id ? `&thread=${x.parent_id}` : ''}`} title={text}>
                        <span className="muted small">{remindWhen(x.at)}</span> <strong>{x.author || 'Someone'}</strong> {text}
                      </Link>
                      <button type="button" className="btn small" aria-label={`Cancel reminder: ${text.slice(0, 40)}`} title="Cancel the reminder"
                        onClick={async () => { try { await post(`/chat/messages/${x.message_id}/remind`, { at: null }); load(); } catch (e) { toast(e.message, 'error'); } }}>✕</button>
                    </li>
                  );
                })}
              </ul>
              {data.remindersMore > 0 && <span className="small muted">and {data.remindersMore} more</span>}
            </section>
          )}
          {data.people.length > 0 && (
            <section className="card home-card" aria-label="People you email most" {...cardProps('people')}>
              <h2><Link to="/contacts?tab=frequent"><span aria-hidden="true">👥</span> People you email most</Link></h2>
              <ul className="home-list">
                {data.people.map((p) => (
                  <li key={p.email}>
                    <span className="grow ellipsis"><strong>{p.name || p.email}</strong> <span className="muted small">{p.times === 1 ? 'once' : `${p.times} times`}, last {sinceText(p.last_at)}</span></span>
                    <button type="button" className="btn small" aria-label={`Email ${p.name || p.email}`} onClick={() => navigate(`/mail?compose=${encodeURIComponent(p.email)}`)}>✉ Email</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.nudges.length > 0 && (
            <section className="card home-card" aria-label="Not answered yet" {...cardProps('nudges')}>
              <h2><Link to="/mail"><span aria-hidden="true">💬</span> Not answered yet</Link></h2>
              <ul className="home-list">
                {data.nudges.map((m) => (
                  <li key={m.uid}>
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span className="ellipsis" style={{ display: 'block' }}><Link to={`/mail/INBOX/${m.uid}`}><strong>{m.subject || '(no subject)'}</strong></Link></span>
                      <span className="muted small ellipsis" style={{ display: 'block' }}>From {m.from.name || m.from.email} · {sinceText(m.date)}</span>
                    </span>
                    <button type="button" className="btn small" aria-label={`Not now: ${m.subject || 'this email'}`} title="Don't suggest this one again"
                      onClick={async () => { try { await post(`/mail/nudges/${m.uid}/dismiss`, {}); load(); } catch (e) { toast(e.message, 'error'); } }}>Not now</button>
                  </li>
                ))}
              </ul>
              {data.nudgesMore > 0 && <span className="muted small">and {data.nudgesMore} more</span>}
            </section>
          )}
          {data.followups.length > 0 && (
            <section className="card home-card" aria-label="Waiting for a reply" {...cardProps('followups')}>
              <h2><Link to="/mail/Sent"><span aria-hidden="true">⏳</span> Waiting for a reply</Link></h2>
              <ul className="home-list">
                {data.followups.map((f) => (
                  <li key={f.id}>
                    <span className="grow" style={{ minWidth: 0 }}>
                      <span className="ellipsis" style={{ display: 'block' }}><Link to={`/mail?open=${encodeURIComponent(f.message_id)}`}><strong>{f.subject || '(no subject)'}</strong></Link></span>
                      <span className="muted small ellipsis" style={{ display: 'block' }}>{f.told_at ? <span className="followup-late">No reply yet</span> : `Reminder ${formatDate(f.due_at)}`} · to {f.recipients.slice(0, 2).join(', ')}{f.recipients.length > 2 ? ` +${f.recipients.length - 2}` : ''}</span>
                    </span>
                    <button type="button" className="btn small" aria-label={`${f.told_at ? 'Done with' : 'Stop waiting for'} ${f.subject || 'this email'}`} title={f.told_at ? 'Sorted: take it off the list' : 'Cancel the reminder'}
                      onClick={async () => { try { await del(`/mail/followups/${f.id}`); load(); } catch (e) { toast(e.message, 'error'); } }}>{f.told_at ? '✓ Done' : 'Cancel'}</button>
                  </li>
                ))}
              </ul>
              {data.followupsMore > 0 && <span className="muted small">and {data.followupsMore} more</span>}
            </section>
          )}
          {data.taskTime?.minutes > 0 && (
          <section className="card home-card" aria-label="Time this week" {...cardProps('tasktime')}>
            <h2><Link to="/tasks"><Icon name="check" size={18} /> Time this week</Link></h2>
            <p style={{ margin: '0 0 6px' }}><strong>{formatHours(data.taskTime.minutes)}</strong> <span className="muted small">on tasks in the last 7 days</span></p>
            <ul className="plain-list">
              {data.taskTime.tasks.map((t) => <li key={t.id}><Link to={`/tasks/${t.list_id}?task=${t.id}`}>{t.title}</Link> <span className="muted small">{formatHours(t.minutes)}</span></li>)}
            </ul>
          </section>
          )}
          {(data.daily || data.dailyTemplate) && (
          <section className="card home-card" aria-label="Today’s note" {...cardProps('daily')}>
            <h2><Link to={data.daily ? `/notes?note=${data.daily.id}` : '/notes'}><Icon name="note" size={18} /> Today’s note</Link></h2>
            {data.daily ? (
              <>
                {data.daily.items ? (
                  <ul className="plain-list">
                    {data.daily.items.slice(0, 6).map((i) => (
                      <li key={i.id} className={i.done ? 'muted' : ''}>
                        <label className="row" style={{ gap: 6 }}>
                          <input type="checkbox" checked={!!i.done} onChange={async (e) => {
                            const items = data.daily.items.map((x) => (x.id === i.id ? { ...x, done: e.target.checked } : x));
                            setData((d) => ({ ...d, daily: { ...d.daily, items } }));
                            try { await patch(`/notes/${data.daily.id}`, { items }); } catch (err) { toast(err.message, 'error'); load(); }
                          }} />
                          <span style={i.done ? { textDecoration: 'line-through' } : undefined}>{i.text || '…'}</span>
                        </label>
                      </li>
                    ))}
                    {data.daily.items.length > 6 && <li className="muted small">and {data.daily.items.length - 6} more</li>}
                  </ul>
                ) : <p style={{ margin: 0, whiteSpace: 'pre-line' }}>{(data.daily.body || '').slice(0, 280) || <span className="muted">Nothing written yet.</span>}</p>}
                <Link className="small" to={`/notes?note=${data.daily.id}`}>Open</Link>
              </>
            ) : (
              <button type="button" className="btn small" onClick={async () => {
                const d = new Date();
                try { const n = await post('/notes/daily', { date: localToday(), title: d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) }); navigate(`/notes?note=${n.id}`); } catch (e) { toast(e.message, 'error'); }
              }}>Start today’s note (from “{data.dailyTemplate}”)</button>
            )}
          </section>
          )}
          {data.kudos.length > 0 && (
          <section className="card home-card" aria-label="Thanks" {...cardProps('kudos')}>
            <h2><span aria-hidden="true">🙌</span> Thanks</h2>
            <ul className="plain-list kudos-list">
              {data.kudos.map((k) => (
                <li key={k.id}>
                  <span className="kudos-emoji" aria-hidden="true">{k.emoji}</span>{' '}
                  <strong>{k.from_name}</strong> thanked <strong>{k.to_name}</strong>: {k.message} <span className="muted small">{formatDate(k.created_at)}</span> <Clap kudos={k} />
                  {k.can_remove && <button type="button" className="icon-btn" style={{ verticalAlign: 'middle' }} aria-label={k.mine ? 'Take back your thanks' : `Remove ${k.from_name}’s thanks (admin)`} title={k.mine ? 'Take back' : 'Remove (admins): kept in the activity log, and its giver is told'}
                    onClick={async () => { try { await del(`/kudos/${k.id}`); toast(k.mine ? 'Thanks taken back' : 'Thank-you removed'); load(); } catch (e) { toast(e.message, 'error'); } }}><Icon name="close" size={14} /></button>}
                </li>
              ))}
            </ul>
            <p className="muted small" style={{ margin: '6px 0 0' }}>Thank someone from their card: <Link to="/contacts">Contacts → Directory</Link>, or their name in Chat.</p>
          </section>
          )}
          {data.writing?.count > 0 && (
          <section className="card home-card" aria-label="Writing this week" {...cardProps('writing')}>
            <h2><Icon name="doc" size={18} /> Writing this week</h2>
            <p style={{ margin: '0 0 6px' }}><strong>{data.writing.words >= 0 ? '+' : '−'}{Math.abs(data.writing.words).toLocaleString()} words</strong> <span className="muted small">in {data.writing.count} sprint{data.writing.count === 1 ? '' : 's'}, {data.writing.minutes} min</span></p>
            <ul className="plain-list">
              {data.writing.files.map((f) => <li key={f.id}><Link to={`/docs/${f.id}`}>{f.name}</Link> <span className="muted small">{f.words >= 0 ? '+' : '−'}{Math.abs(f.words)} words</span></li>)}
            </ul>
          </section>
          )}
          {data.notes.length > 0 && (
            <section className="card home-card" aria-label="Pinned notes" {...cardProps('notes')}>
              <h2><Link to="/notes"><Icon name="note" size={18} /> Pinned notes</Link></h2>
              <div className="home-notes">
                {data.notes.map((n) => (
                  <button key={n.id} type="button" className="home-note" style={n.color ? { background: n.color, color: '#202124' } : undefined} onClick={() => navigate('/notes', { state: { openNote: n.id } })}>
                    {n.title && <strong>{n.title}</strong>}
                    <span className="small">{(n.body || (n.items || []).filter((i) => !i.done).map((i) => `☐ ${i.text}`).join('\n')).slice(0, 140)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
      {customizing && <CustomizeHome layout={layout} onChange={saveLayout} onClose={() => setCustomizing(false)} />}
    </div>
  );
}

/** Tick the cards to show on Home, and move them up or down. */
function CustomizeHome({ layout, onChange, onClose }) {
  const move = (i, d) => { const order = [...layout.order]; [order[i], order[i + d]] = [order[i + d], order[i]]; onChange({ ...layout, order }); };
  const shownCount = layout.order.length - layout.hidden.length;
  return (
    <Modal title="Customize Home" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={() => onChange({ ...DEFAULT_LAYOUT, reset: true })}>Reset</button><button type="button" className="btn primary" onClick={onClose}>Done</button></>}>
      <p className="muted small" style={{ marginTop: 0 }}>Choose what Home shows, and in what order. Some cards only appear when there's something in them.</p>
      <ul className="customize-cards">
        {layout.order.map((key, i) => {
          const on = !layout.hidden.includes(key);
          return (
            <li key={key}>
              <label className="check grow"><input type="checkbox" checked={on} disabled={on && shownCount === 1}
                onChange={() => onChange({ ...layout, hidden: on ? [...layout.hidden, key] : layout.hidden.filter((k) => k !== key) })} /> {CARD_NAMES[key]}</label>
              <button type="button" className="icon-btn" aria-label={`Move ${CARD_NAMES[key]} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button type="button" className="icon-btn" aria-label={`Move ${CARD_NAMES[key]} down`} disabled={i === layout.order.length - 1} onClick={() => move(i, 1)}>↓</button>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
