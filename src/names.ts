// Linking to pages by NAME: [[Getting started]], [[Getting started|read this first]].
// The name is the page's title (its first "# heading"), so a link survives the page being moved
// to another folder. Pure: the build uses it to warn about broken links, the browser to resolve
// them (from the titles already in the manifest, plus the user's drafts).

export interface NamedPage {
  id: string;
  title: string;
}

export type NameResolution =
  | { status: 'found'; id: string }
  | { status: 'ambiguous'; ids: string[] }
  | { status: 'missing' };

/** Case, spacing and "-"/"_" don't matter: [[search internals]] = [[Search_Internals]]. */
export function normalizeName(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
}

export interface NameIndex {
  /** normalized title -> ids of the pages with that title */
  titles: Map<string, string[]>;
  /** normalized page id ("guides/getting started") -> id */
  ids: Map<string, string>;
}

export function buildNameIndex(pages: Iterable<NamedPage>): NameIndex {
  const titles = new Map<string, string[]>();
  const ids = new Map<string, string>();
  for (const p of pages) {
    const key = normalizeName(p.title);
    if (key !== '') titles.set(key, [...(titles.get(key) ?? []), p.id]);
    ids.set(normalizeName(p.id), p.id);
  }
  return { titles, ids };
}

/**
 * A name matches a page title first. If no title matches, it may be a page's path
 * ([[guides/getting-started]]), which is also how to pick one of several pages that share a title.
 */
export function resolveName(index: NameIndex, name: string): NameResolution {
  const key = normalizeName(name);
  const byTitle = index.titles.get(key);
  if (byTitle?.length === 1) return { status: 'found', id: byTitle[0] };
  if (byTitle && byTitle.length > 1) {
    const byPath = index.ids.get(key); // a path that is also somebody's title: the path wins
    return byPath ? { status: 'found', id: byPath } : { status: 'ambiguous', ids: [...byTitle].sort() };
  }
  const byPath = index.ids.get(key);
  return byPath ? { status: 'found', id: byPath } : { status: 'missing' };
}

/** Pages whose title is shared with another page: [[Title]] can't tell them apart. */
export function duplicateTitles(pages: Iterable<NamedPage>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [key, ids] of buildNameIndex(pages).titles) if (ids.length > 1) out.set(key, ids.sort());
  return out;
}

/** The name and the text shown for the inside of a [[...]]. "A|B" shows B and links to A. */
export function splitWikiLink(inner: string): { name: string; label: string } {
  const bar = inner.indexOf('|');
  const name = (bar < 0 ? inner : inner.slice(0, bar)).trim();
  const label = bar < 0 ? '' : inner.slice(bar + 1).trim();
  return { name, label: label || name };
}

/** The names written as [[...]] in a page, ignoring code. For build-time checks. */
export function extractWikiLinks(markdown: string): string[] {
  const text = markdown.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  return [...text.matchAll(/\[\[([^\[\]\n]{1,200})\]\]/g)].map((m) => splitWikiLink(m[1]).name).filter((n) => n !== '');
}
