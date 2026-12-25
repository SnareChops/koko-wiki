import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkMediaFile, sniff, mediaKindOf, validateMediaPath, mediaPathFor, markdownFor, resolveMediaRef, extractMediaRefs,
  fingerprint, formatSize, MAX_BYTES, MEDIA_EXTENSIONS,
} from '../src/media.ts';

const bytes = (...b: (number | string)[]) => Uint8Array.from(b.flatMap((x) => (typeof x === 'string' ? [...x].map((c) => c.charCodeAt(0)) : [x])));
const PNG = bytes(0x89, 'PNG\r\n\x1a\n', 0, 0, 0, 0);
const JPG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0);
const GIF = bytes('GIF89a', 0, 0);
const WEBP = bytes('RIFF', 0, 0, 0, 0, 'WEBP', 'VP8 ');
const WAV = bytes('RIFF', 0, 0, 0, 0, 'WAVE', 'fmt ');
const OGG = bytes('OggS', 0, 2);
const MP3_ID3 = bytes('ID3', 4, 0, 0);
const MP3_FRAME = bytes(0xff, 0xfb, 0x90, 0x00);
const M4A = bytes(0, 0, 0, 0x20, 'ftypM4A ');

test('sniff identifies every supported format from its first bytes', () => {
  assert.deepEqual([PNG, JPG, GIF, WEBP, WAV, OGG, MP3_ID3, MP3_FRAME, M4A].map(sniff), ['png', 'jpg', 'gif', 'webp', 'wav', 'ogg', 'mp3', 'mp3', 'm4a']);
  for (const junk of [bytes(), bytes('hello world'), bytes('<svg xmlns='), bytes('<?xml '), bytes('MZ\x90\x00'), bytes('RIFF', 0, 0, 0, 0, 'AVI ')]) assert.equal(sniff(junk), null);
});

test('extensions map to kinds, case-insensitively; others are unsupported', () => {
  assert.equal(mediaKindOf('a.PNG'), 'image');
  assert.equal(mediaKindOf('/media/theme.mp3'), 'audio');
  for (const n of ['a.svg', 'a.mp4', 'a.txt', 'a.md', 'a', 'a.html', '.png.exe']) assert.equal(mediaKindOf(n), null, n);
});

test('checkMediaFile accepts matching files and normalises jpeg', () => {
  assert.deepEqual(checkMediaFile('Pic.PNG', PNG), { ok: true, ext: 'png', kind: 'image' });
  assert.deepEqual(checkMediaFile('x.jpeg', JPG), { ok: true, ext: 'jpg', kind: 'image' });
  assert.deepEqual(checkMediaFile('song.opus', OGG), { ok: true, ext: 'opus', kind: 'audio' });
  assert.deepEqual(checkMediaFile('t.m4a', M4A), { ok: true, ext: 'm4a', kind: 'audio' });
});

test('checkMediaFile rejects wrong type, disguised files, SVG and oversize files, with a reason', () => {
  const bad = (name: string, b: Uint8Array) => { const r = checkMediaFile(name, b); assert.equal(r.ok, false, name); return r.ok ? '' : r.message; };
  assert.match(bad('x.svg', bytes('<svg>')), /SVG is not allowed/);
  assert.match(bad('x.mp4', bytes('....ftypmp42')), /isn't supported/);
  assert.match(bad('x.png', bytes('<html><script>')), /doesn't look like a real \.png/);
  assert.match(bad('x.png', GIF), /doesn't look like a real \.png/, 'a GIF renamed to .png');
  assert.match(bad('x.mp3', PNG), /doesn't look like a real \.mp3/);
  assert.match(bad('x.png', Uint8Array.from([...PNG, ...new Uint8Array(MAX_BYTES.image)])), /at most 3\.0 MB/);
  assert.match(bad('x.wav', Uint8Array.from([...WAV, ...new Uint8Array(MAX_BYTES.audio)])), /at most 8\.0 MB/);
});

test('mediaPathFor builds a safe, readable, content-addressed path', () => {
  assert.equal(mediaPathFor('My Cool Emote!!.PNG', '1a2b3c4d', 'png'), 'media/my-cool-emote-1a2b3c4d.png');
  assert.equal(mediaPathFor('日本語.png', 'aabbccdd', 'png'), 'media/file-aabbccdd.png');
  assert.equal(mediaPathFor('../../etc/passwd.png', 'aabbccdd', 'png'), 'media/etc-passwd-aabbccdd.png');
  assert.equal(mediaPathFor('a'.repeat(100) + '.png', '00000000', 'png').length < 70, true);
  for (const n of ['x y.png', '___.png', 'A.B.C.png', '..png', 'con.png', 'a/b.png']) assert.equal(validateMediaPath(mediaPathFor(n, '1a2b3c4d', 'png')), null, n);
});

test('validateMediaPath', () => {
  for (const ok of ['media/a.png', 'media/a-b_c1.mp3', 'a/b/c.wav', 'x.jpg']) assert.equal(validateMediaPath(ok), null, ok);
  for (const bad of ['', 'media/A.png', 'media/a.PNG', 'media/a.svg', 'media/a', 'media//a.png', '../a.png', 'media/a b.png', 'wiki/a.png', 'assets/x.png', 'media/.png', 'media/a..png', 'media/-a.png']) {
    assert.notEqual(validateMediaPath(bad), null, JSON.stringify(bad));
  }
});

test('resolveMediaRef follows the page-link convention and refuses anything else', () => {
  assert.equal(resolveMediaRef('/media/a.png', 'guides/setup'), 'media/a.png');
  assert.equal(resolveMediaRef('pic.png', 'guides/setup'), 'guides/pic.png');
  assert.equal(resolveMediaRef('../media/a.png', 'guides/setup'), 'media/a.png');
  assert.equal(resolveMediaRef('../../../media/a.png', 'guides/setup'), 'media/a.png', 'cannot climb above the root');
  assert.equal(resolveMediaRef('/media/a.png?x=1#frag', 'index'), 'media/a.png');
  for (const no of ['https://x.com/a.png', '//x.com/a.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '', '/media/A.png', '/media/a.svg', '/notes.txt', 'file:///etc/passwd']) {
    assert.equal(resolveMediaRef(no, 'index'), null, no);
  }
});

test('extractMediaRefs finds local media only, once each, ignoring plain links', () => {
  const md = '![a](/media/x.png) and ![b](media/y.mp3){class=big} and ![c](https://e.com/z.png)\n[link](/media/x.png) ![d](/media/x.png) ![](/media/w.wav)';
  assert.deepEqual(extractMediaRefs(md, 'index').sort(), ['media/w.wav', 'media/x.png', 'media/y.mp3']);
  assert.deepEqual(extractMediaRefs('![a](pic.png)', 'a/b/c'), ['a/b/pic.png']);
  assert.deepEqual(extractMediaRefs('no media here', 'index'), []);
});

test('markdownFor makes readable alt text from the file name and survives odd names', () => {
  assert.equal(markdownFor('media/koko-emote-1a2b3c4d.png', 'koko_emote.png'), '![koko emote](/media/koko-emote-1a2b3c4d.png)');
  assert.equal(markdownFor('media/f-00000000.png', '[x](y).png'), '![x(y)](/media/f-00000000.png)');
  assert.equal(markdownFor('media/f-00000000.png', '.png'), '![media](/media/f-00000000.png)');
});

test('fingerprint is stable, content-based and 8 hex characters', async () => {
  const a = await fingerprint(PNG), b = await fingerprint(Uint8Array.from(PNG)), c = await fingerprint(JPG);
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('formatSize and the supported list', () => {
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(2048), '2 KB');
  assert.equal(formatSize(3 * 1024 * 1024), '3.0 MB');
  assert.ok(MEDIA_EXTENSIONS.includes('mp3') && MEDIA_EXTENSIONS.includes('png') && !MEDIA_EXTENSIONS.includes('svg'));
});
