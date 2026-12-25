// Small line-based diff (LCS), enough to review a page's changes before submitting them.

export type DiffOp = { type: 'same' | 'add' | 'del'; line: string };

const MAX_CELLS = 4_000_000; // beyond this, skip LCS and show a wholesale replace

export function diffLines(a: string, b: string): DiffOp[] {
  const x = a === '' ? [] : a.split('\n');
  const y = b === '' ? [] : b.split('\n');

  // Trim the common prefix/suffix first: edits are usually local, and it shrinks the table.
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let endX = x.length;
  let endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) {
    endX--;
    endY--;
  }

  const head = x.slice(0, start).map((line): DiffOp => ({ type: 'same', line }));
  const tail = x.slice(endX).map((line): DiffOp => ({ type: 'same', line }));
  const mid = diffMiddle(x.slice(start, endX), y.slice(start, endY));
  return [...head, ...mid, ...tail];
}

function diffMiddle(x: string[], y: string[]): DiffOp[] {
  const n = x.length;
  const m = y.length;
  if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) {
    return [...x.map((line): DiffOp => ({ type: 'del', line })), ...y.map((line): DiffOp => ({ type: 'add', line }))];
  }
  // lcs[i][j] = LCS length of x[i..] and y[j..]
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const out: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ type: 'same', line: x[i] });
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) {
      out.push({ type: 'del', line: x[i++] });
    } else {
      out.push({ type: 'add', line: y[j++] });
    }
  }
  while (i < n) out.push({ type: 'del', line: x[i++] });
  while (j < m) out.push({ type: 'add', line: y[j++] });
  return out;
}

/** Keeps changed lines plus `context` lines around them; `null` marks a skipped stretch. */
export function withContext(ops: DiffOp[], context = 2): (DiffOp | null)[] {
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, i) => {
    if (op.type === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  const out: (DiffOp | null)[] = [];
  ops.forEach((op, i) => {
    if (keep[i]) out.push(op);
    else if (out.length > 0 && out[out.length - 1] !== null) out.push(null);
  });
  if (out[out.length - 1] === null) out.pop();
  return out;
}
