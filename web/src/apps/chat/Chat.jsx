import { matchesFilter } from '../contacts/contactfilter.js';
import ConversationPick, { conversationName, latestFirst } from '../../components/ConversationPick.jsx';
import ColleagueInput from '../../components/ColleagueInput.jsx';
import { has } from '../../fold.js';
import { unreachable, keepChange, keepDelete, appendKept, patchKeptItem } from '../offlinedocs.js';
import { replaceInBox } from '../../components/replacements.js';
import { useReplacements, currentReplacements } from '../../components/useReplacements.js';
import { toggleReaction } from './chatreact.js';
import { seenBy } from './seenby.js';
import { moved } from '../../components/moved.js';
import VoiceRecorder from '../../components/VoiceRecorder.jsx';
import FileViewer from '../../components/FileViewer.jsx';
import { previewKind, stepPreview } from '../../components/viewkind.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { blocks, hasMarkup } from './markup.js';
import { fileLinksIn, messageLinksIn, messageLink, taskLinksIn, eventLinksIn, noteLinksIn, formLinksIn } from './filelinks.js';
import { dueLabel } from '../tasks/taskmath.js';
import { statusLine, untilFor, untilText, unreachableText } from '../../components/status.js';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { get, getText, post, put, patch, del, onLive, uploadFile, formatBytes } from '../../api.js';
import { printHtml } from '../mail/mailprint.js';
import { useMailStatus } from '../../mailStatus.js';
import { muteChoices } from './mute.js';
import { DRAFT_KEY } from '../docs/blocks.js';
import Icon from '../../components/Icon.jsx';
import Bookmarks from './Bookmarks.jsx';
import ConvFiles from './ConvFiles.jsx';
import { saveItems, withFileState } from './savefile.js';
import { scheduleWith, withFreeTime } from '../../components/scheduleWith.js';
import { eventFromChat } from './eventfrom.js';
import { localToday } from '../tasks/taskmath.js';
import { newEventMinutes, DEFAULT_CAL_PREFS } from '../calendar/calprefs.js';
import { parseSlash, remindWhen } from './slash.js';
import { describeRule } from '../calendar/calmath.js';
import { useSlash } from './useSlash.jsx';
import { useEmojiTyping } from '../../components/emojityping.jsx';
import SaveToFolder from './SaveToFolder.jsx';
import PersonCard from '../../components/PersonCard.jsx';
import EmojiPicker from '../../components/EmojiPicker.jsx';
import { useCompanyEmoji, imageUrl, splitEmoji, customName, reloadEmoji } from './companyemoji.js';
import { Avatar, ConfirmModal, Empty, Menu, Modal, PromptModal, useToast, withDataCheck } from '../../components/ui.jsx';
import { whenText, laterChoices, ScheduleDialog } from '../../components/schedule.jsx';
import { useAuth } from '../../App.jsx';
import { useMentions, MENTION_RE, GROUP_WORD_RE, knownGroupWords, MentionedAway } from '../../components/mentions.jsx';
import TasksAbout from '../../components/TasksAbout.jsx';
import { addToTasksWithToast, eventFromMessage, titleFromText, dueFromText } from '../tasks/addtask.js';
import { isPaused, pauseUntil } from '../../pause.js';
import { noteTyping, typingIn, typingText } from './typing.js';
import { newFromId, newCount, belowText } from './unread.js';
import { nextConversation, lastEditable } from './keys.js';
import { jumpChoices, jumpItems } from './switcher.js';
import { mergeLatest, sameMessages } from './mergelatest.js';
import { QUICK, hasFilter, toggleFilter, markWords, inFilter } from './searchfilters.js';

/**
 * "Kim is typing…": tells the others while you type here (at most every 2.5 seconds; clearing the
 * box says you stopped), and gives the line to show for the others typing here.
 */
function useTyping(channelId, parentId, meId) {
  const [state, setState] = useState({});
  const [, setTick] = useState(0);
  const last = useRef(0);
  useEffect(() => onLive((m) => {
    if (m.type === 'chat-typing') setState((s) => noteTyping(s, m));
    else if (m.type === 'message' && m.message.user_id !== meId) setState((s) => noteTyping(s, { channel_id: m.message.channel_id, parent_id: m.message.parent_id, user_id: m.message.user_id, stop: true }));
  }), [meId]);
  const names = channelId ? typingIn(state, channelId, parentId) : [];
  useEffect(() => { // fade out when the signs stop coming
    if (!names.length) return undefined;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [names.length]);
  useEffect(() => { last.current = 0; }, [channelId, parentId]);
  const onType = (text) => {
    if (!channelId) return;
    const t = Date.now();
    if (text.trim()) {
      if (t - last.current < 2500) return;
      last.current = t;
      post(`/chat/channels/${channelId}/typing`, { parent_id: parentId || undefined }).catch(() => {});
    } else if (last.current) {
      last.current = 0;
      post(`/chat/channels/${channelId}/typing`, { parent_id: parentId || undefined, stop: true }).catch(() => {});
    }
  };
  const sent = () => { last.current = 0; };
  const line = <div className="typing-line muted small" aria-live="polite">{typingText(names)}</div>;
  return { line, onType, sent };
}

// What an own channel can be about (Chat with guests and the like), in words.
const ABOUT_KIND = { event: 'event', list: 'task list', file: 'file', note: 'note' };

export default function Chat() {
  useReplacements(); // your own replacements (Docs → Preferences) in the message boxes
  const { channelId } = useParams();
  const [params] = useSearchParams();
  const jumpTo = params.get('msg'); // a message to show (from search), with its thread if it's a reply
  const jumpRef = useRef(jumpTo); jumpRef.current = jumpTo; // for live handlers
  const channelRef = useRef(channelId); channelRef.current = channelId;
  const jumpThread = params.get('thread');
  const [search, setSearch] = useState(null); // { q, results }
  const navigate = useNavigate();
  const toast = useToast();
  const mail = useMailStatus();
  const { user } = useAuth();
  const [channels, setChannels] = useState([]);
  const [online, setOnline] = useState([]);
  const [people, setPeople] = useState([]);
  const [messages, setMessages] = useState([]);
  // The first message that was new when the conversation opened (the "New messages" line goes above it).
  const [newFrom, setNewFrom] = useState(null);
  // Messages from others that arrived while you were scrolled up reading earlier ones.
  const [below, setBelow] = useState(0);
  const [pins, setPins] = useState([]); // this conversation's pinned messages
  const [pinsOpen, setPinsOpen] = useState(false);
  const [text, setText] = useState('');
  const keepDraftRef = useRef(null);
  // Changes made for you (an emoji, a completed @mention) are kept in the draft as typing is.
  const setTextKept = useCallback((v) => setText((prev) => { const next = typeof v === 'function' ? v(prev) : v; keepDraftRef.current?.(next); return next; }), []);
  const box = useRef();
  // Put the emoji where the cursor was in the message box.
  const insertEmoji = (ch) => {
    const t = box.current;
    const from = t?.selectionStart ?? text.length, to = t?.selectionEnd ?? text.length;
    setTextKept((v) => v.slice(0, from) + ch + v.slice(to));
    caret.current = from + ch.length;
  };
  // Back in the message box, just after the emoji, as soon as it's on screen.
  const caret = useRef(null);
  useLayoutEffect(() => {
    if (caret.current === null || !box.current) return;
    box.current.focus();
    box.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);
  const [unread, setUnread] = useState({});
  const [mentioned, setMentioned] = useState({}); // conversations where someone @mentioned you since you read them
  const mention = useMentions(box, text, setTextKept, { groups: true });
  const ownEmoji = useCompanyEmoji();
  const emo = useEmojiTyping(box, text, setTextKept, ownEmoji.map((e) => ({ name: e.name, img: imageUrl(e.name) })));
  const typing = useTyping(channelId, null, user.id);
  const [forwarding, setForwarding] = useState(null); // the message being forwarded
  const [threadId, setThreadId] = useState(null); // the message whose thread is open beside the conversation
  const [dialog, setDialog] = useState(false);
  const scroller = useRef();
  const stick = useRef(true);

  const [sections, setSections] = useState([]); // your own sections of the list, in order
  const [sectionEdit, setSectionEdit] = useState(null); // { add: channelId|true } | { rename: section } | { remove: section }
  // Only the latest reload's answer is used: two arriving close together (a message, then another) can
  // answer out of order, and the older list would put back unread counts that have changed since.
  const chanSeq = useRef(0);
  const chanBusy = useRef(0); // reloads not answered yet
  const loadChannels = () => { const mine = ++chanSeq.current; chanBusy.current++; return get('/chat/sections').then((x) => { if (mine === chanSeq.current) setSections(x); }).catch(() => {}).then(() => get('/chat/channels')).then(({ channels, online }) => {
    if (mine !== chanSeq.current) return;
    setChannels(channels); setOnline(online);
    setUnread(Object.fromEntries(channels.map((c) => [c.id, c.id === channelIdRef.current ? 0 : c.unread || 0])));
    setMentioned(Object.fromEntries(channels.map((c) => [c.id, c.id !== channelIdRef.current && c.mentions > 0])));
  }).finally(() => { chanBusy.current--; }); };
  const channelIdRef = useRef(channelId);
  channelIdRef.current = channelId;
  // Drafts: what's typed and not sent, per conversation, kept on the server (so your other devices have it).
  const [drafts, setDrafts] = useState({}); // channel id → text
  const [draftsReady, setDraftsReady] = useState(false);
  const draftsRef = useRef({});
  const clientId = useRef(Math.random().toString(36).slice(2, 12)).current;
  const pendingDraft = useRef(null); // { cid, body } not yet saved
  const draftTimer = useRef(null);
  // Until the server has a draft, this tab keeps it too (for you only): if the session has ended, what's
  // typed is back in its conversation after signing in again, and saved then.
  const unsavedKey = `nw-chat-unsaved:${user?.id}`;
  const unsaved = useCallback((cid, body) => {
    try {
      const all = JSON.parse(sessionStorage.getItem(unsavedKey) || '{}');
      if (body === undefined) delete all[cid]; else all[cid] = body;
      if (Object.keys(all).length) sessionStorage.setItem(unsavedKey, JSON.stringify(all)); else sessionStorage.removeItem(unsavedKey);
    } catch { /* storage off */ }
  }, [unsavedKey]);
  const putDraft = useCallback((cid, body) => {
    draftsRef.current = { ...draftsRef.current, [cid]: body.trim() ? body : '' };
    setDrafts(draftsRef.current);
    put(`/chat/channels/${cid}/draft`, { body, client: clientId }).then(() => { if (pendingDraft.current?.cid !== cid) unsaved(cid); }).catch(() => {});
  }, [clientId, unsaved]);
  const flushDraft = useCallback(() => {
    clearTimeout(draftTimer.current);
    const p = pendingDraft.current;
    pendingDraft.current = null;
    if (p && (draftsRef.current[p.cid] || '') !== (p.body.trim() ? p.body : '')) putDraft(p.cid, p.body);
  }, [putDraft]);
  const keepDraft = (body) => {
    if (!channelId) return;
    if (pendingDraft.current && pendingDraft.current.cid !== channelId) flushDraft();
    pendingDraft.current = { cid: channelId, body };
    unsaved(channelId, body);
    clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(flushDraft, 700);
  };
  keepDraftRef.current = keepDraft;
  const dropDraft = (cid) => { clearTimeout(draftTimer.current); pendingDraft.current = null; unsaved(cid); draftsRef.current = { ...draftsRef.current, [cid]: '' }; setDrafts(draftsRef.current); };
  useEffect(() => {
    get('/chat/drafts').then((all) => {
      draftsRef.current = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.body]));
      let kept = {};
      try { kept = JSON.parse(sessionStorage.getItem(unsavedKey) || '{}'); } catch { /* none */ }
      for (const [cid, body] of Object.entries(kept)) if ((draftsRef.current[cid] || '') !== (body.trim() ? body : '')) putDraft(cid, body);
      setDrafts(draftsRef.current);
    }).catch(() => {}).finally(() => setDraftsReady(true));
    return () => flushDraft();
  }, [flushDraft]);
  useEffect(() => {
    const away = () => flushDraft();
    window.addEventListener('pagehide', away);
    return () => window.removeEventListener('pagehide', away);
  }, [flushDraft]);
  // Opening a conversation puts its draft in the box (saving the last one's first).
  useEffect(() => {
    if (!channelId || !draftsReady) return;
    flushDraft();
    setText(draftsRef.current[channelId] || '');
  }, [channelId, draftsReady, flushDraft]);
  // Changed on another device: kept here too (and shown, if it's this conversation and you're not typing).
  useEffect(() => onLive((m) => {
    if (m.type !== 'chat-draft' || m.from === clientId) return;
    draftsRef.current = { ...draftsRef.current, [m.channel_id]: m.body || '' };
    setDrafts(draftsRef.current);
    if (m.channel_id === channelIdRef.current && document.activeElement !== box.current && pendingDraft.current?.cid !== m.channel_id) setText(m.body || '');
  }), [clientId]);
  // Reading a conversation marks it read (also for your other tabs and devices).
  const markRead = (id) => { if (id && !document.hidden) post(`/chat/channels/${id}/read`).catch(() => {}); };
  useEffect(() => {
    const back = () => markRead(channelIdRef.current);
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  useEffect(() => { loadChannels(); get('/users/directory').then(setPeople); }, []);
  useEffect(() => onLive((m) => { if (m.type === 'status-changed') get('/users/directory').then(setPeople).catch(() => {}); }), []);
  const statusFor = (userId) => people.find((p) => p.id === userId)?.status || null;
  const pausedFor = (userId) => { const u = people.find((p) => p.id === userId)?.paused_until; return u && u > Date.now() ? u : null; };

  const current = channels.find((c) => c.id === channelId);
  // Opening Chat shows the first conversation; that isn't "picking" one, so a list opened meanwhile (Saved, Unreads…) stays.
  const autoPicked = useRef(null);
  useEffect(() => {
    if (!channelId && channels.length) { autoPicked.current = channels[0].id; navigate(`/chat/${channels[0].id}`, { replace: true }); }
  }, [channelId, channels, navigate]);
  const picked = () => { if (autoPicked.current && autoPicked.current === channelId) return false; autoPicked.current = null; return true; };

  useEffect(() => {
    if (!channelId) return undefined;
    let live = true;
    setMessages([]); setNewFrom(null); setBelow(0);
    stick.current = true;
    setUnread((u) => ({ ...u, [channelId]: 0 }));
    setMentioned((x) => ({ ...x, [channelId]: false }));
    setEditingId(null); setFiles([]); setThreadId(null);
    if (jumpTo) stick.current = false;
    Promise.all([
      // (Jumping to a message without a connection: the conversation as last seen here, which may hold it.)
      get(`/chat/channels/${channelId}/messages${jumpTo ? `?around=${encodeURIComponent(jumpTo)}` : ''}`)
        .catch((e) => (jumpTo && unreachable(e) ? get(`/chat/channels/${channelId}/messages`) : Promise.reject(e))),
      jumpTo ? null : get(`/chat/channels/${channelId}/read`).catch(() => null),
    ]).then(([list, read]) => {
      if (!live) return; // another conversation was opened meanwhile: this one's answer came late
      const from = read ? newFromId(list, read.read_at, user.id) : null;
      if (from) stick.current = false;
      setNewFrom(from);
      setMessages((cur) => (jumpTo ? list : mergeLatest(list, cur))); markRead(channelId); // keeping any that arrived live while this was loading
      if (from) {
        // Show where the new messages start (with a little of what came before), or the end if they all fit.
        requestAnimationFrame(() => {
          const el = scroller.current, line = el?.querySelector('.new-sep');
          if (!el || !line) return;
          const top = el.scrollTop + line.getBoundingClientRect().top - el.getBoundingClientRect().top - 24;
          el.scrollTop = Math.min(top, el.scrollHeight - el.clientHeight);
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        });
      }
      if (jumpTo) {
        if (jumpThread) setThreadId(jumpThread);
        // Offline, from the conversation as last seen here: the message may be older than what was kept.
        if (!list.some((m) => m.id === jumpTo || m.id === jumpThread) && !navigator.onLine) toast('That message isn’t kept on this device: it shows when the connection is back', 'info');
        requestAnimationFrame(() => {
          const el = scroller.current?.querySelector(`[data-mid="${jumpTo}"]`);
          el?.scrollIntoView({ block: 'center' });
          el?.classList.add('found');
          setTimeout(() => el?.classList.remove('found'), 4000);
        });
      }
    }).catch((e) => { if (live) toast(e.message, 'error'); });
    return () => { live = false; };
  }, [channelId, jumpTo, jumpThread, toast, user.id]);
  // Latest search wins (a filter clicked while the last one is still coming).
  const searchSeq = useRef(0);
  const searchBox = useRef();
  const runSearch = async (q) => {
    if (searchBox.current && searchBox.current.value !== q) searchBox.current.value = q;
    if (!q.trim()) { setSearch(null); return; }
    const n = ++searchSeq.current;
    try {
      const results = await get(`/chat/search?q=${encodeURIComponent(q)}&tzo=${new Date().getTimezoneOffset()}`);
      if (n === searchSeq.current) setSearch({ q, results });
    } catch (e) { if (n === searchSeq.current) setSearch({ q, results: [], error: e.message }); }
  };
  const openResult = (r) => {
    setSearch(null);
    const target = r.parent_id || r.id;
    navigate(`/chat/${r.channel_id}?msg=${target}${r.parent_id ? `&thread=${r.parent_id}` : ''}`);
  };

  const loadPins = useCallback(() => {
    if (!channelId) { setPins([]); return; }
    get(`/chat/channels/${channelId}/pins`).then(setPins).catch(() => setPins([]));
  }, [channelId]);
  useEffect(() => { loadPins(); setPinsOpen(false); }, [loadPins]);
  useEffect(() => onLive((m) => { if (m.type === 'pins-changed' && m.channel_id === channelId) loadPins(); }), [channelId, loadPins]);
  // Direct messages: when the other person last read the conversation ("Seen" under what you sent).
  // Small private channels: when each of the others did ("Seen by Ana, Ben").
  const [seenAt, setSeenAt] = useState(null);
  const [readers, setReaders] = useState(null); // [{ id, name, read_at }], or null where it isn't shown
  const here = channels.find((c) => c.id === channelId);
  const isDm = !!here?.dm_key, isPrivate = !!here?.private && !isDm;
  useEffect(() => {
    setSeenAt(null); setReaders(null);
    if (channelId && (isDm || isPrivate)) get(`/chat/channels/${channelId}/seen`).then((r) => { setSeenAt(r.read_at); setReaders(r.readers || null); }).catch(() => {});
  }, [channelId, isDm, isPrivate]);
  useEffect(() => onLive((m) => {
    if (m.type !== 'chat-seen' || m.channel_id !== channelId) return;
    if (m.name === undefined) { setSeenAt((t) => Math.max(t || 0, m.read_at)); return; }
    setReaders((l) => {
      if (!l) return l;
      const had = l.some((x) => x.id === m.by);
      return had ? l.map((x) => (x.id === m.by ? { ...x, read_at: Math.max(x.read_at || 0, m.read_at) } : x)) : [...l, { id: m.by, name: m.name, read_at: m.read_at }];
    });
  }), [channelId]);
  const pin = (m, on) => post(`/chat/messages/${m.id}/pin`, { pinned: on }).then(() => toast(on ? 'Pinned to the conversation' : 'Unpinned')).catch((e) => toast(e.message, 'error'));

  useEffect(() => onLive((m) => {
    if (m.type === 'message' && m.message.parent_id) {
      // A reply: its thread shows it, and its message's count comes as an update. Unread counts for
      // threads you're in come from the server.
      if (m.message.channel_id !== channelId && m.message.user_id !== user.id) loadChannels();
      else if (m.message.user_id !== user.id) markRead(channelId);
    } else if (m.type === 'message') {
      if (m.message.channel_id === channelId) {
        setMessages((list) => (list.some((x) => x.id === m.message.id) ? list : [...list, m.message]));
        if (m.message.user_id !== user.id) { markRead(channelId); if (!stick.current) setBelow((n) => n + 1); }
      }
      else if (m.message.user_id !== user.id) {
        setUnread((u) => ({ ...u, [m.message.channel_id]: (u[m.message.channel_id] || 0) + 1 }));
        // A reload already asked for (before this message) would answer with the count without it: ask again.
        if (chanBusy.current > 0) loadChannels();
      }
    } else if (m.type === 'message-updated') {
      setMessages((list) => list.map((x) => (x.id === m.message.id ? m.message : x)));
    } else if (m.type === 'chat-file-state' && m.channel_id === channelId) {
      setMessages((list) => withFileState(list, m));
    } else if (m.type === 'chat-mention') {
      // Thread replies aren't in the conversation itself, so they need a notice unless that thread is open.
      const seen = m.channel_id === channelId && !document.hidden && (!m.parent_id || m.parent_id === threadId);
      if (!seen) {
        if (m.channel_id !== channelId) setMentioned((x) => ({ ...x, [m.channel_id]: true }));
        if (!isPaused()) toast(`${m.from} mentioned you: ${m.text}`, 'info', { action: { label: 'Open', onClick: () => { navigate(`/chat/${m.channel_id}`); if (m.parent_id) setTimeout(() => setThreadId(m.parent_id), 0); } } });
      }
    } else if (m.type === 'chat-read') {
      setUnread((u) => ({ ...u, [m.channel_id]: 0 }));
      setMentioned((x) => ({ ...x, [m.channel_id]: false }));
    } else if (m.type === 'message-deleted') {
      setMessages((list) => list.filter((x) => x.id !== m.id));
      setThreadId((t) => (t === m.id ? null : t));
    } else if (m.type === 'chat-unread' || m.type === 'chat-thread-follow') {
      loadChannels();
    } else if (m.type === 'channels-changed' || m.type === 'live-connected') {
      loadChannels();
      // Back online (or just connected): bring in what was sent meanwhile, unless looking at older messages.
      if (m.type === 'live-connected' && channelId && !jumpRef.current) {
        const id = channelId;
        get(`/chat/channels/${id}/messages`).then((latest) => {
          if (id !== channelRef.current) return;
          setMessages((list) => { const next = mergeLatest(list, latest); return sameMessages(list, next) ? list : next; });
        }).catch(() => {});
      }
    }
  }), [channelId, threadId]);

  const channelShown = channels.some((c) => c.id === channelId);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
    // (also once the conversation itself shows: opened from its address, its messages can come first)
  }, [messages, channelShown]);

  // Files to send with the next message: uploaded to your "Chat files" folder in Drive.
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(0);
  const fileInput = useRef();
  async function attach(list) {
    let folder;
    try { folder = (await post('/chat/files-folder')).id; } catch (e) { toast(e.message, 'error'); return; }
    for (const f of list) {
      setUploading((n) => n + 1);
      try { const up = await uploadFile(f, folder); setFiles((x) => [...x, up]); } catch (e) { toast(e.message, 'error'); } finally { setUploading((n) => n - 1); }
    }
    box.current?.focus();
  }

  // Your reminders about messages (shown on them), kept up to date live.
  const [reminders, setReminders] = useState(new Map());
  const [reminderList, setReminderList] = useState([]); // the same, with each message (⏰ Reminders)
  const loadReminders = useCallback(() => get('/chat/reminders').then((l) => { setReminders(new Map(l.filter((x) => !x.own).map((x) => [x.message_id, x.at]))); setReminderList(l); }).catch(() => {}), []);
  useEffect(() => { loadReminders(); }, [loadReminders]);
  useEffect(() => onLive((m) => { if (m.type === 'chat-reminders') loadReminders(); }), [loadReminders]);

  // Messages you've saved for later (yours alone), kept up to date live.
  const [saved, setSaved] = useState([]);
  const [savedOpen, setSavedOpen] = useState(false); // true: Saved; 'reminders': ⏰ Reminders
  // /chat?saved=1 (Home's Saved in Chat): open with Saved showing.
  useEffect(() => { if (params.get('saved') === '1') setSavedOpen(true); else if (params.get('reminders') === '1') setSavedOpen('reminders'); }, [params]);
  const loadSaved = useCallback(() => get('/chat/saved').then(setSaved).catch(() => {}), []);
  useEffect(() => { loadSaved(); }, [loadSaved]);
  useEffect(() => onLive((m) => { if (m.type === 'chat-saved') loadSaved(); }), [loadSaved]);
  // Messages written offline have gone: the conversation as the server has it (their "waiting" copies go).
  // A reply written or deleted offline in a thread: its count follows here at once.
  useEffect(() => {
    const replied = (e) => setMessages((list) => list.map((x) => (x.id === e.detail.id ? { ...x, reply_count: e.detail.n } : x)));
    window.addEventListener('nw:chat-replied', replied);
    return () => window.removeEventListener('nw:chat-replied', replied);
  }, []);
  useEffect(() => {
    if (!channelId) return undefined;
    const again = () => get(`/chat/channels/${channelId}/messages`).then((list) => setMessages(list)).catch(() => {});
    window.addEventListener('nw:changes-sent', again);
    return () => window.removeEventListener('nw:changes-sent', again);
  }, [channelId]);
  useEffect(() => { if (channelId && picked()) setSavedOpen(false); }, [channelId]); // eslint-disable-line react-hooks/exhaustive-deps -- picking a conversation leaves the list
  const savedIds = new Set(saved.map((x) => x.message_id));
  // Threads you're in, across conversations (latest reply first), kept up to date as replies come and you read.
  const [threads, setThreads] = useState([]);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const loadThreads = useCallback(() => get('/chat/threads').then(setThreads).catch(() => {}), []);
  useEffect(() => { loadThreads(); }, [loadThreads]);
  useEffect(() => onLive((m) => { if ((m.type === 'message' && m.message.parent_id) || m.type === 'chat-read' || m.type === 'message-deleted' || m.type === 'chat-thread-follow') loadThreads(); }), [loadThreads]);
  useEffect(() => { if (channelId && picked()) setThreadsOpen(false); }, [channelId]); // eslint-disable-line react-hooks/exhaustive-deps
  const unreadThreads = threads.filter((t) => t.unread > 0).length;
  // Messages that mention you (newest first), with how many you haven't read yet.
  const [mentions, setMentions] = useState([]);
  const [mentionsOpen, setMentionsOpen] = useState(false);
  const [keywordsOpen, setKeywordsOpen] = useState(false);
  const loadMentions = useCallback(() => get('/chat/mentions').then(setMentions).catch(() => {}), []);
  useEffect(() => { loadMentions(); }, [loadMentions]);
  useEffect(() => onLive((m) => { if (m.type === 'chat-mention' || m.type === 'chat-keyword' || m.type === 'chat-read' || m.type === 'message-deleted' || m.type === 'channels-changed') loadMentions(); }), [loadMentions]);
  useEffect(() => { if (channelId && picked()) setMentionsOpen(false); }, [channelId]); // eslint-disable-line react-hooks/exhaustive-deps
  const unreadMentions = mentions.filter((m) => m.unread).length;
  // Everything unread, by conversation (loaded while it's open, and kept up to date there).
  const [unreads, setUnreads] = useState(null);
  const [unreadsOpen, setUnreadsOpen] = useState(false);
  const loadUnreads = useCallback(() => get('/chat/unreads').then(setUnreads).catch(() => {}), []);
  useEffect(() => { if (unreadsOpen) loadUnreads(); }, [unreadsOpen, loadUnreads]);
  useEffect(() => onLive((m) => { if (unreadsOpen && (m.type === 'live-connected' || m.type === 'message' || m.type === 'chat-read' || m.type === 'message-deleted' || m.type === 'chat-thread-follow')) loadUnreads(); }), [unreadsOpen, loadUnreads]);
  useEffect(() => { if (channelId && picked()) setUnreadsOpen(false); }, [channelId]); // eslint-disable-line react-hooks/exhaustive-deps
  const unreadTotal = channels.filter((c) => !c.muted && !c.left).reduce((n, c) => n + (unread[c.id] || 0), 0);
  const setSave = (id, on) => put(`/chat/messages/${id}/saved`, { saved: on }).then(() => { loadSaved(); toast(on ? 'Saved for later (🔖 Saved in the list)' : 'Removed from Saved'); }).catch((e) => toast(e.message, 'error'));

  // Messages you've scheduled here, soonest first (live: they go when sent).
  const [scheduled, setScheduled] = useState([]);
  const [pickingTime, setPickingTime] = useState(false);
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const loadScheduled = useCallback(() => { if (channelId) get(`/chat/scheduled?channel=${channelId}`).then(setScheduled).catch(() => {}); }, [channelId]);
  useEffect(() => { setScheduled([]); loadScheduled(); }, [loadScheduled]);
  useEffect(() => onLive((m) => { if (m.type === 'chat-scheduled' && m.channel_id === channelId) loadScheduled(); }), [channelId, loadScheduled]);
  // A direct message with a colleague whose working day is over (by the hours they've set): say so, and offer
  // to schedule what you write for when it starts. Checked when the conversation opens, and every 5 minutes.
  const [lateDm, setLateDm] = useState(null);
  const [awayDm, setAwayDm] = useState(null); // their vacation reply (Mail) is on today
  useEffect(() => {
    setLateDm(null); setAwayDm(null);
    if (!channelId || !current?.dm_user_id) return undefined;
    const check = () => {
      get(`/chat/channels/${channelId}/after-hours`).then((r) => setLateDm(r[0] || null)).catch(() => {});
      get(`/chat/channels/${channelId}/away`).then((r) => setAwayDm(r[0] || null)).catch(() => {});
    };
    check();
    const t = setInterval(check, 5 * 60e3);
    return () => clearInterval(t);
  }, [channelId, current?.dm_user_id]);
  async function scheduleAt(at) {
    const body = text.trim();
    if ((!body && !files.length) || uploading) return;
    try {
      await post(`/chat/channels/${channelId}/scheduled`, { body, files: files.map((f) => f.id), send_at: at });
      setText(''); setFiles([]); keepDraft('');
      toast(`Scheduled for ${whenText(at)}`);
      loadScheduled();
    } catch (err) { toast(err.message, 'error'); }
  }

  const slashes = useSlash(text, setText, box);
  async function send(e) {
    e.preventDefault();
    const body = text.trim();
    if ((!body && !files.length) || uploading) return;
    // A slash command (/meet, /poll, /task) instead of a message.
    const slash = !files.length && parseSlash(body);
    if (slash) {
      if (slash.error) { toast(slash.error, 'error'); return; }
      setText(''); dropDraft(channelId);
      try {
        if (await channelSlash(slash, current, { toast, navigate, reload: loadChannels })) { /* done */ }
        else if (slash.cmd === 'meet') await startMeeting();
        else if (slash.cmd === 'poll') {
          stick.current = true;
          const msg = await post(`/chat/channels/${channelId}/messages`, { poll: { question: slash.question, options: slash.options, multi: false } });
          setMessages((list) => (list.some((x) => x.id === msg.id) ? list : [...list, msg]));
        } else if (slash.cmd === 'task') await addToTasksWithToast(toast, navigate, { title: slash.title, link: { url: `/chat/${channelId}`, label: `Chat: ${title}` } });
        else if (slash.cmd === 'status') await setStatusFrom(slash, toast);
        else if (slash.cmd === 'dnd') await pauseFrom(slash, toast);
        else if (slash.cmd === 'event') await eventFromSlash(slash, current, { user, navigate, toast });
        else if (slash.cmd === 'thanks') {
          // A thank-you (their card, Home, the bell), posted here: by the server in a channel, as a message in a direct one.
          const who = (await get('/users/directory')).find((u) => u.username.toLowerCase() === slash.to);
          if (!who) throw new Error(`${slash.to} isn’t a colleague here`);
          const k = await post('/kudos', { to: who.id, message: slash.message, ...(slash.emoji && { emoji: slash.emoji }), ...(!current?.dm_key && { channel_id: channelId }) });
          if (current?.dm_key) await post(`/chat/channels/${channelId}/messages`, { body: `${k.emoji} Thanks, ${who.name}: ${k.message}`, files: [] });
          toast(`${k.emoji} Thanks sent to ${who.name}`);
        }
      } catch (err) { toast(err.message, 'error'); setText(body); }
      return;
    }
    const sending = files;
    setText(''); setFiles([]); typing.sent(); dropDraft(channelId); // sending clears the draft (the server too)
    stick.current = true;
    try {
      const msg = await post(`/chat/channels/${channelId}/messages`, { body, files: sending.map((f) => f.id) });
      setMessages((list) => (list.some((x) => x.id === msg.id) ? list : [...list, msg]));
      checkLinkAccess(channelId, body, toast, user.org_name);
    } catch (err) {
      // No connection: the message waits on this device and is sent when it's back (shown meanwhile as waiting).
      if (unreachable(err)) {
        const pending = { id: `pending-${Date.now()}`, pending: true, channel_id: channelId, user_id: user.id, user_name: user.name, body, files: [], created_at: Date.now() };
        await keepChange({ method: 'POST', url: `/chat/channels/${channelId}/messages`, body: { body, files: sending.map((f) => f.id) }, user: user.id, label: 'a message in Chat' });
        await appendKept(`/chat/channels/${channelId}/messages`, pending);
        setMessages((list) => [...list, pending]);
        return;
      }
      toast(err.message, 'error'); setText(body); keepDraft(body); setFiles(sending);
    }
  }

  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [pollOpen, setPollOpen] = useState(false);
  // A video meeting for this conversation: post its link here, then go to it.
  async function startMeeting() {
    try {
      const m = await post('/meet', { title: current?.dm_key ? '' : current?.name || '' });
      const msg = await post(`/chat/channels/${channelId}/messages`, { body: `📹 Started a video meeting: ${location.origin}/meet/${m.code}`, files: [] });
      setMessages((list) => (list.some((x) => x.id === msg.id) ? list : [...list, msg]));
      // In a direct message or a small private channel, ring the others too.
      if ((current?.dm_key && current?.dm_user_id) || (current?.private && (current.member_count || 0) <= 9)) post(`/chat/channels/${channelId}/ring`, { code: m.code }).then((r) => { if (r.unreachable?.length) toast(unreachableText(r.unreachable), 'info', { duration: 10000 }); }).catch(() => {});
      window.open(`/meet/${m.code}`, '_blank', 'noopener');
    } catch (err) { toast(err.message, 'error'); }
  }
  async function saveEdit(m) {
    const body = editText.trim();
    if (body === m.body) { setEditingId(null); return; }
    try { const msg = await patch(`/chat/messages/${m.id}`, { body }); setMessages((list) => list.map((x) => (x.id === msg.id ? msg : x))); setEditingId(null); }
    catch (err) {
      // No connection: the edit shows here (also after reloading) and is made when it's back. (One still waiting to
      // be sent can't be edited yet.)
      if (unreachable(err) && !m.pending) {
        await keepChange({ method: 'PATCH', url: `/chat/messages/${m.id}`, body: { body }, user: user.id, label: 'a message in Chat', id: m.id });
        setMessages((list) => list.map((x) => (x.id === m.id ? { ...x, body, offline: true } : x))); setEditingId(null);
        return;
      }
      toast(err.message, 'error');
    }
  }
  /** Delete a message; without a connection it goes from here at once and from the conversation when it's back. */
  async function deleteMessage(m) {
    try { await del(`/chat/messages/${m.id}`); } catch (err) {
      if (unreachable(err) && !m.pending) {
        await keepDelete({ url: `/chat/messages/${m.id}`, user: user.id, label: 'a message in Chat', id: m.id });
        setMessages((list) => list.filter((x) => x.id !== m.id));
        toast('Message deleted on this device: deleted for everyone when the connection is back');
        return;
      }
      toast(err.message, 'error');
    }
  }
  const react = (m, emoji) => post(`/chat/messages/${m.id}/reactions`, { emoji })
    .then((msg) => setMessages((list) => list.map((x) => (x.id === msg.id ? msg : x))))
    .catch(async (err) => {
      // No connection: the reaction shows here (also after reloading) and goes when it's back.
      if (unreachable(err) && !m.pending) {
        const reactions = toggleReaction(m.reactions, emoji, user);
        await keepChange({ method: 'POST', url: `/chat/messages/${m.id}/reactions`, body: { emoji }, user: user.id, label: `${emoji} on a message`, id: m.id, shown: { reactions } });
        setMessages((list) => list.map((x) => (x.id === m.id ? { ...x, reactions } : x)));
        return;
      }
      toast(err.message, 'error');
    });

  const [dmText, setDmText] = useState(''); // what's typed in "Message someone"
  async function openDm(personId) {
    const { id } = await post('/chat/dm', { user_id: personId });
    await loadChannels();
    navigate(`/chat/${id}`);
  }

  const publicChannels = channels.filter((c) => !c.dm_key && !c.archived_at && !c.left);
  const leftChannels = channels.filter((c) => !c.dm_key && !c.archived_at && c.left); // public channels you left: in Browse channels
  const [browseFind, setBrowseFind] = useState(''); // Browse channels: one by its name or topic
  const [browsing, setBrowsing] = useState(false);
  const leave = async (c, left = true) => {
    try { await post(`/chat/channels/${c.id}/leave`, { left }); await loadChannels(); toast(left ? `You left #${c.name}: Browse channels joins it again` : `Joined #${c.name}`); if (left && c.id === channelId) navigate('/chat'); } catch (e) { toast(e.message, 'error'); }
  };
  const archivedChannels = channels.filter((c) => !c.dm_key && c.archived_at);
  const [showArchived, setShowArchived] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const canManage = (c) => c && !c.dm_key && (c.created_by === user.id || user.is_admin);
  const dms = channels.filter((c) => c.dm_key && (!c.closed || c.id === channelId)); // closed ones wait until someone writes
  // Conversations with a call going on now (🎥 in the list): checked every 20 seconds, and after a meeting link is posted.
  const [liveCalls, setLiveCalls] = useState({});
  useEffect(() => {
    const load = () => get('/chat/calls').then(setLiveCalls).catch(() => {});
    load();
    const t = setInterval(load, 20000);
    const off = onLive((m) => { if (m.type === 'message' && /\/meet\//.test(m.message?.body || '')) setTimeout(load, 1500); });
    return () => { clearInterval(t); off(); };
  }, []);
  const callMark = (c) => (liveCalls[c.id] ? <span className="chat-call-mark" aria-label={`In a call (${liveCalls[c.id]})`} title={`A call is going on here: ${liveCalls[c.id]} in it`}>🎥</span> : null);
  const readAll = async () => { try { const r = await post('/chat/read-all', {}); await loadChannels(); toast(`Marked ${r.conversations} conversation${r.conversations === 1 ? '' : 's'} as read`); } catch (e) { toast(e.message, 'error'); } };
  // Keyboard: Alt+↑/↓ the conversation above or below in the list, with Shift the next unread one;
  // Shift+Esc marks everything read. They work from the message box too.
  const [jumpOpen, setJumpOpen] = useState(false);
  const keyState = useRef({});
  keyState.current = { channelId, unread, mentioned, readAll, navigate };
  useEffect(() => {
    const onKey = (e) => {
      const { channelId: cur, unread: u, mentioned: at, readAll: all, navigate: go } = keyState.current;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setJumpOpen(true);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const ids = [...document.querySelectorAll('.subnav [data-cid]')].map((el) => el.dataset.cid);
        const next = nextConversation(ids, cur, e.key === 'ArrowDown' ? 1 : -1, e.shiftKey ? (id) => u[id] > 0 || !!at[id] : null);
        e.preventDefault();
        if (next) go(`/chat/${next}`);
        else if (e.shiftKey) toast('Nothing else is unread');
      } else if (e.key === 'Escape' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && Object.values(u).some((n) => n > 0)) {
        e.preventDefault();
        all();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toast]);
  const channelRow = (c) => (
          <button key={c.id} data-cid={c.id} className={`subnav-item ${c.id === channelId ? 'active' : ''} ${c.archived_at ? 'archived' : ''} ${c.muted ? 'muted' : ''}`} onClick={() => navigate(`/chat/${c.id}`)}>
            <span className="hash" aria-label={c.private ? 'Private channel' : undefined}>{c.private ? '🔒' : '#'}</span><span className="grow ellipsis">{c.name}</span>{callMark(c)}{drafts[c.id] && c.id !== channelId && <span className="draft-mark" aria-label="Draft" title={`Draft: ${drafts[c.id].slice(0, 80)}`}>✏️</span>}{c.muted && <span className="muted-mark" aria-label="Muted" title="Muted">🔕</span>}{mentioned[c.id] && <span className="badge at" aria-label="You were mentioned">@</span>}{unread[c.id] > 0 && <span className={`badge ${c.muted ? 'quiet' : ''}`}>{unread[c.id]}</span>}
          </button>
  );
  const dmRow = (c) => (
          <button key={c.id} data-cid={c.id} className={`subnav-item ${c.id === channelId ? 'active' : ''} ${c.muted ? 'muted' : ''}`} onClick={() => navigate(`/chat/${c.id}`)}>
            <Avatar name={c.dm_name || user.name} size={20} userId={c.dm_user_id || user.id} /><span className="grow ellipsis">{c.dm_name || 'Notes to self'}{c.dm_org && <span className="pill ext small" title={`${c.dm_org}, outside your company`} aria-label={`External, at ${c.dm_org}`}>External</span>}{statusFor(c.dm_user_id) && <span className="dm-status" title={statusLine(statusFor(c.dm_user_id))}> {statusFor(c.dm_user_id).emoji || '💬'}</span>}{pausedFor(c.dm_user_id) && <span className="dm-status" aria-label="Notifications paused" title={`Notifications paused until ${whenText(pausedFor(c.dm_user_id))}`}> 🔕</span>}</span>{drafts[c.id] && c.id !== channelId && <span className="draft-mark" aria-label="Draft" title={`Draft: ${drafts[c.id].slice(0, 80)}`}>✏️</span>}{c.muted && <span className="muted-mark" aria-label="Muted" title="Muted">🔕</span>}{mentioned[c.id] && <span className="badge at" aria-label="You were mentioned">@</span>}{unread[c.id] > 0 && <span className={`badge ${c.muted ? 'quiet' : ''}`}>{unread[c.id]}</span>}
            {callMark(c)}
          </button>
  );
  // Starred conversations (yours alone) sit above the others, in the order you starred them.
  const starred = channels.filter((c) => c.starred && !c.archived_at && !(c.closed && c.id !== channelId)).sort((x, y) => (x.starred_at || 0) - (y.starred_at || 0));
  // Your sections: their conversations (not starred, archived or left ones), between Starred and Channels.
  const inSection = (c) => !!c.section_id && sections.some((x) => x.id === c.section_id) && !c.archived_at && !c.left && !(c.closed && c.id !== channelId);
  // Swap a starred conversation with the one above or below it (your own order, on every device).
  const moveStarred = async (k, d) => {
    const ids = starred.map((c) => c.id), j = k + d;
    if (j < 0 || j >= ids.length) return;
    [ids[k], ids[j]] = [ids[j], ids[k]];
    try { await put('/chat/stars/order', { ids }); loadChannels(); } catch (e) { toast(e.message, 'error'); }
  };
  const moveSection = async (k, d) => {
    const o = sections[k + d]; if (!o) return;
    const after = sections[k + d + d];
    const mid = (a0, b0) => (a0 === undefined ? b0 - 1 : b0 === undefined ? a0 + 1 : (a0 + b0) / 2);
    const position = d < 0 ? mid(after?.position, o.position) : mid(o.position, after?.position);
    try { await patch(`/chat/sections/${sections[k].id}`, { position }); loadChannels(); } catch (e) { toast(e.message, 'error'); }
  };
  const putInSection = async (c, sectionId) => {
    if (sectionId === '__new__') { setSectionEdit({ add: c.id }); return; }
    try { await put(`/chat/channels/${c.id}/section`, { section_id: sectionId || null }); await loadChannels(); } catch (e) { toast(e.message, 'error'); }
  };
  const searchHere = inFilter(current, current?.dm_name); // the conversation open behind the results
  const title = current ? (current.dm_key ? (current.dm_name || 'Notes to self') + (current.dm_org ? ` (${current.dm_org})` : '') : `# ${current.name}`) : '';

  return (
    <div className="chat">
      <aside className="subnav">
        <form className="chat-search" role="search" onSubmit={(e) => { e.preventDefault(); runSearch(new FormData(e.currentTarget).get('q')); }}>
          <Icon name="search" size={18} />
          <input ref={searchBox} name="q" type="search" placeholder="Search messages" aria-label="Search messages" title="Words, “exact phrases”, -left-out words, from:kim in:#general has:file has:link is:thread after:2026-11-01" onChange={(e) => { if (!e.target.value) setSearch(null); }} />
        </form>
        <button type="button" className={`subnav-item ${savedOpen === true ? 'active' : ''}`} onClick={() => { setSearch(null); setMentionsOpen(false); setThreadsOpen(false); setUnreadsOpen(false); setSavedOpen(true); }}><span className="hash" aria-hidden="true">🔖</span><span className="grow">Saved</span>{saved.length > 0 && <span className="count">{saved.length}</span>}</button>
        <button type="button" className={`subnav-item ${savedOpen === 'reminders' ? 'active' : ''}`} onClick={() => { setSearch(null); setMentionsOpen(false); setThreadsOpen(false); setUnreadsOpen(false); setSavedOpen('reminders'); }}><span className="hash" aria-hidden="true">⏰</span><span className="grow">Reminders</span>{reminderList.length > 0 && <span className="count">{reminderList.length}</span>}</button>
        <button type="button" className={`subnav-item ${unreadsOpen ? 'active' : ''}`} onClick={() => { setSearch(null); setMentionsOpen(false); setSavedOpen(false); setThreadsOpen(false); setUnreadsOpen(true); }}><span className="hash" aria-hidden="true">📥</span><span className="grow">Unreads</span>{unreadTotal > 0 && <span className="badge" aria-label={`${unreadTotal} unread`}>{unreadTotal}</span>}</button>
        <button type="button" className={`subnav-item ${mentionsOpen ? 'active' : ''}`} onClick={() => { setSearch(null); setSavedOpen(false); setThreadsOpen(false); setUnreadsOpen(false); setMentionsOpen(true); loadMentions(); }}><span className="hash" aria-hidden="true">@</span><span className="grow">Mentions</span>{unreadMentions > 0 && <span className="badge at" aria-label={`${unreadMentions} unread`}>{unreadMentions}</span>}</button>
        <button type="button" className="subnav-item chat-jump" onClick={() => setJumpOpen(true)} title="Jump to a conversation or person (Ctrl+K)"><span className="hash" aria-hidden="true">↪</span><span className="grow">Jump to…</span><kbd className="muted small">{/Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘K' : 'Ctrl+K'}</kbd></button>
        <button type="button" className={`subnav-item ${threadsOpen ? 'active' : ''}`} onClick={() => { setSearch(null); setMentionsOpen(false); setSavedOpen(false); setUnreadsOpen(false); setThreadsOpen(true); loadThreads(); }}><span className="hash" aria-hidden="true">💬</span><span className="grow">Threads</span>{unreadThreads > 0 && <span className="badge" aria-label={`${unreadThreads} with new replies`}>{unreadThreads}</span>}</button>
        {Object.values(unread).some((n) => n > 0) && <button type="button" className="link-btn small chat-read-all" title="Mark every conversation as read"
          onClick={readAll}>✓ Mark all as read</button>}
        {starred.length > 0 && <>
          <div className="subnav-title">Starred</div>
          <div role="list" aria-label="Starred conversations">{starred.map((c, k) => <div role="listitem" key={c.id} className="folder-row chat-starred-item">{c.dm_key ? dmRow(c) : channelRow(c)}
            {starred.length > 1 && <Menu align="right" trigger={(p) => <button type="button" className="icon-btn folder-menu chat-starred-more" aria-label={`Starred actions: ${c.dm_key ? (c.dm_name || 'Notes to self') : c.name}`} title="Move in your starred list" {...p}><Icon name="more" size={16} /></button>} items={[
              ...(k > 0 ? [{ label: 'Move up', onClick: () => moveStarred(k, -1) }] : []),
              ...(k < starred.length - 1 ? [{ label: 'Move down', onClick: () => moveStarred(k, 1) }] : []),
            ]} />}</div>)}</div>
        </>}
        {sections.map((sec, k) => {
          const all = channels.filter((c) => c.section_id === sec.id && inSection(c) && !c.starred);
          // Folded away: only what's unread (or open) still shows.
          const items = sec.folded ? all.filter((c) => unread[c.id] > 0 || mentioned[c.id] || c.id === channelId) : all;
          const fold = async () => { setSections((list) => list.map((x) => (x.id === sec.id ? { ...x, folded: !sec.folded } : x))); try { await patch(`/chat/sections/${sec.id}`, { folded: !sec.folded }); } catch (e) { toast(e.message, 'error'); loadChannels(); } };
          return (
            <div key={sec.id} className="chat-section">
              <div className="subnav-title row"><button type="button" className="link-btn grow ellipsis chat-section-fold" aria-expanded={!sec.folded} title={sec.folded ? 'Show all its conversations' : 'Fold it away (unread ones still show)'} onClick={fold}>{sec.folded ? '▸' : '▾'} {sec.name}</button>
                <Menu align="right" trigger={(p) => <button type="button" className="icon-btn" aria-label={`Section actions: ${sec.name}`} {...p}><Icon name="more" size={16} /></button>} items={[
                  { label: 'Rename section…', onClick: () => setSectionEdit({ rename: sec }) },
                  ...(k > 0 ? [{ label: 'Move up', onClick: () => moveSection(k, -1) }] : []),
                  ...(k < sections.length - 1 ? [{ label: 'Move down', onClick: () => moveSection(k, 1) }] : []),
                  { label: 'Delete section', danger: true, onClick: () => setSectionEdit({ remove: sec }) },
                ]} />
              </div>
              <div role="list" aria-label={`Section ${sec.name}`}>{items.map((c) => <div role="listitem" key={c.id}>{c.dm_key ? dmRow(c) : channelRow(c)}</div>)}
                {sec.folded && all.length > items.length && <button type="button" className="link-btn small chat-section-empty" onClick={fold}>{all.length - items.length} more</button>}
                {!all.length && <p className="muted small chat-section-empty">Empty: put a conversation here from its Section menu at the top.</p>}</div>
            </div>
          );
        })}
        <div className="subnav-title row">Channels<div className="grow" /><button className="icon-btn" aria-label="New channel" onClick={() => setDialog(true)}><Icon name="plus" size={18} /></button></div>
        {[...publicChannels, ...(showArchived ? archivedChannels : [])].filter((c) => !c.starred && !inSection(c)).map(channelRow)}
        {leftChannels.length > 0 && <button type="button" className="link-btn small archived-toggle" onClick={() => setBrowsing(true)}>Browse channels ({leftChannels.length})</button>}
        {archivedChannels.length > 0 && <button type="button" className="link-btn small archived-toggle" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>{showArchived ? 'Hide' : 'Show'} archived ({archivedChannels.length})</button>}
        <div className="subnav-title">Direct messages</div>
        {dms.filter((c) => !c.starred && !inSection(c)).map(dmRow)}
        <div className="dm-start">
          {/* a few letters of a name list the colleagues it fits; picking one opens your messages with them */}
          <ColleagueInput people={people.filter((p) => p.id !== user.id)} value={dmText} label="Start a direct message" placeholder="+ Start a direct message…" listId="dm-people"
            extra={(p) => online.includes(p.id) && <span className="small online-mark" title="Online now"><span aria-hidden="true">●</span> online</span>}
            onChange={(v) => {
              const p = people.find((x) => x.id !== user.id && x.username === v);
              if (!p) return setDmText(v);
              setDmText('');
              openDm(p.id);
            }} />
          {user.allow_external && <button type="button" className="link-btn small" onClick={() => setDialog('email')}>Someone at another company…</button>}
        </div>
      </aside>
      {sectionEdit?.add && <PromptModal title="New section" label="Section name" confirm="Add" message="A heading of your own in the conversation list (only you see it)."
        onClose={() => setSectionEdit(null)} onSubmit={async (name) => { await post('/chat/sections', { name, ...(sectionEdit.add !== true && { channel_id: sectionEdit.add }) }); await loadChannels(); }} />}
      {sectionEdit?.rename && <PromptModal title="Rename section" label="Section name" initial={sectionEdit.rename.name} confirm="Rename"
        onClose={() => setSectionEdit(null)} onSubmit={async (name) => { await patch(`/chat/sections/${sectionEdit.rename.id}`, { name }); await loadChannels(); }} />}
      {sectionEdit?.remove && <ConfirmModal title={`Delete the section “${sectionEdit.remove.name}”?`} confirm="Delete section" danger={false}
        message="Its conversations go back to Channels and Direct messages. Nothing is deleted from them."
        onClose={() => setSectionEdit(null)} onConfirm={async () => { await del(`/chat/sections/${sectionEdit.remove.id}`); await loadChannels(); }} />}
      {browsing && (
        <Modal title="Browse channels" onClose={() => setBrowsing(false)} footer={<button type="button" className="btn" onClick={() => setBrowsing(false)}>Close</button>}>
          <p className="muted small" style={{ marginTop: 0 }}>Public channels you've left. Join one to have it back in your list.</p>
          {leftChannels.length > 6 && <input type="search" aria-label="Find a channel" placeholder="Find a channel by name or topic" value={browseFind} onChange={(e) => setBrowseFind(e.target.value)} />}
          <ul className="plain-list" aria-label="Channels you left">
            {leftChannels.filter((c) => matchesFilter({ name: c.name, topic: c.topic || '' }, browseFind)).map((c) => (
              <li key={c.id} className="row" style={{ gap: 8, padding: '4px 0' }}>
                <span className="grow"><strong># {c.name}</strong>{c.topic && <span className="muted small"> · {c.topic}</span>}</span>
                <button type="button" className="btn small" onClick={() => { setBrowsing(false); navigate(`/chat/${c.id}`); }}>Look</button>
                <button type="button" className="btn small primary" aria-label={`Join #${c.name}`} onClick={() => leave(c, false)}>Join</button>
              </li>
            ))}
            {!leftChannels.length && <li className="muted small">You're in every public channel.</li>}
            {leftChannels.length > 0 && browseFind.trim() && !leftChannels.some((c) => matchesFilter({ name: c.name, topic: c.topic || '' }, browseFind)) && <li className="muted small">No channel fits “{browseFind.trim()}”.</li>}
          </ul>
        </Modal>
      )}
      {jumpOpen && <JumpDialog items={jumpItems(channels, people, unread, user.id)} onClose={() => setJumpOpen(false)} onPick={async (it) => {
        setJumpOpen(false); setSearch(null); setSavedOpen(false); setThreadsOpen(false); setUnreadsOpen(false); setMentionsOpen(false);
        if (it.kind !== 'person') { navigate(`/chat/${it.id}`); return; }
        try { const c = await post('/chat/dm', { user_id: it.id }); await loadChannels(); navigate(`/chat/${c.id}`); } catch (e) { toast(e.message, 'error'); }
      }} />}
      <section className="chat-main">
        {mentionsOpen && !search ? (
          <div className="chat-results">
            <div className="chat-head"><h1 className="grow">Mentions</h1>
              <button type="button" className="btn small" title="Words that tell you when they come up in a channel, as a mention would" onClick={() => setKeywordsOpen(true)}>🔔 Keyword alerts…</button>
              <button type="button" className="icon-btn" aria-label="Close mentions" onClick={() => setMentionsOpen(false)}><Icon name="close" /></button></div>
            {keywordsOpen && <KeywordsDialog onClose={() => setKeywordsOpen(false)} />}
            {!mentions.length ? <Empty icon="chat" title="No mentions yet">Messages that @mention you, a group you’re in or @channel show here, from every conversation, and those with your keyword alerts.</Empty> : (
              <ul aria-label="Mentions of you">
                {mentions.map((m) => (
                  <li key={m.id}>
                    <button type="button" className={`chat-result thread-result ${m.unread ? 'unread' : ''}`} onClick={() => { setMentionsOpen(false); openResult({ id: m.id, channel_id: m.channel_id, parent_id: m.parent_id }); }}>
                      <span className="muted small">{m.where}{m.private ? ' 🔒' : ''}{m.parent_id ? ' · in a thread' : ''} · {new Date(m.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}{m.unread && <span className="badge at" aria-label="Unread"> new</span>}</span>
                      <span><strong>{m.user_name}</strong> {m.body}</span>
                      {m.keyword && <span className="small keyword-hit">🔔 “{m.keyword}”</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : unreadsOpen && !search ? (
          <div className="chat-results">
            <div className="chat-head"><h1 className="grow">Unreads</h1><button type="button" className="icon-btn" aria-label="Close unreads" onClick={() => setUnreadsOpen(false)}><Icon name="close" /></button></div>
            {unreads === null ? <p className="muted pad">Loading…</p> : !unreads.length ? <Empty icon="chat" title="You’re all caught up">New messages in your conversations, and replies in threads you’re in, show here until you read them.</Empty> : (
              <div className="unreads">
                {unreads.map((g) => (
                  <section key={g.channel_id} className="unread-group" aria-label={g.where}>
                    <div className="row unread-head">
                      <button type="button" className="link-btn grow ellipsis" onClick={() => { setUnreadsOpen(false); navigate(`/chat/${g.channel_id}`); }}>
                        <strong>{g.where}</strong>{g.private && !g.dm ? ' 🔒' : ''}{g.muted ? ' 🔕' : ''}</button>
                      <span className="muted small">{g.count} new</span>
                      <button type="button" className="btn small" onClick={async () => { try { await post(`/chat/channels/${g.channel_id}/read`); setUnreads((list) => list.filter((x) => x.channel_id !== g.channel_id)); loadChannels(); } catch (e) { toast(e.message, 'error'); } }}>Mark read</button>
                    </div>
                    {g.count > g.messages.length && <p className="muted small">{g.count - g.messages.length} earlier not shown</p>}
                    <ul aria-label={`Unread in ${g.where}`}>
                      {g.messages.map((m) => (
                        <li key={m.id}>
                          <button type="button" className="chat-result" onClick={() => { setUnreadsOpen(false); openResult({ id: m.id, channel_id: g.channel_id, parent_id: m.parent_id }); }}>
                            <span className="muted small">{m.user_name} · {new Date(m.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}{m.parent_id ? ' · in a thread' : ''}</span>
                            <span>{m.body}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>
        ) : threadsOpen && !search ? (
          <div className="chat-results">
            <div className="chat-head"><h1 className="grow">Threads</h1><button type="button" className="icon-btn" aria-label="Close threads" onClick={() => setThreadsOpen(false)}><Icon name="close" /></button></div>
            {!threads.length ? <Empty icon="chat" title="No threads yet">Threads you start or reply to show here, latest reply first, from every conversation.</Empty> : (
              <ul aria-label="Your threads">
                {threads.map((t) => (
                  <li key={t.id}>
                    <button type="button" className={`chat-result thread-result ${t.unread ? 'unread' : ''}`} onClick={() => { setThreadsOpen(false); openResult({ id: t.id, channel_id: t.channel_id, parent_id: t.id }); }}>
                      <span className="muted small">{t.where}{t.private ? ' 🔒' : ''} · {t.replies} repl{t.replies === 1 ? 'y' : 'ies'} · {whenText(t.last_at)}</span>
                      <span><strong>{t.user_name}</strong> {t.deleted ? <em className="muted">This message was deleted.</em> : t.body}</span>
                      <span className="small thread-last"><strong>{t.last.user_id === user.id ? 'You' : t.last.user_name}:</strong> {t.last.body}{t.unread > 0 && <span className="badge" aria-label={`${t.unread} new`}>{t.unread} new</span>}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : savedOpen === 'reminders' && !search ? (
          <div className="chat-results">
            <div className="chat-head"><h1 className="grow">Reminders</h1><button type="button" className="icon-btn" aria-label="Close reminders" onClick={() => setSavedOpen(false)}><Icon name="close" /></button></div>
            {!reminderList.length ? <Empty icon="chat" title="No reminders">Hover over a message and choose the clock to be reminded about it later, or type /remind me to call Kim in 2h. Only you see your reminders.</Empty> : (
              <ul aria-label="Reminders">
                {reminderList.map((r) => r.own ? (
                  <li key={r.id} className="row">
                    <button type="button" className="chat-result grow" onClick={() => { setSavedOpen(false); navigate(`/chat/${r.channel_id}`); }}>
                      <span className="muted small">⏰ {whenText(r.at)} · {r.dm ? 'Direct message' : `#${r.channel}`} · {r.post ? 'posted there' : r.for_name ? `for ${r.for_name}` : 'your reminder'}{r.repeat ? ` · 🔁 ${describeRule(r.repeat, r.at)}` : ''}</span>
                      <span>{r.text}</span>
                    </button>
                    <button type="button" className="icon-btn" aria-label={`Cancel reminder: ${r.text.slice(0, 40)}`} title="Cancel the reminder"
                      onClick={async () => { try { await del(`/chat/reminders/own/${r.id}`); toast('Reminder removed'); } catch (e) { toast(e.message, 'error'); } }}><Icon name="close" size={16} /></button>
                  </li>
                ) : (
                  <li key={r.message_id} className="row">
                    <button type="button" className="chat-result grow" onClick={() => { setSavedOpen(false); openResult({ id: r.message_id, channel_id: r.channel_id, parent_id: r.parent_id }); }}>
                      <span className="muted small">⏰ {whenText(r.at)} · {r.dm ? 'Direct message' : `#${r.channel}`}{r.parent_id ? ' · in a thread' : ''}</span>
                      <span><strong>{r.author || 'Someone'}</strong> {r.body || (r.files ? `📎 ${r.files} file${r.files === 1 ? '' : 's'}` : r.email_subject ? `✉ ${r.email_subject}` : '')}</span>
                    </button>
                    <button type="button" className="icon-btn" aria-label={`Cancel reminder: ${(r.body || r.email_subject || '').slice(0, 40)}`} title="Cancel the reminder"
                      onClick={async () => { try { await post(`/chat/messages/${r.message_id}/remind`, { at: null }); toast('Reminder removed'); } catch (e) { toast(e.message, 'error'); } }}><Icon name="close" size={16} /></button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : savedOpen && !search ? (
          <div className="chat-results">
            <div className="chat-head"><h1 className="grow">Saved</h1><button type="button" className="icon-btn" aria-label="Close saved" onClick={() => setSavedOpen(false)}><Icon name="close" /></button></div>
            {!saved.length ? <Empty icon="chat" title="Nothing saved yet">Hover over a message and choose 🔖 to keep it here for later. Only you see what you save.</Empty> : (
              <ul aria-label="Saved messages">
                {saved.map((r) => (
                  <li key={r.message_id} className="row">
                    <button type="button" className="chat-result grow" onClick={() => { setSavedOpen(false); openResult({ id: r.message_id, channel_id: r.channel_id, parent_id: r.parent_id }); }}>
                      <span className="muted small">{r.dm ? 'Direct message' : `#${r.channel}`}{r.parent_id ? ' · in a thread' : ''} · {new Date(r.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
                      <span><strong>{r.author || 'Someone'}</strong> {r.body || (r.files ? `📎 ${r.files} file${r.files === 1 ? '' : 's'}` : r.email_subject ? `✉ ${r.email_subject}` : '')}</span>
                    </button>
                    <button type="button" className="icon-btn" aria-label={`Remove from Saved: ${(r.body || '').slice(0, 40)}`} title="Remove from Saved" onClick={() => setSave(r.message_id, false)}><Icon name="close" size={16} /></button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : search ? (
          <div className="chat-results">
            <div className="chat-head"><h1 className="grow">Results for “{search.q}”</h1><button type="button" className="icon-btn" aria-label="Close search" onClick={() => setSearch(null)}><Icon name="close" /></button></div>
            <div className="chat-search-filters" role="group" aria-label="Narrow the search">
              {[...(searchHere ? [[searchHere, 'In this conversation']] : []), ...QUICK].map(([f, label]) => (
                <button key={f} type="button" className={`btn small ${hasFilter(search.q, f) ? 'primary' : ''}`} aria-pressed={hasFilter(search.q, f)} onClick={() => runSearch(toggleFilter(search.q, f))}>{label}</button>
              ))}
            </div>
            {search.error ? <p className="error" role="alert">{search.error}</p> : !search.results.length ? <Empty icon="search" title="No messages found">Try fewer words, or take a filter off.</Empty> : (
              <ul aria-label="Search results">
                {search.results.map((r) => (
                  <li key={r.id}>
                    <button type="button" className="chat-result" onClick={() => openResult(r)}>
                      <span className="muted small">{r.private ? '🔒 ' : ''}{r.where}{r.parent_id ? ' · in a thread' : ''} · {new Date(r.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
                      <span><strong>{r.user_name || 'Someone'}</strong> <Highlighted text={r.body} words={markWords(search.q)} />{r.email_subject != null && <span className="muted"> ✉ <Highlighted text={r.email_subject || '(no subject)'} words={markWords(search.q)} /></span>}</span>
                      {r.file_names?.length > 0 && <span className="muted small">📎 {r.file_names.join(', ')}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : !current ? <Empty icon="chat" title="Pick a conversation" /> : <>
          <LiveCalls channelId={current.id} />
          {current.welcome && !current.welcome_seen && !current.dm_key && (
            <section className="chat-welcome" aria-label={`Welcome to #${current.name}`}>
              <span aria-hidden="true">👋</span>
              <div className="grow"><strong>Welcome to #{current.name}</strong><p className="chat-welcome-text">{current.welcome}</p></div>
              <button type="button" className="btn small" onClick={async () => {
                setChannels((cs) => cs.map((c) => (c.id === current.id ? { ...c, welcome_seen: true } : c)));
                await post(`/chat/channels/${current.id}/welcome/seen`).catch(() => {});
              }}>Got it</button>
            </section>
          )}
          <div className="chat-head">
            <div className="grow" style={{ minWidth: 0 }}>
              <h1>{current.private && !current.dm_key ? `🔒 ${current.name}` : title}</h1>
              {current.dm_key && statusFor(current.dm_user_id) && <p className="chat-topic person-status" aria-label="Their status">{statusLine(statusFor(current.dm_user_id))}{statusFor(current.dm_user_id).until ? ` · ${untilText(statusFor(current.dm_user_id).until)}` : ''}</p>}
              {current.about_path && current.about_gone ? (
                <p className="chat-topic muted small" style={{ margin: 0 }}><span aria-hidden="true">{{ event: '📅', list: '☑', file: '📄', note: '🗒' }[current.about_kind] || '🔗'}</span> {current.about_title} · this channel’s {ABOUT_KIND[current.about_kind] || 'item'}, deleted or in the trash</p>
              ) : current.about_path ? (
                <p className="chat-topic small" style={{ margin: 0 }}><Link to={current.about_path} title={`Open the ${ABOUT_KIND[current.about_kind] || 'item'} this channel is about`}>
                  <span aria-hidden="true">{{ event: '📅', list: '☑', file: '📄', note: '🗒' }[current.about_kind] || '🔗'}</span> {current.about_title || 'Open'}</Link>
                  <span className="muted"> · this channel’s {ABOUT_KIND[current.about_kind] || 'item'}</span></p>
              ) : !current.dm_key && (current.topic ? <p className="chat-topic muted small" title={current.topic}>{current.topic}</p> : !current.archived_at && <button type="button" className="link-btn small" onClick={() => setSettingsOpen(true)}>Add a topic</button>)}
            </div>
            {!current.dm_key && <span className="muted small">{current.private ? `${current.member_count} member${current.member_count === 1 ? '' : 's'}` : 'Everyone'}</span>}
            {!current.dm_key && !current.private && !(current.name === 'general' && !current.created_by) && (current.left
              ? <button type="button" className="btn small primary" onClick={() => leave(current, false)}>Join channel</button>
              : <button type="button" className="btn small" title="Leave this channel: it goes from your list and stops counting as unread" onClick={() => leave(current)}>Leave</button>)}
            {!current.archived_at && !current.left && <select className="chat-section-pick" aria-label="Section" title="Keep this conversation in a section of your own, in your list" value={current.section_id && sections.some((x) => x.id === current.section_id) ? current.section_id : ''} onChange={(e) => putInSection(current, e.target.value)}>
              <option value="">{sections.length ? 'No section' : 'Section…'}</option>
              {sections.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              <option value="__new__">New section…</option>
            </select>}
            {current.dm_key && <button type="button" className="btn small" title="Take it off your list until someone writes in it again"
              onClick={async () => { try { await post(`/chat/channels/${current.id}/close`, {}); await loadChannels(); navigate('/chat'); toast('Closed: it comes back when someone writes, or when you message them'); } catch (e) { toast(e.message, 'error'); } }}>Close</button>}
            <button type="button" className={`btn small chat-star ${current.starred ? 'on' : ''}`} aria-pressed={!!current.starred} aria-label={current.starred ? 'Unstar conversation' : 'Star conversation'}
              title={current.starred ? 'Starred: kept at the top of your list. Click to unstar.' : 'Star: keep it at the top of your list'}
              onClick={async () => { try { await post(`/chat/channels/${current.id}/star`, { starred: !current.starred }); await loadChannels(); toast(current.starred ? 'Unstarred' : 'Starred: it’s at the top of your list'); } catch (e) { toast(e.message, 'error'); } }}>{current.starred ? '★' : '☆'}</button>
            {current.muted ? (
              <button type="button" className="btn small primary" aria-pressed="true" aria-label="Unmute conversation"
                title={`Muted${current.muted_until ? ` until ${whenText(current.muted_until)}` : ''}: messages here don’t add to Chat’s unread count (mentions still do). Click to unmute.`}
                onClick={async () => { try { await post(`/chat/channels/${current.id}/mute`, { muted: false }); await loadChannels(); toast('Unmuted'); } catch (e) { toast(e.message, 'error'); } }}>🔕{current.muted_until ? <span className="small"> until {whenText(current.muted_until)}</span> : null}</button>
            ) : (
              <Menu trigger={(p) => <button type="button" className="btn small" aria-pressed="false" aria-label="Mute conversation" title="Mute: messages here stop adding to Chat’s unread count (mentions still do)" {...p}>🔔</button>}
                items={muteChoices().map(([label, until]) => ({ label, onClick: async () => {
                  try { await post(`/chat/channels/${current.id}/mute`, { muted: true, until }); await loadChannels(); toast(until ? `Muted until ${whenText(until)}` : 'Muted: only mentions will add to your unread count'); } catch (e) { toast(e.message, 'error'); }
                } }))} />
            )}
            <ConvFiles channelId={current.id} />
            <div className="pins-wrap">
              <button type="button" className={`btn small ${pinsOpen ? 'primary' : ''}`} aria-expanded={pinsOpen} aria-label={`Pinned messages (${pins.length})`} title="Pinned messages" onClick={() => setPinsOpen(!pinsOpen)}>📌 {pins.length || ''}</button>
              {pinsOpen && (
                <div className="pins-panel" role="dialog" aria-label="Pinned messages">
                  <div className="row"><strong className="grow">Pinned</strong><button type="button" className="icon-btn" aria-label="Close pinned messages" onClick={() => setPinsOpen(false)}><Icon name="close" size={16} /></button></div>
                  {!pins.length ? <p className="muted small">Nothing pinned yet. Pin a message (📌 on it) to keep it here for everyone.</p> : (
                    <ul>
                      {pins.map((m) => (
                        <li key={m.id}>
                          <button type="button" className="pin-item" onClick={() => { setPinsOpen(false); navigate(`/chat/${m.channel_id}?msg=${m.id}`); }}>
                            <span className="small"><strong>{m.user_name || 'Deleted user'}</strong> <span className="muted">{timeOrDay(m.created_at)}</span></span>
                            <span className="pin-text">{m.body || (m.files?.length ? `📎 ${m.files.map((f) => f.name).join(', ')}` : '')}</span>
                            <span className="muted small">Pinned by {m.pinned_by_name || 'someone'}</span>
                          </button>
                          {!current.archived_at && <button type="button" className="link-btn small" onClick={() => pin(m, false)}>Unpin</button>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
            {!!(current.dm_key || current.private) && !current.archived_at && <button type="button" className="icon-btn" aria-label="Schedule a meeting with this conversation" title="Schedule a meeting with everyone here, at the first time you're all free"
              onClick={async () => {
                try {
                  const people = (await get(`/chat/channels/${current.id}/members`)).filter((p) => p.id !== user.id && !p.disabled); // a turned-off account can't be invited
                  if (!people.length) { toast('There’s nobody else here to meet', 'error'); return; }
                  if (people.length > 20) { toast('At most 20 people: invite them from Calendar instead', 'error'); return; }
                  await scheduleWith(people.map((p) => ({ id: p.id, email: p.username, name: p.name })), { navigate, toast, title: current.dm_key ? '' : current.name, fromChat: current.id });
                } catch (e) { toast(e.message, 'error'); }
              }}><Icon name="calendar" /></button>}
            <Menu trigger={(p) => <button type="button" className="icon-btn" aria-label="Download conversation" title="Download this conversation" {...p}><Icon name="download" /></button>} items={[
              { label: 'Print…', icon: 'print', onClick: async () => { // the web-page version, on paper (or as a PDF)
                try { printHtml(await getText(`/chat/channels/${current.id}/export?format=html&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')}`)); }
                catch (e) { toast(e.message, 'error'); }
              } },
              { label: 'As a web page (.html)', icon: 'download', onClick: () => { window.location.href = `/api/chat/channels/${current.id}/export?format=html&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')}`; } },
              { label: 'As plain text (.txt)', icon: 'download', onClick: () => { window.location.href = `/api/chat/channels/${current.id}/export?format=txt&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')}`; } },
              { label: 'With its files (.zip)', icon: 'download', onClick: () => { window.location.href = `/api/chat/channels/${current.id}/export?format=zip&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')}`; } },
              { label: 'Save to Drive as a document', icon: 'doc', onClick: async () => { // (yours, in My Drive: to keep, edit or share as a write-up)
                try { const r = await post(`/chat/channels/${current.id}/save-doc`, { tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }); toast(`Saved “${r.name}” in My Drive`, 'info', { action: { label: 'Open', onClick: () => navigate(`/docs/${r.id}`) } }); } catch (e) { toast(e.message, 'error'); }
              } },
              ...(mail?.enabled ? [{ label: 'Send as email', icon: 'mail', onClick: async () => { // (a new message in Mail with the conversation in it, to send to someone outside)
                try {
                  const r = await get(`/chat/channels/${current.id}/email-body?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')}`);
                  localStorage.setItem(DRAFT_KEY, JSON.stringify({ subject: r.subject, html: `<p></p>${r.html}` }));
                  if (r.count < r.of) toast(`The latest ${r.count} of ${r.of} messages are in the email: download the conversation for all of it`);
                  navigate('/mail?compose_doc=1');
                } catch (e) { toast(e instanceof DOMException ? 'Your browser’s storage is off' : e.message, 'error'); }
              } }] : []),
            ]} />
            {!current.dm_key && <button type="button" className="icon-btn" aria-label="Channel settings" title="Channel settings" onClick={() => setSettingsOpen(true)}><Icon name="settings" /></button>}
          </div>
          <Bookmarks key={current.id} channel={current} />
          <div className="messages" ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; if (stick.current) setBelow(0); }}>
            {messages.length === 0 && <Empty icon="chat" title="No messages yet">Say hello 👋</Empty>}
            {messages.map((m, i) => {
              const prev = messages[i - 1];
              const lastMine = (current.dm_key || readers) && m.user_id === user.id && !messages.slice(i + 1).some((x) => x.user_id === user.id);
              const grouped = prev && !m.pending && prev.user_id === m.user_id && (prev.bot || null) === (m.bot || null) && m.created_at - prev.created_at < 5 * 60e3;
              const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
              return (
                <div key={m.id}>
                  {newDay && <div className="day-sep"><span>{new Date(m.created_at).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</span></div>}
                  {m.id === newFrom && <div className="new-sep" role="separator" aria-label="New messages"><span>New messages{newCount(messages, newFrom, user.id) > 1 ? ` · ${newCount(messages, newFrom, user.id)}` : ''}</span></div>}
                  <Message m={m} grouped={grouped && !newDay && m.id !== newFrom} user={user} reminder={reminders.get(m.id)} saved={savedIds.has(m.id)} onSave={(on) => setSave(m.id, on)} editing={editingId === m.id} editText={editText} setEditText={setEditText}
                    onStartEdit={() => { setEditingId(m.id); setEditText(m.body); }} onSaveEdit={() => saveEdit(m)} onCancelEdit={() => setEditingId(null)}
                    onReact={(e) => react(m, e)} onThread={() => setThreadId(m.echo?.parent_id || m.id)} onPin={current.archived_at ? null : () => pin(m, !m.pinned_at)} onForward={m.poll ? null : () => setForwarding(m)} onMarkUnread={async () => {
                      try { await post(`/chat/messages/${m.id}/unread`); navigate('/chat'); toast(`Marked unread from ${m.user_name || 'this message'}’s message`); } catch (e) { toast(e.message, 'error'); }
                    }} onDelete={() => deleteMessage(m)} />
                  {lastMine && current.dm_key && seenAt >= m.created_at && current.dm_user_id !== user.id && <div className="seen-mark muted small" title={`Seen ${new Date(seenAt).toLocaleString()}`}>Seen</div>}
                  {lastMine && !current.dm_key && readers && <SeenBy readers={readers} at={m.created_at} everyone={(current.member_count || 0) - 1} />}
                </div>
              );
            })}
            {below > 0 && <div className="new-below"><button type="button" className="btn small primary" onClick={() => { const el = scroller.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); setBelow(0); }}>{belowText(below)}</button></div>}
          </div>
          {(files.length > 0 || uploading > 0) && (
            <ul className="pending-files" aria-label="Files to send">
              {files.map((f) => <li key={f.id}>{/^audio\//.test(f.mime || '') ? <audio controls src={`/api/files/${f.id}/raw`} aria-label={`Recording: ${f.name}`} /> : <><Icon name="attach" size={14} /> {f.name}</>} <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}><Icon name="close" size={14} /></button></li>)}
              {uploading > 0 && <li className="muted">Uploading {uploading}…</li>}
            </ul>
          )}
          {typing.line}
          {!current.archived_at && <MentionedAway text={text} skip={[user.id, current?.dm_user_id]} />}
          {current?.dm_key && current.dm_org && (
            <p className="chat-external small" role="note">
              <span className="pill ext">External · {current.dm_org}</span> <strong>{current.dm_name}</strong> works at {current.dm_org}, outside {user.org_name || 'your company'}. Be careful with passwords, payment details and confidential files; check unusual requests another way.
            </p>
          )}
          {awayDm && !current.archived_at && (
            <p className="chat-late small" role="status">
              <span aria-hidden="true">🌴</span> <strong>{awayDm.name}</strong> is away{awayDm.until ? ` until ${new Date(`${awayDm.until}T12:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : ''}{awayDm.subject && <span className="muted"> (“{awayDm.subject}”)</span>}.
            </p>
          )}
          {lateDm && !current.archived_at && (
            <p className="chat-late small" role="status">
              <span aria-hidden="true">🌙</span> It's {lateDm.local} for <strong>{lateDm.name}</strong>, outside their working hours.{' '}
              <button type="button" className="link-btn" disabled={(!text.trim() && !files.length) || uploading > 0}
                title={text.trim() || files.length ? '' : 'Write your message first'} onClick={() => scheduleAt(lateDm.next)}>
                Send when their day starts ({whenText(lateDm.next)})</button>
            </p>
          )}
          {!current.archived_at && current.can_post === false ? (
            <div className="banner archived-banner" role="note">📣 Only {(current.posters || []).map((id) => people.find((p) => p.id === id)?.name).filter(Boolean).join(', ') || 'some people'} (and admins) start conversations here. Reply in a thread to join in.</div>
          ) : current.archived_at ? (
            <div className="banner archived-banner">This channel is archived: it can be read but not written in.
              {canManage(current) && <button type="button" className="btn small" onClick={async () => { await patch(`/chat/channels/${current.id}`, { archived: false }); loadChannels(); }}>Unarchive</button>}</div>
          ) : <form className="composer" onSubmit={send} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); attach([...e.dataTransfer.files]); } }}>
            <ChatEmojiPicker up className="icon-btn" onPick={insertEmoji} />
            <button type="button" className="icon-btn" aria-label="Attach files" title="Attach files (or drop or paste them here)" onClick={() => fileInput.current.click()}><Icon name="attach" /></button>
            {/* What was said goes in the message box with it, to check before sending: read as well as played. */}
            <VoiceRecorder transcribe onDone={(file, ms, words) => { attach([file]); if (words) { setTextKept((v) => (v.trim() ? `${v.trimEnd()} ${words}` : words)); box.current?.focus(); } }} />
            <button type="button" className="icon-btn" aria-label="Create a poll" title="Ask a question with options to vote on" onClick={() => setPollOpen(true)}>📊</button>
            <button type="button" className="icon-btn" aria-label="Start a video meeting" title="Start a video meeting and share its link here" onClick={startMeeting}><Icon name="video" /></button>
            <input ref={fileInput} type="file" multiple hidden aria-label="Files to attach" onChange={(e) => { attach([...e.target.files]); e.target.value = ''; }} />
            {slashes.list}
            <textarea ref={box} rows={1} value={text} placeholder={`Message ${title}`} aria-label="Message" title="*bold*  _italic_  ~strike~  `code`  ```code block```  > quote" onChange={(e) => { replaceInBox(e, currentReplacements()); setText(e.target.value); keepDraft(e.target.value); mention.track(e.target.value, e.target.selectionStart); emo.track(e.target.value, e.target.selectionStart); typing.onType(e.target.value); }}
              onPaste={(e) => { const pasted = [...(e.clipboardData?.files || [])]; if (pasted.length) { e.preventDefault(); attach(pasted); } }}
              onKeyDown={(e) => {
                if (mention.keyDown(e) || emo.keyDown(e)) return;
                if (slashes.keyDown(e)) return;
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
                else if (e.key === 'ArrowUp' && !text && !e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && !current?.archived_at) {
                  // ↑ in an empty box changes your last message
                  const m = lastEditable(messages, user.id);
                  if (m) { e.preventDefault(); setEditingId(m.id); setEditText(m.body); }
                }
              }} />
            {mention.list}{emo.list}
            <Menu align="right" trigger={(p) => <button type="button" className="icon-btn" aria-label="Schedule message" title="Send later" disabled={(!text.trim() && !files.length) || uploading > 0} {...p}><Icon name="clock" /></button>}
              items={[...laterChoices().map(([label, at]) => ({ label: `${label} · ${whenText(at)}`, onClick: () => scheduleAt(at) })), '-', { label: 'Pick date and time…', icon: 'calendar', onClick: () => setPickingTime(true) }]} />
            <button className="icon-btn send" aria-label="Send" disabled={(!text.trim() && !files.length) || uploading > 0}><Icon name="send" /></button>
          </form>}
          {scheduled.length > 0 && !current.archived_at && (
            <button type="button" className="link-btn small scheduled-bar" onClick={() => setScheduledOpen(true)}>
              🕒 {scheduled.length} scheduled message{scheduled.length === 1 ? '' : 's'}{scheduled.some((x) => x.error) ? ' (one couldn’t be sent)' : ` · next ${whenText(scheduled[0].send_at)}`}
            </button>
          )}
        </>}
      </section>
      {current && threadId && <Thread key={threadId} id={threadId} channelId={channelId} channel={current} user={user} onClose={() => setThreadId(null)} />}
      {pickingTime && <ScheduleDialog title="Schedule message" confirm="Schedule" withinYear note={(at) => `It will be sent ${whenText(at)}, as if you sent it then, even if Workspace isn’t open.`}
        onClose={() => setPickingTime(false)} onPick={(at) => { setPickingTime(false); scheduleAt(at); }} />}
      {scheduledOpen && <ScheduledMessages list={scheduled} onClose={() => setScheduledOpen(false)} onChanged={loadScheduled} />}
      {forwarding && <ForwardDialog message={forwarding} channels={channels} currentId={channelId} onClose={() => setForwarding(null)} onSent={() => setForwarding(null)} />}
      {pollOpen && current && <PollDialog onClose={() => setPollOpen(false)} onSubmit={async (poll) => {
        stick.current = true;
        const msg = await post(`/chat/channels/${channelId}/messages`, { poll });
        setMessages((list) => (list.some((x) => x.id === msg.id) ? list : [...list, msg]));
        setPollOpen(false);
      }} />}
      {dialog === 'email' && <PromptModal title="Message someone at another company" label="Their email address" confirm="Start chat" onClose={() => setDialog(false)}
        onSubmit={async (email) => { const p = await get(`/users/lookup?email=${encodeURIComponent(email)}`); await openDm(p.id); }} />}
      {dialog === true && <NewChannel people={people.filter((p) => p.id !== user.id)} onClose={() => setDialog(false)}
        onMade={async (id) => { setDialog(false); await loadChannels(); navigate(`/chat/${id}`); }} />}
      {settingsOpen && current && !current.dm_key && <ChannelSettings channel={current} me={user} canManage={canManage(current)} people={people} onClose={() => setSettingsOpen(false)}
        onChanged={loadChannels} onLeft={async () => { setSettingsOpen(false); await loadChannels(); navigate('/chat'); }} />}
    </div>
  );
}

/** /status: set your status (cleared after the minutes, today or this week asked for), or clear it. Nothing is posted. */
async function setStatusFrom(slash, toast) {
  if (slash.clear) { await del('/users/me/status'); toast('Status cleared'); return; }
  const until = typeof slash.after === 'number' ? Date.now() + slash.after * 60e3 : untilFor(slash.after);
  const clear = { 30: '30m', 60: '1h', 240: '4h' }[slash.after] || (typeof slash.after === 'string' ? slash.after : '');
  const r = await put('/users/me/status', { emoji: slash.emoji, text: slash.text, until, clear });
  toast(`Status: ${[r.status.emoji, r.status.text].filter(Boolean).join(' ')} ${untilText(until)}`);
}

/** /dnd: pause notifications (for some minutes, or until 9:00 tomorrow), or turn them back on. Nothing is posted. */
/** /invite, /topic, /mute and /leave: about the conversation they're typed in. True when it was one of them. */
async function channelSlash(slash, c, { toast, navigate, reload }) {
  if (!['invite', 'topic', 'mute', 'leave', 'remind'].includes(slash.cmd)) return false;
  const name = c.dm_key ? 'this conversation' : `#${c.name}`;
  if (slash.cmd === 'remind') { // a reminder for you, linking back here
    const w = remindWhen(slash.text);
    if (w.error) throw new Error(w.error);
    let target = c;
    if (w.channel) { // "#launch": that channel, if you're in it
      target = (await get('/chat/channels')).channels.find((x) => !x.dm_key && x.name === w.channel && !x.left);
      if (!target) throw new Error(`You’re not in a channel called #${w.channel}`);
    }
    const r = await post(`/chat/channels/${target.id}/reminders`, { text: w.text, at: w.at, ...(w.for && { for: w.for }), ...(w.repeat && { repeat: w.repeat }), ...(w.post && { post: true }) });
    if (r.post) { toast(`I'll post in ${r.channel ? `#${r.channel}` : 'this conversation'} ${whenText(r.at)}${r.repeat ? ` (${describeRule(r.repeat, r.at).toLowerCase()})` : ''}: ⏰ Reminder: ${w.text}`); return true; }
    toast(`I'll remind ${r.for_name || 'you'} ${whenText(r.at)}${r.repeat ? ` (${describeRule(r.repeat, r.at).toLowerCase()})` : ''}: ${w.text}`);
    return true;
  }
  const names = (list) => (list.length === 1 ? list[0].name : `${list.slice(0, -1).map((u) => u.name).join(', ')} and ${list.at(-1).name}`);
  if (slash.cmd === 'invite') {
    if (c.dm_key) throw new Error('A direct message is just the two of you: start a group conversation or a channel for more');
    const r = await post(`/chat/channels/${c.id}/invite`, { usernames: slash.usernames });
    toast(r.added.length ? `Added ${names(r.added)} to ${name}` : r.already.length ? `Already in ${name}: ${names(r.already)}` : 'Nobody to add');
  } else if (slash.cmd === 'topic') {
    if (c.dm_key) throw new Error('Direct messages have no topic');
    await patch(`/chat/channels/${c.id}`, { topic: slash.topic, say: true });
    toast(slash.topic ? 'Topic set' : 'Topic cleared');
  } else if (slash.cmd === 'mute') {
    const until = slash.minutes ? Date.now() + slash.minutes * 60e3 : null;
    await post(`/chat/channels/${c.id}/mute`, slash.off ? { muted: false } : { muted: true, until });
    toast(slash.off ? `Unmuted ${name}` : until ? `Muted ${name} until ${whenText(until)}` : `Muted ${name}: only mentions will add to your unread count`);
  } else {
    if (c.dm_key) throw new Error('A direct message can’t be left: close it from the list instead');
    if (c.private) await del(`/chat/channels/${c.id}/members/me`);
    else await post(`/chat/channels/${c.id}/leave`, { left: true });
    toast(`You left ${name}`);
    navigate('/chat');
  }
  await reload?.();
  return true;
}

async function pauseFrom(slash, toast) {
  const now = new Date();
  const at = slash.off ? null : slash.tomorrow ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9).getTime() : now.getTime() + slash.minutes * 60e3;
  await pauseUntil(at);
  toast(at ? `Notifications paused until ${whenText(at)}` : 'Notifications are back on');
}

/**
 * /event: Calendar opens a new event from the words (quick add: a day, time, length, @people, a room), with the
 * people here invited in a direct message or private channel; saving posts its card here. No day or time: the
 * first time everyone is free (as the 📅 button). Nothing is posted until it's saved.
 */
async function eventFromSlash(slash, channel, { user, navigate, toast }) {
  const [members, directory, rooms] = await Promise.all([get(`/chat/channels/${channel.id}/members`), get('/users/directory'), get('/rooms').catch(() => [])]);
  const r = eventFromChat(slash.text, { channel, members, directory, rooms, me: user, today: localToday(), minutes: newEventMinutes(user.cal_prefs || DEFAULT_CAL_PREFS) });
  if (r.error) throw new Error(r.error);
  let { ev } = r;
  if (r.findTime) {
    const t = new Date(); t.setMinutes(0, 0, 0); t.setHours(t.getHours() + 1);
    ({ ev } = await withFreeTime({ ...ev, start: t.getTime(), end: t.getTime() + 30 * 60e3, all_day: 0 }));
  }
  navigate('/calendar', { state: { newEvent: ev } });
}

/** A thread beside the conversation: the message, its replies (live), and a box to reply. */
function Thread({ id, channelId, channel, user, onClose }) {
  const toast = useToast();
  const [parent, setParent] = useState(null);
  const [replies, setReplies] = useState([]);
  // Whether its replies count for you (you started it, replied or followed it, and didn't unfollow it).
  const [following, setFollowing] = useState(null);
  const [text, setText] = useState('');
  const [alsoSend, setAlsoSend] = useState(false); // the next reply also goes in the conversation
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const end = useRef();
  const box = useRef();
  const mention = useMentions(box, text, setText, { groups: true });
  const ownEmoji = useCompanyEmoji();
  const emo = useEmojiTyping(box, text, setText, ownEmoji.map((e) => ({ name: e.name, img: imageUrl(e.name) })));
  const slashes = useSlash(text, setText, box);
  const navigate = useNavigate();
  const typing = useTyping(channelId, id, user.id);
  useEffect(() => {
    setFollowing(null); setReplies([]);
    get(`/chat/messages/${id}/replies`).then((t) => { setParent(t.message); setReplies((cur) => mergeLatest(t.replies, cur)); setFollowing(t.following); }).catch((e) => { toast(e.message, 'error'); onClose(); });
    box.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => onLive((m) => {
    if (m.type === 'message' && m.message.parent_id === id) {
      setReplies((list) => (list.some((x) => x.id === m.message.id) ? list : [...list, m.message]));
      // Your first reply puts you in the thread (unless you unfollowed it).
      if (m.message.user_id === user.id) get(`/chat/messages/${id}/replies`).then((t) => setFollowing(t.following)).catch(() => {});
    } else if (m.type === 'chat-thread-follow' && m.message_id === id) setFollowing(m.following);
    else if (m.type === 'message-updated') {
      if (m.message.id === id) setParent(m.message);
      else setReplies((list) => list.map((x) => (x.id === m.message.id ? m.message : x)));
    } else if (m.type === 'message-deleted' && m.parent_id === id) setReplies((list) => list.filter((x) => x.id !== m.id));
    else if (m.type === 'chat-file-state') { setReplies((list) => withFileState(list, m)); setParent((p) => (p ? withFileState([p], m)[0] : p)); }
  }), [id]);
  // Sent what was waiting (a reply written offline): the thread as the server has it now.
  useEffect(() => {
    const again = () => get(`/chat/messages/${id}/replies`).then((t) => { setParent(t.message); setReplies(t.replies); }).catch(() => {});
    window.addEventListener('nw:changes-sent', again);
    return () => window.removeEventListener('nw:changes-sent', again);
  }, [id]);
  useLayoutEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [replies.length]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.modal-backdrop')) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const replace = (msg) => { if (msg.id === id) setParent(msg); else setReplies((list) => list.map((x) => (x.id === msg.id ? msg : x))); };
  // Reacting, editing and deleting work offline here too, as in the conversation (kept, and made when it's back).
  const react = (m, emoji) => post(`/chat/messages/${m.id}/reactions`, { emoji }).then(replace).catch(async (err) => {
    if (!unreachable(err) || m.pending) { toast(err.message, 'error'); return; }
    const reactions = toggleReaction(m.reactions, emoji, user);
    await keepChange({ method: 'POST', url: `/chat/messages/${m.id}/reactions`, body: { emoji }, user: user.id, label: `${emoji} on a message`, id: m.id, shown: { reactions } });
    replace({ ...m, reactions });
  });
  async function saveEdit(m) {
    const body = editText.trim();
    if (body === m.body) { setEditingId(null); return; }
    try { replace(await patch(`/chat/messages/${m.id}`, { body })); setEditingId(null); } catch (err) {
      if (!unreachable(err) || m.pending) { toast(err.message, 'error'); return; }
      await keepChange({ method: 'PATCH', url: `/chat/messages/${m.id}`, body: { body }, user: user.id, label: 'a message in Chat', id: m.id });
      replace({ ...m, body, offline: true }); setEditingId(null);
    }
  }
  async function remove(m) {
    try { await del(`/chat/messages/${m.id}`); if (m.id === id) onClose(); } catch (err) {
      if (!unreachable(err) || m.pending) { toast(err.message, 'error'); return; }
      await keepDelete({ url: `/chat/messages/${m.id}`, user: user.id, label: 'a message in Chat', id: m.id });
      toast('Message deleted on this device: deleted for everyone when the connection is back');
      if (m.id === id) onClose(); else { setReplies((list) => list.filter((x) => x.id !== m.id)); countReplies(-1); }
    }
  }
  /** A reply added or deleted offline: the thread's count goes up or down in the conversation (and its kept copy). */
  function countReplies(by) {
    const n = Math.max(0, (parent?.reply_count || 0) + by);
    setParent((p) => (p ? { ...p, reply_count: n } : p));
    patchKeptItem(id, { reply_count: n });
    window.dispatchEvent(new CustomEvent('nw:chat-replied', { detail: { id, n } }));
  }
  async function send(e) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setText(''); typing.sent();
    const added = (msg) => setReplies((list) => (list.some((x) => x.id === msg.id) ? list : [...list, msg]));
    // A slash command in a thread: the meeting link or poll is a reply here, a task links back to this thread.
    const slash = parseSlash(body);
    if (slash) {
      if (slash.error) { toast(slash.error, 'error'); setText(body); return; }
      try {
        if (await channelSlash(slash, channel, { toast, navigate })) { /* done */ }
        else if (slash.cmd === 'meet') {
          const m = await post('/meet', { title: parent?.body ? parent.body.slice(0, 80) : '' });
          added(await post(`/chat/channels/${channelId}/messages`, { body: `📹 Started a video meeting: ${location.origin}/meet/${m.code}`, parent_id: id }));
          window.open(`/meet/${m.code}`, '_blank', 'noopener');
        } else if (slash.cmd === 'poll') added(await post(`/chat/channels/${channelId}/messages`, { poll: { question: slash.question, options: slash.options, multi: false }, parent_id: id }));
        else if (slash.cmd === 'task') await addToTasksWithToast(toast, navigate, { title: slash.title, link: { url: `/chat/${channelId}?msg=${id}&thread=${id}`, label: 'Chat thread' } });
        else if (slash.cmd === 'status') await setStatusFrom(slash, toast);
        else if (slash.cmd === 'dnd') await pauseFrom(slash, toast);
        else if (slash.cmd === 'event') await eventFromSlash(slash, channel, { user, navigate, toast });
        else if (slash.cmd === 'thanks') { // in a thread: the thank-you is a reply here
          const who = (await get('/users/directory')).find((u) => u.username.toLowerCase() === slash.to);
          if (!who) throw new Error(`${slash.to} isn’t a colleague here`);
          const k = await post('/kudos', { to: who.id, message: slash.message, ...(slash.emoji && { emoji: slash.emoji }) });
          added(await post(`/chat/channels/${channelId}/messages`, { body: `${k.emoji} Thanks, ${who.name}: ${k.message}`, parent_id: id }));
          toast(`${k.emoji} Thanks sent to ${who.name}`);
        }
      } catch (err) { toast(err.message, 'error'); setText(body); }
      return;
    }
    try {
      const msg = await post(`/chat/channels/${channelId}/messages`, { body, parent_id: id, ...(alsoSend && { also_send: true }) });
      setReplies((list) => (list.some((x) => x.id === msg.id) ? list : [...list, msg])); setAlsoSend(false); checkLinkAccess(channelId, body, toast, user.org_name);
    }
    catch (err) {
      // No connection: the reply waits on this device (shown as waiting, also after reloading) and goes when it's back.
      if (unreachable(err)) {
        const pending = { id: `pending-${Date.now()}`, pending: true, channel_id: channelId, parent_id: id, user_id: user.id, user_name: user.name, body, files: [], reactions: [], created_at: Date.now() };
        await keepChange({ method: 'POST', url: `/chat/channels/${channelId}/messages`, body: { body, parent_id: id }, user: user.id, label: 'a reply in Chat' });
        await appendKept(`/chat/messages/${id}/replies`, pending);
        setReplies((list) => [...list, pending]);
        // The conversation counts it too (here and in its kept copy).
        countReplies(1);
        return;
      }
      toast(err.message, 'error'); setText(body);
    }
  }
  const item = (m, grouped) => (
    <Message key={m.id} m={m} grouped={grouped} user={user} editing={editingId === m.id} editText={editText} setEditText={setEditText}
      onStartEdit={() => { setEditingId(m.id); setEditText(m.body); }} onSaveEdit={() => saveEdit(m)} onCancelEdit={() => setEditingId(null)}
      onReact={(e) => react(m, e)} onDelete={() => remove(m)} />
  );
  return (
    <aside className="thread-panel" aria-label="Thread">
      <div className="row thread-head"><h2 className="grow">Thread</h2>
        {following !== null && <button type="button" className={`btn small ${following ? '' : 'primary'}`} aria-pressed={following}
          title={following ? 'Following: its replies count as unread for you and it’s in your Threads. Click to stop.' : 'Follow: its replies will count as unread for you and it’ll be in your Threads'}
          onClick={async () => {
            try { const r = await put(`/chat/messages/${id}/follow`, { follow: !following }); setFollowing(r.following); toast(r.following ? 'Following this thread' : 'Unfollowed: its replies won’t count as unread for you'); } catch (e) { toast(e.message, 'error'); }
          }}>{following ? '✓ Following' : 'Follow'}</button>}
        <button type="button" className="icon-btn" aria-label="Close thread" onClick={onClose}><Icon name="close" /></button></div>
      <div className="thread-body">
        {parent && item(parent, false)}
        {parent && <div className="thread-count muted small">{replies.length ? `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}` : 'No replies yet'}</div>}
        {replies.map((m, i) => item(m, !m.pending && i > 0 && replies[i - 1].user_id === m.user_id && m.created_at - replies[i - 1].created_at < 5 * 60e3))} {/* (one waiting to be sent keeps its own line: its note shows) */}
        <div ref={end} />
      </div>
      {typing.line}
      <form className="composer" onSubmit={send}>
        <ChatEmojiPicker up className="icon-btn" onPick={(ch) => setText((v) => v + ch)} />
        {slashes.list}
        <textarea ref={box} rows={1} value={text} placeholder="Reply… (/ for commands)" aria-label="Reply" onChange={(e) => { replaceInBox(e, currentReplacements()); setText(e.target.value); mention.track(e.target.value, e.target.selectionStart); emo.track(e.target.value, e.target.selectionStart); typing.onType(e.target.value); }}
          onKeyDown={(e) => { if (mention.keyDown(e) || emo.keyDown(e) || slashes.keyDown(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e); }} />
        {mention.list}{emo.list}
        <button className="icon-btn send" aria-label="Send reply" disabled={!text.trim()}><Icon name="send" /></button>
      </form>
      {channel?.can_post !== false && !channel?.archived_at && (
        <label className="thread-also muted small"><input type="checkbox" checked={alsoSend} onChange={(e) => setAlsoSend(e.target.checked)} />
          {' '}Also send to {channel?.dm_key ? 'the conversation' : `#${channel?.name || 'the channel'}`}</label>
      )}
    </aside>
  );
}

/** One message: text (or the box to change it), files, reactions, its thread, and hover actions. */
/** Under your latest message in a small private channel: who has read it (hover for each and when). */
function SeenBy({ readers, at, everyone }) {
  const { who, text } = seenBy(readers, at, everyone);
  if (!text) return null;
  return <div className="seen-mark muted small" title={who.map((x) => `${x.name}: ${new Date(x.read_at).toLocaleString()}`).join('\n')}>{text}</div>;
}

function Message({ m, grouped, user, editing, editText, setEditText, onStartEdit, onSaveEdit, onCancelEdit, onReact, onThread, onPin, onForward, onMarkUnread, onDelete, reminder, saved, onSave }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [picking, setPicking] = useState(false);
  const [reporting, setReporting] = useState(false); // Report as suspicious
  // ":" and a word while changing it offers emoji, as in the message box.
  const editBox = useRef(null);
  const ownEmoji = useCompanyEmoji();
  const editEmo = useEmojiTyping(editBox, editText ?? '', setEditText, editing ? ownEmoji.map((e) => ({ name: e.name, img: imageUrl(e.name) })) : []);
  const [savingTo, setSavingTo] = useState(null); // { messageId, file }: Save to a folder…
  const [card, setCard] = useState(false); // the author's card
  const [taskBump, setTaskBump] = useState(0); // (a task just made from it: show the count at once)
  const taskUrl = `/chat/${m.channel_id}?msg=${m.id}${m.parent_id ? `&thread=${m.parent_id}` : ''}`;
  const toTask = () => addToTasksWithToast(toast, navigate, {
    // A shared email: its subject (and who it's from, in the notes) when the message has no words of its own.
    title: titleFromText(m.body) || (m.poll ? m.poll.question : m.email ? (m.email.subject || '(no subject)') : 'Chat message'),
    ...(m.email && { notes: `Email from ${m.email.from?.name || m.email.from?.address || 'someone'}${m.email.subject ? `: ${m.email.subject}` : ''}${m.email.text ? `\n\n${m.email.text.slice(0, 500)}` : ''}` }),
    ...(!m.email && !m.poll && dueFromText(m.body)), // (due on the day the message names, if it names one)
    link: { url: taskUrl, label: `Chat message from ${m.user_name || 'someone'}` },
  }).then(() => setTaskBump((n) => n + 1));
  // Save to Notes: a note of your own with the message, who wrote it where and when, and a link back to it.
  const toNote = async () => {
    try {
      const n = await get(`/chat/messages/${m.id}/note?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')}`);
      const made = await post('/notes', n);
      toast(`Saved to Notes: ${made.title}`, 'info', { action: { label: 'Open', onClick: () => navigate(`/notes?note=${made.id}`) } });
    } catch (e) { toast(e.message, 'error'); }
  };
  const copyLink = async () => {
    const url = messageLink(m);
    try { await navigator.clipboard.writeText(url); toast('Link to the message copied: paste it in a conversation, an email or a document'); } catch { toast(url); }
  };
  const remind = async (at) => {
    try { await post(`/chat/messages/${m.id}/remind`, { at }); toast(at ? `I'll remind you ${whenText(at)}` : 'Reminder removed'); } catch (e) { toast(e.message, 'error'); }
  };
  const soon = [['In 20 minutes', Date.now() + 20 * 60e3], ['In 1 hour', Date.now() + 36e5], ...laterChoices()];
  return (
    <div className={`msg ${grouped ? 'grouped' : ''} ${m.pinned_at ? 'pinned' : ''}`} data-mid={m.id} tabIndex={-1} /* tapped on a touch screen: shows its actions */>
      {grouped ? <span className="msg-gutter" /> : m.user_id ? <button type="button" className="avatar-btn" aria-label={`About ${m.user_name}`} onClick={() => setCard(true)}><Avatar name={m.user_name || 'Deleted user'} size={36} userId={m.user_id} /></button> : m.bot ? <span className="msg-bot-avatar" aria-hidden="true">🤖</span> : <Avatar name="Deleted user" size={36} />}
      {card && <PersonCard userId={m.user_id} onClose={() => setCard(false)} />}
      <div className="msg-body">
        {!grouped && <div className="msg-meta">{m.user_id ? <><button type="button" className="link-btn msg-author" onClick={() => setCard(true)}><strong>{m.user_name}</strong></button>{m.user_org_id && user?.org_id && m.user_org_id !== user.org_id && <span className="pill ext small" title={`${m.user_org}, outside your company`}>External · {m.user_org}</span>}</> : m.bot ? <><strong>{m.bot}</strong> <span className="pill small" title="Posted by a webhook">App</span></> : <strong>Deleted user</strong>} <span className="muted small">{new Date(m.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>{m.pending && <span className="pill small msg-pending" title="Written offline">Sends when the connection is back</span>}{m.offline && !m.pending && <span className="pill small msg-pending" title="Changed offline (edited or reacted to): saved when the connection is back">Not sent yet</span>}</div>}
        {m.pinned_at && <div className="msg-pinned muted small">📌 Pinned by {m.pinned_by_name || 'someone'}</div>}
        {m.echo && (
          <div className="msg-echo muted small">↳ Replied to a thread: {m.echo.parent?.deleted ? <em>This message was deleted.</em> : <>“{(m.echo.parent?.body || '').slice(0, 80)}{(m.echo.parent?.body || '').length > 80 ? '…' : ''}”{m.echo.parent?.user_name ? ` (${m.echo.parent.user_name})` : ''}</>}
            {onThread && <> · <button type="button" className="link-btn small" onClick={onThread}>View thread</button></>}</div>
        )}
        {reminder && <div className="msg-reminder muted small">⏰ I'll remind you {whenText(reminder)} <button type="button" className="link-btn small" onClick={() => remind(null)}>Cancel</button></div>}
        {picking && <ScheduleDialog title="Remind me" confirm="Remind me" withinYear note={(at) => `You'll get a notification ${whenText(at)}, linking back to this message.`}
          onClose={() => setPicking(false)} onPick={(at) => { setPicking(false); remind(at); }} />}
      {savingTo && <SaveToFolder messageId={savingTo.messageId} file={savingTo.file} onClose={() => setSavingTo(null)} />}
        {editing ? (
          <form className="msg-edit" onSubmit={(e) => { e.preventDefault(); onSaveEdit(); }}>
            <textarea ref={editBox} autoFocus aria-label="Change the message" value={editText} rows={Math.min(6, editText.split('\n').length)} onChange={(e) => { replaceInBox(e, currentReplacements()); setEditText(e.target.value); editEmo.track(e.target.value, e.target.selectionStart); }}
              onKeyDown={(e) => { if (editEmo.keyDown(e)) return; if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSaveEdit(); } else if (e.key === 'Escape') { e.preventDefault(); onCancelEdit(); } }} />
            {editEmo.list}
            <span className="muted small">Enter to save · Esc to cancel</span>
          </form>
        ) : m.deleted_at ? <div className="msg-text msg-deleted muted"><em>This message was deleted.</em></div>
          : m.poll ? <Poll m={m} user={user} />
          : m.body && <div className="msg-text"><Formatted text={m.body} me={user.username} />{m.edited_at && <span className="muted small edited" title={`Edited ${new Date(m.edited_at).toLocaleString()}`}> (edited)</span>}<MeetJoin body={m.body} />{/^📞 Missed call from /.test(m.body) && m.user_id && m.user_id !== user.id && <CallBack userId={m.user_id} />}</div>}
        {m.forwarded && (
          <blockquote className="msg-forwarded" aria-label={`Forwarded message from ${m.forwarded.name}`}>
            <div className="muted small">↪ Forwarded · <strong>{m.forwarded.name}</strong>{m.forwarded.where ? ` in #${m.forwarded.where}` : ''} · {new Date(m.forwarded.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
            {m.forwarded.body && <div className="msg-text"><Formatted text={m.forwarded.body} me={user.username} /></div>}
            <FileCards text={m.forwarded.body} />
          </blockquote>
        )}
        {m.contact && <ContactInMessage m={m} />}
        {m.email && <EmailInMessage e={m.email} />}
        {m.link_like?.length > 0 && <p className="msg-link-warn small" role="note">⚠ {m.link_like.map((l) => `${l.host} is made to look like ${l.like}`).join('; ')}, but it isn’t. Don’t sign in or pay there; go to the real site yourself.</p>}
        {!editing && <FileCards text={m.body} />}
        {!editing && <MessageCards text={m.body} self={m.id} />}
        {!editing && <TaskCards text={m.body} />}
        {!editing && <EventCards text={m.body} />}
        {!editing && <NoteCards text={m.body} />}
        {!editing && <FormCards text={m.body} />}
        {!editing && m.preview && (
          <a className="link-preview" href={m.preview.url} target="_blank" rel="noopener noreferrer" aria-label={`Link: ${m.preview.title}`}>
            <span className="link-site small muted">{m.preview.site}</span>
            <strong>{m.preview.title}</strong>
            {m.preview.description && <span className="small">{m.preview.description}</span>}
          </a>
        )}
        {m.files?.length > 0 && <MessageFiles m={m} mine={m.user_id === user.id} />}
        {(m.tasks_open > 0 || taskBump > 0) && <div className="msg-tasks"><TasksAbout url={taskUrl} what="message" bump={taskBump} /></div>}
        {m.reactions?.length > 0 && (
          <div className="reactions">
            {m.reactions.map((r) => {
              const mine = r.users.some((u) => u.id === user.id);
              return <button key={r.emoji} type="button" className={`reaction ${mine ? 'mine' : ''}`} aria-pressed={mine} title={r.users.map((u) => u.name).join(', ')}
                aria-label={`${r.emoji} ${r.users.length}: ${r.users.map((u) => u.name).join(', ')}`} onClick={() => onReact(r.emoji)}><ReactionEmoji emoji={r.emoji} /> {r.users.length}</button>;
            })}
          </div>
        )}
        {onThread && m.reply_count > 0 && (
          <button type="button" className="thread-summary" onClick={onThread}>
            <span className="thread-faces">{(m.repliers || []).map((n) => <Avatar key={n} name={n} size={20} />)}</span>
            <strong>{m.reply_count} {m.reply_count === 1 ? 'reply' : 'replies'}</strong>
            <span className="muted small">Last reply {timeOrDay(m.last_reply_at)}</span>
          </button>
        )}
      </div>
      {reporting && (
        <ConfirmModal title="Report this message as suspicious?" confirm="Report" onClose={() => setReporting(false)}
          message={`Your company's admins are told about ${m.user_name || m.bot || 'the sender'} (in Admin → Phishing) so they can warn everyone or take it up with their company. Don't click its links or open its files meanwhile.`}
          onConfirm={async () => { const r = await post(`/chat/messages/${m.id}/report`, {}); toast(r.already ? 'You reported this one already' : 'Reported: your admins have been told'); }} />
      )}
      {!m.deleted_at && <div className="msg-actions">
        {['👍', '❤️', '😂'].map((e) => <button key={e} type="button" className="icon-btn" aria-label={`React with ${e}`} onClick={() => onReact(e)}>{e}</button>)}
        <ChatEmojiPicker className="icon-btn" label="Add a reaction" onPick={(e) => onReact(e)} />
        {onThread && <button type="button" className="icon-btn" aria-label="Reply in thread" title="Reply in thread" onClick={onThread}><Icon name="reply" size={16} /></button>}
        <Menu align="right" trigger={(p) => <button type="button" className="icon-btn" aria-label="Remind me about this" title="Remind me about this" {...p}><Icon name="clock" size={16} /></button>}
          items={[...soon.map(([label, at]) => ({ label: `${label} · ${whenText(at)}`, onClick: () => remind(at) })), '-', { label: 'Pick date and time…', icon: 'calendar', onClick: () => setPicking(true) }]} />
        {onSave && <button type="button" className={`icon-btn ${saved ? 'on' : ''}`} aria-pressed={!!saved} aria-label={saved ? 'Remove from Saved' : 'Save for later'} title={saved ? 'Saved (click to remove)' : 'Save for later'} onClick={() => onSave(!saved)}>🔖</button>}
        {onMarkUnread && m.user_id !== user.id && <button type="button" className="icon-btn" aria-label="Mark unread from here" title="Mark unread from here" onClick={onMarkUnread}><Icon name="markunread" size={16} /></button>}
        {onForward && <button type="button" className="icon-btn" aria-label="Forward" title="Forward to another conversation" onClick={onForward}><Icon name="forward" size={16} /></button>}
        {m.user_id !== user.id && (m.bot || (m.user_org_id && m.user_org_id !== user.org_id)) && <button type="button" className="icon-btn" aria-label="Report as suspicious" title="Report as suspicious (to your admins)" onClick={() => setReporting(true)}><Icon name="report" size={16} /></button>}
        <button type="button" className="icon-btn" aria-label="Copy link to message" title="Copy link to message" onClick={copyLink}><Icon name="link" size={16} /></button>
        <button type="button" className="icon-btn" aria-label="Add to Tasks" title="Add to Tasks" onClick={toTask}><Icon name="check" size={16} /></button>
        <button type="button" className="icon-btn" aria-label="Save to Notes" title="Save to Notes" onClick={toNote}><Icon name="note" size={16} /></button>
        {!m.poll && <button type="button" className="icon-btn" aria-label="Create event" title="Create event: a new event in Calendar from this message, to set and save" onClick={() => navigate('/calendar', { state: { newEvent: eventFromMessage(m, messageLink(m)) } })}><Icon name="calendar" size={16} /></button>}
        {m.files?.some((f) => !f.gone) && m.user_id !== user.id && <Menu align="right" trigger={(p) => <button type="button" className="icon-btn" aria-label="Save to Drive" title="Save to Drive" {...p}><Icon name="folder" size={16} /></button>}
          items={m.files.filter((f) => !f.gone).flatMap((f, _, live) => saveItems(toast, navigate, m.id, f, setSavingTo, live.length > 1))} />}
        {onPin && !m.parent_id && <button type="button" className="icon-btn" aria-label={m.pinned_at ? 'Unpin message' : 'Pin message'} title={m.pinned_at ? 'Unpin' : 'Pin to the conversation'} onClick={onPin}>📌</button>}
        {m.user_id === user.id && !m.poll && <button type="button" className="icon-btn" aria-label="Edit message" onClick={onStartEdit}><Icon name="edit" size={16} /></button>}
        {(m.user_id === user.id || user.is_admin) && (
          <button className="icon-btn" aria-label="Delete message" onClick={onDelete}><Icon name="trash" size={16} /></button>
        )}
      </div>}
    </div>
  );
}

/** A poll in a message: the question, a bar per option with who chose it, and voting (live for everyone). */
/**
 * After sending links to Drive files: if some people in the conversation can't open one, say so;
 * when it's yours, offer to share it with them (in a company-wide channel: with the whole company).
 */
async function checkLinkAccess(channelId, body, toast, orgName) {
  for (const { id } of fileLinksIn(body)) {
    let gap, file;
    try { [gap, file] = await Promise.all([get(`/chat/channels/${channelId}/missing-access?file=${id}`), get(`/files/${id}`)]); } catch { continue; }
    if (!gap.total) continue;
    const who = gap.everyone ? `${gap.total} ${gap.total === 1 ? 'person' : 'people'} here` : gap.people.map((p) => p.name).join(', ');
    if (!gap.can_share) { toast(`${who} can't open “${file.name}”. Ask its owner to share it.`, 'info', { duration: 10000 }); continue; }
    const share = gap.everyone
      ? { label: `Share with everyone at ${orgName}`, run: () => put(`/files/${id}/company`, { role: 'viewer' }), done: `Everyone at ${orgName} can view “${file.name}”` }
      : { label: 'Share with them', run: async () => {
        const now = await get(`/files/${id}/shares`);
        if (await withDataCheck((more) => put(`/files/${id}/shares`, { shares: [...now.map((x) => ({ user_id: x.user_id, role: x.role })), ...gap.people.map((p) => ({ user_id: p.id, role: 'viewer' }))], ...more })) === undefined) throw new Error(`“${file.name}” wasn’t shared`);
      }, done: `Shared “${file.name}” with ${who} (can view)` };
    toast(`${who} can't open “${file.name}”`, 'info', { duration: 15000, action: { label: share.label, onClick: () => share.run().then(() => toast(share.done)).catch((e) => toast(e.message, 'error')) } });
  }
}

/** Forward a message: pick a conversation you can write in, add a note if you like. */
// Keyword alerts: words (or short phrases) that tell you when they're said in a channel.
function KeywordsDialog({ onClose }) {
  const toast = useToast();
  const [text, setText] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { get('/chat/keywords').then((r) => setText(r.keywords.join(', '))).catch((e) => setError(e.message)); }, []);
  async function save(e) {
    e.preventDefault();
    try {
      const r = await put('/chat/keywords', { keywords: text });
      toast(r.keywords.length ? `You’ll be told about ${r.keywords.map((k) => `“${k}”`).join(', ')}` : 'Keyword alerts off');
      onClose();
    } catch (err) { setError(err.message); }
  }
  return (
    <Modal title="Keyword alerts" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <p className="muted">When a message in a channel you’re in has one of these words, you’re told as if you’d been mentioned, and it shows under Mentions. Not in channels you’ve muted.</p>
        <label className="field"><span>Words or short phrases, separated by commas</span>
          <input autoFocus value={text ?? ''} disabled={text === null} placeholder="deploy, invoice, Project Falcon" onChange={(e) => { setText(e.target.value); setError(''); }} /></label>
        {error && <p className="error">{error}</p>}
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={text === null}>Save</button></div>
      </form>
    </Modal>
  );
}

// Ctrl+K: type part of a channel's or person's name, pick with ↑ ↓ and Enter (or a click).
function JumpDialog({ items, onClose, onPick }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const choices = jumpChoices(items, q);
  const pick = (it) => it && onPick(it);
  return (
    <Modal title="Jump to" onClose={onClose}>
      <div className="stack jump-dialog">
        <input autoFocus type="search" aria-label="Jump to a conversation or person" placeholder="A channel or a person’s name" value={q}
          role="combobox" aria-expanded="true" aria-controls="jump-choices" aria-activedescendant={choices[at] ? `jump-${at}` : undefined}
          onChange={(e) => { setQ(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, choices.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
            else if (e.key === 'Enter') { e.preventDefault(); pick(choices[at]); }
          }} />
        {!choices.length ? <p className="muted">{q.trim() ? `Nothing called “${q.trim()}”` : 'No conversations yet'}</p> : (
          <ul id="jump-choices" role="listbox" aria-label="Choices" className="jump-list">
            {choices.map((it, i) => (
              <li key={`${it.kind}:${it.id}`} id={`jump-${i}`} role="option" aria-selected={i === at} className={`jump-item ${i === at ? 'active' : ''}`}
                onMouseMove={(e) => { if (moved(e) && i !== at) setAt(i); }} onMouseDown={(e) => { e.preventDefault(); pick(it); }}>
                <span aria-hidden="true">{it.kind === 'channel' ? (it.private ? '🔒' : '#') : '👤'}</span>
                <span className="grow ellipsis">{it.kind === 'channel' ? it.label.slice(1) : it.label}{it.archived && <span className="muted small"> · archived</span>}
                  {it.kind === 'person' && <span className="muted small"> · {it.sub ? `${it.sub} · ` : ''}start a direct message</span>}</span>
                {it.unread > 0 && <span className="badge">{it.unread}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">↑ ↓ to choose · Enter to open · Esc to close</p>
      </div>
    </Modal>
  );
}

function ForwardDialog({ message, channels, currentId, onClose, onSent }) {
  const toast = useToast();
  const open = latestFirst(channels); // the latest conversation first (not this one: it's here already)
  const [to, setTo] = useState(open.find((c) => c.id !== currentId)?.id || open[0]?.id || '');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const name = conversationName;
  async function submit(e) {
    e.preventDefault();
    try {
      await post(`/chat/messages/${message.id}/forward`, { channel_id: to, body: note });
      onSent(to);
      toast(`Forwarded to ${name(open.find((c) => c.id === to))}`);
    } catch (err) { setError(err.message); }
  }
  return (
    <Modal title="Forward message" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <blockquote className="msg-forwarded"><div className="muted small">{message.forwarded ? message.forwarded.name : message.user_name}</div>
          <div className="ellipsis">{(message.body || message.forwarded?.body || (message.files?.length ? `📎 ${message.files.map((f) => f.name).join(', ')}` : '')).slice(0, 200)}</div></blockquote>
        <ConversationPick conversations={open} value={to} onChange={setTo} />
        <label className="field"><span>Add a message (optional)</span><textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={8000} /></label>
        {error && <p className="error">{error}</p>}
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!to}>Forward</button></div>
      </form>
    </Modal>
  );
}

function Poll({ m, user }) {
  const toast = useToast();
  const navigate = useNavigate();
  const p = m.poll;
  // Your choice: from the votes, or (an anonymous poll, whose votes don't say who) as the server told you, kept through live updates.
  const [ownChoice, setOwnChoice] = useState(p.mine ?? null);
  useEffect(() => { if (p.mine) setOwnChoice(p.mine); }, [p.mine]);
  const mine = p.anonymous ? (ownChoice || []) : p.options.filter((o) => o.votes.some((v) => v.id === user.id)).map((o) => o.id);
  const count = (o) => o.count ?? o.votes.length;
  const most = Math.max(1, ...p.options.map(count));
  const [, tick] = useState(0);
  useEffect(() => { // (shown closed when its closing time comes)
    if (p.closed_at || !p.closes_at || p.closes_at <= Date.now()) return undefined;
    const t = setTimeout(() => tick((n) => n + 1), Math.min(2 ** 31 - 1, p.closes_at - Date.now() + 500));
    return () => clearTimeout(t);
  }, [p.closed_at, p.closes_at]);
  const closed = !!p.closed_at || (!!p.closes_at && p.closes_at <= Date.now());
  const vote = (id) => {
    const next = p.multi ? (mine.includes(id) ? mine.filter((x) => x !== id) : [...mine, id]) : (mine.includes(id) ? [] : [id]);
    post(`/chat/messages/${m.id}/vote`, { options: next }).then((r) => setOwnChoice(r.poll?.mine ?? next)).catch((e) => toast(e.message, 'error'));
  };
  return (
    <div className="poll" role="group" aria-label={`Poll: ${p.question}`}>
      <div className="poll-q"><strong>📊 {p.question}</strong></div>
      <div className="muted small">{closed ? 'Closed' : p.multi ? 'Choose any' : 'Choose one'} · {p.voters} {p.voters === 1 ? 'person' : 'people'} voted{p.anonymous ? ' · Anonymous: nobody sees who chose what' : ''}{!closed && p.closes_at ? ` · Closes ${whenText(p.closes_at)}` : ''}</div>
      <ul className="poll-options">
        {p.options.map((o) => {
          const chosen = mine.includes(o.id);
          const names = o.votes.map((v) => v.name).join(', ');
          return (
            <li key={o.id}>
              <button type="button" className={`poll-option ${chosen ? 'chosen' : ''}`} disabled={closed} aria-pressed={chosen}
                aria-label={`${o.text}: ${count(o)} vote${count(o) === 1 ? '' : 's'}`} title={p.anonymous ? `${count(o)} vote${count(o) === 1 ? '' : 's'}` : names || 'No votes yet'} onClick={() => vote(o.id)}>
                <span className="poll-bar" style={{ width: `${(count(o) / most) * 100}%` }} aria-hidden="true" />
                <span className="poll-mark" aria-hidden="true">{chosen ? (p.multi ? '☑' : '◉') : (p.multi ? '☐' : '○')}</span>
                <span className="grow poll-text">{o.text}</span>
                <span className="poll-count">{count(o)}</span>
              </button>
              {names && <div className="muted small poll-names">{names}</div>}
            </li>
          );
        })}
      </ul>
      {!closed && p.add_options && p.options.length < 10 && (
        <form className="row poll-add" onSubmit={(e) => {
          e.preventDefault();
          const box = e.currentTarget.elements.option, text = box.value.trim();
          if (!text) return;
          post(`/chat/messages/${m.id}/poll/options`, { text }).then(() => { box.value = ''; }).catch((err) => toast(err.message, 'error'));
        }}>
          <input name="option" className="grow" maxLength={200} placeholder="Add an option" aria-label={`Add an option to: ${p.question}`} />
          <button className="btn small">Add</button>
        </form>
      )}
      {m.user_id === user.id && (
        <button type="button" className="link-btn small" onClick={() => post(`/chat/messages/${m.id}/poll/close`, { closed: !closed }).catch((e) => toast(e.message, 'error'))}>{closed ? 'Reopen poll' : 'Close poll'}</button>
      )}
      <button type="button" className="link-btn small" title="The results in a new spreadsheet in your Drive" onClick={async () => {
        try { const r = await post(`/chat/messages/${m.id}/poll/sheet`, {}); toast(`Made “${r.name}” in your Drive`, 'info', { action: { label: 'Open', onClick: () => navigate(`/sheets/${r.id}`) } }); } catch (e) { toast(e.message, 'error'); }
      }}>Results in Sheets</button>
      <button type="button" className="link-btn small" title="The results as a slide with a chart, in a new presentation in your Drive" onClick={async () => {
        try { const r = await post(`/chat/messages/${m.id}/poll/slides`, {}); toast(`Made “${r.name}” in your Drive`, 'info', { action: { label: 'Open', onClick: () => navigate(`/slides/${r.id}`) } }); } catch (e) { toast(e.message, 'error'); }
      }}>Results as a slide</button>
    </div>
  );
}

/** Your scheduled messages in a conversation: when, what, and Send now or Delete. */
function ScheduledMessages({ list, onClose, onChanged }) {
  const toast = useToast();
  const run = (fn, msg) => async () => { try { await fn(); toast(msg); onChanged(); } catch (e) { toast(e.message, 'error'); } };
  return (
    <Modal title="Scheduled messages" onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      {!list.length ? <p className="muted">Nothing is waiting to be sent here.</p> : (
        <ul className="scheduled-list">
          {list.map((m) => (
            <li key={m.id}>
              <div className="muted small">{m.error ? <span className="error">Couldn’t be sent: {m.error}</span> : `Sends ${whenText(m.send_at)}`}</div>
              <div className="scheduled-text">{m.body || (m.files.length ? `📎 ${m.files.map((f) => f.name).join(', ')}` : '')}</div>
              <div className="row">
                <button type="button" className="btn small" onClick={run(() => post(`/chat/scheduled/${m.id}/send`, {}), 'Sent')}>Send now</button>
                <button type="button" className="btn small danger" onClick={run(() => del(`/chat/scheduled/${m.id}`), 'Deleted')}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** Ask a question: 2–10 options, one choice or several. */
function PollDialog({ onClose, onSubmit }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [addOptions, setAddOptions] = useState(false);
  const [closes, setCloses] = useState(''); // '' (never), or hours from now
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    try { await onSubmit({ question, options, multi, ...(anonymous && { anonymous: true }), ...(addOptions && { add_options: true }), ...(closes && { closes_at: Date.now() + Number(closes) * 36e5 }) }); } catch (err) { setError(err.message); }
  }
  return (
    <Modal title="Create a poll" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label className="field"><span>Question</span><input autoFocus required maxLength={300} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. Where shall we have lunch?" /></label>
        {options.map((o, i) => (
          <div key={i} className="row">
            <label className="field grow"><span>Option {i + 1}</span><input maxLength={200} value={o} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} /></label>
            {options.length > 2 && <button type="button" className="icon-btn" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(options.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>}
          </div>
        ))}
        {options.length < 10 && <button type="button" className="link-btn" onClick={() => setOptions([...options, ''])}>+ Add an option</button>}
        <label className="check"><input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} /> People can choose more than one</label>
        <label className="check"><input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} /> Anonymous: show how many chose each, not who</label>
        <label className="check"><input type="checkbox" checked={addOptions} onChange={(e) => setAddOptions(e.target.checked)} /> Others can add options</label>
        <label className="field"><span>Closes</span>
          <select value={closes} onChange={(e) => setCloses(e.target.value)}>
            <option value="">When you close it</option><option value="1">In an hour</option><option value="4">In 4 hours</option><option value="24">In a day</option><option value="72">In 3 days</option><option value="168">In a week</option>
          </select></label>
        {error && <p className="error">{error}</p>}
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Post poll</button></div>
      </form>
    </Modal>
  );
}

// What each linked file is, fetched once per page (null: you can't open it, or it's gone).
const fileInfo = new Map();
const infoOf = (id) => {
  if (!fileInfo.has(id)) fileInfo.set(id, get(`/files/${id}`).catch(() => null));
  return fileInfo.get(id);
};
const OPEN = { doc: (id) => `/docs/${id}`, sheet: (id) => `/sheets/${id}`, slides: (id) => `/slides/${id}`, folder: (id) => `/drive/folder/${id}` };
const KIND_NAME = { doc: 'Document', sheet: 'Spreadsheet', slides: 'Presentation', folder: 'Folder', file: 'File' };

/** What to ask the server about a link's place (#slide=…, #tab=…, #a-heading), or null (a sheet says it itself). */
const placeQuery = (hash) => {
  if (!hash) return null;
  const m = /^#(slide|tab)=([\w-]{1,64})$/.exec(hash);
  if (m) return `${m[1]}=${encodeURIComponent(m[2])}`;
  if (/^#(?!bm-)[\p{L}\p{N}-]{1,90}$/u.test(hash)) return `heading=${encodeURIComponent(hash.slice(1))}`;
  return null;
};

/** Links to Workspace files in a message, shown as cards: what it is, whose, and a way in. */
function FileCards({ text }) {
  const links = fileLinksIn(text);
  const [info, setInfo] = useState({});
  const [places, setPlaces] = useState({}); // a slide's number, a tab's title, a heading's words (from the server)
  useEffect(() => {
    let alive = true;
    for (const l of links) infoOf(l.id).then((f) => { if (alive) setInfo((x) => ({ ...x, [l.id]: f || false })); });
    for (const l of links) {
      const qs = l.line ? `line=${l.line}${l.to ? `&to=${l.to}` : ''}` : placeQuery(l.hash); // (a line of a text file: how it reads)
      if (qs) get(`/files/${l.id}/place?${qs}`).then((r) => { if (alive) setPlaces((x) => ({ ...x, [l.id]: r.words })); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!links.length) return null;
  return (
    <div className="file-cards">
      {links.map((l) => {
        const f = info[l.id];
        if (f === undefined) return null;
        const place = places[l.id] || l.place;
        if (f === false) {
          return (
            <Link key={l.id} className="file-card none" to={`/access/${l.id}`}>
              <Icon name="lock" size={22} />
              <span className="grow"><strong>A file you can’t open</strong><span className="muted small">Ask for access</span></span>
            </Link>
          );
        }
        return (
          <Link key={l.id} className="file-card" to={OPEN[f.kind] ? `${OPEN[f.kind](f.id)}${l.hash || ''}` : `/drive?preview=${f.id}${l.line ? `&line=${l.line}${l.to ? `-${l.to}` : ''}` : ''}`} aria-label={`${KIND_NAME[f.kind] || 'File'}: ${f.name}${place ? ` (${place})` : ''}`}>
            <Icon name={f.kind === 'folder' ? 'folder' : f.kind} size={22} className={`ft ft-${f.kind}`} />
            <span className="grow"><strong>{f.name}</strong>{place && <span className="small file-card-place">{place}</span>}<span className="muted small">{KIND_NAME[f.kind] || 'File'} · {f.owner_name}{f.role === 'viewer' ? ' · you can view' : f.role === 'commenter' ? ' · you can comment' : f.role === 'editor' ? ' · you can edit' : ''}</span></span>
          </Link>
        );
      })}
    </div>
  );
}

/** A contact sent in a message: its details, and Add to my contacts. */
function ContactInMessage({ m }) {
  const toast = useToast();
  const navigate = useNavigate();
  const k = m.contact;
  const [saved, setSaved] = useState(false);
  const save = async () => {
    try {
      const r = await post(`/chat/messages/${m.id}/contact/save`);
      setSaved(true);
      toast(r.existing ? `${k.name} is already in your contacts` : `${k.name} added to your contacts`, 'info', { action: { label: 'Open Contacts', onClick: () => navigate('/contacts') } });
    } catch (e) { toast(e.message, 'error'); }
  };
  const emails = [k.email, ...(k.more_emails || []).map((x) => x.value)].filter(Boolean);
  const phones = [k.phone, ...(k.more_phones || []).map((x) => x.value)].filter(Boolean);
  return (
    <div className="msg-card contact-card" role="group" aria-label={`Contact: ${k.name}`}>
      <span className="msg-card-meta"><Avatar name={k.name} size={28} /> <span className="stack-tight"><strong>{k.name}</strong>{(k.title || k.company) && <span className="muted small">{[k.title, k.company].filter(Boolean).join(' · ')}</span>}</span></span>
      {emails.map((e) => <a key={e} className="small" href={`mailto:${e}`}>{e}</a>)}
      {phones.map((p) => <a key={p} className="small" href={`tel:${p}`}>{p}</a>)}
      {k.address && <span className="small muted">{k.address}</span>}
      {k.website && <a className="small" href={k.website} target="_blank" rel="noopener noreferrer">{k.website.replace(/^https?:\/\//, '')}</a>}
      <button type="button" className="btn small form-card-go" disabled={saved} onClick={save}>{saved ? '✓ In your contacts' : 'Add to my contacts'}</button>
    </div>
  );
}

/** An email shared from Mail: who it's from and to, its subject and date, the start of its text, attachment names. */
function EmailInMessage({ e }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const toast = useToast();
  const mail = useMailStatus();
  // Open in Mail: for whoever has the email in their own mailbox too (it was sent to them as well, say).
  const openInMail = async () => {
    try { const r = await get(`/mail/find?message_id=${encodeURIComponent(e.message_id)}`); navigate(`/mail/${encodeURIComponent(r.folder)}/${r.uid}`); }
    catch { toast('This email isn’t in your mailbox: ask whoever shared it to forward it to you', 'error'); }
  };
  const reply = () => {
    const subject = /^re:/i.test(e.subject || '') ? e.subject : `Re: ${e.subject || ''}`.trim();
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ to: e.from.address, subject, html: '<p></p>', inReplyTo: e.message_id || undefined })); } catch { toast('Your browser’s storage is off', 'error'); return; }
    navigate('/mail?compose_doc=1');
  };
  const who = (a) => (a ? a.name || a.address : 'Unknown sender');
  const long = (e.text || '').length > 300;
  const toLine = [...(e.to || []).map(who), ...(e.cc_count ? [`${e.cc_count} more`] : [])].join(', ');
  return (
    <div className="msg-card contact-card email-card" role="group" aria-label={`Email: ${e.subject || '(no subject)'}`}>
      <span className="msg-card-meta">✉ <strong>{e.subject || '(no subject)'}</strong></span>
      <span className="small"><span className="muted">From</span> {who(e.from)}{e.from?.name && e.from.address ? <span className="muted"> &lt;{e.from.address}&gt;</span> : null}</span>
      {toLine && <span className="small"><span className="muted">To</span> {toLine}</span>}
      {e.date && <span className="small muted">{new Date(e.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>}
      {e.text && <div className="small email-card-text" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{open || !long ? e.text : `${e.text.slice(0, 300).replace(/\s+\S*$/, '')}…`}</div>}
      {long && <button type="button" className="link-btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
      {e.attachments?.length > 0 && <span className="small muted">📎 {e.attachments.join(', ')}</span>}
      {mail?.enabled && (e.message_id || e.from?.address) && <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {e.message_id && <button type="button" className="btn small" onClick={openInMail}>Open in Mail</button>}
        {e.from?.address && <button type="button" className="btn small" onClick={reply}>Reply by email</button>}
      </span>}
    </div>
  );
}

// What each linked message is, fetched once per page (false: you can't read it, or it's gone).
const msgInfo = new Map();
const msgOf = (id) => {
  if (!msgInfo.has(id)) msgInfo.set(id, get(`/chat/messages/${id}/preview`).catch(() => false));
  return msgInfo.get(id);
};

/** Links to chat messages in a message, shown quoted: who wrote it, where and when, and the start of it. */
function MessageCards({ text, self }) {
  const links = messageLinksIn(text).filter((l) => l.id !== self);
  const [info, setInfo] = useState({});
  useEffect(() => {
    let alive = true;
    for (const l of links) msgOf(l.id).then((x) => { if (alive) setInfo((s) => ({ ...s, [l.id]: x })); });
    return () => { alive = false; };
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!links.length) return null;
  return (
    <div className="msg-cards">
      {links.map((l) => {
        const x = info[l.id];
        if (x === undefined) return null;
        if (!x) return <div key={l.id} className="msg-card none" role="note"><Icon name="lock" size={18} /> <span className="muted small">A message you can’t see (it’s in a conversation you’re not in, or it was deleted)</span></div>;
        const to = `/chat/${x.channel_id}?msg=${x.id}${x.parent_id ? `&thread=${x.parent_id}` : ''}`;
        return (
          <Link key={l.id} className="msg-card" to={to} aria-label={`Message from ${x.user_name} in ${x.where}`}>
            <span className="msg-card-meta small"><Avatar name={x.user_name} size={18} userId={x.user_id} /> <strong>{x.user_name}</strong> <span className="muted">in {x.where} · {timeOrDay(x.created_at)}{x.parent_id ? ' · in a thread' : ''}</span></span>
            {x.poll ? <span className="small">📊 {x.poll}</span> : x.body ? <span className="msg-card-text small">{x.body}</span> : null}
            {x.files > 0 && <span className="muted small">📎 {x.files === 1 ? '1 file' : `${x.files} files`}</span>}
          </Link>
        );
      })}
    </div>
  );
}

// What each linked task is, fetched once per page (false: you're not on its list, or it's gone).
const taskInfo = new Map();
const taskOf = (id) => {
  if (!taskInfo.has(id)) taskInfo.set(id, get(`/tasks/tasks/${id}/preview`).catch(() => false));
  return taskInfo.get(id);
};

/** Links to tasks in a message, shown as cards: done or not, the list, who it's for, when it's due. */
function TaskCards({ text }) {
  const toast = useToast();
  const links = taskLinksIn(text);
  const [info, setInfo] = useState({});
  useEffect(() => {
    let alive = true;
    for (const l of links) taskOf(l.id).then((x) => { if (alive) setInfo((s) => ({ ...s, [l.id]: x })); });
    return () => { alive = false; };
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  // Changed somewhere else (ticked, answered, renamed…): fetched again, so the card keeps up.
  useEffect(() => onLive((m) => {
    if (m.type !== 'tasks-changed') return;
    for (const l of links) { taskInfo.delete(l.id); taskOf(l.id).then((x) => setInfo((s) => ({ ...s, [l.id]: x }))); }
  }), [text]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!links.length) return null;
  return (
    <div className="msg-cards">
      {links.map((l) => {
        const x = info[l.id];
        if (x === undefined) return null;
        if (!x) return <div key={l.id} className="msg-card none" role="note"><Icon name="lock" size={18} /> <span className="muted small">A task you can’t see (it’s on a list you’re not on, or it was deleted)</span></div>;
        const due = x.due && !x.done ? dueLabel(x.due, new Date(), x.due_time) : null;
        const status = x.done ? 'Done' : x.started ? 'In progress' : 'To do';
        // Tick it off (or back) right here: everyone on its list can.
        const setDone = async (done) => {
          try {
            await patch(`/tasks/tasks/${x.id}`, { done });
            taskInfo.delete(x.id);
            const fresh = await taskOf(x.id);
            setInfo((st) => ({ ...st, [l.id]: fresh }));
            toast(done ? `Done: ${x.title}` : `Not done yet: ${x.title}`);
          } catch (e) { toast(e.message, 'error'); }
        };
        return (
          <div key={l.id} className="task-card-wrap">
            <Link className={`msg-card task-card ${x.done ? 'done' : ''}`} to={`/tasks/${x.list_id}?task=${x.id}`} aria-label={`Task: ${x.title} (${status})`}>
              <span className="msg-card-meta"><span aria-hidden="true">{x.done ? '✅' : '☐'}</span> <strong>{x.title}</strong>{x.important && <span aria-label="Important"> ★</span>}</span>
              <span className="muted small">{[status, x.list_name, x.assignee_name && `for ${x.assignee_name}`, x.steps && `☑ ${x.steps.done}/${x.steps.total}`, x.comments > 0 && `💬 ${x.comments}`].filter(Boolean).join(' · ')}
                {due && <> · <span className={due.tone === 'late' ? 'task-card-late' : ''}>Due {due.text}</span></>}</span>
            </Link>
            <button type="button" className="btn small" style={{ marginTop: 4 }} aria-label={`${x.done ? 'Mark not done' : 'Mark done'}: ${x.title}`} onClick={() => setDone(!x.done)}>{x.done ? '↺ Not done yet' : '✓ Mark done'}</button>
          </div>
        );
      })}
    </div>
  );
}

// What each linked event is, fetched once per page (false: not in a calendar you can see, or deleted).
const eventInfo = new Map();
const eventOf = (id) => {
  if (!eventInfo.has(id)) eventInfo.set(id, get(`/events/${id}/preview`).catch(() => false));
  return eventInfo.get(id);
};
const ANSWER = { yes: 'You’re going', maybe: 'You said maybe', no: 'You said no', needs: 'You haven’t answered' };
/** When an event is, for a card: "Thu, Dec 3, 9:00 – 10:00 AM", or the day(s) for an all-day one. */
function eventWhen(start, end, allDay) {
  const s = new Date(start), e = new Date(end);
  const day = (d) => d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
  const time = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (allDay) { const last = new Date(end - 1); return last.toDateString() === s.toDateString() ? `${day(s)} · All day` : `${day(s)} – ${day(last)}`; }
  return s.toDateString() === e.toDateString() ? `${day(s)}, ${time(s)} – ${time(e)}` : `${day(s)}, ${time(s)} – ${day(e)}, ${time(e)}`;
}

/** Links to calendar events in a message, shown as cards: what, when, where, and your answer. */
function EventCards({ text }) {
  const toast = useToast();
  const links = eventLinksIn(text);
  const [info, setInfo] = useState({});
  useEffect(() => {
    let alive = true;
    for (const l of links) eventOf(l.id).then((x) => { if (alive) setInfo((s) => ({ ...s, [l.id]: x })); });
    return () => { alive = false; };
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  // Changed somewhere else (ticked, answered, renamed…): fetched again, so the card keeps up.
  useEffect(() => onLive((m) => {
    if (m.type !== 'events-changed') return;
    for (const l of links) { eventInfo.delete(l.id); eventOf(l.id).then((x) => setInfo((s) => ({ ...s, [l.id]: x }))); }
  }), [text]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!links.length) return null;
  return (
    <div className="msg-cards">
      {links.map((l) => {
        const x = info[l.id];
        const key = `${l.id}:${l.at || ''}`;
        if (x === undefined) return null;
        if (!x) return <div key={key} className="msg-card none" role="note"><Icon name="lock" size={18} /> <span className="muted small">An event you can’t see (it’s not in a calendar you can see, or it was deleted)</span></div>;
        const start = l.at || x.start, end = start + (x.end - x.start);
        const answer = x.mine ? 'You organise it' : ANSWER[x.my_status] || (x.organizer_name ? `Organised by ${x.organizer_name}` : '');
        // A guest answers right here (not for a repeating one: that's for the whole series, in Calendar).
        const answerIt = async (status) => {
          try {
            await post(`/events/${x.id}/rsvp`, { status });
            eventInfo.delete(x.id);
            const fresh = await eventOf(x.id);
            setInfo((st) => ({ ...st, [l.id]: fresh }));
            toast(status === 'yes' ? `You’re going to ${x.title}` : status === 'maybe' ? 'You said maybe' : 'You said no');
          } catch (e) { toast(e.message, 'error'); }
        };
        return (
          <div key={key} className="event-card-wrap">
            <Link className="msg-card event-card" to={`/calendar?event=${x.id}${l.at ? `&at=${l.at}` : ''}`} aria-label={`Event: ${x.title}`}>
              <span className="msg-card-meta"><Icon name="calendar" size={18} /> <strong>{x.title}</strong>{x.repeats && <span className="muted small" title="Repeats">↻</span>}</span>
              <span className="small">{eventWhen(start, end, x.all_day)}{x.location ? ` · ${x.location}` : ''}</span>
              <span className="muted small">{[answer, x.guests > 0 && `${x.guests} ${x.guests === 1 ? 'guest' : 'guests'}${x.yes ? `, ${x.yes} going` : ''}`].filter(Boolean).join(' · ')}</span>
            </Link>
            {!x.mine && x.my_status && !x.repeats && x.end > Date.now() && (
              <div className="row" role="group" aria-label={`Answer: ${x.title}`} style={{ gap: 6, marginTop: 4 }}>
                {[['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']].map(([v, label]) => (
                  <button key={v} type="button" className={`btn small ${x.my_status === v ? 'primary' : ''}`} aria-pressed={x.my_status === v} onClick={() => answerIt(v)}>{label}</button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// What each linked note is, fetched once per page (false: not yours or shared with you, or deleted).
const noteInfo = new Map();
const noteOf = (id) => {
  if (!noteInfo.has(id)) noteInfo.set(id, get(`/notes/${id}/preview`).catch(() => false));
  return noteInfo.get(id);
};

/** Links to notes in a message, shown as small note cards in the note's colour. */
function NoteCards({ text }) {
  const toast = useToast();
  const links = noteLinksIn(text);
  const [info, setInfo] = useState({});
  useEffect(() => {
    let alive = true;
    for (const l of links) noteOf(l.id).then((x) => { if (alive) setInfo((s) => ({ ...s, [l.id]: x })); });
    return () => { alive = false; };
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  // Changed somewhere else (ticked, answered, renamed…): fetched again, so the card keeps up.
  useEffect(() => onLive((m) => {
    if (m.type !== 'notes-changed') return;
    for (const l of links) { noteInfo.delete(l.id); noteOf(l.id).then((x) => setInfo((s) => ({ ...s, [l.id]: x }))); }
  }), [text]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!links.length) return null;
  return (
    <div className="msg-cards">
      {links.map((l) => {
        const x = info[l.id];
        if (x === undefined) return null;
        if (!x) return <div key={l.id} className="msg-card none" role="note"><Icon name="lock" size={18} /> <span className="muted small">A note you can’t see (it isn’t shared with you, or it was deleted)</span></div>;
        // A checklist ticks right here (an item with its sub-items, as in Notes), for everyone the note is shared with.
        const tick = async (it) => {
          try {
            await put(`/notes/${x.id}/items/${it.id}`, { done: !it.done });
            noteInfo.delete(x.id);
            const fresh = await noteOf(x.id);
            setInfo((st) => ({ ...st, [l.id]: fresh }));
          } catch (e) { toast(e.message, 'error'); }
        };
        const to = `/notes?note=${x.id}`;
        const meta = [x.mine ? 'Your note' : `${x.owner_name}’s note`, x.items && `${x.items.done}/${x.items.total} done`, x.pictures > 0 && `🖼 ${x.pictures}`, x.archived && 'Archived'].filter(Boolean).join(' · ');
        return (
          <div key={l.id} className="msg-card msg-note" style={x.color ? { background: x.color, color: '#202124', borderLeftColor: '#5f6368' } : undefined} role="group" aria-label={`Note: ${x.title || 'Untitled note'}`}>
            <Link className="msg-card-meta" to={to} style={{ color: 'inherit', textDecoration: 'none' }}><Icon name="note" size={18} /> <strong>{x.title || 'Untitled note'}</strong></Link>
            {x.items ? (
              <span className="small msg-card-list">
                {x.items.first.map((it) => (
                  <label key={it.id || it.text} className={`check ${it.done ? 'done' : ''}`} style={it.indent ? { marginLeft: 18 } : undefined}>
                    <input type="checkbox" checked={it.done} disabled={!it.id} onChange={() => tick(it)} /> {it.text}
                  </label>
                ))}
                {x.items.total > x.items.first.length && <Link className="muted" to={to}>+ {x.items.total - x.items.first.length} more</Link>}
              </span>
            ) : x.body ? <Link className="msg-card-text small" to={to} style={{ color: 'inherit', textDecoration: 'none' }}>{x.body}</Link> : null}
            <Link className="muted small" to={to} style={{ textDecoration: 'none' }}>{meta}</Link>
          </div>
        );
      })}
    </div>
  );
}

// What each linked form is, fetched once per page (false: gone, closed to links, or not for you).
const formInfo = new Map();
const formOf = (token) => {
  if (!formInfo.has(token)) formInfo.set(token, get(`/public/forms/${token}`).catch(() => false));
  return formInfo.get(token);
};

/** Links to forms in a message, shown as cards: the form, whether it's open, and whether you've answered. */
function FormCards({ text }) {
  const links = formLinksIn(text);
  const [info, setInfo] = useState({});
  useEffect(() => {
    let alive = true;
    for (const l of links) formOf(l.token).then((x) => { if (alive) setInfo((s) => ({ ...s, [l.token]: x })); });
    return () => { alive = false; };
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  // New responses (for its team, who see the count) or changes (closed, renamed…): fetched again.
  useEffect(() => onLive((m) => {
    if (m.type !== 'form-response' && m.type !== 'form-changed') return;
    for (const l of links) { formInfo.delete(l.token); formOf(l.token).then((x) => setInfo((s) => ({ ...s, [l.token]: x }))); }
  }), [text]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!links.length) return null;
  return (
    <div className="msg-cards">
      {links.map((l) => {
        const x = info[l.token];
        if (x === undefined) return null;
        if (!x) return <div key={l.token} className="msg-card none" role="note"><Icon name="lock" size={18} /> <span className="muted small">A form you can’t open (it’s for people at another company, or it was deleted)</span></div>;
        const n = (x.questions || []).filter((qu) => qu.type !== 'section').length;
        const state = x.accepting ? (x.responded ? '✓ You’ve responded' : 'Open') : (x.closed_text || 'Closed');
        return (
          <a key={l.token} className="msg-card form-card" href={`/f/${l.token}`} target="_blank" rel="noopener noreferrer" aria-label={`Form: ${x.title}`}>
            <span className="msg-card-meta"><Icon name="form" size={18} /> <strong>{x.title}</strong>{x.quiz && <span className="pill small">Quiz</span>}</span>
            {x.description && <span className="msg-card-text small">{x.description.length > 200 ? `${x.description.slice(0, 200)}…` : x.description}</span>}
            <span className="muted small">{[state, `${n} ${n === 1 ? 'question' : 'questions'}`, x.is_owner && x.responses !== undefined && `${x.responses} ${x.responses === 1 ? 'response' : 'responses'}`].filter(Boolean).join(' · ')}</span>
            {x.accepting && !(x.responded && x.one_per_person) && <span className="btn small primary form-card-go">{x.responded ? 'Respond again' : 'Fill in'}</span>}
          </a>
        );
      })}
    </div>
  );
}

const timeOrDay = (ms) => {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `at ${time}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} at ${time}`;
};

/** Message text with web addresses and links into the workspace (such as /docs/…) clickable. */
const LINK_RE = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'"]|(?<![\w/])\/(?:docs|sheets|slides|drive|calendar|mail|chat)\/[\w-]+(?:\?[\w=&%-]+)?)/g;
/** A message with its formatting (*bold*, _italic_, ~strike~, `code`, code blocks, quotes). */
export function Formatted({ text, me }) {
  if (!hasMarkup(text)) return <Linked text={text} me={me} />;
  const draw = (nodes, key) => nodes.map((n, i) => {
    const k = `${key}.${i}`;
    if (n.t === 'text') return <Linked key={k} text={n.v} me={me} />;
    if (n.t === 'code') return <code key={k} className="msg-inline-code">{n.v}</code>;
    const Tag = { b: 'strong', i: 'em', s: 's' }[n.t];
    return <Tag key={k}>{draw(n.c, k)}</Tag>;
  });
  const parts = blocks(text);
  return parts.map((b, i) => {
    const nl = i < parts.length - 1 && b.t === 'line' ? '\n' : '';
    if (b.t === 'code') return <pre key={i} className="msg-code">{b.v}</pre>;
    if (b.t === 'quote') return <blockquote key={i} className="msg-quote">{b.lines.map((l, j) => <span key={j}>{draw(l, `${i}.${j}`)}{j < b.lines.length - 1 ? '\n' : ''}</span>)}</blockquote>;
    return <span key={i}>{draw(b.c, String(i))}{nl}</span>;
  });
}

/** @a-group and @channel, highlighted (plain text otherwise). */
function groupWords(text, key) {
  const parts = String(text).split(GROUP_WORD_RE);
  if (parts.length === 1) return text;
  // split with two groups: [before, lead, word, before, lead, word, ...]
  const out = [];
  for (let k = 0; k < parts.length; k++) {
    if (k % 3 === 2) out.push(knownGroupWords.has(parts[k].slice(1).toLowerCase()) ? <span key={`${key}g${k}`} className="mention group">{parts[k]}</span> : parts[k]);
    else if (parts[k]) out.push(parts[k]);
  }
  return out;
}

export function Linked({ text, me }) {
  const own = useCompanyEmoji();
  const known = new Set(own.map((e) => e.name));
  // Plain words: the company's own emoji (:name:) as their pictures, @a-group words highlighted.
  const words = (part, key) => (known.size && part.includes(':')
    ? splitEmoji(part, known).map((x, n) => (typeof x === 'string' ? <span key={`${key}.${n}`}>{groupWords(x, `${key}.${n}`)}</span>
      : <img key={`${key}.${n}`} className="custom-emoji" src={imageUrl(x.emoji)} alt={`:${x.emoji}:`} title={`:${x.emoji}:`} />))
    : groupWords(part, key));
  return String(text).split(MENTION_RE).map((chunk, j) => (j % 2
    ? <span key={`m${j}`} className={`mention${me && chunk.slice(1).toLowerCase() === me.toLowerCase() ? ' me' : ''}`}>{chunk}</span>
    : chunk.split(LINK_RE).map((part, i) => {
      if (i % 2 === 0) return words(part, `${j}-${i}`);
      return part.startsWith('/') ? <Link key={`${j}-${i}`} to={part}>{part}</Link> : <a key={`${j}-${i}`} href={part} target="_blank" rel="noopener noreferrer">{part}</a>;
    })));
}

/** A reaction's emoji: a company emoji as its picture. */
function ReactionEmoji({ emoji }) {
  const name = customName(emoji);
  return name ? <img className="custom-emoji" src={imageUrl(name)} alt={emoji} /> : emoji;
}

/** The emoji picker in Chat: with the company's own emoji, and a way to add more. */
function ChatEmojiPicker(props) {
  const own = useCompanyEmoji();
  const [managing, setManaging] = useState(false);
  return (
    <>
      <EmojiPicker {...props} custom={own.map((e) => ({ name: e.name, img: imageUrl(e.name) }))} onAddCustom={() => setManaging(true)} />
      {managing && createPortal(<CompanyEmojiDialog onClose={() => setManaging(false)} />, document.body) /* outside the message box's form */}
    </>
  );
}

/** Company emoji: add one (a name and a small picture), and see or remove the others. */
function CompanyEmojiDialog({ onClose }) {
  const { user } = useAuth();
  const toast = useToast();
  const own = useCompanyEmoji();
  const [name, setName] = useState('');
  const [picture, setPicture] = useState(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const add = async (e) => {
    e.preventDefault();
    if (!picture) { toast('Choose a picture', 'error'); return; }
    setBusy(true);
    try {
      const r = await fetch(`/api/chat/emoji?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'x-requested-with': 'nas-workspace' }, body: picture });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status === 413 ? 'A picture of 128 KB at most' : body.error || 'Couldn’t add it');
      toast(`:${body.name}: added`);
      setName(''); setPicture(null); if (fileRef.current) fileRef.current.value = '';
      await reloadEmoji();
    } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  const remove = async (n) => {
    try { await del(`/chat/emoji/${encodeURIComponent(n)}`); toast(`:${n}: removed`); await reloadEmoji(); } catch (err) { toast(err.message, 'error'); }
  };
  return (
    <Modal title="Company emoji" onClose={onClose} footer={<button type="button" className="btn primary" onClick={onClose}>Done</button>}>
      <p className="muted small">Your company's own emoji, for everyone in it: type <code>:name:</code> in a message, or react with one.</p>
      <form className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }} onSubmit={add}>
        <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. ship-it" required /></label>
        <label className="field">Picture (PNG, GIF, JPEG or WebP, 128 KB at most)<input ref={fileRef} type="file" accept="image/png,image/gif,image/jpeg,image/webp" onChange={(e) => setPicture(e.target.files[0] || null)} /></label>
        <button type="submit" className="btn" disabled={busy}>Add</button>
      </form>
      {own.length ? (
        <ul className="custom-emoji-list" aria-label="Company emoji">
          {own.map((e) => (
            <li key={e.name} className="row">
              <img className="custom-emoji" src={imageUrl(e.name)} alt="" />
              <span className="grow"><code>:{e.name}:</code> <span className="muted small">added by {e.created_by_name || 'someone'}</span></span>
              {(e.created_by === user.id || user.is_admin) && <button type="button" className="btn small" aria-label={`Remove :${e.name}:`} onClick={() => remove(e.name)}>Remove</button>}
            </li>
          ))}
        </ul>
      ) : <p className="muted">No company emoji yet.</p>}
    </Modal>
  );
}

/** Video calls shared in this conversation that people are in now: "In a call: Kim, Lee · Join". */
function LiveCalls({ channelId }) {
  const [calls, setCalls] = useState([]);
  useEffect(() => {
    let alive = true;
    const load = () => get(`/chat/channels/${channelId}/calls`).then((c) => { if (alive) setCalls(c); }).catch(() => {});
    setCalls([]); load();
    const t = setInterval(load, 15000);
    const off = onLive((m) => { if (m.type === 'message' && m.message?.channel_id === channelId && /\/meet\//.test(m.message.body || '')) setTimeout(load, 1500); });
    return () => { alive = false; clearInterval(t); off(); };
  }, [channelId]);
  if (!calls.length) return null;
  return (
    <div className="chat-live-calls" role="status" aria-label="Calls going on now">
      {calls.map((c) => (
        <div key={c.code} className="chat-live-call row">
          <span className="chat-live-dot" aria-hidden="true" />
          <span className="grow ellipsis">🎥 In a call: {c.people.slice(0, 4).join(', ')}{c.people.length > 4 ? ` and ${c.people.length - 4} more` : ''}</span>
          <a className="btn small primary" href={`/meet/${c.code}`} target="_blank" rel="noreferrer">Join</a>
        </div>
      ))}
    </div>
  );
}

/** A message with a meeting link gets a Join button (opens in a new tab, so the chat stays open). */
const MEET_RE = /\/meet\/([a-z]{3}-[a-z]{4}-[a-z]{3})\b/;
/** On a missed call from someone: call them back (a new call in your direct messages, and they're rung). */
function CallBack({ userId }) {
  const toast = useToast();
  const navigate = useNavigate();
  const back = async () => {
    try {
      const r = await post('/chat/call', { user_id: userId });
      window.open(`/meet/${r.code}`, '_blank', 'noopener');
      navigate(`/chat/${r.channel_id}`);
      if (r.unreachable?.length) toast(unreachableText(r.unreachable), 'info', { duration: 10000 });
    } catch (e) { toast(e.message, 'error'); }
  };
  return <div><button type="button" className="btn small meet-join" onClick={back}><Icon name="video" size={16} /> Call back</button></div>;
}

function MeetJoin({ body }) {
  const code = String(body || '').match(MEET_RE)?.[1];
  if (!code) return null;
  return <div><a className="btn small meet-join" href={`/meet/${code}`} target="_blank" rel="noreferrer"><Icon name="video" size={16} /> Join video meeting</a></div>;
}

/** A new channel: open to the company, or private to the people chosen. */
function NewChannel({ people, onClose, onMade }) {
  const [f, setF] = useState({ name: '', topic: '', private: false, members: new Set() });
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    try { const c = await post('/chat/channels', { name: f.name, topic: f.topic, private: f.private, members: [...f.members] }); onMade(c.id); }
    catch (err) { setError(err.message); }
  }
  return (
    <Modal title="New channel" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label className="field"><span>Channel name</span><input autoFocus required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. marketing" /></label>
        <label className="field"><span>Topic (optional)</span><input maxLength={250} value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} placeholder="What it’s for" /></label>
        <label className="check"><input type="checkbox" checked={f.private} onChange={(e) => setF({ ...f, private: e.target.checked })} /> Private: only the people you choose can see it</label>
        {f.private && <PeoplePicker people={people} chosen={f.members} onChange={(members) => setF({ ...f, members })} />}
        {error && <p className="error">{error}</p>}
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary">Create</button></div>
      </form>
    </Modal>
  );
}

function PeoplePicker({ people, chosen, onChange, label = 'Who can see it' }) {
  const [find, setFind] = useState('');
  const shown = people.filter((p) => has(`${p.name} ${p.username}`, find));
  const [groups, setGroups] = useState([]);
  useEffect(() => { get('/groups').then(setGroups).catch(() => {}); }, []);
  const known = new Set(people.map((p) => p.id));
  return (
    <fieldset className="people-pick">
      <legend className="muted small">{label}</legend>
      <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find people" aria-label="Find people" />
      {groups.some((g) => g.members.length) && (
        <div className="row wrap group-picks" role="group" aria-label="Add a group">
          {groups.filter((g) => g.members.length).map((g) => (
            <button key={g.id} type="button" className="btn small" onClick={() => onChange(new Set([...chosen, ...g.members.map((m) => m.id).filter((id) => known.has(id))]))}>+ {g.name} ({g.members.length})</button>
          ))}
        </div>
      )}
      <ul>
        {shown.map((p) => (
          <li key={p.id}><label className="check"><input type="checkbox" checked={chosen.has(p.id)} onChange={(e) => { const n = new Set(chosen); e.target.checked ? n.add(p.id) : n.delete(p.id); onChange(n); }} />
            <Avatar name={p.name} size={22} userId={p.id} /> {p.name} <span className="muted small">{p.username}</span></label></li>
        ))}
      </ul>
    </fieldset>
  );
}

/** Incoming webhooks: secret addresses that post into this channel (for scripts, monitoring, a build server). */
function Webhooks({ channel }) {
  const toast = useToast();
  const [list, setList] = useState([]);
  const [name, setName] = useState('');
  const [made, setMade] = useState(null); // { name, url }: shown once, right after making it
  const load = useCallback(() => get(`/chat/channels/${channel.id}/webhooks`).then(setList).catch(() => {}), [channel.id]);
  useEffect(() => { load(); }, [load]);
  const add = async (e) => {
    e.preventDefault();
    try { const h = await post(`/chat/channels/${channel.id}/webhooks`, { name }); setMade({ name: h.name, url: `${window.location.origin}${h.path}` }); setName(''); load(); }
    catch (err) { toast(err.message, 'error'); }
  };
  return (
    <section className="stack" style={{ gap: 6 }} aria-label="Webhooks">
      <strong>Webhooks</strong>
      <p className="muted small" style={{ margin: 0 }}>A secret address that posts messages here, for scripts, alerts or a build server: send it <code>{'{"text": "…"}'}</code> (or plain text) with POST.</p>
      {made && (
        <div className="banner" role="status">
          <div className="small">Address for <strong>{made.name}</strong> (copy it now: it isn't shown again):</div>
          <div className="row"><input className="grow" readOnly value={made.url} aria-label="Webhook address" onFocus={(e) => e.target.select()} />
            <button type="button" className="btn small" onClick={async () => { try { await navigator.clipboard.writeText(made.url); toast('Copied'); } catch { toast(made.url); } }}>Copy</button></div>
          <div className="muted small">For example: <code>{`curl -X POST -H 'Content-Type: application/json' -d '{"text":"Hello"}' ${made.url}`}</code></div>
        </div>
      )}
      {list.length > 0 && (
        <ul className="plain-list">
          {list.map((h) => (
            <li key={h.id} className="row"><span className="grow">🤖 {h.name} <span className="muted small">· added by {h.created_by_name || 'someone'}{h.last_used ? ` · last used ${new Date(h.last_used).toLocaleString()}` : ' · not used yet'}</span></span>
              <button type="button" className="btn small" aria-label={`Remove webhook ${h.name}`} onClick={async () => { await del(`/chat/channels/${channel.id}/webhooks/${h.id}`); if (made?.name === h.name) setMade(null); load(); }}>Remove</button></li>
          ))}
        </ul>
      )}
      {!channel.archived_at && <form className="row" onSubmit={add}><input className="grow" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Webhook name" placeholder="Name, like Build server" /><button className="btn small" disabled={!name.trim()}>Add webhook</button></form>}
    </section>
  );
}

/** A channel's topic, name, privacy, members and archiving. */
/** A note for people new to the channel (the rules, where to start), shown to them until they dismiss it. */
function WelcomeNote({ channel, onSave }) {
  const [text, setText] = useState(channel.welcome || '');
  return (
    <div className="stack" style={{ gap: 6 }}>
      <label className="field"><span><strong>Welcome note</strong> <span className="muted small">for people who join from now on</span></span>
        <textarea rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Hi! Read the pinned messages first, and ask your questions in threads." /></label>
      <div className="row"><button type="button" className="btn" aria-label="Save welcome note" disabled={text.trim() === (channel.welcome || '')} onClick={() => onSave(text.trim())}>Save</button></div>
    </div>
  );
}

/** Announcement channels: everyone posts, or only the people chosen (whoever made it and admins always can). */
function WhoPosts({ channel, people, onSave }) {
  const [some, setSome] = useState(!!channel.posters);
  const [chosen, setChosen] = useState(new Set(channel.posters || []));
  const changed = some !== !!channel.posters || (some && [...chosen].sort().join() !== [...(channel.posters || [])].sort().join());
  return (
    <fieldset className="stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}>
      <legend><strong>Who can start conversations</strong></legend>
      <label className="check"><input type="radio" name="who-posts" checked={!some} onChange={() => setSome(false)} /> Everyone in the channel</label>
      <label className="check"><input type="radio" name="who-posts" checked={some} onChange={() => setSome(true)} /> Only some people (an announcement channel; everyone can still reply in threads and react)</label>
      {some && <PeoplePicker label="People who can post" people={people} chosen={chosen} onChange={setChosen} />}
      <div className="row"><button type="button" className="btn" aria-label="Save who can post" disabled={!changed} onClick={() => onSave(some ? [...chosen] : null)}>Save</button></div>
    </fieldset>
  );
}

function ChannelSettings({ channel, me, canManage, people, onClose, onChanged, onLeft }) {
  const toast = useToast();
  const navigate = useNavigate();
  const mail = useMailStatus();
  // Email the members: a new email in Mail to everyone in the channel but you (accounts turned off left out).
  const emailMembers = async () => {
    try {
      const to = (await get(`/chat/channels/${channel.id}/members`)).filter((m) => m.id !== me.id && !m.disabled && m.username);
      if (!to.length) { toast('Nobody else is in this channel yet'); return; }
      navigate(`/mail?compose=${encodeURIComponent(to.map((m) => `${String(m.name || '').replace(/[",<>]/g, '')} <${m.username}>`).join(', '))}&subject=${encodeURIComponent(`#${channel.name}`)}`);
    } catch (e) { toast(e.message, 'error'); }
  };
  const [topic, setTopic] = useState(channel.topic || '');
  const [name, setName] = useState(channel.name);
  const [members, setMembers] = useState(null);
  const [adding, setAdding] = useState(new Set());
  const [confirm, setConfirm] = useState(null);
  const general = !channel.created_by; // the company-wide channel
  const loadMembers = () => get(`/chat/channels/${channel.id}/members`).then(setMembers).catch(() => setMembers([]));
  useEffect(() => { if (channel.private) loadMembers(); }, [channel.id, channel.private]); // eslint-disable-line react-hooks/exhaustive-deps
  const change = async (body, done) => { try { await patch(`/chat/channels/${channel.id}`, body); toast(done); onChanged(); } catch (e) { toast(e.message, 'error'); } };
  const memberIds = new Set((members || []).map((m) => m.id));
  return (
    <Modal wide title={`#${channel.name}`} onClose={onClose}>
      <div className="stack">
        <form className="row" style={{ gap: 8, alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); change({ topic }, 'Topic saved'); }}>
          <label className="field grow"><span>Topic</span><input maxLength={250} value={topic} disabled={!!channel.archived_at} onChange={(e) => setTopic(e.target.value)} placeholder="What it’s for" /></label>
          <button className="btn" disabled={!!channel.archived_at || topic === (channel.topic || '')}>Save topic</button>
        </form>
        {canManage && (
          <form className="row" style={{ gap: 8, alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); change({ name }, 'Channel renamed'); }}>
            <label className="field grow"><span>Name</span><input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
            <button className="btn" disabled={!name.trim() || name === channel.name}>Rename</button>
          </form>
        )}
        {mail?.enabled && channel.private && <div className="row"><button type="button" className="btn" onClick={emailMembers}><Icon name="mail" size={16} /> Email the members</button></div>}
        {channel.private ? (
          <section className="stack" style={{ gap: 6 }}>
            <strong>Members{members ? ` (${members.length})` : ''}</strong>
            <ul className="member-list">
              {(members || []).map((m) => (
                <li key={m.id} className="row"><Avatar name={m.name} size={24} /><span className="grow">{m.name} <span className="muted small">{m.username}</span></span>
                  {m.id === me.id
                    ? <button type="button" className="btn small" onClick={() => setConfirm('leave')}>Leave</button>
                    : canManage && <button type="button" className="icon-btn" aria-label={`Take ${m.name} off`} onClick={async () => { await del(`/chat/channels/${channel.id}/members/${m.id}`); loadMembers(); onChanged(); }}><Icon name="close" size={16} /></button>}
                </li>
              ))}
            </ul>
            {!channel.archived_at && <>
              <PeoplePicker label="Add people" people={people.filter((p) => !memberIds.has(p.id) && !p.external)} chosen={adding} onChange={setAdding} />
              <div className="row"><button type="button" className="btn" disabled={!adding.size} onClick={async () => {
                try { await post(`/chat/channels/${channel.id}/members`, { user_ids: [...adding] }); setAdding(new Set()); loadMembers(); onChanged(); toast('Added'); } catch (e) { toast(e.message, 'error'); }
              }}>Add {adding.size || ''}</button></div>
            </>}
          </section>
        ) : <p className="muted small" style={{ margin: 0 }}>Everyone in the company can see and join this channel.</p>}
        {canManage && <Webhooks channel={channel} />}
        {canManage && <WelcomeNote channel={channel} onSave={(welcome) => change({ welcome }, welcome ? 'Welcome note saved: people who join from now on see it' : 'Welcome note removed')} />}
        {canManage && <WhoPosts channel={channel} people={people.filter((p) => !p.external)} onSave={(posters) => change({ posters }, posters ? 'Only the people chosen (and admins) can post now' : 'Everyone can post again')} />}
        {canManage && !general && (
          <div className="row wrap" style={{ gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            {!channel.private && <button type="button" className="btn" onClick={() => setConfirm('private')}>Make private</button>}
            {channel.private && <button type="button" className="btn" onClick={() => setConfirm('public')}>Open to everyone</button>}
            {channel.archived_at
              ? <button type="button" className="btn" onClick={() => change({ archived: false }, 'Channel unarchived')}>Unarchive</button>
              : <button type="button" className="btn danger" onClick={() => setConfirm('archive')}>Archive channel</button>}
          </div>
        )}
      </div>
      {confirm && (
        <ConfirmModal danger={confirm === 'archive' || confirm === 'leave'}
          title={{ archive: 'Archive this channel?', private: 'Make this channel private?', public: 'Open this channel to everyone?', leave: 'Leave this channel?' }[confirm]}
          confirm={{ archive: 'Archive', private: 'Make private', public: 'Open to everyone', leave: 'Leave' }[confirm]}
          message={{ archive: 'It stays readable, under Show archived, but no one can write in it. You can unarchive it later.',
            private: 'Only you and the people who have written in it will see it; you can add others.',
            public: 'Everyone in the company will be able to see it and its messages.',
            leave: 'You won’t see it any more unless someone adds you again.' }[confirm]}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            if (confirm === 'leave') { await del(`/chat/channels/${channel.id}/members/me`); onLeft(); return; }
            await change(confirm === 'archive' ? { archived: true } : { private: confirm === 'private' }, { archive: 'Channel archived', private: 'Channel is now private', public: 'Channel is open to everyone' }[confirm]);
            onClose();
          }} />
      )}
    </Modal>
  );
}

/** Text with the searched words marked. */
function Highlighted({ text, words }) {
  const list = String(words).toLowerCase().match(/[\p{L}\p{N}@._-]+/gu) || [];
  if (!list.length) return text;
  const re = new RegExp(`(${list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return String(text).slice(0, 300).split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}


/** A message's files: voice messages play here; pictures show; clicking a file opens the viewer when it can be shown. */
function MessageFiles({ m, mine }) {
  const [viewing, setViewing] = useState(null);
  const [savingTo, setSavingTo] = useState(null);
  const at = (f, extra = '') => `/api/chat/messages/${m.id}/files/${f.id}${extra}`;
  const voice = (f) => /^audio\/(webm|ogg|mp4|mpeg|wav)$/.test(f.mime);
  const items = m.files.filter((f) => !voice(f) && !f.gone).map((f) => ({ ...f, key: f.id, filename: f.name }));
  const open = (e, f) => {
    if (!previewKind(f.name) || e.shiftKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    setViewing(items.findIndex((x) => x.id === f.id));
  };
  return (
    <div className="msg-files">
      {m.files.map((f) => (f.gone
        ? <span key={f.id} className="msg-file gone" title="Deleted or moved to the trash by its owner"><Icon name="attach" size={16} /> {f.name} <span className="muted small">no longer available</span></span>
        : voice(f)
        ? <audio key={f.id} className="msg-voice" controls preload="metadata" src={at(f)} aria-label={f.name.startsWith('Voice message') ? `Voice message from ${m.user_name || 'someone'}` : f.name} />
        : /^image\/(png|jpeg|gif|webp)$/.test(f.mime)
        ? <a key={f.id} href={at(f)} target="_blank" rel="noreferrer" className="msg-pic" onClick={(e) => open(e, f)}><img src={at(f)} alt={f.name} loading="lazy" /></a>
        : <a key={f.id} className="msg-file" href={at(f, '?download')} title={previewKind(f.name) ? 'Open (Shift+click to download)' : 'Download'} onClick={(e) => open(e, f)}><Icon name="attach" size={16} /> {f.name} <span className="muted small">{formatBytes(f.size)}</span></a>))}
      {viewing !== null && items[viewing] && <FileViewer items={items} at={viewing}
        urls={{ view: (f) => at(f, '?view'), download: (f) => at(f, '?download'), office: (f) => `/chat/messages/${m.id}/files/${f.id}/preview`, zip: (f) => `/chat/messages/${m.id}/files/${f.id}/zip`, eml: (f) => `/chat/messages/${m.id}/files/${f.id}/eml` }}
        onSave={mine ? undefined : (f) => setSavingTo({ messageId: m.id, file: f })}
        onStep={(dir) => setViewing(stepPreview(items, viewing, dir))} onClose={() => setViewing(null)} />}
      {savingTo && <SaveToFolder messageId={savingTo.messageId} file={savingTo.file} onClose={() => setSavingTo(null)} />}
    </div>
  );
}
