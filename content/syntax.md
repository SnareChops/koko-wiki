# Syntax cheat sheet

Everything the wiki understands. Anything not listed here shows as plain text. Raw HTML is never run.

## Text

| You type | You get |
| --- | --- |
| `**bold**` or `__bold__` | **bold** |
| `*italic*` or `_italic_` | *italic* |
| `~~strike~~` | ~~strike~~ |
| \`code\` | `code` |

`_` only works at word edges, so `snake_case` is safe.

## Headings

```
# Title
## Section
### Subsection
```

Levels 1 to 6.

## Paragraphs and line breaks

A blank line starts a new paragraph. For a line break inside one, end the line with two spaces or a `\`.

## Lists

```
- bullet
- another
  - nested (indent 2 spaces)

1. first
2. second

- [ ] to do
- [x] done
```

## Links

```
[text](https://example.com)
[text]{target="_blank"}(https://example.com)
[[Page name]]
[[Page name|shown text]]
[[folder/Page name]]
```

`[[...]]` links by page name. Case, spaces, `-` and `_` do not matter. Use the folder form when two pages share a name.

## Images and audio

```
![description](/media/picture.png)
![description](/media/song.mp3)
```

The file type decides which. Images: png, jpg, jpeg, gif, webp. Audio: mp3, ogg, opus, wav, m4a. The editor can upload files for you.

## Quotes

```
> quoted text
```

## Code blocks

````
```js
const x = 1
```
````

The word after the opening fence is optional.

## Tables

```
| Name | Role |
| :--- | ---: |
| Koko | Host |
```

Colons in the second row set alignment: `:---` left, `:---:` centre, `---:` right. Use `\|` for a literal bar.

## Emotes

Words that match a 7TV emote name turn into that emote. Put `\` in front to keep the word as text.

```
Monday     shows the emote
\Monday    shows the word Monday
```

## Escaping

A `\` before a symbol shows the symbol itself.

```
\*not italic\*
\[[not a link]]
\\    shows one backslash
```

## Timestamps

Shows a moment in each reader's own time zone. Same format as Discord.

```
<t:1798747200>
<t:1798747200:F>
```

| Style | Shows |
| --- | --- |
| `t` | short time |
| `T` | time with seconds |
| `d` | short date |
| `D` | long date |
| `f` | date and short time (default) |
| `F` | weekday, date and short time |
| `R` | relative, like "in 2 hours" |

Shows as: <t:1798747200:F>

In the editor, type `<t:` followed by a date such as `2026-12-31 20:00`, or use the Timestamp button.

## Weekly schedules

A weekday and time in a named time zone. Each reader sees their own weekday and time, so a Friday evening in Chicago is a Saturday morning in Germany. It follows daylight saving changes in both places.

```
<every:fri 20:00 America/Chicago>
<every:sat 9:30am Europe/Berlin>
```

Shows as: <every:fri 20:00 America/Chicago>

The day is `mon` to `sun` (full names work too). The time is 24-hour (`20:00`) or 12-hour (`8pm`, `8:30pm`). The zone is a name such as `America/Chicago` or `UTC`, not an abbreviation like CST. Hover for the original time and the next date.

## Attributes

Put `{...}` right after the marker (for links and images, between `]` and `(`) to add a class, id, title, lang, dir or `data-*` value.

```
##{id="intro"} Heading
**{class="big"}bold text**
![alt]{class="wide"}(/media/picture.png)
```

## Page settings

An optional block at the very top of a page. One tag per page.

```
---
tag: help-wanted
---
```
