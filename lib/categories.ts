import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter } from 'react-native';
import { CategoryRecord, Transaction } from './types';
import { generateUuid } from './ids';
import { hasCategoriesPulled, pushCategory, requestSyncNow } from './sync';

const STORAGE_KEY = 'categories_v1';
/** Pre-table storage for user-created categories; migrated into records on first load. */
const LEGACY_KEY = 'custom_categories';

/** Fired after the category list changes (create/rename/archive/merge/pull). */
export const CATEGORY_CHANGED_EVENT = 'aco_categories_changed';

const FALLBACK_COLOR = '#8B5CF6';

/**
 * The built-in list. Kept for display until the real rows exist: existing
 * users get them seeded server-side by the migration, new users get them
 * materialized as records after the first successful pull.
 */
export const DEFAULT_CATEGORIES = [
  { id: 'Petrol', label: 'Petrol', icon: 'Fuel', color: '#3B82F6' },
  { id: 'Food', label: 'Food', icon: 'Utensils', color: '#F59E0B' },
  { id: 'Repair', label: 'Repair', icon: 'Wrench', color: '#6366F1' },
  { id: 'Shopping', label: 'Shopping', icon: 'ShoppingBag', color: '#EC4899' },
  { id: 'Course', label: 'Course', icon: 'BookOpen', color: '#8B5CF6' },
  { id: 'Education', label: 'Education', icon: 'GraduationCap', color: '#C14EE4' },
  { id: 'Other', label: 'Other', icon: 'CircleEllipsis', color: '#6B7280' },
];

function defaultColorFor(name: string): string {
  return DEFAULT_CATEGORIES.find((c) => c.label.toLowerCase() === name.toLowerCase())?.color
    ?? FALLBACK_COLOR;
}

function defaultIconFor(name: string): string {
  return DEFAULT_CATEGORIES.find((c) => c.label.toLowerCase() === name.toLowerCase())?.icon
    ?? 'Tag';
}

function emitChanged() {
  DeviceEventEmitter.emit(CATEGORY_CHANGED_EVENT);
}

async function readStored(): Promise<CategoryRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as CategoryRecord[]) : [];
  } catch (error) {
    console.error('Error fetching category records:', error);
    return [];
  }
}

async function writeStored(records: CategoryRecord[]): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  emitChanged();
}

/**
 * One-time migration of the pre-table `custom_categories` list into records.
 * Safe to call on every load; only writes (and pushes) when something moved.
 */
async function migrateLegacyCustomCategories(records: CategoryRecord[]): Promise<CategoryRecord[]> {
  let legacy: { label?: string; icon?: string }[] = [];
  try {
    const raw = await AsyncStorage.getItem(LEGACY_KEY);
    legacy = raw ? JSON.parse(raw) : [];
  } catch {
    legacy = [];
  }
  if (!Array.isArray(legacy) || legacy.length === 0) return records;

  const have = new Set(records.map((r) => r.name.trim().toLowerCase()));
  const nowIso = new Date().toISOString();
  const additions: CategoryRecord[] = [];
  for (const item of legacy) {
    const name = (item?.label ?? '').trim();
    if (!name || have.has(name.toLowerCase())) continue;
    have.add(name.toLowerCase());
    additions.push({
      id: generateUuid(),
      name,
      icon: item.icon ?? 'Tag',
      type: 'both',
      isArchived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  if (additions.length === 0) {
    // Everything already migrated (or nothing to migrate): drop the legacy key.
    await AsyncStorage.removeItem(LEGACY_KEY);
    return records;
  }

  const merged = [...records, ...additions];
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  await AsyncStorage.removeItem(LEGACY_KEY);
  for (const record of additions) {
    pushCategory(record).catch((err) => console.error('Category sync failed:', err));
  }
  emitChanged();
  return merged;
}

/**
 * Attach `category_id` to local transactions whose text category matches a
 * record but has no id yet (rows saved before their category existed as a
 * record, or before the first pull seeded the table). Stamps updatedAt so the
 * backfilled value syncs on the next cycle.
 */
export async function backfillTransactionCategoryIds(records: CategoryRecord[]): Promise<void> {
  const byName = new Map(records.map((r) => [r.name.trim().toLowerCase(), r.id]));
  if (byName.size === 0) return;

  try {
    const keys = await AsyncStorage.getAllKeys();
    const monthKeys = keys.filter((k) => k.startsWith('data_'));
    const nowIso = new Date().toISOString();
    let changedAny = false;

    for (const key of monthKeys) {
      const raw = await AsyncStorage.getItem(key);
      if (!raw) continue;
      const data = JSON.parse(raw) as { income: Transaction[]; expenses: Transaction[] };
      let changed = false;
      const fix = (tx: Transaction): Transaction => {
        if (tx.categoryId || !tx.category) return tx;
        const id = byName.get(tx.category.trim().toLowerCase());
        if (!id) return tx;
        changed = true;
        return { ...tx, categoryId: id, updatedAt: nowIso };
      };
      const next = {
        income: (data.income ?? []).map(fix),
        expenses: (data.expenses ?? []).map(fix),
      };
      if (changed) {
        await AsyncStorage.setItem(key, JSON.stringify(next));
        changedAny = true;
      }
    }
    if (changedAny) requestSyncNow();
  } catch (error) {
    console.error('Error backfilling category ids:', error);
  }
}

let defaultsEnsured = false;

/**
 * After the first successful pull we know what the server holds. New users
 * have no rows at all (the migration only seeds users that existed when it
 * ran), so materialize the built-in defaults as real records for them. For
 * existing users the seeded rows are already here and the name check no-ops.
 */
async function ensureDefaultCategories(records: CategoryRecord[]): Promise<CategoryRecord[]> {
  if (defaultsEnsured || !hasCategoriesPulled()) return records;
  defaultsEnsured = true;

  const have = new Set(records.map((r) => r.name.trim().toLowerCase()));
  const missing = DEFAULT_CATEGORIES.filter((c) => !have.has(c.label.toLowerCase()));
  if (missing.length === 0) {
    await backfillTransactionCategoryIds(records);
    return records;
  }

  const nowIso = new Date().toISOString();
  const created: CategoryRecord[] = missing.map((c) => ({
    id: generateUuid(),
    name: c.label,
    icon: c.icon,
    type: 'both' as const,
    isArchived: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  }));
  const merged = [...records, ...created];
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  for (const record of created) {
    pushCategory(record).catch((err) => console.error('Category sync failed:', err));
  }
  await backfillTransactionCategoryIds(merged);
  emitChanged();
  return merged;
}

/** All records (plus legacy customs), optionally including archived ones. */
export async function getCategoryRecords(options?: { includeArchived?: boolean }): Promise<CategoryRecord[]> {
  let records = await readStored();
  records = await migrateLegacyCustomCategories(records);
  records = await ensureDefaultCategories(records);
  if (options?.includeArchived) return records;
  return records.filter((r) => !r.isArchived);
}

/**
 * Picker list in the shape the transaction/prompt screens already consume.
 * `id` stays equal to the category name (the denormalized text value) so
 * existing save paths keep working; use `findCategoryIdByName` for the uuid.
 */
export async function getPickerCategories(): Promise<
  { id: string; label: string; icon: string; color: string }[]
> {
  const records = await getCategoryRecords();
  const list = records.map((r) => ({
    id: r.name,
    label: r.name,
    icon: r.icon ?? defaultIconFor(r.name),
    color: defaultColorFor(r.name),
  }));
  // Built-ins that the server has not seeded yet (fresh install, first pull
  // still pending) still need to show up in the picker.
  const have = new Set(list.map((item) => item.id.toLowerCase()));
  for (const d of DEFAULT_CATEGORIES) {
    if (!have.has(d.label.toLowerCase())) list.push(d);
  }
  return list;
}

/** uuid of an existing record with this name, or undefined when unknown. */
export async function findCategoryIdByName(name: string): Promise<string | undefined> {
  const needle = name.trim().toLowerCase();
  if (!needle) return undefined;
  const records = await readStored();
  return records.find((r) => r.name.trim().toLowerCase() === needle)?.id;
}

/**
 * Resolve a name to a real record id, creating the record when it only exists
 * as a virtual picker entry (built-in defaults before the first pull). Used
 * when saving something that must carry a category_id (budgets, recurring).
 */
export async function ensureCategoryForName(name: string): Promise<string | undefined> {
  const existing = await findCategoryIdByName(name);
  if (existing) return existing;
  const record = await addCategoryRecord({ name });
  return record?.id;
}

export async function getCategoryById(id: string): Promise<CategoryRecord | null> {
  const records = await readStored();
  return records.find((r) => r.id === id) ?? null;
}

export interface AddCategoryInput {
  name: string;
  icon?: string;
  type?: CategoryRecord['type'];
}

/** Returns null when a category with this name already exists (case-insensitive). */
export async function addCategoryRecord(input: AddCategoryInput): Promise<CategoryRecord | null> {
  const name = input.name.trim();
  if (!name) return null;

  const records = await getCategoryRecords({ includeArchived: true });
  const existing = records.find((r) => r.name.trim().toLowerCase() === name.toLowerCase());
  if (existing) {
    if (existing.isArchived) {
      // Re-adding an archived name revives it instead of colliding.
      return setCategoryArchived(existing.id, false);
    }
    return null;
  }

  const nowIso = new Date().toISOString();
  const record: CategoryRecord = {
    id: generateUuid(),
    name,
    icon: input.icon ?? 'Tag',
    type: input.type ?? 'both',
    isArchived: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await writeStored([record, ...records]);
  pushCategory(record).catch((err) => console.error('Category sync failed:', err));
  requestSyncNow();
  return record;
}

export async function renameCategory(id: string, name: string): Promise<CategoryRecord | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;

  const records = await getCategoryRecords({ includeArchived: true });
  const idx = records.findIndex((r) => r.id === id);
  if (idx < 0) return null;

  const clash = records.find(
    (r) => r.id !== id && r.name.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  if (clash) return null;

  const updated: CategoryRecord = {
    ...records[idx],
    name: trimmed,
    updatedAt: new Date().toISOString(),
  };
  records[idx] = updated;
  await writeStored(records);
  pushCategory(updated).catch((err) => console.error('Category sync failed:', err));
  requestSyncNow();
  return updated;
}

export async function setCategoryArchived(id: string, isArchived: boolean): Promise<CategoryRecord | null> {
  const records = await getCategoryRecords({ includeArchived: true });
  const idx = records.findIndex((r) => r.id === id);
  if (idx < 0) return null;

  const updated: CategoryRecord = {
    ...records[idx],
    isArchived,
    updatedAt: new Date().toISOString(),
  };
  records[idx] = updated;
  await writeStored(records);
  pushCategory(updated).catch((err) => console.error('Category sync failed:', err));
  requestSyncNow();
  return updated;
}

/**
 * Move every reference from `sourceId` to `targetId` (transactions, budgets,
 * recurring rules, expense prompts), then archive the source. Text category
 * values are rewritten too so display fallbacks stay consistent.
 */
export async function mergeCategory(sourceId: string, targetId: string): Promise<void> {
  if (sourceId === targetId) return;
  const records = await getCategoryRecords({ includeArchived: true });
  const source = records.find((r) => r.id === sourceId);
  const target = records.find((r) => r.id === targetId);
  if (!source || !target) return;

  const sourceName = source.name.trim().toLowerCase();
  const targetName = target.name.trim();
  const nowIso = new Date().toISOString();
  let touched = false;

  // Transactions in every month bucket.
  const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith('data_'));
  for (const key of keys) {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) continue;
    const data = JSON.parse(raw) as { income: Transaction[]; expenses: Transaction[] };
    const fix = (tx: Transaction): Transaction => {
      const idMatch = tx.categoryId === sourceId;
      const textMatch = !tx.categoryId && (tx.category ?? '').trim().toLowerCase() === sourceName;
      if (!idMatch && !textMatch) return tx;
      touched = true;
      return { ...tx, categoryId: targetId, category: targetName, updatedAt: nowIso };
    };
    const next = { income: (data.income ?? []).map(fix), expenses: (data.expenses ?? []).map(fix) };
    if (touched) await AsyncStorage.setItem(key, JSON.stringify(next));
  }

  // Budgets.
  try {
    const raw = await AsyncStorage.getItem('budgets_v1');
    if (raw) {
      const budgets = JSON.parse(raw) as { id: string; categoryId?: string; updatedAt: string }[];
      let changed = false;
      const next = budgets.map((b) => {
        if (b.categoryId !== sourceId) return b;
        changed = true;
        return { ...b, categoryId: targetId, updatedAt: nowIso };
      });
      if (changed) {
        await AsyncStorage.setItem('budgets_v1', JSON.stringify(next));
        touched = true;
      }
    }
  } catch (error) {
    console.error('Error merging budget category:', error);
  }

  // Recurring transaction rules.
  try {
    const raw = await AsyncStorage.getItem('recurring_v1');
    if (raw) {
      const rules = JSON.parse(raw) as {
        categoryId?: string;
        category?: string;
        updatedAt: string;
      }[];
      let changed = false;
      const next = rules.map((rule) => {
        const idMatch = rule.categoryId === sourceId;
        const textMatch = !rule.categoryId && (rule.category ?? '').trim().toLowerCase() === sourceName;
        if (!idMatch && !textMatch) return rule;
        changed = true;
        return { ...rule, categoryId: targetId, category: targetName, updatedAt: nowIso };
      });
      if (changed) {
        await AsyncStorage.setItem('recurring_v1', JSON.stringify(next));
        touched = true;
      }
    }
  } catch (error) {
    console.error('Error merging recurring category:', error);
  }

  // Expense prompts store the category text only.
  try {
    const raw = await AsyncStorage.getItem('expense_prompts_v1');
    if (raw) {
      const prompts = JSON.parse(raw) as { category?: string; updatedAt: string }[];
      let changed = false;
      const next = prompts.map((p) => {
        if ((p.category ?? '').trim().toLowerCase() !== sourceName) return p;
        changed = true;
        return { ...p, category: targetName, updatedAt: nowIso };
      });
      if (changed) {
        await AsyncStorage.setItem('expense_prompts_v1', JSON.stringify(next));
        touched = true;
      }
    }
  } catch (error) {
    console.error('Error merging prompt category:', error);
  }

  await setCategoryArchived(sourceId, true);
  if (touched) requestSyncNow();
}
