// A site as people see it: its name in a band of its colour, its pages along the top, and the page's blocks.
// SiteFrame draws it (the editor's preview uses it too); SiteView loads a published one at /site/<slug>/<page>.
import { useEffect, useState } from 'react';
import { get } from '../../api.js';
import { SITE_COLOURS, textParts, siteMenu, parentOf } from './sitetext.js';
import { openUrl } from '../../components/DrivePicker.jsx';
import Icon from '../../components/Icon.jsx';

const FILE_KINDS = { doc: ['doc', 'Document'], sheet: ['sheet', 'Spreadsheet'], slides: ['slides', 'Presentation'], folder: ['folder', 'Folder'], file: ['file', 'File'] };

export function SiteFrame({ site, pages, page, pictureUrl, pageHref, onPage, footer, search, body, banner }) {
  const colour = SITE_COLOURS[site.theme] || SITE_COLOURS.blue;
  const [open, setOpen] = useState(null); // the menu page whose sub-pages are showing
  const go = (e, slug) => { setOpen(null); if (!onPage) return; e.preventDefault(); onPage(slug); };
  const menu = siteMenu(pages);
  const here = (p) => (page && p.slug === page.slug ? 'page' : undefined);
  const parent = page?.sub ? parentOf(pages, page) : null;
  return (
    <div className="site-frame" style={{ '--site-colour': colour }}>
      {banner && <div className="site-banner" role="note" aria-label="Announcement"><Icon name="bell" size={18} /><span>{banner.text}</span></div>}
      <header className="site-head">
        <div className="site-head-top">
          <a className="site-name" href={pageHref('')} onClick={(e) => go(e, '')}>{site.name}</a>
          {search}
        </div>
        {pages.length > 1 && (
          <nav className="site-nav" aria-label="Pages">
            {menu.map(({ page: p, children }) => (!children.length
              ? <a key={p.slug || 'home'} href={pageHref(p.slug)} onClick={(e) => go(e, p.slug)} aria-current={here(p)}>{p.title}</a>
              : (
                <span key={p.slug} className={`site-nav-group${children.some((c) => here(c)) ? ' in' : ''}`} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(null); }}
                  onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(null); }}>
                  <a href={pageHref(p.slug)} onClick={(e) => go(e, p.slug)} aria-current={here(p)}>{p.title}</a>
                  <button type="button" className="site-nav-more" aria-expanded={open === p.slug} aria-label={`Pages under ${p.title}`} onClick={() => setOpen(open === p.slug ? null : p.slug)}>▾</button>
                  {open === p.slug && (
                    <span className="site-subnav" role="group" aria-label={`Under ${p.title}`}>
                      {children.map((c) => <a key={c.slug || c.title} href={pageHref(c.slug)} onClick={(e) => go(e, c.slug)} aria-current={here(c)}>{c.title}</a>)}
                    </span>
                  )}
                </span>
              )))}
          </nav>
        )}
      </header>
      <main className="site-page">
        {!body && parent && <nav className="site-crumbs small" aria-label="Breadcrumb"><a href={pageHref(parent.slug)} onClick={(e) => go(e, parent.slug)}>{parent.title}</a> › <span aria-current="page">{page.title}</span></nav>}
        {body || (!page ? <p className="site-missing" role="status">There’s no such page on this site.</p> : page.blocks.map((b) => <SiteBlock key={b.id} block={b} pictureUrl={pictureUrl} pageHref={pageHref} go={go} />))}
      </main>
      {footer && <footer className="site-foot small">{footer}</footer>}
    </div>
  );
}

function SiteBlock({ block: b, pictureUrl, pageHref, go }) {
  if (b.type === 'heading') return b.level === 1 ? <h1>{b.text}</h1> : <h2>{b.text}</h2>;
  if (b.type === 'divider') return <hr />;
  if (b.type === 'file') {
    if (!b.file) return null;
    if (!b.open) return <p className="site-file locked small">{b.gone ? 'A file that has been deleted' : 'A file in Drive you don’t have access to'}</p>;
    const [icon, kind] = FILE_KINDS[b.kind] || FILE_KINDS.file;
    return <p><a className="site-file" href={openUrl({ id: b.file, kind: b.kind })} target="_blank" rel="noopener noreferrer"><Icon name={icon} size={22} /><span><strong>{b.name}</strong><span className="small muted">{kind} in Drive</span></span></a></p>;
  }
  if (b.type === 'form') {
    if (!b.form) return null;
    if (!b.token) return <p className="site-file locked small">A form that isn’t here any more</p>;
    return (
      <figure className="site-form">
        <iframe src={`/f/${encodeURIComponent(b.token)}?embed=1`} title={`Form: ${b.title}`} loading="lazy" />
        <figcaption className="small"><a href={`/f/${encodeURIComponent(b.token)}`} target="_blank" rel="noopener noreferrer">Open “{b.title}” in its own tab</a></figcaption>
      </figure>
    );
  }
  if (b.type === 'image') return b.file ? <figure className="site-picture"><img src={pictureUrl(b.file)} alt={b.alt || ''} /></figure> : null;
  if (b.type === 'button') {
    if (!b.url) return null;
    const inSite = b.url.startsWith('#');
    return <p><a className="site-button" href={inSite ? pageHref(b.url.slice(1)) : b.url} {...(!inSite && !b.url.startsWith('mailto:') && { target: '_blank', rel: 'noopener noreferrer' })}
      onClick={inSite ? (e) => go(e, b.url.slice(1)) : undefined}>{b.label}</a></p>;
  }
  return textParts(b.text).map((para, i) => (
    <p key={i}>{para.map((ln, j) => <span key={j}>{j > 0 && <br />}{ln.map((x, k) => (x.link ? <a key={k} href={x.link} target="_blank" rel="noopener noreferrer">{x.link}</a> : <span key={k}>{x.text}</span>))}</span>)}</p>
  ));
}

/** A published site, at /site/<slug>(/<page>). Company sites ask you to sign in first (onSignIn). */
export default function SiteView({ slug, page: pageSlug, onSignIn }) {
  const [state, setState] = useState({ loading: true });
  const [at, setAt] = useState(pageSlug || '');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(null); // { q, results } while showing what a search found, in place of the page
  useEffect(() => {
    let gone = false;
    get(`/public/sites/${encodeURIComponent(slug)}?page=${encodeURIComponent(at)}`).then((site) => {
      if (gone) return;
      setState({ site });
      document.title = site.page && site.page.slug ? `${site.page.title} · ${site.name}` : site.name;
    }).catch((e) => !gone && setState({ error: e }));
    return () => { gone = true; };
  }, [slug, at]);
  useEffect(() => {
    const back = () => setAt(window.location.pathname.split('/')[3] || '');
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const href = (p) => `/site/${slug}${p ? `/${p}` : ''}`;
  if (state.loading) return <div className="site-loading" role="status">Loading…</div>;
  if (state.error) {
    return (
      <div className="site-error" role="alert">
        <p>{state.error.message}</p>
        {state.error.status === 401 && <button type="button" className="btn primary" onClick={onSignIn}>Sign in</button>}
      </div>
    );
  }
  const { site } = state;
  const goTo = (p) => { window.history.pushState(null, '', href(p)); setAt(p); setFound(null); window.scrollTo(0, 0); };
  const search = async (e) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) { setFound(null); return; }
    try { setFound({ q, results: await get(`/public/sites/${encodeURIComponent(slug)}/search?q=${encodeURIComponent(q)}`) }); } catch (err) { setFound({ q, error: err.message }); }
  };
  const searchBox = (
    <form className="site-search" role="search" onSubmit={search}>
      <Icon name="search" size={18} />
      <input type="search" aria-label="Search this site" placeholder="Search this site" value={query} maxLength={200}
        onChange={(e) => { setQuery(e.target.value); if (!e.target.value) setFound(null); }} />
    </form>
  );
  const results = found && (
    <section className="site-results" aria-label="Search results">
      <h1>Search results</h1>
      {found.error ? <p role="alert">{found.error}</p> : (
        <>
          <p className="muted" role="status">{found.results.length ? `${found.results.length} ${found.results.length === 1 ? 'page matches' : 'pages match'} “${found.q}”` : `No pages match “${found.q}”`}</p>
          <ul>
            {found.results.map((r) => (
              <li key={r.slug || 'home'}>
                <a href={href(r.slug)} onClick={(e) => { e.preventDefault(); goTo(r.slug); }}>{r.title}</a>
                {r.snippet && <p className="small muted">{r.snippet}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="btn small" onClick={() => { setFound(null); setQuery(''); }}>Back to the page</button>
    </section>
  );
  return (
    <div className="site-view">
      {site.can_edit && <a className="btn small site-edit" href={`/sites/${site.can_edit}`}>Edit this site</a>}
      <SiteFrame site={site} banner={site.banner} pages={site.pages} page={site.page} pageHref={href}
        pictureUrl={(file) => `/api/public/sites/${encodeURIComponent(slug)}/pictures/${encodeURIComponent(file)}`}
        onPage={goTo} search={searchBox} body={results}
        footer={<>{site.org_name} · Made with Workspace</>} />
    </div>
  );
}
