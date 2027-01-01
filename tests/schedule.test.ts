import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextOccurrence, parseSchedule, plainSchedule, scheduleKey, viewSchedule } from '../src/schedule.ts';
import { parse } from '../src/parser.ts';

const FRI_8PM = parseSchedule('fri 20:00 America/Chicago')!;

test('parses day, time and zone', () => {
  assert.deepEqual(FRI_8PM, { day: 5, hour: 20, minute: 0, zone: 'America/Chicago' });
  assert.equal(parseSchedule('Friday 8pm America/Chicago')!.hour, 20);
  assert.equal(parseSchedule('SAT 8:30 pm UTC')!.minute, 30);
  assert.equal(parseSchedule('sun 12am UTC')!.hour, 0);
  assert.equal(parseSchedule('sun 12pm UTC')!.hour, 12);
  assert.equal(scheduleKey(FRI_8PM), 'fri 20:00 America/Chicago');
  assert.deepEqual(parseSchedule(scheduleKey(FRI_8PM)), FRI_8PM);
  assert.equal(plainSchedule(FRI_8PM), 'Fridays at 8:00 PM America/Chicago');
});

test('rejects what is not a schedule', () => {
  for (const bad of ['', 'fri', 'fri 20:00', 'fri 20 UTC', 'fr 20:00 UTC', 'funday 20:00 UTC', 'fri 24:00 UTC', 'fri 20:60 UTC',
    'fri 13pm UTC', 'fri 0am UTC', 'fri 20:00 Mars/Olympus', 'fri 20:00 UTC extra', 'fri 20:00 <b>']) {
    assert.equal(parseSchedule(bad), null, bad);
  }
});

const iso = (ms: number) => new Date(ms).toISOString();

// Friday 8 pm in Chicago is 02:00 UTC on Saturday in winter (UTC-6) and 01:00 UTC in summer (UTC-5).
test('next occurrence follows the zone, including its clock changes', () => {
  assert.equal(iso(nextOccurrence(FRI_8PM, Date.UTC(2027, 0, 1, 12))), '2027-01-02T02:00:00.000Z'); // Fri 6 am in Chicago: tonight
  assert.equal(iso(nextOccurrence(FRI_8PM, Date.UTC(2027, 0, 2, 3))), '2027-01-09T02:00:00.000Z'); // Fri 9 pm: next week
  assert.equal(iso(nextOccurrence(FRI_8PM, Date.UTC(2027, 6, 1, 12))), '2027-07-03T01:00:00.000Z'); // summer
  assert.equal(iso(nextOccurrence(FRI_8PM, Date.UTC(2027, 2, 15, 12))), '2027-03-20T01:00:00.000Z'); // after the US moved its clocks
});

test('a reader in Germany sees Saturday, and the hour moves when only one side changes its clocks', () => {
  const de = (now: number) => viewSchedule(FRI_8PM, now, 'en-US', 'Europe/Berlin').text;
  assert.equal(de(Date.UTC(2027, 0, 1, 12)), 'Saturdays at 3:00 AM');
  assert.equal(de(Date.UTC(2027, 6, 1, 12)), 'Saturdays at 3:00 AM');
  assert.equal(de(Date.UTC(2027, 2, 15, 12)), 'Saturdays at 2:00 AM'); // US on summer time, Germany not yet
});

test('readers elsewhere', () => {
  const at = Date.UTC(2027, 0, 1, 12);
  assert.equal(viewSchedule(FRI_8PM, at, 'en-US', 'America/Chicago').text, 'Fridays at 8:00 PM');
  assert.equal(viewSchedule(FRI_8PM, at, 'en-US', 'Asia/Tokyo').text, 'Saturdays at 11:00 AM');
  assert.equal(viewSchedule(FRI_8PM, at, 'en-US', 'Pacific/Auckland').text, 'Saturdays at 3:00 PM');
  assert.equal(viewSchedule(FRI_8PM, at, 'de-DE', 'Europe/Berlin').text, 'Samstag, 03:00');
  assert.match(viewSchedule(FRI_8PM, at, 'en-US', 'Europe/Berlin').title, /^Every Friday at 8:00 PM America\/Chicago\. Next: Saturday, January 2, 2027/);
});

test('the parser keeps the schedule and shows a plain fallback', () => {
  assert.equal(parse('<every:fri 20:00 America/Chicago>'), '<p><time data-every="fri 20:00 America/Chicago">Fridays at 8:00 PM America/Chicago</time></p>');
  assert.equal(parse('Live <every:Friday 8pm UTC>!'), '<p>Live <time data-every="fri 20:00 UTC">Fridays at 8:00 PM UTC</time>!</p>');
  assert.equal(parse('**<every:sat 9:30am UTC>**'), '<p><strong><time data-every="sat 09:30 UTC">Saturdays at 9:30 AM UTC</time></strong></p>');
});

test('things that are not schedules stay text', () => {
  assert.equal(parse('<every:fri 20:00 Mars/Olympus>'), '<p>&lt;every:fri 20:00 Mars/Olympus&gt;</p>');
  assert.equal(parse('<every:"><img src=x onerror=1> UTC>'), '<p>&lt;every:"&gt;&lt;img src=x onerror=1&gt; UTC&gt;</p>');
  assert.equal(parse('\\<every:fri 20:00 UTC>'), '<p>&lt;every:fri 20:00 UTC&gt;</p>');
  assert.equal(parse('`<every:fri 20:00 UTC>`'), '<p><code>&lt;every:fri 20:00 UTC&gt;</code></p>');
});
