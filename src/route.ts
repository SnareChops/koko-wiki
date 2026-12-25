// Hash-based routing. The document URL never changes, so any static file server can host the
// site (no rewrite rules, no 404 fallback), and it works from any directory.
//
//   #/                      home (id "index")
//   #/guides/setup          a page
//   #/guides/setup#intro    a page, scrolled to the element with id "intro"

// (Edit mode is site-wide state kept by the app, not part of the address.)

export interface Route {
  id: string;
  anchor: string;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function parseRoute(hash: string): Route {
  let h = hash.startsWith('#') ? hash.slice(1) : hash;
  let anchor = '';
  const a = h.indexOf('#');
  if (a >= 0) {
    anchor = h.slice(a + 1);
    h = h.slice(0, a);
  }
  const q = h.indexOf('?');
  if (q >= 0) h = h.slice(0, q); // legacy "?edit" links just open the page
  let path: string;
  try {
    path = decodeURIComponent(h);
  } catch {
    path = '\0'; // malformed %-escape: fails page-id validation
  }
  path = path.replace(/^\/+/, '').replace(/\/+$/, '');
  return {
    id: path === '' ? 'index' : path,
    anchor: safeDecode(anchor),
  };
}

export function routeHash(id: string, opts: { anchor?: string } = {}): string {
  return `#/${id === 'index' ? '' : id}${opts.anchor ? `#${opts.anchor}` : ''}`;
}

/**
 * Maps a link written in markdown to a route, or returns null if it should be left alone.
 *
 *   #section            -> that section of the current page
 *   /guides/setup       -> page, from the wiki root
 *   setup, ../a/b.md    -> page, relative to the current page's folder (".md" is optional)
 *   https://…, mailto:  -> external: untouched
 *   files/manual.pdf    -> anything with a non-.md extension is a file, not a page: untouched
 */
export function resolveLink(href: string, fromId: string): string | null {
  const h = href.trim();
  if (h === '' || h.startsWith('#/')) return null;
  if (h.startsWith('#')) return routeHash(fromId, { anchor: h.slice(1) });
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith('//')) return null;

  const hashAt = h.indexOf('#');
  const anchor = hashAt >= 0 ? h.slice(hashAt + 1) : '';
  let path = hashAt >= 0 ? h.slice(0, hashAt) : h;
  const queryAt = path.indexOf('?');
  if (queryAt >= 0) path = path.slice(0, queryAt);
  if (path === '') return routeHash(fromId, { anchor });

  const segments = path.startsWith('/') ? [] : fromId.split('/').slice(0, -1);
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') segments.pop(); // can't climb above the wiki root
    else segments.push(seg);
  }
  const last = segments[segments.length - 1] ?? '';
  if (/\.[^./]+$/.test(last) && !/\.md$/i.test(last)) return null;
  if (segments.length > 0) segments[segments.length - 1] = last.replace(/\.md$/i, '');
  return routeHash(segments.length > 0 ? segments.join('/') : 'index', { anchor });
}
