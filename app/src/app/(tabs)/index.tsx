import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CreditBadge } from '@/components/credit-badge';
import { PresetCard } from '@/components/preset-card';
import { EmptyState, Title } from '@/components/ui';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useData } from '@/providers/data-provider';

const ALL = 'all';

export default function ExploreScreen() {
  const { presets, loading, refresh } = useData();
  const router = useRouter();
  const [category, setCategory] = useState<string>(ALL);
  const [refreshing, setRefreshing] = useState(false);

  const categories = useMemo(() => [ALL, ...new Set(presets.map((p) => p.category))], [presets]);
  const visible = category === ALL ? presets : presets.filter((p) => p.category === category);

  const onRefresh = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Title>Create</Title>
        <CreditBadge />
      </View>

      {categories.length > 2 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {categories.map((c) => (
            <Pressable
              key={c}
              onPress={() => setCategory(c)}
              style={[styles.chip, c === category && styles.chipActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: c === category }}>
              <Text style={[styles.chipText, c === category && styles.chipTextActive]}>
                {c === ALL ? 'All' : c[0].toUpperCase() + c.slice(1)}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      <FlatList
        data={visible}
        keyExtractor={(p) => p.id}
        numColumns={2}
        columnWrapperStyle={styles.column}
        contentContainerStyle={styles.list}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.text} />}
        renderItem={({ item }) => (
          <View style={styles.cell}>
            <PresetCard preset={item} onPress={() => router.push(`/create/${item.id}`)} />
          </View>
        )}
        ListEmptyComponent={
          loading ? undefined : <EmptyState title="No presets yet" body="Add presets in the Supabase table editor." />
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
    paddingBottom: Spacing.md,
  },
  chips: { paddingHorizontal: Spacing.lg, gap: Spacing.sm, paddingBottom: Spacing.md },
  chip: {
    paddingHorizontal: Spacing.md,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  chipActive: { backgroundColor: Colors.accentSoft, borderColor: Colors.accent },
  chipText: { color: Colors.textSecondary, fontWeight: '600' },
  chipTextActive: { color: Colors.text },
  list: { paddingHorizontal: Spacing.lg, paddingBottom: 120, gap: Spacing.md },
  column: { gap: Spacing.md },
  cell: { flex: 1, maxWidth: '50%' },
});
