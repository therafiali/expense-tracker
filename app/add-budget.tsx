import { useCallback, useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ChevronLeft } from "lucide-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useTheme } from "@/lib/theme";
import { Budget } from "@/lib/types";
import { archiveBudget, getBudgetById, restoreBudget, upsertBudget } from "@/lib/budgets";
import { ensureCategoryForName, getCategoryRecords } from "@/lib/categories";
import { colorForCategory, iconForCategory } from "@/components/category-icon";

const PERIODS: Budget["period"][] = ["weekly", "monthly"];

interface PickerItem {
  id: string; // name (picker convention)
  label: string;
}

export default function AddBudgetScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const isEdit = typeof id === "string" && id.length > 0;

  const [items, setItems] = useState<PickerItem[]>([]);
  const [selected, setSelected] = useState<string>(""); // '' = overall
  const [period, setPeriod] = useState<Budget["period"]>("monthly");
  const [limit, setLimit] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void getCategoryRecords().then((records) => {
      setItems(records.map((r) => ({ id: r.name, label: r.name })));
    });
  }, []);

  useEffect(() => {
    if (!isEdit || !id) return;
    void getBudgetById(id).then(async (budget) => {
      if (!budget) return;
      setPeriod(budget.period);
      setLimit(String(budget.limitAmount));
      setIsActive(budget.isActive);
      if (budget.categoryId) {
        const { getCategoryById } = await import("@/lib/categories");
        const record = await getCategoryById(budget.categoryId);
        setSelected(record?.name ?? "");
      } else {
        setSelected("");
      }
    });
  }, [id, isEdit]);

  const limitValue = parseFloat(limit);
  const canSave = Number.isFinite(limitValue) && limitValue >= 0 && !saving;

  const onSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const categoryId = selected ? await ensureCategoryForName(selected) : undefined;
      await upsertBudget({
        id: isEdit ? id : undefined,
        categoryId,
        period,
        limitAmount: limitValue,
        isActive,
      });
      router.back();
    } finally {
      setSaving(false);
    }
  };

  const onArchiveToggle = useCallback(async () => {
    if (!isEdit || !id) return;
    if (isActive) await archiveBudget(id);
    else await restoreBudget(id);
    setIsActive(!isActive);
  }, [id, isActive, isEdit]);

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={{ flex: 1 }}
      >
        <View style={styles.header}>
          <TouchableOpacity
            onPress={() => router.back()}
            style={[styles.backBtn, { backgroundColor: colors.card }]}
          >
            <ChevronLeft size={20} color={colors.text} />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { color: colors.text }]}>
            {isEdit ? "Edit Budget" : "New Budget"}
          </Text>
          <View style={{ width: 36 }} />
        </View>

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View
            style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <Text style={[styles.label, { color: colors.text }]}>Limit</Text>
            <TextInput
              value={limit}
              onChangeText={setLimit}
              keyboardType="decimal-pad"
              placeholder="500"
              placeholderTextColor={colors.placeholder}
              style={[
                styles.input,
                { backgroundColor: colors.card2, color: colors.text, borderColor: colors.border },
              ]}
            />

            <Text style={[styles.label, { color: colors.text }]}>Period</Text>
            <View style={styles.segmentRow}>
              {PERIODS.map((p) => (
                <TouchableOpacity
                  key={p}
                  onPress={() => setPeriod(p)}
                  style={[
                    styles.segmentBtn,
                    {
                      backgroundColor: period === p ? colors.primary : colors.card2,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: period === p ? colors.primaryForeground : colors.text,
                      fontWeight: "700",
                    }}
                  >
                    {p[0].toUpperCase() + p.slice(1)}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.label, { color: colors.text }]}>Category</Text>
            <Text style={[styles.helper, { color: colors.muted }]}>
              Leave unselected for an overall budget across all expenses.
            </Text>
            <View style={styles.chipGrid}>
              <TouchableOpacity
                onPress={() => setSelected("")}
                style={[
                  styles.chip,
                  {
                    backgroundColor: colors.card2,
                    borderColor: selected === "" ? colors.primary : colors.border,
                    borderWidth: selected === "" ? 1.5 : 1,
                  },
                ]}
              >
                <Text
                  style={{
                    color: selected === "" ? colors.primary : colors.text,
                    fontWeight: selected === "" ? "800" : "600",
                    fontSize: 13,
                  }}
                >
                  Overall
                </Text>
              </TouchableOpacity>
              {items.map((item) => {
                const active = selected === item.id;
                const Icon = iconForCategory(item.label);
                const color = colorForCategory(item.label);
                return (
                  <TouchableOpacity
                    key={item.id}
                    onPress={() => setSelected(item.id)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: colors.card2,
                        borderColor: active ? color : colors.border,
                        borderWidth: active ? 1.5 : 1,
                      },
                    ]}
                  >
                    <Icon size={13} color={active ? color : colors.muted} />
                    <Text
                      style={{
                        color: active ? color : colors.text,
                        fontWeight: active ? "800" : "600",
                        fontSize: 13,
                      }}
                      numberOfLines={1}
                    >
                      {item.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.helper, { color: colors.muted, marginTop: 14 }]}>
              Budgets are soft limits — you&apos;ll see a warning as you approach the limit, but
              transactions are never blocked.
            </Text>

            {isEdit ? (
              <View style={styles.switchRow}>
                <Text style={[styles.label, { color: colors.text, marginBottom: 0 }]}>
                  Budget active
                </Text>
                <Switch value={isActive} onValueChange={() => void onArchiveToggle()} />
              </View>
            ) : null}
          </View>

          <TouchableOpacity
            disabled={!canSave}
            onPress={() => void onSave()}
            style={[
              styles.saveBtn,
              { backgroundColor: canSave ? colors.primary : colors.card3 },
            ]}
          >
            <Text
              style={{
                color: canSave ? colors.primaryForeground : colors.muted,
                fontWeight: "800",
                fontSize: 16,
              }}
            >
              {saving ? "Saving..." : isEdit ? "Update Budget" : "Create Budget"}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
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
  content: { padding: 16, paddingBottom: 40 },
  card: { borderRadius: 20, borderWidth: 1, padding: 14 },
  label: { fontSize: 13, fontWeight: "700", marginBottom: 8, marginTop: 10 },
  helper: { fontSize: 12, marginBottom: 8 },
  input: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 11, fontSize: 15 },
  segmentRow: { flexDirection: "row", gap: 8 },
  segmentBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
  },
  chipGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  switchRow: {
    marginTop: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  saveBtn: {
    marginTop: 16,
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
  },
});
