// An in-memory stand-in for the slice of the GitHub REST API that src/github.ts uses.
// It enforces permissions and fast-forward rules so the tests mean something, and it shares one
// object store across a repo and its forks, like GitHub does.
import { createHash } from 'node:crypto';
import { merge3 } from '../../src/merge.ts';

interface Pr {
  number: number;
  state: 'open' | 'closed';
  title: string;
  body: string;
  headRef: string;
  headOwner: string;
  headRepo: string;
  baseRef: string;
  html_url: string;
}
interface Repo {
  full: string;
  defaultBranch: string;
  refs: Map<string, string>; // "heads/main" -> commit sha
  writers: Set<string>;
  prs: Pr[];
  forkOf?: string;
}
interface Commit { tree: string; parents: string[]; message: string }

export function createFakeGitHub(tokens: Record<string, string>) {
  const blobs = new Map<string, string | Buffer>(); // text blobs are strings; uploaded files are Buffers
  const trees = new Map<string, Map<string, string>>(); // tree sha -> path -> blob sha
  const commits = new Map<string, Commit>();
  const repos = new Map<string, Repo>();
  const requests: { method: string; path: string; user: string }[] = [];
  let n = 0;
  const sha = (kind: string) => createHash('sha1').update(`${kind}${++n}`).digest('hex');

  // Real git blob ids (sha1 of "blob <size>\0<bytes>"), as GitHub assigns, so identical files share one.
  const putBlob = (content: string | Buffer) => {
    const bytes = typeof content === 'string' ? Buffer.from(content) : content;
    const s = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    blobs.set(s, content);
    return s;
  };
  const mkTree = (files: Map<string, string>) => {
    const s = sha('tree');
    trees.set(s, new Map(files));
    return s;
  };
  const mkCommit = (tree: string, parents: string[], message: string) => {
    const s = sha('commit');
    commits.set(s, { tree, parents, message });
    return s;
  };
  const filesOf = (commitSha: string) => trees.get(commits.get(commitSha)!.tree)!;
  const ancestors = (of: string): string[] => {
    const seen: string[] = [];
    const queue = [of];
    while (queue.length) {
      const c = queue.shift()!;
      if (seen.includes(c)) continue;
      seen.push(c);
      queue.push(...(commits.get(c)?.parents ?? []));
    }
    return seen; // nearest first
  };
  const isAncestor = (anc: string, of: string): boolean => ancestors(of).includes(anc);

  function addRepo(full: string, files: Record<string, string | Buffer>, writers: string[]) {
    const tree = mkTree(new Map(Object.entries(files).map(([p, c]) => [p, putBlob(c)])));
    const repo: Repo = { full, defaultBranch: 'main', refs: new Map(), writers: new Set(writers), prs: [] };
    repo.refs.set('heads/main', mkCommit(tree, [], 'initial'));
    repos.set(full, repo);
  }

  /** Simulates someone else landing a change on a branch (null deletes a file). */
  function commitFiles(full: string, changes: Record<string, string | Buffer | null>, message = 'upstream change', branch = 'main') {
    const repo = repos.get(full)!;
    const head = repo.refs.get(`heads/${branch}`)!;
    const files = new Map(filesOf(head));
    for (const [p, c] of Object.entries(changes)) {
      if (c === null) files.delete(p);
      else files.set(p, putBlob(c));
    }
    repo.refs.set(`heads/${branch}`, mkCommit(mkTree(files), [head], message));
  }

  function fileAt(full: string, branch: string, path: string): string | null {
    const head = repos.get(full)?.refs.get(`heads/${branch}`);
    if (!head) return null;
    const b = filesOf(head).get(path);
    const c = b === undefined ? undefined : blobs.get(b);
    return c === undefined ? null : typeof c === 'string' ? c : c.toString('latin1');
  }

  /** The file's bytes (for uploaded media), or null. */
  function bytesAt(full: string, branch: string, path: string): Buffer | null {
    const head = repos.get(full)?.refs.get(`heads/${branch}`);
    if (!head) return null;
    const b = filesOf(head).get(path);
    const c = b === undefined ? undefined : blobs.get(b);
    return c === undefined ? null : typeof c === 'string' ? Buffer.from(c) : c;
  }

  type Res = { status: number; body: unknown };
  const ok = (body: unknown, status = 200): Res => ({ status, body });
  const err = (status: number, message: string): Res => ({ status, body: { message } });

  function handle(method: string, urlStr: string, headers: Record<string, string>, bodyText?: string): Res {
    const url = new URL(urlStr);
    const path = decodeURIComponent(url.pathname);
    const auth = headers['authorization'] ?? headers['Authorization'] ?? '';
    const user = tokens[auth.replace(/^Bearer /, '')];
    if (!user) return err(401, 'Bad credentials');
    requests.push({ method, path, user });
    const body = bodyText ? JSON.parse(bodyText) : {};
    let m: RegExpMatchArray | null;

    if (method === 'GET' && path === '/user') return ok({ login: user });

    const repoMatch = path.match(/^\/repos\/([^/]+\/[^/]+)(\/.*)?$/);
    if (!repoMatch) return err(404, 'Not Found');
    const repo = repos.get(repoMatch[1]);
    const rest = repoMatch[2] ?? '';
    if (!repo) return err(404, 'Not Found');
    const canWrite = repo.writers.has(user);
    const needWrite = () => (canWrite ? null : err(403, 'Resource not accessible by personal access token'));

    if (method === 'GET' && rest === '') {
      return ok({
        full_name: repo.full, default_branch: repo.defaultBranch, permissions: { push: canWrite },
        fork: !!repo.forkOf, parent: repo.forkOf ? { full_name: repo.forkOf } : undefined,
      });
    }
    if (method === 'POST' && rest === '/forks') {
      const full = `${user}/${repo.full.split('/')[1]}`;
      if (!repos.has(full)) {
        repos.set(full, { full, defaultBranch: repo.defaultBranch, refs: new Map(repo.refs), writers: new Set([user]), prs: [], forkOf: repo.full });
      }
      return ok({ full_name: full }, 202);
    }
    if (method === 'GET' && (m = rest.match(/^\/git\/ref\/(heads\/.+)$/))) {
      const s = repo.refs.get(m[1]);
      return s ? ok({ ref: `refs/${m[1]}`, object: { sha: s } }) : err(404, 'Not Found');
    }
    if (method === 'GET' && (m = rest.match(/^\/git\/commits\/([0-9a-f]+)$/))) {
      const c = commits.get(m[1]);
      return c ? ok({ sha: m[1], tree: { sha: c.tree } }) : err(404, 'Not Found');
    }
    if (method === 'GET' && (m = rest.match(/^\/contents\/(.+)$/))) {
      const ref = url.searchParams.get('ref') ?? repo.defaultBranch;
      const commitSha = repo.refs.get(`heads/${ref}`) ?? ref;
      if (!commits.has(commitSha)) return err(404, 'No commit found for the ref');
      const b = filesOf(commitSha).get(m[1]);
      if (b === undefined) return err(404, 'Not Found');
      const c = blobs.get(b)!;
      return ok({ type: 'file', path: m[1], sha: b, encoding: 'base64', content: (typeof c === 'string' ? Buffer.from(c) : c).toString('base64') });
    }
    if (method === 'POST' && rest === '/git/blobs') {
      const denied = needWrite();
      if (denied) return denied;
      if (body.encoding === 'base64') return ok({ sha: putBlob(Buffer.from(body.content, 'base64')) }, 201);
      if (body.encoding !== 'utf-8') return err(422, 'only utf-8 and base64 supported by the fake');
      return ok({ sha: putBlob(body.content) }, 201);
    }
    if (method === 'POST' && rest === '/git/trees') {
      const denied = needWrite();
      if (denied) return denied;
      const baseCommitTree = trees.get(body.base_tree);
      if (!baseCommitTree) return err(422, 'base_tree not found');
      const files = new Map(baseCommitTree);
      for (const e of body.tree as { path: string; sha: string | null }[]) {
        if (e.sha === null) files.delete(e.path);
        else if (!blobs.has(e.sha)) return err(422, `blob ${e.sha} not found`);
        else files.set(e.path, e.sha);
      }
      return ok({ sha: mkTree(files) }, 201);
    }
    if (method === 'POST' && rest === '/git/commits') {
      const denied = needWrite();
      if (denied) return denied;
      if (!trees.has(body.tree)) return err(422, 'tree not found');
      return ok({ sha: mkCommit(body.tree, body.parents ?? [], body.message) }, 201);
    }
    if (method === 'POST' && rest === '/git/refs') {
      const denied = needWrite();
      if (denied) return denied;
      const name = String(body.ref).replace(/^refs\//, '');
      if (repo.refs.has(name)) return err(422, 'Reference already exists');
      if (!commits.has(body.sha)) return err(422, 'Object does not exist');
      repo.refs.set(name, body.sha);
      return ok({ ref: body.ref, object: { sha: body.sha } }, 201);
    }
    if (method === 'PATCH' && (m = rest.match(/^\/git\/refs\/(heads\/.+)$/))) {
      const denied = needWrite();
      if (denied) return denied;
      const old = repo.refs.get(m[1]);
      if (!old) return err(422, 'Reference does not exist');
      if (!commits.has(body.sha)) return err(422, 'Object does not exist');
      if (!body.force && !isAncestor(old, body.sha)) return err(422, 'Update is not a fast forward');
      repo.refs.set(m[1], body.sha);
      return ok({ object: { sha: body.sha } });
    }
    if (method === 'POST' && rest === '/merges') {
      // Merge `head` (a branch name or commit sha) into branch `base`, like GitHub's merges API.
      const denied = needWrite();
      if (denied) return denied;
      const baseSha = repo.refs.get(`heads/${body.base}`);
      const headSha = repo.refs.get(`heads/${body.head}`) ?? body.head;
      if (!baseSha || !commits.has(headSha)) return err(404, 'Not Found');
      if (isAncestor(headSha, baseSha)) return { status: 204, body: null };
      if (isAncestor(baseSha, headSha)) {
        repo.refs.set(`heads/${body.base}`, headSha);
        return ok({ sha: headSha }, 201);
      }
      const baseSet = new Set(ancestors(baseSha));
      const ancestor = ancestors(headSha).find((c) => baseSet.has(c))!;
      const [a, b, h] = [filesOf(ancestor), filesOf(baseSha), filesOf(headSha)];
      const merged = new Map<string, string>();
      for (const path of new Set([...a.keys(), ...b.keys(), ...h.keys()])) {
        const [ba, bb, bh] = [a.get(path), b.get(path), h.get(path)];
        let out: string | undefined;
        if (bb === bh) out = bb;
        else if (ba === bb) out = bh;
        else if (ba === bh) out = bb;
        else if (bb !== undefined && bh !== undefined) {
          const txt = (k: string) => String(blobs.get(k)!); // merges only involve text pages
          const r = merge3(ba ? txt(ba) : '', txt(bb), txt(bh));
          if (r.conflicts > 0) return err(409, 'Merge conflict');
          out = putBlob(r.text);
        } else return err(409, 'Merge conflict');
        if (out !== undefined) merged.set(path, out);
      }
      const mc = mkCommit(mkTree(merged), [baseSha, headSha], body.commit_message ?? 'merge');
      repo.refs.set(`heads/${body.base}`, mc);
      return ok({ sha: mc }, 201);
    }
    if (method === 'GET' && rest === '/pulls') {
      const [owner, ref] = (url.searchParams.get('head') ?? ':').split(/:(.*)/s);
      const list = repo.prs.filter((p) => p.state === (url.searchParams.get('state') ?? 'open') && p.headOwner === owner && p.headRef === ref);
      return ok(list.map(prJson));
    }
    if (method === 'POST' && rest === '/pulls') {
      const [owner, ref] = String(body.head).includes(':') ? String(body.head).split(/:(.*)/s) : [repo.full.split('/')[0], String(body.head)];
      const headRepoFull = owner === repo.full.split('/')[0] ? repo.full : `${owner}/${repo.full.split('/')[1]}`;
      const headRepo = repos.get(headRepoFull);
      if (!headRepo?.refs.has(`heads/${ref}`)) return err(422, 'head branch not found');
      if (!repo.refs.has(`heads/${body.base}`)) return err(422, 'base branch not found');
      if (repo.prs.some((p) => p.state === 'open' && p.headOwner === owner && p.headRef === ref)) return err(422, 'A pull request already exists');
      const pr: Pr = {
        number: repo.prs.length + 1, state: 'open', title: body.title, body: body.body ?? '', headRef: ref, headOwner: owner,
        headRepo: headRepoFull, baseRef: body.base, html_url: `https://github.com/${repo.full}/pull/${repo.prs.length + 1}`,
      };
      repo.prs.push(pr);
      return ok(prJson(pr), 201);
    }
    return err(404, `fake: unhandled ${method} ${path}`);
  }

  const prJson = (p: Pr) => ({ number: p.number, html_url: p.html_url, state: p.state, title: p.title, head: { ref: p.headRef, user: { login: p.headOwner } } });

  const fakeFetch: typeof fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const r = handle(init?.method ?? 'GET', String(input), headers, init?.body as string | undefined);
    // A 204 must have no body, or the Response constructor throws.
    return new Response(r.status === 204 ? null : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  };

  return {
    fetch: fakeFetch, handle, addRepo, commitFiles, fileAt, bytesAt, requests,
    repo: (full: string) => repos.get(full)!,
    commitCount: (full: string, branch: string) => {
      let c = 0; // length of the first-parent chain
      for (let s: string | null = repos.get(full)?.refs.get(`heads/${branch}`) ?? null; s; s = commits.get(s)?.parents[0] ?? null) c++;
      return c;
    },
    writes: () => requests.filter((r) => r.method !== 'GET').length,
  };
}
