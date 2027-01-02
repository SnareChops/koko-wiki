// Local drafts: every page the user has changed, kept in IndexedDB until they submit.
//
// A draft records the page text the user started from (`base`) as well as their version
// (`text`), so we can show a diff and notice when the live page moved underneath them.
//   base === null            -> page is new
//   text === null            -> page is deleted
//   otherwise                -> page is modified

import { isOrderId } from './order.ts';

export interface Draft {
  id: string;
  base: string | null;
  text: string | null;
  updatedAt: number;
}

export type DraftStatus = 'new' | 'modified' | 'deleted';

export const statusOf = (d: Draft): DraftStatus =>
  d.base === null ? 'new' : d.text === null ? 'deleted' : 'modified';

/**
 * A page the user has submitted in a pull request that hasn't reached the site yet. Until it does,
 * the site would show the OLD text, so we keep the submitted text to display it and to use as the
 * starting point for further edits (otherwise they would conflict with the user's own PR).
 */
export interface Pending {
  id: string;
  text: string | null; // null = the PR deletes the page
  pr: number;
  url: string;
  at: number;
}

// Pending records share the drafts' object store, under "pending:<id>" (page ids can't contain ':'),
// so no IndexedDB schema migration is needed.
type PendingRec = Omit<Pending, 'id'> & { id: string; kind: 'pending'; page: string };

/**
 * An image or audio file added in the editor, kept (as the file itself) until it is submitted
 * together with the pages that use it. After a submit it stays, marked with its pull request, so
 * pages keep showing it until the site serves the file. Stored under "media:<path>".
 */
export interface MediaItem {
  path: string;
  blob: Blob;
  at: number;
  /** Set once submitted: the pull request that adds it. */
  submitted?: { pr: number; url: string };
}
type MediaRec = { id: string; kind: 'media'; path: string; blob: Blob; at: number; pr?: number; url?: string };

type Rec = Draft | PendingRec | MediaRec;
const isPendingRec = (r: Rec): r is PendingRec => 'kind' in r && r.kind === 'pending';
const isMediaRec = (r: Rec): r is MediaRec => 'kind' in r && r.kind === 'media';
const toItem = (r: MediaRec): MediaItem => ({ path: r.path, blob: r.blob, at: r.at, ...(r.pr !== undefined ? { submitted: { pr: r.pr, url: r.url ?? '' } } : {}) });
const toRec = (m: MediaItem): MediaRec => ({ id: `media:${m.path}`, kind: 'media', path: m.path, blob: m.blob, at: m.at, ...(m.submitted ? { pr: m.submitted.pr, url: m.submitted.url } : {}) });

export interface Backend {
  readonly persistent: boolean;
  all(): Promise<Rec[]>;
  put(d: Rec): Promise<void>;
  del(id: string): Promise<void>;
  clear(): Promise<void>;
}

export function memoryBackend(): Backend {
  const m = new Map<string, Rec>();
  return {
    persistent: false,
    all: async () => [...m.values()],
    put: async (d) => void m.set(d.id, d),
    del: async (id) => void m.delete(id),
    clear: async () => m.clear(),
  };
}

const STORE = 'drafts';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function idbBackend(name: string): Promise<Backend> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: 'id' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
  const store = (mode: IDBTransactionMode) => db.transaction(STORE, mode).objectStore(STORE);
  return {
    persistent: true,
    all: () => req(store('readonly').getAll() as IDBRequest<Rec[]>),
    put: async (d) => void (await req(store('readwrite').put(d))),
    del: async (id) => void (await req(store('readwrite').delete(id))),
    clear: async () => void (await req(store('readwrite').clear())),
  };
}

export class DraftStore {
  private drafts = new Map<string, Draft>();
  private pending = new Map<string, Pending>();
  private media = new Map<string, MediaItem>();
  private listeners = new Set<() => void>();
  private backend: Backend;
  private channel: BroadcastChannel | null;

  /** False when IndexedDB was unavailable: drafts then live only until the tab closes. */
  get persistent(): boolean {
    return this.backend.persistent;
  }

  // (No parameter properties: Node's type-stripping mode, used by the tests, rejects them.)
  private constructor(backend: Backend, channel: BroadcastChannel | null) {
    this.backend = backend;
    this.channel = channel;
    // Another tab changed drafts: reload from the shared backend.
    if (channel) channel.onmessage = () => void this.reload().then(() => this.emit());
  }

  /** Opens the store for a wiki mounted at `base`, falling back to memory if IndexedDB fails. */
  static async open(base: string, backend?: Backend): Promise<DraftStore> {
    const name = `kokowiki:${base}`;
    let b = backend;
    if (!b) {
      try {
        b = await idbBackend(name);
      } catch (err) {
        console.warn('Drafts will not persist (IndexedDB unavailable):', err);
        b = memoryBackend();
      }
    }
    const channel = !backend && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(name) : null;
    const store = new DraftStore(b, channel);
    await store.reload();
    return store;
  }

  private async reload(): Promise<void> {
    const recs = await this.backend.all();
    this.drafts = new Map(recs.filter((r): r is Draft => !isPendingRec(r) && !isMediaRec(r)).map((d) => [d.id, d]));
    this.media = new Map(recs.filter(isMediaRec).map((r) => [r.path, toItem(r)]));
    this.pending = new Map(
      recs.filter(isPendingRec).map((r) => [r.page, { id: r.page, text: r.text, pr: r.pr, url: r.url, at: r.at }]),
    );
  }

  // ---- submitted-but-not-yet-live pages

  getPending(id: string): Pending | undefined {
    return this.pending.get(id);
  }

  /** Submitted pages (not the page order: read that with getPending(ORDER_DRAFT_ID)). */
  listPending(): Pending[] {
    return [...this.pending.values()].filter((p) => !isOrderId(p.id)).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** The text this user should treat as "the current page": their pending text, else what the site serves. */
  basis(id: string, liveText: string | null): string | null {
    const p = this.pending.get(id);
    return p ? p.text : liveText;
  }

  /**
   * Records a successful submit: the drafts become pending pages (showing what the PR contains)
   * and leave the to-submit list, unless edited again in the meantime.
   */
  async markSubmitted(
    submitted: Draft[],
    committed: { id: string; text: string | null }[],
    pr: { number: number; url: string },
    mediaPaths: string[] = [],
  ): Promise<void> {
    for (const d of submitted) {
      if (this.drafts.get(d.id)?.updatedAt === d.updatedAt) {
        this.drafts.delete(d.id);
        await this.backend.del(d.id);
      }
    }
    for (const c of committed) {
      const p: Pending = { id: c.id, text: c.text, pr: pr.number, url: pr.url, at: Date.now() };
      this.pending.set(c.id, p);
      await this.backend.put({ kind: 'pending', page: c.id, text: c.text, pr: p.pr, url: p.url, at: p.at, id: `pending:${c.id}` });
    }
    for (const path of mediaPaths) {
      const m = this.media.get(path);
      if (!m) continue;
      const next: MediaItem = { ...m, submitted: { pr: pr.number, url: pr.url } };
      this.media.set(path, next);
      await this.backend.put(toRec(next));
    }
    this.emit();
    this.channel?.postMessage('changed');
  }

  async forgetPending(id: string): Promise<void> {
    if (!this.pending.delete(id)) return;
    this.emit();
    await this.backend.del(`pending:${id}`);
    this.channel?.postMessage('changed');
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get(id: string): Draft | undefined {
    return this.drafts.get(id);
  }

  /** The changed pages, sorted by page id. (The page order is kept beside them: see listAll.) */
  list(): Draft[] {
    return this.listAll().filter((d) => !isOrderId(d.id));
  }

  /** Every unsubmitted change: the pages, and the page order if it was changed. This is what gets submitted. */
  listAll(): Draft[] {
    return [...this.drafts.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Number of unsubmitted changes: changed pages plus files waiting to be uploaded. */
  get size(): number {
    return this.drafts.size + this.newMedia().length;
  }

  // ---- images and audio

  getMedia(path: string): MediaItem | undefined {
    return this.media.get(path);
  }

  /** Every file the store holds (waiting to be submitted, or submitted and waiting to go live). */
  listMedia(): MediaItem[] {
    return [...this.media.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Files that have not been submitted yet. */
  newMedia(): MediaItem[] {
    return this.listMedia().filter((m) => !m.submitted);
  }

  /** Keeps a file for the next submit. Names contain a fingerprint of the contents, so a path that exists is the same file. */
  async addMedia(path: string, blob: Blob): Promise<void> {
    if (this.media.has(path)) return;
    const item: MediaItem = { path, blob, at: Date.now() };
    this.media.set(path, item);
    this.emit();
    await this.backend.put(toRec(item));
    this.channel?.postMessage('changed');
  }

  /** Drops a file: discards an unsubmitted one, or forgets a submitted one (e.g. when it is live now). */
  async removeMedia(path: string): Promise<void> {
    if (!this.media.delete(path)) return;
    this.emit();
    await this.backend.del(`media:${path}`);
    this.channel?.postMessage('changed');
  }

  /**
   * Records the user's version of a page. `liveText` is what the site currently serves for it
   * (null if the page doesn't exist yet); it becomes the draft's base the first time only.
   * `text === null` marks the page deleted. A draft identical to its base is dropped.
   */
  async save(id: string, liveText: string | null, text: string | null): Promise<void> {
    const base = this.drafts.has(id) ? this.drafts.get(id)!.base : liveText;
    const unchanged = base === null ? text === null : text === base;
    if (unchanged) return this.discard(id);
    const draft: Draft = { id, base, text, updatedAt: Date.now() };
    this.drafts.set(id, draft); // update memory first so the UI never lags the backend
    this.emit();
    await this.backend.put(draft);
    this.channel?.postMessage('changed');
  }

  /**
   * Moves a draft onto a newer base (after merging with the live page), optionally changing its
   * text too. A draft that then equals its base disappears.
   */
  async rebase(id: string, base: string | null, text?: string | null): Promise<void> {
    const d = this.drafts.get(id);
    if (!d) return;
    const next = text === undefined ? d.text : text;
    if (base === null ? next === null : next === base) return this.discard(id);
    const draft: Draft = { id, base, text: next, updatedAt: Date.now() };
    this.drafts.set(id, draft);
    this.emit();
    await this.backend.put(draft);
    this.channel?.postMessage('changed');
  }

  async discard(id: string): Promise<void> {
    if (!this.drafts.delete(id)) return;
    this.emit();
    await this.backend.del(id);
    this.channel?.postMessage('changed');
  }

  async discardAll(): Promise<void> {
    const files = this.newMedia().map((m) => m.path);
    if (this.drafts.size === 0 && files.length === 0) return;
    const ids = [...this.drafts.keys()];
    this.drafts.clear();
    for (const f of files) this.media.delete(f);
    this.emit();
    for (const id of ids) await this.backend.del(id); // not backend.clear(): pending records live there too
    for (const f of files) await this.backend.del(`media:${f}`);
    this.channel?.postMessage('changed');
  }
}
