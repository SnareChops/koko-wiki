/**
 * Images and audio in the wiki. Pure helpers shared by the build, the browser and the tests.
 *
 * Media files live in the repository next to the pages, under content/ (the editor puts uploads in
 * content/media/), and are served as plain static files from wiki/content/<path>. A page refers to
 * one with the same syntax for both kinds:   ![description](/media/theme-song-1a2b3c4d.mp3)
 * The file extension decides whether it becomes an <img> or an <audio> player.
 *
 * Deliberately NOT supported: SVG (can carry scripts), video, and images/audio on other sites
 * (they would let any editor track every reader; such links are shown as ordinary links).
 */

export type MediaKind = 'image' | 'audio';

interface TypeInfo { kind: MediaKind; mime: string; sniff: string }

/** extension -> what it is. `sniff` names the file signature that must match (see sniff()). */
const TYPES: Readonly<Record<string, TypeInfo>> = {
  png: { kind: 'image', mime: 'image/png', sniff: 'png' },
  jpg: { kind: 'image', mime: 'image/jpeg', sniff: 'jpg' },
  jpeg: { kind: 'image', mime: 'image/jpeg', sniff: 'jpg' },
  gif: { kind: 'image', mime: 'image/gif', sniff: 'gif' },
  webp: { kind: 'image', mime: 'image/webp', sniff: 'webp' },
  mp3: { kind: 'audio', mime: 'audio/mpeg', sniff: 'mp3' },
  ogg: { kind: 'audio', mime: 'audio/ogg', sniff: 'ogg' },
  opus: { kind: 'audio', mime: 'audio/ogg', sniff: 'ogg' },
  wav: { kind: 'audio', mime: 'audio/wav', sniff: 'wav' },
  m4a: { kind: 'audio', mime: 'audio/mp4', sniff: 'm4a' },
};

export const MEDIA_EXTENSIONS: readonly string[] = Object.keys(TYPES);
/** For <input type="file" accept>. */
export const MEDIA_ACCEPT = MEDIA_EXTENSIONS.map((e) => `.${e}`).join(',');

/** Largest file the editor accepts. Git keeps every version forever, so this is deliberately small. */
export const MAX_BYTES: Readonly<Record<MediaKind, number>> = { image: 3 * 1024 * 1024, audio: 8 * 1024 * 1024 };

const SEGMENT_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const RESERVED_ROOTS = new Set(['wiki', 'assets']);

export const extensionOf = (name: string): string => /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

/** 'image' | 'audio' by file extension, or null if it isn't a supported media file. */
export function mediaKindOf(name: string): MediaKind | null {
  const t = TYPES[extensionOf(name)];
  return t ? t.kind : null;
}

export const mimeOf = (name: string): string => TYPES[extensionOf(name)]?.mime ?? 'application/octet-stream';

const ascii = (b: Uint8Array, at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** Identifies a file by its first bytes (never by its name or declared type). */
export function sniff(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 'PNG\r\n\x1a\n')) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')) return 'gif';
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'webp';
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE')) return 'wav';
  if (ascii(b, 0, 'OggS')) return 'ogg';
  if (ascii(b, 4, 'ftyp')) return 'm4a'; // MP4/M4A container (brand not checked further)
  if (ascii(b, 0, 'ID3')) return 'mp3';
  if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'mp3'; // bare MPEG frame sync
  return null;
}

// Rounded UP, so a file just over a limit never reads as equal to it ("3.0 MB; at most 3.0 MB").
const mb = (n: number) => `${(Math.ceil((n / 1024 / 1024) * 10) / 10).toFixed(1)} MB`;
export const formatSize = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : mb(n));

export type FileCheck = { ok: true; ext: string; kind: MediaKind } | { ok: false; message: string };

/** Checks a file chosen by the user: supported type, the bytes really are that type, and not too big. */
export function checkMediaFile(name: string, bytes: Uint8Array): FileCheck {
  const ext = extensionOf(name);
  const type = TYPES[ext];
  if (!type) {
    const hint = ext === 'svg' ? ' (SVG is not allowed: it can contain scripts)' : '';
    return { ok: false, message: `"${name}": this file type isn't supported${hint}. Use ${MEDIA_EXTENSIONS.join(', ')}.` };
  }
  if (sniff(bytes) !== type.sniff) return { ok: false, message: `"${name}" doesn't look like a real .${ext} file.` };
  if (bytes.length > MAX_BYTES[type.kind]) {
    return { ok: false, message: `"${name}" is ${mb(bytes.length)}; ${type.kind} files can be at most ${mb(MAX_BYTES[type.kind])}. Compress it first.` };
  }
  return { ok: true, ext: ext === 'jpeg' ? 'jpg' : ext, kind: type.kind };
}

/** Returns an error message if `path` can't be a media path in the repository, otherwise null. */
export function validateMediaPath(path: string): string | null {
  const parts = path.split('/');
  const file = parts.pop() ?? '';
  const dot = file.lastIndexOf('.');
  const name = dot > 0 ? file.slice(0, dot) : '';
  const ext = dot > 0 ? file.slice(dot + 1) : '';
  if (!(ext in TYPES) || !SEGMENT_RE.test(name)) return 'Use a lowercase name (letters, digits, "-", "_") and a supported extension.';
  if (!parts.every((s) => SEGMENT_RE.test(s))) return 'Use lowercase letters, digits, "-" and "_" in folder names.';
  if (path.length > 160) return 'The path is too long.';
  if (RESERVED_ROOTS.has(parts[0] ?? name)) return `"${parts[0] ?? name}" is a reserved name.`;
  return null;
}

/** Short fingerprint of the file's contents, used in its name so identical files share one path. */
export async function fingerprint(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = new Uint8Array(await subtle.digest('SHA-256', bytes as BufferSource));
    return [...digest.slice(0, 4)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  let h = 0x811c9dc5; // FNV-1a, for insecure contexts without crypto.subtle
  for (const x of bytes) h = Math.imul(h ^ x, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** "My Cool Emote!!.PNG" + "1a2b3c4d" -> "media/my-cool-emote-1a2b3c4d.png" */
export function mediaPathFor(filename: string, fp: string, ext: string): string {
  const base = filename.replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return `media/${base || 'file'}-${fp}.${ext}`;
}

/** The text to insert for a freshly added file: "![My cool emote](/media/my-cool-emote-1a2b3c4d.png)". */
export function markdownFor(path: string, filename: string): string {
  const alt = filename.replace(/\.[^.]*$/, '').replace(/[-_]+/g, ' ').replace(/[\[\]]/g, '').trim() || 'media';
  return `![${alt}](/${path})`;
}

/**
 * Turns a path written in a page into the file's path in the repository, or null if it isn't a
 * local media reference. Same convention as page links: "/x" is from the wiki root, anything else
 * is relative to the page's folder; "?query" and "#fragment" are ignored.
 */
export function resolveMediaRef(ref: string, fromPageId: string): string | null {
  const r = ref.trim();
  if (r === '' || /^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith('//')) return null;
  const clean = r.replace(/[?#].*$/, '');
  const segments = clean.startsWith('/') ? [] : fromPageId.split('/').slice(0, -1);
  for (const seg of clean.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') segments.pop();
    else segments.push(seg);
  }
  const path = segments.join('/');
  return validateMediaPath(path) === null ? path : null;
}

const IMAGE_SYNTAX = /!\[[^\]]*\](?:\{[^}]*\})?\(((?:[^()]|\([^()]*\))*)\)/g;

/** Every local media path a page's text refers to. */
export function extractMediaRefs(markdown: string, pageId: string): string[] {
  const out = new Set<string>();
  for (const m of markdown.matchAll(IMAGE_SYNTAX)) {
    const path = resolveMediaRef(m[1]!, pageId);
    if (path) out.add(path);
  }
  return [...out];
}

/** Where the site serves a media file from (relative to the document). */
export const mediaUrl = (path: string, base = ''): string => `${base}wiki/content/${path}`;
