import { weeklyCheckupNotice } from './checkup.js';
import { autoPracticeTick } from './phishpractice.js';
import { warnExpiringLinks } from './routes/links.js';
import { sendDueFormReminders } from './routes/forms.js';
import { sendDateReminders } from './contactreminders.js';
import http from 'node:http';
import { createApp } from './app.js';
import { attachHub } from './hub.js';
import { db, q, DATA_DIR, restored } from './db.js';
import { audit } from './audit.js';
import { notify, wakeSnoozed, purgeRemoved } from './notifications.js';
import { scheduleBackups } from './backup.js';
import { scheduleGoogleNightly } from './migrate/googledomain.js';
import { scheduleHealthChecks } from './health.js';
import { scheduleAnnouncementStarts } from './routes/announcements.js';
import { scheduleTidy } from './mail/tidy.js';
import { scheduleFullChecks } from './mail/storage.js';
import { mailEnabled } from './mail/config.js';
import { startPolicyServer } from './security/policyServer.js';
import { startMailNotifications } from './mail/notify.js';
import { startRsvpWatcher } from './mail/rsvp.js';
import { saveAll as saveOpenDocuments } from './collab.js';
import { purge as purgeAuthLog } from './security/guard.js';
import { startIndexer } from './search.js';
import { startScheduledSending } from './routes/webmail.js';
import { startChatScheduler } from './routes/chat.js';
import { startNotesScheduler } from './routes/notes.js';
import { startShareExpiry } from './shareexpiry.js';
import { startApprovalNudges } from './routes/approvals.js';
import { startSignatureNudges } from './routes/signatures.js';
import { purgeAudit } from './audit.js';
import { emptyOldTrash, sendAutoReminders } from './routes/files.js';
import { purgeOldChat } from './routes/chat.js';
import { notifyDueTouches, meetingsCountAsTouch } from './routes/contacts.js';
import { releaseNoShows, askCheckIns } from './routes/rooms.js';
import { refreshDueFeeds } from './calfeeds.js';
import { sendDueDigests } from './digest.js';
import { sendBookingReminders } from './routes/booking.js';
import { sendDueReminderPushes, sendTaskPushes, sendDueReminderEmails } from './pushreminders.js';
import { sendChatEmails } from './chatmail.js';

const port = Number(process.env.PORT || 8080);
const app = createApp();
const server = http.createServer(app);
server.requestTimeout = 0; // large uploads can take a long time
attachHub(server);

// Housekeeping: purge expired sessions hourly; snapshot the database daily.
setInterval(() => q('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()), 3600e3).unref();
scheduleFullChecks(); // Mail: tell people when their mailbox is nearly full
scheduleTidy(); // Mail: old Updates to Archive, daily, for those who want it
scheduleAnnouncementStarts(); // a scheduled announcement shows up in open Workspace tabs when it starts
scheduleHealthChecks(); // the platform owners hear about problems (disk, snapshots, mail, certificate)
scheduleBackups();
scheduleGoogleNightly(); // a move from Google kept in step every night, for companies that asked
// Just put a snapshot back (Admin → System): say so in the activity log and to the platform owners.
if (restored) {
  audit(null, 'backup.restore', { target: restored.name, details: { kept: restored.kept, by: restored.by?.name || null }, org: null, actor: null });
  notify(q('SELECT id FROM users WHERE is_super = 1 AND disabled = 0').all().map((u) => u.id), { kind: 'system', title: `The database was restored from ${restored.name}`,
    body: `As asked by ${restored.by?.name || 'a platform owner'}. The database as it was is kept as ${restored.kept}.`, link: '/admin?tab=system', actor: null });
}
setInterval(() => purgeAuthLog(), 3600e3).unref();
setInterval(() => { try { sendDateReminders(); } catch (e) { console.error('[contacts] dates:', e.message); } }, 10 * 60e3).unref(); // birthday and date reminders, each morning
setInterval(() => { try { meetingsCountAsTouch(); notifyDueTouches(); } catch (e) { console.error('[contacts] keep in touch:', e.message); } }, 3600e3).unref(); // contacts due to be in touch with
setInterval(() => { try { askCheckIns(); releaseNoShows(); } catch (e) { console.error('[rooms] check-in:', e.message); } }, 60e3).unref(); // rooms nobody checked in to go back
setInterval(() => purgeAudit(), 6 * 3600e3).unref();
setInterval(() => { try { wakeSnoozed(); purgeRemoved(); } catch (e) { console.error('[notifications] snoozed:', e.message); } }, 60e3).unref(); // snoozed notifications whose time has come // activity older than AUDIT_DAYS
setInterval(() => { if (mailEnabled()) autoPracticeTick().catch((e) => console.error('[practice]', e.message)); }, 6 * 3600e3).unref(); // automatic phishing practice rounds
setInterval(() => weeklyCheckupNotice().catch((e) => console.error('[checkup]', e.message)), 6 * 3600e3).unref(); // admins told weekly of what the security checkup finds
setInterval(() => emptyOldTrash(), 3600e3).unref(); // Drive: trash older than each company keeps it
setTimeout(() => emptyOldTrash(), 60e3).unref();
setInterval(() => { try { sendAutoReminders(); } catch (e) { console.error('[drive] reminders:', e.message); } }, Number(process.env.DRIVE_REMINDERS_EVERY_MS) || 3600e3).unref(); // Drive: "remind them after three days"
setInterval(() => { try { purgeOldChat(); } catch (e) { console.error('[chat] keeping:', e.message); } }, 3600e3).unref(); // Chat: messages older than each company keeps them
setTimeout(() => { try { purgeOldChat(); } catch {} }, 90e3).unref();
setInterval(() => sendChatEmails().catch((e) => console.error('[chat] email:', e.message)), 5 * 60e3).unref(); // unread mentions and direct messages
setInterval(() => sendDueDigests().catch((e) => console.error('[digest]', e.message)), 5 * 60e3).unref(); // morning summaries
setInterval(() => sendDueReminderPushes().then(() => sendTaskPushes()).then(() => sendDueReminderEmails()).catch((e) => console.error('[push] reminders:', e.message)), 60e3).unref(); // calendar and task reminders on devices
setInterval(() => sendDueFormReminders().catch((e) => console.error('[forms] reminders:', e.message)), 10 * 60e3).unref(); // forms that close within a day
setInterval(() => { try { warnExpiringLinks(); } catch (e) { console.error('[links] expiring:', e.message); } }, 10 * 60e3).unref(); // share links that end within a day
setInterval(() => sendBookingReminders().catch((e) => console.error('[booking] reminders:', e.message)), 10 * 60e3).unref(); // visitors, the day before
setInterval(() => refreshDueFeeds().catch((e) => console.error('[calendar] feeds:', e.message)), 15 * 60e3).unref(); // subscribed calendars, every few hours each
if (mailEnabled()) { startPolicyServer(); startMailNotifications(); startRsvpWatcher(); }

startIndexer(); // search inside files: indexes what changed, in the background
startScheduledSending(); // mail scheduled for later
startChatScheduler(); // chat messages scheduled for later
startNotesScheduler(); // note reminders
startShareExpiry(); // shares that end by themselves
startApprovalNudges(); // approvals whose needed-by day has come
startSignatureNudges(); // and signature requests
server.listen(port, () => console.log(`NAS Workspace listening on :${port} (data: ${DATA_DIR})`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { saveOpenDocuments(); } catch (e) { console.error(e); } // documents being co-edited right now
    server.close();
    db.close();
    process.exit(0);
  });
}
