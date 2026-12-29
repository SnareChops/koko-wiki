// Renaming and moving pages. A page's NAME is its file name (see pageName), so:
//
//   RENAME  changes the file name:          guides/getting-started -> guides/welcome
//   MOVE    changes the folder, not the name: guides/getting-started -> help/getting-started
//
// Either way the file's path changes, so links by path are re-written ([text](../other/page), media
// references, [[path/form]] names). A rename also changes the name, so links BY NAME ([[Getting started]])
// are re-written to the new name; after a move they keep working untouched.
//
// Both return the other pages that must change too, so that everything goes out as one pull request.
// Pure: the app supplies the page list and a way to read pages (see PageOpsEnv).

import { buildNameIndex, normalizeName, resolveName, type NamedPage } from './names.ts';
import { extractPageLinks, relinkPage, rewriteWikiLinks } from './page-links.ts';
import { pageName, slugify, validatePageId } from './page-info.ts';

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
  /** Where the page ends up. */
  newId: string;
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

/**
 * Gives page `oldId` the path `newId`: re-writes the page's own relative links, links to it by path
 * in other pages, and (if the name changes) links to it by name.
 */
async function relocate(env: PageOpsEnv, oldId: string, newId: string): Promise<PlanResult> {
  if (oldId === 'index') return { error: 'The home page cannot be renamed or moved.' };
  const bad = validatePageId(newId);
  if (bad) return { error: bad };
  if (newId === oldId) return { error: 'That is already its name and place.' };
  if (env.taken(newId)) return { error: `There is already a page at "${newId}".` };

  const oldKey = normalizeName(pageName(oldId));
  const newName = pageName(newId);
  const newKey = normalizeName(newName);
  const renamed = oldKey !== newKey;
  const others = env.pages().filter((p) => p.id !== oldId);
  if (renamed && others.some((p) => normalizeName(p.name) === newKey)) {
    return { error: `Another page is already called "${newName}", so [[${newName}]] could not tell them apart.` };
  }

  const index = buildNameIndex(env.pages()); // as it is now, before the change
  const idKey = normalizeName(oldId);
  /** [[Old name]] written for this page, where nobody else shares the name. */
  const byName = (name: string) => {
    const key = normalizeName(name);
    const same = index.names.get(key);
    return renamed && key === oldKey && same?.length === 1 && same[0] === oldId;
  };
  /** [[old/path]] names that find the page by its path (not by a name that happens to look the same). */
  const byPath = (name: string) => {
    const key = normalizeName(name);
    if (key !== idKey || key === oldKey) return false;
    const r = resolveName(index, name);
    return r.status === 'found' && r.id === oldId;
  };
  const retarget = (id: string) => (id === oldId ? newId : id);
  const names = (name: string) => (byName(name) ? newName : byPath(name) ? newId : null);
  const fix = (id: string, text: string) => rewriteWikiLinks(relinkPage(text, id, id, retarget), names);

  const edits = await rewriteOthers(env, oldId, (h) => h.pages.includes(oldId) || h.names.some((n) => names(n) !== null), fix);
  const self = (text: string) => rewriteWikiLinks(relinkPage(text, oldId, newId, retarget), names);
  return { ok: { newId, edits, self } };
}

const dirOf = (id: string) => id.split('/').slice(0, -1).join('/');
const fileOf = (id: string) => id.split('/').pop()!;
const join = (dir: string, file: string) => (dir === '' ? file : `${dir}/${file}`);

/** Why `input` can't be a new name for a page, or null. */
export function validateName(input: string): string | null {
  if (input.trim() === '') return 'The name is empty.';
  if (input.includes('/')) return 'A name cannot contain "/". To put the page in another folder, use Move.';
  return null;
}

/**
 * Renames page `id`: its file gets the name typed (as "Getting started" or "getting-started"), staying in its
 * folder. Links by name and by path are re-written; the "# heading" inside the page is left as it is.
 */
export async function planRename(env: PageOpsEnv, id: string, input: string): Promise<PlanResult> {
  const bad = validateName(input);
  if (bad) return { error: bad };
  return relocate(env, id, join(dirOf(id), slugify(input)));
}

/**
 * Moves page `id` to the folder typed ("" = the top level), keeping its file name. Links by name keep
 * working as they are; links by path are re-written.
 */
export async function planMove(env: PageOpsEnv, id: string, folder: string): Promise<PlanResult> {
  return relocate(env, id, join(slugify(folder), fileOf(id)));
}

/** What the build records for a page (see Manifest.links): its [[names]] and the pages its links reach. */
export function linkHint(id: string, text: string, names: string[]): LinkHint {
  return { names: [...new Set(names)], pages: extractPageLinks(text, id) };
}
