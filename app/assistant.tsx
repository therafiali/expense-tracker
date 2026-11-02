import { AssistantMarkdown } from '@/lib/chatFormat'
import {
  askAssistant,
  createAssistantThread,
  deleteAssistantThread,
  loadAssistantHistory,
  loadAssistantThreads,
  newChatId,
  saveAssistantTurns,
  touchAssistantThread,
  type ChatThread,
  type ChatTurn,
} from '@/lib/chat'
import { Fonts } from '@/constants/fonts'
import { useTheme } from '@/lib/theme'
import { format, isToday } from 'date-fns'
import { ArrowLeft, Plus, Send, Trash2 } from 'lucide-react-native'
import { useRouter } from 'expo-router'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

const SUGGESTIONS = [
  'How does this month compare with last month?',
  'Where did cash go recently?',
  'What is the balance right now?',
  'Which goals are still open?',
]

export default function AssistantScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { colors } = useTheme()
  const listRef = useRef<FlatList<ChatTurn>>(null)

  const [mode, setMode] = useState<'chat' | 'list'>('chat')
  const [threads, setThreads] = useState<ChatThread[]>([])
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null)
  const [draftingNew, setDraftingNew] = useState(false)
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [loading, setLoading] = useState(true)
  const [clearing, setClearing] = useState(false)
  const [errorText, setErrorText] = useState('')

  const restore = useCallback(async () => {
    setLoading(true)
    try {
      const nextThreads = await loadAssistantThreads()
      setThreads(nextThreads)
      setErrorText('')
      if (draftingNew) return
      const stillThere = activeThreadId != null && nextThreads.some((thread) => thread.id === activeThreadId)
      const nextId = stillThere ? activeThreadId : (nextThreads[0]?.id ?? null)
      setActiveThreadId(nextId)
      setTurns(nextId ? await loadAssistantHistory(nextId) : [])
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : 'Your conversation could not be kept.')
    } finally {
      setLoading(false)
    }
  }, [activeThreadId, draftingNew])

  useEffect(() => {
    void restore()
    // First open only. Later opens use openThread / beginNew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!turns.length) return
    const timer = setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80)
    return () => clearTimeout(timer)
  }, [turns, sending])

  function beginNewChat() {
    if (sending) return
    setDraftingNew(true)
    setActiveThreadId(null)
    setTurns([])
    setDraft('')
    setErrorText('')
    setMode('chat')
  }

  async function openThread(id: string) {
    if (sending || clearing) return
    setDraftingNew(false)
    setActiveThreadId(id)
    setMode('chat')
    setLoading(true)
    setErrorText('')
    try {
      setTurns(await loadAssistantHistory(id))
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : 'Your conversation could not be kept.')
    } finally {
      setLoading(false)
    }
  }

  function askDelete(id: string) {
    Alert.alert('Delete this chat?', 'Its questions and answers will be removed.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void removeThread(id)
        },
      },
    ])
  }

  async function removeThread(id: string) {
    if (sending || clearing) return
    setClearing(true)
    setErrorText('')
    try {
      await deleteAssistantThread(id)
      const remaining = threads.filter((thread) => thread.id !== id)
      setThreads(remaining)
      if (activeThreadId !== id) return
      if (remaining[0]) {
        setDraftingNew(false)
        setActiveThreadId(remaining[0].id)
        setTurns(await loadAssistantHistory(remaining[0].id))
        setMode('chat')
      } else {
        beginNewChat()
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : 'Your conversation could not be kept.')
    } finally {
      setClearing(false)
    }
  }

  async function keepExchange(question: string, askedAt: string, answeredAt: string, exchange: ChatTurn[]) {
    let threadId = activeThreadId
    if (!threadId) {
      const thread: ChatThread = {
        id: newChatId(),
        title: question.replace(/\s+/g, ' ').trim().slice(0, 72) || 'New chat',
        updatedAt: answeredAt,
      }
      await createAssistantThread({ ...thread, updatedAt: askedAt })
      thread.updatedAt = answeredAt
      threadId = thread.id
      setActiveThreadId(threadId)
      setDraftingNew(false)
      setThreads((prev) => [thread, ...prev.filter((item) => item.id !== thread.id)])
    }
    await saveAssistantTurns(threadId, exchange)
    try {
      await touchAssistantThread(threadId, answeredAt)
    } catch {
      // Messages are already stored.
    }
    setThreads((prev) => {
      const current = prev.find((thread) => thread.id === threadId)
      if (!current) return prev
      return [{ ...current, updatedAt: answeredAt }, ...prev.filter((thread) => thread.id !== threadId)]
    })
  }

  async function send(text?: string) {
    const content = (text ?? draft).trim()
    if (!content || sending || loading || clearing) return
    const history = turns[turns.length - 1]?.role === 'user' ? turns.slice(0, -1) : turns
    const askedAt = new Date()
    const userTurn: ChatTurn = {
      id: newChatId(),
      role: 'user',
      content,
      createdAt: askedAt.toISOString(),
    }
    setDraft('')
    setErrorText('')
    setTurns([...history, userTurn])
    setSending(true)
    try {
      const reply = await askAssistant([...history, userTurn])
      const assistantTurn: ChatTurn = {
        id: newChatId(),
        role: 'assistant',
        content: reply,
        createdAt: new Date(askedAt.getTime() + 1).toISOString(),
      }
      setTurns([...history, userTurn, assistantTurn])
      try {
        await keepExchange(content, askedAt.toISOString(), assistantTurn.createdAt!, [userTurn, assistantTurn])
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : 'Your conversation could not be kept.')
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : 'I could not answer just now. Try again in a moment.')
    } finally {
      setSending(false)
    }
  }

  function retry() {
    const last = turns[turns.length - 1]
    if (!last || last.role !== 'user' || sending) return
    setTurns(turns.slice(0, -1))
    void send(last.content)
  }

  function when(value?: string) {
    if (!value) return ''
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return isToday(date) ? format(date, 'h:mm a') : format(date, 'd MMM')
  }

  const canSend = draft.trim().length > 0 && !sending && !loading && !clearing

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <TouchableOpacity onPress={() => router.back()} style={styles.iconBtn} accessibilityLabel="Back">
          <ArrowLeft size={22} color={colors.text} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.text, fontFamily: Fonts.bold }]}>Assistant</Text>
          <Text style={[styles.sub, { color: colors.muted, fontFamily: Fonts.regular }]}>
            Uses your income, spending, goals, and reminders.
          </Text>
        </View>
        <TouchableOpacity
          onPress={() => setMode(mode === 'chat' ? 'list' : 'chat')}
          style={[styles.chip, { backgroundColor: colors.card, borderColor: colors.border }]}
        >
          <Text style={{ color: colors.text, fontFamily: Fonts.medium, fontSize: 12 }}>
            {mode === 'chat' ? 'Chats' : 'Conversation'}
          </Text>
        </TouchableOpacity>
      </View>

      {mode === 'list' ? (
        <View style={{ flex: 1 }}>
          <TouchableOpacity
            style={[styles.newChat, { backgroundColor: colors.primary }]}
            onPress={beginNewChat}
            disabled={sending || clearing}
          >
            <Plus size={16} color={colors.primaryForeground} />
            <Text style={{ color: colors.primaryForeground, fontFamily: Fonts.semibold }}>New chat</Text>
          </TouchableOpacity>
          <FlatList
            data={threads}
            keyExtractor={(item) => item.id}
            contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: insets.bottom + 24 }}
            ListEmptyComponent={
              <Text style={{ color: colors.muted, fontFamily: Fonts.regular, padding: 8 }}>Nothing saved yet.</Text>
            }
            renderItem={({ item }) => (
              <View style={[styles.threadRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Pressable style={{ flex: 1 }} onPress={() => void openThread(item.id)}>
                  <Text numberOfLines={1} style={{ color: colors.text, fontFamily: Fonts.medium }}>
                    {item.title}
                  </Text>
                  <Text style={{ color: colors.muted, fontFamily: Fonts.regular, fontSize: 11, marginTop: 2 }}>
                    {when(item.updatedAt)}
                  </Text>
                </Pressable>
                <TouchableOpacity onPress={() => askDelete(item.id)} accessibilityLabel="Delete" style={styles.iconBtn}>
                  <Trash2 size={16} color={colors.muted} />
                </TouchableOpacity>
              </View>
            )}
          />
        </View>
      ) : (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={8}
        >
          {loading && !turns.length ? (
            <View style={styles.center}>
              <ActivityIndicator color={colors.primary} />
              <Text style={{ color: colors.muted, marginTop: 8, fontFamily: Fonts.regular }}>
                Bringing this conversation back...
              </Text>
            </View>
          ) : (
            <FlatList
              ref={listRef}
              data={turns}
              keyExtractor={(item) => item.id}
              contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1, paddingBottom: 12 }}
              ListEmptyComponent={
                <View style={{ gap: 10 }}>
                  <Text style={{ color: colors.muted, fontFamily: Fonts.regular }}>
                    Pick a starting point, or type your own.
                  </Text>
                  {SUGGESTIONS.map((suggestion) => (
                    <TouchableOpacity
                      key={suggestion}
                      style={[styles.suggestion, { borderColor: colors.border, backgroundColor: colors.card }]}
                      onPress={() => void send(suggestion)}
                    >
                      <Text style={{ color: colors.text, fontFamily: Fonts.regular, fontSize: 13 }}>{suggestion}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              }
              ListFooterComponent={
                sending ? (
                  <View style={[styles.bubble, styles.assistantBubble, { backgroundColor: colors.card }]}>
                    <ActivityIndicator size="small" color={colors.primary} />
                    <Text style={{ color: colors.muted, marginLeft: 8, fontFamily: Fonts.regular }}>
                      Looking through the records...
                    </Text>
                  </View>
                ) : null
              }
              renderItem={({ item }) => (
                <View style={{ alignItems: item.role === 'user' ? 'flex-end' : 'flex-start' }}>
                  <View
                    style={[
                      styles.bubble,
                      item.role === 'user'
                        ? { backgroundColor: colors.primary, borderBottomRightRadius: 6 }
                        : { backgroundColor: colors.card, borderBottomLeftRadius: 6, width: '100%' },
                    ]}
                  >
                    {item.role === 'user' ? (
                      <Text style={{ color: colors.primaryForeground, fontFamily: Fonts.regular, fontSize: 15 }}>
                        {item.content}
                      </Text>
                    ) : (
                      <AssistantMarkdown content={item.content} />
                    )}
                  </View>
                  {!!item.createdAt && (
                    <Text
                      style={{
                        color: colors.muted,
                        fontSize: 11,
                        marginTop: 4,
                        fontFamily: Fonts.regular,
                        alignSelf: item.role === 'user' ? 'flex-end' : 'flex-start',
                      }}
                    >
                      {when(item.createdAt)}
                    </Text>
                  )}
                </View>
              )}
            />
          )}

          <View style={[styles.footer, { borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, 12) }]}>
            {!!errorText && (
              <View style={styles.errorRow}>
                <Text style={{ color: '#C2410C', flex: 1, fontFamily: Fonts.regular, fontSize: 12 }}>{errorText}</Text>
                {turns[turns.length - 1]?.role === 'user' && (
                  <TouchableOpacity onPress={retry}>
                    <Text style={{ color: colors.primary, fontFamily: Fonts.semibold, fontSize: 12 }}>Try again</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
            <View style={styles.composer}>
              <TextInput
                value={draft}
                onChangeText={setDraft}
                placeholder="Type a question"
                placeholderTextColor={colors.placeholder}
                multiline
                maxLength={1500}
                editable={!sending}
                style={[
                  styles.input,
                  {
                    backgroundColor: colors.inputBg,
                    borderColor: colors.border,
                    color: colors.text,
                    fontFamily: Fonts.regular,
                  },
                ]}
              />
              <TouchableOpacity
                style={[styles.send, { backgroundColor: canSend ? colors.primary : colors.card3 }]}
                disabled={!canSend}
                onPress={() => void send()}
                accessibilityLabel="Send"
              >
                <Send size={18} color={canSend ? colors.primaryForeground : colors.muted} />
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18 },
  sub: { fontSize: 12, marginTop: 2 },
  chip: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  newChat: {
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  threadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  suggestion: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bubble: { maxWidth: '92%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10 },
  assistantBubble: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start' },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingTop: 10, gap: 8 },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 120,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
})
