// Helpers shared by the build script (indexing) and the browser (drafts, search overlay).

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

export function defaultTitle(id: string): string {
  const last = id.split('/').pop() ?? id;
  const words = last.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Crude plain-text extraction, for indexing only. Display goes through the real parser. */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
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
  title: string;
  headings: string;
  text: string;
  excerpt: string;
}

export function makeDoc(id: string, md: string): PageDoc {
  const headingLines = [...md.matchAll(/^(#{1,6})(?:\{[^}]*\})?[ \t]+(.+)$/gm)];
  const title = headingLines.find((m) => m[1].length === 1)?.[2].trim() ?? defaultTitle(id);
  const text = plainText(md);
  return {
    id,
    title,
    headings: headingLines.map((m) => m[2]).join(' '),
    text,
    excerpt: text.slice(0, 160),
  };
}
