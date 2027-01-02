import AsyncStorage from '@react-native-async-storage/async-storage';
import { startOfMonth, startOfWeek, subMonths, subWeeks } from 'date-fns';
import { Budget } from './types';
import { generateUuid } from './ids';
import { pushBudget, requestSyncNow } from './sync';

const BUDGETS_STORAGE_KEY = 'budgets_v1';

async function readBudgets(): Promise<Budget[]> {
  try {
    const raw = await AsyncStorage.getItem(BUDGETS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Budget[]) : [];
  } catch (error) {
    console.error('Error fetching budgets:', error);
    return [];
  }
}

async function writeBudgets(budgets: Budget[]): Promise<void> {
  await AsyncStorage.setItem(BUDGETS_STORAGE_KEY, JSON.stringify(budgets));
}

export async function getBudgets(): Promise<Budget[]> {
  return readBudgets();
}

export async function getActiveBudgets(): Promise<Budget[]> {
  return (await readBudgets()).filter((b) => b.isActive);
}

export async function getBudgetById(id: string): Promise<Budget | null> {
  const budgets = await readBudgets();
  return budgets.find((b) => b.id === id) ?? null;
}

export interface UpsertBudgetInput {
  id?: string;
  /** Unset = overall budget across all expenses. */
  categoryId?: string;
  period: Budget['period'];
  limitAmount: number;
  isActive?: boolean;
}

export async function upsertBudget(input: UpsertBudgetInput): Promise<Budget> {
  const nowIso = new Date().toISOString();
  const budgets = await readBudgets();
  const limitAmount = Math.max(0, input.limitAmount);

  if (input.id) {
    const idx = budgets.findIndex((b) => b.id === input.id);
    if (idx >= 0) {
      const next: Budget = {
        ...budgets[idx],
        ...input,
        categoryId: input.categoryId || undefined,
        limitAmount,
        isActive: input.isActive ?? budgets[idx].isActive,
        updatedAt: nowIso,
      };
      budgets[idx] = next;
      await writeBudgets(budgets);
      pushBudget(next).catch((err) => console.error('Budget sync failed:', err));
      requestSyncNow();
      return next;
    }
  }

  const budget: Budget = {
    id: generateUuid(),
    categoryId: input.categoryId || undefined,
    period: input.period,
    limitAmount,
    isActive: input.isActive ?? true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await writeBudgets([budget, ...budgets]);
  pushBudget(budget).catch((err) => console.error('Budget sync failed:', err));
  requestSyncNow();
  return budget;
}

export async function archiveBudget(id: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const budgets = await readBudgets();
  const updated = budgets.map((b) => (b.id === id ? { ...b, isActive: false, updatedAt: nowIso } : b));
  await writeBudgets(updated);
  const archived = updated.find((b) => b.id === id);
  if (archived) {
    pushBudget(archived).catch((err) => console.error('Budget archive sync failed:', err));
  }
  requestSyncNow();
}

export async function restoreBudget(id: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const budgets = await readBudgets();
  const updated = budgets.map((b) => (b.id === id ? { ...b, isActive: true, updatedAt: nowIso } : b));
  await writeBudgets(updated);
  const restored = updated.find((b) => b.id === id);
  if (restored) {
    pushBudget(restored).catch((err) => console.error('Budget restore sync failed:', err));
  }
  requestSyncNow();
}

// ─── Progress (soft limits: informational only, never blocks a save) ────────

export type BudgetStatus = 'ok' | 'warn' | 'over';

/**
 * Pure status for a spend/limit pair: amber from 80%, red past 100%.
 * Budgets never enforce anything — this only drives the display color.
 */
export function budgetStatus(spent: number, limit: number): BudgetStatus {
  if (limit <= 0) return 'ok';
  const ratio = spent / limit;
  if (ratio >= 1) return 'over';
  if (ratio >= 0.8) return 'warn';
  return 'ok';
}

/** The window a budget period covers: from period start through now. */
export function budgetPeriodStart(period: Budget['period'], now = new Date()): Date {
  return period === 'weekly' ? startOfWeek(now, { weekStartsOn: 1 }) : startOfMonth(now);
}

/** Spend in the budget's current window. Pass categoryId-less expenses for overall budgets. */
export function spentInWindow(
  expenses: { amount: number; date: string; categoryId?: string; category?: string }[],
  periodStart: Date,
): number {
  const startMs = periodStart.getTime();
  return expenses
    .filter((t) => new Date(t.date).getTime() >= startMs)
    .reduce((sum, t) => sum + t.amount, 0);
}

/** Previous complete window (last week / last month) — used for comparisons. */
export function previousPeriodStart(period: Budget['period'], now = new Date()): Date {
  return period === 'weekly' ? subWeeks(budgetPeriodStart(period, now), 1) : subMonths(budgetPeriodStart(period, now), 1);
}
