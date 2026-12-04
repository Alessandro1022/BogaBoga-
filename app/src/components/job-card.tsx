import { Image } from 'expo-image';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, hueFor, Radius, Spacing } from '@/constants/theme';
import { useElapsed } from '@/hooks/use-elapsed';
import { useSignedUrl } from '@/hooks/use-signed-url';
import { formatElapsed, STATUS_LABEL, timeAgo } from '@/lib/format';
import type { JobListItem, Preset } from '@/types/db';

import { Pill } from './ui';

const STATUS_COLOR = {
  pending: Colors.warning,
  running: Colors.accent,
  succeeded: Colors.success,
  failed: Colors.danger,
} as const;

export function JobCard({
  job,
  preset,
  onPress,
  onLongPress,
}: {
  job: JobListItem;
  preset?: Preset;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const inFlight = job.status === 'pending' || job.status === 'running';
  const elapsed = useElapsed(job.created_at, inFlight);
  const thumb = useSignedUrl('inputs', job.input_purged_at ? null : job.input_image_path);
  const fallback = preset?.thumbnail_url ?? null;

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}>
      <View style={[styles.thumb, { backgroundColor: hueFor(job.preset_id) }]}>
        {(thumb ?? fallback) && (
          <Image source={{ uri: (thumb ?? fallback)! }} style={StyleSheet.absoluteFill} contentFit="cover" />
        )}
        {inFlight && (
          <View style={styles.overlay}>
            <ActivityIndicator color="#fff" />
          </View>
        )}
      </View>
      <View style={styles.meta}>
        <Text style={styles.title} numberOfLines={1}>
          {preset?.title ?? job.preset_id}
        </Text>
        {!!job.user_prompt && (
          <Text style={styles.prompt} numberOfLines={2}>
            {job.user_prompt}
          </Text>
        )}
        <View style={styles.footer}>
          <Pill label={STATUS_LABEL[job.status]} color={STATUS_COLOR[job.status]} />
          <Text style={styles.time}>{inFlight ? formatElapsed(elapsed) : timeAgo(job.created_at)}</Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    gap: Spacing.md,
    backgroundColor: Colors.surface,
    borderRadius: Radius.lg,
    padding: Spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Colors.border,
  },
  thumb: { width: 72, height: 96, borderRadius: Radius.md, overflow: 'hidden' },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#00000066',
    alignItems: 'center',
    justifyContent: 'center',
  },
  meta: { flex: 1, justifyContent: 'center', gap: 4 },
  title: { color: Colors.text, fontSize: 16, fontWeight: '700' },
  prompt: { color: Colors.textSecondary, fontSize: 13 },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
  time: { color: Colors.textMuted, fontSize: 12, fontVariant: ['tabular-nums'] },
});
