import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  DeviceEventEmitter,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ChevronLeft, Plus, Tag } from "lucide-react-native";
import { useRouter } from "expo-router";
import { useTheme } from "@/lib/theme";
import { CategoryRecord } from "@/lib/types";
import {
  CATEGORY_CHANGED_EVENT,
  addCategoryRecord,
  getCategoryRecords,
  mergeCategory,
  renameCategory,
  setCategoryArchived,
} from "@/lib/categories";
import { colorForCategory, iconForCategory } from "@/components/category-icon";

const TYPES: CategoryRecord["type"][] = ["expense", "income", "both"];
const TYPE_LABEL: Record<CategoryRecord["type"], string> = {
  expense: "Expense",
  income: "Income",
  both: "Both",
};

export default function CategoriesScreen() {
  const { colors } = useTheme();
  const router = useRouter();

  const [records, setRecords] = useState<CategoryRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<CategoryRecord["type"]>("expense");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [mergingId, setMergingId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const list = await getCategoryRecords({ includeArchived: true });
    setRecords(list);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Refresh when any category change happens (own edits or a sync pull).
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(CATEGORY_CHANGED_EVENT, () => {
      void reload();
    });
    return () => sub.remove();
  }, [reload]);

  const active = records.filter((r) => !r.isArchived);
  const archived = records.filter((r) => r.isArchived);

  const handleAdd = async () => {
    const name = newName.trim();
    if (!name) return;
    const record = await addCategoryRecord({ name, type: newType });
    if (!record) {
      Alert.alert("Already exists", `“${name}” is already a category.`);
      return;
    }
    setNewName("");
    setAdding(false);
    await reload();
  };

  const handleRename = async (id: string) => {
    const name = editName.trim();
    if (!name) return;
    const updated = await renameCategory(id, name);
    if (!updated) {
      Alert.alert("Name taken", "Another category already uses that name.");
      return;
    }
    setEditingId(null);
    await reload();
  };

  const handleArchive = async (record: CategoryRecord) => {
    await setCategoryArchived(record.id, true);
    await reload();
  };

  const handleRestore = async (record: CategoryRecord) => {
    await setCategoryArchived(record.id, false);
    await reload();
  };

  const handleMerge = async (source: CategoryRecord, target: CategoryRecord) => {
    Alert.alert(
      "Merge categories",
      `Move every transaction from “${source.name}” into “${target.name}”, then archive “${source.name}”?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Merge",
          style: "destructive",
          onPress: async () => {
            await mergeCategory(source.id, target.id);
            setMergingId(null);
            await reload();
          },
        },
      ],
    );
  };

  const renderRow = (record: CategoryRecord, isArchivedSection: boolean) => {
    const Icon = iconForCategory(record.name);
    const color = colorForCategory(record.name);
    const isEditing = editingId === record.id;
    const isMerging = mergingId === record.id;
    const mergeTargets = active.filter((r) => r.id !== record.id);

    return (
      <View
        key={record.id}
        style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}
      >
        <View style={styles.rowMain}>
          <View style={[styles.iconBg, { backgroundColor: color + "15" }]}>
            <Icon size={16} color={color} />
          </View>
          {isEditing ? (
            <TextInput
              value={editName}
              onChangeText={setEditName}
              autoFocus
              placeholder="Name"
              placeholderTextColor={colors.placeholder}
              style={[
                styles.input,
                { flex: 1, backgroundColor: colors.card2, color: colors.text, borderColor: colors.border },
              ]}
              onSubmitEditing={() => void handleRename(record.id)}
            />
          ) : (
            <View style={styles.rowTextWrap}>
              <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
                {record.name}
              </Text>
              <Text style={[styles.rowMeta, { color: colors.muted }]}>
                {TYPE_LABEL[record.type]}
                {isArchivedSection ? " · archived" : ""}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.rowActions}>
          {isEditing ? (
            <>
              <TouchableOpacity
                onPress={() => void handleRename(record.id)}
                style={[styles.actionBtn, { backgroundColor: colors.primary }]}
              >
                <Text style={[styles.actionText, { color: colors.primaryForeground }]}>Save</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setEditingId(null)}
                style={[styles.actionBtn, { backgroundColor: colors.card2 }]}
              >
                <Text style={[styles.actionText, { color: colors.muted }]}>Cancel</Text>
              </TouchableOpacity>
            </>
          ) : isMerging ? (
            mergeTargets.length === 0 ? (
              <TouchableOpacity
                onPress={() => setMergingId(null)}
                style={[styles.actionBtn, { backgroundColor: colors.card2 }]}
              >
                <Text style={[styles.actionText, { color: colors.muted }]}>Close</Text>
              </TouchableOpacity>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {mergeTargets.map((target) => (
                  <TouchableOpacity
                    key={target.id}
                    onPress={() => void handleMerge(record, target)}
                    style={[styles.actionBtn, { backgroundColor: colors.card2, marginRight: 6 }]}
                  >
                    <Text style={[styles.actionText, { color: colors.text }]}>
                      → {target.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )
          ) : (
            <>
              {!isArchivedSection && (
                <TouchableOpacity
                  onPress={() => {
                    setEditingId(record.id);
                    setEditName(record.name);
                    setMergingId(null);
                  }}
                  style={[styles.actionBtn, { backgroundColor: colors.card2 }]}
                >
                  <Text style={[styles.actionText, { color: colors.text }]}>Rename</Text>
                </TouchableOpacity>
              )}
              {!isArchivedSection && (
                <TouchableOpacity
                  onPress={() => {
                    setMergingId(record.id);
                    setEditingId(null);
                  }}
                  style={[styles.actionBtn, { backgroundColor: colors.card2 }]}
                >
                  <Text style={[styles.actionText, { color: colors.text }]}>Merge</Text>
                </TouchableOpacity>
              )}
              {isArchivedSection ? (
                <TouchableOpacity
                  onPress={() => void handleRestore(record)}
                  style={[styles.actionBtn, { backgroundColor: colors.card2 }]}
                >
                  <Text style={[styles.actionText, { color: colors.text }]}>Restore</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  onPress={() => void handleArchive(record)}
                  style={[styles.actionBtn, { backgroundColor: colors.card2 }]}
                >
                  <Text style={[styles.actionText, { color: "#EF4444" }]}>Archive</Text>
                </TouchableOpacity>
              )}
            </>
          )}
        </View>
      </View>
    );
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
          <Text style={[styles.headerTitle, { color: colors.text }]}>Categories</Text>
          <View style={{ width: 36 }} />
        </View>

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={[styles.hint, { color: colors.muted }]}>
            Categories are used when logging transactions. Archiving hides one without deleting
            history; merging moves everything into another category.
          </Text>

          {adding ? (
            <View style={[styles.addCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <TextInput
                value={newName}
                onChangeText={setNewName}
                autoFocus
                placeholder="Category name"
                placeholderTextColor={colors.placeholder}
                style={[
                  styles.input,
                  { backgroundColor: colors.card2, color: colors.text, borderColor: colors.border },
                ]}
                onSubmitEditing={() => void handleAdd()}
              />
              <View style={styles.segmentRow}>
                {TYPES.map((t) => (
                  <TouchableOpacity
                    key={t}
                    onPress={() => setNewType(t)}
                    style={[
                      styles.segmentBtn,
                      {
                        backgroundColor: newType === t ? colors.primary : colors.card2,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: newType === t ? colors.primaryForeground : colors.text,
                        fontWeight: "700",
                        fontSize: 12,
                      }}
                    >
                      {TYPE_LABEL[t]}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.addActions}>
                <TouchableOpacity
                  onPress={() => void handleAdd()}
                  disabled={!newName.trim()}
                  style={[
                    styles.saveBtn,
                    {
                      backgroundColor: newName.trim() ? colors.primary : colors.card3,
                      flex: 1,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: newName.trim() ? colors.primaryForeground : colors.muted,
                      fontWeight: "800",
                    }}
                  >
                    Add
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => {
                    setAdding(false);
                    setNewName("");
                  }}
                  style={[styles.saveBtn, { backgroundColor: colors.card2, flex: 1 }]}
                >
                  <Text style={{ color: colors.muted, fontWeight: "700" }}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <TouchableOpacity
              onPress={() => setAdding(true)}
              style={[styles.addBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
            >
              <Plus size={16} color={colors.text} />
              <Text style={[styles.addBtnText, { color: colors.text }]}>Add category</Text>
            </TouchableOpacity>
          )}

          {loaded && active.length === 0 && !adding ? (
            <View style={[styles.empty, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Tag size={20} color={colors.muted} />
              <Text style={[styles.emptyText, { color: colors.muted }]}>
                No categories yet — add one above.
              </Text>
            </View>
          ) : null}

          {active.map((record) => renderRow(record, false))}

          {archived.length > 0 ? (
            <Text style={[styles.sectionLabel, { color: colors.muted }]}>Archived</Text>
          ) : null}
          {archived.map((record) => renderRow(record, true))}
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
  content: { padding: 16, paddingBottom: 40, gap: 10 },
  hint: { fontSize: 12, lineHeight: 17, marginBottom: 4 },
  addCard: { borderRadius: 16, borderWidth: 1, padding: 12, gap: 10 },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    paddingVertical: 12,
  },
  addBtnText: { fontWeight: "700", fontSize: 14 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  segmentRow: { flexDirection: "row", gap: 8 },
  segmentBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 8,
  },
  addActions: { flexDirection: "row", gap: 8 },
  saveBtn: {
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  row: { borderRadius: 16, borderWidth: 1, padding: 12, gap: 10 },
  rowMain: { flexDirection: "row", alignItems: "center", gap: 10 },
  iconBg: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  rowTextWrap: { flex: 1 },
  rowName: { fontSize: 15, fontWeight: "700" },
  rowMeta: { fontSize: 11, marginTop: 2 },
  rowActions: { flexDirection: "row", gap: 6, flexWrap: "wrap", alignItems: "center" },
  actionBtn: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7 },
  actionText: { fontSize: 12, fontWeight: "700" },
  sectionLabel: { fontSize: 12, fontWeight: "700", marginTop: 10, textTransform: "uppercase" },
  empty: { borderRadius: 16, borderWidth: 1, padding: 20, alignItems: "center", gap: 8 },
  emptyText: { fontSize: 13 },
});
