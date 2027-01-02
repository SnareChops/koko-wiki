// "Arrange pages": a dialog that shows the sidebar tree with a way to move each entry up or down among
// its neighbours (buttons, so it works with a keyboard and on touch screens; rows can also be dragged).
// Entries only move within their own folder: moving a page to another folder is the Move dialog's job.
// Every change is handed to env.save straight away, like an edit to a page.

import { buildTree, labelOf, type TreeNode, type TreePage } from './nav-tree.ts';
import { isEmptyOrder, moveWithin, withList, type Order } from './order.ts';

export interface ArrangeEnv {
  /** The pages that exist right now (deleted ones left out). */
  pages(): TreePage[];
  /** The order as it is right now. */
  order(): Order;
  /** Records a new order. Resolves once env.order() returns it. */
  save(order: Order): Promise<void>;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The entries that can be moved among themselves: everything in a folder except the home page. */
function movable(nodes: TreeNode<TreePage>[]): TreeNode<TreePage>[] {
  return nodes.filter((n) => n.path !== 'index');
}

export function openArrangeDialog(env: ArrangeEnv): Promise<void> {
  const dialog = document.createElement('dialog');
  dialog.className = 'arrange';
  dialog.innerHTML = `
    <form method="dialog" class="arrange-head"><h2>Arrange pages</h2><button aria-label="Close">✕</button></form>
    <p class="arrange-help">Set the order of the left menu. Use the arrows (or drag a row) to move an entry up or down among the others in its folder. Your changes are saved on this device, and go out with the rest when you submit.</p>
    <div class="arrange-body"></div>
    <footer class="arrange-foot">
      <button type="button" data-act="reset" title="Forget the manual order: folders first, then A to Z">Back to A–Z</button>
      <span class="spacer"></span>
      <button type="button" class="primary" data-act="done">Done</button>
    </footer>`;
  const body = dialog.querySelector<HTMLElement>('.arrange-body')!;
  const resetBtn = dialog.querySelector<HTMLButtonElement>('[data-act="reset"]')!;
  let tree: TreeNode<TreePage>[] = [];
  let busy = false;

  /** The entries next to each other inside one folder ("" = top level), in the order shown. */
  const siblingsOf = (parent: string): TreeNode<TreePage>[] => {
    if (parent === '') return tree;
    const find = (nodes: TreeNode<TreePage>[]): TreeNode<TreePage> | undefined => {
      for (const n of nodes) {
        if (n.path === parent) return n;
        if (parent.startsWith(`${n.path}/`)) return find(n.children);
      }
      return undefined;
    };
    return find(tree)?.children ?? [];
  };

  function itemHtml(n: TreeNode<TreePage>, position: number, count: number): string {
    const label = esc(labelOf(n));
    const isHome = n.path === 'index';
    const buttons = isHome
      ? '<span class="kind">home, always first</span>'
      : `${n.children.length > 0 ? '<span class="kind">folder</span>' : ''}
         <button type="button" data-move="-1" aria-label="Move ${label} up"${position === 0 ? ' disabled' : ''}>↑</button>
         <button type="button" data-move="1" aria-label="Move ${label} down"${position === count - 1 ? ' disabled' : ''}>↓</button>`;
    const kids = n.children.length > 0 ? `<ul data-parent="${esc(n.path)}">${listHtml(n.children)}</ul>` : '';
    return `<li data-path="${esc(n.path)}" data-name="${esc(n.name)}">
      <div class="arrange-row"${isHome ? '' : ' draggable="true"'}>${isHome ? '' : '<span class="grip" aria-hidden="true">⋮⋮</span>'}<span class="arrange-label">${label}</span>${buttons}</div>${kids}</li>`;
  }
  function listHtml(nodes: TreeNode<TreePage>[]): string {
    const can = movable(nodes);
    return nodes.map((n) => itemHtml(n, can.indexOf(n), can.length)).join('');
  }

  function render(focus?: { path: string; dir: number }) {
    tree = buildTree(env.pages(), env.order());
    body.innerHTML = tree.length === 0 ? '<p class="empty">There are no pages yet.</p>' : `<ul data-parent="">${listHtml(tree)}</ul>`;
    resetBtn.disabled = isEmptyOrder(env.order());
    if (focus) {
      const li = [...body.querySelectorAll<HTMLElement>('li')].find((x) => x.dataset.path === focus.path);
      const want = li?.querySelector<HTMLButtonElement>(`:scope > .arrange-row button[data-move="${focus.dir}"]`);
      const other = li?.querySelector<HTMLButtonElement>(':scope > .arrange-row button[data-move]:not([disabled])');
      (want && !want.disabled ? want : other)?.focus();
    }
  }

  /** Puts `path` at position `to` among its siblings (the home page is not counted). */
  async function place(path: string, to: number, focusDir = 0) {
    if (busy) return;
    const parent = parentOf(path);
    const names = movable(siblingsOf(parent)).map((n) => n.name);
    const from = names.indexOf(path.slice(path.lastIndexOf('/') + 1));
    if (from < 0 || to === from || to < 0 || to >= names.length) return;
    busy = true;
    try {
      await env.save(withList(env.order(), parent, moveWithin(names, from, to)));
    } finally {
      busy = false;
    }
    render(focusDir ? { path, dir: focusDir } : undefined);
  }

  body.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-move]');
    const li = btn?.closest('li');
    if (!btn || !li) return;
    const dir = Number(btn.dataset.move);
    const names = movable(siblingsOf(parentOf(li.dataset.path!))).map((n) => n.name);
    void place(li.dataset.path!, names.indexOf(li.dataset.name!) + dir, dir);
  });

  // Dragging: a row can be dropped before or after another row in the same folder.
  let dragging: string | null = null;
  const rowUnder = (t: EventTarget | null): HTMLElement | null => (t as HTMLElement | null)?.closest<HTMLElement>('li[data-path]') ?? null;
  const clearMarks = () => body.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  const allowed = (li: HTMLElement | null): li is HTMLElement =>
    li !== null && dragging !== null && li.dataset.path !== 'index' && li.dataset.path !== dragging && parentOf(li.dataset.path!) === parentOf(dragging);
  body.addEventListener('dragstart', (e) => {
    const li = rowUnder(e.target);
    if (!li || !(e.target as HTMLElement).classList.contains('arrange-row')) return;
    dragging = li.dataset.path!;
    e.dataTransfer?.setData('text/plain', dragging);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  body.addEventListener('dragover', (e) => {
    const li = rowUnder(e.target);
    if (!allowed(li)) return;
    e.preventDefault();
    const row = li.querySelector<HTMLElement>(':scope > .arrange-row')!;
    const box = row.getBoundingClientRect();
    clearMarks();
    li.classList.add(e.clientY < box.top + box.height / 2 ? 'drop-before' : 'drop-after');
  });
  body.addEventListener('drop', (e) => {
    const li = rowUnder(e.target);
    if (!allowed(li) || dragging === null) return;
    e.preventDefault();
    const row = li.querySelector<HTMLElement>(':scope > .arrange-row')!;
    const box = row.getBoundingClientRect();
    const after = e.clientY >= box.top + box.height / 2;
    const names = movable(siblingsOf(parentOf(dragging))).map((n) => n.name);
    const from = names.indexOf(dragging.slice(dragging.lastIndexOf('/') + 1));
    let to = names.indexOf(li.dataset.name!) + (after ? 1 : 0);
    if (from < to) to--;
    const moved = dragging;
    dragging = null;
    clearMarks();
    void place(moved, to);
  });
  body.addEventListener('dragend', () => { dragging = null; clearMarks(); });

  dialog.addEventListener('click', async (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'done') dialog.close();
    else if (act === 'reset' && !busy) {
      busy = true;
      try { await env.save({}); } finally { busy = false; }
      render();
    }
  });

  document.body.append(dialog);
  render();
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener('close', () => { dialog.remove(); resolve(); }, { once: true }));
}
