// Three-way text merge, by lines. Used at submit time: the user's edits (`ours`) are merged onto
// the repository's current text (`theirs`), using the text the user started from as `base`.
// Edits to different parts of a page merge automatically; only overlapping edits conflict.

import { diffLines, type DiffOp } from './diff.ts';

interface Region {
  s: number; // replaces base lines [s, e) ...
  e: number;
  lines: string[]; // ... with these lines (e === s means a pure insertion)
  side: 'a' | 'b';
}

const split = (t: string): string[] => (t === '' ? [] : t.split('\n'));

function regionsOf(ops: DiffOp[], side: 'a' | 'b'): Region[] {
  const out: Region[] = [];
  let baseIndex = 0;
  let cur: Region | null = null;
  for (const op of ops) {
    if (op.type === 'same') {
      cur = null;
      baseIndex++;
      continue;
    }
    if (!cur) {
      cur = { s: baseIndex, e: baseIndex, lines: [], side };
      out.push(cur);
    }
    if (op.type === 'del') {
      cur.e++;
      baseIndex++;
    } else {
      cur.lines.push(op.line);
    }
  }
  return out;
}

export interface MergeResult {
  text: string;
  /** Number of overlapping edits that could not be combined (each is marked in `text`). */
  conflicts: number;
}

export const OURS_LABEL = 'yours';
export const THEIRS_LABEL = 'latest on the site';

export function merge3(base: string, ours: string, theirs: string): MergeResult {
  if (ours === theirs) return { text: ours, conflicts: 0 };
  if (theirs === base) return { text: ours, conflicts: 0 };
  if (ours === base) return { text: theirs, conflicts: 0 };

  const baseLines = split(base);
  const all = [
    ...regionsOf(diffLines(base, ours), 'a'),
    ...regionsOf(diffLines(base, theirs), 'b'),
  ].sort((x, y) => x.s - y.s || x.e - y.e || (x.side < y.side ? -1 : 1));

  const out: string[] = [];
  let pos = 0;
  let conflicts = 0;

  for (let i = 0; i < all.length; ) {
    // Gather a cluster of regions that overlap each other (edits that merely sit side by side don't).
    const cluster = [all[i++]];
    let end = cluster[0].e;
    const start = cluster[0].s;
    while (i < all.length) {
      const r = all[i];
      const bothInsertionsAtSamePoint = r.s === start && r.e === r.s && end === start;
      if (!(r.s < end || bothInsertionsAtSamePoint)) break;
      end = Math.max(end, r.e);
      cluster.push(r);
      i++;
    }

    out.push(...baseLines.slice(pos, start));
    pos = end;

    const apply = (side: 'a' | 'b'): string[] => {
      const res: string[] = [];
      let p = start;
      for (const r of cluster.filter((c) => c.side === side)) {
        res.push(...baseLines.slice(p, r.s), ...r.lines);
        p = r.e;
      }
      res.push(...baseLines.slice(p, end));
      return res;
    };

    const sides = new Set(cluster.map((c) => c.side));
    if (sides.size === 1) {
      out.push(...apply(cluster[0].side));
      continue;
    }
    const a = apply('a');
    const b = apply('b');
    if (a.join('\n') === b.join('\n')) {
      out.push(...a); // both sides made the same change
    } else {
      conflicts++;
      out.push(`<<<<<<< ${OURS_LABEL}`, ...a, '=======', ...b, `>>>>>>> ${THEIRS_LABEL}`);
    }
  }

  out.push(...baseLines.slice(pos));
  return { text: out.join('\n'), conflicts };
}

/** True if the text still contains unresolved conflict markers from a merge. */
export function hasConflictMarkers(text: string): boolean {
  return /^<<<<<<< .*$/m.test(text) && /^=======$/m.test(text) && /^>>>>>>> .*$/m.test(text);
}
