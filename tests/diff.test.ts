import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, withContext } from '../src/diff.ts';

const show = (a: string, b: string) =>
  diffLines(a, b).map((o) => (o.type === 'same' ? ' ' : o.type === 'add' ? '+' : '-') + o.line);

test('identical text has no changes', () => {
  assert.deepEqual(show('a\nb', 'a\nb'), [' a', ' b']);
});

test('single line change', () => {
  assert.deepEqual(show('a\nb\nc', 'a\nX\nc'), [' a', '-b', '+X', ' c']);
});

test('insertions and deletions', () => {
  assert.deepEqual(show('a\nc', 'a\nb\nc'), [' a', '+b', ' c']);
  assert.deepEqual(show('a\nb\nc', 'a\nc'), [' a', '-b', ' c']);
});

test('empty sides: new page and deleted page', () => {
  assert.deepEqual(show('', 'a\nb'), ['+a', '+b']);
  assert.deepEqual(show('a\nb', ''), ['-a', '-b']);
  assert.deepEqual(show('', ''), []);
});

test('moved blocks are reported as delete + add, and the diff reconstructs both sides', () => {
  const a = 'one\ntwo\nthree\nfour\nfive';
  const b = 'one\nfour\nfive\ntwo\nthree';
  const ops = diffLines(a, b);
  assert.equal(ops.filter((o) => o.type !== 'add').map((o) => o.line).join('\n'), a);
  assert.equal(ops.filter((o) => o.type !== 'del').map((o) => o.line).join('\n'), b);
});

test('huge inputs fall back to a wholesale replace instead of exhausting memory', () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n');
  const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
  const ops = diffLines(a, b);
  assert.equal(ops.length, 6000);
});

test('withContext keeps nearby lines and marks skipped stretches', () => {
  const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
  const b = a.replace('l10', 'CHANGED');
  const out = withContext(diffLines(a, b), 2).map((o) => (o === null ? '…' : (o.type === 'same' ? '' : o.type === 'add' ? '+' : '-') + o.line));
  assert.deepEqual(out, ['l8', 'l9', '-l10', '+CHANGED', 'l11', 'l12']);
});

test('withContext puts a gap marker between distant hunks', () => {
  const a = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n');
  const b = a.replace('l3', 'X').replace('l25', 'Y');
  const out = withContext(diffLines(a, b), 1).map((o) => (o === null ? '…' : o.line));
  assert.ok(out.includes('…'));
  assert.equal(out.filter((l) => l === '…').length, 1);
});
