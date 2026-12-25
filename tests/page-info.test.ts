import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePageId, slugify, makeDoc, defaultTitle, plainText } from '../src/page-info.ts';

test('valid and invalid page ids', () => {
  for (const ok of ['index', 'guides/getting-started', 'a_b/c-d/e1']) assert.equal(validatePageId(ok), null, ok);
  for (const bad of ['', 'Upper', 'a b', '../x', 'a//b', '/a', 'a/', 'a.md', '-a', 'a--b', 'wiki/x', 'assets', 'a/./b']) {
    assert.notEqual(validatePageId(bad), null, bad);
  }
});

test('slugify', () => {
  assert.equal(slugify('  My New Page/ '), 'my-new-page');
  assert.equal(slugify('/Guides//Setup Steps/'), 'guides/setup-steps');
});

test('defaultTitle', () => {
  assert.equal(defaultTitle('guides/getting-started'), 'Getting started');
});

test('makeDoc extracts title (including {attrs} headings), headings and plain text', () => {
  const d = makeDoc('p', '#{id=top} My **Title**\n\nSome *text* with [a link]{class=x}(/y).\n\n## Sub');
  assert.equal(d.title, 'My **Title**');
  assert.equal(d.headings, 'My **Title** Sub');
  assert.ok(d.text.includes('Some text with a link'), d.text);
  assert.ok(!d.text.includes('{'), d.text);
});

test('makeDoc falls back to the id for the title', () => {
  assert.equal(makeDoc('guides/x-y', 'no heading').title, 'X y');
});

test('plainText keeps image/audio descriptions for search but drops the paths', () => {
  const t = plainText('Intro ![Koko waving](/media/koko-1a2b3c4d.png) and ![Theme song]{class=x}(/media/theme.mp3) end');
  assert.ok(t.includes('Koko waving') && t.includes('Theme song'));
  assert.ok(!t.includes('media') && !t.includes('.png') && !t.includes('.mp3'));
});
