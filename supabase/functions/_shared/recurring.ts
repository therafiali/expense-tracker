/**
 * Pure calendar math for recurring transactions.
 *
 * Used by the mobile app (aco/lib/recurring.ts) and the web app
 * (aco-web/src/lib/recurring.ts) so they compute the exact same occurrences
 * as the posting cron. Everything works on UTC calendar date keys
 * (yyyy-MM-dd) so client and server agree regardless of timezone. No
 * dependencies: edge-runtime safe.
 *
 * NOTE: the cron itself (functions/recurring-post/index.ts) carries an
 * INLINED copy of this math so it can be deployed as a single file from the
 * dashboard. If you change any date rule here, mirror it there (the copies
 * are kept byte-identical to make that diff obvious).
 */

export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface RecurringRuleLike {
  frequency: RecurringFrequency;
  /** 1-31 for monthly/yearly; clamped to the month's length (Feb 31 → Feb 28). */
  dayOfMonth?: number | null;
  /** 0-6 (Sunday-Saturday) for weekly. */
  weekday?: number | null;
  /** yyyy-MM-dd; first day the rule may post. */
  startDate: string;
  /** yyyy-MM-dd; last day the rule may post (inclusive). Unset = never ends. */
  endDate?: string | null;
}

const DAY_MS = 86_400_000;

/** yyyy-MM-dd → days since epoch (UTC). Returns NaN for malformed keys. */
export function dateKeyToDays(key: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return NaN;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

/** Days since epoch → yyyy-MM-dd (UTC). */
export function daysToDateKey(days: number): string {
  const d = new Date(days * DAY_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** UTC weekday (0-6, Sunday-Saturday) of a date key. */
export function weekdayOfKey(key: string): number {
  const days = dateKeyToDays(key);
  if (Number.isNaN(days)) return 0;
  return new Date(days * DAY_MS).getUTCDay();
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function monthDayOfKey(key: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

function clampDay(year: number, month: number, wantedDay: number): number {
  return Math.min(wantedDay, daysInMonth(year, month - 1));
}

function keyAt(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * The first occurrence strictly after `afterKey`, or null when the rule can
 * never fire again (past endDate, or malformed rule).
 */
export function nextOccurrenceKey(rule: RecurringRuleLike, afterKey: string): string | null {
  const startDays = dateKeyToDays(rule.startDate);
  const afterDays = dateKeyToDays(afterKey);
  if (Number.isNaN(startDays) || Number.isNaN(afterDays)) return null;

  const endDays = rule.endDate ? dateKeyToDays(rule.endDate) : null;
  if (endDays !== null && Number.isNaN(endDays)) return null;

  const earliest = Math.max(startDays, afterDays + 1);
  const cap = endDays !== null ? endDays : earliest + 366 * 40;

  if (rule.frequency === 'daily') {
    return earliest <= cap ? daysToDateKey(earliest) : null;
  }

  if (rule.frequency === 'weekly') {
    const target = rule.weekday != null ? ((rule.weekday % 7) + 7) % 7 : 0;
    for (let d = earliest; d <= cap; d++) {
      if (new Date(d * DAY_MS).getUTCDay() === target) return daysToDateKey(d);
    }
    return null;
  }

  if (rule.frequency === 'monthly') {
    const wanted = Math.min(Math.max(rule.dayOfMonth ?? 1, 1), 31);
    // Walk month by month from the earliest candidate's month.
    const from = new Date(earliest * DAY_MS);
    let year = from.getUTCFullYear();
    let month = from.getUTCMonth() + 1; // 1-12
    for (let guard = 0; guard < 40 * 12; guard++) {
      const day = clampDay(year, month, wanted);
      const candidate = dateKeyToDays(keyAt(year, month, day));
      if (candidate >= earliest && candidate <= cap) return daysToDateKey(candidate);
      if (candidate > cap) return null;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    return null;
  }

  // yearly — fires on the rule's start month each year (day clamped, so a
  // Feb-29 rule fires Feb 28 in non-leap years).
  const wanted = Math.min(Math.max(rule.dayOfMonth ?? 1, 1), 31);
  const from = new Date(earliest * DAY_MS);
  const month = monthDayOfKey(rule.startDate)?.month ?? from.getUTCMonth() + 1;
  let year = from.getUTCFullYear();
  for (let guard = 0; guard < 40; guard++) {
    const day = clampDay(year, month, wanted);
    const key = dateKeyToDays(keyAt(year, month, day));
    if (key >= earliest && key <= cap) return daysToDateKey(key);
    if (key > cap) return null;
    year += 1;
  }
  return null;
}

/**
 * Every occurrence strictly after `fromKey` (usually last_posted_on or
 * start_date - 1) up to and including `untilKey` (usually today), clamped to
 * [startDate, endDate]. The cron posts these in order and advances
 * last_posted_on to the last one.
 */
export function dueOccurrenceKeys(
  rule: RecurringRuleLike,
  fromKey: string | null | undefined,
  untilKey: string,
): string[] {
  const startDays = dateKeyToDays(rule.startDate);
  const untilDays = dateKeyToDays(untilKey);
  if (Number.isNaN(startDays) || Number.isNaN(untilDays)) return [];

  let cursor = fromKey && !Number.isNaN(dateKeyToDays(fromKey)) ? fromKey : null;
  if (cursor === null) {
    // Never posted: everything from start_date through today counts (so a rule
    // created last month backfills its missed occurrences once).
    cursor = daysToDateKey(startDays - 1);
  }

  const out: string[] = [];
  // Hard cap: a daily rule over decades is still < 40k iterations, and the
  // while loop stops at untilKey anyway.
  for (let guard = 0; guard < 100_000; guard++) {
    const next = nextOccurrenceKey(rule, cursor);
    if (!next) break;
    const nextDays = dateKeyToDays(next);
    if (nextDays > untilDays) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

/** The next occurrence from "now" for UI display; null when the rule is done. */
export function upcomingOccurrenceKey(rule: RecurringRuleLike, todayKey: string): string | null {
  const cursorDays = dateKeyToDays(todayKey) - 1;
  if (Number.isNaN(cursorDays)) return null;
  return nextOccurrenceKey(rule, daysToDateKey(cursorDays));
}

function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic UUID for one posted occurrence (rule + date). Shaped as a v4
 * UUID so Postgres' uuid column accepts it and the mobile self-heal pass
 * leaves it alone; deterministic so re-running the cron can never double-post
 * (insert ... on conflict (id) no-ops).
 */
export function occurrenceTransactionId(ruleId: string, dateKey: string): string {
  let salt = `${ruleId}|${dateKey}`;
  const parts: string[] = [];
  while (parts.length < 4) {
    parts.push(fnv1a(salt).toString(16).padStart(8, '0'));
    salt = `#${parts.length}|${salt}`;
  }
  const h = parts.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
