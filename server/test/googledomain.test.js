import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

// A stand-in for Google: the token endpoint (checks the signed request) and the Admin SDK's list of users, in two pages.
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
const asked = [], driveReads = [], commentReads = [];
const photoAsks = [];
let contactsAsked = 0, rootsAsked = 0; // (how often Kim's contacts and the top of her Drive were listed)
let videoAsked = 0; // (how often Bo's big file was downloaded)
let dirPages = 0; // (how many pages of Google's list of people were asked for)
let bigDrives = false; // (Bo's Drive at Google holds more than his storage here)
let editedAgain = false; // (Ana's plan changed at Google once more, to something bigger than her storage here)
let editBroken = false; // (Google won't give the newer copy of Ana's plan, for one run)
let brokenAtGoogle = true; // (one of Bo's files can't be downloaded at first)
const SOON = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10), SOON_END = new Date(Date.now() + 8 * 864e5).toISOString().slice(0, 10);
let forwardingOn = false, planName = null, labelGrew = false, refusedScopes = null, labelsReadable = true, kimFilters = {}, delegated = true, dataAllowed = true, mailAllowed = true, chatAllowed = true, chatOn = true, formsAllowed = true, groupsOn = true, moreAtGoogle = false, keepAllowed = true, editedAtGoogle = false, aclReadable = true, emptied = false;
const USERS = [
  { id: '101', primaryEmail: 'Kim@acme.com', recoveryEmail: 'kim@acme.com', name: { fullName: 'Kim Park' }, organizations: [{ title: 'Buyer', department: 'Purchasing', primary: true }], phones: [{ value: '020 7946 0001', type: 'mobile' }, { value: '+44 20 7946 0002', type: 'work' }], relations: [{ type: 'assistant', value: 'ana@acme.com' }, { type: 'manager', value: 'Bo@acme.com' }], aliases: ['Kim.Park@acme.com', 'bo@acme.com', 'kp@other.example', 'buying@acme.com'], nonEditableAliases: ['kim@acme.co.uk'] },
  { id: '102', primaryEmail: 'bo@acme.com', recoveryEmail: 'Bo.Lind@home.example', name: { givenName: 'Bo', familyName: 'Lind' }, isAdmin: true },
  { id: '103', primaryEmail: 'ana@acme.com', name: { fullName: 'Ana at Google' }, isAdmin: true, organizations: [{ title: 'Director', department: 'Management' }], phones: [{ value: 'ext. 12', type: 'work' }] },
  { primaryEmail: 'gone@acme.com', name: { fullName: 'Gone Away' }, suspended: true, relations: [{ type: 'manager', value: 'ana@acme.com' }] },
  { primaryEmail: 'cy@other.example', name: { fullName: 'Cy Elsewhere' } },
  { primaryEmail: '=cmd@acme.com', name: { fullName: '=HYPERLINK("x")' } },
];
const google = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/token') {
      const p = new URLSearchParams(body);
      const [h, c, s] = String(p.get('assertion')).split('.');
      const claims = JSON.parse(Buffer.from(c, 'base64url'));
      asked.push({ grant: p.get('grant_type'), claims, signed: crypto.verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url')) });
      const forData = /calendar\.readonly/.test(claims.scope);
      if (!delegated || (refusedScopes && refusedScopes.test(claims.scope)) || (forData && !dataAllowed) || (claims.scope === 'https://mail.google.com/' && !mailAllowed) || (/chat\.spaces/.test(claims.scope) && !chatAllowed) || (/forms\.body/.test(claims.scope) && !formsAllowed) || (/keep\.readonly/.test(claims.scope) && !keepAllowed)) return send(401, { error: 'unauthorized_client', error_description: 'Client is unauthorized to retrieve access tokens using this method' });
      if (forData && claims.sub === 'lou@acme.com') return send(400, { error: 'invalid_grant', error_description: 'Invalid email or User ID' }); // not at Google
      return send(200, { access_token: `tok:${claims.sub}`, expires_in: 3600 });
    }
    if (url.pathname === '/admin/directory/v1/users') {
      dirPages++;
      if (req.headers.authorization !== 'Bearer tok:ana@acme.com') return send(401, { error: { message: 'no token' } });
      const second = url.searchParams.get('pageToken') === 'p2';
      return send(200, second ? { users: USERS.slice(3) } : { users: USERS.slice(0, 3), nextPageToken: 'p2' });
    }
    // Kim has a profile photo at Google (the others have none).
    if (decodeURIComponent(url.pathname) === '/admin/directory/v1/users/kim@acme.com/photos/thumbnail') return send(200, { mimeType: 'image/jpeg', photoData: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 0xfb, 0xff]).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '*') });
    // The domain's groups, for the administrator: one with Kim, Bo, Ana, a client and a group inside it.
    if (url.pathname === '/admin/directory/v1/groups') return groupsOn ? send(200, { groups: [{ id: 'g1', email: 'All@acme.com', name: 'Everyone', description: 'All staff' }] }) : send(403, { error: { message: 'Not Authorized to access this resource/api' } });
    if (url.pathname === '/admin/directory/v1/groups/g1/members') return send(200, { members: [{ email: 'Kim@acme.com', type: 'USER' }, { email: 'bo@acme.com', type: 'USER' }, { email: 'ana@acme.com', type: 'USER' }, { email: 'client@elsewhere.example', type: 'USER' }, { email: 'sub@acme.com', type: 'GROUP' }] });
    // Each person's own things, read as them.
    const me = String(req.headers.authorization || '').replace('Bearer tok:', '');
    // (emptied: everyone's calendars and Drives, and the shared drive, have nothing in them any more)
    if (emptied && (/\/calendars\/[^/]+\/events$/.test(url.pathname) || (url.pathname === '/drive/v3/files' && !/google-apps\.form/.test(url.searchParams.get('q') || '')))) return send(200, { items: [], files: [] });
    if (url.pathname === '/calendar/v3/users/me/settings') return send(200, { items: me === 'kim@acme.com' ? [{ id: 'weekStart', value: '1' }, { id: 'hideWeekends', value: 'true' }, { id: 'defaultEventLength', value: '30' }, { id: 'showDeclinedEvents', value: 'false' }, { id: 'locale', value: 'en_GB' }] : me === 'bo@acme.com' ? [{ id: 'weekStart', value: '6' }, { id: 'defaultEventLength', value: '25' }] : [] });
    if (url.pathname === '/calendar/v3/users/me/calendarList') return send(200, { items: [{ id: 'main', summary: me, primary: true, ...(me === 'kim@acme.com' && { defaultReminders: [{ method: 'popup', minutes: 15 }, { method: 'email', minutes: 60 }] }) }, ...(me === 'kim@acme.com' ? [{ id: 'team', summary: 'Team rota', backgroundColor: '#AB8B00' }] : [])] });
    // Kim's Team rota: shared with Bo (to change it), Ana (to see it), the Everyone group, a client, and Lou for free/busy only.
    if (url.pathname === '/calendar/v3/calendars/team/events') return send(200, { items: editedAtGoogle ? [] : [{ id: 'rota1', summary: 'On call: Bo', start: { date: '2026-12-07' }, end: { date: '2026-12-08' }, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'] },
      // (it repeats for three weeks: the second week was moved a day and is Kim's, the third was deleted)
      { id: 'rota1_20261214', recurringEventId: 'rota1', originalStartTime: { date: '2026-12-14' }, summary: 'On call: Kim', start: { date: '2026-12-15' }, end: { date: '2026-12-16' } },
      { id: 'rota1_20261221', recurringEventId: 'rota1', originalStartTime: { date: '2026-12-21' }, status: 'cancelled' }] });
    if (/^\/calendar\/v3\/calendars\/[^/]+\/acl$/.test(url.pathname) && !aclReadable) return send(403, { error: { message: 'Request had insufficient authentication scopes.' } });
    if (url.pathname === '/calendar/v3/calendars/primary/acl') return send(200, { items: [] });
    if (url.pathname === '/calendar/v3/calendars/team/acl') return send(200, { items: [{ scope: { type: 'user', value: 'kim@acme.com' }, role: 'owner' }, { scope: { type: 'user', value: 'Bo@acme.com' }, role: 'writer' }, { scope: { type: 'user', value: 'ana@acme.com' }, role: 'reader' },
      { scope: { type: 'group', value: 'all@acme.com' }, role: 'reader' }, { scope: { type: 'user', value: 'client@elsewhere.example' }, role: 'reader' }, { scope: { type: 'user', value: 'lou@acme.com' }, role: 'freeBusyReader' }, { scope: { type: 'default' }, role: 'reader' }, { scope: { type: 'domain', value: 'acme.com' }, role: 'reader' }] });
    if (url.pathname === '/calendar/v3/calendars/main/events') return send(200, { items: [editedAtGoogle ? { id: `e-${me}`, summary: `Review for ${me}`, location: 'Room 4', visibility: 'private', colorId: '2', transparency: 'transparent', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 20 }] }, updated: '2025-06-01T00:00:00Z', start: { dateTime: '2026-12-04T14:00:00Z' }, end: { dateTime: '2026-12-04T15:00:00Z' },
      // (Ana's meeting moved to the Boardroom, and its guests changed too: Kim said yes, Bo was taken off, the client said no, and a partner was invited)
      ...(me === 'ana@acme.com' && { organizer: { email: me, self: true }, attendees: [{ email: 'board@resource.calendar.google.com', resource: true, responseStatus: 'accepted' }, { email: 'kim@acme.com', responseStatus: 'accepted' }, { email: 'client@elsewhere.example', responseStatus: 'declined' }, { email: 'New@partner.example', responseStatus: 'tentative' }, { email: me, self: true, responseStatus: 'accepted' }] }) }
      // (Ana's is in Room 4, which she booked; Kim was invited to one of Bo's in the Boardroom: his to book, not hers)
      : { id: `e-${me}`, summary: `Review for ${me}`, updated: '2025-01-01T00:00:00Z', attachments: [{ fileId: 'f1', title: 'Plan', fileUrl: 'https://docs.google.com/document/d/f1/edit' }, { fileId: 'gone', title: 'Not brought' }], start: { dateTime: '2026-12-03T09:00:00Z' }, end: { dateTime: '2026-12-03T10:00:00Z' },
        ...(me === 'ana@acme.com' && { colorId: '11', organizer: { email: me, self: true }, attendees: [{ email: 'Room4@resource.calendar.google.com', resource: true, responseStatus: 'accepted' }, { email: 'board@resource.calendar.google.com', resource: true, responseStatus: 'declined' }, { email: 'kim@acme.com' }, { email: 'Bo@acme.com', responseStatus: 'declined' }, { email: 'client@elsewhere.example', responseStatus: 'accepted' }, { email: me, self: true, responseStatus: 'accepted' }] }),
        ...(me === 'kim@acme.com' && { organizer: { email: 'bo@acme.com' }, attendees: [{ email: 'board@resource.calendar.google.com', resource: true, responseStatus: 'accepted' }] }) },
      // The weekly sync is Bo's, with Ana as a guest who said yes: at Google each has a copy of it.
      ...(me === 'bo@acme.com' || me === 'ana@acme.com' ? [{ id: `sync-${me}`, iCalUID: 'sync@google.com', summary: 'Weekly sync', start: { dateTime: '2026-12-05T09:00:00Z' }, end: { dateTime: '2026-12-05T09:30:00Z' },
        organizer: { email: 'bo@acme.com', ...(me === 'bo@acme.com' && { self: true }) }, attendees: [{ email: 'bo@acme.com', responseStatus: 'accepted', ...(me === 'bo@acme.com' && { self: true }) }, { email: 'ana@acme.com', responseStatus: 'accepted', ...(me === 'ana@acme.com' && { self: true }) }] }] : []),
      // Ana is out of office for two days; her calendar also shows where she works and a contact's birthday.
      ...(me === 'ana@acme.com' ? [{ id: 'ooo-ana', eventType: 'outOfOffice', summary: 'Out of office', start: { dateTime: '2026-12-21T00:00:00Z' }, end: { dateTime: '2026-12-23T00:00:00Z' } },
        { id: 'wl-ana', eventType: 'workingLocation', workingLocationProperties: { type: 'homeOffice' }, summary: 'Home', start: { date: '2026-12-08' }, end: { date: '2026-12-09' }, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU,TH'] }, { id: 'wl-ana2', eventType: 'workingLocation', workingLocationProperties: { type: 'officeLocation', officeLocation: { label: 'Leeds office' } }, summary: 'Leeds office', start: { date: SOON }, end: { date: SOON_END } }, { id: 'bd-ana', eventType: 'birthday', summary: 'Sam’s birthday', start: { date: '2026-12-09' }, end: { date: '2026-12-10' }, recurrence: ['RRULE:FREQ=YEARLY'] }] : [])] });
    // (Kim keeps her supplier under a label, Suppliers, and starred; a second supplier joins the label later)
    if (url.pathname === '/v1/people/me/connections' && me === 'kim@acme.com') contactsAsked += 1;
    if (url.pathname === '/drive/v3/files' && me === 'kim@acme.com' && !url.searchParams.get('driveId') && String(url.searchParams.get('q')).startsWith("'root'")) rootsAsked += 1;
    if (url.pathname === '/v1/people/me/connections') return send(200, { connections: [{ resourceName: 'people/1', names: [{ displayName: `Supplier of ${me}` }], emailAddresses: [{ value: 'supplier@example.com' }], photos: [me === 'kim@acme.com' ? { url: `${G}/photo/p1` } : { url: `${G}/photo/letter`, default: true }], ...(editedAtGoogle && { phoneNumbers: [{ value: '+1 555 0100', type: 'work' }] }),
      ...(me === 'kim@acme.com' && { memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/sup' } }, { contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } }] }) },
    ...(labelGrew && me === 'kim@acme.com' ? [{ resourceName: 'people/2', names: [{ displayName: 'Parts Co' }], emailAddresses: [{ value: 'Parts@example.com' }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/sup' } }] }] : [])] });
    if (url.pathname === '/v1/otherContacts') return send(200, me === 'kim@acme.com' ? { otherContacts: [{ names: [{ displayName: 'Dana Dealer' }], emailAddresses: [{ value: 'Dana@dealer.example' }] }, { emailAddresses: [{ value: 'bo@acme.com' }] }, { emailAddresses: [{ value: 'supplier@example.com' }] }, { emailAddresses: [{ value: 'kim@acme.com' }] }, { names: [{ displayName: 'No address' }] }] } : {});
    if (url.pathname === '/v1/contactGroups') return me === 'bo@acme.com' ? send(403, { error: { message: 'no' } }) : send(200, { contactGroups: me === 'kim@acme.com' ? [{ resourceName: 'contactGroups/sup', name: 'Suppliers', groupType: 'USER_CONTACT_GROUP' }, { resourceName: 'contactGroups/starred', name: 'starred', groupType: 'SYSTEM_CONTACT_GROUP' }, { resourceName: 'contactGroups/none', name: 'Nobody yet', groupType: 'USER_CONTACT_GROUP' }] : [] });
    // The domain's shared drives: listed and their members read as the administrator, their files as a member.
    if (/^\/drive\/v3\/files\/[^/]+\/comments$/.test(url.pathname)) {
      const id = url.pathname.split('/')[4];
      commentReads.push([me, id]);
      if (id === 'sf') return send(200, { comments: [
        { content: 'Is the budget final?', createdTime: '2025-03-01T10:00:00Z', resolved: true, author: { displayName: 'Bo Lind' }, quotedFileContent: { value: 'brief' },
          replies: [{ content: 'Yes, signed off.', createdTime: '2025-03-02T09:00:00Z', author: { displayName: 'Kim Park', me: me === 'kim@acme.com' } }, { content: '', action: 'resolve', createdTime: '2025-03-02T09:01:00Z', author: { displayName: 'Kim Park' } }] },
        { content: 'Looks good from our side', createdTime: '2025-03-05T10:00:00Z', author: { displayName: 'Chris Client' } },
        { content: 'gone', deleted: true, createdTime: '2025-03-06T10:00:00Z', author: { displayName: 'Bo Lind' } }] });
      return send(403, { error: { message: 'no comments here' } });
    }
    // Google Keep: Kim has a text note and a checklist (with an item under an item); one in the bin isn't given.
    // Gmail signatures: Kim has one for her own address (with a script in it) and one for an alias of hers.
    if (url.pathname === '/gmail/v1/users/me/settings/sendAs') return send(200, me === 'kim@acme.com' ? { sendAs: [{ sendAsEmail: 'Kim@acme.com', isPrimary: true, signature: '<div>Kim Park<br><b>Buyer</b><script>alert(1)</script></div>' }, { sendAsEmail: 'kim.park@acme.com', signature: '<i>Kim, purchasing</i>' }, { sendAsEmail: 'kp@other.example', signature: '' }] } : { sendAs: [{ sendAsEmail: me, isPrimary: true, signature: '' }] });
    // Gmail's vacation responder: Bo's is on until the end of 2099 (written as HTML only); Ana's ended long ago; Kim's is off.
    // (Kim's mail is forwarded to an archive address, her own copy archived; Bo's to an address outside the company)
    if (url.pathname === '/gmail/v1/users/me/settings/autoForwarding') return send(200, me === 'kim@acme.com' ? { enabled: true, emailAddress: 'Records@acme.com', disposition: 'archive' } : me === 'bo@acme.com' ? { enabled: forwardingOn, emailAddress: 'bo@home.example', disposition: 'markRead' } : { enabled: false });
    // (Ana lets Kim read and answer her mail; someone outside the company too, and one who hasn't accepted yet)
    if (url.pathname === '/gmail/v1/users/me/settings/delegates') return send(200, me === 'ana@acme.com' ? { delegates: [{ delegateEmail: 'Kim@acme.com', verificationStatus: 'accepted' }, { delegateEmail: 'pa@elsewhere.example', verificationStatus: 'accepted' }, { delegateEmail: 'bo@acme.com', verificationStatus: 'pending' }] } : {});
    if (url.pathname === '/gmail/v1/users/me/settings/vacation') return send(200, me === 'bo@acme.com' ? { enableAutoReply: true, responseSubject: 'Away until spring', responseBodyHtml: '<div>I am away.<br>Ask <b>Kim</b> &amp; co.</div>', startTime: '1767225600000', endTime: '4102444800000' }
      : me === 'ana@acme.com' ? { enableAutoReply: true, responseSubject: 'Old', responseBodyPlainText: 'Back in 2020', endTime: '1577836800000' } : { enableAutoReply: false, responseBodyPlainText: 'Not on' });
    // Gmail filters: Ana has two that can be said here and one that can't; her labels can be read.
    if (url.pathname === '/gmail/v1/users/me/settings/filters') return send(200, me === 'ana@acme.com' ? { filter: [{ id: 'f1', criteria: { from: 'news@shop.example' }, action: { removeLabelIds: ['INBOX', 'UNREAD'] } }, { id: 'f2', criteria: { subject: 'Invoice' }, action: { addLabelIds: ['Label_7'], removeLabelIds: ['INBOX'] } }, { id: 'f3', criteria: { query: 'has:drive' }, action: { addLabelIds: ['STARRED'] } }] } : me === 'kim@acme.com' ? kimFilters : {});
    if (url.pathname === '/gmail/v1/users/me/labels' && !labelsReadable) return send(403, { error: { message: 'Request had insufficient authentication scopes.' } });
    if (url.pathname === '/gmail/v1/users/me/labels') return send(200, { labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }, { id: 'Label_7', name: 'Suppliers', type: 'user' }] });
    // The company's rooms at Google: one with seats, a place and equipment; one that is here already; one with no name.
    if (url.pathname === '/admin/directory/v1/customer/my_customer/resources/calendars') return send(200, { items: [
      { resourceId: 'r1', resourceName: 'Room 4', resourceEmail: 'Room4@resource.calendar.google.com', capacity: 8, buildingId: 'HQ', floorName: '2', floorSection: 'East', featureInstances: [{ feature: { name: 'Video' } }, { feature: { name: 'Whiteboard' } }] },
      { resourceId: 'r2', resourceName: 'boardroom', resourceEmail: 'board@resource.calendar.google.com', capacity: 20 }, { resourceId: 'r3', resourceName: ' ' }] });
    if (url.pathname === '/v1/notes/n2/attachments/a1') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')); }
    if (url.pathname === '/v1/notes') {
      if (url.searchParams.get('filter') !== 'trashed = false' && !url.searchParams.get('pageSize')) return send(400, { error: { message: 'bad filter' } });
      // (Kim shares her Supplier call note with Bo and a client; Keep lists it for Bo too, as one shared with him)
      const perms = [{ role: 'OWNER', email: 'kim@acme.com' }, { role: 'WRITER', email: 'Bo@acme.com' }, { role: 'WRITER', email: 'client@elsewhere.example' }];
      if (me === 'bo@acme.com') return send(200, { notes: [{ name: 'notes/n1', title: 'Supplier call', updateTime: '2025-03-01T11:00:00Z', body: { text: { text: 'Ask about lead times' } }, permissions: perms }] });
      if (me !== 'kim@acme.com') return send(200, {});
      return send(200, url.searchParams.get('pageToken') ? { notes: [{ name: 'notes/n2', attachments: [{ name: 'notes/n2/attachments/a1', mimeType: ['image/png'] }, { name: 'notes/n2/attachments/a2', mimeType: ['audio/3gpp'] }, { name: 'notes/n2/attachments/gone', mimeType: ['image/jpeg'] }], title: 'Offsite packing', createTime: '2025-03-02T10:00:00Z', updateTime: moreAtGoogle ? '2025-07-02T10:00:00Z' : '2025-03-03T10:00:00Z', body: { list: { listItems: [{ text: { text: 'Projector' }, checked: true, childListItems: [{ text: { text: 'HDMI cable' }, checked: false }] }, { text: { text: 'Name tags' } }] } } }] }
        : { notes: [{ name: 'notes/n1', permissions: perms, title: 'Supplier call', createTime: '2025-03-01T10:00:00Z', updateTime: moreAtGoogle ? '2025-07-01T11:00:00Z' : '2025-03-01T11:00:00Z', body: { text: { text: moreAtGoogle ? 'Ask about lead times\nand the discount\nCall back Friday' : 'Ask about lead times\nand the discount' } } }, { name: 'notes/n0', title: 'Old', trashed: true, body: { text: { text: 'gone' } } }], nextPageToken: 'k2' });
    }
    // Google Tasks: Kim has two lists, one empty; a task with a step under it, and a done one.
    if (url.pathname === '/tasks/v1/users/@me/lists') return send(200, { items: me === 'kim@acme.com' ? [{ id: 'L1', title: 'Purchasing' }, { id: 'L2', title: 'Empty' }] : [] });
    if (url.pathname === '/tasks/v1/lists/L1/tasks') return send(200, { items: [
      moreAtGoogle ? { id: 't1', title: 'Order paper', notes: 'A4, 10 boxes', due: '2025-07-01T00:00:00.000Z', status: 'completed', completed: '2025-07-02T10:00:00.000Z', position: '0001' } : { id: 't1', title: 'Order paper', notes: 'A4, 10 boxes', due: '2025-07-01T00:00:00.000Z', status: 'needsAction', position: '0001' },
      { id: 't2', title: 'Compare prices', parent: 't1', status: 'completed', position: '0001' },
      { id: 't3', title: 'Renew contract', status: 'completed', completed: '2025-06-20T09:00:00.000Z', position: '0002' },
      ...(moreAtGoogle ? [{ id: 't4', title: 'Book the courier', due: '2025-08-01T00:00:00.000Z', status: 'needsAction', position: '0003' }] : [])] });
    if (url.pathname === '/tasks/v1/lists/L2/tasks') return send(200, { items: [] });
    // Google Forms: Kim owns one form (a file in her Drive), with two responses.
    if (url.pathname === '/drive/v3/files' && /google-apps\.form/.test(url.searchParams.get('q'))) return send(200, { files: me === 'kim@acme.com' ? [{ id: 'form1', permissions: [{ type: 'user', role: 'owner', emailAddress: 'kim@acme.com' }, { type: 'user', role: 'writer', emailAddress: 'Ana@acme.com' }, { type: 'user', role: 'writer', emailAddress: 'client@elsewhere.example' }, { type: 'user', role: 'reader', emailAddress: 'bo@acme.com' }] }] : [] });
    if (url.pathname === '/v1/forms/form1') return send(200, { info: { title: 'Team lunch', description: 'Pick a day' }, settings: {}, items: [
      { itemId: 'a1', title: 'Which day?', questionItem: { question: { questionId: 'q1', required: true, choiceQuestion: { type: 'RADIO', options: [{ value: 'Tuesday' }, { value: 'Thursday' }, { isOther: true }] } } } },
      { itemId: 'a2', title: 'Allergies', questionItem: { question: { questionId: 'q2', choiceQuestion: { type: 'CHECKBOX', options: [{ value: 'Nuts' }, { value: 'Gluten' }] } } } },
      { itemId: 'a3', title: 'How hungry?', questionItem: { question: { questionId: 'q3', scaleQuestion: { low: 1, high: 5, lowLabel: 'Not', highLabel: 'Very' } } } },
      { itemId: 'a4', title: 'About you', pageBreakItem: {} },
      { itemId: 'a5', title: 'Comments', questionItem: { question: { questionId: 'q5', textQuestion: { paragraph: true } } } },
      { itemId: 'a6', title: 'Rate the places', questionGroupItem: { questions: [{ questionId: 'r1', rowQuestion: { title: 'Cafe' } }, { questionId: 'r2', rowQuestion: { title: 'Bistro' } }], grid: { columns: { type: 'RADIO', options: [{ value: 'Good' }, { value: 'Bad' }] } } } },
      { itemId: 'a7', title: 'Your receipt', questionItem: { question: { questionId: 'q7', fileUploadQuestion: {} } } },
      { itemId: 'a8', title: 'When?', questionItem: { question: { questionId: 'q8', dateQuestion: {} } } }] });
    if (url.pathname === '/v1/forms/form1/responses') {
      const t = (...v) => ({ textAnswers: { answers: v.map((value) => ({ value })) } });
      return send(200, { responses: [
        ...(moreAtGoogle ? [{ responseId: 'r3', createTime: '2025-07-01T10:00:00Z', lastSubmittedTime: '2025-07-01T10:00:00Z', respondentEmail: 'ana@acme.com', answers: { q1: t('Tuesday'), q5: t('Count me in') } }] : []),
        { responseId: 'r1', createTime: '2025-06-01T10:00:00Z', lastSubmittedTime: '2025-06-01T10:00:00Z', respondentEmail: 'Bo@acme.com', answers: { q1: t('Thursday'), q2: t('Nuts', 'Gluten'), q3: t('4'), q5: t('Looking forward'), r1: t('Good'), r2: t('Bad'), q8: t('2025-06-12') } },
        { responseId: 'r2', createTime: '2025-06-02T10:00:00Z', lastSubmittedTime: '2025-06-02T11:00:00Z', answers: { q1: t('Tuesday') } }] });
    }
    // Google Chat: a space Kim and Bo are in with a client, their direct messages, and Kim's with the client.
    if (url.pathname.startsWith('/photo/')) { photoAsks.push(url.pathname); res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')); }
    if (url.pathname === '/v1/media/x') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('PNG bytes')); }
    if (url.pathname.startsWith('/v1/spaces')) {
      if (!chatOn) return send(403, { error: { message: 'Google Chat API has not been used in project 1 before or it is disabled' } });
      const K = 'users/101', B = 'users/102', C = 'users/999';
      const at = (d) => `2025-05-0${d}T08:00:00Z`;
      if (url.pathname === '/v1/spaces') return send(200, { spaces: me === 'kim@acme.com' ? [{ name: 'spaces/S1', displayName: 'Launch Team!', spaceType: 'SPACE', spaceDetails: { description: 'Everything for\nthe launch' } }, { name: 'spaces/D1', spaceType: 'DIRECT_MESSAGE' }, { name: 'spaces/D2', spaceType: 'DIRECT_MESSAGE' }]
        : me === 'bo@acme.com' ? [{ name: 'spaces/S1', displayName: 'Launch Team!', spaceType: 'SPACE', spaceDetails: { description: 'Everything for\nthe launch' } }, { name: 'spaces/D1', spaceType: 'DIRECT_MESSAGE' }] : [] });
      const human = (name, displayName) => ({ member: { name, displayName, type: 'HUMAN' } });
      if (url.pathname === '/v1/spaces/S1/members') return send(200, { memberships: [...(moreAtGoogle ? [human('users/103', 'Ana at Google')] : []), human(K, 'Kim Park'), human(B, 'Bo Lind'), human(C, 'Chris Client'), { member: { name: 'users/app', type: 'BOT' } }] });
      if (url.pathname === '/v1/spaces/D1/members') return send(200, { memberships: [human(K, 'Kim Park'), human(B, 'Bo Lind')] });
      if (url.pathname === '/v1/spaces/D2/members') return send(200, { memberships: [human(K, 'Kim Park'), human(C, 'Chris Client')] });
      if (url.pathname === '/v1/spaces/S1/messages/m1/reactions') return send(200, { reactions: [{ user: { name: B }, emoji: { unicode: '🎉' } }, { user: { name: K }, emoji: { unicode: '🎉' } }, { user: { name: C }, emoji: { unicode: '🎉' } }, { user: { name: B }, emoji: { unicode: 'not an emoji at all, far too long' } }] });
      if (url.pathname === '/v1/spaces/S1/messages') return send(200, { messages: [
        { name: 'spaces/S1/messages/m1', emojiReactionSummaries: [{ emoji: { unicode: '🎉' }, reactionCount: 3 }], sender: { name: K }, createTime: at(1), text: 'Kickoff is Monday', thread: { name: 'spaces/S1/threads/T1' } },
        { sender: { name: K }, createTime: at(1), text: 'Wrong channel', deleteTime: '2025-05-01T08:31:00Z' }, { sender: { name: K }, createTime: at(1), text: ' ', cardsV2: [{ cardId: 'c' }] },
        { sender: { name: B }, createTime: at(2), lastUpdateTime: '2025-05-02T09:30:00Z', text: 'I’ll book the room', attachment: [{ contentName: 'brief.txt', driveDataRef: { driveFileId: 'sf' } }, { contentName: 'photo.png', contentType: 'image/png', attachmentDataRef: { resourceName: 'x' } }, { contentName: 'lost.bin', attachmentDataRef: { resourceName: 'nope' } }], thread: { name: 'spaces/S1/threads/T1' }, threadReply: true },
        { sender: { name: C }, createTime: at(3), text: 'Thanks all, @Bo Lind and @Chris Client', annotations: [{ type: 'USER_MENTION', startIndex: 12, length: 8, userMention: { user: { name: B } } }, { type: 'USER_MENTION', startIndex: 25, length: 13, userMention: { user: { name: C } } }], attachment: [{ contentName: 'card.pdf', attachmentDataRef: { resourceName: 'x' } }], thread: { name: 'spaces/S1/threads/T2' } },
        { sender: { name: K }, createTime: at(4), text: '', thread: { name: 'spaces/S1/threads/T3' } },
        ...(moreAtGoogle ? [{ sender: { name: B }, createTime: '2025-07-02T08:00:00Z', text: 'Room is booked', thread: { name: 'spaces/S1/threads/T1' }, threadReply: true }] : [])] });
      if (url.pathname === '/v1/spaces/D1/messages') return send(200, { messages: [{ sender: { name: K }, createTime: at(5), text: 'Lunch?' }, { sender: { name: B }, createTime: at(6), text: 'Sure' }, ...(moreAtGoogle ? [{ sender: { name: K }, createTime: '2025-07-01T08:00:00Z', text: 'Same place as last time' }] : [])] });
      if (url.pathname === '/v1/spaces/D2/messages') return send(200, { messages: [{ sender: { name: C }, createTime: at(7), text: 'Invoice attached' }] });
    }
    if (url.pathname === '/drive/v3/drives') return url.searchParams.get('useDomainAdminAccess') === 'true' && me === 'ana@acme.com' ? send(200, { drives: [{ id: 'd1', name: 'Marketing' }, { id: 'd2', name: 'Old/Empty' }] }) : send(403, { error: { message: 'not an admin' } });
    if (url.pathname === '/drive/v3/files/d1/permissions') return send(200, { permissions: [{ type: 'user', role: 'organizer', emailAddress: 'kim@acme.com' }, { type: 'user', role: 'writer', emailAddress: 'bo@acme.com' }, { type: 'user', role: editedAtGoogle ? 'writer' : 'commenter', emailAddress: 'ana@acme.com' }, { type: 'user', role: 'reader', emailAddress: 'client@elsewhere.example' }, { type: 'group', role: 'reader', emailAddress: 'all@acme.com' }] });
    if (url.pathname === '/drive/v3/files/d2/permissions') return send(200, { permissions: [{ type: 'user', role: 'organizer', emailAddress: 'former@acme.com' }] });
    if (url.pathname === '/drive/v3/files' && url.searchParams.get('driveId')) {
      driveReads.push([me, url.searchParams.get('driveId'), url.searchParams.get('corpora'), url.searchParams.get('supportsAllDrives')]);
      const q0 = url.searchParams.get('q');
      return send(200, { files: q0.startsWith("'d1'") ? [{ id: 'sd', name: 'Campaigns', mimeType: 'application/vnd.google-apps.folder' }] : q0.startsWith("'sd'") ? [{ id: 'sf', name: 'brief.txt', permissions: [{ type: 'user', role: 'reader', emailAddress: 'client@elsewhere.example' }, { type: 'user', role: 'writer', emailAddress: 'partner@other.example' }, { type: 'anyone', role: 'commenter' }, { type: 'user', role: 'writer', emailAddress: 'bo@acme.com' }], mimeType: 'text/plain', size: '6', modifiedTime: editedAtGoogle ? '2024-08-08T00:00:00Z' : '2024-05-05T00:00:00Z' }, ...(moreAtGoogle ? [{ id: 'sf2', name: 'spend.txt', mimeType: 'text/plain', size: '4' }, { id: 'sf3', name: 'lost.txt', mimeType: 'text/plain', size: '4' }] : [])] : [] });
    }
    if (url.pathname === '/drive/v3/files/sf3') return send(404, { error: { message: 'File not found' } }); // (a new file in the shared drive that Google won't give)
    {
    }
    if (url.pathname === '/drive/v3/files/sf2') { res.writeHead(200); return res.end('900\n'); }
    if (url.pathname === '/drive/v3/files/sf') { res.writeHead(200); return res.end(editedAtGoogle ? 'brief, second draft\n' : 'brief\n'); }
    if (url.pathname === '/drive/v3/files/x4') { res.writeHead(200); return res.end('terms\n'); }
    if (url.pathname === '/drive/v3/files' && url.searchParams.get('q') === "'x3' in parents and trashed = false") return send(200, { files: [{ id: 'x4', name: 'Terms.txt', mimeType: 'text/plain', size: '6', owners: [{ emailAddress: 'dana@dealer.example' }] }] });
    if (url.pathname === '/drive/v3/files/x7') { res.writeHead(200); return res.end('handover\n'); }
    if (url.pathname === '/drive/v3/files/x1') { res.writeHead(200); return res.end('prices\n'); }
    if (url.pathname === '/drive/v3/files' && url.searchParams.get('q').startsWith('sharedWithMe')) return send(200, { files: me === 'kim@acme.com' && !editedAtGoogle ? [ // (later the outsider stops sharing)
      { id: 'x1', name: 'Price list.txt', mimeType: 'text/plain', size: '7', modifiedTime: '2025-02-02T00:00:00Z', owners: [{ emailAddress: 'Dana@dealer.example' }] },
      { id: 'x7', name: 'Handover.txt', mimeType: 'text/plain', size: '9', owners: [{ emailAddress: 'former@acme.com' }] }, // a former colleague's (suspended at Google, so not moved): copied
      { id: 'x2', name: 'From Bo.txt', mimeType: 'text/plain', size: '3', owners: [{ emailAddress: 'bo@acme.com' }] }, // a colleague's: shared here as at Google, not copied
      { id: 'x3', name: 'Their folder', mimeType: 'application/vnd.google-apps.folder', owners: [{ emailAddress: 'dana@dealer.example' }] }] : [] });
    if (url.pathname === '/drive/v3/files') return send(200, url.searchParams.get('q').startsWith("'root'") ? { files: [...(me === 'bo@acme.com' ? [{ id: 'bad1', name: 'Broken.txt', mimeType: 'text/plain', size: '7' }, { id: 'vid1', name: 'Video.bin', mimeType: 'application/octet-stream', size: '1500000' }, { id: 'sc1', name: 'My plan', mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'f1' } }, { id: 'sc2', name: 'Lost', mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'never' } }] : []), { id: 'f1', name: planName && me === 'kim@acme.com' ? planName : `plan of ${me}.txt`, mimeType: 'text/plain', size: '5', modifiedTime: editedAgain && me === 'ana@acme.com' ? '2025-09-01T00:00:00Z' : editedAtGoogle ? '2025-06-01T00:00:00Z' : '2025-01-01T00:00:00Z', createdTime: '2024-12-01T00:00:00Z', starred: me === 'kim@acme.com', description: me === 'kim@acme.com' ? 'The plan for Q1' : undefined, permissions: [{ type: 'user', role: 'owner', emailAddress: me }, { type: 'user', role: 'writer', emailAddress: 'Bo@acme.com' }, { type: 'user', role: 'reader', emailAddress: 'client@elsewhere.example' }, { type: 'anyone', role: 'reader' }, { type: 'domain', role: 'reader' }, { type: 'group', role: 'commenter', emailAddress: 'All@acme.com' }, { type: 'group', role: 'reader', emailAddress: 'unknown-group@acme.com' },
      // (later, each plan is shared with Ana by name too)
      ...(editedAtGoogle ? [{ type: 'user', role: 'commenter', emailAddress: 'ana@acme.com' }] : [])] }, ...(moreAtGoogle && me === 'kim@acme.com' ? [{ id: 'f2', name: 'budget.txt', mimeType: 'text/plain', size: '4' }] : [])] } : { files: [] });
    if (url.pathname === '/drive/v3/files/f2') { res.writeHead(200); return res.end('500\n'); }
    if (url.pathname === '/drive/v3/about') return send(200, { storageQuota: { usageInDrive: bigDrives && me === 'bo@acme.com' ? String(3 * 1024 * 1024) : '2048' } });
    if (url.pathname === '/drive/v3/files/vid1') { videoAsked += 1; res.writeHead(200); return res.end(Buffer.alloc(1500000, 1)); } // (bigger than the storage Bo has here at first)
    if (url.pathname === '/drive/v3/files/bad1') { if (brokenAtGoogle) return send(404, { error: { message: 'File not found' } }); res.writeHead(200); return res.end('mended\n'); }
    if (url.pathname === '/drive/v3/files/f1' && editedAgain && me === 'ana@acme.com') { res.writeHead(200); return res.end(Buffer.alloc(1500000, 2)); }
    if (url.pathname === '/drive/v3/files/f1' && editBroken && me === 'ana@acme.com') return send(404, { error: { message: 'File not found' } });
    if (url.pathname === '/drive/v3/files/f1') { res.writeHead(200); return res.end(editedAtGoogle ? 'plan, second draft\n' : 'plan\n'); }
    send(404, {});
  });
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));
const G = `http://127.0.0.1:${google.address().port}`;
process.env.GOOGLE_TOKEN_URL = `${G}/token`;
process.env.GOOGLE_ADMIN_URL = G;
process.env.GOOGLE_API_URL = G;
process.env.GOOGLE_CHAT_URL = G;
process.env.GOOGLE_FORMS_URL = G;
process.env.GOOGLE_TASKS_URL = G;
process.env.GOOGLE_KEEP_URL = G;
process.env.GOOGLE_GMAIL_URL = G;
process.env.GOOGLE_PEOPLE_URL = G;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-googledomain-'));
const { createApp } = await import('../src/app.js');
const { q } = await import('../src/db.js');
const { cleanServiceAccount } = await import('../src/migrate/googledomain.js');

let server, base;
test.before(async () => { server = createApp().listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.close(); google.close(); });
function client() {
  let cookie = '';
  return async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'x-requested-with': 'nas-workspace', 'content-type': 'application/json', ...(cookie && { cookie }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json, text };
  };
}
const ana = client(), kim = client(), bo = client();
let boPassword = '';
const keyFile = JSON.stringify({ type: 'service_account', client_email: 'mover@acme-project.iam.gserviceaccount.com', client_id: '1234567890', private_key: KEY });

test('the key file is checked before it is kept', () => {
  assert.throws(() => cleanServiceAccount('not json'), /key file/);
  assert.throws(() => cleanServiceAccount(JSON.stringify({ type: 'authorized_user', client_email: 'a@b.co', private_key: KEY })), /service account key/);
  assert.throws(() => cleanServiceAccount(JSON.stringify({ type: 'service_account', client_email: 'a@b.co', private_key: '-----BEGIN PRIVATE KEY-----\nxx\n-----END PRIVATE KEY-----\n' })), /can’t be read/);
  assert.deepEqual(Object.keys(cleanServiceAccount(keyFile)), ['email', 'key', 'clientId']);
});

test('an admin connects the company’s Google Workspace and makes everyone’s account from its list of people', async () => {
  await ana('POST', '/api/auth/setup', { org_name: 'Acme', domain: 'acme.com', name: 'Ana Admin', local: 'ana', password: 'password123' });
  // Nothing saved yet; listing says to connect first.
  const none = (await ana('GET', '/api/orgs/current/migration/google')).body;
  assert.deepEqual([none.configured, none.client_email, none.admin, none.scope, none.data_scopes.length, none.run], [false, null, null, 'https://www.googleapis.com/auth/admin.directory.user.readonly', 3, null]);
  assert.equal((await ana('GET', '/api/orgs/current/migration/google/people')).status, 400);
  // A wrong file or no administrator's address is refused; a good one is kept, and the key never comes back.
  assert.equal((await ana('PUT', '/api/orgs/current/migration/google', { key: '{}', admin: 'ana@acme.com' })).status, 400);
  assert.equal((await ana('PUT', '/api/orgs/current/migration/google', { key: keyFile, admin: 'ana' })).status, 400);
  const saved = await ana('PUT', '/api/orgs/current/migration/google', { key: keyFile, admin: 'Ana@acme.com' });
  assert.deepEqual([saved.status, saved.body.configured, saved.body.client_email, saved.body.client_id, saved.body.admin], [200, true, 'mover@acme-project.iam.gserviceaccount.com', '1234567890', 'ana@acme.com']);
  for (const url of ['/api/orgs/current/migration/google', '/api/orgs/current']) {
    const t = (await ana('GET', url)).text;
    assert.equal(/PRIVATE KEY|g_sa_/.test(t), false, url);
  }
  // Google's people against who is here: Ana is here already, the suspended one and the one on another domain's are said.
  const plan = (await ana('GET', '/api/orgs/current/migration/google/people')).body;
  assert.deepEqual(plan.counts, { at_google: 6, here: 1, suspended: 1, elsewhere: 1, elsewhere_domains: ['other.example'], to_add: 3 });
  assert.deepEqual(plan.people.map((p) => [p.name, p.email, p.here, p.suspended]).slice(0, 3), [['=HYPERLINK("x")', '=cmd@acme.com', false, false], ['Ana at Google', 'ana@acme.com', true, false], ['Bo Lind', 'bo@acme.com', false, false]]);
  assert.equal(plan.people.find((p) => p.email === 'kim@acme.com').job_title, 'Buyer');
  assert.equal(plan.csv.includes('gone@acme.com') || plan.csv.includes('ana@acme.com') || plan.csv.includes('other.example'), false);
  // The request to Google was signed with the key, as the administrator, for reading the directory only.
  const a = asked.at(-1);
  assert.deepEqual([a.signed, a.grant, a.claims.iss, a.claims.sub, a.claims.scope, a.claims.aud], [true, 'urn:ietf:params:oauth:grant-type:jwt-bearer', 'mover@acme-project.iam.gserviceaccount.com', 'ana@acme.com', 'https://www.googleapis.com/auth/admin.directory.user.readonly', `${G}/token`]);
  assert.ok(a.claims.exp - a.claims.iat <= 3600);
  // The usual import makes the accounts: Kim and Bo come in (Bo as an admin); a name written as a formula is refused.
  const made = (await ana('POST', '/api/users/import', { csv: plan.csv })).body;
  assert.equal(made.created, 2);
  assert.ok(made.rows.find((r) => r.name.includes('HYPERLINK')).error);
  const bo = q('SELECT is_admin, must_change_password FROM users WHERE username = ?').get('bo@acme.com');
  assert.deepEqual([bo.is_admin, bo.must_change_password], [1, 1]);
  assert.equal(q('SELECT job_title FROM users WHERE username = ?').get('kim@acme.com').job_title, 'Buyer');
  // Her work phone and who she reports to at Google (Bo, made in the same go) come with her.
  assert.deepEqual(Object.values(q("SELECT u.work_phone, m.username FROM users u LEFT JOIN users m ON m.id = u.manager_id WHERE u.username = 'kim@acme.com'").get()), ['+44 20 7946 0002', 'bo@acme.com']);
  assert.equal(made.rows.some((r) => r.warning), false);
  // Asked again, they are here: nothing left to add but the two that can't be.
  assert.deepEqual((await ana('GET', '/api/orgs/current/migration/google/people')).body.counts, { at_google: 6, here: 3, suspended: 1, elsewhere: 1, elsewhere_domains: ['other.example'], to_add: 1 });
  // Only admins; and Google's refusal is passed on in words that say what to do.
  await kim('POST', '/api/auth/login', { username: 'kim@acme.com', password: made.rows.find((r) => r.email === 'kim@acme.com').password });
  boPassword = made.rows.find((r) => r.email === 'bo@acme.com').password;
  assert.equal((await kim('GET', '/api/orgs/current/migration/google/people')).status, 403);
  assert.equal((await kim('GET', '/api/orgs/current/migration/google')).status, 403);
  delegated = false;
  const refused = await ana('GET', '/api/orgs/current/migration/google/people');
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /Domain-wide delegation/);
  delegated = true;
  // Disconnecting forgets the key; both are in the activity log, without the key.
  const log = q("SELECT action, target, details FROM audit_log WHERE action LIKE 'migration.google%' ORDER BY at").all();
  assert.deepEqual(log.map((l) => [l.action, l.target]), [['migration.google', 'mover@acme-project.iam.gserviceaccount.com']]);
  assert.equal(/PRIVATE KEY/.test(JSON.stringify(log)), false);
  assert.equal((await ana('PUT', '/api/orgs/current/migration/google', { clear: true })).body.configured, false);
  assert.equal(q('SELECT g_sa_key FROM orgs').get().g_sa_key, null);
  assert.equal((await ana('GET', '/api/orgs/current/migration/google/people')).status, 400);
});

test('everyone’s calendars, contacts and Drive are brought over in the background, each read as that person', async () => {
  const runOf = async () => (await ana('GET', '/api/orgs/current/migration/google')).body.run;
  const finished = async () => { for (let i = 0; i < 200; i++) { const r = await runOf(); if (r?.status === 'done') return r; await new Promise((x) => setTimeout(x, 50)); } throw new Error('the run never finished'); };
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/bring', {})).status, 400); // not connected
  await ana('PUT', '/api/orgs/current/migration/google', { key: keyFile, admin: 'ana@acme.com' });
  await ana('POST', '/api/users', { local: 'lou', domain: 'acme.com', name: 'Lou Local', password: 'password123' }); // here, but not at Google
  assert.equal((await kim('POST', '/api/orgs/current/migration/google/bring', {})).status, 403);
  q("UPDATE users SET recovery_email = 'ana@home.example' WHERE username = 'ana@acme.com'").run(); // (set here already)
  q("UPDATE users SET job_title = 'Head buyer' WHERE username = 'kim@acme.com'").run(); // (changed here since her account was made)
  q("INSERT INTO rooms (id, org_id, name, capacity, created_at) SELECT 'room-board', org_id, 'Boardroom', 12, 1 FROM users WHERE username = 'ana@acme.com'").run(); // (a room here already)
  q("INSERT INTO aliases (id, org_id, address, targets, created_at) SELECT 'al-buying', org_id, 'buying@acme.com', 'ana@acme.com', 1 FROM users WHERE username = 'ana@acme.com'").run(); // (an alias here already)
  q("UPDATE users SET drive_quota_mb = 1 WHERE username = 'bo@acme.com'").run(); // (Bo has 1 MB of storage here: one of his files at Google is bigger)
  contactsAsked = 0; rootsAsked = 0;
  const started = await ana('POST', '/api/orgs/current/migration/google/bring', {});
  assert.deepEqual([started.status, started.body.status, started.body.people.length], [202, 'running', 4]);
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/bring', {})).status, 409); // one at a time
  const run = await finished();
  // The run counted Google against here when it finished, from what it had listed already: Kim's contacts and her
  // Drive were each asked for once, not a second time for the count.
  assert.deepEqual([contactsAsked, rootsAsked, run.verified.ok, run.verifying], [1, 1, false, undefined]);
  assert.deepEqual(run.people.map((p) => [p.name, p.status, p.summary]), [['Ana Admin', 'done', '1 file (1 shared as at Google), 3 events, working locations, 1 room booked, 1 meeting with its guests, 1 contact, 1 colleague given access to their mail (as at Google), 2 mail filters, 1 mail filter left out (can’t be said here)'], ['Bo Lind', 'done', '1 file (1 shared as at Google), 1 file couldn’t be downloaded from Google (Broken.txt): tried again on the next run, 1 file didn’t fit in the storage here (Video.bin): with more storage, the next run brings it, 2 events, calendar settings, 1 meeting with its guests, 1 contact, vacation auto-reply'], ['Kim Park', 'done', '4 files (1 shared as at Google), 3 of them copies of files shared by people with no account here, 2 events, calendar settings, 1 calendar shared as at Google, 1 contact, 1 contact photo, 1 contact group, 1 other contact, 2 tasks, 2 notes (1 shared as at Google), 1 picture on notes, 2 email signatures, mail forwarding, 1 form (2 responses), 1 form shared with its editors'], ['Lou Local', 'error', undefined]]);
  // Verify the move: what each person has at Google, listed again and held against what was brought. Bo's two
  // files that didn't come are named; everyone's contacts are here; someone at Google with no account here is said.
  assert.equal((await kim('GET', '/api/orgs/current/migration/google/verify')).status, 403);
  const proof = (await ana('GET', '/api/orgs/current/migration/google/verify')).body;
  assert.equal(proof.ok, false);
  const of = (email) => proof.people.find((p) => p.email === email);
  assert.deepEqual([of('ana@acme.com').files, of('ana@acme.com').contacts, of('ana@acme.com').ok], [{ google: 1, here: 1, missing: [] }, { google: 1, here: 1 }, true]);
  assert.deepEqual([of('bo@acme.com').files, of('bo@acme.com').contacts, of('bo@acme.com').ok], [{ google: 3, here: 1, missing: ['Broken.txt', 'Video.bin'] }, { google: 1, here: 1 }, false]);
  assert.equal(of('kim@acme.com').ok, true);
  assert.ok(proof.people.some((p) => p.error === 'No account here yet'));
  // The shared drives too: Marketing's one file is here; the empty one has nothing to bring.
  assert.deepEqual(proof.drives, [{ name: 'Marketing', files: { google: 1, here: 1, missing: [] }, members: { google: 3, here: 3, missing: [] }, ok: true }, { name: 'Old/Empty', files: { google: 0, here: 0, missing: [] }, members: { google: 0, here: 0, missing: [] }, ok: true }]);
  // The file too big for Bo's storage here didn't stop the rest of his Drive, and nothing of it is left behind.
  assert.equal(q("SELECT COUNT(*) AS n FROM files WHERE name = 'Video.bin'").get().n, 0);
  assert.equal(videoAsked, 0); // (Google lists its size, so it wasn't downloaded just to be turned away)
  assert.deepEqual([run.people[1].missing, run.people[1].missing_names], [2, ['Broken.txt', 'Video.bin']]);
  q("UPDATE users SET drive_quota_mb = NULL WHERE username = 'bo@acme.com'").run(); // (given more storage since)
  brokenAtGoogle = false; // (from here on Google gives the file: it comes on the next run that looks at Bo's Drive, as a new one)
  // Retry what's missing: only Bo, whom the run's own count found short, is brought again (not everyone, and not the
  // company-wide parts); both his files come now, and nothing is left to retry.
  assert.equal((await kim('POST', '/api/orgs/current/migration/google/bring', { retry: true })).status, 403);
  contactsAsked = 0; rootsAsked = 0;
  const retry = await ana('POST', '/api/orgs/current/migration/google/bring', { retry: true });
  assert.deepEqual([retry.status, retry.body.people.filter((p) => p.status !== 'skipped').map((p) => p.email)], [202, ['bo@acme.com']]);
  const retried = await finished();
  assert.deepEqual([retried.people.find((p) => p.email === 'bo@acme.com').summary, retried.groups, retried.chat, retried.verified.can_retry], ['2 new files', null, null, false]);
  // Its own count listed only Bo at Google again: Kim (and the others found complete before) keep the counts remembered.
  assert.deepEqual([contactsAsked, rootsAsked, retried.retry, retried.verified.reused > 0], [0, 0, true, true]);
  assert.deepEqual(q("SELECT name FROM files WHERE name IN ('Broken.txt', 'Video.bin') AND trashed = 0 ORDER BY name").all().map((f) => f.name), ['Broken.txt', 'Video.bin']);
  const none = await ana('POST', '/api/orgs/current/migration/google/bring', { retry: true });
  assert.deepEqual([none.status, none.body.error], [400, 'Nothing was found short: Verify the move first']);
  // Calendars are counted too: an event of Bo's that is at Google and not here makes him short, by events; the retry brings it.
  const boCal = q("SELECT id FROM users WHERE username = 'bo@acme.com'").get().id;
  const gone = q('SELECT id, ical_uid FROM events WHERE owner_id = ? AND recur_parent IS NULL LIMIT 1').get(boCal);
  q('DELETE FROM events WHERE id = ?').run(gone.id);
  q('DELETE FROM google_events_brought WHERE user_id = ? AND uid = ?').run(boCal, gone.ical_uid);
  const cal = (await ana('GET', '/api/orgs/current/migration/google/verify')).body;
  const boNow = cal.people.find((p) => p.email === 'bo@acme.com');
  assert.deepEqual([cal.ok, boNow.ok, boNow.events.google - boNow.events.here, cal.people.find((p) => p.email === 'kim@acme.com').events.google > 0], [false, false, 1, true]);
  assert.match((await import("../src/migrate/googledomain.js")).lastVerified(q("SELECT org_id FROM users WHERE id = ?").get(boCal).org_id).short.join('; '), new RegExp(`Bo Lind \\(${boNow.events.here} of ${boNow.events.google} events\\)`));
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/bring', { retry: true })).status, 202);
  const calRun = await finished();
  assert.ok(q('SELECT 1 FROM events WHERE owner_id = ? AND ical_uid = ?').get(boCal, gone.ical_uid), 'the event is back');
  assert.deepEqual([calRun.verified.events[0], calRun.verified.can_retry], [calRun.verified.events[1], false]);
  assert.match(run.people[3].error, /Google refused: Invalid email or User ID/);
  // The company's shared drives came after the people: Marketing with its folder and file, read as its manager Kim,
  // hers here with Bo able to edit and Ana to comment; the one with no one left here is the admin's, empty.
  assert.deepEqual(run.drives.map((d) => [d.name, d.status, d.summary]), [['Marketing', 'done', '1 file, 3 members, 3 comments'], ['Old/Empty', 'done', '0 files, 1 member']]);
  assert.deepEqual(driveReads[0], ['kim@acme.com', 'd1', 'drive', 'true']);
  const mk = q("SELECT f.id, f.is_drive, u.username FROM files f JOIN users u ON u.id = f.owner_id WHERE f.name = 'Marketing' AND f.parent_id IS NULL").get();
  assert.deepEqual([mk.is_drive, mk.username], [1, 'kim@acme.com']);
  assert.deepEqual(q('SELECT u.username, s.role FROM shares s JOIN users u ON u.id = s.user_id WHERE s.file_id = ? ORDER BY u.username').all(mk.id).map((r) => [r.username, r.role]), [['ana@acme.com', 'commenter'], ['bo@acme.com', 'editor']]);
  const inside = q("SELECT c.name AS folder, f.name FROM files f JOIN files c ON c.id = f.parent_id WHERE c.parent_id = ?").get(mk.id);
  assert.deepEqual([inside.folder, inside.name], ['Campaigns', 'brief.txt']);
  // The comments on its file came with it: Bo's (resolved, with the words it was about) and Kim's reply as theirs,
  // at the times they were written; the client's, who has no account here, with their name in front.
  const brief = q("SELECT id FROM files WHERE name = 'brief.txt'").get().id;
  const cs = q('SELECT c.body, c.thread_id, c.resolved, c.created_at, u.username FROM file_comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.file_id = ? ORDER BY c.created_at').all(brief);
  assert.deepEqual(cs.map((c) => [c.username, c.body, c.resolved, !!c.thread_id]), [
    ['bo@acme.com', '“brief”\nIs the budget final?', 1, false], ['kim@acme.com', 'Yes, signed off.', 0, true], [null, 'Chris Client: Looks good from our side', 0, false]]);
  assert.equal(cs[0].created_at, Date.parse('2025-03-01T10:00:00Z'));
  assert.deepEqual(commentReads.find((r) => r[1] === 'sf'), ['kim@acme.com', 'sf']);
  const empty = q("SELECT f.is_drive, u.username FROM files f JOIN users u ON u.id = f.owner_id WHERE f.name = 'Old_Empty'").get();
  assert.deepEqual([empty.is_drive, empty.username], [1, 'ana@acme.com']);
  // Bo sees it among his shared drives.
  await bo('POST', '/api/auth/login', { username: 'bo@acme.com', password: boPassword });
  await bo('POST', '/api/auth/login', { username: 'bo@acme.com', password: boPassword });
  q('UPDATE users SET must_change_password = 0 WHERE username = ?').run('bo@acme.com'); // as if he had chosen his own password
  const his = (await bo('GET', '/api/files?view=drives')).body;
  assert.ok(JSON.stringify(his).includes('"name":"Marketing"'), JSON.stringify(his).slice(0, 300));
  assert.equal(JSON.stringify(run).includes('password'), false); // no user rows in what's sent
  // Read as each person, with the three read-only scopes.
  // (Her last ask was for the shared drive she manages: Drive's read-only scope alone.)
  assert.ok(asked.some((a) => a.claims.sub === 'kim@acme.com' && a.claims.scope === 'https://www.googleapis.com/auth/drive.readonly'));
  // The company's groups came first: Everyone, with the three who have an account here (the client and the group
  // inside it left out). What was shared with that group at Google is shared with it here: each person's file to
  // comment, and the Marketing shared drive to view (Ana, a commenter there by name, stays one).
  assert.deepEqual(run.groups, { status: 'done', groups: 1, created: 1, members: 3, left_out: 1, addresses: 1 });
  // The group's address at Google is its email address here: mail to it reaches its members.
  assert.deepEqual(q("SELECT a.targets, g.name FROM aliases a JOIN groups g ON g.id = a.group_id WHERE a.address = 'all@acme.com'").all().map((a) => [a.name, a.targets]), [['Everyone', 'ana@acme.com,bo@acme.com,kim@acme.com']]);
  const grp = q("SELECT * FROM groups WHERE name = 'Everyone'").get();
  assert.equal(grp.description, 'All staff');
  assert.deepEqual(q('SELECT u.username FROM group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY 1').all(grp.id).map((r) => r.username), ['ana@acme.com', 'bo@acme.com', 'kim@acme.com']);
  // Each plan was shared with the whole company at Google (its domain), to read: everyone in the company can here.
  assert.deepEqual(q("SELECT org_role FROM files WHERE name LIKE 'plan of %' ORDER BY name").all().map((f) => f.org_role), ['viewer', 'viewer', 'viewer']);
  const boFile = q("SELECT id FROM files WHERE name = 'plan of bo@acme.com.txt'").get().id;
  assert.deepEqual(q('SELECT group_id, role FROM group_shares WHERE file_id = ?').all(boFile).map((r) => [r.group_id, r.role]), [[grp.id, 'commenter']]);
  assert.equal(q('SELECT s.role FROM shares s JOIN users u ON u.id = s.user_id WHERE s.file_id = ? AND u.username = ?').get(boFile, 'kim@acme.com').role, 'commenter');
  assert.ok(asked.some((a) => a.claims.sub === 'ana@acme.com' && a.claims.scope === 'https://www.googleapis.com/auth/admin.directory.group.readonly'));
  // Ana had an account here already: what Google's directory says of her fills in what was empty here (a phone that
  // isn't written as one is left out); Kim's title, changed here before the run, is left as it is here.
  assert.deepEqual(Object.values(q("SELECT job_title, department, work_phone FROM users WHERE username = 'ana@acme.com'").get()), ['Director', 'Management', null]);
  assert.equal(q("SELECT job_title FROM users WHERE username = 'kim@acme.com'").get().job_title, 'Head buyer');
  assert.equal(run.profiles, 1);
  // The address Google would send a password reset to is each person's recovery address here: Bo's; not one that
  // is the account's own address (Kim's), and Ana's, set here already, is kept.
  assert.deepEqual(q("SELECT username, recovery_email FROM users WHERE username IN ('ana@acme.com', 'bo@acme.com', 'kim@acme.com') ORDER BY username").all().map((u) => [u.username, u.recovery_email]), [['ana@acme.com', 'ana@home.example'], ['bo@acme.com', 'bo.lind@home.example'], ['kim@acme.com', null]]);
  assert.equal(run.recovery, 1);
  // Kim's other addresses at Google are mail aliases to her here: not the one that is Bo's address, the one that
  // was an alias here already (left as it was), or the ones at domains that aren't the company's here.
  assert.deepEqual(q('SELECT address, targets FROM aliases ORDER BY address').all().map((a) => [a.address, a.targets]), [['all@acme.com', 'ana@acme.com,bo@acme.com,kim@acme.com'], ['buying@acme.com', 'ana@acme.com'], ['kim.park@acme.com', 'kim@acme.com']]);
  assert.equal(run.aliases, 1);
  assert.ok(q("SELECT 1 FROM audit_log WHERE action = 'alias.create' AND target = 'kim.park@acme.com'").get());
  // Kim's Gmail signatures are her signatures here: her own address's (the script gone), and her alias's.
  const sigs = q("SELECT s.address, s.html FROM identity_signatures s JOIN users u ON u.id = s.user_id WHERE u.username = 'kim@acme.com' ORDER BY s.address").all();
  assert.deepEqual(sigs.map((s) => s.address), ['kim.park@acme.com', 'kim@acme.com']);
  assert.match(sigs[1].html, /Kim Park.*<strong>Buyer<\/strong>/s);
  assert.doesNotMatch(sigs[1].html, /script|alert/);
  assert.match(sigs[0].html, /Kim, purchasing/);
  assert.equal(q('SELECT COUNT(*) AS n FROM identity_signatures').get().n, 2);
  assert.match(run.people.find((p) => p.email === 'kim@acme.com').summary, /2 email signatures/);
  // Bo's vacation responder at Google is his auto-reply here, as text, with its days; Ana's (ended) and Kim's (off) aren't.
  assert.deepEqual(q('SELECT u.username, v.enabled, v.subject, v.body, v.start_date, v.end_date FROM vacations v JOIN users u ON u.id = v.user_id').all().map((v) => Object.values(v)),
    [['bo@acme.com', 1, 'Away until spring', 'I am away.\nAsk Kim & co.', '2026-01-01', '2099-12-31']]);
  // Ana's Gmail filters are filters in Mail here: skip the Inbox and mark read; and file under the label's name.
  assert.deepEqual(JSON.parse(q("SELECT r.rules FROM mail_rules r JOIN users u ON u.id = r.user_id WHERE u.username = 'ana@acme.com'").get().rules).map((r) => [r.name, r.actions.moveTo, r.actions.markRead]),
    [['From Gmail: from news@shop.example', 'Archive', true], ['From Gmail: subject Invoice', 'Suppliers', false]]);
  assert.equal(q('SELECT COUNT(*) AS n FROM mail_rules').get().n, 1);
  // The company's rooms at Google are rooms here: Room 4 with its seats, place and equipment; the Boardroom, here already, is left as it was.
  assert.deepEqual(q('SELECT name, capacity, location, features FROM rooms ORDER BY name').all().map((r) => Object.values(r)), [['Boardroom', 12, null, '[]'], ['Room 4', 8, 'HQ, floor 2, East', '["Video","Whiteboard"]']]);
  assert.deepEqual(run.rooms, { status: 'done', rooms: 2, created: 1 });
  assert.deepEqual(q('SELECT email FROM google_rooms_brought ORDER BY 1').all().map((r) => r.email), ['board@resource.calendar.google.com', 'room4@resource.calendar.google.com']);
  // Ana's meeting was in Room 4 at Google: the room is booked for it here (not the room that had declined; and not
  // the Boardroom for Kim's copy of a meeting Bo organised).
  assert.deepEqual(q('SELECT r.name, u.username, er.status FROM event_rooms er JOIN rooms r ON r.id = er.room_id JOIN events e ON e.id = er.event_id JOIN users u ON u.id = e.owner_id').all().map((r) => Object.values(r)), [['Room 4', 'ana@acme.com', 'yes']]);
  // Kim's rota repeats for three weeks; at Google the second week was moved a day and renamed, the third deleted:
  // the same here (one series, with that week changed and that week left out).
  const rotaEv = q("SELECT * FROM events WHERE ical_uid = 'rota1@google.com'").get();
  assert.deepEqual([JSON.parse(rotaEv.rrule).freq, JSON.parse(rotaEv.exdates)], ['weekly', [Date.UTC(2026, 11, 14), Date.UTC(2026, 11, 21)]]);
  assert.deepEqual(q('SELECT title, start, recur_id FROM events WHERE recur_parent = ?').all(rotaEv.id).map((o) => Object.values(o)), [['On call: Kim', Date.UTC(2026, 11, 15), Date.UTC(2026, 11, 14)]]);
  // Ana's out of office at Google is time off here; where she works and the birthday aren't events here.
  assert.deepEqual(q("SELECT title, kind FROM events WHERE title IN ('Out of office', 'Home', 'Sam’s birthday')").all().map((e) => Object.values(e)), [['Out of office', 'ooo']]);
  // Ana's meeting was red (Tomato) at Google: the same here; and Kim's Team rota keeps the colour it had there.
  assert.deepEqual(q("SELECT ical_uid, color FROM events WHERE ical_uid LIKE 'e-%' ORDER BY 1").all().map((e) => e.color), ['#d50000', null, null]);
  assert.equal(q("SELECT color FROM user_calendars WHERE name = 'Team rota'").get().color, '#ab8b00');
  // Ana's meeting keeps its guests, with what each answered at Google: Bo (no) and Kim (not yet) as guests here,
  // the client by email address (yes). Bo's weekly sync has Ana as a guest (yes), and Ana's own copy of it, brought
  // before his, is gone: she sees his.
  const guestsOf = (uid) => q('SELECT u.username, g.status FROM event_guests g JOIN events e ON e.id = g.event_id JOIN users u ON u.id = g.user_id WHERE e.ical_uid = ? ORDER BY 1').all(uid).map((g) => `${g.username} ${g.status}`);
  assert.deepEqual(guestsOf('e-ana@acme.com@google.com'), ['bo@acme.com no', 'kim@acme.com needs']);
  assert.deepEqual(q("SELECT o.email, o.status FROM event_outside_guests o JOIN events e ON e.id = o.event_id WHERE e.ical_uid = 'e-ana@acme.com@google.com'").all().map((o) => `${o.email} ${o.status}`), ['client@elsewhere.example yes']);
  assert.deepEqual(guestsOf('sync@google.com'), ['ana@acme.com yes']);
  assert.deepEqual(q("SELECT u.username FROM events e JOIN users u ON u.id = e.owner_id WHERE e.ical_uid = 'sync@google.com'").all().map((e) => e.username), ['bo@acme.com']);
  // Kim's profile photo at Google is hers here (the others have none there); the run says so.
  assert.deepEqual(q('SELECT username FROM users WHERE photo_v IS NOT NULL').all().map((u) => u.username), ['kim@acme.com']);
  assert.deepEqual([...fs.readFileSync(path.join(process.env.DATA_DIR, 'photos', `${q("SELECT id FROM users WHERE username = 'kim@acme.com'").get().id}.jpg`))], [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 0xfb, 0xff]);
  assert.equal(run.photos, 1);
  // Kim's Google Tasks list came too (the empty one didn't): the task with its note, day and step, and the done one done.
  const tl = q("SELECT l.id FROM task_lists l JOIN users u ON u.id = l.owner_id WHERE l.name = 'Purchasing' AND u.username = 'kim@acme.com'").get();
  const ts = q('SELECT title, notes, due, steps, done_at FROM tasks WHERE list_id = ? ORDER BY position').all(tl.id);
  assert.deepEqual(ts.map((t) => [t.title, t.notes, t.due, JSON.parse(t.steps || '[]').map((s) => [s.title, s.done]), !!t.done_at]), [['Order paper', 'A4, 10 boxes', '2025-07-01', [['Compare prices', true]], false], ['Renew contract', null, null, [], true]]);
  assert.equal(q("SELECT COUNT(*) AS n FROM task_lists WHERE name = 'Empty'").get().n, 0);
  assert.ok(asked.some((a) => a.claims.sub === 'kim@acme.com' && a.claims.scope === 'https://www.googleapis.com/auth/tasks.readonly'));
  // Kim's Google form came with her things: its questions (the file upload left out), and both responses, Bo's as
  // his, at the times they were sent. It has a new link here.
  assert.equal(run.people[2].summary, '4 files (1 shared as at Google), 3 of them copies of files shared by people with no account here, 2 events, calendar settings, 1 calendar shared as at Google, 1 contact, 1 contact photo, 1 contact group, 1 other contact, 2 tasks, 2 notes (1 shared as at Google), 1 picture on notes, 2 email signatures, mail forwarding, 1 form (2 responses), 1 form shared with its editors');
  const form = q("SELECT * FROM forms WHERE title = 'Team lunch'").get();
  assert.deepEqual([form.owner_id, form.description, form.audience], [q('SELECT id FROM users WHERE username = ?').get('kim@acme.com').id, 'Pick a day', 'org']);
  assert.deepEqual(JSON.parse(form.questions).map((x) => [x.type, x.title, x.options || x.rows || null, !!x.required, !!x.other]), [
    ['choice', 'Which day?', ['Tuesday', 'Thursday'], true, true], ['checkbox', 'Allergies', ['Nuts', 'Gluten'], false, false], ['scale', 'How hungry?', null, false, false],
    ['section', 'About you', null, false, false], ['paragraph', 'Comments', null, false, false], ['grid', 'Rate the places', ['Cafe', 'Bistro'], false, false], ['date', 'When?', null, false, false]]);
  const rs = q('SELECT r.answers, r.created_at, r.email, u.username FROM form_responses r LEFT JOIN users u ON u.id = r.user_id WHERE r.form_id = ? ORDER BY r.created_at').all(form.id);
  assert.deepEqual(rs.map((r) => [r.username, r.email, r.created_at]), [['bo@acme.com', 'bo@acme.com', Date.parse('2025-06-01T10:00:00Z')], [null, null, Date.parse('2025-06-02T11:00:00Z')]]);
  const gridId = JSON.parse(form.questions)[5].id;
  assert.deepEqual(JSON.parse(rs[0].answers), { q1: 'Thursday', q2: ['Nuts', 'Gluten'], q3: 4, q5: 'Looking forward', [gridId]: { Cafe: 'Good', Bistro: 'Bad' }, q8: '2025-06-12' });
  assert.deepEqual(JSON.parse(rs[1].answers), { q1: 'Tuesday' });
  assert.ok(asked.some((a) => a.claims.sub === 'kim@acme.com' && /drive\.readonly .*forms\.body\.readonly .*forms\.responses\.readonly/.test(a.claims.scope)));
  // Google Chat came last: the space as a private channel with Kim and Bo in it, the client's message under their
  // name, Bo's reply in Kim's thread, at the times they were written, all read; Kim and Bo's direct messages in
  // theirs here; Kim's with the client (no account here) left out. Read as each person with Chat's read-only scopes.
  assert.deepEqual(run.chat, { status: 'done', spaces: 2, messages: 5, skipped: 0, left_out: 1, files: 1, reactions: 2 });
  assert.equal(run.chat_error, null);
  const ch = q("SELECT * FROM channels WHERE name = 'launch-team'").get();
  assert.deepEqual([ch.private, ch.topic], [1, 'From Google Chat: Launch Team! · Everything for the launch']);
  assert.deepEqual(q('SELECT u.username FROM channel_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = ? ORDER BY 1').all(ch.id).map((r) => r.username), ['bo@acme.com', 'kim@acme.com']);
  const ms = q('SELECT m.id, m.body, m.bot, m.parent_id, m.created_at, u.username FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.channel_id = ? ORDER BY m.created_at').all(ch.id);
  assert.deepEqual(ms.map((m) => [m.username, m.bot, m.body, m.parent_id === ms[0].id]), [['kim@acme.com', null, 'Kickoff is Monday', false], ['bo@acme.com', null, `I’ll book the room\nbrief.txt: ${ms[1].body.match(/https?:\/\/[^/]+/)?.[0]}/drive?preview=${q("SELECT file_id FROM google_drive_files_brought WHERE gid = 'sf'").get().file_id}\n[Attachment: lost.bin]`, true], [null, 'Chris Client', 'Thanks all, @bo@acme.com and @Chris Client\n[Attachment: card.pdf]', false]]);
  assert.equal(ms[0].created_at, Date.parse('2025-05-01T08:00:00Z'));
  // The picture Bo uploaded into his message is a file of his here, in his "Chat files" folder, and on the message;
  // the one that couldn't be downloaded, and the client's (who has no Drive here), are named instead.
  const sent = JSON.parse(q('SELECT files FROM messages WHERE id = ?').get(ms[1].id).files);
  assert.deepEqual(sent.map((f) => [f.name, f.mime, f.size]), [['photo.png', 'image/png', 9]]);
  const pic = q('SELECT f.name, f.kind, f.storage, p.name AS folder, u.username FROM files f JOIN files p ON p.id = f.parent_id JOIN users u ON u.id = f.owner_id WHERE f.id = ?').get(sent[0].id);
  assert.deepEqual([pic.name, pic.kind, pic.folder, pic.username], ['photo.png', 'file', 'Chat files', 'bo@acme.com']);
  assert.equal(fs.readFileSync(path.join((await import('../src/db.js')).FILES_DIR, pic.storage), 'utf8'), 'PNG bytes');
  assert.equal(q('SELECT files FROM messages WHERE id = ?').get(ms[2].id).files, null);
  // Bo's message was edited at Google: it says so here, with when; the others weren't.
  assert.deepEqual(q('SELECT edited_at FROM messages WHERE channel_id = ? ORDER BY created_at').all(ch.id).map((r) => r.edited_at), [null, Date.parse('2025-05-02T09:30:00Z'), null]);
  // The picture on Kim's packing note at Google is on it here (the recording, and the picture Google wouldn't give, aren't).
  assert.deepEqual(q("SELECT p.mime, p.size FROM note_pictures p JOIN notes n ON n.id = p.note_id WHERE n.title = 'Offsite packing'").all().map((r) => [r.mime, r.size]), [['image/png', 70]]);
  // How Kim had Google Calendar set is how hers is set here: weeks from Monday, no weekends, half-hour events with a
  // reminder 15 minutes before (the pop-up one, not the email), declined events hidden. Bo: what Google said that
  // fits here (a week from Saturday; a 25-minute event isn't a length here). Ana, who had nothing set: left alone.
  const prefsOf = (u) => JSON.parse(q('SELECT cal_prefs FROM users WHERE username = ?').get(u).cal_prefs || 'null');
  const kp = prefsOf('kim@acme.com');
  assert.deepEqual([kp.weekStart, kp.weekends, kp.length, kp.reminders, kp.declined], [1, false, 30, [15], false]);
  const bp = prefsOf('bo@acme.com');
  assert.deepEqual([bp.weekStart, bp.weekends, bp.length, bp.reminders], [6, null, 60, [10]]);
  assert.equal(prefsOf('ana@acme.com'), null);
  // Looked at once: what Kim sets here afterwards stays, whatever Google says on a later run.
  assert.equal(q('SELECT COUNT(*) AS n FROM google_calprefs_seen').get().n >= 2, true);
  // Kim's and Bo's reaction to it at Google is on it here; the client's (no account here) isn't.
  assert.deepEqual(q('SELECT u.username, r.emoji FROM message_reactions r JOIN users u ON u.id = r.user_id WHERE r.message_id = ? ORDER BY 1').all(ms[0].id).map((r) => [r.username, r.emoji]), [['bo@acme.com', '🎉'], ['kim@acme.com', '🎉']]);
  assert.equal(run.links, 1); // (the Drive file attached to Bo’s message: its link leads to the shared drive’s copy here)
  const dm = q('SELECT c.id FROM channels c WHERE c.dm_key IS NOT NULL AND c.id IN (SELECT channel_id FROM google_chat_brought)').get();
  assert.deepEqual(q('SELECT body FROM messages WHERE channel_id = ? ORDER BY created_at').all(dm.id).map((m) => m.body), ['Lunch?', 'Sure']);
  assert.equal(q("SELECT COUNT(*) AS n FROM messages WHERE body = 'Invoice attached'").get().n, 0);
  assert.ok(asked.some((a) => a.claims.sub === 'bo@acme.com' && /chat\.spaces\.readonly .*chat\.memberships\.readonly .*chat\.messages\.readonly/.test(a.claims.scope)));
  const boChans = (await bo('GET', '/api/chat/channels')).body;
  assert.ok(JSON.stringify(boChans).includes('launch-team'), JSON.stringify(boChans).slice(0, 300));
  const asKim = asked.filter((a) => a.claims.sub === 'kim@acme.com' && a.claims.scope.includes('calendar.readonly')).at(-1);
  assert.deepEqual([asKim.signed, asKim.claims.scope], [true, 'https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/contacts.readonly https://www.googleapis.com/auth/drive.readonly']);
  // Kim has her own event, contact and file (in a "From Google" folder), not anyone else's.
  const kimId = q('SELECT id FROM users WHERE username = ?').get('kim@acme.com').id;
  assert.deepEqual(q('SELECT title FROM events WHERE owner_id = ? AND recur_parent IS NULL').all(kimId).map((e) => e.title), ['Review for kim@acme.com', 'On call: Bo']);
  assert.deepEqual(q('SELECT name FROM contacts WHERE owner_id = ?').all(kimId).map((c) => c.name), ['Supplier of kim@acme.com']);
  const files = q('SELECT name FROM files WHERE owner_id = ? ORDER BY name').all(kimId).map((f) => f.name);
  assert.equal(files.some((n) => /^From Google \d{4}-\d{2}-\d{2}$/.test(n)) && files.includes('plan of kim@acme.com.txt'), true, files.join());
  // Admin → Moving here shows it, as done by an admin.
  const row = (await ana('GET', '/api/orgs/current/migration')).body.people.find((p) => p.email === 'kim@acme.com');
  assert.deepEqual([row.data.from, row.data.summary, row.data.by_admin], ['Google', '4 files (1 shared as at Google), 3 of them copies of files shared by people with no account here, 2 events, calendar settings, 1 calendar shared as at Google, 1 contact, 1 contact photo, 1 contact group, 1 other contact, 2 tasks, 2 notes (1 shared as at Google), 1 picture on notes, 2 email signatures, mail forwarding, 1 form (2 responses), 1 form shared with its editors', true]);
  // Shared by name at Google with Bo, as an editor: he has it here the same way. The outside address, the link and the domain are not shares here.
  const boId = q('SELECT id FROM users WHERE username = ?').get('bo@acme.com').id;
  const kimFile = q("SELECT id FROM files WHERE owner_id = ? AND name = 'plan of kim@acme.com.txt'").get(kimId).id;
  assert.deepEqual(q('SELECT user_id, role, direct_role, shared_by FROM shares WHERE file_id = ? AND direct_role IS NOT NULL').all(kimFile).map((r) => ({ ...r })), [{ user_id: boId, role: 'editor', direct_role: 'editor', shared_by: kimId }]);
  assert.equal(q("SELECT COUNT(*) AS n FROM shares s JOIN files f ON f.id = s.file_id WHERE f.owner_id = ? AND s.direct_role IS NOT NULL").get(boId).n, 0); // his own file: not shared with himself
  const kept = JSON.parse(q("SELECT details FROM audit_log WHERE action = 'takeout.restore' AND target = 'kim@acme.com'").get().details);
  assert.deepEqual([kept.drive.shared, kept.drive.not_here], [1, 2]);
  // Her Team rota is shared here as at Google: Bo may change it, Ana sees it; the client and Lou (free/busy only) don't.
  const rota = q("SELECT id FROM user_calendars WHERE owner_id = ? AND name = 'Team rota'").get(kimId);
  assert.deepEqual(q('SELECT u.username, s.can_edit FROM user_calendar_shares s JOIN users u ON u.id = s.user_id WHERE s.calendar_id = ? ORDER BY u.username').all(rota.id).map((r) => [r.username, r.can_edit]), [['ana@acme.com', 0], ['bo@acme.com', 1]]);
  const bosCals = (await bo('GET', '/api/events/calendars')).body;
  assert.deepEqual(bosCals.filter((c) => c.shared).map((c) => [c.name, c.can_edit, c.owner.name]), [['Team rota', true, 'Kim Park']]);
  // What Google knew about each file is kept: the day it was last changed and made, its description, and her star.
  const kimPlan = q("SELECT * FROM files WHERE owner_id = ? AND name = 'plan of kim@acme.com.txt'").get(kimId);
  assert.deepEqual([kimPlan.updated_at, kimPlan.created_at, kimPlan.description], [Date.parse('2025-01-01T00:00:00Z'), Date.parse('2024-12-01T00:00:00Z'), 'The plan for Q1']);
  assert.equal(q('SELECT COUNT(*) AS n FROM file_stars WHERE user_id = ? AND file_id = ?').get(kimId, kimPlan.id).n, 1);
  assert.equal(q('SELECT COUNT(*) AS n FROM file_stars s JOIN files f ON f.id = s.file_id WHERE f.name LIKE ?').get('plan of %').n, 1); // nobody else's
  assert.equal(q("SELECT updated_at FROM files WHERE name = 'brief.txt'").get().updated_at, Date.parse('2024-05-05T00:00:00Z')); // in the shared drive too
  // Again: those done are skipped (their Drive would come twice); only Lou is tried.
  await ana('POST', '/api/orgs/current/migration/google/bring', {});
  const second = await finished();
  assert.deepEqual(second.people.map((p) => p.status), ['skipped', 'skipped', 'skipped', 'error']);
  assert.deepEqual(second.drives.map((d) => d.status), ['skipped', 'skipped']); // not brought twice
  assert.deepEqual(second.groups, { status: 'done', groups: 1, created: 0, members: 0, left_out: 1 }); // nor the group
  assert.equal(q("SELECT COUNT(*) AS n FROM groups WHERE name = 'Everyone'").get().n, 1);
  assert.deepEqual(second.chat, { status: 'done', spaces: 0, messages: 0, skipped: 2, left_out: 1 }); // nor the conversations
  assert.equal(q("SELECT COUNT(*) AS n FROM messages WHERE body = 'Lunch?'").get().n, 1);
  assert.equal(q("SELECT COUNT(*) AS n FROM files WHERE name = 'Marketing' AND is_drive = 1").get().n, 1);
  assert.equal(q('SELECT COUNT(*) AS n FROM files WHERE owner_id = ? AND name LIKE ?').get(kimId, 'From Google%').n, 1);
  // Including those already brought, later: only what is new at Google comes. Kim's new file, in a folder of its own;
  // the file and the task list she already has don't come twice.
  // (Kim changed her packing list here in the meantime; at Google both her notes were changed)
  q("UPDATE notes SET updated_at = ?, title = 'Offsite packing (mine)' WHERE title = 'Offsite packing' AND owner_id = ?").run(Date.now(), kimId);
  moreAtGoogle = true;
  await ana('POST', '/api/orgs/current/migration/google/bring', { again: true });
  const third = await finished();
  // Ana's copy of Bo's weekly sync is still at Google, but doesn't come back: she is a guest of his, here.
  assert.deepEqual(q("SELECT u.username FROM events e JOIN users u ON u.id = e.owner_id WHERE e.ical_uid = 'sync@google.com'").all().map((e) => e.username), ['bo@acme.com']);
  assert.equal(q("SELECT COUNT(*) AS n FROM event_guests g JOIN events e ON e.id = g.event_id WHERE e.ical_uid = 'sync@google.com'").get().n, 1);
  moreAtGoogle = false;
  // The shared drive too: its new file comes into it, in a folder of its own with the folder it is in; the old one isn't doubled.
  // Another new one there that Google won't give is named, and doesn't stop the first (nor is it remembered as brought).
  assert.deepEqual(third.drives.map((d) => [d.name, d.status, d.summary]), [['Marketing', 'done', '1 new file, 1 file couldn’t be downloaded from Google (lost.txt): tried again on the next run'], ['Old/Empty', 'skipped', undefined]]);
  const mkDrive = q("SELECT id FROM files WHERE name = 'Marketing' AND is_drive = 1").get().id;
  const under = (id) => q('SELECT id, name FROM files WHERE parent_id = ? AND trashed = 0 ORDER BY name').all(id);
  assert.deepEqual(under(mkDrive).map((f) => f.name.replace(/\d{4}-\d\d-\d\d/, 'DATE')), ['Campaigns', 'New from Google DATE']);
  const inNew = under(under(under(mkDrive)[1].id)[0].id);
  assert.deepEqual([under(under(mkDrive)[1].id).map((f) => f.name), inNew.map((f) => f.name), under(under(mkDrive)[0].id).map((f) => f.name)], [['Campaigns'], ['spend.txt'], ['brief.txt']]);
  // Bo, a member of the drive, can open the new file.
  assert.equal((await bo('GET', `/api/files/${inNew[0].id}`)).status, 200);
  assert.deepEqual(q("SELECT gid FROM google_drive_files_brought WHERE gid IN ('sf2', 'sf3')").all().map((r) => r.gid), ['sf2']);
  // Verify the move names it, under its shared drive.
  moreAtGoogle = true;
  assert.deepEqual((await ana('GET', '/api/orgs/current/migration/google/verify')).body.drives.map(({ members, ...d }) => [d, members.google === members.here])[0], [{ name: 'Marketing', files: { google: 3, here: 2, missing: ['lost.txt'] }, ok: false }, true]);
  moreAtGoogle = false;
  // What Google wouldn't give is gathered in one place: a line under Ready to switch?, and a row in the report.
  const { switchChecklist: checklist } = await import('../src/migrate/googledomain.js');
  const stillThere = (await checklist(q('SELECT org_id FROM users WHERE id = ?').get(kimId).org_id)).find((s) => s.key === 'missing');
  assert.deepEqual([stillThere.ok, stillThere.detail], [false, '1 file didn’t come from Google in the last run (lost.txt (Marketing)): Bring what’s new since tries it again (the report says why it didn’t come)']);
  assert.ok((await ana('GET', '/api/orgs/current/migration/google/report')).body.csv.includes('\r\nStill at Google,1 file that didn’t come,,Not brought,,lost.txt (Marketing). Bring what’s new since tries it again\r\n'));
  assert.deepEqual(third.people.map((p) => p.status), ['done', 'done', 'done', 'error']);
  assert.match(third.people.find((p) => p.email === 'kim@acme.com').summary, /^1 new file\b/);
  const kimFiles = (name) => q('SELECT COUNT(*) AS n FROM files WHERE owner_id = ? AND name = ?').get(kimId, name).n;
  assert.deepEqual([kimFiles('plan of kim@acme.com.txt'), kimFiles('budget.txt')], [1, 1]);
  assert.equal(q('SELECT COUNT(*) AS n FROM files WHERE owner_id = ? AND name LIKE ?').get(kimId, 'From Google%').n, 2);
  assert.equal(q("SELECT COUNT(*) AS n FROM task_lists WHERE owner_id = ? AND name = 'Purchasing'").get(kimId).n, 1);
  // The task added to that list at Google since is added to the list here, after the ones that were there.
  assert.deepEqual(q("SELECT t.title, t.due FROM tasks t JOIN task_lists l ON l.id = t.list_id WHERE l.owner_id = ? AND l.name = 'Purchasing' ORDER BY t.position").all(kimId).map((t) => [t.title, t.due]), [['Order paper', '2025-07-01'], ['Renew contract', null], ['Book the courier', '2025-08-01']]);
  assert.match(third.people.find((p) => p.email === 'kim@acme.com').summary, /\b1 task, 1 task ticked off\b/);
  // Order paper was ticked off at Google since: ticked here too, at the time it was there, and only once.
  assert.deepEqual(q("SELECT t.title, t.done_at FROM tasks t JOIN task_lists l ON l.id = t.list_id WHERE l.owner_id = ? AND l.name = 'Purchasing' AND t.done_at IS NOT NULL ORDER BY t.position").all(kimId).map((t) => t.title), ['Order paper', 'Renew contract']);
  assert.equal(q("SELECT done_at FROM tasks WHERE title = 'Order paper' AND created_by = ?").get(kimId).done_at, Date.parse('2025-07-02T10:00:00.000Z'));
  assert.equal(q('SELECT COUNT(*) AS n FROM forms WHERE owner_id = ?').get(kimId).n, 1); // nor her form
  // What Kim wrote to Bo in Google Chat since is added to their direct messages here, after what was there; nothing twice.
  assert.deepEqual(third.chat, { status: 'done', spaces: 0, messages: 2, skipped: 2, left_out: 1, updated: 2, joined: 1 });
  // Bo's reply in the space's first thread is under that thread here; and Ana, who joined the space at Google, is in the channel.
  assert.deepEqual(q("SELECT p.body AS under FROM messages m JOIN messages p ON p.id = m.parent_id WHERE m.body = 'Room is booked'").all().map((r) => r.under), ['Kickoff is Monday']);
  assert.deepEqual(q("SELECT u.username FROM channel_members cm JOIN users u ON u.id = cm.user_id JOIN channels c ON c.id = cm.channel_id WHERE c.topic LIKE 'From Google Chat: Launch%' ORDER BY 1").all().map((r) => r.username), ['ana@acme.com', 'bo@acme.com', 'kim@acme.com']);
  assert.deepEqual(q("SELECT m.body FROM messages m JOIN channels c ON c.id = m.channel_id WHERE c.dm_key IS NOT NULL ORDER BY m.created_at").all().map((m) => m.body), ['Lunch?', 'Sure', 'Same place as last time']);
  // The response her form got at Google since is added to the form here (Ana's, as Ana); the two it had aren't doubled.
  const lunch = q('SELECT id FROM forms WHERE owner_id = ?').get(kimId).id;
  const got3 = q('SELECT r.answers, u.username FROM form_responses r LEFT JOIN users u ON u.id = r.user_id WHERE r.form_id = ? ORDER BY r.created_at').all(lunch);
  assert.deepEqual([got3.length, got3[2].username, JSON.parse(got3[2].answers).q1], [3, 'ana@acme.com', 'Tuesday']);
  assert.match(third.people.find((p) => p.email === 'kim@acme.com').summary, /, 1 note updated, 1 note changed here too \(left as here\), 1 new form response$/);
  // Her Keep note changed at Google since has its new text here, and isn't a second note; the one she changed here is left.
  assert.deepEqual(q('SELECT title, body, updated_at FROM notes WHERE owner_id = ? ORDER BY title').all(kimId).map((n) => [n.title, n.body]), [['Offsite packing (mine)', ''], ['Supplier call', 'Ask about lead times\nand the discount\nCall back Friday']]);
  // (her notes put back as they were at Google before, for the tests below)
  q("UPDATE notes SET title = 'Offsite packing' WHERE title = 'Offsite packing (mine)'").run();
  q("UPDATE notes SET body = ? WHERE title = 'Supplier call' AND owner_id = ?").run('Ask about lead times\nand the discount', kimId);
  for (const [gid, was] of [['notes/n1', '2025-03-01T11:00:00Z'], ['notes/n2', '2025-03-03T10:00:00Z']]) q('UPDATE google_notes_brought SET updated = ?, here_at = (SELECT updated_at FROM notes WHERE id = note_id) WHERE user_id = ? AND gid = ?').run(was, kimId, gid);
  const anaId = q("SELECT id FROM users WHERE username = 'ana@acme.com'").get().id;
  assert.equal(q('SELECT COUNT(*) AS n FROM files WHERE owner_id = ? AND name LIKE ?').get(anaId, 'From Google%').n, 1); // nothing new: no second folder
  // A file changed at Google since it was brought: the copy here becomes the newer one, what was here kept as a version.
  // Bo changed his copy here in the meantime: his is left as it is.
  const planOf = (who) => q("SELECT f.* FROM files f JOIN users u ON u.id = f.owner_id WHERE u.username = ? AND f.name LIKE 'plan of %'").get(who);
  const text = (f) => fs.readFileSync(path.join(process.env.DATA_DIR, 'files', f.storage), 'utf8');
  q('UPDATE files SET updated_at = ? WHERE id = ?').run(Date.now() + 5000, planOf('bo@acme.com').id);
  // Everyone's Review was moved at Google too (to the next day, in Room 4): moved here; Bo renamed his here, so his is left.
  const review = (who) => q("SELECT e.title, e.start, e.location FROM events e JOIN users u ON u.id = e.owner_id WHERE u.username = ? AND e.ical_uid LIKE 'e-%'").get(who);
  q("UPDATE events SET title = 'Review (prep first)' WHERE ical_uid = 'e-bo@acme.com@google.com'").run();
  // Their supplier got a phone number at Google too; Bo had already written a note on his here.
  q("UPDATE contacts SET notes = 'Ask for Sam' WHERE owner_id = (SELECT id FROM users WHERE username = 'bo@acme.com')").run();
  // Ana's client answered here meanwhile (maybe), and Ana invited someone herself here.
  const anaReview = q("SELECT id FROM events WHERE ical_uid = 'e-ana@acme.com@google.com'").get().id;
  q("UPDATE event_outside_guests SET status = 'maybe' WHERE event_id = ? AND email = 'client@elsewhere.example'").run(anaReview);
  q("INSERT INTO event_outside_guests (event_id, email, status, token) VALUES (?, 'added-here@elsewhere.example', 'needs', 'tok-added-here')").run(anaReview);
  // (the reviews are green at Google now too: Ana's and Kim's here follow; Bo's, changed here, doesn't)
  // Kim stopped sharing her plan with Bo here.
  q('DELETE FROM shares WHERE file_id = ? AND user_id = (SELECT id FROM users WHERE username = ?)').run(kimPlan.id, 'bo@acme.com');
  // Kim set a reminder of her own on her review here.
  const kimReview = q("SELECT id, owner_id FROM events WHERE ical_uid = 'e-kim@acme.com@google.com'").get();
  q('INSERT INTO event_reminders (event_id, user_id, minutes) VALUES (?, ?, 5)').run(kimReview.id, kimReview.owner_id);
  editedAtGoogle = true;
  editBroken = true;
  await ana('POST', '/api/orgs/current/migration/google/bring', { again: true });
  const fourth = await finished();
  editBroken = false;
  // The plans are shared with Ana by name at Google now: Kim's is here too (to comment); Bo, whom Kim took off here, isn't put back.
  assert.deepEqual(q('SELECT u.username, s.direct_role FROM shares s JOIN users u ON u.id = s.user_id WHERE s.file_id = ? AND s.direct_role IS NOT NULL ORDER BY 1').all(kimPlan.id).map((s) => Object.values(s)), [['ana@acme.com', 'commenter']]);
  // The reviews are marked free at Google now, with a reminder 20 minutes before: so are Ana's and Kim's here, but
  // Kim keeps the reminder she set here; Bo's, changed here, is left alone.
  assert.deepEqual(q("SELECT e.ical_uid, e.show_as, (SELECT group_concat(minutes) FROM event_reminders r WHERE r.event_id = e.id) AS rem FROM events e WHERE e.ical_uid LIKE 'e-%' ORDER BY 1").all().map((e) => Object.values(e)),
    [['e-ana@acme.com@google.com', 'free', '20'], ['e-bo@acme.com@google.com', null, null], ['e-kim@acme.com@google.com', 'free', '5']]);
  assert.deepEqual(q("SELECT color FROM events WHERE ical_uid LIKE 'e-%' ORDER BY ical_uid").all().map((e) => e.color), ['#33b679', null, '#33b679']);
  // Her meeting is in the Boardroom at Google now: Room 4 is given up here and the Boardroom booked.
  assert.deepEqual(q('SELECT r.name, er.status FROM event_rooms er JOIN rooms r ON r.id = er.room_id WHERE er.event_id = ?').all(anaReview).map((r) => Object.values(r)), [['Boardroom', 'yes']]);
  // Her meeting's guests are as at Google now: Kim's yes, Bo taken off, the partner invited since; the client's answer
  // given here is kept, and so is the guest Ana added here.
  assert.deepEqual(q('SELECT u.username, g.status FROM event_guests g JOIN users u ON u.id = g.user_id WHERE g.event_id = ?').all(anaReview).map((g) => `${g.username} ${g.status}`), ['kim@acme.com yes']);
  assert.deepEqual(q('SELECT email, status FROM event_outside_guests WHERE event_id = ? ORDER BY email').all(anaReview).map((g) => `${g.email} ${g.status}`), ['added-here@elsewhere.example needs', 'client@elsewhere.example maybe', 'new@partner.example maybe']);
  assert.deepEqual(q("SELECT u.username, c.phone, c.notes FROM contacts c JOIN users u ON u.id = c.owner_id WHERE c.email = 'supplier@example.com' ORDER BY u.username").all().map((c) => [c.username, c.phone, c.notes]),
    [['ana@acme.com', '+1 555 0100', null], ['bo@acme.com', null, 'Ask for Sam'], ['kim@acme.com', '+1 555 0100', null]]);
  assert.deepEqual(['ana@acme.com', 'bo@acme.com', 'kim@acme.com'].map((w) => Object.values(review(w))), [
    ['Review for ana@acme.com', Date.parse('2026-12-04T14:00:00Z'), 'Room 4'], ['Review (prep first)', Date.parse('2026-12-03T09:00:00Z'), null], ['Review for kim@acme.com', Date.parse('2026-12-04T14:00:00Z'), 'Room 4']]);
  assert.equal(q("SELECT COUNT(*) AS n FROM events WHERE ical_uid LIKE 'e-%'").get().n, 3); // moved, not added again
  // The shared drive's file changed at Google too: updated the same way; and Ana, made an editor of it there, is one here.
  assert.deepEqual(fourth.drives.map((d) => [d.name, d.status, d.summary]), [['Marketing', 'done', '1 file updated, 1 file moved to the bin (gone at Google)'], ['Old/Empty', 'skipped', undefined]]);
  // (spend.txt isn't in the shared drive at Google any more: in the bin here; brief.txt, still there, stays)
  assert.deepEqual(q("SELECT name, trashed FROM files WHERE name IN ('spend.txt', 'brief.txt') ORDER BY name").all().map((f) => [f.name, f.trashed]), [['brief.txt', 0], ['spend.txt', 1]]);
  const briefNow = q("SELECT * FROM files WHERE name = 'brief.txt'").get();
  assert.deepEqual([fs.readFileSync(path.join(process.env.DATA_DIR, 'files', briefNow.storage), 'utf8'), briefNow.version, briefNow.updated_at], ['brief, second draft\n', 2, Date.parse('2024-08-08T00:00:00Z')]);
  assert.equal(q("SELECT s.direct_role FROM shares s JOIN files f ON f.id = s.file_id JOIN users u ON u.id = s.user_id WHERE f.name = 'Marketing' AND f.is_drive = 1 AND u.username = 'ana@acme.com'").get().direct_role, 'editor');
  assert.deepEqual(fourth.people.slice(0, 3).map((p) => p.summary), ['no new files, 1 changed file couldn’t be downloaded from Google (plan of ana@acme.com.txt): tried again on the next run, 1 event updated, 1 event made private (as at Google), 1 event’s reminders, colour and free/busy brought up to date, 1 meeting’s rooms brought up to date, 1 meeting’s guests brought up to date, 1 contact updated', 'no new files, 1 file changed here too (left as here), 1 file shared with more people (as at Google), 1 event changed here too (left as here), 1 event made private (as at Google), 1 contact changed here too (left as here)', 'no new files, 1 file updated, 1 file moved to the bin (gone at Google), 1 file shared with more people (as at Google), 1 event updated, 1 event removed (gone at Google), 1 event made private (as at Google), 1 event’s reminders, colour and free/busy brought up to date, 1 contact updated']);
  // The reviews were made private at Google since: private here too, also Bo's, which he had renamed here.
  assert.deepEqual(q("SELECT private FROM events WHERE ical_uid LIKE 'e-%' ORDER BY ical_uid").all().map((e) => e.private), [1, 1, 1]);
  // Kim's budget.txt isn't in her Google Drive any more: it is in her bin here (where she can put it back); her plan stays.
  assert.deepEqual(q("SELECT name, trashed FROM files WHERE owner_id = ? AND kind = 'file' AND name IN ('budget.txt', 'plan of kim@acme.com.txt') ORDER BY name").all(kimId).map((f) => [f.name, f.trashed]), [['budget.txt', 1], ['plan of kim@acme.com.txt', 0]]);
  // Kim's On call was deleted at Google since: gone here too (her Review, still at Google, stays).
  assert.deepEqual(q('SELECT title FROM events WHERE owner_id = ? ORDER BY title').all(kimId).map((e) => e.title), ['Review for kim@acme.com']);
  assert.deepEqual(['ana@acme.com', 'bo@acme.com', 'kim@acme.com'].map((w) => [text(planOf(w)), planOf(w).version, q('SELECT COUNT(*) AS n FROM file_versions WHERE file_id = ?').get(planOf(w).id).n]),
    [['plan\n', 1, 0], ['plan\n', 1, 0], ['plan, second draft\n', 2, 1]]); // (Google wouldn't give Ana's newer copy this time: hers stays as it was, and the rest of the run went on)
  const keptVersion = q('SELECT storage FROM file_versions WHERE file_id = ?').get(planOf('kim@acme.com').id);
  assert.equal(text(keptVersion), 'plan\n');
  assert.equal(planOf('kim@acme.com').updated_at, Date.parse('2025-06-01T00:00:00Z')); // its newer day at Google
  assert.equal(q("SELECT COUNT(*) AS n FROM files WHERE name LIKE 'plan of kim%'").get().n, 1);
  // Once more with nothing changed since: nothing is updated again.
  await ana('POST', '/api/orgs/current/migration/google/bring', { again: true });
  const fifth = await finished();
  assert.equal(fifth.people[2].summary, 'no new files');
  // Ana's newer copy, which Google gives now, comes on this run.
  assert.equal(fifth.people[0].summary, 'no new files, 1 file updated');
  assert.deepEqual([text(planOf('ana@acme.com')), planOf('ana@acme.com').version], ['plan, second draft\n', 2]);
  // Ana's plan changes at Google once more, to something bigger than the storage she has here: the copy here stays,
  // her line says so, and the rest of the run goes on; with more storage, the next run brings the newer one.
  editedAgain = true;
  q("UPDATE users SET drive_quota_mb = 1 WHERE username = 'ana@acme.com'").run();
  await ana('POST', '/api/orgs/current/migration/google/bring', { again: true });
  const sixth = await finished();
  assert.equal(sixth.people[0].summary, 'no new files, 1 changed file didn’t fit in the storage here (plan of ana@acme.com.txt): the copy here stays; with more storage, the next run brings the newer one');
  assert.deepEqual([sixth.people[0].missing, sixth.people[0].missing_names, sixth.people[2].status], [1, ['plan of ana@acme.com.txt'], 'done']);
  assert.deepEqual([text(planOf('ana@acme.com')), planOf('ana@acme.com').version], ['plan, second draft\n', 2]);
  q("UPDATE users SET drive_quota_mb = NULL WHERE username = 'ana@acme.com'").run();
  await ana('POST', '/api/orgs/current/migration/google/bring', { again: true });
  assert.equal((await finished()).people[0].summary, 'no new files, 1 file updated');
  assert.deepEqual([planOf('ana@acme.com').size, planOf('ana@acme.com').version], [1500000, 3]);
  assert.deepEqual(fifth.drives.map((d) => d.status), ['skipped', 'skipped']);
  assert.equal(planOf('kim@acme.com').version, 2);
  // The data scopes not delegated: it stops at the first person and says which to add.
  dataAllowed = false;
  await ana('POST', '/api/orgs/current/migration/google/bring', { again: true });
  const stopped = await finished();
  assert.match(stopped.error, /Domain-wide delegation.*calendar\.readonly, .*contacts\.readonly, .*drive\.readonly/);
  assert.equal(stopped.people.every((p) => p.status === 'waiting'), true);
  dataAllowed = true;
  // The people Kim had written to at Google (her Other contacts) are suggested here: not a colleague, a contact of hers or herself; once.
  assert.deepEqual(q('SELECT email, name, times FROM other_contacts WHERE owner_id = ?').all(q('SELECT id FROM users WHERE username = ?').get('kim@acme.com').id).map((r) => ({ ...r })), [{ email: 'dana@dealer.example', name: 'Dana Dealer', times: 1 }]);
  assert.equal(q('SELECT COUNT(*) AS n FROM other_contacts').get().n, 1);
  // Where Ana said she works on her Google calendar is her working location here: home on Tuesdays and Thursdays, and the Leeds office on a day next week. Once: no one else got any.
  assert.deepEqual(JSON.parse(q('SELECT workloc_week FROM users WHERE id = ?').get(anaId).workloc_week), { 2: 'home', 4: 'home' });
  assert.deepEqual(q('SELECT user_id, date, place, label FROM work_locations').all().map((r) => ({ ...r })), [{ user_id: anaId, date: SOON, place: 'office', label: 'Leeds office' }]);
  assert.equal(q('SELECT COUNT(*) AS n FROM users WHERE workloc_week IS NOT NULL').get().n, 1);
  // A file someone outside the company had shared with Kim is hers here, as a copy in a folder of its own (once over
  // all these runs), and so is a folder of theirs with what is in it; not a colleague's (that one is shared here as at Google).
  // The outsider stopped sharing them at Google since: the copies stay (not binned as a file of her own deleted there would be).
  assert.deepEqual(q("SELECT f.name, p.name AS folder, f.size, u.username FROM files f JOIN files p ON p.id = f.parent_id JOIN users u ON u.id = f.owner_id WHERE f.trashed = 0 AND f.name IN ('Price list.txt', 'From Bo.txt', 'Their folder', 'Terms.txt', 'Handover.txt') ORDER BY f.name").all().map((r) => ({ ...r })),
    [{ name: 'Handover.txt', folder: 'Shared with me at Google', size: 9, username: 'kim@acme.com' }, { name: 'Price list.txt', folder: 'Shared with me at Google', size: 7, username: 'kim@acme.com' }, { name: 'Terms.txt', folder: 'Their folder', size: 6, username: 'kim@acme.com' }, { name: 'Their folder', folder: 'Shared with me at Google', size: 0, username: 'kim@acme.com' }]);
  assert.equal(q("SELECT COUNT(*) AS n FROM shares s JOIN files f ON f.id = s.file_id WHERE f.name IN ('Price list.txt', 'Their folder', 'Terms.txt')").get().n, 0);
  // The file of Bo's that Google wouldn't give on the first run (his line said so, and the rest of his Drive came) came on a later one, once.
  assert.deepEqual(q("SELECT f.size, u.username FROM files f JOIN users u ON u.id = f.owner_id WHERE f.name = 'Broken.txt' AND f.trashed = 0").all().map((r) => ({ ...r })), [{ size: 7, username: 'bo@acme.com' }]);
  // So did the one there was no room for at first, once he had more storage.
  assert.deepEqual(q("SELECT f.size, u.username FROM files f JOIN users u ON u.id = f.owner_id WHERE f.name = 'Video.bin' AND f.trashed = 0").all().map((r) => ({ ...r })), [{ size: 1500000, username: 'bo@acme.com' }]);
  // The photo Kim gave her supplier at Google is on the contact here; it was fetched once over all these runs, and
  // the letter Google draws for a contact without a photo was never asked for.
  assert.deepEqual(q('SELECT p.mime FROM contact_photos p JOIN contacts c ON c.id = p.contact_id WHERE c.owner_id = ?').all(kimId).map((r) => r.mime), ['image/png']);
  assert.equal(q('SELECT COUNT(*) AS n FROM contact_photos').get().n, 1);
  assert.deepEqual(photoAsks, ['/photo/p1']);
});

test('with mail set up here, the run starts each person’s Gmail import too, as them; Gmail’s scope missing is said once', async () => {
  const { bringEveryone, googleDomainOf } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const req = { user: admin, ip: '127.0.0.1' };
  const settle = async () => { for (let i = 0; i < 200; i++) { const r = googleDomainOf(admin.org_id).run; if (r.status === 'done') return JSON.parse(JSON.stringify(r)); await new Promise((x) => setTimeout(x, 50)); } throw new Error('never finished'); };
  // Everyone's calendars, contacts and Drive came earlier, so only mail is left to do: nobody's Drive comes twice.
  const started = [], renewals = [];
  const files = q('SELECT COUNT(*) AS n FROM files').get().n;
  bringEveryone(req, { mail: true, start: async (user, o) => { if (user.username === 'bo@acme.com') throw new Error('The mail server didn’t accept the sign-in'); renewals.push(o.renew); started.push([user.username, o.host, o.port, o.username, o.accessToken]); } });
  const run = await settle();
  assert.equal(run.mail, true);
  assert.deepEqual(run.people.map((p) => [p.name, p.status, p.mail, p.mail_error]), [['Ana Admin', 'done', 'started', undefined], ['Bo Lind', 'done', undefined, 'The mail server didn’t accept the sign-in'], ['Kim Park', 'done', 'started', undefined], ['Lou Local', 'error', undefined, undefined]]);
  assert.deepEqual(started, [['ana@acme.com', 'imap.gmail.com', 993, 'ana@acme.com', 'tok:ana@acme.com'], ['kim@acme.com', 'imap.gmail.com', 993, 'kim@acme.com', 'tok:kim@acme.com']]);
  assert.ok(asked.some((a) => a.claims.sub === 'kim@acme.com' && a.claims.scope === 'https://mail.google.com/'));
  // Google's access lasts an hour: each import is given a way to get a fresh one, as that person, for a long mailbox.
  assert.equal(await renewals[1](), 'tok:kim@acme.com');
  assert.deepEqual(asked.at(-1).claims, { ...asked.at(-1).claims, sub: 'kim@acme.com', scope: 'https://mail.google.com/' });
  assert.equal(q('SELECT COUNT(*) AS n FROM files').get().n, files);
  // Gmail's scope not delegated: said once with the scope to add, and nobody's mail is tried after the first.
  mailAllowed = false;
  const tried = [];
  bringEveryone(req, { mail: true, start: async (user) => { tried.push(user.username); } });
  const noMail = await settle();
  assert.match(noMail.mail_error, /Domain-wide delegation.*https:\/\/mail\.google\.com\//);
  assert.deepEqual([tried, noMail.error], [[], null]);
  assert.equal(asked.filter((a) => a.claims.scope === 'https://mail.google.com/').length, 5); // ana, bo, kim before, the fresh one asked for above; one refusal now
  mailAllowed = true;
  // Chat's scopes not delegated: the rest is done, and it says which scopes to add. The Chat API off: it says that.
  chatAllowed = false;
  bringEveryone(req, { mail: false });
  const noChat = await settle();
  assert.match(noChat.chat_error, /^Chat history wasn’t brought\. .*Domain-wide delegation.*chat\.spaces\.readonly, .*chat\.messages\.readonly$/);
  assert.deepEqual([noChat.chat, noChat.error, noChat.drives.length], [null, null, 2]);
  chatAllowed = true; chatOn = false;
  bringEveryone(req, { mail: false });
  const off = await settle();
  assert.match(off.chat_error, /^Chat history wasn’t brought: Google Chat API has not been used.*Chat app configured/);
  chatOn = true;
  // The Forms scopes not delegated: everyone's other things still come, and it says which scopes to add, once.
  formsAllowed = false;
  bringEveryone(req, { mail: false, again: true });
  const noForms = await settle();
  assert.match(noForms.forms_error, /^Google Forms weren’t brought\. .*Domain-wide delegation.*forms\.body\.readonly, .*forms\.responses\.readonly$/);
  assert.deepEqual(noForms.people.slice(0, 3).map((p) => p.status), ['done', 'done', 'done']);
  assert.equal(asked.filter((a) => /forms\.body/.test(a.claims.scope)).at(-2).claims.sub !== asked.filter((a) => /forms\.body/.test(a.claims.scope)).at(-1).claims.sub, true); // asked once this run
  formsAllowed = true;
  // Google won't list the groups: said in its words, and everything else still comes.
  groupsOn = false;
  bringEveryone(req, { mail: false });
  const noGroups = await settle();
  assert.match(noGroups.groups_error, /^Groups weren’t brought: Google wouldn’t list the groups \(Not Authorized/);
  assert.deepEqual([noGroups.groups, noGroups.error, noGroups.chat.status], [null, null, 'done']);
  groupsOn = true;
});

test('Check what Google allows: each kind of access is asked for and read once, and what is missing says what to set', async () => {
  const all = (await ana('GET', '/api/orgs/current/migration/google/check')).body.checks;
  // The check is remembered in the database (not in memory: a restart keeps it), and the card is told when it was and what it found.
  const seenAt = (await ana('GET', '/api/orgs/current/migration/google')).body.checked;
  assert.deepEqual([seenAt.failing, seenAt.labels, Date.now() - seenAt.at < 60e3], [0, [], true]);
  const kept = q("SELECT g_checked FROM orgs WHERE id = (SELECT org_id FROM users WHERE username = 'ana@acme.com')").get().g_checked;
  assert.ok(JSON.parse(kept).checks.length === all.length && !/PRIVATE KEY/.test(kept));
  assert.deepEqual(all.map((c) => [c.key, c.ok]), [['people', true], ['groups', true], ['data', true], ['calendar', true], ['contacts', true], ['drive', true], ['drives', true], ['room', true], ['calsharing', true], ['tasks', true], ['signatures', true], ['keep', true], ['forms', true], ['mail', false], ['chat', true], ['rooms', true], ['others', true]]);
  assert.deepEqual([all[13].skipped, all[13].problem], [true, 'Mail isn’t set up on this server, so mail would be left out']);
  // Will everyone's Drive fit here? What each person's Drive holds at Google was read as them (not the suspended one).
  // The shared drives' files are counted too (by the sizes Google lists).
  assert.equal(all[7].note, '5 people’s Drives and 2 shared drives hold about 11 KB at Google: it fits here');
  // Bo's holds more than the storage he has here, and all of them more than the company has: both said before the move.
  bigDrives = true;
  q("UPDATE users SET drive_quota_mb = 2 WHERE username = 'bo@acme.com'").run();
  const orgOf = q("SELECT org_id FROM users WHERE username = 'ana@acme.com'").get().org_id;
  const tightRoom = (await ana('GET', '/api/orgs/current/migration/google/check')).body.checks.find((c) => c.key === 'room');
  assert.equal(tightRoom.ok, false);
  assert.match(tightRoom.problem, /^Bo Lind’s Drive holds about 3\.0 MB at Google, with \d[\d.]* (KB|MB) free of their 2 MB here\. Give more storage here first/);
  q("UPDATE users SET drive_quota_mb = NULL WHERE username = 'bo@acme.com'").run();
  const quotaWas = q('SELECT quota_mb FROM orgs WHERE id = ?').get(orgOf).quota_mb;
  q('UPDATE orgs SET quota_mb = 1 WHERE id = ?').run(orgOf);
  assert.match((await ana('GET', '/api/orgs/current/migration/google/check')).body.checks.find((c) => c.key === 'room').problem, /^5 people’s Drives and 2 shared drives hold about 3\.0 MB at Google, with \d[\d.]* (KB|MB) free of the company’s 1 MB here\. Give more storage/);
  q('UPDATE orgs SET quota_mb = ? WHERE id = ?').run(quotaWas, orgOf);
  bigDrives = false;
  // Chat's scopes not delegated, the Chat API off, and Google not listing groups: each said, the rest still checked.
  chatAllowed = false; groupsOn = false;
  const some = (await ana('GET', '/api/orgs/current/migration/google/check')).body.checks;
  assert.deepEqual(some.filter((c) => !c.ok && !c.skipped).map((c) => c.key), ['groups', 'chat']);
  assert.match(some.find((c) => c.key === 'chat').problem, /^Not delegated yet\. Scopes to add: .*chat\.spaces\.readonly, .*chat\.messages\.readonly$/);
  assert.match(some.find((c) => c.key === 'groups').problem, /^Not Authorized.*must be an administrator at Google.*to list groups\)$/);
  // A whole-company move asked for now is refused by the server itself, with what needs setting: nothing is moved.
  const runAt = async () => (await ana('GET', '/api/orgs/current/migration/google')).body.run;
  const idle = async () => { for (let i = 0; i < 200; i++) { const r = await runAt(); if (r?.status !== 'running') return r; await new Promise((x) => setTimeout(x, 50)); } throw new Error('the run never finished'); };
  const wasAt = (await runAt()).started_at;
  const refused = await ana('POST', '/api/orgs/current/migration/google/bring', {});
  assert.deepEqual([refused.status, refused.body.error, refused.body.checks.filter((c) => !c.ok && !c.skipped).map((c) => c.key)],
    [412, 'Nothing was moved: 2 things need setting first (Groups, Google Chat history). Check what Google allows says how; Move anyway leaves them out', ['groups', 'chat']]);
  assert.equal((await runAt()).started_at, wasAt);
  // Told to go ahead anyway, it does (those parts are left out); what is new since isn't held up by the check either.
  const anyway = await ana('POST', '/api/orgs/current/migration/google/bring', { anyway: true });
  assert.equal(anyway.status, 202);
  assert.notEqual((await idle()).started_at, wasAt);
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/bring', { again: true })).status, 202);
  await idle();
  // Once it is set at Google, the move starts without being told anyway: the server looks again, not at what it saw before.
  chatAllowed = true; groupsOn = true;
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/bring', {})).status, 202);
  await idle();
  chatAllowed = true; groupsOn = true; chatOn = false;
  const off = (await ana('GET', '/api/orgs/current/migration/google/check')).body.checks;
  const offSeen = (await ana('GET', '/api/orgs/current/migration/google')).body.checked;
  assert.deepEqual([offSeen.failing, offSeen.labels], [off.filter((c) => !c.ok && !c.skipped).length, off.filter((c) => !c.ok && !c.skipped).slice(0, 4).map((c) => c.label)]);
  assert.ok(offSeen.failing > 0);
  assert.match(off.find((c) => c.key === 'chat').problem, /Google Chat API has not been used.*turn on the Google Chat API, with a Chat app configured, in the service account’s Google Cloud project\)$/);
  chatOn = true;
  // The data scopes not delegated: said once, and the reads that need them aren't tried.
  dataAllowed = false;
  const noData = (await ana('GET', '/api/orgs/current/migration/google/check')).body.checks;
  assert.deepEqual(noData.map((c) => c.key), ['people', 'groups', 'data', 'calsharing', 'tasks', 'signatures', 'keep', 'forms', 'mail', 'chat', 'rooms', 'others']);
  assert.match(noData[2].problem, /^Not delegated yet\. Scopes to add: .*calendar\.readonly, .*contacts\.readonly, .*drive\.readonly$/);
  dataAllowed = true;
  // Nothing was brought by checking; admins only.
  assert.equal((await kim('GET', '/api/orgs/current/migration/google/check')).status, 403);
});

test('someone brought over before Forms and Tasks were gets just those on the next run: their Drive doesn’t come twice', async () => {
  const { bringEveryone, googleDomainOf } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const settle = async () => { for (let i = 0; i < 200; i++) { const r = googleDomainOf(admin.org_id).run; if (r.status !== 'running') return JSON.parse(JSON.stringify(r)); await new Promise((x) => setTimeout(x, 50)); } throw new Error('never finished'); };
  // As it was for Kim before those came: no form, no list, and nothing saying they were looked for.
  const kimId = q('SELECT id FROM users WHERE username = ?').get('kim@acme.com').id;
  q('DELETE FROM forms WHERE owner_id = ?').run(kimId);
  q('DELETE FROM google_forms_brought WHERE user_id = ?').run(kimId);
  q('DELETE FROM task_lists WHERE owner_id = ?').run(kimId);
  q('DELETE FROM google_tasklists_brought WHERE user_id = ?').run(kimId);
  q(`UPDATE audit_log SET details = replace(replace(details, '"forms_checked":true', '"was_f":1'), '"tasks_checked":true', '"was_t":1') WHERE action = 'takeout.restore' AND target = 'kim@acme.com'`).run();
  const files = q('SELECT COUNT(*) AS n FROM files WHERE owner_id = ?').get(kimId).n;
  let brought = 0;
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: false, drives: null, chat: null, groups: null, bring: async () => { brought++; return {}; } });
  const run = await settle();
  const kimRow = run.people.find((p) => p.name === 'Kim Park');
  assert.deepEqual([kimRow.status, brought], ['done', 0]);
  assert.match(kimRow.summary, /^no new files, 2 tasks, 1 form \(2 responses\), 1 form shared with its editors$/);
  // Ana could edit Kim's form at Google: she can here (the client has no account; Bo could only see it there).
  assert.deepEqual(q('SELECT u.username FROM form_editors e JOIN users u ON u.id = e.user_id JOIN forms f ON f.id = e.form_id JOIN users o ON o.id = f.owner_id WHERE o.username = ?').all('kim@acme.com').map((r) => r.username), ['ana@acme.com']); // added to what her last run said (which found no new files)
  assert.equal(q('SELECT COUNT(*) AS n FROM files WHERE owner_id = ?').get(kimId).n, files);
  assert.deepEqual([q('SELECT COUNT(*) AS n FROM forms WHERE owner_id = ?').get(kimId).n, q('SELECT COUNT(*) AS n FROM task_lists WHERE owner_id = ?').get(kimId).n], [1, 1]);
  // And once looked for, not again.
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: false, drives: null, chat: null, groups: null, bring: async () => { brought++; return {}; } });
  const next = await settle();
  assert.deepEqual([next.people.find((p) => p.name === 'Kim Park').status, brought, q('SELECT COUNT(*) AS n FROM task_lists WHERE owner_id = ?').get(kimId).n], ['skipped', 0, 1]);
});

test('Google Keep notes come into each person’s Notes, once; without its scope the rest still comes and it says which to add', async () => {
  const { bringEveryone, googleDomainOf, runReport } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const settle = async () => { for (let i = 0; i < 200; i++) { const r = googleDomainOf(admin.org_id).run; if (r.status !== 'running') return JSON.parse(JSON.stringify(r)); await new Promise((x) => setTimeout(x, 50)); } throw new Error('never finished'); };
  const kimId = q('SELECT id FROM users WHERE username = ?').get('kim@acme.com').id;
  // The earlier runs brought Kim's two notes (the one in Keep's bin left out), as they were: text, and a checklist.
  const notes = () => q('SELECT title, body, items, created_at FROM notes WHERE owner_id = ? ORDER BY created_at').all(kimId);
  assert.deepEqual(notes().map((n) => [n.title, n.body, n.items && JSON.parse(n.items).map((i) => [i.text, i.done]), n.created_at]), [
    ['Supplier call', 'Ask about lead times\nand the discount', null, Date.parse('2025-03-01T10:00:00Z')],
    ['Offsite packing', '', [['Projector', true], ['HDMI cable', false], ['Name tags', false]], Date.parse('2025-03-02T10:00:00Z')]]);
  assert.equal(googleDomainOf(admin.org_id).keep_scope, 'https://www.googleapis.com/auth/keep.readonly');
  // As it was for her before notes were brought; and Keep's scope not delegated: the run finishes and says which to add.
  q('DELETE FROM notes WHERE owner_id = ?').run(kimId);
  q('DELETE FROM google_notes_brought WHERE user_id = ?').run(kimId);
  q(`UPDATE audit_log SET details = replace(details, '"keep_checked":true', '"was_k":1') WHERE action = 'takeout.restore' AND target = 'kim@acme.com'`).run();
  const opts = { mail: false, drives: null, chat: null, groups: null, forms: null, tasks: null, bring: async () => { throw new Error('her Drive isn’t read again'); } };
  keepAllowed = false;
  bringEveryone({ user: admin, ip: '127.0.0.1' }, opts);
  const refused = await settle();
  keepAllowed = true;
  assert.match(refused.keep_error, /^Google Keep notes weren’t brought\. .*Domain-wide delegation.*keep\.readonly$/);
  assert.deepEqual([refused.error, refused.people.find((p) => p.name === 'Kim Park').status, notes().length], [null, 'done', 0]);
  // With it: just her notes come (she is otherwise done), and her line says so.
  bringEveryone({ user: admin, ip: '127.0.0.1' }, opts);
  const got = await settle();
  assert.match(got.people.find((p) => p.name === 'Kim Park').summary, /\b2 notes \(1 shared as at Google\)/);
  // Kim shared her Supplier call note with Bo at Google: shared with him here (the client has no account); Bo, for
  // whom Keep lists it too, has no copy of his own.
  assert.deepEqual(q("SELECT o.username AS owner, (SELECT group_concat(u.username) FROM note_shares s JOIN users u ON u.id = s.user_id WHERE s.note_id = n.id) AS shared FROM notes n JOIN users o ON o.id = n.owner_id WHERE n.title = 'Supplier call'").all().map((r) => Object.values(r)), [['kim@acme.com', 'bo@acme.com']]);
  assert.deepEqual([got.keep_error, notes().length], [null, 2]);
  assert.equal(got.notes, undefined);
  // The scope for meeting rooms not delegated: the run still finishes, and says which to add (in the report too).
  refusedScopes = /resource\.calendar/;
  bringEveryone({ user: admin, ip: '127.0.0.1' }, opts);
  const noRooms = await settle();
  refusedScopes = null;
  assert.equal(noRooms.notes.length, 1);
  assert.match(noRooms.notes[0], /^Meeting rooms weren’t brought\. .*Domain-wide delegation.*admin\.directory\.resource\.calendar\.readonly$/);
  assert.match(runReport(admin.org_id), /Everyone,Meeting rooms,,Not brought,,"Meeting rooms weren’t brought/);
  // Looked for once; and including her again later brings no note twice.
  bringEveryone({ user: admin, ip: '127.0.0.1' }, opts);
  assert.equal((await settle()).people.find((p) => p.name === 'Kim Park').status, 'skipped');
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { ...opts, again: true, bring: async () => ({}) });
  await settle();
  assert.equal(notes().length, 2);
  // The scope for Other contacts not delegated: said once for everyone, with the scope to add; the rest still comes.
  refusedScopes = /contacts\.other/;
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { ...opts, again: true, bring: async () => ({}) });
  const noOthers = await settle();
  refusedScopes = null;
  assert.deepEqual(noOthers.notes.filter((n) => /^Other contacts/.test(n)).map((n) => /weren’t brought\. .*Domain-wide delegation.*contacts\.other\.readonly$/.test(n)), [true]);
  assert.equal(noOthers.people.find((p) => p.name === 'Kim Park').status, 'done');
});

test('when Google won’t say who a calendar is shared with, it comes unshared and the person’s line and the check say so', async () => {
  const { bringEveryone, googleDomainOf, checkGoogle } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const settle = async () => { for (let i = 0; i < 200; i++) { const r = googleDomainOf(admin.org_id).run; if (r.status !== 'running') return JSON.parse(JSON.stringify(r)); await new Promise((x) => setTimeout(x, 50)); } throw new Error('never finished'); };
  const kimId = q('SELECT id FROM users WHERE username = ?').get('kim@acme.com').id;
  const shares = () => q("SELECT COUNT(*) AS n FROM user_calendar_shares s JOIN user_calendars c ON c.id = s.calendar_id WHERE c.owner_id = ? AND c.name = 'Team rota'").get(kimId).n;
  assert.equal(googleDomainOf(admin.org_id).cal_sharing_scope, 'https://www.googleapis.com/auth/calendar.acls.readonly');
  // The sharing asked for with its own scope's token, as her.
  assert.ok(asked.some((a) => a.claims.sub === 'kim@acme.com' && a.claims.scope === 'https://www.googleapis.com/auth/calendar.acls.readonly'));
  q("DELETE FROM user_calendar_shares WHERE calendar_id IN (SELECT id FROM user_calendars WHERE owner_id = ? AND name = 'Team rota')").run(kimId);
  aclReadable = false;
  const opts = { mail: false, again: true, drives: null, chat: null, groups: null, forms: null, tasks: null, keep: null };
  bringEveryone({ user: admin, ip: '127.0.0.1' }, opts);
  const unread = await settle();
  assert.match(unread.people.find((p) => p.name === 'Kim Park').summary, /1 calendar’s sharing couldn’t be read/);
  assert.equal(shares(), 0);
  const check = (await checkGoogle(admin.org_id)).find((c) => c.key === 'calsharing');
  assert.deepEqual([check.ok, check.label], [false, 'Who calendars are shared with']);
  assert.match(check.problem, /insufficient authentication scopes.*without it, shared calendars come unshared/);
  // Once Google lets it be read, the next run shares it.
  aclReadable = true;
  bringEveryone({ user: admin, ip: '127.0.0.1' }, opts);
  assert.match((await settle()).people.find((p) => p.name === 'Kim Park').summary, /1 calendar shared as at Google/);
  assert.equal(shares(), 2);
});

test('the run’s report: a CSV with a row for each person, the groups, shared drives and Chat, and what couldn’t be done', async () => {
  const { bringEveryone, googleDomainOf } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const settle = async () => { for (let i = 0; i < 200; i++) { const r = googleDomainOf(admin.org_id).run; if (r.status !== 'running') return r; await new Promise((x) => setTimeout(x, 50)); } throw new Error('never finished'); };
  chatAllowed = false;
  const pagesBefore = dirPages;
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: false, again: true });
  await settle();
  // Google's list of people is read once in the run (two pages here), though directory details, Chat and the count all use it.
  assert.equal(dirPages - pagesBefore, 2);
  // One click: the check of what Google allows reads the list (and its one-person probe), the accounts are made from the
  // same list, and the run takes it: two pages and the probe in all, not the list four times over.
  process.env.GOOGLE_DIRECTORY_KEEP_MS = '60000';
  try {
    const { checkGoogle } = await import('../src/migrate/googledomain.js');
    const clickBefore = dirPages;
    await checkGoogle(admin.org_id);
    assert.equal((await ana('GET', '/api/orgs/current/migration/google/people?move=1')).status, 200);
    assert.equal((await ana('GET', '/api/orgs/current/migration/google/people?move=1')).status, 200);
    bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: false, again: true });
    await settle();
    assert.equal(dirPages - clickBefore, 3);
    // The run took it: the next click reads Google afresh (and Find people on its own always does).
    const after = dirPages;
    assert.equal((await ana('GET', '/api/orgs/current/migration/google/people')).status, 200);
    assert.equal((await ana('GET', '/api/orgs/current/migration/google/people?move=1')).status, 200);
    assert.equal(dirPages - after, 4);
  } finally { process.env.GOOGLE_DIRECTORY_KEEP_MS = '0'; }
  chatAllowed = true;
  const r = await ana('GET', '/api/orgs/current/migration/google/report');
  // Home's welcome, for someone whose things came over: what came, added up over every run, until they dismiss it.
  const welcome = (await ana('GET', '/api/users/me/from-google')).body.welcome;
  assert.ok(welcome && welcome.files > 0 && welcome.at > 0 && Number.isInteger(welcome.events) && Number.isInteger(welcome.contacts), JSON.stringify(welcome));
  assert.equal(welcome.files, q("SELECT COUNT(*) AS n FROM google_files_brought b JOIN files f ON f.id = b.file_id JOIN users u ON u.id = b.user_id WHERE u.username = 'ana@acme.com' AND f.trashed = 0").get().n); // (each file once, however many runs brought it)
  assert.equal((await ana('POST', '/api/users/me/from-google/seen')).status, 200);
  assert.equal((await ana('GET', '/api/users/me/from-google')).body.welcome, null);
  q('UPDATE users SET google_welcome_seen = NULL WHERE username = ?').run('ana@acme.com');
  // A run that can't look for Tasks (not delegated) doesn't record everyone's earlier summary again as if brought once more.
  const restores = () => q("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'takeout.restore'").get().n;
  // (Kim's Tasks as never looked for, so each run visits her for them)
  const marked = q("SELECT rowid AS id, details FROM audit_log WHERE action = 'takeout.restore' AND target = 'kim@acme.com' AND details LIKE '%\"tasks_checked\":true%'").all();
  for (const m of marked) q('UPDATE audit_log SET details = ? WHERE rowid = ?').run(m.details.replaceAll('"tasks_checked":true', '"tasks_checked":false'), m.id);
  assert.ok(marked.length > 0);
  const r0 = restores();
  const noTasks = async () => { throw new Error('Domain-wide delegation for this scope is not allowed'); };
  for (let i = 0; i < 2; i++) {
    bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: false, forms: null, keep: null, tasks: noTasks, groups: null, chat: null, drives: null, rooms: null, photos: null });
    await settle();
  }
  assert.equal(restores(), r0);
  // The admin is told who is still to be looked for, and the scope to delegate; Look again visits just them, for just that.
  const look = googleDomainOf(admin.org_id).to_look;
  assert.deepEqual(Object.keys(look), ['tasks'], JSON.stringify(look));
  assert.equal(look.tasks.scope, 'https://www.googleapis.com/auth/tasks.readonly');
  // The run's report lists them too, every address, with the scope to add.
  const still = (await ana('GET', '/api/orgs/current/migration/google/report')).body.csv.trim().split('\r\n').filter((l) => l.startsWith('Still to look for,'));
  assert.equal(still.length, 1, JSON.stringify(still));
  assert.match(still[0], /^Still to look for,Google Tasks,,Not looked for yet,,"?\d+ (person|people) \([^)]*kim@acme\.com[^)]*\): add the scope https:\/\/www\.googleapis\.com\/auth\/tasks\.readonly to the service account’s domain-wide delegation in Google’s Admin console, then Admin → Moving here → Look again"?$/);
  // Ready to switch? says so too, with who and the scope (and not once they have been looked for).
  const sw = (await ana('GET', '/api/orgs/current/migration/google/switch')).body;
  const step = (sw.steps || []).find((x) => x.key === 'looked');
  assert.ok(step && !step.ok && /^Not yet: Google Tasks for \d+ (person|people) \(.*Kim.*; scope https:\/\/www\.googleapis\.com\/auth\/tasks\.readonly\)\. Add the scope /.test(step.detail), JSON.stringify(step));
  assert.ok(look.tasks.names.some((n) => /^Kim/.test(n)) && look.tasks.count >= 1 && !look.tasks.emails, JSON.stringify(look));
  const { stillToLook } = await import('../src/migrate/googledomain.js');
  const visited = [];
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { only: { emails: new Set(stillToLook(admin.org_id).tasks.emails), extras: true }, mail: false, forms: null, keep: null, groups: null, chat: null, drives: null, rooms: null, photos: null,
    bring: async () => { throw new Error('calendars, contacts and Drive were brought again'); },
    tasks: async (u) => { visited.push(u.username); return { lists: 1, tasks: 0, ticked: 0 }; } });
  const lookRun = await settle();
  assert.ok(visited.includes('kim@acme.com') && visited.length === look.tasks.count, JSON.stringify(visited));
  assert.ok(lookRun.people.filter((p) => p.status === 'done').every((p) => visited.includes(p.email)), JSON.stringify(lookRun.people.map((p) => [p.email, p.status, p.error])));
  assert.equal(googleDomainOf(admin.org_id).to_look, undefined);
  assert.ok(!(await ana('GET', '/api/orgs/current/migration/google/report')).body.csv.includes('Still to look for'));
  assert.equal(((await ana('GET', '/api/orgs/current/migration/google/switch')).body.steps || []).find((x) => x.key === 'looked'), undefined);
  q("DELETE FROM audit_log WHERE action = 'takeout.restore' AND rowid > (SELECT MAX(rowid) FROM audit_log WHERE action = 'takeout.restore') - ?").run(restores() - r0);
  for (const m of marked) q('UPDATE audit_log SET details = ? WHERE rowid = ?').run(m.details, m.id);
  assert.equal(r.status, 200);
  assert.match(r.body.name, /^move-from-google-\d{4}-\d\d-\d\d\.csv$/);
  const lines = r.body.csv.trim().split('\r\n');
  assert.equal(lines[0], 'Kind,Name,Email,Result,What came,Problems');
  assert.match(lines[1], /^Summary,How the move went,,Something left to do,"?Not everything is here yet: /); // (the report opens with how it went)
  assert.equal(lines[2], 'Person,Ana Admin,ana@acme.com,Brought over,no new files,');
  assert.match(lines.find((l) => l.startsWith('Person,Lou')), /^Person,Lou [^,]*,lou@acme\.com,Couldn’t be read,,.+/); // not at Google: why is said
  assert.equal(lines.find((l) => l.startsWith('Groups,')), 'Groups,Google groups,,Brought over,"1 group (0 new), 0 members added",1 address with no account here left out');
  // What was shared outside the company at Google isn’t shared outside here: the report lists it, with whom.
  assert.equal(lines.find((l) => l.startsWith('Shared outside,') && l.includes('kim@acme.com') && l.includes('link (view)')), `Shared outside,${q("SELECT f.name FROM files f JOIN users u ON u.id = f.owner_id WHERE u.username = 'kim@acme.com' AND f.id IN (SELECT file_id FROM google_shared_outside)").get().name},kim@acme.com,Not shared outside here,,At Google: anyone with the link (view); client@elsewhere.example (view)`);
  assert.equal(q("SELECT COUNT(*) AS n FROM share_links").get().n, 0);
  // Each owner was told once (over all the runs so far): Kim about her three, Bo about his one with a link to it.
  const told = (who) => q("SELECT n.title, n.body, n.link FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.username = ? AND n.title LIKE '%shared outside the company at Google'").all(who);
  assert.deepEqual(told('kim@acme.com').map((n) => [n.title, n.link]), [['3 of your files and folders were shared outside the company at Google', '/drive']]);
  assert.match(told('kim@acme.com')[0].body, /^brief\.txt, Marketing, .+: they aren’t shared outside here/);
  const bos = told('bo@acme.com');
  assert.equal(bos.length, 1);
  assert.match(bos[0].title, /^“.+” was shared outside the company at Google$/);
  assert.match(bos[0].link, /^\/drive\?preview=[\w-]+$/);
  assert.equal(q('SELECT COUNT(*) AS n FROM google_shared_outside WHERE told = 0').get().n, 0);
  // In a shared drive too: its member from outside is said on the drive (once, not on each file), and a file of its own by link or with someone else outside.
  assert.equal(lines.find((l) => l.startsWith('Shared outside,Marketing,')), 'Shared outside,Marketing,kim@acme.com,Not shared outside here,,At Google: client@elsewhere.example (view)');
  assert.equal(lines.find((l) => l.startsWith('Shared outside,brief.txt,')), 'Shared outside,brief.txt,kim@acme.com,Not shared outside here,,At Google: anyone with the link (comment); partner@other.example (edit)');
  assert.equal(lines.some((l) => l.startsWith('Shared outside,') && /unknown-group|acme\.com/i.test(l.split('At Google:')[1])), false);
  assert.equal(lines.find((l) => l.startsWith('Shared drive,Marketing')), 'Shared drive,Marketing,,Already brought over,,');
  assert.match(lines.find((l) => l.startsWith('Chat,')), /^Chat,Google Chat history,,Not brought,,.*chat\.spaces\.readonly/);
  assert.match(lines.at(-1), /^Run,The whole run,,Finished,\d{4}-.* to \d{4}-.*,$/);
  // Only an admin; and a company with no run has none.
  q("UPDATE users SET must_change_password = 0 WHERE username = 'kim@acme.com'").run();
  const refused = await kim('GET', '/api/orgs/current/migration/google/report');
  assert.deepEqual([refused.status, refused.body.csv], [403, undefined]);
  const { runReport } = await import('../src/migrate/googledomain.js');
  assert.equal(runReport('no-such-company'), null);
});

test('Google emptied after the move (accounts cleared out): a later run removes nothing here', async () => {
  const { bringEveryone, googleDomainOf } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const settle = async () => { for (let i = 0; i < 200; i++) { const r = googleDomainOf(admin.org_id).run; if (r.status !== 'running') return JSON.parse(JSON.stringify(r)); await new Promise((x) => setTimeout(x, 50)); } throw new Error('never finished'); };
  const state = () => [q("SELECT COUNT(*) AS n FROM events WHERE ical_uid LIKE 'e-%'").get().n, q("SELECT COUNT(*) AS n FROM files WHERE kind = 'file' AND trashed = 0").get().n, q('SELECT COUNT(*) AS n FROM files WHERE trashed = 1').get().n];
  const before = state();
  assert.ok(before[0] >= 3 && before[1] >= 4); // everyone's Review and plan, and the shared drive's brief
  emptied = true;
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: false, again: true, chat: null, groups: null, forms: null, tasks: null, keep: null });
  const run = await settle();
  emptied = false;
  assert.equal(run.error, null);
  assert.deepEqual(state(), before);
  assert.doesNotMatch(JSON.stringify([run.people.map((p) => p.summary), run.drives.map((d) => d.summary)]), /removed|moved to the bin/);
});

test('every night: once turned on by an admin, what is new at Google is brought once a night, as that admin', async () => {
  const { runNightly, googleDomainOf } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const settle = async () => { for (let i = 0; i < 200; i++) { const r = googleDomainOf(admin.org_id).run; if (r.status !== 'running') return JSON.parse(JSON.stringify(r)); await new Promise((x) => setTimeout(x, 50)); } throw new Error('never finished'); };
  const at = (day, hour) => new Date(2027, 0, day, hour, 30).getTime(); // (the server's own clock)
  // Off until an admin turns it on; someone who isn't an admin can't.
  assert.deepEqual(runNightly({ now: at(10, 3) }), []);
  assert.equal((await kim('PUT', '/api/orgs/current/migration/google/nightly', { on: true })).status, 403);
  const on = await ana('PUT', '/api/orgs/current/migration/google/nightly', { on: true });
  assert.deepEqual([on.status, on.body.nightly, on.body.nightly_at], [200, true, null]);
  // Not in the daytime; at night, once: everyone again, for what is new.
  assert.deepEqual(runNightly({ now: at(10, 14) }), []);
  const seen = [];
  const { bringEveryone } = await import('../src/migrate/googledomain.js');
  const bring = (req, opts) => { seen.push([req.user.username, opts.again]); return bringEveryone(req, { ...opts, mail: false, chat: null, groups: null, forms: null, tasks: null, keep: null }); };
  assert.deepEqual(runNightly({ now: at(11, 3), bring }), [admin.org_id]);
  const run = await settle();
  assert.deepEqual([seen, run.status, run.error], [[['ana@acme.com', true]], 'done', null]);
  assert.ok(run.people.every((p) => p.status === 'done' || p.status === 'error')); // nobody skipped: everyone is looked at again
  assert.equal(googleDomainOf(admin.org_id).nightly_at, at(11, 3));
  const log = q("SELECT actor_name, details FROM audit_log WHERE action = 'migration.google_bring' ORDER BY at DESC, rowid DESC").get();
  assert.deepEqual([log.actor_name, JSON.parse(log.details).nightly], ['Ana Admin', true]);
  // One person couldn't be brought: the admins are told in the morning, with where to look.
  let note = null;
  for (let i = 0; i < 100 && !note; i++) { note = q("SELECT title, body, link FROM notifications WHERE user_id = ? AND title LIKE 'Last night%' ORDER BY created_at DESC").get(admin.id); if (!note) await new Promise((x) => setTimeout(x, 50)); }
  assert.match(note.title, /^Last night’s move from Google: \d+ problems?/);
  assert.deepEqual([note.link, /Download report/.test(note.body)], ['/admin?tab=moving&ready=1', true]);
  assert.equal(q("SELECT COUNT(*) AS n FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.title LIKE 'Last night%' AND u.username = 'kim@acme.com'").get().n, 0); // not to someone who isn't an admin
  // Files that didn't come (no room here, or Google wouldn't give them) are said too, by name, even with no other problem.
  const { nightlyNote } = await import('../src/migrate/googledomain.js');
  await nightlyNote(admin.org_id, { people: [{ name: 'Bo Lind', status: 'done', missing: 2, missing_names: ['Video.bin', 'Broken.txt'] }], drives: [{ name: 'Marketing', status: 'done', missing: 1, missing_names: ['lost.txt'] }] });
  const short = q("SELECT title, body FROM notifications WHERE user_id = ? AND title LIKE '%didn’t come' ORDER BY created_at DESC, rowid DESC").get(admin.id);
  assert.match(short.title, /^Last night’s move from Google: (\d+ (person|people) new at Google with no account here, )?3 files that didn’t come$/);
  assert.match(short.body, /Still at Google: Video\.bin \(Bo Lind\), Broken\.txt \(Bo Lind\), lost\.txt \(Marketing\)\. If there was no room here, give more storage \(Admin → Storage\): tonight’s run tries again\.$/);
  // So is anyone the run's own count against Google found short.
  await nightlyNote(admin.org_id, { people: [], drives: [], verified: { ok: false, short: ['Kim Park (3 of 4 files)'] } });
  const counted = q("SELECT title, body FROM notifications WHERE user_id = ? AND title LIKE '%at Google' ORDER BY created_at DESC, rowid DESC").get(admin.id);
  assert.match(counted.title, /1 short of what it has at Google$/);
  assert.match(counted.body, /Counted against Google after the run, short: Kim Park \(3 of 4 files\)\.$/);
  assert.deepEqual(runNightly({ now: at(11, 4), bring }), []); // done tonight
  assert.deepEqual(runNightly({ now: at(12, 2), bring }), [admin.org_id]); // the next night
  await settle();
  // Turned off: no more.
  assert.equal((await ana('PUT', '/api/orgs/current/migration/google/nightly', { on: false })).body.nightly, false);
  assert.deepEqual(runNightly({ now: at(13, 3), bring }), []);
  assert.equal(seen.length, 2);
});

test('Gmail’s automatic forwarding comes over, once; not to an address the company doesn’t allow', async () => {
  const { bringForwarding } = await import('../src/migrate/googledomain.js');
  const fwd = (who) => q('SELECT f.address, f.confirmed, f.enabled, f.keep FROM mail_forwarding f JOIN users u ON u.id = f.user_id WHERE u.username = ?').get(who);
  // Ana let Kim read and answer her mail at Google: Kim can here (not the outsider, nor Bo who hadn't accepted),
  // and when Ana takes her off here, a later run doesn't put her back.
  const { bringDelegates } = await import('../src/migrate/googledomain.js');
  const anaUser = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const dels = () => q('SELECT u.username FROM mail_delegates d JOIN users u ON u.id = d.delegate_id WHERE d.owner_id = ?').all(anaUser.id).map((r) => r.username);
  assert.deepEqual(dels(), ['kim@acme.com']);
  q('DELETE FROM mail_delegates WHERE owner_id = ?').run(anaUser.id);
  assert.equal(await bringDelegates(anaUser, 'tok:ana@acme.com'), 0);
  assert.deepEqual(dels(), []);
  // The first run brought Kim's: on, to the same address, her copy archived, with no code to type again.
  assert.deepEqual({ ...fwd('kim@acme.com') }, { address: 'records@acme.com', confirmed: 1, enabled: 1, keep: 'archive' });
  assert.equal(fwd('bo@acme.com'), undefined);
  // Bo turns his on at Google later, to an address outside the company, which the company doesn't allow: left out,
  // said once.
  const bo = q('SELECT * FROM users WHERE username = ?').get('bo@acme.com');
  forwardingOn = true;
  q('UPDATE orgs SET allow_forwarding = 0 WHERE id = ?').run(bo.org_id);
  assert.equal(await bringForwarding(bo, 'tok:bo@acme.com'), 'not_allowed');
  assert.equal(await bringForwarding(bo, 'tok:bo@acme.com'), null);
  assert.equal(fwd('bo@acme.com'), undefined);
  // Allowed: it comes, his copy marked read; and Kim, who turns hers off here, doesn't get it back.
  q('UPDATE orgs SET allow_forwarding = 1 WHERE id = ?').run(bo.org_id);
  q('DELETE FROM google_forwarding_seen WHERE user_id = ?').run(bo.id);
  assert.equal(await bringForwarding(bo, 'tok:bo@acme.com'), 'on');
  assert.deepEqual({ ...fwd('bo@acme.com') }, { address: 'bo@home.example', confirmed: 1, enabled: 1, keep: 'read' });
  const kim = q('SELECT * FROM users WHERE username = ?').get('kim@acme.com');
  q('DELETE FROM mail_forwarding WHERE user_id = ?').run(kim.id);
  assert.equal(await bringForwarding(kim, 'tok:kim@acme.com'), null);
  q('DELETE FROM mail_forwarding WHERE user_id = ?').run(bo.id);
  forwardingOn = false;
});

test('a file renamed at Google after it was brought is renamed here, unless it was renamed here too', async () => {
  const { bringGoogleData } = await import('../src/mail/googleimport.js');
  const kimUser = q('SELECT * FROM users WHERE username = ?').get('kim@acme.com');
  const id = q("SELECT file_id FROM google_files_brought WHERE user_id = ? AND gid = 'f1'").get(kimUser.id).file_id;
  const name = () => q('SELECT name FROM files WHERE id = ?').get(id).name;
  const run = async () => (await bringGoogleData(kimUser, 'tok:kim@acme.com', { calendar: false, contacts: false, drive: true })).drive;
  q("UPDATE files SET trashed = 0 WHERE id = ?").run(id);
  q("UPDATE google_files_brought SET name = 'plan of kim@acme.com.txt' WHERE user_id = ? AND gid = 'f1'").run(kimUser.id);
  assert.equal((await run()).renamed, undefined);
  // Renamed at Google: renamed here, and its day here isn't touched (it wasn't changed here).
  const before = q('SELECT updated_at FROM files WHERE id = ?').get(id).updated_at;
  planName = 'plan (final).txt';
  assert.equal((await run()).renamed, 1);
  assert.deepEqual([name(), q('SELECT updated_at FROM files WHERE id = ?').get(id).updated_at], ['plan (final).txt', before]);
  assert.equal((await run()).renamed, undefined); // (once)
  // Kim renames it here; a new name at Google then doesn't replace hers, and isn't tried again.
  q("UPDATE files SET name = 'Kim’s plan.txt' WHERE id = ?").run(id);
  planName = 'plan (final 2).txt';
  assert.equal((await run()).renamed, undefined);
  assert.equal(name(), 'Kim’s plan.txt');
  planName = null;
  q("UPDATE files SET name = 'plan of kim@acme.com.txt' WHERE id = ?").run(id);
  await run();
});

test('labels in Google Contacts become contact groups here, once; someone given the label later is added to the group', async () => {
  const { bringGoogleData } = await import('../src/mail/googleimport.js');
  const kimUser = q('SELECT * FROM users WHERE username = ?').get('kim@acme.com');
  const groups = () => q('SELECT name, members FROM contact_groups WHERE owner_id = ? ORDER BY name').all(kimUser.id).map((g) => [g.name, JSON.parse(g.members).map((m) => m.email).join(' ')]);
  // The first run made her Suppliers label a group (the empty label and Google's own *starred* aren't groups), and
  // her supplier, starred at Google, is starred here.
  assert.deepEqual(groups(), [['Suppliers', 'supplier@example.com']]);
  assert.equal(q("SELECT starred FROM contacts WHERE owner_id = ? AND email = 'supplier@example.com'").get(kimUser.id).starred, 1);
  // She takes the supplier out of the group here, and adds someone of her own; at Google, Parts Co joins the label.
  q('UPDATE contact_groups SET members = ? WHERE owner_id = ?').run(JSON.stringify([{ name: 'Mine', email: 'mine@example.com' }]), kimUser.id);
  labelGrew = true;
  const again = await bringGoogleData(kimUser, 'tok:kim@acme.com', { calendar: false });
  assert.deepEqual([again.contacts.added, again.contacts.groups, again.contacts.groups_grown], [1, undefined, 1]);
  assert.deepEqual(groups(), [['Suppliers', 'mine@example.com parts@example.com']]); // (the one she took out stays out)
  // Nothing more the next time; and a group she deletes here doesn't come back.
  const third = await bringGoogleData(kimUser, 'tok:kim@acme.com', { calendar: false });
  assert.deepEqual([third.contacts.added, third.contacts.groups, third.contacts.groups_grown], [0, undefined, undefined]);
  q('DELETE FROM contact_groups WHERE owner_id = ?').run(kimUser.id);
  await bringGoogleData(kimUser, 'tok:kim@acme.com', { calendar: false });
  assert.deepEqual(groups(), []);
  q("DELETE FROM contacts WHERE owner_id = ? AND email = 'parts@example.com'").run(kimUser.id);
  q("DELETE FROM google_contacts_brought WHERE user_id = ? AND gid = 'people/2'").run(kimUser.id);
  labelGrew = false;
});

test('links to Google files in what was brought (chat, events, notes, tasks) are pointed at the copies here', async () => {
  const { relinkGoogle, googleIdIn, baseOf } = await import('../src/migrate/googlelinks.js');
  const { eventSig } = await import('../src/mail/googleimport.js');
  const kimUser = q('SELECT * FROM users WHERE username = ?').get('kim@acme.com'), boUser = q('SELECT * FROM users WHERE username = ?').get('bo@acme.com');
  const mine = (u) => q("SELECT file_id FROM google_files_brought WHERE user_id = ? AND gid = 'f1'").get(u.id).file_id;
  q('UPDATE files SET trashed = 0 WHERE id IN (?, ?)').run(mine(kimUser), mine(boUser));
  const sf = q("SELECT file_id FROM google_drive_files_brought WHERE org_id = ? AND gid = 'sf'").get(kimUser.org_id).file_id;
  assert.ok(sf);
  q('UPDATE files SET trashed = 0 WHERE id = ?').run(sf);
  assert.deepEqual(['https://docs.google.com/document/d/abc-1_2/edit#heading=h.1', 'https://drive.google.com/open?id=xyz', 'https://drive.google.com/drive/folders/fo1?usp=sharing', 'https://docs.google.com/'].map(googleIdIn), ['abc-1_2', 'xyz', 'fo1', null]);
  const base = 'https://ws.example';
  // A chat message of Bo's: his own copy of f1 (Kim has one too), the shared drive's file, and a file that never came.
  const ch = q("SELECT id FROM channels WHERE name = 'launch-team'").get().id;
  const said = 'Plan: https://docs.google.com/document/d/f1/edit, brief (https://drive.google.com/file/d/sf/view?usp=sharing) and https://docs.google.com/spreadsheets/d/never/edit';
  q('INSERT INTO messages (id, channel_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run('relink-m', ch, boUser.id, said, Date.now());
  // One of Kim's events from Google, as if its description had come with a link.
  const ev = q('SELECT e.* FROM events e JOIN google_events_brought b ON b.user_id = e.owner_id AND b.uid = e.ical_uid WHERE e.owner_id = ? AND e.recur_parent IS NULL LIMIT 1').get(kimUser.id);
  const withLink = { ...ev, description: 'Agenda in https://drive.google.com/open?id=f1.' };
  q('UPDATE events SET description = ? WHERE id = ?').run(withLink.description, ev.id);
  q('UPDATE google_events_brought SET sig = ? WHERE user_id = ? AND uid = ?').run(eventSig(withLink), kimUser.id, ev.ical_uid);
  const t = Date.now() - 5000;
  q("INSERT INTO notes (id, owner_id, title, body, position, created_at, updated_at) VALUES ('relink-n', ?, 'Read', 'https://docs.google.com/document/d/f1/edit?tab=t.0', 0, ?, ?)").run(kimUser.id, t, t);
  q("INSERT INTO task_lists (id, owner_id, name, created_at) VALUES ('relink-l', ?, 'Reading', ?)").run(kimUser.id, t);
  q("INSERT INTO tasks (id, list_id, title, notes, position, created_by, created_at, updated_at) VALUES ('relink-t', 'relink-l', 'Read the brief', 'see https://drive.google.com/file/d/sf/view', 0, ?, ?, ?)").run(kimUser.id, t, t);
  const ids = [kimUser.id, boUser.id];
  assert.equal(relinkGoogle(kimUser.org_id, ids, ''), 0); // the site's address isn't known: nothing is touched
  assert.equal(q("SELECT body FROM messages WHERE id = 'relink-m'").get().body, said);
  assert.equal(relinkGoogle(kimUser.org_id, ids, base), 5);
  assert.equal(q("SELECT body FROM messages WHERE id = 'relink-m'").get().body,
    `Plan: ${base}/drive?preview=${mine(boUser)}, brief (${base}/drive?preview=${sf}) and https://docs.google.com/spreadsheets/d/never/edit`);
  const after = q('SELECT * FROM events WHERE id = ?').get(ev.id);
  assert.equal(after.description, `Agenda in ${base}/drive?preview=${mine(kimUser)}.`);
  assert.equal(q('SELECT sig FROM google_events_brought WHERE user_id = ? AND uid = ?').get(kimUser.id, ev.ical_uid).sig, eventSig(after)); // still "as it came", for the next run
  assert.deepEqual({ ...q("SELECT body, updated_at FROM notes WHERE id = 'relink-n'").get() }, { body: `${base}/drive?preview=${mine(kimUser)}`, updated_at: t });
  assert.equal(q("SELECT notes FROM tasks WHERE id = 'relink-t'").get().notes, `see ${base}/drive?preview=${sf}`);
  assert.equal(relinkGoogle(kimUser.org_id, ids, base), 0); // again: nothing left to change
  // A Google Doc that became a document here opens in the editor; a file in the bin is not linked to.
  q("UPDATE files SET kind = 'doc' WHERE id = ?").run(mine(kimUser));
  q("UPDATE notes SET body = 'https://docs.google.com/document/d/f1/edit and https://drive.google.com/file/d/sf/view' WHERE id = 'relink-n'").run();
  q('UPDATE files SET trashed = 1 WHERE id = ?').run(sf);
  assert.equal(relinkGoogle(kimUser.org_id, ids, base), 1);
  assert.equal(q("SELECT body FROM notes WHERE id = 'relink-n'").get().body, `${base}/docs/${mine(kimUser)} and https://drive.google.com/file/d/sf/view`);
  q("UPDATE files SET kind = 'file' WHERE id = ?").run(mine(kimUser));
  q('UPDATE files SET trashed = 0 WHERE id = ?').run(sf);
  q("DELETE FROM messages WHERE id = 'relink-m'").run(); q("DELETE FROM notes WHERE id = 'relink-n'").run(); q("DELETE FROM task_lists WHERE id = 'relink-l'").run();
  q('UPDATE events SET description = ? WHERE id = ?').run(ev.description, ev.id);
  q('UPDATE google_events_brought SET sig = ? WHERE user_id = ? AND uid = ?').run(eventSig(ev), kimUser.id, ev.ical_uid);
  // The Drive file attached to Kim's review at Google was attached to it here once her Drive had come; the one
  // that never came is still waited for. Taken off here, it stays off; it is attached once.
  const { attachGoogleFiles } = await import('../src/migrate/googlelinks.js');
  const rec = () => q("SELECT gids, done FROM google_event_files WHERE user_id = ? AND uid = 'e-kim@acme.com@google.com'").get(kimUser.id);
  assert.deepEqual({ ...rec() }, { gids: '["f1","gone"]', done: '["f1"]' });
  const review = q("SELECT id FROM events WHERE owner_id = ? AND ical_uid = 'e-kim@acme.com@google.com' AND recur_parent IS NULL").get(kimUser.id).id;
  const attached = () => JSON.parse(q('SELECT attachments FROM events WHERE id = ?').get(review).attachments || '[]').map((a) => a.id);
  assert.deepEqual(attached(), [mine(kimUser)]);
  q('UPDATE events SET attachments = NULL WHERE id = ?').run(review);
  assert.equal(attachGoogleFiles(kimUser.org_id, ids), 0);
  assert.deepEqual(attached(), []);
  q("UPDATE google_event_files SET done = NULL WHERE user_id = ? AND uid = 'e-kim@acme.com@google.com'").run(kimUser.id);
  assert.equal(attachGoogleFiles(kimUser.org_id, [kimUser.id]), 1);
  assert.deepEqual(attached(), [mine(kimUser)]);
  assert.equal(attachGoogleFiles(kimUser.org_id, [kimUser.id]), 0);
  assert.equal(attachGoogleFiles(kimUser.org_id, []), 0);
  // Bo's shortcut in his Google Drive is a shortcut here, to his copy of the file; the one to a file that never
  // came waits. Removed here, it isn't made again.
  const { makeGoogleShortcuts } = await import('../src/migrate/googlelinks.js');
  const cuts = () => q('SELECT parent_id, target_id FROM file_shortcuts WHERE owner_id = ?').all(boUser.id).map((r) => ({ ...r }));
  assert.deepEqual(cuts(), [{ parent_id: null, target_id: mine(boUser) }]);
  assert.deepEqual(q('SELECT gid, done FROM google_shortcuts WHERE user_id = ? ORDER BY gid').all(boUser.id).map((r) => [r.gid, r.done]), [['sc1', 1], ['sc2', null]]);
  q('DELETE FROM file_shortcuts WHERE owner_id = ?').run(boUser.id);
  assert.equal(makeGoogleShortcuts(kimUser.org_id, ids), 0);
  q("UPDATE google_shortcuts SET done = NULL WHERE gid = 'sc1'").run();
  assert.equal(makeGoogleShortcuts(kimUser.org_id, ids), 1);
  assert.deepEqual(cuts(), [{ parent_id: null, target_id: mine(boUser) }]);
  assert.equal(makeGoogleShortcuts(kimUser.org_id, ids), 0);
  // Folders are remembered too: a link to a shared drive's folder leads to the folder here, and a shortcut to it is made.
  const sd = q("SELECT b.file_id, f.owner_id FROM google_folders_brought b JOIN files f ON f.id = b.file_id WHERE b.whose = ? AND b.gid = 'sd'").get(`drive:${kimUser.org_id}`);
  assert.ok(sd);
  q("INSERT INTO notes (id, owner_id, title, body, position, created_at, updated_at) VALUES ('relink-f', ?, 'Where', 'https://drive.google.com/drive/folders/sd?usp=sharing', 0, ?, ?)").run(kimUser.id, t, t);
  assert.equal(relinkGoogle(kimUser.org_id, ids, base), 1);
  assert.equal(q("SELECT body FROM notes WHERE id = 'relink-f'").get().body, `${base}/drive/folder/${sd.file_id}`);
  q("DELETE FROM notes WHERE id = 'relink-f'").run();
  q("INSERT INTO google_shortcuts (user_id, gid, target, parent_id) VALUES (?, 'sc-folder', 'sd', NULL), (?, 'sc-self', 'sd', ?)").run(sd.owner_id, sd.owner_id, sd.file_id);
  assert.equal(makeGoogleShortcuts(kimUser.org_id, [sd.owner_id]), 1); // (not the one that would sit inside the folder it points at)
  assert.equal(q('SELECT COUNT(*) AS n FROM file_shortcuts WHERE owner_id = ? AND target_id = ? AND parent_id IS NULL').get(sd.owner_id, sd.file_id).n, 1);
  q('DELETE FROM file_shortcuts WHERE target_id = ?').run(sd.file_id);
  q("DELETE FROM google_shortcuts WHERE gid IN ('sc-folder', 'sc-self')").run();
  // The site's address: the configured one, else the one the admin is on; a nightly run without either changes nothing.
  assert.equal(baseOf({ protocol: 'https', get: () => 'ws.example' }), process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/+$/, '') : 'https://ws.example');
  if (!process.env.PUBLIC_URL) assert.equal(baseOf({ user: kimUser, ip: null }), '');
});

test('a Gmail filter that files under a label waits until the label names can be read, and is said once', async () => {
  const { bringFilters } = await import('../src/migrate/googledomain.js');
  const kimUser = q('SELECT * FROM users WHERE username = ?').get('kim@acme.com');
  const rules = () => JSON.parse(q('SELECT rules FROM mail_rules WHERE user_id = ?').get(kimUser.id)?.rules || '[]').map((r) => [r.name, r.actions.moveTo]);
  kimFilters = { filter: [{ id: 'k1', criteria: { subject: 'Invoice' }, action: { addLabelIds: ['Label_7'], removeLabelIds: ['INBOX'] } }, { id: 'k2', criteria: { from: 'news@shop.example' }, action: { removeLabelIds: ['INBOX'] } }] };
  labelsReadable = false;
  // The names can't be read (mail isn't set up, so Gmail's scope isn't used): the plain one comes, the other waits.
  assert.deepEqual(await bringFilters(kimUser, 'tok:kim@acme.com'), { waiting: 1, added: 1, left_out: 0 });
  assert.deepEqual(rules(), [['From Gmail: from news@shop.example', 'Archive']]);
  // Still waiting on the next run: not said again, and nothing comes twice.
  assert.deepEqual(await bringFilters(kimUser, 'tok:kim@acme.com'), { added: 0, left_out: 0 });
  // Once they can be read (here with Gmail's own scope), it comes, filed under the label's name.
  labelsReadable = true;
  let asked = 0;
  assert.deepEqual(await bringFilters(kimUser, 'tok:kim@acme.com', async () => { asked++; return 'tok:kim@acme.com'; }), { added: 1, left_out: 0 });
  assert.equal(asked, 0); // (the first way worked)
  assert.deepEqual(rules(), [['From Gmail: from news@shop.example', 'Archive'], ['From Gmail: subject Invoice', 'Suppliers']]);
  assert.deepEqual(await bringFilters(kimUser, 'tok:kim@acme.com'), { added: 0, left_out: 0 });
  kimFilters = {};
});

test('Ready to switch?: what is left before the company stops using Google, in the order to do it', async () => {
  const { switchChecklist, bringEveryone, googleDomainOf } = await import('../src/migrate/googledomain.js');
  assert.equal((await kim('GET', '/api/orgs/current/migration/google/switch')).status, 403);
  // (a run that finished, with one person who couldn't be read)
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const askedOf = {}, boAsks = [];
  let drivePasses = 0, chatPasses = 0;
  const chatSecond = [], driveSecond = [];
  const chatTwice = async (_r, { onChange = () => {}, onRefused = () => {}, people, only, onListed }) => { chatPasses++; if (chatPasses === 1) onRefused(new Set(['spaces/X1', 'spaces/X2']), new Set(['kim@acme.com'])); else chatSecond.push(people.map((x) => x.email), [...(only || [])], typeof onListed); const st = chatPasses === 1 ? { status: 'done', spaces: 1, messages: 3, skipped: 0, left_out: 0, refused: 2 } : { status: 'done', spaces: 1, messages: 2, skipped: 1, left_out: 0, refused: 1 }; onChange(st); return st; };
  const twice = async (_r, _s, onDrive, _st, _seen, onlyIds) => { drivePasses++; driveSecond.push(onlyIds ? [...onlyIds] : null); const l = drivePasses === 1 ? [{ id: 'dx', name: 'Sales', status: 'done', summary: '1 file, 2 members, 1 file couldn’t be downloaded from Google (Odd.txt)', refused: 1, missing: 1, missing_names: ['Odd.txt'] }] : [{ id: 'dx', name: 'Sales', status: 'done', summary: '1 new file', came: 1 }]; onDrive(l); return l; };
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: false, again: true, forms: null, tasks: null, keep: null, groups: null, drives: twice, chat: chatTwice, rooms: null, photos: null, signatures: null, bring: async (u, _t, o) => { askedOf[u.username] = (askedOf[u.username] || 0) + 1; if (u.username === 'bo@acme.com') { boAsks.push([o.calendar, o.contacts, o.drive]); return boAsks.length === 1 ? { drive: { files: 2, failed: 1, failed_names: ['Odd.txt'] } } : { drive: { files: 1 } }; } if (u.username === 'lou@acme.com') throw new Error('Google refused: Invalid email or User ID'); if (u.username === 'kim@acme.com' && askedOf[u.username] === 1) throw new Error('Google answered 503'); return {}; } });
  for (let i = 0; i < 200 && googleDomainOf(admin.org_id).run.status === 'running'; i++) await new Promise((x) => setTimeout(x, 50));
  // Whoever couldn't be read is tried a second time by the run itself: Kim, refused once, is done; Lou still can't be.
  const tried2 = JSON.parse(JSON.stringify(googleDomainOf(admin.org_id).run)).people;
  const t2 = (e) => { const p = tried2.find((x) => x.email === e); return [p.status, !!p.second_try, p.first_error || null, p.error || null]; };
  assert.deepEqual([t2('kim@acme.com'), t2('lou@acme.com'), t2('bo@acme.com')], [['done', true, 'Google answered 503', null], ['error', true, 'Google refused: Invalid email or User ID', 'Google refused: Invalid email or User ID'], ['done', false, null, null]]);
  assert.equal(askedOf['kim@acme.com'], 2);
  // The second tries go only where something was refused: that shared drive, and those conversations as the person they were refused to.
  assert.deepEqual([driveSecond, chatSecond], [[null, ['dx']], [['kim@acme.com'], ['spaces/X1', 'spaces/X2'], 'undefined']]);
  // Google Chat likewise: the conversations Google wouldn't give are tried once more; one comes, one still doesn't.
  const chat2 = JSON.parse(JSON.stringify(googleDomainOf(admin.org_id).run)).chat;
  assert.deepEqual([chatPasses, chat2.spaces, chat2.messages, chat2.second_spaces, chat2.second_messages, chat2.refused], [2, 1, 3, 1, 2, 1]);
  assert.match((await import('../src/migrate/googledomain.js')).runReport(admin.org_id), /Chat,Google Chat history,,Brought over,"1 conversation, 3 messages; 1 more conversation \(2 messages\) came on a second try",1 conversation Google wouldn’t give: tried again on the next run/);
  // The report and the activity log say what came on a second try.
  const text2 = (await import('../src/migrate/googledomain.js')).runReport(admin.org_id);
  assert.match(text2, /Kim Park,kim@acme\.com,Brought over,[^\n]*read on a second try/);
  assert.match(text2, /Bo Lind,bo@acme\.com,Brought over,[^\n]*1 more file came on a second try/);
  assert.match(text2, /Shared drive,Sales,,Brought over,[^\n]*1 more file came on a second try/);
  const logged2 = q("SELECT target, details FROM audit_log WHERE org_id = ? AND action = 'migration.google_bring' AND details LIKE '%second_try%'").all(admin.org_id).map((r) => [r.target, JSON.parse(r.details)]);
  assert.deepEqual(logged2, [['bo@acme.com', { second_try: true, files: 1 }], ['Shared drive: Sales', { second_try: true, files: 1 }], ['Google Chat', { second_try: true, conversations: 1, messages: 2 }]]);
  // The shared drive with a file Google wouldn't give is gone through a second time, and the file comes then.
  const dr2 = JSON.parse(JSON.stringify(googleDomainOf(admin.org_id).run)).drives;
  assert.deepEqual([drivePasses, dr2.length, dr2[0].summary.startsWith('1 file, 2 members'), dr2[0].second_files, dr2[0].missing, dr2[0].missing_names], [2, 1, true, 1, 0, []]);
  // Bo was read, but Google wouldn't give one of his files: just his Drive is asked for again, and it comes.
  const bo2 = tried2.find((x) => x.email === 'bo@acme.com');
  assert.deepEqual([boAsks, bo2.second_files, bo2.missing, bo2.missing_names], [[[true, true, true], [false, false, true]], 1, 0, []]);
  const { status, body } = await ana('GET', '/api/orgs/current/migration/google/switch');
  assert.equal(status, 200);
  // One person at Google has no account here; the last run had a problem (Lou isn't at Google); mail isn't set up here.
  assert.deepEqual(body.steps.map((s) => [s.key, s.ok, !!s.skipped]), [['accounts', false, false], ['suspended', false, true], ['run', false, false], ['chat', false, false], ['fresh', true, false], ['verified', false, false], ['mail', false, true], ['signedin', false, false]]);
  // (the Chat conversation Google wouldn't give even on the second try has a line of its own, with what to do)
  assert.equal(body.steps.find((s) => s.key === 'chat').detail, '1 conversation in Google Chat couldn’t be read in the last run, even on its second try: Bring what’s new since tries it again');
  // (the run verified itself when it finished: no second click was needed, and the run carries the result)
  assert.match(body.steps[5].detail, /^Verified \d{4}-\d\d-\d\d \d\d:\d\d UTC: \d (is|are) short \(/);
  const own = JSON.parse(JSON.stringify(googleDomainOf(admin.org_id).run)).verified;
  assert.deepEqual([own.ok, own.short.some((x) => /No account here yet/.test(x))], [false, true]);
  // A verification from before a later run is said to be old.
  const { lastVerified } = await import('../src/migrate/googledomain.js');
  const kept = lastVerified(admin.org_id);
  q('UPDATE orgs SET g_verified = ? WHERE id = ?').run(JSON.stringify({ ...kept, at: 1000 }), admin.org_id);
  assert.match((await ana('GET', '/api/orgs/current/migration/google/switch')).body.steps[5].detail, /^Verified 1970-01-01 00:00 UTC, before the last run: Verify the move again$/);
  // Verified again by hand: it names who is short (someone at Google has no account here yet), and the report has the same.
  await ana('GET', '/api/orgs/current/migration/google/verify');
  const proven = (await ana('GET', '/api/orgs/current/migration/google/switch')).body.steps.find((s) => s.key === 'verified');
  assert.deepEqual([proven.ok, !!proven.skipped], [false, false]);
  assert.match(proven.detail, /^Verified .* UTC: \d (is|are) short \(.*\(No account here yet\).*\)\. Bring what’s new since, then Verify the move again$/);
  assert.match((await ana('GET', '/api/orgs/current/migration/google/report')).body.csv, /\r\nVerified,What is at Google against what is here,,Short,"\d+ of \d+ files, \d+ of \d+ contacts, \d+ of \d+ events, \d+ of \d+ tasks, \d+ of \d+ notes, \d+ of \d+ files in shared drives, \d+ of \d+ groups \(\d+ of \d+ members\), \d+ of \d+ rooms, \d+ of \d+ Chat conversations; verified [^"]+",/);
  // Google Tasks are counted too: a task of Kim's that is at Google and wasn't brought makes her short, by tasks.
  const { verifyMove } = await import('../src/migrate/googledomain.js');
  const kimId = q("SELECT id FROM users WHERE username = 'kim@acme.com'").get().id;
  const oneTask = q('SELECT gid, done FROM google_tasks_brought WHERE user_id = ? LIMIT 1').get(kimId);
  q('DELETE FROM google_tasks_brought WHERE user_id = ? AND gid = ?').run(kimId, oneTask.gid);
  const tk = (await verifyMove(admin.org_id)).people.find((p) => p.email === 'kim@acme.com');
  assert.deepEqual([tk.ok, tk.tasks], [false, { google: 3, here: 2 }]);
  assert.match(lastVerified(admin.org_id).short.join('; '), /Kim Park \(2 of 3 tasks\)/);
  q('INSERT INTO google_tasks_brought (user_id, gid, done) VALUES (?, ?, ?)').run(kimId, oneTask.gid, oneTask.done);
  const tk2 = await verifyMove(admin.org_id);
  assert.deepEqual([tk2.people.find((p) => p.email === 'kim@acme.com').ok, lastVerified(admin.org_id).tasks], [true, [3, 3]]);
  // Someone suspended at Google isn't moved: said (it doesn't hold the switch up), with what to do to keep what they have.
  assert.match(body.steps[1].detail, /^1 account \(gone@acme\.com\): Google lets nobody read a suspended account, so its own files, calendar and mail stay at Google\. To keep them, transfer the files/);
  assert.equal(body.steps[0].detail, '1 person at Google has no account here yet: Move the whole company here makes them');
  assert.match(body.steps[2].detail, /^1 thing couldn’t be brought in the last run/);
  assert.match(body.steps[7].detail, /^\d of 4 people so far$/);
  // With mail set up: how many mailboxes were copied, and whether each domain's mail arrives here yet; a day later
  // the last run is too old to switch on.
  const orgId = q("SELECT org_id FROM users WHERE username = 'ana@acme.com'").get().org_id;
  const later = await switchChecklist(orgId, { mail: true, mx: async (d) => d !== 'acme.com', now: Date.now() + 25 * 3600e3 });
  assert.deepEqual(later.map((s) => [s.key, s.ok]), [['accounts', false], ['suspended', false], ['run', false], ['chat', false], ['fresh', false], ['verified', false], ['mail', false], ['mx:acme.com', false], ['signedin', false]]);
  assert.match(later[6].detail, /^\d of 4 mailboxes copied/);
  // The switch-over day written out: what is still open, then the day in order, with each domain's records to set.
  const { switchDayPlan } = await import('../src/migrate/googledomain.js');
  const plan = await switchDayPlan(orgId, { steps: later, mail: true });
  assert.match(plan, /^Switch-over day: .+ leaves Google Workspace\n/);
  assert.match(plan, /BEFORE THE DAY\n {2}\[ \] 1\. Everyone at Google has an account here: /);
  assert.ok(!/New mail for acme\.com arrives here:/.test(plan.split('ON THE DAY')[0])); // (the MX change belongs to the day itself)
  assert.match(plan, /ON THE DAY, IN THIS ORDER\n {2}\[ \] 1\. Admin → Moving here → Bring what’s new since/);
  assert.match(plan, /set these \(replacing Google’s MX records[^\n]*\n {8}MX {3}acme\.com {2}→ {2}10 \S+\n {8}TXT  acme\.com {2}→ {2}v=spf1 mx ~all\n/);
  assert.match(plan, /TWO DAYS LATER[\s\S]*Domain-wide delegation, delete the client with Client ID \d+; then Disconnect here/);
  const plain = await switchDayPlan(orgId, { steps: later, mail: false });
  assert.match(plain, /Mail isn’t set up on this server: leave the MX records as they are/);
  assert.ok(!plain.includes('lower the TTL') && !plain.includes('v=spf1'));
  const viaApi = await ana('GET', '/api/orgs/current/migration/google/switch-plan');
  assert.deepEqual([viaApi.status, /^switch-over-day-\d{4}-\d\d-\d\d\.txt$/.test(viaApi.body.name), viaApi.body.text.startsWith('Switch-over day: ')], [200, true, true]);
  assert.equal((await kim('GET', '/api/orgs/current/migration/google/switch-plan')).status, 403);
  // A switch-over day picked: the plan names it, and the admins are reminded the day before, on it and two days after, each once.
  const { setSwitchDay, switchDayReminders } = await import('../src/migrate/googledomain.js');
  const at = (d) => Date.parse(`${d}T12:00:00`);
  assert.throws(() => setSwitchDay(orgId, '2027-02-28', { now: at('2027-03-01') }), /today or a day to come/);
  assert.throws(() => setSwitchDay(orgId, 'soon', { now: at('2027-03-01') }), /Choose a day/);
  assert.equal(setSwitchDay(orgId, '2027-03-10', { now: at('2027-03-01') }), '2027-03-10');
  // The seven steps at the top of the card, each from the real state.
  const stepsNow = Object.fromEntries(googleDomainOf(orgId).steps.map((x) => [x.key, x.done]));
  assert.deepEqual(Object.keys(stepsNow), ['connect', 'check', 'move', 'fresh', 'day', 'told', 'after']);
  assert.deepEqual([stepsNow.connect, stepsNow.move, stepsNow.day, stepsNow.told, stepsNow.after], [true, googleDomainOf(orgId).run?.status === 'done', true, false, false]);
  assert.match(await switchDayPlan(orgId, { steps: later, mail: true }), /\nThe day: Wednesday, 10 March 2027\.\n/);
  const reminders = () => q("SELECT n.title FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.username = 'ana@acme.com' AND n.title LIKE '%witch-over day%' ORDER BY n.rowid").all().map((n) => n.title);
  const had = reminders().length;
  assert.deepEqual(switchDayReminders({ now: at('2027-03-08') }), []);
  assert.deepEqual(switchDayReminders({ now: at('2027-03-09') }), [[orgId, 'before']]);
  assert.deepEqual(switchDayReminders({ now: at('2027-03-09') }), []);
  assert.deepEqual(switchDayReminders({ now: at('2027-03-10') }), [[orgId, 'day']]);
  assert.deepEqual(switchDayReminders({ now: at('2027-03-11') }), []);
  assert.deepEqual(switchDayReminders({ now: at('2027-03-12') }), [[orgId, 'after']]);
  assert.deepEqual(switchDayReminders({ now: at('2027-03-20') }), []);
  assert.deepEqual(reminders().slice(had), ['Switch-over day is tomorrow', 'Today is switch-over day', 'Two days since switch-over day']);
  // (two days on, the reminder names who hasn't been here since the day: nobody here has, by that clock)
  assert.deepEqual([...new Set(q("SELECT n.link FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.username = 'ana@acme.com' AND n.title LIKE '%witch-over day%'").all().map((n) => n.link))], ['/admin?tab=moving&ready=1']);
  const twoDays = q("SELECT n.body FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.username = 'ana@acme.com' AND n.title = 'Two days since switch-over day' ORDER BY n.rowid DESC").get().body;
  const activeNames = q('SELECT name FROM users WHERE org_id = ? AND disabled = 0 ORDER BY name COLLATE NOCASE').all(orgId).map((u) => u.name);
  assert.ok(twoDays.includes(`Not signed in here since the switch-over day: ${activeNames.slice(0, 5).join(', ')}${activeNames.length > 5 ? ` and ${activeNames.length - 5} more` : ''}; they may still be using Google`), twoDays);
  // The plan lists them too, once the day has come (not before).
  assert.ok(!(await switchDayPlan(orgId, { steps: later, mail: false, now: at('2027-03-09') })).includes('Not signed in here since the day began'));
  assert.match(await switchDayPlan(orgId, { steps: later, mail: false, now: at('2027-03-10') }), new RegExp(`Not signed in here since the day began \\(${activeNames.length}\\): ${activeNames[0]}`));
  // (picked again: the reminders start again; a server off over the day itself gives the later one only)
  setSwitchDay(orgId, '2027-04-10', { now: at('2027-04-01') });
  assert.deepEqual(switchDayReminders({ now: at('2027-04-13') }), [[orgId, 'after']]);
  assert.deepEqual(switchDayReminders({ now: at('2027-04-14') }), []);
  // Tell everyone can go up by itself that morning (7 by the server's clock); the plan says so.
  const { switchAnnouncement } = await import('../src/migrate/googledomain.js');
  setSwitchDay(orgId, '2027-03-10');
  const onDay = switchAnnouncement(orgId);
  assert.deepEqual(onDay.on_day, { day: '2027-03-10', starts_at: new Date('2027-03-10T07:00:00').getTime() });
  const up = await ana('POST', '/api/announcements', { text: onDay.text, link: '/', tone: 'info', starts_at: onDay.on_day.starts_at });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(switchAnnouncement(orgId).posted.starts_at, onDay.on_day.starts_at);
  assert.match(await switchDayPlan(orgId, { steps: later, mail: false }), /The announcement goes up by itself at 2027-03-10 \d\d:\d\d UTC: check it is there/);
  // The day picked again: the announcement waiting for the old morning moves to the new one (how long it stays up kept).
  const m10 = new Date('2027-03-10T07:00:00').getTime(), m12 = new Date('2027-03-12T07:00:00').getTime(), m11 = new Date('2027-03-11T07:00:00').getTime();
  q('UPDATE announcements SET until = ? WHERE id = ?').run(m10 + 3 * 864e5, switchAnnouncement(orgId).posted.id);
  setSwitchDay(orgId, '2027-03-12');
  assert.equal(switchAnnouncement(orgId).posted.starts_at, m12);
  assert.equal(q('SELECT until FROM announcements WHERE id = ?').get(switchAnnouncement(orgId).posted.id).until, m12 + 3 * 864e5);
  const repicked = await ana('PUT', '/api/orgs/current/migration/google/switch-day', { day: '2027-03-11' });
  assert.deepEqual(repicked.body, { switch_day: '2027-03-11', announcement_at: m11 });
  // (one already up stays as it is; so does a day cleared)
  assert.deepEqual((await ana('PUT', '/api/orgs/current/migration/google/switch-day', { day: null })).body, { switch_day: null, announcement_at: m11 });
  q('UPDATE announcements SET starts_at = ? WHERE id = ?').run(Date.now() - 1000, switchAnnouncement(orgId).posted.id);
  const shown = await ana('PUT', '/api/orgs/current/migration/google/switch-day', { day: '2027-03-11' });
  assert.deepEqual(shown.body, { switch_day: '2027-03-11' });
  assert.ok(switchAnnouncement(orgId).posted.starts_at < Date.now());
  // Its words can be corrected in place (admins only; nothing posted twice).
  const waitingId = switchAnnouncement(orgId).posted.id;
  assert.equal((await kim('PATCH', `/api/announcements/${waitingId}`, { text: 'x' })).status, 403);
  assert.equal((await ana('PATCH', `/api/announcements/${waitingId}`, { text: ' ' })).status, 400);
  assert.equal((await ana('PATCH', '/api/announcements/nope', { text: 'x' })).status, 404);
  const fixed = await ana('PATCH', `/api/announcements/${waitingId}`, { text: 'We’ve moved from Google: use Workspace from today.' });
  assert.deepEqual([fixed.status, fixed.body.text], [200, 'We’ve moved from Google: use Workspace from today.']);
  assert.equal(switchAnnouncement(orgId).posted.text, 'We’ve moved from Google: use Workspace from today.');
  q("DELETE FROM announcements WHERE org_id = ? AND text LIKE 'We’ve moved from Google%'").run(orgId);
  setSwitchDay(orgId, '2026-01-01', { now: Date.parse('2025-12-01T12:00:00') }); // (a day gone by: no morning to post on)
  assert.equal(switchAnnouncement(orgId).on_day, undefined);
  // Once the day has come, "signed in here" counts since it began, naming who hasn't been (to remind them).
  setSwitchDay(orgId, '2027-03-10', { now: at('2027-03-01') });
  const active = q('SELECT id, name, username FROM users WHERE org_id = ? AND disabled = 0 ORDER BY name COLLATE NOCASE').all(orgId);
  const keepActive = q('SELECT id, last_active, recovery_email, must_change_password FROM users WHERE org_id = ?').all(orgId);
  q('UPDATE users SET last_active = ? WHERE org_id = ?').run(Date.parse('2027-03-09T18:00:00'), orgId);
  q('UPDATE users SET last_active = ? WHERE id = ?').run(Date.parse('2027-03-10T08:00:00'), active[0].id);
  const before = (await switchChecklist(orgId, { mail: false, now: at('2027-03-09') })).find((s) => s.key === 'signedin');
  assert.deepEqual([before.label, before.ok, before.ids], ['People have signed in here', true, undefined]);
  const onTheDay = (await switchChecklist(orgId, { mail: false, now: at('2027-03-10') })).find((s) => s.key === 'signedin');
  assert.equal(onTheDay.label, 'People have signed in here since the switch-over day began');
  assert.deepEqual([onTheDay.ok, onTheDay.ids], [false, active.slice(1).map((u) => u.id)]);
  const homes = new Map(q('SELECT id, recovery_email FROM users WHERE org_id = ?').all(orgId).map((u) => [u.id, u.recovery_email]));
  assert.deepEqual(onTheDay.contacts, active.slice(1).map((u) => `${u.name} <${u.username}>${homes.get(u.id) ? ` (home: ${homes.get(u.id)})` : ''}`));
  assert.ok(onTheDay.contacts.some((l) => / \(home: [^)]+@[^)]+\)$/.test(l)), 'a home address where Google gave one');
  assert.equal(onTheDay.detail, `1 of ${active.length} people since 2027-03-10; not yet: ${active.slice(1, 6).map((u) => u.name).join(', ')}${active.length > 6 ? '…' : ''}`);
  // Reminded at their home address: a fresh link for someone still to choose a password, where to sign in for the rest.
  const { remindToSignIn, setWelcomeMailer, setReminderMailer } = await import('../src/migrate/signinlinks.js');
  const [a1, a2, a3] = active.slice(1);
  q("UPDATE users SET recovery_email = NULL WHERE org_id = ?").run(orgId);
  q("UPDATE users SET recovery_email = 'one@home.example', must_change_password = 1 WHERE id = ?").run(a1.id);
  q("UPDATE users SET recovery_email = 'two@home.example', must_change_password = 0 WHERE id = ?").run(a2.id);
  const welcomes = [], reminders2 = [];
  setWelcomeMailer(async (u, to, link) => { welcomes.push([u.username, to, link]); });
  setReminderMailer(async (u, to, address) => { if (to === 'bad@home.example') throw new Error('no'); reminders2.push([u.username, to, address]); });
  const anaUser = q("SELECT id FROM users WHERE username = 'ana@acme.com'").get();
  assert.deepEqual(await remindToSignIn(orgId, [a1.id, a2.id, a3.id, 'not-someone'], { base: 'https://ws.example', exceptId: anaUser.id }), { sent: 2, no_address: 1, failed: 0, already: 0 });
  assert.deepEqual(welcomes.map((w) => w.slice(0, 2)), [[a1.username, 'one@home.example']]);
  assert.match(welcomes[0][2], /^https:\/\/ws\.example\/reset\/[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(reminders2, [[a2.username, 'two@home.example', 'https://ws.example']]);
  q("UPDATE users SET recovery_email = 'bad@home.example' WHERE id = ?").run(a3.id);
  assert.deepEqual(await remindToSignIn(orgId, [a3.id], { base: 'https://ws.example' }), { sent: 0, no_address: 0, failed: 1, already: 0 });
  // Emailed once a day at most; the step says how many were reminded (by email, or asked directly by an admin).
  assert.deepEqual(await remindToSignIn(orgId, [a1.id, a2.id], { base: 'https://ws.example' }), { sent: 0, no_address: 0, failed: 0, already: 2 });
  const onDayClock = () => q('UPDATE signin_nudges SET at = ?').run(at('2027-03-10') - 36e5); // (as if done that morning)
  onDayClock();
  const remindedStep = (await switchChecklist(orgId, { mail: false, now: at('2027-03-10') })).find((s) => s.key === 'signedin');
  assert.match(remindedStep.detail, /\(2 reminded in the last day\)$/);
  const asked = await ana('POST', '/api/orgs/current/migration/google/asked', { ids: active.slice(1).map((u) => u.id).concat('not-someone') });
  assert.deepEqual([asked.status, asked.body], [200, { asked: active.length - 1 }]);
  assert.equal((await kim('POST', '/api/orgs/current/migration/google/asked', { ids: [a1.id] })).status, 403);
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/asked', {})).status, 400);
  onDayClock();
  assert.match((await switchChecklist(orgId, { mail: false, now: at('2027-03-10') })).find((s) => s.key === 'signedin').detail, active.length - 1 === 1 ? /\(reminded in the last day\)$/ : /\(all reminded in the last day\)$/);
  // (asked directly isn't emailed: the next email goes out)
  assert.equal((await remindToSignIn(orgId, [a2.id], { base: 'https://ws.example' })).sent, 1);
  q('DELETE FROM signin_nudges').run();
  // (only where this server sends mail; only an admin)
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/remind-signin', { ids: [a2.id] })).status, 409);
  assert.equal((await kim('POST', '/api/orgs/current/migration/google/remind-signin', { ids: [a2.id] })).status, 403);
  for (const u of keepActive) q('UPDATE users SET last_active = ?, recovery_email = ?, must_change_password = ? WHERE id = ?').run(u.last_active, u.recovery_email, u.must_change_password, u.id);
  q("DELETE FROM password_resets WHERE user_id = ?").run(a1.id);
  // Through the API: cleared with null; nothing is said for no day.
  assert.equal((await ana('PUT', '/api/orgs/current/migration/google/switch-day', { day: 'nope' })).status, 400);
  assert.deepEqual((await ana('PUT', '/api/orgs/current/migration/google/switch-day', { day: null })).body, { switch_day: null });
  assert.equal(googleDomainOf(orgId).switch_day, null);
  assert.equal((await kim('PUT', '/api/orgs/current/migration/google/switch-day', { day: null })).status, 403);
  // Someone suspended at Google whose account here is still on (they left after it was made): said, with their id,
  // and Suspend them here too (the usual suspend for several) clears it.
  q("INSERT INTO users (id, org_id, username, name, password_hash, created_at) VALUES ('gone-here', ?, 'gone@acme.com', 'Gone Away', 'x', 0)").run(orgId);
  const leftStep = (await switchChecklist(orgId, { mail: false })).find((s) => s.key === 'left');
  assert.deepEqual([leftStep?.ok, leftStep?.ids, leftStep?.label], [false, ['gone-here'], 'People suspended at Google are suspended here too']);
  // (their manager at Google, Ana, is here: their files can go to her)
  const anaId = q("SELECT id FROM users WHERE username = 'ana@acme.com'").get().id;
  assert.deepEqual(leftStep.heirs, { 'gone-here': anaId });
  const { insertFile } = await import('../src/routes/files.js');
  const goneFolder = insertFile({ owner: 'gone-here', parentId: null, name: 'Plans', kind: 'folder' });
  insertFile({ owner: 'gone-here', parentId: goneFolder, name: 'q3.txt', kind: 'file' });
  // Only someone suspended: their files don't go while they can still sign in.
  assert.equal((await ana('POST', '/api/users/gone-here/give-files', { to: anaId })).status, 400);
  assert.equal(leftStep.detail, '1 person is suspended at Google but can still sign in here (gone@acme.com): Suspend them here too keeps what they have here, as for anyone suspended');
  assert.equal((await ana('POST', '/api/users/bulk', { ids: leftStep.ids, action: 'suspend' })).status, 200);
  assert.equal((await switchChecklist(orgId, { mail: false })).find((s) => s.key === 'left'), undefined);
  assert.equal((await ana('POST', '/api/users/gone-here/give-files', { to: 'gone-here' })).status, 400); // (not to themselves)
  // Their upcoming meeting can go with them to a colleague too (a past one stays theirs).
  const hour = 36e5, soon = Date.now() + 24 * hour;
  q("INSERT INTO events (id, owner_id, title, start, end) VALUES ('gone-ev', 'gone-here', 'Team sync', ?, ?), ('gone-old', 'gone-here', 'Old sync', ?, ?)").run(soon, soon + hour, soon - 72 * hour, soon - 71 * hour);
  const gave = await ana('POST', '/api/users/gone-here/give-files', { to: anaId, events_to: anaId });
  assert.deepEqual([gave.status, gave.body.moved, gave.body.meetings_moved], [200, 2, 1]);
  assert.deepEqual(q("SELECT id, owner_id FROM events WHERE id IN ('gone-ev', 'gone-old') ORDER BY id").all().map((e) => [e.id, e.owner_id]), [['gone-ev', anaId], ['gone-old', 'gone-here']]);
  q("DELETE FROM events WHERE id IN ('gone-ev', 'gone-old')").run();
  assert.equal((await ana('POST', '/api/users/gone-here/give-files', {})).status, 400); // (neither: nothing to do)
  // Their mail from now on: a copy to Ana, made by the mail server's rules for them (none run otherwise while suspended).
  const { buildMailConfig } = await import('../src/mail/config.js');
  assert.equal(buildMailConfig()['sieve/gone@acme.com.sieve'], undefined);
  const mailed = await ana('POST', '/api/users/gone-here/give-files', { mail_to: anaId });
  assert.deepEqual([mailed.status, mailed.body.mail_to], [200, 'ana@acme.com']);
  assert.match(buildMailConfig()['sieve/gone@acme.com.sieve'] || '', /redirect :copy "ana@acme\.com";/);
  // Admin → Activity's "Moving from Google": just what was done for the move, the handing over included.
  const moveLog = (await ana('GET', '/api/audit?action=google-move')).body.entries;
  const kinds = new Set(moveLog.map((e) => e.action));
  assert.ok(['migration.google_switch_day', 'migration.google_signin_asked', 'user.give_files'].every((k) => kinds.has(k)), [...kinds].join(' '));
  assert.ok([...kinds].every((k) => /^migration\.google(_|$)/.test(k) || ['user.signin_links', 'user.give_files', 'user.left_mail_off'].includes(k)), [...kinds].join(' '));
  assert.equal((await ana('GET', '/api/audit?action=google-move,announcement')).status, 200);
  // (not while Ana's own account is off)
  q('UPDATE users SET disabled = 1 WHERE id = ?').run(anaId);
  assert.equal(buildMailConfig()['sieve/gone@acme.com.sieve'], undefined);
  q('UPDATE users SET disabled = 0 WHERE id = ?').run(anaId);
  // Stopped by hand: their mailbox alone gets it again (and there is nothing to stop a second time).
  assert.equal((await ana('DELETE', '/api/users/gone-here/left-mail')).status, 200);
  assert.equal(buildMailConfig()['sieve/gone@acme.com.sieve'], undefined);
  assert.equal((await ana('DELETE', '/api/users/gone-here/left-mail')).status, 400);
  // Cleared when the colleague's account goes, and when theirs is restored.
  q("INSERT INTO users (id, org_id, username, name, password_hash, created_at) VALUES ('heir-tmp', ?, 'heir@acme.com', 'Heir Temp', 'x', 0)").run(orgId);
  q("UPDATE users SET left_mail_to = 'heir-tmp' WHERE id = 'gone-here'").run();
  q("DELETE FROM users WHERE id = 'heir-tmp'").run();
  assert.equal(q("SELECT left_mail_to FROM users WHERE id = 'gone-here'").get().left_mail_to, null);
  q('UPDATE users SET left_mail_to = ? WHERE id = ?').run(anaId, 'gone-here');
  assert.equal((await ana('PATCH', '/api/users/gone-here', { disabled: false })).status, 200);
  assert.equal(q("SELECT left_mail_to FROM users WHERE id = 'gone-here'").get().left_mail_to, null);
  q("UPDATE users SET disabled = 1 WHERE id = 'gone-here'").run();
  const top = q("SELECT f.id, f.name, f.owner_id FROM files f WHERE f.id = (SELECT parent_id FROM files WHERE id = ?)").get(goneFolder);
  assert.deepEqual([top.name, top.owner_id, q('SELECT COUNT(*) AS n FROM files WHERE owner_id = ?').get('gone-here').n], ['Files from Gone Away', anaId, 0]);
  assert.equal(q("SELECT owner_id FROM files WHERE name = 'q3.txt' AND parent_id = ?").get(goneFolder).owner_id, anaId);
  assert.equal(q("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.give_files' AND target = 'gone@acme.com'").get().n, 2); // (the files and meetings, then the mail)
  q('DELETE FROM files WHERE id IN (?, ?)').run(goneFolder, top.id);
  q("DELETE FROM files WHERE name = 'q3.txt' AND parent_id = ?").run(goneFolder);
  q("DELETE FROM users WHERE id = 'gone-here'").run();
  assert.match(later[7].detail, /MX record still points elsewhere/);
  // Someone whose latest import from Gmail stopped part-way is named on the mail line, with what starts it again.
  const boUser = q("SELECT id FROM users WHERE username = 'bo@acme.com'").get().id;
  q('INSERT INTO mail_imports (id, user_id, host, username, status, total, copied, skipped, error, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('stopped-1', boUser, 'imap.gmail.com', 'bo@acme.com', 'failed', 20, 5, 0, 'The connection went', Date.now());
  assert.match((await switchChecklist(orgId, { mail: true, mx: async () => true })).find((s) => s.key === 'mail').detail, /^\d of 4 mailboxes copied; 1 import stopped part-way \(Bo Lind\): Bring what’s new since starts it again$/);
  q("DELETE FROM mail_imports WHERE id = 'stopped-1'").run();
  assert.match((await switchChecklist(orgId, { mail: true, mx: async () => true })).find((s) => s.key === 'mail').detail, /^\d of 4 mailboxes copied$/);
  assert.equal((await switchChecklist(orgId, { mail: true, mx: async () => true })).find((s) => s.key === 'mx:acme.com').ok, true);
  // Once that person has an account here too, the first line is ticked.
  const spare = USERS.filter((u) => !u.suspended && /@acme\.com$/i.test(u.primaryEmail) && !q('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(u.primaryEmail));
  assert.equal(spare.length, 1);
  USERS.splice(USERS.indexOf(spare[0]), 1);
  const all = await switchChecklist(orgId);
  USERS.push(spare[0]);
  assert.deepEqual([all[0].ok, all[0].detail], [true, 'All 3 at Google']);
  // Google Keep notes are counted the same way (Kim's two; the one Bo only has shared with him isn't his to bring).
  assert.deepEqual([tk2.people.find((p) => p.email === 'kim@acme.com').notes, tk2.people.find((p) => p.email === 'bo@acme.com').notes], [{ google: 2, here: 2 }, { google: 0, here: 0 }]);
  const oneNote = q('SELECT * FROM google_notes_brought WHERE user_id = ? LIMIT 1').get(kimId);
  q('DELETE FROM google_notes_brought WHERE user_id = ? AND gid = ?').run(kimId, oneNote.gid);
  const nk = (await verifyMove(admin.org_id)).people.find((p) => p.email === 'kim@acme.com');
  assert.deepEqual([nk.ok, nk.notes], [false, { google: 2, here: 1 }]);
  assert.match(lastVerified(admin.org_id).short.join('; '), /Kim Park \(1 of 2 notes\)/);
  q('INSERT INTO google_notes_brought (user_id, gid, at, note_id, updated, here_at) VALUES (?, ?, ?, ?, ?, ?)').run(kimId, oneNote.gid, oneNote.at, oneNote.note_id, oneNote.updated, oneNote.here_at);
  assert.deepEqual(lastVerified((await verifyMove(admin.org_id)) && admin.org_id).notes, [2, 2]);
  // The rooms to book too: one named at Google with no room of that name here is named, and can be retried.
  assert.deepEqual(tk2.rooms, { google: 2, here: 2, missing: [] });
  q("UPDATE rooms SET name = 'Somewhere else' WHERE org_id = ? AND lower(name) = 'boardroom'").run(admin.org_id);
  const rv = await verifyMove(admin.org_id);
  assert.deepEqual([rv.ok, rv.rooms], [false, { google: 2, here: 1, missing: ['boardroom'] }]);
  assert.ok(lastVerified(admin.org_id).short.includes('Rooms (1 of 2: boardroom not here)') && lastVerified(admin.org_id).short_rooms);
  q("UPDATE rooms SET name = 'boardroom' WHERE org_id = ? AND name = 'Somewhere else'").run(admin.org_id);
  // A big company: everyone the directory lists is counted (not only the first 500), and while it goes the card can say how far it has got.
  const crowd = Array.from({ length: 620 }, (_, i) => ({ id: `9${i}`, primaryEmail: `zz${i}@acme.com`, name: { fullName: `Crowd ${i}` } }));
  USERS.push(...crowd);
  const big = verifyMove(admin.org_id), seenAt = [];
  for (let i = 0; i < 20000 && !seenAt.some((c) => c.done > 500); i++) { const c = googleDomainOf(admin.org_id).counting; if (c) seenAt.push(c); await new Promise((r) => setImmediate(r)); }
  const bigDone = await big;
  USERS.splice(USERS.indexOf(crowd[0]), crowd.length);
  assert.ok(bigDone.people.length > 620 && bigDone.people.some((p) => p.email === 'zz619@acme.com'), `people counted: ${bigDone.people.length}`);
  assert.ok(seenAt.length && seenAt.every((c) => c.total >= bigDone.people.length && c.total === seenAt[0].total && c.done <= c.total) && seenAt.at(-1).done > 500, JSON.stringify(seenAt.slice(-2)));
  assert.equal(googleDomainOf(admin.org_id).counting, undefined); // (over: nothing left saying it is going)
  assert.equal(lastVerified(admin.org_id).people_counted, bigDone.people.length);
  await verifyMove(admin.org_id);
  const { stopCounting } = await import('../src/migrate/googledomain.js');
  // More people at Google than the limit read: the list is cut there and says so (the plan and Ready to switch? too).
  process.env.GOOGLE_MAX_PEOPLE = '3';
  try {
    const { directoryPeople: dp, directoryPlan: dpl } = await import('../src/migrate/googledomain.js');
    const few = await dp(admin.org_id);
    assert.deepEqual([few.length, few.cut], [3, 3]);
    assert.equal(dpl(admin.org_id, few).counts.cut, 3);
    // Before a move, too: said as something to set, before anything is moved.
    const { checkGoogle: cg } = await import('../src/migrate/googledomain.js');
    const before = (await cg(admin.org_id)).find((c) => c.key === 'everyone');
    assert.ok(before && !before.ok && /^Google lists more than 3 people, and only the first 3 \(by address\) would be moved\. Set GOOGLE_MAX_PEOPLE higher/.test(before.problem), JSON.stringify(before));
    const cutStep = (await switchChecklist(admin.org_id, { mx: async () => true })).find((s) => s.key === 'directory');
    assert.ok(cutStep && !cutStep.ok && /more than 3 people, and only the first 3/.test(cutStep.detail), JSON.stringify(cutStep));
    // The count against Google isn't "everything is here" then, whatever it counted; and the move's own sentence says what to do.
    const cutProof = await verifyMove(admin.org_id);
    assert.deepEqual([cutProof.ok, cutProof.cut], [false, 3]);
    assert.ok(lastVerified(admin.org_id).cut === 3 && lastVerified(admin.org_id).short.includes('Google’s directory (it lists more than 3 people; only the first 3 were read)'), JSON.stringify(lastVerified(admin.org_id).short));
    const { moveSummary } = await import('../src/migrate/movesummary.js');
    const said = moveSummary({ status: 'done', people: [{ status: 'done' }], verified: { ok: false, cut: 3, short: lastVerified(admin.org_id).short, can_retry: false } });
    assert.ok(!said.ok && /^Not everything is here yet/.test(said.text) && /^Next: Google lists more than 3 people, and the rest were not read\. Set GOOGLE_MAX_PEOPLE higher/.test(said.next), JSON.stringify(said));
  } finally { delete process.env.GOOGLE_MAX_PEOPLE; }
  const { directoryPeople: dpAll, directoryPlan: dplAll } = await import('../src/migrate/googledomain.js');
  const allOf = await dpAll(admin.org_id);
  assert.ok(allOf.length > 3 && allOf.cut === undefined && !('cut' in dplAll(admin.org_id, allOf).counts));
  assert.ok(!(await switchChecklist(admin.org_id, { mx: async () => true })).some((s) => s.key === 'directory'));
  // Someone whose account was made for them, who hasn't chosen a password yet: a step, with Sign-in links as the way.
  q("UPDATE users SET must_change_password = 1 WHERE org_id = ? AND username = 'bo@acme.com'").run(admin.org_id);
  const pw = (await switchChecklist(admin.org_id, { mx: async () => true })).find((s) => s.key === 'passwords');
  assert.deepEqual([pw?.ok, pw?.label, pw?.detail], [false, 'Everyone has chosen their own password', '1 person hasn’t yet (Bo Lind): Sign-in links gives each a link to choose theirs']);
  q("UPDATE users SET must_change_password = 0 WHERE org_id = ? AND username = 'bo@acme.com'").run(admin.org_id);
  assert.ok(!(await switchChecklist(admin.org_id, { mx: async () => true })).some((s) => s.key === 'passwords'));
  // Telling everyone: a draft from the run, to edit and post as a company announcement; one up already is said.
  const draft = (await ana('GET', '/api/orgs/current/migration/google/announcement')).body;
  assert.match(draft.text, /^We’ve moved from Google: everyone’s calendars, contacts, Drive files.* \(\d+ people\) are here in Workspace\. From now on, please use Workspace, not Google\./);
  assert.ok(draft.text.length <= 300 && draft.link === '/' && draft.posted === null, JSON.stringify(draft));
  assert.equal((await ana('POST', '/api/announcements', { text: `${draft.text} Questions? Ask Ana.`, link: draft.link })).status, 201);
  const again = (await ana('GET', '/api/orgs/current/migration/google/announcement')).body;
  assert.ok(again.posted && again.posted.text.endsWith('Questions? Ask Ana.'), JSON.stringify(again.posted));
  q("DELETE FROM announcements WHERE org_id = ? AND text LIKE 'We’ve moved from Google%'").run(admin.org_id);
  assert.ok(!('cut' in (await verifyMove(admin.org_id))) && !('cut' in lastVerified(admin.org_id)));
  { const { checkGoogle: cg2 } = await import('../src/migrate/googledomain.js'); assert.ok(!(await cg2(admin.org_id)).some((c) => c.key === 'everyone')); }
  // A count that is going can be stopped: it ends after the people it is on, and what was verified before stays as it was.
  const keptBefore = JSON.stringify(lastVerified(admin.org_id));
  USERS.push(...crowd);
  assert.equal(stopCounting(admin.org_id), false); // (none going)
  const halted = verifyMove(admin.org_id).then(() => null, (e) => e);
  for (let i = 0; i < 20000 && !googleDomainOf(admin.org_id).counting; i++) await new Promise((r) => setImmediate(r));
  assert.equal(stopCounting(admin.org_id), true);
  assert.equal(googleDomainOf(admin.org_id).counting.stopping, true);
  const cutErr = await halted;
  USERS.splice(USERS.indexOf(crowd[0]), crowd.length);
  assert.match(String(cutErr?.message), /^The count was stopped after \d+ of 62\d people; nothing of it was kept\.$/);
  assert.ok(Number(/after (\d+)/.exec(cutErr.message)[1]) < 600, cutErr.message);
  assert.equal(JSON.stringify(lastVerified(admin.org_id)), keptBefore);
  assert.equal(googleDomainOf(admin.org_id).counting, undefined);
  await verifyMove(admin.org_id);

  assert.deepEqual([(await verifyMove(admin.org_id)).rooms.here, lastVerified(admin.org_id).short_rooms], [2, false]);
  // Who can open each shared drive too: a member at Google with an account here who doesn't have the drive here is named.
  const droot = q("SELECT b.file_id FROM google_drives_brought b JOIN files f ON f.id = b.file_id WHERE b.org_id = ? AND f.name = 'Marketing'").get(admin.org_id).file_id;
  const dshare = q('SELECT * FROM shares WHERE file_id = ? AND direct_role IS NOT NULL LIMIT 1').get(droot);
  const dwho = q('SELECT username FROM users WHERE id = ?').get(dshare.user_id).username;
  assert.deepEqual(tk2.drives[0].members.google, tk2.drives[0].members.here);
  q('DELETE FROM shares WHERE file_id = ? AND user_id = ?').run(droot, dshare.user_id);
  const dv = await verifyMove(admin.org_id);
  assert.deepEqual([dv.ok, dv.drives[0].ok, dv.drives[0].members], [false, false, { google: tk2.drives[0].members.google, here: tk2.drives[0].members.google - 1, missing: [dwho] }]);
  assert.match(lastVerified(admin.org_id).short.join('; '), new RegExp(`Marketing \\(\\d of \\d members: ${dwho} without it here\\)`));
  q('INSERT INTO shares (file_id, user_id, role, direct_role, shared_at, shared_by) VALUES (?, ?, ?, ?, ?, ?)').run(droot, dshare.user_id, dshare.role, dshare.direct_role, dshare.shared_at, dshare.shared_by);
  assert.equal((await verifyMove(admin.org_id)).drives[0].ok, true);
  // A run cut short by a server restart picks itself up: as the admin who started it, the way it was asked for,
  // at most three times, and never a Retry what's missing run.
  const { resumeInterrupted } = await import('../src/migrate/googledomain.js');
  const cut = (more) => q('UPDATE google_runs SET run = ? WHERE org_id = ?').run(JSON.stringify({ status: 'running', by: admin.id, again: true, people: [], ...more }), admin.org_id);
  const asks = [];
  const fake = (req, opts) => { asks.push([req.user.id, opts.again, opts.resumed]); return { people: [{ status: 'waiting' }, { status: 'skipped' }] }; };
  assert.deepEqual(resumeInterrupted({ bring: fake }), [], 'a finished run isn’t picked up');
  cut({}); assert.deepEqual(resumeInterrupted({ bring: fake }), [admin.org_id]);
  cut({ again: false, resumed: 2, by: 'someone-gone' }); assert.deepEqual(resumeInterrupted({ bring: fake }), [admin.org_id]);
  cut({ resumed: 3 }); assert.deepEqual(resumeInterrupted({ bring: fake }), []);
  cut({ retry: true }); assert.deepEqual(resumeInterrupted({ bring: fake }), []);
  // Picked up, a run tells of itself the way it would have: one a person started says it has finished; the nightly
  // one stays the nightly one (its own note, only when something needs attention).
  const pickedUp = [];
  const tells = () => q("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE 'The move from Google has finished:%'").get(admin.id).n;
  const grab = (req, opts) => { pickedUp.push(opts); return { people: [] }; };
  const fineRun = { status: 'done', people: [{ status: 'done' }], drives: [], verified: { ok: true, short: [] } };
  const told0 = tells();
  cut({ nightly: true }); resumeInterrupted({ bring: grab });
  assert.equal(pickedUp[0].nightly, true);
  await pickedUp[0].onDone(fineRun);
  assert.equal(tells(), told0, 'a nightly run picked up isn’t said to have “finished”: it keeps its own note, sent only when something needs attention');
  cut({}); resumeInterrupted({ bring: grab });
  assert.equal(pickedUp[1].nightly, undefined);
  await pickedUp[1].onDone(fineRun);
  assert.equal(tells(), told0 + 1);
  assert.deepEqual(asks.map((x) => x.slice(1)), [[true, 1], [false, 3]]);
  // A "Bring what's new" run cut short: who it had finished stays finished (with what came), and isn't read again.
  const kimRow = q("SELECT id FROM users WHERE username = 'kim@acme.com'").get();
  let carriedTo = null;
  cut({ people: [{ id: kimRow.id, email: 'kim@acme.com', status: 'done', summary: '2 new files' }, { id: admin.id, email: 'ana@acme.com', status: 'running' }] });
  resumeInterrupted({ bring: (req, opts) => { carriedTo = opts.carried; return { people: [] }; } });
  assert.deepEqual([...carriedTo.keys()], [kimRow.id]);
  cut({ people: [{ id: kimRow.id, email: 'kim@acme.com', status: 'done', summary: '2 new files' }, { id: admin.id, email: 'ana@acme.com', status: 'running' }] });
  assert.deepEqual(resumeInterrupted(), [admin.org_id]);
  let again2 = null;
  for (let i = 0; i < 100; i++) { again2 = JSON.parse(JSON.stringify(googleDomainOf(admin.org_id).run)); if (again2.status !== 'running') break; await new Promise((r) => setTimeout(r, 50)); }
  const kimAfter = again2.people.find((p) => p.email === 'kim@acme.com');
  assert.deepEqual([again2.status, again2.again, kimAfter.status, kimAfter.carried, kimAfter.summary, again2.people.find((p) => p.email === 'ana@acme.com').status], ['done', true, 'done', true, '2 new files', 'done']);
  assert.ok(asks.every((x) => q('SELECT is_admin FROM users WHERE id = ?').get(x[0]).is_admin === 1));
  assert.match(JSON.stringify(q("SELECT details FROM audit_log WHERE action = 'migration.google_bring' ORDER BY rowid DESC LIMIT 1").get()), /resumed/);
  // For real: the run goes to its end, and says it was picked up.
  cut({ again: false });
  assert.deepEqual(resumeInterrupted(), [admin.org_id]);
  let picked = null;
  for (let i = 0; i < 100; i++) { picked = JSON.parse(JSON.stringify(googleDomainOf(admin.org_id).run)); if (picked.status !== 'running') break; await new Promise((r) => setTimeout(r, 50)); }
  assert.deepEqual([picked.status, picked.resumed, picked.again, picked.by], ['done', 1, false, admin.id]);
  // The company's groups too: one at Google with no group here is named, and Retry what's missing makes it (the groups alone, nobody's own things).
  assert.deepEqual(tk2.groups, { google: 1, here: 1, missing: [], members: { google: 3, here: 3, missing: [] } });
  // Who is in them as well: Bo, in the group at Google and with an account here, isn't in it here.
  const everyone = q("SELECT group_id FROM google_groups_brought WHERE org_id = ?").get(admin.org_id).group_id;
  q("DELETE FROM group_members WHERE group_id = ? AND user_id = (SELECT id FROM users WHERE username = 'bo@acme.com')").run(everyone);
  const mv = await verifyMove(admin.org_id);
  assert.deepEqual([mv.ok, mv.groups.members], [false, { google: 3, here: 2, missing: ['bo@acme.com in Everyone'] }]);
  assert.ok(lastVerified(admin.org_id).short.includes('Groups (2 of 3 members: bo@acme.com in Everyone not in it here)'), lastVerified(admin.org_id).short.join('; '));
  // Google Chat conversations as well: the space and Kim and Bo's direct messages are here; Kim's with the client,
  // deliberately left out, isn't called missing. One that isn't here any more is named, and retried with the rest.
  assert.deepEqual(mv.chat, { google: 2, here: 2, missing: [] });
  assert.deepEqual(q('SELECT space FROM google_chat_left WHERE org_id = ?').all(admin.org_id).map((r) => r.space), ['spaces/D2']);
  q("DELETE FROM google_chat_brought WHERE org_id = ? AND space = 'spaces/S1'").run(admin.org_id);
  q('DELETE FROM google_groups_brought WHERE org_id = ?').run(admin.org_id);
  const gv = await verifyMove(admin.org_id);
  assert.deepEqual(gv.chat, { google: 2, here: 1, missing: ['Launch Team!'] });
  // Mail, by each person's latest import from Gmail: Kim's dealt with all it found; Bo's stopped part-way, so Bo is
  // short and named with why; someone whose mail is being brought right now isn't counted. A retry takes mail up again.
  const uid = (e) => q('SELECT id FROM users WHERE username = ?').get(e).id;
  const imp = (e, status, total, copied, skipped, error = null, at = Date.now()) => q('INSERT INTO mail_imports (id, user_id, host, username, status, total, copied, skipped, error, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), uid(e), 'imap.gmail.com', e, status, total, copied, skipped, error, at);
  imp('kim@acme.com', 'failed', 40, 3, 0, 'old', Date.now() - 5000); imp('kim@acme.com', 'done', 40, 30, 10);
  imp('bo@acme.com', 'failed', 20, 5, 1, 'The connection to the other server went');
  imp('ana@acme.com', 'running', 9, 1, 0);
  const lv = await verifyMove(admin.org_id);
  const pm = (e) => lv.people.find((x) => x.email === e);
  assert.deepEqual([pm('kim@acme.com').mail, pm('bo@acme.com').mail, pm('bo@acme.com').ok, pm('ana@acme.com').mail], [{ google: 40, here: 40 }, { google: 20, here: 6, error: 'The connection to the other server went' }, false, undefined]);
  assert.deepEqual([lastVerified(admin.org_id).mail, lastVerified(admin.org_id).short_mail, lastVerified(admin.org_id).short_emails.includes('bo@acme.com')], [[46, 60], true, true]);
  assert.ok(lastVerified(admin.org_id).short.some((x) => /^Bo Lind \(.*6 of 20 messages \(the mail import stopped: The connection to the other server went\)\)$/.test(x)), lastVerified(admin.org_id).short.join('; '));
  assert.match((await ana('GET', '/api/orgs/current/migration/google/report')).body.csv, /, 46 of 60 messages \(as the mail imports recorded\); verified/);
  const mailStarted = [];
  const mr = bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: true, only: { emails: new Set(['bo@acme.com', 'kim@acme.com']), mail: true }, forms: null, tasks: null, keep: null, photos: null, signatures: null, vacation: null, forwarding: null, delegates: null, filters: null, others: null, verify: null, bring: async () => ({}), start: async (u) => { mailStarted.push(u.username); } });
  for (let i = 0; i < 100 && mr.status === 'running'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(mailStarted, ['bo@acme.com']); // (Bo's stopped import is started again; Kim's, finished, isn't)
  q("DELETE FROM mail_imports WHERE host = 'imap.gmail.com' AND status != 'done'").run();
  assert.deepEqual([(await verifyMove(admin.org_id)).people.find((x) => x.email === 'bo@acme.com').mail, lastVerified(admin.org_id).mail, lastVerified(admin.org_id).short_mail], [undefined, [40, 40], false]);
  assert.ok(lastVerified(admin.org_id).short.includes('Chat (1 of 2 conversations: Launch Team! not here)') && lastVerified(admin.org_id).short_chat, lastVerified(admin.org_id).short.join('; '));
  assert.deepEqual([gv.ok, gv.groups], [false, { google: 1, here: 0, missing: ['Everyone'], members: { google: 0, here: 0, missing: [] } }]);
  assert.ok(lastVerified(admin.org_id).short.includes('Groups (0 of 1: Everyone not here)') && lastVerified(admin.org_id).short_groups);
  const gr = await ana('POST', '/api/orgs/current/migration/google/bring', { retry: true });
  assert.equal(gr.status, 202);
  let grun = null;
  for (let i = 0; i < 100; i++) { grun = JSON.parse(JSON.stringify(googleDomainOf(admin.org_id).run)); if (grun.status !== 'running') break; await new Promise((r) => setTimeout(r, 50)); }
  assert.deepEqual([grun.status, grun.groups?.groups, grun.verified.groups, lastVerified(admin.org_id).short_groups, lastVerified(admin.org_id).group_members], ['done', 1, [1, 1], false, [3, 3]]); // (Bo is back in the group)
  // The admin who started it is told how it went, in the words of its card, with the next thing to do; the card has the same.
  let told = null;
  for (let i = 0; i < 40 && !told; i++) { told = q("SELECT title, body, link FROM notifications WHERE user_id = ? AND title LIKE 'The move from Google has finished:%' ORDER BY rowid DESC LIMIT 1").get(admin.id); if (!told) await new Promise((r) => setTimeout(r, 50)); }
  assert.ok(told, 'no notification');
  assert.deepEqual([told.title, told.body, told.link], [`The move from Google has finished: ${grun.how.text}`, grun.how.next, '/admin?tab=moving&ready=1']);
  assert.match(grun.how.text, /^(Everything at Google is here|Not everything is here yet): /);
  // A file Google won't give the second time either stays named as missing, and nothing is said to have come.
  const never = [];
  const nrun = bringEveryone({ user: admin, ip: '127.0.0.1' }, { only: { emails: new Set(['bo@acme.com']) }, forms: null, tasks: null, keep: null, signatures: null, others: null, verify: null, bring: async (u, _t, o) => { never.push(o.calendar); return { drive: { files: 0, failed: 1, failed_names: ['Never.bin'] } }; } });
  for (let i = 0; i < 100 && nrun.status === 'running'; i++) await new Promise((r) => setTimeout(r, 50));
  const nbo = JSON.parse(JSON.stringify(nrun)).people.find((x) => x.email === 'bo@acme.com');
  assert.deepEqual([never, nbo.status, nbo.missing, nbo.missing_names, nbo.second_files], [[true, false], 'done', 1, ['Never.bin'], undefined]);
  assert.deepEqual([grun.chat?.spaces, grun.verified.chat, lastVerified(admin.org_id).short_chat], [1, [2, 2], false]); // (and the space is here again)
});

test('a run can be stopped: it finishes the person it is on, leaves the rest waiting, and a later run does them', async () => {
  const { bringEveryone, stopEveryone, googleDomainOf } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const req = { user: admin, ip: '127.0.0.1' };
  const settle = async () => { for (let i = 0; i < 200; i++) { const r = googleDomainOf(admin.org_id).run; if (r.status !== 'running') return JSON.parse(JSON.stringify(r)); await new Promise((x) => setTimeout(x, 50)); } throw new Error('never finished'); };
  assert.throws(() => stopEveryone(admin.org_id), /Nothing is running/);
  let release;
  const held = new Promise((r) => { release = r; });
  const did = [];
  let drives = 0, chats = 0;
  bringEveryone(req, { mail: false, again: true, forms: null, tasks: null, groups: null, bring: async (user) => { did.push(user.username); await held; return {}; }, drives: async () => { drives++; return []; }, chat: async () => { chats++; } });
  await new Promise((x) => setTimeout(x, 50));
  // Through the API, as the admin; someone who isn't one can't.
  assert.equal((await kim('POST', '/api/orgs/current/migration/google/stop', {})).status, 403);
  const asked2 = await ana('POST', '/api/orgs/current/migration/google/stop', {});
  assert.deepEqual([asked2.status, asked2.body.status, asked2.body.stopping], [200, 'running', true]);
  release();
  const run = await settle();
  assert.deepEqual([run.status, run.stopping, did], ['stopped', false, ['ana@acme.com']]);
  assert.deepEqual(JSON.parse(JSON.stringify(run)).how, { ok: false, text: 'Stopped with 1 of 4 people done.', next: 'Next: run it again for the rest. Nothing comes twice.' });
  assert.deepEqual(run.people.map((p) => p.status), ['done', 'waiting', 'waiting', 'waiting']);
  assert.deepEqual([drives, chats, run.drives, run.chat], [0, 0, null, null]); // nor the shared drives or Chat
  assert.equal(q("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'migration.google_stop'").get().n, 1);
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/stop', {})).status, 409); // nothing running now
});

test('the latest run is still shown after a restart; one a restart cut short says so, and can be run again', async () => {
  const { bringEveryone, googleDomainOf, forgetRunsInMemory, clearGoogleDomain } = await import('../src/migrate/googledomain.js');
  const admin = q('SELECT * FROM users WHERE username = ?').get('ana@acme.com');
  const before = (await ana('GET', '/api/orgs/current/migration/google')).body.run;
  assert.equal(before.status, 'stopped');
  forgetRunsInMemory(); // as a restart does
  const after = (await ana('GET', '/api/orgs/current/migration/google')).body.run;
  assert.deepEqual(after, before);
  assert.equal(/PRIVATE KEY|password/.test(q('SELECT run FROM google_runs').get().run), false); // neither the key nor anyone's row is kept in it
  // A run going on when the server stopped: its people so far, marked as cut short; starting again isn't refused.
  let release;
  const held = new Promise((r) => { release = r; });
  bringEveryone({ user: admin, ip: '127.0.0.1' }, { mail: false, again: true, forms: null, tasks: null, groups: null, drives: null, chat: null, bring: async () => { await held; return {}; } });
  await new Promise((x) => setTimeout(x, 50));
  forgetRunsInMemory();
  const cut = googleDomainOf(admin.org_id).run;
  assert.deepEqual([cut.status, cut.stopping, cut.people.map((p) => p.status)], ['interrupted', false, ['running', 'waiting', 'waiting', 'waiting']]);
  assert.deepEqual(cut.how, { ok: false, text: 'Cut short by a server restart with 0 of 4 people done.', next: 'Nothing to do: it picks itself up within a minute of the server being back.' });
  assert.equal((await ana('POST', '/api/orgs/current/migration/google/stop', {})).status, 409);
  release();
  await new Promise((x) => setTimeout(x, 100));
  // Disconnecting forgets the run too.
  forgetRunsInMemory();
  clearGoogleDomain(admin.org_id);
  assert.equal(googleDomainOf(admin.org_id).run, null);
});
