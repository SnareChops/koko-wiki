import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, routeHash, resolveLink } from '../src/route.ts';

test('parseRoute', () => {
  assert.deepEqual(parseRoute(''), { id: 'index', anchor: '' });
  assert.deepEqual(parseRoute('#/'), { id: 'index', anchor: '' });
  assert.deepEqual(parseRoute('#/guides/setup'), { id: 'guides/setup', anchor: '' });
  assert.deepEqual(parseRoute('#/guides/setup/'), { id: 'guides/setup', anchor: '' });
  assert.deepEqual(parseRoute('#/guides/setup#top'), { id: 'guides/setup', anchor: 'top' });
  assert.deepEqual(parseRoute('#/#sec'), { id: 'index', anchor: 'sec' });
  assert.deepEqual(parseRoute('#/a%20b#x%20y'), { id: 'a b', anchor: 'x y' });
  assert.deepEqual(parseRoute('#/guides/setup?edit'), { id: 'guides/setup', anchor: '' }); // legacy links still open the page
});

test('parseRoute survives malformed escapes', () => {
  assert.doesNotThrow(() => parseRoute('#/%E0%A4%A'));
  assert.doesNotThrow(() => parseRoute('#/a#%E0%A4%A'));
});

test('routeHash round-trips through parseRoute', () => {
  for (const [id, anchor] of [['index', ''], ['a/b', ''], ['a', 'x'], ['index', 'y']] as const) {
    assert.deepEqual(parseRoute(routeHash(id, { anchor })), { id, anchor });
  }
  assert.equal(routeHash('index'), '#/');
});

test('resolveLink: fragments stay on the current page', () => {
  assert.equal(resolveLink('#sec', 'guides/setup'), '#/guides/setup#sec');
  assert.equal(resolveLink('#sec', 'index'), '#/#sec');
});

test('resolveLink: root-relative and page-relative', () => {
  assert.equal(resolveLink('/', 'guides/setup'), '#/');
  assert.equal(resolveLink('/guides/other', 'index'), '#/guides/other');
  assert.equal(resolveLink('guides/getting-started', 'index'), '#/guides/getting-started');
  assert.equal(resolveLink('sibling', 'guides/setup'), '#/guides/sibling');
  assert.equal(resolveLink('./sibling#x', 'guides/setup'), '#/guides/sibling#x');
  assert.equal(resolveLink('../index', 'guides/setup'), '#/');
  assert.equal(resolveLink('../../../x', 'a/b'), '#/x'); // cannot escape the root
  assert.equal(resolveLink('sibling.md', 'guides/setup'), '#/guides/sibling');
  assert.equal(resolveLink('other?x=1', 'index'), '#/other');
});

test('resolveLink: externals, files and existing routes are left alone', () => {
  for (const h of ['https://x.dev/a', 'mailto:a@b.c', '//cdn.x/y', 'files/manual.pdf', '/img/a.png', '#/guides/x', '', 'tel:123']) {
    assert.equal(resolveLink(h, 'index'), null, h);
  }
});
