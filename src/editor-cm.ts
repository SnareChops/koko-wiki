// Loaded on demand (dynamic import from editor.ts) only when "Vim keybindings" is on, so the
// CodeMirror and vim code is a separate file that other visitors never download.
import { EditorState } from '@codemirror/state';
import { EditorView, drawSelection, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { Language, defineLanguageFacet, syntaxHighlighting } from '@codemirror/language';
import { parser as markdownParser } from '@lezer/markdown';
import { classHighlighter } from '@lezer/highlight';
import { vim, Vim } from '@replit/codemirror-vim';
import type { SurfaceFactory } from './editor-surface.ts';
import { parseVimConfig } from './vim-config.ts';

// Markdown highlighting straight from the lezer parser. (@codemirror/lang-markdown would also pull in
// the HTML/CSS/JS language packages for embedded code, which this editor doesn't need.)
const markdownLanguage = new Language(defineLanguageFacet(), markdownParser, [], 'markdown');

const SAVE_EVENT = 'kokowiki-save';

// :w / :write saves now, like Ctrl+S. (defineEx is global to the vim emulation; the command finds
// its editor through the view it is given.)
Vim.defineEx('write', 'w', (cm) => {
  (cm.cm6 as EditorView).dom.dispatchEvent(new CustomEvent(SAVE_EVENT));
});

let appliedConfig: string | null = null;

/**
 * Applies the user's vim config (key mappings). The mappings live in the vim library's global
 * state, shared by every editor on the page, so this runs once per change: all earlier user
 * mappings are cleared first (the library's own defaults stay), then the config is replayed.
 */
export function setVimConfig(text: string): void {
  if (text === appliedConfig) return;
  appliedConfig = text;
  Vim.mapclear();
  for (const op of parseVimConfig(text).ops) {
    try {
      (op.noremap ? Vim.noremap : Vim.map)(op.lhs, op.rhs, op.ctx as string);
    } catch { /* a mapping the library refuses is skipped; the rest still apply */ }
  }
}

export const createVimSurface: SurfaceFactory = (parent, initial, hooks, options) => {
  let silent = false;
  const host = document.createElement('div');
  host.className = 'cm-host';
  parent.replaceChildren(host);

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: initial,
      extensions: [
        vim(), // must come before the other keymaps
        drawSelection(), // vim hides the native selection and relies on this layer to show it
        history(),
        keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => (hooks.onSave(), true) }, ...defaultKeymap, ...historyKeymap]),
        ...(options?.plain ? [] : [markdownLanguage, syntaxHighlighting(classHighlighter)]), // tok-* classes, coloured by the page theme in style.css
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': 'Markdown source', spellcheck: 'true' }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !silent) hooks.onChange();
        }),
      ],
    }),
  });
  view.dom.addEventListener(SAVE_EVENT, () => hooks.onSave());

  return {
    getValue: () => view.state.doc.toString(),
    setValue(text) {
      silent = true;
      try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); } finally { silent = false; }
    },
    getCursor: () => view.state.selection.main.head,
    insertAtCursor(text) {
      const at = view.state.selection.main.head; // not replaceSelection: in vim's normal mode the "selection" is the character under the cursor
      view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
    },
    replaceRange(from, to, text) {
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
    },
    caretRect() {
      const c = view.coordsAtPos(view.state.selection.main.head);
      return c ? { left: c.left, top: c.top, bottom: c.bottom } : null;
    },
    setCursor: (n) => view.dispatch({ selection: { anchor: Math.max(0, Math.min(n, view.state.doc.length)) } }),
    hasFocus: () => view.hasFocus,
    focus: () => view.focus(),
    destroy() {
      view.destroy();
      host.remove();
    },
  };
};
