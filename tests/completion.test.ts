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
    { id: 'index', name: 'Welcome' },
    { id: 'guides/getting-started', name: 'Getting started' },
    { id: 'guides/search-internals', name: 'Search internals' },
    { id: 'a/overview', name: 'Overview' },
    { id: 'b/overview', name: 'Overview' },
    { id: 'odd', name: 'Pipes | and [brackets]' },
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
  assert.deepEqual(by('overview').map((c) => c.insert).sort(), ['[[a/overview]]', '[[b/overview]]'], 'shared name: by path');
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

// ---- <t: timestamps

import { timeCandidates, type TimeEnv } from '../src/completion.ts';
const ENV: TimeEnv = { now: Date.UTC(2026, 11, 30, 12, 0, 0), timeZone: 'America/New_York', locale: 'en-US' };

test('"<t:" opens the time trigger, spaces allowed, but not in code, escaped, or once ">" is typed', () => {
  assert.deepEqual(at('Starts <t:'), { kind: 'time', from: 7, to: 10, query: '' });
  assert.deepEqual(at('Starts <t:2026-12-31 20:00'), { kind: 'time', from: 7, to: 26, query: '2026-12-31 20:00' });
  assert.equal(at('Starts `<t:2026'), null);
  assert.equal(at('Starts \\<t:2026'), null);
  assert.equal(at('Starts <t:2026-12-31>'), null);
  assert.equal(at('a < t:'), null);
  assert.equal(at('```\n<t:2026'), null);
});

test('a date that reads: a note on how it was read, then the seven styles, each inserting the full tag', () => {
  const c = timeCandidates('2026-12-31T20:00:00Z', ENV);
  assert.equal(c.length, 8);
  assert.ok(c[0].hint && /^Reads as Thursday, December 31, 2026.*3:00 PM$/.test(c[0].label), c[0].label);
  assert.equal(c[0].detail, 'zone as typed');
  assert.deepEqual(c.slice(1).map((x) => x.insert), ['t', 'T', 'd', 'D', 'f', 'F', 'R'].map((s) => `<t:1798747200:${s}>`));
  assert.deepEqual(c.slice(1).map((x) => x.detail), ['Short time', 'Long time', 'Short date', 'Long date', 'Date and time', 'Full date and time', 'Relative']);
  assert.equal(c[1].label, '3:00 PM') // 20:00Z in New York
  assert.equal(c[7].label, 'tomorrow')
});

test('a date with no zone is read in the editor\'s zone, and says so; Unix seconds say so too', () => {
  assert.equal(timeCandidates('2026-12-31 20:00', ENV)[0].detail, 'New York time');
  assert.equal(timeCandidates('2026-12-31 20:00', { ...ENV, timeZone: 'UTC' })[0].detail, 'UTC time');
  assert.equal(timeCandidates('1798747200', ENV)[0].detail, 'Unix time');
});

test('nothing readable yet: one hint that cannot be chosen; a hand-typed <t:UNIX:STYLE does not interfere', () => {
  for (const q of ['', '2026', '2026-12', 'soon']) {
    const c = timeCandidates(q, ENV);
    assert.equal(c.length, 1, q);
    assert.ok(c[0].hint && /Type a date/.test(c[0].label), q);
  }
  assert.deepEqual(timeCandidates('1798747200:', ENV), []);
  assert.deepEqual(timeCandidates('1798747200:R', ENV), []);
});

test('choosing a time suggestion replaces "<t:…" and a ">" already after the cursor', () => {
  const text = 'at <t:2026-12-31 20:00> ok';
  const t = findTrigger(text, 22)!;
  const edit = applyCandidate(text, t, { kind: 'time', label: '', detail: '', insert: '<t:1798747200:F>' });
  assert.deepEqual(edit, { from: 3, to: 23, text: '<t:1798747200:F>' });
  assert.equal(text.slice(0, edit.from) + edit.text + text.slice(edit.to), 'at <t:1798747200:F> ok');
});
