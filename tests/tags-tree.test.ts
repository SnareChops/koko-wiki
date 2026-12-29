import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFrontmatter, stripFrontmatter, tagOf, withTag } from '../src/frontmatter.ts';
import { TAGS, findTag, tagChip } from '../src/tags.ts';
import { buildTree, foldersOf, labelOf } from '../src/nav-tree.ts';
import { makeDoc, plainText } from '../src/page-info.ts';
import { parse } from '../src/parser.ts';

test('frontmatter: only a well-formed block at the very start counts', () => {
  assert.equal(tagOf('---\ntag: help-wanted\n---\n\n# T\n'), 'help-wanted');
  assert.equal(tagOf('# T\n\n---\ntag: x\n---\n'), null); // not at the start
  assert.equal(readFrontmatter('---\nnot a setting\n---\n'), null);
  assert.equal(readFrontmatter('---\ntag: x\n'), null); // never closed
  assert.deepEqual(readFrontmatter('--- \ntag: x\n---')?.lines, ['tag: x']); // trailing space on a fence is fine
  assert.equal(tagOf('---\ntag: "needs-updating"\n---\n'), 'needs-updating');
  assert.equal(tagOf('---\ntag:\n---\nhi'), null);
  assert.equal(tagOf('---\ntitle: x\n---\nhi'), null);
  assert.equal(stripFrontmatter('---\ntag: a\n---\n\n# T\n').trim(), '# T');
  assert.equal(stripFrontmatter('plain'), 'plain');
  assert.equal(stripFrontmatter('---\n---\nx'), 'x'); // an empty block
});

test('withTag: add, change, remove; other settings and line endings kept', () => {
  assert.equal(withTag('# T\n\nbody\n', 'help-wanted'), '---\ntag: help-wanted\n---\n\n# T\n\nbody\n');
  assert.equal(withTag('---\ntag: a\n---\n\n# T\n', 'b'), '---\ntag: b\n---\n\n# T\n');
  assert.equal(withTag('---\ntag: a\n---\n\n# T\n', null), '# T\n');
  assert.equal(withTag('---\ntag: a\nother: 1\n---\n\n# T\n', null), '---\nother: 1\n---\n\n# T\n');
  assert.equal(withTag('---\nother: 1\n---\n# T\n', 'b'), '---\ntag: b\nother: 1\n---\n\n# T\n');
  assert.equal(withTag('---\r\ntag: a\r\n---\r\n\r\n# T\r\n', 'b'), '---\r\ntag: b\r\n---\r\n\r\n# T\r\n');
  assert.equal(withTag('# T\n', null), '# T\n');
  const once = withTag('# T\n', 'x');
  assert.equal(withTag(withTag(once, 'y'), null), '# T\n'); // add, change, remove returns to the start
});

test('the settings block is not drawn, not searched, and does not change the name', () => {
  const md = '---\ntag: help-wanted\n---\n\n# Real title\n\nBody text.\n';
  assert.equal(parse(md), parse('# Real title\n\nBody text.\n'));
  assert.ok(!plainText(md).includes('help-wanted'));
  const doc = makeDoc('x', md);
  assert.equal(doc.name, 'X'); // the name is the file's, not the heading's
  assert.equal(doc.tag, 'help-wanted');
  assert.equal(makeDoc('x', '# T').tag, null);
  assert.equal(parse('---\n\ntext\n\n---\n'), '<p>---</p>\n<p>text</p>\n<p>---</p>'); // not a settings block: drawn as before
});

test('tags: the list in code is what is known; chips are escaped', () => {
  assert.ok(TAGS.length >= 2 && new Set(TAGS.map((t) => t.id)).size === TAGS.length);
  assert.equal(findTag('help-wanted')?.label, 'Help wanted');
  assert.equal(findTag('nope'), null);
  assert.equal(findTag(null), null);
  assert.equal(tagChip(null), '');
  assert.match(tagChip({ id: 'a"b', label: '<b>', tone: 'ok' }), /data-tag="a&quot;b">&lt;b&gt;</);
  for (const t of TAGS) assert.match(t.id, /^[a-z][a-z0-9-]*$/); // safe to write in a page's `tag:` line
});

const P = (...ids: string[]) => ids.map((id) => ({ id, name: id.split('/').pop()!.replace(/^./, (c) => c.toUpperCase()) }));
const shape = (nodes: ReturnType<typeof buildTree>): unknown[] => nodes.map((n) => (n.children.length ? { [n.path]: shape(n.children) } : n.path));

test('nav tree: mirrors the folders; folders first; home on top', () => {
  const tree = buildTree(P('zebra', 'index', 'guides/setup', 'guides/advanced/tuning', 'about', 'guides/intro'));
  assert.deepEqual(shape(tree), ['index', { guides: [{ 'guides/advanced': ['guides/advanced/tuning'] }, 'guides/intro', 'guides/setup'] }, 'about', 'zebra']);
});

test('nav tree: a page with the folder\'s name is its landing page', () => {
  const tree = buildTree(P('koko', 'koko/models', 'koko/streams'));
  assert.equal(tree.length, 1);
  assert.equal(tree[0]!.page?.id, 'koko');
  assert.equal(labelOf(tree[0]!), 'Koko');
  assert.deepEqual(tree[0]!.children.map((c) => c.path), ['koko/models', 'koko/streams']);
});

test('nav tree: a folder with no page of its own is labelled from its name', () => {
  const tree = buildTree(P('some-stuff/a'));
  assert.equal(tree[0]!.page, undefined);
  assert.equal(labelOf(tree[0]!), 'Some stuff');
});

test('nav tree: ordering ignores case and understands numbers', () => {
  assert.deepEqual(shape(buildTree([{ id: 'b', name: 'banana' }, { id: 'a', name: 'Apple' }, { id: 'c10', name: 'Part 10' }, { id: 'c2', name: 'Part 2' }])), ['a', 'b', 'c2', 'c10']);
});

test('foldersOf', () => {
  assert.deepEqual(foldersOf('a/b/c'), ['a', 'a/b']);
  assert.deepEqual(foldersOf('top'), []);
});
