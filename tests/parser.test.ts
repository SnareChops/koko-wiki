import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parser.ts';

// ---- existing syntax keeps working

test('headings, with and without attributes', () => {
  assert.equal(parse('# Title'), '<h1>Title</h1>');
  assert.equal(parse('###{id=top} Deep'), '<h3 id="top">Deep</h3>');
});

test('inline formatting and attributes', () => {
  assert.equal(parse('a **b** *c* `d`'), '<p>a <strong>b</strong> <em>c</em> <code>d</code></p>');
  assert.equal(parse('**{class=x}hi**'), '<p><strong class="x">hi</strong></p>');
  assert.equal(parse('[t]{class="l"}(/p)'), '<p><a href="/p" class="l">t</a></p>');
});

test('lists, including item attributes', () => {
  assert.equal(parse('- one\n- two'), '<ul>\n<li>one</li>\n<li>two</li>\n</ul>');
  assert.equal(parse('-{class=hot} item'), '<ul>\n<li class="hot">item</li>\n</ul>');
});

test('blockquotes, with attributes and nested markdown', () => {
  assert.equal(
    parse('> {class=note} some *text*\n> more'),
    '<blockquote class="note">\n<p>some <em>text</em> more</p>\n</blockquote>',
  );
});

test('empty input', () => {
  assert.equal(parse(''), '');
  assert.equal(parse('  \n\n '), '');
});

// ---- the three correctness bugs

test('paragraph containing "ul" is still wrapped in <p>', () => {
  assert.equal(parse('A regular result of the visual.'), '<p>A regular result of the visual.</p>');
});

test('paragraph followed by a list stays separate and wrapped', () => {
  assert.equal(parse('Intro.\n\n- one\n- two'), '<p>Intro.</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>');
  assert.equal(parse('Intro.\n- one'), '<p>Intro.</p>\n<ul>\n<li>one</li>\n</ul>');
});

test('paragraphs with inline markup are wrapped in <p>', () => {
  assert.equal(parse('# T\n\nSome *text* here.'), '<h1>T</h1>\n<p>Some <em>text</em> here.</p>');
});

test('markdown inside inline code is not formatted', () => {
  assert.equal(parse('`a **b** c`'), '<p><code>a **b** c</code></p>');
  assert.equal(parse('`<b>*x*</b>`'), '<p><code>&lt;b&gt;*x*&lt;/b&gt;</code></p>');
});

test('nested inline formatting works', () => {
  assert.equal(parse('**bold *and em* too**'), '<p><strong>bold <em>and em</em> too</strong></p>');
  assert.equal(parse('[**b** `c`](/x)'), '<p><a href="/x"><strong>b</strong> <code>c</code></a></p>');
});

test('headings and quotes interrupt a paragraph', () => {
  assert.equal(parse('text\n# H'), '<p>text</p>\n<h1>H</h1>');
});

// ---- security

test('raw HTML is escaped as text', () => {
  assert.equal(
    parse('hi <img src=x onerror=alert(1)> there'),
    '<p>hi &lt;img src=x onerror=alert(1)&gt; there</p>',
  );
  assert.equal(parse('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  assert.equal(parse('# <b>x</b>'), '<h1>&lt;b&gt;x&lt;/b&gt;</h1>');
});

test('disallowed attributes are dropped, allowed ones kept', () => {
  assert.equal(parse('**{onmouseover=alert(1)}hi**'), '<p><strong>hi</strong></p>');
  assert.equal(parse('**{style="x" class=ok onclick=1}hi**'), '<p><strong class="ok">hi</strong></p>');
  assert.equal(parse('#{onload=1 id=a} T'), '<h1 id="a">T</h1>');
  assert.equal(parse('[x]{onclick=alert(1)}(/a)'), '<p><a href="/a">x</a></p>');
});

test('attribute values cannot break out of the tag', () => {
  assert.equal(
    parse(`**{class="a\\" onclick=\\"x"}hi**`),
    '<p><strong class="a\\">hi</strong></p>',
  );
  assert.equal(parse('**{title="><img src=x onerror=1>"}hi**'), '<p><strong title="&gt;&lt;img src=x onerror=1&gt;">hi</strong></p>');
});

test('unsafe link schemes lose the link but keep the text', () => {
  for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)',
    'data:text/html,<script>1</script>', 'vbscript:x']) {
    assert.equal(parse(`[click](${url})`), '<p>click</p>', url);
  }
});

test('safe link forms are kept', () => {
  assert.equal(parse('[a](https://x.dev/p?q=1&r=2)'), '<p><a href="https://x.dev/p?q=1&amp;r=2">a</a></p>');
  assert.equal(parse('[a](mailto:me@x.dev)'), '<p><a href="mailto:me@x.dev">a</a></p>');
  assert.equal(parse('[a](guides/setup)'), '<p><a href="guides/setup">a</a></p>');
  assert.equal(parse('[a](#sec)'), '<p><a href="#sec">a</a></p>');
});

test('parentheses in link urls', () => {
  assert.equal(parse('[a](https://x.dev/Foo_(bar))'), '<p><a href="https://x.dev/Foo_(bar)">a</a></p>');
});

test('target=_blank gets rel=noopener', () => {
  assert.equal(
    parse('[a]{target=_blank}(https://x.dev)'),
    '<p><a href="https://x.dev" target="_blank" rel="noopener noreferrer">a</a></p>',
  );
  assert.equal(parse('[a]{target=evil}(/x)'), '<p><a href="/x">a</a></p>');
});

test('code spans cannot smuggle quotes into attributes', () => {
  assert.equal(parse('[a](`" onclick="alert(1)`)'), '<p>a</p>');
  assert.equal(parse('**{class="`" onclick="alert(1)`"}hi**'), '<p><strong>hi</strong></p>');
  assert.equal(parse('[a]{title="`"x`"}(/p)'), '<p><a href="/p">a</a></p>');
});

test('source text cannot forge internal tokens', () => {
  assert.equal(parse('`x` 0 9'), '<p><code>x</code> 0 9</p>');
});

test('deeply nested blockquotes do not blow the stack', () => {
  assert.doesNotThrow(() => parse('>'.repeat(50000) + ' x'));
});

// ---- property: whatever the input, only allowlisted tags/attributes come out

const TAG = /<\/?(p|h[1-6]|ul|li|strong|em|code|a|blockquote|img|audio)((?: (?:class|id|title|lang|dir|target|rel|href|alt|aria-label|data-[a-z0-9-]+)="[^"<>]*"| controls| preload="none")*)>/g;

function assertOnlyAllowlistedTags(html: string, input: string) {
  const rest = html.replace(TAG, '');
  assert.ok(!rest.includes('<') && !rest.includes('>'), `stray angle bracket for ${JSON.stringify(input)} -> ${JSON.stringify(html)}`);
  // Only look inside real tags: the same text appearing as escaped content is inert.
  for (const tag of html.match(TAG) ?? []) {
    if (/^<(img|audio)\b/.test(tag)) {
      const names = tag.replace(/="[^"]*"/g, '="…"'); // look at attribute names, not the (escaped, inert) values
      assert.ok(!/\ssrc=/i.test(names) && /\sdata-media="…"/.test(names), `media tag without data-media / with src for ${JSON.stringify(input)}: ${tag}`);
    }
    if (/^<a\b/.test(tag) && /\sdata-wikilink=/.test(tag)) {
      const names = tag.replace(/="[^"]*"/g, '="…"');
      assert.ok(!/\shref=/.test(names), `a [[link]] must not carry an href (render.ts decides it) for ${JSON.stringify(input)}: ${tag}`);
    }
    assert.ok(!/href="\s*(javascript|data|vbscript):/i.test(tag), `bad href for ${JSON.stringify(input)}`);
    // Attribute NAMES only: text like ` onclick=` inside a quoted value is inert (quotes are escaped),
    // and a real break-out would end the value early and show up here as a name.
    const names = tag.replace(/="[^"]*"/g, '="…"');
    assert.ok(!/\son\w+=/i.test(names) && !/\sstyle=/i.test(names), `bad attr for ${JSON.stringify(input)}`);
  }
}

test('fuzz: output only contains allowlisted tags', () => {
  const pieces = ['<', '>', '"', "'", '*', '**', '`', '[', ']', '(', ')', '{', '}', '-', '- ', '#', '# ', '> ', '\n', '\n\n',
    ' ', '&', '=', 'a', 'x', 'onerror=', 'onclick=', 'class=', 'href=', 'javascript:', 'java\tscript:', '<img src=x>',
    '<script>', '</p>', 'style=', 'target=_blank', '![', '](', '![a](', '/m/a.png)', '/m/a.mp3)', '.png', '.mp3', 'data-media=', '[[', ']]', '[[a]]', '[[a|b]]', '|', ':', ':KEKW:', ':a:', '::', '[[`x`]]', 'KEKW', 'D:', '{class=x}', '', ''];
  let seed = 123456789;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  for (let n = 0; n < 20000; n++) {
    let s = '';
    for (let k = 1 + Math.floor(rnd() * 25); k > 0; k--) s += pieces[Math.floor(rnd() * pieces.length)];
    assertOnlyAllowlistedTags(parse(s), s);
  }
});

// ---------------------------------------------------------------- images and audio

test('![alt](local image) becomes an <img> carrying data-media, never a src', () => {
  assert.equal(parse('![Koko waving](/media/koko-1a2b3c4d.png)'), '<p><img data-media="/media/koko-1a2b3c4d.png" alt="Koko waving"></p>');
  assert.equal(parse('![x](pics/a.webp)'), '<p><img data-media="pics/a.webp" alt="x"></p>');
  assert.equal(parse('![](/media/a.gif)'), '<p><img data-media="/media/a.gif" alt=""></p>');
});

test('![alt](local audio) becomes an <audio controls> player that does not preload', () => {
  assert.equal(parse('![Theme song](/media/theme.mp3)'), '<p><audio data-media="/media/theme.mp3" controls preload="none" aria-label="Theme song"></audio></p>');
  for (const ext of ['ogg', 'opus', 'wav', 'm4a']) assert.match(parse(`![a](/media/a.${ext})`), /^<p><audio /, ext);
});

test('media works mid-sentence, with allowed attributes, and alongside links', () => {
  assert.equal(parse('See ![a]{class=wide}(/m/a.png) and [b](/b).'), '<p>See <img data-media="/m/a.png" class="wide" alt="a"> and <a href="/b">b</a>.</p>');
  assert.equal(parse('![a]{onerror=x style=y}(/m/a.png)'), '<p><img data-media="/m/a.png" alt="a"></p>', 'disallowed attrs dropped');
});

test('media on other sites, and non-media targets, become plain links (nothing is embedded)', () => {
  assert.equal(parse('![pic](https://evil.example/t.png)'), '<p><a href="https://evil.example/t.png">pic</a></p>');
  assert.equal(parse('![](//evil.example/t.png)'), '<p><a href="//evil.example/t.png">//evil.example/t.png</a></p>');
  assert.equal(parse('![doc](/files/manual.pdf)'), '<p><a href="/files/manual.pdf">doc</a></p>');
  assert.equal(parse('![x](/media/a.svg)'), '<p><a href="/media/a.svg">x</a></p>', 'SVG is never embedded');
  assert.equal(parse('![x](/media/a.mp4)'), '<p><a href="/media/a.mp4">x</a></p>');
});

test('unsafe schemes in the media syntax are dropped like links', () => {
  for (const url of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'java\tscript:alert(1)', 'vbscript:x']) {
    const html = parse(`![alt](${url})`);
    assert.ok(!/<img|<audio|<a /.test(html), `${url} -> ${html}`);
  }
});

test('alt text is escaped and cannot break out of the attribute', () => {
  const html = parse('![" onerror="x <b>](/m/a.png)');
  assert.ok(!/ onerror=/.test(html.replace(/alt="[^"]*"/, '')), html);
  assert.ok(html.includes('alt="&quot; onerror=&quot;x &lt;b&gt;"'), html);
  assert.equal(parse('![`code`](/m/a.png)'), '<p><img data-media="/m/a.png" alt=""></p>', 'code span in alt is dropped, not leaked as a token');
});

test('"!" before an ordinary link is not swallowed, and a lone "!" is text', () => {
  assert.equal(parse('wow! [x](/y)'), '<p>wow! <a href="/y">x</a></p>');
  assert.equal(parse('![not closed](/m/a.png'), '<p>![not closed](/m/a.png</p>');
});

// ---------------------------------------------------------------- links by name and emotes

test('[[Name]] becomes a placeholder link: the browser decides which page it means', () => {
  assert.equal(parse('See [[Getting started]] now'), '<p>See <a data-wikilink="Getting started">Getting started</a> now</p>');
  assert.equal(parse('[[Getting started|read this]]'), '<p><a data-wikilink="Getting started">read this</a></p>');
  assert.equal(parse('[[ a | b ]]'), '<p><a data-wikilink="a">b</a></p>');
});

test('[[...]]: markup characters in the name are escaped, code is left alone', () => {
  const html = parse('[[a "b" <c>]]');
  assert.ok(html.startsWith('<p><a data-wikilink="a &quot;b&quot; &lt;c&gt;">') && !html.includes('<c>'), html);
  assert.equal(parse('`[[not a link]]`'), '<p><code>[[not a link]]</code></p>');
  assert.equal(parse('[[`x`]]'), '<p>[[<code>x</code>]]</p>', 'a code span inside is not smuggled into an attribute');
  assert.equal(parse('[[]]'), '<p>[[]]</p>');
  assert.equal(parse('[[ ]]'), '<p>[[ ]]</p>');
});

test('emote names are ordinary text to the parser (the browser draws them later)', () => {
  assert.equal(parse('hi KEKW and :KEKW: and D:'), '<p>hi KEKW and :KEKW: and D:</p>');
  assert.equal(parse('`KEKW`'), '<p><code>KEKW</code></p>');
});

test('a backslash in front of a word keeps it plain text (and out of the emote pass)', () => {
  assert.equal(parse('\\Monday is fine'), '<p><span data-literal>Monday</span> is fine</p>');
  assert.equal(parse('so \\KEKW, yes'), '<p>so <span data-literal>KEKW,</span> yes</p>');
  assert.equal(parse('(\\Monday) and "\\Monday"'), '<p>(<span data-literal>Monday)</span> and "<span data-literal>Monday"</span></p>');
  assert.equal(parse('**\\Monday**'), '<p><strong><span data-literal>Monday</span></strong></p>');
  assert.equal(parse('- \\Monday'), '<ul>\n<li><span data-literal>Monday</span></li>\n</ul>');
});

test('a doubled backslash is one backslash; other backslashes are left alone', () => {
  assert.equal(parse('a \\\\ b'), '<p>a \\ b</p>');
  assert.equal(parse('\\\\Monday'), '<p>\\Monday</p>', 'the backslash is literal text, joined to the word');
  assert.equal(parse('\\\\\\Monday'), '<p>\\\\Monday</p>', 'three: the first two make one, the last is no longer at the start of a word')
  assert.equal(parse('C:\\Users\\me'), '<p>C:\\Users\\me</p>');
  assert.equal(parse('a \\* b \\ c'), '<p>a \\* b \\ c</p>');
});

test('a backslash escape is not applied in code, and cannot smuggle markup', () => {
  assert.equal(parse('`\\Monday` and `\\\\`'), '<p><code>\\Monday</code> and <code>\\\\</code></p>');
  assert.equal(parse('\\<b>x</b>'), '<p>\\&lt;b&gt;x&lt;/b&gt;</p>');
  assert.equal(parse('\\a<img src=x onerror=1>'), '<p><span data-literal>a&lt;img</span> src=x onerror=1&gt;</p>');
});
