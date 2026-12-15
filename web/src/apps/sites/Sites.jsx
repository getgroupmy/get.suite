// Sites: your sites (and those you edit), and the editor for one: its pages down the side, the page's blocks
// (headings, text, pictures, buttons, lines) to write in place, a preview, and Publish for the company or
// anyone with the link. Changes are saved as you go; what's published changes only when you publish again.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { get, post, put, del, uploadFile } from '../../api.js';

const when = (ms) => new Date(ms).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
import { Modal, ConfirmModal, Empty, useToast } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import { SiteFrame } from './SiteView.jsx';
import DrivePicker from '../../components/DrivePicker.jsx';
import { SITE_COLOURS, SITE_COLOUR_NAMES, newBlock, moved, nestPages } from './sitetext.js';

export default function Sites() {
  const { id } = useParams();
  return id ? <SiteEditor key={id} id={id} /> : <SiteList />;
}

function SiteList() {
  const [sites, setSites] = useState(null);
  const navigate = useNavigate();
  const toast = useToast();
  useEffect(() => { get('/sites').then(setSites).catch((e) => toast(e.message, 'error')); }, [toast]);
  const [picking, setPicking] = useState(false);
  const make = async (body = { name: 'Untitled site' }) => {
    try { const s = await post('/sites', body); navigate(`/sites/${s.id}`); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <div className="page sites-page">
      <div className="page-head">
        <h1>Sites</h1>
        <span className="grow" />
        <button type="button" className="btn" onClick={() => setPicking(true)}>From a template</button>
        <button type="button" className="btn primary" onClick={() => make()}><Icon name="plus" size={18} /> New site</button>
      </div>
      {picking && <TemplateDialog onPick={(template, name) => make({ template, ...(name && { name }) })} onClose={() => setPicking(false)} />}
      {sites === null ? <p className="muted">Loading…</p> : !sites.length ? (
        <Empty icon="apps" title="No sites yet">Make a site for a team, a project or the whole company: a few pages of text, pictures and links, published for people at the company or anyone with the link.</Empty>
      ) : (
        <ul className="sites-list">
          {sites.map((s) => (
            <li key={s.id} className="site-card" style={{ '--site-colour': SITE_COLOURS[s.theme] }}>
              <a href={`/sites/${s.id}`} onClick={(e) => { e.preventDefault(); navigate(`/sites/${s.id}`); }}>
                <span className="site-card-band" aria-hidden="true" />
                <strong>{s.name}</strong>
                <span className="small muted">{s.pages} page{s.pages === 1 ? '' : 's'} · {s.published ? `Published${s.audience === 'public' ? ' for anyone with the link' : ' for the company'}${s.changed ? ' · changes not yet published' : ''}` : 'Not published'}{s.owner ? '' : ' · shared with you'}</span>
              </a>
              {s.published && <a className="small" href={s.url} target="_blank" rel="noreferrer">View site</a>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SiteEditor({ id }) {
  const [site, setSite] = useState(null);
  const [draft, setDraft] = useState(null);
  const [at, setAt] = useState(0); // the page being edited
  const [status, setStatus] = useState('');
  const [preview, setPreview] = useState(false);
  const [dialog, setDialog] = useState(null); // 'publish' | 'share' | 'delete' | { pick: block index }
  const toast = useToast();
  const navigate = useNavigate();
  const timer = useRef(null);
  const pending = useRef(null);

  useEffect(() => {
    get(`/sites/${id}`).then((s) => { setSite(s); setDraft(s.draft); }).catch((e) => { toast(e.message, 'error'); navigate('/sites'); });
  }, [id, toast, navigate]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const body = pending.current;
    if (!body) return;
    pending.current = null;
    try {
      const s = await put(`/sites/${id}`, body);
      setSite(s);
      if (body.draft) setDraft((d) => ({ pages: d.pages.map((p, i) => ({ ...p, slug: s.draft.pages[i]?.slug ?? p.slug })) })); // (its pages' addresses, as the server gives them)
      setStatus('All changes saved');
    } catch (e) { setStatus('Not saved'); toast(e.message, 'error'); }
  }, [id, toast]);
  useEffect(() => () => { flush(); }, [flush]);
  const save = (body) => {
    pending.current = { ...pending.current, ...body };
    setStatus('Saving…');
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 600);
  };
  const changeDraft = (pages) => { const next = { pages: nestPages(pages) }; setDraft(next); save({ draft: next }); };

  if (!site || !draft) return <div className="page"><p className="muted">Loading…</p></div>;
  const page = draft.pages[Math.min(at, draft.pages.length - 1)];
  const pi = draft.pages.indexOf(page);
  const setPage = (patch) => changeDraft(draft.pages.map((p, i) => (i === pi ? { ...p, ...patch } : p)));
  const setBlock = (bi, patch) => setPage({ blocks: page.blocks.map((b, i) => (i === bi ? { ...b, ...patch } : b)) });
  const addBlock = (type) => setPage({ blocks: [...page.blocks, newBlock(type)] });
  const addPage = () => {
    const n = draft.pages.length + 1;
    changeDraft([...draft.pages, { id: Math.random().toString(36).slice(2, 10), title: `Page ${n}`, blocks: [newBlock('heading')] }]);
    setAt(draft.pages.length);
  };
  const publish = async (audience) => {
    await flush();
    try {
      const s = await post(`/sites/${id}/publish`, { audience });
      setSite(s);
      setDialog(null);
      toast(<>Published. <a href={s.url} target="_blank" rel="noreferrer">View site</a></>);
    } catch (e) { toast(e.message, 'error'); }
  };
  const unpublish = async () => {
    try { setSite(await post(`/sites/${id}/unpublish`)); setDialog(null); toast('Unpublished: the site no longer opens'); } catch (e) { toast(e.message, 'error'); }
  };
  const picture = async (bi, file) => {
    if (!file) return;
    try { const up = await uploadFile(file, null); setBlock(bi, { file: up.id, alt: page.blocks[bi].alt || file.name.replace(/\.[a-z0-9]+$/i, '') }); } catch (e) { toast(e.message, 'error'); }
  };
  const link = `${window.location.origin}${site.url}`;

  return (
    <div className="site-editor">
      <div className="site-bar">
        <button type="button" className="icon-btn" aria-label="All sites" onClick={async () => { await flush(); navigate('/sites'); }}><Icon name="back" /></button>
        <input className="site-title-input" aria-label="Site name" defaultValue={site.name} maxLength={100} onChange={(e) => save({ name: e.target.value })} />
        <span className="small muted" role="status">{status}</span>
        <span className="grow" />
        <label className="small">Colour{' '}
          <select aria-label="Colour" value={site.theme} onChange={(e) => { setSite({ ...site, theme: e.target.value }); save({ theme: e.target.value }); }}>
            {Object.keys(SITE_COLOURS).map((k) => <option key={k} value={k}>{SITE_COLOUR_NAMES[k]}</option>)}
          </select>
        </label>
        <button type="button" className={`btn small ${preview ? 'primary' : ''}`} aria-pressed={preview} onClick={() => setPreview((p) => !p)}>Preview</button>
        <button type="button" className="btn small" onClick={() => setDialog('banner')}>{site.banner ? 'Banner (showing)' : 'Banner'}</button>
        {site.published && <button type="button" className="btn small" onClick={() => setDialog('visits')}>Visits</button>}
        <button type="button" className="btn small" onClick={() => setDialog('history')}>History</button>
        <button type="button" className="btn small" onClick={async () => {
          await flush();
          try { const c = await post(`/sites/${id}/copy`); navigate(`/sites/${c.id}`); toast(`Made “${c.name}”: a copy to change, not published yet`); } catch (e) { toast(e.message, 'error'); }
        }}>Make a copy</button>
        {site.owner && <button type="button" className="btn small" onClick={() => setDialog('share')}>Editors{site.editors.length ? ` (${site.editors.length})` : ''}</button>}
        <button type="button" className="btn small primary" onClick={() => setDialog('publish')}>{site.published ? (site.changed ? 'Publish changes' : 'Published') : 'Publish'}</button>
      </div>
      <div className="site-work">
        <nav className="site-pages" aria-label="Pages of the site">
          <ol>
            {draft.pages.map((p, i) => (
              <li key={p.id} className={`${i === pi ? 'on' : ''}${p.sub ? ' sub' : ''}`}>
                <button type="button" className="site-page-pick" aria-current={i === pi ? 'page' : undefined} onClick={() => setAt(i)}>{i === 0 ? <Icon name="home" size={16} /> : null} {p.title}</button>
                {i === pi && draft.pages.length > 1 && (
                  <span className="site-page-tools">
                    {i > 1 && <button type="button" className="icon-btn" aria-label={`Move ${p.title} up`} onClick={() => { changeDraft(moved(draft.pages, i, -1)); setAt(i - 1); }}>↑</button>}
                    {i > 0 && i < draft.pages.length - 1 && <button type="button" className="icon-btn" aria-label={`Move ${p.title} down`} onClick={() => { changeDraft(moved(draft.pages, i, 1)); setAt(i + 1); }}>↓</button>}
                    {i > 1 && !p.sub && <button type="button" className="icon-btn" aria-label={`Put ${p.title} under the page above`} title="Make it a sub-page" onClick={() => setPage({ sub: true })}>→</button>}
                    {p.sub && <button type="button" className="icon-btn" aria-label={`Take ${p.title} out to the menu`} title="Make it a top page" onClick={() => setPage({ sub: false })}>←</button>}
                    {i > 0 && <button type="button" className="icon-btn" aria-label={`Delete page ${p.title}`} onClick={() => { changeDraft(draft.pages.filter((_, j) => j !== i)); setAt(i - 1); }}><Icon name="trash" size={16} /></button>}
                  </span>
                )}
              </li>
            ))}
          </ol>
          <button type="button" className="btn small" onClick={addPage}><Icon name="plus" size={16} /> Page</button>
          <p className="small muted">The first page is the site’s home page. → puts a page under the one above it, in a drop-down in the site’s menu.</p>
        </nav>
        {preview ? (
          <div className="site-preview" role="region" aria-label="Preview">
            <SiteFrame site={site} banner={site.banner} pages={draft.pages} page={page} pageHref={() => '#'} onPage={(slug) => setAt(Math.max(0, draft.pages.findIndex((p) => (p.slug ?? '') === slug)))}
              pictureUrl={(file) => `/api/sites/${id}/pictures/${encodeURIComponent(file)}`} />
          </div>
        ) : (
          <div className="site-canvas" role="region" aria-label={`Page: ${page.title}`}>
            <input className="site-page-title" aria-label="Page title" value={page.title} maxLength={100} onChange={(e) => setPage({ title: e.target.value })} />
            {page.blocks.map((b, bi) => (
              <div key={b.id} className={`site-block site-block-${b.type}`} role="group" aria-label={`Block ${bi + 1}: ${BLOCK_NAMES[b.type]}`}>
                <div className="site-block-tools">
                  <span className="small muted">{BLOCK_NAMES[b.type]}</span>
                  <button type="button" className="icon-btn" aria-label="Move up" disabled={bi === 0} onClick={() => setPage({ blocks: moved(page.blocks, bi, -1) })}>↑</button>
                  <button type="button" className="icon-btn" aria-label="Move down" disabled={bi === page.blocks.length - 1} onClick={() => setPage({ blocks: moved(page.blocks, bi, 1) })}>↓</button>
                  <button type="button" className="icon-btn" aria-label="Remove" onClick={() => setPage({ blocks: page.blocks.filter((_, j) => j !== bi) })}><Icon name="trash" size={16} /></button>
                </div>
                {b.type === 'heading' && <>
                  <input className={`site-h${b.level}`} aria-label="Heading" placeholder="Heading" value={b.text} onChange={(e) => setBlock(bi, { text: e.target.value })} />
                  <select aria-label="Heading size" value={b.level} onChange={(e) => setBlock(bi, { level: Number(e.target.value) })}><option value={1}>Large</option><option value={2}>Medium</option></select>
                </>}
                {b.type === 'text' && <textarea aria-label="Text" rows={Math.max(3, b.text.split('\n').length + 1)} placeholder="Write here. A blank line starts a new paragraph; web addresses become links." value={b.text} onChange={(e) => setBlock(bi, { text: e.target.value })} />}
                {b.type === 'image' && <div className="site-image-edit">
                  {b.file ? <img src={`/api/sites/${id}/pictures/${encodeURIComponent(b.file)}`} alt={b.alt || ''} /> : <span className="muted small">No picture yet</span>}
                  <label className="btn small">{b.file ? 'Change picture' : 'Choose a picture'}<input type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp" aria-label="Picture file" onChange={(e) => { picture(bi, e.target.files[0]); e.target.value = ''; }} /></label>
                  <input aria-label="Description (for people who can’t see it)" placeholder="Description" value={b.alt} onChange={(e) => setBlock(bi, { alt: e.target.value })} />
                </div>}
                {b.type === 'button' && <div className="site-button-edit">
                  <input aria-label="Button text" placeholder="Button text" value={b.label} onChange={(e) => setBlock(bi, { label: e.target.value })} />
                  <input aria-label="Opens" placeholder="Web address, email (mailto:…) or #page" value={b.url || ''} onChange={(e) => setBlock(bi, { url: e.target.value })} list={`site-pages-${id}`} />
                </div>}
                {b.type === 'divider' && <hr />}
                {b.type === 'form' && <FormPick block={b} onPick={(f) => setBlock(bi, f ? { form: f.id, title: f.title, token: f.token, gone: false } : { form: null, token: null })} />}
                {b.type === 'file' && <div className="site-file-edit">
                  {b.file ? <span>{b.open ? <><strong>{b.name}</strong> <span className="small muted">(people who can’t open it see that there’s a file, not its name)</span></> : b.gone ? 'A deleted file' : 'A file you can’t open'}</span> : <span className="muted small">No file yet</span>}
                  <button type="button" className="btn small" onClick={() => setDialog({ pick: bi })}>{b.file ? 'Change file' : 'Choose from Drive'}</button>
                </div>}
              </div>
            ))}
            <datalist id={`site-pages-${id}`}>{draft.pages.slice(1).map((p) => p.slug && <option key={p.id} value={`#${p.slug}`}>{p.title}</option>)}</datalist>
            <div className="site-add" role="group" aria-label="Add to the page">
              {Object.entries(BLOCK_NAMES).map(([t, n]) => <button key={t} type="button" className="btn small" onClick={() => addBlock(t)}>+ {n}</button>)}
            </div>
          </div>
        )}
      </div>
      {dialog?.pick !== undefined && (
        <DrivePicker title="A file or folder for the page" accept={(x) => !x.trashed} empty="Nothing found." onClose={() => setDialog(null)}
          onPick={(f) => { setBlock(dialog.pick, { file: f.id, name: f.name, kind: f.kind, open: true, gone: false }); setDialog(null); }} />
      )}
      {dialog === 'banner' && (
        <BannerDialog banner={site.banner} published={site.published} onClose={() => setDialog(null)} onSave={async (body) => {
          try {
            const s = await put(`/sites/${id}/banner`, body);
            setSite((cur) => ({ ...cur, banner: s.banner, updated_at: s.updated_at }));
            setDialog(null);
            toast(s.banner ? 'The banner is up' : 'The banner is down');
          } catch (e) { toast(e.message, 'error'); }
        }} />
      )}
      {dialog === 'visits' && <VisitsDialog id={id} onClose={() => setDialog(null)} />}
      {dialog === 'history' && (
        <HistoryDialog id={id} onClose={() => setDialog(null)} onRestore={async (v) => {
          await flush();
          try {
            const s = await post(`/sites/${id}/versions/${v.id}/restore`);
            setSite(s); setDraft(s.draft); setAt(0); setDialog(null); setPreview(false);
            toast(`The version published ${when(v.at)} is the draft again: publish it to put it back up`);
          } catch (e) { toast(e.message, 'error'); }
        }} />
      )}
      {dialog === 'publish' && (
        <PublishDialog site={site} link={link} onPublish={publish} onUnpublish={unpublish} onClose={() => setDialog(null)}
          onHome={async (on) => { try { setSite(await put(`/sites/${id}/home`, { on })); toast(on ? 'It’s the company’s home site now: everyone’s Home links to it' : 'It’s no longer the company’s home site'); } catch (e) { toast(e.message, 'error'); } }} />
      )}
      {dialog === 'share' && <EditorsDialog site={site} onSaved={(s) => { setSite(s); setDialog(null); }} onDelete={() => setDialog('delete')} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <ConfirmModal title="Delete site?" message={`“${site.name}” will be deleted${site.published ? ', and it will no longer open for anyone' : ''}.`} onClose={() => setDialog(null)}
          onConfirm={async () => { try { await del(`/sites/${id}`); navigate('/sites'); } catch (e) { toast(e.message, 'error'); } }} />
      )}
    </div>
  );
}

const BLOCK_NAMES = { heading: 'Heading', text: 'Text', image: 'Picture', button: 'Button', file: 'Drive file', form: 'Form', divider: 'Line' };

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** How many times the published pages were opened in the last 30 days (by people other than the site's own). */
function VisitsDialog({ id, onClose }) {
  const [v, setV] = useState(null);
  const toast = useToast();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => { get(`/sites/${id}/views`).then(setV).catch((e) => { toast(e.message, 'error'); close.current(); }); }, [id, toast]);
  const top = v ? Math.max(1, ...v.pages.map((p) => p.views)) : 1;
  const peak = v ? Math.max(1, ...v.days.map((d) => d.views)) : 1;
  return (
    <Modal title="Visits" onClose={onClose}>
      {!v ? <p className="muted">Loading…</p> : <>
        <p role="status" style={{ marginTop: 0 }}><strong>{plural(v.total, 'visit')}</strong> in the last 30 days <span className="muted small">(not counting the site’s owner and editors)</span></p>
        <div className="site-visits-days" aria-hidden="true">{v.days.map((d) => <span key={d.day} title={`${d.day}: ${plural(d.views, 'visit')}`} style={{ height: `${Math.max(2, (d.views / peak) * 100)}%` }} />)}</div>
        <ul className="site-visits-pages" aria-label="Visits by page">
          {v.pages.map((p) => (
            <li key={p.slug || 'home'} aria-label={`${p.title}: ${plural(p.views, 'visit')}`}>
              <span className="grow">{p.title}</span><span className="site-visits-bar"><span style={{ width: `${(p.views / top) * 100}%` }} /></span><span className="small">{p.views}</span>
            </li>
          ))}
        </ul>
      </>}
    </Modal>
  );
}

const dayOf = (ms) => { const d = new Date(ms - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** A line across the top of the site for news that can't wait: up as soon as it's saved, until the day picked. */
function BannerDialog({ banner, published, onSave, onClose }) {
  const [text, setText] = useState(banner?.text || '');
  const [day, setDay] = useState(banner?.until ? dayOf(banner.until) : '');
  const save = (e) => {
    e.preventDefault();
    const [y, m, d] = day.split('-').map(Number);
    onSave({ text, until: day ? new Date(y, m - 1, d + 1).getTime() : null }); // (to the end of that day)
  };
  return (
    <Modal title="Site banner" onClose={onClose}
      footer={<>{banner && <button type="button" className="btn" onClick={() => onSave({ text: '' })}>Take it down</button>}<span className="grow" /><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" form="site-banner-form" className="btn primary" disabled={!text.trim()}>{banner ? 'Save' : 'Put it up'}</button></>}>
      <form id="site-banner-form" onSubmit={save}>
        <p className="muted small" style={{ marginTop: 0 }}>A line across the top of every page, for news that can’t wait. It shows as soon as you save it, without publishing{published ? '' : ' (once the site is published)'}.</p>
        <label className="field"><span>Banner</span><input aria-label="Banner text" value={text} maxLength={300} placeholder="The office is closed on Friday" onChange={(e) => setText(e.target.value)} /></label>
        <label className="field"><span>Show until (optional)</span><input type="date" aria-label="Show until" value={day} min={dayOf(Date.now() + 1)} onChange={(e) => setDay(e.target.value)} /></label>
        <p className="muted small">{day ? 'It comes down by itself at the end of that day.' : 'With no date, it stays up until you take it down.'}</p>
      </form>
    </Modal>
  );
}

/** Start a site from a ready-made one: a team intranet, a project or an event, with its pages to fill in. */
function TemplateDialog({ onPick, onClose }) {
  const [list, setList] = useState(null);
  const [name, setName] = useState('');
  useEffect(() => { get('/sites/templates').then(setList).catch(() => setList([])); }, []);
  return (
    <Modal title="Start from a template" onClose={onClose}>
      <label className="field"><span>Site name (optional)</span>
        <input aria-label="Name for the new site" value={name} maxLength={100} placeholder="The template’s name" onChange={(e) => setName(e.target.value)} />
      </label>
      {!list ? <p className="muted">Loading…</p> : (
        <ul className="site-templates">
          {list.map((t) => (
            <li key={t.key}>
              <button type="button" className="site-template" style={{ '--site-colour': SITE_COLOURS[t.theme] }} onClick={() => onPick(t.key, name.trim())}>
                <span className="site-card-band" aria-hidden="true" />
                <strong>{t.label}</strong>
                <span className="small muted">{t.pages.join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** Choose which of your forms a Form block shows (it's filled in right on the page). */
function FormPick({ block: b, onPick }) {
  const [forms, setForms] = useState(null);
  useEffect(() => { get('/forms').then((all) => setForms(all.filter((f) => !f.owner_name && !f.archived_at))).catch(() => setForms([])); }, []);
  const known = forms?.some((f) => f.id === b.form);
  return (
    <div className="site-file-edit">
      <select aria-label="Which form" value={b.form || ''} onChange={(e) => onPick(forms.find((f) => f.id === e.target.value) || null)} disabled={!forms}>
        <option value="">{forms && !forms.length ? 'You have no forms yet' : 'Choose one of your forms…'}</option>
        {b.form && !known && <option value={b.form}>{b.title || (b.gone ? 'A form that isn’t here any more' : 'Another editor’s form')}</option>}
        {(forms || []).map((f) => <option key={f.id} value={f.id}>{f.title || 'Untitled form'}</option>)}
      </select>
      <span className="small muted">People fill it in right on the page; answers go to the form’s responses as usual.</span>
    </div>
  );
}

function PublishDialog({ site, link, onPublish, onUnpublish, onHome, onClose }) {
  const [audience, setAudience] = useState(site.audience || 'org');
  return (
    <Modal title={site.published ? 'Published site' : 'Publish site'} onClose={onClose} footer={<>
      {site.published && <button type="button" className="btn" onClick={onUnpublish}>Unpublish</button>}
      <span className="grow" />
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="button" className="btn primary" onClick={() => onPublish(audience)}>{site.published ? 'Publish changes' : 'Publish'}</button>
    </>}>
      <fieldset className="plain">
        <legend>Who can see it</legend>
        <label className="radio"><input type="radio" name="site-audience" checked={audience === 'org'} onChange={() => setAudience('org')} /> People at the company (signed in)</label>
        <label className="radio"><input type="radio" name="site-audience" checked={audience === 'public'} onChange={() => setAudience('public')} /> Anyone with the link</label>
      </fieldset>
      <p className="small">Its address: <a href={link} target="_blank" rel="noreferrer">{link}</a></p>
      {site.published && site.can_make_home && (
        <label className="checkbox small"><input type="checkbox" checked={!!site.home} onChange={(e) => onHome(e.target.checked)} /> The company’s home site: linked at the top of everyone’s Home</label>
      )}
      {site.published && site.published_at && <p className="small">Last published {when(site.published_at)}{site.published_by ? ` by ${site.published_by}` : ''}.</p>}
      {site.published && <p className="small muted">{site.changed ? 'You’ve made changes since it was published: publish them for people to see them.' : 'Everything you see here is published.'}</p>}
    </Modal>
  );
}

function HistoryDialog({ id, onRestore, onClose }) {
  const [list, setList] = useState(null);
  const toast = useToast();
  useEffect(() => { get(`/sites/${id}/versions`).then(setList).catch((e) => { toast(e.message, 'error'); setList([]); }); }, [id, toast]);
  return (
    <Modal title="Published versions" onClose={onClose}>
      {list === null ? <p className="muted">Loading…</p> : !list.length ? <p className="muted">Nothing published yet. Each time it’s published, what went up is kept here.</p> : (
        <ol className="site-versions">
          {list.map((v) => (
            <li key={v.id} aria-label={`Published ${when(v.at)}`}>
              <div className="grow">
                <strong>{when(v.at)}</strong>{v.live && <span className="badge">Published now</span>}
                <div className="small muted">{v.by || 'Someone'} · {v.audience === 'public' ? 'anyone with the link' : 'people at the company'} · {v.pages.join(', ')}</div>
              </div>
              {v.same_as_draft ? <span className="small muted">The draft now</span> : <button type="button" className="btn small" onClick={() => onRestore(v)}>Restore to draft</button>}
            </li>
          ))}
        </ol>
      )}
      <p className="small muted">Restoring puts that version in the draft to look over; people see it once it’s published again.</p>
    </Modal>
  );
}

function EditorsDialog({ site, onSaved, onDelete, onClose }) {
  const [text, setText] = useState(site.editors.map((e) => e.username).join(', '));
  const toast = useToast();
  const saveEditors = async () => {
    try { onSaved(await put(`/sites/${site.id}/editors`, { addresses: text.split(/[\s,;]+/).filter(Boolean) })); } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <Modal title="Editors" onClose={onClose} footer={<>
      <button type="button" className="btn danger" onClick={onDelete}>Delete site</button>
      <span className="grow" />
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="button" className="btn primary" onClick={saveEditors}>Save</button>
    </>}>
      <label className="field"><span>Colleagues who can edit it and publish it (their addresses)</span>
        <textarea rows={3} aria-label="Editors’ addresses" value={text} onChange={(e) => setText(e.target.value)} placeholder="kim@company.com, ana@company.com" />
      </label>
    </Modal>
  );
}
