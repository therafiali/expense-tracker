import { getGoalById, getGoalDailyLog, getGoalProgressSummary, type GoalDailyLogEntry, type GoalProgressSummary } from "@/lib/goals";
import { useTheme } from "@/lib/theme";
import type { ThemeColors } from "@/lib/theme";
import { Goal } from "@/lib/types";
import { useLocalSearchParams, useRouter } from "expo-router";
import { X } from "lucide-react-native";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

const PERIOD_LABEL: Record<Goal["period"], string> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
};

function formatDateKey(dateKey: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(year, (month ?? 1) - 1, day ?? 1);
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export default function GoalDetailScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const { goalId } = useLocalSearchParams<{ goalId: string }>();
  const [loading, setLoading] = useState(true);
  const [goal, setGoal] = useState<Goal | null>(null);
  const [summary, setSummary] = useState<GoalProgressSummary | null>(null);
  const [log, setLog] = useState<GoalDailyLogEntry[]>([]);
  const [rangeDays, setRangeDays] = useState(30);

  const load = useCallback(async () => {
    if (!goalId) return;
    setLoading(true);
    const [nextGoal, nextSummary, nextLog] = await Promise.all([
      getGoalById(goalId),
      getGoalProgressSummary(goalId),
      getGoalDailyLog(goalId, rangeDays),
    ]);
    setGoal(nextGoal);
    setSummary(nextSummary);
    setLog(nextLog);
    setLoading(false);
  }, [goalId, rangeDays]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]}>
          {goal ? `${goal.emoji || "🎯"} ${goal.title}` : "Goal details"}
        </Text>
        <TouchableOpacity
          onPress={() => router.back()}
          style={[styles.closeBtn, { backgroundColor: colors.card2 }]}
        >
          <X size={18} color={colors.text} />
        </TouchableOpacity>
      </View>

      {loading && !goal ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          {goal ? (
            <Text style={[styles.subtitle, { color: colors.muted }]}>
              Target: {goal.targetCount} times per {PERIOD_LABEL[goal.period]}
            </Text>
          ) : null}

          {summary ? (
            <View
              style={[
                styles.summaryCard,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <View style={styles.summaryRow}>
                <SummaryStat
                  label="Today"
                  value={`${summary.todayDone}/${summary.todayTarget}`}
                  colors={colors}
                />
                <SummaryStat
                  label="This month"
                  value={`${summary.thisMonthDone} done · ${summary.thisMonthMissed} missed`}
                  colors={colors}
                />
              </View>
              <View style={styles.summaryRow}>
                <SummaryStat
                  label="This year"
                  value={`${summary.thisYearDone} done · ${summary.thisYearMissed} missed`}
                  colors={colors}
                />
                <SummaryStat
                  label="Lifetime"
                  value={`${summary.totalDone} done`}
                  colors={colors}
                />
              </View>
            </View>
          ) : null}

          <View style={styles.rangeRow}>
            {[30, 90, 365].map((days) => (
              <TouchableOpacity
                key={days}
                onPress={() => setRangeDays(days)}
                style={[
                  styles.rangeChip,
                  {
                    backgroundColor:
                      rangeDays === days ? colors.primaryMuted : colors.card2,
                    borderColor:
                      rangeDays === days ? colors.heading : colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.rangeChipText,
                    { color: rangeDays === days ? colors.heading : colors.muted },
                  ]}
                >
                  {days === 365 ? "This year" : `Last ${days} days`}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.sectionLabel, { color: colors.muted }]}>
            Daily log
          </Text>

          {log.length === 0 ? (
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              No history yet - log progress on the Goals tab to build this up.
            </Text>
          ) : (
            log.map((entry) => (
              <View
                key={entry.dateKey}
                style={[
                  styles.logRow,
                  { borderBottomColor: colors.border2 },
                ]}
              >
                <Text style={[styles.logDate, { color: colors.text }]}>
                  {formatDateKey(entry.dateKey)}
                  {entry.isToday ? " (today)" : ""}
                </Text>
                <View style={styles.logCounts}>
                  <Text style={[styles.logDone, { color: colors.primary }]}>
                    {entry.done}/{entry.target} done
                  </Text>
                  {entry.missed > 0 ? (
                    <Text style={[styles.logMissed, { color: colors.expense }]}>
                      {entry.missed} missed
                    </Text>
                  ) : null}
                </View>
              </View>
            ))
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function SummaryStat({
  label,
  value,
  colors,
}: {
  label: string;
  value: string;
  colors: ThemeColors;
}) {
  return (
    <View style={styles.summaryStat}>
      <Text style={[styles.summaryValue, { color: colors.text }]}>{value}</Text>
      <Text style={[styles.summaryLabel, { color: colors.muted }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 8,
  },
  title: { fontSize: 20, fontWeight: "800", flexShrink: 1 },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  content: { paddingHorizontal: 18, paddingBottom: 40 },
  subtitle: { fontSize: 13, marginBottom: 12 },
  summaryCard: {
    borderWidth: 1,
    borderRadius: 18,
    padding: 14,
    gap: 10,
    marginBottom: 16,
  },
  summaryRow: { flexDirection: "row", gap: 10 },
  summaryStat: { flex: 1 },
  summaryValue: { fontSize: 15, fontWeight: "800" },
  summaryLabel: { fontSize: 11, marginTop: 2 },
  rangeRow: { flexDirection: "row", gap: 8, marginBottom: 14 },
  rangeChip: {
    flex: 1,
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 8,
  },
  rangeChipText: { fontSize: 12, fontWeight: "700" },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.4,
    marginBottom: 8,
  },
  emptyText: { fontSize: 13 },
  logRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  logDate: { fontSize: 14, fontWeight: "600" },
  logCounts: { flexDirection: "row", gap: 10 },
  logDone: { fontSize: 13, fontWeight: "700" },
  logMissed: { fontSize: 13, fontWeight: "700" },
});
