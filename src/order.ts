// The order of the pages in the sidebar, kept in one small file in the content folder (content/order.json)
// so that reordering shows up in a pull request like any other edit. It is data only and is never shown
// as a page. Pure: the build, the browser and the submit step all share it.
//
//   {
//     "": ["index", "models", "streams"],      <- the top level: page and folder NAMES, in order
//     "wiki-internals": ["markdown"]           <- a folder, by its path
//   }
//
// A list only has to name what the editors arranged. Anything not named comes after the listed
// entries in the usual order (folders first, then A to Z), so new pages just work, and names that
// no longer exist are ignored (and dropped the next time a list is written).

/** folder path ("" = top level) -> the names inside it, in the order to show them. */
export type Order = Record<string, string[]>;

/** The file, relative to the content folder. */
export const ORDER_FILE = 'order.json';

/**
 * The drafts store keeps this file like a page, under an id no page can have (page ids never contain ":").
 * Everything that works on "pages" must skip it: see isOrderId.
 */
export const ORDER_DRAFT_ID = ':order';
export const isOrderId = (id: string): boolean => id === ORDER_DRAFT_ID;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What is wrong with this text as an order file, or null if it is fine. For the build, which fails on it. */
export function checkOrder(text: string): string | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return `not valid JSON (${(err as Error).message})`;
  }
  if (!isPlainObject(data)) return 'must be an object like {"": ["index"], "folder": ["a", "b"]}';
  for (const [folder, list] of Object.entries(data)) {
    if (!Array.isArray(list) || list.some((n) => typeof n !== 'string' || n === '' || n.includes('/'))) {
      return `"${folder}" must be a list of page or folder names (no "/")`;
    }
    if (folder.startsWith('/') || folder.endsWith('/')) return `"${folder}" is not a folder path`;
  }
  return null;
}

/** The order in a file's text, forgiving: anything unusable is left out (a hand edit must never break the menu). */
export function parseOrder(text: string | null | undefined): Order {
  if (!text) return {};
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return {};
  }
  const out: Order = {};
  if (!isPlainObject(data)) return out;
  for (const [folder, list] of Object.entries(data)) {
    if (!Array.isArray(list)) continue;
    const names = [...new Set(list.filter((n): n is string => typeof n === 'string' && n !== '' && !n.includes('/')))];
    if (names.length > 0) out[folder] = names;
  }
  return out;
}

/** Stable text for the file: folders sorted (top level first), one name per line, so diffs show just what moved. */
export function serializeOrder(order: Order): string {
  const sorted: Order = {};
  for (const folder of Object.keys(order).sort((a, b) => a.localeCompare(b))) {
    if (order[folder]!.length > 0) sorted[folder] = order[folder]!;
  }
  return JSON.stringify(sorted, null, 2) + '\n';
}

export const isEmptyOrder = (order: Order): boolean => Object.keys(order).length === 0;

/** The list for a folder (the top level is ""). */
export const listFor = (order: Order, folder: string): string[] => order[folder] ?? [];

/** Moves one entry of a list to another position. Out-of-range positions are clamped. */
export function moveWithin<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, item!);
  return out;
}

/** The same order with one folder's list replaced (an empty list removes it). */
export function withList(order: Order, folder: string, names: string[]): Order {
  const next: Order = { ...order };
  if (names.length === 0) delete next[folder];
  else next[folder] = names;
  return next;
}

/**
 * A page was renamed inside its folder: keep its place. (Moving to another folder needs nothing: the
 * old name is simply ignored from then on, and the page shows up at the end of its new folder.)
 * `stillThere` says whether something (a folder of the same name) still lives at the old path.
 */
export function renameInOrder(order: Order, oldId: string, newId: string, stillThere: boolean): Order {
  const at = oldId.lastIndexOf('/');
  const folder = at < 0 ? '' : oldId.slice(0, at);
  const newAt = newId.lastIndexOf('/');
  if ((newAt < 0 ? '' : newId.slice(0, newAt)) !== folder || stillThere) return order;
  const list = order[folder];
  const oldName = oldId.slice(at + 1);
  if (!list || !list.includes(oldName)) return order;
  const newName = newId.slice(newAt + 1);
  return withList(order, folder, [...new Set(list.map((n) => (n === oldName ? newName : n)))]);
}

const same = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((n, i) => n === b![i]);

/**
 * Three-way merge of two people's reorders. For each folder: if I did not touch its list, take whatever is
 * on the site now; if I did, mine wins. Never conflicts, and always yields valid JSON.
 * `base` is the file as I started from it, `theirs` the file on the site now (null = no file yet).
 */
export function mergeOrderText(base: string | null, mine: string, theirs: string | null): string {
  if (theirs === null) return mine;
  const b = parseOrder(base);
  const m = parseOrder(mine);
  const t = parseOrder(theirs);
  const out: Order = {};
  for (const folder of new Set([...Object.keys(b), ...Object.keys(m), ...Object.keys(t)])) {
    const list = same(m[folder], b[folder]) ? t[folder] : m[folder];
    if (list && list.length > 0) out[folder] = list;
  }
  return serializeOrder(out);
}
