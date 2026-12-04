import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, hueFor, Radius, Spacing } from '@/constants/theme';
import { credits } from '@/lib/format';
import type { Preset } from '@/types/db';

import { Pill } from './ui';

export function PresetArt({ preset, style }: { preset: Preset; style?: object }) {
  if (preset.thumbnail_url) {
    return <Image source={{ uri: preset.thumbnail_url }} style={[styles.art, style]} contentFit="cover" transition={150} />;
  }
  return (
    <View style={[styles.art, styles.placeholder, { backgroundColor: hueFor(preset.id) }, style]}>
      <Text style={styles.placeholderText}>{preset.title.slice(0, 1)}</Text>
    </View>
  );
}

export function PresetCard({ preset, onPress }: { preset: Preset; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${preset.title}, ${credits(preset.credit_cost)}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}>
      <PresetArt preset={preset} />
      {preset.pro_only && (
        <View style={styles.proBadge}>
          <Pill label="PRO" color={Colors.pro} />
        </View>
      )}
      <View style={styles.meta}>
        <Text style={styles.title} numberOfLines={1}>
          {preset.title}
        </Text>
        <Text style={styles.cost}>
          {preset.mode === 'image' ? 'Photo → video' : 'Text → video'} · {credits(preset.credit_cost)}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    backgroundColor: Colors.surface,
    borderRadius: Radius.lg,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Colors.border,
  },
  art: { width: '100%', aspectRatio: 3 / 4 },
  placeholder: { alignItems: 'center', justifyContent: 'center' },
  placeholderText: { color: '#ffffffcc', fontSize: 56, fontWeight: '800' },
  proBadge: { position: 'absolute', top: Spacing.sm, right: Spacing.sm },
  meta: { padding: Spacing.md, gap: 2 },
  title: { color: Colors.text, fontSize: 16, fontWeight: '700' },
  cost: { color: Colors.textSecondary, fontSize: 13 },
});
