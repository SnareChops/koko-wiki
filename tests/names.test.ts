import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNameIndex, resolveName, normalizeName, duplicateTitles, splitWikiLink, extractWikiLinks } from '../src/names.ts';

const pages = [
  { id: 'index', title: 'Welcome' },
  { id: 'guides/getting-started', title: 'Getting started' },
  { id: 'guides/search-internals', title: 'Search internals' },
  { id: 'koko/overview', title: 'Overview' },
  { id: 'guides/overview', title: 'Overview' },
];
const idx = buildNameIndex(pages);

test('a name matches a page title, ignoring case, spacing and - _', () => {
  for (const n of ['Getting started', 'getting STARTED', '  getting   started ', 'getting-started', 'Getting_Started']) {
    assert.deepEqual(resolveName(idx, n), { status: 'found', id: 'guides/getting-started' }, n);
  }
});

test('the link keeps working when the page moves, as long as its title stays', () => {
  const moved = buildNameIndex(pages.map((p) => (p.id === 'guides/getting-started' ? { ...p, id: 'help/start-here' } : p)));
  assert.deepEqual(resolveName(moved, 'Getting started'), { status: 'found', id: 'help/start-here' });
});

test('a name can also be a page path, which is how to pick between pages that share a title', () => {
  assert.deepEqual(resolveName(idx, 'guides/search-internals'), { status: 'found', id: 'guides/search-internals' });
  assert.deepEqual(resolveName(idx, 'Overview'), { status: 'ambiguous', ids: ['guides/overview', 'koko/overview'] });
  assert.deepEqual(resolveName(idx, 'koko/overview'), { status: 'found', id: 'koko/overview' });
});

test('unknown names are missing', () => {
  assert.deepEqual(resolveName(idx, 'Nope'), { status: 'missing' });
  assert.deepEqual(resolveName(idx, ''), { status: 'missing' });
});

test('duplicateTitles reports shared titles', () => {
  assert.deepEqual([...duplicateTitles(pages)], [['overview', ['guides/overview', 'koko/overview']]]);
  assert.equal(duplicateTitles(pages.slice(0, 3)).size, 0);
});

test('normalizeName', () => {
  assert.equal(normalizeName('  Ünï  Code_x-y '), 'ünï code x y');
});

test('splitWikiLink: "Name|label"', () => {
  assert.deepEqual(splitWikiLink('A'), { name: 'A', label: 'A' });
  assert.deepEqual(splitWikiLink(' A | the label '), { name: 'A', label: 'the label' });
  assert.deepEqual(splitWikiLink('A|'), { name: 'A', label: 'A' });
  assert.deepEqual(splitWikiLink('|x'), { name: '', label: 'x' });
});

test('extractWikiLinks ignores code', () => {
  const md = 'See [[One]] and [[Two|second]].\n\n`[[no]]`\n\n```\n[[nope]]\n```\n[[Three]]';
  assert.deepEqual(extractWikiLinks(md), ['One', 'Two', 'Three']);
});
