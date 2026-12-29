// Renaming and moving pages. Two separate operations:
//
//   RENAME  changes a page's title. Links BY NAME to it ([[Old title]]) are re-written to the new title.
//   MOVE    changes a page's path (its place in the folders). Links by name keep working on their own;
//           what changes is links by path: [text](../other/page), media references, and [[path/form]] names.
//
// Both return the other pages that must change too, so that everything goes out as one pull request.
// Pure: the app supplies the page list and a way to read pages (see PageOpsEnv).

import { buildNameIndex, normalizeName, resolveName, type NamedPage } from './names.ts';
import { extractPageLinks, relinkPage, rewriteWikiLinks } from './page-links.ts';
import { setTitle, validatePageId } from './page-info.ts';

/** What the build recorded about one page's links (see Manifest.links). */
export interface LinkHint {
  /** The names written as [[...]] in it. */
  names: string[];
  /** The pages it links to with ordinary markdown links. */
  pages: string[];
}

export interface PageText {
  /** The text the user currently sees for the page (their draft, else the submitted text, else the site's). */
  text: string;
  /** What to record as the draft's starting point (see DraftStore.save). */
  basis: string | null;
}

export interface PageOpsEnv {
  /** Every page that exists for this user right now, deleted ones excluded. */
  pages(): NamedPage[];
  /** True if a page, draft or pending change already uses this id (including deleted ones). */
  taken(id: string): boolean;
  /** Where a page might link, without reading it. null = not known: the page has to be read. */
  hint(id: string): LinkHint | null;
  /** Reads a page. null = it does not exist. Rejects on network errors. */
  load(id: string): Promise<PageText | null>;
}

export interface PageEdit extends PageText {
  id: string;
}

export interface PageOp {
  /** The OTHER pages that change. */
  edits: PageEdit[];
  /** The same change for the page being renamed/moved itself, applied to its current text. */
  self(text: string): string;
}

export type PlanResult = { error: string } | { ok: PageOp };

async function rewriteOthers(
  env: PageOpsEnv,
  skip: string,
  mightLink: (h: LinkHint) => boolean,
  rewrite: (id: string, text: string) => string,
): Promise<PageEdit[]> {
  const edits: PageEdit[] = [];
  for (const p of env.pages()) {
    if (p.id === skip) continue;
    const hint = env.hint(p.id);
    if (hint && !mightLink(hint)) continue;
    const page = await env.load(p.id);
    if (!page) continue;
    const text = rewrite(p.id, page.text);
    if (text !== page.text) edits.push({ id: p.id, text, basis: page.basis });
  }
  return edits;
}

/** Why `title` can't be a page title, or null. */
export function validateTitle(title: string): string | null {
  if (title.trim() === '') return 'The title is empty.';
  if (title.length > 120) return 'The title is too long.';
  if (/[\[\]|\n\r]/.test(title)) return 'A title cannot contain [ ] | or line breaks (they would break [[links]]).';
  return null;
}

/**
 * Renames page `id` from `oldTitle` to `newTitle`. Every [[oldTitle]] / [[oldTitle|label]] that meant
 * this page becomes [[newTitle]] / [[newTitle|label]] (the label is kept). Links that reached the page by
 * its path, or that already pointed at some other page, are left alone.
 */
export async function planRename(env: PageOpsEnv, id: string, oldTitle: string, newTitle: string): Promise<PlanResult> {
  const bad = validateTitle(newTitle);
  if (bad) return { error: bad };
  const title = newTitle.trim();
  const oldKey = normalizeName(oldTitle);
  const newKey = normalizeName(title);
  const others = env.pages().filter((p) => p.id !== id);
  if (others.some((p) => normalizeName(p.title) === newKey)) return { error: `Another page is already called "${title}".` };
  if (newKey !== oldKey && others.some((p) => normalizeName(p.id) === newKey)) return { error: `"${title}" is the path of another page, so [[${title}]] would be ambiguous.` };

  const retitle = (text: string) => setTitle(text, title);
  if (newKey === oldKey) return { ok: { edits: [], self: retitle } }; // only the spelling changes: every link still works

  const index = buildNameIndex(env.pages()); // as it is now, before the rename
  const meansThisPage = (name: string) => {
    const key = normalizeName(name);
    const byTitle = index.titles.get(key);
    return key === oldKey && byTitle?.length === 1 && byTitle[0] === id;
  };
  const fix = (text: string) => rewriteWikiLinks(text, (name) => (meansThisPage(name) ? title : null));
  const edits = await rewriteOthers(env, id, (h) => h.names.some(meansThisPage), (_id, text) => fix(text));
  return { ok: { edits, self: (text) => fix(retitle(text)) } };
}

/**
 * Moves page `oldId` to `newId`. The page's own relative links are re-written so they still reach the
 * same places from the new folder, and links to it from other pages are pointed at the new path.
 */
export async function planMove(env: PageOpsEnv, oldId: string, newId: string): Promise<PlanResult> {
  if (oldId === 'index') return { error: 'The home page cannot be moved.' };
  const bad = validatePageId(newId);
  if (bad) return { error: bad };
  if (newId === 'index') return { error: '"index" is the home page.' };
  if (newId === oldId) return { error: 'That is where the page already is.' };
  if (env.taken(newId)) return { error: `There is already a page at "${newId}".` };

  const index = buildNameIndex(env.pages());
  const oldKey = normalizeName(oldId);
  // [[old/path]] names that find the page by its path (not by a title that happens to look the same).
  const byPath = (name: string) => {
    const key = normalizeName(name);
    if (key !== oldKey) return false;
    const r = resolveName(index, name);
    return r.status === 'found' && r.id === oldId && !(index.titles.get(key)?.length === 1);
  };
  const retarget = (id: string) => (id === oldId ? newId : id);
  const fix = (id: string, text: string) =>
    rewriteWikiLinks(relinkPage(text, id, id, retarget), (name) => (byPath(name) ? newId : null));

  const edits = await rewriteOthers(env, oldId, (h) => h.pages.includes(oldId) || h.names.some(byPath), fix);
  const self = (text: string) => rewriteWikiLinks(relinkPage(text, oldId, newId, retarget), (name) => (byPath(name) ? newId : null));
  return { ok: { edits, self } };
}

/** What the build records for a page (see Manifest.links): its [[names]] and the pages its links reach. */
export function linkHint(id: string, text: string, names: string[]): LinkHint {
  return { names: [...new Set(names)], pages: extractPageLinks(text, id) };
}
