import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js'
import { getActiveExpensePrompts } from './expense-prompts'
import { generateTransactionId } from './ids'
import { getCloudSession, supabase } from './supabase'

export type ChatTurn = {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt?: string
}

export type ChatThread = {
  id: string
  title: string
  updatedAt: string
}

const FALLBACK = 'I could not answer just now. Try again in a moment.'
const KEEP_ERROR = 'Your conversation could not be kept.'
const HISTORY_LIMIT = 100

export function newChatId() {
  return generateTransactionId()
}

async function requireUserId() {
  const session = await getCloudSession()
  if (!session?.user.id) throw new Error('Sign in to continue.')
  return session.user.id
}

function threadFromRow(row: { id?: string; title?: string; updated_at?: string }): ChatThread | null {
  if (!row.id || !row.title) return null
  return { id: row.id, title: row.title, updatedAt: row.updated_at || new Date().toISOString() }
}

function turnFromRow(row: { id?: string; role?: string; content?: string; created_at?: string }): ChatTurn | null {
  if ((row.role !== 'user' && row.role !== 'assistant') || !row.id || !row.content) return null
  return { id: row.id, role: row.role, content: row.content, createdAt: row.created_at }
}

export async function loadAssistantThreads() {
  const userId = await requireUserId()
  const { data, error } = await supabase
    .from('assistant_threads')
    .select('id, title, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(40)
  if (error) throw new Error(KEEP_ERROR)
  return (data ?? []).flatMap((row) => {
    const thread = threadFromRow(row)
    return thread ? [thread] : []
  })
}

export async function createAssistantThread(thread: ChatThread) {
  const userId = await requireUserId()
  const { error } = await supabase.from('assistant_threads').insert({
    id: thread.id,
    user_id: userId,
    title: thread.title.slice(0, 120),
    created_at: thread.updatedAt,
    updated_at: thread.updatedAt,
  })
  if (error) throw new Error(KEEP_ERROR)
}

export async function touchAssistantThread(id: string, updatedAt: string) {
  const userId = await requireUserId()
  const { error } = await supabase
    .from('assistant_threads')
    .update({ updated_at: updatedAt })
    .eq('id', id)
    .eq('user_id', userId)
  if (error) throw new Error(KEEP_ERROR)
}

export async function deleteAssistantThread(id: string) {
  const userId = await requireUserId()
  const { error } = await supabase.from('assistant_threads').delete().eq('id', id).eq('user_id', userId)
  if (error) throw new Error(KEEP_ERROR)
}

export async function loadAssistantHistory(threadId: string) {
  const userId = await requireUserId()
  const { data, error } = await supabase
    .from('assistant_messages')
    .select('id, role, content, created_at')
    .eq('user_id', userId)
    .eq('thread_id', threadId)
    .order('created_at', { ascending: false })
    .limit(HISTORY_LIMIT)
  if (error) throw new Error(KEEP_ERROR)
  return (data ?? []).reverse().flatMap((row) => {
    const turn = turnFromRow(row)
    return turn ? [turn] : []
  })
}

export async function saveAssistantTurns(threadId: string, turns: ChatTurn[]) {
  if (!turns.length) return
  const userId = await requireUserId()
  const started = Date.now()
  const { error } = await supabase.from('assistant_messages').insert(
    turns.map((turn, index) => ({
      id: turn.id,
      user_id: userId,
      thread_id: threadId,
      role: turn.role,
      content: turn.content.slice(0, 8000),
      created_at: turn.createdAt ?? new Date(started + index).toISOString(),
    })),
  )
  if (error) throw new Error(KEEP_ERROR)
  await trimAssistantHistory(userId, threadId)
}

async function trimAssistantHistory(userId: string, threadId: string) {
  const { data, error } = await supabase
    .from('assistant_messages')
    .select('id')
    .eq('user_id', userId)
    .eq('thread_id', threadId)
    .order('created_at', { ascending: false })
    .range(HISTORY_LIMIT, HISTORY_LIMIT + 200)
  if (error || !data?.length) return
  await supabase
    .from('assistant_messages')
    .delete()
    .in(
      'id',
      data.map((row) => row.id),
    )
    .eq('user_id', userId)
}

export async function askAssistant(messages: ChatTurn[]) {
  const prompts = await getActiveExpensePrompts()
  const { data, error } = await supabase.functions.invoke<{ reply?: string; error?: string }>('chat', {
    body: {
      messages: messages.slice(-8).map((message) => ({
        role: message.role,
        content: message.content.slice(0, 1500),
      })),
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
      prompts: prompts.slice(0, 30).map((item) => ({
        title: item.title,
        time: item.time,
        category: item.category,
        enabled: item.enabled,
      })),
    },
  })

  if (error) throw new Error(await readError(error))
  if (!data?.reply) throw new Error(data?.error || FALLBACK)
  return data.reply
}

async function readError(error: unknown) {
  if (error instanceof FunctionsFetchError || error instanceof FunctionsRelayError) {
    return 'The assistant is not ready yet.'
  }
  if (error instanceof FunctionsHttpError) {
    const status = error.context.status
    if (status === 401) return 'Sign in to continue.'
    if (status === 404) return 'The assistant is not ready yet.'
    try {
      const body = (await error.context.json()) as { error?: string }
      if (body.error) return body.error
    } catch {
      return FALLBACK
    }
  }
  return FALLBACK
}
