import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOrder, isEmptyOrder, mergeOrderText, moveWithin, ORDER_DRAFT_ID, parseOrder, renameInOrder, serializeOrder, withList } from '../src/order.ts';
import { buildTree } from '../src/nav-tree.ts';
import { DraftStore, memoryBackend } from '../src/drafts.ts';
import { defaultTitle, describeChanges, submitChanges } from '../src/github.ts';
import { createFakeGitHub } from './helpers/fake-github.ts';

const pages = ['index', 'models', 'streams', 'community', 'friends', 'wiki-internals', 'wiki-internals/markdown', 'wiki-internals/editing'].map((id) => ({ id, name: id.split('/').pop()! }));
const names = (nodes: { name: string }[]) => nodes.map((n) => n.name);

test('no order: folders first, then A to Z, home on top (as before)', () => {
  assert.deepEqual(names(buildTree(pages)), ['index', 'wiki-internals', 'community', 'friends', 'models', 'streams']);
});

test('listed entries come first in the listed order; the rest follow the usual way', () => {
  const tree = buildTree(pages, { '': ['streams', 'models'] });
  assert.deepEqual(names(tree), ['index', 'streams', 'models', 'wiki-internals', 'community', 'friends']);
});

test('a folder can sit among pages, and each folder has its own list', () => {
  const tree = buildTree(pages, { '': ['models', 'wiki-internals', 'streams'], 'wiki-internals': ['markdown', 'editing'] });
  assert.deepEqual(names(tree), ['index', 'models', 'wiki-internals', 'streams', 'community', 'friends']);
  assert.deepEqual(names(tree[2]!.children), ['markdown', 'editing']);
});

test('the home page stays first even if listed later; unknown and repeated names are ignored', () => {
  const tree = buildTree(pages, { '': ['streams', 'index', 'ghost', 'streams'] });
  assert.deepEqual(names(tree).slice(0, 2), ['index', 'streams']);
  assert.equal(tree.length, 6);
});

test('parseOrder is forgiving, serializeOrder is stable', () => {
  assert.deepEqual(parseOrder(null), {});
  assert.deepEqual(parseOrder('not json'), {});
  assert.deepEqual(parseOrder('[1,2]'), {});
  assert.deepEqual(parseOrder('{"": ["a", 3, "", "a/b", "c", "a"], "x": "nope", "y": []}'), { '': ['a', 'c'] });
  assert.equal(serializeOrder({ b: ['x'], '': ['index', 'm'], a: [] }), '{\n  "": [\n    "index",\n    "m"\n  ],\n  "b": [\n    "x"\n  ]\n}\n');
  assert.equal(serializeOrder({}), '{}\n');
  assert.ok(isEmptyOrder({}));
});

test('checkOrder (the build) is strict', () => {
  assert.equal(checkOrder('{"": ["a"], "f": ["b", "c"]}'), null);
  assert.match(checkOrder('{oops')!, /not valid JSON/);
  assert.match(checkOrder('[]')!, /must be an object/);
  assert.match(checkOrder('{"f": ["a/b"]}')!, /list of page or folder names/);
  assert.match(checkOrder('{"f": "a"}')!, /list of page or folder names/);
  assert.match(checkOrder('{"/f": ["a"]}')!, /not a folder path/);
});

test('moveWithin and withList', () => {
  assert.deepEqual(moveWithin(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveWithin(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.deepEqual(moveWithin(['a', 'b'], 5, 0), ['a', 'b']);
  assert.deepEqual(moveWithin(['a', 'b'], 0, 99), ['b', 'a']);
  assert.deepEqual(withList({ x: ['1'] }, 'y', ['2']), { x: ['1'], y: ['2'] });
  assert.deepEqual(withList({ x: ['1'] }, 'x', []), {});
});

test('renaming a page keeps its place in the menu', () => {
  const order = { '': ['a', 'b', 'c'], f: ['x', 'y'] };
  assert.deepEqual(renameInOrder(order, 'b', 'bb', false), { '': ['a', 'bb', 'c'], f: ['x', 'y'] });
  assert.deepEqual(renameInOrder(order, 'f/y', 'f/z', false), { '': ['a', 'b', 'c'], f: ['x', 'z'] });
  assert.equal(renameInOrder(order, 'b', 'f/b', false), order, 'a move needs nothing');
  assert.equal(renameInOrder(order, 'b', 'bb', true), order, 'a folder of that name is still there');
  assert.equal(renameInOrder(order, 'zzz', 'q', false), order, 'not listed');
});

test('merging two people\'s reorders: a folder I did not touch takes the site\'s list, one I did keeps mine', () => {
  const base = serializeOrder({ '': ['a', 'b', 'c'], f: ['x', 'y'] });
  const mine = serializeOrder({ '': ['c', 'b', 'a'], f: ['x', 'y'] });
  const theirs = serializeOrder({ '': ['b', 'a', 'c'], f: ['y', 'x'], g: ['q', 'r'] });
  assert.deepEqual(parseOrder(mergeOrderText(base, mine, theirs)), { '': ['c', 'b', 'a'], f: ['y', 'x'], g: ['q', 'r'] });
  assert.equal(mergeOrderText(null, mine, null), mine, 'no file on the site yet');
  // With no starting file, everything in mine counts as mine.
  assert.deepEqual(parseOrder(mergeOrderText(null, mine, theirs)), { '': ['c', 'b', 'a'], f: ['x', 'y'], g: ['q', 'r'] });
});

test('the store keeps the order beside the pages without mixing it into them', async () => {
  const store = await DraftStore.open('t', memoryBackend());
  await store.save('page', '# a', '# b');
  await store.save(ORDER_DRAFT_ID, null, serializeOrder({ '': ['x'] }));
  assert.deepEqual(store.list().map((d) => d.id), ['page']);
  assert.deepEqual(store.listAll().map((d) => d.id), [':order', 'page']);
  assert.equal(store.size, 2);
  await store.markSubmitted(store.listAll(), [{ id: ORDER_DRAFT_ID, text: '{}\n' }, { id: 'page', text: '# b' }], { number: 3, url: 'u' });
  assert.deepEqual(store.listPending().map((p) => p.id), ['page']);
  assert.equal(store.getPending(ORDER_DRAFT_ID)?.pr, 3);
  assert.equal(store.size, 0);
});

test('titles and descriptions mention a reorder', () => {
  const o = { id: ORDER_DRAFT_ID, base: null, text: '{}\n', updatedAt: 1 };
  const p = { id: 'page', base: '# a', text: '# b', updatedAt: 1 };
  assert.equal(defaultTitle([o]), 'Reorder the menu');
  assert.equal(defaultTitle([o, p]), 'Update 1 wiki page and reorder the menu');
  assert.equal(defaultTitle([o, p], 2), 'Update 1 wiki page, reorder the menu and add 2 files');
  assert.equal(defaultTitle([p]), 'Update page');
  assert.match(describeChanges([o, p]), /reordered the menu: `order\.json`\n- modified: `page`/);
});

test('submit: the order is committed as content/order.json, merged per folder with what is already there', async () => {
  const gh = createFakeGitHub({ 'tok-alice': 'alice' });
  const base = serializeOrder({ '': ['a', 'b'], f: ['x', 'y'] });
  const theirs = serializeOrder({ '': ['a', 'b'], f: ['y', 'x'] }); // someone else reordered folder f meanwhile
  gh.addRepo('acme/wiki', { 'content/index.md': '# Home\n', 'content/order.json': theirs }, ['alice']);
  const mine = serializeOrder({ '': ['b', 'a'], f: ['x', 'y'] });
  const out = await submitChanges({
    token: 'tok-alice', config: { repo: 'acme/wiki', branch: 'main', contentDir: 'content' },
    drafts: [{ id: ORDER_DRAFT_ID, base, text: mine, updatedAt: 1 }], title: 'T', body: 'B', fetch: gh.fetch, sleep: async () => {},
  });
  assert.equal(out.status, 'submitted');
  if (out.status !== 'submitted') return;
  assert.deepEqual(parseOrder(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/order.json')!), { '': ['b', 'a'], f: ['y', 'x'] });
  assert.equal(out.committed[0]!.id, ORDER_DRAFT_ID);
});

test('submit: a first order file is created', async () => {
  const gh = createFakeGitHub({ 'tok-alice': 'alice' });
  gh.addRepo('acme/wiki', { 'content/index.md': '# Home\n' }, ['alice']);
  const mine = serializeOrder({ '': ['b', 'a'] });
  const out = await submitChanges({
    token: 'tok-alice', config: { repo: 'acme/wiki', branch: 'main', contentDir: 'content' },
    drafts: [{ id: ORDER_DRAFT_ID, base: null, text: mine, updatedAt: 1 }], title: 'T', body: 'B', fetch: gh.fetch, sleep: async () => {},
  });
  assert.equal(out.status, 'submitted');
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/order.json'), mine);
});
