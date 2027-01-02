import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

const CATEGORY_ALIASES: Record<string, string> = { Dept: 'Debt' }

type Tip = { title: string; body: string }
type Row = {
  amount: number
  type: string
  category: string
  note: string
  paidWith: string
  day: string
}

export class TipError extends Error {
  constructor(readonly code: 'auth' | 'busy') {
    super(code)
  }
}

export function readOffset(value: unknown) {
  const offset = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(offset) || offset < -840 || offset > 840) return 0
  return offset
}

export function localDayNow(offsetMinutes: number) {
  return new Date(Date.now() - offsetMinutes * 60_000).toISOString().slice(0, 10)
}

function localDay(iso: string, offsetMinutes: number) {
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return ''
  return new Date(time - offsetMinutes * 60_000).toISOString().slice(0, 10)
}

function shiftMonth(day: string, delta: number) {
  const [year, monthNumber] = day.slice(0, 7).split('-').map(Number)
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + delta, 1))
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`
}

export async function tipForUser(supabase: SupabaseClient, userId: string, offsetMinutes: number) {
  const day = localDayNow(offsetMinutes)
  const existing = await supabase
    .from('assistant_tips')
    .select('title, body, pushed_at')
    .eq('user_id', userId)
    .eq('day', day)
    .maybeSingle()

  if (existing.data?.body) {
    return {
      title: String(existing.data.title || "Today's tip"),
      body: String(existing.data.body),
      day,
      pushedAt: existing.data.pushed_at ? String(existing.data.pushed_at) : null,
    }
  }

  const snapshot = await loadBrief(supabase, userId, offsetMinutes, day)
  const tip = await composeTip(snapshot)
  const { error } = await supabase.from('assistant_tips').insert({
    user_id: userId,
    day,
    title: tip.title,
    body: tip.body,
  })
  if (error && !/duplicate|unique/i.test(error.message ?? '')) {
    console.error('tip save failed', error.code ?? 'save')
  }
  return { ...tip, day, pushedAt: null }
}

async function loadBrief(supabase: SupabaseClient, userId: string, offsetMinutes: number, today: string) {
  const currencyResult = await supabase.from('profiles').select('currency').eq('id', userId).maybeSingle()
  const currency = String(currencyResult.data?.currency || 'USD')
  const categoryNamesPromise = loadCategoryNames(supabase, userId)
  let tx = await supabase
    .from('transactions')
    .select('amount, type, category, note, date, paid_with')
    .eq('user_id', userId)
    .order('date', { ascending: false })
    .limit(1500)
  if (tx.error && /paid_with/i.test(tx.error.message ?? '')) {
    tx = await supabase
      .from('transactions')
      .select('amount, type, category, note, date')
      .eq('user_id', userId)
      .order('date', { ascending: false })
      .limit(1500)
  }
  const categoryNames = await categoryNamesPromise

  const rows: Row[] = (tx.data ?? []).map((row) => {
    const record = row as Record<string, unknown>
    return {
      amount: Number(record.amount) || 0,
      type: record.type === 'income' ? 'income' : 'expense',
      category: normalizeCategory(String(record.category ?? ''), categoryNames),
      note: String(record.note ?? ''),
      paidWith: record.paid_with === 'online' ? 'online' : 'cash',
      day: localDay(String(record.date ?? ''), offsetMinutes),
    }
  })

  const thisMonth = today.slice(0, 7)
  const lastMonth = shiftMonth(today, -1)
  const goals = await supabase
    .from('goals')
    .select('title, target_count, completed_count')
    .eq('user_id', userId)
    .eq('is_active', true)
    .limit(8)

  const lines = [
    `Currency: ${currency}`,
    `Today: ${today}`,
    formatMonth('This month', rows.filter((row) => row.day.startsWith(thisMonth)), currency),
    formatMonth('Last month', rows.filter((row) => row.day.startsWith(lastMonth)), currency),
    'Open goals:',
    (goals.data ?? []).length
      ? (goals.data ?? [])
          .map((goal) => `${goal.title}: ${goal.completed_count ?? 0} of ${goal.target_count ?? 0}`)
          .join('\n')
      : 'None.',
  ]
  return lines.join('\n')
}

function formatMonth(label: string, rows: Row[], currency: string) {
  let income = 0
  let earned = 0
  let cash = 0
  let online = 0
  const categories = new Map<string, number>()
  for (const row of rows) {
    if (row.type === 'income') {
      income += row.amount
      if (!row.note.startsWith('Balance from ')) earned += row.amount
    } else if (row.paidWith === 'online') {
      online += row.amount
      categories.set(row.category, (categories.get(row.category) ?? 0) + row.amount)
    } else {
      cash += row.amount
      categories.set(row.category, (categories.get(row.category) ?? 0) + row.amount)
    }
  }
  const top = [...categories.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, amount]) => `${name} ${money(amount, currency)}`)
    .join(', ')
  return [
    `${label}:`,
    `Income ${money(income, currency)}`,
    `Earned income ${money(earned, currency)}`,
    `Cash spending ${money(cash, currency)}`,
    `Online spending ${money(online, currency)}`,
    `Expenses ${money(cash + online, currency)}`,
    `Balance ${money(income - cash, currency)}`,
    `Top spending: ${top || 'none'}`,
  ].join('\n')
}

function money(amount: number, currency: string) {
  const rounded = Math.round(amount * 100) / 100
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2)
  return `${currency} ${text}`
}

/**
 * Canonical category names for this user (lowercased → display name) so tips
 * group spending under the names the app uses. The table may not exist before
 * the categories migration deploys — then the alias map still applies.
 */
async function loadCategoryNames(supabase: SupabaseClient, userId: string) {
  const names = new Map<string, string>()
  const { data, error } = await supabase.from('categories').select('name').eq('user_id', userId).limit(500)
  if (error || !data) return names
  for (const row of data as { name: string }[]) {
    const name = String(row.name ?? '').trim()
    if (name) names.set(name.toLowerCase(), name)
  }
  return names
}

function normalizeCategory(category: string, categoryNames: Map<string, string>) {
  const trimmed = category.trim()
  if (!trimmed) return 'Uncategorized'
  // Prefer the user's own category names, then the legacy alias, then as-is.
  return categoryNames.get(trimmed.toLowerCase()) ?? CATEGORY_ALIASES[trimmed] ?? trimmed
}

async function composeTip(snapshot: string): Promise<Tip> {
  const text = await answer([
    {
      role: 'system',
      content: [
        'Write one short tip for the person using ACO, a personal money app.',
        'Use only the snapshot. Never invent amounts, dates, or goals.',
        'If the snapshot has little to go on, give one practical habit tip and do not invent figures.',
        'Income is money recorded as income. Expenses are cash spending plus online spending. Balance is income minus cash spending. Online spending is not subtracted from the balance.',
        'A note that starts with "Balance from" is a carried balance, not new earnings. Earned income excludes those rows.',
        'No tax, legal, or investment advice. Do not mention how the tip was written.',
        'Return JSON only, with a title of at most 6 words and a body of one or two sentences under 180 characters.',
        '{"title":"...","body":"..."}',
        '',
        'Snapshot:',
        snapshot,
      ].join('\n'),
    },
    { role: 'user', content: 'What is one useful tip for today?' },
  ])
  return parseTip(text)
}

function parseTip(text: string): Tip {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const match = cleaned.match(/\{[\s\S]*\}/)
  if (match) {
    try {
      const parsed = JSON.parse(match[0]) as { title?: unknown; body?: unknown }
      const title = clip(String(parsed.title ?? ''), 80)
      const body = clip(String(parsed.body ?? ''), 240)
      if (body) return { title: title || "Today's tip", body }
    } catch {
      // The model sometimes wraps the tip in extra words. The plain text below is still usable.
    }
  }
  const body = clip(cleaned, 240)
  if (!body) throw new TipError('busy')
  return { title: "Today's tip", body }
}

function clip(value: string, max: number) {
  const clean = value.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return clean.slice(0, max - 1).trim()
}

type Provider = { baseUrl: string; apiKey: string; model: string }

async function answer(messages: { role: string; content: string }[]) {
  const primary = readProvider('AI', {
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-20b',
  })
  if (!primary) {
    console.error('AI_API_KEY is not set')
    throw new TipError('auth')
  }
  try {
    return await complete(primary, messages)
  } catch (error) {
    const fallback = readProvider('AI_FALLBACK')
    if (fallback) return await complete(fallback, messages)
    if (error instanceof TipError) throw error
    throw new TipError('busy')
  }
}

function readProvider(prefix: 'AI' | 'AI_FALLBACK', defaults?: { baseUrl: string; model: string }): Provider | null {
  const apiKey = (Deno.env.get(`${prefix}_API_KEY`) ?? '').trim()
  if (!apiKey) return null
  const baseUrl = (Deno.env.get(`${prefix}_BASE_URL`) ?? defaults?.baseUrl ?? '').trim().replace(/\/$/, '')
  const model = (Deno.env.get(`${prefix}_MODEL`) ?? defaults?.model ?? '').trim()
  if (!baseUrl || !model) return null
  return { baseUrl, apiKey, model }
}

async function complete(provider: Provider, messages: { role: string; content: string }[]) {
  const payloadBody: Record<string, unknown> = {
    model: provider.model,
    temperature: 0.4,
    max_tokens: 280,
    messages,
  }
  if (provider.baseUrl.includes('groq.com') && provider.model.includes('gpt-oss')) {
    payloadBody.reasoning_effort = 'low'
  }
  let response: Response
  try {
    response = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify(payloadBody),
    })
  } catch {
    throw new TipError('busy')
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new TipError('auth')
    throw new TipError('busy')
  }
  const text = extractText(payload).trim()
  if (!text) throw new TipError('busy')
  return text
}

function extractText(payload: unknown) {
  if (!payload || typeof payload !== 'object') return ''
  const choice = (payload as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content
  if (typeof choice === 'string') return choice
  if (Array.isArray(choice)) {
    return choice
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text ?? '') : ''))
      .join('')
  }
  return ''
}

export function userClient(authHeader: string) {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  const supabaseKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? ''
  if (!supabaseUrl || !supabaseKey) return null
  return createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export function adminClient() {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!supabaseUrl || !serviceKey) return null
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}
