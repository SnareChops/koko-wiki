// A page can start with a small block of settings between "---" lines:
//
//   ---
//   tag: help-wanted
//   ---
//
//   # Page title
//
// Only `key: value` lines are allowed in the block; anything else and it is just page text (so a
// page that starts with a horizontal rule is not mistaken for one). Only `tag` is used so far; other
// keys are kept as they are when a tag is changed. Pure: the parser, the index and the editor share it.

const FENCE = /^---[ \t]*$/;
const LINE = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*?)[ \t]*$/;

export interface Frontmatter {
  /** The settings lines, without the "---" fences. */
  lines: string[];
  /** Text of the whole block including both fences and the line break after the closing one. */
  length: number;
  /** The line ending the block uses. */
  eol: '\n' | '\r\n';
}

/** The settings block at the very start of a page, or null if it doesn't start with a well-formed one. */
export function readFrontmatter(md: string): Frontmatter | null {
  if (!md.startsWith('---')) return null;
  const eol = md.includes('\r\n') ? '\r\n' : '\n';
  const raw = md.split(/\r?\n/);
  if (!FENCE.test(raw[0]!)) return null;
  let consumed = raw[0]!.length + eol.length;
  const lines: string[] = [];
  for (let i = 1; i < raw.length; i++) {
    const line = raw[i]!;
    if (FENCE.test(line)) return { lines, length: Math.min(consumed + line.length + (i < raw.length - 1 ? eol.length : 0), md.length), eol };
    if (line.trim() !== '' && !LINE.test(line)) return null;
    lines.push(line);
    consumed += line.length + eol.length;
  }
  return null; // never closed
}

/** The page text without its settings block (what gets drawn and searched). */
export function stripFrontmatter(md: string): string {
  const fm = readFrontmatter(md);
  return fm ? md.slice(fm.length) : md;
}

/** The value of the page's `tag:` line, or null. */
export function tagOf(md: string): string | null {
  const fm = readFrontmatter(md);
  if (!fm) return null;
  for (const l of fm.lines) {
    const m = LINE.exec(l);
    if (m && m[1] === 'tag') return m[2]!.replace(/^(["'])(.*)\1$/, '$2') || null;
  }
  return null;
}

/** The page text with its tag set to `tag` (null removes it). Other settings and the rest of the page are kept. */
export function withTag(md: string, tag: string | null): string {
  const fm = readFrontmatter(md);
  const eol = fm?.eol ?? '\n';
  const rest = fm ? md.slice(fm.length) : md;
  const kept = (fm?.lines ?? []).filter((l) => LINE.exec(l)?.[1] !== 'tag');
  const lines = tag === null ? kept : [`tag: ${tag}`, ...kept];
  if (lines.every((l) => l.trim() === '')) return fm ? rest.replace(/^(\r?\n)/, '') : md; // nothing left: drop the block and its blank line
  const block = `---${eol}${lines.join(eol)}${eol}---${eol}`;
  return block + (fm || rest.startsWith(eol) ? '' : eol) + (fm && !/^\r?\n/.test(rest) ? eol : '') + rest;
}
