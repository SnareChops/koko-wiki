import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVimConfig, MAX_CONFIG_LENGTH } from '../src/vim-config.ts';

const ops = (t: string) => parseVimConfig(t).ops.map(({ lhs, rhs, ctx, noremap }) => ({ lhs, rhs, ctx, noremap }));

test('empty text, blank lines and "comments produce nothing', () => {
  assert.deepEqual(parseVimConfig(''), { ops: [], errors: [] });
  assert.deepEqual(parseVimConfig('\n  \n" a comment\n   " indented comment\n'), { ops: [], errors: [] });
});

test('each command family maps to the right mode and remap behaviour', () => {
  assert.deepEqual(ops('inoremap jk <Esc>'), [{ lhs: 'jk', rhs: '<Esc>', ctx: 'insert', noremap: true }]);
  assert.deepEqual(ops('nmap Y y$'), [{ lhs: 'Y', rhs: 'y$', ctx: 'normal', noremap: false }]);
  assert.deepEqual(ops('vnoremap < <gv'), [{ lhs: '<', rhs: '<gv', ctx: 'visual', noremap: true }]);
  assert.deepEqual(ops('map Q dd'), [{ lhs: 'Q', rhs: 'dd', ctx: undefined, noremap: false }]);
  assert.deepEqual(ops('noremap Q dd'), [{ lhs: 'Q', rhs: 'dd', ctx: undefined, noremap: true }]);
  assert.deepEqual(ops('nn Q dd\nino jk <Esc>').map((o) => o.ctx), ['normal', 'insert']);
});

test('the right-hand side may contain spaces; surrounding space is trimmed', () => {
  assert.deepEqual(ops('  nnoremap   <C-s>    :w<CR>  '), [{ lhs: '<C-s>', rhs: ':w<CR>', ctx: 'normal', noremap: true }]);
  assert.equal(ops('nnoremap gx :s/a b/c d/<CR>')[0]!.rhs, ':s/a b/c d/<CR>');
});

test('<silent>/<nowait> style flags are ignored, real keys like <Esc> are not', () => {
  assert.deepEqual(ops('nnoremap <silent> <nowait> Q dd'), [{ lhs: 'Q', rhs: 'dd', ctx: 'normal', noremap: true }]);
  assert.equal(ops('inoremap <Esc> <Esc>l')[0]!.lhs, '<Esc>');
  assert.equal(parseVimConfig('nnoremap <expr> Q dd').errors.length, 1);
});

test('let mapleader applies to the lines after it, in either side of a mapping', () => {
  const t = 'nnoremap <Leader>a first\nlet mapleader = ","\nnnoremap <Leader>w :w<CR>\nnnoremap x <leader>y\nlet g:mapleader = \'<Space>\'\nnnoremap <Leader>z z';
  assert.deepEqual(ops(t).map((o) => [o.lhs, o.rhs]), [['\\a', 'first'], [',w', ':w<CR>'], ['x', ',y'], ['<Space>z', 'z']]);
});

test('a one-key leader that is already a vim command warns (but the mappings are still produced); "\\" and two-key leaders do not', () => {
  for (const key of [',', '<Space>', '-']) {
    const r = parseVimConfig(`let mapleader = "${key}"\nnnoremap <Leader>x dd`);
    assert.equal(r.ops.length, 1, key);
    assert.deepEqual(r.errors.map((e) => [e.severity, e.line]), [['warning', 1]], key);
  }
  for (const key of ['\\', 'gl', '<C-g>']) assert.deepEqual(parseVimConfig(`let mapleader = "${key}"`).errors, [], key);
});

test('bad lines are reported with their line number and do not stop the others', () => {
  const r = parseVimConfig('nnoremap Q dd\nset tabstop=4\nnnoremap onlykey\nlet x = 1\nfoo bar\ninoremap jk <Esc>');
  assert.deepEqual(r.ops.map((o) => o.lhs), ['Q', 'jk']);
  assert.deepEqual(r.errors.map((e) => e.line), [2, 3, 4, 5]);
  assert.ok(r.errors.every((e) => e.severity === 'error'));
  assert.match(r.errors[0]!.message, /"set" is not supported/);
  assert.match(r.errors[1]!.message, /needs a key/);
  assert.match(r.errors[2]!.message, /mapleader/);
});

test('Windows line endings work; overlong config is cut off with a note', () => {
  assert.equal(ops('nnoremap Q dd\r\ninoremap jk <Esc>\r\n').length, 2);
  const r = parseVimConfig('nnoremap Q dd\n' + '"x'.repeat(MAX_CONFIG_LENGTH));
  assert.equal(r.ops.length, 1);
  assert.match(r.errors.at(-1)!.message, /longer than/);
});

test('never throws, whatever the input', () => {
  for (const s of ['<', '<>', 'map', 'map ', 'nnoremap <Leader>', 'let mapleader =', '\0', '"'.repeat(5), 'nnoremap <silent>', 'nnoremap <silent> x']) {
    assert.doesNotThrow(() => parseVimConfig(s), s);
  }
});
