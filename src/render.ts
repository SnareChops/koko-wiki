// The only file that turns markdown into DOM-bound HTML.
// parser.ts is the wiki's own markdown parser and already escapes raw HTML and restricts
// attributes/URLs; DOMPurify is a second layer here, because merged community edits are
// semi-trusted input. After sanitizing, internal links are pointed at hash routes.
import DOMPurify from 'dompurify';
import { parse } from './parser.ts';
import { resolveLink, routeHash } from './route.ts';
import type { NameResolution } from './names.ts';
import { emoteUrl, splitEmoteText, type EmoteTable } from './emotes.ts';
import { formatTimestamp, fullTimestamp, isTimestampStyle } from './timestamps.ts';
import { parseSchedule, viewSchedule } from './schedule.ts';
import { mediaKindOf, resolveMediaRef } from './media.ts';

export interface RenderOptions {
  /** In the editor's preview, internal links are inert and external ones open in a new tab. */
  preview?: boolean;
  /**
   * Where a media file (repository path like "media/a.png") can be loaded from: the site's own
   * copy, or a local blob for a file that is only in the user's drafts. null = no such file, which
   * shows a "not found" placeholder instead of a broken image.
   */
  media?: (path: string) => string | null;
  /** Which page a [[name]] means (from the names of the site's pages and the user's drafts). */
  names?: (name: string) => NameResolution;
  /** The channel's emotes. Any word of plain text that is exactly an emote's name is drawn as its picture. */
  emotes?: EmoteTable | null;
}

export function renderMarkdown(src: string, pageId: string, opts: RenderOptions = {}): string {
  const tpl = document.createElement('template');
  tpl.innerHTML = DOMPurify.sanitize(parse(src));
  for (const a of tpl.content.querySelectorAll('a[href]')) {
    const route = resolveLink(a.getAttribute('href')!, pageId);
    if (route !== null) {
      a.setAttribute('href', route);
    } else if (opts.preview && /^(https?:)?\/\//i.test(a.getAttribute('href')!)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  }

  // [[Page name]]: found -> an ordinary internal link; otherwise a visible "broken link" note.
  for (const a of tpl.content.querySelectorAll<HTMLElement>('a[data-wikilink]')) {
    const name = a.getAttribute('data-wikilink')!;
    const r = opts.names?.(name) ?? ({ status: 'missing' } as NameResolution);
    a.removeAttribute('data-wikilink');
    if (r.status === 'found') {
      a.setAttribute('href', routeHash(r.id));
      a.classList.add('wikilink');
    } else {
      const note = document.createElement('span');
      note.className = 'wikilink-missing';
      note.title = r.status === 'ambiguous'
        ? `Several pages are called "${name}". Link by path instead, e.g. [[${r.ids[0]}]]`
        : `No page is named "${name}"`;
      note.textContent = a.textContent;
      a.replaceWith(note);
    }
  }

  for (const el of tpl.content.querySelectorAll<HTMLElement>('img[data-media], audio[data-media]')) {
    const isImage = el.tagName === 'IMG';
    const ref = el.getAttribute('data-media')!;
    const path = resolveMediaRef(ref, pageId);
    const url = path && mediaKindOf(path) === (isImage ? 'image' : 'audio') ? (opts.media?.(path) ?? null) : null;
    const label = el.getAttribute(isImage ? 'alt' : 'aria-label') || ref;
    // Only ever our own file (served from wiki/content/<path>) or a local blob: never an address a page supplied.
    if (url === null || !(url.startsWith('blob:') || url.endsWith(`wiki/content/${path}`))) {
      const note = document.createElement('span');
      note.className = 'media-missing';
      note.textContent = `[${isImage ? 'image' : 'audio'} not found: ${label}]`;
      el.replaceWith(note);
      continue;
    }
    el.removeAttribute('data-media');
    el.setAttribute('src', url);
    if (isImage) {
      el.setAttribute('loading', 'lazy');
      el.setAttribute('decoding', 'async');
    } else {
      el.setAttribute('controls', '');
      el.setAttribute('preload', 'none');
      const fallback = document.createElement('a'); // shown by browsers that can't play audio
      fallback.href = url;
      fallback.textContent = label;
      el.append(fallback);
    }
  }

  showTimestamps(tpl.content);
  showSchedules(tpl.content);
  if (opts.emotes && opts.emotes.size > 0) drawEmotes(tpl.content, opts.emotes);
  return tpl.innerHTML;
}

/**
 * Chat-client style emotes: every word of plain text that is exactly an emote's name becomes the
 * picture. Not inside code, and not in our own "not found" notes. Done last, on finished HTML, so it
 * only ever touches text a reader would see.
 */
function drawEmotes(root: DocumentFragment, table: EmoteTable): void {
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n.parentElement?.closest('code, pre, .media-missing, .wikilink-missing, [data-literal], time'))) nodes.push(n as Text);
  }
  for (const node of nodes) {
    const parts = splitEmoteText(node.data, table);
    if (parts.length === 1 && typeof parts[0] === 'string') continue;
    const frag = document.createDocumentFragment();
    for (const part of parts) {
      if (typeof part === 'string') { frag.append(part); continue; }
      const img = document.createElement('img');
      img.className = 'emote';
      img.src = emoteUrl(part, reduceMotion);
      img.alt = part.name;
      img.title = part.name;
      img.width = Math.max(1, Math.round(part.ratio * 32));
      img.height = 32;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer'; // 7TV learns that a picture was fetched, not which wiki page it was for
      frag.append(img);
    }
    node.replaceWith(frag);
  }
}

/** <time data-ts> from the parser -> the moment in this reader's time zone and language, full date on hover. */
export function showTimestamps(root: ParentNode, now = Date.now()): void {
  for (const t of root.querySelectorAll<HTMLElement>('time[data-ts]')) {
    const seconds = Number(t.getAttribute('data-ts'));
    const style = t.getAttribute('data-ts-style') ?? 'f';
    if (!isTimestampStyle(style)) continue;
    const text = formatTimestamp(seconds, style, now);
    if (text !== '') t.textContent = text;
    t.title = fullTimestamp(seconds);
  }
}

/** <time data-every> from the parser -> "Saturdays at 3:00 AM" in this reader's zone, the original schedule on hover. */
export function showSchedules(root: ParentNode, now = Date.now()): void {
  for (const t of root.querySelectorAll<HTMLElement>('time[data-every]')) {
    const schedule = parseSchedule(t.getAttribute('data-every') ?? '');
    if (schedule === null) continue;
    const view = viewSchedule(schedule, now);
    if (t.textContent !== view.text) t.textContent = view.text;
    t.title = view.title;
  }
}

/** "3 minutes ago" goes stale; call now and then on the page. Only touches the relative ones. */
export function refreshRelativeTimes(root: ParentNode, now = Date.now()): void {
  for (const t of root.querySelectorAll<HTMLElement>('time[data-ts-style="R"]')) {
    const text = formatTimestamp(Number(t.getAttribute('data-ts')), 'R', now);
    if (text !== '' && t.textContent !== text) t.textContent = text;
  }
}
