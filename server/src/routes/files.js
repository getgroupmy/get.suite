import { keepApproved } from '../approvalkeep.js';
import { storageByType } from '../drivetypes.js';
import { jsonFromDoc, jsonFromSheetDoc, jsonFromDeckDoc } from '../collabdoc.js';
import { placeOfMatch, lineOfMatch } from '../matchplace.js';
import { movedAnchors } from '../lineanchors.js';
import { lineChanges } from '../linehistory.js';
import { headingsOfDoc } from '../office/anchors.js';
import { mediaShowingIn, keepMediaShowing } from '../mediahome.js';
import { prefsOf } from './docprefs.js';
import * as Y from 'yjs';
import { announceFileState } from '../chatgone.js';
import { withoutSuggestions } from '../office/suggestions.js';
import { combine, extract, parsePages, pageCount, typeOf, stamp, organize, MAX_PAGES as MAX_PDF_PAGES } from '../pdftools.js';
import { filesFor, fileRulesStop } from '../dlp.js';
import crypto from 'node:crypto';
import { sync as syncShares, setFileGroups, groupsOf } from '../groups.js';
import { MAX_SHARE_DAYS } from '../shareexpiry.js';
import { recordActivity, activityOf, folderActivityOf, recentActivityFor, ACTIVITY_KINDS } from '../fileactivity.js';
import { isWatching, setWatching } from '../filewatch.js';
import { notify as bell } from '../notifications.js';
import express, { Router } from 'express';
import { audit } from '../audit.js';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { q, tx, FILES_DIR, TMP_DIR, fold } from '../db.js';
import { contentMatches, indexSoon, docText, textOf } from '../search.js';
import { countText, readingMinutes } from '../wordcount.js';
import { readSetup, withHeadingNumbers } from '../pagesetup.js';
import { suggestedFor } from '../suggested.js';
import JSZip from 'jszip';
import { uid, now, str, bad, forbidden, notFound, HttpError, mimeFor, isInlineSafe } from '../util.js';
import { keepIfHeld, onHold } from '../hold.js';
import { newCommentCounts } from './comments.js';
import { roleFor, atLeast, audienceFor, subtreeIds, mayTakeAway, accessRequestsFor } from '../access.js';
import { sendTo } from '../hub.js';
import { canReach, checkQuota, orgStorageUsed, userStorageUsed } from '../tenancy.js';
import { sheetCopyFor } from '../sheetcopy.js';
import { recheckSoon, resetRoom, CO_EDITED, saveNow, changeSheet, changeDeck, changeDocument, appendToDocument, replaceInDocument, suggestionsOf, resolveSuggestions, describeSuggestion, suggestionsWaitingFor } from '../collab.js';
import { tabOf, tabContentCopy, withTabAdded, fixPlaceLinks } from '../doctabcopy.js';
import { docFromText } from '../doctext.js';
import { appendRows, setCells } from '../sheetrows.js';
import { deckFromOutline } from '../decktext.js';
import { docFromWord, wordFromDoc, watermarkOfWord, layoutOfWord, pageOfWord } from '../office/word.js';
import { sheetFromExcel, excelFromSheet, commentsOfBook } from '../office/excel.js';
import { deckFromPowerPoint, powerPointFromDeck, commentsOfDeck } from '../office/powerpoint.js';
import { officePreview, officeKind, MAX_PREVIEW } from '../office/preview.js';
import { odtFromDoc, docFromOdt, ODT_MIME, pageOfOdt } from '../office/odt.js';
import { deckFromDoc, docFromDeck } from '../office/docslides.js';
import { odsFromSheet, sheetFromOds, commentsOfOds, ODS_MIME } from '../office/ods.js';
import { odpFromDeck, deckFromOdp, commentsOfOdpDeck, ODP_MIME } from '../office/odp.js';
import { cellHistory } from '../office/cellhistory.js';
import { epubFromDoc, htmlFromDoc, emailHtmlFromDoc, textFromDoc, EPUB_MIME } from '../office/epub.js';
import { importCalendar, splitCalendar } from '../calimport.js';
import { parseIcsEvent, zoneOrUtc } from '../ics.js';
import { TEXT_EXT_RE, TEXT_EXTS, TEXT_NAMES } from '../textexts.js';
import { diffLines } from '../textdiff.js';
import { sheetFromRows, sheetFromTables, tablesIn, MAX_ROWS as TABLE_MAX_ROWS, MAX_COLS as TABLE_MAX_COLS } from '../office/tablesheet.js';
import { textFromDeck } from '../office/slidetext.js';
import { docFromTextFile, docFromWebPage, sheetFromDelimited } from '../office/plainimport.js';
import { rtfFromDoc, docFromRtf } from '../office/rtf.js';
import { pdfFromDoc } from '../office/pdfdoc.js';
import { pdfFromDeck, notesPdfFromDeck } from '../office/slidepdf.js';
import { pdfFromSheet } from '../office/sheetpdf.js';
import { delimitedFromSheet, sheetReadingText, formulaResults, cellsWithValuesFrom, sheetTable } from '../office/sheetvalues.js';
import { emlView } from '../mail/emlview.js';
import { zipEntries, extractZip } from '../zipfiles.js';
import { markdownFromDoc, docFromMarkdown } from '../office/markdown.js';
import { parseCsv, contactsFromFile } from '../contactfiles.js';
import { brokenProtections } from '../sheetprotect.js';
import { renamed, byName } from '../bulkrename.js';

// Office files that open as Docs, Sheets and Slides (and download back in the same format).
const OFFICE = {
  docx: { kind: 'doc', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xlsx: { kind: 'sheet', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  pptx: { kind: 'slides', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  odt: { kind: 'doc', mime: ODT_MIME },
  ods: { kind: 'sheet', mime: ODS_MIME },
  odp: { kind: 'slides', mime: ODP_MIME },
  md: { kind: 'doc', mime: 'text/markdown; charset=utf-8' },
  markdown: { kind: 'doc', mime: 'text/markdown; charset=utf-8' },
  txt: { kind: 'doc', mime: 'text/plain; charset=utf-8' },
  html: { kind: 'doc', mime: 'text/html; charset=utf-8' },
  htm: { kind: 'doc', mime: 'text/html; charset=utf-8' },
  csv: { kind: 'sheet', mime: 'text/csv; charset=utf-8' },
  tsv: { kind: 'sheet', mime: 'text/tab-separated-values; charset=utf-8' },
  rtf: { kind: 'doc', mime: 'application/rtf' },
};
const EXPORT_AS = { doc: 'docx', sheet: 'xlsx', slides: 'pptx' };
const MAX_CONVERT = 50 * 1024 * 1024;
const officeType = (name) => OFFICE[(/\.([a-z]+)$/i.exec(name || '') || [])[1]?.toLowerCase()] ? (/\.([a-z]+)$/i.exec(name)[1].toLowerCase()) : null;

// Company templates: documents, spreadsheets and presentations an admin has marked for everyone in the company to start from.
if (!q('PRAGMA table_info(files)').all().some((c) => c.name === 'template')) q('ALTER TABLE files ADD COLUMN template INTEGER NOT NULL DEFAULT 0').run();
// no_download: people who can only view or comment can't download, export, copy or sync it (see mayTakeAway).
if (!q('PRAGMA table_info(files)').all().some((x) => x.name === 'no_download')) q('ALTER TABLE files ADD COLUMN no_download INTEGER NOT NULL DEFAULT 0').run();
const NO_TAKING = 'The owner has turned off downloading, printing and copying for people who can only view it';
// Locked: nobody can change the content until whoever locked it (or the owner) unlocks it.
for (const c of ['locked_by TEXT', 'locked_at INTEGER']) if (!q('PRAGMA table_info(files)').all().some((x) => x.name === c.split(' ')[0])) q(`ALTER TABLE files ADD COLUMN ${c}`).run();
const COLS = `f.id, f.is_drive, f.no_download, f.locked_by, f.locked_at, (SELECT name FROM users WHERE id = f.locked_by) AS locked_by_name, f.owner_id, f.parent_id, f.name, f.kind, f.mime, f.size, f.version, f.trashed, f.trashed_at, f.page_setup, f.color, f.description, f.template, f.org_role,
              f.created_at, f.updated_at, u.name AS owner_name, ub.name AS updated_by_name,
              u.org_id AS owner_org_id, (SELECT o.name FROM orgs o WHERE o.id = u.org_id) AS owner_org,
              -- approval: where its latest approval request stands (pending, approved, rejected), with approval_changed when it was edited after being approved
              (SELECT a.status FROM approvals a WHERE a.file_id = f.id AND a.status != 'cancelled' ORDER BY a.created_at DESC LIMIT 1) AS approval,
              (SELECT a.status = 'approved' AND a.decided_at IS NOT NULL AND f.updated_at > COALESCE(a.baseline_at, a.decided_at) FROM approvals a WHERE a.file_id = f.id AND a.status != 'cancelled' ORDER BY a.created_at DESC LIMIT 1) AS approval_changed,
              -- signature: where its latest signature request stands (pending, complete, declined)
              (SELECT sr.status FROM sign_requests sr WHERE sr.file_id = f.id AND sr.status != 'cancelled' ORDER BY sr.created_at DESC LIMIT 1) AS signature`; // the owner's company: marked External when it isn't yours
const FROM = `FROM files f JOIN users u ON u.id = f.owner_id LEFT JOIN users ub ON ub.id = f.updated_by`;
// Owner is in my company, or both companies currently allow external collaboration.
const REACHABLE = `(u.org_id = ? OR (SELECT MIN(allow_external) FROM orgs WHERE id IN (u.org_id, ?)) = 1)`;
/**
 * Folders' sizes: what everything inside adds up to (files, documents and the rest, at any depth; not
 * what's in the trash, unless the folder itself is), and how many files that is. Map id → { folder_size, folder_files }.
 */
export function folderSizes(ids, trashed = false) {
  const out = new Map();
  if (!ids.length) return out;
  const rows = q(`WITH RECURSIVE inside(top, id) AS (
      SELECT f.id, f.id FROM files f WHERE f.id IN (${ids.map(() => '?').join(',')})
      UNION ALL SELECT inside.top, c.id FROM files c JOIN inside ON c.parent_id = inside.id WHERE ${trashed ? '1' : 'c.trashed = 0'})
    SELECT inside.top AS id, COALESCE(SUM(CASE WHEN x.kind != 'folder' THEN x.size ELSE 0 END), 0) AS bytes, SUM(x.kind != 'folder') AS files
    FROM inside JOIN files x ON x.id = inside.id WHERE inside.id != inside.top GROUP BY inside.top`).all(...ids);
  for (const id of ids) out.set(id, { folder_size: 0, folder_files: 0 });
  for (const r of rows) out.set(r.id, { folder_size: r.bytes || 0, folder_files: r.files || 0 });
  return out;
}
const ORDER = `ORDER BY (f.kind = 'folder') DESC, f.name COLLATE NOCASE`;

const EMPTY = {
  doc: () => JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] }),
  sheet: () => JSON.stringify({ sheets: [{ name: 'Sheet1', cells: {}, colWidths: {} }] }),
  slides: () => JSON.stringify({ theme: 'light', slides: [{ id: uid(), items: [
    { id: uid(), type: 'text', role: 'title', x: 8, y: 30, w: 84, h: 20, text: '', size: 44, bold: true, align: 'center' },
    { id: uid(), type: 'text', role: 'subtitle', x: 15, y: 54, w: 70, h: 12, text: '', size: 24, align: 'center' },
  ] }] }),
};
const EDITABLE = ['doc', 'sheet', 'slides'];
/** Where a file opens in Workspace. */
q(`CREATE TABLE IF NOT EXISTS access_requests (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                 -- viewer | editor: what they asked for
  message TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (file_id, user_id)
)`).run();
// A request to keep access longer (someone whose share ends by date), rather than to get it.
if (!q('PRAGMA table_info(access_requests)').all().some((c) => c.name === 'longer')) q('ALTER TABLE access_requests ADD COLUMN longer INTEGER NOT NULL DEFAULT 0').run();
/** "can edit", "can comment" or "can view": what a sharing role lets someone do (the activity log's words). */
const canDo = (role) => (role === 'editor' ? 'can edit' : role === 'commenter' ? 'can comment' : 'can view');
/** Shared with you: who shared it, and the message they sent with it ({} for its owner, or when nobody did). */
const sharedWith = (f, userId) => {
  const s = f.owner_id !== userId && q('SELECT s.shared_note, s.shared_by, u.name AS shared_by_name FROM shares s LEFT JOIN users u ON u.id = s.shared_by WHERE s.file_id = ? AND s.user_id = ?').get(f.id, userId);
  return { ...(s?.shared_by_name && { shared_by: s.shared_by, shared_by_name: s.shared_by_name }), ...(s?.shared_note && { shared_note: s.shared_note }) };
};
const openLink = (f) => ({ folder: `/drive/folder/${f.id}`, doc: `/docs/${f.id}`, sheet: `/sheets/${f.id}`, slides: `/slides/${f.id}` }[f.kind] || '/drive/shared');
/** A spreadsheet's open comment threads on cells, for its Excel download: [{ sheet, cell, author, at, text, replies }]. */
function cellCommentsOf(fileId) {
  return wordCommentsOf(fileId).map((t) => { let a = {}; try { a = JSON.parse(q('SELECT anchor FROM file_comments WHERE id = ?').get(t.id)?.anchor || '{}'); } catch { /* none */ } return a.cell && !a.gone ? { ...t, sheet: a.sheet || 0, cell: a.cell } : null; }).filter(Boolean);
}
/** A presentation's open comment threads, for its PowerPoint download: [{ slideId, author, at, text, replies }]. */
function slideCommentsOf(fileId) {
  return wordCommentsOf(fileId).map((t) => ({ ...t, slideId: (() => { try { return JSON.parse(q('SELECT anchor FROM file_comments WHERE id = ?').get(t.id)?.anchor || '{}').slide; } catch { return null; } })() })).filter((t) => t.slideId);
}
/** A document's open comment threads, for its Word download: [{ id, author, at, text, replies }]. */
function wordCommentsOf(fileId) {
  const rows = q(`SELECT c.id, c.thread_id, c.body, c.created_at, u.name AS author FROM file_comments c LEFT JOIN users u ON u.id = c.author_id
                  WHERE c.file_id = ? AND (c.thread_id IS NOT NULL OR c.resolved = 0) ORDER BY c.created_at`).all(fileId);
  const threads = new Map();
  for (const r of rows) if (!r.thread_id) threads.set(r.id, { id: r.id, author: r.author || 'Former user', at: r.created_at, text: r.body, replies: [] });
  for (const r of rows) if (r.thread_id && threads.has(r.thread_id)) threads.get(r.thread_id).replies.push({ author: r.author || 'Former user', at: r.created_at, text: r.body });
  return [...threads.values()];
}
/** What a document's, spreadsheet's or presentation's Office or OpenDocument file carries besides its contents, as Drive's
 *  own download gives it: the page setup and the open comment threads (Download your data's copies have them too). */
export const officeExtras = (f) => (f.kind === 'doc' ? { page: setupOf(f), comments: wordCommentsOf(f.id) } : { comments: f.kind === 'sheet' ? cellCommentsOf(f.id) : slideCommentsOf(f.id) });
const setupOf = (f) => { if (!f.page_setup || typeof f.page_setup === 'object') return f.page_setup || null; try { return JSON.parse(f.page_setup); } catch { return null; } };

/** A column's letters: 0 → A, 26 → AA. */
const colLetters = (i) => { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

export function cleanName(name) {
  const n = str(name, { required: true, name: 'Name', max: 255 });
  if (/[\/\\\0]/.test(n) || n === '.' || n === '..') throw bad('Name contains invalid characters');
  return n;
}

// Shared drives: a top-level folder that belongs to a team rather than a person. Its members are who
// it's shared with (people, groups, everyone in the company); those who can edit it also manage it
// (add and remove members, rename it), and what's in it stays when the person who added it leaves.
if (!q('PRAGMA table_info(files)').all().some((c) => c.name === 'is_drive')) q('ALTER TABLE files ADD COLUMN is_drive INTEGER NOT NULL DEFAULT 0').run();

/** The shared drive a file is in (its top folder, when that is a shared drive), or null. */
function driveOf(fileId) {
  let cur = q('SELECT id, parent_id, is_drive, name FROM files WHERE id = ?').get(fileId);
  for (let d = 0; cur?.parent_id && d < 64; d++) cur = q('SELECT id, parent_id, is_drive, name FROM files WHERE id = ?').get(cur.parent_id);
  return cur?.is_drive && cur.id !== fileId ? cur : null;
}

/** A file whose sharing you may change: yours, or a shared drive you can edit. */
function loadManaged(id, user) {
  const f = loadFile(id, user);
  if (f.role === 'owner' || (f.is_drive && !f.parent_id && atLeast(f.role, 'editor'))) return f;
  throw forbidden('Only the owner can change who has access');
}

// One sheet of a spreadsheet you can open, as CSV with its values as shown (for Add rows to Calendar / Tasks / Contacts):
// not when its owner has turned off copying. `sheet` is its index (the first if out of range).
export async function sheetAsCsv(fileId, sheet, user, notSheet = 'Choose a spreadsheet') {
  const f = loadFile(String(fileId || ''), user);
  if (f.kind !== 'sheet') throw bad(notSheet);
  if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
  saveNow(f.id);
  const data = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}');
  const index = Math.max(0, Math.min((data.sheets || []).length - 1, Number(sheet) || 0));
  return (await delimitedFromSheet(data, index, ',')).replace(/^\ufeff/, '');
}

/** Refuse comparing a file that isn't uploaded text, code or data, or that this person may not take away. */
function comparable(f) {
  if (f.kind !== 'file' || !(TEXT_EXT_RE.test(f.name) || /\.(txt|md|markdown|log|csv|tsv)$/i.test(f.name))) throw bad('Only text, code and data files can be compared');
  if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
}
/** A stored file's text for comparing: up to 1 MB, and text. */
function readComparable(storage) {
  const buf = fs.readFileSync(path.join(FILES_DIR, storage));
  if (buf.length > 1024 * 1024) throw bad('This file is too large to compare here (1 MB at most): download both instead');
  if (buf.includes(0)) throw bad('This file isn’t text');
  return buf.toString('utf8');
}
const CARD_FILE = /\.(ics|vcf)$/i;
const TEXT_PREVIEW = { test: (n) => TEXT_EXT_RE.test(n) || /\.(txt|log|md|markdown)$/i.test(n) }; // code, data and plain text files, read as text for their preview and editing
const TEXT_PREVIEW_MAX = 512 * 1024;
/** A code or data file's text for its preview: { text (the first 512 KB, UTF-8), truncated, size }. Refuses other files. */
export function sourceTextOf(f) {
  if (f.kind !== 'file' || !TEXT_PREVIEW.test(f.name)) throw bad('Not a text file');
  const fd = fs.openSync(path.join(FILES_DIR, f.storage), 'r');
  let buf;
  try { buf = Buffer.alloc(Math.min(f.size || 0, TEXT_PREVIEW_MAX)); fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
  if (buf.includes(0)) throw bad('This file isn’t text');
  const truncated = (f.size || 0) > TEXT_PREVIEW_MAX;
  let text = buf.toString('utf8');
  if (truncated) text = text.replace(/\uFFFD$/, ''); // a character cut in half at the end
  return { text, truncated, size: f.size || 0 };
}
/**
 * Comments on lines keep to their lines when a text file's content is replaced: give the file as it is (before the
 * change) and what it becomes ({ text }, or { storage, size, name } of the new bytes). Returns a function to call
 * inside the transaction that makes the change; it answers whether any comment moved (then tell the audience
 * 'comments-changed'). Files that aren't text, or too long to show whole, are left to be followed by how the line reads.
 */
export function lineCommentsFollow(f, next) {
  const none = () => false;
  try {
    if (f.kind !== 'file') return none;
    const onLines = q("SELECT id, anchor FROM file_comments WHERE file_id = ? AND thread_id IS NULL AND anchor LIKE '%\"line\"%'").all(f.id)
      .map((c) => { try { return { id: c.id, ...JSON.parse(c.anchor) }; } catch { return null; } }).filter((c) => c && Number.isInteger(c.line));
    if (!onLines.length) return none;
    const was = sourceTextOf(f);
    const now = typeof next.text === 'string' ? { text: next.text } : sourceTextOf({ kind: 'file', name: next.name || f.name, storage: next.storage, size: next.size });
    if (was.truncated || now.truncated) return none;
    const moved = movedAnchors(onLines, was.text, now.text);
    if (!moved.length) return none;
    return () => { for (const m of moved) q('UPDATE file_comments SET anchor = ? WHERE id = ?').run(JSON.stringify({ line: m.line, text: m.text, ...(m.lines > 1 ? { lines: m.lines } : {}), ...(m.changed ? { changed: true } : {}) }), m.id); return true; };
  } catch { return none; }
}
/**
 * A text file as it is now and as it was in its earlier versions, newest first: states[i] ({ version: that version's
 * id (null: now), number, at, by }) wrote texts[i]. Only as far back as the file was text short enough to read whole
 * (and a few MB in all).
 */
function textStates(f, textNow) {
  const cur = q('SELECT version, updated_at, updated_by, owner_id FROM files WHERE id = ?').get(f.id);
  const states = [{ version: null, number: cur.version, at: cur.updated_at, by: cur.updated_by || cur.owner_id }];
  const texts = [textNow];
  let read = textNow.length;
  for (const v of q('SELECT id, version, saved_at, saved_by, storage, size, name FROM file_versions WHERE file_id = ? ORDER BY saved_at DESC, version DESC LIMIT 40').all(f.id)) {
    if (!v.storage || v.size > TEXT_PREVIEW_MAX || read + v.size > 4 * 1024 * 1024) break;
    let t;
    try { t = sourceTextOf({ kind: 'file', name: f.name, storage: v.storage, size: v.size }).text; } catch { break; }
    texts.push(t); read += v.size;
    states.push({ version: v.id, number: v.version, at: v.saved_at, by: v.saved_by });
  }
  return { states, texts };
}
/**
 * What others changed in a text file since `seenAt` (when this person last opened it): { at: seenAt, by: [names],
 * lines: [the lines now that were added or rewritten], removed: how many lines were taken out with nothing in their
 * place, version: the id of the version they saw (to compare with now), version_at }, or null when
 * nothing changed, only they changed it, or the file as they saw it is no longer among the versions kept.
 */
function changedSince(f, textNow, seenAt, userId) {
  const { states, texts } = textStates(f, textNow);
  const base = states.findIndex((st) => st.at <= seenAt);
  if (base < 1) return null; // 0: nothing saved since; -1: what they saw isn't kept
  const others = [...new Set(states.slice(0, base).map((st) => st.by).filter((id) => id && id !== userId))];
  if (!others.length) return null;
  const d = diffLines(texts[base], textNow);
  const lines = d.lines.filter((l) => l.op === '+').map((l) => l.b);
  // Taken out: in each piece of the change, the lines removed beyond those written in their place.
  let removed = 0, minus = 0, plus = 0;
  for (const l of [...d.lines, { op: '=' }]) { if (l.op === '=') { removed += Math.max(0, minus - plus); minus = 0; plus = 0; } else if (l.op === '-') minus++; else plus++; }
  if (!lines.length && !removed) return null;
  return { at: seenAt, by: others.map((id) => q('SELECT name FROM users WHERE id = ?').get(id)?.name).filter(Boolean), lines: lines.slice(0, 5000), removed, version: states[base].version, version_at: states[base].at };
}
/** What's in a calendar file or contact cards kept in Drive (see cardsOf). */
export function cardsOfFile(f, tz = 'UTC') {
  if (f.kind !== 'file' || !CARD_FILE.test(f.name)) throw bad('Not a calendar file or contact cards');
  return cardsOf(f.name, fs.readFileSync(path.join(FILES_DIR, f.storage), 'utf8'), tz);
}
/** What's in a calendar file or contact cards: the first 50 events (title, when, where) or people (name, address, phone,
 *  company), and how many in all. */
export function cardsOf(name, text, tz = 'UTC') {
  if (/\.ics$/i.test(name)) {
    if (!/BEGIN:VCALENDAR/i.test(text)) throw bad('This isn’t a calendar file');
    const parts = splitCalendar(text);
    const events = [];
    for (const part of parts.slice(0, 50)) {
      const e = parseIcsEvent(part, { tz: zoneOrUtc(tz) });
      if (!e.error) events.push({ title: e.title, start: e.start, end: e.end, all_day: !!e.all_day, location: e.location || null, repeats: !!e.rrule });
    }
    return { kind: 'calendar', total: parts.length, events };
  }
  const found = contactsFromFile(text);
  if (found.error) throw bad(found.error);
  return { kind: 'contacts', total: found.contacts.length,
    contacts: found.contacts.slice(0, 50).map((c) => ({ name: c.name, email: c.email || null, phone: c.phone || null, company: c.company || null })) };
}
/** A calendar file's text (an uploaded .ics this person may take away), or null when the file isn't one. */
export function calendarFileText(id, user) {
  const f = loadFile(id, user);
  if (f.kind !== 'file' || !/\.ics$/i.test(f.name)) return null;
  if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
  return fs.readFileSync(path.join(FILES_DIR, f.storage), 'utf8');
}
/** Contact cards' text (an uploaded .vcf this person may take away), or null when the file isn't one. */
export function contactFileText(id, user) {
  const f = loadFile(id, user);
  if (f.kind !== 'file' || !/\.vcf$/i.test(f.name)) return null;
  if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
  return fs.readFileSync(path.join(FILES_DIR, f.storage), 'utf8');
}

export function loadFile(id, user, needed = 'viewer') {
  const f = q(`SELECT ${COLS}, f.storage ${FROM} WHERE f.id = ?`).get(id);
  if (!f) throw notFound('File not found');
  const role = roleFor(id, user.id);
  if (!role) throw notFound('File not found');
  if (!atLeast(role, needed)) throw forbidden(`You need ${needed} access`);
  f.role = role;
  return f;
}

/** Refuse replacing a spreadsheet's content with `next` (JSON text) if it changes ranges protected from this person. */
function protectionsKept(f, next, user) {
  if (f.kind !== 'sheet') return;
  saveNow(f.id);
  const cur = q('SELECT content FROM files WHERE id = ?').get(f.id)?.content;
  let before, after;
  try { before = JSON.parse(cur || '{}'); after = JSON.parse(next || '{}'); } catch { return; }
  const broken = brokenProtections(before, after, user.id, f.owner_id);
  if (broken.length) {
    const { p, sheet } = broken[0];
    throw forbidden(`${p.range ? `${sheet}!${p.range}` : `The sheet “${sheet}”`} is protected${p.desc ? ` (${p.desc})` : ''}. Ask the owner if you need to change it.`);
  }
}

/** Throws when the file is locked (its content can't change). */
function notLocked(f) {
  if (f.locked_at) throw new HttpError(423, `${f.locked_by_name || 'Someone'} locked this file. Unlock it to make changes.`);
}

// Who has opened a file: the last time and how many times, per person (shown to its owner and editors).
q(`CREATE TABLE IF NOT EXISTS file_views (
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_at INTEGER NOT NULL,
  times INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (file_id, user_id)
)`).run();
if (!q('PRAGMA table_info(file_views)').all().some((c) => c.name === 'shown_at')) q('ALTER TABLE file_views ADD COLUMN shown_at INTEGER').run();
if (!q('PRAGMA table_info(file_views)').all().some((c) => c.name === 'seen_at')) q('ALTER TABLE file_views ADD COLUMN seen_at INTEGER').run(); // “Mark as seen” in the list, without opening it
// shown_at: text files: until when they were shown what changed (see source-text)
// Off for a company (orgs.view_history = 0), or for a person who'd rather not be listed (users.hide_views).
if (!q('PRAGMA table_info(orgs)').all().some((c) => c.name === 'view_history')) q('ALTER TABLE orgs ADD COLUMN view_history INTEGER NOT NULL DEFAULT 1').run();
if (!q('PRAGMA table_info(users)').all().some((c) => c.name === 'hide_views')) q('ALTER TABLE users ADD COLUMN hide_views INTEGER NOT NULL DEFAULT 0').run();
const historyOn = (fileId) => !!q('SELECT o.view_history FROM files f JOIN users u ON u.id = f.owner_id JOIN orgs o ON o.id = u.org_id WHERE f.id = ?').get(fileId)?.view_history;
/** Count an opening (several within ten minutes count once). */
export function sawFile(fileId, userId, t = now()) {
  if (q('SELECT hide_views FROM users WHERE id = ?').get(userId)?.hide_views || !historyOn(fileId)) {
    q('UPDATE shares SET reminded_by = NULL, reminded_note = NULL WHERE file_id = ? AND user_id = ? AND reminded_by IS NOT NULL').run(fileId, userId); // an ask of them is answered all the same (nobody is told)
    return;
  }
  const first = !q('SELECT 1 FROM file_views WHERE file_id = ? AND user_id = ?').get(fileId, userId);
  q(`INSERT INTO file_views (file_id, user_id, last_at, times) VALUES (?, ?, ?, 1)
     ON CONFLICT(file_id, user_id) DO UPDATE SET times = times + (CASE WHEN ? - last_at > 600000 THEN 1 ELSE 0 END), last_at = ?`).run(fileId, userId, t, t, t);
  // Their first opening after being reminded: whoever reminded them is told, once.
  const by = first && q('SELECT reminded_by FROM shares WHERE file_id = ? AND user_id = ? AND reminded_by IS NOT NULL').get(fileId, userId)?.reminded_by;
  // …and whoever asked to be told when the file is opened (Details → "Tell me when someone opens it"), of each person's first.
  const tell = first && q('SELECT tell_opened FROM files WHERE id = ?').get(fileId)?.tell_opened;
  const told = by && by !== userId;
  if (told || (tell && tell !== userId)) {
    if (told) q('UPDATE shares SET reminded_by = NULL WHERE file_id = ? AND user_id = ?').run(fileId, userId);
    const f = q('SELECT id, name, kind FROM files WHERE id = ?').get(fileId);
    const u = q('SELECT name, username FROM users WHERE id = ?').get(userId);
    const n = { kind: 'share', title: `${u.name || u.username} opened “${f.name}”`, link: f.kind === 'file' ? `/drive?preview=${f.id}` : openLink(f), actor: u.name };
    // (several people's first openings close together come as one: "3 people opened …", naming them when opened up)
    // …and says so when that was the last of the people it's shared with by name (as far as openings are shown).
    const left = q(`SELECT COUNT(*) AS n FROM shares s JOIN users x ON x.id = s.user_id
                    WHERE s.file_id = ? AND s.direct_role IS NOT NULL AND s.user_id != ? AND x.disabled = 0 AND x.hide_views = 0 AND (s.expires_at IS NULL OR s.expires_at > ?)
                      AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id)`).get(f.id, tell || '', t).n;
    const words = left ? 'For the first time.' : 'For the first time. Everyone it’s shared with by name has now opened it.';
    if (told) bell([by], { ...n, body: tell === by && !left ? 'After your reminder. Everyone it’s shared with by name has now opened it.' : 'After your reminder.' });
    if (tell && tell !== userId && !(told && tell === by)) bell([tell], { ...n, body: words, group: { key: `opened:${f.id}`, item: u.name || u.username, many: (k) => ({ title: `${k} people opened “${f.name}”`, body: words }) } });
  }
}

/** The kept version of an uploaded file that was current when this person last opened it (to open it as they saw
 *  it), for those who may take the file away; null when it isn't kept. */
function seenVersion(f, role, userId) {
  if (f.kind === 'folder' || (f.kind === 'file' && !mayTakeAway(f, role))) return null; // (documents: shown in Version history)
  const v = q('SELECT last_at, shown_at, seen_at FROM file_views WHERE file_id = ? AND user_id = ?').get(f.id, userId);
  if (!v) return null;
  const seenAt = Math.max(v.shown_at > 0 ? v.shown_at : v.last_at, v.seen_at ?? 0);
  return q(`SELECT id FROM file_versions WHERE file_id = ? AND ${f.kind === 'file' ? 'storage' : 'content'} IS NOT NULL AND saved_at <= ? ORDER BY saved_at DESC, version DESC LIMIT 1`).get(f.id, seenAt)?.id ?? null;
}

/** Whether someone else changed the file since this person last opened it (or marked it as seen). */
function changedForUser(f, userId) {
  return f.kind !== 'folder' && !!q(`SELECT 1 FROM file_views v JOIN files x ON x.id = v.file_id WHERE v.file_id = ? AND v.user_id = ? AND COALESCE(x.updated_by, x.owner_id) != ?
    AND x.updated_at > MAX(CASE WHEN v.shown_at > 0 THEN v.shown_at ELSE v.last_at END, COALESCE(v.seen_at, 0))`).get(f.id, userId, userId);
}

/** Who else changed the file since this person last opened it, by name, latest first (up to 10): whoever made
 *  the file as it is now, and whoever made the kept versions in between. */
function changersSince(f, userId) {
  const v = q('SELECT last_at, shown_at, seen_at FROM file_views WHERE file_id = ? AND user_id = ?').get(f.id, userId);
  if (!v) return [];
  const seenAt = Math.max(v.shown_at > 0 ? v.shown_at : v.last_at, v.seen_at ?? 0);
  const cur = q('SELECT updated_by, owner_id FROM files WHERE id = ?').get(f.id);
  const ids = [cur.updated_by || cur.owner_id, ...q('SELECT saved_by FROM file_versions WHERE file_id = ? AND saved_at > ? ORDER BY saved_at DESC, version DESC').all(f.id, seenAt).map((x) => x.saved_by)];
  return [...new Set(ids.filter((id) => id && id !== userId))].slice(0, 10).map((id) => q('SELECT name FROM users WHERE id = ?').get(id)?.name).filter(Boolean);
}
/** What a changed file carries: { changed_since_seen, changed_by_names } (nothing when it isn't). */
const changedFields = (f, userId) => (changedForUser(f, userId) ? { changed_since_seen: true, changed_by_names: changersSince(f, userId) } : {});

/** The files (up to 500) someone else changed since this person last opened them, that they can still open: [{ id, parent_id }]. */
function changedFilesFor(me) {
  return q(`SELECT f.id, f.owner_id, f.parent_id FROM file_views v JOIN files f ON f.id = v.file_id
    WHERE v.user_id = ? AND f.trashed = 0 AND f.kind != 'folder' AND COALESCE(f.updated_by, f.owner_id) != ?
      AND f.updated_at > MAX(CASE WHEN v.shown_at > 0 THEN v.shown_at ELSE v.last_at END, COALESCE(v.seen_at, 0)) LIMIT 500`).all(me, me)
    .filter((f) => f.owner_id === me || roleFor(f.id, me)); // not what you can no longer open
}
/** How many of those are inside each of these folders, sub-folders too: Map(folder id → count), only folders with some. */
function changedInside(me, folderIds) {
  const want = new Set(folderIds), counts = new Map();
  if (!want.size) return counts;
  const parentOf = new Map();
  const up = (id) => { if (!parentOf.has(id)) parentOf.set(id, q('SELECT parent_id FROM files WHERE id = ? AND trashed = 0').get(id)?.parent_id ?? null); return parentOf.get(id); };
  for (const f of changedFilesFor(me)) {
    for (let p = f.parent_id, n = 0; p && n < 50; p = up(p), n++) if (want.has(p)) counts.set(p, (counts.get(p) || 0) + 1);
  }
  return counts;
}

// When each person last looked into a folder, to mark what others added since ("New"). A look within ten minutes
// of the last one is the same visit, so what turned up since the visit before stays marked while you're there.
q(`CREATE TABLE IF NOT EXISTS folder_visits (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  prev_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, folder_id)
)`).run();
if (!q('PRAGMA table_info(shares)').all().some((c) => c.name === 'reminded_at')) q('ALTER TABLE shares ADD COLUMN reminded_at INTEGER').run();
if (!q('PRAGMA table_info(shares)').all().some((c) => c.name === 'reminded_by')) q('ALTER TABLE shares ADD COLUMN reminded_by TEXT').run();
if (!q('PRAGMA table_info(shares)').all().some((c) => c.name === 'reminded_note')) q('ALTER TABLE shares ADD COLUMN reminded_note TEXT').run();
if (!q('PRAGMA table_info(shares)').all().some((c) => c.name === 'reminded_auto')) q('ALTER TABLE shares ADD COLUMN reminded_auto INTEGER').run(); // 1: that reminder was the automatic one
if (!q('PRAGMA table_info(files)').all().some((c) => c.name === 'tell_opened')) q('ALTER TABLE files ADD COLUMN tell_opened TEXT').run(); // the user to tell of each person's first opening
/** Note a look into a folder; → since when things count as new to this person (null: their first look). */
function visitFolder(userId, folderId, t = now()) {
  const v = q('SELECT at, prev_at FROM folder_visits WHERE user_id = ? AND folder_id = ?').get(userId, folderId);
  if (!v) { q('INSERT INTO folder_visits (user_id, folder_id, at, prev_at) VALUES (?, ?, ?, ?)').run(userId, folderId, t, t); return null; }
  const prev = t - v.at > 600000 ? v.at : v.prev_at;
  q('UPDATE folder_visits SET at = ?, prev_at = ? WHERE user_id = ? AND folder_id = ?').run(t, prev, userId, folderId);
  return prev;
}

q(`CREATE TABLE IF NOT EXISTS list_visits (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  list TEXT NOT NULL,
  at INTEGER NOT NULL,
  prev_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, list)
)`).run();
/** The same for a list that isn't a folder ('shared': Shared with me). */
function visitList(userId, list, t = now()) {
  const v = q('SELECT at, prev_at FROM list_visits WHERE user_id = ? AND list = ?').get(userId, list);
  if (!v) { q('INSERT INTO list_visits (user_id, list, at, prev_at) VALUES (?, ?, ?, ?)').run(userId, list, t, t); return null; }
  const prev = t - v.at > 600000 ? v.at : v.prev_at;
  q('UPDATE list_visits SET at = ?, prev_at = ? WHERE user_id = ? AND list = ?').run(t, prev, userId, list);
  return prev;
}

/** How each of these files came to be where it is: its latest making, upload, copy or move → Map(file id → { by, name, at, moved }). */
function arrivals(ids) {
  const out = new Map();
  if (!ids.length) return out;
  for (const a of q(`SELECT a.file_id, a.user_id, a.action, a.at, u.name FROM file_activity a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.id IN (SELECT MAX(id) FROM file_activity WHERE file_id IN (SELECT value FROM json_each(?)) AND action IN ('create', 'upload', 'copy', 'move') GROUP BY file_id)`).all(JSON.stringify(ids))) {
    out.set(a.file_id, { by: a.user_id, name: a.name || null, at: a.at, moved: a.action === 'move' });
  }
  return out;
}
/** Whether a file is new to someone in its folder: put there by someone else after `since`, and not opened by them since. → the arrival, or null. */
function newTo(f, me, since, arrived, openedAt) {
  const a = arrived.get(f.id) || { by: f.owner_id, name: f.owner_name || null, at: f.created_at, moved: false };
  return a.by !== me && a.at > since && !((openedAt.get(f.id) || 0) >= a.at) ? a : null;
}
/** For folders this person has looked into: how many things directly inside someone else added since their last
 *  look, that they haven't opened. Map(folder id → count), only folders with some. */
function newInside(me, folderIds) {
  const counts = new Map();
  if (!folderIds.length) return counts;
  const visits = new Map(q('SELECT folder_id, at FROM folder_visits WHERE user_id = ? AND folder_id IN (SELECT value FROM json_each(?))').all(me, JSON.stringify(folderIds)).map((v) => [v.folder_id, v.at]));
  if (!visits.size) return counts;
  const kids = q('SELECT id, parent_id, owner_id, created_at FROM files WHERE trashed = 0 AND parent_id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...visits.keys()]));
  const ids = JSON.stringify(kids.map((f) => f.id));
  const arrived = arrivals(kids.map((f) => f.id));
  const openedAt = new Map(q('SELECT file_id, last_at FROM file_views WHERE user_id = ? AND file_id IN (SELECT value FROM json_each(?))').all(me, ids).map((x) => [x.file_id, x.last_at]));
  for (const f of kids) if (newTo(f, me, visits.get(f.parent_id), arrived, openedAt)) counts.set(f.parent_id, (counts.get(f.parent_id) || 0) + 1);
  return counts;
}

function publicFile(f, role) {
  const { storage, page_setup: setup, ...rest } = f;
  return { ...rest, ...(f.kind === 'doc' && { page_setup: setupOf({ page_setup: setup }) }), role: role ?? f.role };
}

// Undo for Stop sharing: what each file's sharing was, kept here for a few minutes (key → { user, at, snapshot }).
const unshareUndo = new Map();
const UNDO_MS = 10 * 60e3;

function notify(fileId, payload) {
  sendTo(audienceFor(fileId), payload);
}
/** Something new in a folder (everyone who sees the folder is told), or at the top of someone's My Drive (their own other tabs and devices). */
function notifyPlace(parentId, user) {
  if (parentId) notify(parentId, { type: 'files-changed', parent_id: parentId });
  else sendTo([user.id], { type: 'files-changed', parent_id: null });
}

/** Parent folder for a new item; null means the user's root. */
export function resolveParent(parentId, user) {
  if (!parentId) return null;
  const p = loadFile(parentId, user, 'editor');
  if (p.kind !== 'folder') throw bad('Parent is not a folder');
  return p.id;
}

export function uniqueName(parentId, ownerId, name) {
  const exists = (n) => parentId
    ? q('SELECT 1 FROM files WHERE parent_id = ? AND name = ? AND trashed = 0').get(parentId, n)
    : q('SELECT 1 FROM files WHERE parent_id IS NULL AND owner_id = ? AND name = ? AND trashed = 0').get(ownerId, n);
  if (!exists(name)) return name;
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; i < 1000; i++) { const n = `${base} (${i})${ext}`; if (!exists(n)) return n; }
  return `${base} (${Date.now()})${ext}`;
}

/** Someone's own folders holding no files at all, outermost first by name, with where they are. */
export function emptyFoldersOf(userId) {
  // A folder inside a trashed one is in the trash with it (only the outermost is marked): those are left out.
  const all = new Map(q("SELECT id, name, parent_id, is_drive, trashed FROM files WHERE owner_id = ? AND kind = 'folder'").all(userId).map((f) => [f.id, f]));
  const binned = (f) => { for (let p = f, n = 0; p && n < 100; p = all.get(p.parent_id), n++) if (p.trashed) return true; return q('SELECT 1 FROM files WHERE id = ? AND trashed = 1').get(f.parent_id ?? '') != null; };
  const folders = [...all.values()].filter((f) => !binned(f));
  const byId = new Map(folders.map((f) => [f.id, { ...f, kids: [], files: 0 }]));
  for (const f of byId.values()) byId.get(f.parent_id)?.kids.push(f);
  // What's directly inside each folder that isn't a folder (anyone's: a colleague's upload counts).
  for (const r of q("SELECT parent_id, COUNT(*) AS n FROM files WHERE kind != 'folder' AND trashed = 0 AND parent_id IN (SELECT value FROM json_each(?)) GROUP BY parent_id").all(JSON.stringify([...byId.keys()]))) byId.get(r.parent_id).files = r.n;
  // Folders inside that aren't yours (someone else's in your shared folder) make it not empty.
  const othersInside = new Set(q("SELECT DISTINCT parent_id FROM files WHERE kind = 'folder' AND trashed = 0 AND owner_id != ? AND parent_id IN (SELECT value FROM json_each(?))").all(userId, JSON.stringify([...byId.keys()])).map((r) => r.parent_id));
  const memo = new Map();
  const empty = (f) => {
    if (memo.has(f.id)) return memo.get(f.id);
    memo.set(f.id, false); // cycles can't happen, but be safe
    const e = !f.files && !othersInside.has(f.id) && f.kids.every(empty);
    memo.set(f.id, e);
    return e;
  };
  const out = [...byId.values()].filter((f) => !f.is_drive && empty(f) && !(byId.get(f.parent_id) && !byId.get(f.parent_id).is_drive && empty(byId.get(f.parent_id))));
  const pathOf = (f) => { const names = []; for (let p = byId.get(f.parent_id); p && names.length < 10; p = byId.get(p.parent_id)) names.unshift(p.name); return names.join(' / '); };
  return out.map((f) => ({ id: f.id, name: f.name, parent_id: f.parent_id, where: pathOf(f) || 'My Drive', inside: countInside(f) }))
    .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
  function countInside(f) { return f.kids.reduce((n, k) => n + 1 + countInside(k), 0); }
}

export function insertFile({ owner, parentId, name, kind, mime = null, size = 0, storage = null, content = null, activity = null, id: given = null }) {
  const id = given || uid();
  const t = now();
  q(`INSERT INTO files (id, owner_id, parent_id, name, kind, mime, size, storage, content, created_at, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, owner, parentId, uniqueName(parentId, owner, name), kind, mime, size, storage, content, t, t, owner);
  // Who made it (and how): activity = { by, action, details } when it isn't simply the owner creating it.
  recordActivity(id, activity && 'by' in activity ? activity.by : owner, activity?.action || (kind === 'file' ? 'upload' : 'create'), activity?.details || null, t);
  return id;
}

/** Delete for good what has been in the trash longer than its company keeps it. Returns how many went. */
export function emptyOldTrash(at = now()) {
  const old = q(`SELECT f.id FROM files f JOIN users u ON u.id = f.owner_id JOIN orgs o ON o.id = u.org_id
                 WHERE f.trashed = 1 AND o.trash_days > 0 AND u.legal_hold = 0 AND COALESCE(f.trashed_at, f.updated_at) < ? - o.trash_days * 86400000`).all(at);
  tx(() => { for (const { id } of old) if (q('SELECT 1 FROM files WHERE id = ?').get(id)) permanentlyDelete(id); });
  return old.length;
}

function permanentlyDelete(fileId) {
  const ids = subtreeIds(fileId);
  const stored = ids.flatMap((id) => [q('SELECT storage FROM files WHERE id = ?').get(id)?.storage,
    ...q('SELECT storage FROM file_versions WHERE file_id = ?').all(id).map((v) => v.storage)]).filter(Boolean);
  q('DELETE FROM files WHERE id = ?').run(fileId);
  for (const s of stored) fs.rm(path.join(FILES_DIR, s), { force: true }, () => {});
}

// ---- version history ----
const KEEP_VERSIONS = Number(process.env.KEEP_VERSIONS || 50);
const SESSION_MS = 10 * 60e3; // Docs/Sheets: a pause this long (or another editor) starts a new version

/** Keep a version when someone else edited last, or after a pause (one per editing session). */
export function snapshotIfNewSession(fileId, userId) {
  const cur = q('SELECT version, updated_at, updated_by, owner_id FROM files WHERE id = ?').get(fileId);
  if (cur && cur.version > 1 && ((cur.updated_by || cur.owner_id) !== userId || now() - cur.updated_at > SESSION_MS)) snapshot(fileId);
}

/** Keep the file as it is now as an earlier version (and drop the oldest beyond the limit). */
export function snapshot(fileId, label = null) {
  const f = q('SELECT * FROM files WHERE id = ?').get(fileId);
  const id = uid();
  q(`INSERT INTO file_versions (id, file_id, version, name, saved_at, saved_by, size, mime, storage, content, label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, f.id, f.version, f.name, f.updated_at, f.updated_by || f.owner_id, f.size, f.mime, f.storage, f.content, label);
  // Named versions are kept; the oldest of the others go beyond the limit.
  const old = q('SELECT id, storage FROM file_versions WHERE file_id = ? AND label IS NULL ORDER BY saved_at DESC, version DESC LIMIT -1 OFFSET ?').all(f.id, KEEP_VERSIONS);
  for (const v of old) {
    q('DELETE FROM file_versions WHERE id = ?').run(v.id);
    if (v.storage) fs.rm(path.join(FILES_DIR, v.storage), { force: true }, () => {});
  }
  return id;
}

/**
 * Give a file or folder (and everything in it the giver owns) to someone else. The new owner's own
 * shares on them go (they own them now); the giver keeps edit access unless `keepAccess` is false.
 */
export function transferOwnership(rootId, fromId, toId, { keepAccess = true } = {}) {
  return tx(() => {
    const n = moveOwnership(rootId, fromId, toId);
    if (keepAccess) q(`INSERT INTO shares (file_id, user_id, role, direct_role) VALUES (?, ?, 'editor', 'editor') ON CONFLICT(file_id, user_id) DO UPDATE SET role = 'editor', direct_role = 'editor'`).run(rootId, fromId);
    return n;
  });
}

/** What fromId owns in a folder (and the folder, if theirs) becomes toId's. Call inside a transaction. */
function moveOwnership(rootId, fromId, toId) {
  const ids = q(`WITH RECURSIVE t(id) AS (SELECT ? UNION SELECT f.id FROM files f JOIN t ON f.parent_id = t.id)
                 SELECT id FROM files WHERE id IN (SELECT id FROM t) AND owner_id = ?`).all(rootId, fromId).map((r) => r.id);
  for (const id of ids) {
    q('UPDATE files SET owner_id = ?, tell_opened = CASE WHEN tell_opened = ? THEN NULL ELSE tell_opened END, auto_remind = CASE WHEN auto_remind = ? THEN NULL ELSE auto_remind END, auto_remind_note = NULL, auto_remind_off = NULL WHERE id = ?').run(toId, fromId, fromId, id); // (their "tell me when it's opened" goes with it)
    q('DELETE FROM shares WHERE file_id = ? AND user_id = ?').run(id, toId);
    q('DELETE FROM file_stars WHERE file_id = ? AND user_id = ?').run(id, fromId);
  }
  for (const id of ids) syncShares(id); // the new owner no longer needs a group's share
  return ids.length;
}

/**
 * Someone is leaving (their account is being deleted): what they added to shared drives stays there.
 * A drive of theirs goes, with everything of theirs in it, to one of its members who can edit (or to
 * `heirId`, or, while others are still in it, to `adminId`, who is deleting the account, so it's never
 * lost with them); their files in others' drives go to each drive's owner. Returns how many items stayed.
 */
export function keepDriveFiles(userId, heirId = null, adminId = null) {
  const org = q('SELECT org_id FROM users WHERE id = ?').get(userId)?.org_id;
  return tx(() => {
    let n = 0;
    for (const d of q('SELECT id, owner_id FROM files WHERE is_drive = 1').all()) {
      if (d.owner_id === userId) {
        const next = q(`SELECT s.user_id FROM shares s JOIN users x ON x.id = s.user_id
                        WHERE s.file_id = ? AND s.role = 'editor' AND x.disabled = 0 AND x.id != ? AND x.org_id = ?
                        ORDER BY s.direct_role IS NULL, x.created_at LIMIT 1`).get(d.id, userId, org)?.user_id || heirId
          || (adminId && adminId !== userId && audienceFor(d.id).some((id) => id !== userId) ? adminId : null);
        if (next) n += moveOwnership(d.id, userId, next);
      } else if (q('SELECT 1 FROM files WHERE owner_id = ? AND id IN (' + SUBTREE + ')').get(userId, d.id)) {
        n += moveOwnership(d.id, userId, d.owner_id);
      }
    }
    return n;
  });
}
const SUBTREE = 'WITH RECURSIVE t(id) AS (SELECT ? UNION SELECT f.id FROM files f JOIN t ON f.parent_id = t.id) SELECT id FROM t';

/** Stream an upload into storage, within the size limit and the company's quota. */
/** Someone sharing several files with you one after another: one notification counting them (Shared with me). */
const sharedGroup = (by, f) => ({ key: `shared:${by.id}`, item: f.name, many: (n) => ({ title: `${by.name || by.username} shared ${n} files with you`, body: `The latest “${f.name}”`, link: '/drive/shared' }) });

export async function receiveUpload(req, orgId, maxUploadBytes, ownerId = null) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > maxUploadBytes) throw new HttpError(413, 'File is too large');
  checkQuota(orgId, declared, ownerId);
  const storage = uid();
  const tmp = path.join(TMP_DIR, storage);
  let size = 0;
  const limiter = new Transform({
    transform(chunk, enc, cb) {
      size += chunk.length;
      if (size > maxUploadBytes) return cb(new HttpError(413, 'File is too large'));
      cb(null, chunk);
    },
  });
  try {
    await pipeline(req, limiter, fs.createWriteStream(tmp));
    checkQuota(orgId, size, ownerId); // Content-Length can be absent (chunked uploads)
    fs.renameSync(tmp, path.join(FILES_DIR, storage));
  } catch (e) {
    fs.rm(tmp, { force: true }, () => {});
    throw e instanceof HttpError ? e : new HttpError(400, 'Upload interrupted');
  }
  return { storage, size };
}

/** The Drive files a presentation or document shows as pictures (their ids). */
/** Sound that can go on a slide: MP3, M4A/AAC, WAV, Ogg/Opus and WebM audio. */
export const SLIDE_AUDIO = /^audio\/(mpeg|mp4|aac|x-m4a|wav|x-wav|wave|ogg|webm)$/;
export function picturesIn(kind, content) {
  const ids = new Set();
  if (kind === 'slides' && typeof content.master?.logo === 'string' && content.master.logo) ids.add(content.master.logo); // the logo on every slide
  if (kind === 'slides') for (const sl of content.slides || []) {
    if (typeof sl.bgImage === 'string' && sl.bgImage) ids.add(sl.bgImage); // a picture behind the slide
    for (const it of sl.items || []) { if ((it.type === 'image' || it.type === 'video' || it.type === 'audio') && it.fileId) ids.add(it.fileId); } // pictures, videos and sound
  }
  if (kind === 'doc') {
    const walk = (n) => { if (n?.type === 'image' && n.attrs?.fileId) ids.add(n.attrs.fileId); for (const c of n?.content || []) walk(c); };
    walk(content);
  }
  if (kind === 'sheet') { // =IMAGE("drive:<id>", …) in a cell
    for (const sh of content.sheets || []) for (const v of Object.values(sh.cells || {})) {
      if (typeof v !== 'string' || !/^=\s*IMAGE\s*\(/i.test(v)) continue;
      for (const m of v.matchAll(/"drive:([A-Za-z0-9_-]{4,64})"/g)) ids.add(m[1]);
    }
    for (const sh of content.sheets || []) for (const p of Object.values(sh.pictures || {})) if (typeof p?.file === 'string' && p.file) ids.add(p.file); // pictures over the cells
  }
  return ids;
}

// Labels of your own on files and folders ("Invoices", "Taxes 2026"): each person's, shown only to them.
q(`CREATE TABLE IF NOT EXISTS file_labels (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  PRIMARY KEY (user_id, file_id, label)
)`).run();
export const MAX_FILE_LABELS = 10;
// A colour for each of your labels (yours alone), from the same set as Notes.
q(`CREATE TABLE IF NOT EXISTS file_label_order (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (user_id, label)
)`).run();
q(`CREATE TABLE IF NOT EXISTS file_label_colors (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  color TEXT NOT NULL,
  PRIMARY KEY (user_id, label)
)`).run();
export const FILE_LABEL_COLORS = ['#d93025', '#e8710a', '#f9ab00', '#188038', '#12b5cb', '#1a73e8', '#9334e6', '#e52592', '#5f6368'];
/** Labels as kept: trimmed, at most 30 characters, no repeats (whatever the capitals), at most MAX_FILE_LABELS. */
export function cleanFileLabels(list) {
  if (!Array.isArray(list)) throw bad('labels must be a list');
  const out = [];
  for (const l of list) {
    const t = String(l ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  if (out.length > MAX_FILE_LABELS) throw bad(`At most ${MAX_FILE_LABELS} labels on a file`);
  return out;
}
q(`CREATE TABLE IF NOT EXISTS file_stars (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, file_id)
)`).run();
// Your own order for your starred folders in the sidebar (PUT /starred-folders/order); unplaced ones after, by name.
if (!q('PRAGMA table_info(file_stars)').all().some((c) => c.name === 'position')) q('ALTER TABLE file_stars ADD COLUMN position INTEGER').run();
// Shortcuts: a file or folder shown in another folder (or your My Drive) without moving or copying
// it. Each person still needs access to what it points to; a shortcut to something they can't open
// isn't listed for them (only its maker sees it, so they can remove it).
q(`CREATE TABLE IF NOT EXISTS file_shortcuts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES files(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
)`).run();
q('CREATE INDEX IF NOT EXISTS file_shortcuts_parent ON file_shortcuts(parent_id, owner_id)').run();
const MAX_SHORTCUTS = 500;

/** The shortcuts in a folder (or a person's My Drive), as the files they point to, for this person. */
function shortcutsIn(parentId, user) {
  const rows = parentId ? q('SELECT * FROM file_shortcuts WHERE parent_id = ? ORDER BY created_at').all(parentId)
    : q('SELECT * FROM file_shortcuts WHERE parent_id IS NULL AND owner_id = ? ORDER BY created_at').all(user.id);
  const out = [];
  for (const s of rows) {
    const t = q(`SELECT ${COLS} ${FROM} WHERE f.id = ?`).get(s.target_id);
    const role = t && !t.trashed && roleFor(t.id, user.id);
    const mayRemove = s.owner_id === user.id || (parentId && atLeast(roleFor(parentId, user.id), 'editor'));
    if (role) out.push({ ...publicFile(t, role), shortcut_id: s.id, shortcut_parent: s.parent_id, shortcut_removable: !!mayRemove });
    else if (s.owner_id === user.id) out.push({ id: s.id, shortcut_id: s.id, shortcut_parent: s.parent_id, shortcut_removable: true, broken: true, kind: 'file', name: 'Shortcut to something you can no longer open', owner_id: user.id, updated_at: s.created_at, size: 0 });
  }
  return out;
}
const MAX_ZIP_BYTES = 2 * 1024 ** 3, MAX_ZIP_FILES = 20000;
// Content fingerprints, by stored file (stored files never change: a new version is a new one).
q('CREATE TABLE IF NOT EXISTS file_hashes (storage TEXT PRIMARY KEY, sha256 TEXT NOT NULL)').run();
const DUPLICATE_READ_BYTES = 4 * 1024 ** 3;
function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}

/** The kinds of file search can be narrowed to: Workspace files and the usual uploads of the same kind. */
const SEARCH_TYPES = {
  folder: "f.kind = 'folder'",
  doc: "f.kind = 'doc' OR (f.kind = 'file' AND (f.name LIKE '%.docx' OR f.name LIKE '%.doc' OR f.name LIKE '%.odt' OR f.name LIKE '%.rtf' OR f.name LIKE '%.txt' OR f.name LIKE '%.md'))",
  sheet: "f.kind = 'sheet' OR (f.kind = 'file' AND (f.name LIKE '%.xlsx' OR f.name LIKE '%.xls' OR f.name LIKE '%.ods' OR f.name LIKE '%.csv' OR f.name LIKE '%.tsv'))",
  slides: "f.kind = 'slides' OR (f.kind = 'file' AND (f.name LIKE '%.pptx' OR f.name LIKE '%.ppt' OR f.name LIKE '%.odp'))",
  pdf: "f.kind = 'file' AND (f.mime = 'application/pdf' OR f.name LIKE '%.pdf')",
  image: "f.kind = 'file' AND f.mime LIKE 'image/%'",
  video: "f.kind = 'file' AND f.mime LIKE 'video/%'",
  audio: "f.kind = 'file' AND f.mime LIKE 'audio/%'",
  archive: "f.kind = 'file' AND (f.name LIKE '%.zip' OR f.name LIKE '%.7z' OR f.name LIKE '%.rar' OR f.name LIKE '%.tar' OR f.name LIKE '%.gz')",
  // Code and data files (those the viewer shows as text; .csv and .tsv are spreadsheets), emails kept as files, and
  // calendar files and contact cards. (The extensions are a fixed list of letters and digits, so safe in SQL.)
  code: `f.kind = 'file' AND (${TEXT_EXTS.filter((e) => !['csv', 'tsv'].includes(e)).map((e) => `f.name LIKE '%.${e}'`).join(' OR ')} OR LOWER(f.name) IN (${TEXT_NAMES.map((n) => `'${n}'`).join(', ')}))`,
  email: "f.kind = 'file' AND (f.name LIKE '%.eml' OR f.name LIKE '%.msg' OR f.name LIKE '%.mbox')",
  cards: "f.kind = 'file' AND (f.name LIKE '%.ics' OR f.name LIKE '%.vcf' OR f.name LIKE '%.vcs')",
};

let convertOfficeFile = null;
/** A Word, Excel, PowerPoint, OpenDocument or Markdown file (its row) as a new document, spreadsheet or presentation
 *  beside it, for user: its id (as Open as… does; once the routes are made). */
export const convertToWorkspace = (f, user) => {
  if (!convertOfficeFile) throw new Error('Drive isn’t ready');
  return convertOfficeFile(f, user);
};

const noteOf = (body) => (typeof body?.note === 'string' ? body.note.replace(/\s+/g, ' ').trim().slice(0, 200) : ''); // their words, sent along (optional)
function remindUnopened(f, user, note, batch = null, groups = false, auto = null) { // auto: { at }: the automatic one, for whoever was never reminded and has had it three days // batch: one go for several files, whose notifications each person gets as one; groups: the people who have it only through a group instead
  const t = auto?.at ?? Date.now();
  const rows = q(`SELECT s.user_id AS id, u.name, u.username, s.reminded_at, s.shared_at FROM shares s JOIN users u ON u.id = s.user_id
                  WHERE s.file_id = ? AND s.direct_role IS ${groups ? '' : 'NOT'} NULL AND s.user_id != ? AND u.disabled = 0 AND u.hide_views = 0
                    AND (s.expires_at IS NULL OR s.expires_at > ?)
                    AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id)
                  ORDER BY u.name COLLATE NOCASE LIMIT 200`).all(f.id, user.id, t);
  const due = rows.filter((x) => (auto ? !x.reminded_at && x.shared_at && x.shared_at <= t - (auto.days || AUTO_REMIND_DAYS) * 864e5 : !(x.reminded_at > t - 864e5)));
  const who = user.name || user.username;
  for (const x of due) {
    q('UPDATE shares SET reminded_at = ?, reminded_by = ?, reminded_note = ?, reminded_auto = ? WHERE file_id = ? AND user_id = ?').run(t, user.id, note || null, auto ? 1 : null, f.id, x.id);
    bell([x.id], { kind: 'share', title: `${who} asks you to look at “${f.name}”`, body: note ? `“${note}”` : 'You haven’t opened it yet.', link: openLink(f), actor: user.name,
      // Several at once: one notification listing them. By hand they share one note, which it says; automatic ones
      // each have their own, said beside the file it belongs to.
      ...(batch && { group: { key: `remind:${user.id}:${batch}`, item: auto && note ? `${f.name}: “${note}”` : f.name,
        many: (n) => ({ title: `${who} asks you to look at ${n} files`, body: note && !auto ? `“${note}”` : 'You haven’t opened them yet.', link: '/drive/shared' }) } }) });
  }
  if (due.length) recordActivity(f.id, user.id, 'remind', { to: due.map((x) => x.name || x.username), ...(note && { note }), ...(auto && { auto: true, days: auto.days || AUTO_REMIND_DAYS }) });
  return { reminded: due.map((x) => x.name || x.username), ids: due.map((x) => x.id), waiting: rows.length - due.length };
}

// "Remind them after three days": for each file someone asked that of, the people named who have had it that long without
// opening it and were never reminded get the reminder, in the asker's name. Once per person and file. → how many were sent.
export const AUTO_REMIND_DAYS = 3;
if (!q('PRAGMA table_info(files)').all().some((c) => c.name === 'auto_remind')) q('ALTER TABLE files ADD COLUMN auto_remind TEXT').run(); // the user in whose name
if (!q('PRAGMA table_info(files)').all().some((c) => c.name === 'auto_remind_days')) q('ALTER TABLE files ADD COLUMN auto_remind_days INTEGER').run(); // after how many days (empty: three)
export const AUTO_REMIND_CHOICES = [1, 2, 3, 5, 7, 14];
// Someone's own default (Settings → Who has seen it): every file they share with people by name gets the automatic reminder, after this many days.
if (!q('PRAGMA table_info(files)').all().some((c) => c.name === 'auto_remind_note')) q('ALTER TABLE files ADD COLUMN auto_remind_note TEXT').run(); // words sent along with it (optional)
if (!q('PRAGMA table_info(files)').all().some((c) => c.name === 'auto_remind_off')) q('ALTER TABLE files ADD COLUMN auto_remind_off INTEGER').run(); // switched off by hand: the owner's default leaves it be
if (!q('PRAGMA table_info(users)').all().some((c) => c.name === 'share_remind_note')) q('ALTER TABLE users ADD COLUMN share_remind_note TEXT').run(); // and the words that go with it
if (!q('PRAGMA table_info(users)').all().some((c) => c.name === 'share_remind_days')) q('ALTER TABLE users ADD COLUMN share_remind_days INTEGER').run();
export function sendAutoReminders(at = Date.now()) {
  let sent = 0;
  for (const f of q("SELECT id, name, kind, owner_id, auto_remind, auto_remind_days, auto_remind_note FROM files WHERE auto_remind IS NOT NULL AND trashed = 0 AND kind != 'folder'").all()) {
    const u = q('SELECT id, name, username, disabled FROM users WHERE id = ?').get(f.auto_remind);
    if (!u || u.disabled || !historyOn(f.id)) continue;
    const days = f.auto_remind_days || AUTO_REMIND_DAYS;
    const to = remindUnopened(f, u, f.auto_remind_note || '', `auto:${at}`, false, { at, days }).reminded; // (several files in one run: each person hears once)
    sent += to.length;
    // Whoever asked for it hears that it went out in their name, and to whom.
    if (to.length) bell([u.id], { kind: 'share', title: `A reminder went out about “${f.name}”`, link: openLink(f),
      body: `To ${to.length > 2 ? `${to.slice(0, 2).join(', ')} and ${to.length - 2} more` : to.join(' and ')}, who ${to.length > 1 ? 'haven’t' : 'hasn’t'} opened it ${days === 1 ? 'a day' : `${days} days`} after you shared it.`,
      group: { key: `autoremind:${u.id}`, item: f.name, many: (n) => ({ title: `Reminders went out about ${n} files`, body: 'To the people who hadn’t opened them, in your name.', link: '/drive/sharedbyme' }) } });
  }
  return sent;
}

export default function fileRoutes({ maxUploadBytes }) {
  const r = Router();
  // After any change, the search index catches up within a couple of seconds.
  // and anyone with the file open is checked for what they may do now (sharing, locking, trash).
  r.use((req, res, next) => { if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 300) { indexSoon(); recheckSoon(); } }); next(); });

  // List: ?view=mine|shared|recent|trash|search & parent= & q= (search: & type= & owner=me|others & modified=days)
  // Suggested files at the top of My Drive (suggested.js).
  r.get('/suggested', (req, res) => res.json(suggestedFor(req.user.id)));

  // Home → Shared with you: what people shared with you directly in the last two weeks (that you can
  // still open), newest first, with who and when.
  // Your documents with suggestions from other people waiting for an answer, latest first:
  // [{ file: { id, name, kind }, count, from: [names], at, link }].
  r.get('/suggestions/for-me', (req, res) => res.json(suggestionsWaitingFor(req.user.id)));

  // How many files someone else changed since you last opened them (the number beside Recent in Drive). → { count }
  r.get('/changed-count', (req, res) => res.json({ count: changedFilesFor(req.user.id).length }));
  // How many things were shared with you since you last looked at Shared with me and not opened yet (the number beside it in Drive). → { count }
  r.get('/shared-new-count', (req, res) => {
    const me = req.user.id;
    const at = q("SELECT at FROM list_visits WHERE user_id = ? AND list = 'shared'").get(me)?.at;
    if (!at) return res.json({ count: 0 });
    const rows = q(`SELECT f.id FROM shares s JOIN files f ON f.id = s.file_id
                    WHERE s.user_id = ? AND s.direct_role IS NOT NULL AND s.shared_at > ? AND s.shared_by IS NOT NULL AND s.shared_by != ? AND f.trashed = 0 AND f.is_drive = 0
                      AND (s.expires_at IS NULL OR s.expires_at > ?)
                      AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = f.id AND v.user_id = s.user_id AND v.last_at >= s.shared_at)
                      AND NOT EXISTS (SELECT 1 FROM folder_visits fv WHERE fv.folder_id = f.id AND fv.user_id = s.user_id AND fv.at >= s.shared_at)
                    LIMIT 200`).all(me, at, me, Date.now());
    res.json({ count: rows.filter((x) => roleFor(x.id, me)).length });
  });
  // Your files that someone you shared them with by name hasn't opened yet (Home's "Waiting to be opened"), longest waiting
  // first: [{ id, name, kind, not_opened_by: [names], waiting_since, reminded_today }] (reminded_today: everyone was, so Remind has nothing to send).
  r.get('/waiting-open', (req, res) => {
    const me = req.user.id, t = Date.now();
    if (!q('SELECT view_history FROM orgs WHERE id = ?').get(req.user.org_id)?.view_history) return res.json([]);
    const rows = q(`SELECT f.id, f.name, f.kind, f.auto_remind, f.auto_remind_days, u.name AS uname, u.username, s.shared_at, s.reminded_at, s.reminded_auto FROM shares s JOIN files f ON f.id = s.file_id JOIN users u ON u.id = s.user_id
                    WHERE f.owner_id = ? AND f.trashed = 0 AND f.is_drive = 0 AND f.kind != 'folder' AND s.direct_role IS NOT NULL AND s.user_id != ? AND u.disabled = 0 AND u.hide_views = 0
                      AND (s.expires_at IS NULL OR s.expires_at > ?)
                      AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id)
                    ORDER BY s.shared_at IS NULL, s.shared_at, u.name COLLATE NOCASE LIMIT 500`).all(me, me, t);
    const out = new Map();
    for (const x of rows) {
      const o = out.get(x.id) || { id: x.id, name: x.name, kind: x.kind, not_opened_by: [], waiting_since: x.shared_at, reminded_today: true };
      o.not_opened_by.push(x.uname || x.username);
      if (!(x.reminded_at > t - 864e5)) o.reminded_today = false;
      // reminded_at: the latest reminder to someone still waiting (reminded_auto: it was the automatic one).
      if (x.reminded_at && !(o.reminded_at >= x.reminded_at)) { o.reminded_at = x.reminded_at; if (x.reminded_auto) o.reminded_auto = true; else delete o.reminded_auto; }
      // remind_at: with your automatic reminder on, when the next one goes out (to whoever was never reminded).
      if (x.auto_remind === me && !x.reminded_at && x.shared_at) o.remind_at = Math.min(o.remind_at ?? Infinity, x.shared_at + (x.auto_remind_days || AUTO_REMIND_DAYS) * 864e5);
      out.set(x.id, o);
    }
    res.json([...out.values()].slice(0, 50));
  });
  // What colleagues asked you to look at and you haven't opened since (Home's "Asked of you"), latest ask first:
  // [{ id, name, kind, asked_by, asked_note?, asked_at }]. Shared with you by name or through a group.
  r.get('/asked-of-me', (req, res) => {
    const me = req.user.id;
    const rows = q(`SELECT f.id, f.name, f.kind, f.mime, rb.name AS asked_by, s.reminded_note AS asked_note, s.reminded_at AS asked_at
                    FROM shares s JOIN files f ON f.id = s.file_id JOIN users rb ON rb.id = s.reminded_by
                    WHERE s.user_id = ? AND s.reminded_by != ? AND f.trashed = 0 AND f.kind != 'folder' AND (s.expires_at IS NULL OR s.expires_at > ?)
                    ORDER BY s.reminded_at DESC LIMIT 30`).all(me, me, Date.now());
    res.json(rows.filter((x) => roleFor(x.id, me)).slice(0, 12).map(({ asked_note: note, ...x }) => ({ ...x, ...(note && { asked_note: note }) })));
  });
  // "Not now": take a colleague's ask off your lists without opening the file (they aren't told).
  r.delete('/:id/asked', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const n = q('UPDATE shares SET reminded_by = NULL, reminded_note = NULL WHERE file_id = ? AND user_id = ? AND reminded_by IS NOT NULL').run(f.id, req.user.id).changes;
    res.json({ dismissed: n > 0 });
  });
  r.get('/shared-recently', (req, res) => {
    const me = req.user.id;
    const rows = q(`SELECT f.id, f.name, f.kind, f.mime, s.role, s.shared_at, u.name AS by_name, rb.name AS asked_by FROM shares s JOIN files f ON f.id = s.file_id
                    LEFT JOIN users u ON u.id = s.shared_by LEFT JOIN users rb ON rb.id = s.reminded_by
                    WHERE s.user_id = ? AND s.direct_role IS NOT NULL AND s.shared_at > ? AND (s.shared_by IS NULL OR s.shared_by != ?) AND f.trashed = 0
                      AND (s.expires_at IS NULL OR s.expires_at > ?)
                    ORDER BY s.shared_at DESC LIMIT 30`).all(me, Date.now() - 14 * 864e5, me, Date.now());
    // unopened: you haven't opened the file (or looked into the folder) since it was shared with you.
    const idsJson = JSON.stringify(rows.map((x) => x.id));
    const opened = new Map([...q('SELECT file_id AS id, last_at AS at FROM file_views WHERE user_id = ? AND file_id IN (SELECT value FROM json_each(?))').all(me, idsJson),
      ...q('SELECT folder_id AS id, at FROM folder_visits WHERE user_id = ? AND folder_id IN (SELECT value FROM json_each(?))').all(me, idsJson)].map((x) => [x.id, x.at]));
    // asked_by: who reminded you to look at it (while it's unopened).
    res.json(rows.filter((x) => roleFor(x.id, me)).slice(0, 6).map(({ asked_by: asked, ...x }) => {
      const unopened = !(opened.get(x.id) >= x.shared_at);
      return { ...x, ...(unopened && { unopened: true }), ...(unopened && asked && { asked_by: asked }) };
    }));
  });

  r.get('/', (req, res) => {
    const me = req.user.id;
    const org = req.user.org_id;
    const view = req.query.view || 'mine';
    let rows;
    if (view === 'mine') {
      if (req.query.parent) {
        const parent = loadFile(req.query.parent, req.user);
        if (parent.kind !== 'folder') throw bad('Not a folder');
        rows = q(`SELECT ${COLS} ${FROM} WHERE f.parent_id = ? AND f.trashed = 0 ${ORDER}`).all(parent.id);
        rows = rows.map((f) => publicFile(f, parent.role));
        for (const f of rows) if (f.owner_id === me) f.role = 'owner';
        // New: what someone else added here since your last visit, until you open it (not noted for an assistant's listing).
        const since = req.apiToken ? q('SELECT prev_at FROM folder_visits WHERE user_id = ? AND folder_id = ?').get(me, parent.id)?.prev_at ?? null : visitFolder(me, parent.id);
        if (since) {
          const openedAt = new Map(q('SELECT file_id, last_at FROM file_views WHERE user_id = ? AND file_id IN (SELECT value FROM json_each(?))').all(me, JSON.stringify(rows.map((f) => f.id))).map((x) => [x.file_id, x.last_at]));
          const arrived = arrivals(rows.map((f) => f.id));
          for (const f of rows) {
            const a = newTo(f, me, since, arrived, openedAt);
            if (a) Object.assign(f, { new_since_visit: true, new_by_name: a.name, ...(a.moved && { new_moved: true }) });
          }
        }
      } else {
        rows = q(`SELECT ${COLS} ${FROM} WHERE f.owner_id = ? AND f.parent_id IS NULL AND f.is_drive = 0 AND f.trashed = 0 ${ORDER}`)
          .all(me).map((f) => publicFile(f, 'owner'));
      }
    } else if (view === 'shared') {
      // Shared with you, and shared with everyone in your company (by someone else).
      // Newest shared first (when that's known), then by name; with who shared it, and when.
      rows = q(`SELECT ${COLS}, s.role, s.shared_at, sb.name AS shared_by_name, s.shared_note, s.direct_role IS NOT NULL AS direct, s.expires_at AS share_ends, rb.name AS asked_by, s.reminded_note AS asked_note ${FROM} JOIN shares s ON s.file_id = f.id
                LEFT JOIN users sb ON sb.id = s.shared_by LEFT JOIN users rb ON rb.id = s.reminded_by
                WHERE s.user_id = ? AND f.trashed = 0 AND f.is_drive = 0 AND ${REACHABLE}
                ORDER BY s.shared_at IS NULL, s.shared_at DESC, (f.kind = 'folder') DESC, f.name COLLATE NOCASE`).all(me, org, org);
      // unopened: shared with you by someone and not opened (a folder: not looked into) since. New: those shared since you last
      // looked at this list (not noted for an assistant's listing).
      const since = req.apiToken ? q("SELECT prev_at FROM list_visits WHERE user_id = ? AND list = 'shared'").get(me)?.prev_at ?? null : visitList(me, 'shared');
      const sent = rows.filter((f) => f.direct && f.shared_at && f.shared_by_name);
      const idsJson = JSON.stringify(sent.map((f) => f.id));
      const opened = new Map([...q('SELECT file_id AS id, last_at AS at FROM file_views WHERE user_id = ? AND file_id IN (SELECT value FROM json_each(?))').all(me, idsJson),
        ...q('SELECT folder_id AS id, at FROM folder_visits WHERE user_id = ? AND folder_id IN (SELECT value FROM json_each(?))').all(me, idsJson)].map((x) => [x.id, x.at]));
      for (const f of sent) if (!(opened.get(f.id) >= f.shared_at)) { f.unopened = true; if (since && f.shared_at > since) f.new_shared = true; }
      // asked_by: who reminded you to look at it (until you open it).
      // (what you have through a group counts as unopened here while you have no opening of it on record)
      const never = (f) => !f.direct && f.kind !== 'folder' && !q('SELECT 1 FROM file_views WHERE file_id = ? AND user_id = ?').get(f.id, me);
      for (const f of rows) { if (!f.asked_by || !(f.unopened || never(f))) { delete f.asked_by; delete f.asked_note; } else if (!f.asked_note) delete f.asked_note; }
      const ids = new Set(rows.map((f) => f.id));
      const company = q(`SELECT ${COLS}, f.org_role AS role ${FROM} WHERE f.org_role IS NOT NULL AND u.org_id = ? AND f.owner_id != ? AND f.trashed = 0 AND f.is_drive = 0 ${ORDER}`).all(org, me)
        .filter((f) => !ids.has(f.id)).map((f) => ({ ...f, role: roleFor(f.id, me) || f.role }));
      rows = [...rows, ...company];
    } else if (view === 'sharedbyme') {
      // Yours that other people can open: shared with people (until it ends), with groups, or with
      // everyone in the company, with who, in words ("Kim Park", "Design (group)", "Everyone at Acme", "Anyone with the link").
      rows = q(`SELECT ${COLS} ${FROM} WHERE f.owner_id = ? AND f.trashed = 0 AND f.is_drive = 0 AND (
                  f.org_role IS NOT NULL
                  OR EXISTS (SELECT 1 FROM shares s WHERE s.file_id = f.id AND s.direct_role IS NOT NULL AND (s.expires_at IS NULL OR s.expires_at > ?))
                  OR EXISTS (SELECT 1 FROM group_shares g WHERE g.file_id = f.id)) ${ORDER}`).all(me, Date.now())
        .map((f) => {
          const people = q(`SELECT u.name, u.username, u.org_id, u.disabled, u.hide_views, s.shared_at, s.reminded_at,
                              EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id) AS opened
                            FROM shares s JOIN users u ON u.id = s.user_id
                            WHERE s.file_id = ? AND s.direct_role IS NOT NULL AND (s.expires_at IS NULL OR s.expires_at > ?) ORDER BY u.name COLLATE NOCASE`).all(f.id, Date.now());
          // not_opened_by: the people among them with no opening on record (files only; nobody who hides their openings; not when the company turned that off).
          const waiting = f.kind !== 'folder' && historyOn(f.id) ? people.filter((p) => !p.opened && !p.disabled && !p.hide_views).map((p) => p.name || p.username) : [];
          const groups = q('SELECT gr.name FROM group_shares g JOIN groups gr ON gr.id = g.group_id WHERE g.file_id = ? ORDER BY gr.name COLLATE NOCASE').all(f.id);
          const orgName = f.org_role ? q('SELECT name FROM orgs WHERE id = ?').get(org)?.name : null;
          const shared_with = [...(orgName ? [`Everyone at ${orgName}`] : []), ...groups.map((g) => `${g.name} (group)`), ...people.map((p) => `${p.name || p.username}${p.org_id !== org ? ' (outside)' : ''}`),
            // …and anyone holding a link for people without an account that still works (not a file request: that only takes files in).
            ...(q("SELECT 1 FROM share_links WHERE file_id = ? AND mode != 'upload' AND (expires_at IS NULL OR expires_at > ?) LIMIT 1").get(f.id, Date.now()) ? ['Anyone with the link'] : [])];
          const asked = f.kind !== 'folder' ? q('SELECT tell_opened, auto_remind, auto_remind_days, auto_remind_note FROM files WHERE id = ?').get(f.id) : {};
          // auto_days: you asked for the automatic reminder, after this many days; auto_next: when the next one goes out
          // (the earliest of the people who haven't opened it and were never reminded; absent when nobody is left to remind)
          const autoDays = asked.auto_remind === me && historyOn(f.id) ? asked.auto_remind_days || AUTO_REMIND_DAYS : 0;
          const nexts = autoDays ? people.filter((p) => !p.opened && !p.disabled && !p.hide_views && !p.reminded_at && p.shared_at).map((p) => p.shared_at + autoDays * 864e5) : [];
          // links: how many links for people without an account still work on it, of either kind (Stop sharing offers to stop them too).
          const liveLinks = q('SELECT COUNT(*) AS n FROM share_links WHERE file_id = ? AND (expires_at IS NULL OR expires_at > ?)').get(f.id, Date.now()).n;
          return { ...publicFile(f, 'owner'), shared_with, ...(liveLinks && { links: liveLinks }), ...(waiting.length && { not_opened_by: waiting }), ...(f.kind !== 'folder' && historyOn(f.id) && { can_tell: true }), ...(asked.tell_opened === me && { telling: true }), ...(asked.auto_remind === me && { auto_days: asked.auto_remind_days || AUTO_REMIND_DAYS, ...(asked.auto_remind_note && { auto_note: asked.auto_remind_note }), ...(nexts.length && { auto_next: Math.min(...nexts) }) }) }; // telling: you asked to be told when it's opened
        });
    } else if (view === 'drives') {
      // The shared drives you're a member of (or own), by name, with how many people are in each.
      rows = q(`SELECT ${COLS} ${FROM} WHERE f.is_drive = 1 AND f.trashed = 0 AND (u.org_id = ? OR f.id IN (SELECT file_id FROM shares WHERE user_id = ?)) AND ${REACHABLE} ORDER BY f.name COLLATE NOCASE`)
        .all(org, me, org, org).map((f) => ({ ...publicFile(f), role: f.owner_id === me ? 'owner' : roleFor(f.id, me) })).filter((f) => f.role)
        .map((f) => ({ ...f, members: audienceFor(f.id).length }));
    } else if (view === 'recent') {
      // Yours, and what you can open through sharing: shared with you or your company, and anything
      // inside folders and shared drives shared that way (a colleague's new file in the team drive).
      rows = q(`WITH RECURSIVE acc(id) AS (
                  SELECT s2.file_id FROM shares s2 JOIN files f1 ON f1.id = s2.file_id WHERE s2.user_id = ? AND f1.trashed = 0
                  UNION SELECT f2.id FROM files f2 JOIN users u2 ON u2.id = f2.owner_id WHERE f2.org_role IS NOT NULL AND u2.org_id = ? AND f2.trashed = 0
                  UNION SELECT f3.id FROM files f3 JOIN acc ON f3.parent_id = acc.id WHERE f3.trashed = 0)
                SELECT ${COLS} ${FROM}
                WHERE (f.owner_id = ? OR f.id IN (SELECT id FROM acc)) AND f.kind != 'folder' AND f.trashed = 0 AND ${REACHABLE}
                ORDER BY f.updated_at DESC LIMIT 80`).all(me, org, me, org, org)
        .map((f) => ({ ...f, role: f.owner_id === me ? 'owner' : roleFor(f.id, me) })).filter((f) => f.role).slice(0, 50); // a trashed folder above, or sharing switched off between companies
    } else if (view === 'starred') {
      rows = q(`SELECT ${COLS}, CASE WHEN f.owner_id = ? THEN 'owner' ELSE NULL END AS role ${FROM}
                JOIN file_stars st ON st.file_id = f.id AND st.user_id = ?
                WHERE f.trashed = 0 ${ORDER}`).all(me, me)
        .map((f) => ({ ...f, role: roleFor(f.id, me) })).filter((f) => f.role); // only what you can still open
    } else if (view === 'label') {
      // Your files and folders with this label (that you can still open).
      rows = q(`SELECT ${COLS} ${FROM} JOIN file_labels fl ON fl.file_id = f.id AND fl.user_id = ? AND fl.label = ?
                WHERE f.trashed = 0 ${ORDER}`).all(me, String(req.query.label || ''))
        .map((f) => ({ ...f, role: f.owner_id === me ? 'owner' : roleFor(f.id, me) })).filter((f) => f.role);
    } else if (view === 'trash') {
      // With when each goes for good, when the company empties the trash after a while.
      const days = q('SELECT o.trash_days FROM orgs o JOIN users u ON u.org_id = o.id WHERE u.id = ?').get(me)?.trash_days ?? 30;
      // Its owner on legal hold: kept until that's lifted.
      const goesFor = (f) => (onHold(f.owner_id) ? { kept: true } : days > 0 ? { deletes_at: (f.trashed_at || f.updated_at) + days * 864e5 } : {});
      rows = q(`SELECT ${COLS} ${FROM} WHERE f.owner_id = ? AND f.trashed = 1 ORDER BY f.trashed_at DESC, f.updated_at DESC`)
        .all(me).map((f) => ({ ...publicFile(f, 'owner'), ...goesFor(f) }));
      // And what anyone deleted in the shared drives you can edit: the drive's editors restore it or delete it for good.
      const mineIds = new Set(rows.map((f) => f.id));
      for (const d of q('SELECT id, name FROM files WHERE is_drive = 1 AND trashed = 0').all()) {
        if (!atLeast(roleFor(d.id, me), 'editor')) continue;
        const inside = q(`SELECT ${COLS} ${FROM} WHERE f.trashed = 1 AND f.id IN (SELECT value FROM json_each(?)) ORDER BY f.trashed_at DESC`).all(JSON.stringify(subtreeIds(d.id).filter((id) => id !== d.id)));
        for (const f of inside) if (!mineIds.has(f.id)) rows.push({ ...publicFile(f, f.owner_id === me ? 'owner' : 'editor'), drive_name: d.name, ...goesFor(f) });
        for (const f of rows) if (mineIds.has(f.id) && inside.some((x) => x.id === f.id)) f.drive_name = d.name;
      }
      rows.sort((a, b) => (b.trashed_at || 0) - (a.trashed_at || 0));
    } else if (view === 'search') {
      // By name, or by the words inside (documents, spreadsheets, presentations, text and Office files).
      // (accents don't matter; the words of a name in any order: "march budget" finds "Budget for March.xlsx")
      const nameWords = fold(String(req.query.q || '')).split(/\s+/).filter(Boolean).slice(0, 8);
      const nameLikes = nameWords.map((w) => `%${w.replace(/[%_\\]/g, (c) => '\\' + c)}%`);
      const named = nameWords.map(() => "fold(f.name || ' ' || COALESCE(f.description, '')) LIKE ? ESCAPE '\\'").join(' AND ') || '1';
      const inside = contentMatches(req.query.q);
      const ids = JSON.stringify([...inside.keys()]);
      // Filters: the kind of file, whose it is, and when it last changed.
      const extra = [], args = [];
      const type = SEARCH_TYPES[req.query.type];
      if (req.query.type && !type) throw bad('Unknown file type');
      if (type) extra.push(type);
      if (req.query.owner === 'me') { extra.push('f.owner_id = ?'); args.push(me); }
      else if (req.query.owner === 'others') { extra.push('f.owner_id != ?'); args.push(me); }
      const days = Number(req.query.modified);
      if (req.query.modified && !(days > 0)) throw bad('Bad date filter');
      if (days > 0) { extra.push('f.updated_at >= ?'); args.push(Date.now() - days * 864e5); }
      // changed=1: only what someone else changed since you last opened it (as the list marks “Changed”).
      if (req.query.changed && req.query.changed !== '1') throw bad('Bad changed filter');
      if (req.query.changed) {
        extra.push(`f.kind != 'folder' AND COALESCE(f.updated_by, f.owner_id) != ? AND f.id IN (SELECT v.file_id FROM file_views v WHERE v.user_id = ?
          AND f.updated_at > MAX(CASE WHEN v.shown_at > 0 THEN v.shown_at ELSE v.last_at END, COALESCE(v.seen_at, 0)))`);
        args.push(me, me);
      }
      // approval=pending|approved|rejected: where the file's latest approval request stands (as the list says beside its name).
      if (req.query.approval && !['pending', 'approved', 'rejected'].includes(req.query.approval)) throw bad('Bad approval filter');
      if (req.query.approval) { extra.push("(SELECT a.status FROM approvals a WHERE a.file_id = f.id AND a.status != 'cancelled' ORDER BY a.created_at DESC LIMIT 1) = ?"); args.push(req.query.approval); }
      // signature=pending|complete|declined: where the file's latest signature request stands.
      if (req.query.signature && !['pending', 'complete', 'declined'].includes(req.query.signature)) throw bad('Bad signature filter');
      if (req.query.signature) { extra.push("(SELECT sr.status FROM sign_requests sr WHERE sr.file_id = f.id AND sr.status != 'cancelled' ORDER BY sr.created_at DESC LIMIT 1) = ?"); args.push(req.query.signature); }
      if (req.query.label) { extra.push('f.id IN (SELECT file_id FROM file_labels WHERE user_id = ? AND label = ?)'); args.push(me, String(req.query.label)); } // one of your labels
      // Yours, what's shared with you or your company, and everything inside folders shared that way.
      rows = q(`WITH RECURSIVE acc(id) AS (
                  SELECT s2.file_id FROM shares s2 JOIN files f1 ON f1.id = s2.file_id WHERE s2.user_id = ? AND f1.trashed = 0
                  UNION SELECT f2.id FROM files f2 JOIN users u2 ON u2.id = f2.owner_id WHERE f2.org_role IS NOT NULL AND u2.org_id = ? AND f2.trashed = 0
                  UNION SELECT f3.id FROM files f3 JOIN acc ON f3.parent_id = acc.id WHERE f3.trashed = 0)
                SELECT ${COLS} ${FROM}
                WHERE (f.owner_id = ? OR f.id IN (SELECT id FROM acc)) AND f.trashed = 0
                  AND ((${named}) OR f.id IN (SELECT value FROM json_each(?))) AND ${REACHABLE}
                  ${extra.map((x) => `AND (${x})`).join(' ')}
                ${ORDER} LIMIT 200`).all(me, org, me, ...nameLikes, ids, org, org, ...args)
        .map((f) => ({ ...f, role: f.owner_id === me ? 'owner' : roleFor(f.id, me) })).filter((f) => f.role); // a trashed folder above, or sharing switched off between companies

      // Name matches first, then the best content matches; each content match says where it matched.
      const rank = new Map([...inside.keys()].map((id, i) => [id, i]));
      const byName = (f) => nameWords.every((w) => fold(f.name).includes(w));
      rows = rows.map((f) => (inside.has(f.id) && !byName(f) ? { ...f, match: inside.get(f.id) } : f))
        .sort((a, b) => (byName(b) - byName(a)) || ((rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)));
      // A presentation or spreadsheet matched inside: where (the slide, or the sheet and cell), to open it there.
      for (const f of rows) {
        // A text or code file (shown as its lines): the line the words are on, to open it there.
        if (f.match && f.kind === 'file' && TEXT_PREVIEW.test(f.name) && !/\.(md|markdown|csv|tsv)$/i.test(f.name)) {
          try {
            const at = lineOfMatch(sourceTextOf({ ...f, storage: q('SELECT storage FROM files WHERE id = ?').get(f.id).storage }).text, req.query.q);
            if (at) { f.place_line = at.line; f.place_words = at.words; }
          } catch { /* not readable as text: opened at its top */ }
          continue;
        }
        if (!f.match || !['slides', 'sheet', 'doc'].includes(f.kind)) continue;
        let json; try { json = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}'); } catch { continue; }
        const at = placeOfMatch(f.kind, json, req.query.q);
        if (at) { f.place = at.hash; if (at.words) f.place_words = at.words; }
      }
    } else throw bad('Unknown view');
    // Searching, among recent files or starred ones: the folder each is in, by name, when you can open that folder
    // yourself (two "Budget" files, or two "Contracts" folders, told apart).
    if (view === 'search' || view === 'recent' || view === 'starred') {
      const parents = new Map();
      for (const f of rows) {
        if (!f.parent_id) continue;
        if (!parents.has(f.parent_id)) {
          const p = q('SELECT id, name, owner_id FROM files WHERE id = ? AND trashed = 0').get(f.parent_id);
          parents.set(f.parent_id, p && (p.owner_id === me || roleFor(p.id, me)) ? p.name : null);
        }
        if (parents.get(f.parent_id)) f.parent_name = parents.get(f.parent_id);
      }
    }
    // Shortcuts in this folder (or your My Drive), unless asked to leave them out.
    if (view === 'mine' && !req.query.noshortcuts) rows = [...rows, ...shortcutsIn(req.query.parent || null, req.user)];
    // Your stars on what's listed.
    const starred = new Set(q('SELECT file_id FROM file_stars WHERE user_id = ? AND file_id IN (SELECT value FROM json_each(?))').all(me, JSON.stringify(rows.map((f) => f.id))).map((x) => x.file_id));
    const sizes = folderSizes(rows.filter((f) => f.kind === 'folder').map((f) => f.id), view === 'trash');
    const fresh = view === 'trash' ? new Map() : newCommentCounts(me, rows.filter((f) => f.kind !== 'folder').map((f) => f.id));
    // Folders: how many files inside (sub-folders too) someone else changed since you last opened them.
    const changedIn = view === 'trash' ? new Map() : changedInside(me, rows.filter((f) => f.kind === 'folder').map((f) => f.id));
    const newIn = view === 'trash' ? new Map() : newInside(me, rows.filter((f) => f.kind === 'folder').map((f) => f.id));
    // Changed by someone else since you last opened it (files and documents you have opened before; not folders).
    const changedSince = view === 'trash' ? new Set() : new Set(q(`SELECT v.file_id FROM file_views v JOIN files f ON f.id = v.file_id
      WHERE v.user_id = ? AND f.kind != 'folder' AND f.updated_at > MAX(CASE WHEN v.shown_at > 0 THEN v.shown_at ELSE v.last_at END, COALESCE(v.seen_at, 0)) AND COALESCE(f.updated_by, f.owner_id) != ? AND v.file_id IN (SELECT value FROM json_each(?))`)
      .all(me, me, JSON.stringify(rows.map((f) => f.id))).map((x) => x.file_id));
    const labels = new Map();
    for (const x of q('SELECT file_id, label FROM file_labels WHERE user_id = ? AND file_id IN (SELECT value FROM json_each(?)) ORDER BY label COLLATE NOCASE').all(me, JSON.stringify(rows.map((f) => f.id)))) labels.set(x.file_id, [...(labels.get(x.file_id) || []), x.label]);
    // Open tasks about what's listed (made with Add to Tasks, on lists you can see): how many, by the path they link back to.
    const todo = new Map();
    if (view !== 'trash') {
      // (a task about a place inside a file, such as one slide, counts for the file: what follows # is left off)
      for (const x of q(`SELECT CASE WHEN instr(t.link_url, '#') > 0 THEN substr(t.link_url, 1, instr(t.link_url, '#') - 1) ELSE t.link_url END AS url, COUNT(*) AS n
                         FROM tasks t JOIN task_lists l ON l.id = t.list_id
                         WHERE t.done_at IS NULL AND (t.link_url LIKE '/docs/%' OR t.link_url LIKE '/sheets/%' OR t.link_url LIKE '/slides/%' OR t.link_url LIKE '/drive%')
                           AND (l.owner_id = ? OR l.id IN (SELECT list_id FROM task_list_members WHERE user_id = ?)) GROUP BY 1`).all(me, me)) todo.set(x.url, x.n);
    }
    const taskPath = (f) => ({ doc: `/docs/${f.id}`, sheet: `/sheets/${f.id}`, slides: `/slides/${f.id}`, folder: `/drive/folder/${f.id}` }[f.kind] || `/drive?preview=${f.id}`);
    res.json(rows.map((f) => ({ ...f, ...(starred.has(f.id) && { starred: true }), ...(labels.has(f.id) && { labels: labels.get(f.id) }), ...(sizes.has(f.id) && sizes.get(f.id)), ...(fresh.get(f.id) && { new_comments: fresh.get(f.id) }), ...(changedIn.get(f.id) && { changed_inside: changedIn.get(f.id) }), ...(newIn.get(f.id) && { new_inside: newIn.get(f.id) }),
      ...(changedSince.has(f.id) && { changed_since_seen: true, changed_by_names: changersSince(f, me), ...(seenVersion(f, f.role, me) && { seen_version: seenVersion(f, f.role, me) }) }), ...(todo.get(taskPath(f)) && { tasks_open: todo.get(taskPath(f)) }) })));
  });

  // Your labels, with how many of your files (that you can still open, not in the trash) have each.
  // Rename one of your labels everywhere ({ from, to }; to one you already use merges them), or delete it ({ label }).
  r.post('/labels/rename', (req, res) => {
    const from = String(req.body?.from || '');
    const [to] = cleanFileLabels([req.body?.to]);
    if (!from || !to) throw bad('Give the label a name');
    const files = q('SELECT file_id FROM file_labels WHERE user_id = ? AND label = ?').all(req.user.id, from).map((x) => x.file_id);
    tx(() => {
      for (const id of files) {
        q('DELETE FROM file_labels WHERE user_id = ? AND file_id = ? AND label = ?').run(req.user.id, id, from);
        const same = q('SELECT label FROM file_labels WHERE user_id = ? AND file_id = ? AND LOWER(label) = LOWER(?)').get(req.user.id, id, to);
        if (!same) q('INSERT INTO file_labels (user_id, file_id, label) VALUES (?, ?, ?)').run(req.user.id, id, to);
      }
    });
    if (from !== to) {
      const c = q('SELECT color FROM file_label_colors WHERE user_id = ? AND label = ?').get(req.user.id, from);
      if (c) q('INSERT INTO file_label_colors (user_id, label, color) VALUES (?, ?, ?) ON CONFLICT(user_id, label) DO NOTHING').run(req.user.id, to, c.color);
      q('DELETE FROM file_label_colors WHERE user_id = ? AND label = ?').run(req.user.id, from);
      if (!q('SELECT 1 FROM file_label_order WHERE user_id = ? AND label = ?').get(req.user.id, to)) q('UPDATE file_label_order SET label = ? WHERE user_id = ? AND label = ?').run(to, req.user.id, from); // keeps its place
      else q('DELETE FROM file_label_order WHERE user_id = ? AND label = ?').run(req.user.id, from);
    }
    res.json({ label: to, files: files.length });
  });
  // Add one label to several files at once ({ ids, label }); each keeps its others. All or none.
  r.post('/labels/add', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))] : [];
    if (!ids.length || ids.length > 500) throw bad('Pick up to 500 files');
    const [label] = cleanFileLabels([req.body?.label]);
    if (!label) throw bad('Give the label a name');
    const files = ids.map((id) => loadFile(id, req.user));
    for (const f of files) {
      const have = q('SELECT label FROM file_labels WHERE user_id = ? AND file_id = ?').all(req.user.id, f.id).map((x) => x.label);
      if (!have.some((l) => l.toLowerCase() === label.toLowerCase()) && have.length >= MAX_FILE_LABELS) throw bad(`“${f.name}” already has ${MAX_FILE_LABELS} labels`);
    }
    // A name you already use (whatever the capitals) is used as you wrote it before.
    const known = q('SELECT label FROM file_labels WHERE user_id = ? AND LOWER(label) = LOWER(?) LIMIT 1').get(req.user.id, label)?.label || label;
    let added = 0;
    tx(() => {
      for (const f of files) {
        if (q('SELECT 1 FROM file_labels WHERE user_id = ? AND file_id = ? AND LOWER(label) = LOWER(?)').get(req.user.id, f.id, known)) continue;
        q('INSERT INTO file_labels (user_id, file_id, label) VALUES (?, ?, ?)').run(req.user.id, f.id, known); added++;
      }
    });
    res.json({ label: known, added });
  });
  r.post('/labels/delete', (req, res) => {
    const label = String(req.body?.label || '');
    const n = q('DELETE FROM file_labels WHERE user_id = ? AND label = ?').run(req.user.id, label).changes;
    q('DELETE FROM file_label_colors WHERE user_id = ? AND label = ?').run(req.user.id, label);
    q('DELETE FROM file_label_order WHERE user_id = ? AND label = ?').run(req.user.id, label);
    res.json({ files: n });
  });

  // Starred folders, for the Drive sidebar: the ones you can still open, by name (at most 20).
  const starredFolders = (userId) => q(`SELECT f.id, f.name, f.color FROM files f JOIN file_stars st ON st.file_id = f.id AND st.user_id = ?
                    WHERE f.kind = 'folder' AND f.trashed = 0 ORDER BY st.position IS NULL, st.position, f.name COLLATE NOCASE`).all(userId)
    .filter((f) => roleFor(f.id, userId)).slice(0, 20).map((f) => ({ id: f.id, name: f.name, ...(f.color && { color: f.color }) }));
  r.get('/starred-folders', (req, res) => res.json(starredFolders(req.user.id)));
  // Put them in your order: the ids given first, in that order, then the rest as they were.
  r.put('/starred-folders/order', (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))];
    const mine = starredFolders(req.user.id).map((f) => f.id);
    if (ids.some((id) => !mine.includes(id))) throw notFound('Not one of your starred folders');
    const order = [...ids, ...mine.filter((id) => !ids.includes(id))];
    tx(() => order.forEach((id, i) => q('UPDATE file_stars SET position = ? WHERE user_id = ? AND file_id = ?').run(i + 1, req.user.id, id)));
    res.json(starredFolders(req.user.id));
  });

  r.get('/labels', (req, res) => {
    const rows = q(`SELECT fl.label, fl.file_id FROM file_labels fl JOIN files f ON f.id = fl.file_id WHERE fl.user_id = ? AND f.trashed = 0`).all(req.user.id)
      .filter((x) => roleFor(x.file_id, req.user.id));
    const counts = new Map();
    for (const x of rows) counts.set(x.label, (counts.get(x.label) || 0) + 1);
    const colors = new Map(q('SELECT label, color FROM file_label_colors WHERE user_id = ?').all(req.user.id).map((x) => [x.label, x.color]));
    const pos = new Map(q('SELECT label, position FROM file_label_order WHERE user_id = ?').all(req.user.id).map((x) => [x.label, x.position]));
    res.json([...counts].map(([name, count]) => ({ name, count, ...(colors.has(name) && { color: colors.get(name) }) }))
      .sort((a, b) => (pos.get(a.name) ?? Infinity) - (pos.get(b.name) ?? Infinity) || a.name.localeCompare(b.name)));
  });
  // Your labels in the order given ({ labels }): Move up / Move down on the left. Never placed ones come after, by name.
  r.put('/labels/order', (req, res) => {
    const labels = [...new Set((Array.isArray(req.body?.labels) ? req.body.labels : []).map((l) => String(l)).filter(Boolean))].slice(0, 500);
    tx(() => {
      q('DELETE FROM file_label_order WHERE user_id = ?').run(req.user.id);
      labels.forEach((l, i) => q('INSERT INTO file_label_order (user_id, label, position) VALUES (?, ?, ?)').run(req.user.id, l.slice(0, 60), i + 1));
    });
    res.json({ ok: true });
  });
  r.put('/labels/color', (req, res) => {
    const label = String(req.body?.label || '');
    const color = req.body?.color || null;
    if (!label) throw bad('Which label?');
    if (color && !FILE_LABEL_COLORS.includes(color)) throw bad('Choose one of the colours');
    if (color) q('INSERT INTO file_label_colors (user_id, label, color) VALUES (?, ?, ?) ON CONFLICT(user_id, label) DO UPDATE SET color = excluded.color').run(req.user.id, label, color);
    else q('DELETE FROM file_label_colors WHERE user_id = ? AND label = ?').run(req.user.id, label);
    res.json({ label, color });
  });

  // Download several files and folders as one .zip; documents, spreadsheets and presentations as
  // Word, Excel and PowerPoint files (or OpenDocument). Only what you can open, and not what's in the bin.
  // ?label=Invoices instead of ids: everything with that label of yours (that you can still open).
  r.get('/zip', async (req, res) => {
    const label = req.query.label !== undefined ? String(req.query.label).trim() : null;
    const ids = label !== null
      ? q('SELECT file_id FROM file_labels WHERE user_id = ? AND label = ?').all(req.user.id, label).map((x) => x.file_id)
        .filter((id) => { try { return !loadFile(id, req.user).trashed; } catch { return false; } }).slice(0, 500)
      : String(req.query.ids || '').split(',').filter(Boolean).slice(0, 500);
    if (!ids.length) throw label !== null ? notFound('Nothing has that label') : bad('Choose files to download');
    const entries = [];
    let total = 0;
    const used = new Set();
    // Documents, spreadsheets and presentations as Word, Excel and PowerPoint, or OpenDocument (?format=odf, or your choice in Settings).
    const odf = (req.query.format || q('SELECT file_format FROM users WHERE id = ?').get(req.user.id)?.file_format) === 'odf';
    const unique = (p) => { let n = p, i = 1; while (used.has(n.toLowerCase())) { const dot = p.lastIndexOf('.'); n = dot > p.lastIndexOf('/') ? `${p.slice(0, dot)} (${i})${p.slice(dot)}` : `${p} (${i})`; i++; } used.add(n.toLowerCase()); return n; };
    const safe = (name) => String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'untitled';
    const add = (f, dir) => {
      if (entries.length >= MAX_ZIP_FILES) throw bad('Too many files for one download');
      if (f.kind === 'folder') {
        const here = unique(`${dir}${safe(f.name)}`);
        entries.push({ folder: true, path: `${here}/` });
        for (const c of q("SELECT id, name, kind, size, storage, content, mime, no_download FROM files WHERE parent_id = ? AND trashed = 0 ORDER BY name").all(f.id)) add(c, `${here}/`);
        return;
      }
      if (!mayTakeAway(f, roleFor(f.id, req.user.id))) return; // view only: left out
      if (f.kind === 'file') { total += f.size || 0; if (total > MAX_ZIP_BYTES) throw bad('More than 2 GB: download fewer files at a time'); }
      const ext = (odf ? { doc: '.odt', sheet: '.ods', slides: '.odp' } : { doc: '.docx', sheet: '.xlsx', slides: '.pptx' })[f.kind] || '';
      entries.push({ f, path: unique(`${dir}${safe(f.name)}${ext && !f.name.toLowerCase().endsWith(ext) ? ext : ''}`) });
    };
    for (const id of ids) {
      const f = loadFile(id, req.user);
      if (f.trashed) continue;
      add(q('SELECT id, name, kind, size, storage, content, mime, no_download FROM files WHERE id = ?').get(f.id), '');
    }
    const zip = new JSZip();
    for (const e of entries) {
      if (e.folder) { zip.folder(e.path); continue; }
      const { f } = e;
      if (f.kind === 'file') zip.file(e.path, fs.createReadStream(path.join(FILES_DIR, f.storage)), { binary: true });
      else zip.file(e.path, await exportedAs(q('SELECT * FROM files WHERE id = ?').get(f.id), odf ? { doc: 'odt', sheet: 'ods', slides: 'odp' }[f.kind] : EXPORT_AS[f.kind]));
    }
    const one = label === null && ids.length === 1 ? q('SELECT name FROM files WHERE id = ?').get(ids[0])?.name : null;
    const name = `${label !== null ? safe(label) : one ? safe(one) : 'Workspace files'}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'STORE' }).on('error', (err) => res.destroy(err)).pipe(res);
  });

  r.get('/usage', (req, res) => {
    const used = q('SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE owner_id = ?').get(req.user.id).n;
    let disk = null;
    try { const s = fs.statfsSync(FILES_DIR); disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch {}
    res.json({ used, disk });
  });

  // Where your space goes: your files, their older versions, the trash, and the biggest items.
  // Duplicate files: your files (not in the trash) with exactly the same content, whatever they're
  // called, biggest waste first. Only files of a size another file also has are read (and their
  // fingerprints kept), at most a few GB per look; { groups, incomplete } says if it stopped early.
  r.get('/duplicates', async (req, res) => {
    const same = q(`SELECT f.id, f.name, f.size, f.storage, f.parent_id, f.updated_at, p.name AS folder_name
                    FROM files f LEFT JOIN files p ON p.id = f.parent_id
                    WHERE f.owner_id = ? AND f.kind = 'file' AND f.trashed = 0 AND f.size > 0 AND f.storage IS NOT NULL
                      AND f.size IN (SELECT size FROM files WHERE owner_id = ? AND kind = 'file' AND trashed = 0 AND size > 0 GROUP BY size HAVING COUNT(*) > 1)
                    ORDER BY f.size DESC`).all(req.user.id, req.user.id);
    let budget = DUPLICATE_READ_BYTES, incomplete = false;
    const byHash = new Map();
    for (const f of same) {
      let hash = q('SELECT sha256 FROM file_hashes WHERE storage = ?').get(f.storage)?.sha256;
      if (!hash) {
        if (budget < f.size) { incomplete = true; continue; }
        budget -= f.size;
        try { hash = await hashFile(path.join(FILES_DIR, f.storage)); } catch { continue; }
        q('INSERT OR REPLACE INTO file_hashes (storage, sha256) VALUES (?, ?)').run(f.storage, hash);
      }
      const k = `${f.size}:${hash}`;
      byHash.set(k, [...(byHash.get(k) || []), { id: f.id, name: f.name, size: f.size, folder: f.parent_id ? { id: f.parent_id, name: f.folder_name } : null, updated_at: f.updated_at }]);
    }
    const groups = [...byHash.values()].filter((g) => g.length > 1)
      .map((files) => ({ size: files[0].size, wasted: files[0].size * (files.length - 1), files: files.sort((a, b) => b.updated_at - a.updated_at) }))
      .sort((a, b) => b.wasted - a.wasted).slice(0, 100);
    res.json({ groups, wasted: groups.reduce((n, g) => n + g.wasted, 0), incomplete });
  });

  r.get('/storage', (req, res) => {
    const me = req.user.id;
    const sum = (sql) => q(sql).get(me).n;
    const org = q('SELECT quota_mb FROM orgs WHERE id = ?').get(req.user.org_id);
    const largest = q(`SELECT f.id, f.name, f.kind, f.size, f.trashed, f.parent_id,
                         (SELECT COUNT(*) FROM file_versions v WHERE v.file_id = f.id) AS versions,
                         (SELECT COALESCE(SUM(v.size), 0) FROM file_versions v WHERE v.file_id = f.id) AS versions_size
                       FROM files f WHERE f.owner_id = ? AND f.kind != 'folder' ORDER BY f.size + versions_size DESC LIMIT 25`).all(me)
      .filter((f) => f.size + f.versions_size > 0).map((f) => ({ ...f, trashed: !!f.trashed }));
    res.json({
      files: sum('SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE owner_id = ? AND trashed = 0'),
      trash: sum('SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE owner_id = ? AND trashed = 1'),
      versions: sum('SELECT COALESCE(SUM(v.size), 0) AS n FROM file_versions v JOIN files f ON f.id = v.file_id WHERE f.owner_id = ?'),
      company: { used: orgStorageUsed(req.user.org_id), quota: org?.quota_mb ? org.quota_mb * 1024 * 1024 : null },
      mine: (() => { const mb = q('SELECT drive_quota_mb FROM users WHERE id = ?').get(me)?.drive_quota_mb; return { used: userStorageUsed(me), quota: mb ? mb * 1024 * 1024 : null }; })(),
      largest,
      by_type: storageByType(q("SELECT kind, mime, name, size FROM files WHERE owner_id = ? AND trashed = 0 AND kind != 'folder'").all(me)), // (what's in the trash isn't counted here)
    });
  });

  // Empty folders (Storage): your own folders with no files in them, however deep (only empty folders, or nothing).
  // Just the outermost of them: trashing one takes the empty ones inside along. Not shared drives themselves.
  r.get('/empty-folders', (req, res) => res.json(emptyFoldersOf(req.user.id)));
  r.post('/empty-folders/trash', (req, res) => {
    const ids = new Set(emptyFoldersOf(req.user.id).map((f) => f.id));
    const want = (Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [...ids]).filter((id) => ids.has(id)); // still empty, and yours
    for (const id of want) {
      const parent = q('SELECT parent_id FROM files WHERE id = ?').get(id)?.parent_id ?? null;
      q('UPDATE files SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), id);
      recordActivity(id, req.user.id, 'trash');
      notify(id, { type: 'files-changed', parent_id: parent });
    }
    res.json({ trashed: want.length });
  });

  // A new shared drive: { name }. You're its owner; add members with Share.
  r.post('/drives', (req, res) => {
    const id = insertFile({ owner: req.user.id, parentId: null, name: cleanName(req.body?.name), kind: 'folder' });
    q('UPDATE files SET is_drive = 1 WHERE id = ?').run(id);
    audit(req, 'drive.create', { target: q('SELECT name FROM files WHERE id = ?').get(id).name });
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  r.post('/folder', (req, res) => {
    const parentId = resolveParent(req.body.parent_id, req.user);
    const id = insertFile({ owner: req.user.id, parentId, name: cleanName(req.body.name), kind: 'folder' });
    notifyPlace(parentId, req.user);
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  // A folder path inside a folder (for uploading a whole folder): each level is found, if a folder of
  // that name is already there that you can add to, or made. { parent_id, path: ['Photos', '2026'] } → { id }.
  r.post('/folder-path', (req, res) => {
    const names = Array.isArray(req.body.path) ? req.body.path.map((n) => cleanName(n)) : [];
    if (!names.length || names.length > 32) throw bad('Give the folder path, at most 32 levels');
    let parentId = resolveParent(req.body.parent_id, req.user);
    const made = [];
    for (const name of names) {
      const there = parentId
        ? q("SELECT id FROM files WHERE parent_id = ? AND name = ? AND kind = 'folder' AND trashed = 0").all(parentId, name)
        : q("SELECT id FROM files WHERE parent_id IS NULL AND owner_id = ? AND name = ? AND kind = 'folder' AND trashed = 0").all(req.user.id, name);
      const usable = there.find((f) => atLeast(roleFor(f.id, req.user.id) || '', 'editor'));
      if (usable) { parentId = usable.id; continue; }
      const before = parentId;
      parentId = insertFile({ owner: req.user.id, parentId, name, kind: 'folder' });
      made.push(before);
    }
    for (const p of new Set(made)) if (p) notify(p, { type: 'files-changed', parent_id: p });
    res.json({ id: parentId, created: made.length });
  });

  // A new plain text, code or data file: { name, parent_id, text }. A name that isn't a text kind gets .txt.
  r.post('/new-text', (req, res) => {
    let name = cleanName(String(req.body?.name || '').trim() || 'Untitled.txt');
    if (!(TEXT_EXT_RE.test(name) || /\.(txt|md|markdown|log|csv|tsv)$/i.test(name))) {
      if (/\.[a-z0-9]{1,8}$/i.test(name)) throw bad('That kind of file can’t be written as text here: give it a name ending .txt, .md, .csv, .json, .yaml…');
      name = `${name}.txt`;
    }
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.length > 1024 * 1024) throw bad('At most 1 MB of text');
    const parentId = resolveParent(req.body?.parent_id, req.user);
    checkQuota(req.user.org_id, bytes.length, req.user.id);
    const storage = uid();
    fs.writeFileSync(path.join(FILES_DIR, storage), bytes);
    const id = insertFile({ owner: req.user.id, parentId, name, kind: 'file', mime: mimeFor(name), size: bytes.length, storage, activity: { action: 'create' } });
    notify(id, { type: 'files-changed', parent_id: parentId });
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });
  r.post('/new', (req, res) => {
    const kind = req.body.kind;
    if (!EMPTY[kind]) throw bad('kind must be doc, sheet or slides');
    // A document made offline comes with the id the app gave it: sending it again returns the one made the first time.
    const want = typeof req.body.id === 'string' && /^[A-Za-z0-9_-]{16,40}$/.test(req.body.id) ? req.body.id : null;
    if (want) {
      const had = q('SELECT id, owner_id FROM files WHERE id = ?').get(want);
      if (had) { if (had.owner_id !== req.user.id) throw bad('That id is taken'); return res.json(publicFile(loadFile(want, req.user))); }
    }
    const parentId = resolveParent(req.body.parent_id, req.user);
    const name = cleanName(req.body.name || { doc: 'Untitled document', sheet: 'Untitled spreadsheet', slides: 'Untitled presentation' }[kind]);
    // blank: nothing in it at all (its first words come from the copy written offline, so no empty line goes before them).
    const content = req.body.content !== undefined ? JSON.stringify(req.body.content) : req.body.blank && kind === 'doc' ? JSON.stringify({ type: 'doc', content: [] }) : req.body.blank && kind === 'sheet' ? JSON.stringify({ sheets: [], blank: true }) : req.body.blank && kind === 'slides' ? JSON.stringify({ theme: 'light', slides: [], blank: true }) : EMPTY[kind]();
    const id = insertFile({ owner: req.user.id, parentId, name, kind, content, size: Buffer.byteLength(content), ...(want && { id: want }) });
    // A new document starts with your own page setup, when you've set one (Page setup → Use for my new documents).
    const mine = kind === 'doc' && prefsOf(req.user.id).page_setup;
    if (mine) q('UPDATE files SET page_setup = ? WHERE id = ?').run(JSON.stringify(mine), id);
    notifyPlace(parentId, req.user);
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  // Writing sprints in a document (Docs focus mode): each one ended or stopped is kept for the person who wrote it,
  // so Word count can show their sprints there. { started, minutes (how long it ran), words (added; can be fewer) }.
  q(`CREATE TABLE IF NOT EXISTS doc_sprints (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    started INTEGER NOT NULL,
    minutes INTEGER NOT NULL,
    words INTEGER NOT NULL,
    PRIMARY KEY (user_id, file_id, started)
  )`).run();
  r.post('/:id/sprints', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'doc') throw bad('Sprints are for documents');
    const started = Number(req.body?.started), minutes = Number(req.body?.minutes), words = Number(req.body?.words);
    if (!Number.isInteger(started) || started > Date.now() + 60e3 || started < Date.now() - 2 * 864e5) throw bad('When did it start?');
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 240) throw bad('A sprint lasts up to 4 hours');
    if (!Number.isInteger(words) || Math.abs(words) > 100000) throw bad('How many words?');
    q(`INSERT INTO doc_sprints (user_id, file_id, started, minutes, words) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, file_id, started) DO UPDATE SET minutes = excluded.minutes, words = excluded.words`).run(req.user.id, f.id, started, minutes, words);
    res.status(201).json(sprintsOf(req.user.id, f.id));
  });
  r.get('/:id/sprints', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    res.json(sprintsOf(req.user.id, f.id));
  });

  q(`CREATE TABLE IF NOT EXISTS offline_copies (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    gen TEXT NOT NULL,
    copy_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, file_id, gen)
  )`).run();
  // Changes made offline that couldn't be merged (the document was rebuilt meanwhile, see collab.js genOf): the browser
  // sends its kept copy ({ state: base64 Yjs update }) and it becomes a new file of the person's own, "… (offline copy)".
  r.post('/:id/offline-copy', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const conv = { doc: jsonFromDoc, sheet: jsonFromSheetDoc, slides: jsonFromDeckDoc }[f.kind];
    if (!conv) throw bad('Only documents, spreadsheets and presentations are kept offline');
    const raw = Buffer.from(String(req.body?.state || ''), 'base64');
    if (!raw.length || raw.length > 20 * 1024 * 1024) throw bad('Nothing to keep');
    const doc = new Y.Doc();
    try { Y.applyUpdate(doc, new Uint8Array(raw)); } catch { throw bad('That copy can’t be read'); }
    const content = JSON.stringify(conv(doc));
    // One copy per person, file and abandoned generation: asked again (the editor and the background sender, two tabs),
    // the same copy is brought up to date rather than another made.
    const gen = String(req.body?.gen || '').slice(0, 40) || null;
    const had = gen && q(`SELECT o.copy_id FROM offline_copies o JOIN files c ON c.id = o.copy_id AND c.trashed = 0
                          WHERE o.user_id = ? AND o.file_id = ? AND o.gen = ?`).get(req.user.id, f.id, gen);
    if (had) {
      q('UPDATE files SET content = ?, size = ?, ydoc = NULL, version = version + 1, updated_at = ? WHERE id = ?').run(content, Buffer.byteLength(content), Date.now(), had.copy_id);
      return res.json(publicFile(loadFile(had.copy_id, req.user)));
    }
    const id = insertFile({ owner: req.user.id, parentId: null, name: cleanName(`${f.name} (offline copy)`), kind: f.kind, content, size: Buffer.byteLength(content) });
    if (gen) q('INSERT OR REPLACE INTO offline_copies (user_id, file_id, gen, copy_id, created_at) VALUES (?, ?, ?, ?, ?)').run(req.user.id, f.id, gen, id, Date.now());
    notifyPlace(null, req.user);
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  // PDF tools. Combine: { ids: [PDFs and PNG/JPEG pictures, in order], name?, parent_id? } → one new PDF.
  // Extract: { pages: '1-3, 5', rotate?: 90 | 180 | 270, name? } → a new PDF of those pages. The originals stay as they are.
  const pdfPart = (id, user) => {
    const f = loadFile(id, user);
    const type = f.kind === 'file' && f.storage ? typeOf(f) : null;
    if (!type) throw bad(`“${f.name}” isn’t a PDF or a PNG or JPEG picture`);
    if (!mayTakeAway(f, f.role)) throw forbidden(`“${f.name}” can’t be copied: its owner turned off downloading`);
    if (f.size > 100 * 1024 * 1024) throw bad(`“${f.name}” is too big (100 MB at most)`);
    return { f, type };
  };
  const savePdf = (req, bytes, name, parentId) => {
    checkQuota(req.user.org_id, bytes.length, req.user.id);
    const storage = uid();
    fs.writeFileSync(path.join(FILES_DIR, storage), bytes);
    const id = insertFile({ owner: req.user.id, parentId, name: cleanName(/\.pdf$/i.test(name) ? name : `${name}.pdf`), kind: 'file', mime: 'application/pdf', size: bytes.length, storage });
    notifyPlace(parentId, req.user);
    sendTo([req.user.id], { type: 'files-changed', parent_id: parentId });
    return publicFile(loadFile(id, req.user));
  };
  /** Next to the first file when you can add there, else in your own Drive (or the folder asked for). */
  const placeFor = (req, f) => (req.body?.parent_id !== undefined ? resolveParent(req.body.parent_id, req.user) : f.parent_id && atLeast(roleFor(f.parent_id, req.user.id) || '', 'editor') ? f.parent_id : null);
  r.post('/pdf/combine', async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))] : [];
    if (ids.length < 1 || ids.length > 50) throw bad('Choose between 1 and 50 files');
    const parts = ids.map((id) => pdfPart(id, req.user));
    if (parts.reduce((n, p) => n + p.f.size, 0) > 300 * 1024 * 1024) throw bad('Together they’re too big (300 MB at most)');
    let bytes;
    try { bytes = await combine(parts.map((p) => ({ bytes: fs.readFileSync(path.join(FILES_DIR, p.f.storage)), type: p.type, name: p.f.name }))); } catch (e) { throw bad(e.message); }
    const first = parts[0].f;
    const out = savePdf(req, Buffer.from(bytes), String(req.body.name || '').trim() || `${first.name.replace(/\.[a-z0-9]+$/i, '')} (combined)`, placeFor(req, first));
    audit(req, 'pdf.combine', { target: out.name, details: { from: parts.map((p) => p.f.name) } });
    res.status(201).json(out);
  });
  r.get('/:id/pdf/pages', async (req, res) => {
    const { f, type } = pdfPart(req.params.id, req.user);
    if (type !== 'pdf') throw bad('That isn’t a PDF');
    try { res.json({ pages: await pageCount(fs.readFileSync(path.join(FILES_DIR, f.storage))) }); } catch { throw bad(`“${f.name}” couldn’t be read`); }
  });
  r.post('/:id/pdf/extract', async (req, res) => {
    const { f, type } = pdfPart(req.params.id, req.user);
    if (type !== 'pdf') throw bad('That isn’t a PDF');
    const turn = Number(req.body?.rotate || 0);
    if (![0, 90, 180, 270].includes(turn)) throw bad('Turn by 90, 180 or 270 degrees');
    const buf = fs.readFileSync(path.join(FILES_DIR, f.storage));
    let count;
    try { count = await pageCount(buf); } catch { throw bad(`“${f.name}” couldn’t be read`); }
    const want = parsePages(req.body?.pages, count);
    if (want.error) throw bad(want.error);
    let bytes;
    try { bytes = await extract(buf, want.pages, turn); } catch { throw bad(`“${f.name}” couldn’t be read (is it password-protected?)`); }
    const base = f.name.replace(/\.pdf$/i, '');
    const out = savePdf(req, Buffer.from(bytes), String(req.body.name || '').trim() || `${base} (pages ${String(req.body.pages).replace(/\s+/g, '')})`, placeFor(req, f));
    audit(req, 'pdf.extract', { target: out.name, details: { from: f.name, pages: want.pages.length } });
    res.status(201).json(out);
  });

  // Fill & sign: { items: [{ page, x, y, w, h, png: 'data:image/png;base64,…' }], name? } → a signed copy.
  r.post('/:id/pdf/sign', async (req, res) => {
    const { f, type } = pdfPart(req.params.id, req.user);
    if (type !== 'pdf') throw bad('That isn’t a PDF');
    const list = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!list.length || list.length > 100) throw bad('Place between 1 and 100 things on the pages');
    const frac = (v) => { const n = Number(v); if (!Number.isFinite(n) || n < -0.01 || n > 1.01) throw bad('Something is placed off the page'); return n; };
    const items = list.map((it) => {
      const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(it?.png || ''));
      if (!m) throw bad('Each thing placed must be a PNG picture');
      const png = Buffer.from(m[1], 'base64');
      if (png.length > 3 * 1024 * 1024) throw bad('A signature picture is too big');
      const w = frac(it.w), h = frac(it.h);
      if (!(w > 0 && h > 0)) throw bad('Something placed has no size');
      return { page: Math.trunc(Number(it.page)), x: frac(it.x), y: frac(it.y), w, h, png };
    });
    let bytes;
    try { bytes = await stamp(fs.readFileSync(path.join(FILES_DIR, f.storage)), items); } catch (e) { throw bad(/no page/.test(e.message) ? e.message : `“${f.name}” couldn’t be signed (is it password-protected?)`); }
    const out = savePdf(req, Buffer.from(bytes), String(req.body.name || '').trim() || `${f.name.replace(/\.pdf$/i, '')} (signed)`, placeFor(req, f));
    audit(req, 'pdf.sign', { target: out.name, details: { from: f.name, items: items.length } });
    res.status(201).json(out);
  });

  // Organise pages: { pages: [{ page (0-based), rotate }], as: 'version' | 'copy', name? }: reorder, turn and
  // leave out pages, saved as a new version of the PDF (editors; the old one is in its history) or a copy.
  r.post('/:id/pdf/organize', async (req, res) => {
    const asVersion = req.body?.as === 'version';
    const f = asVersion ? loadFile(req.params.id, req.user, 'editor') : pdfPart(req.params.id, req.user).f;
    if (typeOf(f) !== 'pdf' || f.kind !== 'file') throw bad('That isn’t a PDF');
    if (asVersion) notLocked(f);
    const buf = fs.readFileSync(path.join(FILES_DIR, f.storage));
    let count;
    try { count = await pageCount(buf); } catch { throw bad(`“${f.name}” couldn’t be read`); }
    const list = Array.isArray(req.body?.pages) ? req.body.pages : [];
    if (!list.length) throw bad('Keep at least one page');
    if (list.length > MAX_PDF_PAGES) throw bad(`At most ${MAX_PDF_PAGES} pages`);
    const pages = list.map((x) => {
      const page = Math.trunc(Number(x?.page)), rotate = Number(x?.rotate || 0);
      if (!(page >= 0 && page < count)) throw bad(`This PDF has ${count} pages`);
      if (![0, 90, 180, 270].includes(rotate)) throw bad('Turn by 90, 180 or 270 degrees');
      return { page, rotate };
    });
    let bytes;
    try { bytes = Buffer.from(await organize(buf, pages)); } catch { throw bad(`“${f.name}” couldn’t be changed (is it password-protected?)`); }
    if (!asVersion) {
      const out = savePdf(req, bytes, String(req.body.name || '').trim() || `${f.name.replace(/\.pdf$/i, '')} (reorganised)`, placeFor(req, f));
      audit(req, 'pdf.organize', { target: out.name, details: { from: f.name, pages: pages.length } });
      return res.status(201).json(out);
    }
    const owner = q('SELECT id, org_id FROM users WHERE id = ?').get(f.owner_id);
    checkQuota(owner.org_id, bytes.length, owner.id);
    const storage = uid();
    fs.writeFileSync(path.join(FILES_DIR, storage), bytes);
    tx(() => {
      snapshot(f.id);
      q('UPDATE files SET storage = ?, size = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?').run(storage, bytes.length, now(), req.user.id, f.id);
    });
    recordActivity(f.id, req.user.id, 'edit');
    notify(f.id, { type: 'files-changed', parent_id: f.parent_id });
    audit(req, 'pdf.organize', { target: f.name, details: { pages: pages.length, version: true } });
    res.json(publicFile(loadFile(f.id, req.user)));
  });

  // Raw streaming upload: POST /upload?parent=&name=  (body = file bytes)
  r.post('/upload', async (req, res) => {
    const parentId = resolveParent(req.query.parent, req.user);
    const name = cleanName(String(req.query.name || ''));
    const { storage, size } = await receiveUpload(req, req.user.org_id, maxUploadBytes, req.user.id);
    const id = insertFile({ owner: req.user.id, parentId, name, kind: 'file', mime: mimeFor(name), size, storage });
    // Uploaded in Drive (?convert=auto) by someone who chose to convert uploads: a Word, Excel, PowerPoint,
    // OpenDocument or Markdown file becomes a document, spreadsheet or presentation; the file goes to the trash.
    if (req.query.convert === 'auto' && officeType(name) && size <= MAX_CONVERT && q('SELECT convert_uploads FROM users WHERE id = ?').get(req.user.id)?.convert_uploads) {
      try {
        const made = await convertOffice(loadFile(id, req.user), req.user);
        q('UPDATE files SET trashed = 1, trashed_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), id);
        recordActivity(id, req.user.id, 'trash');
        notifyPlace(parentId, req.user);
        return res.status(201).json({ ...publicFile(loadFile(made, req.user)), converted_from: name });
      } catch (e) {
        notifyPlace(parentId, req.user);
        return res.status(201).json({ ...publicFile(loadFile(id, req.user)), convert_error: e.message }); // kept as it came
      }
    }
    notifyPlace(parentId, req.user);
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  r.post('/empty-trash', (req, res) => {
    keepIfHeld(req.user.id, 'Your trash');
    const ids = q('SELECT id FROM files WHERE owner_id = ? AND trashed = 1').all(req.user.id);
    tx(() => { for (const { id } of ids) permanentlyDelete(id); });
    if (ids.length) audit(req, 'trash.empty', { details: { items: ids.length } });
    res.json({ deleted: ids.length });
  });

  // The templates each person started from lately (a file's id, or builtin:<key> for a ready-made one),
  // shown first under New → From a template. Only the latest 20 are kept.
  q(`CREATE TABLE IF NOT EXISTS file_template_uses (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    used_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  )`).run();
  const usedTemplate = (userId, key) => tx(() => {
    q('INSERT INTO file_template_uses (user_id, key, used_at) VALUES (?, ?, ?) ON CONFLICT (user_id, key) DO UPDATE SET used_at = excluded.used_at').run(userId, key, Date.now());
    q('DELETE FROM file_template_uses WHERE user_id = ? AND key NOT IN (SELECT key FROM file_template_uses WHERE user_id = ? ORDER BY used_at DESC LIMIT 20)').run(userId, userId);
  });
  r.get('/templates/recent', (req, res) => res.json(q('SELECT key, used_at FROM file_template_uses WHERE user_id = ? ORDER BY used_at DESC').all(req.user.id)));
  r.post('/templates/builtin/:key/used', (req, res) => {
    const key = String(req.params.key);
    if (!/^[a-z0-9-]{1,40}$/.test(key)) throw bad('Unknown template');
    usedTemplate(req.user.id, `builtin:${key}`);
    res.json({ ok: true });
  });
  // Company templates, for New → From a template.
  // Company templates (template = 1), and your own (template = 2, files you own), for New → From a template.
  r.get('/templates', (req, res) => {
    res.json(q(`SELECT f.id, f.name, f.kind, f.description, u.name AS owner_name, (f.template = 2) AS mine FROM files f JOIN users u ON u.id = f.owner_id
                WHERE f.trashed = 0 AND ((f.template = 1 AND u.org_id = ?) OR (f.template = 2 AND f.owner_id = ?))
                ORDER BY f.template DESC, f.kind, f.name COLLATE NOCASE`).all(req.user.org_id, req.user.id).map((t) => ({ ...t, mine: !!t.mine })));
  });

  // ---- asking for access: someone with a link to a file they can't open asks its owner ----
  // The asker learns nothing about the file (not even that it exists) until the owner says yes.
  r.post('/:id/request-access', (req, res) => {
    const role = ['editor', 'commenter'].includes(req.body.role) ? req.body.role : 'viewer';
    const message = str(req.body.message ?? '', { max: 500, name: 'Message' }) || null;
    const f = q('SELECT id, name, kind, owner_id, trashed FROM files WHERE id = ?').get(String(req.params.id));
    // Someone who can already open it may ask for more (a viewer to comment or edit, a commenter to edit), not for what they have.
    const has = f && roleFor(f.id, req.user.id);
    if (has && atLeast(has, role)) throw bad(role === 'viewer' ? 'You can already open this' : `You can already ${role === 'editor' ? 'edit' : 'comment on'} this`);
    if (q('SELECT COUNT(*) AS n FROM access_requests WHERE user_id = ?').get(req.user.id).n >= 50) throw bad('You have asked for too many files; wait for answers first');
    // Sent (or quietly not, for a file that isn't there or an owner they can't reach): the answer is the same.
    if (f && !f.trashed && f.owner_id !== req.user.id && canReach(req.user, f.owner_id)) {
      const had = q('SELECT 1 FROM access_requests WHERE file_id = ? AND user_id = ?').get(f.id, req.user.id);
      q(`INSERT INTO access_requests (id, file_id, user_id, role, message, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(file_id, user_id) DO UPDATE SET role = excluded.role, message = excluded.message, created_at = excluded.created_at`)
        .run(uid(), f.id, req.user.id, role, message, now());
      if (!had) bell([f.owner_id], { kind: 'share', title: `${req.user.name || req.user.username} asks to ${role === 'editor' ? 'edit' : role === 'commenter' ? 'comment on' : 'view'} “${f.name}”`, body: message || 'Open the request to answer', link: '/drive?requests=1', actor: req.user.name });
      sendTo([f.owner_id], { type: 'access-requests' });
    }
    res.json({ ok: true });
  });

  // Ask for longer: you have it until a date and would like to keep it. The owner sees it among access
  // requests; saying yes gives 30 more days (or what they choose), within the company's limit for outsiders.
  r.post('/:id/ask-longer', (req, res) => {
    const message = str(req.body?.message ?? '', { max: 500, name: 'Message' }) || null;
    const f = q('SELECT id, name, owner_id, trashed FROM files WHERE id = ?').get(String(req.params.id));
    const s = f && q('SELECT direct_role, expires_at FROM shares WHERE file_id = ? AND user_id = ?').get(f.id, req.user.id);
    if (!s?.direct_role || !s.expires_at || f.trashed) throw notFound('That isn’t shared with you until a date');
    const had = q('SELECT 1 FROM access_requests WHERE file_id = ? AND user_id = ?').get(f.id, req.user.id);
    q(`INSERT INTO access_requests (id, file_id, user_id, role, message, created_at, longer) VALUES (?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(file_id, user_id) DO UPDATE SET role = excluded.role, message = excluded.message, created_at = excluded.created_at, longer = 1`)
      .run(uid(), f.id, req.user.id, s.direct_role, message, now());
    const day = new Date(s.expires_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    if (!had) bell([f.owner_id], { kind: 'share', title: `${req.user.name || req.user.username} asks to keep “${f.name}” after ${day}`, body: message || 'Open the request to answer.', link: '/drive', actor: req.user.name });
    sendTo([f.owner_id], { type: 'access-requests' });
    res.json({ ok: true });
  });

  // Requests for your files, newest first.
  r.get('/access-requests', (req, res) => res.json(accessRequestsFor(req.user.id)));

  // Answer one: { approve, role } — yes shares the file with them (as asked, or as you choose); no just says so.
  r.post('/access-requests/:rid', (req, res) => {
    const a = q(`SELECT a.*, f.name AS file_name, f.kind AS file_kind, f.owner_id FROM access_requests a JOIN files f ON f.id = a.file_id WHERE a.id = ?`).get(String(req.params.rid));
    if (!a || a.owner_id !== req.user.id) throw notFound();
    const f = { id: a.file_id, name: a.file_name, kind: a.file_kind };
    if (req.body.approve) {
      const role = ['viewer', 'commenter', 'editor'].includes(req.body.role) ? req.body.role : a.role;
      if (!canReach(req.user, a.user_id)) throw bad('You can’t share with that person (external sharing may be turned off)');
      if (a.longer) {
        // Longer: the end moves on (30 days, or `days`), at most the company's limit for someone outside.
        const days = Math.min(MAX_SHARE_DAYS, Math.max(1, Math.floor(Number(req.body.days)) || 30));
        let until = Date.now() + days * 864e5;
        const theirOrg = q('SELECT org_id FROM users WHERE id = ?').get(a.user_id)?.org_id;
        const limit = theirOrg !== req.user.org_id ? q('SELECT external_share_days FROM orgs WHERE id = ?').get(req.user.org_id)?.external_share_days : null;
        if (limit) until = Math.min(until, Date.now() + limit * 864e5);
        q('UPDATE shares SET expires_at = ? WHERE file_id = ? AND user_id = ? AND direct_role IS NOT NULL').run(until, f.id, a.user_id);
        q('DELETE FROM access_requests WHERE id = ?').run(a.id);
        const day = new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
        audit(req, 'file.share', { target: f.name, details: { longer: q('SELECT username FROM users WHERE id = ?').get(a.user_id)?.username, until: new Date(until).toISOString() } });
        bell([a.user_id], { kind: 'share', title: `You can keep “${f.name}” until ${day}`, body: `${req.user.name || req.user.username} gave you longer.`, link: '/drive/shared', actor: req.user.name });
        sendTo([a.user_id, req.user.id], { type: 'files-changed', parent_id: null });
        sendTo([req.user.id], { type: 'access-requests' });
        return res.json({ ok: true, ends_at: until });
      }
      const hadBefore = roleFor(f.id, a.user_id); // (asking for more than they had: told what they can now do)
      q(`INSERT INTO shares (file_id, user_id, role, direct_role, shared_at, shared_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(file_id, user_id) DO UPDATE SET direct_role = excluded.direct_role,
         shared_at = COALESCE(shares.shared_at, excluded.shared_at), shared_by = COALESCE(shares.shared_by, excluded.shared_by)`).run(f.id, a.user_id, role, role, Date.now(), req.user.id);
      syncShares(f.id);
      const who = q('SELECT name FROM users WHERE id = ?').get(a.user_id)?.name || 'someone';
      recordActivity(f.id, req.user.id, 'share', { added: [`${who} (${role === 'editor' ? 'can edit' : role === 'commenter' ? 'can comment' : 'can view'})`], removed: [] });
      audit(req, 'file.share', { target: f.name, details: { with: [`${q('SELECT username FROM users WHERE id = ?').get(a.user_id)?.username} (${role})`], request: true } });
      if (hadBefore) bell([a.user_id], { kind: 'share', title: `${req.user.name || req.user.username} gave you ${role === 'editor' ? 'edit' : role === 'commenter' ? 'comment' : 'view'} access to “${f.name}”`, body: role === 'editor' ? 'You can edit it now' : role === 'commenter' ? 'You can comment on it now' : 'You can view it', link: openLink(f), actor: req.user.name });
      else bell([a.user_id], { kind: 'share', title: `${req.user.name || req.user.username} shared “${f.name}” with you`, body: role === 'editor' ? 'You can edit' : role === 'commenter' ? 'You can comment' : 'You can view', link: openLink(f), actor: req.user.name, group: sharedGroup(req.user, f) });
      sendTo([a.user_id], { type: 'files-changed', parent_id: null });
    } else {
      // (someone who could already open it was asking for more: they keep what they have, and are told which they didn't get)
      const has = !a.longer && roleFor(f.id, a.user_id);
      const what = has ? `${a.role === 'editor' ? 'edit' : 'comment'} access to` : 'access to';
      bell([a.user_id], { kind: 'share', title: a.longer ? `${req.user.name || req.user.username} didn’t give you longer with “${f.name}”` : `${req.user.name || req.user.username} didn’t give you ${what} “${f.name}”`, body: has ? `You can still ${has === 'commenter' ? 'comment on' : 'view'} it.` : null, link: has ? openLink(f) : null, actor: req.user.name });
    }
    q('DELETE FROM access_requests WHERE id = ?').run(a.id);
    sendTo([req.user.id], { type: 'access-requests' });
    res.json({ ok: true });
  });

  // Where you last moved (or saved) things to (Move to…'s "Recent"): the last few folders, newest first, that are still there
  // and that you can still add to; each with the folder around it, by name, when you can open that one.
  r.get('/recent-destinations', (req, res) => {
    const me = req.user.id;
    const out = [];
    const seen = new Set();
    for (const a of q("SELECT details FROM file_activity WHERE user_id = ? AND action IN ('move', 'copy') AND details LIKE '%\"to_id\"%' ORDER BY id DESC LIMIT 200").all(me)) {
      let to;
      try { to = JSON.parse(a.details).to_id; } catch { continue; }
      if (!to || seen.has(to)) continue;
      seen.add(to);
      const f = q("SELECT id, name, parent_id, owner_id FROM files WHERE id = ? AND kind = 'folder' AND trashed = 0").get(to);
      if (!f) continue;
      const role = f.owner_id === me ? 'owner' : roleFor(f.id, me);
      if (role !== 'owner' && role !== 'editor') continue;
      const p = f.parent_id && q('SELECT id, name, owner_id FROM files WHERE id = ? AND trashed = 0').get(f.parent_id);
      out.push({ id: f.id, name: f.name, parent_id: f.parent_id, ...(p && (p.owner_id === me || roleFor(p.id, me)) && { parent_name: p.name }), ...(!f.parent_id && f.owner_id === me && { in_my_drive: true }) });
      if (out.length >= 5) break;
    }
    res.json(out);
  });

  // Two text, code or data files compared line by line (?a=&b=: from a to b), for those who may take both away.
  r.get('/compare', (req, res) => {
    const a = loadFile(String(req.query.a || ''), req.user), b = loadFile(String(req.query.b || ''), req.user);
    comparable(a); comparable(b);
    const shownF = (x) => ({ id: x.id, name: x.name, updated_at: x.updated_at });
    res.json({ ...diffLines(readComparable(a.storage), readComparable(b.storage)), a: shownF(a), b: shownF(b) });
  });
  r.get('/:id', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    // changed_since_seen: someone else changed it since you last opened it (worked out before this opening is noted).
    const changed = changedForUser(f, req.user.id);
    const seen = changed ? seenVersion(f, f.role, req.user.id) : null; // (before this opening is noted, too)
    const names = changed ? changersSince(f, req.user.id) : [];
    if (req.query.open !== undefined) sawFile(f.id, req.user.id); // opened in its editor
    res.json({ ...publicFile(f), ...sharedWith(f, req.user.id), ...(changed && { changed_since_seen: true, changed_by_names: names, ...(seen && { seen_version: seen }) }) });
  });

  // How big a folder is: everything in it, sub-folders too (not what's in the trash), how many files
  // and folders that is, and the biggest files in it.
  r.get('/:id/size', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'folder') throw bad('Only folders have contents');
    const inside = `WITH RECURSIVE t(id) AS (SELECT id FROM files WHERE parent_id = ? AND trashed = 0
                      UNION SELECT f.id FROM files f JOIN t ON f.parent_id = t.id WHERE f.trashed = 0)`;
    const sum = q(`${inside} SELECT COALESCE(SUM(CASE WHEN f.kind != 'folder' THEN f.size END), 0) AS size,
                     COUNT(CASE WHEN f.kind != 'folder' THEN 1 END) AS files, COUNT(CASE WHEN f.kind = 'folder' THEN 1 END) AS folders
                   FROM files f JOIN t ON t.id = f.id`).get(f.id);
    const biggest = q(`${inside} SELECT f.id, f.name, f.kind, f.size FROM files f JOIN t ON t.id = f.id
                       WHERE f.kind != 'folder' AND f.size > 0 ORDER BY f.size DESC LIMIT 5`).all(f.id);
    res.json({ ...sum, biggest });
  });

  // Who has opened it (people with access, their last time and how many times): for its owner and editors.
  r.get('/:id/viewers', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (!historyOn(f.id)) return res.json({ off: true, viewers: [], not_yet: [], not_yet_groups: [] });
    // auto_remind_pending: not on yet, but it will be the moment the owner shares it by name (their own default in Settings,
    // and nobody has it by name yet, and it wasn't switched off for this file); auto_remind_days is then the default's.
    const ar = q('SELECT auto_remind, auto_remind_days, auto_remind_off, auto_remind_note FROM files WHERE id = ?').get(f.id);
    const pending = !ar.auto_remind && !ar.auto_remind_off && f.kind !== 'folder' && f.owner_id === req.user.id
      && !q('SELECT 1 FROM shares WHERE file_id = ? AND direct_role IS NOT NULL').get(f.id)
      ? q('SELECT share_remind_days FROM users WHERE id = ?').get(req.user.id)?.share_remind_days || null : null;
    res.json({ off: false, viewers: q(`SELECT v.user_id AS id, u.name, u.username, v.last_at, v.times FROM file_views v JOIN users u ON u.id = v.user_id
                WHERE v.file_id = ? AND u.disabled = 0 AND u.hide_views = 0 ORDER BY v.last_at DESC LIMIT 200`).all(f.id).filter((v) => roleFor(f.id, v.id)) ,
      // not_yet: the people it's shared with by name who haven't opened it (as far as they let that be shown), longest waiting first.
      can_remind: f.role === 'owner' || (!!f.is_drive && !f.parent_id),
      tell_opened: q('SELECT tell_opened FROM files WHERE id = ?').get(f.id).tell_opened === req.user.id,
      auto_remind: ar.auto_remind === req.user.id,
      auto_remind_days: pending || ar.auto_remind_days || AUTO_REMIND_DAYS,
      ...(pending && { auto_remind_pending: true }),
      ...(ar.auto_remind === req.user.id && ar.auto_remind_note && { auto_remind_note: ar.auto_remind_note }),
      // everyone: for a file shared with the whole company, how many of its people have opened it ({ opened, counted }: the
      // company's active people other than the owner who let their openings be shown).
      ...(f.kind !== 'folder' && q('SELECT org_role FROM files WHERE id = ?').get(f.id).org_role && { everyone: q(`SELECT COUNT(*) AS counted,
          COALESCE(SUM(EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = ? AND v.user_id = u.id)), 0) AS opened
          FROM users u WHERE u.org_id = (SELECT org_id FROM users WHERE id = ?) AND u.disabled = 0 AND u.hide_views = 0 AND u.id != ?`).get(f.id, f.owner_id, f.owner_id) }),
      // (reminded_auto: their reminder was the automatic one)
      not_yet: f.kind === 'folder' ? [] : q(`SELECT s.user_id AS id, u.name, u.username, s.shared_at, s.reminded_at, s.reminded_auto FROM shares s JOIN users u ON u.id = s.user_id
                WHERE s.file_id = ? AND s.direct_role IS NOT NULL AND s.user_id != ? AND u.disabled = 0 AND u.hide_views = 0
                  AND (s.expires_at IS NULL OR s.expires_at > ?)
                  AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id)
                ORDER BY s.shared_at IS NULL, s.shared_at, u.name LIMIT 200`).all(f.id, req.user.id, Date.now()).map(({ reminded_auto: a, ...x }) => ({ ...x, ...(a && x.reminded_at && { reminded_auto: true }) })),
      // not_yet_groups: the same for people who have it only through a group ({ id, name, via: the group's name }); they aren't reminded.
      not_yet_groups: f.kind === 'folder' ? [] : q(`SELECT s.user_id AS id, u.name, u.username, s.reminded_at,
                  (SELECT g.name FROM group_shares gs JOIN group_members m ON m.group_id = gs.group_id JOIN groups g ON g.id = gs.group_id
                   WHERE gs.file_id = s.file_id AND m.user_id = s.user_id ORDER BY g.name COLLATE NOCASE LIMIT 1) AS via
                FROM shares s JOIN users u ON u.id = s.user_id
                WHERE s.file_id = ? AND s.direct_role IS NULL AND s.user_id != ? AND u.disabled = 0 AND u.hide_views = 0
                  AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id)
                ORDER BY u.name COLLATE NOCASE LIMIT 200`).all(f.id, req.user.id).map((x) => ({ ...x, name: x.name || x.username })) });
  });

  // Tell me when someone opens it: { on } — a notification the first time each person does (one asker per file, whoever
  // manages its sharing; turning it on takes it over).
  r.put('/:id/tell-opened', (req, res) => {
    const f = loadManaged(req.params.id, req.user);
    if (f.kind === 'folder') throw bad('This is for files');
    if (!historyOn(f.id)) throw bad('Your company has turned off who has seen files');
    const on = req.body?.on === true;
    if (on) q('UPDATE files SET tell_opened = ? WHERE id = ?').run(req.user.id, f.id);
    else q('UPDATE files SET tell_opened = NULL WHERE id = ? AND tell_opened = ?').run(f.id, req.user.id);
    res.json({ tell_opened: on });
  });

  // Remind them after three days by itself: { on } (one asker per file, whoever manages its sharing).
  // The same for several files at once ({ ids, on }): each keeps its own number of days and note. Folders, files you
  // don't manage and files in a company with who-has-seen turned off are passed over. → { files (how many changed) }
  // Who has had one of these (reminding) files longer than its days, unopened and never reminded: they hear within the hour.
  // → {} or { due_now: how many people, due_people: up to five names }
  const dueSoon = (fileIds, userId) => {
    const due = new Map(), t = Date.now();
    for (const fid of fileIds) {
      for (const x of q(`SELECT s.user_id, p.name, p.username FROM shares s JOIN users p ON p.id = s.user_id JOIN files f ON f.id = s.file_id
                           WHERE s.file_id = ? AND s.direct_role IS NOT NULL AND s.user_id != ? AND p.disabled = 0 AND p.hide_views = 0 AND (s.expires_at IS NULL OR s.expires_at > ?)
                             AND s.reminded_at IS NULL AND s.shared_at IS NOT NULL AND s.shared_at <= ? - COALESCE(f.auto_remind_days, ?) * 86400000
                             AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id)`).all(fid, userId, t, t, AUTO_REMIND_DAYS)) due.set(x.user_id, x.name || x.username);
    }
    return due.size ? { due_now: due.size, due_people: [...due.values()].sort((a, b) => a.localeCompare(b)).slice(0, 5) } : {};
  };
  r.put('/auto-remind', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids)].slice(0, 1000) : null;
    if (!ids?.length || ids.some((i) => typeof i !== 'string')) throw bad('ids: the files');
    const on = req.body?.on === true;
    const undo = req.body?.undo === true; // taking back a switch-on made a moment ago
    const changed = []; // (for Undo: the same call with these and the other on)
    for (const fid of ids) {
      let f;
      try { f = loadManaged(fid, req.user); } catch { continue; }
      if (f.kind === 'folder' || !historyOn(f.id)) continue;
      if (on
        // (the "switched off by hand" mark is left as it is while a file reminds, and an undo doesn't set it: so
        // undoing a switch-on leaves each file exactly as it was, still open to your default in Settings)
        ? q('UPDATE files SET auto_remind = ?, auto_remind_days = COALESCE(auto_remind_days, ?) WHERE id = ? AND auto_remind IS NOT ?').run(req.user.id, AUTO_REMIND_DAYS, f.id, req.user.id).changes
        : q(`UPDATE files SET auto_remind = NULL${undo ? '' : ', auto_remind_off = 1'} WHERE id = ? AND auto_remind = ?`).run(f.id, req.user.id).changes) changed.push(f.id);
    }
    // Switched on: who has had one of them longer than its days, unopened and never reminded, hears within the hour.
    res.json({ files: changed.length, ...(changed.length && { ids: changed }), ...(on && dueSoon(changed, req.user.id)) });
  });
  r.put('/:id/auto-remind', (req, res) => {
    const f = loadManaged(req.params.id, req.user);
    if (f.kind === 'folder') throw bad('This is for files');
    if (!historyOn(f.id)) throw bad('Your company has turned off who has seen files');
    const on = req.body?.on === true;
    // days (optional): one of AUTO_REMIND_CHOICES; left out, what the file had (three to begin with).
    if (req.body?.days !== undefined && !AUTO_REMIND_CHOICES.includes(req.body.days)) throw bad(`days: one of ${AUTO_REMIND_CHOICES.join(', ')}`);
    const days = req.body?.days ?? (q('SELECT auto_remind_days FROM files WHERE id = ?').get(f.id).auto_remind_days || AUTO_REMIND_DAYS);
    if (on) q('UPDATE files SET auto_remind = ?, auto_remind_days = ?, auto_remind_off = NULL WHERE id = ?').run(req.user.id, days, f.id);
    else q('UPDATE files SET auto_remind = NULL, auto_remind_off = 1 WHERE id = ? AND (auto_remind = ? OR auto_remind IS NULL)').run(f.id, req.user.id);
    // note (optional): words sent along with it, as with a reminder by hand; '' takes them away; left out, they stay.
    if (on && typeof req.body?.note === 'string') q('UPDATE files SET auto_remind_note = ? WHERE id = ?').run(noteOf(req.body) || null, f.id);
    const note = on ? q('SELECT auto_remind_note FROM files WHERE id = ?').get(f.id).auto_remind_note : null;
    res.json({ auto_remind: on, days, ...(note && { note }), ...(on && dueSoon([f.id], req.user.id)) });
  });

  // Remind the people a file is shared with by name who haven't opened it (a notification each; the same person at most once a
  // day per file). For whoever manages its sharing. → { reminded: [names], waiting: n (already reminded today) }
  r.post('/:id/remind-unopened', (req, res) => {
    const f = loadManaged(req.params.id, req.user);
    if (f.kind === 'folder') throw bad('Reminders are for files');
    if (!historyOn(f.id)) throw bad('Your company has turned off who has seen files');
    // { groups: true }: the people who have it only through a group and haven't opened it, instead of the people named.
    const { reminded, waiting } = remindUnopened(f, req.user, noteOf(req.body), null, req.body?.groups === true);
    res.json({ reminded, waiting });
  });
  // The same for several files at once ({ ids, note? }): those you don't manage, folders and files nobody is due a reminder
  // about are passed over. { all: true } instead of ids: every file of yours someone hasn't opened (up to 1000 of them).
  // → { files (that someone was reminded about), people (how many different ones) }
  r.post('/remind-unopened', (req, res) => {
    const t0 = Date.now();
    const ids = req.body?.all === true
      ? q(`SELECT DISTINCT f.id FROM shares s JOIN files f ON f.id = s.file_id JOIN users u ON u.id = s.user_id
           WHERE f.owner_id = ? AND f.trashed = 0 AND f.is_drive = 0 AND f.kind != 'folder' AND s.direct_role IS NOT NULL AND s.user_id != ? AND u.disabled = 0 AND u.hide_views = 0
             AND (s.expires_at IS NULL OR s.expires_at > ?) AND (s.reminded_at IS NULL OR s.reminded_at <= ?)
             AND NOT EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id)
           LIMIT 1000`).all(req.user.id, req.user.id, t0, t0 - 864e5).map((x) => x.id)
      : Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.filter((x) => typeof x === 'string'))] : null;
    if (req.body?.all === true && !ids.length) return res.json({ files: 0, people: 0 });
    if (!ids?.length || (req.body?.all !== true && ids.length > 100)) return res.status(400).json({ error: 'ids: a list of 1 to 100 file ids (or all: true)' });
    const note = noteOf(req.body);
    const people = new Set(); let files = 0;
    const batch = Date.now();
    for (const id of ids) {
      let f; try { f = loadManaged(id, req.user); } catch { continue; }
      if (f.kind === 'folder' || !historyOn(f.id)) continue;
      const r1 = remindUnopened(f, req.user, note, batch);
      if (r1.ids.length) { files++; for (const p of r1.ids) people.add(p); }
    }
    res.json({ files, people: people.size });
  });

  // Your labels on a file or folder: { labels: [...] } replaces them (an empty list takes them all off).
  r.put('/:id/labels', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const labels = cleanFileLabels(req.body?.labels);
    tx(() => {
      q('DELETE FROM file_labels WHERE user_id = ? AND file_id = ?').run(req.user.id, f.id);
      for (const l of labels) q('INSERT INTO file_labels (user_id, file_id, label) VALUES (?, ?, ?)').run(req.user.id, f.id, l);
    });
    res.json({ labels });
  });
  // Star a file or folder (for you only), or take the star away.
  // “Mark as seen”: stop marking a file as changed since you last opened it, without opening it (it isn't counted
  // as an opening, and its viewers list is left alone).
  // Several at once ({ ids: [...] }, up to 500): those you can't open are passed over. → { marked }
  r.post('/mark-seen', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.filter((x) => typeof x === 'string'))] : null;
    if (!ids?.length || ids.length > 500) return res.status(400).json({ error: 'ids: a list of 1 to 500 file ids' });
    let marked = 0;
    for (const id of ids) {
      let f; try { f = loadFile(id, req.user); } catch { continue; }
      marked += q('UPDATE file_views SET seen_at = ? WHERE file_id = ? AND user_id = ?').run(now(), f.id, req.user.id).changes;
    }
    res.json({ marked });
  });
  r.post('/:id/mark-seen', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    q('UPDATE file_views SET seen_at = ? WHERE file_id = ? AND user_id = ?').run(now(), f.id, req.user.id);
    res.json({ ok: true });
  });
  r.put('/:id/star', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (req.body?.starred) q('INSERT OR IGNORE INTO file_stars (user_id, file_id, created_at) VALUES (?, ?, ?)').run(req.user.id, f.id, now());
    else q('DELETE FROM file_stars WHERE user_id = ? AND file_id = ?').run(req.user.id, f.id);
    res.json({ starred: !!req.body?.starred });
  });

  // Make a copy of a file, document, spreadsheet or presentation, next to it if you can add files
  // there (otherwise in your Drive).
  // ---- company templates ----
  // Mark a file as a company template (or not): a company admin, for a file of their company they can open.
  r.put('/:id/template', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!req.user.is_admin || q('SELECT org_id FROM users WHERE id = ?').get(f.owner_id)?.org_id !== req.user.org_id) throw forbidden('Only a company admin can make company templates');
    if (!EDITABLE.includes(f.kind)) throw bad('Only documents, spreadsheets and presentations can be templates');
    q('UPDATE files SET template = ? WHERE id = ?').run(req.body.template ? 1 : 0, f.id);
    audit(req, req.body.template ? 'file.template' : 'file.untemplate', { target: f.name });
    res.json(publicFile(loadFile(f.id, req.user)));
  });
  // One of your own templates (or not): a document, spreadsheet or presentation you own.
  r.put('/:id/my-template', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.owner_id !== req.user.id) throw forbidden('Only its owner can make it one of their templates');
    if (!EDITABLE.includes(f.kind)) throw bad('Only documents, spreadsheets and presentations can be templates');
    if (f.template === 1) throw bad('It’s already a company template');
    q('UPDATE files SET template = ? WHERE id = ?').run(req.body.template ? 2 : 0, f.id);
    res.json(publicFile(loadFile(f.id, req.user)));
  });
  // Start a new file from a company template (everyone in the company may, shared with them or not),
  // or from one of your own.
  r.post('/templates/:id/use', (req, res) => {
    const row = q('SELECT f.*, u.org_id FROM files f JOIN users u ON u.id = f.owner_id WHERE f.id = ? AND f.template IN (1, 2) AND f.trashed = 0').get(String(req.params.id));
    if (!row || (row.template === 1 ? row.org_id !== req.user.org_id : row.owner_id !== req.user.id)) throw notFound('Template not found');
    const parentId = resolveParent(req.body?.parent_id, req.user);
    checkQuota(req.user.org_id, row.size || 0, req.user.id);
    const name = req.body?.name ? cleanName(req.body.name) : row.name;
    const id = insertFile({ owner: req.user.id, parentId, name, kind: row.kind, size: row.size, content: row.content, activity: { action: 'copy', details: { from: `the template ${row.name}` } } });
    const own = contentWithOwnMedia(row, row.content, req.user, { parent_id: parentId }); // the template's pictures, yours to show
    if (own !== row.content) q('UPDATE files SET content = ? WHERE id = ?').run(own, id);
    usedTemplate(req.user.id, row.id);
    notifyPlace(parentId, req.user);
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  // A copy of one file you may take away: next to it if you can add there (or in `parentId` given), else in My Drive.
  // A copy of a file, or of a folder with everything in it that this person can open and may take away
  // (the rest is left out and counted as `skipped`). The room for all of it is checked first.
  const MAX_COPY = 2000;
  function copyOne(user, fileId, wantParent, opts = {}) {
    const f = loadFile(fileId, user);
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    if (f.is_drive) throw bad('A shared drive can’t be copied; copy the folders in it');
    const row = q('SELECT * FROM files WHERE id = ?').get(f.id);
    const parentId = wantParent !== undefined ? resolveParent(wantParent, user)
      : row.parent_id && atLeast(roleFor(row.parent_id, user.id) || '', 'editor') ? row.parent_id : null;
    // Gather what goes: [{ row, children }] with the size and count of it all.
    let count = 0; let size = 0; let skipped = 0;
    const gather = (r) => {
      if (CO_EDITED.includes(r.kind)) { saveNow(r.id); r = q('SELECT * FROM files WHERE id = ?').get(r.id); } // what's being typed right now goes in too
      if (++count > MAX_COPY) throw bad(`That folder holds more than ${MAX_COPY} items; copy parts of it`);
      size += r.kind === 'file' ? r.size || 0 : 0;
      const kids = r.kind !== 'folder' ? [] : q('SELECT * FROM files WHERE parent_id = ? AND trashed = 0 ORDER BY name').all(r.id).filter((k) => {
        const role = roleFor(k.id, user.id);
        if (role && mayTakeAway(k, role)) return true;
        skipped++; return false;
      });
      return { row: r, children: kids.map(gather) };
    };
    const tree = gather(row);
    checkQuota(user.org_id, size, user.id);
    const put = ({ row: r, children }, parent, name, top = false) => {
      let storage = null;
      if (r.storage) { storage = uid(); fs.copyFileSync(path.join(FILES_DIR, r.storage), path.join(FILES_DIR, storage)); }
      // A folder the copy was put in on purpose is remembered (for Move to…'s and Make a copy's Recent).
      const to = top && wantParent !== undefined && parent ? { to_id: parent } : {};
      const id = insertFile({ owner: user.id, parentId: parent, name, kind: r.kind, mime: r.mime, size: r.size, storage, content: r.content, activity: { action: 'copy', details: { from: r.name, ...to } } });
      const own = contentWithOwnMedia(r, r.content, user, { parent_id: parent }); // its pictures, yours to show
      if (own !== r.content) q('UPDATE files SET content = ? WHERE id = ?').run(own, id);
      // A folder's colour, and any item's description; a document's page setup (size, margins) too.
      if (r.color || r.description || r.page_setup) q('UPDATE files SET color = ?, description = ?, page_setup = ? WHERE id = ?').run(r.kind === 'folder' ? r.color : null, r.description, r.page_setup, id);
      for (const c of children) put(c, id, c.row.name);
      return id;
    };
    // Next to the original it's "Copy of …"; put somewhere else it keeps its name (a number is added if taken).
    const name = opts.name ? cleanName(opts.name) : (parentId ?? null) === (row.parent_id ?? null) ? `Copy of ${row.name}` : row.name;
    const id = tx(() => {
      const made = put(tree, parentId, name, true);
      // Shared with the same people (and groups) as the original, each as they were; its owner can edit it.
      if (opts.shareSame) {
        const now = Date.now();
        const people = q('SELECT user_id, direct_role FROM shares WHERE file_id = ? AND direct_role IS NOT NULL AND (expires_at IS NULL OR expires_at > ?)').all(row.id, now);
        if (row.owner_id !== user.id) people.push({ user_id: row.owner_id, direct_role: 'editor' });
        for (const p of people) {
          if (p.user_id === user.id || !canReach(user, p.user_id)) continue;
          q(`INSERT INTO shares (file_id, user_id, role, direct_role, shared_at, shared_by) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(file_id, user_id) DO UPDATE SET direct_role = excluded.direct_role`).run(made, p.user_id, p.direct_role, p.direct_role, now, user.id);
        }
        for (const g of q('SELECT group_id, role FROM group_shares WHERE file_id = ?').all(row.id)) q('INSERT OR IGNORE INTO group_shares (file_id, group_id, role) VALUES (?, ?, ?)').run(made, g.group_id, g.role);
        syncShares(made);
      }
      return made;
    });
    notifyPlace(parentId, user);
    if (opts.comments && EDITABLE.includes(row.kind)) copyComments(row.id, id);
    if (opts.shareSame) {
      sendTo(new Set(audienceFor(id)), { type: 'files-changed', parent_id: parentId });
      const made = loadFile(id, user);
      for (const x of q('SELECT user_id, direct_role FROM shares WHERE file_id = ? AND direct_role IS NOT NULL').all(id)) {
        bell([x.user_id], { kind: 'share', title: `${user.name || user.username} shared “${made.name}” with you`, body: x.direct_role === 'editor' ? 'You can edit' : x.direct_role === 'commenter' ? 'You can comment' : 'You can view', link: openLink(made), actor: user.name });
      }
    }
    return { ...loadFile(id, user), ...(row.kind === 'folder' && { copied: count, skipped }) };
  }

  /**
   * Make a copy… with "Copy comments": the open threads (first comments and replies), by the same people at the same
   * times, with ids of their own; a document's highlights in the copy point at them. Not who they were assigned to.
   */
  const copyComments = (fromId, toId) => {
    const rows = q(`SELECT c.* FROM file_comments c WHERE c.file_id = ? AND (
      (c.thread_id IS NULL AND c.resolved = 0) OR c.thread_id IN (SELECT id FROM file_comments WHERE file_id = ? AND thread_id IS NULL AND resolved = 0)) ORDER BY c.created_at`).all(fromId, fromId);
    if (!rows.length) return;
    const ids = new Map(rows.map((c) => [c.id, uid()]));
    tx(() => {
      for (const c of rows) {
        q(`INSERT INTO file_comments (id, file_id, thread_id, author_id, body, anchor, resolved, created_at, edited_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`).run(ids.get(c.id), toId, c.thread_id ? ids.get(c.thread_id) : null, c.author_id, c.body, c.anchor, c.created_at, c.edited_at);
      }
      // A document's comment highlights (ids may be short, so only those marks, not any text that matches)
      let json; try { json = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(toId).content || 'null'); } catch { json = null; }
      if (json?.type === 'doc') {
        (function walk(n) {
          if (n.marks) n.marks = n.marks.map((m) => (m.type === 'comment' && ids.has(m.attrs?.id) ? { ...m, attrs: { ...m.attrs, id: ids.get(m.attrs.id) } } : m));
          for (const c of n.content || []) walk(c);
        })(json);
        q('UPDATE files SET content = ? WHERE id = ?').run(JSON.stringify(json), toId);
      }
    });
  };

  r.post('/:id/copy', (req, res) => {
    res.status(201).json(publicFile(copyOne(req.user, req.params.id, req.body?.parent_id, { name: req.body?.name, shareSame: !!req.body?.share_same, comments: !!req.body?.comments })));
  });

  // Copies of several at once: { ids, parent_id? }. The room for all of them is checked first; then each is
  // copied on its own: [{ id, copy }] or [{ id, error }] (shared drives, files you may not copy).
  r.post('/copy-many', (req, res) => {
    const ids = [...new Set(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [])];
    if (!ids.length) throw bad('Choose what to copy');
    if (ids.length > 200) throw bad('At most 200 at a time');
    const total = ids.reduce((n, id) => n + (q(`WITH RECURSIVE t(id) AS (SELECT ? UNION SELECT f.id FROM files f JOIN t ON f.parent_id = t.id WHERE f.trashed = 0)
      SELECT COALESCE(SUM(f.size), 0) AS n FROM files f JOIN t ON t.id = f.id WHERE f.kind = 'file'`).get(id)?.n || 0), 0);
    checkQuota(req.user.org_id, total, req.user.id);
    const out = ids.map((id) => {
      try { return { id, copy: publicFile(copyOne(req.user, id, req.body.parent_id)) }; } catch (e) { return { id, error: e.message }; }
    });
    res.status(201).json(out);
  });

  // Breadcrumb path from the top-most folder this user can see.
  r.get('/:id/path', (req, res) => {
    const out = [];
    let cur = loadFile(req.params.id, req.user);
    for (let d = 0; cur && d < 64; d++) {
      out.unshift({ id: cur.id, name: cur.name, ...(cur.is_drive && { is_drive: 1 }) });
      if (!cur.parent_id || !roleFor(cur.parent_id, req.user.id)) break;
      cur = q('SELECT id, name, parent_id, is_drive FROM files WHERE id = ?').get(cur.parent_id);
    }
    res.json(out);
  });

  r.get('/:id/raw', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'file') throw bad('Not a binary file');
    sawFile(f.id, req.user.id);
    const inline = req.query.download === undefined && isInlineSafe(f.mime);
    if (!inline && !mayTakeAway(f, f.role)) throw forbidden(NO_TAKING); // viewing in the browser only
    res.setHeader('Content-Type', inline ? f.mime : 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Lock down anything rendered on our origin (the PDF viewer needs default CSP to work).
    if (f.mime !== 'application/pdf') res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'");
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.sendFile(path.join(FILES_DIR, f.storage), { headers: { 'Cache-Control': 'private, max-age=0' } });
  });

  // A document, or a Word or Markdown file, as a document's content (TipTap JSON), for Docs' "Compare
  // documents": as it stands now, pending suggestions left out. Nothing is saved.
  r.get('/:id/as-doc', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind === 'doc') {
      saveNow(f.id); // what's being typed right now, too
      const { content } = q('SELECT content FROM files WHERE id = ?').get(f.id);
      return res.json({ name: f.name, content: withoutSuggestions(JSON.parse(content)) });
    }
    const type = f.kind === 'file' ? officeKind(f.name) : null;
    if (type !== 'docx' && type !== 'md' && type !== 'odt') throw bad('Only documents, Word, OpenDocument and Markdown files can be compared');
    if (f.size > MAX_PREVIEW) throw bad('This file is too large to compare (20 MB at most)');
    const buf = fs.readFileSync(path.join(FILES_DIR, f.storage));
    let content;
    try { content = type === 'docx' ? (await docFromWord(buf)).doc : type === 'odt' ? (await docFromOdt(buf)).doc : docFromMarkdown(buf.toString('utf8')); }
    catch { throw bad("This file couldn't be read"); }
    res.json({ name: f.name, content });
  });

  // A spreadsheet, or an Excel or CSV file, as a spreadsheet's content, for Sheets' "Compare
  // spreadsheets": as it stands now. Nothing is saved.
  r.get('/:id/as-sheet', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind === 'sheet') {
      saveNow(f.id); // what's being typed right now, too
      const { content } = q('SELECT content FROM files WHERE id = ?').get(f.id);
      return res.json({ name: f.name, content: JSON.parse(content) });
    }
    const csv = f.kind === 'file' && /\.csv$/i.test(f.name);
    const ods = f.kind === 'file' && /\.ods$/i.test(f.name);
    if (!csv && !ods && !(f.kind === 'file' && /\.xlsx$/i.test(f.name))) throw bad('Only spreadsheets, Excel, OpenDocument and CSV files can be compared');
    if (f.size > MAX_PREVIEW) throw bad('This file is too large to compare (20 MB at most)');
    const buf = fs.readFileSync(path.join(FILES_DIR, f.storage));
    let content;
    try {
      if (csv) {
        const cells = {};
        parseCsv(buf.toString('utf8'), { keepEmpty: true }).slice(0, 20000).forEach((row, r) => row.slice(0, 200).forEach((v, c) => { if (v !== '') cells[`${colLetters(c)}${r + 1}`] = v; }));
        content = { sheets: [{ name: f.name.replace(/\.csv$/i, '').slice(0, 100) || 'Sheet1', cells }] };
      } else content = ods ? await sheetFromOds(buf) : await sheetFromExcel(buf);
    } catch { throw bad("This file couldn't be read"); }
    res.json({ name: f.name, content });
  });

  // A Word, Excel, PowerPoint or Markdown file as a read-only document, spreadsheet or presentation (nothing is saved).
  r.get('/:id/preview', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'file' || !officeKind(f.name)) throw bad('This kind of file has no preview');
    if (f.size > MAX_PREVIEW) throw bad('This file is too large to preview (20 MB at most): download it instead');
    sawFile(f.id, req.user.id);
    res.json(await officePreview(fs.readFileSync(path.join(FILES_DIR, f.storage)), f.name, req.user.id));
  });

  // What's inside a zip file, and unpacking it into a folder next to it (or in your Drive).
  const isZip = (f) => f.kind === 'file' && /\.zip$/i.test(f.name);
  r.get('/:id/zip', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!isZip(f)) throw bad('Not a zip file');
    res.json(await zipEntries(fs.readFileSync(path.join(FILES_DIR, f.storage))));
  });
  // What's in a calendar file (.ics) or contact cards (.vcf) kept in Drive, for its preview: the first 50 events
  // (title, when, where) or people (name, address, phone, company), and how many in all.
  r.get('/:id/cards', (req, res) => {
    res.json(cardsOfFile(loadFile(req.params.id, req.user), String(req.query.tz || 'UTC')));
  });
  // A code or data file's text (.json, .xml, .yaml, .py…) for its preview: the first 512 KB as UTF-8. Looking only, so
  // allowed for viewers even with downloading turned off (as a picture or PDF is shown to them). Not for binary files.
  r.get('/:id/source-text', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const out = sourceTextOf(f);
    // since: what colleagues changed since this person last opened it (worked out before this opening is noted).
    let since = null;
    // shown_at: until when they were shown the changes themselves; an assistant reading the file for them (an API
    // token) is told the same but doesn't use it up, so the person still hears of it when they open the file.
    const view = q('SELECT last_at, shown_at, seen_at FROM file_views WHERE file_id = ? AND user_id = ?').get(f.id, req.user.id);
    const seenAt = view ? Math.max(view.shown_at ?? view.last_at, view.seen_at ?? 0) : null; // seen_at: marked as seen in the list
    if (seenAt && !out.truncated && q('SELECT updated_at FROM files WHERE id = ?').get(f.id).updated_at > seenAt) { try { since = changedSince(f, out.text, seenAt, req.user.id); } catch { since = null; } }
    sawFile(f.id, req.user.id);
    q('UPDATE file_views SET shown_at = ? WHERE file_id = ? AND user_id = ?').run(req.apiToken ? seenAt ?? 0 : now(), f.id, req.user.id);
    res.json({ ...out, version: f.version, ...(since && { since }) });
  });
  // Who last changed a line of a text file (?line=N, as the preview numbers it): the line is followed back through the
  // file's earlier versions to the save that wrote it as it reads now. { line, text, by, at, version (that version's id;
  // null: the file as it is now), earliest (it reads so in the oldest version there is to go by), original (and that
  // one is the file as it was first added), was (how the line it replaced read; null when it was added),
  // earlier (its changes before that, latest first) }.
  r.get('/:id/line-history', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const src = sourceTextOf(f);
    if (src.truncated) throw bad('This file is too long to follow its lines here');
    const line = Number(req.query.line);
    const lines = src.text.split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    if (!Number.isInteger(line) || line < 1 || line > lines.length) throw bad(`Give line: a line number from 1 to ${Math.max(1, lines.length)}`);
    const { states, texts } = textStates(f, src.text);
    const changes = lineChanges(texts, line, 9);
    const found = changes[0];
    if (!found) throw bad('This line can’t be followed through the file’s versions (too much changed at once)');
    const names = new Map();
    const nameOf = (id) => { if (!names.has(id)) names.set(id, q('SELECT name FROM users WHERE id = ?').get(id)?.name || null); return names.get(id); };
    const told = (c) => { const st = states[c.index]; return { by: nameOf(st.by), at: st.at, version: st.version, earliest: c.earliest, original: c.earliest && st.number === 1,
      ...(!c.earliest && { was: c.was === null ? null : c.was.slice(0, 300) }), // was: what it replaced (null: the line was added)
      // before: the version just before that save ({ version, at }), to compare with it and see the whole change
      ...(!c.earliest && states[c.index + 1] && { before: { version: states[c.index + 1].version, at: states[c.index + 1].at } }) }; };
    // earlier: the changes before that one, latest first: how the line read after each (text), and the same about it.
    res.json({ line, text: lines[line - 1].slice(0, 300), ...told(found), line_then: found.line,
      earlier: changes.slice(1).map((c, k) => ({ text: changes[k].was.slice(0, 300), ...(changes[k].was.length > 300 && { cut: true }), ...told(c) })) }); // cut: only its first 300 characters are given
  });
  // Edit an uploaded text, code or data file in place: { text, version } (the version it was opened at). What was there
  // becomes an earlier version (so Version history and Compare show the change); refused when someone saved meanwhile.
  r.put('/:id/source-text', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'file' || !(TEXT_EXT_RE.test(f.name) || /\.(txt|md|markdown|log|csv|tsv)$/i.test(f.name))) throw bad('Only text, code and data files can be edited here');
    notLocked(f);
    if (typeof req.body?.text !== 'string') throw bad('Give the text');
    if (Number(req.body.version) !== f.version) throw new HttpError(409, 'Someone saved this file since you opened it: copy your changes, close it and open it again');
    if ((f.size || 0) > TEXT_PREVIEW_MAX) throw bad('This file is too large to edit here: download it, edit it and upload it as a new version');
    const bytes = Buffer.from(req.body.text, 'utf8');
    if (bytes.length > 1024 * 1024) throw bad('At most 1 MB of text');
    const owner = q('SELECT id, org_id FROM users WHERE id = ?').get(f.owner_id);
    checkQuota(owner.org_id, bytes.length, owner.id);
    const storage = uid();
    const follow = lineCommentsFollow(f, { text: req.body.text });
    let moved = false;
    fs.writeFileSync(path.join(FILES_DIR, storage), bytes);
    tx(() => {
      snapshot(f.id);
      q('UPDATE files SET storage = ?, size = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?').run(storage, bytes.length, now(), req.user.id, f.id);
      moved = follow();
    });
    recordActivity(f.id, req.user.id, 'edit');
    notify(f.id, { type: 'files-changed', parent_id: f.parent_id });
    if (moved) notify(f.id, { type: 'comments-changed', id: f.id });
    const g = loadFile(f.id, req.user);
    res.json({ ...publicFile(g), version: g.version });
  });
  // The same for a file that isn't in Drive (an email's attachment, a file sent in Chat): its text is sent, ?name= says which kind.
  r.post('/read-cards', express.text({ type: () => true, limit: '20mb' }), (req, res) => {
    const name = String(req.query.name || '');
    if (!CARD_FILE.test(name)) throw bad('Not a calendar file or contact cards');
    res.json(cardsOf(name, typeof req.body === 'string' ? req.body : '', String(req.query.tz || 'UTC')));
  });
  // An email saved in Drive (.eml): who, when, subject, text and what's attached.
  r.get('/:id/eml', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'file' || !/\.eml$/i.test(f.name)) throw bad('Not an email');
    res.json(await emlView(fs.readFileSync(path.join(FILES_DIR, f.storage))));
  });
  r.post('/:id/extract', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!isZip(f)) throw bad('Not a zip file');
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    const parentId = f.parent_id && atLeast(roleFor(f.parent_id, req.user.id) || '', 'editor') ? f.parent_id : null;
    const owner = req.user.id;
    let done;
    try {
      done = await extractZip(fs.readFileSync(path.join(FILES_DIR, f.storage)), {
        rootName: f.name.replace(/\.zip$/i, '') || 'Unzipped', parentId,
        checkSpace: (bytes) => checkQuota(req.user.org_id, bytes, req.user.id),
        makeFolder: (name, parent) => insertFile({ owner, parentId: parent, name, kind: 'folder', activity: { action: 'create', details: { from: f.name } } }),
        makeFile: ({ name, parentId: parent, size, storage, mime }) => insertFile({ owner, parentId: parent, name, kind: 'file', mime, size, storage, activity: { action: 'upload', details: { from: f.name } } }),
      });
    } catch (e) {
      if (e.root) permanentlyDelete(e.root);
      for (const s of e.written || []) fs.rm(path.join(FILES_DIR, s), { force: true }, () => {});
      throw e;
    }
    notifyPlace(parentId, req.user);
    res.status(201).json({ folder: publicFile(loadFile(done.id, req.user)), files: done.files, folders: done.folders });
  });

  // A file's words as plain text (documents, spreadsheets, presentations, Word, Excel, PowerPoint, text files):
  // for assistants reading it over MCP. Up to 200,000 characters.
  r.get('/:id/text', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind === 'folder') throw bad('A folder has no text');
    if (CO_EDITED.includes(f.kind)) saveNow(f.id); // as it stands, what's being typed right now included
    const full = q('SELECT * FROM files WHERE id = ?').get(f.id);
    // (a spreadsheet: as a table of its values, formulas worked out, rather than its words for searching)
    let sheetJson = null;
    if (f.kind === 'sheet') { saveNow(f.id); try { sheetJson = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}'); } catch { sheetJson = null; } }
    // (a document: as it stands, pending suggestions left out and listed apart, so "March" struck through and "April" added don't read "MarchApril")
    let docJson = null;
    if (f.kind === 'doc') { saveNow(f.id); try { docJson = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}'); } catch { docJson = null; } }
    const text = String((sheetJson ? await sheetReadingText(sheetJson) : docJson ? docText(withoutSuggestions(docJson)) : await textOf(full)) || '');
    const suggestions = docJson ? suggestionsOf(f.id).map(({ id, name, at, deleted, inserted }) => ({ id, by: name, at, deleted, inserted })) : undefined;
    // (reading its text isn't an opening: an assistant is told the person hasn't seen the latest change, and they still are)
    res.json({ file: { ...publicFile(f), ...sharedWith(f, req.user.id), ...changedFields(f, req.user.id) }, text: text.slice(0, 200000), truncated: text.length > 200000, ...(suggestions?.length && { suggestions }) });
  });
  r.get('/:id/content', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!EDITABLE.includes(f.kind)) throw bad('No editable content');
    if (CO_EDITED.includes(f.kind)) saveNow(f.id); // as it stands, what's being typed right now included
    const { content } = q('SELECT content FROM files WHERE id = ?').get(f.id);
    res.json({ file: publicFile(f), content: JSON.parse(content) });
  });

  // Save with optimistic concurrency: client sends the version it edited.
  r.put('/:id/content', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (!EDITABLE.includes(f.kind)) throw bad('No editable content');
    notLocked(f);
    const json = JSON.stringify(req.body.content ?? null);
    protectionsKept(f, json, req.user);
    // One earlier version per editing session: when someone else edited last, or after a pause.
    const cur = q('SELECT version, updated_at, updated_by, owner_id FROM files WHERE id = ?').get(f.id);
    const newSession = cur.version === Number(req.body.version) && cur.version > 1
      && ((cur.updated_by || cur.owner_id) !== req.user.id || now() - cur.updated_at > SESSION_MS);
    if (newSession) snapshot(f.id);
    const result = q(`UPDATE files SET content = ?, size = ?, version = version + 1, updated_at = ?, updated_by = ?
                      WHERE id = ? AND version = ?`)
      .run(json, Buffer.byteLength(json), now(), req.user.id, f.id, Number(req.body.version));
    if (!result.changes) {
      const cur = q('SELECT content, version FROM files WHERE id = ?').get(f.id);
      return res.status(409).json({ error: 'Someone else changed this file', version: cur.version, content: JSON.parse(cur.content) });
    }
    const version = f.version + 1;
    recordActivity(f.id, req.user.id, 'edit');
    if (CO_EDITED.includes(f.kind)) resetRoom(f.id); // anyone co-editing reloads this version
    notify(f.id, { type: 'content-changed', id: f.id, version, by: req.user.id, by_name: req.user.name });
    res.json({ version });
  });

  // Add rows to the bottom of a spreadsheet's table: { sheet?, rows: [[…], …] } (sheetrows.js). Open in
  // someone's browser, the rows reach them live (as form responses do); protected ranges still hold, and
  // the sheet as it was is kept in its version history when someone else edited it last.
  r.post('/:id/rows', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'sheet') throw bad('Rows can only be added to a spreadsheet');
    notLocked(f);
    saveNow(f.id);
    const cur = q('SELECT updated_at, updated_by, owner_id FROM files WHERE id = ?').get(f.id);
    if ((cur.updated_by || cur.owner_id) !== req.user.id || now() - cur.updated_at > SESSION_MS) snapshot(f.id);
    let out = null;
    changeSheet(f.id, (json) => {
      out = appendRows(json, { sheet: req.body?.sheet ? String(req.body.sheet) : null, rows: req.body?.rows });
      protectionsKept(f, JSON.stringify(out.content), req.user); // throws before anything changes
      return out.content;
    }, req.user.id);
    if (!out) throw bad('That spreadsheet couldn’t be changed');
    recordActivity(f.id, req.user.id, 'edit');
    res.json({ sheet: out.sheet, range: out.range, added: out.added });
  });

  // Add slides to a presentation from an outline (decktext.js): { slides: [{ title, points?, subtitle?, notes? }], after? }
  // after slide `after` (1-based; the end when not given), live for anyone with it open, the version before kept.
  r.post('/:id/slides', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'slides') throw bad('Slides can only be added to a presentation');
    notLocked(f);
    const made = deckFromOutline(req.body?.slides).slides;
    saveNow(f.id);
    const cur = q('SELECT updated_at, updated_by, owner_id FROM files WHERE id = ?').get(f.id);
    if ((cur.updated_by || cur.owner_id) !== req.user.id || now() - cur.updated_at > SESSION_MS) snapshot(f.id);
    let at = 0, total = 0;
    changeDeck(f.id, (deck) => {
      const slides = Array.isArray(deck.slides) ? deck.slides : [];
      const after = req.body?.after === undefined || req.body?.after === null ? slides.length : Number(req.body.after);
      if (!Number.isInteger(after) || after < 0 || after > slides.length) throw bad(`after is a slide number from 0 to ${slides.length}`);
      if (slides.length + made.length > 500) throw bad('A presentation can have at most 500 slides');
      at = after; total = slides.length + made.length;
      return { ...deck, slides: [...slides.slice(0, after), ...made, ...slides.slice(after)] };
    }, req.user.id);
    recordActivity(f.id, req.user.id, 'edit');
    res.json({ added: made.length, first: at + 1, slides: total });
  });

  // Change cells of a spreadsheet: { sheet?, cells?: { B4: value }, at?, rows? } (sheetrows.js), live and kept
  // as adding rows is; gives back what the changed cells now show (formulas worked out).
  r.post('/:id/cells', async (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'sheet') throw bad('Cells can only be changed in a spreadsheet');
    notLocked(f);
    saveNow(f.id);
    const cur = q('SELECT updated_at, updated_by, owner_id FROM files WHERE id = ?').get(f.id);
    if ((cur.updated_by || cur.owner_id) !== req.user.id || now() - cur.updated_at > SESSION_MS) snapshot(f.id);
    let out = null;
    changeSheet(f.id, (json) => {
      out = setCells(json, { sheet: req.body?.sheet ? String(req.body.sheet) : null, cells: req.body?.cells ?? null, at: req.body?.at ?? null, rows: req.body?.rows ?? null });
      protectionsKept(f, JSON.stringify(out.content), req.user); // throws before anything changes
      return out.content;
    }, req.user.id);
    if (!out) throw bad('That spreadsheet couldn’t be changed');
    recordActivity(f.id, req.user.id, 'edit');
    const index = out.content.sheets.findIndex((s) => s.name === out.sheet);
    const shown = formulaResults(out.content, index);
    const values = Object.fromEntries(out.changed.slice(0, 200).map((k) => { const v = shown(k); return [k, !v ? null : 'number' in v ? v.number : 'bool' in v ? v.bool : 'error' in v ? v.error : v.text]; }));
    res.json({ sheet: out.sheet, changed: out.changed.length, values });
  });

  // Add text to the end of a document: { text, tab? } (lines; # headings), into the tab named in a document
  // of tabs (else the last). Open in someone's browser, it appears live; otherwise saved straight away.
  r.post('/:id/append', async (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'doc') throw bad('Text can only be added to a document');
    notLocked(f);
    const text = String(req.body?.text ?? '');
    const from = req.body?.table_from; // a spreadsheet's cells as a table after the text: { file, sheet?, range?, header? }
    if (!text.trim() && !from) throw bad('Give the text to add');
    if (text.length > 200000) throw bad('That’s too much text to add at once');
    let table = null;
    if (from) {
      const sf = loadFile(String(from.file || '').replace(/^file:/, ''), req.user);
      if (sf.kind !== 'sheet') throw bad('table_from is a spreadsheet');
      if (!mayTakeAway(sf, sf.role)) throw forbidden(NO_TAKING);
      saveNow(sf.id);
      const data = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(sf.id).content || '{}');
      const byName = typeof from.sheet === 'string' ? (data.sheets || []).findIndex((x) => x.name === from.sheet) : Number(from.sheet) || 0;
      if (byName < 0) throw bad(`“${sf.name}” has no sheet called “${from.sheet}”`);
      const t = await sheetTable(data, byName, String(from.range || ''));
      if (t.error) throw bad(t.error);
      const head = from.header !== false && t.rows.length > 1;
      const cell = (c, h) => ({ type: h ? 'tableHeader' : 'tableCell', content: [{ type: 'paragraph', ...(c.text && { content: [{ type: 'text', text: c.text, ...(c.bold && !h && { marks: [{ type: 'bold' }] }) }] }) }] });
      table = { type: 'table', content: t.rows.map((row, i) => ({ type: 'tableRow', content: row.map((c) => cell(c, head && i === 0)) })) };
    }
    saveNow(f.id);
    const cur = q('SELECT updated_at, updated_by, owner_id FROM files WHERE id = ?').get(f.id);
    if ((cur.updated_by || cur.owner_id) !== req.user.id || now() - cur.updated_at > SESSION_MS) snapshot(f.id);
    const nodes = [...(text.trim() ? docFromText(text).content : []), ...(table ? [table] : [])];
    const tab = appendToDocument(f.id, nodes, req.body?.tab ? String(req.body.tab) : null, req.user.id);
    recordActivity(f.id, req.user.id, 'edit');
    res.json({ added: nodes.length, tab, ...(table && { table_rows: table.content.length }) });
  });

  // Find and replace in a document's text: { find, replace, all?, match_case? }, live for anyone editing it; the
  // version before goes to its history as for adding text. Suggestions and comments on the words stay as marks.
  // Accept or reject pending suggestions: { accept: true|false, ids?: [...], from?: "a name" } (all of them when neither is given).
  r.post('/:id/suggestions', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'doc') throw bad('Only documents have suggestions');
    notLocked(f);
    if (typeof req.body?.accept !== 'boolean') throw bad('Say whether to accept or reject (accept: true or false)');
    const ids = Array.isArray(req.body?.ids) ? new Set(req.body.ids.map(String)) : null;
    const from = req.body?.from ? String(req.body.from).trim().toLowerCase() : null;
    const pick = (sg) => (!ids || ids.has(sg.id)) && (!from || sg.name.toLowerCase() === from);
    saveNow(f.id);
    const matching = suggestionsOf(f.id).filter(pick);
    if (!matching.length) return res.json({ resolved: 0, left: suggestionsOf(f.id).length });
    snapshot(f.id);
    const count = resolveSuggestions(f.id, pick, req.body.accept, req.user.id);
    if (count) recordActivity(f.id, req.user.id, 'edit');
    // Whoever made them hears what became of them (not someone answering their own).
    const verb = req.body.accept ? 'accepted' : 'rejected';
    for (const by of new Set(matching.map((x) => x.by).filter((u) => u && u !== req.user.id))) {
      if (!roleFor(f.id, by)) continue; // (no longer has the file)
      const theirs = matching.filter((x) => x.by === by);
      bell([by], { kind: 'reply', title: `${req.user.name} ${verb} ${theirs.length === 1 ? 'your suggestion' : `${theirs.length} of your suggestions`} in “${f.name}”`,
        body: theirs.slice(0, 3).map(describeSuggestion).join(' · '), link: `/docs/${f.id}`, actor: req.user.name });
    }
    res.json({ resolved: count, left: suggestionsOf(f.id).length });
  });

  r.post('/:id/replace', (req, res) => {
    // Commenters may suggest (as in Docs), not change outright.
    const f = loadFile(req.params.id, req.user, req.body?.suggest ? 'commenter' : 'editor');
    if (f.kind !== 'doc') throw bad('Text can only be replaced in a document');
    notLocked(f);
    const find = String(req.body?.find ?? ''), replace = String(req.body?.replace ?? '');
    if (!find) throw bad('Give the text to find');
    if (find.length > 5000 || replace.length > 20000) throw bad('That’s too much text to replace at once');
    if (/[\n\r]/.test(find)) throw bad('Find text within one paragraph (no line breaks)');
    saveNow(f.id);
    const cur = q('SELECT updated_at, updated_by, owner_id FROM files WHERE id = ?').get(f.id);
    if ((cur.updated_by || cur.owner_id) !== req.user.id || now() - cur.updated_at > SESSION_MS) snapshot(f.id);
    // suggest: as suggestions in the person's name (Docs' suggesting mode), to accept or reject, instead of changed outright.
    const suggest = req.body?.suggest ? { by: req.user.id, name: req.user.name, at: now() } : null;
    const count = replaceInDocument(f.id, find, replace.replace(/[\r\n]+/g, ' '), { all: req.body?.all !== false, matchCase: req.body?.match_case !== false, suggest }, req.user.id);
    if (count) recordActivity(f.id, req.user.id, 'edit');
    res.json({ replaced: count });
  });

  // Lock or unlock: { locked }. Editors can lock; whoever locked it, or the owner, can unlock.
  r.put('/:id/lock', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind === 'folder') throw bad('Folders can\'t be locked');
    const locked = !!req.body?.locked;
    if (locked === !!f.locked_at) return res.json(publicFile(f));
    if (!locked && f.locked_by !== req.user.id && f.role !== 'owner') throw forbidden(`Only ${f.locked_by_name || 'whoever locked it'} or the owner can unlock it`);
    if (CO_EDITED.includes(f.kind)) saveNow(f.id); // keep what's being typed now
    q('UPDATE files SET locked_by = ?, locked_at = ? WHERE id = ?').run(locked ? req.user.id : null, locked ? now() : null, f.id);
    if (CO_EDITED.includes(f.kind)) resetRoom(f.id); // open editors reload, read-only or editable again
    recordActivity(f.id, req.user.id, locked ? 'lock' : 'unlock');
    const after = loadFile(f.id, req.user);
    notify(f.id, { type: 'file-locked', id: f.id, locked_at: after.locked_at, by_name: req.user.name });
    notify(f.id, { type: 'files-changed', parent_id: f.parent_id });
    res.json(publicFile(after));
  });

  // Rename several at once: { ids, find, replace, match_case, prefix, suffix, base, number, start, preview }. Each is checked on its own
  // (you need to be able to edit it); with preview nothing changes. [{ id, from, to }] or [{ id, from, error }].
  r.post('/rename-many', (req, res) => {
    // { names: { id: name } } sets each name as given (Undo after renaming several: their names before).
    if (req.body?.names && typeof req.body.names === 'object') {
      const entries = Object.entries(req.body.names).slice(0, 500);
      if (!entries.length) throw bad('Choose what to rename');
      const out = [];
      tx(() => {
        for (const [id, name] of entries) {
          let f;
          try { f = loadFile(id, req.user, 'editor'); } catch { out.push({ id, error: 'You can’t rename this one' }); continue; }
          let n;
          try { n = cleanName(name); } catch (e) { out.push({ id, from: f.name, error: e.message }); continue; }
          if (n === f.name) { out.push({ id, from: f.name, to: n, same: true }); continue; }
          const to = uniqueName(f.parent_id, f.owner_id, n);
          q('UPDATE files SET name = ?, updated_at = ? WHERE id = ?').run(to, now(), f.id);
          recordActivity(f.id, req.user.id, 'rename', { from: f.name, to });
          out.push({ id, from: f.name, to });
        }
      });
      for (const x of out) if (x.to && !x.same) notify(x.id, { type: 'files-changed' });
      return res.json(out);
    }
    const ids = [...new Set(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [])];
    if (!ids.length) throw bad('Choose what to rename');
    if (ids.length > 500) throw bad('At most 500 at a time');
    const rule = { find: String(req.body.find || '').slice(0, 255), replace: String(req.body.replace || '').slice(0, 255), matchCase: !!req.body.match_case,
      prefix: String(req.body.prefix || '').slice(0, 100), suffix: String(req.body.suffix || '').slice(0, 100), base: String(req.body.base || '').trim().slice(0, 200) };
    const numbered = !!req.body.number;
    const start = numbered ? Number(req.body.start ?? 1) : null;
    if (numbered && (!Number.isInteger(start) || start < 0 || start > 1e6)) throw bad('Start numbering at a whole number');
    if (!rule.find && !rule.prefix && !rule.suffix && !rule.base && !numbered) throw bad('Say what to change: text to find, a new name, numbers, or text to add before or after');
    // Numbered in name order (img2 before img10), as many digits as the last number needs (01 … 12).
    const order = numbered ? ids.map((id) => ({ id, name: q('SELECT name FROM files WHERE id = ?').get(id)?.name || '' })).sort(byName).map((x) => x.id) : ids;
    const digits = numbered ? String(start + ids.length - 1).length : 1;
    const out = [];
    const touched = new Set();
    tx(() => {
      for (const [i, id] of order.entries()) {
        let f;
        try { f = loadFile(id, req.user, 'editor'); } catch { out.push({ id, from: null, error: 'You can’t rename this one' }); continue; }
        if (f.is_drive) { out.push({ id, from: f.name, error: 'Shared drives are renamed one at a time' }); continue; }
        const want = renamed(f.name, f.kind, { ...rule, ...(numbered && { number: start + i, digits }) });
        if (want === f.name) { out.push({ id, from: f.name, to: f.name, same: true }); continue; }
        let n;
        try { n = cleanName(want); } catch (e) { out.push({ id, from: f.name, error: e.message }); continue; }
        if (req.body.preview) { out.push({ id, from: f.name, to: n }); continue; }
        const to = uniqueName(f.parent_id, f.owner_id, n);
        q('UPDATE files SET name = ?, updated_at = ? WHERE id = ?').run(to, now(), f.id);
        recordActivity(f.id, req.user.id, 'rename', { from: f.name, to });
        touched.add(f.id);
        out.push({ id, from: f.name, to });
      }
    });
    for (const id of touched) notify(id, { type: 'files-changed' });
    res.json(out);
  });

  r.patch('/:id', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    const { name, parent_id, trashed } = req.body;
    // Page setup (documents): checked before anything changes.
    const setup = req.body.page_setup !== undefined && f.kind === 'doc' ? readSetup(req.body.page_setup) : undefined;
    if (req.body.page_setup !== undefined && f.kind !== 'doc') throw bad('Only documents have a page setup');
    const color = req.body.color !== undefined ? (req.body.color === null || req.body.color === '' ? null : /^#[0-9a-f]{6}$/i.test(String(req.body.color)) ? String(req.body.color).toLowerCase() : (() => { throw bad('Pick a colour like #1a73e8'); })()) : undefined;
    if (color !== undefined && f.kind !== 'folder') throw bad('Only folders have a colour');
    const description = req.body.description !== undefined ? (str(req.body.description ?? '', { max: 2000, name: 'Description' }) || null) : undefined;
    if (req.body.no_download !== undefined && f.role !== 'owner') throw forbidden('Only the owner can change who may download it');
    if (req.body.no_download !== undefined && f.kind === 'folder') throw bad('Set this on files, not folders');
    tx(() => {
      if (req.body.no_download !== undefined) {
        q('UPDATE files SET no_download = ? WHERE id = ?').run(req.body.no_download ? 1 : 0, f.id);
        recordActivity(f.id, req.user.id, 'share', { added: [], removed: [], note: req.body.no_download ? 'Viewers and commenters can’t download, print or copy' : 'Viewers and commenters can download, print and copy' });
      }
      if (color !== undefined) q('UPDATE files SET color = ? WHERE id = ?').run(color, f.id);
      if (description !== undefined) q('UPDATE files SET description = ? WHERE id = ?').run(description, f.id);
      if (setup !== undefined) q('UPDATE files SET page_setup = ? WHERE id = ?').run(setup ? JSON.stringify(setup) : null, f.id);
      if (name !== undefined) {
        const n = cleanName(name);
        if (n !== f.name) {
          const to = uniqueName(f.parent_id, f.owner_id, n);
          q('UPDATE files SET name = ?, updated_at = ? WHERE id = ?').run(to, now(), f.id);
          recordActivity(f.id, req.user.id, 'rename', { from: f.name, to });
        }
      }
      if (f.is_drive && parent_id !== undefined && parent_id !== f.parent_id) throw bad('A shared drive can’t be moved into a folder');
      if (f.is_drive && trashed !== undefined && f.role !== 'owner') throw forbidden('Only its owner can delete a shared drive');
      if (parent_id !== undefined && parent_id !== f.parent_id) {
        if (parent_id === null) {
          if (f.role !== 'owner' || f.owner_id !== req.user.id) throw forbidden('Only the owner can move this to their root');
        } else {
          resolveParent(parent_id, req.user);
          if (subtreeIds(f.id).includes(parent_id)) throw bad('Cannot move a folder into itself');
        }
        q('UPDATE files SET parent_id = ? WHERE id = ?').run(parent_id, f.id);
        recordActivity(f.id, req.user.id, 'move', { to: parent_id ? q('SELECT name FROM files WHERE id = ?').get(parent_id)?.name : null, ...(parent_id && { to_id: parent_id }) });
      }
      if (trashed !== undefined && !!trashed !== !!f.trashed) {
        q('UPDATE files SET trashed = ?, trashed_at = ?, updated_at = ? WHERE id = ?').run(trashed ? 1 : 0, trashed ? now() : null, now(), f.id);
        keepApproved(f.id, f.updated_at);
        recordActivity(f.id, req.user.id, trashed ? 'trash' : 'restore');
      }
    });
    if (trashed !== undefined && f.kind === 'file') announceFileState(f.id);
    notify(f.id, { type: 'files-changed', parent_id: f.parent_id });
    if (setup !== undefined) notify(f.id, { type: 'page-setup', id: f.id, page_setup: setup });
    // Put in the Trash with requests still waiting on it (or on what's inside): say how many, since they're set aside until it's restored.
    let held = null;
    if (trashed === true && !f.trashed) {
      const ids = JSON.stringify(subtreeIds(f.id));
      const count = (table) => q(`SELECT COUNT(*) AS n FROM ${table} WHERE status = 'pending' AND file_id IN (SELECT value FROM json_each(?))`).get(ids).n;
      const h = { signatures: count('sign_requests'), approvals: count('approvals') };
      if (h.signatures || h.approvals) held = h;
    }
    res.json({ ...publicFile(loadFile(f.id, req.user)), ...(held && { held }) });
  });

  // Add a shortcut to a file or folder you can open: { parent_id } (none = My Drive). One per place.
  r.post('/:id/shortcut', (req, res) => {
    const t = loadFile(req.params.id, req.user);
    if (t.trashed) throw bad('That is in the trash');
    const parentId = resolveParent(req.body?.parent_id, req.user);
    if (parentId === t.id || (parentId && t.kind === 'folder' && subtreeIds(t.id).includes(parentId))) throw bad('A folder can\'t hold a shortcut to itself');
    const dup = parentId ? q('SELECT id FROM file_shortcuts WHERE parent_id = ? AND target_id = ?').get(parentId, t.id)
      : q('SELECT id FROM file_shortcuts WHERE parent_id IS NULL AND owner_id = ? AND target_id = ?').get(req.user.id, t.id);
    if (dup) return res.json({ id: dup.id, existing: true });
    if (q('SELECT COUNT(*) AS n FROM file_shortcuts WHERE owner_id = ?').get(req.user.id).n >= MAX_SHORTCUTS) throw bad(`Up to ${MAX_SHORTCUTS} shortcuts`);
    const id = uid();
    q('INSERT INTO file_shortcuts (id, owner_id, parent_id, target_id, created_at) VALUES (?, ?, ?, ?, ?)').run(id, req.user.id, parentId, t.id, now());
    notifyPlace(parentId, req.user);
    res.status(201).json({ id });
  });

  // Remove a shortcut (whoever made it, or anyone who can edit the folder it's in). What it points to stays.
  r.delete('/shortcuts/:sid', (req, res) => {
    const s = q('SELECT * FROM file_shortcuts WHERE id = ?').get(req.params.sid);
    if (!s) throw notFound();
    if (s.owner_id !== req.user.id && !(s.parent_id && atLeast(roleFor(s.parent_id, req.user.id), 'editor'))) throw notFound();
    q('DELETE FROM file_shortcuts WHERE id = ?').run(s.id);
    if (s.parent_id) notify(s.parent_id, { type: 'files-changed', parent_id: s.parent_id });
    else sendTo([req.user.id], { type: 'files-changed', parent_id: null });
    res.json({ ok: true });
  });

  r.delete('/:id', (req, res) => {
    // Yours, or (deleted already) anything in a shared drive you can edit.
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.role !== 'owner' && !(f.trashed && driveOf(f.id))) throw forbidden('You need owner access');
    keepIfHeld(f.owner_id, `“${f.name}”`);
    const audience = audienceFor(f.id);
    tx(() => permanentlyDelete(f.id));
    audit(req, 'file.delete', { target: f.name });
    sendTo(audience, { type: 'files-changed', parent_id: f.parent_id });
    res.json({ ok: true });
  });

  // Words for a place in a file a link points at (a card in Chat): ?slide=<id> → "Slide 3", ?tab=<id> → its title,
  // ?heading=<anchor> → the heading's words. For anyone who can open it; a place that's gone says so.
  r.get('/:id/place', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind === 'file' && req.query.line !== undefined) { // a link to a line of a text file: how that line reads now
      if (!/^[1-9][0-9]{0,6}$/.test(String(req.query.line))) throw bad('Give a line number');
      const n = Number(req.query.line);
      const lines = sourceTextOf(f).text.split('\n');
      if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
      if (n > lines.length) return res.json({ words: 'A line no longer there' });
      // &to=<m>: a run of lines, told by its first line with words (as much of the run as the file still has).
      if (req.query.to !== undefined && !/^[1-9][0-9]{0,6}$/.test(String(req.query.to))) throw bad('Give a line number');
      const to = Math.min(Number(req.query.to) || 0, lines.length);
      const text = (to > n ? lines.slice(n - 1, to).find((l) => l.trim()) || '' : lines[n - 1]).trim();
      return res.json({ words: `${to > n ? `Lines ${n}–${to}` : `Line ${n}`}${text ? `: “${text.length > 120 ? `${text.slice(0, 120)}…` : text}”` : ''}` });
    }
    saveNow(f.id);
    const json = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}');
    const { slide, tab, heading } = req.query;
    if (f.kind === 'slides' && slide) {
      const n = (json.slides || []).findIndex((x) => x.id === String(slide));
      return res.json({ words: n >= 0 ? `Slide ${n + 1}` : 'A slide since deleted' });
    }
    if (f.kind === 'doc' && tab) {
      const tabs = (json.content || []).filter((x) => x.type === 'docTab');
      const n = tabs.findIndex((x) => x.attrs?.id === String(tab));
      return res.json({ words: n >= 0 ? `Tab “${tabs[n].attrs?.title || `Tab ${n + 1}`}”` : 'A tab since deleted' });
    }
    if (f.kind === 'doc' && heading) {
      const h = headingsOfDoc(json).find((x) => x.anchor === String(heading));
      return res.json({ words: h ? `“${h.text.slice(0, 120)}”` : 'A heading since changed' });
    }
    throw bad('Give a slide, a tab, a heading or a line');
  });

  // Pictures in a presentation, document or spreadsheet: anyone who can open it sees them, even if the
  // picture file itself isn't shared with them. Only pictures it uses, owned by someone who can edit it.
  r.get('/:id/pictures/:pic', (req, res) => {
    const deck = loadFile(req.params.id, req.user);
    if (!['slides', 'doc', 'sheet'].includes(deck.kind)) throw notFound();
    const pic = String(req.params.pic);
    const inSaved = () => picturesIn(deck.kind, JSON.parse(q('SELECT content FROM files WHERE id = ?').get(deck.id).content || '{}')).has(pic);
    // Open and changed live (a colleague's new picture, a copied slide): save it first, then look.
    const used = inSaved() || (saveNow(deck.id), inSaved())
      // Just put in and not saved yet: the person who added it can see their own picture.
      || q("SELECT 1 FROM files WHERE id = ? AND owner_id = ?").get(pic, req.user.id);
    const f = used && q('SELECT * FROM files WHERE id = ? AND kind = ? AND trashed = 0').get(pic, 'file');
    const video = deck.kind === 'slides' && (/^video\/(mp4|webm|ogg|quicktime)$/.test(f?.mime || '') || SLIDE_AUDIO.test(f?.mime || '')); // a video or sound on a slide (played from here, seeking included)
    if (!f || !(video || /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(f.mime || '')) || !atLeast(roleFor(deck.id, f.owner_id), 'editor')) throw notFound('Picture not found');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.sendFile(path.join(FILES_DIR, f.storage), { headers: { 'Cache-Control': 'private, max-age=3600' } });
  });

  // Import slides from another presentation into this one: { from, slides: [slide ids] } gives back
  // copies of those slides (new ids) to put in. Their pictures are copied for the person importing,
  // next to this presentation (or in their Drive), so everyone who can open it sees them.
  r.post('/:id/import-slides', (req, res) => {
    const deck = loadFile(req.params.id, req.user, 'editor');
    const src = loadFile(String(req.body?.from || ''), req.user);
    if (deck.kind !== 'slides' || src.kind !== 'slides') throw bad('Slides can only come from another presentation');
    if (!mayTakeAway(src, src.role)) throw forbidden(NO_TAKING);
    const want = Array.isArray(req.body?.slides) ? req.body.slides.map(String).slice(0, 100) : [];
    if (!want.length) throw bad('Choose the slides to import');
    saveNow(src.id); // what's being changed there right now
    const content = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(src.id).content || '{}');
    const chosen = (content.slides || []).filter((sl) => want.includes(sl.id));
    if (!chosen.length) throw notFound('Those slides aren’t in that presentation any more');
    const slides = copiedSlides(src, chosen, req.user, deck);
    res.json({ slides, theme: content.theme || null });
  });

  /**
   * Slides of `src` as slides for presentation `deck`: new ids, and their pictures, videos and sound copied for `user`
   * (beside the deck when they can add files there), as `deck` will show only files someone who can edit it owns.
   * Only those `src` could show itself are copied (owned by someone who can edit it); others are left out.
   */
  const copiedSlides = (src, chosen, user, deck) => {
    const copied = copiedMedia(src, picturesIn('slides', { slides: chosen }), user, deck);
    const fresh = () => crypto.randomBytes(6).toString('base64url');
    const withFile = (it) => ['image', 'video', 'audio'].includes(it.type) && it.fileId;
    const slides = chosen.map(({ bgImage, ...sl }) => ({ ...JSON.parse(JSON.stringify(sl)), id: fresh(), ...(bgImage && copied.has(bgImage) && { bgImage: copied.get(bgImage) }),
      items: (sl.items || []).flatMap((it) => (withFile(it) && !copied.has(it.fileId) ? [] : [{ ...JSON.parse(JSON.stringify(it)), id: fresh(), ...(withFile(it) ? { fileId: copied.get(it.fileId) } : {}) }]))
        .map((it) => (it.link?.slide ? (({ link, ...rest }) => rest)(it) : it)) })); // (a link to another slide of that presentation: not one here)
    return slides;
  };

  /**
   * Copies, for `user`, of the pictures, videos and sounds `ids` that file `src` uses, for file `target`
   * (beside it when they can add files there), as it will show only files someone who can edit it owns.
   * Only those `src` could show itself are copied (owned by someone who can edit it). Gives old id -> new.
   */
  const copiedMedia = (src, ids, user, target) => {
    const parentId = target.parent_id && atLeast(roleFor(target.parent_id, user.id) || '', 'editor') ? target.parent_id : null;
    const copied = new Map(); // old file id -> new
    const media = [...ids].map((pid) => q("SELECT * FROM files WHERE id = ? AND kind = 'file' AND trashed = 0").get(pid)).filter(Boolean);
    checkQuota(user.org_id, media.reduce((n, f) => n + (f.size || 0), 0), user.id);
    for (const f of media) {
      if (!/^(image|video|audio)\//.test(f.mime || '') || !atLeast(roleFor(src.id, f.owner_id) || '', 'editor')) continue;
      const storage = uid();
      fs.copyFileSync(path.join(FILES_DIR, f.storage), path.join(FILES_DIR, storage));
      copied.set(f.id, insertFile({ owner: user.id, parentId, name: f.name, kind: 'file', mime: f.mime, size: f.size, storage, activity: { action: 'copy', details: { from: `${f.name} in ${src.name}` } } }));
    }
    if (copied.size) notifyPlace(parentId, user);
    return copied;
  };
  /**
   * A copy of a whole document, spreadsheet or presentation (Make a copy, a template) belongs to `user`: the pictures,
   * videos and sounds in it that someone else owns wouldn't show there, so they're copied for `user` and `content`
   * (stored JSON) given back pointing at the copies. Ids are long random strings, so replacing them is safe.
   */
  const contentWithOwnMedia = (src, content, user, target) => {
    if (!content || !EDITABLE.includes(src.kind)) return content;
    let parsed; try { parsed = JSON.parse(content); } catch { return content; }
    const theirs = [...picturesIn(src.kind, parsed)].filter((id) => q('SELECT owner_id FROM files WHERE id = ?').get(id)?.owner_id !== user.id);
    if (!theirs.length) return content;
    let out = content;
    for (const [from, to] of copiedMedia(src, theirs, user, target)) out = out.split(from).join(to);
    return out;
  };

  /**
   * "Copy to a new …": a new file of `kind` for `user`, named `name`, holding `content` (from `fill(file)`, given the
   * new file's row so its pictures can be copied for it), beside `src` when they can add files there.
   */
  const newFileBeside = (req, src, kind, name, fill) => {
    const parentId = src.parent_id && atLeast(roleFor(src.parent_id, req.user.id) || '', 'editor') ? src.parent_id : null;
    const id = insertFile({ owner: req.user.id, parentId, name: cleanName(name), kind, content: JSON.stringify(EMPTY[kind]), size: 0 });
    const content = JSON.stringify(fill(q('SELECT * FROM files WHERE id = ?').get(id)));
    q('UPDATE files SET content = ?, size = ? WHERE id = ?').run(content, Buffer.byteLength(content), id);
    indexSoon();
    notifyPlace(parentId, req.user);
    return loadFile(id, req.user);
  };

  // Copy one tab of a document to the end of another document (or the same one), for someone who can edit both;
  // open there, it arrives live. Its pictures are copied for it.
  r.post('/:id/doc-tabs/:tab/copy-to', (req, res) => {
    const src = loadFile(req.params.id, req.user, 'editor');
    if (src.kind !== 'doc') throw bad('Only a document has tabs');
    saveNow(src.id);
    const srcJson = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(src.id).content || '{}');
    const tab = tabOf(srcJson, req.params.tab);
    if (!tab) throw notFound('No such tab');
    const title = String(tab.attrs?.title || '') || `Tab ${(srcJson.content || []).filter((n) => n.type === 'docTab').indexOf(tab) + 1}`;
    if (req.body?.new) { // a document of its own: what's in the tab
      const n = newFileBeside(req, src, 'doc', `${src.name} – ${title}`, (nf) => {
        const doc = { type: 'doc', content: tabContentCopy(tab, copiedMedia(src, picturesIn('doc', tab), req.user, nf)) };
        return fixPlaceLinks(doc, doc, srcJson, tab, `/docs/${src.id}`);
      });
      audit(req, 'doc.tab_copy_to', { target: n.name, details: { from: src.name, tab: title, new: true } });
      return res.status(201).json({ id: n.id, name: n.name, tab: null, created: true });
    }
    const t = loadFile(String(req.body?.target || ''), req.user, 'editor');
    if (t.kind !== 'doc' || q('SELECT trashed FROM files WHERE id = ?').get(t.id)?.trashed) throw bad('Choose a document to copy it to');
    notLocked(t);
    const files = copiedMedia(src, picturesIn('doc', tab), req.user, t);
    const copy = { type: 'docTab', attrs: { title }, content: tabContentCopy(tab, files) };
    const newId = () => crypto.randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x').slice(0, 8);
    let added = null;
    changeDocument(t.id, (json) => {
      added = withTabAdded(json, copy, newId);
      if (added) fixPlaceLinks(added.json, added.json.content.at(-1), srcJson, tab, `/docs/${src.id}`);
      return added?.json || null;
    }, req.user.id);
    if (!added) throw bad('That document has as many tabs as it can hold');
    audit(req, 'doc.tab_copy_to', { target: t.name, details: { from: src.name, tab: title } });
    res.status(201).json({ id: t.id, name: t.name, tab: added.title, tab_id: added.json.content.at(-1).attrs.id });
  });

  // Copy one slide to the end of another presentation (or the same one), for someone who can edit both; open there,
  // it arrives live.
  /**
   * Copy slides (ids, in the presentation's order) to the end of another presentation (or the same one) for someone
   * who can edit both, open there, they arrive live; or { new: true }: to a presentation of their own beside it,
   * looking the same (its theme and master). Answers { id, name, slide (where the first went), count, slide_id }.
   */
  const copySlidesTo = (req, res, ids) => {
    const src = loadFile(req.params.id, req.user, 'editor');
    if (src.kind !== 'slides') throw bad('Only a presentation has slides');
    saveNow(src.id);
    const deck = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(src.id).content || '{}');
    const want = new Set(ids.map(String));
    const chosen = (deck.slides || []).filter((sl) => want.has(sl.id));
    if (!chosen.length || chosen.length !== want.size) throw notFound('No such slide');
    if (chosen.length > 100) throw bad('Copy at most 100 slides at a time');
    if (req.body?.new) {
      const numbers = chosen.map((sl) => deck.slides.indexOf(sl) + 1);
      let copies;
      const n = newFileBeside(req, src, 'slides', numbers.length === 1 ? `${src.name} – slide ${numbers[0]}` : `${src.name} – ${numbers.length} slides`, (nf) => {
        copies = copiedSlides(src, chosen, req.user, nf);
        const logo = deck.master?.logo && copiedMedia(src, [deck.master.logo], req.user, nf).get(deck.master.logo);
        const master = deck.master && { ...deck.master, ...(deck.master.logo && { logo: logo || undefined }) };
        return { ...deck, ...(master && { master }), slides: copies };
      });
      audit(req, 'slide.copy_to', { target: n.name, details: { from: src.name, slide: 1, count: copies.length, new: true } });
      return res.status(201).json({ id: n.id, name: n.name, slide: 1, count: copies.length, slide_id: copies[0].id, created: true });
    }
    const t = loadFile(String(req.body?.target || ''), req.user, 'editor');
    if (t.kind !== 'slides' || q('SELECT trashed FROM files WHERE id = ?').get(t.id)?.trashed) throw bad('Choose a presentation to copy it to');
    notLocked(t);
    const copies = copiedSlides(src, chosen, req.user, t);
    let at = null;
    changeDeck(t.id, (d) => {
      const slides = d?.slides || [];
      if (slides.length + copies.length > 500) return null;
      at = slides.length + 1;
      return { ...(d || {}), slides: [...slides, ...copies] };
    }, req.user.id);
    if (!at) throw bad('That presentation has as many slides as it can hold');
    audit(req, 'slide.copy_to', { target: t.name, details: { from: src.name, slide: at, count: copies.length } });
    res.status(201).json({ id: t.id, name: t.name, slide: at, count: copies.length, slide_id: copies[0].id });
  };
  r.post('/:id/slides/:slide/copy-to', (req, res) => copySlidesTo(req, res, [req.params.slide]));
  r.post('/:id/slides/copy-to', (req, res) => {
    if (!Array.isArray(req.body?.slides) || !req.body.slides.length) throw bad('Choose the slides to copy');
    copySlidesTo(req, res, req.body.slides);
  });

  // Open a Word, Excel or PowerPoint file as a Docs, Sheets or Slides copy, next to it if you can
  // add files there (otherwise in your Drive). The original stays as it is.
  /** A Word, Excel, PowerPoint, OpenDocument or Markdown file f as a new document, spreadsheet or presentation for user: its id. */
  const convertOffice = async (f, user, { as = null } = {}) => {
    const req = { user }; // (as the route had it)
    const type = f.kind === 'file' && officeType(f.name);
    if (!type) throw bad('Only Word (.docx), OpenDocument (.odt, .ods, .odp), Excel (.xlsx), PowerPoint (.pptx), Markdown (.md), text (.txt), Rich Text (.rtf), web page (.html), CSV and TSV files can be opened this way');
    if (f.size > MAX_CONVERT) throw bad('This file is too large to convert (50 MB at most)');
    const parentId = f.parent_id && atLeast(roleFor(f.parent_id, req.user.id), 'editor') ? f.parent_id : null;
    const buf = fs.readFileSync(path.join(FILES_DIR, f.storage));
    const name = f.name.replace(/\.[a-z]+$/i, '');
    let content, watermark = '', layout = { columns: 1, lineNumbers: false }, wordComments = [], slideComments = [], sheetThreads = [];
    let folder = null;
    // The document's or presentation's pictures go in a folder of their own beside it.
    const savePicture = async (pname, data, mime) => {
      folder ??= insertFile({ owner: req.user.id, parentId, name: `${name} pictures`, kind: 'folder' });
      checkQuota(req.user.org_id, data.length, req.user.id);
      const storage = uid();
      fs.writeFileSync(path.join(FILES_DIR, storage), data);
      return insertFile({ owner: req.user.id, parentId: folder, name: pname, kind: 'file', mime, size: data.length, storage });
    };
    try {
      if (type === 'docx') { const w = await docFromWord(buf, { savePicture }); content = w.doc; wordComments = w.comments || []; watermark = await watermarkOfWord(buf); layout = { ...(await layoutOfWord(buf)), ...(await pageOfWord(buf)) }; }
      else if (type === 'odt') { const o = await docFromOdt(buf, { savePicture }); content = o.doc; wordComments = o.comments || []; layout = { ...layout, ...(await pageOfOdt(buf)) }; }
      else if ((type === 'md' || type === 'markdown') && as === 'slides') content = deckFromDoc(docFromMarkdown(buf.toString('utf8')), name); // (a # heading a slide: as Slides downloads one)
      else if (type === 'md' || type === 'markdown') content = docFromMarkdown(buf.toString('utf8'));
      else if (type === 'txt') content = docFromTextFile(buf);
      else if (type === 'rtf') content = docFromRtf(buf);
      else if (type === 'html' || type === 'htm') content = await docFromWebPage(buf, { savePicture });
      else if (type === 'csv' || type === 'tsv') content = sheetFromDelimited(buf, name, type === 'tsv' ? '\t' : ',');
      else if (type === 'xlsx') { content = await sheetFromExcel(buf, { savePicture }); sheetThreads = commentsOfBook(content); }
      else if (type === 'ods') { content = await sheetFromOds(buf, { savePicture }); sheetThreads = commentsOfOds(content); }
      else if (type === 'odp') { content = await deckFromOdp(buf, { savePicture }); slideComments = commentsOfOdpDeck(content); }
      else { content = await deckFromPowerPoint(buf, { savePicture }); slideComments = commentsOfDeck(content); }
    } catch (e) { throw bad(`This file couldn't be read as ${type === 'odt' ? 'an OpenDocument text file' : type === 'ods' ? 'an OpenDocument spreadsheet' : type === 'odp' ? 'an OpenDocument presentation' : type === 'docx' ? 'a Word document' : type === 'xlsx' ? 'an Excel workbook' : 'a PowerPoint presentation'}`); }
    const json = JSON.stringify(content);
    const id = insertFile({ owner: req.user.id, parentId, name, kind: as === 'slides' ? 'slides' : OFFICE[type].kind, content: json, size: Buffer.byteLength(json) });
    // A Word or .odt file's comments: threads on the same words, by whoever opened it, naming who wrote them there.
    const signed = (c) => (c.author ? `${c.text}\n\n— ${c.author} (in the ${type === 'odt' ? 'OpenDocument' : 'Word'} file)` : c.text);
    for (const c of wordComments) {
      q('INSERT INTO file_comments (id, file_id, thread_id, author_id, body, anchor, resolved, resolved_by, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)')
        .run(c.id, id, req.user.id, signed(c), JSON.stringify({ quote: c.quote || '' }), c.resolved ? 1 : 0, c.resolved ? req.user.id : null, c.at || now());
      for (const r of c.replies || []) {
        q('INSERT INTO file_comments (id, file_id, thread_id, author_id, body, anchor, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)')
          .run(uid(), id, c.id, req.user.id, signed(r), r.at || c.at || now());
      }
    }
    // An Excel file's comment threads (Microsoft 365's): on their cells, with replies (and resolved when they were).
    const signedXl = (c) => (c.author ? `${c.text}\n\n— ${c.author} (in the ${type === 'ods' ? 'OpenDocument' : 'Excel'} file)` : c.text);
    for (const c of sheetThreads) {
      const tid = uid();
      q('INSERT INTO file_comments (id, file_id, thread_id, author_id, body, anchor, resolved, resolved_by, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)')
        .run(tid, id, req.user.id, signedXl(c), JSON.stringify({ sheet: c.sheet, cell: c.cell }), c.resolved ? 1 : 0, c.resolved ? req.user.id : null, c.at || now());
      for (const r of c.replies) q('INSERT INTO file_comments (id, file_id, thread_id, author_id, body, anchor, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)').run(uid(), id, tid, req.user.id, signedXl(r), r.at || c.at || now());
    }
    // A PowerPoint file's comments: threads on their slides, with their replies (and resolved when they were).
    const signedPpt = (c) => (c.author ? `${c.text}\n\n— ${c.author} (in the ${type === 'odp' ? 'OpenDocument' : 'PowerPoint'} file)` : c.text);
    for (const c of slideComments || []) {
      const tid = uid();
      q('INSERT INTO file_comments (id, file_id, thread_id, author_id, body, anchor, resolved, resolved_by, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)')
        .run(tid, id, req.user.id, signedPpt(c), JSON.stringify({ slide: c.slideId }), c.resolved ? 1 : 0, c.resolved ? req.user.id : null, c.at || now());
      for (const r of c.replies || []) q('INSERT INTO file_comments (id, file_id, thread_id, author_id, body, anchor, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)').run(uid(), id, tid, req.user.id, signedPpt(r), r.at || c.at || now());
    }
    // A Word file's page setup stays: paper, orientation, margins, header, footer, page numbers, watermark, columns, line numbers.
    if (type === 'docx' || type === 'odt') {
      const setup = readSetup({ watermark, ...layout });
      const plain = JSON.stringify(readSetup({}));
      if (JSON.stringify(setup) !== plain) q('UPDATE files SET page_setup = ? WHERE id = ?').run(JSON.stringify(setup), id);
    }
    notifyPlace(parentId, req.user);
    return id;
  };
  convertOfficeFile = convertOffice;
  // Copy one of a spreadsheet's sheets into another spreadsheet (or the same one), at the end: for someone who can
  // edit both. Open there, the new sheet arrives live.
  r.post('/:id/sheets/:index/copy-to', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'sheet') throw bad('Only a spreadsheet has sheets');
    saveNow(f.id); // what's being typed right now goes in too
    const srcData = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}');
    const index = Number(req.params.index);
    const sheet = srcData?.sheets?.[index];
    if (!sheet || !/^\d+$/.test(req.params.index)) throw notFound('No such sheet');
    // In another spreadsheet, formulas that read the original's other sheets (or this one by a name it no longer has
    // there) would find nothing: they come as the values they work out to.
    const standalone = (copy) => ({ ...copy, cells: cellsWithValuesFrom(srcData, index, srcData.sheets.filter((x, j) => j !== index || copy.name !== sheet.name)) });
    // Pictures in its cells (=IMAGE("drive:…")) and over them copied for the spreadsheet it goes to, which shows only files someone
    // who can edit it owns; the formulas then show the copies.
    const withPictures = (copy, target) => {
      const files = copiedMedia(f, picturesIn('sheet', { sheets: [sheet] }), req.user, target);
      if (!files.size) return copy;
      const swap = (v) => (typeof v === 'string' ? v.replace(/"drive:([A-Za-z0-9_-]{4,64})"/g, (m, id) => (files.has(id) ? `"drive:${files.get(id)}"` : m)) : v);
      const pictures = copy.pictures && Object.fromEntries(Object.entries(copy.pictures).map(([k, p]) => [k, files.has(p?.file) ? { ...p, file: files.get(p.file) } : p])); // (and the pictures over its cells)
      return { ...copy, cells: Object.fromEntries(Object.entries(copy.cells || {}).map(([k, v]) => [k, swap(v)])), ...(pictures && { pictures }) };
    };
    if (req.body?.new) { // a spreadsheet of its own with this sheet (shown), named after it
      const copy = standalone(sheetCopyFor(sheet, []));
      const n = newFileBeside(req, f, 'sheet', `${f.name} – ${copy.name}`, (nf) => ({ sheets: [withPictures(copy, nf)] }));
      audit(req, 'sheet.copy_to', { target: n.name, details: { from: f.name, sheet: copy.name, new: true } });
      return res.status(201).json({ id: n.id, name: n.name, sheet: copy.name, created: true });
    }
    const t = loadFile(String(req.body?.target || ''), req.user, 'editor');
    if (t.kind !== 'sheet' || q('SELECT trashed FROM files WHERE id = ?').get(t.id)?.trashed) throw bad('Choose a spreadsheet to copy it to');
    notLocked(t);
    let name = null;
    changeSheet(t.id, (json) => {
      const sheets = json?.sheets?.length ? json.sheets : [];
      if (sheets.length >= 200) return null;
      let copy = sheetCopyFor(sheet, sheets.map((x) => x.name));
      if (t.id !== f.id) copy = withPictures(standalone(copy), t);
      name = copy.name;
      return { ...(json || {}), sheets: [...sheets, copy] };
    }, req.user.id);
    if (!name) throw bad('That spreadsheet has as many sheets as it can hold');
    audit(req, 'sheet.copy_to', { target: t.name, details: { from: f.name, sheet: name } });
    res.status(201).json({ id: t.id, name: t.name, sheet: name });
  });

  // Docs → Make a presentation: a new presentation beside the document, a slide for each Heading 1 (docslides.js).
  r.post('/:id/make-slides', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'doc') throw bad('Only a document can be made into a presentation');
    if (!mayTakeAway(f, roleFor(f.id, req.user.id))) throw new HttpError(403, 'Its owner has turned off copying for people who can only view it');
    saveNow(f.id); // what's being typed right now goes in too
    const deck = deckFromDoc(withoutSuggestions(JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}')), f.name);
    if (deck.slides.length < 2) throw bad('Give the document headings (Heading 1) first: each becomes a slide');
    const json = JSON.stringify(deck);
    checkQuota(req.user.org_id, Buffer.byteLength(json), req.user.id);
    const parentId = f.parent_id && atLeast(roleFor(f.parent_id, req.user.id), 'editor') ? f.parent_id : null;
    const id = insertFile({ owner: req.user.id, parentId, name: `${f.name} (slides)`, kind: 'slides', content: json, size: Buffer.byteLength(json), activity: { by: req.user.id, action: 'create', details: { from: f.name } } });
    audit(req, 'drive.create', { target: q('SELECT name FROM files WHERE id = ?').get(id).name, details: { from: f.name } });
    res.status(201).json({ ...publicFile(loadFile(id, req.user)), slides: deck.slides.length });
  });

  // Slides → Make a document: a new document beside the presentation, a Heading 1 for each slide (docslides.js).
  r.post('/:id/make-doc', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'slides') throw bad('Only a presentation can be made into a document');
    if (!mayTakeAway(f, roleFor(f.id, req.user.id))) throw new HttpError(403, 'Its owner has turned off copying for people who can only view it');
    saveNow(f.id); // what's being changed right now goes in too
    const doc = docFromDeck(JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}'));
    const json = JSON.stringify(doc);
    checkQuota(req.user.org_id, Buffer.byteLength(json), req.user.id);
    const parentId = f.parent_id && atLeast(roleFor(f.parent_id, req.user.id), 'editor') ? f.parent_id : null;
    const id = insertFile({ owner: req.user.id, parentId, name: `${f.name} (document)`, kind: 'doc', content: json, size: Buffer.byteLength(json), activity: { by: req.user.id, action: 'create', details: { from: f.name } } });
    audit(req, 'drive.create', { target: q('SELECT name FROM files WHERE id = ?').get(id).name, details: { from: f.name } });
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  r.post('/:id/open-as', async (req, res) => {
    // A Markdown file can open as a presentation instead ({ as: 'slides' }: a slide for each # heading, its points as lists).
    const as = req.body?.as === 'slides' ? 'slides' : null;
    const f0 = loadFile(req.params.id, req.user);
    if (as && !/\.(md|markdown)$/i.test(f0.name)) throw bad('Only a Markdown file opens as a presentation');
    const id = await convertOffice(f0, req.user, { as });
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  /** A document, spreadsheet or presentation as a file of the given type (docx, odt, md, xlsx, ods, pptx, odp), as it stands now. */
  const exportedAs = async (f, type, { notes = false, sheetIndex = 0 } = {}) => {
    saveNow(f.id); // what's being typed right now goes in too
    const stored = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}');
    // Pending suggestions aren't in it yet; a Word or OpenDocument download carries them as tracked changes.
    const content = f.kind === 'doc' && type !== 'docx' && type !== 'odt' ? withoutSuggestions(stored) : stored;
    // The same rule as showing pictures in the file: only pictures owned by someone who can edit it.
    const pictureData = async (fileId) => {
      const pic = q("SELECT * FROM files WHERE id = ? AND kind = 'file' AND trashed = 0").get(fileId);
      if (!pic || !(/^image\//.test(pic.mime || '') || (f.kind === 'slides' && (/^video\//.test(pic.mime || '') || SLIDE_AUDIO.test(pic.mime || '')))) || !atLeast(roleFor(f.id, pic.owner_id), 'editor')) return null; // pictures, and videos and sound on slides
      return { data: fs.readFileSync(path.join(FILES_DIR, pic.storage)), mime: pic.mime };
    };
    // Numbered headings (page setup): written into the text where the format has no numbering of its own.
    const numbered = f.kind === 'doc' && setupOf(f)?.headingNumbers ? withHeadingNumbers(content) : content;
    if (type === 'md') return Buffer.from(markdownFromDoc(f.kind === 'slides' ? docFromDeck(content) : numbered), 'utf8'); // (a presentation as Make a document writes it: a # heading a slide)
    if (type === 'html') return htmlFromDoc(numbered, f.name, { pictureData });
    if (type === 'rtf') return Buffer.from(rtfFromDoc(numbered), 'latin1');
    if ((type === 'csv' || type === 'tsv') && f.kind === 'sheet') { const n = Math.max(0, Math.min((content.sheets || []).length - 1, Number(sheetIndex) || 0)); return Buffer.from(`\uFEFF${await delimitedFromSheet(content, n, type === 'tsv' ? '\t' : ',')}`, 'utf8'); } // (with a byte-order mark: Excel then reads it as UTF-8)
    if (type === 'pdf') { const author = q('SELECT name FROM users WHERE id = ?').get(f.owner_id)?.name || ''; if (f.kind === 'sheet') return pdfFromSheet(content, f.name, { author, pictureData }); return f.kind === 'slides' ? (notes ? notesPdfFromDeck : pdfFromDeck)(content, f.name, { pictureData, author }) : pdfFromDoc(numbered, f.name, { pictureData, setup: setupOf(f), author }); }
    if (type === 'txt') return Buffer.from(f.kind === 'slides' ? textFromDeck(content) : textFromDoc(numbered), 'utf8');
    if (type === 'epub') return epubFromDoc(numbered, f.name, { pictureData, author: q('SELECT name FROM users WHERE id = ?').get(f.owner_id)?.name || '' });
    if (type === 'odt') return odtFromDoc(numbered, f.name, { pictureData, page: f.kind === 'doc' ? setupOf(f) : null, comments: f.kind === 'doc' ? wordCommentsOf(f.id) : [], signatures: f.kind === 'doc' ? (await import('./signatures.js')).signedRecord(f.id) : null });
    if (type === 'ods') return odsFromSheet(content, { comments: cellCommentsOf(f.id), pictureData });
    if (type === 'odp') return odpFromDeck(content, { pictureData, title: f.name, comments: slideCommentsOf(f.id) });
    if (type === 'docx') return wordFromDoc(content, f.name, { pictureData, page: setupOf(f), comments: wordCommentsOf(f.id), signatures: (await import('./signatures.js')).signedRecord(f.id) });
    if (type === 'xlsx') return excelFromSheet(content, { comments: cellCommentsOf(f.id), pictureData });
    return powerPointFromDeck(content, { title: f.name, pictureData, comments: slideCommentsOf(f.id) });
  };
  // Send as email (Docs, Slides): the document (or presentation) as an email's text, to start a new message with (its name as the subject).
  // Pictures are only those the sender may open (Mail embeds them in the email when it's sent).
  r.get('/:id/email-body', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'doc' && f.kind !== 'slides') throw bad('Only a document or a presentation can be sent as an email');
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    saveNow(f.id); // what's being typed right now goes in too
    const stored = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}');
    // A presentation as Make a document writes it (a heading a slide, its points as lists, skipped slides left out), without its speaker notes.
    const content = f.kind === 'slides' ? docFromDeck({ ...stored, slides: (stored.slides || []).map(({ notes, ...sl }) => sl) }) : withoutSuggestions(stored);
    const doc = f.kind === 'doc' && setupOf(f)?.headingNumbers ? withHeadingNumbers(content) : content;
    const canSee = (id) => { const pic = q("SELECT id, mime FROM files WHERE id = ? AND kind = 'file' AND trashed = 0").get(id); return !!pic && /^image\/(png|jpeg|gif|webp)$/.test(pic.mime || '') && !!roleFor(pic.id, req.user.id); };
    res.json({ subject: f.name, html: emailHtmlFromDoc(doc, { canSee }) });
  });
  // Insert table from a spreadsheet (Docs): a sheet's cells as they show, to put in a document as a table.
  // ?sheet=<index>&range=A1:D10 (or the cells in use); with the spreadsheet's sheet names to pick from.
  // Copy to a new document: a sheet (or a range of it) as a table in a new document of yours, values as the sheet
  // shows them, its first row as the heading row and bold cells kept; for a report or a letter around the figures.
  // A sheet (or a range of it) as table rows, for Copy to a new document / presentation; its title (with the sheet's name when several).
  const sheetForCopy = async (req, limits) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'sheet') throw bad('Pick a spreadsheet');
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    saveNow(f.id);
    const data = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}');
    const index = Math.max(0, Math.min((data.sheets || []).length - 1, Number(req.body?.sheet) || 0));
    const t = await sheetTable(data, index, String(req.body?.range || ''), limits);
    if (t.error) throw bad(t.error);
    const sheetName = data.sheets[index]?.name || `Sheet${index + 1}`;
    return { f, t, title: (data.sheets || []).length > 1 ? `${f.name} – ${sheetName}` : f.name };
  };
  r.post('/:id/sheet-doc', async (req, res) => {
    const { t, title } = await sheetForCopy(req);
    const text = (x, bold) => (x ? [{ type: 'text', text: x, ...(bold && { marks: [{ type: 'bold' }] }) }] : undefined);
    const para = (x, bold) => ({ type: 'paragraph', ...(x && { content: text(x, bold) }) });
    const doc = { type: 'doc', content: [
      { type: 'heading', attrs: { level: 1 }, content: text(title) },
      { type: 'table', content: t.rows.map((row, i) => ({ type: 'tableRow', content: row.map((c) => ({ type: i ? 'tableCell' : 'tableHeader', content: [para(c.text, c.bold && i > 0)] })) })) },
      para(''),
    ] };
    const json = JSON.stringify(doc);
    const id = insertFile({ owner: req.user.id, parentId: null, name: `${title} (table)`.slice(0, 200), kind: 'doc', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, rows: t.rows.length, range: t.range });
  });
  // Copy to a new presentation: the same, as a table on a slide under the spreadsheet's name (at most 20 rows and
  // 10 columns, a slide's table; a bigger sheet asks for a range), its first row the heading row.
  r.post('/:id/sheet-slides', async (req, res) => {
    const { t, title } = await sheetForCopy(req, { maxRows: 20, maxCols: 10 });
    const rows = t.rows.map((r) => r.map((c) => c.text));
    const deck = { theme: 'light', slides: [{ id: uid(), items: [
      { id: uid(), type: 'text', role: 'title', x: 6, y: 5, w: 88, h: 13, text: title.slice(0, 200), size: 32, bold: true },
      { id: uid(), type: 'table', x: 8, y: 22, w: 84, h: Math.min(70, 8 + rows.length * 6), size: rows.length > 10 || rows[0].length > 6 ? 12 : rows.length > 6 ? 14 : 18, header: true, cells: rows },
    ] }] };
    const json = JSON.stringify(deck);
    const id = insertFile({ owner: req.user.id, parentId: null, name: `${title} (slides)`.slice(0, 200), kind: 'slides', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, rows: rows.length, range: t.range });
  });
  r.get('/:id/table', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'sheet') throw bad('Pick a spreadsheet');
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    saveNow(f.id);
    const data = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}');
    const sheets = (data.sheets || []).map((s, i) => ({ index: i, name: s.name || `Sheet${i + 1}`, hidden: !!s.hidden }));
    const index = Math.max(0, Math.min(sheets.length - 1, Number(req.query.sheet) || 0));
    // (?for=slides: no bigger than a slide's table, 20 rows and 10 columns)
    const t = await sheetTable(data, index, String(req.query.range || ''), req.query.for === 'slides' ? { maxRows: 20, maxCols: 10 } : {});
    if (t.error) throw bad(t.error);
    res.json({ name: f.name, sheets, sheet: index, ...t });
  });
  // Open in Sheets (a table in a document or on a slide): { rows: [[text]], header } as a new spreadsheet, "<document> (table)", beside the
  // document when you can add to its folder (else in My Drive), numbers read as Sheets reads what's typed.
  r.post('/:id/table-to-sheet', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'doc' && f.kind !== 'slides') throw bad('Only a table in a document or a presentation');
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    const rows = req.body?.rows;
    if (!Array.isArray(rows) || !rows.length || !rows.every((r) => Array.isArray(r))) throw bad('Give the table’s rows');
    if (rows.length > TABLE_MAX_ROWS || rows.some((r) => r.length > TABLE_MAX_COLS)) throw bad(`A table of up to ${TABLE_MAX_ROWS} rows and ${TABLE_MAX_COLS} columns`);
    if (rows.some((r) => r.some((c) => typeof c !== 'string' || c.length > 50000))) throw bad('Each cell is its text');
    const json = JSON.stringify(sheetFromRows(rows, { header: !!req.body?.header }));
    checkQuota(req.user.org_id, Buffer.byteLength(json), req.user.id);
    const parentId = f.parent_id && atLeast(roleFor(f.parent_id, req.user.id), 'editor') ? f.parent_id : null;
    const id = insertFile({ owner: req.user.id, parentId, name: cleanName(`${f.name} (table)`), kind: 'sheet', content: json, size: Buffer.byteLength(json), activity: { by: req.user.id, action: 'create', details: { from: f.name } } });
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });
  // Open tables in Sheets (Drive): every table of figures in a document, or in a Word, OpenDocument, Markdown, Rich
  // Text or web page file, as a spreadsheet beside it, a sheet each (as Mail does for an email's tables).
  r.post('/:id/tables-to-sheet', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    let doc;
    if (f.kind === 'doc') { saveNow(f.id); doc = withoutSuggestions(JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}')); }
    else {
      const type = f.kind === 'file' ? (/\.([a-z]+)$/i.exec(f.name) || [])[1]?.toLowerCase() : null;
      if (!['docx', 'odt', 'md', 'markdown', 'rtf', 'html', 'htm'].includes(type)) throw bad('Only documents, and Word, OpenDocument, Markdown, Rich Text and web page files, have tables to open this way');
      if (f.size > MAX_CONVERT) throw bad('This file is too large (50 MB at most)');
      const buf = fs.readFileSync(path.join(FILES_DIR, f.storage));
      const noPictures = async () => null; // (only the tables' words are wanted)
      try {
        doc = type === 'docx' ? (await docFromWord(buf, { savePicture: noPictures })).doc : type === 'odt' ? (await docFromOdt(buf, { savePicture: noPictures })).doc
          : type === 'rtf' ? docFromRtf(buf) : type === 'html' || type === 'htm' ? await docFromWebPage(buf, { savePicture: noPictures }) : docFromMarkdown(buf.toString('utf8'));
      } catch { throw bad("This file couldn't be read"); }
    }
    const tables = tablesIn(doc).slice(0, 50);
    if (!tables.length) throw bad(`“${f.name}” has no tables of figures`);
    const json = JSON.stringify(sheetFromTables(tables));
    checkQuota(req.user.org_id, Buffer.byteLength(json), req.user.id);
    const parentId = f.parent_id && atLeast(roleFor(f.parent_id, req.user.id), 'editor') ? f.parent_id : null;
    const id = insertFile({ owner: req.user.id, parentId, name: cleanName(`${f.kind === 'doc' ? f.name : f.name.replace(/\.[a-z]+$/i, '')} (tables)`), kind: 'sheet', content: json, size: Buffer.byteLength(json), activity: { by: req.user.id, action: 'create', details: { from: f.name } } });
    res.status(201).json({ ...publicFile(loadFile(id, req.user)), tables: tables.length });
  });
  // List contents in Sheets (a folder): everything in it, folders inside too, a row each: where it is, its name, what it
  // is, whose, its size, when it was last changed; the first 5,000, as a new spreadsheet in your Drive.
  r.post('/:id/contents-sheet', (req, res) => {
    const top = loadFile(req.params.id, req.user);
    if (top.kind !== 'folder') throw bad('Choose a folder');
    const KIND = { folder: 'Folder', doc: 'Document', sheet: 'Spreadsheet', slides: 'Presentation', form: 'Form' };
    const rows = [['Folder', 'Name', 'Kind', 'Owner', 'Size (KB)', 'Modified']];
    const names = new Map();
    const ownerName = (id) => { if (!names.has(id)) names.set(id, q('SELECT name FROM users WHERE id = ?').get(id)?.name || ''); return names.get(id); };
    let more = false;
    const walk = (folderId, where) => {
      for (const c of q('SELECT id, name, kind, size, owner_id, updated_at FROM files WHERE parent_id = ? AND trashed = 0 ORDER BY kind = ?, name COLLATE NOCASE').all(folderId, 'folder')) {
        if (rows.length > 5000) { more = true; return; }
        if (!roleFor(c.id, req.user.id)) continue;
        const ext = c.kind === 'file' ? (/\.([a-z0-9]{1,8})$/i.exec(c.name)?.[1] || '').toUpperCase() : '';
        rows.push([where, c.name, KIND[c.kind] || (ext ? `${ext} file` : 'File'), ownerName(c.owner_id), c.kind === 'folder' ? '' : (Math.round(((c.size || 0) / 1024) * 10) / 10).toString(), c.updated_at ? new Date(c.updated_at).toISOString().slice(0, 10) : '']);
        if (c.kind === 'folder') walk(c.id, `${where}/${c.name}`);
      }
    };
    walk(top.id, top.name);
    if (rows.length === 1) throw bad('This folder is empty');
    const json = JSON.stringify(sheetFromRows(rows, { header: true, name: 'Contents' }));
    checkQuota(req.user.org_id, Buffer.byteLength(json), req.user.id);
    const id = insertFile({ owner: req.user.id, parentId: null, name: cleanName(`${top.name} (contents)`), kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ ...publicFile(loadFile(id, req.user)), items: rows.length - 1, more });
  });
  // A new spreadsheet from a table the app has worked out (Calendar's agenda in Sheets): { name, rows: [[text]], header },
  // Shared with me → Open in Sheets: what others have shared with you directly (not the trash, not shared drives), a
  // row each: whose it is, who shared it and when, what you can do with it and when your access ends.
  r.post('/shared-with-me/sheet', (req, res) => {
    const me = req.user.id, org = req.user.org_id, at = Date.now();
    const ROLE = { viewer: 'Can view', commenter: 'Can comment', editor: 'Can edit' };
    const KIND = { folder: 'Folder', doc: 'Document', sheet: 'Spreadsheet', slides: 'Presentation' };
    const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
    const rows = q(`SELECT f.name, f.kind, u.name AS owner_name, u.username AS owner_email, u.org_id AS owner_org, s.role, s.shared_at, s.expires_at, sb.name AS shared_by_name
                    FROM files f JOIN users u ON u.id = f.owner_id JOIN shares s ON s.file_id = f.id LEFT JOIN users sb ON sb.id = s.shared_by
                    WHERE s.user_id = ? AND s.direct_role IS NOT NULL AND (s.expires_at IS NULL OR s.expires_at > ?) AND f.trashed = 0 AND f.is_drive = 0 AND f.owner_id != ? AND ${REACHABLE}
                    ORDER BY s.shared_at IS NULL, s.shared_at DESC, f.name COLLATE NOCASE LIMIT 5000`).all(me, at, me, org, org)
      .map((x) => [x.name, KIND[x.kind] || 'File', x.owner_name || x.owner_email, x.owner_email, x.owner_org !== org ? 'Outside' : '', x.shared_by_name || '', day(x.shared_at), ROLE[x.role] || x.role, day(x.expires_at)]);
    if (!rows.length) throw bad('Nothing has been shared with you yet');
    const json = JSON.stringify(sheetFromRows([['File or folder', 'Kind', 'Owner', 'Email', 'Company', 'Shared by', 'Shared on', 'Your access', 'Until'], ...rows], { header: true, name: 'Shared with me' }));
    const id = insertFile({ owner: me, parentId: null, name: `Shared with me ${day(at)}`, kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, shares: rows.length });
  });
  // Shared by me → Open in Sheets: what you've shared, a row per file and who it's shared with (a person, a group, or
  // everyone in the company), with their access and when it ends: your own sharing to look over or tidy up.
  r.post('/shared-by-me/sheet', (req, res) => {
    const me = req.user.id, at = Date.now();
    const ROLE = { viewer: 'Can view', commenter: 'Can comment', editor: 'Can edit' };
    const KIND = { folder: 'Folder', doc: 'Document', sheet: 'Spreadsheet', slides: 'Presentation' };
    const orgName = q('SELECT name FROM orgs WHERE id = ?').get(req.user.org_id)?.name || 'the company';
    const mine = q('SELECT id, name, kind, org_role, auto_remind, auto_remind_days FROM files WHERE owner_id = ? AND trashed = 0 AND is_drive = 0 ORDER BY name COLLATE NOCASE').all(me);
    const rows = [];
    for (const f of mine) {
      const kind = KIND[f.kind] || 'File';
      if (f.org_role) rows.push([f.name, kind, `Everyone at ${orgName}`, '', 'Company', ROLE[f.org_role] || f.org_role, '']);
      for (const g of q('SELECT gr.name, g.role FROM group_shares g JOIN groups gr ON gr.id = g.group_id WHERE g.file_id = ? ORDER BY gr.name COLLATE NOCASE').all(f.id)) rows.push([f.name, kind, g.name, '', 'Group', ROLE[g.role] || g.role, '']);
      // Opened: for a file, the day each person last opened it, or "Not yet" (blank for someone who hides their openings, or with that turned off).
      const shown = f.kind !== 'folder' && historyOn(f.id);
      // Reminded: the day they were last reminded about it. Reminder due: with your automatic reminder on, the day it goes
      // to someone who hasn't opened it and was never reminded.
      const autoDays = shown && f.auto_remind === me ? f.auto_remind_days || AUTO_REMIND_DAYS : 0;
      for (const p of q(`SELECT u.name, u.username, u.org_id, u.disabled, u.hide_views, s.direct_role, s.expires_at, s.shared_at, s.reminded_at,
                           (SELECT v.last_at FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id) AS opened_at
                         FROM shares s JOIN users u ON u.id = s.user_id
                         WHERE s.file_id = ? AND s.direct_role IS NOT NULL AND (s.expires_at IS NULL OR s.expires_at > ?) ORDER BY u.name COLLATE NOCASE`).all(f.id, at)) {
        const opened = !shown || p.hide_views || p.disabled ? '' : p.opened_at ? new Date(p.opened_at).toISOString().slice(0, 10) : 'Not yet';
        rows.push([f.name, kind, p.name || p.username, p.username, p.org_id !== req.user.org_id ? 'Person (outside)' : 'Person', ROLE[p.direct_role] || p.direct_role, p.expires_at ? new Date(p.expires_at).toISOString().slice(0, 10) : '', opened,
          shown && p.reminded_at ? new Date(p.reminded_at).toISOString().slice(0, 10) : '',
          autoDays && opened === 'Not yet' && !p.reminded_at && p.shared_at ? new Date(p.shared_at + autoDays * 864e5).toISOString().slice(0, 10) : '']);
      }
    }
    if (!rows.length) throw bad('You haven’t shared anything yet');
    const json = JSON.stringify(sheetFromRows([['File or folder', 'Kind', 'Shared with', 'Email', 'Who', 'Access', 'Until', 'Opened', 'Reminded', 'Reminder due'], ...rows], { header: true, name: 'Shared by me' }));
    const id = insertFile({ owner: me, parentId: null, name: `Shared by me ${new Date(at).toISOString().slice(0, 10)}`, kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json({ id, name: q('SELECT name FROM files WHERE id = ?').get(id).name, shares: rows.length });
  });
  // read as Sheets reads what's typed, into My Drive (or a folder you can add to).
  r.post('/sheet-from-rows', (req, res) => {
    const rows = req.body?.rows;
    if (!Array.isArray(rows) || !rows.length || !rows.every((r) => Array.isArray(r))) throw bad('Give the table’s rows');
    if (rows.length > TABLE_MAX_ROWS * 5 || rows.some((r) => r.length > TABLE_MAX_COLS)) throw bad(`A table of up to ${TABLE_MAX_ROWS * 5} rows and ${TABLE_MAX_COLS} columns`);
    if (rows.some((r) => r.some((c) => typeof c !== 'string' || c.length > 50000))) throw bad('Each cell is its text');
    const name = cleanName(String(req.body?.name || 'Untitled spreadsheet').slice(0, 200));
    const json = JSON.stringify(sheetFromRows(rows, { header: !!req.body?.header }));
    checkQuota(req.user.org_id, Buffer.byteLength(json), req.user.id);
    const id = insertFile({ owner: req.user.id, parentId: resolveParent(req.body?.parent_id, req.user), name, kind: 'sheet', content: json, size: Buffer.byteLength(json) });
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });
  // Add events to Calendar (Sheets): a sheet laid out as a calendar's CSV (Subject, Start Date, Start Time, End Date,
  // End Time, All day event, Description, Location, as Outlook and Google Calendar write it) added to your calendar,
  // its values as the sheet shows them; ones already there (the same title and times) left out.
  r.post('/:id/add-events', async (req, res) => {
    const ics = calendarFileText(req.params.id, req.user);
    if (ics !== null) {
      const r1 = importCalendar(req.user.id, ics, String(req.body?.tz || 'UTC'));
      if (r1.error) throw bad(r1.error);
      if (r1.added) sendTo([req.user.id], { type: 'events-changed' });
      return res.json(r1);
    }
    const csv = await sheetAsCsv(req.params.id, req.body?.sheet, req.user, 'Only a spreadsheet’s rows become events');
    const r2 = importCalendar(req.user.id, csv, String(req.body?.tz || 'UTC'));
    if (r2.error) throw bad(r2.error.replace('This isn’t a calendar file (.ics) or a calendar exported as CSV', 'This sheet isn’t laid out as a calendar: give it columns Subject, Start Date and Start Time (and End Date, End Time, All day event, Description, Location if you like)'));
    if (r2.added) sendTo([req.user.id], { type: 'events-changed' });
    res.json(r2);
  });
  // Which types each kind can be had as (the first is the usual one).
  const EXPORT_TYPES = { doc: ['docx', 'odt', 'md', 'epub', 'html', 'txt', 'rtf', 'pdf'], sheet: ['xlsx', 'ods', 'pdf', 'csv', 'tsv'], slides: ['pptx', 'odp', 'md', 'txt', 'pdf'] };
  const exportType = (f, format) => (EXPORT_TYPES[f.kind]?.includes(format) ? format : EXPORT_AS[f.kind]);

  // Download a document, spreadsheet or presentation as Word, Excel or PowerPoint (or OpenDocument, Markdown).
  r.get('/:id/export', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    if (!EXPORT_AS[f.kind]) throw bad('Only documents, spreadsheets and presentations can be downloaded this way');
    const type = exportType(f, req.query.format);
    const buf = await exportedAs(f, type, { notes: req.query.notes === '1', sheetIndex: req.query.sheet });
    res.setHeader('Content-Type', { epub: EPUB_MIME, html: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8', pdf: 'application/pdf' }[type] || OFFICE[type].mime); // (an e-book, web page or text only goes out: none is opened as a document)
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${f.name}${type === 'pdf' && f.kind === 'slides' && req.query.notes === '1' ? ' (with notes)' : ''}.${type}`)}`);
    res.send(buf);
  });

  // A copy of a document, spreadsheet or presentation as a file (Word, OpenDocument…), to attach to an email:
  // saved in your "Email attachments" folder, as it stands now. The original stays as it is.
  r.post('/:id/export-copy', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    if (!EXPORT_AS[f.kind]) throw bad('Only documents, spreadsheets and presentations can be attached this way');
    const type = exportType(f, req.body?.format);
    const buf = await exportedAs(f, type);
    checkQuota(req.user.org_id, buf.length, req.user.id);
    let folderId = q("SELECT id FROM files WHERE owner_id = ? AND parent_id IS NULL AND kind = 'folder' AND name = 'Email attachments' AND trashed = 0").get(req.user.id)?.id;
    if (!folderId) folderId = insertFile({ owner: req.user.id, parentId: null, name: 'Email attachments', kind: 'folder' });
    const storage = uid();
    fs.writeFileSync(path.join(FILES_DIR, storage), buf);
    const name = cleanName(`${f.name}.${type}`), mime = ({ epub: EPUB_MIME, html: 'text/html', txt: 'text/plain', pdf: 'application/pdf' }[type] || OFFICE[type].mime).split(';')[0];
    // Attached before: the same file, as it is now (the earlier copy kept as a version), so it keeps its name.
    const before = q("SELECT id FROM files WHERE owner_id = ? AND parent_id = ? AND kind = 'file' AND name = ? AND trashed = 0").get(req.user.id, folderId, name);
    let id = before?.id;
    if (id) {
      tx(() => {
        snapshot(id);
        q('UPDATE files SET storage = ?, size = ?, mime = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?').run(storage, buf.length, mime, now(), req.user.id, id);
      });
    } else id = insertFile({ owner: req.user.id, parentId: folderId, name, kind: 'file', mime, size: buf.length, storage, activity: { action: 'copy', details: { from: f.name } } });
    notify(folderId, { type: 'files-changed', parent_id: folderId });
    res.status(201).json(publicFile(loadFile(id, req.user)));
  });

  // A PDF copy of a document, spreadsheet or presentation beside it (where you can add files there; else in My Drive):
  // "<name>.pdf", made again over the earlier one (kept as a version) when there is one.
  r.post('/:id/pdf-copy', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    if (!EXPORT_AS[f.kind]) throw bad('Only documents, spreadsheets and presentations have a PDF copy');
    const buf = await exportedAs(f, 'pdf');
    checkQuota(req.user.org_id, buf.length, req.user.id);
    const parentId = f.parent_id && atLeast(roleFor(f.parent_id, req.user.id), 'editor') ? f.parent_id : null;
    const name = cleanName(`${f.name}.pdf`);
    const storage = uid();
    fs.writeFileSync(path.join(FILES_DIR, storage), buf);
    const before = q(`SELECT id FROM files WHERE ${parentId ? 'parent_id = ?' : 'parent_id IS NULL AND owner_id = ?'} AND kind = 'file' AND name = ? AND trashed = 0`).get(parentId || req.user.id, name);
    let id = before && atLeast(roleFor(before.id, req.user.id), 'editor') ? before.id : null;
    if (id) {
      tx(() => {
        snapshot(id);
        q('UPDATE files SET storage = ?, size = ?, mime = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?').run(storage, buf.length, 'application/pdf', now(), req.user.id, id);
      });
    } else id = insertFile({ owner: req.user.id, parentId, name, kind: 'file', mime: 'application/pdf', size: buf.length, storage, activity: { action: 'copy', details: { from: f.name } } });
    notify(parentId || id, { type: 'files-changed', parent_id: parentId });
    res.status(201).json({ ...publicFile(loadFile(id, req.user)), replaced: !!before && !!id && id === before.id });
  });

  // ---- version history ----
  const versionOf = (f, vid) => {
    const v = q('SELECT * FROM file_versions WHERE id = ? AND file_id = ?').get(vid, f.id);
    if (!v) throw notFound('That version is no longer there');
    return v;
  };
  // A spreadsheet cell's edit history (editors): ?sheet=<index>&name=<sheet name>&cell=B4 → [{ value, before, by, by_name, at }].
  r.get('/:id/cell-history', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'sheet') throw bad('Only spreadsheets have cell history');
    const cell = String(req.query.cell || '').toUpperCase();
    if (!/^[A-Z]{1,3}\d{1,7}$/.test(cell)) throw bad('Which cell?');
    saveNow(f.id);
    const cur = q('SELECT content, updated_at, updated_by, owner_id FROM files WHERE id = ?').get(f.id);
    const parse = (c) => { try { return JSON.parse(c || '{}'); } catch { return {}; } };
    const states = [{ content: parse(cur.content), by: cur.updated_by || cur.owner_id, at: cur.updated_at },
      ...q('SELECT content, saved_by, saved_at FROM file_versions WHERE file_id = ? AND content IS NOT NULL ORDER BY saved_at DESC, version DESC').all(f.id).map((v) => ({ content: parse(v.content), by: v.saved_by, at: v.saved_at }))];
    const list = cellHistory(states, { index: Number(req.query.sheet) || 0, name: req.query.name ? String(req.query.name) : null, cell });
    const names = new Map(q('SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...new Set(list.map((x) => x.by).filter(Boolean))])).map((u) => [u.id, u.name]));
    res.json(list.map((x) => ({ ...x, by_name: names.get(x.by) || 'Someone' })));
  });

  r.get('/:id/versions', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    res.json(q(`SELECT v.id, v.version, v.name, v.saved_at, v.size, v.label, u.name AS saved_by_name FROM file_versions v LEFT JOIN users u ON u.id = v.saved_by
                WHERE v.file_id = ? ORDER BY v.saved_at DESC, v.version DESC`).all(f.id));
  });

  // Replace an uploaded file with new bytes; the old ones become an earlier version.
  r.post('/:id/versions', async (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    if (f.kind !== 'file') throw bad('Only uploaded files take a new version this way');
    notLocked(f);
    const owner = q('SELECT id, org_id FROM users WHERE id = ?').get(f.owner_id);
    const { storage, size } = await receiveUpload(req, owner.org_id, maxUploadBytes, owner.id);
    const name = req.query.name ? cleanName(String(req.query.name)) : f.name;
    const follow = lineCommentsFollow(f, { storage, size, name });
    let moved = false;
    tx(() => {
      moved = follow();
      snapshot(f.id);
      q('UPDATE files SET storage = ?, size = ?, mime = ?, name = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?')
        .run(storage, size, mimeFor(name), name === f.name ? f.name : uniqueName(f.parent_id, f.owner_id, name), now(), req.user.id, f.id);
    });
    recordActivity(f.id, req.user.id, 'edit'); // a new version uploaded (followers hear of it)
    notify(f.id, { type: 'files-changed', parent_id: f.parent_id });
    if (moved) notify(f.id, { type: 'comments-changed', id: f.id });
    res.json(publicFile(loadFile(f.id, req.user)));
  });

  // Name the file as it is now ("Sent to the client"); named versions are kept for good.
  r.post('/:id/versions/name', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    const label = str(req.body.label, { required: true, name: 'Name', max: 100 });
    if (CO_EDITED.includes(f.kind)) saveNow(f.id); // what the editors have now
    const id = snapshot(f.id, label);
    notify(f.id, { type: 'versions-changed', id: f.id });
    res.status(201).json({ id, label });
  });
  // Name or rename an earlier version (empty: not named any more).
  r.patch('/:id/versions/:vid', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    const v = versionOf(f, req.params.vid);
    const label = str(req.body.label ?? '', { max: 100, name: 'Name' }) || null;
    q('UPDATE file_versions SET label = ? WHERE id = ?').run(label, v.id);
    notify(f.id, { type: 'versions-changed', id: f.id });
    res.json({ id: v.id, label });
  });

  r.get('/:id/versions/:vid/raw', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (!mayTakeAway(f, f.role)) throw forbidden(NO_TAKING);
    const v = versionOf(f, req.params.vid);
    if (!v.storage) throw bad('Not a binary file');
    const inline = req.query.download === undefined && isInlineSafe(v.mime);
    res.setHeader('Content-Type', inline ? v.mime : 'application/octet-stream');
    if (v.mime !== 'application/pdf') res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'");
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(v.name)}`);
    res.sendFile(path.join(FILES_DIR, v.storage), { headers: { 'Cache-Control': 'private, max-age=0' } });
  });
  // How an earlier version of an uploaded text, code or data file differs from the file now (or ?with= another earlier
  // version), line by line (as the
  // version's download, only for those who may take the file away). Up to 1 MB of each.
  r.get('/:id/versions/:vid/diff', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    comparable(f);
    const v = versionOf(f, req.params.vid);
    if (!v.storage) throw bad('Not a binary file');
    const read = readComparable;
    // ?with=<another version>: compared with that one instead of the file now (from the older to the newer).
    const w = req.query.with ? versionOf(f, String(req.query.with)) : null;
    if (w && !w.storage) throw bad('Not a binary file');
    const shownV = (x) => ({ id: x.id, saved_at: x.saved_at, name: x.name, label: x.label || null });
    if (w && w.saved_at < v.saved_at) return res.json({ ...diffLines(read(w.storage), read(v.storage)), version: shownV(w), with: shownV(v) });
    res.json({ ...diffLines(read(v.storage), read(w ? w.storage : f.storage)), version: shownV(v), ...(w && { with: shownV(w) }) });
  });
  r.get('/:id/versions/:vid/content', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const v = versionOf(f, req.params.vid);
    if (v.content === null) throw bad('No editable content');
    res.json({ content: JSON.parse(v.content), saved_at: v.saved_at, name: v.name });
  });

  // Bring back an earlier version; what's there now is kept as a version too, so nothing is lost.
  r.post('/:id/versions/:vid/restore', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    notLocked(f);
    const v = versionOf(f, req.params.vid);
    if (v.content) protectionsKept(f, v.content, req.user);
    let storage = null;
    if (v.storage) {
      const owner = q('SELECT org_id FROM users WHERE id = ?').get(f.owner_id);
      checkQuota(owner.org_id, v.size, f.owner_id);
      storage = uid();
      fs.copyFileSync(path.join(FILES_DIR, v.storage), path.join(FILES_DIR, storage));
    }
    const follow = storage ? lineCommentsFollow(f, { storage, size: v.size }) : () => false;
    let moved = false;
    tx(() => {
      moved = follow();
      snapshot(f.id);
      q('UPDATE files SET storage = COALESCE(?, storage), content = COALESCE(?, content), size = ?, mime = COALESCE(?, mime), version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?')
        .run(storage, v.content, v.size, v.mime, now(), req.user.id, f.id);
    });
    if (CO_EDITED.includes(f.kind)) resetRoom(f.id);
    recordActivity(f.id, req.user.id, 'version', { saved_at: v.saved_at, label: v.label || null });
    if (moved) notify(f.id, { type: 'comments-changed', id: f.id });
    const after = loadFile(f.id, req.user);
    // Open editors (yours included) load the restored content.
    notify(f.id, { type: 'content-changed', id: f.id, version: after.version, by: null, by_name: req.user.name });
    notify(f.id, { type: 'files-changed', parent_id: f.parent_id });
    res.json(publicFile(after));
  });

  // Free up space: all of a file's older versions go (named ones too). The file itself stays.
  r.delete('/:id/versions', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'owner');
    keepIfHeld(f.owner_id, 'Its versions');
    const list = q('SELECT id, size, storage FROM file_versions WHERE file_id = ?').all(f.id);
    q('DELETE FROM file_versions WHERE file_id = ?').run(f.id);
    for (const v of list) if (v.storage) fs.rm(path.join(FILES_DIR, v.storage), { force: true }, () => {});
    res.json({ deleted: list.length, freed: list.reduce((n, v) => n + v.size, 0) });
  });

  r.delete('/:id/versions/:vid', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'owner');
    keepIfHeld(f.owner_id, 'This version');
    const v = versionOf(f, req.params.vid);
    q('DELETE FROM file_versions WHERE id = ?').run(v.id);
    if (v.storage) fs.rm(path.join(FILES_DIR, v.storage), { force: true }, () => {});
    res.json({ ok: true });
  });

  // How long a document is (for Details): words, characters, paragraphs and minutes to read, as Docs counts them.
  r.get('/:id/length', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    if (f.kind !== 'doc') throw bad('Only documents have a word count');
    saveNow(f.id); // what's being typed right now counts too
    const stored = JSON.parse(q('SELECT content FROM files WHERE id = ?').get(f.id).content || '{}');
    const c = countText(docText(withoutSuggestions(stored))); // pending suggestions aren't in it yet
    res.json({ ...c, minutes: readingMinutes(c.words) });
  });

  // Drive → Activity: how many entries are new since you last looked ({ new, seen_at }), and marking that you have.
  r.get('/activity/seen', (req, res) => {
    const seen = q('SELECT activity_seen_at FROM users WHERE id = ?').get(req.user.id).activity_seen_at || 0;
    const fresh = recentActivityFor(req.user.id, (id) => roleFor(id, req.user.id), { limit: 100, after: seen }).length;
    res.json({ new: fresh, seen_at: seen || null });
  });
  r.post('/activity/seen', (req, res) => {
    const t = Date.now();
    q('UPDATE users SET activity_seen_at = ? WHERE id = ?').run(t, req.user.id);
    sendTo([req.user.id], { type: 'activity-seen' });
    res.json({ seen_at: t });
  });

  // Drive → Activity: what others did lately (30 days) to files you can open, newest first; ?before=<id> pages back,
  // ?by=<user id> only what one person did, ?kind=new|edit|share|move|other only those kinds.
  r.get('/activity/recent', (req, res) => {
    const before = /^\d+$/.test(String(req.query.before || '')) ? Number(req.query.before) : null;
    const kind = req.query.kind ? String(req.query.kind) : null;
    if (kind && !ACTIVITY_KINDS[kind]) throw bad('Unknown kind of activity');
    const by = req.query.by ? String(req.query.by) : null;
    res.json(recentActivityFor(req.user.id, (id) => roleFor(id, req.user.id), { before, kind, by }));
  });

  // What happened to it, newest first (anyone who can open it sees this).
  r.get('/:id/activity', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    // A folder's covers what's in it too (up to 5,000 items deep). 100 at a time: ?before=<id> for older ones.
    const before = /^\d+$/.test(String(req.query.before || '')) ? Number(req.query.before) : null;
    res.json(f.kind === 'folder' ? folderActivityOf(f.id, subtreeIds(f.id).slice(0, 5000), 100, before) : activityOf(f.id, 100, before));
  });

  // Chat with people who have access: a private channel for a shared file or folder (its owner and the colleagues it's
  // shared with by name, directly or through a folder above; not company-wide or group access), made once; the same one after, with anyone given access since.
  r.post('/:id/chat', async (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const t = Date.now();
    // The people named on it or on a folder above it (not “everyone at the company” or a group: a channel of them all
    // wouldn't be a conversation about this), and the owners on the way up.
    const people = [];
    let cur = f.id;
    for (let depth = 0; cur && depth < 64; depth++) {
      const x = q('SELECT owner_id, parent_id FROM files WHERE id = ?').get(cur);
      if (!x) break;
      people.push(x.owner_id, ...q('SELECT user_id FROM shares WHERE file_id = ? AND (expires_at IS NULL OR expires_at > ?)').all(cur, t).map((r) => r.user_id));
      cur = x.parent_id;
    }
    if (new Set(people).size < 2) throw bad('Share it with someone first');
    const { eventChannel } = await import('./chat.js');
    const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    const path = { doc: `/docs/${f.id}`, sheet: `/sheets/${f.id}`, slides: `/slides/${f.id}`, folder: `/drive/folder/${f.id}` }[f.kind] || `/drive?preview=${f.id}`;
    const row = q('SELECT chat_channel_id FROM files WHERE id = ?').get(f.id);
    const out = eventChannel(req.user, { aboutId: f.id, kind: 'file', existingId: row?.chat_channel_id, title: f.name, people, link: `${base}${path}`,
      topic: `About ${f.kind === 'folder' ? 'the folder' : ''} ${String(f.name).slice(0, 120)}`.replace(/\s+/g, ' '), intro: `For ${f.name}: ${base}${path}` });
    if (out.id !== row?.chat_channel_id) q('UPDATE files SET chat_channel_id = ? WHERE id = ?').run(out.id, f.id);
    res.json(out);
  });

  // Everyone with access of their own (owner, people and groups it or its folders are shared with), to email them:
  // { people: [{ name, username }] } without the asker or disabled accounts, and whether everyone at the company can open it too.
  r.get('/:id/people', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    const ids = new Set(); let everyone = false;
    for (let cur = f.id, depth = 0; cur && depth < 64; depth++) {
      const row = q('SELECT owner_id, parent_id, org_role FROM files WHERE id = ?').get(cur);
      if (!row) break;
      ids.add(row.owner_id);
      if (row.org_role) everyone = true;
      for (const x of q('SELECT user_id FROM shares WHERE file_id = ?').all(cur)) ids.add(x.user_id);
      for (const x of q('SELECT m.user_id FROM group_shares g JOIN group_members m ON m.group_id = g.group_id WHERE g.file_id = ?').all(cur)) ids.add(x.user_id);
      cur = row.parent_id;
    }
    ids.delete(req.user.id);
    const people = [...ids].map((id) => q('SELECT name, username, disabled FROM users WHERE id = ?').get(id)).filter((u) => u && !u.disabled)
      .map(({ name, username }) => ({ name, username })).sort((a, b) => a.name.localeCompare(b.name));
    res.json({ people, everyone_at_company: everyone });
  });

  r.get('/:id/shares', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    // opened_at: for a file's owner and editors, when each person last opened it (null: not yet); left out for
    // someone who hides their openings, for folders, and with "who has seen files" turned off.
    const shown = f.kind !== 'folder' && atLeast(f.role, 'editor') && historyOn(f.id);
    // remind_at: with your automatic reminder on, when it goes to someone who hasn't opened it and was never reminded.
    const mineAuto = shown ? q('SELECT auto_remind, auto_remind_days FROM files WHERE id = ?').get(f.id) : null;
    const autoDays = mineAuto?.auto_remind === req.user.id ? mineAuto.auto_remind_days || AUTO_REMIND_DAYS : 0;
    res.json(q(`SELECT s.user_id, s.direct_role, s.expires_at, u.name, u.username, o.name AS org_name, (u.org_id != ?) AS external, u.hide_views, u.disabled, s.shared_at AS since, s.reminded_at AS nudged, s.reminded_auto AS byItself,
                  (SELECT v.last_at FROM file_views v WHERE v.file_id = s.file_id AND v.user_id = s.user_id) AS opened_at
                FROM shares s JOIN users u ON u.id = s.user_id JOIN orgs o ON o.id = u.org_id
                WHERE s.file_id = ? AND s.direct_role IS NOT NULL ORDER BY u.name`).all(req.user.org_id, f.id)
      // reminded_at: when someone who still hasn't opened it was last reminded (reminded_auto: by the automatic reminder).
      .map(({ direct_role: role, hide_views: hidden, opened_at: at, disabled, since, nudged, byItself, ...s }) => ({ ...s, role, external: !!s.external, ...(shown && !hidden && { opened_at: at ?? null }),
        ...(shown && !hidden && !at && nudged && { reminded_at: nudged, ...(byItself && { reminded_auto: true }) }),
        ...(autoDays && !hidden && !disabled && !at && !nudged && since && { remind_at: since + autoDays * 864e5 }) })));
  });

  // Groups it's shared with: [{ group_id, role, name, members }]; the owner sets them ({ groups: [{ group_id, role }] }).
  // For a file's owner and editors each group also says how many of its people have opened the file: opened of counted
  // (counted: its active members other than the owner who let their openings be shown); not for folders or with that turned off.
  r.get('/:id/groups', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const shown = f.kind !== 'folder' && atLeast(f.role, 'editor') && historyOn(f.id);
    res.json(groupsOf(f.id).map((g) => (!shown ? g : { ...g, ...q(`SELECT COUNT(*) AS counted, COALESCE(SUM(EXISTS (SELECT 1 FROM file_views v WHERE v.file_id = ? AND v.user_id = m.user_id)), 0) AS opened
        FROM group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND u.disabled = 0 AND u.hide_views = 0 AND m.user_id != ?`).get(f.id, g.group_id, f.owner_id) })));
  });
  r.put('/:id/groups', (req, res) => {
    const f = loadManaged(req.params.id, req.user);
    const ownerOrg = q('SELECT org_id FROM users WHERE id = ?').get(f.owner_id).org_id;
    const before = new Set(groupsOf(f.id).map((g) => g.group_id));
    const audienceBefore = audienceFor(f.id);
    const gained = setFileGroups(f.id, ownerOrg, req.body?.groups);
    sendTo(new Set([...audienceBefore, ...audienceFor(f.id)]), { type: 'files-changed', parent_id: f.parent_id });
    const now = groupsOf(f.id);
    const added = now.filter((g) => !before.has(g.group_id));
    if (added.length || before.size !== now.length - added.length) {
      recordActivity(f.id, req.user.id, 'share', { added: added.map((g) => `the group ${g.name} (${canDo(g.role)})`), removed: [] });
      audit(req, 'file.share', { target: f.name, details: { groups: now.map((g) => `${g.name} (${g.role})`) } });
    }
    const fresh = gained.filter((id) => id !== req.user.id);
    const note = req.body?.message ? str(req.body.message, { max: 500, name: 'Message' }) : ''; // (from the Share window)
    if (fresh.length) bell(fresh, { kind: 'share', title: `${req.user.name || req.user.username} shared “${f.name}” with ${added.length === 1 ? `the group ${added[0].name}` : 'a group you are in'}`, ...(note && { body: `“${note}”` }), link: openLink(f), actor: req.user.name });
    res.json(now);
  });

  // Share with everyone in the company (the owner's), or stop: { role: 'viewer' | 'editor' | null }.
  // Follow a file: hear when someone else changes it.
  r.get('/:id/watch', (req, res) => { const f = loadFile(req.params.id, req.user); res.json({ watching: isWatching(req.user.id, f.id) }); });
  r.put('/:id/watch', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    setWatching(req.user.id, f.id, !!req.body.on);
    res.json({ watching: !!req.body.on });
  });

  // Someone was @mentioned in a document's text: tell them (once in 10 minutes for the same document
  // and person), or say they can't open it, and whether you could share it with them.
  const mentioned = new Map(); // `${file}:${from}:${to}` → when
  r.post('/:id/mention', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'editor');
    const to = q('SELECT id, name, username FROM users WHERE id = ? AND disabled = 0').get(String(req.body.user_id || ''));
    if (!to || !canReach(req.user, to.id)) throw bad('Choose someone you can work with');
    if (to.id === req.user.id) return res.json({ notified: false });
    if (!roleFor(f.id, to.id)) return res.json({ notified: false, no_access: true, can_share: f.owner_id === req.user.id, name: to.name });
    const key = `${f.id}:${req.user.id}:${to.id}`;
    if (Date.now() - (mentioned.get(key) || 0) < 10 * 60e3) return res.json({ notified: false, recently: true });
    mentioned.set(key, Date.now());
    bell([to.id], { kind: 'mention', title: `${req.user.name || req.user.username} mentioned you in “${f.name}”`, body: null, link: openLink(f), actor: req.user.name });
    res.json({ notified: true, name: to.name });
  });

  // Before sending an email that links to Drive files: which of the colleagues it goes to can't open
  // which file ({ files: [ids], emails: [addresses] }). Files you can't open yourself are left out.
  r.post('/missing-access', (req, res) => {
    const ids = [...new Set((Array.isArray(req.body.files) ? req.body.files : []).map(String))].slice(0, 20);
    const emails = [...new Set((Array.isArray(req.body.emails) ? req.body.emails : []).map((e) => String(e).trim().toLowerCase()))].slice(0, 100);
    const people = emails.length ? q(`SELECT id, name, username FROM users WHERE disabled = 0 AND LOWER(username) IN (SELECT value FROM json_each(?))`).all(JSON.stringify(emails))
      .filter((u) => u.id !== req.user.id && canReach(req.user, u.id)) : [];
    const out = [];
    for (const id of ids) {
      const f = q('SELECT id, name, kind, owner_id FROM files WHERE id = ? AND trashed = 0').get(id);
      if (!f || !roleFor(f.id, req.user.id)) continue;
      const missing = people.filter((u) => !roleFor(f.id, u.id));
      if (missing.length) out.push({ id: f.id, name: f.name, kind: f.kind, can_share: f.owner_id === req.user.id, people: missing });
    }
    res.json(out);
  });

  // Who can open one file (?for=: a document linking to this one) but not this one: offered to share
  // when a link is put in. Only for someone who can open both; can_share says whether they own this one.
  r.get('/:id/missing-access', (req, res) => {
    const f = loadFile(req.params.id, req.user);
    const host = loadFile(String(req.query.for || ''), req.user);
    const people = audienceFor(host.id).filter((u) => u !== req.user.id && !roleFor(f.id, u));
    const rows = people.length ? q(`SELECT id, name, username FROM users WHERE disabled = 0 AND id IN (SELECT value FROM json_each(?)) ORDER BY name`).all(JSON.stringify(people)) : [];
    res.json({ people: rows, can_share: f.owner_id === req.user.id });
  });

  // Make a colleague the owner (of a folder: with everything in it you own). You keep edit access.
  r.post('/:id/transfer', (req, res) => {
    const f = loadFile(req.params.id, req.user, 'owner');
    if (f.owner_id !== req.user.id) throw forbidden('Only the owner can give it to someone else');
    const to = q('SELECT id, name, org_id, disabled FROM users WHERE id = ?').get(String(req.body.user_id || ''));
    if (!to || to.disabled || to.org_id !== req.user.org_id) throw bad('Choose someone in your company');
    if (to.id === req.user.id) throw bad('You already own it');
    const before = audienceFor(f.id);
    const n = transferOwnership(f.id, req.user.id, to.id);
    recordActivity(f.id, req.user.id, 'transfer', { to: to.name });
    audit(req, 'file.transfer', { target: f.name, details: { to: q('SELECT username FROM users WHERE id = ?').get(to.id).username, items: n } });
    bell([to.id], { kind: 'share', title: `${req.user.name} made you the owner of “${f.name}”`, body: f.kind === 'folder' ? `${n} item${n === 1 ? '' : 's'}` : '', link: openLink(f), actor: req.user.name });
    sendTo(new Set([...before, ...audienceFor(f.id)]), { type: 'files-changed', parent_id: f.parent_id });
    res.json({ ...publicFile(loadFile(f.id, req.user)), items: n });
  });

  r.put('/:id/company', (req, res) => {
    const f = loadManaged(req.params.id, req.user);
    const role = ['viewer', 'commenter', 'editor'].includes(req.body.role) ? req.body.role : null;
    const before = audienceFor(f.id);
    q('UPDATE files SET org_role = ? WHERE id = ?').run(role, f.id);
    sendTo(new Set([...before, ...audienceFor(f.id)]), { type: 'files-changed', parent_id: f.parent_id });
    const orgName = q('SELECT name FROM orgs WHERE id = ?').get(req.user.org_id)?.name || 'the company';
    recordActivity(f.id, req.user.id, 'share', role ? { added: [`everyone at ${orgName} (${role === 'editor' ? 'can edit' : role === 'commenter' ? 'can comment' : 'can view'})`], removed: [] } : { added: [], removed: [`everyone at ${orgName}`] });
    audit(req, 'file.share', { target: f.name, details: { with: [role ? `everyone (${role})` : 'no longer everyone'] } });
    res.json(publicFile(loadFile(f.id, req.user)));
  });

  // Replace the share list: [{ user_id, role }]
  // Stop sharing several of your own files and folders at once: people, groups and the whole company
  // (links for people without an account stay: they're under Shared by link). { ids } → { files, people }
  r.post('/unshare', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))].slice(0, 500) : [];
    if (!ids.length) throw bad('Pick something first');
    let files = 0;
    let links = 0;
    const withLinks = req.body?.links === true; // also the links for people without an account (all of them: view and file request)
    const people = new Set();
    const snapshot = []; // what it was, for Undo
    for (const id of ids) {
      const f = q('SELECT id, name, owner_id, parent_id, org_role FROM files WHERE id = ?').get(id);
      if (!f || f.owner_id !== req.user.id) throw notFound('Only your own files and folders can be unshared this way');
    }
    for (const id of ids) {
      const f = q('SELECT id, name, owner_id, parent_id, org_role FROM files WHERE id = ?').get(id);
      const before = audienceFor(f.id);
      const had = q('SELECT user_id FROM shares WHERE file_id = ? AND direct_role IS NOT NULL').all(f.id).map((x) => x.user_id);
      const groups = q('SELECT COUNT(*) AS n FROM group_shares WHERE file_id = ?').get(f.id).n;
      const fileLinks = withLinks ? q('SELECT * FROM share_links WHERE file_id = ?').all(f.id) : [];
      if (!had.length && !groups && !f.org_role && !fileLinks.length) continue;
      snapshot.push({ file_id: f.id, org_role: f.org_role, links: fileLinks,
        shares: q('SELECT user_id, direct_role, expires_at, shared_at, shared_by FROM shares WHERE file_id = ? AND direct_role IS NOT NULL').all(f.id),
        groups: q('SELECT group_id, role FROM group_shares WHERE file_id = ?').all(f.id) });
      tx(() => {
        q('UPDATE shares SET direct_role = NULL, expires_at = NULL WHERE file_id = ?').run(f.id);
        q('DELETE FROM group_shares WHERE file_id = ?').run(f.id);
        q('UPDATE files SET org_role = NULL WHERE id = ?').run(f.id);
        if (fileLinks.length) q('DELETE FROM share_links WHERE file_id = ?').run(f.id);
        syncShares(f.id);
      });
      files++;
      links += fileLinks.length;
      for (const u of had) people.add(u);
      sendTo(new Set([...before, req.user.id]), { type: 'files-changed', parent_id: f.parent_id });
      audit(req, 'file.share', { target: f.name, details: { stopped: true, people: had.length, groups, company: !!f.org_role, ...(fileLinks.length && { links: fileLinks.length }) } });
    }
    const undo = snapshot.length ? uid() : null;
    if (undo) { unshareUndo.set(undo, { user: req.user.id, at: Date.now(), snapshot }); for (const [k, v] of unshareUndo) if (Date.now() - v.at > UNDO_MS) unshareUndo.delete(k); }
    res.json({ files, people: people.size, ...(links && { links }), undo });
  });
  // Undo it (within 10 minutes, by whoever did it, once): the sharing as it was.
  r.post('/unshare/undo', (req, res) => {
    const u = unshareUndo.get(String(req.body?.undo || ''));
    if (!u || u.user !== req.user.id || Date.now() - u.at > UNDO_MS) throw notFound('That can’t be undone any more');
    unshareUndo.delete(String(req.body.undo));
    let files = 0;
    for (const it of u.snapshot) {
      const f = q('SELECT id, name, owner_id, parent_id FROM files WHERE id = ?').get(it.file_id);
      if (!f || f.owner_id !== req.user.id) continue; // gone, or given away since
      const before = audienceFor(f.id);
      tx(() => {
        for (const sh of it.shares) {
          if (!q('SELECT 1 FROM users WHERE id = ?').get(sh.user_id) || !canReach(req.user, sh.user_id)) continue;
          if (sh.expires_at && sh.expires_at <= Date.now()) continue; // its time ran out meanwhile
          q(`INSERT INTO shares (file_id, user_id, role, direct_role, expires_at, shared_at, shared_by) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(file_id, user_id) DO UPDATE SET direct_role = excluded.direct_role, expires_at = excluded.expires_at, shared_at = COALESCE(shares.shared_at, excluded.shared_at)`)
            .run(f.id, sh.user_id, sh.direct_role, sh.direct_role, sh.expires_at || null, sh.shared_at, sh.shared_by);
        }
        for (const g of it.groups) if (q('SELECT 1 FROM groups WHERE id = ?').get(g.group_id)) q('INSERT OR REPLACE INTO group_shares (file_id, group_id, role) VALUES (?, ?, ?)').run(f.id, g.group_id, g.role);
        if (it.org_role) q('UPDATE files SET org_role = ? WHERE id = ?').run(it.org_role, f.id);
        // The links come back as they were (the same addresses work again), unless their time ran out meanwhile.
        for (const l of it.links || []) {
          if (l.expires_at && l.expires_at <= Date.now()) continue;
          const cols = Object.keys(l);
          q(`INSERT OR IGNORE INTO share_links (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => l[c]));
        }
        syncShares(f.id);
      });
      files++;
      sendTo(new Set([...before, ...audienceFor(f.id), req.user.id]), { type: 'files-changed', parent_id: f.parent_id });
      audit(req, 'file.share', { target: f.name, details: { restored: true } });
    }
    res.json({ files });
  });

  // Remove from Shared with me: take yourself off something shared with you directly. What you can
  // still open through a group or the whole company stays (and the answer says so).
  r.delete('/:id/my-access', (req, res) => {
    const f = q('SELECT id, name, owner_id, parent_id FROM files WHERE id = ?').get(req.params.id);
    const row = f && q('SELECT direct_role FROM shares WHERE file_id = ? AND user_id = ?').get(f.id, req.user.id);
    if (!row?.direct_role) throw notFound('That isn’t shared with you directly');
    const before = audienceFor(f.id);
    tx(() => {
      q('UPDATE shares SET direct_role = NULL, expires_at = NULL WHERE file_id = ? AND user_id = ?').run(f.id, req.user.id);
      syncShares(f.id);
    });
    sendTo(new Set([...before, f.owner_id]), { type: 'files-changed', parent_id: f.parent_id });
    audit(req, 'file.share', { target: f.name, details: { left: req.user.username } });
    res.json({ removed: true, still: roleFor(f.id, req.user.id) });
  });

  r.put('/:id/shares', async (req, res) => {
    const f = loadManaged(req.params.id, req.user);
    const list = Array.isArray(req.body.shares) ? req.body.shares : null;
    if (!list) throw bad('shares must be an array');
    // Data protection rules, when it newly reaches someone in another company.
    const already = new Set(q('SELECT user_id FROM shares WHERE file_id = ?').all(f.id).map((x) => x.user_id));
    const outsiders = list.filter((s) => !already.has(s.user_id) && q('SELECT org_id FROM users WHERE id = ?').get(String(s.user_id || ''))?.org_id !== req.user.org_id);
    if (outsiders.length && await fileRulesStop(req, res, filesFor(f), 'shared outside the company', audit, f.name)) return;
    const before = audienceFor(f.id);
    const had = new Set(q('SELECT user_id FROM shares WHERE file_id = ? AND direct_role IS NOT NULL').all(f.id).map((x) => x.user_id));
    const ownerOrgId = q('SELECT org_id FROM users WHERE id = ?').get(f.owner_id)?.org_id;
    const endsBefore = new Map(q('SELECT user_id, expires_at FROM shares WHERE file_id = ? AND direct_role IS NOT NULL').all(f.id).map((x) => [x.user_id, x.expires_at])); // read before they're cleared below
    const showing = mediaShowingIn(f.id); // pictures that show because whoever added them can edit
    tx(() => {
      // People shared with one by one; access through groups is worked out again after (syncShares).
      q('UPDATE shares SET direct_role = NULL, expires_at = NULL WHERE file_id = ?').run(f.id);
      for (const s of list) {
        if (!['viewer', 'commenter', 'editor'].includes(s.role)) throw bad('role must be viewer, commenter or editor');
        // Until when (optional): a moment in the future, up to a year ahead.
        let until = s.expires_at === undefined || s.expires_at === null || s.expires_at === '' ? null : Number(s.expires_at);
        if (until !== null && (!Number.isFinite(until) || until <= Date.now() || until > Date.now() + MAX_SHARE_DAYS * 864e5)) throw bad('Access can end at a time in the next year');
        // Someone at another company, when the company limits that: access ends within its days.
        const theirOrg = q('SELECT org_id FROM users WHERE id = ?').get(String(s.user_id || ''))?.org_id;
        const limitDays = theirOrg && theirOrg !== ownerOrgId ? q('SELECT external_share_days FROM orgs WHERE id = ?').get(ownerOrgId)?.external_share_days : null;
        if (limitDays) {
          const latest = Date.now() + limitDays * 864e5;
          const kept = endsBefore.get(s.user_id);
          // Already shared within the limit: that end stays; otherwise the limit from now.
          if (until === null || until > latest) until = until === null && kept && kept <= latest && kept > Date.now() ? kept : latest;
        }
        if (s.user_id === f.owner_id) continue;
        if (!canReach(req.user, s.user_id)) throw bad('You cannot share with that person (external sharing may be turned off)');
        // shared_at/by: when someone first got it directly (kept when the share is saved again).
        q(`INSERT INTO shares (file_id, user_id, role, direct_role, expires_at, shared_at, shared_by) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(file_id, user_id) DO UPDATE SET direct_role = excluded.direct_role, expires_at = excluded.expires_at,
             shared_at = COALESCE(shares.shared_at, excluded.shared_at), shared_by = COALESCE(shares.shared_by, excluded.shared_by)`)
          .run(f.id, s.user_id, s.role, s.role, until, had.has(s.user_id) ? null : Date.now(), had.has(s.user_id) ? null : req.user.id);
      }
      syncShares(f.id);
    });
    keepMediaShowing(showing); // someone taken off (or made a viewer): their pictures in it stay, as the owner's copies
    sendTo(new Set([...before, ...audienceFor(f.id)]), { type: 'files-changed', parent_id: f.parent_id });
    for (const x of list) q('DELETE FROM access_requests WHERE file_id = ? AND user_id = ?').run(f.id, x.user_id); // asked, and now has it
    const nameOf = (id) => q('SELECT username FROM users WHERE id = ?').get(id)?.username || id;
    audit(req, 'file.share', { target: f.name, details: { with: list.map((x) => `${nameOf(x.user_id)} (${x.role})`) } });
    const added = list.filter((x) => !had.has(x.user_id) && x.user_id !== f.owner_id && x.user_id !== req.user.id);
    const gone = [...had].filter((id) => !list.some((x) => x.user_id === id));
    const who = (id) => q('SELECT name FROM users WHERE id = ?').get(id)?.name || 'someone';
    // The owner's own default: what they share by name reminds by itself (unless the file already does, in anyone's name, or it was switched off for this file).
    if (added.length && f.kind !== 'folder' && req.user.id === f.owner_id && historyOn(f.id)) {
      const mine = q('SELECT share_remind_days AS days, share_remind_note AS note FROM users WHERE id = ?').get(req.user.id);
      // (a note the file already has, typed in the Share dialog before sharing, stays)
      if (mine?.days) q('UPDATE files SET auto_remind = ?, auto_remind_days = ?, auto_remind_note = COALESCE(auto_remind_note, ?) WHERE id = ? AND auto_remind IS NULL AND auto_remind_off IS NULL').run(req.user.id, mine.days, mine.note || null, f.id);
    }
    if (added.length || gone.length) recordActivity(f.id, req.user.id, 'share', { added: added.map((x) => `${who(x.user_id)} (${canDo(x.role)})`), removed: gone.map(who) });
    const untilText = (x) => (x.expires_at ? ` until ${new Date(Number(x.expires_at)).toISOString().slice(0, 10)}` : '');
    // A message for the people added now, from the Share window: theirs to read with the notification.
    const note = req.body?.message ? str(req.body.message, { max: 500, name: 'Message' }) : '';
    if (note) for (const x of added) q('UPDATE shares SET shared_note = ? WHERE file_id = ? AND user_id = ?').run(note, f.id, x.user_id); // (kept: shown in their Shared with me)
    for (const x of added) bell([x.user_id], { kind: 'share', title: `${req.user.name || req.user.username} shared “${f.name}” with you`, body: `${note ? `“${note}” · ` : ''}${x.role === 'editor' ? 'You can edit' : x.role === 'commenter' ? 'You can comment' : 'You can view'}${untilText(x)}`, link: openLink(f), actor: req.user.name, ...(!note && { group: sharedGroup(req.user, f) }) }); // (with a message: its own, not folded into "shared 2 files with you")
    res.json({ ok: true });
  });

  return r;
}

/** Someone's sprints in a document: how many, the words they added in all, and the last 10 (newest first). */
function sprintsOf(userId, fileId) {
  const t = q('SELECT COUNT(*) AS n, COALESCE(SUM(words), 0) AS words, COALESCE(SUM(minutes), 0) AS minutes FROM doc_sprints WHERE user_id = ? AND file_id = ?').get(userId, fileId);
  return { count: t.n, words: t.words, minutes: t.minutes, recent: q('SELECT started, minutes, words FROM doc_sprints WHERE user_id = ? AND file_id = ? ORDER BY started DESC LIMIT 10').all(userId, fileId) };
}
