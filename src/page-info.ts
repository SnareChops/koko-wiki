// Helpers shared by the build script (indexing) and the browser (drafts, search overlay).

import { stripFrontmatter, tagOf } from './frontmatter.ts';

/** First path segments that collide with generated/static directories. */
const RESERVED_ROOTS = new Set(['wiki', 'assets']);
const SEGMENT_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

/** Returns an error message if `id` can't be a page id, otherwise null. */
export function validatePageId(id: string): string | null {
  if (id === '') return 'Page name is empty.';
  if (id.length > 120) return 'Page name is too long.';
  const segments = id.split('/');
  if (!segments.every((s) => SEGMENT_RE.test(s))) {
    return 'Use lowercase letters, digits, "-" and "_", with "/" for folders.';
  }
  if (RESERVED_ROOTS.has(segments[0])) return `"${segments[0]}" is a reserved name.`;
  return null;
}

/** Turns free-form input ("My New Page/") into a candidate id ("my-new-page"). */
export function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

/**
 * A page's NAME is its file name, shown with spaces and a capital: "guides/getting-started" is called
 * "Getting started". It is what the sidebar and search results show and what [[links]] use. The
 * "# heading" inside the article is just article text and may say something else.
 */
export function pageName(id: string): string {
  return id === 'index' ? 'Home' : defaultTitle(id);
}

export function defaultTitle(id: string): string {
  const last = id.split('/').pop() ?? id;
  const words = last.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * What to search for when a page address matches nothing: the name at the end of the address, as
 * words ("guides/getting-started" -> "getting started"). If that is empty, the folders' names.
 */
export function searchTermsForId(id: string): string {
  const words = (s: string) => s.replace(/\.md$/i, '').replace(/[\0-\x1f]/g, ' ').replace(/[-_+.]+/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = id.split('/').filter((s) => s !== '');
  return words(parts[parts.length - 1] ?? '') || words(parts.join(' '));
}

/** Crude plain-text extraction, for indexing only. Display goes through the real parser. */
export function plainText(md: string): string {
  return stripFrontmatter(md)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<t:\d{1,12}(?::[a-zA-Z])?>/g, ' ') // timestamps are moments, not words
    .replace(/<every:[^<>\n]{1,80}>/g, ' ') // so are schedules
    .replace(/!\[([^\]]*)\](?:\{[^}]*\})?\((?:[^()]|\([^()]*\))*\)/g, ' $1 ') // image/audio: keep the description
    .replace(/\[\[([^\[\]\n|]*)\|([^\[\]\n]*)\]\]/g, '$2') // [[Page|label]]: the label
    .replace(/\[\[([^\[\]\n]*)\]\]/g, '$1') // [[Page]]
    .replace(/\[([^\]]*)\](?:\{[^}]*\})?\([^)]*\)/g, '$1')
    .replace(/(^#{1,6}|^[ \t]*[-*>]|\*{1,2})\{[^}]*\}/gm, '$1') // {attrs} after a marker
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface PageDoc {
  id: string;
  /** The page's name: see pageName(). */
  name: string;
  /** The page's tag (`tag:` in its settings block), if it has one. */
  tag: string | null;
  headings: string;
  text: string;
  excerpt: string;
}

export function makeDoc(id: string, md: string): PageDoc {
  const headingLines = [...md.matchAll(/^(#{1,6})(?:\{[^}]*\})?[ \t]+(.+)$/gm)];
  const text = plainText(md);
  return {
    id,
    name: pageName(id),
    tag: tagOf(md),
    headings: headingLines.map((m) => m[2]).join(' '),
    text,
    excerpt: text.slice(0, 160),
  };
}
