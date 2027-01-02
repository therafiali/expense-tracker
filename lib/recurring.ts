import AsyncStorage from '@react-native-async-storage/async-storage';
import { format } from 'date-fns';
import { RecurringFrequency, RecurringTransaction } from './types';
import { generateUuid } from './ids';
import { pushRecurring, requestSyncNow } from './sync';
import {
  dateKeyToDays,
  daysToDateKey,
  dueOccurrenceKeys,
  occurrenceTransactionId,
  upcomingOccurrenceKey,
} from '../supabase/functions/_shared/recurring';

// The date rules themselves live in supabase/functions/_shared/recurring.ts so
// the posting cron and this screen compute identical occurrences.

const RECURRING_STORAGE_KEY = 'recurring_v1';

async function readRules(): Promise<RecurringTransaction[]> {
  try {
    const raw = await AsyncStorage.getItem(RECURRING_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as RecurringTransaction[]) : [];
  } catch (error) {
    console.error('Error fetching recurring transactions:', error);
    return [];
  }
}

async function writeRules(rules: RecurringTransaction[]): Promise<void> {
  await AsyncStorage.setItem(RECURRING_STORAGE_KEY, JSON.stringify(rules));
}

export async function getRecurringRules(): Promise<RecurringTransaction[]> {
  return readRules();
}

export async function getActiveRecurringRules(): Promise<RecurringTransaction[]> {
  return (await readRules()).filter((r) => r.isActive);
}

export async function getRecurringById(id: string): Promise<RecurringTransaction | null> {
  const rules = await readRules();
  return rules.find((r) => r.id === id) ?? null;
}

export interface UpsertRecurringInput {
  id?: string;
  amount: number;
  type: RecurringTransaction['type'];
  categoryId?: string;
  category?: string;
  note?: string;
  frequency: RecurringFrequency;
  dayOfMonth?: number;
  weekday?: number;
  /** yyyy-MM-dd */
  startDate: string;
  /** yyyy-MM-dd */
  endDate?: string;
  isActive?: boolean;
}

export async function upsertRecurring(input: UpsertRecurringInput): Promise<RecurringTransaction> {
  const nowIso = new Date().toISOString();
  const rules = await readRules();

  if (input.id) {
    const idx = rules.findIndex((r) => r.id === input.id);
    if (idx >= 0) {
      const next: RecurringTransaction = {
        ...rules[idx],
        ...input,
        categoryId: input.categoryId || undefined,
        amount: input.amount,
        endDate: input.endDate || undefined,
        isActive: input.isActive ?? rules[idx].isActive,
        updatedAt: nowIso,
      };
      rules[idx] = next;
      await writeRules(rules);
      pushRecurring(next).catch((err) => console.error('Recurring sync failed:', err));
      requestSyncNow();
      return next;
    }
  }

  const rule: RecurringTransaction = {
    id: generateUuid(),
    amount: input.amount,
    type: input.type,
    categoryId: input.categoryId || undefined,
    category: input.category?.trim() || undefined,
    note: input.note?.trim() || undefined,
    frequency: input.frequency,
    dayOfMonth: input.dayOfMonth,
    weekday: input.weekday,
    startDate: input.startDate,
    endDate: input.endDate || undefined,
    lastPostedOn: undefined,
    isActive: input.isActive ?? true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await writeRules([rule, ...rules]);
  pushRecurring(rule).catch((err) => console.error('Recurring sync failed:', err));
  requestSyncNow();
  return rule;
}

/** Pause/resume without losing history (last_posted_on stays intact). */
export async function setRecurringActive(id: string, isActive: boolean): Promise<void> {
  const nowIso = new Date().toISOString();
  const rules = await readRules();
  const updated = rules.map((r) => (r.id === id ? { ...r, isActive, updatedAt: nowIso } : r));
  await writeRules(updated);
  const changed = updated.find((r) => r.id === id);
  if (changed) {
    pushRecurring(changed).catch((err) => console.error('Recurring sync failed:', err));
  }
  requestSyncNow();
}

export async function deleteRecurring(id: string): Promise<void> {
  const rules = await readRules();
  await writeRules(rules.filter((r) => r.id !== id));
  const { deleteRecurringRemote } = await import('./sync');
  deleteRecurringRemote(id).catch((err) => console.error('Recurring delete failed:', err));
  requestSyncNow();
}

// ─── Occurrence display (shared date math with the posting cron) ────────────

function todayKey(): string {
  return format(new Date(), 'yyyy-MM-dd');
}

/** Next date this rule will post, as yyyy-MM-dd; null when finished/paused. */
export function getNextOccurrence(rule: RecurringTransaction, today = todayKey()): string | null {
  if (!rule.isActive) return null;
  return upcomingOccurrenceKey(rule, today);
}

/** Occurrences the cron still owes (due but not yet posted). */
export function getDueOccurrences(rule: RecurringTransaction, until = todayKey()): string[] {
  if (!rule.isActive) return [];
  return dueOccurrenceKeys(rule, rule.lastPostedOn ?? null, until);
}

/**
 * Ids of every occurrence date in [fromKey, toKey] for the given rules.
 * Occurrence ids are deterministic (see _shared/recurring.ts), so a transaction
 * whose id is in this set came from the scheduler — used to badge auto-posted
 * rows without a schema change.
 */
export function occurrenceIdsFor(
  rules: RecurringTransaction[],
  fromKey: string,
  toKey: string,
): Set<string> {
  const ids = new Set<string>();
  const cursorDays = dateKeyToDays(fromKey) - 1;
  if (Number.isNaN(cursorDays)) return ids;
  const cursor = daysToDateKey(cursorDays);
  for (const rule of rules) {
    for (const dateKey of dueOccurrenceKeys(rule, cursor, toKey)) {
      ids.add(occurrenceTransactionId(rule.id, dateKey));
    }
  }
  return ids;
}

export { occurrenceTransactionId, dateKeyToDays, daysToDateKey };
