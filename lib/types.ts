import { format } from 'date-fns';

export type Category = string;

/**
 * A real category record (table `categories`). `Category` above stays a plain
 * string — the denormalized display name kept on transactions for backward
 * compatibility; `Transaction.categoryId` points here.
 */
export interface CategoryRecord {
  id: string; // uuid
  name: string;
  icon?: string;
  type: 'income' | 'expense' | 'both';
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Soft spending limit per category (or overall when categoryId is unset). Never blocks saving. */
export interface Budget {
  id: string; // uuid
  /** Unset = overall budget across all expenses. */
  categoryId?: string;
  period: 'weekly' | 'monthly';
  limitAmount: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

/**
 * An auto-posting transaction rule. A scheduled server function inserts the
 * resulting transactions row when an occurrence is due (auto-post, not a
 * reminder); `lastPostedOn` records posting history.
 */
export interface RecurringTransaction {
  id: string; // uuid
  amount: number;
  type: 'income' | 'expense';
  categoryId?: string;
  /** Denormalized display fallback, same as Transaction.category. */
  category?: string;
  note?: string;
  frequency: RecurringFrequency;
  /** 1-31 for monthly/yearly. */
  dayOfMonth?: number;
  /** 0-6 (Sunday-Saturday) for weekly. */
  weekday?: number;
  /** yyyy-MM-dd */
  startDate: string;
  /** yyyy-MM-dd, unset = runs forever. */
  endDate?: string;
  /** yyyy-MM-dd of the last occurrence posted to transactions. */
  lastPostedOn?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** How an expense was paid. Older records without this field count as cash. */
export type PaidWith = 'cash' | 'online';

/** Optional label on an expense. Missing means no tag. */
export type ExpenseTag = 'special' | 'new' | 'accidental';

export const EXPENSE_TAGS: { id: ExpenseTag; label: string }[] = [
  { id: 'special', label: 'Special' },
  { id: 'new', label: 'New' },
  { id: 'accidental', label: 'Accidental' },
];

export function normalizeExpenseTag(value: unknown): ExpenseTag | undefined {
  if (value === 'special' || value === 'new' || value === 'accidental') return value;
  return undefined;
}

export function expenseTagLabel(tag?: ExpenseTag | null): string {
  return EXPENSE_TAGS.find((item) => item.id === tag)?.label ?? '';
}

export interface Transaction {
  id?: string;
  amount: number;
  date: string; // ISO string
  note?: string;
  category?: Category;
  /** Points at a `categories` row; `category` above remains the display fallback. */
  categoryId?: string;
  type: 'income' | 'expense';
  /** Only used for expenses. Missing values are treated as cash. */
  paidWith?: PaidWith;
  /** Only used for expenses. Leave unset when the expense has no tag. */
  tag?: ExpenseTag;
  /**
   * When this copy of the row was edited (ISO string). Sync keeps the newest
   * copy per id; legacy rows without it count as the oldest.
   */
  updatedAt?: string;
}

export interface UserProfile {
  name: string;
  email?: string;
  currency: string;
  /** Optional avatar (remote URL or `file://` after picking an image). */
  avatarUri?: string;
}

export interface MonthData {
  income: Transaction[];
  expenses: Transaction[];
}

export type GoalPeriod = 'daily' | 'weekly' | 'monthly';

export interface GoalReminderSlot {
  id: string;
  label?: string;
  time: string; // HH:mm
}

export interface Goal {
  id: string;
  title: string;
  emoji?: string;
  targetCount: number;
  completedCount: number;
  period: GoalPeriod;
  reminderEnabled: boolean;
  remindersPerPeriod: number;
  reminderTime: string; // HH:mm
  reminderSlots?: GoalReminderSlot[];
  /** Keep re-notifying (snooze-style) until the period's target is reached or this is turned off. */
  repeatUntilDone?: boolean;
  periodAnchor: string; // ISO string used to detect period rollover
  createdAt: string;
  updatedAt: string;
  isActive: boolean;
}

export interface GoalProgressEntry {
  id: string;
  goalId: string;
  dateKey: string; // yyyy-MM-dd
  count: number;
  updatedAt: string;
}

/**
 * Daily prompt that asks for an expense at a set time.
 * Stored on this device. The user can add as many as they want.
 */
export interface ExpensePrompt {
  id: string;
  /** Shown on the popup and used as the default expense name. Example: Lunch */
  title: string;
  /** Time of day as HH:mm, local time. Example: 14:20 */
  time: string;
  /** Expense category applied when the popup is saved. */
  category?: string;
  enabled: boolean;
  isActive: boolean;
  /** Local date yyyy-MM-dd when the user saved or skipped this prompt. */
  lastHandledOn?: string;
  createdAt: string;
  updatedAt: string;
}

/** One-time date, same calendar day each month, every N days, or a list of specific dates. */
export type ReminderKind = 'once' | 'monthly' | 'interval' | 'multi';

export interface Reminder {
  id: string;
  title: string;
  note?: string;
  kind: ReminderKind;
  /** Time of day as HH:mm */
  time: string;
  /** ISO datetime for one-time reminders */
  fireAt?: string;
  /** Day of month 1-31 for monthly reminders */
  monthDay?: number;
  /** Repeat every N days for interval reminders */
  intervalDays?: number;
  /** When the current interval clock started */
  intervalStartAt?: string;
  /** Set when the user marks an interval reminder done */
  lastCompletedAt?: string;
  /** ISO date strings for multi-date reminders */
  fireDates?: string[];
  /** Keep re-notifying (snooze-style) until marked done/dismissed or this is turned off. */
  repeatUntilDone?: boolean;
  enabled: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export const getMonthKey = (date: Date) => `data_${format(date, 'yyyy_MM')}`;



export interface MonthReconciliation {
  monthKey: string;        // yyyy_MM
  appBalance: number;      // what the app computed
  actualBalance: number;   // what user entered from bank/wallet
  difference: number;      // actualBalance - appBalance (negative = missed expenses)
  reconciledAt: string;    // ISO datetime
  adjustmentCreated: boolean;
}

export const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  INR: '₹',
  CAD: 'CA$',
  AUD: 'A$',
  CNY: 'CN¥',
  PKR: '₨',
  AED: 'د.إ',
  SAR: '﷼',
  SGD: 'S$',
  BRL: 'R$',
  RUB: '₽',
  TRY: '₺',
  KRW: '₩',
};
