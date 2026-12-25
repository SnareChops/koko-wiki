import { test } from 'node:test';
import assert from 'node:assert/strict';
import { submitChanges, GitHubError, parseConfig, defaultTitle, describeChanges, type SubmitInput } from '../src/github.ts';
import { hasConflictMarkers } from '../src/merge.ts';
import type { Draft } from '../src/drafts.ts';
import { createFakeGitHub } from './helpers/fake-github.ts';

const config = { repo: 'acme/wiki', branch: 'main', contentDir: 'content' };
const L = (...l: string[]) => l.join('\n');
const PAGE = L('# Page', '', 'intro line', '', 'middle line', '', 'outro line');

function setup() {
  const gh = createFakeGitHub({ 'tok-alice': 'alice', 'tok-bob': 'bob' });
  gh.addRepo('acme/wiki', { 'content/index.md': '# Home\n', 'content/page.md': PAGE, 'content/old.md': '# Old\n' }, ['alice']); // alice can write; bob cannot
  const draft = (id: string, base: string | null, text: string | null): Draft => ({ id, base, text, updatedAt: 1 });
  const run = (token: string, drafts: Draft[], extra: Partial<SubmitInput> = {}) =>
    submitChanges({ token, config, drafts, title: 'T', body: 'B', fetch: gh.fetch, sleep: async () => {}, ...extra });
  return { gh, draft, run };
}

test('writer: one commit with every change on a new branch, one PR, main untouched', async () => {
  const { gh, draft, run } = setup();
  const mainBefore = gh.repo('acme/wiki').refs.get('heads/main');
  const out = await run('tok-alice', [
    draft('page', PAGE, PAGE.replace('middle', 'MIDDLE')),
    draft('guides/new', null, '# New\n'),
    draft('old', '# Old\n', null),
  ]);
  assert.equal(out.status, 'submitted');
  if (out.status !== 'submitted') return;
  assert.equal(out.appended, false);
  assert.equal(out.files, 3);
  assert.equal(gh.repo('acme/wiki').refs.get('heads/main'), mainBefore, 'main must not move');
  assert.equal(gh.commitCount('acme/wiki', 'wiki-edits/alice'), 2, 'initial + exactly one new commit');
  assert.ok(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/page.md')!.includes('MIDDLE'));
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/guides/new.md'), '# New\n');
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/old.md'), null);
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/index.md'), '# Home\n');
  assert.equal(gh.repo('acme/wiki').prs.length, 1);
  assert.equal(gh.repo('acme/wiki').prs[0].headRef, 'wiki-edits/alice');
});

test('a second submit while the PR is open adds a commit to it instead of opening another PR', async () => {
  const { gh, draft, run } = setup();
  const first = await run('tok-alice', [draft('page', PAGE, PAGE.replace('intro', 'INTRO'))]);
  const second = await run('tok-alice', [draft('index', '# Home\n', '# Home!\n')]);
  assert.equal(first.status, 'submitted');
  assert.equal(second.status, 'submitted');
  if (first.status !== 'submitted' || second.status !== 'submitted') return;
  assert.equal(second.appended, true);
  assert.equal(second.prNumber, first.prNumber);
  assert.equal(gh.repo('acme/wiki').prs.length, 1);
  assert.equal(gh.commitCount('acme/wiki', 'wiki-edits/alice'), 3);
  // both submissions are present on the branch
  assert.ok(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/page.md')!.includes('INTRO'));
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/index.md'), '# Home!\n');
});

test('once the PR is closed, the next submit starts fresh from the base branch', async () => {
  const { gh, draft, run } = setup();
  await run('tok-alice', [draft('page', PAGE, PAGE.replace('intro', 'INTRO'))]);
  gh.repo('acme/wiki').prs[0].state = 'closed';
  gh.commitFiles('acme/wiki', { 'content/index.md': '# Home v2\n' });
  const out = await run('tok-alice', [draft('old', '# Old\n', '# Older\n')]);
  assert.equal(out.status, 'submitted');
  assert.equal(gh.repo('acme/wiki').prs.length, 2);
  assert.equal(gh.commitCount('acme/wiki', 'wiki-edits/alice'), 3); // initial, upstream change, ours
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/page.md'), PAGE, 'old PR content is gone');
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/index.md'), '# Home v2\n');
});

test('edits to different parts of a page merge with upstream changes automatically', async () => {
  const { gh, draft, run } = setup();
  gh.commitFiles('acme/wiki', { 'content/page.md': PAGE.replace('outro', 'OUTRO') }); // someone else, meanwhile
  const out = await run('tok-alice', [draft('page', PAGE, PAGE.replace('intro', 'INTRO'))]);
  assert.equal(out.status, 'submitted');
  const merged = gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/page.md')!;
  assert.ok(merged.includes('INTRO') && merged.includes('OUTRO'), merged);
});

test('overlapping edits block the submit BEFORE anything is written, and return rebased text with markers', async () => {
  const { gh, draft, run } = setup();
  gh.commitFiles('acme/wiki', { 'content/page.md': PAGE.replace('middle', 'THEIR middle') });
  const out = await run('tok-alice', [draft('page', PAGE, PAGE.replace('middle', 'MY middle')), draft('index', '# Home\n', '# Home!\n')]);
  assert.equal(out.status, 'blocked');
  if (out.status !== 'blocked') return;
  assert.equal(gh.writes(), 0, 'GitHub must be untouched');
  assert.deepEqual(out.issues.map((i) => [i.id, i.kind]), [['page', 'conflict']]);
  const page = out.rebases.find((r) => r.id === 'page')!;
  assert.equal(page.base, PAGE.replace('middle', 'THEIR middle'));
  assert.ok(hasConflictMarkers(page.text!));
  assert.ok(page.text!.includes('MY middle') && page.text!.includes('THEIR middle'));
  // the clean one is rebased too, so its diff is against the latest text
  assert.ok(out.rebases.some((r) => r.id === 'index'));
});

test('drafts that still contain conflict markers are refused without any network traffic', async () => {
  const { gh, draft, run } = setup();
  const out = await run('tok-alice', [draft('page', PAGE, '<<<<<<< yours\na\n=======\nb\n>>>>>>> latest on the site')]);
  assert.equal(out.status, 'blocked');
  assert.equal(gh.requests.length, 0);
});

test('non-writer: works from their fork and opens the PR against upstream; upstream is never written', async () => {
  const { gh, draft, run } = setup();
  const out = await run('tok-bob', [draft('page', PAGE, PAGE.replace('intro', 'INTRO'))]);
  assert.equal(out.status, 'submitted');
  assert.ok(gh.repo('bob/wiki'), 'fork created');
  assert.equal(gh.repo('acme/wiki').refs.has('heads/wiki-edits/bob'), false, 'no branch on upstream');
  assert.ok(gh.repo('bob/wiki').refs.has('heads/wiki-edits/bob'));
  assert.ok(gh.fileAt('bob/wiki', 'wiki-edits/bob', 'content/page.md')!.includes('INTRO'));
  const pr = gh.repo('acme/wiki').prs[0];
  assert.deepEqual([pr.headOwner, pr.headRef, pr.baseRef], ['bob', 'wiki-edits/bob', 'main']);
  assert.ok(gh.requests.filter((r) => r.user === 'bob' && r.method !== 'GET').every((r) => r.path.startsWith('/repos/bob/') || r.path === '/repos/acme/wiki/forks' || r.path === '/repos/acme/wiki/pulls'));
});

test('non-writer: a second submit appends to the same PR from the fork', async () => {
  const { gh, draft, run } = setup();
  await run('tok-bob', [draft('page', PAGE, PAGE.replace('intro', 'INTRO'))]);
  const out = await run('tok-bob', [draft('index', '# Home\n', '# Hi\n')]);
  assert.equal(out.status === 'submitted' && out.appended, true);
  assert.equal(gh.repo('acme/wiki').prs.length, 1);
});

test('deleting a page someone edited, and editing a page someone deleted, are flagged', async () => {
  const { gh, draft, run } = setup();
  gh.commitFiles('acme/wiki', { 'content/old.md': '# Old, edited\n', 'content/page.md': null });
  const out = await run('tok-alice', [draft('old', '# Old\n', null), draft('page', PAGE, PAGE + '\nmore')]);
  assert.equal(out.status, 'blocked');
  if (out.status !== 'blocked') return;
  assert.deepEqual(out.issues.map((i) => [i.id, i.kind]).sort(), [['old', 'deleted-but-edited'], ['page', 'edited-but-deleted']]);
  assert.equal(gh.writes(), 0);
});

test('a draft the repository already contains is reported as nothing to do', async () => {
  const { gh, draft, run } = setup();
  gh.commitFiles('acme/wiki', { 'content/index.md': '# Same\n' });
  assert.deepEqual(await run('tok-alice', [draft('index', '# Home\n', '# Same\n')]), { status: 'nothing-to-do', existingMedia: [] });
  assert.equal(gh.writes(), 0);
});

test('a bad token gives a clear error', async () => {
  const { draft, run } = setup();
  await assert.rejects(run('tok-wrong', [draft('index', '# Home\n', 'x')]), (e: unknown) => e instanceof GitHubError && e.status === 401 && /rejected the token/.test(e.message));
});

test('an unrelated repository with the fork\'s name is not clobbered', async () => {
  const { gh, draft, run } = setup();
  gh.addRepo('bob/wiki', { 'x.md': 'mine' }, ['bob']); // not a fork of acme/wiki
  await assert.rejects(run('tok-bob', [draft('index', '# Home\n', 'x')]), /not a fork/);
});

test('progress messages are reported in order', async () => {
  const { draft, run } = setup();
  const seen: string[] = [];
  await run('tok-alice', [draft('index', '# Home\n', '# Hi\n')], { onProgress: (m) => seen.push(m) });
  assert.ok(seen.length >= 5 && /token/i.test(seen[0]) && /pull request/i.test(seen.at(-1)!));
});

test('parseConfig and defaultTitle', () => {
  assert.equal(parseConfig({ repo: '' }), null);
  assert.equal(parseConfig({}), null);
  assert.deepEqual(parseConfig({ repo: 'a/b' }), { repo: 'a/b', branch: 'main', contentDir: 'content' });
  assert.equal(parseConfig({ repo: 'a/b', contentDir: '/docs/' })!.contentDir, 'docs');
  const d = (id: string, b: string | null, t: string | null): Draft => ({ id, base: b, text: t, updatedAt: 0 });
  assert.equal(defaultTitle([d('a', null, 'x')]), 'Add a');
  assert.equal(defaultTitle([d('a', 'x', 'y')]), 'Update a');
  assert.equal(defaultTitle([d('a', 'x', null)]), 'Remove a');
  assert.equal(defaultTitle([d('a', 'x', 'y'), d('b', 'x', 'y')]), 'Update 2 wiki pages');
});

// ---- appending to an open PR when the base branch has moved on

test('appending: the PR branch is brought up to date with main first (other files)', async () => {
  const { gh, draft, run } = setup();
  await run('tok-alice', [draft('page', PAGE, PAGE.replace('intro', 'INTRO'))]);
  gh.commitFiles('acme/wiki', { 'content/other.md': '# Other\n' }); // lands on main while the PR is open
  const out = await run('tok-alice', [draft('index', '# Home\n', '# Home!\n')]);
  assert.equal(out.status, 'submitted');
  assert.equal(gh.repo('acme/wiki').prs.length, 1);
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/other.md'), '# Other\n', 'main merged into the PR branch');
  assert.ok(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/page.md')!.includes('INTRO'), 'earlier edits kept');
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/index.md'), '# Home!\n');
});

test('appending: main changed a different part of a page the PR already edited, and I edit it again', async () => {
  const { gh, draft, run } = setup();
  const mine = PAGE.replace('intro', 'INTRO');
  await run('tok-alice', [draft('page', PAGE, mine)]);
  gh.commitFiles('acme/wiki', { 'content/page.md': PAGE.replace('outro', 'THEIR OUTRO') });
  // my second round starts from my pending text (what the browser would use as the base)
  const out = await run('tok-alice', [draft('page', mine, mine.replace('middle', 'MIDDLE'))]);
  assert.equal(out.status, 'submitted');
  const text = gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/page.md')!;
  assert.ok(text.includes('INTRO') && text.includes('MIDDLE') && text.includes('THEIR OUTRO'), text);
});

test('appending: if main now conflicts with the open PR itself, the submit is blocked and nothing is added', async () => {
  const { gh, draft, run } = setup();
  await run('tok-alice', [draft('page', PAGE, PAGE.replace('intro', 'MY INTRO'))]);
  gh.commitFiles('acme/wiki', { 'content/page.md': PAGE.replace('intro', 'THEIR INTRO') });
  const before = gh.commitCount('acme/wiki', 'wiki-edits/alice');
  const out = await run('tok-alice', [draft('index', '# Home\n', '# Home!\n')]);
  assert.equal(out.status, 'blocked');
  if (out.status !== 'blocked') return;
  assert.equal(out.issues[0].kind, 'pr-conflict');
  assert.match(out.issues[0].url!, /pull\/1$/);
  assert.equal(gh.commitCount('acme/wiki', 'wiki-edits/alice'), before);
});

test('non-writer appending also syncs the fork branch with upstream main', async () => {
  const { gh, draft, run } = setup();
  await run('tok-bob', [draft('page', PAGE, PAGE.replace('intro', 'INTRO'))]);
  gh.commitFiles('acme/wiki', { 'content/other.md': '# Other\n' });
  const out = await run('tok-bob', [draft('index', '# Home\n', '# Hi\n')]);
  assert.equal(out.status, 'submitted');
  assert.equal(gh.fileAt('bob/wiki', 'wiki-edits/bob', 'content/other.md'), '# Other\n');
});

// ---------------------------------------------------------------- images and audio

const bytesOf = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed + (i >> 8)) & 0xff); // includes 0x00 and 0xff, not valid UTF-8
const file = (path: string, bytes: Uint8Array) => ({ path, blob: new Blob([bytes as BlobPart]) });
const sameBytes = (got: Buffer | null, want: Uint8Array) => got !== null && Buffer.compare(got, Buffer.from(want)) === 0;

test('media: pages and files go into the SAME single commit and PR, with the bytes intact', async () => {
  const { gh, draft, run } = setup();
  const png = bytesOf(5000, 1), wav = bytesOf(70000, 2); // > 32 KB exercises the chunked base64 encoder
  const out = await run('tok-alice', [draft('guides/new', null, '![x](/media/a-1.png)\n![s](/media/b-2.wav)')], { media: [file('media/a-1.png', png), file('media/b-2.wav', wav)] });
  assert.equal(out.status, 'submitted');
  if (out.status !== 'submitted') return;
  assert.equal(out.files, 1);
  assert.equal(out.mediaFiles, 2);
  assert.deepEqual(out.committedMedia.sort(), ['media/a-1.png', 'media/b-2.wav']);
  assert.equal(gh.commitCount('acme/wiki', 'wiki-edits/alice'), 2, 'exactly one new commit');
  assert.equal(gh.repo('acme/wiki').prs.length, 1);
  assert.ok(sameBytes(gh.bytesAt('acme/wiki', 'wiki-edits/alice', 'content/media/a-1.png'), png), 'png bytes identical');
  assert.ok(sameBytes(gh.bytesAt('acme/wiki', 'wiki-edits/alice', 'content/media/b-2.wav'), wav), 'wav bytes identical');
  assert.ok(gh.fileAt('acme/wiki', 'wiki-edits/alice', 'content/guides/new.md')!.includes('/media/a-1.png'));
  assert.equal(gh.fileAt('acme/wiki', 'main', 'content/media/a-1.png'), null, 'main untouched');
});

test('media: a submit with only files (no page changes) works', async () => {
  const { gh, run } = setup();
  const png = bytesOf(100, 3);
  const out = await run('tok-alice', [], { media: [file('media/solo-1.png', png)] });
  assert.equal(out.status, 'submitted');
  assert.ok(sameBytes(gh.bytesAt('acme/wiki', 'wiki-edits/alice', 'content/media/solo-1.png'), png));
  assert.equal(gh.commitCount('acme/wiki', 'wiki-edits/alice'), 2);
});

test('media: nothing at all to submit is still an error', async () => {
  const { run } = setup();
  await assert.rejects(run('tok-alice', [], { media: [] }), /no changes/i);
});

test('media: a file the repository already has, byte for byte, is not uploaded again', async () => {
  const { gh, draft, run } = setup();
  const png = bytesOf(300, 4);
  assert.equal((await run('tok-alice', [draft('p1', null, '![](/media/same-1.png)')], { media: [file('media/same-1.png', png)] })).status, 'submitted');
  gh.commitFiles('acme/wiki', { 'content/media/same-1.png': Buffer.from(png) }); // as if that PR was merged
  const mark = gh.requests.length;
  const out = await run('tok-alice', [draft('p2', null, '![](/media/same-1.png)')], { media: [file('media/same-1.png', png)] });
  assert.equal(out.status, 'submitted');
  if (out.status !== 'submitted') return;
  assert.equal(out.mediaFiles, 0);
  assert.deepEqual(out.existingMedia, ['media/same-1.png']);
  const blobUploads = gh.requests.slice(mark).filter((r) => r.method === 'POST' && r.path.endsWith('/git/blobs')).length;
  assert.equal(blobUploads, 1, 'only the page was uploaded, not the file');
});

test('media: ONLY already-present files and no page change is "nothing to do"', async () => {
  const { gh, run } = setup();
  const png = bytesOf(50, 5);
  gh.commitFiles('acme/wiki', { 'content/media/there-1.png': Buffer.from(png) });
  assert.deepEqual(await run('tok-alice', [], { media: [file('media/there-1.png', png)] }), { status: 'nothing-to-do', existingMedia: ['media/there-1.png'] });
});

test('media: a DIFFERENT file at the same path blocks the submit and writes nothing', async () => {
  const { gh, draft, run } = setup();
  gh.commitFiles('acme/wiki', { 'content/media/clash-1.png': Buffer.from(bytesOf(40, 6)) });
  const before = gh.writes();
  const out = await run('tok-alice', [draft('p', null, '![](/media/clash-1.png)')], { media: [file('media/clash-1.png', bytesOf(41, 7))] });
  assert.equal(out.status, 'blocked');
  if (out.status !== 'blocked') return;
  assert.deepEqual(out.issues.map((i) => [i.kind, i.id]), [['media-conflict', 'media/clash-1.png']]);
  assert.equal(gh.writes(), before, 'GitHub untouched');
});

test('media: a contributor without write access sends files through their fork', async () => {
  const { gh, draft, run } = setup();
  const png = bytesOf(2000, 8);
  const out = await run('tok-bob', [draft('p', null, '![](/media/bob-1.png)')], { media: [file('media/bob-1.png', png)] });
  assert.equal(out.status, 'submitted');
  assert.ok(sameBytes(gh.bytesAt('bob/wiki', 'wiki-edits/bob', 'content/media/bob-1.png'), png));
  assert.equal(gh.fileAt('acme/wiki', 'wiki-edits/bob', 'content/media/bob-1.png'), null, 'upstream not written');
});

test('media: a later submit adds its files to the same open PR', async () => {
  const { gh, draft, run } = setup();
  await run('tok-alice', [draft('a', null, '![](/media/one-1.png)')], { media: [file('media/one-1.png', bytesOf(60, 9))] });
  const out = await run('tok-alice', [draft('b', null, '![](/media/two-2.mp3)')], { media: [file('media/two-2.mp3', bytesOf(90, 10))] });
  assert.equal(out.status, 'submitted');
  if (out.status !== 'submitted') return;
  assert.equal(out.appended, true);
  assert.equal(gh.repo('acme/wiki').prs.length, 1);
  assert.ok(gh.bytesAt('acme/wiki', 'wiki-edits/alice', 'content/media/one-1.png') && gh.bytesAt('acme/wiki', 'wiki-edits/alice', 'content/media/two-2.mp3'));
});

test('media: the default title and description mention files', () => {
  const d = (id: string): Draft => ({ id, base: 'x', text: 'y', updatedAt: 1 });
  assert.equal(defaultTitle([d('a')], 0), 'Update a');
  assert.equal(defaultTitle([d('a')], 2), 'Update 1 wiki page and add 2 files');
  assert.equal(defaultTitle([d('a'), d('b')], 1), 'Update 2 wiki pages and add 1 file');
  assert.equal(defaultTitle([], 1), 'Add 1 file');
  assert.equal(describeChanges([d('a')], ['media/x-1.png']), '- modified: `a`\n- added file: `media/x-1.png`');
});
