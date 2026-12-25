import { test } from 'node:test';
import assert from 'node:assert/strict';
import MiniSearch from 'minisearch';
import { indexOptions, searchOptions } from '../src/search-options.ts';
import { makeDoc } from '../src/page-info.ts';
import { applyOverlay } from '../src/search.ts';

const live = () => {
  const ms = new MiniSearch(indexOptions);
  ms.addAll([
    makeDoc('apples', '# Apples\n\nCrunchy red fruit.'),
    makeDoc('pears', '# Pears\n\nSweet green fruit.'),
    makeDoc('plums', '# Plums\n\nPurple fruit.'),
  ]);
  return ms;
};
const ids = (ms: MiniSearch, q: string) => ms.search(q, searchOptions).map((r) => r.id).sort();

test('a modified draft replaces the live version in results', () => {
  const ms = applyOverlay(live(), [makeDoc('pears', '# Pears\n\nNow about bananas.')], ['pears']);
  assert.deepEqual(ids(ms, 'bananas'), ['pears']);
  assert.deepEqual(ids(ms, 'sweet'), []); // old text is gone
});

test('a new draft page becomes searchable', () => {
  const ms = applyOverlay(live(), [makeDoc('kiwis', '# Kiwis\n\nFuzzy fruit.')], ['kiwis']);
  assert.deepEqual(ids(ms, 'fuzzy'), ['kiwis']);
  assert.deepEqual(ids(ms, 'fruit'), ['apples', 'kiwis', 'pears', 'plums']);
});

test('a deleted draft hides the live page', () => {
  const ms = applyOverlay(live(), [], ['plums']);
  assert.deepEqual(ids(ms, 'purple'), []);
  assert.deepEqual(ids(ms, 'fruit'), ['apples', 'pears']);
});

test('no drafts leaves the index untouched', () => {
  assert.deepEqual(ids(applyOverlay(live(), [], []), 'fruit'), ['apples', 'pears', 'plums']);
});

import { gzipSync } from 'node:zlib';
import { decodeIndex } from '../src/search.ts';

test('decodeIndex handles gzip and plain bytes', async () => {
  const json = JSON.stringify({ hello: 'wörld', n: 'x'.repeat(5000) });
  assert.equal(await decodeIndex(new Uint8Array(gzipSync(Buffer.from(json)))), json);
  assert.equal(await decodeIndex(new TextEncoder().encode(json)), json);
});

test('a gzipped index round-trips into a working MiniSearch', async () => {
  const ms = live();
  const bytes = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(ms))));
  const loaded = MiniSearch.loadJSON(await decodeIndex(bytes), indexOptions);
  assert.deepEqual(ids(loaded, 'purple'), ['plums']);
});
