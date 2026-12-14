import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { applyPendingRestore } from './restore.js';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const FILES_DIR = path.join(DATA_DIR, 'files');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
for (const d of [DATA_DIR, FILES_DIR, TMP_DIR]) fs.mkdirSync(d, { recursive: true });

// A snapshot asked to be put back (Admin → System) goes in place before the database is opened.
export const restored = process.env.DB_PATH ? null : applyPendingRestore(DATA_DIR);
// (timeout: wait for another process holding the database, from the start: switching to WAL below needs it too)
export const db = new DatabaseSync(process.env.DB_PATH || path.join(DATA_DIR, 'workspace.db'), { timeout: 5000 });
/** Text as searches compare it: accents left out and lower case ("Café" → "cafe"). Also fold(x) in SQL. */
export const fold = (t) => (t == null ? t : String(t).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase());
db.function('fold', { deterministic: true }, fold);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- A tenant: one company with its own users, admins, domains and chat.
CREATE TABLE IF NOT EXISTS orgs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  allow_external INTEGER NOT NULL DEFAULT 1,  -- may share/DM with other companies
  quota_mb INTEGER NOT NULL DEFAULT 0,        -- 0 = unlimited
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS domains (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
-- username is the sign-in address: local@domain (domain belongs to the user's org).
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  org_id TEXT REFERENCES orgs(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  email TEXT,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,        -- admin of their org
  is_super INTEGER NOT NULL DEFAULT 0,        -- platform owner: manages all orgs
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('folder','file','doc','sheet','slides')),
  mime TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  storage TEXT,
  content TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  trashed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS files_parent ON files(parent_id);
CREATE INDEX IF NOT EXISTS files_owner ON files(owner_id);
CREATE TABLE IF NOT EXISTS shares (
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer','commenter','editor')),
  PRIMARY KEY (file_id, user_id)
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  location TEXT,
  start INTEGER NOT NULL,
  end INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  color TEXT
);
CREATE INDEX IF NOT EXISTS events_owner_start ON events(owner_id, start);
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT, phone TEXT, company TEXT, notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  org_id TEXT REFERENCES orgs(id) ON DELETE CASCADE,  -- NULL for direct messages
  name TEXT NOT NULL,
  dm_key TEXT UNIQUE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (channel_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel_id, created_at);
`);

const cache = new Map();
/** Cached prepared statement. */
export function q(sql) {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
}

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- migrations from v0.1 (single-company) ----------
// Presentations: databases from before Slides only allow the older kinds of file. SQLite can't change
// a CHECK constraint in place, so the table is rebuilt (same columns and rows, same id references).
if (!/'slides'/.test(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'files'").get().sql)) {
  const cols = 'id, owner_id, parent_id, name, kind, mime, size, storage, content, version, trashed, created_at, updated_at, updated_by';
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec(`BEGIN;
      CREATE TABLE files_new (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES files(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('folder','file','doc','sheet','slides')),
        mime TEXT, size INTEGER NOT NULL DEFAULT 0, storage TEXT, content TEXT,
        version INTEGER NOT NULL DEFAULT 1, trashed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT);
      INSERT INTO files_new (${cols}) SELECT ${cols} FROM files;
      DROP TABLE files;
      ALTER TABLE files_new RENAME TO files;
      CREATE INDEX IF NOT EXISTS files_parent ON files(parent_id);
      CREATE INDEX IF NOT EXISTS files_owner ON files(owner_id);
      COMMIT;`);
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } finally { db.exec('PRAGMA foreign_keys = ON'); }
}
// Commenters (v1.x): role CHECKs allowed only viewer and editor. SQLite can't change a CHECK, so the
// table is rebuilt from its own definition (columns added since are kept), with its indexes put back.
export function widenRoles(table) {
  const t = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!t || /'commenter'/.test(t.sql)) return false;
  const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table).map((x) => x.sql);
  const create = t.sql.replace(new RegExp(`CREATE TABLE\\s+(IF NOT EXISTS\\s+)?"?${table}"?`, 'i'), `CREATE TABLE ${table}_new`).replace(/role IN \('viewer',\s*'editor'\)/, "role IN ('viewer','commenter','editor')");
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(create);
    db.exec(`INSERT INTO ${table}_new SELECT * FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_new RENAME TO ${table};`);
    for (const x of indexes) db.exec(x);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } finally { db.exec('PRAGMA foreign_keys = ON'); }
  return true;
}
widenRoles('shares');
const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
if (!hasColumn('messages', 'edited_at')) db.exec('ALTER TABLE messages ADD COLUMN edited_at INTEGER');
if (!hasColumn('messages', 'files')) db.exec('ALTER TABLE messages ADD COLUMN files TEXT'); // JSON [{ id, name, mime, size }]
if (!hasColumn('files', 'color')) db.exec('ALTER TABLE files ADD COLUMN color TEXT'); // folders: a colour for their icon
if (!hasColumn('files', 'description')) db.exec('ALTER TABLE files ADD COLUMN description TEXT');
if (!hasColumn('files', 'page_setup')) db.exec('ALTER TABLE files ADD COLUMN page_setup TEXT'); // documents: JSON, see pagesetup.js
if (!hasColumn('channels', 'private')) db.exec('ALTER TABLE channels ADD COLUMN private INTEGER NOT NULL DEFAULT 0'); // only its members see it
if (!hasColumn('channels', 'topic')) db.exec('ALTER TABLE channels ADD COLUMN topic TEXT');
if (!hasColumn('channels', 'archived_at')) db.exec('ALTER TABLE channels ADD COLUMN archived_at INTEGER'); // read-only once archived
// Announcement channels: only its posters (whoever made it, admins, and the people chosen) start conversations; everyone can reply in threads.
if (!hasColumn('channels', 'posters')) db.exec('ALTER TABLE channels ADD COLUMN posters TEXT'); // null: everyone posts; JSON [user ids]: only them
if (!hasColumn('messages', 'parent_id')) db.exec('ALTER TABLE messages ADD COLUMN parent_id TEXT'); // a reply in this message's thread
if (!hasColumn('messages', 'echo')) db.exec('ALTER TABLE messages ADD COLUMN echo TEXT'); // JSON { reply_id, parent_id }: a thread reply also sent to the conversation
db.exec('CREATE INDEX IF NOT EXISTS messages_parent ON messages(parent_id, created_at)');
if (!hasColumn('users', 'org_id')) db.exec('ALTER TABLE users ADD COLUMN org_id TEXT REFERENCES orgs(id) ON DELETE CASCADE');
if (!hasColumn('users', 'is_super')) db.exec('ALTER TABLE users ADD COLUMN is_super INTEGER NOT NULL DEFAULT 0');
// Someone suspended (they left): a colleague a copy of the mail still arriving for them goes to (their own mailbox keeps it too).
if (!hasColumn('users', 'left_mail_to')) db.exec('ALTER TABLE users ADD COLUMN left_mail_to TEXT REFERENCES users(id) ON DELETE SET NULL');
if (!hasColumn('channels', 'org_id')) db.exec('ALTER TABLE channels ADD COLUMN org_id TEXT REFERENCES orgs(id) ON DELETE CASCADE');
db.exec('CREATE INDEX IF NOT EXISTS users_org ON users(org_id)');

// ---------- email (v0.3) ----------
if (!hasColumn('users', 'mail_hash')) db.exec('ALTER TABLE users ADD COLUMN mail_hash TEXT');            // Dovecot SHA512-CRYPT
if (!hasColumn('users', 'mail_quota_mb')) db.exec('ALTER TABLE users ADD COLUMN mail_quota_mb INTEGER NOT NULL DEFAULT 0');
if (!hasColumn('domains', 'dkim_private')) db.exec('ALTER TABLE domains ADD COLUMN dkim_private TEXT');
if (!hasColumn('domains', 'catchall')) db.exec('ALTER TABLE domains ADD COLUMN catchall TEXT');   // mailbox for unknown addresses
if (!hasColumn('domains', 'dkim_public')) db.exec('ALTER TABLE domains ADD COLUMN dkim_public TEXT');   // base64 SPKI for the DNS record
if (!hasColumn('domains', 'mta_sts')) db.exec("ALTER TABLE domains ADD COLUMN mta_sts TEXT NOT NULL DEFAULT 'off'"); // off | testing | enforce (MTA-STS: senders must use TLS)
if (!hasColumn('domains', 'mta_sts_id')) db.exec('ALTER TABLE domains ADD COLUMN mta_sts_id TEXT'); // changes with the policy, so senders fetch it again
// Mail-app password: when set, mail apps (IMAP/SMTP) must use it instead of the account password.
if (!hasColumn('users', 'mail_app_hash')) db.exec('ALTER TABLE users ADD COLUMN mail_app_hash TEXT');
if (!hasColumn('users', 'mail_app_created')) db.exec('ALTER TABLE users ADD COLUMN mail_app_created INTEGER');
// Repeating events: the rule (JSON), skipped occurrences, and when the series ends (for queries).
if (!hasColumn('events', 'rrule')) db.exec('ALTER TABLE events ADD COLUMN rrule TEXT');
if (!hasColumn('events', 'exdates')) db.exec("ALTER TABLE events ADD COLUMN exdates TEXT NOT NULL DEFAULT '[]'");
if (!hasColumn('events', 'repeat_until')) db.exec('ALTER TABLE events ADD COLUMN repeat_until INTEGER');
// Company setting: everyone must use two-step verification for web sign-in.
if (!hasColumn('orgs', 'accent')) db.exec('ALTER TABLE orgs ADD COLUMN accent TEXT'); // branding: the company's colour
if (!hasColumn('orgs', 'logo')) db.exec('ALTER TABLE orgs ADD COLUMN logo TEXT'); // branding: stored logo file (in FILES_DIR)
if (!hasColumn('orgs', 'logo_mime')) db.exec('ALTER TABLE orgs ADD COLUMN logo_mime TEXT');
if (!hasColumn('orgs', 'require_2fa')) db.exec('ALTER TABLE orgs ADD COLUMN require_2fa INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS two_factor (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret TEXT NOT NULL,                  -- base32 key shared with the authenticator app
  enabled INTEGER NOT NULL DEFAULT 0,    -- 0 while being set up (not yet confirmed with a code)
  last_step INTEGER NOT NULL DEFAULT -1, -- last 30-second step used, so a code works once
  recovery TEXT NOT NULL DEFAULT '[]',   -- JSON list of sha256 hashes of unused recovery codes
  enabled_at INTEGER
)`);
// Public share links: anyone with the link can open a file or folder, without an account.
if (!hasColumn('files', 'trashed_at')) { db.exec('ALTER TABLE files ADD COLUMN trashed_at INTEGER'); db.exec('UPDATE files SET trashed_at = updated_at WHERE trashed = 1'); } // when it went in the trash
if (!hasColumn('orgs', 'trash_days')) db.exec('ALTER TABLE orgs ADD COLUMN trash_days INTEGER NOT NULL DEFAULT 30'); // Drive trash empties itself after this many days (0: never)
if (!hasColumn('orgs', 'allow_links')) db.exec('ALTER TABLE orgs ADD COLUMN allow_links INTEGER NOT NULL DEFAULT 1');
// Company rules for links: they must expire within link_max_days (empty: no limit), and have a password (link_password).
if (!hasColumn('orgs', 'link_max_days')) db.exec('ALTER TABLE orgs ADD COLUMN link_max_days INTEGER');
// Shares with people at other companies end after this many days (empty: no limit).
if (!hasColumn('orgs', 'external_share_days')) db.exec('ALTER TABLE orgs ADD COLUMN external_share_days INTEGER');
if (!hasColumn('orgs', 'link_password')) db.exec('ALTER TABLE orgs ADD COLUMN link_password INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,            -- the secret part of the link
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,                    -- null: never
  password_hash TEXT,                    -- null: no password
  opens INTEGER NOT NULL DEFAULT 0,
  last_opened INTEGER
)`);
db.exec('CREATE INDEX IF NOT EXISTS share_links_file ON share_links(file_id)');
if (!hasColumn('share_links', 'mode')) db.exec("ALTER TABLE share_links ADD COLUMN mode TEXT NOT NULL DEFAULT 'view'"); // view, or upload (a file request: people send files into the folder)
// A file request's limits: kinds of file it takes ('pdf,pictures', or null for any), MB per file, a note for senders.
for (const [c, t] of [['req_accept', 'TEXT'], ['req_max_mb', 'INTEGER'], ['req_note', 'TEXT']]) if (!hasColumn('share_links', c)) db.exec(`ALTER TABLE share_links ADD COLUMN ${c} ${t}`);
// A shared file's or folder's own Chat channel (Chat with people who have access), once made.
if (!hasColumn('files', 'chat_channel_id')) db.exec('ALTER TABLE files ADD COLUMN chat_channel_id TEXT');

// When the owner was told a link expires within a day (cleared when its expiry changes).
if (!hasColumn('share_links', 'warned_at')) db.exec('ALTER TABLE share_links ADD COLUMN warned_at INTEGER');
// Tell the owner when the link is opened (notify_open), at most once an hour (notified_at: the last time).
if (!hasColumn('share_links', 'notify_open')) db.exec('ALTER TABLE share_links ADD COLUMN notify_open INTEGER NOT NULL DEFAULT 0');
if (!hasColumn('share_links', 'notified_at')) db.exec('ALTER TABLE share_links ADD COLUMN notified_at INTEGER');
// Phone sync (CalDAV/CardDAV): the file name and UID a phone gave an event or contact, and the parts
// of a contact card Workspace doesn't show (addresses, birthdays, more numbers), kept as they came.
if (!hasColumn('events', 'dav_name')) db.exec('ALTER TABLE events ADD COLUMN dav_name TEXT');
if (!hasColumn('events', 'ical_uid')) db.exec('ALTER TABLE events ADD COLUMN ical_uid TEXT');
// One occurrence of a repeating event changed on its own: a one-off event linked to its series,
// standing in for the occurrence that started at recur_id (which the series skips).
if (!hasColumn('events', 'recur_parent')) db.exec('ALTER TABLE events ADD COLUMN recur_parent TEXT');
if (!hasColumn('events', 'recur_id')) db.exec('ALTER TABLE events ADD COLUMN recur_id INTEGER');
if (!hasColumn('contacts', 'dav_name')) db.exec('ALTER TABLE contacts ADD COLUMN dav_name TEXT');
if (!hasColumn('contacts', 'vcard_uid')) db.exec('ALTER TABLE contacts ADD COLUMN vcard_uid TEXT');
if (!hasColumn('contacts', 'vcard_extra')) db.exec('ALTER TABLE contacts ADD COLUMN vcard_extra TEXT');
if (!hasColumn('contacts', 'more_emails')) db.exec('ALTER TABLE contacts ADD COLUMN more_emails TEXT'); // other addresses: JSON [{ type, value }] (contactmore.js)
if (!hasColumn('contacts', 'more_phones')) db.exec('ALTER TABLE contacts ADD COLUMN more_phones TEXT'); // other numbers
for (const col of ['title', 'address', 'website']) if (!hasColumn('contacts', col)) db.exec(`ALTER TABLE contacts ADD COLUMN ${col} TEXT`); // job title, postal address, web page
if (!hasColumn('contacts', 'birthday')) db.exec('ALTER TABLE contacts ADD COLUMN birthday TEXT'); // YYYY-MM-DD, or --MM-DD without the year
// Where each mailbox lives on the mail server. Null: the usual /var/vmail/<domain>/<name>. A renamed
// person keeps their mailbox where it was; a mailbox left by someone deleted or renamed is never
// handed to a new person who later gets that address.
// Your status for colleagues ("🌴 On leave"), cleared by itself at status_until (ms; null: kept).
// Notifications paused ("do not disturb") until paused_until (ms).
// When the account was last used (any signed-in device; written at most every 5 minutes).
if (!hasColumn('users', 'last_active')) db.exec('ALTER TABLE users ADD COLUMN last_active INTEGER');
for (const [col, type] of [['status_emoji', 'TEXT'], ['status_text', 'TEXT'], ['status_until', 'INTEGER'], ['paused_until', 'INTEGER']]) if (!hasColumn('users', col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
if (!hasColumn('users', 'mail_home')) db.exec('ALTER TABLE users ADD COLUMN mail_home TEXT');
db.exec('CREATE TABLE IF NOT EXISTS retired_mail_homes (path TEXT PRIMARY KEY, retired_at INTEGER NOT NULL)');
// Earlier versions of files: replaced uploads, and Docs/Sheets as they were before each editing session.
db.exec(`CREATE TABLE IF NOT EXISTS file_versions (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,     -- the file's version number then
  name TEXT NOT NULL,           -- its name then
  saved_at INTEGER NOT NULL,    -- when that version was made
  saved_by TEXT,                -- who made it
  size INTEGER NOT NULL,
  mime TEXT,
  storage TEXT,                 -- uploaded files: the stored bytes
  content TEXT                  -- Docs and Sheets: the JSON content
)`);
db.exec('CREATE INDEX IF NOT EXISTS file_versions_file ON file_versions(file_id, saved_at)');
if (!db.prepare('PRAGMA table_info(file_versions)').all().some((c) => c.name === 'label')) db.exec('ALTER TABLE file_versions ADD COLUMN label TEXT'); // a name given to a version: kept however many come after
// Signed-in devices: when, from what browser/address, and last activity of each session.
if (!hasColumn('sessions', 'created_at')) db.exec('ALTER TABLE sessions ADD COLUMN created_at INTEGER');
if (!hasColumn('sessions', 'last_seen')) db.exec('ALTER TABLE sessions ADD COLUMN last_seen INTEGER');
if (!hasColumn('sessions', 'user_agent')) db.exec('ALTER TABLE sessions ADD COLUMN user_agent TEXT');
if (!hasColumn('sessions', 'ip')) db.exec('ALTER TABLE sessions ADD COLUMN ip TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS aliases (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  address TEXT NOT NULL UNIQUE COLLATE NOCASE,
  targets TEXT NOT NULL,              -- comma-separated addresses (internal or external)
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vacations (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  start_date TEXT,                    -- YYYY-MM-DD, inclusive (mail server time zone)
  end_date TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_rules (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  rules TEXT NOT NULL,                -- JSON: ordered list, see mail/sieve.js
  updated_at INTEGER NOT NULL
);
-- Muted conversations: replies that name one of these Message-IDs skip the Inbox (see mail/sieve.js).
CREATE TABLE IF NOT EXISTS mail_muted (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL DEFAULT '',
  ids TEXT NOT NULL,                  -- JSON list of "<message@id>"
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mail_muted_user ON mail_muted(user_id);
-- Folders you moved mail to lately (your own folders, not Inbox/Archive/Junk/Trash picked by name): offered first in Move to.
CREATE TABLE IF NOT EXISTS mail_move_recent (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, path)
);
CREATE TABLE IF NOT EXISTS mail_signatures (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  html TEXT NOT NULL DEFAULT '',
  on_new INTEGER NOT NULL DEFAULT 1,
  on_reply INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
-- One signature per sending address (own address and each alias the user belongs to).
CREATE TABLE IF NOT EXISTS identity_signatures (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address TEXT NOT NULL COLLATE NOCASE,
  html TEXT NOT NULL DEFAULT '',
  on_new INTEGER NOT NULL DEFAULT 1,
  on_reply INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, address)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// Move users who predate companies into a default company with a placeholder domain.
if (db.prepare('SELECT 1 FROM users WHERE org_id IS NULL').get()) {
  tx(() => {
    const orgId = crypto.randomUUID();
    const domain = 'workspace.local';
    db.prepare('INSERT INTO orgs (id, name, created_at) VALUES (?, ?, ?)').run(orgId, 'My company', Date.now());
    db.prepare('INSERT OR IGNORE INTO domains (name, org_id, created_at) VALUES (?, ?, ?)').run(domain, orgId, Date.now());
    for (const u of db.prepare('SELECT id, username FROM users WHERE org_id IS NULL').all()) {
      const address = u.username.includes('@') ? u.username : `${u.username}@${domain}`;
      db.prepare('UPDATE users SET org_id = ?, username = ? WHERE id = ?').run(orgId, address, u.id);
    }
    // The first admin becomes the platform owner.
    const first = db.prepare('SELECT id FROM users WHERE is_admin = 1 ORDER BY created_at LIMIT 1').get();
    if (first && !db.prepare('SELECT 1 FROM users WHERE is_super = 1').get()) db.prepare('UPDATE users SET is_super = 1 WHERE id = ?').run(first.id);
    db.prepare("UPDATE channels SET org_id = ? WHERE org_id IS NULL AND dm_key IS NULL").run(orgId);
  });
}

// v0.7 signatures (one per user) become the signature of the user's own address.
db.exec(`INSERT OR IGNORE INTO identity_signatures (user_id, address, html, on_new, on_reply, updated_at)
         SELECT s.user_id, u.username, s.html, s.on_new, s.on_reply, s.updated_at
         FROM mail_signatures s JOIN users u ON u.id = s.user_id`);
db.exec('DELETE FROM mail_signatures');

// Calendars of your own besides your main one (Personal, a project…): events can be put in one.
db.exec(`CREATE TABLE IF NOT EXISTS user_calendars (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
)`);
if (!hasColumn('events', 'calendar_id')) db.exec('ALTER TABLE events ADD COLUMN calendar_id TEXT');
// A calendar of your own shared with colleagues: they see its events, or can also change them.
db.exec(`CREATE TABLE IF NOT EXISTS user_calendar_shares (
  calendar_id TEXT NOT NULL REFERENCES user_calendars(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_edit INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (calendar_id, user_id)
)`);
// Data protection rules: what may not leave the company by email (dlp.js).
db.exec(`CREATE TABLE IF NOT EXISTS dlp_rules (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  detector TEXT NOT NULL,
  words TEXT,
  pattern TEXT,
  action TEXT NOT NULL DEFAULT 'warn',
  scope TEXT NOT NULL DEFAULT 'outside',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
)`);
// More on a contact: dates besides the birthday and fields of your own (contactfields.js).
if (!hasColumn('contacts', 'dates')) db.exec('ALTER TABLE contacts ADD COLUMN dates TEXT');
if (!hasColumn('contacts', 'custom_fields')) db.exec('ALTER TABLE contacts ADD COLUMN custom_fields TEXT');
if (!hasColumn('contacts', 'related')) db.exec('ALTER TABLE contacts ADD COLUMN related TEXT'); // related people: JSON [{ label, name }] (contactfields.js)
