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
import { parseSchedule, plainSchedule, scheduleKey } from './schedule.ts'
import { isTimestampStyle, momentOf, plainTimestamp } from './timestamps.ts'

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
const TIMESTAMP_RE = /<t:(\d{1,12})(?::([a-zA-Z]))?>/g // Discord style: <t:1700000000> or <t:1700000000:R>
const EVERY_RE = /<every:([^<>\n]{1,80})>/g // weekly schedule: <every:fri 20:00 America/Chicago>
const STRIKE_RE = /~~(?:\{([^}]*)\})?(.+?)~~/g
// _ and __ only open/close at the edge of a word, so snake_case_names are left alone
const BOLD_US_RE = /(?<![\p{L}\p{N}_])__(?:\{([^}]*)\})?(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu
const ITALIC_US_RE = /(?<![\p{L}\p{N}_])_(?:\{([^}]*)\})?(?=[^\s_])(.+?)(?<=\S)_(?![\p{L}\p{N}_])/gu
const CODE_RE = /`([^`]+?)`/g
const ESCAPE_RE = /(^|[\s(\["'])\\(?=[\p{L}\p{N}])(\S*)/gu // \word: a word that is not an emote
// A backslash before any ASCII punctuation mark shows the mark itself: \* \_ \[ \# \\ ...
const PUNCT_ESCAPE_RE = /\\([!-/:-@[-`{-~])/
// {...} is left alone, so an attribute block sees exactly what was typed
const CODE_OR_ESCAPE_RE = new RegExp(`${CODE_RE.source}|${PUNCT_ESCAPE_RE.source}|(\\{[^{}\`\\n]*\\})`, 'g')

function inlineInto(text: string, stash: string[]): string {
  const hold = (html: string): string => {
    stash.push(html)
    return `${OPEN}${stash.length - 1}${CLOSE}`
  }

  // Order matters: code first so its contents are never parsed as markup.
  // (One pass, left to right: a backslash inside a code span is just a backslash, and "\`" never opens one.)
  let s = text.replace(CODE_OR_ESCAPE_RE, (whole: string, code: string | undefined, mark: string | undefined) =>
    code !== undefined ? hold(`<code>${escapeHtml(code.replace(/\n/g, ' '))}</code>`) : mark !== undefined ? hold(escapeHtml(mark)) : whole)

  // Discord-style timestamps. Only the moment is stored here; render.ts shows it in the reader's own zone.
  s = s.replace(TIMESTAMP_RE, (whole: string, secs: string, style: string | undefined) => {
    const seconds = Number(secs)
    if (momentOf(seconds) === null || (style !== undefined && !isTimestampStyle(style))) return whole
    return hold(`<time datetime="${new Date(seconds * 1000).toISOString()}" data-ts="${seconds}" data-ts-style="${style ?? 'f'}">${plainTimestamp(seconds)}</time>`)
  })

  // Weekly schedules. Only the weekday, time and zone name are stored; render.ts shows them in the reader's own zone.
  s = s.replace(EVERY_RE, (whole: string, inner: string) => {
    const schedule = parseSchedule(inner)
    return schedule === null ? whole : hold(`<time data-every="${escapeAttr(scheduleKey(schedule))}">${escapeHtml(plainSchedule(schedule))}</time>`)
  })

  // Links by name. Which page the name means is decided at render time (render.ts), not here.
  s = s.replace(WIKI_RE, (whole: string, inner: string) => {
    const { name, label } = splitWikiLink(inner)
    if (name === '' || name.includes(OPEN)) return whole // a code span or escape can't go into an attribute: leave the text as written
    // A typed label gets the same treatment as any link text (\Emote, *emphasis*, ...); a bare name stays plain.
    const shown = label === name ? escapeHtml(label) : inlineInto(label, stash)
    return hold(`<a data-wikilink="${escapeAttr(name)}">${shown}</a>`)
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

  s = s.replace(STRIKE_RE, (_, attrs: string | undefined, t: string) =>
    hold(`<del${renderAttrs(attrs)}>${inlineInto(t, stash)}</del>`))

  s = s.replace(BOLD_US_RE, (_, attrs: string | undefined, t: string) =>
    hold(`<strong${renderAttrs(attrs)}>${inlineInto(t, stash)}</strong>`))

  s = s.replace(ITALIC_RE, (_, attrs: string | undefined, t: string) =>
    hold(`<em${renderAttrs(attrs)}>${inlineInto(t, stash)}</em>`))

  s = s.replace(ITALIC_US_RE, (_, attrs: string | undefined, t: string) =>
    hold(`<em${renderAttrs(attrs)}>${inlineInto(t, stash)}</em>`))

  // A backslash that starts a word keeps the word as plain text: "\\Monday" shows "Monday" and is never
  // swapped for an emote (render.ts skips [data-literal]). Any other backslash stays as written.
  s = s.replace(ESCAPE_RE, (_: string, lead: string, word: string) =>
    `${lead}${hold(`<span data-literal>${escapeHtml(word)}</span>`)}`)

  // A line break inside a paragraph (the block pass only leaves "\n" where one was asked for).
  s = s.replace(/\n/g, () => hold('<br>'))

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
const LIST_ITEM_RE = /^([ \t]*)(?:([-*])|(\d{1,9})[.)])(?:\{([^}]*)\})?[ \t]+(\S.*)$/ // - item, * item, 1. item, 1) item
const FENCE_RE = /^[ \t]{0,3}(`{3,})[ \t]*([^\s`]*)[^`]*$/
const FENCE_END_RE = /^[ \t]{0,3}(`{3,})[ \t]*$/
const TASK_RE = /^\[([ xX])\][ \t]+(\S.*)$/
const MAX_LIST_DEPTH = 8
const QUOTE_RE = /^[ \t]*>/
const TABLE_RULE_RE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/ // | --- | :-: | --: |
const MAX_TABLE_COLUMNS = 50
const MAX_QUOTE_DEPTH = 8 // bounds recursion on pathological `>>>>>...` input

// ---- lists

interface ListItem { indent: number; ordered: boolean; start: number; attrs: string | undefined; text: string }

function listItemAt(line: string): ListItem | null {
  const m = LIST_ITEM_RE.exec(line)
  if (!m) return null
  return { indent: m[1].replace(/\t/g, '    ').length, ordered: m[3] !== undefined, start: Number(m[3] ?? 1), attrs: m[4], text: m[5] }
}

/** Only a list that starts at 1 can interrupt a paragraph ("in 1999. Then" must not become a list). */
const interruptsParagraph = (line: string): boolean => {
  const it = listItemAt(line)
  return it !== null && (!it.ordered || it.start === 1)
}

/** One list (and, inside its items, the lists indented deeper than it). Takes items from pos.i on. */
function renderList(items: ListItem[], pos: { i: number }, depth: number): string {
  const first = items[pos.i]!
  const base = first.indent
  const lis: string[] = []
  while (pos.i < items.length) {
    const it = items[pos.i]!
    if (it.indent < base || (it.indent === base && it.ordered !== first.ordered)) break
    pos.i++
    const task = TASK_RE.exec(it.text.trim())
    const body = task
      ? `<input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> ${inline(task[2].trim())}`
      : inline(it.text.trim())
    let inner = ''
    while (pos.i < items.length && items[pos.i]!.indent > base && depth + 1 < MAX_LIST_DEPTH) {
      inner += `\n${renderList(items, pos, depth + 1)}`
    }
    lis.push(`<li${renderAttrs(it.attrs)}>${body}${inner}</li>`)
  }
  const tag = first.ordered ? 'ol' : 'ul'
  const start = first.ordered && first.start !== 1 ? ` start="${first.start}"` : ''
  return `<${tag}${start}>\n${lis.join('\n')}\n</${tag}>`
}

/** Cells of one table row. A pipe inside a cell is written \\| ; leading and trailing pipes are optional. */
function splitRow(line: string): string[] {
  let t = line.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (/(^|[^\\])\|$/.test(t)) t = t.slice(0, -1)
  return t.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim())
}

/** A table starts at a header row that has a pipe, when the next line is a rule row with as many cells. */
function tableAt(lines: string[], i: number): boolean {
  if (i + 1 >= lines.length || !lines[i].includes('|') || !TABLE_RULE_RE.test(lines[i + 1]) || !lines[i + 1].includes('-')) return false
  const n = splitRow(lines[i]).length
  return n <= MAX_TABLE_COLUMNS && n === splitRow(lines[i + 1]).length && (n > 1 || /\|/.test(lines[i + 1]))
}

function renderTable(lines: string[], start: number, stop: (line: string) => boolean): [string, number] {
  const head = splitRow(lines[start])
  const align = splitRow(lines[start + 1]).map((c) => (c.startsWith(':') ? (c.endsWith(':') ? 'center' : 'left') : c.endsWith(':') ? 'right' : ''))
  const cell = (tag: string, text: string, k: number) =>
    `<${tag}${align[k] ? ` class="align-${align[k]}"` : ''}>${inline(text)}</${tag}>`
  const rows: string[] = []
  let i = start + 2
  for (; i < lines.length && lines[i].trim() !== '' && !stop(lines[i]); i++) {
    const cells = splitRow(lines[i])
    rows.push(`<tr>${head.map((_, k) => cell('td', cells[k] ?? '', k)).join('')}</tr>`)
  }
  const body = rows.length ? `\n<tbody>\n${rows.join('\n')}\n</tbody>` : ''
  return [`<div class="table-wrap"><table>\n<thead><tr>${head.map((h, k) => cell('th', h, k)).join('')}</tr></thead>${body}\n</table></div>`, i]
}

function renderBlocks(lines: string[], depth: number): string {
  const out: string[] = []
  const quoteStart = (line: string) => depth < MAX_QUOTE_DEPTH && QUOTE_RE.test(line)
  const blockStart = (line: string) => HEADING_RE.test(line) || interruptsParagraph(line) || quoteStart(line) || FENCE_RE.test(line)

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

    const fence = FENCE_RE.exec(line)
    if (fence) {
      const code: string[] = []
      for (i++; i < lines.length; i++) {
        const end = FENCE_END_RE.exec(lines[i])
        if (end && end[1].length >= fence[1].length) { i++; break }
        code.push(lines[i])
      }
      const lang = /^[\w+#.-]{1,30}$/.test(fence[2]) ? ` class="language-${fence[2]}"` : ''
      out.push(`<pre><code${lang}>${escapeHtml(code.join('\n'))}</code></pre>`)
      continue
    }

    if (listItemAt(line)) {
      const items: ListItem[] = []
      for (let it; i < lines.length && (it = listItemAt(lines[i])); i++) items.push(it)
      const pos = { i: 0 }
      while (pos.i < items.length) out.push(renderList(items, pos, 0))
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

    if (tableAt(lines, i)) {
      const [html, next] = renderTable(lines, i, blockStart)
      out.push(html)
      i = next
      continue
    }

    // Two spaces (or a backslash) at the end of a line, with more text after it, is a line break.
    let text = ''
    let lineBreak = false
    let strippedSlash = false
    for (; i < lines.length && lines[i].trim() !== '' && (text === '' || !(blockStart(lines[i]) || tableAt(lines, i))); i++) {
      const raw = lines[i].replace(/\s+$/, '')
      const spaces = lines[i].length - raw.length >= 2
      strippedSlash = /(?<!\\)\\$/.test(raw)
      const t = (strippedSlash ? raw.slice(0, -1) : raw).trimStart()
      text += (text === '' ? '' : lineBreak ? '\n' : ' ') + t
      lineBreak = spaces || strippedSlash
    }
    if (strippedSlash) text += '\\' // a backslash on the last line breaks nothing: it stays
    out.push(`<p>${inline(text)}</p>`)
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
