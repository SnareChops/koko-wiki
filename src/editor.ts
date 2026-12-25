import { renderMarkdown } from './render.ts';
import { defaultTitle } from './page-info.ts';
import { MEDIA_ACCEPT, checkMediaFile, fingerprint, markdownFor, mediaPathFor, mimeOf } from './media.ts';
import { parseRoute } from './route.ts';
import type { NameResolution, NamedPage } from './names.ts';
import type { Emote, EmoteTable } from './emotes.ts';
import type { DraftStore } from './drafts.ts';
import type { SettingsStore } from './settings.ts';
import { attachCompletion } from './completion-ui.ts';
import { createTextareaSurface, type EditorSurface, type SurfaceHooks } from './editor-surface.ts';

export interface PageHost {
  store: DraftStore;
  settings: SettingsStore;
  /** Text the site currently serves for a page, or null if there is no such page. Rejects on network errors. */
  live(id: string): Promise<string | null>;
  /** Where a media file (repository path) can be loaded from right now: a local copy if the user just added it, else the site's. null = no such file. */
  media(path: string): string | null;
  /** True if the site itself already serves this media path. */
  hasLiveMedia(path: string): boolean;
  /** Which page a [[name]] means right now (the site's pages plus the user's drafts). */
  names(name: string): NameResolution;
  /** The channel's emotes right now (empty if the visitor turned them off, or they haven't loaded). */
  emoteTable(): EmoteTable;
  /** The same emotes as a list, for the ":" suggestions. */
  emotes(): Emote[];
  /** Calls back when the emotes change (they finished loading, or were switched on/off). Returns how to stop. */
  onEmotes(cb: () => void): () => void;
  /** Every page that can be linked to, for the "[[" suggestions. */
  pages(): NamedPage[];
  /** Every image/audio path that can be used (the site's and the user's unsubmitted files). */
  mediaPaths(): string[];
  pageUrl(id: string): string;
  go(url: string): void;
  /** Turns edit mode on and shows this page in the editor. */
  edit(id: string): void;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const SAVE_DELAY = 400;
const PREVIEW_DELAY = 120;

/**
 * The in-place editor shown for the current page while edit mode is on: markdown on the left,
 * live preview on the right. Every keystroke is saved to the local draft store; nothing here
 * "saves" or "finishes". Navigating away just shows the next page in the same mode.
 * Returns an unmount function that flushes any pending save.
 */
export async function mountEditor(root: HTMLElement, id: string, host: PageHost): Promise<() => void> {
  const { store } = host;
  const live = await host.live(id); // throws on network errors: never guess "page is new"
  if (store.get(id)?.text === null) await store.discard(id); // editing a page marked deleted restores it
  // What this user should see as the current page: their pending (submitted) text, else the site's.
  const basis = store.basis(id, live);
  const template = `# ${defaultTitle(id)}\n\n`;
  const initial = store.get(id)?.text ?? basis ?? template;

  root.innerHTML = `
    <div class="editor">
      <div class="editor-bar">
        <strong>Editing <code>${esc(id)}</code></strong>
        <span class="status" role="status"></span>
        <span class="spacer"></span>
        <button type="button" data-act="attach" title="Add an image or an audio file (or drop / paste one into the editor)">Add image / audio…</button>
        <input type="file" class="file-input" multiple accept="${MEDIA_ACCEPT}" hidden aria-label="Choose images or audio to add">
        <button type="button" data-act="preview" aria-controls="editor-preview"></button>
        <button type="button" data-act="revert">Revert page</button>
        <button type="button" data-act="delete" class="danger">Delete page</button>
      </div>
      <p class="editor-notice" role="alert" hidden></p>
      <div class="editor-panes">
        <div class="surface"></div>
        <article class="preview" id="editor-preview" aria-label="Preview"></article>
      </div>
    </div>`;
  const surfaceRoot = root.querySelector<HTMLElement>('.surface')!;
  const preview = root.querySelector<HTMLElement>('.preview')!;
  const status = root.querySelector<HTMLElement>('.status')!;
  let saveTimer: number | undefined;
  let completion: ReturnType<typeof attachCompletion> | null = null;
  let previewTimer: number | undefined;
  let unmounted = false;

  const panes = root.querySelector<HTMLElement>('.editor-panes')!;
  const notice = root.querySelector<HTMLElement>('.editor-notice')!;
  const fileInput = root.querySelector<HTMLInputElement>('.file-input')!;
  const previewBtn = root.querySelector<HTMLButtonElement>('[data-act="preview"]')!;
  const renderPreview = () => {
    if (preview.hidden) return; // collapsed: rendered again when it is shown
    preview.innerHTML = renderMarkdown(surface.getValue(), id, { preview: true, media: host.media, names: host.names, emotes: host.emoteTable() });
  };
  const updateStatus = () => {
    const d = store.get(id);
    status.textContent = d
      ? store.persistent ? 'Change saved on this device' : 'Change kept in memory only (will be lost on reload)'
      : basis === null ? 'New page: type something to start it' : 'No changes';
  };
  const commit = async () => {
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
    await store.save(id, basis, surface.getValue());
    if (!unmounted) updateStatus();
  };
  const cancelPending = () => {
    window.clearTimeout(saveTimer);
    window.clearTimeout(previewTimer);
    saveTimer = undefined;
  };

  const hooks: SurfaceHooks = {
    onChange() {
      completion?.update();
      status.textContent = 'Editing…';
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(renderPreview, PREVIEW_DELAY);
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => void commit(), SAVE_DELAY);
    },
    onSave: () => void commit(),
  };
  // The plain textarea is always available at once; the vim editor is fetched on demand and
  // swapped in (carrying over the text and cursor) when the setting is on.
  let surface: EditorSurface = createTextareaSurface(surfaceRoot, initial, hooks);
  let kind: 'text' | 'vim' = 'text';
  let cm: typeof import('./editor-cm.ts') | null = null;
  let swapId = 0;
  const syncKind = async () => {
    const want = settings.get().vimKeys ? 'vim' : 'text';
    const mine = ++swapId;
    if (want === kind) return;
    let factory = createTextareaSurface;
    if (want === 'vim') {
      try {
        cm = await import('./editor-cm.ts');
        factory = cm.createVimSurface;
      } catch {
        if (!unmounted) status.textContent = 'Could not load the vim editor (offline?). Using the plain editor.';
        return;
      }
      if (unmounted || mine !== swapId) return; // closed, or the setting changed again while loading
      cm.setVimConfig(settings.get().vimConfig);
    }
    const hadFocus = surface.hasFocus();
    const text = surface.getValue();
    const cursor = surface.getCursor();
    surface.destroy();
    surface = factory(surfaceRoot, text, hooks);
    kind = want;
    surface.setCursor(cursor);
    if (hadFocus) surface.focus();
  };
  const { settings } = host;
  // Suggestions for [[pages]], ![media] and :emotes:, for whichever editor is showing.
  completion = attachCompletion(surfaceRoot, () => surface, host);
  const syncPreview = () => {
    const show = settings.get().previewVisible;
    preview.hidden = !show;
    panes.classList.toggle('no-preview', !show);
    previewBtn.textContent = show ? 'Hide preview' : 'Show preview';
    previewBtn.setAttribute('aria-expanded', String(show));
    if (show) renderPreview();
  };
  const stopEmotes = host.onEmotes(renderPreview);
  const stopSettings = settings.subscribe(() => {
    cm?.setVimConfig(settings.get().vimConfig); // edited in the vim config dialog
    void syncKind();
    syncPreview();
  });
  void syncKind();
  syncPreview();

  renderPreview();
  updateStatus();

  // Edit mode is site-wide, so links in the preview simply go to the next page (its editor opens
  // there; edits are already saved). Links to a spot on THIS page do nothing in a preview.
  preview.addEventListener('click', (e) => {
    const href = (e.target as HTMLElement).closest('a')?.getAttribute('href');
    if (href?.startsWith('#') && parseRoute(href).id === id) e.preventDefault();
  });

  // ---- images and audio: file picker, drag and drop, paste
  const MAX_READ = 64 * 1024 * 1024; // don't even load something absurd into memory to reject it
  async function attachFiles(files: File[]) {
    const problems: string[] = [];
    const inserts: string[] = [];
    for (const f of files) {
      if (f.size > MAX_READ) { problems.push(`"${f.name}" is far too large to add.`); continue; }
      const bytes = new Uint8Array(await f.arrayBuffer());
      const check = checkMediaFile(f.name, bytes);
      if (!check.ok) { problems.push(check.message); continue; }
      const path = mediaPathFor(f.name, await fingerprint(bytes), check.ext);
      // Named by content, so the same file added twice (or already on the site) is one path.
      if (!host.hasLiveMedia(path)) await store.addMedia(path, new Blob([bytes as BlobPart], { type: mimeOf(path) }));
      inserts.push(markdownFor(path, f.name));
    }
    if (unmounted) return;
    notice.hidden = problems.length === 0;
    notice.replaceChildren(...problems.map((p) => Object.assign(document.createElement('span'), { textContent: p })));
    if (inserts.length) {
      surface.insertAtCursor(inserts.join('\n\n'));
      surface.focus();
    }
  }
  fileInput.addEventListener('change', () => {
    void attachFiles([...(fileInput.files ?? [])]);
    fileInput.value = ''; // so choosing the same file again still fires
  });
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  // Capture phase: the editor widgets would otherwise treat a dropped file as text.
  panes.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    panes.classList.add('dropping');
  }, true);
  panes.addEventListener('dragleave', (e) => {
    if (!panes.contains(e.relatedTarget as Node | null)) panes.classList.remove('dropping');
  }, true);
  panes.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    panes.classList.remove('dropping');
    void attachFiles([...e.dataTransfer!.files]);
  }, true);
  surfaceRoot.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length === 0) return; // ordinary text paste
    e.preventDefault();
    e.stopPropagation();
    void attachFiles(files);
  }, true);

  const flush = () => {
    if (saveTimer !== undefined) void commit();
  };
  const onHide = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', flush);

  root.querySelector('.editor-bar')!.addEventListener('click', async (e) => {
    const act = (e.target as HTMLElement).closest('button')?.dataset.act;
    if (act === 'attach') {
      fileInput.click();
    } else if (act === 'preview') {
      settings.set({ previewVisible: !settings.get().previewVisible });
    } else if (act === 'revert') {
      if (!store.get(id) && surface.getValue() === (basis ?? template)) return;
      if (!confirm('Throw away your changes to this page?')) return;
      cancelPending();
      await store.discard(id);
      surface.setValue(basis ?? template);
      renderPreview();
      updateStatus();
    } else if (act === 'delete') {
      if (id === 'index') return void alert('The home page cannot be deleted.');
      if (!confirm(basis === null ? 'Discard this new page?' : 'Mark this page for deletion?')) return;
      cancelPending();
      await store.save(id, basis, null);
      host.go(host.pageUrl(id)); // same address: re-renders, now as a page marked for deletion
    }
  });

  surface.focus();

  return () => {
    flush();
    unmounted = true;
    stopSettings();
    stopEmotes();
    completion?.destroy();
    surface.destroy();
    window.clearTimeout(previewTimer);
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('pagehide', flush);
  };
}
