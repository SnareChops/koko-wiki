// Discord-style timestamps: <t:1700000000> or <t:1700000000:R>. The page only stores the moment (as
// seconds since 1970); each reader's browser shows it in their own time zone and language.
// Pure functions (no DOM), so they can be tested with a fixed locale and zone.

export const TIMESTAMP_STYLES = ['t', 'T', 'd', 'D', 'f', 'F', 'R'] as const;
export type TimestampStyle = (typeof TIMESTAMP_STYLES)[number];

export const isTimestampStyle = (s: string): s is TimestampStyle => (TIMESTAMP_STYLES as readonly string[]).includes(s);

const OPTIONS: Record<Exclude<TimestampStyle, 'R'>, Intl.DateTimeFormatOptions> = {
  t: { timeStyle: 'short' }, //                      9:01 AM
  T: { timeStyle: 'medium' }, //                     9:01:00 AM
  d: { dateStyle: 'short' }, //                      11/28/2018
  D: { dateStyle: 'long' }, //                       November 28, 2018
  f: { dateStyle: 'long', timeStyle: 'short' }, //   November 28, 2018 at 9:01 AM
  F: { dateStyle: 'full', timeStyle: 'short' }, //   Wednesday, November 28, 2018 at 9:01 AM
};

/** Seconds -> Date, or null when it is not a real moment. */
export function momentOf(seconds: number): Date | null {
  const d = new Date(seconds * 1000);
  return Number.isFinite(seconds) && !Number.isNaN(d.getTime()) ? d : null;
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86400], ['month', 30 * 86400], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1],
];

/** "3 years ago", "in 2 hours", "yesterday". */
export function relativeTime(seconds: number, nowMs: number, locale?: string): string {
  const diff = seconds - Math.floor(nowMs / 1000); // negative = in the past
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (abs < 5) return rtf.format(0, 'second'); // "now"
  const sign = Math.sign(diff);
  for (let k = 0; k < UNITS.length; k++) {
    const [unit, size] = UNITS[k]!;
    if (abs < size) continue;
    const n = Math.round(abs / size); // nearest, like Discord: 7199 seconds is "in 2 hours"
    const [bigger, biggerSize] = UNITS[k - 1] ?? [];
    if (bigger && n * size >= biggerSize!) return rtf.format(sign * Math.round(abs / biggerSize!), bigger); // not "60 minutes"
    return rtf.format(sign * n, unit);
  }
  return rtf.format(0, 'second');
}

export function formatTimestamp(seconds: number, style: TimestampStyle, nowMs: number, locale?: string, timeZone?: string): string {
  const d = momentOf(seconds);
  if (!d) return '';
  if (style === 'R') return relativeTime(seconds, nowMs, locale);
  return new Intl.DateTimeFormat(locale, { ...OPTIONS[style], timeZone }).format(d);
}

/** The hover text: the exact moment in full, with the zone. */
export function fullTimestamp(seconds: number, locale?: string, timeZone?: string): string {
  const d = momentOf(seconds);
  return d ? new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'long', timeZone }).format(d) : '';
}

/** What shows without any script (and in search): a fixed, unambiguous reading. "2018-11-28 09:01 UTC". */
export function plainTimestamp(seconds: number): string {
  const d = momentOf(seconds);
  return d ? d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';
}

/** "<t:1543395660:F>" */
export const timestampTag = (seconds: number, style: TimestampStyle): string => `<t:${seconds}:${style}>`;

export type Zone = 'local' | 'UTC';

const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?)?\s*(Z|UTC|[+-]\d{2}(?::?\d{2})?)?$/i;

/**
 * Reads what a person types for a moment: "2026-12-31", "2026-12-31 20:00", "2026-12-31T20:00:30Z",
 * "2026-12-31T20:00+02:00", or a Unix time in seconds. A date with no zone of its own is read in `zone`
 * (the person's own time zone, or UTC). Returns Unix seconds, or null if it isn't a real moment.
 */
export function parseMoment(input: string, zone: Zone = 'local'): number | null {
  const text = input.trim();
  if (/^\d{9,12}$/.test(text)) return momentOf(Number(text)) ? Number(text) : null;
  const m = DATE_RE.exec(text);
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, s = 0] = m.slice(1, 7).map((x) => (x === undefined ? 0 : Number(x)));
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null;
  const check = new Date(Date.UTC(y, mo - 1, d)); // a day that doesn't exist (31 Feb) rolls over: reject it
  if (check.getUTCMonth() !== mo - 1) return null;
  const off = m[7];
  let ms: number;
  if (off === undefined && zone === 'local') {
    const local = new Date(y, mo - 1, d, h, mi, s);
    if (local.getHours() !== h) return null; // that wall-clock time doesn't exist here (the clocks skipped it)
    ms = local.getTime();
  } else {
    ms = Date.UTC(y, mo - 1, d, h, mi, s);
    if (off !== undefined && !/^(Z|UTC)$/i.test(off)) {
      const digits = off.slice(1).replace(':', '');
      const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0);
      if (Number(digits.slice(0, 2)) > 23 || Number(digits.slice(2) || 0) > 59) return null;
      ms -= (off[0] === '-' ? -1 : 1) * minutes * 60_000;
    }
  }
  const seconds = Math.floor(ms / 1000);
  return seconds >= 0 && momentOf(seconds) && String(seconds).length <= 12 ? seconds : null;
}

/** For a date-time box: "2026-12-31T20:00" in the person's own time zone. */
export function localInputValue(seconds: number): string {
  const d = new Date(seconds * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const STYLE_NAMES: Record<TimestampStyle, string> = {
  t: 'Short time', T: 'Long time', d: 'Short date', D: 'Long date', f: 'Date and time', F: 'Full date and time', R: 'Relative',
};

/** How a typed date was read, in words: "New York time", "zone as typed" or "Unix time". */
export function zoneNote(input: string, timeZone = ''): string {
  const text = input.trim();
  if (/^\d{9,12}$/.test(text)) return 'Unix time';
  if (DATE_RE.exec(text)?.[7] !== undefined) return 'zone as typed';
  const city = timeZone.split('/').pop()?.replace(/_/g, ' ') ?? '';
  return city ? `${city} time` : 'your time';
}
