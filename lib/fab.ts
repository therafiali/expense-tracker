import { useSyncExternalStore } from 'react';

export type GoalsFabKind = 'goals' | 'reminders' | 'expenses';

export const REPORT_PRINT_EVENT = 'aco_report_print';

let goalsFabKind: GoalsFabKind = 'goals';
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

export function setGoalsFabKind(next: GoalsFabKind) {
  if (goalsFabKind === next) return;
  goalsFabKind = next;
  emit();
}

export function getGoalsFabKind() {
  return goalsFabKind;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGoalsFabKind() {
  return useSyncExternalStore(subscribe, getGoalsFabKind, getGoalsFabKind);
}
