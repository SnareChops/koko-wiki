/**
 * The text-editing widget inside the page editor. The default is a plain <textarea>; with "Vim
 * keybindings" on, editor-cm.ts supplies a CodeMirror one. The editor talks only to this
 * interface, so everything around it (autosave, preview, revert, ...) is the same for both.
 */
export interface SurfaceHooks {
  /** The user changed the text (never called for setValue). */
  onChange(): void;
  /** The user asked to save now (Ctrl/Cmd+S, or :w in vim). */
  onSave(): void;
}

export interface EditorSurface {
  getValue(): string;
  /** Replaces the text without calling onChange. */
  setValue(text: string): void;
  getCursor(): number;
  /** Inserts text at the cursor (without replacing a selection) and counts as a user edit (calls onChange). */
  insertAtCursor(text: string): void;
  /** Replaces the text between two offsets, puts the cursor after it, and counts as a user edit (calls onChange). */
  replaceRange(from: number, to: number, text: string): void;
  /** Where the cursor is on screen (viewport coordinates), for placing a popup; null if not visible. */
  caretRect(): { left: number; top: number; bottom: number } | null;
  setCursor(offset: number): void;
  hasFocus(): boolean;
  focus(): void;
  destroy(): void;
}

export interface SurfaceOptions {
  /** No markdown highlighting (for editing something that isn't markdown). */
  plain?: boolean;
}

export type SurfaceFactory = (parent: HTMLElement, initial: string, hooks: SurfaceHooks, options?: SurfaceOptions) => EditorSurface;

const MIRRORED = ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderLeftWidth',
  'borderRightWidth', 'borderBottomWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight',
  'textTransform', 'textIndent', 'tabSize', 'wordSpacing'] as const;

/** A textarea can't report where its cursor is, so lay the same text out in a hidden copy and measure that. */
function textareaCaretRect(ta: HTMLTextAreaElement, pos: number) {
  const cs = getComputedStyle(ta);
  const mirror = document.createElement('div');
  for (const p of MIRRORED) mirror.style[p as 'width'] = cs[p];
  Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', overflow: 'hidden' });
  mirror.textContent = ta.value.slice(0, pos);
  const marker = document.createElement('span');
  marker.textContent = ta.value.slice(pos) || '.'; // the rest of the text, so wrapping matches
  mirror.append(marker);
  document.body.append(mirror);
  const box = ta.getBoundingClientRect();
  const lineHeight = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
  const left = box.left + parseFloat(cs.borderLeftWidth) + marker.offsetLeft - ta.scrollLeft;
  const top = box.top + parseFloat(cs.borderTopWidth) + marker.offsetTop - ta.scrollTop;
  mirror.remove();
  if (top < box.top - lineHeight || top > box.bottom) return null; // scrolled out of view
  return { left, top, bottom: top + lineHeight };
}

export const createTextareaSurface: SurfaceFactory = (parent, initial, hooks) => {
  const ta = document.createElement('textarea');
  ta.setAttribute('aria-label', 'Markdown source');
  ta.spellcheck = true;
  ta.value = initial;
  parent.replaceChildren(ta);
  ta.addEventListener('input', () => hooks.onChange());
  ta.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      hooks.onSave();
    }
  });
  return {
    getValue: () => ta.value,
    setValue: (text) => { ta.value = text; },
    getCursor: () => ta.selectionStart,
    insertAtCursor(text) {
      const at = ta.selectionEnd;
      ta.setRangeText(text, at, at, 'end'); // does not fire an input event by itself
      hooks.onChange();
    },
    replaceRange(from, to, text) {
      ta.setRangeText(text, from, to, 'end');
      hooks.onChange();
    },
    caretRect: () => textareaCaretRect(ta, ta.selectionStart),
    setCursor: (n) => ta.setSelectionRange(n, n),
    hasFocus: () => document.activeElement === ta,
    focus: () => ta.focus({ preventScroll: true }),
    destroy: () => ta.remove(),
  };
};
