import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatTimestamp, fullTimestamp, isTimestampStyle, momentOf, plainTimestamp, relativeTime } from '../src/timestamps.ts';

const T = Date.UTC(2018, 10, 28, 9, 1, 0) / 1000; // Wednesday 28 November 2018, 09:01 UTC
const fmt = (style: Parameters<typeof formatTimestamp>[1], tz = 'UTC', locale = 'en-US') => formatTimestamp(T, style, 0, locale, tz);

test('the six date styles (US English, UTC)', () => {
  assert.equal(fmt('t'), '9:01 AM');
  assert.equal(fmt('T'), '9:01:00 AM');
  assert.equal(fmt('d'), '11/28/18');
  assert.equal(fmt('D'), 'November 28, 2018');
  assert.match(fmt('f'), /^November 28, 2018(,| at) 9:01 AM$/);
  assert.match(fmt('F'), /^Wednesday, November 28, 2018(,| at) 9:01 AM$/);
});

test('the same moment reads differently by time zone and language', () => {
  assert.equal(fmt('t', 'America/New_York'), '4:01 AM');
  assert.equal(fmt('t', 'Asia/Tokyo'), '6:01 PM');
  assert.match(fmt('D', 'UTC', 'de-DE'), /^28\. November 2018$/);
  assert.match(fullTimestamp(T, 'en-US', 'UTC'), /Wednesday, November 28, 2018.*9:01:00 AM UTC/);
});

test('relative time, both directions', () => {
  const now = T * 1000;
  const r = (secs: number) => relativeTime(T + secs, now, 'en-US');
  assert.equal(r(0), 'now');
  assert.equal(r(-3), 'now');
  assert.equal(r(-90), '2 minutes ago', '90 seconds rounds to the nearest minute');
  assert.equal(r(-3 * 3600), '3 hours ago');
  assert.equal(r(7199), 'in 2 hours');
  assert.equal(r(-3599), '1 hour ago', 'never "60 minutes"');
  assert.equal(r(-3000), '50 minutes ago');
  assert.equal(r(3 * 3600), 'in 3 hours');
  assert.equal(r(-86400), 'yesterday');
  assert.equal(r(86400), 'tomorrow');
  assert.equal(r(-3 * 365 * 86400), '3 years ago');
  assert.equal(formatTimestamp(T, 'R', now + 7200_000, 'en-US'), '2 hours ago');
});

test('plain fallback, styles, and impossible moments', () => {
  assert.equal(plainTimestamp(T), '2018-11-28 09:01 UTC');
  assert.ok(['t', 'T', 'd', 'D', 'f', 'F', 'R'].every(isTimestampStyle));
  assert.ok(!isTimestampStyle('x') && !isTimestampStyle('') && !isTimestampStyle('tt'));
  assert.equal(momentOf(1e15), null);
  assert.equal(momentOf(NaN), null);
  assert.equal(formatTimestamp(1e15, 'f', 0), '');
  assert.equal(plainTimestamp(1e15), '');
});

import { localInputValue, parseMoment, timestampTag } from '../src/timestamps.ts';

test('parseMoment reads ISO-ish dates, with or without a zone, and Unix seconds', () => {
  const noon = Date.UTC(2026, 11, 31, 12, 0, 0) / 1000;
  assert.equal(parseMoment('2026-12-31T12:00:00Z'), noon);
  assert.equal(parseMoment('2026-12-31T12:00Z'), noon);
  assert.equal(parseMoment('2026-12-31 12:00', 'UTC'), noon);
  assert.equal(parseMoment('2026-12-31T14:00+02:00'), noon);
  assert.equal(parseMoment('2026-12-31T07:00-0500'), noon);
  assert.equal(parseMoment('2026-12-31T12:00:00.250Z'), noon);
  assert.equal(parseMoment('2026-12-31 12:00 UTC'), noon);
  assert.equal(parseMoment('2026-12-31', 'UTC'), Date.UTC(2026, 11, 31) / 1000, 'a date alone is midnight');
  assert.equal(parseMoment('  1543395660 '), 1543395660);
  assert.equal(parseMoment('2026-1-5 9:30', 'UTC'), Date.UTC(2026, 0, 5, 9, 30) / 1000, 'single-digit month, day and hour are fine');
});

test('with no zone typed, the chosen zone decides (local = this computer)', () => {
  const local = parseMoment('2026-06-15 09:30', 'local')!;
  assert.equal(local, new Date(2026, 5, 15, 9, 30).getTime() / 1000);
  assert.equal(parseMoment('2026-06-15 09:30Z', 'local'), Date.UTC(2026, 5, 15, 9, 30) / 1000, 'a zone in the text wins');
  assert.equal(localInputValue(local), '2026-06-15T09:30', 'the date-time box reads back the same');
});

test('parseMoment rejects things that are not real moments', () => {
  for (const bad of ['', 'tomorrow', '2026-13-01', '2026-02-30', '2026-12-31 25:00', '2026-12-31 12:60', '2026-12-31T12:00+25:00', '12345', '1543395660123456', '2026/12/31', '31-12-2026', '2026-12-31T12', '-5', '1e9']) {
    assert.equal(parseMoment(bad, 'UTC'), null, JSON.stringify(bad));
  }
});

test('timestampTag', () => assert.equal(timestampTag(1543395660, 'F'), '<t:1543395660:F>'));
