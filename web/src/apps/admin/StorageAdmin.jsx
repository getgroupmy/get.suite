// Admin → Storage: how full the company's storage is, who uses what (files, the earlier versions
// kept of them, and the trash), and the largest files, to see where space goes.
import { useCallback, useEffect, useState } from 'react';
import { useMailStatus } from '../../mailStatus.js';
import { get, post, formatBytes } from '../../api.js';
import { useNavigate } from 'react-router';
import { Avatar, useToast } from '../../components/ui.jsx';
import { fileIcon } from '../../components/Icon.jsx';
import Icon from '../../components/Icon.jsx';
import { matchesFilter } from '../contacts/contactfilter.js';

const Bar = ({ value, max, warn }) => (
  <div className={`usage-bar ${warn ? 'warn' : ''}`} aria-hidden="true"><div style={{ width: `${max ? Math.min(100, (value / max) * 100) : 0}%` }} /></div>
);

export default function StorageAdmin({ orgId, orgPicker }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [find, setFind] = useState(''); // one person (or a few), in both lists
  // The report in a new spreadsheet of yours (a row per person, sizes in MB).
  const toSheet = async () => {
    try { const r = await post('/orgs/current/storage/sheet', orgId ? { org_id: orgId } : {}); toast(`Made “${r.name}” in your Drive`, 'info', { action: { label: 'Open', onClick: () => navigate(`/sheets/${r.id}`) } }); }
    catch (e) { toast(e.message, 'error'); }
  };
  useEffect(() => { setData(null); get(`/orgs/current/storage${orgId ? `?org_id=${encodeURIComponent(orgId)}` : ''}`).then(setData).catch((e) => toast(e.message, 'error')); }, [orgId, toast]);
  if (!data) return orgPicker || null;
  const quota = data.quota_mb ? data.quota_mb * 1024 * 1024 : null;
  const most = Math.max(1, ...data.people.map((p) => p.total));
  const trash = data.people.reduce((n, p) => n + p.trash, 0), versions = data.people.reduce((n, p) => n + p.versions, 0);
  const fits = (p) => matchesFilter({ name: p.name, username: p.username }, find);
  const people = data.people.filter(fits);
  return (
    <div className="stack" style={{ maxWidth: 1000 }}>
      {orgPicker}
      <div className="card stack">
        <h2 style={{ margin: 0 }}>{formatBytes(data.used)} used{quota ? ` of ${formatBytes(quota)}` : ''}</h2>
        {quota && <Bar value={data.used} max={quota} warn={data.used > quota * 0.9} />}
        <p className="muted small" style={{ margin: 0 }}>
          {quota ? `${Math.round((data.used / quota) * 100)}% of the company's storage. ` : 'No storage limit is set for this company. '}
          Earlier versions take {formatBytes(versions)} and the trash {formatBytes(trash)}; people can empty their trash in Drive, and versions can be deleted from a file's version history.
        </p>
        <div className="row"><button type="button" className="btn" onClick={toSheet}><Icon name="sheet" size={16} /> Open in Sheets</button></div>
      </div>
      {data.by_type?.length > 0 && (
        <div className="card stack">
          <h3 style={{ margin: 0 }}>By type</h3>
          <ul className="storage-types" aria-label="Company storage by type">
            {data.by_type.map((t) => {
              const all = data.by_type.reduce((n, x) => n + x.size, 0);
              return (
                <li key={t.type} aria-label={`${t.label}: ${formatBytes(t.size)} in ${t.count} file${t.count === 1 ? '' : 's'}`}>
                  <span className="grow">{t.label}</span>
                  <span className="storage-type-bar" aria-hidden="true"><span style={{ width: `${all ? Math.max(t.size ? 2 : 0, (t.size / all) * 100) : 0}%` }} /></span>
                  <span className="muted small">{formatBytes(t.size)} · {t.count} file{t.count === 1 ? '' : 's'}</span>
                </li>
              );
            })}
          </ul>
          <p className="muted small" style={{ margin: 0 }}>Everyone’s files in Drive (not the trash or earlier versions).</p>
        </div>
      )}
      {data.people.length > 8 && <input type="search" aria-label="Find a person" placeholder="Find a person" value={find} onChange={(e) => setFind(e.target.value)} />}
      <div className="card" style={{ padding: 0 }}>
        <table className="files storage-table">
          <caption className="sr-only">Storage by person</caption>
          <thead><tr><th>Person</th><th className="num">Files</th><th className="num hide-sm">Versions</th><th className="num hide-sm">Trash</th><th className="num">Total</th><th className="hide-sm" aria-label="Share" /></tr></thead>
          <tbody>
            {!people.length && <tr><td colSpan={6} className="muted">Nobody fits “{find.trim()}”.</td></tr>}
            {people.map((p) => (
              <tr key={p.id}>
                <td className="name"><Avatar name={p.name} size={26} userId={p.id} /><span>{p.name}<span className="muted small"> {p.username}</span></span></td>
                <td className="num">{formatBytes(p.files)} <span className="muted small">· {p.count} {p.count === 1 ? 'file' : 'files'}</span></td>
                <td className="num hide-sm muted">{formatBytes(p.versions)}</td>
                <td className="num hide-sm muted">{formatBytes(p.trash)}</td>
                <td className="num"><strong>{formatBytes(p.total)}</strong></td>
                <td className="hide-sm" style={{ width: 160 }}><Bar value={p.total} max={most} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card stack" style={{ padding: 0 }}>
        <h3 style={{ margin: '14px 16px 0' }}>Largest files</h3>
        <table className="files">
          <thead><tr><th>File</th><th className="hide-sm">Owner</th><th className="num">Size</th><th className="num hide-sm">With versions</th></tr></thead>
          <tbody>
            {data.largest.map((f) => (
              <tr key={f.id}>
                <td className="name"><Icon name={fileIcon(f)} size={20} /><span>{f.name}{!!f.trashed && <span className="pill off" style={{ marginLeft: 6 }}>In trash</span>}</span></td>
                <td className="hide-sm muted">{f.owner_name}</td>
                <td className="num">{formatBytes(f.size)}</td>
                <td className="num hide-sm muted">{formatBytes(f.size + f.versions_size)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Mailboxes orgId={orgId} fits={fits} />
    </div>
  );
}

/** Each person's mailbox: its size and their mailbox size limit (from the mail server, so it loads on its own). */
function Mailboxes({ orgId, fits = () => true }) {
  const toast = useToast();
  const mail = useMailStatus();
  const [m, setM] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (fresh) => {
    setBusy(true);
    try { setM(await get(`/orgs/current/mail-storage?${new URLSearchParams({ ...(orgId && { org_id: orgId }), ...(fresh && { fresh: '1' }) })}`)); } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  }, [orgId, toast]);
  useEffect(() => { if (mail?.enabled) load(false); }, [mail?.enabled, load]);
  if (!mail?.enabled) return null;
  return (
    <div className="card stack" style={{ padding: 0 }} aria-labelledby="mailboxes-h">
      <div className="row" style={{ margin: '14px 16px 0' }}>
        <h3 id="mailboxes-h" className="grow" style={{ margin: 0 }}>Mailboxes</h3>
        {m && <span className="muted small">{formatBytes(m.used)} in all · checked {new Date(m.checked_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
        <button type="button" className="btn small" disabled={busy} onClick={() => load(true)}>{busy ? 'Checking…' : 'Check again'}</button>
      </div>
      {!m ? <p className="muted" style={{ margin: '0 16px 14px' }}>Asking the mail server…</p> : (
        <table className="files storage-table">
          <caption className="sr-only">Mailboxes by person</caption>
          <thead><tr><th>Person</th><th className="num">Mail</th><th className="num">Limit</th><th className="hide-sm" aria-label="How full" /></tr></thead>
          <tbody>
            {m.people.filter(fits).map((p) => (
              <tr key={p.id}>
                <td className="name"><Avatar name={p.name} size={26} userId={p.id} /><span>{p.name}<span className="muted small"> {p.username}</span></span></td>
                <td className="num">{p.used === null ? <span className="muted">{p.error}</span> : formatBytes(p.used)}</td>
                <td className="num muted">{p.limit ? `${formatBytes(p.limit)} · ${p.percent}%` : 'None'}</td>
                <td className="hide-sm" style={{ width: 160 }}>{p.limit ? <Bar value={p.used || 0} max={p.limit} warn={p.percent >= 90} /> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small" style={{ margin: '0 16px 14px' }}>Limits are set per person in Admin → Users → ⋮ → <strong>Mailbox size</strong>; people are told when theirs is nearly full, and can see what takes the room in Mail → Storage.</p>
    </div>
  );
}
