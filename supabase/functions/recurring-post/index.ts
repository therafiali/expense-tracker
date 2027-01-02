import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

/**
 * Daily auto-poster for recurring transactions — SINGLE-FILE version.
 *
 * Everything (calendar math, admin client, auth, handler) lives in this file,
 * so it can be pasted straight into the Supabase Dashboard function editor
 * (or deployed with the CLI — same file either way).
 *
 *   Dashboard:  Create a function named `recurring-post`, paste this file,
 *               and turn OFF "Enforce JWT verification" (the cron sends a
 *               service-role bearer, not a user JWT).
 *   CLI:        npx supabase functions deploy recurring-post --project-ref <REF>
 *               (config.toml already sets verify_jwt = false)
 *   Trigger:    see aco/supabase/schedule-recurring-post.sql (pg_cron) or any
 *               external scheduler sending:
 *               POST https://<PROJECT-REF>.supabase.co/functions/v1/recurring-post
 *               Authorization: Bearer <SERVICE_ROLE_KEY or RECURRING_CRON_SECRET>
 *
 * For every active rule it computes the occurrence dates due since the rule's
 * last_posted_on up to today and inserts a transactions row per occurrence.
 * Row ids are deterministic (rule + date), so re-running the cron — or
 * overlapping runs — can never double-post: the insert is
 * on conflict (id) do nothing.
 */

// ─── Calendar math ───────────────────────────────────────────────────────────
// Inlined from functions/_shared/recurring.ts (which the mobile and web apps
// import) so this function deploys as one file. ⚠️ KEEP THE TWO IN SYNC when
// changing date rules — the apps use the same math to badge auto-posted rows.

type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly'

interface RecurringRuleLike {
  frequency: RecurringFrequency
  /** 1-31 for monthly/yearly; clamped to the month's length (Feb 31 → Feb 28). */
  dayOfMonth?: number | null
  /** 0-6 (Sunday-Saturday) for weekly. */
  weekday?: number | null
  /** yyyy-MM-dd; first day the rule may post. */
  startDate: string
  /** yyyy-MM-dd; last day the rule may post (inclusive). Unset = never ends. */
  endDate?: string | null
}

const DAY_MS = 86_400_000

/** yyyy-MM-dd → days since epoch (UTC). Returns NaN for malformed keys. */
function dateKeyToDays(key: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return NaN
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS)
}

/** Days since epoch → yyyy-MM-dd (UTC). */
function daysToDateKey(days: number): string {
  const d = new Date(days * DAY_MS)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
}

function monthDayOfKey(key: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return null
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }
}

function clampDay(year: number, month: number, wantedDay: number): number {
  return Math.min(wantedDay, daysInMonth(year, month - 1))
}

function keyAt(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * The first occurrence strictly after `afterKey`, or null when the rule can
 * never fire again (past endDate, or malformed rule).
 */
function nextOccurrenceKey(rule: RecurringRuleLike, afterKey: string): string | null {
  const startDays = dateKeyToDays(rule.startDate)
  const afterDays = dateKeyToDays(afterKey)
  if (Number.isNaN(startDays) || Number.isNaN(afterDays)) return null

  const endDays = rule.endDate ? dateKeyToDays(rule.endDate) : null
  if (endDays !== null && Number.isNaN(endDays)) return null

  const earliest = Math.max(startDays, afterDays + 1)
  const cap = endDays !== null ? endDays : earliest + 366 * 40

  if (rule.frequency === 'daily') {
    return earliest <= cap ? daysToDateKey(earliest) : null
  }

  if (rule.frequency === 'weekly') {
    const target = rule.weekday != null ? ((rule.weekday % 7) + 7) % 7 : 0
    for (let d = earliest; d <= cap; d++) {
      if (new Date(d * DAY_MS).getUTCDay() === target) return daysToDateKey(d)
    }
    return null
  }

  if (rule.frequency === 'monthly') {
    const wanted = Math.min(Math.max(rule.dayOfMonth ?? 1, 1), 31)
    // Walk month by month from the earliest candidate's month.
    const from = new Date(earliest * DAY_MS)
    let year = from.getUTCFullYear()
    let month = from.getUTCMonth() + 1 // 1-12
    for (let guard = 0; guard < 40 * 12; guard++) {
      const day = clampDay(year, month, wanted)
      const candidate = dateKeyToDays(keyAt(year, month, day))
      if (candidate >= earliest && candidate <= cap) return daysToDateKey(candidate)
      if (candidate > cap) return null
      month += 1
      if (month > 12) {
        month = 1
        year += 1
      }
    }
    return null
  }

  // yearly — fires on the rule's start month each year (day clamped, so a
  // Feb-29 rule fires Feb 28 in non-leap years).
  const wanted = Math.min(Math.max(rule.dayOfMonth ?? 1, 1), 31)
  const from = new Date(earliest * DAY_MS)
  const month = monthDayOfKey(rule.startDate)?.month ?? from.getUTCMonth() + 1
  let year = from.getUTCFullYear()
  for (let guard = 0; guard < 40; guard++) {
    const day = clampDay(year, month, wanted)
    const key = dateKeyToDays(keyAt(year, month, day))
    if (key >= earliest && key <= cap) return daysToDateKey(key)
    if (key > cap) return null
    year += 1
  }
  return null
}

/**
 * Every occurrence strictly after `fromKey` (usually last_posted_on or
 * start_date - 1) up to and including `untilKey` (usually today), clamped to
 * [startDate, endDate]. The cron posts these in order and advances
 * last_posted_on to the last one.
 */
function dueOccurrenceKeys(
  rule: RecurringRuleLike,
  fromKey: string | null | undefined,
  untilKey: string,
): string[] {
  const startDays = dateKeyToDays(rule.startDate)
  const untilDays = dateKeyToDays(untilKey)
  if (Number.isNaN(startDays) || Number.isNaN(untilDays)) return []

  let cursor = fromKey && !Number.isNaN(dateKeyToDays(fromKey)) ? fromKey : null
  if (cursor === null) {
    // Never posted: everything from start_date through today counts (so a rule
    // created last month backfills its missed occurrences once).
    cursor = daysToDateKey(startDays - 1)
  }

  const out: string[] = []
  // Hard cap: a daily rule over decades is still < 40k iterations, and the
  // while loop stops at untilKey anyway.
  for (let guard = 0; guard < 100_000; guard++) {
    const next = nextOccurrenceKey(rule, cursor)
    if (!next) break
    const nextDays = dateKeyToDays(next)
    if (nextDays > untilDays) break
    out.push(next)
    cursor = next
  }
  return out
}

function fnv1a(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Deterministic UUID for one posted occurrence (rule + date). Shaped as a v4
 * UUID so Postgres' uuid column accepts it and the mobile self-heal pass
 * leaves it alone; deterministic so re-running the cron can never double-post
 * (insert ... on conflict (id) no-ops).
 */
function occurrenceTransactionId(ruleId: string, dateKey: string): string {
  let salt = `${ruleId}|${dateKey}`
  const parts: string[] = []
  while (parts.length < 4) {
    parts.push(fnv1a(salt).toString(16).padStart(8, '0'))
    salt = `#${parts.length}|${salt}`
  }
  const h = parts.join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

// ─── Supabase admin client ────────────────────────────────────────────────────

function adminClient(): SupabaseClient | null {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!supabaseUrl || !serviceKey) return null
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

// ─── Handler ──────────────────────────────────────────────────────────────────

type RuleRow = {
  id: string
  user_id: string
  amount: number
  type: string
  category_id: string | null
  category: string | null
  note: string | null
  frequency: string
  day_of_month: number | null
  weekday: number | null
  start_date: string
  end_date: string | null
  last_posted_on: string | null
}

/** DB row → the camelCase shape the calendar math expects. */
type Rule = RecurringRuleLike & {
  id: string
  user_id: string
  amount: number
  type: 'income' | 'expense'
  category_id: string | null
  category: string | null
  note: string | null
  last_posted_on: string | null
}

/**
 * Bound on catch-up when a rule has never posted (or the cron was down): at
 * most one year of history is backfilled, so a years-old rule cannot flood the
 * transaction list on its first run. Occurrences older than the window are
 * skipped permanently (last_posted_on still advances).
 */
const MAX_CATCH_UP_DAYS = 366

const INSERT_CHUNK = 200

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { posted: 0, rules: 0 })
  if (!trusted(req)) return json(401, { posted: 0, rules: 0 })

  const admin = adminClient()
  if (!admin) return json(503, { posted: 0, rules: 0 })

  const todayKey = utcDateKey(new Date())

  const { data, error } = await admin
    .from('recurring_transactions')
    .select(
      'id, user_id, amount, type, category_id, category, note, frequency, day_of_month, weekday, start_date, end_date, last_posted_on',
    )
    .eq('is_active', true)
    .limit(5000)
  if (error) {
    console.error('recurring-post load failed', error.message)
    return json(500, { posted: 0, rules: 0 })
  }
  const rules = ((data ?? []) as RuleRow[]).map(toRule)

  let posted = 0
  for (const rule of rules) {
    try {
      posted += await postRule(admin, rule, todayKey)
    } catch (error) {
      // One bad rule must not stop the rest of the run.
      console.error('recurring-post rule failed', rule.id, error instanceof Error ? error.message : error)
    }
  }

  return json(200, { posted, rules: rules.length })
})

function toRule(row: RuleRow): Rule {
  return {
    id: row.id,
    user_id: row.user_id,
    amount: Number(row.amount) || 0,
    type: row.type === 'income' ? 'income' : 'expense',
    category_id: row.category_id,
    category: row.category,
    note: row.note,
    frequency: row.frequency as Rule['frequency'],
    dayOfMonth: row.day_of_month,
    weekday: row.weekday,
    startDate: row.start_date,
    endDate: row.end_date,
    last_posted_on: row.last_posted_on,
  }
}

async function postRule(admin: SupabaseClient, rule: Rule, todayKey: string): Promise<number> {
  const due = dueOccurrenceKeys(rule, catchUpFloor(rule, todayKey), todayKey)
  if (due.length === 0) return 0

  let inserted = 0
  for (let i = 0; i < due.length; i += INSERT_CHUNK) {
    const rows = due.slice(i, i + INSERT_CHUNK).map((dateKey) => ({
      id: occurrenceTransactionId(rule.id, dateKey),
      user_id: rule.user_id,
      amount: rule.amount,
      type: rule.type,
      category: rule.category,
      category_id: rule.category_id,
      note: rule.note,
      // Noon UTC: the occurrence keeps its calendar date in every timezone.
      date: `${dateKey}T12:00:00.000Z`,
    }))
    const { data, error } = await admin
      .from('transactions')
      .upsert(rows, { onConflict: 'id', ignoreDuplicates: true })
      .select('id')
    if (error) {
      console.error('recurring-post insert failed', rule.id, error.message)
      break
    }
    inserted += data?.length ?? 0
  }

  // Advance the cursor only when rows were actually written, so a transient
  // insert failure is retried on the next run.
  if (inserted > 0) {
    const { error } = await admin
      .from('recurring_transactions')
      .update({ last_posted_on: due[due.length - 1] })
      .eq('id', rule.id)
    if (error) console.error('recurring-post cursor failed', rule.id, error.message)
  }
  return inserted
}

/**
 * Cursor passed to dueOccurrenceKeys (which treats it as exclusive). An
 * existing cursor is used as-is. A never-posted rule returns null so the
 * calendar math backfills from start_date inclusive — unless start_date is
 * older than the catch-up cap, in which case posting starts just after the
 * floor (at most MAX_CATCH_UP_DAYS of history).
 */
function catchUpFloor(rule: Rule, todayKey: string): string | null {
  if (rule.last_posted_on) return rule.last_posted_on
  const startDays = dateKeyToDays(rule.startDate)
  if (Number.isNaN(startDays)) return null
  const floorDays = dateKeyToDays(todayKey) - MAX_CATCH_UP_DAYS
  if (Number.isNaN(floorDays)) return null
  return startDays >= floorDays ? null : daysToDateKey(floorDays)
}

function utcDateKey(date: Date) {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function trusted(req: Request) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  const service = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim()
  const secret = (Deno.env.get('RECURRING_CRON_SECRET') ?? '').trim()
  if (service && token === service) return true
  if (secret && token === secret) return true
  return false
}

function json(status: number, body: { posted: number; rules: number }) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
