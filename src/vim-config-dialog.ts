import type { SettingsStore } from './settings.ts';
import { createTextareaSurface, type EditorSurface, type SurfaceHooks } from './editor-surface.ts';
import { parseVimConfig, SUPPORTED_COMMANDS } from './vim-config.ts';

/**
 * The "Edit vim config" dialog: the config text is edited with the vim editor itself. `:w` and
 * Ctrl+S save, like in the page editor. Saving writes it to the settings (so it is remembered by
 * the browser) and the open editors pick it up straight away. Lines that cannot be applied are
 * listed and skipped.
 */
export function openVimConfigDialog(settings: SettingsStore): void {
  const dlg = document.createElement('dialog');
  dlg.className = 'vimconfig';
  dlg.setAttribute('aria-label', 'Vim config');
  dlg.innerHTML = `
    <div class="changes-head"><h2>Vim config</h2><button type="button" data-act="close" aria-label="Close">×</button></div>
    <div class="changes-body">
      <p class="vc-hint">Key mappings, one per line, applied whenever the vim editor opens. Save with <code>:w</code> or Ctrl+S.
        Lines starting with <code>"</code> are comments.</p>
      <details class="vc-help"><summary>What can go here?</summary>
        <p>Supported: <code>${SUPPORTED_COMMANDS}</code>, and <code>let mapleader = "gl"</code> for <code>&lt;Leader&gt;</code> (default <code>\</code>; a single built-in key like <code>,</code> or Space will not work). Other lines (such as <code>set</code>) are reported and skipped.</p>
        <pre>" jk leaves insert mode
inoremap jk &lt;Esc&gt;
let mapleader = "gl"
nnoremap &lt;Leader&gt;w :w&lt;CR&gt;
nnoremap Y y$</pre>
      </details>
      <div class="vc-surface"></div>
      <ul class="vc-errors" role="status" aria-live="polite"></ul>
    </div>
    <div class="changes-foot">
      <button type="button" class="primary" data-act="save">Save</button>
      <button type="button" data-act="close">Cancel</button>
      <span class="vc-status" role="status"></span>
    </div>`;
  document.body.append(dlg);

  const surfaceRoot = dlg.querySelector<HTMLElement>('.vc-surface')!;
  const errorsEl = dlg.querySelector<HTMLElement>('.vc-errors')!;
  const statusEl = dlg.querySelector<HTMLElement>('.vc-status')!;
  let saved = settings.get().vimConfig;
  let surface: EditorSurface | null = null;
  let errTimer: number | undefined;
  let closed = false;

  const showErrors = () => {
    const { errors } = parseVimConfig(surface?.getValue() ?? saved);
    errorsEl.replaceChildren(...errors.map((e) => {
      const li = document.createElement('li');
      li.className = e.severity;
      li.textContent = `${e.severity === 'warning' ? 'Warning, l' : 'L'}ine ${e.line}: ${e.message}`; // textContent: the config is user text
      return li;
    }));
    return errors.filter((e) => e.severity === 'error').length;
  };
  const isDirty = () => surface !== null && surface.getValue() !== saved;
  const close = (force = false) => {
    if (closed) return;
    if (!force && isDirty() && !confirm('Discard your changes to the vim config?')) return;
    closed = true;
    window.clearTimeout(errTimer);
    surface?.destroy();
    dlg.close();
    dlg.remove();
  };
  const save = () => {
    if (!surface) return;
    saved = surface.getValue();
    settings.set({ vimConfig: saved });
    const bad = showErrors();
    if (bad === 0 && errorsEl.children.length === 0) {
      // Not synchronously: `:w` calls this from inside the vim library's command handler, which
      // still touches the editor after we return, so it must not be destroyed underneath it.
      window.setTimeout(() => close(true), 0);
      return;
    } // warnings keep the dialog open so they are seen
    if (bad === 0) {
      statusEl.textContent = 'Saved.';
      return;
    }
    statusEl.textContent = `Saved. ${bad} line${bad === 1 ? ' was' : 's were'} ignored.`;
  };

  const hooks: SurfaceHooks = {
    onChange() {
      statusEl.textContent = '';
      window.clearTimeout(errTimer);
      errTimer = window.setTimeout(showErrors, 250);
    },
    onSave: save,
  };

  dlg.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest('button')?.dataset.act;
    if (act === 'save') save();
    else if (act === 'close') close();
  });
  // Esc: ask before throwing away unsaved edits.
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });

  dlg.showModal();
  surfaceRoot.textContent = 'Loading the vim editor…';
  void (async () => {
    let factory = createTextareaSurface;
    try {
      const cm = await import('./editor-cm.ts');
      factory = cm.createVimSurface;
    } catch {
      statusEl.textContent = 'Could not load the vim editor (offline?). Editing as plain text.';
    }
    if (closed) return;
    surface = factory(surfaceRoot, saved, hooks, { plain: true });
    showErrors();
    surface.focus();
  })();
}
