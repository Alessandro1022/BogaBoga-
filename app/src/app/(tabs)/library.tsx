import { useRouter } from 'expo-router';
import { useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CreditBadge } from '@/components/credit-badge';
import { JobCard } from '@/components/job-card';
import { Button, EmptyState, Title } from '@/components/ui';
import { Colors, Spacing } from '@/constants/theme';
import { confirmAction, notify } from '@/lib/dialog';
import { deleteJob } from '@/lib/jobs';
import { useData } from '@/providers/data-provider';
import type { JobListItem } from '@/types/db';

export default function LibraryScreen() {
  const { jobs, loading, refresh, presetById, removeJob } = useData();
  const router = useRouter();
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };

  const confirmDelete = async (job: JobListItem) => {
    if (job.status === 'pending' || job.status === 'running') return;
    const confirmed = await confirmAction({
      title: 'Delete video?',
      message: 'This removes it from your library.',
      confirmText: 'Delete',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await deleteJob(job);
      removeJob(job.id);
    } catch (err) {
      notify('Could not delete', err instanceof Error ? err.message : 'Try again.');
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Title>Library</Title>
        <CreditBadge />
      </View>
      <FlatList
        data={jobs}
        keyExtractor={(j) => j.id}
        contentContainerStyle={styles.list}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.text} />}
        renderItem={({ item }) => (
          <JobCard
            job={item}
            preset={presetById(item.preset_id)}
            onPress={() => router.push(`/job/${item.id}`)}
            onLongPress={() => void confirmDelete(item)}
          />
        )}
        ListEmptyComponent={
          loading ? undefined : (
            <EmptyState
              title="No videos yet"
              body="Pick a preset and your first clip shows up here."
              action={<Button title="Create a video" onPress={() => router.navigate('/')} />}
            />
          )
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
  list: { paddingHorizontal: Spacing.lg, paddingBottom: 120, gap: Spacing.md },
});
