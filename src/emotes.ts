// Emotes, the way chat clients (Twitch, Chatterino, ...) do them: an emote is just a word. Wherever
// a page's plain text has a word that is exactly the name of one of the channel's 7TV emotes, the
// reader sees the picture instead.
//
// Nothing is copied into this site. Each visitor's browser asks 7TV for the channel's emote set,
// keeps it in its own storage (refreshed daily), and loads the pictures from 7TV's CDN, as chat
// clients do. This file is the logic for that; it has no DOM in it.

export interface Emote {
  name: string;
  /** 7TV's id for the emote; names its pictures. */
  id: string;
  /** Width divided by height. */
  ratio: number;
  animated: boolean;
  /** Meant to be drawn on top of the emote before it (not supported yet: shown as a normal emote). */
  zeroWidth: boolean;
}

export interface EmoteConfig {
  provider: '7tv';
  /** The channel's numeric Twitch user id. */
  twitchId: string;
  /** Emote names that must never be replaced in text (because the word is common in prose). */
  exclude: string[];
}

/** What wiki.config.json's "emotes" must look like, or null. */
export function parseEmoteConfig(raw: unknown): EmoteConfig | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.provider !== '7tv' || typeof r.twitchId !== 'string' || !/^\d{1,12}$/.test(r.twitchId)) return null;
  const exclude = r.exclude === undefined ? [] : r.exclude;
  if (!Array.isArray(exclude) || !exclude.every((x) => typeof x === 'string')) return null;
  return { provider: '7tv', twitchId: r.twitchId, exclude };
}

const ID_RE = /^[0-9A-Z]{26}$/;
// One word: no spaces, no control/invisible characters, no backslash (that is the escape). 7TV allows
// names like "D:", ":3" and "!so", so punctuation is fine.
const NAME_RE = /^[^\s\p{C}\\]{1,40}$/u;

export const isEmoteId = (id: unknown): id is string => typeof id === 'string' && ID_RE.test(id);
export const isEmoteName = (name: unknown): name is string => typeof name === 'string' && NAME_RE.test(name);

const CDN_RE = /^https:\/\/cdn\.7tv\.app\/emote\/[0-9A-Z]{26}\/2x(?:_static)?\.webp$/;
export const isEmoteUrl = (url: string): boolean => CDN_RE.test(url);

/** The picture. `still` is the unmoving frame of an animated emote (for people who ask for less motion). */
export function emoteUrl(e: Pick<Emote, 'id' | 'animated'>, still = false): string {
  return `https://cdn.7tv.app/emote/${e.id}/2x${still && e.animated ? '_static' : ''}.webp`;
}

// ---------------------------------------------------------------- the lookup table

export class EmoteTable {
  private byName = new Map<string, Emote>();
  readonly all: Emote[];

  constructor(emotes: Iterable<Emote>, exclude: Iterable<string> = []) {
    const skip = new Set(exclude);
    const all: Emote[] = [];
    for (const e of emotes) {
      if (skip.has(e.name) || this.byName.has(e.name)) continue;
      this.byName.set(e.name, e);
      all.push(e);
    }
    this.all = all;
  }

  get size(): number { return this.byName.size; }
  get(name: string): Emote | undefined { return this.byName.get(name); }
}

// ---------------------------------------------------------------- finding emotes in text

const LEADING = /^["'(\[{*]+/;
const TRAILING = /[.,;:!?"')\]}*…]+$/;

interface Hit { pre: string; emote: Emote; post: string }

function matchToken(token: string, table: EmoteTable): Hit | null {
  const exact = table.get(token);
  if (exact) return { pre: '', emote: exact, post: '' };
  // Prose puts punctuation against words: "(KEKW)", "KEKW," or "KEKW.". Try with some of it peeled off,
  // peeling as little as possible.
  const lead = Math.min(LEADING.exec(token)?.[0].length ?? 0, 4);
  const trail = Math.min(TRAILING.exec(token)?.[0].length ?? 0, 4);
  for (let i = 0; i <= lead; i++) {
    for (let j = 0; j <= trail; j++) {
      if (i === 0 && j === 0) continue;
      const core = token.slice(i, token.length - j);
      const emote = core === '' ? undefined : table.get(core);
      if (emote) return { pre: token.slice(0, i), emote, post: token.slice(token.length - j) };
    }
  }
  return null;
}

/**
 * Splits text into plain pieces and emotes. A word is an emote only if it is exactly an emote's name
 * (capitals matter), optionally with punctuation next to it. A backslash in front stops that: "\Nice"
 * stays the word "Nice".
 */
export function splitEmoteText(text: string, table: EmoteTable): (string | Emote)[] {
  if (table.size === 0) return [text];
  const out: (string | Emote)[] = [];
  let changed = false;
  const add = (s: string) => {
    if (s === '') return;
    if (typeof out[out.length - 1] === 'string') out[out.length - 1] += s;
    else out.push(s);
  };
  for (const part of text.split(/(\s+)/)) {
    if (part === '' || /^\s/.test(part)) { add(part); continue; }
    if (part.startsWith('\\') && matchToken(part.slice(1), table)) { add(part.slice(1)); changed = true; continue; }
    const hit = matchToken(part, table);
    if (!hit) { add(part); continue; }
    changed = true;
    add(hit.pre);
    out.push(hit.emote);
    add(hit.post);
  }
  return changed ? out : [text];
}

// ---------------------------------------------------------------- asking 7TV

const API = 'https://api.7tv.app/v4/gql';
const ITEM = 'alias flags{zeroWidth} emote{ id deleted imagesPending aspectRatio flags{animated nsfw private} }';
const USER_QUERY = `query($id:String!){ users { userByConnection(platform:TWITCH, platformId:$id){ connections{ platform platformId } style{ activeEmoteSet{ id emotes(page:1, perPage:1000){ pageCount items{ ${ITEM} } } } } } } }`;
const PAGE_QUERY = `query($id:Id!,$p:Int){ emoteSets { emoteSet(id:$id){ emotes(page:$p, perPage:1000){ items{ ${ITEM} } } } } }`;
const MAX_EXTRA_PAGES = 5;

type Json = Record<string, unknown>;
const obj = (x: unknown): Json | null => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Json) : null);

/** Turns what 7TV returned into emotes. Anything unexpected, unsafe or unfinished is dropped, never trusted. */
export function parseEmoteItems(items: unknown): Emote[] {
  if (!Array.isArray(items)) return [];
  const out: Emote[] = [];
  for (const raw of items) {
    const item = obj(raw);
    const emote = obj(item?.emote);
    const flags = obj(emote?.flags);
    if (!item || !emote || !flags) continue;
    if (!isEmoteName(item.alias) || !isEmoteId(emote.id)) continue;
    if (emote.deleted === true || emote.imagesPending === true || flags.private === true || flags.nsfw === true) continue;
    const ratio = emote.aspectRatio;
    if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0.1 || ratio > 10) continue;
    out.push({ name: item.alias, id: emote.id, ratio, animated: flags.animated === true, zeroWidth: obj(item.flags)?.zeroWidth === true });
  }
  return out;
}

async function post(fetchFn: typeof fetch, query: string, variables: Json): Promise<Json> {
  const res = await fetchFn(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`7TV: HTTP ${res.status}`);
  const body = obj(await res.json());
  if (!body || (Array.isArray(body.errors) && body.errors.length > 0)) throw new Error('7TV: the request was refused');
  const data = obj(body.data);
  if (!data) throw new Error('7TV: no data');
  return data;
}

/** The channel's active emote set, from 7TV. Throws if it can't be had. */
export async function fetchEmotes(config: EmoteConfig, fetchFn: typeof fetch = fetch): Promise<Emote[]> {
  const data = await post(fetchFn, USER_QUERY, { id: config.twitchId });
  const user = obj(obj(data.users)?.userByConnection);
  if (!user) throw new Error('7TV: no such channel');
  const linked = Array.isArray(user.connections) && user.connections.some((c) => obj(c)?.platform === 'TWITCH' && obj(c)?.platformId === config.twitchId);
  if (!linked) throw new Error('7TV: channel mismatch');
  const set = obj(obj(user.style)?.activeEmoteSet);
  if (!set) return [];
  const first = obj(set.emotes);
  const emotes = parseEmoteItems(first?.items);
  const pages = typeof first?.pageCount === 'number' ? Math.min(first.pageCount, 1 + MAX_EXTRA_PAGES) : 1;
  for (let p = 2; p <= pages && typeof set.id === 'string'; p++) {
    const more = await post(fetchFn, PAGE_QUERY, { id: set.id, p });
    emotes.push(...parseEmoteItems(obj(obj(obj(more.emoteSets)?.emoteSet)?.emotes)?.items));
  }
  return emotes;
}

// ---------------------------------------------------------------- keeping it between visits

const CACHE_VERSION = 1;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

type CacheRow = [name: string, id: string, ratio: number, flags: number];
interface Cache { v: number; at: number; twitchId: string; e: CacheRow[] }

export const emoteCacheKey = (twitchId: string): string => `kokowiki:emotes:${twitchId}`;

export function packCache(twitchId: string, at: number, emotes: Emote[]): string {
  const rows: CacheRow[] = emotes.map((e) => [e.name, e.id, Math.round(e.ratio * 1000) / 1000, (e.animated ? 1 : 0) | (e.zeroWidth ? 2 : 0)]);
  return JSON.stringify({ v: CACHE_VERSION, at, twitchId, e: rows } satisfies Cache);
}

/** What was stored, re-checked as strictly as a fresh answer (storage can be edited by anyone with devtools). */
export function unpackCache(raw: string | null, twitchId: string): { at: number; emotes: Emote[] } | null {
  if (!raw) return null;
  let c: Json | null;
  try { c = obj(JSON.parse(raw)); } catch { return null; }
  if (!c || c.v !== CACHE_VERSION || c.twitchId !== twitchId || typeof c.at !== 'number' || !Array.isArray(c.e)) return null;
  const emotes = parseEmoteItems(c.e.map((r) => {
    const row = Array.isArray(r) ? r : [];
    const flags = typeof row[3] === 'number' ? row[3] : 0;
    return { alias: row[0], flags: { zeroWidth: (flags & 2) !== 0 }, emote: { id: row[1], aspectRatio: row[2], flags: { animated: (flags & 1) !== 0 } } };
  }));
  return { at: c.at, emotes };
}

export interface EmoteStoreDeps {
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  fetch: typeof fetch;
  now: () => number;
}

/**
 * The channel's emotes for this browser: what was saved last time is available at once (so pages
 * draw with emotes straight away), and 7TV is asked again when that is over a day old.
 */
export class EmoteStore {
  private current = new EmoteTable([]);
  private cachedAt: number | null = null;
  private signature = '';
  private readonly listeners = new Set<() => void>();
  private readonly config: EmoteConfig;
  private readonly deps: EmoteStoreDeps;

  constructor(config: EmoteConfig, deps: EmoteStoreDeps) {
    this.config = config;
    this.deps = deps;
    let raw: string | null = null;
    try { raw = deps.storage?.getItem(emoteCacheKey(config.twitchId)) ?? null; } catch { /* storage blocked */ }
    const cached = unpackCache(raw, config.twitchId);
    if (cached) {
      this.cachedAt = cached.at;
      this.set(cached.emotes);
    }
  }

  get table(): EmoteTable { return this.current; }

  /** Calls back when the emotes change (a refresh brought something new). Returns how to stop. */
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** True if nothing is saved or it is over a day old. */
  get stale(): boolean {
    return this.cachedAt === null || this.deps.now() - this.cachedAt > MAX_AGE_MS || this.deps.now() < this.cachedAt;
  }

  /** Asks 7TV if the saved copy is missing or old. Never throws: on failure the saved copy (or none) stays. */
  async refresh(force = false): Promise<void> {
    if (!force && !this.stale) return;
    let emotes: Emote[];
    try {
      emotes = await fetchEmotes(this.config, this.deps.fetch);
    } catch {
      return;
    }
    const at = this.deps.now();
    this.cachedAt = at;
    try { this.deps.storage?.setItem(emoteCacheKey(this.config.twitchId), packCache(this.config.twitchId, at, emotes)); } catch { /* full or blocked: works without */ }
    if (this.set(emotes)) for (const cb of [...this.listeners]) cb();
  }

  private set(emotes: Emote[]): boolean {
    const table = new EmoteTable(emotes, this.config.exclude);
    const signature = table.all.map((e) => `${e.name}\0${e.id}\0${e.ratio}\0${e.animated}`).join('\n');
    if (signature === this.signature) return false;
    this.signature = signature;
    this.current = table;
    return true;
  }
}
