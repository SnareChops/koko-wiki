/**
 * The "vim config": a few lines like a .vimrc, kept in the browser and applied each time the vim
 * editor loads. Only key mappings are supported (that is what the editor library can do), plus
 * `let mapleader`, which the library lacks, so it is handled here. Anything else is reported
 * and skipped; a bad line never stops the rest from applying.
 *
 * This file is pure (no DOM, no CodeMirror) so it can be tested directly.
 */

export interface MapOp {
  lhs: string;
  rhs: string;
  /** 'normal' | 'insert' | 'visual' | 'operatorPending', or undefined for the library's default (normal). */
  ctx: string | undefined;
  /** :noremap family: the right-hand side is not itself remapped. */
  noremap: boolean;
  line: number;
}

export interface ConfigError {
  /** 'error': the line is skipped. 'warning': it is applied but may not behave as expected. */
  severity: 'error' | 'warning';
  line: number;
  text: string;
  message: string;
}

export interface ParsedConfig {
  ops: MapOp[];
  errors: ConfigError[];
}

export const MAX_CONFIG_LENGTH = 20000;

interface Spec { ctx?: string; noremap: boolean }

const COMMANDS: Record<string, Spec> = {
  map: { noremap: false }, noremap: { noremap: true }, no: { noremap: true },
  nmap: { ctx: 'normal', noremap: false }, nm: { ctx: 'normal', noremap: false },
  nnoremap: { ctx: 'normal', noremap: true }, nn: { ctx: 'normal', noremap: true },
  imap: { ctx: 'insert', noremap: false }, im: { ctx: 'insert', noremap: false },
  inoremap: { ctx: 'insert', noremap: true }, ino: { ctx: 'insert', noremap: true },
  vmap: { ctx: 'visual', noremap: false }, vm: { ctx: 'visual', noremap: false },
  xmap: { ctx: 'visual', noremap: false },
  vnoremap: { ctx: 'visual', noremap: true }, vn: { ctx: 'visual', noremap: true },
  xnoremap: { ctx: 'visual', noremap: true },
  omap: { ctx: 'operatorPending', noremap: false }, om: { ctx: 'operatorPending', noremap: false },
  onoremap: { ctx: 'operatorPending', noremap: true }, ono: { ctx: 'operatorPending', noremap: true },
};

export const SUPPORTED_COMMANDS = 'map, noremap, nmap, nnoremap, imap, inoremap, vmap, vnoremap, omap, onoremap';

// Flags that only matter to real vim's scripting; harmless to ignore.
const IGNORED_FLAGS = /^<(silent|nowait|unique|script|buffer)>$/i;
const LEADER = /^let\s+(?:g:)?mapleader\s*=\s*(?:"([^"]+)"|'([^']+)')$/;

export function parseVimConfig(text: string): ParsedConfig {
  const ops: MapOp[] = [];
  const errors: ConfigError[] = [];
  let leader = '\\'; // vim's default
  const lines = text.slice(0, MAX_CONFIG_LENGTH).split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = i + 1;
    const src = raw.trim();
    if (!src || src.startsWith('"')) return; // blank or comment
    const fail = (message: string) => errors.push({ severity: 'error', line, text: src, message });

    const lead = LEADER.exec(src);
    if (lead) {
      leader = lead[1] ?? lead[2]!;
      // The editor library runs a built-in key (like "," or Space) at once instead of waiting to see
      // whether a longer mapping follows, as real vim does. So a one-key leader other than "\" (which
      // vim does not use) would never reach the mappings; two-key leaders like "gl" are fine.
      if ((leader.length === 1 && leader !== '\\') || /^<space>$/i.test(leader)) {
        errors.push({ severity: 'warning', line, text: src, message: `"${leader}" is already a vim command in this editor, so mappings starting with it will not trigger. Use the default "\\" or a two-key leader such as "gl"` });
      }
      return;
    }

    const m = /^(\S+)\s*(.*)$/.exec(src)!;
    const name = m[1]!.replace(/!$/, '');
    const spec = COMMANDS[name];
    if (!spec) {
      fail(/^let\b/.test(src)
        ? 'only "let mapleader = ..." is supported'
        : `"${name}" is not supported (supported: ${SUPPORTED_COMMANDS})`);
      return;
    }
    let rest = m[2]!;
    for (;;) {
      const flag = /^(<[a-z]+>)\s*(.*)$/i.exec(rest);
      if (!flag) break;
      if (/^<expr>$/i.test(flag[1]!)) return fail('<expr> mappings are not supported');
      if (!IGNORED_FLAGS.test(flag[1]!)) break; // a real key like <Esc> or <Leader>
      rest = flag[2]!;
    }
    const parts = /^(\S+)\s+(.+)$/.exec(rest);
    if (!parts) return fail('needs a key and what it should do, e.g. "nnoremap Q dd"');
    const sub = (s: string) => s.replace(/<leader>/gi, leader);
    ops.push({ lhs: sub(parts[1]!), rhs: sub(parts[2]!.trim()), ctx: spec.ctx, noremap: spec.noremap, line });
  });
  if (text.length > MAX_CONFIG_LENGTH) errors.push({ severity: 'error', line: lines.length, text: '', message: `config is longer than ${MAX_CONFIG_LENGTH} characters; the rest was ignored` });
  return { ops, errors };
}
