import { diffLines, withContext } from './diff.ts';
import { statusOf, type Draft } from './drafts.ts';
import type { PageHost } from './editor.ts';
import { hasConflictMarkers } from './merge.ts';
import { extractMediaRefs, formatSize, mediaKindOf } from './media.ts';
import { submitChanges, defaultTitle, describeChanges, type Issue, type RepoConfig } from './github.ts';
import { ORDER_DRAFT_ID, isOrderId } from './order.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const TOKEN_KEY = 'kokowiki:token';
function loadToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}
function saveToken(token: string, remember: boolean): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
  } catch { /* storage unavailable: the token just isn't remembered */ }
}

/** A thumbnail for an image, or a player for audio, for a file in the review list. */
function previewHtml(path: string, url: string | null): string {
  if (!url) return '';
  return mediaKindOf(path) === 'audio'
    ? `<audio controls preload="none" src="${esc(url)}"></audio>`
    : `<img class="thumb" src="${esc(url)}" alt="" loading="lazy">`;
}

function diffHtml(d: Draft): string {
  const ops = withContext(diffLines(d.base ?? '', d.text ?? ''), 2);
  if (ops.length === 0) return '<span class="gap">No textual changes</span>';
  return ops
    .map((o) =>
      o === null
        ? '<span class="gap">⋯</span>'
        : `<span class="${o.type}">${o.type === 'add' ? '+' : o.type === 'del' ? '-' : ' '} ${esc(o.line)}</span>`,
    )
    .join('');
}

export interface ReviewOptions {
  /** Where to submit; null when the site has no repository configured. */
  config: RepoConfig | null;
  onOpen?(): void;
  onClose?(): void;
}

/** The "Review & submit" dialog: every change with a diff, then one button to send them all as one PR. */
export function createReviewDialog(host: PageHost, opts: ReviewOptions): { open(): void } {
  const { store, } = host;
  const dialog = document.createElement('dialog');
  dialog.className = 'changes';
  dialog.innerHTML = `
    <form method="dialog" class="changes-head"><h2>Review &amp; submit</h2><button aria-label="Close">✕</button></form>
    <p class="warn nopersist" hidden>Your browser isn't letting this site store changes, so they will be lost when you close the tab.</p>
    <div class="changes-body"></div>
    <section class="submit">
      <p class="warn not-configured" hidden>Submitting isn't set up for this site yet: no repository is configured in <code>wiki.config.json</code>.</p>
      <div class="submit-form">
        <label>Title <input name="title" autocomplete="off"></label>
        <label>Description <textarea name="body" rows="2" placeholder="Optional: what changed and why"></textarea></label>
        <label>GitHub token <input name="token" type="password" autocomplete="off" spellcheck="false" placeholder="ghp_… or github_pat_…"></label>
        <label class="inline"><input type="checkbox" name="remember"> Remember the token on this device</label>
        <details class="token-help"><summary>Which token do I need?</summary>
          <p>Create one at <a href="https://github.com/settings/tokens" target="_blank" rel="noopener noreferrer">github.com/settings/tokens</a>.
          A <b>classic</b> token with the <code>public_repo</code> scope (<code>repo</code> for a private repository) works for everyone. A fine-grained token only works if you have write access to this repository (Contents and Pull requests: read &amp; write).</p>
          <p>The token is sent only to api.github.com, never to this site's host. Don't tick "remember" on a shared computer.</p>
        </details>
      </div>
      <div class="progress" role="status" aria-live="polite"></div>
      <div class="issues" role="alert"></div>
      <div class="success" hidden></div>
      <div class="changes-foot">
        <button type="button" data-act="discard-all">Discard all</button>
        <span class="spacer"></span>
        <button type="button" class="primary" data-act="submit">Submit all changes</button>
      </div>
    </section>`;
  document.body.append(dialog);

  const $ = <T extends HTMLElement>(sel: string) => dialog.querySelector<T>(sel)!;
  const body = $('.changes-body');
  const progress = $('.progress');
  const issuesEl = $('.issues');
  const success = $('.success');
  const submitBtn = $<HTMLButtonElement>('[data-act="submit"]');
  const discardAllBtn = $<HTMLButtonElement>('[data-act="discard-all"]');
  const field = (name: string) => dialog.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const expanded = new Set<string>();
  let renderId = 0;
  let busy = false;
  let titleTouched = false;

  if (!opts.config) {
    $('.not-configured').hidden = false;
    $('.submit-form').hidden = true;
  }
  field('title').addEventListener('input', () => (titleTouched = true));

  function renderList() {
    $('.nopersist').hidden = store.persistent;
    const drafts = store.listAll(); // the pages, and the menu order if it was changed
    const pending = store.listPending();
    const orderPending = store.getPending(ORDER_DRAFT_ID);
    // Only files some changed page actually uses are uploaded; others are left out (and say so).
    const referenced = new Set(drafts.flatMap((d) => (d.text === null || isOrderId(d.id) ? [] : extractMediaRefs(d.text, d.id))));
    const newFiles = store.newMedia();
    const usedFiles = newFiles.filter((m) => referenced.has(m.path));
    const sentFiles = store.listMedia().filter((m) => m.submitted);
    const blockedByMarkers = drafts.some((d) => d.text !== null && hasConflictMarkers(d.text));
    const total = drafts.length + usedFiles.length;
    discardAllBtn.disabled = store.size === 0 || busy;
    submitBtn.disabled = total === 0 || busy || blockedByMarkers || !opts.config;
    submitBtn.textContent = total ? `Submit all changes (${total})` : 'Submit all changes';
    if (!titleTouched) field('title').value = total ? defaultTitle(drafts, usedFiles.length) : '';

    const draftRows = drafts.map((d) => {
      const status = statusOf(d);
      const open = expanded.has(d.id);
      if (isOrderId(d.id)) {
        return `<section class="change" data-id="${esc(d.id)}">
        <header>
          <span class="chip ${status}">${status}</span>
          <span>Menu order</span>
          <span class="spacer"></span>
          <button type="button" data-act="toggle">${open ? 'Hide changes' : 'Show changes'}</button>
          <button type="button" data-act="discard">Discard</button>
        </header>
        <pre class="diff" ${open ? '' : 'hidden'}>${open ? diffHtml(d) : ''}</pre>
      </section>`;
      }
      const marked = d.text !== null && hasConflictMarkers(d.text);
      return `<section class="change" data-id="${esc(d.id)}">
        <header>
          <span class="chip ${status}">${status}</span>
          ${marked ? '<span class="chip conflict">needs your decision</span>' : ''}
          <a href="${esc(host.pageUrl(d.id))}">${esc(d.id)}</a>
          <span class="spacer"></span>
          ${marked ? '<button type="button" data-act="resolve">Resolve in editor</button>' : ''}
          <button type="button" data-act="toggle">${open ? 'Hide changes' : 'Show changes'}</button>
          <button type="button" data-act="discard">Discard</button>
        </header>
        <p class="stale warn" hidden></p>
        <pre class="diff" ${open ? '' : 'hidden'}>${open ? diffHtml(d) : ''}</pre>
      </section>`;
    });
    const orderPendingRow = orderPending
      ? `<section class="change pending" data-id="${esc(ORDER_DRAFT_ID)}"><header>
        <span class="chip pending">submitted</span>
        <span>Menu order</span>
        <span class="spacer"></span>
        <a href="${esc(orderPending.url)}" target="_blank" rel="noopener noreferrer">PR #${orderPending.pr}</a>
        <button type="button" data-act="forget" title="Stop showing the submitted order (use this if the PR was closed without merging)">Forget</button>
      </header></section>`
      : '';
    const pendingRows = pending.map(
      (p) => `<section class="change pending" data-id="${esc(p.id)}"><header>
        <span class="chip pending">submitted</span>
        <a href="${esc(host.pageUrl(p.id))}">${esc(p.id)}</a>
        <span class="spacer"></span>
        <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">PR #${p.pr}</a>
        <button type="button" data-act="forget" title="Stop showing the submitted text (use this if the PR was closed without merging)">Forget</button>
      </header></section>`,
    );
    const fileRow = (m: (typeof newFiles)[number]) => {
      const used = referenced.has(m.path);
      return `<section class="change file" data-path="${esc(m.path)}"><header>
        <span class="chip new">file</span>
        ${used ? '' : '<span class="chip modified">unused</span>'}
        <code>${esc(m.path)}</code> <span class="size">${formatSize(m.blob.size)}</span>
        <span class="spacer"></span>
        <button type="button" data-act="discard-file" data-path="${esc(m.path)}">Discard</button>
      </header>
      ${previewHtml(m.path, host.media(m.path))}
      ${used ? '' : '<p class="stale warn">No page you changed uses this file, so it will not be uploaded.</p>'}</section>`;
    };
    const sentRows = sentFiles.map((m) => `<section class="change pending file" data-path="${esc(m.path)}"><header>
        <span class="chip pending">submitted</span><code>${esc(m.path)}</code>
        <span class="spacer"></span>
        ${m.submitted!.url ? `<a href="${esc(m.submitted!.url)}" target="_blank" rel="noopener noreferrer">PR #${m.submitted!.pr}</a>` : ''}
        <button type="button" data-act="forget-file" data-path="${esc(m.path)}" title="Stop keeping this file (use this if the PR was closed without merging)">Forget</button>
      </header>${previewHtml(m.path, host.media(m.path))}</section>`);
    body.innerHTML =
      (drafts.length === 0 && newFiles.length === 0
        ? '<p class="empty">No changes yet. Turn on edit mode and change any pages (or add images and audio); come back here to submit them all at once.</p>'
        : `<h3>Ready to submit</h3>${draftRows.join('')}${newFiles.map(fileRow).join('')}`) +
      (pending.length || sentFiles.length || orderPending ? `<h3>Submitted, waiting for the site to update</h3>${orderPendingRow}${pendingRows.join('')}${sentRows.join('')}` : '');

    // Informational: has the live site's copy moved since this edit started? (It is merged at submit time.)
    const mine = ++renderId;
    for (const d of drafts) {
      if (isOrderId(d.id)) continue; // reorders are merged folder by folder at submit time; nothing to warn about
      if (store.getPending(d.id)) continue; // base is our own PR's text, not the site's
      host.live(d.id).then((liveNow) => {
        const note =
          d.base === null ? (liveNow === null ? null : 'A page with this name now exists on the site.')
          : liveNow === null ? 'This page was removed from the site after you started editing.'
          : liveNow === d.base ? null : 'This page changed on the site after you started editing. Your edits will be merged with those changes when you submit.';
        const el = body.querySelector<HTMLElement>(`.change[data-id="${CSS.escape(d.id)}"] .stale`);
        if (mine === renderId && note && el) {
          el.textContent = note;
          el.hidden = false;
        }
      }, () => {});
    }
  }

  function showIssues(issues: Issue[]) {
    issuesEl.innerHTML =
      '<p><b>No changes were sent to GitHub.</b> Sort these out, then submit again:</p>' +
      issues.map((i) => {
        const id = esc(i.id);
        const actions =
          i.kind === 'pr-conflict'
            ? `<a href="${esc(i.url ?? '#')}" target="_blank" rel="noopener noreferrer">Open the pull request</a>`
          : i.kind === 'media-conflict'
            ? `<button type="button" data-act="discard-file" data-path="${id}">Discard this file</button>`
          : i.kind === 'conflict' || i.kind === 'markers'
            ? `<button type="button" data-act="resolve" data-id="${id}">Resolve in editor</button>`
            : i.kind === 'deleted-but-edited'
              ? `<button type="button" data-act="fix-delete-anyway" data-id="${id}">Delete anyway</button>
                 <button type="button" data-act="fix-discard" data-id="${id}">Keep the page (drop my deletion)</button>`
              : `<button type="button" data-act="fix-recreate" data-id="${id}">Recreate it with my version</button>
                 <button type="button" data-act="fix-discard" data-id="${id}">Discard my edit</button>`;
        return `<div class="issue" data-issue="${id}"><b>${id}</b>: ${esc(i.message)} ${actions}</div>`;
      }).join('');
    issuesEl.dataset.json = JSON.stringify(issues);
  }
  const issueFor = (id: string): Issue | undefined => (JSON.parse(issuesEl.dataset.json ?? '[]') as Issue[]).find((i) => i.id === id);

  function showError(message: string) {
    issuesEl.innerHTML = `<p class="error">${esc(message)}</p><p>Your changes are still saved on this device.</p>`;
    delete issuesEl.dataset.json;
  }

  async function submit() {
    if (busy || !opts.config) return;
    const drafts = store.listAll();
    const referencedNow = new Set(drafts.flatMap((d) => (d.text === null || isOrderId(d.id) ? [] : extractMediaRefs(d.text, d.id))));
    const files = store.newMedia().filter((m) => referencedNow.has(m.path));
    const token = field('token').value.trim();
    issuesEl.innerHTML = '';
    success.hidden = true;
    if (!token) return showError('Paste a GitHub token first (see "Which token do I need?").');
    saveToken(token, field('remember').checked);
    busy = true;
    renderList();
    try {
      const out = await submitChanges({
        token, config: opts.config, drafts,
        media: files.map((m) => ({ path: m.path, blob: m.blob })),
        title: field('title').value.trim() || defaultTitle(drafts, files.length),
        body: field('body').value.trim() || describeChanges(drafts, files.map((m) => m.path)),
        onProgress: (m) => (progress.textContent = m),
      });
      progress.textContent = '';
      if (out.status === 'submitted') {
        await store.markSubmitted(drafts, out.committed, { number: out.prNumber, url: out.prUrl }, [...out.committedMedia, ...out.existingMedia]);
        const pageCount = out.committed.filter((c) => !isOrderId(c.id)).length;
        const sent = [
          pageCount ? `${pageCount} page${pageCount === 1 ? '' : 's'}` : '',
          out.committed.length > pageCount ? 'the menu order' : '',
          out.mediaFiles ? `${out.mediaFiles} file${out.mediaFiles === 1 ? '' : 's'}` : '',
        ].filter(Boolean).join(' and ');
        success.innerHTML = `Submitted ${sent} ${out.appended ? 'to your open' : 'in a new'} pull request:
          <a href="${esc(out.prUrl)}" target="_blank" rel="noopener noreferrer">#${out.prNumber}</a>.
          These pages keep showing your text until the pull request is merged and the site updates.`;
        success.hidden = false;
      } else if (out.status === 'nothing-to-do') {
        await store.markSubmitted(drafts, [], { number: 0, url: '' }, out.existingMedia);
        success.textContent = 'The repository already contains all of these changes, so there was nothing to submit.';
        success.hidden = false;
      } else {
        // Rewrite each draft onto the repository's latest text; overlaps are marked in the page for you to resolve.
        for (const r of out.rebases) await store.rebase(r.id, r.base, r.text);
        showIssues(out.issues);
      }
    } catch (err) {
      progress.textContent = '';
      showError(err instanceof Error ? err.message : String(err));
    } finally {
      busy = false;
      renderList();
    }
  }

  dialog.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest('button');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id ?? (btn.closest('.change') as HTMLElement | null)?.dataset.id;
    if (act === 'submit') return void submit();
    if (act === 'discard-all') {
      if (confirm(`Discard all ${store.size} unsubmitted change(s), including added files? This can't be undone.`)) await store.discardAll();
    } else if (act === 'toggle' && id) {
      if (!expanded.delete(id)) expanded.add(id);
      renderList();
    } else if (act === 'discard' && id) {
      if (confirm(isOrderId(id) ? 'Discard your changes to the menu order?' : `Discard your changes to "${id}"?`)) await store.discard(id);
    } else if (act === 'discard-file' && btn.dataset.path) {
      if (confirm(`Discard the file "${btn.dataset.path}"? Pages that use it will show a "not found" note.`)) await store.removeMedia(btn.dataset.path);
      btn.closest('.issue')?.remove();
    } else if (act === 'forget-file' && btn.dataset.path) {
      await store.removeMedia(btn.dataset.path);
    } else if (act === 'forget' && id) {
      await store.forgetPending(id);
    } else if (act === 'resolve' && id) {
      dialog.close();
      host.edit(id);
    } else if (act?.startsWith('fix-') && id) {
      const issue = issueFor(id);
      if (act === 'fix-discard') await store.discard(id);
      else if (act === 'fix-delete-anyway') await store.rebase(id, issue?.theirs ?? null);
      else if (act === 'fix-recreate') await store.rebase(id, null);
      btn.closest('.issue')?.remove();
    }
  });
  // Following a page link closes the dialog so the page is visible.
  body.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('a');
    if (a && !a.target) dialog.close();
  });
  dialog.addEventListener('close', () => opts.onClose?.());
  store.subscribe(() => {
    if (dialog.open && !busy) renderList();
  });

  return {
    open() {
      opts.onOpen?.();
      field('token').value = loadToken();
      field('remember').checked = (() => { try { return !!localStorage.getItem(TOKEN_KEY); } catch { return false; } })();
      titleTouched = false;
      progress.textContent = '';
      issuesEl.innerHTML = '';
      success.hidden = true;
      renderList();
      dialog.showModal();
    },
  };
}
