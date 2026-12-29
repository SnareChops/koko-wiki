// Minimal functional markdown -> html parser.
// Exports `parse`, which takes a markdown string and returns an html string.
//
// Design: split into blocks first (heading / list / blockquote / paragraph), then render each
// block's text through `inline`, which escapes ALL plain text and only lets recognised
// constructs emit tags. Consequences:
//   - raw HTML in the source is shown as text, never emitted
//   - `{...}` attribute blocks are parsed into an allowlist (class, id, title, lang, dir,
//     data-*, plus target on links); anything else (on*, style, ...) is dropped
//   - link URLs must be http(s), mailto, or scheme-less (relative / #anchor / //host)
//   - ![alt](path) with a supported image/audio extension becomes <img>/<audio> carrying the
//     path in data-media (no src: src/render.ts resolves it to a real file, or to a placeholder).
//     Any other target, or an address on another site, becomes an ordinary link instead.
// src/render.ts still sanitizes the result with DOMPurify as a second layer.

import { mediaKindOf } from './media.ts'
import { splitWikiLink } from './names.ts'
import { stripFrontmatter } from './frontmatter.ts'

// ---------------------------------------------------------------- escaping

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const escapeAttr = (s: string): string => escapeHtml(s).replace(/"/g, '&quot;')

// ---------------------------------------------------------------- attributes

const GLOBAL_ATTRS = new Set(['class', 'id', 'title', 'lang', 'dir'])
const LINK_ATTRS = new Set(['target'])
const ATTR_RE = /([a-zA-Z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g

/** Turns the inside of a `{...}` block into ` name="value"` pairs, dropping anything not allowed. */
function renderAttrs(raw: string | undefined, extra?: ReadonlySet<string>): string {
  // A token here would later expand into HTML inside an attribute value; never allow that.
  if (!raw || raw.includes(OPEN)) return ''
  const seen = new Set<string>()
  let out = ''
  for (const m of raw.matchAll(ATTR_RE)) {
    const name = m[1].toLowerCase()
    const value = m[2] ?? m[3] ?? m[4] ?? ''
    const allowed = GLOBAL_ATTRS.has(name) || /^data-[a-z0-9-]+$/.test(name) || extra?.has(name)
    if (!allowed || seen.has(name)) continue
    if (name === 'target' && !/^_(blank|self)$/.test(value)) continue
    seen.add(name)
    out += ` ${name}="${escapeAttr(value)}"`
    if (name === 'target' && value === '_blank') out += ' rel="noopener noreferrer"'
  }
  return out
}

// ---------------------------------------------------------------- urls

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
const SAFE_SCHEME_RE = /^(https?|mailto):/i

/** Drops control chars, whitespace and invisible/format chars, which browsers ignore inside a scheme. */
function stripInvisible(s: string): string {
  let out = ''
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    const invisible = c <= 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0xad ||
      (c >= 0x200b && c <= 0x200f) || c === 0x2028 || c === 0x2029 || c === 0xfeff
    if (!invisible) out += ch
  }
  return out
}

/** Returns the URL if it is safe to put in an href, otherwise null. */
function safeUrl(url: string): string | null {
  if (url.includes(OPEN)) return null // contains a code span; tokens must not reach an attribute
  // Browsers ignore control chars / whitespace inside the scheme ("java\tscript:").
  const compact = stripInvisible(url)
  if (SCHEME_RE.test(compact) && !SAFE_SCHEME_RE.test(compact)) return null
  return url.trim()
}

// ---------------------------------------------------------------- inline

// Generated HTML is parked in a stash and swapped for a token made of private-use characters,
// so the remaining text can be escaped in one go without touching our own tags.
const OPEN = '\uE000'
const CLOSE = '\uE001'
const TOKEN_RE = /\uE000(\d+)\uE001/g

const WIKI_RE = /\[\[([^\[\]\n]{1,200})\]\]/g // [[Page name]] or [[Page name|label]]
const IMAGE_RE = /!\[([^\]]*)\](?:\{([^}]*)\})?\(((?:[^()]|\([^()]*\))*)\)/g // ![alt]{attrs}(url)
const LINK_RE = /\[([^\]]+)\](?:\{([^}]*)\})?\(((?:[^()]|\([^()]*\))*)\)/g // url may hold one level of ()
const BOLD_RE = /\*\*(?:\{([^}]*)\})?(.+?)\*\*/g
const ITALIC_RE = /\*(?:\{([^}]*)\})?(.+?)\*/g
const CODE_RE = /`([^`]+?)`/g
const ESCAPE_RE = /(^|[\s(\["'])\\(?=[\p{L}\p{N}])(\S*)|\\\\/gu // \word, or \\

function inlineInto(text: string, stash: string[]): string {
  const hold = (html: string): string => {
    stash.push(html)
    return `${OPEN}${stash.length - 1}${CLOSE}`
  }

  // Order matters: code first so its contents are never parsed as markup.
  let s = text.replace(CODE_RE, (_, code: string) => hold(`<code>${escapeHtml(code)}</code>`))

  // Links by name. Which page the name means is decided at render time (render.ts), not here.
  s = s.replace(WIKI_RE, (whole: string, inner: string) => {
    if (inner.includes(OPEN)) return whole // a code span can't go into an attribute: leave the text as written
    const { name, label } = splitWikiLink(inner)
    if (name === '') return whole
    return hold(`<a data-wikilink="${escapeAttr(name)}">${escapeHtml(label)}</a>`)
  })

  s = s.replace(IMAGE_RE, (_, alt: string, attrs: string | undefined, url: string) => {
    const href = safeUrl(url)
    if (href === null) return alt // unsafe scheme: keep the text, drop the link
    const label = alt.includes(OPEN) ? '' : alt // a code span can't go into an attribute
    const path = href.replace(/[?#].*$/, '')
    const kind = SCHEME_RE.test(href) || href.startsWith('//') ? null : mediaKindOf(path)
    if (kind === null) { // not local media: show it as a plain link rather than embedding anything
      return hold(`<a href="${escapeAttr(href)}"${renderAttrs(attrs, LINK_ATTRS)}>${escapeHtml(label || href)}</a>`)
    }
    const common = `data-media="${escapeAttr(href)}"${renderAttrs(attrs)}`
    return hold(kind === 'image'
      ? `<img ${common} alt="${escapeAttr(label)}">`
      : `<audio ${common} controls preload="none" aria-label="${escapeAttr(label)}"></audio>`)
  })

  s = s.replace(LINK_RE, (_, label: string, attrs: string | undefined, url: string) => {
    const href = safeUrl(url)
    if (href === null) return label // unsafe scheme: keep the text, drop the link
    return hold(`<a href="${escapeAttr(href)}"${renderAttrs(attrs, LINK_ATTRS)}>${inlineInto(label, stash)}</a>`)
  })

  s = s.replace(BOLD_RE, (_, attrs: string | undefined, t: string) =>
    hold(`<strong${renderAttrs(attrs)}>${inlineInto(t, stash)}</strong>`))

  s = s.replace(ITALIC_RE, (_, attrs: string | undefined, t: string) =>
    hold(`<em${renderAttrs(attrs)}>${inlineInto(t, stash)}</em>`))

  // A backslash that starts a word keeps the word as plain text: "\\Monday" shows "Monday" and is never
  // swapped for an emote (render.ts skips [data-literal]). "\\\\" shows one "\\". Any other backslash stays as written.
  s = s.replace(ESCAPE_RE, (whole: string, lead: string | undefined, word: string | undefined) =>
    word === undefined ? '\\' : `${lead}${hold(`<span data-literal>${escapeHtml(word)}</span>`)}`)

  return escapeHtml(s)
}

function inline(text: string): string {
  const stash: string[] = []
  const restore = (s: string): string => s.replace(TOKEN_RE, (_, i: string) => restore(stash[Number(i)]))
  // Strip our own token characters from the input so source text can never forge a token.
  return restore(inlineInto(text.replace(/[\uE000\uE001]/g, ''), stash))
}

// ---------------------------------------------------------------- blocks

const HEADING_RE = /^(#{1,6})(?:\{([^}]*)\})?[ \t]+(.*)$/
const LIST_ITEM_RE = /^[ \t]*[-*](?:\{([^}]*)\})?[ \t]+(\S.*)$/
const QUOTE_RE = /^[ \t]*>/
const MAX_QUOTE_DEPTH = 8 // bounds recursion on pathological `>>>>>...` input

function renderBlocks(lines: string[], depth: number): string {
  const out: string[] = []
  const quoteStart = (line: string) => depth < MAX_QUOTE_DEPTH && QUOTE_RE.test(line)
  const blockStart = (line: string) => HEADING_RE.test(line) || LIST_ITEM_RE.test(line) || quoteStart(line)

  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    if (line.trim() === '') {
      i++
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1].length
      out.push(`<h${level}${renderAttrs(heading[2])}>${inline(heading[3].trim())}</h${level}>`)
      i++
      continue
    }

    if (LIST_ITEM_RE.test(line)) {
      const items: string[] = []
      for (let m; i < lines.length && (m = LIST_ITEM_RE.exec(lines[i])); i++) {
        items.push(`<li${renderAttrs(m[1])}>${inline(m[2].trim())}</li>`)
      }
      out.push(`<ul>\n${items.join('\n')}\n</ul>`)
      continue
    }

    if (quoteStart(line)) {
      const inner: string[] = []
      for (; i < lines.length && quoteStart(lines[i]); i++) {
        inner.push(lines[i].replace(/^[ \t]*>[ \t]?/, ''))
      }
      let body = inner.join('\n').trim()
      let attrs = ''
      const attrMatch = /^\{([^}]*)\}/.exec(body)
      if (attrMatch) {
        attrs = renderAttrs(attrMatch[1])
        body = body.slice(attrMatch[0].length).trim()
      }
      const html = body === '' ? '' : renderBlocks(body.split('\n'), depth + 1)
      out.push(`<blockquote${attrs}>\n${html}\n</blockquote>`)
      continue
    }

    const para: string[] = []
    for (; i < lines.length && lines[i].trim() !== '' && (para.length === 0 || !blockStart(lines[i])); i++) {
      para.push(lines[i].trim())
    }
    out.push(`<p>${inline(para.join(' '))}</p>`)
  }

  return out.join('\n')
}

// ---------------------------------------------------------------- api

export const parse = (markdown: string): string => {
  if (typeof markdown !== 'string') throw new TypeError('markdown must be a string')
  // normalize line endings
  // Also drop our private token characters up front so source text can never carry them anywhere.
  const src = stripFrontmatter(markdown).replace(/\r\n?/g, '\n').replace(/[\uE000\uE001]/g, '').trim()
  if (src === '') return ''
  return renderBlocks(src.split('\n'), 0)
}

export default { parse }
