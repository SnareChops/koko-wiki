// Suggestions while typing in the page editor. Pure: what is being typed, and what to offer.
//
//   [[Get      -> pages, by name         inserts  [[Getting started]]
//   ![intro    -> images and audio       inserts  ![intro](/media/intro-1a2b3c4d.png)
//   :KEK       -> emotes (2+ letters)    inserts  KEKW   (the ":" only opens the list; an emote is just a word)
import { buildNameIndex, resolveName, type NamedPage } from './names.ts';
import { emoteUrl, type Emote } from './emotes.ts';
import { mediaKindOf } from './media.ts';

export type TriggerKind = 'page' | 'media' | 'emote';

export interface Trigger {
  kind: TriggerKind;
  /** The text from `from` to `to` (the cursor) is what the chosen suggestion replaces. */
  from: number;
  to: number;
  /** What has been typed after the trigger characters. */
  query: string;
}

const MAX_LOOKBACK = 200;

/** What the user is in the middle of typing at the cursor, or null. Never fires inside code. */
export function findTrigger(text: string, cursor: number): Trigger | null {
  const lineStart = text.lastIndexOf('\n', cursor - 1) + 1;
  const before = text.slice(Math.max(lineStart, cursor - MAX_LOOKBACK), cursor);
  const base = cursor - before.length;

  if ((before.match(/`/g)?.length ?? 0) % 2 === 1) return null; // inside an inline code span
  const fences = text.slice(0, lineStart).match(/^[ \t]*```/gm)?.length ?? 0;
  if (fences % 2 === 1 || /^[ \t]*```/.test(text.slice(lineStart, cursor))) return null; // inside a fenced block

  // An abandoned "[[" or "![" earlier on the line must not hide what is being typed now:
  // of the things that could be open at the cursor, the one that started last wins.
  const found: Trigger[] = [];
  for (const [kind, re] of [
    ['page', /\[\[([^\[\]|\n]*)$/],
    ['media', /!\[([^\[\]\n]*)$/],
    // a ":" that starts a word (like chat clients), then 2+ characters of the emote's name
    ['emote', /(?<![^\s(*"']):([^\s`]{2,40})$/],
  ] as const) {
    const m = re.exec(before);
    if (m) found.push({ kind, from: base + m.index, to: cursor, query: m[1] });
  }
  return found.sort((a, b) => b.from - a.from)[0] ?? null;
}

export interface Candidate {
  kind: 'page' | 'image' | 'audio' | 'emote';
  label: string;
  /** Smaller text beside it: a page's path, a file's path. */
  detail: string;
  /** What replaces the typed text. */
  insert: string;
  /** The emote's picture. */
  picture?: string;
  /** The file's repository path (to show a thumbnail). */
  path?: string;
}

/**
 * Best matches first: exact, then starts-with, then a word starts with it, then contains it.
 * Case is ignored. Ties go to the shorter text, then alphabetical. An empty query lists everything.
 */
export function rank<T>(items: T[], query: string, texts: (item: T) => string[], limit: number): T[] {
  const q = query.trim().toLowerCase();
  const scored: { item: T; score: number; len: number; key: string }[] = [];
  for (const item of items) {
    let best = Infinity;
    let len = 0;
    let key = '';
    for (const t of texts(item)) {
      const s = t.toLowerCase();
      const at = q === '' ? 0 : s.indexOf(q);
      let score = Infinity;
      if (q === '') score = 4;
      else if (s === q) score = 0;
      else if (at === 0) score = 1;
      else if (at > 0 && /[\s\-_/.]/.test(s[at - 1])) score = 2;
      else if (at > 0) score = 3;
      if (score < best) { best = score; len = q === '' ? 0 : s.length; key = s; } // no query: plain alphabetical
    }
    if (best !== Infinity) scored.push({ item, score: best, len, key });
  }
  scored.sort((a, b) => a.score - b.score || a.len - b.len || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return scored.slice(0, limit).map((s) => s.item);
}

/** "media/intro-theme-1a2b3c4d.mp3" -> "intro theme" */
export function mediaLabel(path: string): string {
  const file = path.split('/').pop() ?? path;
  return file.replace(/\.[^.]*$/, '').replace(/-[0-9a-f]{8}$/, '').replace(/[-_]+/g, ' ').replace(/[\[\]]/g, '').trim() || 'media';
}

export interface Sources {
  pages(): NamedPage[];
  mediaPaths(): string[];
  emotes(): Emote[];
}

export function candidatesFor(t: Trigger, src: Sources, limit = 8): Candidate[] {
  if (t.kind === 'emote') {
    return rank(src.emotes(), t.query, (e) => [e.name], limit).map((e) => ({
      kind: 'emote', label: e.name, detail: e.animated ? 'animated' : '', insert: e.name, picture: emoteUrl(e),
    }));
  }
  if (t.kind === 'media') {
    return rank(src.mediaPaths(), t.query, (p) => [mediaLabel(p), p], limit).map((p) => {
      const label = mediaLabel(p);
      return { kind: mediaKindOf(p) === 'audio' ? 'audio' : 'image', label, detail: p, insert: `![${label}](/${p})`, path: p } as Candidate;
    });
  }
  const pages = src.pages();
  const index = buildNameIndex(pages);
  return rank(pages, t.query, (p) => [p.title, p.id], limit).map((p) => {
    // The title is what people read; the path is used when the title can't be typed in [[ ]] or is shared by several pages.
    const r = resolveName(index, p.title);
    const byTitle = r.status === 'found' && r.id === p.id && !/[\[\]|]/.test(p.title);
    return { kind: 'page', label: p.title, detail: p.id, insert: `[[${byTitle ? p.title : p.id}]]` };
  });
}

/** The replacement to make for a chosen suggestion: swallows the "]]" already typed after the cursor, if any. */
export function applyCandidate(text: string, t: Trigger, c: Candidate): { from: number; to: number; text: string } {
  let to = t.to;
  if (t.kind === 'page' && text.startsWith(']]', to)) to += 2;
  // An emote only counts as one when it is a word of its own, so follow it with a space (as chat clients do)
  // unless something already separates it from what comes next.
  const next = text[to];
  const space = t.kind === 'emote' && (next === undefined || !/[\s.,;:!?)\]"']/.test(next)) ? ' ' : '';
  return { from: t.from, to, text: c.insert + space };
}
