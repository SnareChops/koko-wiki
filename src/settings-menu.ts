import { SETTING_DEFS, type Settings, type SettingsStore } from './settings.ts';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The "Settings" dropdown in the header. It renders itself from SETTING_DEFS, writes straight to
 * the settings store (which persists to the browser), and mirrors the store, so a change made in
 * another tab shows up here too.
 */
export function mountSettingsMenu(root: HTMLElement, settings: SettingsStore, actions: Record<string, () => void> = {}): void {
  const rows = SETTING_DEFS.map((def) => {
    const helpId = `setting-help-${def.key}`;
    const help = def.help ? `<small id="${helpId}">${esc(def.help)}</small>` : '';
    const described = def.help ? ` aria-describedby="${helpId}"` : '';
    if (def.type === 'select') {
      const opts = def.options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
      return `<div class="setting"><label>${esc(def.label)}<select data-setting="${def.key}"${described}>${opts}</select></label>${help}</div>`;
    }
    const extra = def.extra ? `<button type="button" class="menu-link" data-action="${esc(def.extra.action)}" data-needs="${def.key}" hidden>${esc(def.extra.label)}</button>` : '';
    return `<div class="setting"><label class="inline"><input type="checkbox" data-setting="${def.key}"${described} /> ${esc(def.label)}</label>${help}${extra}</div>`;
  }).join('');

  root.classList.add('settings');
  root.innerHTML = `
    <button type="button" class="settings-btn" aria-haspopup="true" aria-expanded="false" aria-controls="settings-menu">⚙ Settings</button>
    <div class="menu" id="settings-menu" role="group" aria-label="Settings" hidden>
      ${rows}
      <p class="menu-note">Saved in this browser.</p>
    </div>`;

  const btn = root.querySelector<HTMLButtonElement>('.settings-btn')!;
  const menu = root.querySelector<HTMLElement>('.menu')!;

  const setOpen = (open: boolean) => {
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  };
  const sync = () => {
    const values: Record<string, unknown> = { ...settings.get() };
    for (const el of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-setting]')) {
      const v = values[el.dataset.setting!];
      if (el instanceof HTMLInputElement) el.checked = v === true;
      else el.value = String(v);
    }
    for (const link of root.querySelectorAll<HTMLElement>('[data-needs]')) link.hidden = values[link.dataset.needs!] !== true;
  };

  btn.addEventListener('click', () => setOpen(!!menu.hidden));
  menu.addEventListener('click', (e) => {
    const action = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action;
    if (!action) return;
    setOpen(false);
    actions[action]?.();
  });
  menu.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const key = el.dataset.setting;
    if (!key) return;
    settings.set({ [key]: el instanceof HTMLInputElement ? el.checked : el.value } as Partial<Settings>);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !root.contains(e.target as Node)) setOpen(false);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      e.stopPropagation();
      setOpen(false);
      btn.focus();
    }
  });
  settings.subscribe(sync);
  sync();
}
