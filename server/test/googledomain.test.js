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
const asked = [];
let delegated = true;
const USERS = [
  { primaryEmail: 'Kim@acme.com', name: { fullName: 'Kim Park' }, organizations: [{ title: 'Buyer', department: 'Purchasing', primary: true }] },
  { primaryEmail: 'bo@acme.com', name: { givenName: 'Bo', familyName: 'Lind' }, isAdmin: true },
  { primaryEmail: 'ana@acme.com', name: { fullName: 'Ana at Google' }, isAdmin: true },
  { primaryEmail: 'gone@acme.com', name: { fullName: 'Gone Away' }, suspended: true },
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
      if (!delegated) return send(401, { error: 'unauthorized_client', error_description: 'Client is unauthorized to retrieve access tokens using this method' });
      return send(200, { access_token: 'tok-1', expires_in: 3600 });
    }
    if (url.pathname === '/admin/directory/v1/users') {
      if (req.headers.authorization !== 'Bearer tok-1') return send(401, { error: { message: 'no token' } });
      const second = url.searchParams.get('pageToken') === 'p2';
      return send(200, second ? { users: USERS.slice(3) } : { users: USERS.slice(0, 3), nextPageToken: 'p2' });
    }
    send(404, {});
  });
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));
const G = `http://127.0.0.1:${google.address().port}`;
process.env.GOOGLE_TOKEN_URL = `${G}/token`;
process.env.GOOGLE_ADMIN_URL = G;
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
const ana = client(), kim = client();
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
  assert.deepEqual((await ana('GET', '/api/orgs/current/migration/google')).body, { configured: false, client_email: null, client_id: null, admin: null, scope: 'https://www.googleapis.com/auth/admin.directory.user.readonly' });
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
  // Asked again, they are here: nothing left to add but the two that can't be.
  assert.deepEqual((await ana('GET', '/api/orgs/current/migration/google/people')).body.counts, { at_google: 6, here: 3, suspended: 1, elsewhere: 1, elsewhere_domains: ['other.example'], to_add: 1 });
  // Only admins; and Google's refusal is passed on in words that say what to do.
  await kim('POST', '/api/auth/login', { username: 'kim@acme.com', password: made.rows.find((r) => r.email === 'kim@acme.com').password });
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
