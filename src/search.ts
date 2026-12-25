import MiniSearch from 'minisearch';
import { indexOptions, searchOptions } from './search-options.ts';
import type { PageDoc } from './page-info.ts';

/**
 * Patches the user's drafts into a loaded index: every touched page (modified, new or deleted)
 * is dropped, then drafted versions of the surviving ones are added. Using one index keeps
 * scores comparable between live and drafted pages.
 */
export function applyOverlay(ms: MiniSearch, docs: PageDoc[], touched: Iterable<string>): MiniSearch {
  for (const id of touched) if (ms.has(id)) ms.discard(id);
  ms.addAll(docs);
  return ms;
}

/**
 * The build gzips the index itself (static servers can't be relied on to compress), so we
 * decompress in the browser. If something upstream already decompressed it, plain JSON is fine too.
 */
export async function decodeIndex(bytes: Uint8Array): Promise<string> {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).text();
  }
  return new TextDecoder().decode(bytes);
}

let baseUrl = '';
let indexJson: Promise<string> | null = null;
let current: Promise<MiniSearch> | null = null;
let overlay: { docs: PageDoc[]; touched: Set<string> } = { docs: [], touched: new Set() };

function build(json: string): MiniSearch {
  return applyOverlay(MiniSearch.loadJSON(json, indexOptions), overlay.docs, overlay.touched);
}

/** Loads the build-time index once, on first use (and re-applies drafts when they change). */
export function loadSearch(base: string): Promise<MiniSearch> {
  baseUrl = base;
  // 'no-cache' = revalidate every time (see FRESH in main.ts)
  indexJson ??= fetch(`${baseUrl}wiki/search.bin`, { cache: 'no-cache' }).then(async (r) => {
    if (!r.ok) throw new Error(`search index: HTTP ${r.status}`);
    return decodeIndex(new Uint8Array(await r.arrayBuffer()));
  });
  indexJson.catch(() => (indexJson = null)); // allow a retry after a network failure
  current ??= indexJson.then(build);
  return current;
}

/** Tells search about the user's drafts. Cheap: the index is rebuilt lazily on the next query. */
export function setDraftOverlay(docs: PageDoc[], touchedIds: Iterable<string>): void {
  overlay = { docs, touched: new Set(touchedIds) };
  current = null;
}

export interface Hit {
  id: string;
  title: string;
  excerpt: string;
  score: number;
  draft: boolean;
}

export async function search(base: string, q: string): Promise<Hit[]> {
  const ms = await loadSearch(base);
  const drafted = new Set(overlay.docs.map((d) => d.id));
  return (ms.search(q, searchOptions).slice(0, 10) as unknown as Hit[]).map((h) => ({
    ...h,
    draft: drafted.has(h.id),
  }));
}
