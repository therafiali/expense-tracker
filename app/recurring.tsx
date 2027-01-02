import { useCallback, useEffect, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
  DeviceEventEmitter,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ChevronLeft, Repeat, Plus } from "lucide-react-native";
import { useRouter } from "expo-router";
import { format, parseISO } from "date-fns";
import { useTheme } from "@/lib/theme";
import { RecurringTransaction } from "@/lib/types";
import {
  getRecurringRules,
  getNextOccurrence,
  setRecurringActive,
} from "@/lib/recurring";
import { CATEGORY_CHANGED_EVENT, getCategoryById } from "@/lib/categories";

const FREQUENCY_LABEL: Record<RecurringTransaction["frequency"], string> = {
  daily: "Every day",
  weekly: "Every week",
  monthly: "Every month",
  yearly: "Every year",
};

interface Row extends RecurringTransaction {
  categoryName?: string;
}

export default function RecurringScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([]);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    const rules = await getRecurringRules();
    const withNames: Row[] = await Promise.all(
      rules.map(async (rule) => {
        if (!rule.categoryId) return { ...rule, categoryName: rule.category };
        const record = await getCategoryById(rule.categoryId);
        return { ...rule, categoryName: record?.name ?? rule.category };
      }),
    );
    setRows(withNames);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(CATEGORY_CHANGED_EVENT, () => {
      void reload();
    });
    return () => sub.remove();
  }, [reload]);

  const toggle = async (rule: Row, value: boolean) => {
    setRows((prev) => prev.map((r) => (r.id === rule.id ? { ...r, isActive: value } : r)));
    await setRecurringActive(rule.id, value);
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={[styles.backBtn, { backgroundColor: colors.card }]}
        >
          <ChevronLeft size={20} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: colors.text }]}>Recurring</Text>
        <TouchableOpacity
          onPress={() => router.push("/add-recurring")}
          style={[styles.backBtn, { backgroundColor: colors.card }]}
        >
          <Plus size={20} color={colors.text} />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.hint, { color: colors.muted }]}>
          These post to your transactions automatically when they&apos;re due. Pause one to stop
          posting without losing its history.
        </Text>

        {loaded && rows.length === 0 ? (
          <View style={[styles.empty, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Repeat size={20} color={colors.muted} />
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              No recurring rules yet. Add subscriptions or regular income to post automatically.
            </Text>
            <TouchableOpacity
              onPress={() => router.push("/add-recurring")}
              style={[styles.emptyBtn, { backgroundColor: colors.primary }]}
            >
              <Text style={{ color: colors.primaryForeground, fontWeight: "800" }}>
                Add recurring rule
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {rows.map((rule) => {
          const next = getNextOccurrence(rule);
          return (
            <TouchableOpacity
              key={rule.id}
              activeOpacity={0.75}
              onPress={() => router.push({ pathname: "/add-recurring", params: { id: rule.id } })}
              style={[
                styles.row,
                { backgroundColor: colors.card, borderColor: colors.border, opacity: rule.isActive ? 1 : 0.6 },
              ]}
            >
              <View style={[styles.iconBg, { backgroundColor: colors.primaryMuted }]}>
                <Repeat size={16} color={colors.heading} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={1}>
                  {rule.note || rule.categoryName || (rule.type === "income" ? "Income" : "Expense")}
                </Text>
                <Text style={[styles.rowMeta, { color: colors.muted }]} numberOfLines={1}>
                  {FREQUENCY_LABEL[rule.frequency]}
                  {rule.categoryName && rule.note ? ` · ${rule.categoryName}` : ""} · next{" "}
                  {next ? format(parseISO(next), "d MMM") : "—"}
                </Text>
              </View>
              <Text style={[styles.amount, { color: rule.type === "income" ? colors.income : colors.expense }]}>
                {rule.type === "income" ? "+" : "-"}
                {rule.amount}
              </Text>
              <Switch value={rule.isActive} onValueChange={(v) => void toggle(rule, v)} />
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  backBtn: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 17, fontWeight: "800" },
  content: { padding: 16, paddingBottom: 40, gap: 10 },
  hint: { fontSize: 12, lineHeight: 17, marginBottom: 4 },
  empty: { borderRadius: 16, borderWidth: 1, padding: 20, alignItems: "center", gap: 10 },
  emptyText: { fontSize: 13, textAlign: "center", lineHeight: 18 },
  emptyBtn: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
  },
  iconBg: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  rowTitle: { fontSize: 14, fontWeight: "700" },
  rowMeta: { fontSize: 11, marginTop: 2 },
  amount: { fontSize: 14, fontWeight: "800" },
});
