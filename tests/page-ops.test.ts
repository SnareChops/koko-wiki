import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPageLinks, findRefs, maskCode, pageTarget, relativePath, relinkPage, rewriteWikiLinks } from '../src/page-links.ts';
import { planMove, planRename, validateTitle, linkHint, type PageOpsEnv, type PageText } from '../src/page-ops.ts';
import { makeDoc, setTitle } from '../src/page-info.ts';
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

// ---------------------------------------------------------------- setTitle

test('setTitle replaces the first level-1 heading, adds one when missing', () => {
  assert.equal(setTitle('# Guests\n\ntext\n\n# Other', 'Friends'), '# Friends\n\ntext\n\n# Other');
  assert.equal(setTitle('intro\n## Sub\n# Real\n', 'New'), 'intro\n## Sub\n# New\n');
  assert.equal(setTitle('# Guests\r\nbody', 'F'), '# F\r\nbody'); // line endings are kept
  assert.equal(setTitle('no heading here', 'Fresh'), '# Fresh\n\nno heading here');
  assert.equal(setTitle('#{.big} Guests', 'F'), '#{.big} F');
  assert.equal(makeDoc('x', setTitle('# A\n', 'My $& title')).title, 'My $& title');
});

test('validateTitle', () => {
  assert.equal(validateTitle('Friends'), null);
  assert.match(validateTitle('')!, /empty/);
  assert.match(validateTitle('A|B')!, /\[ \]/);
  assert.match(validateTitle('A [x]')!, /\[ \]/);
  assert.match(validateTitle('x'.repeat(200))!, /long/);
});

// ---------------------------------------------------------------- plans

function wiki(files: Record<string, string>, opts: { noHints?: boolean; drafts?: string[] } = {}) {
  const loads: string[] = [];
  const env: PageOpsEnv = {
    pages: () => Object.entries(files).map(([id, t]) => ({ id, title: makeDoc(id, t).title })),
    taken: (id) => id in files,
    hint: (id) => (opts.noHints || opts.drafts?.includes(id) ? null : linkHint(id, files[id]!, extractWikiLinks(files[id]!))),
    load: async (id): Promise<PageText | null> => { loads.push(id); return id in files ? { text: files[id]!, basis: files[id]! } : null; },
  };
  return { env, loads };
}

const FILES = {
  'koko/guests': '# Guests\n\nWho comes on stream. See [[Collabs]].\n',
  'koko/collabs': '# Collabs\n\nDeep in here: [[Guests]] again, and [[guests|the guests]], and `[[Guests]]` in code.\n',
  'koko/overview': '# Overview\n\nSee [[Collabs]] and [guests](guests).\n',
  'other/note': '# Note\n\n[[koko/guests]] by path and [[Guests]] by title. Link [g](../koko/guests).\n',
};

test('rename: rewrites only the pages that link to the old title, and reads only those', async () => {
  const { env, loads } = wiki(FILES);
  const r = await planRename(env, 'koko/guests', 'Guests', 'Friends');
  assert.ok('ok' in r);
  assert.deepEqual(r.ok.edits.map((e) => e.id).sort(), ['koko/collabs', 'other/note']);
  assert.deepEqual([...loads].sort(), ['koko/collabs', 'other/note']); // overview was never read
  const collabs = r.ok.edits.find((e) => e.id === 'koko/collabs')!;
  assert.equal(collabs.text, '# Collabs\n\nDeep in here: [[Friends]] again, and [[Friends|the guests]], and `[[Guests]]` in code.\n');
  assert.equal(collabs.basis, FILES['koko/collabs']);
  // the path form still works after a rename, so it is left alone
  assert.equal(r.ok.edits.find((e) => e.id === 'other/note')!.text, '# Note\n\n[[koko/guests]] by path and [[Friends]] by title. Link [g](../koko/guests).\n');
  assert.equal(r.ok.self(FILES['koko/guests']), '# Friends\n\nWho comes on stream. See [[Collabs]].\n');
  assert.equal(r.ok.self('# Guests\n\nI am [[Guests]].'), '# Friends\n\nI am [[Friends]].');
});

test('rename: without link hints every page is read (older builds)', async () => {
  const { env, loads } = wiki(FILES, { noHints: true });
  const r = await planRename(env, 'koko/guests', 'Guests', 'Friends');
  assert.ok('ok' in r);
  assert.equal(loads.length, 3);
  assert.deepEqual(r.ok.edits.map((e) => e.id).sort(), ['koko/collabs', 'other/note']);
});

test('rename: a page with a draft is read even though the build graph is stale', async () => {
  const files = { ...FILES, 'koko/overview': '# Overview\n\nNew draft mentions [[Guests]].\n' };
  const { env } = wiki(files, { drafts: ['koko/overview'] });
  const r = await planRename(env, 'koko/guests', 'Guests', 'Friends');
  assert.ok('ok' in r);
  assert.ok(r.ok.edits.some((e) => e.id === 'koko/overview' && e.text.includes('[[Friends]]')));
});

test('rename: refuses names that are taken, empty, or would break links', async () => {
  const { env } = wiki(FILES);
  assert.deepEqual(await planRename(env, 'koko/guests', 'Guests', 'collabs'), { error: 'Another page is already called "collabs".' });
  assert.ok('error' in (await planRename(env, 'koko/guests', 'Guests', '  ')));
  assert.ok('error' in (await planRename(env, 'koko/guests', 'Guests', 'a|b')));
});

test('rename: only the spelling changes -> nothing else to edit', async () => {
  const { env, loads } = wiki(FILES);
  const r = await planRename(env, 'koko/guests', 'Guests', 'GUESTS');
  assert.ok('ok' in r);
  assert.deepEqual(r.ok.edits, []);
  assert.equal(loads.length, 0);
  assert.equal(r.ok.self('# Guests\n'), '# GUESTS\n');
});

test('rename: a title shared with another page is not rewritten (it never meant this page)', async () => {
  const files = { 'a/x': '# Same\n', 'b/x': '# Same\n', 'c/y': '# Y\n\n[[Same]] [[a/x]]\n' };
  const { env } = wiki(files);
  const r = await planRename(env, 'a/x', 'Same', 'Different');
  assert.ok('ok' in r);
  assert.deepEqual(r.ok.edits, []);
});

test('move: links by path are re-pointed, links by title are untouched', async () => {
  const { env, loads } = wiki(FILES);
  const r = await planMove(env, 'koko/guests', 'people/guests');
  assert.ok('ok' in r);
  assert.deepEqual(r.ok.edits.map((e) => e.id).sort(), ['koko/overview', 'other/note']);
  assert.deepEqual([...loads].sort(), ['koko/overview', 'other/note']);
  assert.equal(r.ok.edits.find((e) => e.id === 'koko/overview')!.text, '# Overview\n\nSee [[Collabs]] and [guests](../people/guests).\n');
  assert.equal(
    r.ok.edits.find((e) => e.id === 'other/note')!.text,
    '# Note\n\n[[people/guests]] by path and [[Guests]] by title. Link [g](../people/guests).\n',
  );
  // the moved page's own links keep working from the new folder
  assert.equal(r.ok.self('# Guests\n\n[c](collabs) ![p](../media/a-1.png) [[Collabs]]\n'), '# Guests\n\n[c](../koko/collabs) ![p](../media/a-1.png) [[Collabs]]\n');
});

test('move: refuses the home page, bad, taken, or unchanged paths', async () => {
  const { env } = wiki(FILES);
  assert.match((await planMove(env, 'index', 'x') as { error: string }).error, /home/);
  assert.match((await planMove(env, 'koko/guests', 'Bad Path') as { error: string }).error, /lowercase/);
  assert.match((await planMove(env, 'koko/guests', 'koko/collabs') as { error: string }).error, /already a page/);
  assert.match((await planMove(env, 'koko/guests', 'koko/guests') as { error: string }).error, /already is/);
  assert.match((await planMove(env, 'koko/guests', 'index') as { error: string }).error, /home page/);
});

test('move: a link to the page from a page in the same folder stays relative', async () => {
  const files = { 'a/one': '# One\n\n[two](two) [[a/two]]\n', 'a/two': '# Two\n' };
  const { env } = wiki(files);
  const r = await planMove(env, 'a/two', 'b/two');
  assert.ok('ok' in r);
  assert.equal(r.ok.edits[0]!.text, '# One\n\n[two](../b/two) [[b/two]]\n');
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
