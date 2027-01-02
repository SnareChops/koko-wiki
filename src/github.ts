// Submits every local draft to GitHub as ONE commit on ONE pull request, using only the REST API
// from the browser (no backend of ours). See submitChanges().
import type { Draft } from './drafts.ts';
import { statusOf } from './drafts.ts';
import { merge3, hasConflictMarkers } from './merge.ts';
import { ORDER_FILE, isOrderId, mergeOrderText } from './order.ts';

export interface RepoConfig {
  /** "owner/name" of the repository that holds the wiki's markdown. */
  repo: string;
  /** Branch pull requests target, and that the live site is built from. */
  branch: string;
  /** Folder in the repo that holds the .md pages. */
  contentDir: string;
}

export function parseConfig(json: unknown): RepoConfig | null {
  const c = (json ?? {}) as Partial<RepoConfig>;
  if (typeof c.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(c.repo)) return null;
  return {
    repo: c.repo,
    branch: typeof c.branch === 'string' && c.branch ? c.branch : 'main',
    contentDir: (typeof c.contentDir === 'string' ? c.contentDir : 'content').replace(/^\/+|\/+$/g, ''),
  };
}

export interface Issue {
  id: string;
  kind: 'conflict' | 'markers' | 'deleted-but-edited' | 'edited-but-deleted' | 'pr-conflict' | 'media-conflict';
  message: string;
  /** For 'pr-conflict': the pull request to resolve on GitHub. */
  url?: string;
  /** The repository's current text of the page (null = it doesn't exist there), for the "keep mine" resolution. */
  theirs?: string | null;
}
/** What a submit wrote for one page (null text = the page was deleted). */
export interface Committed {
  id: string;
  text: string | null;
}
/** A draft moved onto the latest repo text: apply with DraftStore.rebase(). */
export interface Rebase {
  id: string;
  base: string | null;
  text: string | null;
}

export type SubmitOutcome =
  | {
      status: 'submitted'; prUrl: string; prNumber: number; appended: boolean;
      /** Pages written (not counting media). */
      files: number; committed: Committed[];
      /** Media paths uploaded in this commit. */
      mediaFiles: number; committedMedia: string[];
      /** Media paths the repository already had, identical (nothing to upload). */
      existingMedia: string[];
    }
  | { status: 'nothing-to-do'; existingMedia: string[] } // the repository already contains all of these changes
  | { status: 'blocked'; issues: Issue[]; rebases: Rebase[] }; // nothing was written to GitHub

export interface SubmitInput {
  token: string;
  config: RepoConfig;
  drafts: Draft[];
  /** Images/audio to add (only ones some page uses; the caller filters). */
  media?: { path: string; blob: Blob }[];
  title: string;
  body: string;
  fetch?: typeof fetch;
  onProgress?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

export class GitHubError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

const API = 'https://api.github.com';

class GitHub {
  private token: string;
  private fetchImpl: typeof fetch;

  constructor(token: string, fetchImpl: typeof fetch) {
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  async request<T>(method: string, path: string, body?: unknown, allow404 = false): Promise<T | null> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new GitHubError('Could not reach GitHub. Check your connection and try again.', 0);
    }
    if (res.status === 404 && allow404) return null;
    if (!res.ok) {
      let detail = '';
      try {
        detail = ((await res.json()) as { message?: string }).message ?? '';
      } catch { /* no JSON body */ }
      throw new GitHubError(explain(res.status, detail, method, path), res.status);
    }
    return (res.status === 204 ? null : await res.json()) as T;
  }

  async get<T>(path: string): Promise<T> {
    return (await this.request<T>('GET', path)) as T;
  }
  tryGet<T>(path: string): Promise<T | null> {
    return this.request<T>('GET', path, undefined, true);
  }
  async post<T>(path: string, body: unknown): Promise<T> {
    return (await this.request<T>('POST', path, body)) as T;
  }
  async patch<T>(path: string, body: unknown): Promise<T> {
    return (await this.request<T>('PATCH', path, body)) as T;
  }
}

function explain(status: number, detail: string, method: string, path: string): string {
  const d = detail ? ` (${detail})` : '';
  if (status === 401) return `GitHub rejected the token${d}. Check that it is correct and has not expired.`;
  if (status === 403) return `GitHub refused the request${d}. The token may be missing permissions (contents and pull requests: read & write), or you hit a rate limit.`;
  if (status === 404) return `GitHub could not find ${path.split('?')[0]}${d}. The repository name may be wrong, or the token has no access to it.`;
  if (status === 422) return `GitHub rejected the change${d}. Someone may have updated the branch at the same moment; try again.`;
  return `GitHub returned ${status} for ${method} ${path.split('?')[0]}${d}.`;
}

const filePath = (c: RepoConfig, id: string) => {
  const name = isOrderId(id) ? ORDER_FILE : `${id}.md`; // the page order is a data file, not a page
  return c.contentDir ? `${c.contentDir}/${name}` : name;
};
const mediaFilePath = (c: RepoConfig, path: string) => (c.contentDir ? `${c.contentDir}/${path}` : path);

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The id git gives a file's contents (sha1 of "blob <size>\0<bytes>"), or null where crypto.subtle is unavailable. */
async function gitBlobSha(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  return [...new Uint8Array(await subtle.digest('SHA-1', all))].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

async function readFile(gh: GitHub, repo: string, path: string, ref: string): Promise<string | null> {
  const r = await gh.tryGet<{ content?: string; encoding?: string }>(`/repos/${repo}/contents/${path}?ref=${ref}`);
  if (!r) return null;
  if (r.encoding !== 'base64' || r.content === undefined) throw new Error(`Unexpected response reading ${path}.`);
  return decodeBase64Utf8(r.content);
}

async function ensureFork(gh: GitHub, upstream: string, login: string, sleep: (ms: number) => Promise<void>): Promise<string> {
  const full = `${login}/${upstream.split('/')[1]}`;
  const check = async () => {
    const r = await gh.tryGet<{ fork?: boolean; parent?: { full_name: string } }>(`/repos/${full}`);
    if (r && !(r.fork && r.parent?.full_name === upstream)) {
      throw new Error(`You already have a repository called ${full} that is not a fork of ${upstream}, so a fork can't be created under that name.`);
    }
    return r !== null;
  };
  if (await check()) return full;
  await gh.post(`/repos/${upstream}/forks`, {});
  for (let i = 0; i < 20; i++) {
    await sleep(1500);
    if (await check()) return full;
  }
  throw new Error('Your fork is taking a while to appear. Wait a minute and submit again.');
}

export function defaultTitle(all: Draft[], mediaCount = 0): string {
  const drafts = all.filter((d) => !isOrderId(d.id));
  const reorder = all.length > drafts.length;
  const files = `${mediaCount} file${mediaCount === 1 ? '' : 's'}`;
  if (!reorder) {
    if (drafts.length === 0) return `Add ${files}`;
    if (mediaCount > 0) return `Update ${drafts.length} wiki page${drafts.length === 1 ? '' : 's'} and add ${files}`;
    if (drafts.length === 1) {
      const d = drafts[0];
      const verb = { new: 'Add', modified: 'Update', deleted: 'Remove' }[statusOf(d)];
      return `${verb} ${d.id}`;
    }
    return `Update ${drafts.length} wiki pages`;
  }
  const parts = [
    drafts.length > 0 ? `update ${drafts.length} wiki page${drafts.length === 1 ? '' : 's'}` : '',
    'reorder the menu',
    mediaCount > 0 ? `add ${files}` : '',
  ].filter(Boolean);
  const text = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return text[0]!.toUpperCase() + text.slice(1);
}

export function describeChanges(drafts: Draft[], mediaPaths: string[] = []): string {
  const line = (d: Draft) => (isOrderId(d.id) ? `- reordered the menu: \`${ORDER_FILE}\`` : `- ${statusOf(d)}: \`${d.id}\``);
  return [...drafts.map(line), ...mediaPaths.map((p) => `- added file: \`${p}\``)].join('\n');
}

/**
 * Merges the drafts onto the repository's current text, then writes them as a single commit.
 *
 * - If the user already has an open wiki-edits pull request, the commit is added to it (one PR
 *   for all of someone's edits); otherwise the branch is created from the base branch and a new
 *   PR is opened. Users without write access work from their fork.
 * - Every draft is three-way merged (the text the user started from, their text, the repo's text
 *   right now) BEFORE anything is written, so edits to different parts of a page just merge, and
 *   a real conflict is reported with GitHub untouched.
 */
export async function submitChanges(input: SubmitInput): Promise<SubmitOutcome> {
  const { config, drafts, token } = input;
  const media = input.media ?? [];
  const say = input.onProgress ?? (() => {});
  const sleep = input.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  if (drafts.length === 0 && media.length === 0) throw new Error('There are no changes to submit.');

  const marked = drafts.filter((d) => d.text !== null && hasConflictMarkers(d.text));
  if (marked.length > 0) {
    return {
      status: 'blocked',
      rebases: [],
      issues: marked.map((d) => ({ id: d.id, kind: 'markers', message: 'Still contains conflict markers (<<<<<<<). Resolve them in the editor first.' })),
    };
  }

  const gh = new GitHub(token, input.fetch ?? globalThis.fetch.bind(globalThis));

  say('Checking your token…');
  const me = await gh.get<{ login: string }>('/user');
  const upstream = await gh.get<{ permissions?: { push?: boolean } }>(`/repos/${config.repo}`);

  let headRepo = config.repo;
  if (!upstream.permissions?.push) {
    say('You can\'t write to this repository directly, so using your fork…');
    headRepo = await ensureFork(gh, config.repo, me.login, sleep);
  }
  const headOwner = headRepo.split('/')[0];
  const branch = `wiki-edits/${me.login}`;

  say('Looking for your open pull request…');
  const open = await gh.get<{ number: number; html_url: string }[]>(
    `/repos/${config.repo}/pulls?state=open&head=${encodeURIComponent(`${headOwner}:${branch}`)}`,
  );
  const existing = open[0] ?? null;

  // What we merge onto, and where its text can be read from.
  let parentSha: string;
  let sourceRepo: string;
  if (existing) {
    // The PR branch may be behind the base branch. Merge the base in first, so the new commit sits on
    // top of everyone else's latest work and the PR doesn't turn into a conflict on GitHub later.
    say('Bringing your pull request up to date…');
    const baseSha = (await gh.get<{ object: { sha: string } }>(`/repos/${config.repo}/git/ref/heads/${config.branch}`)).object.sha;
    try {
      const merge = await gh.request<{ sha: string } | null>('POST', `/repos/${headRepo}/merges`, {
        base: branch, head: baseSha, commit_message: `Merge ${config.branch} into ${branch}`,
      });
      parentSha = merge?.sha ?? (await gh.get<{ object: { sha: string } }>(`/repos/${headRepo}/git/ref/heads/${branch}`)).object.sha;
    } catch (err) {
      if (!(err instanceof GitHubError) || err.status !== 409) throw err;
      return {
        status: 'blocked',
        rebases: [],
        issues: [{
          id: `pull request #${existing.number}`, kind: 'pr-conflict', url: existing.html_url,
          message: 'Your open pull request now conflicts with newer changes on the site, so it can\'t take more edits. Open it on GitHub to resolve the conflict (or close it), then submit again.',
        }],
      };
    }
    sourceRepo = headRepo;
  } else {
    parentSha = (await gh.get<{ object: { sha: string } }>(`/repos/${config.repo}/git/ref/heads/${config.branch}`)).object.sha;
    sourceRepo = config.repo;
  }

  say('Merging your edits with the latest text…');
  const issues: Issue[] = [];
  const rebases: Rebase[] = [];
  const finals = new Map<string, string | null>(); // page id -> text to commit (null = delete)
  for (const d of drafts) {
    const theirs = await readFile(gh, sourceRepo, filePath(config, d.id), parentSha);
    const ours = d.text;
    if (isOrderId(d.id) && ours !== null) {
      // Two people's reorders never conflict: each folder's list is mine if I changed it, else the site's.
      const merged = mergeOrderText(d.base, ours, theirs);
      rebases.push({ id: d.id, base: theirs, text: merged });
      if (merged !== theirs) finals.set(d.id, merged);
      continue;
    }
    if (ours === null) {
      if (theirs === null) continue; // already gone
      if (theirs === d.base) finals.set(d.id, null);
      else issues.push({ id: d.id, kind: 'deleted-but-edited', message: 'You deleted this page, but it was edited on the site in the meantime.', theirs });
      continue;
    }
    if (theirs === null) {
      if (d.base === null) finals.set(d.id, ours); // a genuinely new page
      else issues.push({ id: d.id, kind: 'edited-but-deleted', message: 'You edited this page, but it was deleted from the site in the meantime.', theirs: null });
      continue;
    }
    const merged = merge3(d.base ?? '', ours, theirs);
    if (merged.conflicts > 0) {
      issues.push({ id: d.id, kind: 'conflict', message: `${merged.conflicts} overlapping edit(s) need your decision.` });
      rebases.push({ id: d.id, base: theirs, text: merged.text });
    } else {
      rebases.push({ id: d.id, base: theirs, text: merged.text });
      if (merged.text !== theirs) finals.set(d.id, merged.text); // equal means the repo already has it
    }
  }

  // Images and audio. A path is named after the file's contents, so one that already exists in the
  // repository is normally the very same file (nothing to upload). A different file there is a clash.
  const uploads: { path: string; bytes: Uint8Array }[] = [];
  const existingMedia: string[] = [];
  for (const m of media) {
    const bytes = new Uint8Array(await m.blob.arrayBuffer());
    const there = await gh.tryGet<{ sha?: string }>(`/repos/${sourceRepo}/contents/${mediaFilePath(config, m.path)}?ref=${parentSha}`);
    if (!there) { uploads.push({ path: m.path, bytes }); continue; }
    const mine = await gitBlobSha(bytes);
    if (mine === null || there.sha === mine) existingMedia.push(m.path);
    else issues.push({ id: m.path, kind: 'media-conflict', message: 'A different file with this name already exists in the repository. Discard this one and add the file again.' });
  }
  if (issues.length > 0) return { status: 'blocked', issues, rebases };
  if (finals.size === 0 && uploads.length === 0) return { status: 'nothing-to-do', existingMedia };

  const committed: Committed[] = [...finals].map(([id, text]) => ({ id, text }));
  const what = [finals.size ? `${finals.size} page${finals.size === 1 ? '' : 's'}` : '', uploads.length ? `${uploads.length} file${uploads.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  say(`Uploading ${what}…`);
  const entries: { path: string; mode: string; type: 'blob'; sha: string | null }[] = [];
  for (const u of uploads) {
    const blob = await gh.post<{ sha: string }>(`/repos/${headRepo}/git/blobs`, { content: toBase64(u.bytes), encoding: 'base64' });
    entries.push({ path: mediaFilePath(config, u.path), mode: '100644', type: 'blob', sha: blob.sha });
  }
  for (const [id, text] of finals) {
    const path = filePath(config, id);
    if (text === null) entries.push({ path, mode: '100644', type: 'blob', sha: null });
    else {
      const blob = await gh.post<{ sha: string }>(`/repos/${headRepo}/git/blobs`, { content: text, encoding: 'utf-8' });
      entries.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
    }
  }
  const parent = await gh.get<{ tree: { sha: string } }>(`/repos/${sourceRepo}/git/commits/${parentSha}`);
  const tree = await gh.post<{ sha: string }>(`/repos/${headRepo}/git/trees`, { base_tree: parent.tree.sha, tree: entries });
  const message = `${input.title}\n\n${input.body}`.trim();
  const commit = await gh.post<{ sha: string }>(`/repos/${headRepo}/git/commits`, { message, tree: tree.sha, parents: [parentSha] });

  say(existing ? 'Adding to your open pull request…' : 'Creating your branch…');
  const refPath = `/repos/${headRepo}/git/refs/heads/${branch}`;
  if (existing) {
    await gh.patch(refPath, { sha: commit.sha, force: false });
  } else if (await gh.tryGet(`/repos/${headRepo}/git/ref/heads/${branch}`)) {
    await gh.patch(refPath, { sha: commit.sha, force: true }); // leftover branch from a finished PR
  } else {
    await gh.post(`/repos/${headRepo}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
  }

  if (existing) {
    return { status: 'submitted', prUrl: existing.html_url, prNumber: existing.number, appended: true, files: finals.size, committed, mediaFiles: uploads.length, committedMedia: uploads.map((u) => u.path), existingMedia };
  }
  say('Opening the pull request…');
  const pr = await gh.post<{ number: number; html_url: string }>(`/repos/${config.repo}/pulls`, {
    title: input.title,
    head: headRepo === config.repo ? branch : `${headOwner}:${branch}`,
    base: config.branch,
    body: input.body,
    maintainer_can_modify: true,
  });
  return { status: 'submitted', prUrl: pr.html_url, prNumber: pr.number, appended: false, files: finals.size, committed, mediaFiles: uploads.length, committedMedia: uploads.map((u) => u.path), existingMedia };
}
