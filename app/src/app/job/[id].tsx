import { useLocalSearchParams, useRouter } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Body, Button, Card, EmptyState, Title } from '@/components/ui';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useElapsed } from '@/hooks/use-elapsed';
import { useSignedUrl } from '@/hooks/use-signed-url';
import { confirmAction, notify } from '@/lib/dialog';
import { credits, formatElapsed, friendlyJobError } from '@/lib/format';
import { deleteJob } from '@/lib/jobs';
import { saveVideoToPhotos, shareVideo } from '@/lib/media';
import { useData } from '@/providers/data-provider';

export default function JobScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { jobs, presetById, refresh, removeJob } = useData();
  const router = useRouter();
  const job = jobs.find((j) => j.id === id);
  const [busy, setBusy] = useState<'save' | 'share' | 'delete' | null>(null);

  // deep link / cold start: the job may not be in the list yet
  useEffect(() => {
    if (!job) void refresh();
  }, [job, refresh]);

  const inFlight = job?.status === 'pending' || job?.status === 'running';
  const elapsed = useElapsed(job?.created_at, inFlight);

  if (!job) {
    return (
      <View style={styles.centerFill}>
        <ActivityIndicator color={Colors.text} />
      </View>
    );
  }

  const preset = presetById(job.preset_id);

  const run = async (kind: 'save' | 'share', fn: () => Promise<void>, done?: string) => {
    setBusy(kind);
    try {
      await fn();
      if (done) notify(done);
    } catch (err) {
      notify('Something went wrong', err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const confirmDelete = async () => {
    const confirmed = await confirmAction({
      title: 'Delete video?',
      message: 'This removes it from your library.',
      confirmText: 'Delete',
      destructive: true,
    });
    if (!confirmed) return;
    setBusy('delete');
    try {
      await deleteJob(job);
      removeJob(job.id);
      router.back();
    } catch (err) {
      notify('Could not delete', err instanceof Error ? err.message : 'Try again.');
      setBusy(null);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      {job.status === 'succeeded' && job.output_path ? (
        <>
          <Player path={job.output_path} />
          <View style={styles.actions}>
            <Button
              title={Platform.OS === 'web' ? 'Download' : 'Save to Photos'}
              style={styles.flex}
              loading={busy === 'save'}
              onPress={() =>
                run(
                  'save',
                  () => saveVideoToPhotos(job.output_path!),
                  Platform.OS === 'web' ? undefined : 'Saved to Photos',
                )
              }
            />
            <Button
              title="Share"
              variant="secondary"
              style={styles.flex}
              loading={busy === 'share'}
              onPress={() => run('share', () => shareVideo(job.output_path!))}
            />
          </View>
        </>
      ) : inFlight ? (
        <Card style={styles.statusCard}>
          <ActivityIndicator size="large" color={Colors.accent} />
          <Title style={styles.center}>{job.status === 'pending' ? 'Starting…' : 'Generating your video'}</Title>
          <Text style={styles.timer}>{formatElapsed(elapsed)}</Text>
          <Body muted style={styles.center}>
            Usually 1–3 minutes. You can leave this screen – it keeps working and shows up in your library.
          </Body>
        </Card>
      ) : (
        <Card style={styles.statusCard}>
          <EmptyState
            title="This one didn't work"
            body={`${friendlyJobError(job.error)} Your ${credits(job.credit_cost)} were refunded.`}
          />
        </Card>
      )}

      <Card>
        <Body muted>Preset</Body>
        <Body>{preset?.title ?? job.preset_id}</Body>
        {!!job.user_prompt && (
          <>
            <Body muted style={styles.topGap}>
              Prompt
            </Body>
            <Body>{job.user_prompt}</Body>
          </>
        )}
      </Card>

      <Button
        title="Make another"
        variant="secondary"
        onPress={() => router.replace(`/create/${job.preset_id}`)}
      />
      {!inFlight && (
        <Button title="Delete" variant="danger" loading={busy === 'delete'} onPress={() => void confirmDelete()} />
      )}
    </ScrollView>
  );
}

function Player({ path }: { path: string }) {
  const url = useSignedUrl('videos', path);
  if (!url) {
    return (
      <View style={[styles.video, styles.centerFill]}>
        <ActivityIndicator color={Colors.text} />
      </View>
    );
  }
  return <LoadedPlayer url={url} />;
}

function LoadedPlayer({ url }: { url: string }) {
  const player = useVideoPlayer(url, (p) => {
    p.loop = true;
    p.play();
  });
  return (
    <VideoView
      player={player}
      style={styles.video}
      contentFit="contain"
      nativeControls
      fullscreenOptions={{ enable: true }}
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { padding: Spacing.lg, gap: Spacing.md, paddingBottom: Spacing.xxl * 2 },
  centerFill: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.background },
  video: { width: '100%', aspectRatio: 9 / 16, borderRadius: Radius.lg, backgroundColor: '#000', overflow: 'hidden' },
  actions: { flexDirection: 'row', gap: Spacing.md },
  statusCard: { alignItems: 'center', paddingVertical: Spacing.xxl, gap: Spacing.md },
  center: { textAlign: 'center' },
  timer: { color: Colors.textSecondary, fontSize: 28, fontVariant: ['tabular-nums'] },
  topGap: { marginTop: Spacing.sm },
});
