// Weekly schedules: <every:fri 20:00 America/Chicago>. The page stores a weekday, a wall-clock time and
// a named time zone; each reader's browser turns that into their own weekday and time ("Saturdays at
// 3:00 AM"). Anchoring to a zone name (not a fixed offset) is what keeps it right when either side
// changes its clocks. Pure functions (no DOM), so they can be tested with a fixed reader zone and locale.

export interface Schedule {
  /** 0 = Sunday ... 6 = Saturday. */
  day: number;
  hour: number;
  minute: number;
  /** IANA zone name, as written. */
  zone: string;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const DAY_KEYS = DAY_NAMES.map((d) => d.slice(0, 3).toLowerCase());

// day, hour[:minute], optional am/pm, zone name
const SCHEDULE_RE = /^\s*([A-Za-z]{3,9})\s+(\d{1,2})(?::(\d{2}))?\s*([ap]m)?\s+([A-Za-z][A-Za-z0-9_+\-/]{0,60})\s*$/i;

const zoneOk = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** The inside of `<every:...>`, or null if it isn't a weekday, a time and a real zone name. */
export function parseSchedule(input: string): Schedule | null {
  const m = SCHEDULE_RE.exec(input);
  if (!m) return null;
  const word = m[1]!.toLowerCase();
  const day = DAY_NAMES.findIndex((n) => n.toLowerCase().startsWith(word) && word.length >= 3);
  if (day < 0) return null;
  let hour = Number(m[2]);
  const minuteText = m[3];
  const half = m[4]?.toLowerCase();
  if (half === undefined && minuteText === undefined) return null; // "20" alone is ambiguous
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  if (half !== undefined) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === 'pm' ? 12 : 0);
  } else if (hour > 23) return null;
  if (minute > 59 || !zoneOk(m[5]!)) return null;
  return { day, hour, minute, zone: m[5]! };
}

/** Canonical text form, e.g. "fri 20:00 America/Chicago". Parses back to the same schedule. */
export const scheduleKey = (s: Schedule): string =>
  `${DAY_KEYS[s.day]} ${String(s.hour).padStart(2, '0')}:${String(s.minute).padStart(2, '0')} ${s.zone}`;

const clock = (h: number, m: number): string => `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;

/** What shows without any script (and for search): the schedule as written, in its own zone. "Fridays at 8:00 PM America/Chicago" */
export const plainSchedule = (s: Schedule): string => `${DAY_NAMES[s.day]}s at ${clock(s.hour, s.minute)} ${s.zone}`;

// ---------------------------------------------------------------- time zone arithmetic

interface Wall { year: number; month: number; day: number; hour: number; minute: number; second: number }

function wallClock(ms: number, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ms));
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  return { year: n('year'), month: n('month'), day: n('day'), hour: n('hour') % 24, minute: n('minute'), second: n('second') };
}

/** How far the zone is ahead of UTC at this moment, in ms. */
function offsetAt(ms: number, timeZone: string): number {
  const w = wallClock(ms, timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(ms / 1000) * 1000;
}

/** The moment when a clock in `timeZone` shows this date and time. (A time the clocks skip lands just after the gap.) */
function instantOf(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const first = wall - offsetAt(wall, timeZone);
  return wall - offsetAt(first, timeZone);
}

/** The next time the schedule happens after `nowMs`, in ms since 1970. */
export function nextOccurrence(s: Schedule, nowMs: number): number {
  const today = wallClock(nowMs, s.zone);
  for (let i = 0; i <= 7; i++) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    if (d.getUTCDay() !== s.day) continue;
    const t = instantOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), s.hour, s.minute, s.zone);
    if (t > nowMs) return t;
  }
  return nowMs; // unreachable: some day within 8 matches
}

export interface ScheduleView {
  /** For the reader: "Saturdays at 3:00 AM" (English); other languages get "Samstag, 03:00". */
  text: string;
  /** Hover: the schedule as written, and the next date in the reader's zone. */
  title: string;
}

/** The schedule as this reader sees it. `locale` and `timeZone` are the reader's (default: the browser's). */
export function viewSchedule(s: Schedule, nowMs: number, locale?: string, timeZone?: string): ScheduleView {
  const next = new Date(nextOccurrence(s, nowMs));
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone }).format(next);
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone }).format(next);
  const english = (locale ?? new Intl.DateTimeFormat().resolvedOptions().locale).toLowerCase().startsWith('en');
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'long', timeZone }).format(next);
  return {
    text: english ? `${weekday}s at ${time}` : `${weekday}, ${time}`,
    title: `Every ${DAY_NAMES[s.day]} at ${clock(s.hour, s.minute)} ${s.zone}. Next: ${when}`,
  };
}
