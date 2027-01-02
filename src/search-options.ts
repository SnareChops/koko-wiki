import type { LinkHint } from './page-ops.ts';
// Shared by the build script (indexing) and the browser (querying).
// Changing these invalidates previously built indexes, so they live in one place.
export const indexOptions = {
  idField: 'id',
  fields: ['name', 'headings', 'text'],
  storeFields: ['name', 'excerpt'],
};

export const searchOptions = {
  prefix: true,
  fuzzy: 0.2,
  boost: { name: 4, headings: 2 },
};

export interface PageMeta {
  id: string;
  /** The page's name (its file name, see pageName()). */
  name: string;
  /** The page's tag id, if it has one (see tags.ts). */
  tag?: string;
}

export interface Manifest {
  pages: PageMeta[];
  /** Repository paths of the images/audio the site serves (from wiki/content/), sorted. Absent in old builds. */
  media?: string[];
  /**
   * Who links where, so renaming or moving a page only has to read the pages that matter: for each page
   * that has any links, the [[names]] it uses and the pages its markdown links reach. Absent in old builds.
   */
  links?: Record<string, LinkHint>;
  /** The sidebar order from content/order.json (see order.ts). Absent when the site has no such file. */
  order?: Record<string, string[]>;
}
