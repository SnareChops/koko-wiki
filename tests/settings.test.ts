import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, SETTINGS_KEY, SettingsStore, parseSettings, resolveTheme, THEMES, SETTING_DEFS } from '../src/settings.ts';

function memory(initial?: string) {
  const m = new Map<string, string>(initial === undefined ? [] : [[SETTINGS_KEY, initial]]);
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

test('defaults when nothing is stored or the data is garbage', () => {
  assert.deepEqual(parseSettings(null), DEFAULT_SETTINGS);
  for (const bad of ['', '{', 'null', '[]', '42', '"x"']) assert.deepEqual(parseSettings(bad), DEFAULT_SETTINGS, bad);
});

test('bad values fall back one by one; unknown keys are dropped', () => {
  assert.deepEqual(parseSettings('{"theme":"nope","vimKeys":"yes","extra":1}'), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings('{"theme":"dark","vimKeys":"yes"}'), { theme: 'dark', vimKeys: false, previewVisible: true, emotes: true, vimConfig: '' });
  assert.deepEqual(parseSettings('{"theme":"nope","vimKeys":true}'), { theme: 'system', vimKeys: true, previewVisible: true, emotes: true, vimConfig: '' });
  assert.equal('extra' in parseSettings('{"extra":1}'), false);
});

test('a theme that was removed later falls back to following the system', () => {
  assert.equal(parseSettings('{"theme":"solarized"}').theme, 'system');
});

test('resolveTheme: explicit themes win, "system" follows the OS, unknown ids are safe', () => {
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('mystery', true), 'dark');
});

test('set() persists, notifies once per real change, and survives a new store', () => {
  const st = memory();
  const s = new SettingsStore(st);
  const seen: unknown[] = [];
  s.subscribe((v) => seen.push({ ...v }));
  s.set({ vimKeys: true });
  s.set({ vimKeys: true }); // no change: no event, no write
  s.set({ theme: 'dark' });
  assert.equal(seen.length, 2);
  assert.deepEqual(JSON.parse(st.m.get(SETTINGS_KEY)!), { theme: 'dark', vimKeys: true, previewVisible: true, emotes: true, vimConfig: '' });
  assert.deepEqual({ ...new SettingsStore(st).get() }, { theme: 'dark', vimKeys: true, previewVisible: true, emotes: true, vimConfig: '' });
});

test('set() ignores invalid values instead of storing them', () => {
  const s = new SettingsStore(memory());
  s.set({ theme: 'nope' });
  assert.equal(s.get().theme, 'system');
});

test('unsubscribe stops notifications', () => {
  const s = new SettingsStore(memory());
  let n = 0;
  const off = s.subscribe(() => n++);
  s.set({ vimKeys: true });
  off();
  s.set({ vimKeys: false });
  assert.equal(n, 1);
});

test('reload() picks up another tab\'s change and notifies', () => {
  const st = memory();
  const s = new SettingsStore(st);
  let n = 0;
  s.subscribe(() => n++);
  st.setItem(SETTINGS_KEY, '{"theme":"dark","vimKeys":true}');
  s.reload();
  s.reload();
  assert.deepEqual({ ...s.get() }, { theme: 'dark', vimKeys: true, previewVisible: true, emotes: true, vimConfig: '' });
  assert.equal(n, 1);
});

test('works (memory only) when storage is blocked or throws', () => {
  const s = new SettingsStore(null);
  s.set({ theme: 'light' });
  assert.equal(s.get().theme, 'light');
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); } };
  const t = new SettingsStore(throwing);
  t.set({ vimKeys: true });
  assert.equal(t.get().vimKeys, true);
});

test('menu definitions cover every theme and only valid keys', () => {
  const theme = SETTING_DEFS.find((d) => d.key === 'theme');
  assert.ok(theme && theme.type === 'select');
  assert.deepEqual(theme.options.map((o) => o.value), ['system', ...THEMES.map((t) => t.id)]);
  for (const d of SETTING_DEFS) assert.ok(d.key in DEFAULT_SETTINGS);
});

test('previewVisible defaults on, persists when turned off, and ignores non-booleans', () => {
  assert.equal(DEFAULT_SETTINGS.previewVisible, true);
  assert.equal(parseSettings('{"previewVisible":false}').previewVisible, false);
  assert.equal(parseSettings('{"previewVisible":"no"}').previewVisible, true);
  const st = memory();
  const s = new SettingsStore(st);
  s.set({ previewVisible: false });
  assert.equal(new SettingsStore(st).get().previewVisible, false);
});

test('vimConfig is kept as text, capped in size, and ignored when not a string', () => {
  assert.equal(parseSettings('{"vimConfig":"inoremap jk <Esc>"}').vimConfig, 'inoremap jk <Esc>');
  assert.equal(parseSettings('{"vimConfig":5}').vimConfig, '');
  assert.equal(parseSettings(JSON.stringify({ vimConfig: 'x'.repeat(20001) })).vimConfig, '');
  const s = new SettingsStore(memory());
  let n = 0;
  s.subscribe(() => n++);
  s.set({ vimConfig: 'nnoremap Q dd' });
  s.set({ vimConfig: 'nnoremap Q dd' });
  assert.equal(n, 1);
});

test('emotes defaults on (like chat apps), persists when turned off, and ignores non-booleans', () => {
  assert.equal(DEFAULT_SETTINGS.emotes, true);
  assert.equal(parseSettings('{"emotes":false}').emotes, false);
  assert.equal(parseSettings('{"emotes":"no"}').emotes, true);
  assert.ok(SETTING_DEFS.some((d) => d.key === 'emotes' && /7TV/.test(d.help ?? '')), 'the menu says who gets contacted');
});
