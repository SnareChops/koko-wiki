import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DraftStore, memoryBackend, statusOf } from '../src/drafts.ts';

const open = () => DraftStore.open('/', memoryBackend());

test('editing an existing page creates a modified draft with the live text as base', async () => {
  const s = await open();
  await s.save('a', 'old', 'new');
  assert.deepEqual({ ...s.get('a')!, updatedAt: 0 }, { id: 'a', base: 'old', text: 'new', updatedAt: 0 });
  assert.equal(statusOf(s.get('a')!), 'modified');
});

test('base is fixed at the first edit, even if the live text later differs', async () => {
  const s = await open();
  await s.save('a', 'v1', 'mine');
  await s.save('a', 'v2-live-moved', 'mine again');
  assert.equal(s.get('a')!.base, 'v1');
  assert.equal(s.get('a')!.text, 'mine again');
});

test('reverting to the base text drops the draft', async () => {
  const s = await open();
  await s.save('a', 'old', 'new');
  await s.save('a', 'old', 'old');
  assert.equal(s.get('a'), undefined);
  assert.equal(s.size, 0);
});

test('new pages have a null base; deleting a never-published page drops it', async () => {
  const s = await open();
  await s.save('n', null, '# New');
  assert.equal(statusOf(s.get('n')!), 'new');
  await s.save('n', null, null);
  assert.equal(s.get('n'), undefined);
});

test('deleting a live page is a draft; restoring it drops the draft', async () => {
  const s = await open();
  await s.save('a', 'old', null);
  assert.equal(statusOf(s.get('a')!), 'deleted');
  await s.save('a', 'old', 'old');
  assert.equal(s.size, 0);
});

test('list is sorted, subscribers are notified, discardAll clears', async () => {
  const s = await open();
  let n = 0;
  s.subscribe(() => n++);
  await s.save('b', 'x', 'y');
  await s.save('a', null, 'z');
  assert.deepEqual(s.list().map((d) => d.id), ['a', 'b']);
  await s.discardAll();
  assert.equal(s.size, 0);
  assert.equal(n, 3);
});

test('drafts survive reopening the same backend', async () => {
  const backend = memoryBackend();
  const s1 = await DraftStore.open('/', backend);
  await s1.save('a', 'old', 'new');
  const s2 = await DraftStore.open('/', backend);
  assert.equal(s2.get('a')!.text, 'new');
});

test('rebase moves the base (and optionally the text); a draft equal to its base disappears', async () => {
  const s = await open();
  await s.save('a', 'v1', 'mine');
  await s.rebase('a', 'v2', 'merged');
  assert.deepEqual([s.get('a')!.base, s.get('a')!.text], ['v2', 'merged']);
  await s.rebase('a', 'v3'); // keep text, new base
  assert.deepEqual([s.get('a')!.base, s.get('a')!.text], ['v3', 'merged']);
  await s.rebase('a', 'merged'); // text now equals base
  assert.equal(s.get('a'), undefined);
});

test('rebase onto null base turns a modification into a new page', async () => {
  const s = await open();
  await s.save('a', 'old', 'mine');
  await s.rebase('a', null);
  assert.equal(statusOf(s.get('a')!), 'new');
});

test('markSubmitted turns submitted drafts into pending pages and clears them from the to-submit list', async () => {
  const s = await open();
  await s.save('a', 'old', 'new');
  await s.save('b', 'old', null);
  const submitted = s.list();
  await s.markSubmitted(submitted, [{ id: 'a', text: 'new' }, { id: 'b', text: null }], { number: 7, url: 'https://x/pull/7' });
  assert.equal(s.size, 0);
  assert.deepEqual(s.listPending().map((p) => [p.id, p.text, p.pr]), [['a', 'new', 7], ['b', null, 7]]);
});

test('markSubmitted keeps a draft that was edited again after the snapshot', async () => {
  const s = await open();
  await s.save('a', 'old', 'v1');
  const snapshot = s.list();
  await new Promise((r) => setTimeout(r, 5));
  await s.save('a', 'old', 'v2');
  await s.markSubmitted(snapshot, [{ id: 'a', text: 'v1' }], { number: 1, url: 'u' });
  assert.equal(s.get('a')!.text, 'v2');
  assert.equal(s.getPending('a')!.text, 'v1');
});

test('basis prefers the pending text over the live text', async () => {
  const s = await open();
  assert.equal(s.basis('a', 'live'), 'live');
  await s.save('a', 'live', 'mine');
  await s.markSubmitted(s.list(), [{ id: 'a', text: 'mine' }], { number: 1, url: 'u' });
  assert.equal(s.basis('a', 'live'), 'mine');
  await s.forgetPending('a');
  assert.equal(s.basis('a', 'live'), 'live');
});

test('pending pages persist, and discardAll does not wipe them', async () => {
  const backend = memoryBackend();
  const s1 = await DraftStore.open('/', backend);
  await s1.save('a', 'old', 'new');
  await s1.markSubmitted(s1.list(), [{ id: 'a', text: 'new' }], { number: 3, url: 'u' });
  await s1.save('b', 'old', 'edit');
  await s1.discardAll();
  const s2 = await DraftStore.open('/', backend);
  assert.equal(s2.size, 0);
  assert.equal(s2.getPending('a')!.pr, 3);
});

// ---------------------------------------------------------------- images and audio

const blob = (s: string, type = 'image/png') => new Blob([s], { type });

test('media: added files are kept, listed, and count as unsubmitted changes alongside pages', async () => {
  const s = await open();
  await s.addMedia('media/b-1.png', blob('B'));
  await s.addMedia('media/a-1.mp3', blob('A', 'audio/mpeg'));
  assert.deepEqual(s.listMedia().map((m) => m.path), ['media/a-1.mp3', 'media/b-1.png']);
  assert.equal(s.getMedia('media/b-1.png')!.blob.size, 1);
  assert.equal(s.size, 2);
  await s.save('p', 'x', 'y');
  assert.equal(s.size, 3, 'pages and files are counted together');
  assert.equal(s.list().length, 1, 'but list() is still only pages');
});

test('media: adding the same path again keeps the original (names include a content fingerprint)', async () => {
  const s = await open();
  await s.addMedia('media/a-1.png', blob('first'));
  await s.addMedia('media/a-1.png', blob('second'));
  assert.equal(await s.getMedia('media/a-1.png')!.blob.text(), 'first');
  assert.equal(s.listMedia().length, 1);
});

test('media: removeMedia discards one file and notifies', async () => {
  const s = await open();
  await s.addMedia('media/a-1.png', blob('A'));
  let n = 0;
  s.subscribe(() => n++);
  await s.removeMedia('media/a-1.png');
  await s.removeMedia('media/a-1.png'); // already gone: no event
  assert.equal(s.getMedia('media/a-1.png'), undefined);
  assert.equal(s.size, 0);
  assert.equal(n, 1);
});

test('media: submitting marks files with their PR, stops counting them, and keeps the file for display', async () => {
  const s = await open();
  await s.save('p', null, '![x](/media/a-1.png)');
  await s.addMedia('media/a-1.png', blob('A'));
  await s.addMedia('media/unused-1.png', blob('U'));
  await s.markSubmitted(s.list(), [{ id: 'p', text: '![x](/media/a-1.png)' }], { number: 7, url: 'https://x/pull/7' }, ['media/a-1.png']);
  assert.deepEqual(s.getMedia('media/a-1.png')!.submitted, { pr: 7, url: 'https://x/pull/7' });
  assert.equal(await s.getMedia('media/a-1.png')!.blob.text(), 'A', 'still available to show');
  assert.deepEqual(s.newMedia().map((m) => m.path), ['media/unused-1.png'], 'the file that was not part of the submit is still waiting');
  assert.equal(s.size, 1);
});

test('media: discardAll drops waiting files but keeps submitted ones (they belong to an open PR)', async () => {
  const s = await open();
  await s.addMedia('media/sent-1.png', blob('S'));
  await s.markSubmitted([], [], { number: 1, url: 'u' }, ['media/sent-1.png']);
  await s.addMedia('media/new-1.png', blob('N'));
  await s.save('p', 'a', 'b');
  await s.discardAll();
  assert.equal(s.size, 0);
  assert.deepEqual(s.listMedia().map((m) => m.path), ['media/sent-1.png']);
});

test('media: survives a reload from the backend, with its submitted state, and is not mistaken for a page draft', async () => {
  const backend = memoryBackend();
  const a = await DraftStore.open('/', backend);
  await a.save('p', 'x', 'y');
  await a.addMedia('media/a-1.png', blob('A'));
  await a.addMedia('media/b-1.png', blob('B'));
  await a.markSubmitted([], [], { number: 3, url: 'u' }, ['media/b-1.png']);
  const b = await DraftStore.open('/', backend);
  assert.deepEqual(b.list().map((d) => d.id), ['p'], 'media records are not page drafts');
  assert.deepEqual(b.listMedia().map((m) => [m.path, m.submitted?.pr]), [['media/a-1.png', undefined], ['media/b-1.png', 3]]);
  assert.equal(await b.getMedia('media/a-1.png')!.blob.text(), 'A');
});
