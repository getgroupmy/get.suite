// Ctrl+/ (⌘/ on a Mac), or "?" where it isn't something you'd type, lists the keyboard shortcuts,
// the current app's first.
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Modal } from './ui.jsx';
import { useAuth } from '../App.jsx';
import { GO_TO, goReader, notAShortcut } from './goto.js';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const mod = MAC ? '⌘' : 'Ctrl';
const alt = MAC ? '⌥' : 'Alt';

/** Shortcuts by app: [keys, what it does]. Keys are joined with + ; "/" separates alternatives. */
export const SHORTCUTS = {
  docs: { title: 'Docs', keys: [
    [`${mod}+B / ${mod}+I / ${mod}+U`, 'Bold, italic, underline'],
    [`${mod}+Z`, 'Undo your last change'], [`${mod}+Y / ${mod}+Shift+Z`, 'Redo'],
    [`${mod}+F`, 'Find in the document'], [`${mod}+H`, 'Find and replace'],
    [`${mod}+${alt}+M`, 'Comment on the selected text'],
    [`${mod}+Enter`, 'Page break'],
    [`${mod}+Shift+L / E / R`, 'Align left, centre, right'],
    ['Tab / Shift+Tab', 'Next or previous table cell'],
    [`${mod}+Shift+C`, 'Word count'], [`${mod}+Shift+F`, 'Focus mode on or off (Esc leaves it too)'],
  ] },
  sheets: { title: 'Sheets', keys: [
    ['Arrow keys', 'Move between cells'], ['Shift+arrows', 'Select a range'], [`${mod}+arrows`, 'Jump to the edge of the data'], [`${mod}+Home / ${mod}+End`, 'First cell, or the last with something in it'], ['Page Up / Page Down', 'A screen up or down'], [`${mod}+A`, 'Select everything'],
    ['Enter / F2', 'Edit the cell'], ['Typing', 'Replace the cell'], ['Tab / Shift+Tab', 'Next or previous cell'], ['Delete', 'Clear the selected cells'],
    [`${mod}+C / ${mod}+X / ${mod}+V`, 'Copy, cut, paste (formulas move with the cells)'],
    [`${mod}+B / ${mod}+I / ${mod}+U`, 'Bold, italic, underline'],
    [`${mod}+Z`, 'Undo your last change'], [`${mod}+Y / ${mod}+Shift+Z`, 'Redo'],
    [`${mod}+F / ${mod}+H`, 'Find, or find and replace'], [`${alt}+Shift+5`, 'Strikethrough'],
    ['Typing a formula', 'Suggests functions: arrows, then Tab or Enter'],
    [`${mod}+${alt}+M`, 'Comment on the cell'], ['Shift+F10', 'Menu: insert or delete rows and columns, sort, freeze'],
    [`${mod}+Page Down / ${mod}+Page Up`, 'Next or previous sheet (also with Shift)'],
  ] },
  slides: { title: 'Slides', keys: [
    ['Arrow keys', 'Nudge the selected item (Shift: further)'], ['Enter', 'Type in the selected text box'], ['Delete', 'Remove the selected item'],
    ['Escape', 'Deselect'], ['Page Up / Page Down', 'Previous or next slide'],
    [`${mod}+Z`, 'Undo your last change'], [`${mod}+Y / ${mod}+Shift+Z`, 'Redo'],
    ['While presenting: arrows, space, click', 'Next or previous slide'], ['While presenting: N', 'Show or hide your notes'], ['While presenting: Escape', 'End the presentation'],
  ] },
  mail: { title: 'Mail', keys: [
    ['C', 'Write a new message'], ['/', 'Search mail'], ['J / K', 'Older or newer message'], ['U', 'Back to the list'],
    ['R / A / F', 'Reply, reply all, forward'], ['E', 'Archive'], ['#', 'Delete'], ['S', 'Star or unstar'], ['Shift+U', 'Mark unread'], ['V', 'Move to a folder'], ['L', 'Put a label on'],
    [`${mod}+K`, 'Add a link while writing'], [`${mod}+] / ${mod}+[`, 'Indent or outdent'],
    [`${mod}+B / ${mod}+I / ${mod}+U`, 'Bold, italic, underline'],
  ] },
  calendar: { title: 'Calendar', keys: [
    ['T', 'Today'], ['D / W / M / Y / A', 'Day, week, month, year or schedule view'], ['J / N, K / P', 'Next or previous day, week, month…'], ['C', 'New event'],
    ['← / →', 'Previous or next week or day'], ['Escape', 'Cancel a drag'],
  ] },
  chat: { title: 'Chat', keys: [
    [`${mod}+K`, 'Jump to a conversation or person'], ['Enter', 'Send'], ['Shift+Enter', 'New line'], ['↑ (in an empty message box)', 'Change your last message'],
    [`${alt}+↑ / ${alt}+↓`, 'Previous or next conversation'], [`${alt}+Shift+↑ / ${alt}+Shift+↓`, 'Previous or next unread conversation'],
    ['Shift+Escape', 'Mark all conversations as read'],
  ] },
  drive: { title: 'Drive', keys: [
    ['↑ / ↓ (or J / K)', 'Next or previous file'], ['Home / End', 'First or last file'], ['Enter', 'Open it'], ['Space / X', 'Tick it (to act on several)'],
    ['S', 'Star or unstar'], ['F2', 'Rename'], ['Delete / #', 'Move to trash (with Undo)'], ['U', 'Up to the folder it’s in'],
  ] },
  meet: { title: 'Meet (in a meeting)', keys: [
    [`${mod}+D`, 'Microphone on or off'], [`${mod}+E`, 'Camera on or off'], ['Space (held, while muted)', 'Talk; let go to be muted again'], [`${mod}+${alt}+H`, 'Raise or lower your hand'],
  ] },
  notes: { title: 'Notes', keys: [
    ['J / K', 'Next or previous note'], ['Enter', 'Open it'], ['F', 'Pin or unpin'], ['E', 'Archive (or unarchive)'], ['#', 'Delete it (with Undo)'], ['C', 'Take a new note'],
  ] },
  contacts: { title: 'Contacts', keys: [
    ['J / K', 'Next or previous person'], ['Enter / O', 'Open (edit a contact, or a colleague’s card)'], ['S', 'Star or unstar'], ['#', 'Delete (it goes to Trash)'], ['C', 'New contact'],
  ] },
  tasks: { title: 'Tasks', keys: [
    ['J / K', 'Next or previous task'], ['Enter / O', 'Open the task'], ['X', 'Tick it off'], ['S', 'Mark important, or not'], ['#', 'Delete it (with Undo)'], ['N', 'Add a task'], ['T', 'Start or stop your timer on it'], ['C', 'Comment on it'], ['Z', 'Snooze it until tomorrow (or wake it)'],
  ] },
  all: { title: 'Everywhere', keys: [[`${mod}+/`, 'This list (or ? outside a text field)'], ['Escape', 'Close a dialog or menu'], ['/', 'Search everything (in Mail: search mail)'],
    ...GO_TO.map(([k, , name]) => [`G then ${k.toUpperCase()}`, `Go to ${name}`])] },
};

const appOf = (path) => (/^\/docs\//.test(path) ? 'docs' : /^\/sheets\//.test(path) ? 'sheets' : /^\/slides\//.test(path) ? 'slides'
  : /^\/mail/.test(path) ? 'mail' : /^\/calendar/.test(path) ? 'calendar' : /^\/chat/.test(path) ? 'chat' : /^\/tasks/.test(path) ? 'tasks' : /^\/drive/.test(path) ? 'drive' : /^\/notes/.test(path) ? 'notes' : /^\/contacts/.test(path) ? 'contacts' : /^\/meet\//.test(path) ? 'meet' : null);

export function ShortcutsHelp() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth() || {};
  const keysOn = user?.keys !== false; // Settings → Keyboard shortcuts
  const [open, setOpen] = useState(false);
  // G then a letter: go to an app. Read before the apps' own keys (capture), so G then C isn't also Mail's C.
  const read = useRef(goReader());
  useEffect(() => {
    if (!keysOn) return undefined;
    const onKey = (e) => {
      if (notAShortcut(e) || document.querySelector('.modal-backdrop, [role=menu]')) return;
      const r = read.current(e.key, Date.now());
      if (!r) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (r.to) navigate(r.to);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [keysOn, navigate]);
  useEffect(() => {
    const onKey = (e) => {
      const combo = (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '/' || e.code === 'Slash');
      const question = e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (!combo && !(question && keysOn)) return;
      const t = e.target;
      // "?" is typed in text fields and spreadsheet cells; Ctrl+/ works there too.
      if (question && t.closest?.('input, textarea, select, [contenteditable="true"], .grid-wrap')) return;
      if (document.querySelector('.modal-backdrop')) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysOn]);
  if (!open) return null;
  const here = appOf(pathname);
  const order = [here, ...Object.keys(SHORTCUTS).filter((k) => k !== here && k !== 'all'), 'all'].filter(Boolean);
  return (
    <Modal title="Keyboard shortcuts" wide scrollLabel="The shortcuts" onClose={() => setOpen(false)}>
      <div className="shortcuts">
        {order.map((k) => (
          <section key={k}>
            <h3>{SHORTCUTS[k].title}</h3>
            <dl>{SHORTCUTS[k].keys.map(([keys, what]) => (
              <div key={keys} className="row"><dt>{keys.split(' / ').map((alt1, i) => <span key={i}>{i > 0 && <span className="muted"> or </span>}{alt1.split('+').map((key, j) => <span key={j}>{j > 0 && '+'}<kbd>{key}</kbd></span>)}</span>)}</dt><dd>{what}</dd></div>
            ))}</dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
