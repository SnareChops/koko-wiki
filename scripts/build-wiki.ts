// Walks content/, emits public/wiki/{manifest.json,search.json,content/**}.
import { readdir, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import MiniSearch from 'minisearch';
import { indexOptions, type Manifest } from '../src/search-options.ts';
import { makeDoc, validatePageId, type PageDoc } from '../src/page-info.ts';
import { parseConfig } from '../src/github.ts';
import { checkMediaFile, mediaKindOf, validateMediaPath } from '../src/media.ts';
import { TAGS, findTag } from '../src/tags.ts';
import { linkHint, type LinkHint } from '../src/page-ops.ts';
import { buildNameIndex, duplicateNames, extractWikiLinks, resolveName } from '../src/names.ts';
import { parseEmoteConfig } from '../src/emotes.ts';
import { ORDER_FILE, checkOrder, parseOrder, type Order } from '../src/order.ts';

const root = path.resolve(import.meta.dirname, '..');
const contentDir = path.join(root, 'content');
const outDir = path.join(root, 'public', 'wiki');

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name.startsWith('.')) continue; // .DS_Store, .gitkeep, ...
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const everything = (await walk(contentDir)).sort();
const files = everything.filter((f) => f.endsWith('.md'));
const mediaFiles = everything.filter((f) => !f.endsWith('.md') && mediaKindOf(f) !== null);
const orderPath = path.join(contentDir, ORDER_FILE); // the sidebar order: data, not a page
const ignored = everything.filter((f) => !f.endsWith('.md') && mediaKindOf(f) === null && f !== orderPath);
const docs: PageDoc[] = [];
const sources = new Map<string, string>();
const problems: string[] = [];

await rm(outDir, { recursive: true, force: true });

for (const file of files) {
  const rel = path.relative(contentDir, file).split(path.sep).join('/');
  const id = rel.replace(/\.md$/, '');
  const problem = validatePageId(id);
  if (problem) {
    problems.push(`content/${rel}: ${problem}`);
    continue;
  }
  const src = await readFile(file, 'utf8');
  docs.push(makeDoc(id, src));
  sources.set(id, src);
  const dest = path.join(outDir, 'content', rel);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, src);
}

// Images and audio are served as they are from wiki/content/. A bad name or a file that isn't what
// its extension claims fails the build, like an invalid page name, so it can't reach the site.
const media: string[] = [];
for (const file of mediaFiles) {
  const rel = path.relative(contentDir, file).split(path.sep).join('/');
  const nameProblem = validateMediaPath(rel);
  if (nameProblem) { problems.push(`content/${rel}: ${nameProblem}`); continue; }
  const bytes = await readFile(file);
  const check = checkMediaFile(rel, bytes);
  if (!check.ok) { problems.push(`content/${rel}: ${check.message}`); continue; }
  media.push(rel);
  const dest = path.join(outDir, 'content', rel);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, bytes);
}

// The sidebar order. Served as it is (the browser needs the exact text to submit changes to it) and
// summarised in the manifest, so the menu can be drawn without another request.
let order: Order | undefined;
if (everything.includes(orderPath)) {
  const text = await readFile(orderPath, 'utf8');
  const problem = checkOrder(text);
  if (problem) problems.push(`content/${ORDER_FILE}: ${problem}`);
  else {
    order = parseOrder(text);
    await mkdir(path.join(outDir, 'content'), { recursive: true });
    await writeFile(path.join(outDir, 'content', ORDER_FILE), text);
  }
}

if (problems.length > 0) {
  console.error(`wiki: ${problems.length} invalid page or media file(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

// Site settings for the browser (where edits are submitted). An empty `repo` turns submitting off.
let config: { repo?: string } = {};
try {
  config = JSON.parse(await readFile(path.join(root, 'wiki.config.json'), 'utf8'));
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
    console.error(`wiki: wiki.config.json is not valid JSON: ${(err as Error).message}`);
    process.exit(1);
  }
}
// In CI, default to the repository being built, so a fresh clone or fork submits to itself with no setup.
// An explicit "repo" in wiki.config.json always wins.
if (!config.repo && process.env.GITHUB_REPOSITORY) config.repo = process.env.GITHUB_REPOSITORY;
if (config.repo && !parseConfig(config)) {
  console.error('wiki: wiki.config.json "repo" must look like "owner/name".');
  process.exit(1);
}
// Emotes are loaded by each visitor's browser from 7TV (nothing is copied into the site), so all the
// site has to say is whose emotes. A mistake here would silently turn emotes off, so it fails the build.
if ((config as { emotes?: unknown }).emotes !== undefined && !parseEmoteConfig((config as { emotes?: unknown }).emotes)) {
  console.error('wiki: wiki.config.json "emotes" must look like {"provider": "7tv", "twitchId": "123456", "exclude": ["name", ...]}.');
  process.exit(1);
}
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'config.json'), JSON.stringify(config));

const index = new MiniSearch(indexOptions);
index.addAll(docs);

const links: Record<string, LinkHint> = {};
for (const [id, text] of sources) {
  const hint = linkHint(id, text, extractWikiLinks(text));
  if (hint.names.length > 0 || hint.pages.length > 0) links[id] = hint;
}
const manifest: Manifest = {
  pages: docs.map(({ id, name, tag }) => ({ id, name, ...(tag ? { tag } : {}) })),
  media: media.sort(),
  links,
  ...(order ? { order } : {}),
};
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest));
// Gzipped by us, not by the web server: a dumb static server won't do it. The odd extension
// keeps servers from adding their own Content-Encoding on top. Decoded in src/search.ts.
const rawIndex = Buffer.from(JSON.stringify(index));
const packed = gzipSync(rawIndex, { level: 9 });
await writeFile(path.join(outDir, 'search.bin'), packed);
// Links by name ([[Title]]) are resolved in the browser from the titles in the manifest. Here we only
// warn about links that will show up as broken, and titles that make a name ambiguous.
const nameIndex = buildNameIndex(docs);
const warnings: string[] = [];
for (const [name, ids] of duplicateNames(docs)) warnings.push(`${ids.join(', ')} all have the file name "${name}": [[${name}]] can't choose (link by path, e.g. [[${ids[0]}]])`);
for (const [id, text] of sources) {
  for (const name of new Set(extractWikiLinks(text))) {
    const r = resolveName(nameIndex, name);
    if (r.status === 'missing') warnings.push(`content/${id}.md: [[${name}]] matches no page`);
    else if (r.status === 'ambiguous') warnings.push(`content/${id}.md: [[${name}]] matches several pages (${r.ids.join(', ')})`);
  }
}
if (order) {
  // Names in the order file that match nothing are harmless (ignored), but usually a leftover worth cleaning up.
  const exists = (p: string) => docs.some((d) => d.id === p || d.id.startsWith(`${p}/`));
  for (const [folder, names] of Object.entries(order)) {
    for (const n of names) if (!exists(folder === '' ? n : `${folder}/${n}`)) warnings.push(`content/${ORDER_FILE}: "${folder === '' ? n : `${folder}/${n}`}" is listed but there is no such page or folder`);
  }
}
for (const d of docs) if (d.tag !== null && findTag(d.tag) === null) warnings.push(`content/${d.id}.md: unknown tag "${d.tag}" (known: ${TAGS.map((t) => t.id).join(', ')})`);
for (const w of warnings) console.warn(`wiki: warning: ${w}`);

console.log(`wiki: ${docs.length} pages indexed (search index ${rawIndex.length} -> ${packed.length} bytes gzipped), ${media.length} media file${media.length === 1 ? '' : 's'}`);
if (ignored.length > 0) console.log(`wiki: ignored ${ignored.length} other file(s) in content/ (only .md pages and ${'images/audio'} are published): ${ignored.slice(0, 3).map((f) => path.relative(contentDir, f)).join(', ')}${ignored.length > 3 ? ', ...' : ''}`);
