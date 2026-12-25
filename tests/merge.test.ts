import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge3, hasConflictMarkers } from '../src/merge.ts';

const L = (...lines: string[]) => lines.join('\n');
const base = L('# Title', '', 'one', 'two', 'three', 'four', 'five');

test('no change, or change on one side only', () => {
  assert.deepEqual(merge3(base, base, base), { text: base, conflicts: 0 });
  const ours = base.replace('two', 'TWO');
  assert.equal(merge3(base, ours, base).text, ours);
  assert.equal(merge3(base, base, ours).text, ours);
});

test('edits in different places merge cleanly', () => {
  const ours = base.replace('one', 'ONE');
  const theirs = base.replace('five', 'FIVE');
  const r = merge3(base, ours, theirs);
  assert.equal(r.conflicts, 0);
  assert.equal(r.text, base.replace('one', 'ONE').replace('five', 'FIVE'));
});

test('edits on adjacent lines merge cleanly', () => {
  const r = merge3(base, base.replace('two', 'TWO'), base.replace('three', 'THREE'));
  assert.equal(r.conflicts, 0);
  assert.equal(r.text, base.replace('two', 'TWO').replace('three', 'THREE'));
});

test('insertion on one side, edit elsewhere on the other', () => {
  const ours = base.replace('three', 'three\nthree-and-a-half');
  const theirs = base.replace('# Title', '# New Title');
  assert.equal(merge3(base, ours, theirs).text, theirs.replace('three', 'three\nthree-and-a-half'));
});

test('the same edit on both sides is not a conflict', () => {
  const both = base.replace('two', 'TWO');
  assert.deepEqual(merge3(base, both, both), { text: both, conflicts: 0 });
  // identical change to 'two' plus separate, non-adjacent extra edits on each side
  const r = merge3(base, both.replace('five', 'X'), both.replace('# Title', 'Y'));
  assert.equal(r.conflicts, 0);
  assert.equal(r.text, base.replace('two', 'TWO').replace('five', 'X').replace('# Title', 'Y'));
});

test('known limitation: an identical edit next to a differing edit is reported as a conflict (safe: asks the user)', () => {
  const both = base.replace('two', 'TWO');
  assert.equal(merge3(base, both, both.replace('one', 'Y')).conflicts, 1);
});

test('different edits to the same line conflict, with markers', () => {
  const r = merge3(base, base.replace('two', 'mine'), base.replace('two', 'theirs'));
  assert.equal(r.conflicts, 1);
  assert.equal(r.text, L('# Title', '', 'one', '<<<<<<< yours', 'mine', '=======', 'theirs', '>>>>>>> latest on the site', 'three', 'four', 'five'));
  assert.ok(hasConflictMarkers(r.text));
});

test('delete vs edit inside the deleted block conflicts', () => {
  const ours = L('# Title', '', 'one', 'five');
  const theirs = base.replace('three', 'THREE');
  const r = merge3(base, ours, theirs);
  assert.equal(r.conflicts, 1);
});

test('two different insertions at the same point conflict; identical ones do not', () => {
  const at = (x: string) => base.replace('three', `${x}\nthree`);
  assert.equal(merge3(base, at('A'), at('B')).conflicts, 1);
  assert.equal(merge3(base, at('A'), at('A')).conflicts, 0);
});

test('an insertion right before another side\'s edited block is not a conflict', () => {
  const ours = base.replace('three', 'new\nthree');
  const theirs = base.replace('three', 'THREE');
  assert.deepEqual(merge3(base, ours, theirs), { text: base.replace('three', 'new\nTHREE'), conflicts: 0 });
});

test('new page created on both sides (empty base)', () => {
  assert.equal(merge3('', 'mine', 'mine').conflicts, 0);
  assert.equal(merge3('', 'mine', 'theirs').conflicts, 1);
});

test('trailing newlines survive', () => {
  const b = 'a\nb\nc\n';
  assert.equal(merge3(b, 'A\nb\nc\n', 'a\nb\nC\n').text, 'A\nb\nC\n');
});

test('marker detection', () => {
  assert.equal(hasConflictMarkers('plain text'), false);
  assert.equal(hasConflictMarkers('a\n<<<<<<< x\nb\n=======\nc\n>>>>>>> y\n'), true);
  assert.equal(hasConflictMarkers('=======\n'), false);
});

// Property: with edits to disjoint, well-separated lines, merging equals applying both edits.
test('property: disjoint edits always merge to the union', () => {
  let seed = 42;
  const rnd = (n: number) => ((seed = (seed * 1664525 + 1013904223) >>> 0) % n);
  for (let n = 0; n < 500; n++) {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    const ours = [...lines];
    const theirs = [...lines];
    const edited: Record<number, 'a' | 'b'> = {};
    for (let k = 0; k < 6; k++) {
      const i = rnd(15) * 2; // even indices only => never adjacent...
      const side = rnd(2) ? 'a' : 'b';
      if (edited[i]) continue;
      edited[i] = side;
      (side === 'a' ? ours : theirs)[i] = `${side}-edit ${i}`;
    }
    const expected = lines.map((l, i) => (edited[i] ? `${edited[i]}-edit ${i}` : l)).join('\n');
    const r = merge3(lines.join('\n'), ours.join('\n'), theirs.join('\n'));
    assert.equal(r.conflicts, 0);
    assert.equal(r.text, expected);
  }
});

test('property: identity laws hold for arbitrary texts', () => {
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1664525 + 1013904223) >>> 0) % n);
  const rtext = () => Array.from({ length: rnd(8) }, () => `w${rnd(4)}`).join('\n');
  for (let n = 0; n < 500; n++) {
    const b = rtext();
    const o = rtext();
    assert.equal(merge3(b, o, b).text, o);
    assert.equal(merge3(b, b, o).text, o);
    assert.equal(merge3(b, o, o).text, o);
  }
});
