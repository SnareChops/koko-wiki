import './style.css';
import { refreshRelativeTimes, renderMarkdown, showSchedules } from './render.ts';
import { search, loadSearch, setDraftOverlay, type Hit } from './search.ts';
import { DraftStore, statusOf, type DraftStatus } from './drafts.ts';
import { mountEditor, type PageHost } from './editor.ts';
import { createReviewDialog } from './changes.ts';
import { openSettings } from './settings.ts';
import { installTheme } from './theme.ts';
import { mountSettingsMenu } from './settings-menu.ts';
import { openVimConfigDialog } from './vim-config-dialog.ts';
import { parseConfig } from './github.ts';
import { makeDoc, pageName, searchTermsForId, slugify, validatePageId } from './page-info.ts';
import type { PageOpsEnv } from './page-ops.ts';
import { buildTree, foldersOf, labelOf, type TreeNode } from './nav-tree.ts';
import { ORDER_DRAFT_ID, ORDER_FILE, isEmptyOrder, parseOrder, renameInOrder, serializeOrder, type Order } from './order.ts';
import { openArrangeDialog } from './arrange-dialog.ts';
import { findTag, tagChip } from './tags.ts';
import { tagOf } from './frontmatter.ts';
import { parseRoute, routeHash } from './route.ts';
import { mediaUrl } from './media.ts';
import { buildNameIndex, resolveName, type NameIndex } from './names.ts';
import { EmoteStore, EmoteTable, parseEmoteConfig } from './emotes.ts';
import type { Manifest, PageMeta } from './search-options.ts';

// Everything the site fetches is relative to the document, and pages are hash routes, so the
// built files work from any directory of any static server. See src/route.ts.
const ASSETS = '';
// Static servers rarely send Cache-Control, so browsers fall back to heuristic caching and could
// mix pages, manifest and index from different deploys. 'no-cache' = always revalidate
// (usually a cheap 304); the hashed JS/CSS bundles stay cached normally.
const FRESH: RequestInit = { cache: 'no-cache' };
const app = document.getElementById('app')!;

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pageUrl = (id: string) => routeHash(id);

app.innerHTML = `
  <header>
    <a class="brand" href="#/">KokoWiki</a>
    <button type="button" class="mode-toggle" aria-pressed="false" title="Turn edit mode on or off">✎ Edit mode</button>
    <div class="search">
      <input type="search" placeholder="Search…  ( / )" autocomplete="off" aria-label="Search" />
      <ul class="results" hidden></ul>
    </div>
    <div id="settings-root"></div>
  </header>
  <div class="editbar" hidden>
    <span class="editbar-msg"></span>
    <span class="spacer"></span>
    <button type="button" data-act="arrange" hidden>Arrange pages</button>
    <button type="button" class="primary" data-act="review">Review &amp; submit <span class="count">0</span></button>
  </div>
  <p class="banner warn" id="no-persist" hidden>Drafts can't be stored by this browser (private mode?), so edits will be lost when the tab closes.</p>
  <div class="layout">
    <aside>
      <nav class="pages" aria-label="Pages"></nav>
      <form class="new-page">
        <input name="id" placeholder="New page, e.g. guides/setup" aria-label="New page name" autocomplete="off" />
        <button type="submit">Create</button>
        <p class="error" role="alert" hidden></p>
      </form>
    </aside>
    <main></main>
  </div>`;

// Browser-local preferences (theme, vim keys). Remembered across visits; see src/settings.ts.
const settings = openSettings();
installTheme(settings);
mountSettingsMenu(app.querySelector<HTMLElement>('#settings-root')!, settings, {
  vimConfig: () => openVimConfigDialog(settings),
});

const nav = app.querySelector<HTMLElement>('nav')!;
const main = app.querySelector<HTMLElement>('main')!;
const input = app.querySelector<HTMLInputElement>('.search input')!;
const results = app.querySelector<HTMLUListElement>('.results')!;
const countEl = app.querySelector<HTMLElement>('.count')!;
const modeToggle = app.querySelector<HTMLButtonElement>('.mode-toggle')!;
const editbar = app.querySelector<HTMLElement>('.editbar')!;
const editbarMsg = app.querySelector<HTMLElement>('.editbar-msg')!;
const reviewBtn = app.querySelector<HTMLButtonElement>('[data-act="review"]')!;
const arrangeBtn = app.querySelector<HTMLButtonElement>('[data-act="arrange"]')!;
const newForm = app.querySelector<HTMLFormElement>('.new-page')!;

// ---------------------------------------------------------------- data

// Drafts are scoped to the directory the site is served from (several wikis can share an origin).
const store = await DraftStore.open(new URL('.', location.href).pathname);
app.querySelector<HTMLElement>('#no-persist')!.hidden = store.persistent;

const manifest: Manifest = await (await fetch(`${ASSETS}wiki/manifest.json`, FRESH)).json();
const knownIds = new Set(manifest.pages.map((p) => p.id));

const rawConfig: unknown = await fetch(`${ASSETS}wiki/config.json`, FRESH).then((r) => (r.ok ? r.json() : null), () => null).catch(() => null);
const config = parseConfig(rawConfig);

// Emotes work like they do in chat apps: this browser asks 7TV for the channel's emote set, remembers
// it (refreshed daily), and loads the pictures from 7TV. Nothing about them is stored on this site.
const emoteConfig = parseEmoteConfig((rawConfig as { emotes?: unknown } | null)?.emotes);
const emoteStore = emoteConfig
  ? new EmoteStore(emoteConfig, { storage: (() => { try { return localStorage; } catch { return null; } })(), fetch: (...a) => fetch(...a), now: Date.now })
  : null;
const NO_EMOTES = new EmoteTable([]);
/** The emotes to show right now: none if the visitor turned them off (and then 7TV is never contacted). */
const emoteTable = (): EmoteTable => (emoteStore && settings.get().emotes ? emoteStore.table : NO_EMOTES);
const emoteListeners = new Set<() => void>();
function emotesChanged() {
  for (const cb of [...emoteListeners]) cb(); // an open editor redraws its preview
  if (!editMode) { // reading: redraw the page in place, without losing the scroll position
    const y = window.scrollY;
    void showRoute().then(() => window.scrollTo(0, y));
  }
}
emoteStore?.subscribe(emotesChanged);
if (settings.get().emotes) void emoteStore?.refresh();
let emotesWereOn = settings.get().emotes;
settings.subscribe((s) => {
  if (s.emotes === emotesWereOn) return;
  emotesWereOn = s.emotes;
  if (s.emotes) void emoteStore?.refresh();
  emotesChanged();
});

// Edit mode is site-wide: while on, every page you open is shown in the editor. It is remembered
// per site directory, so a reload (or tomorrow) picks up where you were.
const MODE_KEY = `kokowiki:editmode:${new URL('.', location.href).pathname}`;
let editMode = (() => { try { return localStorage.getItem(MODE_KEY) === '1'; } catch { return false; } })();

/** What the site serves right now. null = no such page; rejects on network/server errors. */
const liveCache = new Map<string, Promise<string | null>>();
function live(id: string): Promise<string | null> {
  // The manifest lists every page the site has (and says whether there is an order file), so unknown ids need no request (and no 404 noise).
  const isOrder = id === ORDER_DRAFT_ID;
  if (isOrder ? manifest.order === undefined : validatePageId(id) || !knownIds.has(id)) return Promise.resolve(null);
  let p = liveCache.get(id);
  if (!p) {
    p = fetch(`${ASSETS}wiki/content/${isOrder ? ORDER_FILE : `${id}.md`}`, FRESH).then((res) => {
      // `vite dev` answers unknown paths with the app shell (200, text/html); static hosts send 404.
      if (res.status === 404 || /html/i.test(res.headers.get('content-type') ?? '')) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${id}`);
      return res.text();
    });
    liveCache.set(id, p);
    p.catch(() => liveCache.delete(id)); // don't cache failures
  }
  return p;
}

// Images and audio. A file the user just added exists only in their browser (shown through a local
// blob: address); one the site serves is loaded from wiki/content/. Pages render the same either way.
const liveMedia = new Set(manifest.media ?? []);
const blobUrls = new Map<string, { blob: Blob; url: string }>();
// A file you submitted stops being kept locally once the site itself serves it. Done before anything is
// drawn, so no page ever points at a local copy that is about to be dropped.
for (const m of store.listMedia()) {
  if (m.submitted && liveMedia.has(m.path)) await store.removeMedia(m.path);
}
function media(path: string): string | null {
  const item = store.getMedia(path);
  if (item) {
    const cached = blobUrls.get(path);
    if (cached?.blob === item.blob) return cached.url;
    if (cached) URL.revokeObjectURL(cached.url);
    const url = URL.createObjectURL(item.blob);
    blobUrls.set(path, { blob: item.blob, url });
    return url;
  }
  return liveMedia.has(path) ? mediaUrl(path, ASSETS) : null;
}
function releaseBlobUrls() {
  for (const [path, v] of blobUrls) {
    if (!store.getMedia(path)) {
      URL.revokeObjectURL(v.url);
      blobUrls.delete(path);
    }
  }
}

// [[Page name]] links: resolved from the titles of every page the user would see (the site's, plus
// their drafts and pending pages), so a new page can be linked to as soon as it has a title.
let nameIndexCache: NameIndex | null = null;
const names = (name: string) => resolveName((nameIndexCache ??= buildNameIndex(mergedPages().filter((p) => !p.deleted))), name);

// What renaming/moving a page needs: the pages that exist for this user, and a cheap way to know
// which of them might link somewhere (the build's link list) without reading them all.
const pageOps: PageOpsEnv = {
  pages: () => mergedPages().filter((p) => !p.deleted).map(({ id, name }) => ({ id, name })),
  taken: (id) => knownIds.has(id) || store.get(id) !== undefined || store.getPending(id) !== undefined,
  hint(id) {
    // The build's list is about the site's copy; a page the user changed (or submitted) must be read.
    if (store.get(id) || store.getPending(id)) return null;
    return manifest.links ? (manifest.links[id] ?? { names: [], pages: [] }) : null;
  },
  async load(id) {
    const d = store.get(id);
    if (d) return d.text === null ? null : { text: d.text, basis: d.base };
    const pending = store.getPending(id);
    if (pending) return pending.text === null ? null : { text: pending.text, basis: pending.text };
    const text = await live(id);
    return text === null ? null : { text, basis: text };
  },
};

const host: PageHost = {
  store,
  pageOps,
  settings,
  live,
  media,
  names,
  emoteTable,
  emotes: () => emoteTable().all,
  onEmotes(cb) {
    emoteListeners.add(cb);
    return () => emoteListeners.delete(cb);
  },
  pages: () => mergedPages().filter((p) => !p.deleted).map(({ id, name }) => ({ id, name })),
  mediaPaths: () => [...new Set([...store.listMedia().map((m) => m.path), ...liveMedia])].sort(),
  hasLiveMedia: (path) => liveMedia.has(path),
  pageUrl,
  async renamed(oldId, newId) {
    // A renamed page keeps its place in the menu (when it stays in its folder).
    const still = mergedPages().some((p) => !p.deleted && (p.id === oldId || p.id.startsWith(`${oldId}/`)));
    const next = renameInOrder(currentOrder(), oldId, newId, still);
    if (next !== currentOrder()) await saveOrder(next);
  },
  go(url) {
    if (location.hash === url) void showRoute();
    else location.hash = url; // fires `hashchange`, which renders
  },
  edit(id) {
    editMode = true;
    persistMode();
    renderChrome();
    host.go(pageUrl(id));
  },
};

let reviewOpen = false;
const review = createReviewDialog(host, {
  config,
  onOpen() {
    // Park the editor (its pending keystrokes are flushed first): the dialog may rewrite drafts
    // when merging, and a live editor autosaving over the merge result would undo it.
    reviewOpen = true;
    unmountEditor?.();
    unmountEditor = null;
  },
  onClose() {
    reviewOpen = false;
    void showRoute(true);
  },
});

function persistMode() {
  try { localStorage.setItem(MODE_KEY, editMode ? '1' : '0'); } catch { /* not remembered */ }
}
function setEditMode(on: boolean) {
  editMode = on;
  persistMode();
  renderChrome();
  void showRoute();
}

// ---------------------------------------------------------------- nav, counts, search overlay

type NavStatus = DraftStatus | 'submitted';
type NavPage = PageMeta & { status?: NavStatus; deleted?: boolean; note?: string };

function mergedPages(): NavPage[] {
  const pages = new Map<string, NavPage>(manifest.pages.map((p) => [p.id, p]));
  // A submitted or drafted page is shown by what it says now; a page marked deleted keeps the tag it had.
  const entry = (id: string, text: string | null) => {
    const tag = text === null ? pages.get(id)?.tag : (tagOf(text) ?? undefined);
    return { id, name: pageName(id), ...(tag ? { tag } : {}) };
  };
  for (const p of store.listPending()) {
    pages.set(p.id, { ...entry(p.id, p.text), status: 'submitted', deleted: p.text === null, note: `submitted in PR #${p.pr}` });
  }
  for (const d of store.list()) {
    const status = statusOf(d);
    pages.set(d.id, { ...entry(d.id, d.text), status, deleted: status === 'deleted', note: `${status} (not yet submitted)` });
  }
  return [...pages.values()].sort((a, b) => a.id.localeCompare(b.id));
}

// Folders in the sidebar open and close; which ones are open is remembered per site directory.
const NAV_KEY = `kokowiki:navopen:${new URL('.', location.href).pathname}`;
// Nothing remembered yet (a first visit): top-level folders start open, except the ones in NAV_CLOSED.
const NAV_CLOSED = new Set(['wiki-internals']);
let navSeeded = false;
const navOpen = new Set<string>((() => {
  try {
    const raw = localStorage.getItem(NAV_KEY);
    if (raw === null) return [];
    navSeeded = true;
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
})());
const saveNavOpen = () => { try { localStorage.setItem(NAV_KEY, JSON.stringify([...navOpen])); } catch { /* not remembered */ } };

function navItem(n: TreeNode<NavPage>, current: string): string {
  const p = n.page;
  const tag = findTag(p?.tag ?? null);
  const link = p
    ? `<a data-id="${esc(p.id)}" class="${p.status ?? ''}${p.deleted ? ' deleted' : ''}${p.id === current ? ' current' : ''}"` +
      ` href="${esc(pageUrl(p.id))}"${p.note ? ` title="${esc(p.note)}"` : ''}>${esc(p.name)}` +
      `${tag ? `<span class="navtag ${tag.tone}" title="${esc(tag.label)}"></span><span class="sr-only"> (${esc(tag.label)})</span>` : ''}</a>`
    : '';
  if (n.children.length === 0) return `<li>${link}</li>`;
  const open = navOpen.has(n.path);
  const name = labelOf(n);
  const label = p ? link : `<button type="button" class="folder-label" data-toggle="${esc(n.path)}">${esc(name)}</button>`;
  return `<li class="folder${open ? ' open' : ''}"><div class="row">${label}` +
    `<button type="button" class="twisty" data-toggle="${esc(n.path)}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(name)}"></button></div>` +
    `<ul${open ? '' : ' hidden'}>${n.children.map((c) => navItem(c, current)).join('')}</ul></li>`;
}

/** The menu order this user should see: their own change, else the one they submitted, else the site's. */
function currentOrder(): Order {
  const d = store.get(ORDER_DRAFT_ID);
  if (d) return parseOrder(d.text);
  const p = store.getPending(ORDER_DRAFT_ID);
  return p ? parseOrder(p.text) : (manifest.order ?? {});
}

/** Records a new menu order as a draft (or drops the draft when it equals what the site has). */
async function saveOrder(order: Order): Promise<void> {
  const liveText = await live(ORDER_DRAFT_ID);
  const basis = store.basis(ORDER_DRAFT_ID, liveText);
  // No order at all and no file to overwrite: there is nothing to say.
  await store.save(ORDER_DRAFT_ID, basis, isEmptyOrder(order) && basis === null ? null : serializeOrder(order));
}

function renderNav() {
  const { id: current } = currentRoute();
  const tree = buildTree(mergedPages(), currentOrder());
  if (!navSeeded) {
    navSeeded = true;
    for (const n of tree) if (n.children.length > 0 && !NAV_CLOSED.has(n.path)) navOpen.add(n.path);
    saveNavOpen();
  }
  nav.innerHTML = `<ul>${tree.map((n) => navItem(n, current)).join('')}</ul>`;
}

nav.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-toggle]');
  if (!btn) return;
  const path = btn.dataset.toggle!;
  const open = !navOpen.has(path);
  if (open) navOpen.add(path); else navOpen.delete(path);
  saveNavOpen();
  const li = btn.closest('li.folder')!;
  li.classList.toggle('open', open);
  li.querySelector<HTMLElement>(':scope > ul')!.hidden = !open;
  const twisty = li.querySelector<HTMLElement>(':scope > .row > .twisty')!;
  twisty.setAttribute('aria-expanded', String(open));
  twisty.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} ${twisty.getAttribute('aria-label')!.replace(/^(Collapse|Expand) /, '')}`);
});

/** Everything that depends on edit mode or the number of drafts: toggle, edit bar, counts. */
function renderChrome() {
  const n = store.size;
  app.classList.toggle('editing', editMode);
  modeToggle.setAttribute('aria-pressed', String(editMode));
  editbar.hidden = !editMode && n === 0;
  countEl.textContent = String(n);
  arrangeBtn.hidden = !editMode;
  const pageCount = store.list().length;
  const reordered = store.get(ORDER_DRAFT_ID) !== undefined;
  const fileCount = n - pageCount - (reordered ? 1 : 0);
  const what = [
    pageCount ? `${pageCount} page${pageCount === 1 ? '' : 's'}` : '',
    reordered ? 'the menu order' : '',
    fileCount ? `${fileCount} file${fileCount === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' and ');
  countEl.hidden = n === 0;
  reviewBtn.disabled = n === 0;
  editbarMsg.textContent = editMode
    ? n === 0
      ? 'Edit mode is on. Change as many pages as you like: edits are saved on this device and submitted together.'
      : `Edit mode is on. ${what[0]!.toUpperCase()}${what.slice(1)} changed so far. Keep going, then submit them all at once.`
    : `You have unsubmitted changes: ${what}.`;
}

function syncSearchOverlay() {
  // Pending (submitted) pages first, then drafts on top: a draft of the same page wins.
  const docs = new Map<string, ReturnType<typeof makeDoc>>();
  const touched = new Set<string>();
  for (const p of store.listPending()) {
    touched.add(p.id);
    if (p.text !== null) docs.set(p.id, makeDoc(p.id, p.text));
  }
  for (const d of store.list()) {
    touched.add(d.id);
    if (d.text !== null) docs.set(d.id, makeDoc(d.id, d.text));
    else docs.delete(d.id);
  }
  setDraftOverlay([...docs.values()], touched);
}

// ---------------------------------------------------------------- routing

const currentRoute = () => parseRoute(location.hash);

let seq = 0; // each navigation bumps this; async work from an older one is discarded
let unmountEditor: (() => void) | null = null;

async function showRoute(keepScroll = false) {
  const mine = ++seq;
  unmountEditor?.();
  unmountEditor = null;
  const { id, anchor } = currentRoute();
  const folders = foldersOf(id).filter((f) => !navOpen.has(f)); // show where the page is
  for (const f of folders) navOpen.add(f);
  if (folders.length > 0) saveNavOpen();
  renderNav();
  try {
    // In edit mode every (valid) page opens in the editor, except one marked for deletion,
    // which is shown as such so it can be restored.
    if (editMode && !validatePageId(id) && store.get(id)?.text !== null) {
      const unmount = await mountEditor(main, id, host);
      if (mine !== seq) return unmount();
      unmountEditor = unmount;
      document.title = `Editing ${id} · KokoWiki`;
    } else {
      await showPage(id, anchor, mine, keepScroll);
    }
  } catch (err) {
    if (mine !== seq) return;
    console.error(err);
    main.innerHTML = `<h1>Couldn't load this page</h1><p>${esc(String(err instanceof Error ? err.message : err))}</p>
      <p><button type="button" data-act="retry">Try again</button></p>`;
  }
}

/** The search results as list items (shared by the header search and the "page not found" screen). */
const hitsHtml = (hits: Hit[]) =>
  hits.map((h) => `<li><a href="${esc(pageUrl(h.id))}"><b>${esc(h.name)}</b>${h.draft ? ' <span class="chip modified">draft</span>' : ''}` +
    `<span>${esc(h.excerpt)}</span></a></li>`).join('');

/**
 * An address that matches no page. The page may simply have been moved or renamed, so instead of a dead
 * end we search for the name in the address and let the visitor pick the page they meant, or search again.
 */
function showNotFound(id: string) {
  const invalid = validatePageId(id);
  const terms = searchTermsForId(id);
  main.innerHTML = `
    <div class="notfound">
      <h1>Page not found</h1>
      <p>${invalid ? `"${esc(id)}" isn't a valid page name.` : `We couldn't find <code>${esc(id)}</code>.`}
        It may have been moved or renamed, so here is a search for it:</p>
      <form class="notfound-search" role="search">
        <input type="search" name="q" value="${esc(terms)}" placeholder="Search the wiki…" autocomplete="off" aria-label="Search the wiki">
      </form>
      <p class="notfound-status" role="status" aria-live="polite"></p>
      <ul class="notfound-results"></ul>
      ${invalid ? '' : `<p class="notfound-create">Or start this page yourself: <button type="button" data-act="enter-edit">Create it</button></p>`}
    </div>`;
  document.title = 'Not found · KokoWiki';
  const box = main.querySelector<HTMLInputElement>('.notfound-search input')!;
  const list = main.querySelector<HTMLElement>('.notfound-results')!;
  const status = main.querySelector<HTMLElement>('.notfound-status')!;
  let latest = 0;
  const run = async () => {
    const mine = ++latest;
    const q = box.value.trim();
    if (!q) {
      list.innerHTML = '';
      status.textContent = '';
      return;
    }
    status.textContent = 'Searching…';
    let hits: Hit[];
    try {
      hits = await search(ASSETS, q);
    } catch {
      if (mine === latest) status.textContent = 'Search is unavailable right now.';
      return;
    }
    if (mine !== latest || !box.isConnected) return; // typed on, or navigated away
    list.innerHTML = hitsHtml(hits);
    status.textContent = hits.length ? `${hits.length} possible match${hits.length === 1 ? '' : 'es'}. Is it one of these?` : `Nothing matches "${q}". Try other words.`;
  };
  box.addEventListener('input', () => void run());
  main.querySelector('form')!.addEventListener('submit', (e) => { e.preventDefault(); void run(); });
  void run();
}

async function showPage(id: string, anchor: string, mine: number, keepScroll: boolean) {
  const draft = store.get(id);
  const pending = draft ? undefined : store.getPending(id);
  // What to show: your draft, else the text you've submitted, else what the site serves.
  const text = draft ? (draft.text ?? draft.base) : pending ? (pending.text ?? (await live(id))) : await live(id);
  if (mine !== seq) return;

  if (text === null || text === undefined) {
    showNotFound(id);
    return;
  }

  const status = draft ? statusOf(draft) : null;
  const deleted = status === 'deleted' || pending?.text === null;
  let banner = '';
  if (status === 'deleted') {
    banner = `<div class="banner warn">This page is marked for deletion in your changes.
      <button type="button" data-act="discard-draft" data-label="Restore">Restore</button></div>`;
  } else if (status) {
    banner = `<div class="banner">You're viewing your ${status === 'new' ? 'new page' : 'edited draft'}. It isn't submitted yet.
      <button type="button" data-act="discard-draft" data-label="Discard draft">Discard draft</button></div>`;
  } else if (pending) {
    banner = `<div class="banner">${pending.text === null ? 'You submitted this page for deletion' : 'You submitted this version'} in
      <a href="${esc(pending.url)}" target="_blank" rel="noopener noreferrer">pull request #${pending.pr}</a>. Everyone sees it once it is merged.
      <button type="button" data-act="forget-pending" title="Stop showing the submitted version (use if the PR was closed without merging)">Forget</button></div>`;
  }
  const tag = findTag(tagOf(text));
  const chip = tagChip(tag);
  const edit = status === 'deleted' || editMode ? '' : `<button type="button" data-act="enter-edit">Edit</button>`;
  const actions = chip || edit ? `<div class="page-actions">${chip}${edit}</div>` : '';

  main.innerHTML = `${banner}${actions}<div class="content${deleted ? ' dimmed' : ''}">${renderMarkdown(text, id, { media, names, emotes: emoteTable() })}</div>`;
  document.title = `${main.querySelector('h1')?.textContent ?? id} · KokoWiki`;

  const target = anchor ? document.getElementById(anchor) : null;
  if (target) target.scrollIntoView();
  else if (!keepScroll) window.scrollTo(0, 0);
}

main.addEventListener('click', async (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  if (btn?.dataset.act === 'retry') void showRoute();
  if (btn?.dataset.act === 'enter-edit') setEditMode(true);
  if (btn?.dataset.act === 'forget-pending') await store.forgetPending(currentRoute().id);
  if (btn?.dataset.act === 'discard-draft') {
    const { id } = currentRoute();
    if (btn.dataset.label === 'Restore' || confirm('Discard your draft of this page?')) await store.discard(id);
  }
});

// Page links are plain `<a href="#/...">`, so the browser does the navigation; we just render.
window.addEventListener('hashchange', () => void showRoute());
setInterval(() => { refreshRelativeTimes(document); showSchedules(document) }, 30_000); // "5 minutes ago" keeps counting while the page stays open
results.addEventListener('click', (e) => {
  if ((e.target as Element).closest('a')) results.hidden = true;
});

// Drafts changed (here or in another tab): refresh chrome; redraw the page unless an editor is
// open (it owns the page while you type) or the review dialog is (it redraws on close).
store.subscribe(() => {
  nameIndexCache = null;
  releaseBlobUrls();
  renderNav();
  renderChrome();
  syncSearchOverlay();
  if (!unmountEditor && !reviewOpen) void showRoute(true);
});

newForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const field = newForm.elements.namedItem('id') as HTMLInputElement;
  const err = newForm.querySelector<HTMLElement>('.error')!;
  const id = slugify(field.value);
  const problem = validatePageId(id);
  err.hidden = !problem;
  err.textContent = problem ?? '';
  if (problem) return;
  field.value = '';
  host.go(pageUrl(id)); // in edit mode a page that doesn't exist yet opens as a new page
});

modeToggle.addEventListener('click', () => setEditMode(!editMode));
reviewBtn.addEventListener('click', () => review.open());
arrangeBtn.addEventListener('click', () => {
  void openArrangeDialog({
    pages: () => mergedPages().filter((p) => !p.deleted).map(({ id, name }) => ({ id, name })),
    order: currentOrder,
    save: saveOrder,
  }).catch((err) => alert(err instanceof Error ? err.message : String(err)));
});

// ---------------------------------------------------------------- search

let queryId = 0;
input.addEventListener('focus', () => void loadSearch(ASSETS));
input.addEventListener('input', async () => {
  const q = input.value.trim();
  const mine = ++queryId;
  if (!q) {
    results.hidden = true;
    return;
  }
  let hits: Hit[];
  try {
    hits = await search(ASSETS, q);
  } catch {
    results.innerHTML = '<li class="none">Search is unavailable right now.</li>';
    results.hidden = false;
    return;
  }
  if (mine !== queryId) return; // a newer keystroke superseded this query
  results.innerHTML = hits.length ? hitsHtml(hits) : '<li class="none">No results</li>';
  results.hidden = false;
});

function isTyping(el: Element | null): boolean {
  return !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
    (el as HTMLElement).isContentEditable);
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') results.hidden = true;
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(document.activeElement)) {
    e.preventDefault();
    input.focus();
  }
});

// ---------------------------------------------------------------- go

renderChrome();
syncSearchOverlay();
await showRoute();

// A page you submitted stops being "pending" once the site itself serves that text (PR merged and deployed).
for (const p of [...store.listPending(), ...(store.getPending(ORDER_DRAFT_ID) ? [store.getPending(ORDER_DRAFT_ID)!] : [])]) {
  live(p.id).then((text) => (text === p.text ? store.forgetPending(p.id) : undefined), () => {});
}
