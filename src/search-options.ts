// Shared by the build script (indexing) and the browser (querying).
// Changing these invalidates previously built indexes, so they live in one place.
export const indexOptions = {
  idField: 'id',
  fields: ['title', 'headings', 'text'],
  storeFields: ['title', 'excerpt'],
};

export const searchOptions = {
  prefix: true,
  fuzzy: 0.2,
  boost: { title: 4, headings: 2 },
};

export interface PageMeta {
  id: string;
  title: string;
}

export interface Manifest {
  pages: PageMeta[];
  /** Repository paths of the images/audio the site serves (from wiki/content/), sorted. Absent in old builds. */
  media?: string[];
}
