import { resolveTheme, SETTINGS_KEY, type SettingsStore } from './settings.ts';

/**
 * Paints the chosen theme by setting `data-theme` on <html> (the palettes live in style.css),
 * follows the OS preference while the choice is "system", and picks up changes made in other tabs.
 * index.html does the first paint itself with a tiny inline script, so there is no flash.
 */
export function installTheme(settings: SettingsStore): void {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    document.documentElement.dataset.theme = resolveTheme(settings.get().theme, media.matches);
  };
  apply();
  settings.subscribe(apply);
  media.addEventListener('change', apply);
  window.addEventListener('storage', (e) => {
    if (e.key === SETTINGS_KEY || e.key === null) settings.reload();
  });
}
