// The suggestion popup, shared by the plain editor and the vim editor (they differ only in the
// EditorSurface they supply). What to suggest is decided in completion.ts.
import { applyCandidate, candidatesFor, findTrigger, type Candidate, type Sources, type Trigger } from './completion.ts';
import type { EditorSurface } from './editor-surface.ts';

export interface CompletionHost extends Sources {
  /** Where a media file can be loaded from, for thumbnails. */
  media(path: string): string | null;
}

export interface Completion {
  /** Call after the text may have changed: opens, updates or closes the popup. */
  update(): void;
  close(): void;
  destroy(): void;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let counter = 0;

/**
 * `area` is the element holding the editor (keys are intercepted on it, in the capture phase, so the
 * editor never sees Enter/Tab/arrows while the popup is open). `getSurface` is a function because
 * the editor may be swapped between plain and vim while it is open.
 */
export function attachCompletion(area: HTMLElement, getSurface: () => EditorSurface, host: CompletionHost): Completion {
  const id = `completion-${++counter}`;
  const popup = document.createElement('div');
  popup.className = 'completion';
  popup.id = id;
  popup.setAttribute('role', 'listbox');
  popup.setAttribute('aria-label', 'Suggestions');
  popup.hidden = true;
  const live = document.createElement('div');
  live.className = 'sr-only';
  live.setAttribute('role', 'status');
  document.body.append(popup, live);

  let trigger: Trigger | null = null;
  let items: Candidate[] = [];
  let selected = 0;
  const firstChoice = (): number => Math.max(0, items.findIndex((c) => !c.hint));
  const hasChoice = (): boolean => items.some((c) => !c.hint); // only a hint showing: the keys stay the editor's

  const close = () => {
    if (popup.hidden && trigger === null) return;
    trigger = null;
    items = [];
    popup.hidden = true;
    popup.replaceChildren();
    live.textContent = '';
  };

  const row = (c: Candidate, i: number): string => {
    let visual = '';
    if (c.kind === 'emote') {
      visual = `<img class="emote" src="${esc(c.picture!)}" alt="" referrerpolicy="no-referrer">`;
    } else if (c.kind === 'image') {
      const src = host.media(c.path!);
      visual = src ? `<img class="thumb" src="${esc(src)}" alt="">` : '';
    } else if (c.kind === 'audio') {
      visual = '<span class="kind">audio</span>';
    }
    if (c.hint) return `<div role="option" aria-disabled="true" id="${id}-${i}" class="item hint"><span class="label">${esc(c.label)}</span><span class="detail">${esc(c.detail)}</span></div>`;
    return `<div role="option" id="${id}-${i}" class="item${i === selected ? ' sel' : ''}" aria-selected="${i === selected}" data-i="${i}">` +
      `${visual}<span class="label">${esc(c.label)}</span><span class="detail">${esc(c.detail)}</span></div>`;
  };

  const place = () => {
    const rect = getSurface().caretRect();
    if (!rect) return close();
    popup.style.left = '0px';
    popup.style.top = '0px';
    const w = popup.offsetWidth, h = popup.offsetHeight;
    const below = window.innerHeight - rect.bottom;
    const top = below < h + 8 && rect.top > h + 8 ? rect.top - h - 4 : rect.bottom + 4;
    popup.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - w - 4))}px`;
    popup.style.top = `${Math.max(4, top)}px`;
  };

  const render = () => {
    popup.innerHTML = items.map(row).join('');
    popup.hidden = false;
    popup.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    place();
    const n = items.filter((c) => !c.hint).length;
    live.textContent = n === 0 ? items[0]?.label ?? '' : `${n} suggestion${n === 1 ? '' : 's'}`;
  };

  const update = () => {
    const s = getSurface();
    const t = findTrigger(s.getValue(), s.getCursor());
    const found = t ? candidatesFor(t, host) : [];
    if (!t || found.length === 0) return close();
    const same = trigger && trigger.kind === t.kind && trigger.from === t.from && trigger.query === t.query;
    trigger = t;
    items = found;
    if (!same || items[selected]?.hint) selected = firstChoice();
    render();
  };

  const accept = (i = selected) => {
    const s = getSurface();
    const c = items[i];
    if (!trigger || !c || c.hint) return;
    const edit = applyCandidate(s.getValue(), trigger, c);
    close();
    s.replaceRange(edit.from, edit.to, edit.text);
    s.focus();
  };

  const move = (by: number) => {
    do selected = (selected + by + items.length) % items.length; while (items[selected]!.hint);
    render();
  };

  area.addEventListener('keydown', (e) => {
    if (popup.hidden || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!hasChoice()) { if (e.key === 'Escape') { close(); e.preventDefault(); e.stopPropagation(); } return; }
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) accept();
    else if (e.key === 'Escape') close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // The cursor moved without typing (arrow keys, clicking): the thing being typed may be gone.
  area.addEventListener('keyup', (e) => {
    if (!popup.hidden && !['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape', 'Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) update();
  });
  area.addEventListener('mouseup', () => { if (!popup.hidden) update(); });
  area.addEventListener('focusout', () => close());
  const onScroll = () => { if (!popup.hidden) place(); };
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll);

  popup.addEventListener('mousedown', (e) => e.preventDefault()); // keep the editor focused
  popup.addEventListener('click', (e) => {
    const i = (e.target as HTMLElement).closest<HTMLElement>('[data-i]')?.dataset.i;
    if (i !== undefined) accept(Number(i));
  });
  popup.addEventListener('mousemove', (e) => {
    const i = (e.target as HTMLElement).closest<HTMLElement>('[data-i]')?.dataset.i;
    if (i !== undefined && Number(i) !== selected) {
      popup.querySelector('.sel')?.classList.remove('sel');
      selected = Number(i);
      popup.querySelector(`[data-i="${i}"]`)?.classList.add('sel');
    }
  });

  return {
    update,
    close,
    destroy() {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      popup.remove();
      live.remove();
    },
  };
}
