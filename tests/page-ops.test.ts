import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPageLinks, findRefs, maskCode, pageTarget, relativePath, relinkPage, rewriteWikiLinks } from '../src/page-links.ts';
import { planMove, planRename, validateName, linkHint, type PageOpsEnv, type PageText } from '../src/page-ops.ts';
import { pageName } from '../src/page-info.ts';
import { extractWikiLinks } from '../src/names.ts';

// ---------------------------------------------------------------- page-links

test('maskCode blanks code but keeps offsets', () => {
  const md = 'a `[[X]]` b\n```\n[[Y]]\n```\n[[Z]]';
  const m = maskCode(md);
  assert.equal(m.length, md.length);
  assert.ok(!m.includes('X') && !m.includes('Y') && m.includes('[[Z]]'));
});

test('rewriteWikiLinks changes the name, keeps the label, skips code', () => {
  const md = 'See [[Guests]] and [[guests|the guests]] and [[ Guests |x]]; `[[Guests]]` and [[Other]].\n```\n[[Guests]]\n```';
  const out = rewriteWikiLinks(md, (n) => (n.toLowerCase() === 'guests' ? 'Friends' : null));
  assert.equal(out, 'See [[Friends]] and [[Friends|the guests]] and [[Friends|x]]; `[[Guests]]` and [[Other]].\n```\n[[Guests]]\n```');
  assert.equal(rewriteWikiLinks('nothing here', () => 'x'), 'nothing here');
  assert.equal(rewriteWikiLinks('[[A]] [[B]]', () => null), '[[A]] [[B]]');
});

test('findRefs lists links and media outside code, once each', () => {
  const md = '[a](x/y) ![pic](m/p.png) `[no](code)` ![s]{w=2}(song.mp3)\n```\n[no](block)\n```';
  const refs = findRefs(md);
  assert.deepEqual(refs.map((r) => [r.kind, r.url]), [['link', 'x/y'], ['media', 'm/p.png'], ['media', 'song.mp3']]);
  for (const r of refs) assert.equal(md.slice(r.start, r.end), r.url);
});

test('pageTarget resolves like the renderer does', () => {
  assert.equal(pageTarget('../guides/setup', 'a/b'), 'guides/setup');
  assert.equal(pageTarget('c.md#top', 'a/b'), 'a/c');
  assert.equal(pageTarget('/x/y', 'a/b'), 'x/y');
  assert.equal(pageTarget('#section', 'a/b'), null);
  assert.equal(pageTarget('https://example.com', 'a/b'), null);
  assert.equal(pageTarget('files/manual.pdf', 'a/b'), null);
});

test('extractPageLinks: other pages only, unique, ignoring code', () => {
  assert.deepEqual(extractPageLinks('[a](c) [b](c) [s](b) `[x](zz)`', 'a/b').sort(), ['a/c']);
});

test('relativePath', () => {
  assert.equal(relativePath('a/b', 'a/c'), 'c');
  assert.equal(relativePath('a/b', 'c/d'), '../c/d');
  assert.equal(relativePath('x', 'a/c'), 'a/c');
  assert.equal(relativePath('a/b/c', 'a/d'), '../d');
  assert.equal(relativePath('a/b', 'a/b/c'), 'b/c');
  assert.equal(relativePath('a/b/c', 'a/b'), '../b');
});

test('relinkPage: links to a moved page are retargeted, in the style they were written', () => {
  const retarget = (id: string) => (id === 'koko/sources' ? 'data/sources' : id);
  const md = 'rel [a](sources) md [b](sources.md#x) abs [c](/koko/sources) other [d](overview) ext [e](https://x.org) anchor [f](#s)';
  assert.equal(
    relinkPage(md, 'koko/page', 'koko/page', retarget),
    'rel [a](../data/sources) md [b](../data/sources.md#x) abs [c](/data/sources) other [d](overview) ext [e](https://x.org) anchor [f](#s)',
  );
  assert.equal(relinkPage('nothing [x](overview)', 'koko/page', 'koko/page', retarget), 'nothing [x](overview)');
});

test('relinkPage: the moved page keeps reaching the same pages and media from its new folder', () => {
  const md = '[a](sources) [b](/koko/models) ![p](../media/pic-1.png) ![q](/media/abs-2.png) [me](page#x) [up](../index)';
  const out = relinkPage(md, 'koko/page', 'guides/deep/page', (id) => (id === 'koko/page' ? 'guides/deep/page' : id));
  assert.equal(out, '[a](../../koko/sources) [b](/koko/models) ![p](../../media/pic-1.png) ![q](/media/abs-2.png) [me](page#x) [up](../../index)');
});

// ---------------------------------------------------------------- plans

function wiki(files: Record<string, string>, opts: { noHints?: boolean; drafts?: string[] } = {}) {
  const loads: string[] = [];
  const env: PageOpsEnv = {
    pages: () => Object.keys(files).map((id) => ({ id, name: pageName(id) })),
    taken: (id) => id in files,
    hint: (id) => (opts.noHints || opts.drafts?.includes(id) ? null : linkHint(id, files[id]!, extractWikiLinks(files[id]!))),
    load: async (id): Promise<PageText | null> => { loads.push(id); return id in files ? { text: files[id]!, basis: files[id]! } : null; },
  };
  return { env, loads };
}

const FILES = {
  'index': '# KokoNuts Wiki\n\nStart at [[Getting started]].\n',
  'koko/getting-started': '# Welcome\n\nA friendly start. See [[Collabs]] and [the overview](overview).\n\n![pic](../media/live-1.png)\n\nSelf: [[Getting started]].\n',
  'koko/collabs': '# Collabs\n\nDeep: [[Getting started]] again, [[getting-started|the start]], `[[Getting started]]` in code.\n',
  'koko/overview': '# Overview\n\nRead [the start](getting-started) and [[Collabs]].\n',
  'other/note': '# Note\n\nBy path [[koko/getting-started]], by name [[Getting started]], link [g](../koko/getting-started.md#top).\n',
};

test('rename: the FILE changes name, in the same folder; the heading is left alone', async () => {
  const { env } = wiki(FILES);
  const r = await planRename(env, 'koko/getting-started', 'Welcome');
  assert.ok('ok' in r);
  assert.equal(r.ok.newId, 'koko/welcome');
  const text = r.ok.self(FILES['koko/getting-started']);
  assert.ok(text.startsWith('# Welcome\n\nA friendly start.'), text); // still the article's own heading
  assert.ok(text.includes('Self: [[Welcome]].'));
  assert.ok(text.includes('![pic](../media/live-1.png)')); // same folder: relative paths unchanged
});

test('rename: links by name become links to the new name, label kept, code untouched; only affected pages are read', async () => {
  const { env, loads } = wiki(FILES);
  const r = await planRename(env, 'koko/getting-started', 'Welcome');
  assert.ok('ok' in r);
  assert.deepEqual(r.ok.edits.map((e) => e.id).sort(), ['index', 'koko/collabs', 'koko/overview', 'other/note']);
  const by = (id: string) => r.ok.edits.find((e) => e.id === id)!.text;
  assert.equal(by('index'), '# KokoNuts Wiki\n\nStart at [[Welcome]].\n');
  assert.equal(by('koko/collabs'), '# Collabs\n\nDeep: [[Welcome]] again, [[Welcome|the start]], `[[Getting started]]` in code.\n');
  assert.equal(by('koko/overview'), '# Overview\n\nRead [the start](welcome) and [[Collabs]].\n'); // a link by PATH changes too: the file moved
  assert.equal(by('other/note'), '# Note\n\nBy path [[koko/welcome]], by name [[Welcome]], link [g](../koko/welcome.md#top).\n');
  assert.ok(!loads.includes('koko/getting-started')); // the page itself is the editor's business
});

test('rename: input is a name or a slug; "/" is refused (that is Move)', async () => {
  const { env } = wiki(FILES);
  const r1 = await planRename(env, 'koko/collabs', 'Team ups');
  assert.ok('ok' in r1 && r1.ok.newId === 'koko/team-ups');
  const r2 = await planRename(env, 'koko/collabs', 'team_ups');
  assert.ok('ok' in r2 && r2.ok.newId === 'koko/team_ups');
  assert.match((await planRename(env, 'koko/collabs', 'a/b') as { error: string }).error, /Move/);
  assert.match((await planRename(env, 'koko/collabs', '   ') as { error: string }).error, /empty/);
  assert.match((await planRename(env, 'koko/collabs', 'Q&A!') as { error: string }).error, /lowercase/);
});

test('rename: refuses a name another page has, the home page, an unchanged name, a taken file', async () => {
  const { env } = wiki(FILES);
  assert.match((await planRename(env, 'other/note', 'Overview') as { error: string }).error, /already called "Overview"/); // a page elsewhere has that name
  assert.match((await planRename(env, 'koko/collabs', 'Overview') as { error: string }).error, /already a page at "koko\/overview"/); // same folder: the file exists
  assert.match((await planRename(env, 'index', 'start') as { error: string }).error, /home page/);
  assert.match((await planRename(env, 'koko/collabs', 'collabs') as { error: string }).error, /already its name/);
});

test('rename: without link hints every page is read (older builds); pages with drafts are read even if the build says no', async () => {
  const { env, loads } = wiki(FILES, { noHints: true });
  const r = await planRename(env, 'koko/getting-started', 'Welcome');
  assert.ok('ok' in r);
  assert.equal(loads.length, 4);
  const files = { ...FILES, 'koko/overview': '# Overview\n\nA new draft says [[Getting started]].\n' };
  const { env: e2 } = wiki(files, { drafts: ['koko/overview'] });
  const r2 = await planRename(e2, 'koko/getting-started', 'Welcome');
  assert.ok('ok' in r2 && r2.ok.edits.some((e) => e.id === 'koko/overview' && e.text.includes('[[Welcome]]')));
});

test('rename: a name shared with another page is not rewritten (it never meant this page)', async () => {
  const files = { 'a/same': '# One\n', 'b/same': '# Two\n', 'c/y': '# Y\n\n[[Same]] [[a/same]]\n' };
  const { env } = wiki(files);
  const r = await planRename(env, 'a/same', 'different');
  assert.ok('ok' in r);
  assert.deepEqual(r.ok.edits.map((e) => [e.id, e.text]), [['c/y', '# Y\n\n[[Same]] [[a/different]]\n']]); // only the by-path one followed
});

test('move: the name stays, so links by name are untouched; links by path follow the file', async () => {
  const { env, loads } = wiki(FILES);
  const r = await planMove(env, 'koko/getting-started', 'help/basics');
  assert.ok('ok' in r);
  assert.equal(r.ok.newId, 'help/basics/getting-started');
  assert.deepEqual(r.ok.edits.map((e) => e.id).sort(), ['koko/overview', 'other/note']);
  assert.ok(!loads.includes('koko/collabs') && !loads.includes('index')); // they only link by name
  assert.equal(r.ok.edits.find((e) => e.id === 'koko/overview')!.text, '# Overview\n\nRead [the start](../help/basics/getting-started) and [[Collabs]].\n');
  assert.equal(
    r.ok.edits.find((e) => e.id === 'other/note')!.text,
    '# Note\n\nBy path [[help/basics/getting-started]], by name [[Getting started]], link [g](../help/basics/getting-started.md#top).\n',
  );
  // the moved page's own relative links and media keep working from the new folder
  assert.equal(r.ok.self('# W\n\n[c](collabs) ![p](../media/a-1.png) [[Collabs]]\n'), '# W\n\n[c](../../koko/collabs) ![p](../../media/a-1.png) [[Collabs]]\n');
});

test('move: to the top level (empty folder); form input is cleaned up', async () => {
  const { env } = wiki(FILES);
  const r = await planMove(env, 'koko/collabs', '');
  assert.ok('ok' in r && r.ok.newId === 'collabs');
  const r2 = await planMove(env, 'koko/collabs', 'People/Our Friends/');
  assert.ok('ok' in r2 && r2.ok.newId === 'people/our-friends/collabs');
});

test('move: refuses the home page, a bad folder, a taken place, staying put', async () => {
  const { env } = wiki({ ...FILES, 'other/collabs': '# c' });
  assert.match((await planMove(env, 'index', 'x') as { error: string }).error, /home page/);
  assert.match((await planMove(env, 'koko/collabs', 'Bad_Folder!') as { error: string }).error, /lowercase/);
  assert.match((await planMove(env, 'koko/collabs', 'other') as { error: string }).error, /already a page/);
  assert.match((await planMove(env, 'koko/collabs', 'koko') as { error: string }).error, /already its name and place/);
});

test('move: a link from the same folder stays relative', async () => {
  const files = { 'a/one': '# One\n\n[two](two) [[a/two]]\n', 'a/two': '# Two\n' };
  const { env } = wiki(files);
  const r = await planMove(env, 'a/two', 'b');
  assert.ok('ok' in r);
  assert.equal(r.ok.edits[0]!.text, '# One\n\n[two](../b/two) [[b/two]]\n');
});

test('validateName', () => {
  assert.equal(validateName('Welcome'), null);
  assert.match(validateName('')!, /empty/);
  assert.match(validateName('a/b')!, /Move/);
});

import { searchTermsForId } from '../src/page-info.ts';
test('searchTermsForId: the end of the address, as words', () => {
  assert.equal(searchTermsForId('guides/getting-started'), 'getting started');
  assert.equal(searchTermsForId('Old_Page.md'), 'Old Page');
  assert.equal(searchTermsForId('guests'), 'guests');
  assert.equal(searchTermsForId('koko/'), 'koko');
  assert.equal(searchTermsForId('\0'), '');
  assert.equal(searchTermsForId('a/--/'), 'a');
});

test('rewriteWikiLinks skips a link whose bracket is escaped, but not one after an escaped backslash', () => {
  assert.equal(rewriteWikiLinks('\\[[Old]] and [[Old]] and \\\\[[Old]]', (n) => (n === 'Old' ? 'New' : null)), '\\[[Old]] and [[New]] and \\\\[[New]]');
});
