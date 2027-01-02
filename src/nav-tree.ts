// The sidebar as a tree that mirrors the folders under content/. Pure.

import { defaultTitle } from './page-info.ts';
import type { Order } from './order.ts';

export interface TreePage {
  id: string;
  name: string;
}

export interface TreeNode<P extends TreePage> {
  /** Last path segment: "koko" for "guides/koko". */
  name: string;
  /** Full path: "guides/koko". The page's id if it has one. */
  path: string;
  /** The page at exactly this path, if there is one (a folder can have a page of the same name: its landing page). */
  page?: P;
  children: TreeNode<P>[];
}

export const labelOf = (n: TreeNode<TreePage>): string => n.page?.name ?? defaultTitle(n.name);

/**
 * Folders first, then pages, each A-Z; the home page ("index") always on top. An `order` (see order.ts)
 * puts the entries it lists first, in its order; the rest follow in the usual way.
 */
export function buildTree<P extends TreePage>(pages: Iterable<P>, order: Order = {}): TreeNode<P>[] {
  const roots: TreeNode<P>[] = [];
  const byPath = new Map<string, TreeNode<P>>();
  const node = (path: string): TreeNode<P> => {
    let n = byPath.get(path);
    if (n) return n;
    const at = path.lastIndexOf('/');
    n = { name: path.slice(at + 1), path, children: [] };
    byPath.set(path, n);
    (at < 0 ? roots : node(path.slice(0, at)).children).push(n);
    return n;
  };
  for (const p of pages) node(p.id).page = p;
  const usual = (a: TreeNode<P>, b: TreeNode<P>) =>
    Number(b.children.length > 0) - Number(a.children.length > 0) ||
    labelOf(a).localeCompare(labelOf(b), undefined, { sensitivity: 'base', numeric: true });
  const sortAll = (list: TreeNode<P>[], folder: string) => {
    const listed = new Map<string, number>((order[folder] ?? []).map((name, i) => [name, i]));
    list.sort((a, b) =>
      (a.path === 'index' ? -1 : b.path === 'index' ? 1 : 0) ||
      (listed.get(a.name) ?? Infinity) - (listed.get(b.name) ?? Infinity) || // Infinity - Infinity is NaN: falls through
      usual(a, b));
    list.forEach((n) => sortAll(n.children, n.path));
  };
  sortAll(roots, '');
  return roots;
}

/** The folders a page sits in: "a/b/c" -> ["a", "a/b"]. */
export function foldersOf(id: string): string[] {
  const parts = id.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}
