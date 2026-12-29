import type { PlanResult } from './page-ops.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface AskOptions {
  heading: string;
  label: string;
  initial: string;
  confirm: string;
  /** One line of explanation under the field. */
  help: string;
  /** Works out what the operation would do for the typed value (reads pages, so it may take a moment). */
  plan(value: string): Promise<PlanResult>;
  /** What to tell the user about a plan, e.g. "Links in 3 pages will be updated: ...". */
  describe(plan: Extract<PlanResult, { ok: unknown }>['ok'], value: string): string;
}

/**
 * A small dialog asking for a new name / folder. While the user types it shows what would change, or
 * why it can't be done; the confirm button only works for a value that has a valid plan. Resolves
 * with the value and its plan, or null if cancelled.
 */
export function askPageOp(o: AskOptions): Promise<{ value: string; plan: Extract<PlanResult, { ok: unknown }>['ok'] } | null> {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'pageop';
    dlg.setAttribute('aria-label', o.heading);
    dlg.innerHTML = `
      <form method="dialog" class="pageop-form">
        <h2>${esc(o.heading)}</h2>
        <label>${esc(o.label)} <input name="value" autocomplete="off" spellcheck="false" value="${esc(o.initial)}"></label>
        <p class="pageop-help">${esc(o.help)}</p>
        <p class="pageop-note" role="status" aria-live="polite"></p>
        <div class="pageop-buttons">
          <button type="submit" class="primary" disabled>${esc(o.confirm)}</button>
          <button type="button" data-act="cancel">Cancel</button>
        </div>
      </form>`;
    document.body.append(dlg);
    const form = dlg.querySelector<HTMLFormElement>('form')!;
    const input = form.elements.namedItem('value') as HTMLInputElement;
    const note = dlg.querySelector<HTMLElement>('.pageop-note')!;
    const ok = dlg.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    let latest = 0;
    let ready: { value: string; plan: Extract<PlanResult, { ok: unknown }>['ok'] } | null = null;
    let timer: number | undefined;

    const check = async () => {
      const mine = ++latest;
      const value = input.value;
      ready = null;
      ok.disabled = true;
      note.classList.remove('bad');
      note.textContent = 'Checking…';
      let result: PlanResult;
      try {
        result = await o.plan(value);
      } catch (err) {
        if (mine !== latest) return;
        note.classList.add('bad');
        note.textContent = `Could not read the pages that link here (${err instanceof Error ? err.message : err}). Check your connection and try again.`;
        return;
      }
      if (mine !== latest) return; // the user typed on: this answer is stale
      if ('error' in result) {
        note.classList.add('bad');
        note.textContent = result.error;
        return;
      }
      ready = { value, plan: result.ok };
      note.textContent = o.describe(result.ok, value);
      ok.disabled = false;
    };
    const schedule = () => {
      latest++; // anything in flight is now stale
      ready = null;
      ok.disabled = true;
      note.textContent = '';
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void check(), 250);
    };

    const finish = (result: typeof ready) => {
      window.clearTimeout(timer);
      latest++;
      dlg.close();
      dlg.remove();
      resolve(result);
    };
    input.addEventListener('input', schedule);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (ready) finish(ready);
    });
    dlg.querySelector('[data-act="cancel"]')!.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); }); // Escape
    dlg.showModal();
    input.select();
    void check();
  });
}
