// "Timestamp…" in the editor bar: pick a moment, pick how it should read, get <t:…:…> inserted.
// Readers see it in their own time zone; the picker only decides which moment it is.
import { STYLE_NAMES, TIMESTAMP_STYLES, formatTimestamp, localInputValue, parseMoment, timestampTag, type TimestampStyle, type Zone } from './timestamps.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Resolves with the text to insert (like "<t:1543395660:F>"), or null if cancelled. */
export function askTimestamp(now = Date.now()): Promise<string | null> {
  return new Promise((resolve) => {
    const startAt = Math.ceil(now / 3_600_000) * 3600; // the next full hour
    const myZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
    const dlg = document.createElement('dialog');
    dlg.className = 'pageop tsdialog';
    dlg.setAttribute('aria-label', 'Insert a timestamp');
    dlg.innerHTML = `
      <form method="dialog" class="pageop-form">
        <h2>Insert a timestamp</h2>
        <label>Date and time <input type="datetime-local" name="picker" value="${localInputValue(startAt)}" step="60"></label>
        <label>…or type it <input name="typed" autocomplete="off" spellcheck="false" placeholder="2026-12-31 20:00, 2026-12-31T20:00Z, or Unix seconds"></label>
        <label>Time zone for what you pick or type (unless it names its own)
          <select name="zone"><option value="local">Mine${myZone ? ` (${esc(myZone)})` : ''}</option><option value="UTC">UTC</option></select></label>
        <fieldset class="ts-styles"><legend>Show it as</legend>
          ${TIMESTAMP_STYLES.map((s) => `<label class="ts-style"><input type="radio" name="style" value="${s}"${s === 'F' ? ' checked' : ''}>
            <span class="ts-name">${STYLE_NAMES[s]}</span><span class="ts-sample" data-style="${s}"></span></label>`).join('')}
        </fieldset>
        <p class="pageop-help">Every reader sees this in their own time zone and language. The samples show how <em>you</em> see it.</p>
        <p class="pageop-note" role="status" aria-live="polite"></p>
        <div class="pageop-buttons">
          <button type="submit" class="primary" disabled>Insert</button>
          <button type="button" data-act="cancel">Cancel</button>
        </div>
      </form>`;
    document.body.append(dlg);
    const form = dlg.querySelector<HTMLFormElement>('form')!;
    const el = (name: string) => form.elements.namedItem(name) as HTMLInputElement & HTMLSelectElement;
    const picker = el('picker'); const typed = el('typed'); const zone = el('zone');
    const note = dlg.querySelector<HTMLElement>('.pageop-note')!;
    const ok = dlg.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const samples = [...dlg.querySelectorAll<HTMLElement>('.ts-sample')];
    let seconds: number | null = null;

    const refresh = () => {
      // Typing wins when there is something typed; otherwise the picker (always read in the chosen zone).
      const text = typed.value.trim();
      seconds = text !== '' ? parseMoment(text, zone.value as Zone) : picker.value ? parseMoment(picker.value, zone.value as Zone) : null;
      ok.disabled = seconds === null;
      note.classList.toggle('bad', seconds === null && text !== '');
      note.textContent = seconds !== null ? '' : text !== '' ? 'That isn\'t a date I can read. Try 2026-12-31 20:00' : 'Pick a date and time.';
      for (const s of samples) s.textContent = seconds === null ? '' : formatTimestamp(seconds, s.dataset.style as TimestampStyle, Date.now());
    };
    picker.addEventListener('input', () => { typed.value = ''; refresh(); });
    typed.addEventListener('input', refresh);
    zone.addEventListener('change', refresh);
    form.addEventListener('change', (e) => { if ((e.target as HTMLInputElement).name === 'style') refresh(); });

    const finish = (value: string | null) => { dlg.close(); dlg.remove(); resolve(value); };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (seconds === null) return;
      const style = (form.querySelector('input[name="style"]:checked') as HTMLInputElement).value as TimestampStyle;
      finish(timestampTag(seconds, style));
    });
    dlg.querySelector('[data-act="cancel"]')!.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); }); // Escape
    dlg.showModal();
    refresh();
    picker.focus();
  });
}
