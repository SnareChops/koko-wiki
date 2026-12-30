/**
 * Per-browser preferences (theme, editor keybindings, ...), remembered in localStorage.
 *
 * To add a setting: add a field to `Settings`, a default, a validator in `parse`, and an entry in
 * `SETTING_DEFS` (the settings menu renders itself from that list).
 * To add a theme: add an entry to `THEMES` and a `[data-theme="<id>"]` block in style.css.
 */

import { MAX_CONFIG_LENGTH } from './vim-config.ts';

export interface ThemeDef {
  id: string;
  label: string;
}

/** Selectable themes. "system" (follow the OS light/dark preference) is offered in addition. */
export const THEMES: readonly ThemeDef[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'neon', label: 'Neon' },
];

export const SYSTEM_THEME = 'system';

export interface Settings {
  /** "system" or the id of an entry in THEMES. */
  theme: string;
  /** Edit pages with vim keybindings (loads the vim editor on demand). */
  vimKeys: boolean;
  /** Show the live preview next to the editor (it can be collapsed to give the text more room). */
  previewVisible: boolean;
  /** Show the channel's emotes (loaded from 7TV by this browser). Off = no contact with 7TV at all. */
  emotes: boolean;
  /** Key mappings applied whenever the vim editor loads (see vim-config.ts). Edited in its own dialog. */
  vimConfig: string;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = { theme: SYSTEM_THEME, vimKeys: false, previewVisible: true, emotes: true, vimConfig: '' };

export const SETTINGS_KEY = 'kokowiki:settings';

export type SettingDef =
  | { key: 'theme'; type: 'select'; label: string; help?: string; options: readonly { value: string; label: string }[] }
  | { key: 'vimKeys' | 'previewVisible' | 'emotes'; type: 'toggle'; label: string; help?: string; extra?: { action: string; label: string } };

/** What the settings menu shows, in order. */
export const SETTING_DEFS: readonly SettingDef[] = [
  {
    key: 'theme',
    type: 'select',
    label: 'Theme',
    options: [{ value: SYSTEM_THEME, label: 'Match system' }, ...THEMES.map((t) => ({ value: t.id, label: t.label }))],
  },
  {
    key: 'vimKeys',
    type: 'toggle',
    label: 'Vim keybindings',
    help: 'In the page editor. Loads a larger editor the first time you use it.',
    // Shown only while this is on.
    extra: { action: 'vimConfig', label: 'Edit vim config…' },
  },
  { key: 'previewVisible', type: 'toggle', label: 'Show live preview while editing' },
  {
    key: 'emotes',
    type: 'toggle',
    label: 'Show emotes',
    help: 'Loads the channel\'s emotes from 7TV, as chat apps do, so 7TV can see your IP address. Turn off to never contact it.',
  },
];

/** Reads stored JSON defensively: unknown keys are dropped and bad values fall back to defaults. */
export function parseSettings(raw: string | null): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (!raw) return out;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return out; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
  const d = data as Record<string, unknown>;
  if (typeof d.theme === 'string' && (d.theme === SYSTEM_THEME || THEMES.some((t) => t.id === d.theme))) out.theme = d.theme;
  if (typeof d.vimKeys === 'boolean') out.vimKeys = d.vimKeys;
  if (typeof d.previewVisible === 'boolean') out.previewVisible = d.previewVisible;
  if (typeof d.emotes === 'boolean') out.emotes = d.emotes;
  if (typeof d.vimConfig === 'string' && d.vimConfig.length <= MAX_CONFIG_LENGTH) out.vimConfig = d.vimConfig;
  return out;
}

/** The concrete theme id to paint with: "system" resolves to light or dark. */
export function resolveTheme(choice: string, prefersDark: boolean): string {
  if (choice !== SYSTEM_THEME && THEMES.some((t) => t.id === choice)) return choice;
  return prefersDark ? 'dark' : 'light';
}

const same = (a: Settings, b: Settings) => (Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]).every((k) => a[k] === b[k]);

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export class SettingsStore {
  private current: Settings;
  private readonly listeners = new Set<(s: Settings) => void>();
  private readonly storage: Store | null;

  constructor(storage: Store | null) {
    this.storage = storage;
    this.current = parseSettings(this.read());
  }

  get(): Readonly<Settings> {
    return this.current;
  }

  set(patch: Partial<Settings>): void {
    const next = parseSettings(JSON.stringify({ ...this.current, ...patch }));
    if (same(next, this.current)) return;
    this.current = next;
    try { this.storage?.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch { /* applies for this visit only */ }
    this.emit();
  }

  /** Re-reads storage (another tab changed it). */
  reload(): void {
    const next = parseSettings(this.read());
    if (same(next, this.current)) return;
    this.current = next;
    this.emit();
  }

  subscribe(fn: (s: Settings) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private read(): string | null {
    try { return this.storage?.getItem(SETTINGS_KEY) ?? null; } catch { return null; }
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn(this.current);
  }
}

/** The store backed by this browser's localStorage (memory-only when storage is blocked). */
export function openSettings(): SettingsStore {
  let storage: Storage | null = null;
  try { storage = window.localStorage; } catch { /* blocked */ }
  return new SettingsStore(storage);
}
