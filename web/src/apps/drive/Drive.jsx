import { changedByWords } from '../changedby.js';
import MoveDialog from '../../components/MoveDialog.jsx';
import { guestsFromText } from '../calendar/guesttext.js';
import { matchesFilter } from '../contacts/contactfilter.js';
import { emailPeopleWithAccess, meetPeopleWithAccess } from '../emailpeople.js';
import { keptList, unreachable, offlineId, changeAdd, keepDoc, forgetDoc } from '../offlinedocs.js';
import { renameFile, keepOffline, unpinOffline } from '../KeptCopy.jsx';
import { findClashes, clashQuestion, findFolderClashes } from './uploadclash.js';
import { driveKey, stepIndex } from './drivekeys.js';
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate, useSearchParams } from 'react-router';
import { get, post, patch, del, put, uploadFile, uploadVersion, onLive, formatBytes, formatDate } from '../../api.js';
const PdfSignDialog = lazy(() => import('./PdfSign.jsx')); // pdf.js only when it's used
const PdfOrganizeDialog = lazy(() => import('./PdfOrganize.jsx'));
import { BUILT_IN } from './templates.js';
import Icon, { fileIcon } from '../../components/Icon.jsx';
import { Menu, Modal, PromptModal, ConfirmModal, Empty, useToast, Avatar, useDataCheck } from '../../components/ui.jsx';
import { REQUEST_KINDS, requestSummary } from './requestkinds.js';
import SendInChat from '../../components/SendInChat.jsx';
import { useAuth } from '../../App.jsx';
import { ApprovalsView, RequestApproval, ApprovalBanner, ApprovalHistory, STATUS_TEXT } from './Approvals.jsx';
import { SignaturesView, SendForSignature, SignatureHistory } from '../docs/Signatures.jsx';
import { heldText, addHeld } from './heldcore.js';
import { CommentsPanel, useComments, NewCount } from '../comments.jsx';
import OfficePreview from '../OfficePreview.jsx';
import ZipContents from '../ZipContents.jsx';
import EmlContents from '../EmlContents.jsx';
import CardFileContents from '../CardFileContents.jsx';
import CodeContents from '../CodeContents.jsx';
import { lineLabel, runOf } from '../linemarks.js';
import { whoChangedWords, earlierWords } from '../linehistory.js';
import { lineLink, rangeFrom } from '../linelink.js';
import { dropDraft } from '../textdrafts.js';
import TableContents from '../TableContents.jsx';
import { previewKind } from '../../components/viewkind.js';
import ScanDialog from './ScanDialog.jsx';
import SharedInDialog from './SharedInDialog.jsx';
import { readShared } from '../../shareinbox.js';
import { openUrl } from '../../components/DrivePicker.jsx';
import ColleagueInput from '../../components/ColleagueInput.jsx';
import { DRAFT_KEY } from '../docs/blocks.js';
import { useMailStatus } from '../../mailStatus.js';
import { linkEmail } from './linkemail.js';
import { addToTasksWithToast } from '../tasks/addtask.js';
import TasksAbout from '../../components/TasksAbout.jsx';
import MyLinks from './MyLinks.jsx';
import VersionDiff from './VersionDiff.jsx';
import FileCompare, { comparableFile } from './FileCompare.jsx';
import { sortFiles, isPicture, sharers } from './drivesort.js';

function useDriveRoute() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const parts = pathname.replace(/^\/drive\/?/, '').split('/');
  if (parts[0] === 'folder' && parts[1]) return { view: 'mine', folderId: parts[1] };
  if (['drives', 'shared', 'sharedbyme', 'recent', 'starred', 'trash', 'approvals', 'signatures', 'activity', 'links'].includes(parts[0])) return { view: parts[0] };
  if (parts[0] === 'label' && parts[1]) return { view: 'label', label: decodeURIComponent(parts[1]) };
  if (parts[0] === 'search') return { view: 'search', q: params.get('q') || '', filters: Object.fromEntries(FILTERS.map(([k]) => [k, params.get(k) || ''])) };
  return { view: 'mine', folderId: null };
}

/** "Viewers can't download, print or copy" is on and you can only view or comment. */
export { viewOnly } from './viewonly.js';
import { viewOnly } from './viewonly.js';
import { dueSoonWords } from '../duepeople.js';

export function openPath(f) {
  if (f.kind === 'folder') return `/drive/folder/${f.id}`;
  if (f.kind === 'doc') return `/docs/${f.id}`;
  if (f.kind === 'sheet') return `/sheets/${f.id}`;
  if (f.kind === 'slides') return `/slides/${f.id}`;
  return null;
}

/** Why a file is suggested: "For Design review at 2:00 PM", "Kim Park changed it today", "You opened it yesterday". */
export function reasonText(r, now = Date.now()) {
  const when = (t) => { const d = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
  if (r.kind === 'meeting') return `For “${r.title}” at ${new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  if (r.kind === 'edited') return `${r.by} changed it ${when(r.at)}`;
  return `You opened it ${when(r.at)}`;
}

/** Suggested files at the top of My Drive (hidden or shown again with the arrow; kept in this browser). */
function Suggested({ onOpen }) {
  const [list, setList] = useState([]);
  const [shut, setShut] = useState(() => { try { return localStorage.getItem('nw-suggested-shut') === '1'; } catch { return false; } });
  useEffect(() => { get('/files/suggested').then(setList).catch(() => setList([])); }, []);
  if (!list.length) return null;
  const toggle = () => { setShut(!shut); try { localStorage.setItem('nw-suggested-shut', shut ? '0' : '1'); } catch { /* not kept */ } };
  return (
    <section className="drive-suggested" aria-label="Suggested">
      <button type="button" className="link-btn small suggested-head" aria-expanded={!shut} onClick={toggle}>{shut ? '▸' : '▾'} Suggested</button>
      {!shut && (
        <ul className="suggested-cards">
          {list.map((f) => (
            <li key={f.id}><button type="button" className="suggested-card" onClick={() => onOpen(f)} title={f.name}>
              <Icon name={f.kind === 'file' ? 'file' : f.kind} size={22} className={`ft ft-${f.kind}`} />
              <span className="grow"><strong className="ellipsis">{f.name}</strong><span className="muted small ellipsis">{reasonText(f.reason)}</span></span>
            </button></li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Search filters: [param, label, [[value, name]...]]. */
const LABEL_COLORS = [['#d93025', 'Red'], ['#e8710a', 'Orange'], ['#f9ab00', 'Yellow'], ['#188038', 'Green'], ['#12b5cb', 'Teal'], ['#1a73e8', 'Blue'], ['#9334e6', 'Purple'], ['#e52592', 'Pink'], ['#5f6368', 'Grey']];
const FILTERS = [
  ['type', 'Type', [['', 'Any type'], ['doc', 'Documents'], ['sheet', 'Spreadsheets'], ['slides', 'Presentations'], ['pdf', 'PDFs'], ['image', 'Pictures'], ['video', 'Videos'], ['audio', 'Audio'], ['archive', 'Archives (.zip)'], ['code', 'Code and data'], ['email', 'Emails (.eml)'], ['cards', 'Calendars and contacts'], ['folder', 'Folders']]],
  ['owner', 'Owner', [['', 'Anyone'], ['me', 'Owned by me'], ['others', 'Not owned by me']]],
  ['modified', 'Modified', [['', 'Any time'], ['1', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['365', 'Last year']]],
  ['changed', 'Changes', [['', 'Changed or not'], ['1', 'Changed since I opened it']]],
  ['approval', 'Approval', [['', 'Any approval'], ['pending', 'Waiting for approval'], ['approved', 'Approved'], ['rejected', 'Rejected']]],
  ['signature', 'Signature', [['', 'Any signature'], ['pending', 'Out for signature'], ['complete', 'Signed'], ['declined', 'Signing declined']]],
  ['label', 'Label', null], // your own labels (filled in from them)
];

/** When something in the trash goes for good: "in 12 days", "tomorrow", or "never" when the company keeps the trash. */
export function goesIn(at, now = Date.now()) {
  if (!at) return 'Never';
  const days = Math.ceil((at - now) / 864e5);
  return days <= 1 ? (days <= 0 ? 'Soon' : 'Tomorrow') : `In ${days} days`;
}
const TITLES = { drives: 'Shared drives', shared: 'Shared with me', sharedbyme: 'Shared by me', recent: 'Recent', starred: 'Starred', trash: 'Trash', approvals: 'Approvals', signatures: 'Signatures', activity: 'Activity', links: 'Shared by link' };
const ROWS_STEP = 200;
const DRAG_TYPE = 'application/x-workspace-files';

/** “External · their company” beside the owner of a file from someone at another company. */
function OwnerOrg({ f, user }) {
  if (!f.owner_org_id || !user || f.owner_org_id === user.org_id) return null;
  return <span className="pill ext" title={`${f.owner_name} works at ${f.owner_org || 'another company'}, outside yours: be careful with links and files that ask you to sign in or pay`}>External · {f.owner_org || 'another company'}</span>;
}

export default function Drive() {
  const route = useDriveRoute();
  const navigate = useNavigate();
  const toast = useToast();
  const { user, setUser } = useAuth();
  const mail = useMailStatus();
  /** Email as attachment: a new message in Mail with the file attached (a document asks first: as Word, PDF…, or a link). */
  const emailFile = (f) => {
    const rec = { id: f.id, name: f.name, size: f.size, mime: f.mime, kind: f.kind };
    const draft = f.kind === 'file' ? { subject: f.name, files: [rec] } : { subject: f.name, convert: rec };
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { toast('Your browser’s storage is off', 'error'); return; }
    navigate('/mail?compose_doc=1');
  };
  /** Send as email: a new message in Mail whose text is the document or presentation (as their editors' Send as email). */
  const sendAsEmail = async (f) => {
    try {
      const { subject, html } = await get(`/files/${f.id}/email-body`);
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ subject, html }));
      navigate('/mail?compose_doc=1');
    } catch (e) { toast(e instanceof DOMException ? 'Your browser’s storage is off' : e.message, 'error'); }
  };
  /** A link to open it: an editor, a folder, or Drive with an uploaded file's preview. */
  const linkTo = (f) => `${window.location.origin}${openPath(f) || `/drive?preview=${f.id}`}`;
  /** Chat with people who have access: its own private channel (made once; the same one after, with anyone given access since). */
  const chatAbout = async (f) => {
    try {
      const r = await post(`/files/${f.id}/chat`, {});
      toast(r.created ? `A channel for ${f.name}, with everyone it’s shared with` : r.added ? `Added ${r.added} more to its channel` : `${f.name}’s channel`);
      navigate(`/chat/${r.id}`);
    } catch (e) { toast(e.message, 'error'); }
  };
  /** Email links: a new message listing them as links (Mail offers to share them with recipients who can't open them). */
  const emailLinks = (list) => {
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const html = `<ul>${list.map((f) => `<li><a href="${esc(linkTo(f))}">${esc(f.name)}</a></li>`).join('')}</ul>`;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ subject: list.length === 1 ? list[0].name : `${list.length} files`, html })); } catch { toast('Your browser’s storage is off', 'error'); return; }
    navigate('/mail?compose_doc=1');
  };
  const [files, setFiles] = useState(null);
  const [clash, setClash] = useState(null); // uploads whose names are already here: { items, clashes }
  const [folderClash, setFolderClash] = useState(null); // folders being uploaded whose names are already here: { items, folders }
  const [fromOwner, setFromOwner] = useState(null); // Shared with me: only what this person shared
  const [onlyChanged, setOnlyChanged] = useState(false); // only what others changed since you last opened it
  const [onlyAuto, setOnlyAuto] = useState(false); // Shared by me: only what reminds by itself
  const [onlyUnopened, setOnlyUnopened] = useState(false); // Shared with me: only what you never opened
  const [onlyAsked, setOnlyAsked] = useState(false); // Shared with me: only what its sharer reminded you about
  const [onlyNew, setOnlyNew] = useState(false); // only what arrived (in this folder, or in Shared with me) since you last looked
  useEffect(() => { const want = new URLSearchParams(window.location.search); setOnlyNew(false); setOnlyUnopened(want.get('waiting') === '1'); setOnlyChanged(false); setOnlyAsked(want.get('asked') === '1'); setOnlyAuto(false); }, [route.view, route.folderId]); // (?waiting=1 / ?asked=1: Home's cards open the list already narrowed) // a narrowing belongs to the list it was set on
  const [crumbs, setCrumbs] = useState([]);
  // Sort and list/grid, kept for you on the server (the same on every computer).
  const [look, setLook] = useState(() => user.drive_view || { sort: 'name', desc: false, layout: 'list' });
  const changeLook = (change) => {
    const next = { ...look, ...change };
    setLook(next);
    put('/users/me/drive-view', change).then((v) => setUser?.({ ...user, drive_view: v })).catch(() => {});
  };
  const sortBy = (sort) => changeLook(look.sort === sort ? { desc: !look.desc } : { sort, desc: sort !== 'name' }); // newest and biggest first, to start with
  const [folder, setFolder] = useState(null);
  const [usage, setUsage] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [uploads, setUploads] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [selected, setSelected] = useState(null);
  const fileInput = useRef();
  const madeDrive = useRef(null); // a shared drive just made: its members are asked for next
  const madeText = useRef(null); // a text file just made: opened for editing when its name window closes

  const filterQuery = route.filters ? FILTERS.filter(([k]) => route.filters[k]).map(([k]) => `&${k}=${encodeURIComponent(route.filters[k])}`).join('') : '';
  const key = `${route.view}:${route.folderId || ''}:${route.q || ''}:${filterQuery}:${route.label || ''}`;
  // Your labels (with how many files have each), for the sidebar.
  const [myLabels, setMyLabels] = useState([]);
  const loadLabels = useCallback(() => get('/files/labels').then(setMyLabels).catch(() => {}), []);
  // A label one place up (by -1) or down (by 1) on the left: your own order from then on.
  const orderLabels = async (i, by) => {
    const next = [...myLabels];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setMyLabels(next);
    try { await put('/files/labels/order', { labels: next.map((l) => l.name) }); } catch { loadLabels(); }
  };
  useEffect(() => { loadLabels(); }, [loadLabels]);
  // Starred folders in the sidebar, a click away (brought up to date whenever the list shown changes: starring one, say).
  const [starredFolders, setStarredFolders] = useState([]);
  useEffect(() => { get('/files/starred-folders').then(setStarredFolders).catch(() => {}); }, [files]);
  // One starred folder a place up (by -1) or down (by 1) in the sidebar: your own order.
  const orderStarred = async (i, by) => {
    const ids = starredFolders.map((f) => f.id), j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try { setStarredFolders(await put('/files/starred-folders/order', { ids })); } catch (e) { toast(e.message, 'error'); }
  };
  const labelColor = (name) => myLabels.find((l) => l.name === name)?.color;
  const setLabelColor = async (label, color) => { try { await put('/files/labels/color', { label, color }); loadLabels(); } catch (e) { toast(e.message, 'error'); } };

  // Only the latest request's answer is shown: moving between folders quickly, the folder you left can
  // answer last (and its files would show in the new one).
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    if (['approvals', 'signatures', 'activity', 'links'].includes(route.view)) { setFiles([]); return; } // their own lists (Approvals.jsx, Signatures.jsx)
    try {
      let url = `/files?view=${route.view}`;
      if (route.folderId) url += `&parent=${route.folderId}`;
      if (route.view === 'search') url += `&q=${encodeURIComponent(route.q)}${filterQuery}`;
      if (route.view === 'label') url += `&label=${encodeURIComponent(route.label)}`;
      const [list, path, f] = await Promise.all([
        get(url),
        route.folderId ? get(`/files/${route.folderId}/path`) : [],
        route.folderId ? get(`/files/${route.folderId}`) : null,
      ]);
      if (seq !== loadSeq.current) return;
      setFiles(list);
      setCrumbs(path);
      setFolder(f);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      // No connection: what's kept on this device instead (the files opened here lately).
      if (unreachable(e)) { setOfflineList(await keptList()); return; }
      toast(e.message, 'error');
      if (e.status === 404) navigate('/drive', { replace: true });
    }
    get('/files/usage').then(setUsage).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const [offlineList, setOfflineList] = useState(null); // without a connection: the files kept on this device
  // Files made available offline on purpose (kept on this device, Drive marks them).
  const [pinned, setPinned] = useState(() => new Set());
  const loadPinned = useCallback(() => keptList().then((l) => setPinned(new Set(l.filter((k) => k.pinned).map((k) => k.id)))), []);
  useEffect(() => { loadPinned(); }, [loadPinned]);
  const toggleOffline = async (f) => {
    if (pinned.has(f.id)) { await unpinOffline(f.id); toast(`“${f.name}” is no longer kept available offline`); loadPinned(); return; }
    toast(`Making “${f.name}” available offline…`);
    if (await keepOffline(f)) toast(`“${f.name}” is available offline on this device`); else toast('It couldn’t be kept just now. Try again.', 'error');
    loadPinned();
  };
  useEffect(() => { setFiles(null); setOfflineList(null); setSelected(null); setChecked(new Set()); load(); }, [load]);
  // Back online after showing what's on the device: the real list again.
  useEffect(() => { if (!offlineList) return undefined; const back = () => { setOfflineList(null); load(); }; window.addEventListener('online', back); return () => window.removeEventListener('online', back); }, [offlineList, load]);
  // Several files at once: tick them, then use the bar above the list.
  const [checked, setChecked] = useState(new Set());
  const toggleCheck = (id) => setChecked((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const picked = (files || []).filter((f) => checked.has(f.id));
  const zip = (ids) => { location.href = `/api/files/zip?ids=${ids.join(',')}`; };
  async function bulk(fn, msg) {
    const list = picked;
    let ok = 0;
    for (const f of list) { try { await fn(f); ok++; } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); } }
    if (ok && msg) toast(msg(ok));
    setChecked(new Set());
    load();
  }
  // Undo for moving and trashing: put each back (its folder, or out of the trash).
  const undoMove = (prev) => async () => {
    for (const { id, parent_id } of prev) { try { await patch(`/files/${id}`, { parent_id }); } catch (e) { toast(e.message, 'error'); } }
    toast('Moved back'); load();
  };
  async function trashWithUndo(list) {
    const done = [];
    const held = [];
    for (const f of list) { try { held.push((await patch(`/files/${f.id}`, { trashed: true }))?.held); done.push(f); } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); } }
    if (done.length) {
      const aside = heldText(addHeld(held)); // requests still waiting on them: said, so it isn't a surprise that signers can't sign
      toast(`${done.length === 1 ? 'Moved to trash' : `Moved ${done.length} to trash`}${aside ? ` · ${aside}` : ''}`, 'info', { action: { label: 'Undo', onClick: async () => {
        for (const f of done) { try { await patch(`/files/${f.id}`, { trashed: false }); } catch (e) { toast(e.message, 'error'); } }
        toast(done.length === 1 ? 'Restored' : `Restored ${done.length}`); load();
      } } });
    }
    setChecked(new Set());
    load();
  }
  // Copies of several at once (next to each; a folder with what is in it); Undo moves the copies to the trash.
  async function copyMany(list, parentId) {
    try {
      const out = await post('/files/copy-many', { ids: list.map((f) => f.id), ...(parentId !== undefined && { parent_id: parentId }) });
      for (const x of out.filter((y) => y.error)) toast(`${list.find((f) => f.id === x.id)?.name}: ${x.error}`, 'error');
      const copies = out.filter((x) => x.copy).map((x) => x.copy);
      for (const c of copies.filter((x) => x.skipped)) toast(`${c.name}: ${c.skipped} item${c.skipped === 1 ? ' was' : 's were'} left out because you can’t copy ${c.skipped === 1 ? 'it' : 'them'}`, 'error');
      if (copies.length) {
        toast(copies.length === 1 ? 'Made a copy' : `Made ${copies.length} copies`, 'info', { action: { label: 'Undo', onClick: async () => {
          for (const c of copies) { try { await patch(`/files/${c.id}`, { trashed: true }); } catch (e) { toast(e.message, 'error'); } }
          toast('Copies moved to trash'); load();
        } } });
      }
    } catch (e) { toast(e.message, 'error'); }
    setChecked(new Set());
    load();
  }
  // Drag files onto a folder (in the list or the path above it) to move them there.
  const [dropOn, setDropOn] = useState(null);
  async function moveInto(ids, folderId) {
    const moved = [];
    for (const id of ids) {
      if (id === folderId) continue;
      const before = (files || []).find((f) => f.id === id)?.parent_id ?? null;
      try { await patch(`/files/${id}`, { parent_id: folderId }); moved.push({ id, parent_id: before }); } catch (e) { toast(e.message, 'error'); }
    }
    if (moved.length) toast(`Moved ${moved.length} item${moved.length === 1 ? '' : 's'}`, 'info', { action: { label: 'Undo', onClick: undoMove(moved) } });
    setChecked(new Set());
    load();
  }
  const dropTarget = (folderId) => ({
    onDragOver: (e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; setDropOn(folderId ?? 'root'); } },
    onDragLeave: () => setDropOn(null),
    onDrop: (e) => { const raw = e.dataTransfer.getData(DRAG_TYPE); if (!raw) return; e.preventDefault(); e.stopPropagation(); setDropOn(null); moveInto(JSON.parse(raw), folderId ?? null); },
  });
  const taskTimer = useRef(null); // (several task changes close together: one reload)
  useEffect(() => () => clearTimeout(taskTimer.current), []);
  useEffect(() => onLive((m) => {
    if (m.type === 'files-changed' || m.type === 'content-changed' || m.type === 'live-connected') load();
    else if (m.type === 'comments-changed' && files?.some((f) => f.id === m.id)) load(); // its 💬 new count
    else if (m.type === 'tasks-changed') { clearTimeout(taskTimer.current); taskTimer.current = setTimeout(load, 800); } // the ✓ counts beside names
  }), [load, files]);
  // People asking for access to your files (a notification links here with ?requests=1).
  const [requests, setRequests] = useState([]);
  // Drive → Activity: how many entries are new since you last looked, counted beside it.
  const [activityNew, setActivityNew] = useState(0);
  useEffect(() => {
    const count = () => get('/files/activity/seen').then((r) => setActivityNew(r.new)).catch(() => {});
    count();
    let timer = null; // a burst of changes (a folder uploaded) asks once, a moment later
    const off = onLive((m) => { if (['files-changed', 'content-changed', 'activity-seen', 'live-connected'].includes(m.type)) { clearTimeout(timer); timer = setTimeout(count, 1500); } });
    return () => { off(); clearTimeout(timer); };
  }, []);
  // Approvals waiting for you, counted beside Approvals.
  const [waitingCount, setWaitingCount] = useState(0);
  useEffect(() => {
    const count = () => get('/approvals').then((r) => setWaitingCount(r.waiting.length)).catch(() => {});
    count();
    return onLive((m) => { if (m.type === 'approvals-changed' || m.type === 'live-connected') count(); });
  }, []);
  useEffect(() => onLive((m) => { if (m.type === 'approvals-changed' || m.type === 'signatures-changed') load(); }), [load]); // the list says where each file's approval and signatures stand
  // Files someone else changed since you last opened them, counted beside Recent (again whenever the list is loaded).
  const [changedTotal, setChangedTotal] = useState(0);
  useEffect(() => { get('/files/changed-count').then((r) => setChangedTotal(r.count || 0)).catch(() => {}); }, [files]);
  const [sharedNew, setSharedNew] = useState(0);
  useEffect(() => { get('/files/shared-new-count').then((r) => setSharedNew(r.count || 0)).catch(() => {}); }, [files]);
  // Documents waiting for your signature, counted beside Signatures.
  const [signCount, setSignCount] = useState(0);
  useEffect(() => {
    const count = () => get('/signatures').then((r) => setSignCount(r.waiting.length)).catch(() => {});
    count();
    return onLive((m) => { if (m.type === 'signatures-changed' || m.type === 'live-connected') count(); });
  }, []);
  const [requestsOpen, setRequestsOpen] = useState(false);
  const loadRequests = useCallback(() => get('/files/access-requests').then(setRequests).catch(() => {}), []);
  useEffect(() => { loadRequests(); }, [loadRequests]);
  useEffect(() => onLive((m) => { if (m.type === 'access-requests' || m.type === 'live-connected') loadRequests(); }), [loadRequests]);
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => { if (searchParams.get('requests')) { setRequestsOpen(true); setSearchParams({}, { replace: true }); } }, [searchParams, setSearchParams]);
  // /drive?shared=1: something was shared to Workspace from another app (see public/sw.js).
  const [sharedIn, setSharedIn] = useState(null);
  useEffect(() => {
    if (!searchParams.get('shared')) return;
    setSearchParams({}, { replace: true });
    readShared().then((v) => { if (v) setSharedIn(v); });
  }, [searchParams, setSearchParams]);
  // /drive?share=<file id>: its Share window (from "your link stops working soon").
  useEffect(() => {
    const id = searchParams.get('share');
    if (!id) return;
    setSearchParams({}, { replace: true });
    get(`/files/${id}`).then((f) => setDialog({ type: 'share', file: f })).catch((e) => toast(e.message, 'error'));
  }, [searchParams, setSearchParams]); // eslint-disable-line react-hooks/exhaustive-deps
  // /drive?preview=<file id>&comment=<id> (or &line=<n>): a file's preview (e.g. from a comment notification, or a link to a line).
  useEffect(() => {
    const id = searchParams.get('preview') || searchParams.get('file'); // (?file=: links given out before, by Email collaborators and the assistant)
    if (!id) return;
    const comment = searchParams.get('comment'), line = rangeFrom(searchParams.get('line')); // &line=12: a text file at that line
    setSearchParams({}, { replace: true });
    get(`/files/${id}`).then((f) => setDialog({ type: 'preview', file: f, comment, line })).catch((e) => toast(e.message, 'error'));
  }, [searchParams, setSearchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  const parentId = route.view === 'mine' ? route.folderId : null;
  const canCreate = route.view === 'mine' && (!folder || folder.role === 'editor' || folder.role === 'owner');

  /**
   * Upload files; each may come with `dir`, the folders it was in (uploading or dropping a folder),
   * which are found or made here first so the folder arrives as it was.
   */
  async function startUploads(list) {
    if (!canCreate) return toast('Open a folder you can edit to upload files', 'error');
    const items = [...list].map((entry) => {
      const file = entry instanceof File ? entry : entry.file;
      const dir = entry instanceof File ? (file.webkitRelativePath || '').split('/').slice(0, -1) : entry.dir;
      return { id: Math.random(), name: [...(dir || []), file.name].join('/'), progress: 0, file, dir: dir || [] };
    });
    if (!items.length) return;
    // A folder being uploaded whose name a folder here has: merge into it, or keep both ("Photos (1)").
    const folderClashes = route.view === 'mine' ? findFolderClashes(items, files || []) : new Map();
    if (folderClashes.size) { setFolderClash({ items, folders: folderClashes }); return; }
    checkFileClashes(items);
  }
  /** A file's name already here: ask first (replace with a new version, keep both, or skip those). */
  function checkFileClashes(items) {
    const clashes = route.view === 'mine' ? findClashes(items, files || []) : new Map();
    if (clashes.size) { setClash({ items, clashes }); return; }
    runUploads(items);
  }
  /** The folders' answer: 'merge' (as before), 'both' (a new folder each, numbered) or 'skip' (leave them out). */
  async function answerFolders({ items, folders }, choice) {
    setFolderClash(null);
    if (choice === 'merge') { checkFileClashes(items); return; }
    if (choice === 'skip') { const rest = items.filter((it) => !folders.has(it.dir[0])); if (rest.length) checkFileClashes(rest); return; }
    const made = new Map();
    try {
      for (const name of folders.keys()) made.set(name, (await post('/files/folder', { name, parent_id: parentId })).id);
    } catch (e) { toast(e.message, 'error'); return; }
    // Into the new folder: its own name is no longer part of the path.
    checkFileClashes(items.map((it) => (made.has(it.dir[0]) ? { ...it, base: made.get(it.dir[0]), dir: it.dir.slice(1) } : it)));
  }
  /** Upload them; `clash` = { clashes, choice: 'replace' | 'both' | 'skip' } for names already here. */
  async function runUploads(items0, clash = null) {
    const items = clash?.choice === 'skip' ? items0.filter((it) => !clash.clashes.has(it.id)) : items0;
    if (!items.length) return;
    setUploads((u) => [...u, ...items]);
    let replaced = 0;
    const folders = new Map(); // "a/b" → folder id
    let converted = 0;
    for (const it of items) {
      try {
        let into = it.base ?? parentId;
        if (it.dir.length) {
          const key = `${into}|${it.dir.join('/')}`;
          if (!folders.has(key)) folders.set(key, (await post('/files/folder-path', { parent_id: into, path: it.dir })).id);
          into = folders.get(key);
        }
        const same = clash?.choice === 'replace' && clash.clashes.get(it.id);
        if (same?.canReplace) {
          await uploadVersion(it.file, same.id, (p) => setUploads((u) => u.map((x) => (x.id === it.id ? { ...x, progress: p } : x))));
          replaced++;
          setUploads((u) => u.map((x) => (x.id === it.id ? { ...x, progress: 1, done: true } : x)));
          continue;
        }
        const rec = await uploadFile(it.file, into, (p) => setUploads((u) => u.map((x) => (x.id === it.id ? { ...x, progress: p } : x))), { convert: true });
        if (rec?.converted_from) converted++;
        if (rec?.convert_error) toast(`${it.file.name} was uploaded as it is: ${rec.convert_error}`, 'info');
        setUploads((u) => u.map((x) => (x.id === it.id ? { ...x, progress: 1, done: true } : x)));
      } catch (e) {
        setUploads((u) => u.map((x) => (x.id === it.id ? { ...x, error: e.message } : x)));
      }
    }
    if (replaced) toast(`${replaced === 1 ? '1 file' : `${replaced} files`} replaced with a new version (the old ${replaced === 1 ? 'one is' : 'ones are'} in version history)`);
    if (converted) toast(`${converted === 1 ? '1 file' : `${converted} files`} converted to ${converted === 1 ? 'a document, spreadsheet or presentation' : 'documents, spreadsheets and presentations'} (the original${converted === 1 ? ' is' : 's are'} in the trash)`);
    load();
  }

  // Upload new version: pick a file, it replaces the contents (the old ones stay in the history).
  const versionInput = useRef();
  const versionFor = useRef(null);
  const folderInput = useRef();
  async function uploadNewVersion(file) {
    const target = versionFor.current;
    if (!file || !target) return;
    const item = { id: Math.random(), name: `${target.name} (new version)`, progress: 0 };
    setUploads((u) => [...u, item]);
    try {
      await uploadVersion(file, target.id, (p) => setUploads((u) => u.map((x) => (x.id === item.id ? { ...x, progress: p } : x))));
      setUploads((u) => u.map((x) => (x.id === item.id ? { ...x, progress: 1, done: true } : x)));
      toast(`New version of ${target.name} uploaded`);
    } catch (e) {
      setUploads((u) => u.map((x) => (x.id === item.id ? { ...x, error: e.message } : x)));
    }
    load();
  }

  // A Word, Excel or PowerPoint file: make an editable Docs, Sheets or Slides copy and open it.
  async function openAs(f, as = null) {
    toast(`Opening ${f.name}…`);
    try { navigate(openPath(await post(`/files/${f.id}/open-as`, as ? { as } : {}))); } catch (e) { toast(e.message, 'error'); }
  }

  async function create(kind) {
    const id = offlineId(); // so one made offline is made once, with this id, when the connection is back
    try {
      const f = await post('/files/new', { kind, parent_id: parentId, id });
      navigate(openPath(f));
    } catch (e) {
      // No connection: a new document or spreadsheet starts on this device, is made in Drive (blank) when it's back,
      // and what's written in it meanwhile goes in then. (A spreadsheet's first sheet comes with its copy, so the one
      // made in Drive has none of its own; a presentation's first slide likewise.)
      if (unreachable(e) && ['doc', 'sheet', 'slides'].includes(kind)) {
        const name = { doc: 'Untitled document', sheet: 'Untitled spreadsheet', slides: 'Untitled presentation' }[kind], at = new Date().toISOString();
        let state = new Uint8Array([0, 0]); // an empty document
        if (kind !== 'doc') {
          const [Y, { sheetDocFromJson, deckDocFromJson }] = await Promise.all([import('yjs'), import('../collabsync.js')]);
          state = Y.encodeStateAsUpdate(kind === 'sheet' ? sheetDocFromJson({ sheets: [{ name: 'Sheet1' }] }) : deckDocFromJson({ theme: 'light', slides: [firstSlide()] }));
        }
        await changeAdd({ method: 'POST', url: '/files/new', body: { kind, parent_id: parentId || null, id, blank: true }, user: user.id, label: name });
        await keepDoc(id, { gen: null, fresh: true, state, dirty: true, file: { id, name, kind, owner_id: user.id, owner_name: user.name, parent_id: parentId || null, role: 'owner', page_setup: null, created_at: at, updated_at: at } });
        window.dispatchEvent(new Event('nw:changes'));
        navigate(`/${{ doc: 'docs', sheet: 'sheets', slides: 'slides' }[kind]}/${id}`);
        return;
      }
      toast(e.message, 'error');
    }
  }

  // Links to what's selected, a line each ("Name: link"), for an email or a chat.
  const copyLinks = async (files) => {
    const text = files.map((f) => `${f.name}: ${linkTo(f)}`).join('\n');
    try { await navigator.clipboard.writeText(text); toast(files.length === 1 ? 'Link copied' : `${files.length} links copied`); } catch { toast(text); }
  };

  function open(f) {
    const p = openPath(f);
    if (p) navigate(`${p}${f.place || ''}`); // a search match: at the slide or cell its words are on
    else setDialog({ type: 'preview', file: f, line: f.place_line ? { line: f.place_line, to: 0 } : null }); // (a text file: at the line its words are on)
  }

  const act = (fn, msg) => async () => {
    try { await fn(); if (msg) toast(msg); load(); } catch (e) { toast(e.message, 'error'); }
  };

  function itemMenu(f) {
    // A shortcut: open what it points to, find where that really is, or take the shortcut away.
    if (f.shortcut_id) return [
      !f.broken && { label: 'Open', icon: fileIcon(f), onClick: () => open(f) },
      !f.broken && { label: 'Show file location', icon: 'folder', onClick: async () => {
        try { const p = await get(`/files/${f.id}/path`); const up = p[p.length - 2]; navigate(up ? `/drive/folder/${up.id}` : f.owner_id === user.id ? '/drive' : '/drive/shared'); } catch (e) { toast(e.message, 'error'); }
      } },
      !f.broken && { label: 'Details', icon: 'more', onClick: () => setDialog({ type: 'details', file: f }) },
      f.shortcut_removable && { label: 'Remove shortcut', icon: 'trash', danger: true, onClick: act(() => del(`/files/shortcuts/${f.shortcut_id}`), 'Shortcut removed (the file itself is still there)') },
    ];
    const canEdit = f.role === 'owner' || f.role === 'editor';
    if (route.view === 'trash') return [
      { label: 'Restore', icon: 'restore', onClick: act(() => patch(`/files/${f.id}`, { trashed: false }), 'Restored') },
      { label: 'Delete forever', icon: 'trash', danger: true, onClick: () => setDialog({ type: 'delete', file: f }) },
    ];
    return [
      { label: 'Open', icon: fileIcon(f), onClick: () => open(f) },
      officeAs(f) && { label: `Open as ${officeAs(f).what}`, icon: officeAs(f).icon, onClick: () => openAs(f) },
      /\.(md|markdown)$/i.test(f.name) && f.kind === 'file' && { label: 'Open as presentation', icon: 'slides', onClick: () => openAs(f, 'slides') }, // (a slide a # heading)
      f.kind === 'file' && !viewOnly(f) && { label: 'Download', icon: 'download', onClick: () => { location.href = `/api/files/${f.id}/raw?download`; } },
      ['doc', 'sheet', 'slides'].includes(f.kind) && !viewOnly(f) && { label: 'Save a PDF copy here', icon: 'copy', onClick: async () => {
        try { const c = await post(`/files/${f.id}/pdf-copy`, {}); toast(c.replaced ? `${c.name} updated` : `${c.name} saved${c.parent_id === f.parent_id ? ' beside it' : ' in My Drive'}`); load(); } catch (e) { toast(e.message, 'error'); }
      } },
      f.kind === 'folder' && { label: 'Download as .zip', icon: 'download', onClick: () => zip([f.id]) },
      f.kind === 'folder' && { label: 'List contents in Sheets', icon: 'sheet', onClick: async () => {
        try { const r = await post(`/files/${f.id}/contents-sheet`, {}); toast(`Made “${r.name}”${r.more ? ' (the first 5,000 items)' : ''}`, 'info', { action: { label: 'Open', onClick: () => navigate(`/sheets/${r.id}`) } }); load(); } catch (e) { toast(e.message, 'error'); }
      } },
      mail?.enabled && f.kind !== 'folder' && !viewOnly(f) && { label: 'Email as attachment', icon: 'mail', onClick: () => emailFile(f) },
      mail?.enabled && (f.kind === 'doc' || f.kind === 'slides') && !viewOnly(f) && { label: 'Send as email', icon: 'mail', onClick: () => sendAsEmail(f) },
      (f.kind === 'doc' || (f.kind === 'file' && /\.(docx|odt|md|markdown|rtf|html?)$/i.test(f.name))) && !viewOnly(f) && { label: 'Open tables in Sheets', icon: 'sheet', onClick: async () => {
        try { const r = await post(`/files/${f.id}/tables-to-sheet`, {}); toast(`Made “${r.name}”${r.tables > 1 ? ` (${r.tables} tables, a sheet each)` : ''}`, 'info', { action: { label: 'Open', onClick: () => navigate(`/sheets/${r.id}`) } }); load(); } catch (e) { toast(e.message, 'error'); }
      } },
      { label: 'Copy link', icon: 'link', onClick: () => copyLinks([f]) },
      { label: 'Add to Tasks', icon: 'check', onClick: () => addToTasksWithToast(toast, navigate, { title: f.name, link: { url: openPath(f) || `/drive?preview=${f.id}`, label: `${f.kind === 'folder' ? 'Folder' : 'File'}: ${f.name}` } }) },
      { label: 'Details', icon: 'more', onClick: () => setDialog({ type: 'details', file: f }) },
      ['doc', 'sheet', 'slides'].includes(f.kind) && { label: pinned.has(f.id) ? 'Don’t keep offline' : 'Make available offline', icon: 'download', onClick: () => toggleOffline(f) },
      user.is_admin && ['doc', 'sheet', 'slides'].includes(f.kind) && { label: f.template ? 'Remove from company templates' : 'Make a company template', icon: 'doc',
        onClick: async () => { try { await put(`/files/${f.id}/template`, { template: !f.template }); toast(f.template ? 'No longer a company template' : 'Everyone in your company can now start from it (New → From a template)'); load(); } catch (e) { toast(e.message, 'error'); } } },
      f.owner_id === user.id && ['doc', 'sheet', 'slides'].includes(f.kind) && f.template !== 1 && { label: f.template === 2 ? 'Remove from my templates' : 'Use as my template', icon: 'copy',
        onClick: async () => { try { await put(`/files/${f.id}/my-template`, { template: f.template !== 2 }); toast(f.template === 2 ? 'Removed from your templates' : 'Added to your templates: New → From a template'); load(); } catch (e) { toast(e.message, 'error'); } } },
      { label: 'Chat with people who have access', icon: 'chat', onClick: () => chatAbout(f) },
      ['viewer', 'commenter'].includes(f.role) && !f.locked_at && { label: 'Request edit access', icon: 'edit', onClick: async () => {
        try { await post(`/files/${f.id}/request-access`, { role: 'editor' }); toast(`Asked ${f.owner_name || 'its owner'} for edit access`); } catch (e) { toast(e.message, 'error'); }
      } },
      mail?.enabled && f.kind !== 'folder' && ['owner', 'editor'].includes(f.role) && { label: 'Email people with access', icon: 'mail', onClick: () => emailPeopleWithAccess(f, { navigate, toast }) },
      f.kind !== 'folder' && ['owner', 'editor'].includes(f.role) && { label: 'Schedule a meeting with people with access', icon: 'calendar', onClick: () => meetPeopleWithAccess(f, { navigate, toast }) },
      { label: 'Labels…', icon: 'edit', onClick: () => setDialog({ type: 'labels', file: f }) },
      !!f.changed_since_seen && { label: 'Mark as seen', icon: 'check', onClick: act(() => post(`/files/${f.id}/mark-seen`, {}), 'No longer marked as changed') },
      { label: f.starred ? 'Remove star' : 'Add star', icon: f.starred ? 'star' : 'staroutline', onClick: act(() => put(`/files/${f.id}/star`, { starred: !f.starred }), f.starred ? 'Star removed' : 'Starred') },
      { label: 'Change notifications on/off', icon: 'bell', onClick: async () => {
        try { const now = (await get(`/files/${f.id}/watch`)).watching; await put(`/files/${f.id}/watch`, { on: !now }); toast(now ? `No more notifications about “${f.name}”` : `You’ll get a notification when someone else changes “${f.name}”`); } catch (e) { toast(e.message, 'error'); }
      } },
      '-',
      (f.role === 'owner' || (f.is_drive && f.role === 'editor')) && { label: f.is_drive ? 'Manage members' : 'Share', icon: 'share', onClick: () => setDialog({ type: 'share', file: f }) },
      f.role === 'owner' && f.owner_id === user.id && { label: 'Transfer ownership…', icon: 'person', onClick: () => setDialog({ type: 'transfer', file: f }) },
      canEdit && { label: 'Rename', icon: 'edit', onClick: () => setDialog({ type: 'rename', file: f }) },
      canEdit && { label: 'Move to…', icon: 'move', onClick: () => setDialog({ type: 'move', files: [f] }) },
      pdfPart(f) === 'pdf' && ['owner', 'editor'].includes(f.role) && !f.locked_at && { label: 'Send for signature…', icon: 'send', onClick: () => setDialog({ type: 'pdf-send-sign', files: [f] }) },
      pdfPart(f) === 'pdf' && { label: 'Fill & sign…', icon: 'edit', onClick: () => setDialog({ type: 'pdf-sign', files: [f] }) },
      pdfPart(f) === 'pdf' && { label: 'Organise pages…', icon: 'pdf', onClick: () => setDialog({ type: 'pdf-organize', files: [f] }) },
      pdfPart(f) === 'pdf' && !viewOnly(f) && { label: 'Extract pages…', icon: 'pdf', onClick: () => setDialog({ type: 'pdf-extract', files: [f] }) },
      !f.is_drive && !viewOnly(f) && { label: 'Make a copy', icon: 'copy', onClick: () => copyMany([f]) },
      !f.is_drive && !viewOnly(f) && { label: 'Copy to…', icon: 'copy', onClick: () => setDialog({ type: 'copyto', files: [f] }) },
      { label: 'Add shortcut to Drive…', icon: 'link', onClick: () => setDialog({ type: 'shortcut', files: [f] }) },
      route.view === 'sharedbyme' && f.not_opened_by?.length > 0 && { label: 'Remind who hasn’t opened it…', icon: 'bell', onClick: () => setDialog({ type: 'remind', file: f }) },
      route.view === 'sharedbyme' && (f.can_tell || f.auto_days) && { label: f.auto_days ? 'Stop the automatic reminder' : 'Remind who hasn’t opened it automatically', icon: 'bell', onClick: async () => {
        // No days sent: the file keeps what was chosen for it before (three to begin with).
        try { const r = await put(`/files/${f.id}/auto-remind`, { on: !f.auto_days }); toast(f.auto_days ? 'Nobody will be reminded automatically' : `People who haven’t opened it ${r.days === 1 ? 'a day' : `${r.days} days`} after you shared it will be reminded once${r.note ? `, with your note “${r.note}”` : ''}${r.due_now ? ` · ${dueSoonWords(r.due_people, r.due_now)}` : ''}`); load(); } catch (e) { toast(e.message, 'error'); }
      } },
      route.view === 'sharedbyme' && (f.can_tell || f.telling) && { label: f.telling ? 'Stop telling me when it’s opened' : 'Tell me when someone opens it', icon: 'bell', onClick: async () => {
        try { await put(`/files/${f.id}/tell-opened`, { on: !f.telling }); toast(f.telling ? 'You won’t be told when it’s opened' : 'You’ll be told the first time each person opens it'); load(); } catch (e) { toast(e.message, 'error'); }
      } },
      route.view === 'shared' && !!f.direct && !!f.share_ends && { label: 'Ask for longer access', icon: 'clock', onClick: async () => {
        try { await post(`/files/${f.id}/ask-longer`, {}); toast(`Asked ${f.owner_name} to let you keep “${f.name}” longer`); } catch (e) { toast(e.message, 'error'); }
      } },
      route.view === 'shared' && !!f.asked_by && { label: 'Not now (take the ask off)', icon: 'close', onClick: async () => {
        try { await del(`/files/${f.id}/asked`); toast(`No longer marked as asked. ${f.asked_by} isn’t told.`); load(); } catch (e) { toast(e.message, 'error'); }
      } },
      route.view === 'shared' && !!f.direct && f.owner_id !== user.id && { label: 'Remove from Shared with me', icon: 'close', onClick: async () => {
        try {
          const r = await del(`/files/${f.id}/my-access`);
          toast(r.still ? `Removed: you can still open “${f.name}” through a group or your company` : `“${f.name}” removed: ask its owner if you need it again`);
          load();
        } catch (e) { toast(e.message, 'error'); }
      } },
      f.kind !== 'folder' && '-',
      f.kind !== 'folder' && canEdit && !f.locked_at && { label: 'Lock (stop changes)', icon: 'lock', onClick: act(() => put(`/files/${f.id}/lock`, { locked: true }), 'Locked: nobody can change it until it’s unlocked') },
      f.locked_at && (f.locked_by === user.id || f.role === 'owner') && { label: 'Unlock', icon: 'lock', onClick: act(() => put(`/files/${f.id}/lock`, { locked: false }), 'Unlocked') },
      f.kind === 'file' && canEdit && !f.locked_at && { label: 'Upload new version', icon: 'upload', onClick: () => { versionFor.current = f; versionInput.current.click(); } },
      f.kind !== 'folder' && { label: 'Version history', icon: 'clock', onClick: () => setDialog({ type: 'versions', file: f }) },
      f.kind !== 'folder' && canEdit && { label: 'Request approval…', icon: 'check', onClick: () => setDialog({ type: 'approval', file: f }) },
      canEdit && '-',
      canEdit && { label: 'Move to trash', icon: 'trash', danger: true, onClick: () => trashWithUndo([f]) },
    ];
  }

 // The list as chosen: Recent stays newest first, search results best match first, until you sort them.
  const sortChosen = look.sort !== 'name' || look.desc;
  const sorted = files ? (['recent', 'search', 'shared'].includes(route.view) && !sortChosen ? files : sortFiles(files, look)) : [];
  // Shared with me, from one person (the "From" buttons above the list).
  const from = route.view === 'shared' && fromOwner && sorted.some((f) => f.owner_id === fromOwner) ? fromOwner : null;
  // Only the files someone else changed since you last opened them (the button above the list, there while any is).
  const changedCount = sorted.filter((f) => f.changed_since_seen).length;
  const changedOnly = onlyChanged && changedCount > 0;
  const isNew = (f) => !!(f.new_since_visit || f.new_shared);
  const newCount = sorted.filter(isNew).length;
  const newOnly = onlyNew && newCount > 0;
  const isUnopened = (f) => (route.view === 'shared' ? !!f.unopened : route.view === 'sharedbyme' ? f.not_opened_by?.length > 0 : false); // by you; or, of yours, by someone you shared it with
  const unopenedCount = sorted.filter(isUnopened).length;
  const unopenedOnly = onlyUnopened && unopenedCount > 0;
  const askedCount = sorted.filter((f) => f.asked_by).length;
  const askedOnly = onlyAsked && askedCount > 0;
  const autoCount = route.view === 'sharedbyme' ? sorted.filter((f) => f.auto_days).length : 0;
  const autoOnly = onlyAuto && autoCount > 0;
  const shown = (from ? sorted.filter((f) => f.owner_id === from) : sorted).filter((f) => !changedOnly || f.changed_since_seen).filter((f) => !newOnly || isNew(f)).filter((f) => !unopenedOnly || isUnopened(f)).filter((f) => !askedOnly || f.asked_by).filter((f) => !autoOnly || f.auto_days);
  // A big folder is put on the page a batch at a time (10,000 rows at once took seconds): more as the end of
  // the list scrolls into view, all of them for End, Select all and the like. The data is all here already.
  const [limit, setLimit] = useState(ROWS_STEP);
  useEffect(() => { setLimit(ROWS_STEP); }, [key, look.sort, look.desc, from]);
  const rendered = shown.length > limit ? shown.slice(0, limit) : shown;
  const moreRef = useRef(null);
  useEffect(() => {
    const el = moreRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) setLimit((n) => n + ROWS_STEP); }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [rendered.length, shown.length]);
  const moreRow = shown.length > rendered.length && (
    <div ref={moreRef} className="more-files"><button type="button" className="btn small" onClick={() => setLimit((n) => n + ROWS_STEP)}>Show {Math.min(ROWS_STEP, shown.length - rendered.length)} more of {shown.length - rendered.length}</button></div>
  );
  const owners = route.view === 'shared' && files ? sharers(files) : [];

  // Keyboard (see drivekeys.js): ↑ / ↓ (or J / K), Home and End move between the files (focus and
  // selection with them); Enter opens (on each item); X ticks one; S stars it; F2 renames; Delete or #
  // moves it to the trash; U goes up a folder. The menu's own actions do the work.
  const keyState = useRef();
  keyState.current = { keysOn: user?.keys !== false, shown, itemMenu, crumbs, route, navigate, toggleCheck, setSelected, setLimit };
  useEffect(() => {
    const items = () => [...document.querySelectorAll('table.files tbody tr[tabindex], .file-grid .tile-face')];
    const onKey = (e) => {
      const st = keyState.current;
      if (document.querySelector('.modal-backdrop, [role=menu], [role=dialog]')) return;
      const all = items();
      const i = all.findIndex((el) => el === document.activeElement || el.contains(document.activeElement) && document.activeElement.tagName !== 'INPUT');
      const hit = driveKey(e, i >= 0);
      if (!hit || (hit.letter && !st.keysOn)) return;
      const f = i >= 0 ? st.shown[i] : null;
      const run = (...labels) => { const m = f && st.itemMenu(f).filter(Boolean).find((x) => labels.includes(x.label)); if (m) { e.preventDefault(); m.onClick(); } };
      switch (hit.action) {
        case 'next': case 'prev': case 'first': case 'last': {
          if (hit.action === 'last' && st.shown.length > all.length) { // not all on the page yet: put them there, then go
            e.preventDefault();
            st.setLimit(st.shown.length);
            requestAnimationFrame(() => requestAnimationFrame(() => { const now = items(); const last = now[now.length - 1]; last?.focus(); last?.scrollIntoView?.({ block: 'nearest' }); const g = st.shown[now.length - 1]; if (g) st.setSelected(g.shortcut_id || g.id); }));
            return;
          }
          const j = stepIndex(all.length, i, hit.action);
          if (j < 0) return;
          e.preventDefault();
          all[j].focus(); all[j].scrollIntoView?.({ block: 'nearest' });
          const g = st.shown[j]; if (g) st.setSelected(g.shortcut_id || g.id);
          return;
        }
        case 'check': if (f && !f.shortcut_id) { e.preventDefault(); st.toggleCheck(f.id); } return;
        case 'star': run('Add star', 'Remove star'); return;
        case 'rename': run('Rename'); return;
        case 'trash': run('Move to trash', 'Remove shortcut'); return;
        case 'up': {
          if (st.route.view !== 'mine' || !st.route.folderId) return;
          e.preventDefault();
          const c = st.crumbs;
          st.navigate(c.length >= 2 ? `/drive/folder/${c[c.length - 2].id}` : c[0]?.is_drive ? '/drive/drives' : '/drive');
          return;
        }
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const sortHead = (key, label, cls = '') => (
    <th className={cls} aria-sort={look.sort === key ? (look.desc ? 'descending' : 'ascending') : 'none'}>
      <button type="button" className="th-sort" onClick={() => sortBy(key)} title={`Sort by ${label.toLowerCase()}`}>{label}{look.sort === key && <span aria-hidden="true"> {look.desc ? '↓' : '↑'}</span>}</button>
    </th>
  );
  const title = route.view === 'label' ? `🏷 ${route.label}` : route.view === 'search' ? (route.q ? `Search results for “${route.q}”` : 'Search') : TITLES[route.view];
  const setFilter = (k, v) => {
    const p = new URLSearchParams({ q: route.q });
    for (const [f] of FILTERS) { const val = f === k ? v : route.filters[f]; if (val) p.set(f, val); }
    navigate(`/drive/search?${p}`, { replace: true });
  };

  return (
    <div className="drive">
      <aside className="subnav">
        <Menu align="left" trigger={(p) => <button className="btn new-btn" {...p} disabled={!canCreate}><Icon name="plus" /> New</button>} items={[
          { label: 'New folder', icon: 'folder', onClick: () => setDialog({ type: 'folder' }) },
          '-',
          { label: 'Upload files', icon: 'upload', onClick: () => fileInput.current.click() },
          { label: 'Upload folder', icon: 'folder', onClick: () => folderInput.current.click() },
          { label: 'Scan to PDF…', icon: 'pdf', onClick: () => setDialog({ type: 'scan' }) },
          '-',
          { label: 'Document', icon: 'doc', onClick: () => create('doc') },
          { label: 'Spreadsheet', icon: 'sheet', onClick: () => create('sheet') },
          { label: 'Presentation', icon: 'slides', onClick: () => create('slides') },
          { label: 'From a template…', icon: 'doc', onClick: () => setDialog({ type: 'templates' }) },
          { label: 'Text file…', icon: 'file', onClick: () => setDialog({ type: 'text-file' }) },
        ]} />
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { startUploads(e.target.files); e.target.value = ''; }} />
        <input ref={folderInput} type="file" multiple hidden webkitdirectory="" aria-label="Folder to upload" onChange={(e) => { startUploads(e.target.files); e.target.value = ''; }} />
        <NavLink end to="/drive" className={() => `subnav-item ${route.view === 'mine' && !crumbs[0]?.is_drive ? 'active' : ''}`}><Icon name="folder" />My Drive</NavLink>
        <NavLink to="/drive/drives" className={() => `subnav-item ${route.view === 'drives' || (route.view === 'mine' && crumbs[0]?.is_drive) ? 'active' : ''}`}><Icon name="people" />Shared drives</NavLink>
        <NavLink to="/drive/shared" className="subnav-item"><Icon name="share" /><span className="grow">Shared with me</span>{sharedNew > 0 && <span className="count" aria-label={`${sharedNew} shared since you last looked`} title="Shared with you since you last looked here, and not opened yet">{sharedNew}</span>}</NavLink>
        <NavLink to="/drive/sharedbyme" className="subnav-item"><Icon name="people" />Shared by me</NavLink>
        <NavLink to="/drive/recent" className="subnav-item"><Icon name="clock" /><span className="grow">Recent</span>{changedTotal > 0 && <span className="count" aria-label={`${changedTotal} changed since you opened ${changedTotal === 1 ? 'it' : 'them'}`} title="Changed by someone else since you opened them">{changedTotal}</span>}</NavLink>
        <NavLink to="/drive/starred" className="subnav-item"><Icon name="staroutline" />Starred</NavLink>
        <NavLink to="/drive/approvals" className="subnav-item"><Icon name="check" /><span className="grow">Approvals</span>{waitingCount > 0 && <span className="count" aria-label={`${waitingCount} waiting for you`}>{waitingCount}</span>}</NavLink>
        <NavLink to="/drive/signatures" className="subnav-item"><span aria-hidden="true" style={{ width: 24, textAlign: 'center' }}>✍️</span><span className="grow">Signatures</span>{signCount > 0 && <span className="count" aria-label={`${signCount} waiting for your signature`}>{signCount}</span>}</NavLink>
        {user.allow_links !== false && <NavLink to="/drive/links" className="subnav-item"><Icon name="link" /><span className="grow">Shared by link</span></NavLink>}
        <NavLink to="/drive/activity" className="subnav-item"><Icon name="restore" /><span className="grow">Activity</span>{activityNew > 0 && route.view !== 'activity' && <span className="count" aria-label={`${activityNew} new`}>{activityNew > 99 ? '99+' : activityNew}</span>}</NavLink>
        <NavLink to="/drive/trash" className="subnav-item"><Icon name="trash" />Trash</NavLink>
        {starredFolders.length > 0 && <div className="subnav-title" id="starred-folders-h">Starred folders</div>}
        {starredFolders.length > 0 && <div role="group" aria-labelledby="starred-folders-h">
          {starredFolders.map((f, i) => (
            <div key={f.id} className="drive-label-row">
              <NavLink to={`/drive/folder/${f.id}`} className={() => `subnav-item ${route.folderId === f.id ? 'active' : ''}`}><Icon name="folder" style={f.color ? { color: f.color } : undefined} /><span className="grow ellipsis">{f.name}</span></NavLink>
              {starredFolders.length > 1 && <Menu align="right" trigger={(p) => <button type="button" className="icon-btn drive-label-menu" aria-label={`Move starred folder ${f.name}`} title="Put your starred folders in your own order" {...p}><Icon name="more" size={16} /></button>}
                items={[...(i > 0 ? [{ label: 'Move up', onClick: () => orderStarred(i, -1) }] : []), ...(i < starredFolders.length - 1 ? [{ label: 'Move down', onClick: () => orderStarred(i, 1) }] : [])]} />}
            </div>
          ))}
        </div>}
        {myLabels.length > 0 && <div className="subnav-title">Labels</div>}
        {myLabels.map((l, i) => (
          <div key={l.name} className="drive-label-row">
            <NavLink to={`/drive/label/${encodeURIComponent(l.name)}`} className="subnav-item" aria-label={`Label ${l.name}, ${l.count}`}>
              {l.color ? <span className="drive-label-dot" style={{ background: l.color }} aria-hidden="true" /> : <span aria-hidden="true" style={{ width: 24, textAlign: 'center' }}>🏷</span>}<span className="grow ellipsis">{l.name}</span><span className="count">{l.count}</span></NavLink>
            <Menu align="right" trigger={(p) => <button type="button" className="icon-btn drive-label-menu" aria-label={`Edit label ${l.name}`} title="Rename or delete" {...p}><Icon name="more" size={16} /></button>}
              items={[...LABEL_COLORS.map(([c, name]) => ({ label: `${l.color === c ? '✓ ' : ''}${name}`, onClick: () => setLabelColor(l.name, c) })), { label: 'No colour', onClick: () => setLabelColor(l.name, null) }, '-',
                ...(i > 0 ? [{ label: 'Move up', onClick: () => orderLabels(i, -1) }] : []), ...(i < myLabels.length - 1 ? [{ label: 'Move down', onClick: () => orderLabels(i, 1) }] : []),
                { label: 'Download all (.zip)', onClick: () => { window.location.href = `/api/files/zip?label=${encodeURIComponent(l.name)}`; } },
                { label: 'Rename label…', onClick: () => setDialog({ type: 'label-rename', label: l.name }) }, { label: 'Delete label', danger: true, onClick: () => setDialog({ type: 'label-delete', label: l.name }) }]} />
          </div>
        ))}
        {requests.length > 0 && <button type="button" className="subnav-item" onClick={() => setRequestsOpen(true)}><Icon name="lock" /><span className="grow">Access requests</span><span className="count">{requests.length}</span></button>}
        {usage && (
          <button type="button" className="usage" aria-label="Storage" title="See what takes up space" onClick={() => setDialog({ type: 'storage' })}>
            <div className="muted small">{formatBytes(usage.used)} used{usage.disk && ` · ${formatBytes(usage.disk.free)} free on NAS`}</div>
            {usage.disk && <div className="bar"><div style={{ width: `${Math.min(100, (1 - usage.disk.free / usage.disk.total) * 100)}%` }} /></div>}
          </button>
        )}
      </aside>

      <section
        className={`drive-main ${dragging ? 'dragging' : ''}`}
        onDragOver={(e) => { if (canCreate && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
        onDrop={async (e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) startUploads(await droppedFiles(e.dataTransfer)); }}
      >
        <div className="drive-head">
          {title ? <h1>{title}</h1> : (
            <nav className="crumbs" aria-label="Folder path">
              {crumbs[0]?.is_drive ? <button className="crumb" onClick={() => navigate('/drive/drives')}>Shared drives</button>
                : <button className={`crumb ${dropOn === 'root' ? 'drop-on' : ''}`} onClick={() => navigate('/drive')} {...dropTarget(null)}>My Drive</button>}
              {crumbs.map((c) => (
                <span key={c.id} className="crumb-wrap"><Icon name="right" size={18} />
                  <button className={`crumb ${dropOn === c.id ? 'drop-on' : ''}`} onClick={() => navigate(`/drive/folder/${c.id}`)} {...dropTarget(c.id)}>{c.name}</button></span>
              ))}
            </nav>
          )}
          {route.view === 'trash' && files?.length > 0 && (
            <button className="btn" onClick={() => setDialog({ type: 'empty-trash' })}>Empty trash</button>
          )}
          {route.view === 'shared' && files?.some((f) => f.direct) && (
            <button className="btn" title="What's shared with you, a row each: whose it is, who shared it and your access" onClick={async () => {
              try { const r = await post('/files/shared-with-me/sheet', {}); toast(`Made “${r.name}” in your Drive`, 'info', { action: { label: 'Open', onClick: () => navigate(`/sheets/${r.id}`) } }); } catch (e) { toast(e.message, 'error'); }
            }}><Icon name="sheet" /> Open in Sheets</button>
          )}
          {route.view === 'sharedbyme' && files?.length > 0 && (
            <button className="btn" title="What you've shared and with whom, a row each, in a new spreadsheet" onClick={async () => {
              try { const r = await post('/files/shared-by-me/sheet', {}); toast(`Made “${r.name}” in your Drive`, 'info', { action: { label: 'Open', onClick: () => navigate(`/sheets/${r.id}`) } }); } catch (e) { toast(e.message, 'error'); }
            }}><Icon name="sheet" /> Open in Sheets</button>
          )}
          {route.view === 'drives' && <button className="btn" onClick={() => setDialog({ type: 'drive' })}><Icon name="plus" /> New shared drive</button>}
          {route.view === 'mine' && crumbs[0]?.is_drive && (
            <button className="btn" onClick={async () => { try { setDialog({ type: 'share', file: await get(`/files/${crumbs[0].id}`) }); } catch (e) { toast(e.message, 'error'); } }}>
              <Icon name="people" /> Members
            </button>
          )}
          {!['approvals', 'signatures', 'activity', 'links'].includes(route.view) && (
            <div className="drive-layout" role="group" aria-label="Show files as">
              <button type="button" className={look.layout === 'list' ? 'on' : ''} aria-pressed={look.layout === 'list'} onClick={() => changeLook({ layout: 'list' })} title="List"><Icon name="menu" size={18} /><span className="sr-only">List</span></button>
              <button type="button" className={look.layout === 'grid' ? 'on' : ''} aria-pressed={look.layout === 'grid'} onClick={() => changeLook({ layout: 'grid' })} title="Grid"><Icon name="apps" size={18} /><span className="sr-only">Grid</span></button>
              {look.layout === 'grid' && <select aria-label="Sort by" value={`${look.sort}:${look.desc ? 'desc' : 'asc'}`} onChange={(e) => { const [sort, dir] = e.target.value.split(':'); changeLook({ sort, desc: dir === 'desc' }); }}>
                <option value="name:asc">Name A → Z</option><option value="name:desc">Name Z → A</option>
                <option value="modified:desc">Newest first</option><option value="modified:asc">Oldest first</option>
                <option value="size:desc">Largest first</option><option value="size:asc">Smallest first</option>
              </select>}
            </div>
          )}
        </div>
        {route.view === 'mine' && !route.folderId && <Suggested onOpen={open} />}
        {route.view === 'search' && (
          <div className="search-filters" role="group" aria-label="Filters">
            {FILTERS.filter(([k]) => k !== 'label' || myLabels.length || route.filters.label).map(([k, label, given]) => [k, label, given || [['', 'Any label'], ...[...new Set([...myLabels.map((l) => l.name), ...(route.filters.label ? [route.filters.label] : [])])].map((n) => [n, n])]]).map(([k, label, options]) => (
              <select key={k} aria-label={label} className={route.filters[k] ? 'on' : ''} value={route.filters[k]} onChange={(e) => setFilter(k, e.target.value)}>
                {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
              </select>
            ))}
            {FILTERS.some(([k]) => route.filters[k]) && <button type="button" className="link-btn small" onClick={() => navigate(`/drive/search?q=${encodeURIComponent(route.q)}`, { replace: true })}>Clear filters</button>}
          </div>
        )}
        {picked.length > 0 && (
          <div className="select-bar" role="toolbar" aria-label="Selected files">
            <strong>{picked.length} selected</strong>
            {route.view === 'trash' ? <>
              <button className="btn small" onClick={() => bulk((f) => patch(`/files/${f.id}`, { trashed: false }), (n) => `Restored ${n}`)}><Icon name="restore" size={16} /> Restore</button>
            </> : <>
              <button className="btn small" onClick={() => zip(picked.map((f) => f.id))}><Icon name="download" size={16} /> Download</button>
              <button className="btn small" onClick={() => bulk((f) => put(`/files/${f.id}/star`, { starred: true }), (n) => `Starred ${n}`)}><Icon name="star" size={16} /> Star</button>
              <button className="btn small" title="A link to each, a line each (only people who can open them get in)" onClick={() => copyLinks(picked)}><Icon name="link" size={16} /> Copy links</button>
              <button className="btn small" title="Links to them in a Chat conversation's message box, to add a word and send" onClick={() => setDialog({ type: 'chat', files: picked })}><Icon name="chat" size={16} /> Send in Chat…</button>
              {mail?.enabled && <button className="btn small" title="A new email with a link to each (it offers to share them with recipients who can't open them)" onClick={() => emailLinks(picked)}><Icon name="mail" size={16} /> Email links</button>}
              <button className="btn small" onClick={() => setDialog({ type: 'bulk-label', files: picked })}><span aria-hidden="true">🏷</span> Label…</button>
              {picked.every(pdfPart) && <button className="btn small" onClick={() => setDialog({ type: 'pdf-combine', files: picked })}><Icon name="pdf" size={16} /> Combine into PDF</button>}
              {picked.length === 2 && picked.every(comparableFile) && <button className="btn small" title="What's different between them, line by line" onClick={() => setDialog({ type: 'compare', files: picked })}><Icon name="copy" size={16} /> Compare</button>}
              {picked.length > 1 && picked.length <= 20 && picked.every((f) => f.kind !== 'folder' && !f.shortcut_id && (f.role === 'owner' || f.role === 'editor')) && <button className="btn small" title="Ask the same colleagues to approve each of these" onClick={() => setDialog({ type: 'approval', files: picked })}><Icon name="check" size={16} /> Request approval…</button>}
              {picked.length > 1 && picked.every((f) => !f.is_drive) && <button className="btn small" onClick={() => copyMany(picked)}><Icon name="copy" size={16} /> Make a copy</button>}
              {picked.length > 1 && picked.every((f) => !f.is_drive) && <button className="btn small" onClick={() => setDialog({ type: 'copyto', files: picked })}><Icon name="copy" size={16} /> Copy to</button>}
              {route.view === 'sharedbyme' && picked.every((f) => f.can_tell || f.auto_days) && (() => {
                const stop = picked.every((f) => f.auto_days);
                return <button className="btn small" title={stop ? 'None of these will remind people by itself any more' : 'People who haven’t opened one of these some days after you shared it are reminded once, in your name'} onClick={async () => {
                  try {
                    const r = await put('/files/auto-remind', { ids: picked.map((f) => f.id), on: !stop });
                    toast(stop ? (r.files === 1 ? '1 file no longer reminds by itself' : `${r.files} files no longer remind by themselves`) : `${r.files === 1 ? '1 more file reminds by itself' : `${r.files} more files remind by themselves`}${r.due_now ? ` · ${dueSoonWords(r.due_people, r.due_now)}` : ''}`, undefined,
                      r.ids?.length ? { action: { label: 'Undo', onClick: async () => { try { const u = await put('/files/auto-remind', { ids: r.ids, on: stop, undo: true }); toast(u.files === 1 ? 'Back as it was on 1 file' : `Back as it was on ${u.files} files`); load(); } catch (e) { toast(e.message, 'error'); } } } } : undefined);
                    setChecked(new Set()); load();
                  } catch (e) { toast(e.message, 'error'); }
                }}><Icon name="bell" size={16} /> {stop ? 'Stop reminding automatically' : 'Remind automatically'}</button>;
              })()}
              {picked.every((f) => f.owner_id === user.id && !f.is_drive && !f.shortcut_id) && <button className="btn small" title="Take away everyone's access: people, groups and your whole company" onClick={() => setDialog({ type: 'unshare', files: picked })}><Icon name="share" size={16} /> Stop sharing</button>}
              {picked.every((f) => f.role === 'owner' || f.role === 'editor') && <>
                <button className="btn small" onClick={() => setDialog({ type: 'move', files: picked })}><Icon name="move" size={16} /> Move</button>
                {picked.length > 1 && <button className="btn small" onClick={() => setDialog({ type: 'rename-many', files: picked })}><Icon name="edit" size={16} /> Rename</button>}
                <button className="btn small danger" onClick={() => trashWithUndo(picked)}><Icon name="trash" size={16} /> Trash</button>
              </>}
            </>}
            <div className="grow" />
            <button className="btn small" onClick={() => setChecked(new Set())}>Clear</button>
          </div>
        )}
        {folder && folder.owner_id !== user.id && <p className="muted small">Owned by {folder.owner_name}<OwnerOrg f={folder} user={user} /> · you can {folder.role === 'viewer' ? 'view' : folder.role === 'commenter' ? 'view and comment' : 'edit'}</p>}

        {((newCount > 0 && sorted.length > newCount) || (unopenedCount > 0 && sorted.length > unopenedCount) || (askedCount > 0 && sorted.length > askedCount) || (autoCount > 0 && sorted.length > autoCount) || (route.view === 'sharedbyme' && unopenedCount > 1)) && (
          <div className="row wrap new-only" style={{ gap: 6, margin: '0 0 8px' }}>
            {newCount > 0 && sorted.length > newCount && <button type="button" className={`btn small ${newOnly ? 'primary' : ''}`} aria-pressed={newOnly} onClick={() => setOnlyNew(!newOnly)}>New since you last looked · {newCount}</button>}
            {unopenedCount > 0 && sorted.length > unopenedCount && <button type="button" className={`btn small ${unopenedOnly ? 'primary' : ''}`} aria-pressed={unopenedOnly} title={route.view === 'sharedbyme' ? 'Your files that someone you shared them with hasn’t opened' : 'What was shared with you that you haven’t opened'} onClick={() => setOnlyUnopened(!unopenedOnly)}>{route.view === 'sharedbyme' ? 'Waiting to be opened' : 'Not opened yet'} · {unopenedCount}</button>}
            {route.view === 'sharedbyme' && unopenedCount > 1 && <button type="button" className="btn small" title="Send a reminder about each of them" onClick={() => setDialog({ type: 'remind-all', files: sorted.filter(isUnopened) })}>Remind all…</button>}
            {askedCount > 0 && sorted.length > askedCount && <button type="button" className={`btn small ${askedOnly ? 'primary' : ''}`} aria-pressed={askedOnly} title="What its sharer reminded you to look at" onClick={() => setOnlyAsked(!askedOnly)}>Asked of you · {askedCount}</button>}
            {autoCount > 0 && sorted.length > autoCount && <button type="button" className={`btn small ${autoOnly ? 'primary' : ''}`} aria-pressed={autoOnly} title="Your files that remind people who haven’t opened them, by themselves" onClick={() => setOnlyAuto(!autoOnly)}>Reminding by itself · {autoCount}</button>}
          </div>
        )}
        {changedCount > 0 && (
          <div className="row wrap changed-only" style={{ gap: 6, margin: '0 0 8px' }}>
            <button type="button" className={`btn small ${changedOnly ? 'primary' : ''}`} aria-pressed={changedOnly} onClick={() => setOnlyChanged(!changedOnly)}>Changed since you opened them · {changedCount}</button>
            <button type="button" className="btn small" title="Stop marking them as changed, without opening them" onClick={async () => {
              try { const r = await post('/files/mark-seen', { ids: sorted.filter((f) => f.changed_since_seen).slice(0, 500).map((f) => f.id) }); toast(`${r.marked} file${r.marked === 1 ? '' : 's'} no longer marked as changed`); setOnlyChanged(false); load(); } catch (e) { toast(e.message, 'error'); }
            }}>Mark all as seen</button>
          </div>
        )}
        {owners.length > 1 && (
          <div className="row wrap shared-from" role="group" aria-label="From" style={{ gap: 6, margin: '0 0 8px' }}>
            <span className="muted small">From</span>
            <button type="button" className={`btn small ${!from ? 'primary' : ''}`} aria-pressed={!from} onClick={() => setFromOwner(null)}>Everyone</button>
            {owners.slice(0, 12).map((o) => (
              <button key={o.id} type="button" className={`btn small ${from === o.id ? 'primary' : ''}`} aria-pressed={from === o.id} onClick={() => setFromOwner(from === o.id ? null : o.id)}>{o.name} · {o.count}</button>
            ))}
          </div>
        )}
        {route.view === 'approvals' ? <ApprovalsView /> : route.view === 'signatures' ? <SignaturesView /> : route.view === 'activity' ? <RecentActivity /> : route.view === 'links' ? <MyLinks /> : offlineList ? <OnThisDevice list={offlineList} onChanged={async () => setOfflineList(await keptList())} /> : files === null ? <p className="muted">Loading…</p> : files.length === 0 ? (
          route.view === 'trash' ? <Empty icon="trash" title="Trash is empty" />
            : route.view === 'search' ? <Empty icon="search" title="No matching files" />
              : route.view === 'shared' ? <Empty icon="people" title="Nothing shared with you yet" />
              : route.view === 'sharedbyme' ? <Empty icon="people" title="You haven't shared anything yet">Files and folders you share with people, groups or everyone in the company show up here.</Empty>
              : route.view === 'drives' ? <Empty icon="people" title="No shared drives yet">A shared drive belongs to a team: everyone in it sees the same files, and what people add stays when they leave. Make one with New shared drive.</Empty>
                : <Empty icon="upload" title="Drop files here">or use the New button to create a folder, document or spreadsheet</Empty>
        ) : look.layout === 'grid' ? (
          <ul className="file-grid" aria-label="Files">
            {rendered.map((f) => (
              <li key={f.shortcut_id ? `s-${f.shortcut_id}` : f.id} className={`file-tile ${selected === (f.shortcut_id || f.id) || checked.has(f.id) ? 'selected' : ''} ${dropOn === f.id ? 'drop-on' : ''}`}
                draggable={!f.shortcut_id && route.view !== 'trash' && (f.role === 'owner' || f.role === 'editor')}
                onDragStart={(e) => { const ids = checked.has(f.id) ? [...checked] : [f.id]; e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'move'; }}
                {...(!f.shortcut_id && f.kind === 'folder' && route.view !== 'trash' && (f.role === 'editor' || f.role === 'owner') ? dropTarget(f.id) : {})}>
                <button type="button" className="tile-face" aria-label={f.name} title={f.name}
                  onClick={(e) => { if (!f.shortcut_id && (e.shiftKey || e.metaKey || e.ctrlKey)) toggleCheck(f.id); else setSelected(f.shortcut_id || f.id); }}
                  onDoubleClick={() => { if (route.view === 'trash') return; if (f.broken) toast('You can no longer open what this shortcut points to', 'error'); else open(f); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' && route.view !== 'trash') { e.preventDefault(); open(f); } }}>
                  <span className="tile-thumb">{isPicture(f) && !f.broken ? <img src={`/api/files/${f.id}/raw`} alt="" loading="lazy" draggable={false} />
                    : <Icon name={fileIcon(f)} size={48} className={`ft ft-${fileIcon(f)}`} style={f.color ? { color: f.color } : undefined} />}</span>
                  <span className="tile-name"><Icon name={fileIcon(f)} size={16} className={`ft ft-${fileIcon(f)}`} style={f.color ? { color: f.color } : undefined} />{f.shortcut_id && <span aria-label="Shortcut">↪</span>}<span className="ellipsis">{f.name}</span></span>
                  <ApprovalPill f={f} /><SignaturePill f={f} /><NewComments f={f} /><NewHere f={f} /><NewShared f={f} /><AskedToLook f={f} /><ChangedSince f={f} /><ChangedInside f={f} /><NewInside f={f} /><FileTasks f={f} /><span className="tile-meta muted small">{route.view === 'trash' ? goesIn(f.deletes_at) : formatDate(f.updated_at)}{f.kind !== 'folder' && f.size ? ` · ${formatBytes(f.size)}` : ''}{f.kind === 'folder' && f.folder_files !== undefined ? ` · ${f.folder_files ? `${f.folder_files} file${f.folder_files === 1 ? '' : 's'}, ${formatBytes(f.folder_size)}` : 'empty'}` : ''}</span>
                  {route.view === 'sharedbyme' && <SharedByMeNote f={f} />}
                </button>
                {!f.shortcut_id && <input type="checkbox" className="tile-check" aria-label={`Select ${f.name}`} checked={checked.has(f.id)} onChange={() => toggleCheck(f.id)} />}
                <Menu trigger={(p) => <button className="icon-btn tile-menu" aria-label={`Actions for ${f.name}`} {...p}><Icon name="more" /></button>} items={itemMenu(f)} />
              </li>
            ))}
          </ul>
        ) : (
          <table className="files">
            <thead><tr><th className="check-col"><input type="checkbox" aria-label="Select all" checked={files.length > 0 && picked.length === files.length}
              ref={(el) => { if (el) el.indeterminate = picked.length > 0 && picked.length < files.length; }}
              onChange={(e) => setChecked(e.target.checked ? new Set(files.filter((f) => !f.shortcut_id).map((f) => f.id)) : new Set())} /></th>{sortHead('name', 'Name')}<th className="hide-sm">Owner</th>{route.view === 'trash' ? <th className="hide-sm">Deleted for good</th> : sortHead('modified', 'Modified', 'hide-sm')}{sortHead('size', 'Size', 'hide-sm')}<th aria-label="Actions" /></tr></thead>
            <tbody>
              {rendered.map((f) => f.shortcut_id ? <ShortcutRow key={`s-${f.shortcut_id}`} f={f} me={user.id} selected={selected === f.shortcut_id} onSelect={() => setSelected(f.shortcut_id)}
                onOpen={() => (f.broken ? toast('You can no longer open what this shortcut points to', 'error') : open(f))} menu={itemMenu(f)} /> : (
                <tr key={f.id} className={`${selected === f.id || checked.has(f.id) ? 'selected' : ''} ${dropOn === f.id ? 'drop-on' : ''}`} tabIndex={0}
                  draggable={route.view !== 'trash' && (f.role === 'owner' || f.role === 'editor')}
                  onDragStart={(e) => { const ids = checked.has(f.id) ? [...checked] : [f.id]; e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'move'; }}
                  {...(f.kind === 'folder' && route.view !== 'trash' && (f.role === 'editor' || f.role === 'owner') ? dropTarget(f.id) : {})}
                  onClick={(e) => { if (e.shiftKey || e.metaKey || e.ctrlKey) toggleCheck(f.id); else setSelected(f.id); }} onDoubleClick={() => route.view !== 'trash' && open(f)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && route.view !== 'trash') open(f); if (e.key === ' ' && e.target === e.currentTarget) { e.preventDefault(); toggleCheck(f.id); } }}>
                  <td className="check-col" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${f.name}`} checked={checked.has(f.id)} onChange={() => toggleCheck(f.id)} /></td>
                  <td className="name"><Icon name={fileIcon(f)} className={`ft ft-${fileIcon(f)}`} style={f.color ? { color: f.color } : undefined} /><span className="name-text"><span className="name-main">{f.name}</span><ApprovalPill f={f} /><SignaturePill f={f} />{f.match && <MatchText text={f.match} />}{f.place_words && <span className="muted small"> · {f.place_words}</span>}{f.drive_name && <span className="muted small"> · in {f.drive_name}</span>}{['search', 'recent', 'starred'].includes(route.view) && f.parent_name && <span className="muted small"> · <button type="button" className="link-btn small in-folder" title={`Open “${f.parent_name}”`} onClick={(e) => { e.stopPropagation(); navigate(`/drive/folder/${f.parent_id}`); }} onDoubleClick={(e) => e.stopPropagation()}>in {f.parent_name}</button></span>}{route.view === 'shared' && f.shared_at && <span className="muted small shared-by"> · {f.shared_by_name ? `${f.shared_by_name} shared it ` : 'Shared '}{formatDate(f.shared_at)}</span>}{route.view === 'shared' && f.share_ends && <span className="muted small share-ends"> · until {formatDate(f.share_ends)}</span>}{route.view === 'shared' && f.shared_note && <span className="muted small shared-note" title={f.shared_note}> · “{f.shared_note.length > 60 ? `${f.shared_note.slice(0, 60)}…` : f.shared_note}”</span>}{f.shared_with?.length > 0 && <span className="muted small shared-with"> · with {f.shared_with.slice(0, 3).join(', ')}{f.shared_with.length > 3 ? ` and ${f.shared_with.length - 3} more` : ''}</span>}{f.not_opened_by?.length > 0 && <span className="muted small not-opened-by" title={`Not opened yet by ${f.not_opened_by.join(', ')}`}> · {f.not_opened_by.length === 1 ? `${f.not_opened_by[0]} hasn’t opened it yet` : `${f.not_opened_by.length} people haven’t opened it yet`}</span>}{route.view === 'sharedbyme' && f.telling && <span className="muted small telling-note"> · you’ll be told when it’s opened</span>}{route.view === 'sharedbyme' && f.auto_days && <span className="muted small auto-note" title={f.auto_note ? `The reminder says: “${f.auto_note}”` : undefined}> · reminds by itself after {f.auto_days === 1 ? 'a day' : `${f.auto_days} days`}{f.auto_note && `, saying “${f.auto_note.length > 40 ? `${f.auto_note.slice(0, 40)}…` : f.auto_note}”`}</span>}{f.auto_days && f.auto_next && <span className="muted small auto-next" title="When the next automatic reminder goes out"> · next reminder {f.auto_next <= Date.now() ? 'within the hour' : formatDate(f.auto_next)}</span>}{f.labels?.map((l) => <span key={l} className={`file-label ${labelColor(l) ? 'coloured' : ''}`} style={labelColor(l) ? { '--lc': labelColor(l) } : undefined}>{l}</span>)}</span>{f.starred && <Icon name="star" size={14} className="star-mark" title="Starred" />}{pinned.has(f.id) && <span className="offline-mark" title="Available offline" aria-label="Available offline"><Icon name="download" size={14} /></span>}{f.locked_at && <span className="lock-mark" title={`Locked by ${f.locked_by_name}`} aria-label="Locked"><Icon name="lock" size={14} /></span>}<NewComments f={f} /><NewHere f={f} /><NewShared f={f} /><AskedToLook f={f} /><ChangedSince f={f} /><ChangedInside f={f} /><NewInside f={f} /><FileTasks f={f} /></td>
                  <td className="hide-sm muted">{f.owner_id === user.id ? 'me' : f.owner_name}<OwnerOrg f={f} user={user} /></td>
                  <td className="hide-sm muted">{route.view === 'trash' ? (f.kept ? <span title="Your company is keeping it (a legal hold)">Kept</span> : goesIn(f.deletes_at)) : formatDate(f.updated_at)}</td>
                  <td className="hide-sm muted">{f.kind === 'folder' ? (f.folder_size === undefined ? '—' : <span title={`${f.folder_files} file${f.folder_files === 1 ? '' : 's'} inside`}>{f.folder_files ? formatBytes(f.folder_size) : 'Empty'}</span>) : formatBytes(f.size)}</td>
                  <td className="actions">
                    <Menu trigger={(p) => <button className="icon-btn" aria-label={`Actions for ${f.name}`} {...p}><Icon name="more" /></button>} items={itemMenu(f)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {moreRow}
        {dragging && <div className="drop-hint"><Icon name="upload" size={40} />Drop to upload</div>}
      </section>

      {uploads.length > 0 && (
        <div className="upload-panel">
          <div className="upload-head">
            <strong>Uploads ({uploads.filter((u) => u.done).length}/{uploads.length})</strong>
            <button className="icon-btn" aria-label="Close uploads" onClick={() => setUploads((u) => u.filter((x) => !x.done && !x.error))}><Icon name="close" size={18} /></button>
          </div>
          {uploads.map((u) => (
            <div key={u.id} className="upload-row">
              <span className="ellipsis">{u.name}</span>
              {u.error ? <span className="error small">{u.error}</span> : u.done ? <Icon name="check" size={18} className="ok" /> : <span className="small muted">{Math.round(u.progress * 100)}%</span>}
            </div>
          ))}
        </div>
      )}

      {dialog?.type === 'text-file' && (
        <PromptModal title="New text file" label="File name (.txt, .md, .csv, .json, .yaml, .py… or a Dockerfile)" initial="notes.txt" confirm="Create"
          onClose={() => { const f = madeText.current; madeText.current = null; setDialog(f ? { type: 'preview', file: f, edit: true } : null); }}
          onSubmit={async (name) => { madeText.current = await post('/files/new-text', { name, parent_id: parentId }); load(); }} />
      )}
      {dialog?.type === 'folder' && (
        <PromptModal title="New folder" label="Folder name" initial="Untitled folder" confirm="Create" onClose={() => setDialog(null)}
          onSubmit={async (name) => { await post('/files/folder', { name, parent_id: parentId }); load(); }} />
      )}
      {dialog?.type === 'drive' && (
        <PromptModal title="New shared drive" label="Name" initial="" confirm="Create" onClose={() => { setDialog(madeDrive.current ? { type: 'share', file: madeDrive.current } : null); madeDrive.current = null; }}
          onSubmit={async (name) => { const d = await post('/files/drives', { name }); madeDrive.current = d; navigate(`/drive/folder/${d.id}`); }} />
      )}
      {sharedIn && <SharedInDialog shared={sharedIn} onClose={() => setSharedIn(null)} onSaved={(parent) => { setSharedIn(null); if (parent) navigate(`/drive/folder/${parent}`); else load(); }} />}
      {dialog?.type === 'scan' && <ScanDialog onClose={() => setDialog(null)} onDone={(file) => { setDialog(null); startUploads([file]); }} />}
      {dialog?.type === 'storage' && <StorageDialog onClose={() => setDialog(null)} onChanged={load} />}
      {dialog?.type === 'transfer' && <TransferDialog file={dialog.file} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.type === 'rename' && (
        <PromptModal title="Rename" label="New name" initial={dialog.file.name} onClose={() => setDialog(null)}
          onSubmit={async (name) => { await patch(`/files/${dialog.file.id}`, { name }); load(); }} />
      )}
      {dialog?.type === 'remind' && (
        <PromptModal title={`Remind who hasn’t opened “${dialog.file.name}”`} label="Add a note (optional)" initial="" confirm="Remind" optional onClose={() => setDialog(null)}
          message={`${dialog.file.not_opened_by.join(', ')} will get a notification asking them to look at it.`}
          onSubmit={async (note) => {
            const r = await post(`/files/${dialog.file.id}/remind-unopened`, { note });
            toast(r.reminded.length ? `Reminded ${r.reminded.length === 1 ? r.reminded[0] : `${r.reminded.length} people`}` : 'Already reminded today');
          }} />
      )}
      {dialog?.type === 'remind-all' && (
        <PromptModal title={`Remind about ${dialog.files.length} files`} label="Add a note (optional)" initial="" confirm="Remind" optional onClose={() => setDialog(null)}
          message="Everyone who hasn’t opened one of them will get a notification about it (nobody twice in a day for the same file)."
          onSubmit={async (note) => {
            const r = await post('/files/remind-unopened', dialog.files.length > 100 ? { all: true, note } : { ids: dialog.files.map((f) => f.id), note });
            toast(r.people ? `Reminded ${r.people === 1 ? '1 person' : `${r.people} people`} about ${r.files === 1 ? '1 file' : `${r.files} files`}` : 'Already reminded today');
          }} />
      )}
      {dialog?.type === 'delete' && (
        <ConfirmModal title="Delete forever?" message={`“${dialog.file.name}” will be deleted permanently. This cannot be undone.`} confirm="Delete forever"
          onClose={() => setDialog(null)} onConfirm={async () => { await del(`/files/${dialog.file.id}`); load(); }} />
      )}
      {dialog?.type === 'empty-trash' && (
        <ConfirmModal title="Empty trash?" message="All items in the trash will be deleted permanently. This cannot be undone." confirm="Empty trash"
          onClose={() => setDialog(null)} onConfirm={async () => { await post('/files/empty-trash'); load(); }} />
      )}
      {dialog?.type === 'share' && <ShareDialog file={dialog.file} onClose={() => setDialog(null)} />}
      {dialog?.type === 'approval' && <RequestApproval file={dialog.file} files={dialog.files} onClose={() => setDialog(null)} onDone={() => { if (dialog.files) { setChecked(new Set()); load(); } }} />}
      {dialog?.type === 'move' && <MoveDialog files={dialog.files} onClose={() => setDialog(null)} onMoved={(moved) => { setChecked(new Set()); load(); if (moved?.length) toast(moved.length === 1 ? 'Moved' : `Moved ${moved.length} items`, 'info', { action: { label: 'Undo', onClick: undoMove(moved) } }); }} />}
      {dialog?.type === 'pdf-combine' && <PdfCombineDialog files={dialog.files} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setChecked(new Set()); load(); }} />}
      {dialog?.type === 'pdf-sign' && <Suspense fallback={null}><PdfSignDialog file={dialog.files[0]} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} /></Suspense>}
      {dialog?.type === 'pdf-organize' && <Suspense fallback={null}><PdfOrganizeDialog file={dialog.files[0]} canEdit={['owner', 'editor'].includes(dialog.files[0].role) && !dialog.files[0].locked_at} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} /></Suspense>}
      {dialog?.type === 'pdf-send-sign' && <SendForSignature file={dialog.files[0]} onClose={(sent) => { setDialog(null); if (sent) load(); }} />}
      {dialog?.type === 'pdf-extract' && <PdfExtractDialog file={dialog.files[0]} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />}
      {dialog?.type === 'chat' && <SendInChat items={dialog.files.map((f) => ({ name: f.name, url: linkTo(f) }))} what={dialog.files.length === 1 ? `“${dialog.files[0].name}”` : `${dialog.files.length} files`} onClose={() => setDialog(null)} />}
      {dialog?.type === 'copyto' && <MoveDialog copy files={dialog.files} onClose={() => setDialog(null)} onCopy={(to) => copyMany(dialog.files, to)} />}
      {dialog?.type === 'shortcut' && <MoveDialog shortcut files={dialog.files} onClose={() => setDialog(null)} onMoved={() => load()} />}
      {dialog?.type === 'preview' && <Preview file={dialog.file} comment={dialog.comment} line={dialog.line} edit={!!dialog.edit} onClose={() => setDialog(null)} onOpenAs={() => { setDialog(null); openAs(dialog.file); }} />}
      {requestsOpen && <AccessRequests list={requests} onClose={() => setRequestsOpen(false)} onChanged={() => { loadRequests(); load(); }} />}
      {dialog?.type === 'templates' && <TemplatesDialog onClose={() => setDialog(null)} onPick={async (t) => {
        try {
          const f = t.builtIn ? await post('/files/new', { kind: t.kind, name: t.name, parent_id: parentId, content: t.content() }) : await post(`/files/templates/${t.id}/use`, { parent_id: parentId });
          if (t.builtIn) post(`/files/templates/builtin/${t.key}/used`, {}).catch(() => {}); // first under Used lately next time
          navigate(openPath(f));
        } catch (e) { toast(e.message, 'error'); }
      }} />}
      {dialog?.type === 'unshare' && (
        <ConfirmModal title={`Stop sharing ${dialog.files.length === 1 ? `“${dialog.files[0].name}”` : `${dialog.files.length} items`}?`} confirm="Stop sharing" danger
          message={dialog.files.some((f) => f.links > 0)
            ? 'Everyone you shared it with (people, groups and your whole company) loses access now. Links for people without an account stay, unless you tick the box.'
            : 'Everyone you shared it with (people, groups and your whole company) loses access now. Links for people without an account stay: stop those under Shared by link.'}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            try {
              const r = await post('/files/unshare', { ids: dialog.files.map((f) => f.id), ...(dialog.links && { links: true }) });
              toast(r.files ? `Stopped sharing ${r.files === 1 ? '1 item' : `${r.files} items`}${r.people ? ` with ${r.people} ${r.people === 1 ? 'person' : 'people'}` : ''}${r.links ? ` · ${r.links === 1 ? '1 link' : `${r.links} links`} stopped too` : ''}` : 'None of them was shared', 'info',
                r.undo ? { action: { label: 'Undo', onClick: async () => { try { const u = await post('/files/unshare/undo', { undo: r.undo }); toast(`Sharing back as it was on ${u.files === 1 ? '1 item' : `${u.files} items`}`); load(); } catch (e) { toast(e.message, 'error'); } } } } : undefined);
              setChecked(new Set()); load();
            } catch (e) { toast(e.message, 'error'); }
          }}>
          {dialog.files.some((f) => f.links > 0) && (
            <label className="check" style={{ marginBottom: 16 }}><input type="checkbox" checked={!!dialog.links} onChange={(e) => setDialog({ ...dialog, links: e.target.checked })} /> Stop {dialog.files.length === 1 ? 'its' : 'their'} links for people without an account too</label>
          )}
        </ConfirmModal>
      )}
      {dialog?.type === 'rename-many' && <RenameMany files={dialog.files} onClose={() => setDialog(null)} onDone={(changed) => {
        setDialog(null); setChecked(new Set()); load();
        // Undo puts each name back as it was.
        const back = Object.fromEntries(changed.map((x) => [x.id, x.from]));
        toast(`Renamed ${changed.length}`, 'info', { action: { label: 'Undo', onClick: () => post('/files/rename-many', { names: back }).then(() => { toast('Names put back'); load(); }).catch((e) => toast(e.message, 'error')) } });
      }} />}
      {dialog?.type === 'bulk-label' && <PromptModal title={`Label ${dialog.files.length} item${dialog.files.length === 1 ? '' : 's'}`} label="Label" confirm="Add label"
        message={myLabels.length ? `Yours so far: ${myLabels.map((l) => l.name).join(', ')}. Their other labels stay.` : 'A label of your own, to find them again from the left.'}
        onClose={() => setDialog(null)} onSubmit={async (label) => {
          const r = await post('/files/labels/add', { ids: dialog.files.map((f) => f.id), label });
          toast(`Labelled ${dialog.files.length} “${r.label}”`);
          setChecked(new Set()); await loadLabels(); load();
        }} />}
      {dialog?.type === 'label-rename' && <PromptModal title="Rename label" label="Label name" initial={dialog.label} confirm="Rename" message="On all your files with it. A name you already use joins the two."
        onClose={() => setDialog(null)} onSubmit={async (to) => {
          const r = await post('/files/labels/rename', { from: dialog.label, to });
          await loadLabels();
          if (route.view === 'label' && route.label === dialog.label) navigate(`/drive/label/${encodeURIComponent(r.label)}`, { replace: true }); else load();
        }} />}
      {dialog?.type === 'label-delete' && <ConfirmModal title={`Delete the label “${dialog.label}”?`} confirm="Delete label" message="It comes off all your files. The files stay where they are."
        onClose={() => setDialog(null)} onConfirm={async () => {
          await post('/files/labels/delete', { label: dialog.label });
          await loadLabels();
          if (route.view === 'label' && route.label === dialog.label) navigate('/drive', { replace: true }); else load();
        }} />}
      {dialog?.type === 'labels' && <LabelsDialog file={dialog.file} all={myLabels.map((l) => l.name)} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load(); loadLabels(); }} />}
      {folderClash && (() => {
        const names = [...folderClash.folders.keys()];
        return (
          <Modal title={names.length === 1 ? `A folder named “${names[0]}” is already here` : `${names.length} folders with these names are already here`} onClose={() => setFolderClash(null)}
            footer={<><button type="button" className="btn" onClick={() => answerFolders(folderClash, 'skip')}>Cancel</button>
              <button type="button" className="btn" onClick={() => answerFolders(folderClash, 'both')}>Keep both</button>
              <button type="button" className="btn primary" autoFocus onClick={() => answerFolders(folderClash, 'merge')}>Merge</button></>}>
            <p style={{ margin: 0 }}><strong>Merge</strong> puts what you're uploading into the folder that's there (a file with a name already in it is added with a number after it). <strong>Keep both</strong> uploads it as a new folder with a number after the name.</p>
          </Modal>
        );
      })()}
      {clash && (() => {
        const list = [...clash.clashes.values()];
        const some = list.some((f) => f.canReplace), all = list.every((f) => f.canReplace);
        const go = (choice) => { const c = clash; setClash(null); runUploads(c.items, { clashes: c.clashes, choice }); };
        return (
          <Modal title={clashQuestion(clash.clashes)} onClose={() => setClash(null)}
            footer={<><button type="button" className="btn" onClick={() => go('skip')}>{clash.items.length > list.length ? 'Skip these' : 'Cancel'}</button>
              <button type="button" className="btn" onClick={() => go('both')}>Keep both</button>
              {some && <button type="button" className="btn primary" autoFocus onClick={() => go('replace')}>Replace</button>}</>}>
            <div className="stack">
              <p style={{ margin: 0 }}>{some ? <><strong>Replace</strong> uploads {list.length === 1 ? 'it' : 'them'} as a new version: links, sharing and comments stay, and the old one is kept in version history. </> : null}<strong>Keep both</strong> adds {list.length === 1 ? 'it' : 'them'} with a number after the name.</p>
              {list.length > 1 && <ul className="plain-list small">{list.map((f) => <li key={f.id}>{f.name}{!f.canReplace && <span className="muted"> · can’t be replaced (kept as a copy)</span>}</li>)}</ul>}
              {list.length === 1 && !all && <p className="muted small" style={{ margin: 0 }}>You can’t change {list[0].locked_at ? 'it (it’s locked)' : 'that file'}, so it can only be kept as a copy.</p>}
            </div>
          </Modal>
        );
      })()}
      {dialog?.type === 'details' && <DetailsDialog file={dialog.file} onClose={() => setDialog(null)} onChanged={load} />}
      {dialog?.type === 'versions' && <VersionsDialog file={dialog.file} onClose={() => setDialog(null)} onChanged={load} />}
      {dialog?.type === 'compare' && <FileCompare files={dialog.files} onClose={() => setDialog(null)} />}
      <input ref={versionInput} type="file" hidden aria-hidden="true" tabIndex={-1} onChange={(e) => { uploadNewVersion(e.target.files[0]); e.target.value = ''; }} />
    </div>
  );
}

const dayInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const endOfDay = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 23, 59, 59, 999).getTime(); };

/** The owner's switch: may people who can only view or comment download, print and copy it? */
function NoDownload({ file }) {
  const toast = useToast();
  const [off, setOff] = useState(!!file.no_download);
  const flip = async (allow) => {
    setOff(!allow);
    try { await patch(`/files/${file.id}`, { no_download: !allow }); toast(allow ? 'Viewers and commenters can download, print and copy it' : 'Viewers and commenters can only look at it now'); }
    catch (e) { setOff(allow); toast(e.message, 'error'); }
  };
  return (
    <label className="check small" style={{ marginTop: 8 }}>
      <input type="checkbox" checked={!off} onChange={(e) => flip(e.target.checked)} /> Viewers and commenters can download, print and copy
    </label>
  );
}

/** For the PDF tools: 'pdf', 'png' or 'jpg' for files they take (and may be copied), else null. */
function pdfPart(f) {
  if (f.kind !== 'file' || viewOnly(f)) return null;
  const n = String(f.name || '').toLowerCase(), m = String(f.mime || '').toLowerCase();
  return m === 'application/pdf' || n.endsWith('.pdf') ? 'pdf' : m === 'image/png' || n.endsWith('.png') ? 'png' : m === 'image/jpeg' || /\.jpe?g$/.test(n) ? 'jpg' : null;
}

/** Combine PDFs and pictures into one new PDF, in the order chosen here. */
function PdfCombineDialog({ files, onClose, onDone }) {
  const toast = useToast();
  const [order, setOrder] = useState(files);
  const [name, setName] = useState(`${files[0].name.replace(/\.[a-z0-9]+$/i, '')} (combined)`);
  const [busy, setBusy] = useState(false);
  const move = (i, d) => { const next = [...order]; [next[i], next[i + d]] = [next[i + d], next[i]]; setOrder(next); };
  const go = async () => {
    setBusy(true);
    try { const r = await post('/files/pdf/combine', { ids: order.map((f) => f.id), name }); toast(`Made “${r.name}”`); onDone(r); }
    catch (e) { toast(e.message, 'error'); setBusy(false); }
  };
  return (
    <Modal title="Combine into one PDF" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={busy || !name.trim()} onClick={go}>{busy ? 'Combining…' : 'Combine'}</button></>}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>PDFs keep their pages; each picture gets a page of its own. The new PDF goes next to the first file; these stay as they are.</p>
        <ol className="pdf-order" aria-label="Order">
          {order.map((f, i) => (
            <li key={f.id} className="row">
              <span className="grow ellipsis">{f.name}</span>
              <button type="button" className="icon-btn" aria-label={`Move ${f.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button type="button" className="icon-btn" aria-label={`Move ${f.name} down`} disabled={i === order.length - 1} onClick={() => move(i, 1)}>↓</button>
            </li>
          ))}
        </ol>
        <label className="field"><span>Name of the new PDF</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} /></label>
      </div>
    </Modal>
  );
}

/** Take some pages of a PDF out into a new one (turned, if you like). */
function PdfExtractDialog({ file, onClose, onDone }) {
  const toast = useToast();
  const [count, setCount] = useState(null);
  const [pages, setPages] = useState('');
  const [rotate, setRotate] = useState('0');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { get(`/files/${file.id}/pdf/pages`).then((r) => { setCount(r.pages); setPages(r.pages > 1 ? `1-${r.pages}` : '1'); }).catch((e) => { toast(e.message, 'error'); onClose(); }); }, [file.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => {
    setBusy(true);
    try { const r = await post(`/files/${file.id}/pdf/extract`, { pages, rotate: Number(rotate), ...(name.trim() && { name: name.trim() }) }); toast(`Made “${r.name}”`); onDone(r); }
    catch (e) { toast(e.message, 'error'); setBusy(false); }
  };
  return (
    <Modal title={`Extract pages from “${file.name}”`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={busy || count === null} onClick={go}>{busy ? 'Making…' : 'Make new PDF'}</button></>}>
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>{count === null ? 'Counting pages…' : `It has ${count} page${count === 1 ? '' : 's'}.`} The pages you list go into a new PDF in that order, next to this one, which stays as it is.</p>
        <label className="field"><span>Pages (like 1-3, 5, 8-)</span><input value={pages} onChange={(e) => setPages(e.target.value)} /></label>
        <label className="field"><span>Turn them</span><select value={rotate} onChange={(e) => setRotate(e.target.value)}><option value="0">No</option><option value="90">A quarter turn clockwise</option><option value="180">Upside down</option><option value="270">A quarter turn anticlockwise</option></select></label>
        <label className="field"><span>Name of the new PDF (optional)</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder={`${file.name.replace(/\.pdf$/i, '')} (pages …)`} /></label>
      </div>
    </Modal>
  );
}

export function ShareDialog({ file, onClose }) {
  const toast = useToast();
  const [dataCheck, checkData] = useDataCheck();
  const { user } = useAuth();
  const [people, setPeople] = useState([]);
  const [shares, setShares] = useState(null);
  const [address, setAddress] = useState('');
  const [message, setMessage] = useState(''); // sent to the people added now, with the notification
  const [role, setRole] = useState('viewer');
  const [error, setError] = useState('');
  const [company, setCompany] = useState(file.org_role || '');
  const [everyone, setEveryone] = useState(null); // shared with the whole company: { opened, counted } (owner and editors)
  useEffect(() => { if (company && file.kind !== 'folder') get(`/files/${file.id}/viewers`).then((r) => setEveryone(r.off ? null : r.everyone || null)).catch(() => {}); else setEveryone(null); }, [file.id, file.kind, company]);
  const setCompanyRole = async (next) => {
    const was = company;
    setCompany(next);
    try { await put(`/files/${file.id}/company`, { role: next || null }); toast(next ? `Everyone at ${user.org_name} can ${next === 'editor' ? 'edit' : next === 'commenter' ? 'comment on' : 'view'} it` : `No longer shared with everyone at ${user.org_name}`); }
    catch (e) { setCompany(was); toast(e.message, 'error'); }
  };

  const [groups, setGroups] = useState([]); // the company's groups
  const [fileGroups, setFileGroups] = useState(null); // the ones this is shared with
  const mine = file.owner_id === user.id;
  // A shared drive: those who can edit it manage its members too.
  const manages = mine || (!!file.is_drive && !file.parent_id && file.role === 'editor');
  useEffect(() => {
    get('/users/directory').then(setPeople);
    get(`/files/${file.id}/shares`).then(setShares);
    get(`/files/${file.id}/groups`).then(setFileGroups).catch(() => setFileGroups([]));
    get('/groups').then(setGroups).catch(() => {});
  }, [file.id]);

  const taken = (id) => id === user.id || id === file.owner_id || shares?.some((s) => s.user_id === id);
  const suggestions = people.filter((p) => !taken(p.id));

  // Colleagues are found as their name or address is typed (words in any order, accents aside), and added with a click or Enter.
  const [pickAt, setPickAt] = useState(0);
  const [pickShut, setPickShut] = useState(false); // Escape closed the list for what's typed
  const typed = address.trim();
  const found = typed && !suggestions.some((p) => p.username === typed.toLowerCase()) ? suggestions.filter((p) => matchesFilter({ name: p.name, username: p.username }, typed)).slice(0, 6) : [];
  const listed = pickShut ? [] : found;
  const addPerson = (p) => {
    setShares([...shares, { user_id: p.id, name: p.name, username: p.username, org_name: user.org_name, external: false, role, added: true }]);
    setAddress(''); setError(''); setPickAt(0);
  };

  // Colleagues come from the directory; anyone else is looked up by exact address.
  async function add(e) {
    e.preventDefault();
    setError('');
    const a = address.trim().toLowerCase();
    if (!a) return;
    try {
      // A name typed instead of an address: the one colleague it fits (several: pick from the list).
      if (!a.includes('@')) {
        if (!found.length) return setError('No colleague by that name. Type their full email address.');
        if (found.length > 1) return setError('Several people fit that. Pick one from the list.');
        return addPerson(found[0]);
      }
      // One address, or several at once (typed with commas, or a To line pasted from an email): each is added
      // with the access chosen; the ones that can't be stay in the box, with why.
      const emails = guestsFromText(address).map((g) => g.email);
      if (!emails.length) return setError('That isn’t an email address');
      let next = shares;
      const left = [], why = [];
      for (const email of emails) {
        try {
          const colleague = people.find((p) => p.username === email);
          const person = colleague ? { ...colleague, org_name: user.org_name, external: false }
            : { ...(await get(`/users/lookup?email=${encodeURIComponent(email)}`)), external: true };
          if (person.id === user.id || person.id === file.owner_id || next.some((x) => x.user_id === person.id)) {
            if (emails.length === 1) return setError('That person already has access');
            continue; // among several: simply not added twice
          }
          next = [...next, { user_id: person.id, name: person.name, username: person.username, org_name: person.org_name, external: person.external, role, added: true }];
        } catch (err) { left.push(email); why.push(emails.length > 1 ? `${email}: ${err.message}` : err.message); }
      }
      setShares(next);
      setAddress(left.join(', '));
      if (why.length) setError(why.join(' · '));
    } catch (err) { setError(err.message); }
  }

  async function save() {
    try {
      const done = await checkData((more) => put(`/files/${file.id}/shares`, { shares: shares.map(({ user_id, role, expires_at }) => ({ user_id, role, expires_at: expires_at || null })), ...(message.trim() && { message: message.trim() }), ...more }));
      if (!done) return;
      if (manages && fileGroups) await put(`/files/${file.id}/groups`, { groups: fileGroups.map(({ group_id, role }) => ({ group_id, role })), ...(message.trim() && { message: message.trim() }) });
      toast('Sharing updated');
      onClose();
    } catch (e) { toast(e.message, 'error'); }
  }

  const external = shares?.filter((s) => s.external).length || 0;

  return (
    <Modal title={file.is_drive && !file.parent_id ? `Members of “${file.name}”` : `Share “${file.name}”`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={!shares}>Save</button></>}>
      {dataCheck}
      {!!file.is_drive && !file.parent_id && <p className="muted small" style={{ marginTop: 0 }}>Everyone added sees everything in this shared drive. Editors can also add files, rename the drive and manage its members; what people add stays here when they leave the company.</p>}
      <form className="row share-add" onSubmit={add}>
        <span className="grow share-pick">
          <input type="text" inputMode="email" autoComplete="off" value={address} placeholder="Add people by name or email address"
            role="combobox" aria-expanded={listed.length > 0} aria-controls="share-people" aria-autocomplete="list"
            aria-label="Email address" autoFocus onChange={(e) => { setAddress(e.target.value); setError(''); setPickAt(0); setPickShut(false); }}
            onKeyDown={(e) => {
              if (!listed.length) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); setPickAt((i) => (i + 1) % listed.length); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setPickAt((i) => (i - 1 + listed.length) % listed.length); }
              else if (e.key === 'Enter') { e.preventDefault(); addPerson(listed[Math.min(pickAt, listed.length - 1)]); }
              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPickShut(true); }
            }} />
        </span>
        <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Access">
          <option value="viewer">Viewer</option><option value="commenter">Commenter</option><option value="editor">Editor</option>
        </select>
        <button className="btn" disabled={!address.trim()}>Add</button>
      </form>
      {listed.length > 0 && (
        <ul id="share-people" className="address-list" role="listbox" aria-label="People to share with">
          {listed.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === pickAt} className={i === pickAt ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); addPerson(p); }}>
              <Avatar name={p.name} size={24} userId={p.id} />
              <span className="grow"><span>{p.name}</span> <span className="muted small">{p.username}</span></span>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
      {!user.allow_external && <p className="muted small">Your company only allows sharing with colleagues.</p>}
      {user.allow_external && user.external_share_days && external > 0 && <p className="muted small">Your company ends shares with people at other companies after at most {user.external_share_days} days: an end date is set for them when you save.</p>}
      <ul className="share-list">
        <li><Avatar name={file.owner_name} size={28} userId={file.owner_id} /><span className="grow">{file.owner_name}</span><span className="muted">Owner</span></li>
        {manages && (
          <li className="share-company">
            <span className="avatar company-avatar" aria-hidden="true"><Icon name="people" size={16} /></span>
            <span className="grow">Everyone at {user.org_name} <span className="muted small">(also people who join later)</span>{everyone?.counted > 0 && <span className="muted small share-opened"> · {everyone.opened === everyone.counted ? 'all opened' : everyone.opened ? `${everyone.opened} of ${everyone.counted} opened` : 'not opened yet'}</span>}</span>
            <select value={company} aria-label={`Access for everyone at ${user.org_name}`} onChange={(e) => setCompanyRole(e.target.value)}>
              <option value="">No access</option><option value="viewer">Viewer</option><option value="commenter">Commenter</option><option value="editor">Editor</option>
            </select>
            <span style={{ width: 32 }} />
          </li>
        )}
        {fileGroups?.map((g) => (
          <li key={g.group_id} className="share-group">
            <span className="avatar company-avatar" aria-hidden="true"><Icon name="people" size={16} /></span>
            <span className="grow ellipsis">{g.name} <span className="muted small">group · {g.members === 1 ? '1 person' : `${g.members} people`}</span>{g.counted > 0 && !g.added && <span className="muted small share-opened"><span className="share-sep"> · </span>{g.opened === g.counted ? (g.counted === 1 ? 'opened' : 'all opened') : g.opened ? `${g.opened} of ${g.counted} opened` : 'not opened yet'}</span>}</span>
            <select value={g.role} disabled={!manages} aria-label={`Access for the group ${g.name}`} onChange={(e) => setFileGroups(fileGroups.map((x) => (x.group_id === g.group_id ? { ...x, role: e.target.value } : x)))}>
              <option value="viewer">Viewer</option><option value="commenter">Commenter</option><option value="editor">Editor</option>
            </select>
            {manages ? <button className="icon-btn" aria-label={`Remove the group ${g.name}`} onClick={() => setFileGroups(fileGroups.filter((x) => x.group_id !== g.group_id))}><Icon name="close" size={18} /></button> : <span style={{ width: 32 }} />}
          </li>
        ))}
        {manages && fileGroups && groups.some((g) => !fileGroups.some((x) => x.group_id === g.id)) && (
          <li className="share-group-add">
            <span className="avatar company-avatar" aria-hidden="true"><Icon name="people" size={16} /></span>
            <select className="grow" value="" aria-label="Share with a group" onChange={(e) => {
              const g = groups.find((x) => x.id === e.target.value);
              if (g) setFileGroups([...fileGroups, { group_id: g.id, name: g.name, members: g.members.length, role, added: true }]);
            }}>
              <option value="">Share with a group…</option>
              {groups.filter((g) => !fileGroups.some((x) => x.group_id === g.id)).map((g) => <option key={g.id} value={g.id}>{g.name} ({g.members.length})</option>)}
            </select>
          </li>
        )}
        {shares?.map((s) => (
          <li key={s.user_id}>
            <Avatar name={s.name} size={28} userId={s.user_id} />
            <span className="grow ellipsis">{s.name} <span className="muted small">{s.username}</span>
              {s.external && <span className="pill ext">External · {s.org_name}</span>}
              {s.opened_at !== undefined && !s.added && <span className="muted small share-opened" title={/* in full, for when the row is too narrow to show it all */ [s.opened_at ? `Opened ${formatDate(s.opened_at)}` : 'Not opened yet', s.reminded_at && `reminded ${s.reminded_at > Date.now() - 864e5 ? 'today' : formatDate(s.reminded_at)}${s.reminded_auto ? ', by itself' : ''}`, s.remind_at && (s.remind_at <= Date.now() ? 'reminder within the hour' : `reminder ${formatDate(s.remind_at)}`)].filter(Boolean).join(' · ')} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>{/* on its own line under the name, so there is room for it */}{s.opened_at ? `opened ${formatDate(s.opened_at)}` : 'not opened yet'}{s.reminded_at && <span className="share-reminded"> · reminded {s.reminded_at > Date.now() - 864e5 ? 'today' : formatDate(s.reminded_at)}{s.reminded_auto ? ', by itself' : ''}</span>}{s.remind_at && <span className="share-remind-at"> · {s.remind_at <= Date.now() ? 'reminder within the hour' : `reminder ${formatDate(s.remind_at)}`}</span>}</span>}</span>
            <select value={s.role} aria-label={`Access for ${s.name}`} onChange={(e) => setShares(shares.map((x) => (x.user_id === s.user_id ? { ...x, role: e.target.value } : x)))}>
              <option value="viewer">Viewer</option><option value="commenter">Commenter</option><option value="editor">Editor</option>
            </select>
            {/* Until a day (optional): access ends at the end of it. */}
            <input type="date" className="share-until" aria-label={`Access for ${s.name} ends`} title="Access ends after this day (empty: no end)"
              min={dayInput(Date.now())} max={dayInput(Date.now() + 365 * 864e5)} value={s.expires_at ? dayInput(s.expires_at) : ''}
              onChange={(e) => setShares(shares.map((x) => (x.user_id === s.user_id ? { ...x, expires_at: e.target.value ? endOfDay(e.target.value) : null } : x)))} />
            <button className="icon-btn" aria-label={`Remove ${s.name}`} onClick={() => setShares(shares.filter((x) => x.user_id !== s.user_id))}><Icon name="close" size={18} /></button>
          </li>
        ))}
      </ul>
      {(shares?.some((x) => x.added) || fileGroups?.some((x) => x.added)) && (() => {
        const names = [...(shares || []).filter((x) => x.added).map((x) => x.name), ...(fileGroups || []).filter((x) => x.added).map((x) => `the group ${x.name}`)];
        return (
        <label className="field"><span>Message to {names.length === 1 ? names[0] : 'the people and groups you added'} (optional)</span>
          <textarea rows={2} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Why you’re sharing it, what to look at…" /></label>
        );
      })()}
      {mine && file.kind !== 'folder' && <NoDownload file={file} />}
      {mine && file.kind !== 'folder' && <TellOpened fileId={file.id} />}
      {shares?.length > 0 && <p className="muted small">A date beside someone ends their access after that day; leave it empty for no end.</p>}
      {external > 0 && <p className="muted small">{external === 1 ? '1 person' : `${external} people`} outside {user.org_name} can open this.</p>}
      {file.kind === 'folder' && <p className="muted small">People get the same access to everything inside this folder.</p>}
      {['file', 'folder', 'doc', 'sheet', 'slides'].includes(file.kind) && <LinkSharing file={file} />}
    </Modal>
  );
}

const EXPIRY = [['', 'Never expires'], ['1', 'Expires in 1 day'], ['7', 'Expires in 7 days'], ['30', 'Expires in 30 days']];
export const linkUrl = (token) => `${window.location.origin}/s/${token}`;

/** Links for people without an account: create (expiry, password), copy, remove. Changes apply at once. */
function LinkSharing({ file }) {
  const toast = useToast();
  const mail = useMailStatus();
  const navigate = useNavigate();
  // ✉: a new email with the link and what it's for (Compose takes it from this browser's storage).
  const emailLink = (l) => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(linkEmail(file, l, linkUrl(l.token)))); } catch { toast('Your browser’s storage is off', 'error'); return; }
    navigate('/mail?compose_doc=1');
  };
  const [dataCheck, checkData] = useDataCheck();
  const { user } = useAuth();
  const [links, setLinks] = useState(null);
  // The company's rules: links must expire within maxDays (and so no "Never"), and/or need a password.
  const maxDays = user.link_max_days || null, needPassword = !!user.link_password;
  const expiryChoices = EXPIRY.filter(([v]) => !maxDays || (v && Number(v) <= maxDays));
  const [days, setDays] = useState(() => (!maxDays || maxDays >= 7 ? '7' : expiryChoices[0]?.[0] || '1'));
  const [password, setPassword] = useState('');
  const [usePassword, setUsePassword] = useState(needPassword);
  const [uploadOnly, setUploadOnly] = useState(false); // a file request: people send files in, and see nothing
  const [ask, setAsk] = useState(NO_LIMITS); // a new file request's limits: kinds of file, MB per file, a note
  const [askFor, setAskFor] = useState(null); // the file request whose limits are being changed
  const [notifyOpen, setNotifyOpen] = useState(false); // tell me when it's opened
  const [pwFor, setPwFor] = useState(null); // the link whose password is being set
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (user.allow_links) get(`/links?file=${file.id}`).then(setLinks).catch(() => setLinks([])); }, [file.id, user.allow_links]);

  if (!user.allow_links) return <section className="link-share"><h3>Link sharing</h3><p className="muted small">Your company has turned off links for people without an account.</p></section>;

  async function create() {
    setBusy(true);
    try {
      const l = await checkData((more) => post('/links', { file_id: file.id, expires_at: days ? Date.now() + Number(days) * 864e5 : null, ...(usePassword && { password }), ...(uploadOnly && { mode: 'upload', accept: ask.accept, max_mb: ask.max_mb || null, note: ask.note }), ...(notifyOpen && !uploadOnly && { notify_open: true }), ...more }));
      if (!l) { setBusy(false); return; }
      setLinks([...links, l]);
      setPassword(''); setUsePassword(false); setUploadOnly(false); setAsk(NO_LIMITS);
      await copy(l, l.mode === 'upload' ? 'File request created and copied' : 'Link created and copied');
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  }
  async function copy(l, message = 'Link copied') {
    try { await navigator.clipboard.writeText(linkUrl(l.token)); toast(message); }
    catch { toast('Select the link and copy it', 'error'); }
  }
  async function setPassword_(l, pw) {
    try {
      const n = await patch(`/links/${l.id}`, { password: pw });
      setLinks((list) => list.map((x) => (x.id === l.id ? n : x)));
      toast(pw ? 'Password set: send it separately from the link' : 'Password removed: anyone with the link can open it');
    } catch (e) { toast(e.message, 'error'); throw e; }
  }
  async function changeExpiry(l, v) {
    const expires_at = v === 'never' ? null : Date.now() + Number(v) * 864e5;
    try {
      const n = await patch(`/links/${l.id}`, { expires_at });
      setLinks(links.map((x) => (x.id === l.id ? n : x)));
      toast(expires_at ? `The link now works until ${formatDate(expires_at)}` : 'The link now works until you remove it');
    } catch (e) { toast(e.message, 'error'); }
  }
  async function remove(l) {
    try { await del(`/links/${l.id}`); setLinks(links.filter((x) => x.id !== l.id)); toast('Link removed: it no longer works'); }
    catch (e) { toast(e.message, 'error'); }
  }

  const what = file.kind === 'folder' ? 'this folder and everything in it' : { doc: 'this document (as Word)', sheet: 'this spreadsheet (as Excel)', slides: 'this presentation (as PowerPoint)' }[file.kind] || 'this file';
  return (
    <section className="link-share" aria-label="Link sharing">
      {dataCheck}
      <h3>Link sharing</h3>
      <p className="muted small">Anyone with a link can view and download {what}, without an account.{file.kind === 'folder' && ' A file request link instead lets people send files into it, without seeing what’s there.'}</p>
      <ul className="share-list">
        {links?.map((l) => (
          <li key={l.id} className={l.expired ? 'expired' : ''}>
            <Icon name={l.mode === 'upload' ? 'upload' : 'link'} size={20} />
            <div className="grow" style={{ minWidth: 0 }}>
              <input className="link-url" readOnly value={linkUrl(l.token)} aria-label="Share link" onFocus={(e) => e.target.select()} />
              <span className="muted small">
                {[l.mode === 'upload' && 'File request (upload only)', l.mode === 'upload' && requestSummary(l), l.mode === 'upload' && l.note && 'With a note', l.expired ? 'Expired' : l.expires_at ? `Until ${formatDate(l.expires_at)}` : 'No expiry',
                  l.has_password && 'Password', l.opens ? `Opened ${l.opens === 1 ? 'once' : `${l.opens} times`}` : 'Not opened yet'].filter(Boolean).join(' · ')}
              </span>
            </div>
            {!l.expired && <button type="button" className="icon-btn" aria-label="Copy link" title="Copy link" onClick={() => copy(l)}><Icon name="copy" size={18} /></button>}
            {!l.expired && mail?.enabled && <button type="button" className="icon-btn" aria-label="Email link" title={l.mode === 'upload' ? 'Email the file request to someone' : 'Email the link to someone'} onClick={() => emailLink(l)}><Icon name="mail" size={18} /></button>}
            {l.mode !== 'upload' && !l.expired && <button type="button" className="icon-btn" aria-pressed={l.notify_open} aria-label="Tell me when it’s opened"
              title={l.notify_open ? 'You’re told when it’s opened (at most once an hour). Click to stop.' : 'Tell me when it’s opened'}
              onClick={async () => { try { const n = await patch(`/links/${l.id}`, { notify_open: !l.notify_open }); setLinks((list) => list.map((x) => (x.id === l.id ? n : x))); toast(n.notify_open ? 'You’ll be told when it’s opened' : 'No more notices about it being opened'); } catch (e) { toast(e.message, 'error'); } }}>{l.notify_open ? '🔔' : '🔕'}</button>}
            {l.mode === 'upload' && <button type="button" className="icon-btn" aria-label="What it takes" title="Kinds of file, size per file and a note for the people sending (the same link)" onClick={() => setAskFor(l)}>⚙</button>}
            <button type="button" className="icon-btn" aria-label={l.has_password ? 'Change password' : 'Add a password'} title={l.has_password ? 'Change the password (whoever used the old one needs the new one)' : 'Add a password to this link'} onClick={() => setPwFor(l)}>🔑</button>
            {l.has_password && !needPassword && <button type="button" className="icon-btn" aria-label="Remove password" title="Remove the password: anyone with the link can open it" onClick={() => setPassword_(l, '')}>🔓</button>}
            <select className="small" value="" aria-label="Change expiry" title="Change how long it works (the same link)" onChange={(e) => e.target.value && changeExpiry(l, e.target.value)}>
              <option value="">{l.expired ? 'Renew…' : 'Change expiry…'}</option>
              {expiryChoices.map(([v, label]) => <option key={v || 'never'} value={v || 'never'}>{v ? label.replace('Expires in', 'For') : 'Never expires'}</option>)}
            </select>
            <button type="button" className="icon-btn" aria-label="Remove link" title="Remove link" onClick={() => remove(l)}><Icon name="close" size={18} /></button>
          </li>
        ))}
      </ul>
      <div className="row wrap">
        <select value={days} onChange={(e) => setDays(e.target.value)} aria-label="Link expiry">
          {expiryChoices.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={usePassword} disabled={needPassword} onChange={(e) => setUsePassword(e.target.checked)} /> Password</label>
        {file.kind === 'folder' && <label className="check"><input type="checkbox" checked={uploadOnly} onChange={(e) => setUploadOnly(e.target.checked)} /> File request (upload only)</label>}
        {!uploadOnly && <label className="check" title="A notification the first time someone opens it, then at most once an hour"><input type="checkbox" checked={notifyOpen} onChange={(e) => setNotifyOpen(e.target.checked)} /> Tell me when it’s opened</label>}
        {usePassword && <input type="text" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 6 characters" aria-label="Link password" autoComplete="off" />}
        <button type="button" className="btn" onClick={create} disabled={!links || busy || (usePassword && password.length < 6)}><Icon name={uploadOnly ? 'upload' : 'link'} size={18} /> {uploadOnly ? 'Create file request' : 'Create link'}</button>
      </div>
      {uploadOnly && <RequestLimits value={ask} onChange={setAsk} />}
      {(maxDays || needPassword) && <p className="muted small">Your company asks for {[maxDays && `links that expire within ${maxDays} day${maxDays === 1 ? '' : 's'}`, needPassword && 'a password on every link'].filter(Boolean).join(' and ')}.</p>}
      {usePassword && <p className="muted small">Send the password separately from the link, for example by phone.</p>}
      {askFor && <RequestLimitsModal link={askFor} onClose={() => setAskFor(null)} onSaved={(n) => { setLinks((list) => list.map((x) => (x.id === n.id ? n : x))); setAskFor(null); toast('File request changed: same link'); }} />}
      {pwFor && <PromptModal title={pwFor.has_password ? 'Change the link’s password' : 'Add a password to the link'} label="New password" confirm="Set password"
        message="At least 6 characters. Whoever opened it with the old password will need the new one."
        onSubmit={async (v) => { if (v.length < 6) throw new Error('Use a password of at least 6 characters'); await setPassword_(pwFor, v); setPwFor(null); }} onClose={() => setPwFor(null)} />}
    </section>
  );
}

/** Move files into a folder, or (shortcut) add a shortcut to one there. */

/** 💬 2 on a file with comment threads that are new for you since you last looked at its comments. */
/** A file someone else changed since you last opened it. */
/** Something a colleague added to this folder since your last visit. */
const NewHere = ({ f }) => (f.new_since_visit ? (
  <span className="changed-pill new-pill" title={`${f.new_by_name || f.owner_name || 'Someone'} ${f.new_moved ? 'moved this here' : 'added this'} since you were last here`}>New<span className="sr-only">: {f.new_moved ? 'moved here' : 'added'} by {f.new_by_name || f.owner_name || 'someone'} since you were last here</span></span>
) : null);
/** In Shared with me: someone reminded you to look at it, and you haven't opened it yet. */
const AskedToLook = ({ f }) => (f.asked_by ? (
  <span className="changed-pill asked-pill" title={`${f.asked_by} asks you to look at this${f.asked_note ? `: “${f.asked_note}”` : ''}`}>Asked<span className="sr-only">: {f.asked_by} asks you to look at this{f.asked_note ? `: “${f.asked_note}”` : ''}</span></span>
) : null);
/** In Shared with me: shared with you since you last looked at the list, and not opened yet. */
const NewShared = ({ f }) => (f.new_shared ? (
  <span className="changed-pill new-pill" title={`${f.shared_by_name || 'Someone'} shared this since you last looked here`}>New<span className="sr-only">: shared by {f.shared_by_name || 'someone'} since you last looked here</span></span>
) : null);
/** A folder colleagues added things to since you last looked into it: how many. */
const NewInside = ({ f }) => (f.new_inside > 0 ? (
  <span className="changed-pill new-pill" title={`${f.new_inside} added in here since you last looked`}>{f.new_inside} new<span className="sr-only"> inside since you last looked</span></span>
) : null);
/** A folder with files inside that someone else changed since you last opened them: how many. */
const ChangedInside = ({ f }) => (f.changed_inside > 0 ? (
  <span className="changed-pill" title={`${f.changed_inside} file${f.changed_inside === 1 ? '' : 's'} in here changed since you last opened ${f.changed_inside === 1 ? 'it' : 'them'}`}>{f.changed_inside} changed<span className="sr-only"> inside since you last opened {f.changed_inside === 1 ? 'it' : 'them'}</span></span>
) : null);
const ChangedSince = ({ f }) => (f.changed_since_seen ? (
  <span className="changed-pill" title={`${changedByWords(f)} changed this since you last opened it`}>Changed<span className="sr-only"> by {changedByWords(f)} since you last opened it</span></span>
) : null);
const NewComments = ({ f }) => (f.new_comments > 0 ? (
  <span className="new-comments-pill" title={`${f.new_comments} comment thread${f.new_comments === 1 ? '' : 's'} new for you`} aria-label={`${f.new_comments} new comment${f.new_comments === 1 ? '' : 's'}`}>
    <Icon name="chat" size={13} /> {f.new_comments}
  </span>) : null);

/** Open tasks about a file or folder (made with Add to Tasks), beside its name. */
const FileTasks = ({ f }) => (f.tasks_open > 0 ? (
  <span className="new-comments-pill" title={`${f.tasks_open === 1 ? '1 task' : `${f.tasks_open} tasks`} to do about it, in Tasks`} aria-label={`${f.tasks_open === 1 ? '1 task' : `${f.tasks_open} tasks`} to do`}>
    <Icon name="check" size={13} /> {f.tasks_open}
  </span>) : null);

/** A shortcut in the list: what it points to, marked with an arrow; it can be opened but not moved or picked. */
function ShortcutRow({ f, me, selected, onSelect, onOpen, menu }) {
  return (
    <tr className={`shortcut-row ${selected ? 'selected' : ''} ${f.broken ? 'broken' : ''}`} tabIndex={0} onClick={onSelect} onDoubleClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}>
      <td className="check-col" />
      <td className="name"><span className="shortcut-icon"><Icon name={f.broken ? 'file' : fileIcon(f)} className={`ft ft-${fileIcon(f)}`} style={f.color ? { color: f.color } : undefined} /><span className="shortcut-arrow" aria-hidden="true">↪</span></span>
        <span className="name-text">{f.name}<span className="sr-only"> (shortcut)</span></span></td>
      <td className="hide-sm muted">{f.broken ? '' : f.owner_id === me ? 'me' : f.owner_name}</td>
      <td className="hide-sm muted">{f.broken ? '' : formatDate(f.updated_at)}</td>
      <td className="hide-sm muted">—</td>
      <td className="actions"><Menu trigger={(p) => <button className="icon-btn" aria-label={`Actions for ${f.name} (shortcut)`} {...p}><Icon name="more" /></button>} items={menu} /></td>
    </tr>
  );
}

/** Office files that can open as Docs, Sheets or Slides. */
export function officeAs(f) {
  if (f.kind !== 'file') return null;
  const ext = (/\.([a-z]+)$/i.exec(f.name) || [])[1]?.toLowerCase();
  return { docx: { what: 'document', icon: 'doc' }, odt: { what: 'document', icon: 'doc' }, md: { what: 'document', icon: 'doc' }, markdown: { what: 'document', icon: 'doc' }, txt: { what: 'document', icon: 'doc' }, rtf: { what: 'document', icon: 'doc' }, html: { what: 'document', icon: 'doc' }, htm: { what: 'document', icon: 'doc' }, csv: { what: 'spreadsheet', icon: 'sheet' }, tsv: { what: 'spreadsheet', icon: 'sheet' }, xlsx: { what: 'spreadsheet', icon: 'sheet' }, ods: { what: 'spreadsheet', icon: 'sheet' }, pptx: { what: 'presentation', icon: 'slides' }, odp: { what: 'presentation', icon: 'slides' } }[ext] || null;
}

/** Where a file's latest approval request stands, beside its name in lists and on tiles. */
function ApprovalPill({ f }) {
  if (!f.approval) return null;
  return <span className={`pill file-approval approval-${f.approval}`} title={f.approval_changed ? 'Changed since it was approved' : f.approval === 'pending' ? 'Someone was asked to approve it' : undefined}>{f.approval_changed ? 'Approved, changed since' : STATUS_TEXT[f.approval]}</span>;
}

/** Where a file's latest signature request stands, beside its name in lists and on tiles. */
const SIGNATURE_TEXT = { pending: 'Out for signature', complete: 'Signed', declined: 'Signing declined' };
function SignaturePill({ f }) {
  if (!SIGNATURE_TEXT[f.signature]) return null;
  return <span className={`pill file-approval file-signature approval-${{ pending: 'pending', complete: 'approved', declined: 'rejected' }[f.signature]}`} title={f.signature === 'pending' ? 'Locked until it is signed, declined or withdrawn' : undefined}>{SIGNATURE_TEXT[f.signature]}</span>;
}

function Preview({ file, onClose: close, onOpenAs, comment = null, line = null, edit = false }) {
  // A text file being edited with changes not saved: closing asks first.
  const unsaved = useRef(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const onClose = () => (unsaved.current ? setAskDiscard(true) : close());
  const src = `/api/files/${file.id}/raw`;
  const m = file.mime || '';
  // Comments: on the whole file, or (pictures) on a spot, shown as a numbered pin.
  const { threads, fresh, seenAt, markSeen } = useComments(file.id);
  const [panel, setPanel] = useState(!!comment);
  const [active, setActive] = useState(comment);
  const [pending, setPending] = useState(null);
  const [pinning, setPinning] = useState(false);
  const canComment = file.role !== 'viewer'; // commenters, editors and the owner
  const isPicture = /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(m);
  const isZip = /\.zip$/i.test(file.name);
  const navigate = useNavigate();
  const toast = useToast();
  const [unpacking, setUnpacking] = useState(false);
  const extract = async () => {
    setUnpacking(true);
    try {
      const r = await post(`/files/${file.id}/extract`);
      onClose();
      toast(`Unpacked ${r.files} file${r.files === 1 ? '' : 's'} into “${r.folder.name}”`, 'info', { action: { label: 'Show', onClick: () => navigate(`/drive/folder/${r.folder.id}`) } });
    } catch (e) { toast(e.message, 'error'); setUnpacking(false); }
  };
  const pins = threads.filter((t) => !t.resolved && t.anchor && t.anchor.x !== undefined);
  // Text files: comments on a line, each shown as a marker beside it (and following it as lines are added above).
  const isText = previewKind(file.name) === 'code' || /\.(txt|log)$/i.test(file.name);
  // Not a text file (those say which lines changed themselves): a line saying someone changed it since you last opened it.
  const [changedNote, setChangedNote] = useState(() => !!file.changed_since_seen && !isText && previewKind(file.name) !== 'table');
  const lineMarks = isText ? threads.filter((t) => !t.resolved && t.anchor?.line).map((t) => ({ id: t.id, ...t.anchor })) : null;
  const [placed, setPlaced] = useState({});
  const [seeChange, setSeeChange] = useState(null); // “See what changed” since you last opened the file: that note ({ version, version_at })
  const [pickedLine, setPickedLine] = useState(null); // the line picked out in a text file ({ line, text }): “Comment on line N”
  const [showLine, setShowLine] = useState(() => (line ? { ...line, n: 1 } : null)); // (line: { line, to })
  const linked = useRef(false); // a link to a comment on a line: that line brought into view, once the file is read
  useEffect(() => { if (comment && !linked.current && placed[comment]) { linked.current = true; setShowLine({ line: placed[comment].line, to: placed[comment].to || 0, n: Date.now() }); } }, [placed, comment]);
  const newComment = (anchor, label) => { setPanel(true); setPending({ anchor, label, onCreated: () => setPending(null), onCancel: () => setPending(null) }); };
  const pinAt = (e) => {
    if (!pinning) return;
    const r = e.currentTarget.getBoundingClientRect();
    setPinning(false);
    newComment({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 }, 'this spot');
  };
  const labelOf = (t) => (t.anchor?.line ? lineLabel(t.anchor, placed[t.id]) : t.anchor?.x !== undefined ? `Spot ${pins.findIndex((p) => p.id === t.id) + 1 || ''}`.trim() : 'The whole file');
  // A comment whose line was rewritten or removed: how the line read when the comment was made.
  const wasOf = (t) => (isText && t.anchor?.line && placed[t.id]?.lost && String(t.anchor.text || '').trim() ? { label: runOf(t.anchor) > 1 ? 'Its first line read:' : 'It read:', text: t.anchor.text.trim() } : null);
  let body;
  if (isPicture) body = (
    <div className={`preview-pic ${pinning ? 'pinning' : ''}`} onClick={pinAt}>
      <img src={src} alt={file.name} className="preview-media" />
      {pins.map((t, k) => <button key={t.id} type="button" className={`comment-pin ${t.id === active ? 'on' : ''}`} style={{ left: `${t.anchor.x}%`, top: `${t.anchor.y}%` }} aria-label={`Comment ${k + 1}`} onClick={(e) => { e.stopPropagation(); setPanel(true); setActive(t.id); }}>{k + 1}</button>)}
      {pending?.anchor?.x !== undefined && <span className="comment-pin new" style={{ left: `${pending.anchor.x}%`, top: `${pending.anchor.y}%` }} aria-hidden="true">+</span>}
    </div>
  );
  else if (/^video\/(mp4|webm)$/.test(m)) body = <video src={src} controls className="preview-media" />;
  else if (m.startsWith('audio/')) body = <audio src={src} controls />;
  else if (/\.(ics|vcf)$/i.test(file.name)) body = <CardFileContents fileId={file.id} canAdd={!viewOnly(file)} />;
  else if (previewKind(file.name) === 'table') body = <TableContents name={file.name} load={() => get(`/files/${file.id}/source-text`)} canCopy={!viewOnly(file)} onSeeChange={setSeeChange} />;
  else if (previewKind(file.name) === 'code' || /\.(txt|log)$/i.test(file.name)) body = <CodeContents name={file.name} load={() => get(`/files/${file.id}/source-text`)} canCopy={!viewOnly(file)} startEditing={edit} onDirty={(v) => { unsaved.current = v; }} draftId={file.id}
    marks={lineMarks} activeMark={active} onMark={(id) => { setPanel(true); setActive(id); if (placed[id]?.to) setShowLine({ line: placed[id].line, to: placed[id].to, n: Date.now() }); }} onPlaced={setPlaced} showLine={showLine} onTarget={setPickedLine} linkTo={(n, to) => lineLink(location.origin, file.id, n, to)} onSeeChange={setSeeChange} whoChanged={async (n) => { const r = await get(`/files/${file.id}/line-history?line=${n}`); const said = earlierWords(r); return { words: whoChangedWords(r), earlier: r.earlier.map((e, i) => (e.cut ? said[i] : { words: said[i], text: e.text })), change: r.before ? { version: r.before.version, version_at: r.before.at, with: r.version || '' } : null }; }}
    picking={pinning} onPick={(a) => { setPinning(false); newComment(a, `line ${a.line.toLocaleString()}`); }}
    onSave={['owner', 'editor'].includes(file.role) && !file.locked_at ? (text, version) => put(`/files/${file.id}/source-text`, { text, version }) : null} />;
  // Only text the server shows in the browser (plain text, CSV); others (.tsv, …) download, and Markdown is shown formatted below.
  else if (m === 'application/pdf' || (/^text\/(plain|csv)$/.test(m) && !/\.(md|markdown|txt|log)$/i.test(file.name))) body = <iframe src={src} title={file.name} className="preview-frame" />;
  else if (officeAs(file)) body = <OfficePreview url={`/files/${file.id}/preview`} />;
  else if (isZip) body = <ZipContents url={`/files/${file.id}/zip`} />;
  else if (/\.eml$/i.test(file.name)) body = <EmlContents url={`/files/${file.id}/eml`} />;
  else body = <Empty icon="file" title="No preview available">Download the file to open it on your device.</Empty>;
  return (
    <>
      <Modal wide title={file.name} onClose={onClose} footer={<>
        <TasksAbout url={`/drive?preview=${file.id}`} className="btn" />
        <button type="button" className={`btn ${panel ? 'primary' : ''}`} aria-pressed={panel} onClick={() => setPanel(!panel)}><Icon name="chat" size={18} /> Comments{threads.filter((t) => !t.resolved).length ? ` (${threads.filter((t) => !t.resolved).length})` : ''}<NewCount n={fresh.length} /></button>
        {isZip && !viewOnly(file) && <button type="button" className="btn primary" disabled={unpacking} title="Unpack it into a folder of the same name next to it" onClick={extract}><Icon name="folder" size={18} /> {unpacking ? 'Unpacking…' : 'Extract here'}</button>}
        {officeAs(file) && <button type="button" className="btn primary" title="Workspace makes an editable copy next to it; the original stays as it is" onClick={onOpenAs}><Icon name={officeAs(file).icon} size={18} /> Open as {officeAs(file).what}</button>}
        {viewOnly(file) ? <span className="muted small">View only: downloading is turned off</span> : <a className={`btn ${officeAs(file) || isZip ? '' : 'primary'}`} href={`${src}?download`}><Icon name="download" size={18} /> Download</a>}
      </>}>
        {/* Asked to approve an uploaded file (a PDF, a picture): decide here, with it in view. */}
        <ApprovalBanner fileId={file.id} />
        {changedNote && (
          <div className="row wrap code-since preview-changed" role="status" style={{ marginBottom: 8 }}>
            <span className="grow">{changedByWords(file)} changed this file since you last opened it ({new Date(file.updated_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}).</span>
            {file.seen_version && <a className="btn small" href={`/api/files/${file.id}/versions/${file.seen_version}/raw`} target="_blank" rel="noopener noreferrer" title="The version you last opened, in a new tab">Open it as you saw it</a>}
            <button type="button" className="btn small" onClick={() => setChangedNote(false)}>Hide</button>
          </div>
        )}
        <div className={`preview-with-comments ${panel ? 'open' : ''}`}>
          <div className="preview">{body}</div>
          {panel && (
            <div className="preview-comments stack-tight">
              {canComment && !pending && (
                <div className="row wrap">
                  <button type="button" className="btn small" onClick={() => newComment({}, 'the whole file')}>Comment on the file</button>
                  {isPicture && <button type="button" className={`btn small ${pinning ? 'primary' : ''}`} aria-pressed={pinning} onClick={() => setPinning(!pinning)}>{pinning ? 'Click a spot on the picture…' : 'Comment on a spot'}</button>}
                  {isText && <button type="button" className={`btn small ${pinning ? 'primary' : ''}`} aria-pressed={pinning} title="Click a line of the file, or type its number in Go to line and press Enter" onClick={() => setPinning(!pinning)}>{pinning ? 'Click a line…' : 'Comment on a line'}</button>}
                  {isText && pickedLine && !pinning && <button type="button" className="btn small" title={runOf(pickedLine) > 1 ? 'A comment on the lines picked out' : 'A comment on the line picked out (Shift+click another line to comment on a run of lines)'} onClick={() => newComment(pickedLine, lineLabel(pickedLine).replace(/^L/, 'l'))}>New comment on {lineLabel(pickedLine).replace(/^L/, 'l')}</button>}
                </div>
              )}
              <CommentsPanel fileId={file.id} fileRole={file.role} seenAt={seenAt} onSeen={markSeen} threads={threads} canEdit={canComment} active={active} setActive={setActive} pending={pending}
                onShow={(t) => { setActive(t.id); if (isText && t.anchor?.line) setShowLine({ line: placed[t.id]?.line ?? t.anchor.line, to: placed[t.id]?.to || 0, n: Date.now() }); }} labelOf={labelOf} wasOf={wasOf} onClose={() => { setPending(null); setPanel(false); }} />
            </div>
          )}
        </div>
        <p className="muted small">{formatBytes(file.size)} · modified {formatDate(file.updated_at)}</p>
      </Modal>
      {seeChange && (
        <Modal wide title={`What changed: ${file.name}`} onClose={() => setSeeChange(null)} footer={<button className="btn" onClick={() => setSeeChange(null)}>Close</button>}>
          <VersionDiff fileId={file.id} name={file.name} version={{ id: seeChange.version, saved_at: seeChange.version_at }} compareWith={seeChange.with || ''} backLabel="← Back to the file" onBack={() => setSeeChange(null)}
            when={(ms) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} />
        </Modal>
      )}
      {askDiscard && <ConfirmModal title="Discard your changes?" confirm="Discard" cancel="Keep editing" onClose={() => setAskDiscard(false)}
        onConfirm={() => { unsaved.current = false; dropDraft(file.id); close(); }}
        message={`What you changed in ${file.name} hasn't been saved. Keep editing to save it, or discard it.`} />}
    </>
  );
}

/** Earlier versions of a file: download or look at them, bring one back, or delete it. */
const FOLDER_COLOURS = ['#5f6368', '#1a73e8', '#0b8043', '#d93025', '#e37400', '#f6bf26', '#8e24aa', '#00796b'];

/** A file's details: what it is, whose, when it changed, who has it, a description, and (folders) a colour. */
/** How big a folder is (everything in it, sub-folders too), and the biggest files in it. */
function FolderSize({ id }) {
  const [s, setS] = useState(null);
  useEffect(() => { get(`/files/${id}/size`).then(setS).catch(() => setS({ error: true })); }, [id]);
  if (!s) return '…';
  if (s.error) return '—';
  const n = (k, one) => `${k.toLocaleString()} ${one}${k === 1 ? '' : 's'}`;
  return (
    <>
      <span>{formatBytes(s.size)} · {n(s.files, 'file')}{s.folders ? `, ${n(s.folders, 'folder')}` : ''}</span>
      {s.biggest.length > 1 && (
        <details className="folder-biggest"><summary className="small">Biggest files</summary>
          <ul className="small">{s.biggest.map((b) => <li key={b.id}><a href={openUrl(b)} target={b.kind === 'file' ? '_blank' : undefined} rel="noopener noreferrer">{b.name}</a> <span className="muted">{formatBytes(b.size)}</span></li>)}</ul>
        </details>
      )}
    </>
  );
}

/** Your labels on a file or folder: tick the ones you use, or type a new one. Only you see them. */
function LabelsDialog({ file, all, onClose, onSaved }) {
  const toast = useToast();
  const [chosen, setChosen] = useState(() => new Set(file.labels || []));
  const [names, setNames] = useState(() => [...new Set([...all, ...(file.labels || [])])].sort((a, b) => a.localeCompare(b)));
  const [fresh, setFresh] = useState('');
  const add = (e) => {
    e.preventDefault();
    const t = fresh.replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!t) return;
    const known = names.find((n) => n.toLowerCase() === t.toLowerCase()) || t;
    if (!names.includes(known)) setNames((n) => [...n, known].sort((a, b) => a.localeCompare(b)));
    setChosen((c) => new Set([...c, known]));
    setFresh('');
  };
  const save = async () => {
    try { await put(`/files/${file.id}/labels`, { labels: [...chosen] }); onSaved(); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title={`Labels: ${file.name}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" onClick={save}>Save</button></>}>
      <p className="muted small" style={{ marginTop: 0 }}>Your own labels, to find things again from the left. Only you see them.</p>
      <div className="stack-tight">
        {names.map((n) => <label key={n} className="row" style={{ gap: 6 }}><input type="checkbox" checked={chosen.has(n)} onChange={() => setChosen((c) => { const x = new Set(c); if (x.has(n)) x.delete(n); else x.add(n); return x; })} /> {n}</label>)}
      </div>
      <form className="row" style={{ gap: 6, marginTop: 10 }} onSubmit={add}>
        <input className="grow" aria-label="New label" placeholder="New label" maxLength={30} value={fresh} onChange={(e) => setFresh(e.target.value)} />
        <button className="btn small" disabled={!fresh.trim()}>Add</button>
      </form>
    </Modal>
  );
}

function DetailsDialog({ file, onClose, onChanged }) {
  const toast = useToast();
  const { user } = useAuth();
  const [f, setF] = useState(file);
  const [desc, setDesc] = useState(file.description || '');
  const [shares, setShares] = useState(null);
  const canEdit = f.role === 'owner' || f.role === 'editor';
  useEffect(() => { if (f.role === 'owner') get(`/files/${f.id}/shares`).then(setShares).catch(() => setShares([])); }, [f.id, f.role]);
  // The groups it is shared with count as access too (and the whole company, when it has it).
  const [accessGroups, setAccessGroups] = useState([]);
  useEffect(() => { if (f.role === 'owner') get(`/files/${f.id}/groups`).then(setAccessGroups).catch(() => {}); }, [f.id, f.role]);
  const can = (role) => (role === 'editor' ? 'can edit' : role === 'commenter' ? 'can comment' : 'can view');
  // …and so do the links for people without an account that still work (the owner's to see).
  const [accessLinks, setAccessLinks] = useState(0);
  useEffect(() => { if (f.role === 'owner' && user.allow_links) get(`/links?file=${f.id}`).then((ls) => setAccessLinks(ls.filter((l) => !l.expired && l.mode !== 'upload').length) /* (a file request link lets people send files in, not see what's there) */).catch(() => {}); }, [f.id, f.role, user.allow_links]);
  // Shared with you: who shared it, and their message (from wherever Details was opened).
  useEffect(() => { if (f.role !== 'owner') get(`/files/${f.id}`).then((x) => setF((cur) => ({ ...cur, shared_by_name: x.shared_by_name, shared_note: x.shared_note }))).catch(() => {}); }, [f.id, f.role]);
  const save = async (body, msg) => { try { const next = await patch(`/files/${f.id}`, body); setF({ ...f, ...next }); onChanged(); if (msg) toast(msg); } catch (e) { toast(e.message, 'error'); } };
  const kind = { folder: 'Folder', doc: 'Document', sheet: 'Spreadsheet', slides: 'Presentation' }[f.kind] || f.mime || 'File';
  const when = (ms) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Modal title="Details" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      <div className="stack">
        <div className="row" style={{ gap: 10 }}><Icon name={fileIcon(f)} size={32} className={`ft ft-${fileIcon(f)}`} style={f.color ? { color: f.color } : undefined} /><strong className="grow" style={{ overflowWrap: 'anywhere' }}>{f.name}</strong></div>
        <dl className="details-list">
          <dt>Type</dt><dd>{kind}</dd>
          {f.kind !== 'folder' ? <><dt>Size</dt><dd>{formatBytes(f.size)}</dd></> : <><dt>Size</dt><dd><FolderSize id={f.id} /></dd></>}
          <dt>Owner</dt><dd>{f.owner_name}{f.role === 'owner' ? ' (you)' : ''}<OwnerOrg f={f} user={user} /></dd>
          <dt>Modified</dt><dd>{when(f.updated_at)}{f.updated_by_name ? ` by ${f.updated_by_name}` : ''}</dd>
          <dt>Created</dt><dd>{when(f.created_at)}</dd>
          {f.kind === 'doc' && <><dt>Length</dt><dd><DocLength fileId={f.id} /></dd></>}
          <dt>Access</dt><dd>{f.role === 'owner' ? (shares === null ? '…' : [...(f.org_role ? [`Everyone at ${user.org_name} (${can(f.org_role)})`] : []), ...accessGroups.map((g) => `${g.name} (group, ${can(g.role)})`), ...shares.map((s) => `${s.name} (${can(s.role)})`), ...(accessLinks ? [accessLinks === 1 ? 'anyone with its link' : `anyone with one of its ${accessLinks} links`] : [])].join(', ') || 'Only you') : <>{f.shared_by_name && `${f.shared_by_name} shared it with you${f.shared_note ? `: “${f.shared_note}”` : ''}. `}You can {f.role === 'editor' ? 'edit it' : f.role === 'commenter' ? 'comment on it' : 'view it'}{['viewer', 'commenter'].includes(f.role) && !f.locked_at && <> <button type="button" className="btn small" onClick={async () => {
            try { await post(`/files/${f.id}/request-access`, { role: 'editor' }); toast(`Asked ${f.owner_name || 'its owner'} for edit access`); } catch (e) { toast(e.message, 'error'); }
          }}>Request edit access</button></>}</>}</dd>
        </dl>
        <label className="field"><span>Description</span>
          <textarea rows={3} maxLength={2000} value={desc} disabled={!canEdit} placeholder={canEdit ? 'What it is, for whom… (search finds it)' : ''} onChange={(e) => setDesc(e.target.value)}
            onBlur={() => { if (desc.trim() !== (f.description || '')) save({ description: desc }, 'Description saved'); }} />
        </label>
        {canEdit && f.kind !== 'folder' && <Viewers fileId={f.id} />}
        {f.kind !== 'folder' && <ApprovalHistory fileId={f.id} />}
        {(f.kind === 'doc' || f.kind === 'file') && <SignatureHistory fileId={f.id} file={f} />}
        {f.kind !== 'folder' && <InChat fileId={f.id} onOpen={onClose} />}
        <Activity fileId={f.id} onOpen={onClose} />
        {f.kind === 'folder' && canEdit && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="muted small">Folder colour</span>
            <div className="label-colors" role="radiogroup" aria-label="Folder colour">
              {FOLDER_COLOURS.map((c) => <button key={c} type="button" role="radio" aria-checked={(f.color || '#5f6368') === c} aria-label={c} className={(f.color || '#5f6368') === c ? 'on' : ''} style={{ background: c }} onClick={() => save({ color: c === '#5f6368' ? null : c })} />)}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** The conversations you're in where the file was attached or linked, latest first; each opens at that message. */
function InChat({ fileId, onOpen }) {
  const navigate = useNavigate();
  const [list, setList] = useState([]);
  useEffect(() => { get(`/chat/file-mentions?file=${fileId}`).then(setList).catch(() => setList([])); }, [fileId]);
  if (!list.length) return null;
  return (
    <section className="stack-tight" aria-label="Shared in Chat">
      <span className="muted small">Shared in Chat</span>
      <ul className="viewers-list">
        {list.map((m) => (
          <li key={m.channel_id} className="row">
            <button type="button" className="link-btn grow" style={{ textAlign: 'left' }} onClick={() => { onOpen(); navigate(`/chat/${m.channel_id}?msg=${m.message_id}${m.parent_id ? `&thread=${m.parent_id}` : ''}`); }}>
              {m.dm ? m.name : `${m.private ? '🔒' : '#'} ${m.name}`}
            </button>
            <span className="muted small">{m.user_name} · {formatDate(m.created_at)}{m.times > 1 ? ` · ${m.times} times` : ''}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A tile in Shared by me: who it's with, who hasn't opened it, and what you asked for (the list view says the same beside the name). */
function SharedByMeNote({ f }) {
  const parts = [
    f.shared_with?.length > 0 && `with ${f.shared_with.slice(0, 2).join(', ')}${f.shared_with.length > 2 ? ` and ${f.shared_with.length - 2} more` : ''}`,
    f.not_opened_by?.length > 0 && (f.not_opened_by.length === 1 ? `${f.not_opened_by[0]} hasn’t opened it yet` : `${f.not_opened_by.length} people haven’t opened it yet`),
    f.telling && 'you’ll be told when it’s opened',
    f.auto_days && `reminds by itself after ${f.auto_days === 1 ? 'a day' : `${f.auto_days} days`}${f.auto_note ? `, saying “${f.auto_note}”` : ''}`,
    f.auto_days && f.auto_next && `next reminder ${f.auto_next <= Date.now() ? 'within the hour' : formatDate(f.auto_next)}`,
  ].filter(Boolean);
  return parts.length ? <span className="tile-meta tile-shared muted small" title={parts.join(' · ')}>{parts.join(' · ')}</span> : null;
}

/** "Remind people who haven't opened it after N days": the switch and how many days (Details and the Share dialog). */
function AutoRemind({ fileId, on, days, note = '', onChange }) {
  const toast = useToast();
  const [words, setWords] = useState(note);
  const [kept, setKept] = useState(note);
  useEffect(() => { setWords(note); setKept(note); }, [note]);
  const save = async (nextOn, nextDays) => {
    onChange(nextOn, nextDays);
    try {
      const r = await put(`/files/${fileId}/auto-remind`, { on: nextOn, days: nextDays });
      if (nextOn) { setWords(r.note || ''); setKept(r.note || ''); } // switched on again: the note it had before goes with it, so show it
      toast(nextOn ? `People who haven’t opened it ${nextDays === 1 ? 'a day' : `${nextDays} days`} after you shared it will be reminded once${r.due_now ? ` · ${dueSoonWords(r.due_people, r.due_now)}` : ''}` : 'Nobody will be reminded automatically');
    } catch (err) { onChange(on, days); toast(err.message, 'error'); }
  };
  // The words that go with it: kept as you leave the box (or press Enter), when they changed.
  const saveNote = async () => {
    const next = words.replace(/\s+/g, ' ').trim();
    if (next === kept) return;
    try { await put(`/files/${fileId}/auto-remind`, { on: true, days, note: next }); setKept(next); setWords(next); toast(next ? 'The reminder will say that' : 'The reminder goes without a note'); }
    catch (err) { toast(err.message, 'error'); }
  };
  return (
    <>
      <span className="row small auto-remind" style={{ gap: 6 }}>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" aria-label="Remind people who haven’t opened it automatically" checked={on} onChange={(e) => save(e.target.checked, days)} /> Remind people who haven’t opened it after</label>
        <select aria-label="Days before the automatic reminder" style={{ flex: 'none', minWidth: 92 }} value={days} onChange={(e) => save(on, Number(e.target.value))} disabled={!on}>
          {[1, 2, 3, 5, 7, 14].map((d) => <option key={d} value={d}>{d === 1 ? '1 day' : `${d} days`}</option>)}
        </select>
      </span>
      {on && <input className="small auto-remind-note" aria-label="Note for the automatic reminder (optional)" placeholder="A note to send with it (optional)" maxLength={200} value={words}
        onChange={(e) => setWords(e.target.value)} onBlur={saveNote} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } }} />}
    </>
  );
}

/** The Share dialog's "Tell me when someone opens it" (the same switch as in Details); nothing with "who has seen files" turned off. */
function TellOpened({ fileId }) {
  const toast = useToast();
  const [tell, setTell] = useState(null); // null: not offered
  const [auto, setAuto] = useState(false);
  const [autoDays, setAutoDays] = useState(3);
  const [autoNote, setAutoNote] = useState('');
  useEffect(() => { get(`/files/${fileId}/viewers`).then((r) => { setAutoNote(r.auto_remind_note || ''); setTell(!r.off && r.can_remind ? !!r.tell_opened : null); setAuto(!!r.auto_remind || !!r.auto_remind_pending); setAutoDays(r.auto_remind_days || 3); }).catch(() => {}); }, [fileId]);
  if (tell === null) return null;
  return (
    <>
      <label className="row small tell-opened" style={{ gap: 6 }}>
        <input type="checkbox" checked={tell} onChange={async (e) => {
          const on = e.target.checked;
          setTell(on);
          try { await put(`/files/${fileId}/tell-opened`, { on }); toast(on ? 'You’ll be told the first time each person opens it' : 'You won’t be told when it’s opened'); }
          catch (err) { setTell(!on); toast(err.message, 'error'); }
        }} /> Tell me when someone opens it
      </label>
      <AutoRemind fileId={fileId} on={auto} days={autoDays} note={autoNote} onChange={(on, days) => { setAuto(on); setAutoDays(days); }} />
    </>
  );
}

/** Who has opened the file (owners and editors see this), most recent first. */
function Viewers({ fileId }) {
  const { user } = useAuth();
  const [list, setList] = useState(null);
  const [notYet, setNotYet] = useState([]);
  const [canRemind, setCanRemind] = useState(false);
  const [inGroups, setInGroups] = useState([]); // who has it only through a group and hasn't opened it
  const [everyone, setEveryone] = useState(null); // shared with the whole company: { opened, counted }
  const [tell, setTell] = useState(false);
  const [autoRemind, setAutoRemind] = useState(false);
  const [autoNote, setAutoNote] = useState('');
  const [autoDays, setAutoDays] = useState(3);
  const toast = useToast();
  const load = useCallback(() => get(`/files/${fileId}/viewers`).then((r) => { setList(r.off ? null : r.viewers); setNotYet(r.off ? [] : r.not_yet || []); setInGroups(r.off ? [] : r.not_yet_groups || []); setEveryone(r.off ? null : r.everyone || null); setCanRemind(!!r.can_remind); setTell(!!r.tell_opened); setAutoNote(r.auto_remind_note || ''); setAutoRemind(!!r.auto_remind || !!r.auto_remind_pending); setAutoDays(r.auto_remind_days || 3); }).catch(() => setList(null)), [fileId]);
  useEffect(() => { load(); }, [load]);
  const today = (v) => v.reminded_at > Date.now() - 864e5;
  // "reminded today", or the day it was; "by itself" when it was the automatic reminder.
  const remindedWords = (v) => v.reminded_at && `reminded ${today(v) ? 'today' : formatDate(v.reminded_at)}${v.reminded_auto ? ', by itself' : ''}`;
  // With the automatic reminder on: when it goes to someone never reminded (the server looks every hour).
  const autoDue = (v) => {
    if (!autoRemind || v.reminded_at || !v.shared_at) return '';
    const at = v.shared_at + autoDays * 864e5;
    return at <= Date.now() ? 'reminder within the hour' : `reminder ${formatDate(at)}`;
  };
  const [asking, setAsking] = useState(false); // the note box is open: 'named' (the people named) or 'groups' (those who have it through a group)
  const [note, setNote] = useState('');
  const remind = async (e) => {
    e.preventDefault();
    try {
      const r = await post(`/files/${fileId}/remind-unopened`, { note, ...(asking === 'groups' && { groups: true }) });
      setAsking(false); setNote('');
      toast(r.reminded.length ? `Reminded ${r.reminded.length === 1 ? r.reminded[0] : `${r.reminded.length} people`}` : 'Already reminded today');
      load();
    } catch (e) { toast(e.message, 'error'); }
  };
  if (!list) return null; // loading, or turned off for the company
  const others = list.filter((v) => v.id !== user.id); // not you
  const noteBox = (
    <form className="row remind-note" style={{ gap: 6 }} onSubmit={remind}>
      <input className="grow" autoFocus aria-label="Add a note (optional)" placeholder="Add a note (optional)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAsking(false); } }} />
      <button type="submit" className="btn small primary">{asking === 'groups' && inGroups.filter((v) => !today(v)).length > 1 ? `Remind ${inGroups.filter((v) => !today(v)).length} people` : 'Remind'}</button>
      <button type="button" className="btn small" onClick={() => setAsking(false)}>Cancel</button>
    </form>
  );
  return (
    <section className="stack-tight" aria-label="Who has seen it">
      <span className="muted small">Who has seen it</span>
      {others.length ? (
        <ul className="viewers-list">
          {others.map((v) => <li key={v.id} className="row"><Avatar name={v.name} size={22} userId={v.id} /><span className="grow">{v.name}</span>
            <span className="muted small">{formatDate(v.last_at)}{v.times > 1 ? ` · ${v.times} times` : ''}</span></li>)}
        </ul>
      ) : <p className="muted small" style={{ margin: 0 }}>Nobody has opened it yet.</p>}
      {everyone?.counted > 0 && <p className="muted small everyone-opened" style={{ margin: 0 }}>Shared with the whole company: {everyone.opened} of {everyone.counted} {everyone.counted === 1 ? 'person has' : 'people have'} opened it.</p>}
      {canRemind && (
        <label className="row small tell-opened" style={{ gap: 6 }}>
          <input type="checkbox" checked={tell} onChange={async (e) => {
            const on = e.target.checked;
            setTell(on);
            try { await put(`/files/${fileId}/tell-opened`, { on }); toast(on ? 'You’ll be told the first time each person opens it' : 'You won’t be told when it’s opened'); }
            catch (err) { setTell(!on); toast(err.message, 'error'); }
          }} /> Tell me when someone opens it
        </label>
      )}
      {canRemind && <AutoRemind fileId={fileId} on={autoRemind} days={autoDays} note={autoNote} onChange={(on, days) => { setAutoRemind(on); setAutoDays(days); }} />}
      {notYet.length > 0 && (others.length > 0 || autoRemind) && ( // nobody opened it yet: listed all the same once it reminds by itself, to show when
        <div className="stack-tight not-opened" role="group" aria-label="Not opened yet">
          <span className="row" style={{ gap: 8 }}><span className="muted small grow">Not opened yet</span>
            {canRemind && notYet.some((v) => !today(v)) && !asking && <button type="button" className="link-btn small" onClick={() => setAsking('named')}>Remind them…</button>}</span>
          {asking === 'named' && noteBox}
          <ul className="viewers-list">
            {notYet.map((v) => <li key={v.id} className="row"><Avatar name={v.name} size={22} userId={v.id} /><span className="grow">{v.name}</span>
              <span className="muted small" title={[v.shared_at && `shared ${formatDate(v.shared_at)}`, remindedWords(v), autoDue(v)].filter(Boolean).join(' · ')}>{[v.shared_at && `shared ${formatDate(v.shared_at)}`, remindedWords(v)].filter(Boolean).join(' · ')}{autoDue(v) && <span className="auto-due">{v.shared_at ? ' · ' : ''}{autoDue(v)}</span>}</span></li>)}
          </ul>
        </div>
      )}
      {inGroups.length > 0 && (others.length > 0 || notYet.length > 0) && (
        <div className="stack-tight not-opened-groups" role="group" aria-label="Not opened yet, through a group">
          <span className="row" style={{ gap: 8 }}><span className="muted small grow">Not opened yet, through a group · {inGroups.length}</span>
            {canRemind && inGroups.some((v) => !today(v)) && !asking && <button type="button" className="link-btn small" onClick={() => setAsking('groups')}>Remind them…</button>}</span>
          {asking === 'groups' && noteBox}
          <ul className="viewers-list">
            {inGroups.slice(0, 8).map((v) => <li key={v.id} className="row"><Avatar name={v.name} size={22} userId={v.id} /><span className="grow">{v.name}</span>
              <span className="muted small" title={/* in full, for when there is only room for its start */ [v.via, remindedWords(v)].filter(Boolean).join(' · ')}>{[v.via, remindedWords(v)].filter(Boolean).join(' · ')}</span></li>)}
            {inGroups.length > 8 && <li className="muted small">and {inGroups.length - 8} more</li>}
          </ul>
        </div>
      )}
    </section>
  );
}

/** What was dropped: files, and the files inside dropped folders with the folders they were in. */
async function droppedFiles(dt) {
  const entries = [...dt.items || []].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.some((x) => x.isDirectory)) return [...dt.files];
  const out = [];
  const walk = async (entry, dir) => {
    if (entry.isFile) { out.push({ file: await new Promise((res, rej) => entry.file(res, rej)), dir }); return; }
    const reader = entry.createReader();
    for (;;) { // a folder is read a batch at a time
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const child of batch) await walk(child, [...dir, entry.name]);
    }
  };
  for (const entry of entries) await walk(entry, []);
  return out;
}

/** People asking to see or edit your files: share as asked (or view only), or decline. */
function AccessRequests({ list, onClose, onChanged }) {
  const toast = useToast();
  const [roles, setRoles] = useState({});
  const answer = async (r, approve) => {
    try {
      const role = roles[r.id] || r.role;
      await post(`/files/access-requests/${r.id}`, { approve, role });
      toast(approve ? (r.longer ? `${r.user_name} can keep ${r.file_name} longer` : `${r.user_name} can now ${role === 'editor' ? 'edit' : role === 'commenter' ? 'comment on' : 'view'} ${r.file_name}`) : `Declined ${r.user_name}`);
      onChanged();
    } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal wide title="Access requests" onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      {!list.length ? <p className="muted">Nobody is waiting.</p> : (
        <ul className="access-requests">
          {list.map((r) => (
            <li key={r.id}>
              <div className="grow">
                <div><strong>{r.user_name}</strong> <span className="muted small">{r.user_email}</span> {r.longer ? <>asks to keep <strong>{r.file_name}</strong>{r.ends_at ? ` after ${formatDate(r.ends_at)}` : ''}</> : <>asks to {r.role === 'editor' ? 'edit' : r.role === 'commenter' ? 'comment on' : 'view'} <strong>{r.file_name}</strong>{r.has && <span className="muted small"> (can {r.has === 'commenter' ? 'comment' : 'view'} now)</span>}</>}</div>
                {r.message && <div className="muted small">“{r.message}”</div>}
              </div>
              {!r.longer && <select value={roles[r.id] || r.role} onChange={(e) => setRoles({ ...roles, [r.id]: e.target.value })} aria-label={`Access for ${r.user_name}`}>
                <option value="viewer">Can view</option><option value="editor">Can edit</option>
              </select>}
              <button type="button" className="btn small primary" onClick={() => answer(r, true)}>{r.longer ? 'Give 30 more days' : 'Share'}</button>
              <button type="button" className="btn small" onClick={() => answer(r, false)}>Decline</button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** New from a template: your own, your company's, and the built-in ones. */
function TemplatesDialog({ onClose, onPick }) {
  const [company, setCompany] = useState(null);
  const [recent, setRecent] = useState([]);
  useEffect(() => {
    // Both first, so no card moves from its section to Used lately once shown.
    Promise.all([get('/files/templates').catch(() => []), get('/files/templates/recent').catch(() => [])])
      .then(([c, r]) => { setRecent(r); setCompany(c); });
  }, []);
  // The three you started from lately (still there) first, taken out of their own sections below.
  const builtIn = BUILT_IN.map((t) => ({ ...t, builtIn: true, rkey: `builtin:${t.key}` }));
  const all = [...(company || []).map((t) => ({ ...t, rkey: t.id, ...(t.mine ? { owner_name: null, blurb: t.description || 'Yours' } : {}) })), ...builtIn];
  const lately = company ? recent.map((r) => all.find((t) => t.rkey === r.key)).filter(Boolean).slice(0, 3) : [];
  const rest = (t) => !lately.includes(t);
  const card = (t, key) => (
    <button key={key} type="button" className="template-card" onClick={() => onPick(t)} aria-label={`${t.name} (${{ doc: 'document', sheet: 'spreadsheet', slides: 'presentation' }[t.kind]})`}>
      <Icon name={t.kind} size={28} className={`ft ft-${t.kind}`} />
      <strong>{t.name}</strong>
      <span className="muted small">{t.blurb || t.description || (t.owner_name ? `From ${t.owner_name}` : '')}</span>
    </button>
  );
  return (
    <Modal wide title="New from a template" onClose={onClose} footer={<button className="btn" onClick={onClose}>Cancel</button>}>
      <div className="stack">
        {lately.length > 0 && <>
          <h3 className="template-head">Used lately</h3>
          <div className="template-grid" aria-label="Used lately">{lately.map((t) => card(t, t.rkey))}</div>
        </>}
        {all.some((t) => t.mine && rest(t)) && <>
          <h3 className="template-head">My templates</h3>
          <div className="template-grid" aria-label="My templates">{all.filter((t) => t.mine && rest(t)).map((t) => card(t, t.rkey))}</div>
        </>}
        {all.some((t) => !t.builtIn && !t.mine && rest(t)) && <>
          <h3 className="template-head">Your company</h3>
          <div className="template-grid">{all.filter((t) => !t.builtIn && !t.mine && rest(t)).map((t) => card(t, t.rkey))}</div>
        </>}
        {company && builtIn.some(rest) && <>
          <h3 className="template-head">Ready-made</h3>
          <div className="template-grid" aria-label="Ready-made">{builtIn.filter(rest).map((t) => card(t, t.rkey))}</div>
        </>}
      </div>
    </Modal>
  );
}

/** Where your space goes, and the biggest things to clear. */
function StorageDialog({ onClose, onChanged }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [s, setS] = useState(null);
  const load = () => get('/files/storage').then(setS).catch((e) => toast(e.message, 'error'));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const act = (fn, msg) => async () => { try { const r = await fn(); toast(typeof msg === 'function' ? msg(r) : msg); load(); onChanged(); } catch (e) { toast(e.message, 'error'); } };
  if (!s) return null;
  const total = s.files + s.versions + s.trash;
  return (
    <Modal title="Storage" onClose={onClose}>
      <div className="stack">
        <table className="storage-sum">
          <tbody>
            <tr><th>Your files</th><td>{formatBytes(s.files)}</td></tr>
            <tr><th>Older versions</th><td>{formatBytes(s.versions)}</td></tr>
            <tr><th>In the trash</th><td>{formatBytes(s.trash)}{s.trash > 0 && <> <button type="button" className="link-btn small" onClick={act(() => post('/files/empty-trash'), 'Trash emptied')}>Empty trash</button></>}</td></tr>
            <tr><th>Total</th><td><strong>{formatBytes(total)}</strong>{s.mine?.quota ? ` of ${formatBytes(s.mine.quota)} (your limit)` : ''}</td></tr>
            <tr><th>Your company</th><td>{formatBytes(s.company.used)}{s.company.quota ? ` of ${formatBytes(s.company.quota)}` : ''}</td></tr>
          </tbody>
        </table>
        {s.mine?.quota && <div className="bar" aria-label="Your storage used"><div style={{ width: `${Math.min(100, (s.mine.used / s.mine.quota) * 100)}%` }} /></div>}
        {s.company.quota && <div className="bar" aria-label="Company storage used"><div style={{ width: `${Math.min(100, (s.company.used / s.company.quota) * 100)}%` }} /></div>}
        {s.by_type?.length > 0 && <>
          <strong>By type</strong>
          <ul className="storage-types" aria-label="Storage by type">
            {s.by_type.map((t) => (
              <li key={t.type} aria-label={`${t.label}: ${formatBytes(t.size)} in ${t.count} file${t.count === 1 ? '' : 's'}`}>
                <span className="grow">{t.label}</span>
                <span className="storage-type-bar" aria-hidden="true"><span style={{ width: `${s.files ? Math.max(t.size ? 2 : 0, (t.size / s.files) * 100) : 0}%` }} /></span>
                <span className="muted small">{formatBytes(t.size)} · {t.count} file{t.count === 1 ? '' : 's'}</span>
              </li>
            ))}
          </ul>
        </>}
        <strong>Largest items</strong>
        {!s.largest.length ? <p className="muted">Nothing stored yet.</p> : (
          <ul className="storage-list" aria-label="Largest items">
            {s.largest.map((f) => (
              <li key={f.id}>
                <button type="button" className="link-btn grow ellipsis" title="Show it in Drive" onClick={() => { onClose(); navigate(f.trashed ? '/drive/trash' : f.parent_id ? `/drive/folder/${f.parent_id}` : '/drive'); }}>{f.name}</button>
                <span className="muted small">{formatBytes(f.size)}{f.versions_size > 0 && ` + ${formatBytes(f.versions_size)} in ${f.versions} older version${f.versions === 1 ? '' : 's'}`}{!!f.trashed && ' · in trash'}</span>
                {f.versions_size > 0 && <button type="button" className="btn small" onClick={act(() => del(`/files/${f.id}/versions`), (r) => `Freed ${formatBytes(r.freed)}`)}>Delete older versions</button>}
                {!f.trashed && <button type="button" className="icon-btn" aria-label={`Move ${f.name} to trash`} onClick={act(() => patch(`/files/${f.id}`, { trashed: true }), 'Moved to trash')}><Icon name="trash" size={16} /></button>}
              </li>
            ))}
          </ul>
        )}
        <Duplicates onChanged={() => { load(); onChanged(); }} onShow={(f) => { onClose(); navigate(f.folder ? `/drive/folder/${f.folder.id}` : '/drive'); }} />
        <EmptyFolders onChanged={() => { load(); onChanged(); }} onShow={(f) => { onClose(); navigate(`/drive/folder/${f.id}`); }} />
        <p className="muted small" style={{ margin: 0 }}>Older versions are kept so you can go back; deleting them can't be undone. Trash is emptied for good after your company's set time.</p>
      </div>
    </Modal>
  );
}

/** Folders of yours with no files in them (however deep): look at one, or move them all to the trash. */
function EmptyFolders({ onChanged, onShow }) {
  const toast = useToast();
  const [list, setList] = useState(null);
  const load = () => get('/files/empty-folders').then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  if (!list?.length) return null;
  const trash = async (ids) => {
    try { const r = await post('/files/empty-folders/trash', ids ? { ids } : {}); toast(r.trashed === 1 ? 'Moved 1 empty folder to the trash' : `Moved ${r.trashed} empty folders to the trash`); load(); onChanged(); }
    catch (e) { toast(e.message, 'error'); }
  };
  return (
    <>
      <div className="row"><strong className="grow">Empty folders ({list.length})</strong>{list.length > 1 && <button type="button" className="btn small" onClick={() => trash(null)}>Move all to trash</button>}</div>
      <ul className="storage-list" aria-label="Empty folders">
        {list.map((f) => (
          <li key={f.id}>
            <button type="button" className="link-btn grow ellipsis" title="Open it in Drive" onClick={() => onShow(f)}>{f.name}</button>
            <span className="muted small">in {f.where}{f.inside ? ` · ${f.inside === 1 ? '1 empty folder' : `${f.inside} empty folders`} inside` : ''}</span>
            <button type="button" className="icon-btn" aria-label={`Move ${f.name} to trash`} onClick={() => trash([f.id])}><Icon name="trash" size={18} /></button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Files with exactly the same content as another of yours: keep the newest, trash the rest. */
function Duplicates({ onChanged, onShow }) {
  const toast = useToast();
  const [d, setD] = useState(null); // null: not looked yet; 'busy'
  const look = () => { setD('busy'); get('/files/duplicates').then(setD).catch((e) => { toast(e.message, 'error'); setD(null); }); };
  const trash = async (files) => {
    try { for (const f of files) await patch(`/files/${f.id}`, { trashed: true }); toast(`Moved ${files.length} to trash`); onChanged(); look(); } catch (e) { toast(e.message, 'error'); }
  };
  if (!d) return <div><button type="button" className="btn small" onClick={look}>Find duplicate files</button></div>;
  if (d === 'busy') return <p className="muted small">Looking for files with the same content…</p>;
  return (
    <section className="stack-tight" aria-label="Duplicate files">
      <strong>Duplicate files {d.groups.length > 0 && <span className="muted small">· {formatBytes(d.wasted)} in extra copies</span>}</strong>
      {!d.groups.length ? <p className="muted small" style={{ margin: 0 }}>No duplicates: every file has different content.</p> : (
        <ul className="storage-list dup-list">
          {d.groups.map((g) => (
            <li key={g.files[0].id} className="dup-group">
              <div className="row"><span className="grow small"><strong>{g.files.length} copies</strong> of {formatBytes(g.size)}</span>
                <button type="button" className="btn small" onClick={() => trash(g.files.slice(1))}>Keep the newest, trash {g.files.length - 1}</button></div>
              <ul className="dup-files">
                {g.files.map((f, i) => (
                  <li key={f.id} className="row">
                    <button type="button" className="link-btn grow ellipsis" title="Show it in Drive" onClick={() => onShow(f)}>{f.name}</button>
                    <span className="muted small">{f.folder ? f.folder.name : 'My Drive'} · {formatDate(f.updated_at)}{i === 0 ? ' · newest' : ''}</span>
                    <button type="button" className="icon-btn" aria-label={`Move ${f.name} to trash`} onClick={() => trash([f])}><Icon name="trash" size={16} /></button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {d.incomplete && <p className="muted small" style={{ margin: 0 }}>There's a lot to compare: look again to check the rest.</p>}
    </section>
  );
}

/** Make a colleague the owner; you keep edit access. */
function TransferDialog({ file, onClose, onDone }) {
  const toast = useToast();
  const { user } = useAuth();
  const [people, setPeople] = useState(null);
  const [text, setText] = useState(''); // a name typed, or the address of the colleague picked
  const [error, setError] = useState('');
  useEffect(() => { get('/users/directory').then((l) => setPeople(l.filter((p) => p.id !== user.id))).catch(() => setPeople([])); }, [user.id]);
  const to = (people || []).find((p) => p.username.toLowerCase() === text.trim().toLowerCase())?.id || '';
  const submit = async (e) => {
    e.preventDefault();
    try {
      const r = await post(`/files/${file.id}/transfer`, { user_id: to });
      toast(`${people.find((p) => p.id === to)?.name} now owns “${file.name}”${r.items > 1 ? ` (${r.items} items)` : ''}. You can still edit it.`);
      onClose(); onDone();
    } catch (err) { setError(err.message); }
  };
  return (
    <Modal title="Transfer ownership" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted small" style={{ margin: 0 }}>The new owner decides who has “{file.name}”{file.kind === 'folder' ? ' and everything in it you own' : ''}, and it counts as theirs. You keep edit access.</p>
        <label className="field"><span>New owner</span>
          {/* a name typed (words in any order, accents aside) lists who it fits; picking one fills in their address */}
          <ColleagueInput people={people || []} value={text} onChange={(v) => { setText(v); setError(''); }} label="New owner" placeholder="A colleague’s name or email address" listId="transfer-people" required />
        </label>
        {text.trim() && !to && <p className="muted small" style={{ margin: 0 }}>Pick someone from the list (or type their whole address).</p>}
        {error && <p className="error">{error}</p>}
        <div className="row end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!to}>Transfer</button></div>
      </form>
    </Modal>
  );
}

/** One line of a file's activity, e.g. "Kim Park renamed it from Plan to Plan 2027" (in a folder's: "renamed “Plan”…"). */
function activityText(a, it = a.file ? `“${a.file.name}”` : 'it') { // in a folder's activity: which item inside it
  const who = a.user_name || (a.action === 'request' ? a.details?.from || 'Someone' : 'Someone');
  const d = a.details || {};
  switch (a.action) {
    case 'create': return `${who} created ${it}`;
    case 'upload': return `${who} uploaded ${it}`;
    case 'request': return `${who} sent ${it} through a file request`;
    case 'copy': return `${who} made ${it} as a copy of ${d.from}`;
    case 'edit': return `${who} edited ${it}`;
    case 'rename': return `${who} renamed ${it} from ${d.from} to ${d.to}`;
    case 'move': return d.to ? `${who} moved ${it} to ${d.to}` : `${who} moved ${it} to My Drive`;
    case 'trash': return `${who} moved ${it} to the trash`;
    case 'restore': return `${who} restored ${it} from the trash`;
    case 'transfer': return `${who} made ${d.to} the owner`;
    case 'version': return `${who} brought back ${d.label ? `the version “${d.label}”` : `the version from ${new Date(d.saved_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`}`;
    case 'share': return [d.added?.length && `${who} shared ${it} with ${d.added.join(', ')}`, d.removed?.length && `${d.added?.length ? 'and' : who} stopped sharing ${it} with ${d.removed.join(', ')}`].filter(Boolean).join(' ') || `${who} changed who has ${it}`;
    case 'remind': return `${who} reminded ${(d.to || []).join(', ') || 'someone'} to look at ${it}${d.note ? `: “${d.note}”` : ''}${d.auto ? ` (automatically, after ${d.days === 1 ? 'a day' : `${d.days || 3} days`})` : ''}`;
    case 'lock': return `${who} locked ${it}`;
    case 'unlock': return `${who} unlocked ${it}`;
    case 'approval': return 'any_one' in d ? (d.any_one ? `${who} now needs only one approval of ${it}` : `${who} now needs everyone to approve ${it}`) : d.taken_off ? `${who} no longer asks ${d.taken_off} to approve ${it}` : d.passed ? `${who} passed the approval of ${it} on to ${d.passed}` : d.asked ? `${who} asked ${d.asked.join(', ')} to approve ${it}` : d.reminded ? `${who} reminded ${d.reminded.join(', ')} to approve ${it}` : 'due' in d ? (d.due ? `${who} now needs ${it} approved by ${new Date(`${d.due}T12:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}` : `${who} no longer needs ${it} approved by a set day`) : `${who} ${d.decision === 'approved' ? 'approved' : 'rejected'} ${it}${d.comment ? `: “${d.comment}”` : ''}`;
    default: return `${who}: ${a.action}`;
  }
}

/** "1,240 words · 6 min read" for a document in Details. */
function DocLength({ fileId }) {
  const [c, setC] = useState(null);
  useEffect(() => { get(`/files/${fileId}/length`).then(setC).catch(() => setC(false)); }, [fileId]);
  if (c === null) return '…';
  if (!c) return '—';
  return `${c.words.toLocaleString('en-GB')} ${c.words === 1 ? 'word' : 'words'}${c.minutes ? ` · ${c.minutes} min read` : ''}`;
}

const ITEM_LINK = { doc: (id) => `/docs/${id}`, sheet: (id) => `/sheets/${id}`, slides: (id) => `/slides/${id}`, folder: (id) => `/drive/folder/${id}` };
const ITEM = '\u0001'; // stands for the item's name while a line is put together

/** One line of activity, the item's name (when it says which) opening it. */
function ActivityLine({ a, onOpen }) {
  const navigate = useNavigate();
  if (!a.file) return activityText(a);
  const [before, after] = activityText(a, ITEM).split(ITEM);
  return <>{before}<button type="button" className="link-btn" title={`Open ${a.file.name}`}
    onClick={() => { onOpen?.(); navigate(ITEM_LINK[a.file.kind]?.(a.file.id) || `/drive?preview=${a.file.id}`); }}>“{a.file.name}”</button>{after}</>;
}

/** Drive → Activity: what others did lately to files you can open, by day, newest first; Show older pages back. */
const ACTIVITY_KINDS = [['', 'Any change'], ['new', 'Made or added'], ['edit', 'Edited'], ['share', 'Shared'], ['move', 'Moved, renamed or trashed'], ['other', 'Locked or approvals']];
function RecentActivity() {
  const [list, setList] = useState(null);
  // What's new is what came after you last looked before opening this; opening it counts as looking.
  const [since, setSince] = useState(undefined);
  useEffect(() => { get('/files/activity/seen').then((r) => { setSince(r.seen_at || 0); post('/files/activity/seen').catch(() => {}); }).catch(() => setSince(0)); }, []);
  useEffect(() => { if (since !== undefined && list) post('/files/activity/seen').catch(() => {}); }, [list]); // eslint-disable-line react-hooks/exhaustive-deps -- seeing more while it's open counts too
  const [more, setMore] = useState(false);
  const [kind, setKind] = useState('');
  const [people, setPeople] = useState([]);
  useEffect(() => { get('/users/directory').then(setPeople).catch(() => {}); }, []);
  // Who: a name typed lists the colleagues it fits; picking one shows only what they did. Empty is anyone.
  const [who, setWho] = useState('');
  const by = people.find((p) => p.username.toLowerCase() === who.trim().toLowerCase())?.id || '';
  const qs = `${by ? `&by=${by}` : ''}${kind ? `&kind=${kind}` : ''}`;
  const load = useCallback(() => get(`/files/activity/recent?${qs.slice(1)}`).then((l) => { setList(l); setMore(l.length >= 100); }).catch(() => setList([])), [qs]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLive((m) => { if (m.type === 'files-changed' || m.type === 'content-changed' || m.type === 'live-connected') load(); }), [load]);
  const older = async () => { const l = await get(`/files/activity/recent?before=${list.at(-1).id}${qs}`).catch(() => []); setList([...list, ...l]); setMore(l.length >= 100); };
  const filters = (
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      <span className="activity-who"><ColleagueInput people={people} value={who} onChange={setWho} label="Who" placeholder="Anyone" listId="activity-who" /></span>
      {who.trim() && <button type="button" className="link-btn small" onClick={() => setWho('')}>× Anyone</button>}
      <select aria-label="What" value={kind} onChange={(e) => setKind(e.target.value)}>
        {ACTIVITY_KINDS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    </div>
  );
  if (!list) return <p className="muted">Loading…</p>;
  if (!list.length) return <div className="stack">{filters}<p className="muted">{by || kind ? 'Nothing like that in the last 30 days.' : 'Nothing new from others in the last 30 days on files you can open.'}</p></div>;
  const days = [];
  for (const a of list) {
    const day = new Date(a.at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
    if (days.at(-1)?.day !== day) days.push({ day, items: [] });
    days.at(-1).items.push(a);
  }
  return (
    <div className="stack drive-activity">
      <p className="muted small" style={{ margin: 0 }}>What others did in the last 30 days to files you can open.</p>
      {filters}
      {days.map((d) => (
        <section key={d.day} aria-label={d.day}>
          <h3 className="small muted">{d.day}</h3>
          <ul className="file-activity">
            {d.items.map((a) => <li key={a.id} className={since !== undefined && a.at > since ? 'new' : undefined}>{since !== undefined && a.at > since && <span className="comment-new-tag">New</span>} <span><ActivityLine a={a} /></span> <span className="muted small">{new Date(a.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span></li>)}
          </ul>
        </section>
      ))}
      {more && <button type="button" className="link-btn small" style={{ alignSelf: 'start' }} onClick={older}>Show older</button>}
    </div>
  );
}

/** What happened to a file, or in a folder (to it and what's inside, each item's name opening it), newest first. */
function Activity({ fileId, onOpen }) {
  const [list, setList] = useState(null);
  const [all, setAll] = useState(false);
  const [more, setMore] = useState(false); // a full page came back, so there may be older ones
  useEffect(() => { get(`/files/${fileId}/activity`).then((l) => { setList(l); setMore(l.length >= 100); }).catch(() => setList([])); }, [fileId]);
  const older = async () => {
    const l = await get(`/files/${fileId}/activity?before=${list.at(-1).id}`).catch(() => []);
    setList([...list, ...l]); setMore(l.length >= 100);
  };
  if (!list?.length) return null;
  const shown = all ? list : list.slice(0, 5);
  return (
    <div className="stack" style={{ gap: 4 }}>
      <span className="muted small">Activity</span>
      <ul className="file-activity" aria-label="Activity">
        {shown.map((a) => (
          <li key={a.id}><span><ActivityLine a={a} onOpen={onOpen} /></span> <span className="muted small" title={new Date(a.at).toLocaleString()}>{new Date(a.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></li>
        ))}
      </ul>
      <div className="row" style={{ gap: 12 }}>
        {list.length > 5 && <button type="button" className="link-btn small" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${list.length}`}</button>}
        {all && more && <button type="button" className="link-btn small" onClick={older}>Show older</button>}
      </div>
    </div>
  );
}

function VersionsDialog({ file, onClose, onChanged }) {
  const toast = useToast();
  const [list, setList] = useState(null);
  const [current, setCurrent] = useState(file);
  const [confirm, setConfirm] = useState(null);
  const canEdit = file.role === 'owner' || file.role === 'editor';
  const [comparing, setComparing] = useState(null); // a version compared with now
  const comparable = file.kind === 'file' && !viewOnly(file) && (previewKind(file.name) === 'code' || previewKind(file.name) === 'table' || /\.(txt|md|markdown|log)$/i.test(file.name));
  const load = useCallback(() => {
    get(`/files/${file.id}/versions`).then(setList).catch((e) => toast(e.message, 'error'));
    get(`/files/${file.id}`).then(setCurrent).catch(() => {});
  }, [file.id, toast]);
  useEffect(load, [load]);
  const when = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  async function restore(v) {
    try { await post(`/files/${file.id}/versions/${v.id}/restore`); toast(`Restored the version from ${when(v.saved_at)}`); setComparing(null); load(); onChanged?.(); }
    catch (e) { toast(e.message, 'error'); }
    setConfirm(null);
  }
  async function remove(v) {
    try { await del(`/files/${file.id}/versions/${v.id}`); toast('Version deleted'); load(); onChanged?.(); }
    catch (e) { toast(e.message, 'error'); }
    setConfirm(null);
  }

  if (confirm) {
    const v = confirm.version;
    return confirm.kind === 'restore'
      ? <ConfirmModal title="Restore this version?" danger={false} confirm="Restore" onClose={() => setConfirm(null)} onConfirm={() => restore(v)}
          message={`${file.name} goes back to how it was on ${when(v.saved_at)}. What's there now is kept in the history, so you can switch back.`} />
      : <ConfirmModal title="Delete this version?" confirm="Delete" onClose={() => setConfirm(null)} onConfirm={() => remove(v)}
          message={`The version from ${when(v.saved_at)} is deleted for good${v.size ? `, freeing ${formatBytes(v.size)}` : ''}.`} />;
  }
  const binary = file.kind === 'file';
  if (comparing) return (
    <Modal wide title={`Version history: ${file.name}`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      <VersionDiff fileId={file.id} name={file.name} version={comparing} versions={list || []} when={when} onBack={() => setComparing(null)}
        onRestore={canEdit && !file.locked_at ? () => setConfirm({ kind: 'restore', version: comparing }) : null} />
    </Modal>
  );
  return (
    <Modal title={`Version history: ${file.name}`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      <p className="muted small">{binary ? 'Each time someone uploads a new version, the previous one is kept here.'
        : 'A version is kept from each editing session (when someone else starts editing, or after a 10-minute pause).'} The most recent 50 are kept (named versions, from the editor's Version history, are kept for good), and they count towards your company's storage.</p>
      <ul className="version-list" aria-label="Versions">
        <li className="current">
          <div className="grow"><strong>Current version</strong><span className="muted small">{when(current.updated_at)}{current.updated_by_name ? ` · ${current.updated_by_name}` : ''}{binary ? ` · ${formatBytes(current.size)}` : ''}</span></div>
        </li>
        {list === null && <li className="muted">Loading…</li>}
        {list?.length === 0 && <li className="muted small">No earlier versions yet.</li>}
        {list?.map((v) => (
          <li key={v.id}>
            <div className="grow"><strong>{v.label ? `${v.label} · ` : ''}{when(v.saved_at)}</strong>
              <span className="muted small">{v.saved_by_name || 'Someone'}{binary ? ` · ${formatBytes(v.size)}` : ''}{v.name !== current.name ? ` · named “${v.name}”` : ''}</span></div>
            {binary && <a className="icon-btn" href={`/api/files/${file.id}/versions/${v.id}/raw?download`} aria-label={`Download the version from ${when(v.saved_at)}`} title="Download"><Icon name="download" size={18} /></a>}
            {comparable && <button type="button" className="btn small" onClick={() => setComparing(v)} aria-label={`Compare the version from ${when(v.saved_at)} with now`}>Compare</button>}
            {canEdit && <button type="button" className="btn small" onClick={() => setConfirm({ kind: 'restore', version: v })} aria-label={`Restore the version from ${when(v.saved_at)}`}>Restore</button>}
            {file.role === 'owner' && <button type="button" className="icon-btn" onClick={() => setConfirm({ kind: 'delete', version: v })} aria-label={`Delete the version from ${when(v.saved_at)}`} title="Delete"><Icon name="trash" size={18} /></button>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** Where a search matched inside a file: the server marks the matching words with \u0001 … \u0002. */
function MatchText({ text }) {
  const parts = String(text).split(/(\u0001[^\u0002]*\u0002)/);
  return (
    <span className="match small muted">
      {parts.map((p, i) => (p.startsWith('\u0001') ? <mark key={i}>{p.slice(1, -1)}</mark> : p))}
    </span>
  );
}

/** Rename several at once: find and replace in the names, text before and after, with a preview of every new name. */
function RenameMany({ files, onClose, onDone }) {
  const toast = useToast();
  const [r, setR] = useState({ find: '', replace: '', match_case: false, prefix: '', suffix: '', base: '', number: false, start: 1 });
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const ids = files.map((f) => f.id);
  const any = r.find || r.prefix || r.suffix || r.base.trim() || r.number;
  useEffect(() => {
    if (!any) { setPreview(null); return undefined; }
    let live = true;
    const t = setTimeout(() => post('/files/rename-many', { ids, ...r, preview: true }).then((x) => { if (live) setPreview(x); }).catch(() => {}), 250);
    return () => { live = false; clearTimeout(t); };
  }, [r]); // eslint-disable-line react-hooks/exhaustive-deps
  const changing = (preview || []).filter((x) => x.to && !x.same);
  const go = async () => {
    setBusy(true);
    try { const out = await post('/files/rename-many', { ids, ...r }); onDone(out.filter((x) => x.to && !x.same)); }
    catch (e) { toast(e.message, 'error'); setBusy(false); }
  };
  const set = (k) => (e) => setR({ ...r, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Modal wide title={`Rename ${files.length} items`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={busy || !changing.length} onClick={go}>{changing.length ? `Rename ${changing.length}` : 'Rename'}</button></>}>
      <div className="stack">
        <div className="row wrap" style={{ gap: 12 }}>
          <label className="field grow"><span>Find</span><input value={r.find} onChange={set('find')} autoFocus /></label>
          <label className="field grow"><span>Replace with</span><input value={r.replace} onChange={set('replace')} disabled={!r.find} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={r.match_case} onChange={set('match_case')} disabled={!r.find} /> Match case</label>
        <div className="row wrap" style={{ gap: 12 }}>
          <label className="field grow"><span>Add before</span><input value={r.prefix} onChange={set('prefix')} placeholder="2026 " /></label>
          <label className="field grow"><span>Add after</span><input value={r.suffix} onChange={set('suffix')} placeholder=" (final)" /></label>
        </div>
        <div className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }}>
          <label className="field grow"><span>New name for all (optional)</span><input value={r.base} onChange={set('base')} placeholder="Holiday" /></label>
          <label className="check"><input type="checkbox" checked={r.number} onChange={set('number')} /> Number them</label>
          {r.number && <label className="field" style={{ width: 110, flex: 'none' }}><span>Start at</span><input type="number" min="0" value={r.start} onChange={(e) => setR({ ...r, start: Number(e.target.value) || 0 })} /></label>}
        </div>
        <p className="muted small" style={{ margin: 0 }}>Text added after, and numbers, go before a file's extension (report.pdf → report (final).pdf). Numbers follow the names' order (img2 before img10), with the same number of digits. A name that's taken in the same folder gets a number.</p>
        <table className="files rename-preview" aria-label="New names">
          <thead><tr><th>Now</th><th>Becomes</th></tr></thead>
          <tbody>
            {(preview || files.map((f) => ({ id: f.id, from: f.name, to: f.name, same: true }))).map((x) => (
              <tr key={x.id}><td className="ellipsis">{x.from ?? files.find((f) => f.id === x.id)?.name}</td>
                <td className={x.error ? 'error small' : x.same ? 'muted' : ''}>{x.error || (x.same ? 'unchanged' : x.to)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}


const NO_LIMITS = { accept: [], max_mb: '', note: '' };

/** A file request's limits: kinds of file (none ticked: any), MB per file (empty: any), a note shown to the people sending. */
function RequestLimits({ value, onChange }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  return (
    <fieldset className="request-limits stack">
      <legend>What it takes</legend>
      <div className="row wrap" role="group" aria-label="Kinds of file">
        {REQUEST_KINDS.map(([k, label]) => (
          <label key={k} className="check"><input type="checkbox" checked={value.accept.includes(k)} onChange={(e) => set('accept', e.target.checked ? [...value.accept, k] : value.accept.filter((x) => x !== k))} /> {label}</label>
        ))}
      </div>
      <span className="muted small">{value.accept.length ? requestSummary({ accept: value.accept }) : 'None ticked: any kind of file.'}</span>
      <label className="field"><span>Largest file (MB, empty for any size)</span>
        <input type="number" min="1" step="1" inputMode="numeric" value={value.max_mb} onChange={(e) => set('max_mb', e.target.value.replace(/[^0-9]/g, ''))} /></label>
      <label className="field"><span>A note for the people sending (shown on the page)</span>
        <textarea rows={2} maxLength={500} value={value.note} placeholder="Your receipts for October, as PDFs or photos, please." onChange={(e) => set('note', e.target.value)} /></label>
    </fieldset>
  );
}

function RequestLimitsModal({ link, onClose, onSaved }) {
  const toast = useToast();
  const [value, setValue] = useState({ accept: link.accept || [], max_mb: link.max_mb ? String(link.max_mb) : '', note: link.note || '' });
  const save = async () => {
    try { onSaved(await patch(`/links/${link.id}`, { accept: value.accept, max_mb: value.max_mb ? Number(value.max_mb) : null, note: value.note })); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title="What the file request takes" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" onClick={save}>Save</button></>}>
      <RequestLimits value={value} onChange={setValue} />
      <p className="muted small">The link stays the same. Files already sent stay where they are.</p>
    </Modal>
  );
}

/** Drive without a connection: the files kept on this device (opened here lately), which open and can be edited offline. */
/** A new presentation's first slide, as Drive makes one (a title and a subtitle to fill in), for one started offline. */
function firstSlide() {
  const k = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return { id: k(), items: [
    { id: k(), type: 'text', role: 'title', x: 8, y: 30, w: 84, h: 20, text: '', size: 44, bold: true, align: 'center' },
    { id: k(), type: 'text', role: 'subtitle', x: 15, y: 54, w: 70, h: 12, text: '', size: 24, align: 'center' },
  ] };
}

function OnThisDevice({ list, onChanged }) {
  const toast = useToast();
  const path = { doc: 'docs', sheet: 'sheets', slides: 'slides' };
  const icon = { doc: 'doc', sheet: 'sheet', slides: 'slides' };
  const [renaming, setRenaming] = useState(null);
  const [removing, setRemoving] = useState(null);
  // Taking a file off this device: it opens from the server again when connected (asked first if it has unsent changes).
  const remove = async (k) => { setRemoving(null); await forgetDoc(k.id); toast(`“${k.file.name}” is no longer kept on this device`); onChanged(); };
  return (
    <section className="stack on-this-device" aria-label="Files on this device">
      <div className="banner warn">You're offline. These files are kept on this device: they open and you can edit them; your changes go in when the connection is back.</div>
      {!list.length ? <p className="muted">Nothing is kept on this device yet: files you open while connected are kept for next time.</p> : (
        <ul className="plain-list">
          {list.map((k) => {
            const { id, file, at, dirty } = k;
            return (
              <li key={id} className="row" style={{ gap: 8, padding: '6px 0' }}>
                <Icon name={icon[file.kind] || 'file'} size={18} />
                <a href={`/${path[file.kind] || 'docs'}/${id}`} className="grow">{file.name}</a>
                {dirty && <span className="pill warn" title="Changes made offline, sent when the connection is back">Not sent yet</span>}
                <span className="muted small">Opened {formatDate(at)}</span>
                <Menu trigger={(p) => <button type="button" className="icon-btn" aria-label={`More for ${file.name}`} {...p}><Icon name="more" size={18} /></button>} items={[
                  ...(file.role === 'owner' || file.role === 'editor' ? [{ label: 'Rename…', icon: 'edit', onClick: () => setRenaming(k) }] : []),
                  { label: 'Remove from this device', icon: 'trash', onClick: () => (dirty ? setRemoving(k) : remove(k)) },
                ]} />
              </li>
            );
          })}
        </ul>
      )}
      {renaming && <PromptModal title="Rename" label="Name" initial={renaming.file.name} confirm="Rename" onClose={() => setRenaming(null)}
        onSubmit={async (name) => { await renameFile(renaming.file, name); setRenaming(null); toast(`Renamed on this device: “${name}” when the connection is back`); onChanged(); }} />}
      {removing && <ConfirmModal title="Remove from this device?" confirm="Remove" danger
        message={`“${removing.file.name}” has changes made offline that haven't been sent yet. Removing it loses them.`}
        onConfirm={() => remove(removing)} onClose={() => setRemoving(null)} />}
    </section>
  );
}
