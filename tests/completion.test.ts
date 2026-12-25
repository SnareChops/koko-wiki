import test from 'node:test';
import assert from 'node:assert/strict';
import { findTrigger, rank, candidatesFor, applyCandidate, mediaLabel, type Sources } from '../src/completion.ts';

const at = (text: string) => findTrigger(text, text.length);

test('[[ opens page suggestions, with what was typed as the query', () => {
  assert.deepEqual(at('See [['), { kind: 'page', from: 4, to: 6, query: '' });
  assert.deepEqual(at('See [[Get'), { kind: 'page', from: 4, to: 9, query: 'Get' });
  assert.deepEqual(at('x [[Getting sta'), { kind: 'page', from: 2, to: 15, query: 'Getting sta' });
  assert.equal(at('See [[Done]] and'), null, 'closed link');
  assert.equal(at('See [[Page|lab'), null, 'typing the label, not the name');
  assert.equal(at('See [one] two'), null);
});

test('![ opens image/audio suggestions', () => {
  assert.deepEqual(at('Look: !['), { kind: 'media', from: 6, to: 8, query: '' });
  assert.deepEqual(at('![intro'), { kind: 'media', from: 0, to: 7, query: 'intro' });
  assert.equal(at('![done](/x.png) and'), null);
  assert.equal(at('a plain [link'), null, 'a plain [ is ordinary link text');
});

test(': then 2+ characters opens emote suggestions, but only when the colon starts a word', () => {
  assert.deepEqual(at('hello :KE'), { kind: 'emote', from: 6, to: 9, query: 'KE' });
  assert.deepEqual(at(':xd'), { kind: 'emote', from: 0, to: 3, query: 'xd' });
  assert.deepEqual(at('(:KEK'), { kind: 'emote', from: 1, to: 5, query: 'KEK' });
  assert.deepEqual(at('say :D:'), { kind: 'emote', from: 4, to: 7, query: 'D:' }, 'names can hold punctuation');
  assert.equal(at('hello :K'), null, 'needs two characters');
  assert.equal(at('hello :'), null);
  assert.equal(at('at 12:30'), null);
  assert.equal(at('http://x'), null);
  assert.equal(at('word:abc'), null, 'a colon glued to a word is not a trigger');
  assert.equal(at('Note: this'), null);
  assert.equal(at('done :KEKW '), null, 'once you move on to the next word');
});

test('the cursor decides, not the end of the text', () => {
  const text = 'a [[Ge and more text';
  assert.deepEqual(findTrigger(text, 6), { kind: 'page', from: 2, to: 6, query: 'Ge' });
  assert.deepEqual(findTrigger(text, 4), { kind: 'page', from: 2, to: 4, query: '' });
  assert.equal(findTrigger(text, 2), null, 'cursor before the brackets');
  assert.deepEqual(findTrigger('line one\nthen :KE', 17), { kind: 'emote', from: 14, to: 17, query: 'KE' });
  assert.equal(findTrigger('[[Open\n\nnext line', 17), null, 'does not reach back across lines');
});

test('an abandoned [[ or ![ earlier on the line does not hide what is typed now', () => {
  assert.deepEqual(at('![liveX :KEK'), { kind: 'emote', from: 8, to: 12, query: 'KEK' });
  assert.deepEqual(at('[[Oops and then :ke'), { kind: 'emote', from: 16, to: 19, query: 'ke' });
  assert.deepEqual(at(':ke and ![in'), { kind: 'media', from: 8, to: 12, query: 'in' });
  assert.deepEqual(at('![[Pa'), { kind: 'page', from: 1, to: 5, query: 'Pa' });
});

test('nothing fires inside code', () => {
  assert.equal(at('some `code [['), null);
  assert.notEqual(at('some `code` and [['), null, 'a closed span is fine');
  assert.equal(at('```\n[['), null, 'inside a fenced block');
  assert.notEqual(at('```\ncode\n```\n[['), null, 'after the fence closes');
});

const src: Sources = {
  pages: () => [
    { id: 'index', title: 'Welcome' },
    { id: 'guides/getting-started', title: 'Getting started' },
    { id: 'guides/search-internals', title: 'Search internals' },
    { id: 'a/overview', title: 'Overview' },
    { id: 'b/overview', title: 'Overview' },
    { id: 'odd', title: 'Pipes | and [brackets]' },
  ],
  mediaPaths: () => ['media/koko-wave-1a2b3c4d.png', 'media/theme-song-0f0f0f0f.mp3', 'x/other.wav'],
  emotes: () => ['KEKW', 'kekwait', 'OhShit', 'PogU', 'Pog', 'xdx', 'xd'].map((name) => ({ name, id: '01F12P9KYG0009V7MP006J8KRF', ratio: 1, animated: name === 'KEKW', zeroWidth: false })),
};

test('rank: exact, prefix, word start, contains; case-insensitive; shorter first', () => {
  const items = ['a pogs', 'xpog', 'Pog', 'Pogo', 'pog'];
  assert.deepEqual(rank(items, 'pog', (s) => [s], 10), ['Pog', 'pog', 'Pogo', 'a pogs', 'xpog']);
  assert.deepEqual(rank(items, 'nope', (s) => [s], 10), []);
  assert.deepEqual(rank(['b', 'a', 'c'], '', (s) => [s], 2), ['a', 'b'], 'empty query: alphabetical, limited');
});

test('emote suggestions', () => {
  const got = candidatesFor({ kind: 'emote', from: 0, to: 4, query: 'kek' }, src);
  assert.deepEqual(got.map((c) => c.insert), ['KEKW', 'kekwait'], 'the bare name: no colons');
  assert.deepEqual(got.map((c) => c.label), ['KEKW', 'kekwait']);
  assert.equal(got[0].detail, 'animated');
  assert.equal(got[0].picture, 'https://cdn.7tv.app/emote/01F12P9KYG0009V7MP006J8KRF/2x.webp');
  assert.equal(candidatesFor({ kind: 'emote', from: 0, to: 4, query: 'pog' }, src, 2).length, 2, 'limit');
});

test('page suggestions insert the title, or the path when a title would not work', () => {
  const by = (q: string) => candidatesFor({ kind: 'page', from: 0, to: 2, query: q }, src);
  assert.deepEqual(by('getting').map((c) => c.insert), ['[[Getting started]]']);
  assert.deepEqual(by('search').map((c) => [c.label, c.detail]), [['Search internals', 'guides/search-internals']]);
  assert.deepEqual(by('overview').map((c) => c.insert).sort(), ['[[a/overview]]', '[[b/overview]]'], 'shared title: by path');
  assert.deepEqual(by('pipes').map((c) => c.insert), ['[[odd]]'], 'title with [ ] |: by path');
  assert.deepEqual(by('guides/get').map((c) => c.label), ['Getting started'], 'matches the path too');
});

test('media suggestions', () => {
  const got = candidatesFor({ kind: 'media', from: 0, to: 2, query: '' }, src);
  assert.deepEqual(got.map((c) => [c.kind, c.label]), [['image', 'koko wave'], ['audio', 'other'], ['audio', 'theme song']], 'no query: alphabetical');
  const wave = candidatesFor({ kind: 'media', from: 0, to: 2, query: 'wave' }, src)[0];
  assert.equal(wave.insert, '![koko wave](/media/koko-wave-1a2b3c4d.png)');
  assert.equal(mediaLabel('media/theme-song-0f0f0f0f.mp3'), 'theme song');
  assert.equal(mediaLabel('x/other.wav'), 'other');
});

test('applyCandidate replaces the typed text, and swallows an existing ]]', () => {
  const c = candidatesFor({ kind: 'page', from: 0, to: 2, query: 'getting' }, src)[0];
  assert.deepEqual(applyCandidate('See [[Get', { kind: 'page', from: 4, to: 9, query: 'Get' }, c), { from: 4, to: 9, text: '[[Getting started]]' });
  assert.deepEqual(applyCandidate('See [[Get]] now', { kind: 'page', from: 4, to: 9, query: 'Get' }, c), { from: 4, to: 11, text: '[[Getting started]]' });
});

test('an accepted emote is the bare name, followed by a space unless something already separates it', () => {
  const [xdx] = candidatesFor({ kind: 'emote', from: 0, to: 2, query: 'xdx' }, src);
  const t = (text: string, from: number, to: number) => ({ kind: 'emote' as const, from, to, query: text.slice(from + 1, to) });
  assert.deepEqual(applyCandidate('say :x', t('say :x', 4, 6), xdx), { from: 4, to: 6, text: 'xdx ' }, 'at the end of the text');
  assert.deepEqual(applyCandidate('say :x there', t('say :x there', 4, 6), xdx), { from: 4, to: 6, text: 'xdx' }, 'a space already follows');
  assert.deepEqual(applyCandidate('say :x.', t('say :x.', 4, 6), xdx), { from: 4, to: 6, text: 'xdx' }, 'punctuation follows');
  assert.deepEqual(applyCandidate('say :xabc', t('say :xabc', 4, 6), xdx), { from: 4, to: 6, text: 'xdx ' }, 'glued to a word: keep them apart');
});
