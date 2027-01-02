import { useEffect, useState } from "react";
import {
  Alert,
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
import { format, parseISO } from "date-fns";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useTheme } from "@/lib/theme";
import { RecurringFrequency, RecurringTransaction } from "@/lib/types";
import {
  deleteRecurring,
  getRecurringById,
  setRecurringActive,
  upsertRecurring,
} from "@/lib/recurring";
import { ensureCategoryForName, getCategoryRecords } from "@/lib/categories";
import { colorForCategory, iconForCategory } from "@/components/category-icon";
import { DayCalendarModal } from "@/components/day-calendar-modal";

const FREQUENCIES: { id: RecurringFrequency; title: string; subtitle: string }[] = [
  { id: "daily", title: "Daily", subtitle: "Every day" },
  { id: "weekly", title: "Weekly", subtitle: "Same weekday each week" },
  { id: "monthly", title: "Monthly", subtitle: "Same day each month" },
  { id: "yearly", title: "Yearly", subtitle: "Same date each year" },
];

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dateKeyOf(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

export default function AddRecurringScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const isEdit = typeof id === "string" && id.length > 0;

  const [type, setType] = useState<RecurringTransaction["type"]>("expense");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [categories, setCategories] = useState<{ id: string; label: string }[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [frequency, setFrequency] = useState<RecurringFrequency>("monthly");
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [weekday, setWeekday] = useState(() => new Date().getDay());
  const [startDate, setStartDate] = useState(() => dateKeyOf(new Date()));
  const [hasEndDate, setHasEndDate] = useState(false);
  const [endDate, setEndDate] = useState(() => dateKeyOf(new Date()));
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(!isEdit);

  const [showStartPicker, setShowStartPicker] = useState(false);
  const [showEndPicker, setShowEndPicker] = useState(false);

  useEffect(() => {
    void getCategoryRecords().then((records) => {
      setCategories(records.map((r) => ({ id: r.name, label: r.name })));
    });
  }, []);

  useEffect(() => {
    if (!isEdit || !id) return;
    void (async () => {
      const rule = await getRecurringById(id);
      if (!rule) {
        setLoaded(true);
        return;
      }
      setType(rule.type);
      setAmount(String(rule.amount));
      setNote(rule.note ?? "");
      setFrequency(rule.frequency);
      if (rule.dayOfMonth) setDayOfMonth(rule.dayOfMonth);
      if (rule.weekday != null) setWeekday(rule.weekday);
      setStartDate(rule.startDate);
      if (rule.endDate) {
        setHasEndDate(true);
        setEndDate(rule.endDate);
      }
      setIsActive(rule.isActive);
      if (rule.categoryId) {
        const { getCategoryById } = await import("@/lib/categories");
        const record = await getCategoryById(rule.categoryId);
        setSelectedCategory(record?.name ?? rule.category ?? null);
      } else {
        setSelectedCategory(rule.category ?? null);
      }
      setLoaded(true);
    })();
  }, [id, isEdit]);

  const parsedAmount = parseFloat(amount);
  const canSave = loaded && Number.isFinite(parsedAmount) && parsedAmount > 0 && !saving;

  const onSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      let categoryId: string | undefined;
      let categoryName: string | undefined;
      if (type === "expense" && selectedCategory) {
        categoryId = await ensureCategoryForName(selectedCategory);
        categoryName = selectedCategory;
      }
      await upsertRecurring({
        id: isEdit ? id : undefined,
        amount: parsedAmount,
        type,
        categoryId,
        category: categoryName,
        note: note.trim() || undefined,
        frequency,
        dayOfMonth: frequency === "monthly" || frequency === "yearly" ? dayOfMonth : undefined,
        weekday: frequency === "weekly" ? weekday : undefined,
        startDate,
        endDate: hasEndDate ? endDate : undefined,
        isActive,
      });
      router.back();
    } finally {
      setSaving(false);
    }
  };

  const onDelete = () => {
    if (!isEdit || !id) return;
    Alert.alert("Delete recurring rule?", "Future occurrences will stop. Already-posted transactions stay.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          await deleteRecurring(id);
          router.back();
        },
      },
    ]);
  };

  const togglePause = async (value: boolean) => {
    setIsActive(value);
    if (isEdit && id) await setRecurringActive(id, value);
  };

  const bumpDay = (delta: number) => {
    setDayOfMonth((d) => Math.min(31, Math.max(1, d + delta)));
  };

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
            {isEdit ? "Edit Recurring" : "New Recurring"}
          </Text>
          <View style={{ width: 36 }} />
        </View>

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            {/* Type */}
            <View style={styles.segmentRow}>
              {(["expense", "income"] as const).map((t) => (
                <TouchableOpacity
                  key={t}
                  onPress={() => setType(t)}
                  style={[
                    styles.segmentBtn,
                    {
                      backgroundColor: type === t ? colors.primary : colors.card2,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: type === t ? colors.primaryForeground : colors.text,
                      fontWeight: "700",
                    }}
                  >
                    {t[0].toUpperCase() + t.slice(1)}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.label, { color: colors.text }]}>Amount</Text>
            <TextInput
              value={amount}
              onChangeText={setAmount}
              keyboardType="decimal-pad"
              placeholder="12.99"
              placeholderTextColor={colors.placeholder}
              style={[styles.input, { backgroundColor: colors.card2, color: colors.text, borderColor: colors.border }]}
            />

            <Text style={[styles.label, { color: colors.text }]}>Note</Text>
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder="Netflix subscription"
              placeholderTextColor={colors.placeholder}
              style={[styles.input, { backgroundColor: colors.card2, color: colors.text, borderColor: colors.border }]}
            />

            {type === "expense" ? (
              <>
                <Text style={[styles.label, { color: colors.text }]}>Category</Text>
                <View style={styles.chipGrid}>
                  {categories.map((item) => {
                    const active = selectedCategory === item.label;
                    const Icon = iconForCategory(item.label);
                    const color = colorForCategory(item.label);
                    return (
                      <TouchableOpacity
                        key={item.id}
                        onPress={() => setSelectedCategory(active ? null : item.label)}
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
              </>
            ) : null}

            {/* Frequency */}
            <Text style={[styles.label, { color: colors.text }]}>Repeats</Text>
            <View style={styles.freqGrid}>
              {FREQUENCIES.map((f) => {
                const active = frequency === f.id;
                return (
                  <TouchableOpacity
                    key={f.id}
                    onPress={() => setFrequency(f.id)}
                    style={[
                      styles.freqCard,
                      {
                        backgroundColor: active ? colors.primaryMuted : colors.card2,
                        borderColor: active ? colors.primary : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: active ? colors.heading : colors.text,
                        fontWeight: "800",
                        fontSize: 13,
                      }}
                    >
                      {f.title}
                    </Text>
                    <Text style={{ color: colors.muted, fontSize: 10, marginTop: 2 }}>
                      {f.subtitle}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {frequency === "weekly" ? (
              <>
                <Text style={[styles.label, { color: colors.text }]}>Weekday</Text>
                <View style={styles.weekRow}>
                  {WEEKDAYS.map((day, index) => {
                    const active = weekday === index;
                    return (
                      <TouchableOpacity
                        key={day}
                        onPress={() => setWeekday(index)}
                        style={[
                          styles.weekBtn,
                          {
                            backgroundColor: active ? colors.primary : colors.card2,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? colors.primaryForeground : colors.text,
                            fontWeight: "700",
                            fontSize: 11,
                          }}
                        >
                          {day}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </>
            ) : null}

            {frequency === "monthly" || frequency === "yearly" ? (
              <>
                <Text style={[styles.label, { color: colors.text }]}>Day of month</Text>
                <View style={styles.dayRow}>
                  <TouchableOpacity
                    onPress={() => bumpDay(-1)}
                    style={[styles.stepBtn, { backgroundColor: colors.card2, borderColor: colors.border }]}
                  >
                    <Text style={[styles.stepText, { color: colors.text }]}>-</Text>
                  </TouchableOpacity>
                  <Text style={[styles.dayValue, { color: colors.text }]}>{dayOfMonth}</Text>
                  <TouchableOpacity
                    onPress={() => bumpDay(1)}
                    style={[styles.stepBtn, { backgroundColor: colors.card2, borderColor: colors.border }]}
                  >
                    <Text style={[styles.stepText, { color: colors.text }]}>+</Text>
                  </TouchableOpacity>
                </View>
                <Text style={[styles.helper, { color: colors.muted }]}>
                  Clamped to shorter months (e.g. 31 → 28 in February).
                </Text>
              </>
            ) : null}

            {/* Start / end dates */}
            <Text style={[styles.label, { color: colors.text }]}>Starts on</Text>
            <TouchableOpacity
              onPress={() => setShowStartPicker(true)}
              style={[styles.dateBtn, { backgroundColor: colors.card2, borderColor: colors.border }]}
            >
              <Text style={{ color: colors.text, fontWeight: "600" }}>
                {format(parseISO(startDate), "EEE, d MMM yyyy")}
              </Text>
            </TouchableOpacity>

            <View style={styles.switchRow}>
              <Text style={[styles.label, { color: colors.text, marginBottom: 0 }]}>
                Has an end date
              </Text>
              <Switch value={hasEndDate} onValueChange={setHasEndDate} />
            </View>
            {hasEndDate ? (
              <>
                <TouchableOpacity
                  onPress={() => setShowEndPicker(true)}
                  style={[styles.dateBtn, { backgroundColor: colors.card2, borderColor: colors.border }]}
                >
                  <Text style={{ color: colors.text, fontWeight: "600" }}>
                    {format(parseISO(endDate), "EEE, d MMM yyyy")}
                  </Text>
                </TouchableOpacity>
                {endDate < startDate ? (
                  <Text style={[styles.helper, { color: "#EF4444" }]}>
                    End date is before the start date.
                  </Text>
                ) : null}
              </>
            ) : null}

            {isEdit ? (
              <View style={styles.switchRow}>
                <Text style={[styles.label, { color: colors.text, marginBottom: 0 }]}>
                  Rule active (auto-posts)
                </Text>
                <Switch value={isActive} onValueChange={(v) => void togglePause(v)} />
              </View>
            ) : null}
          </View>

          <Text style={[styles.helper, { color: colors.muted, marginTop: 12 }]}>
            Due occurrences post to your transactions automatically each day — you don&apos;t need
            to enter them yourself.
          </Text>

          <TouchableOpacity
            disabled={!canSave}
            onPress={() => void onSave()}
            style={[styles.saveBtn, { backgroundColor: canSave ? colors.primary : colors.card3 }]}
          >
            <Text
              style={{
                color: canSave ? colors.primaryForeground : colors.muted,
                fontWeight: "800",
                fontSize: 16,
              }}
            >
              {saving ? "Saving..." : isEdit ? "Update Rule" : "Create Rule"}
            </Text>
          </TouchableOpacity>

          {isEdit ? (
            <TouchableOpacity
              onPress={onDelete}
              style={[styles.deleteBtn, { borderColor: "#EF4444" }]}
            >
              <Text style={{ color: "#EF4444", fontWeight: "700" }}>Delete Rule</Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      <DayCalendarModal
        visible={showStartPicker}
        value={parseISO(startDate)}
        onClose={() => setShowStartPicker(false)}
        onSelect={(day) => {
          setStartDate(dateKeyOf(day));
          setShowStartPicker(false);
        }}
      />
      <DayCalendarModal
        visible={showEndPicker}
        value={parseISO(endDate)}
        onClose={() => setShowEndPicker(false)}
        onSelect={(day) => {
          setEndDate(dateKeyOf(day));
          setShowEndPicker(false);
        }}
      />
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
  label: { fontSize: 13, fontWeight: "700", marginBottom: 8, marginTop: 12 },
  helper: { fontSize: 12, marginTop: 4 },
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
  freqGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  freqCard: {
    width: "47.5%",
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  weekRow: { flexDirection: "row", gap: 6 },
  weekBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 9,
  },
  dayRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  stepBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stepText: { fontSize: 18, fontWeight: "800" },
  dayValue: { fontSize: 22, fontWeight: "800", minWidth: 40, textAlign: "center" },
  dateBtn: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    alignItems: "center",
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
  deleteBtn: {
    marginTop: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 13,
    alignItems: "center",
    justifyContent: "center",
  },
});
