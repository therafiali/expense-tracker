import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseISO } from 'date-fns';
import { pushTransaction, patchTransaction, deleteTransactionRemote, syncProfile, requestSyncNow } from './sync';
import { ensureValidTransactionId, isValidUuid } from './ids';
import { Category, Transaction, UserProfile, MonthData, getMonthKey, CURRENCY_SYMBOLS, EXPENSE_TAGS, expenseTagLabel, normalizeExpenseTag, type PaidWith, type ExpenseTag, type MonthReconciliation } from './types';

export { Category, Transaction, UserProfile, MonthData, getMonthKey, EXPENSE_TAGS, expenseTagLabel, normalizeExpenseTag };
export type { PaidWith, ExpenseTag, MonthReconciliation };
export { generateTransactionId, isValidUuid, ensureValidTransactionId } from './ids';

export const resolvePaidWith = (tx: Pick<Transaction, 'type' | 'paidWith'>): PaidWith => {
  if (tx.type !== 'expense') return 'cash';
  return tx.paidWith === 'online' ? 'online' : 'cash';
};

function transactionsMatch(a: Transaction, b: Transaction): boolean {
  if (a.id && b.id) return a.id === b.id;
  return (
    a.date === b.date &&
    a.amount === b.amount &&
    a.type === b.type &&
    (a.note || '') === (b.note || '') &&
    (a.category || '') === (b.category || '')
  );
}

function removeTransaction(data: MonthData, tx: Transaction): MonthData {
  return {
    income: data.income.filter((t) => !transactionsMatch(t, tx)),
    expenses: data.expenses.filter((t) => !transactionsMatch(t, tx)),
  };
}

export const getMonthData = async (date: Date): Promise<MonthData> => {
  try {
    const key = getMonthKey(date);
    const data = await AsyncStorage.getItem(key);
    if (data) {
      const parsed: MonthData = JSON.parse(data);
      let changed = false;
      const ensureIds = (arr: Transaction[]) =>
        arr.map((t) => {
          if (isValidUuid(t.id)) return t;
          changed = true;
          return ensureValidTransactionId(t);
        });
      const fixed: MonthData = {
        income: ensureIds(parsed.income),
        expenses: ensureIds(parsed.expenses),
      };
      if (changed) {
        await AsyncStorage.setItem(key, JSON.stringify(fixed));
      }
      return fixed;
    }
  } catch (error) {
    console.error('Error fetching data:', error);
  }
  return { income: [], expenses: [] };
};

export const DEFAULT_CATEGORIES = [
  { id: 'Petrol', label: 'Petrol', icon: 'Fuel', color: '#3B82F6' },
  { id: 'Food', label: 'Food', icon: 'Utensils', color: '#F59E0B' },
  { id: 'Repair', label: 'Repair', icon: 'Wrench', color: '#6366F1' },
  { id: 'Shopping', label: 'Shopping', icon: 'ShoppingBag', color: '#EC4899' },
  { id: 'Course', label: 'Course', icon: 'BookOpen', color: '#8B5CF6' },
  { id: 'Education', label: 'Education', icon: 'GraduationCap', color: '#C14EE4' },
  { id: 'Other', label: 'Other', icon: 'CircleEllipsis', color: '#6B7280' },
];

export const getCategories = async () => {
  try {
    const data = await AsyncStorage.getItem('custom_categories');
    const custom = data ? JSON.parse(data) : [];
    return [...DEFAULT_CATEGORIES, ...custom];
  } catch (error) {
    console.error('Error fetching categories:', error);
    return DEFAULT_CATEGORIES;
  }
};

export const addCategory = async (label: string) => {
  try {
    const data = await AsyncStorage.getItem('custom_categories');
    const custom = data ? JSON.parse(data) : [];
    
    // Check if already exists
    if (custom.find((c: any) => c.label.toLowerCase() === label.toLowerCase())) return;
    if (DEFAULT_CATEGORIES.find((c: any) => c.label.toLowerCase() === label.toLowerCase())) return;

    const newCat = {
      id: label,
      label,
      icon: 'Tag', // Default icon for custom categories
      color: '#8B5CF6', // Default color
    };
    
    await AsyncStorage.setItem('custom_categories', JSON.stringify([...custom, newCat]));
    requestSyncNow();
    return newCat;
  } catch (error) {
    console.error('Error adding category:', error);
  }
};

export interface NoteSuggestion {
  note: string;
  amount: number;
  category?: string;
}

export const getRecentNotes = async (): Promise<NoteSuggestion[]> => {
  try {
    const data = await AsyncStorage.getItem('recent_notes_v2');
    return data ? JSON.parse(data) : [];
  } catch (error) {
    console.error('Error fetching recent notes:', error);
    return [];
  }
};

export const saveRecentNote = async (note: string, amount: number, category?: string) => {
  if (!note || note.trim().length < 2) return;
  try {
    const trimmedNote = note.trim();
    const suggestions = await getRecentNotes();
    
    // Remove if already exists and add to front (most recent)
    const normalizedCategory = category?.trim();
    const filtered = suggestions.filter(
      (s) =>
        !(
          s.note.toLowerCase() === trimmedNote.toLowerCase() &&
          (s.category || '') === (normalizedCategory || '')
        )
    );
    const updated: NoteSuggestion[] = [
      { note: trimmedNote, amount, category: normalizedCategory },
      ...filtered,
    ].slice(0, 50);
    
    await AsyncStorage.setItem('recent_notes_v2', JSON.stringify(updated));
  } catch (error) {
    console.error('Error saving recent note:', error);
  }
};

export const saveTransaction = async (date: Date, transaction: Transaction) => {
  const key = getMonthKey(date);
  const data = await getMonthData(date);
  // Stamp the edit time: sync applies a row only when it is newer than the stored copy.
  const tx: Transaction = { ...ensureValidTransactionId(transaction), updatedAt: new Date().toISOString() };

  if (tx.type === 'income') {
    data.income.unshift(tx);
  } else {
    data.expenses.unshift(tx);
  }

  await AsyncStorage.setItem(key, JSON.stringify(data));

  if (tx.note) {
    saveRecentNote(tx.note, tx.amount, tx.category).catch(err => console.error('Failed to save recent note:', err));
  }

  pushTransaction(tx).catch(err => console.error('Background sync failed:', err));
  requestSyncNow();
};

export const updateTransaction = async (previous: Transaction, next: Transaction) => {
  const oldMonth = parseISO(previous.date);
  const newMonth = parseISO(next.date);
  const oldKey = getMonthKey(oldMonth);
  const newKey = getMonthKey(newMonth);

  const withoutPrev = removeTransaction(await getMonthData(oldMonth), previous);
  await AsyncStorage.setItem(oldKey, JSON.stringify(withoutPrev));

  const nextTx: Transaction = { ...ensureValidTransactionId(next), updatedAt: new Date().toISOString() };

  if (oldKey === newKey) {
    const merged =
      nextTx.type === 'income'
        ? { ...withoutPrev, income: [nextTx, ...withoutPrev.income] }
        : { ...withoutPrev, expenses: [nextTx, ...withoutPrev.expenses] };
    await AsyncStorage.setItem(oldKey, JSON.stringify(merged));
  } else {
    const target = await getMonthData(newMonth);
    const merged =
      nextTx.type === 'income'
        ? { ...target, income: [nextTx, ...target.income] }
        : { ...target, expenses: [nextTx, ...target.expenses] };
    await AsyncStorage.setItem(newKey, JSON.stringify(merged));
  }

  if (nextTx.note) {
    saveRecentNote(nextTx.note, nextTx.amount, nextTx.category).catch(err =>
      console.error('Failed to save recent note:', err),
    );
  }

  patchTransaction(nextTx).catch(err => console.error('Background sync failed:', err));
  requestSyncNow();
};

export const deleteTransaction = async (tx: Transaction) => {
  const month = parseISO(tx.date);
  const key = getMonthKey(month);
  const data = removeTransaction(await getMonthData(month), tx);
  await AsyncStorage.setItem(key, JSON.stringify(data));

  if (tx.id) {
    deleteTransactionRemote(tx.id).catch(err => console.error('Background delete failed:', err));
  }
  requestSyncNow();
};

export const getSummaries = (data: MonthData) => {
  const totalIncome = data.income.reduce((sum, t) => sum + t.amount, 0);
  let cashExpenses = 0;
  let onlineExpenses = 0;
  for (const t of data.expenses) {
    if (resolvePaidWith(t) === 'online') onlineExpenses += t.amount;
    else cashExpenses += t.amount;
  }
  const totalExpenses = cashExpenses + onlineExpenses;
  return {
    totalIncome,
    totalExpenses,
    cashExpenses,
    onlineExpenses,
    balance: totalIncome - cashExpenses,
  };
};

export const getCategoryBreakdown = (expenses: Transaction[]) => {
  const categories: Category[] = ['Food', 'Petrol', 'Repair', 'Shopping', 'Course', 'Education', 'Other'];
  const breakdown = categories.map(cat => {
    const amount = expenses
      .filter(t => t.category === cat)
      .reduce((sum, t) => sum + t.amount, 0);
    return { category: cat, amount };
  });
  
  const total = breakdown.reduce((sum, b) => sum + b.amount, 0);
  
  return breakdown
    .filter(b => b.amount > 0)
    .map(b => ({
      ...b,
      percentage: total > 0 ? (b.amount / total) * 100 : 0
    }))
    .sort((a, b) => b.amount - a.amount);
};

export const getUserProfile = async (): Promise<UserProfile | null> => {
  try {
    const data = await AsyncStorage.getItem('user_profile');
    return data ? JSON.parse(data) : null;
  } catch (error) {
    console.error('Error fetching profile:', error);
    return null;
  }
};

export const saveUserProfile = async (profile: UserProfile) => {
  try {
    await AsyncStorage.setItem('user_profile', JSON.stringify(profile));
    // Push to cloud in the background
    syncProfile(profile).catch(err => console.error('Profile sync failed:', err));
    requestSyncNow();
  } catch (error) {
    console.error('Error saving profile:', error);
  }
};

export const getCurrency = async (): Promise<string> => {
  const profile = await getUserProfile();
  return profile?.currency || 'USD';
};

export const getCurrencySymbol = async (): Promise<string> => {
  const code = await getCurrency();
  return CURRENCY_SYMBOLS[code] || '$';
};

const FIXED_APP_KEYS = [
  'custom_categories',
  'recent_notes_v2',
  'user_profile',
  'goals_v1',
  'goal_progress_v1',
  'reminders_v1',
  'expense_prompts_v1',
] as const;

/** Removes month buckets, custom categories, recent notes, and cached profile. Keeps theme and Supabase session. */
export async function clearLocalAppStorage(): Promise<void> {
  const keys = await AsyncStorage.getAllKeys();
  const toRemove = keys.filter(
    (k) =>
      k.startsWith('data_') ||
      k.startsWith('reconciliation_') ||
      k.startsWith('carry_forward_') ||
      (FIXED_APP_KEYS as readonly string[]).includes(k),
  );
  if (toRemove.length > 0) {
    await AsyncStorage.multiRemove(toRemove);
  }
}

// ─── Month Reconciliation ──────────────────────────────────────────────────

export const getReconciliation = async (monthKey: string): Promise<MonthReconciliation | null> => {
  try {
    const data = await AsyncStorage.getItem(`reconciliation_${monthKey}`);
    return data ? JSON.parse(data) : null;
  } catch {
    return null;
  }
};

export const saveReconciliation = async (rec: MonthReconciliation): Promise<void> => {
  try {
    await AsyncStorage.setItem(`reconciliation_${rec.monthKey}`, JSON.stringify(rec));
  } catch (error) {
    console.error('Error saving reconciliation:', error);
  }
};

// ─── Carry Forward ─────────────────────────────────────────────────────────

/** Returns the carry-forward amount saved for a month, or null if not set. */
export const getCarryForward = async (monthKey: string): Promise<number | null> => {
  try {
    const data = await AsyncStorage.getItem(`carry_forward_${monthKey}`);
    return data !== null ? JSON.parse(data) : null;
  } catch {
    return null;
  }
};

export const saveCarryForward = async (monthKey: string, amount: number): Promise<void> => {
  try {
    await AsyncStorage.setItem(`carry_forward_${monthKey}`, JSON.stringify(amount));
  } catch (error) {
    console.error('Error saving carry forward:', error);
  }
};

// ─── Monthly Check Prompt Tracking ─────────────────────────────────────────

/** Returns the month key (yyyy_MM) of the last time we auto-prompted the balance check. */
export const getLastCheckPromptMonth = async (): Promise<string | null> => {
  try {
    return await AsyncStorage.getItem('last_check_prompt_month');
  } catch {
    return null;
  }
};

export const setLastCheckPromptMonth = async (monthKey: string): Promise<void> => {
  try {
    await AsyncStorage.setItem('last_check_prompt_month', monthKey);
  } catch {}
};

/** Removes everything in AsyncStorage, including auth session and theme. */
export async function clearAllAsyncStorage(): Promise<void> {
  await AsyncStorage.clear();
}
