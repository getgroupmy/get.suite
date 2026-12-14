// Google Chat history for a whole company: every space, group conversation and direct message its people are in,
// read as each of them with the company's service account, and put into Chat here once each.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { q, tx, FILES_DIR } from '../db.js';
import { insertFile } from '../routes/files.js';
import { audit } from '../audit.js';
import { sendTo } from '../hub.js';
import { googleChatSpaces, googleChatMembers, googleChatMessages, googleChatReactions, googleChatMedia } from './googleapi.js';

/** The read-only scopes for Chat, delegated to the service account beside the others. */
export const CHAT_SCOPES = ['https://www.googleapis.com/auth/chat.spaces.readonly', 'https://www.googleapis.com/auth/chat.memberships.readonly', 'https://www.googleapis.com/auth/chat.messages.readonly'];

// Google's conversations already brought here (so a later run, or the next person in it, doesn't bring one twice).
q(`CREATE TABLE IF NOT EXISTS google_chat_brought (
  org_id TEXT NOT NULL, space TEXT NOT NULL, channel_id TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (org_id, space)
)`).run();
// Google's threads in a brought conversation → the first message of each here (so a later reply lands under it).
q('CREATE TABLE IF NOT EXISTS google_chat_threads (org_id TEXT NOT NULL, thread TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY (org_id, thread))').run();
try { q('ALTER TABLE google_chat_brought ADD COLUMN upto INTEGER').run(); } catch { /* already there */ } // the time of the last message brought

// Conversations looked at and deliberately not brought (nothing written in them, or a direct message with someone
// who has no account here): kept so the count of what arrived doesn't call them missing.
q('CREATE TABLE IF NOT EXISTS google_chat_left (org_id TEXT NOT NULL, space TEXT NOT NULL, PRIMARY KEY (org_id, space))').run();
const leave = (orgId, space) => q('INSERT OR IGNORE INTO google_chat_left (org_id, space) VALUES (?, ?)').run(orgId, space);
const label = (s, email) => (s.type === 'SPACE' && s.title ? s.title : `${s.type === 'DIRECT_MESSAGE' ? 'a direct message' : 'a group conversation'} of ${email}`);

/**
 * Proof for Chat: the conversations the people in `emails` are in at Google (each once; listed again as them unless
 * `listed`, a Map of Google's name for a conversation → what to call it, is given), without those deliberately left
 * out, against the ones brought here. → { google, here, missing: [up to 5 names] }, or null when nobody's could be listed.
 */
export async function chatCount(orgId, emails, tokenOf, listed = null) {
  let spaces = listed;
  if (!spaces) {
    spaces = new Map();
    let ok = 0;
    for (let i = 0; i < emails.length; i += 4) {
      await Promise.all(emails.slice(i, i + 4).map(async (e) => {
        try { for (const s of await googleChatSpaces(await tokenOf(e))) if (!spaces.has(s.name)) spaces.set(s.name, label(s, e)); ok++; } catch { /* without theirs */ }
      }));
    }
    if (!ok) return null;
  }
  const left = new Set(q('SELECT space FROM google_chat_left WHERE org_id = ?').all(orgId).map((r) => r.space));
  const got = new Set(q('SELECT b.space FROM google_chat_brought b JOIN channels c ON c.id = b.channel_id WHERE b.org_id = ?').all(orgId).map((r) => r.space));
  const want = [...spaces.keys()].filter((s) => got.has(s) || !left.has(s));
  const lost = want.filter((s) => !got.has(s));
  return { google: want.length, here: want.length - lost.length, missing: lost.slice(0, 5).map((s) => spaces.get(s)) };
}

const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9_ -]/g, '').trim().replace(/\s+/g, '-').slice(0, 50).replace(/^-+|-+$/g, '');

/**
 * Brings the Chat history of the people in `people` ([{ id, email }], accounts here that are also at Google).
 * `gids`: Map of Google's id for a person ("users/123") → their address, from the directory (Chat names people by id).
 * - A named space becomes a private channel here with the same people (those who have an account), its Google name
 *   as the topic; a group conversation becomes a private channel named after its people.
 * - A direct message between two people who both have an account lands in their direct messages here; one with
 *   someone who has no account here is left out (and counted).
 * Messages keep their time, their author (or the author's name, when they have no account here) and their threads.
 * Everything is marked read, so years of history don't show as unread. What was attached is named under the message (see chatMessageText); uploads aren't brought.
 * A conversation brought before isn't brought twice: the messages written in it at Google since are added to it here
 * (a reply lands under its thread when the thread was remembered), and colleagues who joined a space there since
 * are added to the channel here; nobody is taken out.
 * (refused: conversations whose members or messages Google wouldn't give, so they weren't brought this time.)
 * → { status, spaces, messages, skipped, left_out, updated (conversations already here that got new messages),
 *     joined (people added to conversations already here) }
 */
export async function bringChat(req, { people, gids, tokenOf, onChange = () => {}, stopped = () => false, onListed = () => {}, only = null, onRefused = () => {} }) {
  // (only: a Set of Google's names for conversations — just those are looked at, the rest passed over: a second try)
  const askers = new Set(); // who a refused conversation was asked for as
  const unread = new Set(); // conversations whose members or messages Google wouldn't give to anyone asked
  const all = new Map(); // every conversation listed for someone: Google's name for it → what to call it
  const orgId = req.user.org_id;
  const st = { status: 'running', spaces: 0, messages: 0, skipped: 0, left_out: 0 };
  const here = new Map(people.map((p) => [p.email.toLowerCase(), p.id]));
  const idOf = (gname) => here.get(gids.get(gname)) || null;
  const mention = (gname) => (idOf(gname) ? gids.get(gname) : null); // a colleague here, by their address
  const seen = new Set();
  const touched = new Set();
  // The reactions on the messages that have some, asked for before they are written (up to 2,000 messages a
  // conversation; a refusal leaves that message without them), and put on a message here: colleagues' only.
  const withReactions = async (token, msgs) => {
    let asked = 0;
    for (const m of msgs) {
      if (!m.reacted || !m.name || asked >= 2000 || stopped()) continue;
      asked++;
      try { m.reactions = await googleChatReactions(token, m.name); } catch { /* without them */ }
    }
  };
  // The files uploaded into a message are downloaded before it is written (a colleague's message only; up to 10 a
  // message, 50 MB each, 5,000 a conversation). One that can't be had is named under the message instead.
  const withUploads = async (token, msgs) => {
    let got = 0;
    for (const m of msgs) {
      for (const [i, u] of (m.uploads || []).entries()) {
        let buf = null;
        if (idOf(m.sender) && i < 10 && got < 5000 && !stopped()) { try { buf = await googleChatMedia(token, u.ref); } catch { /* named instead */ } }
        if (!buf) { m.text = `${m.text}${m.text ? '\n' : ''}[Attachment: ${u.name}]`; continue; }
        const storage = crypto.randomUUID();
        fs.writeFileSync(path.join(FILES_DIR, storage), buf);
        (m.got ||= []).push({ storage, name: u.name, mime: u.mime, size: buf.length });
        got++;
      }
    }
  };
  // They go in the sender's "Chat files" folder in Drive, as files sent in Chat here do, and on the message.
  const filesOf = (user, m) => {
    if (!user || !m.got?.length) return null;
    const folder = q("SELECT id FROM files WHERE owner_id = ? AND parent_id IS NULL AND kind = 'folder' AND name = 'Chat files' AND trashed = 0").get(user)?.id
      || insertFile({ owner: user, parentId: null, name: 'Chat files', kind: 'folder' });
    const files = m.got.map((g) => ({ id: insertFile({ owner: user, parentId: folder, name: g.name, kind: 'file', mime: g.mime, size: g.size, storage: g.storage }), name: g.name, mime: g.mime, size: g.size }));
    st.files = (st.files || 0) + files.length;
    return JSON.stringify(files);
  };
  const has = (m) => m.text.trim() || m.uploads?.length;
  const react = (id, m) => {
    const kinds = new Set();
    for (const r of m.reactions || []) {
      const u = idOf(r.user);
      if (!u || (!kinds.has(r.emoji) && kinds.size >= 20)) continue;
      kinds.add(r.emoji);
      st.reactions = (st.reactions || 0) + q('INSERT OR IGNORE INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(id, u, r.emoji, m.at).changes;
    }
  };
  let listed = 0, refused = null;
  for (const p of people) {
    if (stopped()) break;
    let token, spaces;
    try { token = await tokenOf(p.email); } catch (e) { if (/Domain-wide delegation/.test(e.message)) throw e; continue; }
    try { spaces = await googleChatSpaces(token); listed++; } catch (e) { refused = e; continue; }
    for (const s of spaces) {
      if (stopped()) break;
      if (only && !only.has(s.name)) continue;
      if (!all.has(s.name)) all.set(s.name, label(s, p.email));
      if (seen.has(s.name)) continue;
      seen.add(s.name);
      const had = q('SELECT c.id, c.dm_key, b.upto, b.at FROM google_chat_brought b JOIN channels c ON c.id = b.channel_id WHERE b.org_id = ? AND b.space = ?').get(orgId, s.name);
      if (had) {
        st.skipped++;
        // What was written in it at Google since it was brought (since its last message brought, or the day it came).
        const since = had.upto || had.at;
        // Colleagues who joined the space at Google since are added to the channel here (its history read for them).
        if (!had.dm_key) {
          let now = [];
          try { now = await googleChatMembers(token, s.name); } catch { /* as it is */ }
          const inIt = new Set(q('SELECT user_id FROM channel_members WHERE channel_id = ?').all(had.id).map((r) => r.user_id));
          for (const u of new Set(now.map((m) => idOf(m.id)).filter((u) => u && !inIt.has(u)))) {
            q('INSERT OR IGNORE INTO channel_members (channel_id, user_id) VALUES (?, ?)').run(had.id, u);
            q('INSERT INTO channel_reads (channel_id, user_id, read_at) VALUES (?, ?, ?) ON CONFLICT(channel_id, user_id) DO UPDATE SET read_at = excluded.read_at').run(had.id, u, Date.now());
            st.joined = (st.joined || 0) + 1;
            touched.add(u);
          }
          if (st.joined) onChange({ ...st });
        }
        let fresh;
        try { fresh = (await googleChatMessages(token, s.name, { since, mention })).filter(has); } catch { continue; }
        if (!fresh.length) continue;
        await withUploads(token, fresh);
        await withReactions(token, fresh);
        tx(() => {
          const old = (t) => { const id = q('SELECT message_id FROM google_chat_threads WHERE org_id = ? AND thread = ?').get(orgId, t)?.message_id; return id && q('SELECT 1 FROM messages WHERE id = ? AND channel_id = ?').get(id, had.id) ? id : null; };
          const threads = new Map();
          for (const m of fresh) {
            const id = crypto.randomUUID(), user = idOf(m.sender);
            if (m.thread && !threads.has(m.thread)) { const first = old(m.thread); if (first) threads.set(m.thread, first); }
            const parent = m.thread && m.reply ? threads.get(m.thread) || null : null;
            if (m.thread && !threads.has(m.thread)) { threads.set(m.thread, id); q('INSERT OR REPLACE INTO google_chat_threads (org_id, thread, message_id) VALUES (?, ?, ?)').run(orgId, m.thread, id); }
            q('INSERT INTO messages (id, channel_id, user_id, bot, body, created_at, parent_id, files, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
              .run(id, had.id, user, user ? null : (m.sender_name || 'Someone at Google').slice(0, 100), m.text.slice(0, 40000), m.at, parent, filesOf(user, m), m.edited || null);
            react(id, m);
            st.messages++;
          }
          q('UPDATE google_chat_brought SET upto = ? WHERE org_id = ? AND space = ?').run(fresh[fresh.length - 1].at, orgId, s.name);
        });
        st.updated = (st.updated || 0) + 1;
        for (const u of q('SELECT user_id FROM channel_members WHERE channel_id = ?').all(had.id)) touched.add(u.user_id);
        onChange({ ...st });
        continue;
      }
      let members, messages;
      try { members = await googleChatMembers(token, s.name); messages = await googleChatMessages(token, s.name, { mention }); } catch { seen.delete(s.name); unread.add(s.name); askers.add(p.email); continue; }
      unread.delete(s.name);
      messages = messages.filter(has);
      if (!messages.length) { leave(orgId, s.name); continue; }
      await withUploads(token, messages);
      await withReactions(token, messages);
      const memberIds = [...new Set([p.id, ...members.map((m) => idOf(m.id)).filter(Boolean)])];
      const names = new Map(members.map((m) => [m.id, m.name]));
      let channelId;
      tx(() => {
        if (s.type === 'DIRECT_MESSAGE') {
          // Only between two people who are both here.
          if (memberIds.length !== 2 || members.length > 2) { st.left_out++; leave(orgId, s.name); return; }
          const key = [...memberIds].sort().join(':');
          channelId = q('SELECT id FROM channels WHERE dm_key = ?').get(key)?.id;
          if (!channelId) {
            channelId = crypto.randomUUID();
            q('INSERT INTO channels (id, name, dm_key, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(channelId, 'dm', key, p.id, messages[0].at);
            for (const u of memberIds) q('INSERT INTO channel_members (channel_id, user_id) VALUES (?, ?)').run(channelId, u);
          }
        } else {
          const title = s.type === 'SPACE' && s.title ? s.title : members.map((m) => String(m.name || '').split(' ')[0]).filter(Boolean).slice(0, 5).join(', ') || 'Group conversation';
          const base = slug(s.type === 'SPACE' ? s.title : members.map((m) => String(m.name || '').split(' ')[0]).join('-')) || 'google-chat';
          const taken = (n) => !!q('SELECT 1 FROM channels WHERE org_id = ? AND dm_key IS NULL AND lower(name) = lower(?)').get(orgId, n);
          let name = base;
          if (taken(name)) name = `${base}-google`;
          for (let i = 2; taken(name); i++) name = `${base}-google-${i}`;
          channelId = crypto.randomUUID();
          q('INSERT INTO channels (id, org_id, name, created_by, created_at, private, topic) VALUES (?, ?, ?, ?, ?, 1, ?)').run(channelId, orgId, name, p.id, messages[0].at, `From Google Chat: ${title}${s.about ? ` · ${s.about}` : ''}`.slice(0, 250)); // (with what the space said it was for)
          for (const u of memberIds) q('INSERT INTO channel_members (channel_id, user_id) VALUES (?, ?)').run(channelId, u);
        }
        const threads = new Map(); // Google's thread → the first message of it here
        for (const m of messages) {
          const id = crypto.randomUUID(), user = idOf(m.sender);
          const parent = m.thread && m.reply ? threads.get(m.thread) || null : null;
          if (m.thread && !threads.has(m.thread)) { threads.set(m.thread, id); q('INSERT OR REPLACE INTO google_chat_threads (org_id, thread, message_id) VALUES (?, ?, ?)').run(orgId, m.thread, id); }
          q('INSERT INTO messages (id, channel_id, user_id, bot, body, created_at, parent_id, files, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(id, channelId, user, user ? null : (m.sender_name || names.get(m.sender) || 'Someone at Google').slice(0, 100), m.text.slice(0, 40000), m.at, parent, filesOf(user, m), m.edited || null);
          react(id, m);
          st.messages++;
        }
        for (const u of memberIds) q('INSERT INTO channel_reads (channel_id, user_id, read_at) VALUES (?, ?, ?) ON CONFLICT(channel_id, user_id) DO UPDATE SET read_at = excluded.read_at').run(channelId, u, Date.now());
        q('INSERT OR REPLACE INTO google_chat_brought (org_id, space, channel_id, at, upto) VALUES (?, ?, ?, ?, ?)').run(orgId, s.name, channelId, Date.now(), messages[messages.length - 1].at);
        q('DELETE FROM google_chat_left WHERE org_id = ? AND space = ?').run(orgId, s.name);
        st.spaces++;
        for (const u of memberIds) touched.add(u);
      });
      onChange({ ...st });
    }
  }
  if (unread.size) { st.refused = unread.size; onRefused(new Set(unread), new Set(askers)); }
  if (listed === people.length && !stopped()) onListed(all); // (everyone's were read: the run's own count needn't list them again)
  if (!listed && refused) throw refused; // nobody's could be read: the Chat API isn't on, most likely
  if (touched.size) sendTo([...touched], { type: 'channels-changed' });
  if (st.spaces) audit(req, 'chat.import', { details: { from: 'Google Chat', channels: st.spaces, messages: st.messages } });
  st.status = 'done';
  onChange({ ...st });
  return st;
}
