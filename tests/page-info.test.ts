import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePageId, slugify, makeDoc, defaultTitle, pageName, plainText } from '../src/page-info.ts';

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

test('makeDoc: the name is the file name, headings and plain text come from the page ({attrs} headings too)', () => {
  const d = makeDoc('p', '#{id=top} My **Title**\n\nSome *text* with [a link]{class=x}(/y).\n\n## Sub');
  assert.equal(d.name, 'P'); // not the heading
  assert.equal(d.headings, 'My **Title** Sub');
  assert.ok(d.text.includes('Some text with a link'), d.text);
  assert.ok(!d.text.includes('{'), d.text);
});

test('a page is named after its file, whatever its heading says', () => {
  assert.equal(makeDoc('guides/getting-started', '# Welcome\n\nhi').name, 'Getting started');
  assert.equal(makeDoc('guides/x-y', 'no heading').name, 'X y');
  assert.equal(pageName('Index'.toLowerCase()), 'Home'); // the home page
  assert.equal(pageName('a/index'), 'Index'); // only the top-level one is "Home"
  assert.equal(pageName('snake_case_name'), 'Snake case name');
  assert.ok(makeDoc('x', '# Heading words\n').headings.includes('Heading words')); // still searchable
});

test('plainText keeps image/audio descriptions for search but drops the paths', () => {
  const t = plainText('Intro ![Koko waving](/media/koko-1a2b3c4d.png) and ![Theme song]{class=x}(/media/theme.mp3) end');
  assert.ok(t.includes('Koko waving') && t.includes('Theme song'));
  assert.ok(!t.includes('media') && !t.includes('.png') && !t.includes('.mp3'));
});
