import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseEmoteConfig, isEmoteName, isEmoteId, emoteUrl, isEmoteUrl, EmoteTable, splitEmoteText, parseEmoteItems,
  fetchEmotes, packCache, unpackCache, emoteCacheKey, EmoteStore, type Emote, type EmoteConfig,
} from '../src/emotes.ts';

const ID = '01F12P9KYG0009V7MP006J8KRF';
const ID2 = '01F1361WNG0009V7MP006J8KWG';
const e = (name: string, over: Partial<Emote> = {}): Emote => ({ name, id: ID, ratio: 1.25, animated: false, zeroWidth: false, ...over });
const table = (...names: string[]) => new EmoteTable(names.map((n) => e(n)));
const config: EmoteConfig = { provider: '7tv', twitchId: '583268137', exclude: [] };

test('config', () => {
  assert.deepEqual(parseEmoteConfig({ provider: '7tv', twitchId: '123' }), { provider: '7tv', twitchId: '123', exclude: [] });
  assert.deepEqual(parseEmoteConfig({ provider: '7tv', twitchId: '123', exclude: ['Nice'] })?.exclude, ['Nice']);
  for (const bad of [null, 'x', {}, { provider: 'bttv', twitchId: '1' }, { provider: '7tv', twitchId: 'kokonuts' }, { provider: '7tv', twitchId: '1', exclude: 'Nice' }, { provider: '7tv', twitchId: '1', exclude: [1] }]) {
    assert.equal(parseEmoteConfig(bad), null, JSON.stringify(bad));
  }
});

test('names are single words and may hold punctuation (7TV has D:, :3, !so ...)', () => {
  for (const ok of ['KEKW', 'D:', ':3', '!so', 'plink-182', 'what..?', '))', '-2', 'x', 'o7', 'x'.repeat(40)]) assert.ok(isEmoteName(ok), ok);
  for (const bad of ['', 'a b', 'a\tb', 'a\nb', 'x'.repeat(41), 'a\\b', '\\Nice', 'zero​width', 'token', 'ctl\u0007', 5, null]) assert.ok(!isEmoteName(bad), String(bad));
});

test('ids form a URL, so only 7TV-looking ids are accepted', () => {
  assert.ok(isEmoteId(ID));
  for (const bad of ['', '../../x', ID + '/x', ID.toLowerCase(), ID.slice(1), 5]) assert.ok(!isEmoteId(bad), String(bad));
});

test('picture addresses: only 7TV\'s CDN, 2x webp; animated ones have a still frame, static ones do not', () => {
  assert.equal(emoteUrl({ id: ID, animated: true }), `https://cdn.7tv.app/emote/${ID}/2x.webp`);
  assert.equal(emoteUrl({ id: ID, animated: true }, true), `https://cdn.7tv.app/emote/${ID}/2x_static.webp`);
  assert.equal(emoteUrl({ id: ID, animated: false }, true), `https://cdn.7tv.app/emote/${ID}/2x.webp`, 'no still variant exists for a static emote');
  assert.ok(isEmoteUrl(emoteUrl({ id: ID, animated: true }, true)));
  for (const bad of ['https://evil.example/emote/' + ID + '/2x.webp', `http://cdn.7tv.app/emote/${ID}/2x.webp`, `https://cdn.7tv.app.evil.example/emote/${ID}/2x.webp`, `https://cdn.7tv.app/emote/${ID}/2x.webp?x=1`, `https://cdn.7tv.app/emote/../${ID}/2x.webp`]) assert.ok(!isEmoteUrl(bad), bad);
});

test('EmoteTable: exact names, first one wins, excluded names are gone', () => {
  const t = new EmoteTable([e('KEKW'), e('kekw', { id: ID2 }), e('KEKW', { id: ID2 }), e('Nice')], ['Nice']);
  assert.equal(t.size, 2);
  assert.equal(t.get('KEKW')?.id, ID);
  assert.equal(t.get('kekw')?.id, ID2);
  assert.equal(t.get('Kekw'), undefined);
  assert.equal(t.get('Nice'), undefined);
  assert.deepEqual(t.all.map((x) => x.name), ['KEKW', 'kekw']);
});

const flat = (parts: (string | Emote)[]) => parts.map((p) => (typeof p === 'string' ? p : `<${p.name}>`)).join('');

test('splitEmoteText: whole words only, case matters', () => {
  const t = table('KEKW', 'Pog', 'xd');
  assert.equal(flat(splitEmoteText('that was KEKW honestly', t)), 'that was <KEKW> honestly');
  assert.equal(flat(splitEmoteText('KEKW', t)), '<KEKW>');
  assert.equal(flat(splitEmoteText('KEKW Pog xd', t)), '<KEKW> <Pog> <xd>');
  for (const text of ['kekw', 'Kekw', 'KEKWs', 'preKEKW', 'Pogs', 'xdd', 'a KEKW2']) assert.equal(flat(splitEmoteText(text, t)), text, text);
});

test('splitEmoteText: punctuation next to a word is allowed, and kept', () => {
  const t = table('KEKW', 'D:', ':3');
  assert.equal(flat(splitEmoteText('KEKW, then KEKW. Really KEKW? (KEKW) "KEKW" KEKW!', t)), '<KEKW>, then <KEKW>. Really <KEKW>? (<KEKW>) "<KEKW>" <KEKW>!');
  assert.equal(flat(splitEmoteText('sad D: and :3 and :3. and D:.', t)), 'sad <D:> and <:3> and <:3>. and <D:>.');
  assert.equal(flat(splitEmoteText('(:3)', t)), '(<:3>)');
});

test('splitEmoteText: a backslash keeps a word as a word', () => {
  const t = table('Nice', 'KEKW');
  assert.equal(flat(splitEmoteText('\\Nice work', t)), 'Nice work');
  assert.equal(flat(splitEmoteText('so \\KEKW, yes', t)), 'so KEKW, yes');
  assert.equal(flat(splitEmoteText('a \\nothing here', t)), 'a \\nothing here', 'a backslash before something that is not an emote is left alone');
});

test('splitEmoteText: spacing and newlines are preserved exactly', () => {
  const t = table('KEKW');
  assert.equal(flat(splitEmoteText('  a  KEKW \n\t KEKW  ', t)), '  a  <KEKW> \n\t <KEKW>  ');
  assert.deepEqual(splitEmoteText('nothing here', t), ['nothing here']);
  assert.deepEqual(splitEmoteText('anything', new EmoteTable([])), ['anything']);
  assert.deepEqual(splitEmoteText('', t), ['']);
});

test('splitEmoteText: adjacent plain text is merged into one piece', () => {
  assert.deepEqual(splitEmoteText('a b c KEKW d e', table('KEKW')).map((p) => (typeof p === 'string' ? p : p.name)), ['a b c ', 'KEKW', ' d e']);
});

// ---------------------------------------------------------------- what 7TV returns is untrusted

const item = (alias: unknown, id: unknown = ID, over: Record<string, unknown> = {}, flags: Record<string, unknown> = {}) => ({
  alias, flags: { zeroWidth: false },
  emote: { id, deleted: false, imagesPending: false, aspectRatio: 1, flags: { animated: false, nsfw: false, private: false, ...flags }, ...over },
});

test('parseEmoteItems keeps good emotes and drops everything doubtful', () => {
  const good = parseEmoteItems([item('KEKW'), item('D:', ID2, {}, { animated: true }), { ...item('Zw'), flags: { zeroWidth: true } }]);
  assert.deepEqual(good, [e('KEKW', { ratio: 1 }), e('D:', { id: ID2, ratio: 1, animated: true }), e('Zw', { ratio: 1, zeroWidth: true })]);
  const dropped = parseEmoteItems([
    item('has space'), item(''), item('x'.repeat(41)), item('back\\slash'), item(5), item('BadId', '../../x'), item('BadId2', 5),
    item('Deleted', ID, { deleted: true }), item('Pending', ID, { imagesPending: true }), item('Nsfw', ID, {}, { nsfw: true }), item('Private', ID, {}, { private: true }),
    item('NoRatio', ID, { aspectRatio: undefined }), item('NaN', ID, { aspectRatio: NaN }), item('Huge', ID, { aspectRatio: 1e9 }), item('Zero', ID, { aspectRatio: 0 }),
    null, 5, 'x', {}, { alias: 'A', emote: null }, { alias: 'B', emote: { id: ID } },
  ]);
  assert.deepEqual(dropped, []);
  assert.deepEqual(parseEmoteItems('nope'), []);
  assert.deepEqual(parseEmoteItems(null), []);
});

function fakeFetch(responses: unknown[], seen: { url: string; init: RequestInit }[] = []): typeof fetch {
  let i = 0;
  return (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), init });
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r instanceof Error) throw r;
    if (typeof r === 'number') return new Response('x', { status: r });
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}
const userReply = (items: unknown[], pageCount = 1, twitchId = '583268137') => ({
  data: { users: { userByConnection: { connections: [{ platform: 'TWITCH', platformId: twitchId }], style: { activeEmoteSet: { id: 'SET', emotes: { pageCount, items } } } } } },
});
const pageReply = (items: unknown[]) => ({ data: { emoteSets: { emoteSet: { emotes: { items } } } } });

test('fetchEmotes: one request, to 7TV only, with no cookies and no referrer', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const got = await fetchEmotes(config, fakeFetch([userReply([item('KEKW'), item('bad name')])], seen));
  assert.deepEqual(got.map((x) => x.name), ['KEKW']);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.7tv.app/v4/gql');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.credentials, 'omit');
  assert.equal(seen[0].init.referrerPolicy, 'no-referrer');
  assert.deepEqual(Object.keys(seen[0].init.headers as object), ['content-type'], 'only the header 7TV allows from a web page');
  const body = JSON.parse(String(seen[0].init.body));
  assert.deepEqual(body.variables, { id: '583268137' });
  assert.ok(!/@|kokonuts/i.test(String(seen[0].init.body)), 'nothing about the visitor or the wiki is sent');
});

test('fetchEmotes: follows extra pages (bounded)', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const got = await fetchEmotes(config, fakeFetch([userReply([item('A1')], 3), pageReply([item('B1')]), pageReply([item('C1')])], seen));
  assert.deepEqual(got.map((x) => x.name), ['A1', 'B1', 'C1']);
  assert.equal(seen.length, 3);
  const many = await fetchEmotes(config, fakeFetch([userReply([item('A1')], 999), pageReply([item('B1')])]));
  assert.ok(many.length <= 6, 'a lying pageCount cannot make us loop forever');
});

test('fetchEmotes: refuses the wrong channel, missing data, errors, and HTTP failures', async () => {
  await assert.rejects(fetchEmotes(config, fakeFetch([userReply([item('KEKW')], 1, '999')])), /mismatch/);
  await assert.rejects(fetchEmotes(config, fakeFetch([{ data: { users: { userByConnection: null } } }])), /no such channel/);
  await assert.rejects(fetchEmotes(config, fakeFetch([{ errors: [{ message: 'x' }] }])), /refused/);
  await assert.rejects(fetchEmotes(config, fakeFetch([{}])), /no data/);
  await assert.rejects(fetchEmotes(config, fakeFetch([500])), /HTTP 500/);
  await assert.rejects(fetchEmotes(config, fakeFetch([new TypeError('offline')])), /offline/);
  const none = { data: { users: { userByConnection: { connections: [{ platform: 'TWITCH', platformId: '583268137' }], style: { activeEmoteSet: null } } } } };
  assert.deepEqual(await fetchEmotes(config, fakeFetch([none])), [], 'a channel with no emote set simply has no emotes');
});

// ---------------------------------------------------------------- remembering between visits

test('cache: round trip, and anything off is ignored', () => {
  const list = [e('KEKW', { animated: true }), e('D:', { id: ID2, zeroWidth: true, ratio: 1.421875 })];
  const raw = packCache('583268137', 1000, list);
  const back = unpackCache(raw, '583268137')!;
  assert.equal(back.at, 1000);
  assert.deepEqual(back.emotes.map((x) => [x.name, x.id, x.animated, x.zeroWidth]), [['KEKW', ID, true, false], ['D:', ID2, false, true]]);
  assert.equal(back.emotes[1].ratio, 1.422);
  assert.equal(unpackCache(raw, '1'), null, 'another channel');
  for (const bad of [null, '', 'not json', '[]', '{"v":2}', JSON.stringify({ v: 1, at: 'x', twitchId: '583268137', e: [] }), JSON.stringify({ v: 1, at: 1, twitchId: '583268137', e: 'no' })]) assert.equal(unpackCache(bad, '583268137'), null, String(bad));
  const tampered = JSON.stringify({ v: 1, at: 1, twitchId: '583268137', e: [['ok', ID, 1, 0], ['bad', '../../x', 1, 0], ['has space', ID, 1, 0], 'junk', null] });
  assert.deepEqual(unpackCache(tampered, '583268137')!.emotes.map((x) => x.name), ['ok'], 'edited storage is re-checked like a fresh answer');
});

function memory(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; } };
}
const DAY = 24 * 60 * 60 * 1000;

test('EmoteStore: first visit asks 7TV, saves the answer, and tells listeners', async () => {
  const storage = memory();
  const seen: { url: string; init: RequestInit }[] = [];
  const store = new EmoteStore(config, { storage, fetch: fakeFetch([userReply([item('KEKW')])], seen), now: () => 5000 });
  assert.equal(store.table.size, 0);
  assert.ok(store.stale);
  let calls = 0;
  store.subscribe(() => calls++);
  await store.refresh();
  assert.equal(store.table.get('KEKW')?.id, ID);
  assert.equal(calls, 1);
  assert.equal(seen.length, 1);
  assert.ok(storage.data[emoteCacheKey('583268137')]);
});

test('EmoteStore: next visit has the emotes immediately and does not ask again within a day', async () => {
  const storage = memory({ [emoteCacheKey('583268137')]: packCache('583268137', 1000, [e('KEKW')]) });
  const seen: { url: string; init: RequestInit }[] = [];
  const store = new EmoteStore(config, { storage, fetch: fakeFetch([userReply([])], seen), now: () => 1000 + DAY - 1 });
  assert.equal(store.table.get('KEKW')?.id, ID, 'available before any network');
  assert.ok(!store.stale);
  await store.refresh();
  assert.equal(seen.length, 0);
  await store.refresh(true);
  assert.equal(seen.length, 1, 'force asks anyway');
});

test('EmoteStore: after a day it refreshes; listeners hear only about real changes', async () => {
  const storage = memory({ [emoteCacheKey('583268137')]: packCache('583268137', 1000, [e('KEKW', { ratio: 1 })]) });
  const store = new EmoteStore(config, { storage, fetch: fakeFetch([userReply([item('KEKW')]), userReply([item('KEKW'), item('Pog')])]), now: () => 1000 + DAY + 1 });
  assert.ok(store.stale);
  let calls = 0;
  store.subscribe(() => calls++);
  await store.refresh();
  assert.equal(calls, 0, 'same emotes as the saved copy: nothing to redraw');
  await store.refresh(true);
  assert.equal(calls, 1);
  assert.equal(store.table.size, 2);
});

test('EmoteStore: a failed refresh keeps what was saved; broken storage does not break anything', async () => {
  const storage = memory({ [emoteCacheKey('583268137')]: packCache('583268137', 1, [e('KEKW')]) });
  const store = new EmoteStore(config, { storage, fetch: fakeFetch([new TypeError('offline')]), now: () => 1 + 3 * DAY });
  await store.refresh();
  assert.equal(store.table.get('KEKW')?.id, ID);
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const s2 = new EmoteStore(config, { storage: blocked, fetch: fakeFetch([userReply([item('Pog')])]), now: () => 1 });
  await s2.refresh();
  assert.equal(s2.table.get('Pog')?.id, ID);
  const s3 = new EmoteStore(config, { storage: null, fetch: fakeFetch([userReply([item('Pog')])]), now: () => 1 });
  await s3.refresh();
  assert.equal(s3.table.size, 1);
});

test('EmoteStore: the exclude list keeps common words from turning into pictures', async () => {
  const store = new EmoteStore({ ...config, exclude: ['Nice'] }, { storage: memory(), fetch: fakeFetch([userReply([item('KEKW'), item('Nice')])]), now: () => 1 });
  await store.refresh();
  assert.deepEqual(store.table.all.map((x) => x.name), ['KEKW']);
});
