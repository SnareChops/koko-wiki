// The tags a page can carry, one at most, shown at the top right of the page. To add, rename or
// remove a tag, change this list: nothing else needs to know. `id` is what is written in a page
// (`tag: needs-updating`), so changing an id leaves pages that use it with an unknown tag
// (the build warns about those).

export interface Tag {
  id: string;
  label: string;
  /** Which theme colour the tag uses: see --warn, --info, --ok, --danger in style.css. */
  tone: 'warn' | 'info' | 'ok' | 'danger';
}

export const TAGS: readonly Tag[] = [
  { id: 'needs-updating', label: 'Needs updating', tone: 'warn' },
  { id: 'help-wanted', label: 'Help wanted', tone: 'info' },
];

export function findTag(id: string | null): Tag | null {
  return id === null ? null : (TAGS.find((t) => t.id === id) ?? null);
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The little label shown at the top right of a tagged page ('' for no tag). */
export function tagChip(tag: Tag | null): string {
  return tag ? `<span class="tag ${tag.tone}" data-tag="${escape(tag.id)}">${escape(tag.label)}</span>` : '';
}
