import { generateTransactionId } from './ids';
import {
  archiveReminder,
  getReminders,
  isPlannedReminderId,
  PLANNED_EXPENSE_PREFIX,
  upsertReminder,
} from './reminders';
import type { Reminder } from './types';

const NOTE_TAG = 'aco-planned-v1';

export interface PlannedExpense {
  id: string;
  amount: number;
  date: string;
  note?: string;
  category?: string;
  createdAt: string;
  updatedAt: string;
}

type PackedNote = {
  tag?: string;
  amount?: number;
  category?: string | null;
  memo?: string | null;
};

function packNote(amount: number, category?: string, memo?: string): string {
  return JSON.stringify({
    tag: NOTE_TAG,
    amount,
    category: category?.trim() || null,
    memo: memo?.trim() || null,
  } satisfies PackedNote);
}

export function plannedFromReminder(reminder: Reminder): PlannedExpense | null {
  if (!isPlannedReminderId(reminder.id) || !reminder.isActive) return null;
  let parsed: PackedNote;
  try {
    parsed = JSON.parse(reminder.note ?? '') as PackedNote;
  } catch {
    return null;
  }
  if (parsed.tag !== NOTE_TAG || !Number.isFinite(parsed.amount) || (parsed.amount ?? 0) <= 0) return null;
  return {
    id: reminder.id,
    amount: parsed.amount as number,
    date: reminder.fireAt || reminder.createdAt,
    note: parsed.memo?.trim() || undefined,
    category: parsed.category?.trim() || undefined,
    createdAt: reminder.createdAt,
    updatedAt: reminder.updatedAt,
  };
}

export async function getPlannedExpenses(): Promise<PlannedExpense[]> {
  const reminders = await getReminders();
  return reminders
    .map(plannedFromReminder)
    .filter((item): item is PlannedExpense => item !== null)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

export function plannedForView(items: PlannedExpense[]): PlannedExpense[] {
  return [...items].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export async function savePlannedExpense(input: {
  id?: string;
  amount: number;
  date?: string;
  note?: string;
  category?: string;
}): Promise<void> {
  const id =
    input.id && isPlannedReminderId(input.id)
      ? input.id
      : `${PLANNED_EXPENSE_PREFIX}${generateTransactionId()}`;
  await upsertReminder({
    id,
    title: input.note?.trim() || input.category?.trim() || 'Upcoming',
    note: packNote(input.amount, input.category, input.note),
    kind: 'once',
    time: '09:00',
    fireAt: input.date || new Date().toISOString(),
    enabled: false,
    isActive: true,
  });
}

export async function deletePlannedExpense(id: string): Promise<void> {
  await archiveReminder(id);
}
