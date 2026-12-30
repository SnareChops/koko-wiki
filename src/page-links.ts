// Finding and rewriting the links inside a page's markdown text, for renaming and moving pages.
// Pure (no DOM), so the build can use it to record who links to whom and the browser to rewrite.
//
// Three kinds of reference are understood, the same ones the parser and renderer act on:
//   [[Page name]] / [[Page name|label]]   by name           (a rename changes these)
//   [label](other/page)                   by path, relative  (a move changes these)
//   ![alt](media/pic.png)                 a media file, relative to the page (a move changes these)
// Anything inside code (fenced or inline) is never touched.

import { resolveMediaRef } from './media.ts';
import { parseRoute, resolveLink } from './route.ts';

/** The text with every code span/block blanked out (same length, so offsets still match the original). */
export function maskCode(md: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  // Fenced blocks as the parser sees them: from a fence line to the matching one (or the end of the page)
  const fenced = md.replace(/^[ \t]{0,3}(`{3,})[^\n`]*\n(?:[\s\S]*?^[ \t]{0,3}\1`*[ \t]*$|[\s\S]*)/gm, blank);
  // An escaped mark (\[ \] \( ...) is plain text, so it can't start a link; \\ \\ pairs are read left to right.
  return fenced.replace(/```[\s\S]*?```/g, blank).replace(/`[^`\n]*`/g, blank).replace(/\\[!-/:-@[-`{-~]/g, blank);
}

// Same shapes as the parser's own patterns (src/parser.ts).
const WIKI_RE = /\[\[([^\[\]\n]{1,200})\]\]/g;
const IMAGE_RE = /!\[([^\]]*)\](?:\{([^}]*)\})?\(((?:[^()]|\([^()]*\))*)\)/dg;
const LINK_RE = /\[([^\]]+)\](?:\{([^}]*)\})?\(((?:[^()]|\([^()]*\))*)\)/dg;

/**
 * Rewrites the NAME in [[name]] / [[name|label]]. `fn` gets each name and returns the new one,
 * or null to leave that link alone. The label, if any, is kept exactly as written.
 */
export function rewriteWikiLinks(md: string, fn: (name: string) => string | null): string {
  let out = '';
  let last = 0;
  for (const m of maskCode(md).matchAll(WIKI_RE)) {
    const at = m.index!;
    const inner = md.slice(at + 2, at + 2 + m[1]!.length);
    const bar = inner.indexOf('|');
    const name = (bar < 0 ? inner : inner.slice(0, bar)).trim();
    if (name === '') continue;
    const next = fn(name);
    if (next === null) continue;
    out += `${md.slice(last, at)}[[${next}${bar < 0 ? '' : inner.slice(bar)}]]`;
    last = at + m[0].length;
  }
  return out + md.slice(last);
}

export interface Ref {
  kind: 'link' | 'media';
  /** Where the url sits in the text. */
  start: number;
  end: number;
  url: string;
}

/** Every markdown link and image/audio reference outside code, in text order. */
export function findRefs(md: string): Ref[] {
  const masked = maskCode(md);
  const refs: Ref[] = [];
  for (const m of masked.matchAll(IMAGE_RE)) {
    const [start, end] = m.indices![3]!;
    refs.push({ kind: 'media', start, end, url: md.slice(start, end) });
  }
  for (const m of masked.matchAll(LINK_RE)) {
    if (m.index! > 0 && masked[m.index! - 1] === '!') continue; // the tail of an image: already listed
    const [start, end] = m.indices![3]!;
    refs.push({ kind: 'link', start, end, url: md.slice(start, end) });
  }
  return refs.sort((a, b) => a.start - b.start);
}

/** Replaces the url of each reference for which `fn` returns a new one. */
export function rewriteRefs(md: string, fn: (ref: Ref) => string | null): string {
  let out = '';
  let last = 0;
  for (const r of findRefs(md)) {
    const next = fn(r);
    if (next === null || next === r.url) continue;
    out += md.slice(last, r.start) + next;
    last = r.end;
  }
  return out + md.slice(last);
}

const isExternal = (h: string) => /^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//');

/** The page a markdown link points at ("../guides/setup" from "a/b" -> "guides/setup"), or null if it isn't a page link. */
export function pageTarget(href: string, fromId: string): string | null {
  const h = href.trim();
  if (h === '' || h.startsWith('#') || isExternal(h)) return null;
  const route = resolveLink(h, fromId);
  return route === null ? null : parseRoute(route).id;
}

/** The ids of the pages a text links to with ordinary markdown links. */
export function extractPageLinks(md: string, fromId: string): string[] {
  const out = new Set<string>();
  for (const r of findRefs(md)) {
    if (r.kind !== 'link') continue;
    const t = pageTarget(r.url, fromId);
    if (t !== null && t !== fromId) out.add(t);
  }
  return [...out];
}

/** "../c/d" from page "a/b" to path "c/d". Never treats the last segment (the file itself) as a folder. */
export function relativePath(fromId: string, target: string): string {
  const from = fromId.split('/').slice(0, -1);
  const to = target.split('/');
  let k = 0;
  while (k < from.length && k < to.length - 1 && from[k] === to[k]) k++;
  return '../'.repeat(from.length - k) + to.slice(k).join('/');
}

/** A link to `target` written the way `original` was: absolute stays absolute, ".md" and "#anchor" are kept. */
function hrefLike(original: string, fromId: string, target: string): string {
  const o = original.trim();
  const tailAt = o.search(/[#?]/);
  const path = tailAt < 0 ? o : o.slice(0, tailAt);
  const tail = tailAt < 0 ? '' : o.slice(tailAt);
  const base = path.startsWith('/') ? `/${target}` : relativePath(fromId, target);
  return base + (/\.md$/i.test(path) ? '.md' : '') + tail;
}

/**
 * Makes a page's links keep meaning what they meant when the page, or a page it links to, has moved.
 *   `from`      the page's id when the text was written
 *   `to`        the page's id now (the same unless this is the page being moved)
 *   `retarget`  maps the id of a linked page to its new id (identity for pages that didn't move)
 * Relative links are re-written relative to the new place; absolute ("/a/b") ones only change if their target did.
 */
export function relinkPage(md: string, from: string, to: string, retarget: (id: string) => string): string {
  return rewriteRefs(md, (r) => {
    const h = r.url.trim();
    if (h === '' || h.startsWith('#') || isExternal(h)) return null;
    const absolute = h.startsWith('/');
    if (r.kind === 'media') {
      if (absolute || from === to) return null; // media never moves, only the page's folder does
      const path = resolveMediaRef(h, from);
      if (path === null) return null;
      const tailAt = h.search(/[#?]/);
      return relativePath(to, path) + (tailAt < 0 ? '' : h.slice(tailAt));
    }
    const target = pageTarget(h, from);
    if (target === null) return null;
    const now = retarget(target);
    if (now === target && (absolute || from === to)) return null; // still means the same, written the same
    return hrefLike(h, to, now);
  });
}
