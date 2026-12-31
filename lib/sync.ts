import { cloudSessionIsUsable, getCloudSession, supabase } from './supabase';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import { getMonthKey, Goal, GoalProgressEntry, MonthData, Reminder, Transaction, UserProfile, normalizeExpenseTag } from './types';
import { parseISO } from 'date-fns';
import { DeviceEventEmitter } from 'react-native';
import { ensureValidTransactionId, isValidUuid } from './ids';
import { formatSupabaseError, showOfflineSyncWarning, showToast } from './toast';

type SyncIssue = { area: string; message: string };

function collectSyncError(issues: SyncIssue[], area: string, error: { message?: string } | null | undefined) {
  if (!error?.message) return;
  console.error(`[sync] ${area}:`, error);
  issues.push({ area, message: error.message });
}

function reportSyncIssues(issues: SyncIssue[]) {
  if (issues.length === 0) return;
  const first = issues[0];
  const message =
    issues.length === 1
      ? `${first.area}: ${first.message}`
      : `Cloud sync failed (${issues.length} issues). ${first.message}`;
  showToast(message, 'error');
}

/** Fired after cloud data is merged into AsyncStorage so list screens can reload. */
export const TRANSACTIONS_SYNCED_EVENT = 'aco_transactions_synced';
/** Fired after a full Sync Now job finishes (transactions + goals). */
export const DATA_SYNCED_EVENT = 'aco_data_synced';

function emitTransactionsSynced() {
  DeviceEventEmitter.emit(TRANSACTIONS_SYNCED_EVENT);
}

async function getSessionWithBriefRetry(): Promise<Session | null> {
  const session = await getCloudSession();
  if (!session || !cloudSessionIsUsable(session)) return null;
  return session;
}

/**
 * Sync between AsyncStorage and Supabase.
 *
 * - pushTransaction / syncLocalToCloud upload by `id`; the database applies a
 *   row only when its updatedAt is newer than the stored copy (last-write-wins),
 *   so re-uploading an untouched stale copy cannot overwrite an edit made on
 *   the web.
 * - syncCloudToLocal merges server rows into each month: same id → newest
 *   updatedAt wins; legacy rows without one count as the oldest.
 *   Rows deleted only on the server are not removed locally (no tombstones).
 */

const UPSERT_CHUNK_SIZE = 80;
const GOALS_STORAGE_KEY = 'goals_v1';
const GOAL_PROGRESS_STORAGE_KEY = 'goal_progress_v1';
const REMINDERS_STORAGE_KEY = 'reminders_v1';

/** True after a save confirms the expense tag column exists. False if that column is not there yet. */
let expenseTagColumn: boolean | null = null;
/** True once the paid_with column is confirmed; only the legacy upsert path needs it. */
let paidWithColumn: boolean | null = null;

/** Edit time sent for rows without a known edit time: never wins an update. */
const TX_EPOCH = '1970-01-01T00:00:00.000Z';

const TX_UPSERT_RPC = 'transactions_upsert_if_newer';
const GOALS_UPSERT_RPC = 'goals_upsert_if_newer';
const GOAL_PROGRESS_UPSERT_RPC = 'goal_progress_upsert_if_newer';
const REMINDERS_UPSERT_RPC = 'reminders_upsert_if_newer';

/** RPC names confirmed missing; those calls fall back to a plain upsert. */
const missingUpsertRpcs = new Set<string>();

function missingNamedColumn(error: { message?: string; code?: string } | null | undefined, column: string) {
  if (!error) return false;
  return new RegExp(column, 'i').test(error.message ?? '');
}

/** True when the error says the database lacks an optional transactions column. */
function missingOptionalTxColumn(error: { message?: string; code?: string } | null | undefined) {
  return missingNamedColumn(error, 'paid_with') || missingNamedColumn(error, 'expense_tag');
}

/** True when the error means the conditional upsert from the migration is not deployed yet. */
function missingUpsertRpc(error: { message?: string; code?: string } | null | undefined, rpc: string) {
  if (!error) return false;
  if (error.code === 'PGRST202' || error.code === '42883') return true;
  return new RegExp(rpc, 'i').test(error.message ?? '');
}

/**
 * Upload rows through the conditional upsert (a row is applied only when it is
 * newer than the stored copy); falls back to a plain upsert until the migration
 * that creates the function is deployed.
 */
async function upsertRowsIfNewer(rpc: string, table: string, rows: Record<string, unknown>[]) {
  if (!missingUpsertRpcs.has(rpc)) {
    const { error } = await supabase.rpc(rpc, { p_rows: rows });
    if (!error) return { error: null };
    if (!missingUpsertRpc(error, rpc)) return { error };
    missingUpsertRpcs.add(rpc);
  }
  const { error } = await supabase.from(table).upsert(rows, { onConflict: 'id' });
  return { error };
}

/** ms since epoch for a last-write-wins comparison; missing or invalid counts as oldest. */
function updatedAtMs(value?: string): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/** Merge cloud month into local: same id → newest updatedAt wins; id-less local txs kept. */
function mergeMonthData(local: MonthData, cloud: MonthData, tagFromCloud: boolean): MonthData {
  const map = new Map<string, Transaction>();
  const noId: Transaction[] = [];

  for (const t of [...local.income, ...local.expenses]) {
    if (t.id) map.set(t.id, t);
    else noId.push(t);
  }

  for (const t of [...cloud.income, ...cloud.expenses]) {
    if (!t.id) continue;
    const localTx = map.get(t.id);
    if (localTx && updatedAtMs(localTx.updatedAt) > updatedAtMs(t.updatedAt)) {
      // This device edited the row last: keep it, filling fields the cloud copy predates.
      map.set(t.id, {
        ...localTx,
        paidWith: localTx.paidWith ?? t.paidWith,
        tag: tagFromCloud ? localTx.tag : (localTx.tag ?? t.tag),
      });
    } else {
      // Cloud copy is newer (or equal): server wins, keep local paidWith/tag when absent.
      map.set(t.id, {
        ...t,
        paidWith: t.paidWith ?? localTx?.paidWith,
        tag: tagFromCloud ? t.tag : (t.tag ?? localTx?.tag),
      });
    }
  }

  const income = [...noId.filter((t) => t.type === 'income')];
  const expenses = [...noId.filter((t) => t.type === 'expense')];

  for (const t of map.values()) {
    if (t.type === 'income') income.push(t);
    else expenses.push(t);
  }

  const byDateDesc = (a: Transaction, b: Transaction) =>
    new Date(b.date).getTime() - new Date(a.date).getTime();
  income.sort(byDateDesc);
  expenses.sort(byDateDesc);

  return { income, expenses };
}

function rowFromTransaction(
  userId: string,
  t: Transaction & { id: string },
  include: { paidWith?: boolean; tag?: boolean } = {},
) {
  const expense = t.type === 'expense';
  return {
    id: t.id,
    user_id: userId,
    amount: t.amount,
    type: t.type,
    category: t.category ?? null,
    note: t.note ?? null,
    date: t.date,
    // The edit time drives last-write-wins; legacy rows without one never win an update.
    updated_at: t.updatedAt ?? TX_EPOCH,
    ...(include.paidWith !== false
      ? { paid_with: expense ? (t.paidWith === 'online' ? 'online' : 'cash') : null }
      : {}),
    ...(include.tag !== false
      ? { expense_tag: expense ? (normalizeExpenseTag(t.tag) ?? null) : null }
      : {}),
  };
}

/**
 * Upload a chunk. Prefers the conditional upsert from the migration (applies a
 * row only when it is newer than the stored copy); falls back to the old
 * unconditional upsert until that migration is deployed.
 */
async function upsertTransactionChunk(
  userId: string,
  rows: (Transaction & { id: string })[],
): Promise<{ error: { message?: string } | null }> {
  if (!missingUpsertRpcs.has(TX_UPSERT_RPC)) {
    const payload = rows.map((t) => rowFromTransaction(userId, t));
    const { error } = await supabase.rpc(TX_UPSERT_RPC, { p_rows: payload });
    if (!error) return { error: null };
    // The function's SQL names paid_with and expense_tag, so a database missing
    // either can never run it whatever the payload carries: drop it and let the
    // legacy path below omit the column the row does not carry.
    if (!missingUpsertRpc(error, TX_UPSERT_RPC) && !missingOptionalTxColumn(error)) {
      return { error };
    }
    missingUpsertRpcs.add(TX_UPSERT_RPC);
  }

  // Legacy path: unconditional upsert, dropping optional columns the database does not have yet.
  let paidWith = paidWithColumn !== false;
  let tag = expenseTagColumn !== false;
  for (;;) {
    const payload = rows.map((t) => rowFromTransaction(userId, t, { paidWith, tag }));
    const { error } = await supabase.from('transactions').upsert(payload, { onConflict: 'id' });
    if (!error) {
      paidWithColumn = paidWith;
      expenseTagColumn = tag;
      return { error: null };
    }
    if (paidWith && missingNamedColumn(error, 'paid_with')) {
      paidWith = false;
      paidWithColumn = false;
      continue;
    }
    if (tag && missingNamedColumn(error, 'expense_tag')) {
      tag = false;
      expenseTagColumn = false;
      continue;
    }
    return { error };
  }
}

function rowFromGoal(userId: string, goal: Goal) {
  return {
    id: goal.id,
    user_id: userId,
    title: goal.title,
    emoji: goal.emoji ?? null,
    target_count: goal.targetCount,
    completed_count: goal.completedCount,
    period: goal.period,
    reminder_enabled: goal.reminderEnabled,
    reminders_per_period: goal.remindersPerPeriod,
    reminder_time: goal.reminderTime,
    reminder_slots: goal.reminderSlots ?? [],
    repeat_until_done: goal.repeatUntilDone ?? false,
    period_anchor: goal.periodAnchor,
    is_active: goal.isActive,
    created_at: goal.createdAt,
    updated_at: goal.updatedAt,
  };
}

function rowFromGoalProgress(userId: string, progress: GoalProgressEntry) {
  return {
    id: progress.id,
    user_id: userId,
    goal_id: progress.goalId,
    date_key: progress.dateKey,
    count: progress.count,
    updated_at: progress.updatedAt,
  };
}

function rowFromReminder(userId: string, reminder: Reminder) {
  return {
    id: reminder.id,
    user_id: userId,
    title: reminder.title,
    note: reminder.note ?? null,
    kind: reminder.kind,
    reminder_time: reminder.time,
    fire_at: reminder.fireAt ?? null,
    month_day: reminder.monthDay ?? null,
    interval_days: reminder.intervalDays ?? null,
    interval_start_at: reminder.intervalStartAt ?? null,
    last_completed_at: reminder.lastCompletedAt ?? null,
    fire_dates: reminder.fireDates ?? null,
    repeat_until_done: reminder.repeatUntilDone ?? false,
    enabled: reminder.enabled,
    is_active: reminder.isActive,
    created_at: reminder.createdAt,
    updated_at: reminder.updatedAt,
  };
}

function reminderFromRow(row: Record<string, unknown>): Reminder {
  const kindRaw = String(row.kind ?? 'once');
  const kind: Reminder['kind'] =
    kindRaw === 'monthly' || kindRaw === 'interval' || kindRaw === 'multi' ? kindRaw : 'once';
  return {
    id: String(row.id),
    title: String(row.title ?? ''),
    note: row.note != null ? String(row.note) : undefined,
    kind,
    time: String(row.reminder_time ?? row.time ?? '09:00'),
    fireAt: row.fire_at != null ? String(row.fire_at) : undefined,
    monthDay: row.month_day != null ? Number(row.month_day) : undefined,
    intervalDays: row.interval_days != null ? Number(row.interval_days) : undefined,
    intervalStartAt: row.interval_start_at != null ? String(row.interval_start_at) : undefined,
    lastCompletedAt: row.last_completed_at != null ? String(row.last_completed_at) : undefined,
    fireDates: Array.isArray(row.fire_dates) ? (row.fire_dates as string[]) : undefined,
    repeatUntilDone: Boolean(row.repeat_until_done),
    enabled: Boolean(row.enabled),
    isActive: Boolean(row.is_active),
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

/**
 * Push all local month files to Supabase (upsert by transaction id).
 * Rewrites legacy non-UUID ids (e.g. "4hv2n") before upload.
 */
export const syncLocalToCloud = async (issues: SyncIssue[] = []) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;

  const userId = session.user.id;
  const allKeys = await AsyncStorage.getAllKeys();
  const dataKeys = allKeys.filter((key) => key.startsWith('data_'));

  for (const key of dataKeys) {
    const localData = await AsyncStorage.getItem(key);
    if (!localData) continue;

    const parsed: MonthData = JSON.parse(localData);
    let changed = false;
    const income = parsed.income.map((t) => {
      const next = ensureValidTransactionId(t);
      if (next.id !== t.id) changed = true;
      return next;
    });
    const expenses = parsed.expenses.map((t) => {
      const next = ensureValidTransactionId(t);
      if (next.id !== t.id) changed = true;
      return next;
    });
    if (changed) {
      await AsyncStorage.setItem(key, JSON.stringify({ income, expenses }));
    }

    const allTransactions = [...income, ...expenses].filter(
      (t): t is Transaction & { id: string } => isValidUuid(t.id),
    );

    for (let i = 0; i < allTransactions.length; i += UPSERT_CHUNK_SIZE) {
      const chunk = allTransactions.slice(i, i + UPSERT_CHUNK_SIZE);
      if (chunk.length === 0) continue;

      const { error } = await upsertTransactionChunk(userId, chunk);

      if (error) collectSyncError(issues, 'Upload transactions', error);
    }
  }
};

export const syncGoalsLocalToCloud = async (issues: SyncIssue[] = []) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;

  const rawGoals = await AsyncStorage.getItem(GOALS_STORAGE_KEY);
  const goals: Goal[] = rawGoals ? JSON.parse(rawGoals) : [];
  const goalRows = goals.map((goal) => rowFromGoal(session.user.id, goal));
  for (let i = 0; i < goalRows.length; i += UPSERT_CHUNK_SIZE) {
    const chunk = goalRows.slice(i, i + UPSERT_CHUNK_SIZE);
    if (chunk.length === 0) continue;
    const { error } = await upsertRowsIfNewer(GOALS_UPSERT_RPC, 'goals', chunk);
    if (error) collectSyncError(issues, 'Upload goals', error);
  }

  const rawProgress = await AsyncStorage.getItem(GOAL_PROGRESS_STORAGE_KEY);
  const entries: GoalProgressEntry[] = rawProgress ? JSON.parse(rawProgress) : [];
  const progressRows = entries.map((entry) => rowFromGoalProgress(session.user.id, entry));
  for (let i = 0; i < progressRows.length; i += UPSERT_CHUNK_SIZE) {
    const chunk = progressRows.slice(i, i + UPSERT_CHUNK_SIZE);
    if (chunk.length === 0) continue;
    const { error } = await upsertRowsIfNewer(GOAL_PROGRESS_UPSERT_RPC, 'goal_progress', chunk);
    if (error) collectSyncError(issues, 'Upload goal progress', error);
  }
};

/**
 * Fetch remote transactions and merge into local month buckets (does not delete unknown keys).
 */
export const syncCloudToLocal = async (issues: SyncIssue[] = []) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;

  const { data: transactions, error } = await supabase
    .from('transactions')
    .select('*')
    .order('date', { ascending: false });

  if (error || !transactions) {
    collectSyncError(issues, 'Download transactions', error);
    return;
  }

  const cloudMonths: Record<string, MonthData> = {};
  const tagFromCloud = transactions.some((row: Record<string, unknown>) =>
    Object.prototype.hasOwnProperty.call(row, 'expense_tag'),
  );

  transactions.forEach((t: Record<string, unknown>) => {
    const date = parseISO(String(t.date));
    const key = getMonthKey(date);

    if (!cloudMonths[key]) {
      cloudMonths[key] = { income: [], expenses: [] };
    }

    const paidWithRaw = t.paid_with ?? t.paidWith;
    const transaction: Transaction = {
      id: String(t.id),
      amount: typeof t.amount === 'number' ? t.amount : Number(t.amount),
      date: String(t.date),
      updatedAt: t.updated_at != null ? String(t.updated_at) : undefined,
      note: t.note != null ? String(t.note) : undefined,
      category: t.category != null ? String(t.category) : undefined,
      type: t.type as Transaction['type'],
      paidWith: paidWithRaw === 'online' || paidWithRaw === 'cash' ? paidWithRaw : undefined,
      tag: normalizeExpenseTag(t.expense_tag ?? t.tag),
    };

    if (transaction.type === 'income') {
      cloudMonths[key].income.push(transaction);
    } else {
      cloudMonths[key].expenses.push(transaction);
    }
  });

  for (const [key, cloudData] of Object.entries(cloudMonths)) {
    const raw = await AsyncStorage.getItem(key);
    const local: MonthData = raw ? JSON.parse(raw) : { income: [], expenses: [] };
    const merged = mergeMonthData(local, cloudData, tagFromCloud);
    await AsyncStorage.setItem(key, JSON.stringify(merged));
  }

  emitTransactionsSynced();
};

export const syncGoalsCloudToLocal = async (issues: SyncIssue[] = []) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;

  const { data: goals, error: goalsError } = await supabase
    .from('goals')
    .select('*')
    .order('updated_at', { ascending: false });
  if (goalsError) {
    collectSyncError(issues, 'Download goals', goalsError);
    return;
  }
  if (goals) {
    const mapped: Goal[] = goals.map((row: Record<string, unknown>) => ({
      id: String(row.id),
      title: String(row.title ?? ''),
      emoji: row.emoji != null ? String(row.emoji) : undefined,
      targetCount: Number(row.target_count ?? 1),
      completedCount: Number(row.completed_count ?? 0),
      period: (row.period as Goal['period']) ?? 'daily',
      reminderEnabled: Boolean(row.reminder_enabled),
      remindersPerPeriod: Number(row.reminders_per_period ?? 1),
      reminderTime: String(row.reminder_time ?? '09:00'),
      reminderSlots: Array.isArray(row.reminder_slots)
        ? (row.reminder_slots as Goal['reminderSlots'])
        : [],
      repeatUntilDone: Boolean(row.repeat_until_done),
      periodAnchor: String(row.period_anchor ?? new Date().toISOString()),
      createdAt: String(row.created_at ?? new Date().toISOString()),
      updatedAt: String(row.updated_at ?? new Date().toISOString()),
      isActive: Boolean(row.is_active),
    }));
    await AsyncStorage.setItem(GOALS_STORAGE_KEY, JSON.stringify(mapped));
  }

  const { data: progressRows, error: progressError } = await supabase
    .from('goal_progress')
    .select('*')
    .order('updated_at', { ascending: false });
  if (progressError) {
    collectSyncError(issues, 'Download goal progress', progressError);
    return;
  }
  if (progressRows) {
    const mappedProgress: GoalProgressEntry[] = progressRows.map((row: Record<string, unknown>) => ({
      id: String(row.id),
      goalId: String(row.goal_id),
      dateKey: String(row.date_key),
      count: Number(row.count ?? 0),
      updatedAt: String(row.updated_at ?? new Date().toISOString()),
    }));
    await AsyncStorage.setItem(GOAL_PROGRESS_STORAGE_KEY, JSON.stringify(mappedProgress));
  }
};

export const syncRemindersLocalToCloud = async (issues: SyncIssue[] = []) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;

  const rawReminders = await AsyncStorage.getItem(REMINDERS_STORAGE_KEY);
  const reminders: Reminder[] = rawReminders ? JSON.parse(rawReminders) : [];
  const rows = reminders.map((reminder) => rowFromReminder(session.user.id, reminder));
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + UPSERT_CHUNK_SIZE);
    if (chunk.length === 0) continue;
    const { error } = await upsertRowsIfNewer(REMINDERS_UPSERT_RPC, 'reminders', chunk);
    if (error) collectSyncError(issues, 'Upload reminders', error);
  }
};

export const syncRemindersCloudToLocal = async (issues: SyncIssue[] = []) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;

  const { data: reminders, error } = await supabase
    .from('reminders')
    .select('*')
    .order('updated_at', { ascending: false });
  if (error) {
    collectSyncError(issues, 'Download reminders', error);
    return;
  }
  if (reminders) {
    const mapped = reminders.map((row: Record<string, unknown>) => reminderFromRow(row));
    await AsyncStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(mapped));
  }
};

/** Single-transaction upsert (insert or replace by id). */
export const pushTransaction = async (transaction: Transaction): Promise<boolean> => {
  const tx = ensureValidTransactionId(transaction);
  if (!tx.id) return false;

  const session = await getCloudSession();
  if (!session) {
    showOfflineSyncWarning();
    return false;
  }
  if (!cloudSessionIsUsable(session)) return false;

  const { error } = await upsertTransactionChunk(session.user.id, [tx as Transaction & { id: string }]);

  if (error) {
    console.error('Error pushing transaction:', error);
    showToast(`Could not save to cloud: ${formatSupabaseError(error)}`, 'error');
    return false;
  }
  return true;
};

/** Edits use the same upsert path so a missed insert still creates the row. */
export const patchTransaction = pushTransaction;

export const deleteTransactionRemote = async (id: string) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;

  const { error } = await supabase.from('transactions').delete().eq('id', id).eq('user_id', session.user.id);

  if (error) {
    console.error('Error deleting transaction:', error);
    showToast(`Could not delete from cloud: ${formatSupabaseError(error)}`, 'error');
  }
};

export const syncProfile = async (profile: UserProfile) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;

  const { error } = await supabase.from('profiles').upsert({
    id: session.user.id,
    full_name: profile.name,
    currency: profile.currency,
    updated_at: new Date().toISOString(),
  });

  if (error) {
    console.error('Error syncing profile:', error);
    showToast(`Could not sync profile: ${formatSupabaseError(error)}`, 'error');
  }
};

export const pushGoal = async (goal: Goal) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;
  const row = rowFromGoal(session.user.id, goal);
  const { error } = await upsertRowsIfNewer(GOALS_UPSERT_RPC, 'goals', [row]);
  if (error) {
    console.error('Error pushing goal:', error);
    showToast(`Could not save goal to cloud: ${formatSupabaseError(error)}`, 'error');
  }
};

export const pushGoalProgress = async (entry: GoalProgressEntry) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;
  const row = rowFromGoalProgress(session.user.id, entry);
  const { error } = await upsertRowsIfNewer(GOAL_PROGRESS_UPSERT_RPC, 'goal_progress', [row]);
  if (error) {
    console.error('Error pushing goal progress:', error);
    showToast(`Could not save goal progress: ${formatSupabaseError(error)}`, 'error');
  }
};

export const pushReminder = async (reminder: Reminder) => {
  const session = await getSessionWithBriefRetry();
  if (!session) return;
  const row = rowFromReminder(session.user.id, reminder);
  const { error } = await upsertRowsIfNewer(REMINDERS_UPSERT_RPC, 'reminders', [row]);
  if (error) {
    console.error('Error pushing reminder:', error);
    showToast(`Could not save reminder to cloud: ${formatSupabaseError(error)}`, 'error');
  }
};

/**
 * Push local changes, then pull remote and merge into AsyncStorage.
 */
export const syncAll = async (): Promise<boolean> => {
  const session = await getSessionWithBriefRetry();
  if (!session) return true;

  const issues: SyncIssue[] = [];
  try {
    await syncLocalToCloud(issues);
    await syncGoalsLocalToCloud(issues);
    await syncRemindersLocalToCloud(issues);
    await syncCloudToLocal(issues);
    await syncGoalsCloudToLocal(issues);
    await syncRemindersCloudToLocal(issues);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    collectSyncError(issues, 'Sync', { message });
  }

  if (issues.length > 0) {
    reportSyncIssues(issues);
    return false;
  }

  DeviceEventEmitter.emit(DATA_SYNCED_EVENT);
  return true;
};

let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncInFlight = false;
let syncQueued = false;
const SYNC_DEBOUNCE_MS = 900;

async function runSyncNow() {
  if (syncInFlight) {
    syncQueued = true;
    return;
  }
  syncInFlight = true;
  try {
    await syncAll();
  } catch (err) {
    console.error('Auto sync failed:', err);
    showToast(err instanceof Error ? err.message : 'Auto sync failed', 'error');
  } finally {
    syncInFlight = false;
    if (syncQueued) {
      syncQueued = false;
      void runSyncNow();
    }
  }
}

/**
 * Queue the same job as Profile → Sync Now.
 * Rapid calls coalesce; overlapping runs queue one follow-up.
 */
export function requestSyncNow(options?: { immediate?: boolean }) {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  const delay = options?.immediate ? 0 : SYNC_DEBOUNCE_MS;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void runSyncNow();
  }, delay);
}
