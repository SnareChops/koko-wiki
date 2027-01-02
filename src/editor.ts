import { renderMarkdown } from './render.ts';
import { defaultTitle, pageName } from './page-info.ts';
import { askPageOp } from './page-op-dialog.ts';
import { askTimestamp } from './timestamp-dialog.ts';
import { TAGS, findTag, tagChip } from './tags.ts';
import { tagOf, withTag } from './frontmatter.ts';
import { planMove, planRename, type PageEdit, type PageOpsEnv } from './page-ops.ts';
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
  /** What renaming and moving pages needs to know about the site (see page-ops.ts). */
  pageOps: PageOpsEnv;
  /** Every image/audio path that can be used (the site's and the user's unsubmitted files). */
  mediaPaths(): string[];
  pageUrl(id: string): string;
  /** A page was renamed or moved: lets the menu order follow it. Call after the drafts are saved. */
  renamed(oldId: string, newId: string): Promise<void>;
  go(url: string): void;
  /** Turns edit mode on and shows this page in the editor. */
  edit(id: string): void;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "The page will be ... Links in 2 other pages will be updated: a, b." for the rename/move dialogs. */
function describeEdits(edits: PageEdit[], lead: string): string {
  if (edits.length === 0) return `${lead} No other page needs changing.`;
  const shown = edits.slice(0, 6).map((e) => e.id).join(', ');
  const more = edits.length > 6 ? ` and ${edits.length - 6} more` : '';
  return `${lead} Links in ${edits.length} other page${edits.length === 1 ? '' : 's'} will be updated: ${shown}${more}.`;
}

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
        <button type="button" data-act="timestamp" title="Insert a date and time that shows in each reader's own time zone">Timestamp…</button>
        <input type="file" class="file-input" multiple accept="${MEDIA_ACCEPT}" hidden aria-label="Choose images or audio to add">
        <button type="button" data-act="preview" aria-controls="editor-preview"></button>
        <label class="tag-pick" title="Mark the page, e.g. as needing an update. Shown at the top right of the page."><span>Tag</span>
          <select class="tag-select" aria-label="Page tag"></select></label>
        <button type="button" data-act="rename" title="Change this page's name (its file name); links to it are updated">Rename…</button>
        <button type="button" data-act="move" title="Put this page in another folder; links to it are updated">Move…</button>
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
    syncTag();
    if (preview.hidden) return; // collapsed: rendered again when it is shown
    const text = surface.getValue();
    const chip = tagChip(findTag(tagOf(text)));
    preview.innerHTML = (chip ? `<div class="page-actions">${chip}</div>` : '') +
      renderMarkdown(text, id, { preview: true, media: host.media, names: host.names, emotes: host.emoteTable() });
  };
  // The tag is the `tag:` line at the top of the page text; the menu and the text always agree.
  const tagSelect = root.querySelector<HTMLSelectElement>('.tag-select')!;
  const syncTag = () => {
    const current = tagOf(surface.getValue());
    const known = current === null || findTag(current) !== null;
    tagSelect.innerHTML = '<option value="">None</option>' + TAGS.map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('') +
      (known ? '' : `<option value="${esc(current!)}">Unknown: ${esc(current!)}</option>`);
    tagSelect.value = current ?? '';
  };
  tagSelect.addEventListener('change', () => {
    const text = surface.getValue();
    const next = withTag(text, tagSelect.value || null);
    if (next === text) return;
    let p = 0; // change only what differs, so the rest of the text (and an undo history) is left alone
    while (p < text.length && p < next.length && text[p] === next[p]) p++;
    let s = 0;
    while (s < text.length - p && s < next.length - p && text[text.length - 1 - s] === next[next.length - 1 - s]) s++;
    surface.replaceRange(p, text.length - s, next.slice(p, next.length - s));
    surface.focus();
  });
  const updateStatus = () => {
    const d = store.get(id);
    status.textContent = d
      ? store.persistent ? 'Change saved on this device' : 'Change kept in memory only (will be lost on reload)'
      : basis === null ? 'New page: type something to start it' : 'No changes';
  };
  let moved = false; // set once this page has been moved away: its editor must not save anything any more
  const commit = async () => {
    if (moved) return;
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
      syncTag();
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
  syncTag();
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
    } else if (act === 'timestamp') {
      const tag = await askTimestamp();
      if (tag === null || unmounted) return;
      surface.insertAtCursor(tag);
      surface.focus();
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
    } else if (act === 'rename' || act === 'move') {
      if (id === 'index') return void alert('The home page cannot be renamed or moved.');
      if (store.getPending(id)) return void alert('This page has changes that are waiting in a pull request. Do this after that has been merged.');
      await commit(); // the page list must know this page's current text first
      const folder = id.split('/').slice(0, -1).join('/');
      const answer = act === 'rename'
        ? await askPageOp({
          heading: 'Rename page',
          label: 'New name',
          initial: pageName(id),
          confirm: 'Rename',
          help: `A page's name is its file name (${id.split('/').pop()}.md). Links to it by name, like [[${pageName(id)}]], are changed to the new name. The "# heading" inside the page is left as it is.`,
          plan: (value) => planRename(host.pageOps, id, value),
          describe: (op) => describeEdits(op.edits, `The page will be called "${pageName(op.newId)}" (file ${op.newId}.md).`),
        })
        : await askPageOp({
          heading: 'Move page',
          label: 'New folder',
          initial: folder,
          confirm: 'Move',
          help: 'Folders use lowercase letters, digits, "-" and "_", with "/" for sub-folders (like guides/advanced). Leave it empty for the top level. The name stays the same, so links by name keep working; links by path are updated.',
          plan: (value) => planMove(host.pageOps, id, value),
          describe: (op) => describeEdits(op.edits, `The page will be at "${op.newId}", and its old address will no longer exist.`),
        });
      if (!answer) return;
      const target = answer.plan.newId;
      cancelPending();
      moved = true; // nothing may write this page's old text back
      const text = answer.plan.self(surface.getValue());
      await store.save(target, null, text);
      if (basis === null) await store.discard(id); // it was only ever a draft: no file to delete
      else await store.save(id, basis, null);
      for (const e of answer.plan.edits) await store.save(e.id, e.basis, e.text);
      await host.renamed(id, target);
      host.go(host.pageUrl(target));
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
