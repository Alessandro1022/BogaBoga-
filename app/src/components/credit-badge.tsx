import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';

import { Colors, Radius, Spacing } from '@/constants/theme';
import { useData } from '@/providers/data-provider';

export function CreditBadge() {
  const { profile } = useData();
  const router = useRouter();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${profile?.credits ?? 0} credits. Buy more`}
      onPress={() => router.push('/store')}
      style={({ pressed }) => [styles.badge, pressed && { opacity: 0.7 }]}>
      <Text style={styles.text}>⚡ {profile?.credits ?? '–'}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  badge: {
    backgroundColor: Colors.accentSoft,
    borderRadius: Radius.pill,
    paddingHorizontal: Spacing.md,
    paddingVertical: 6,
  },
  text: { color: Colors.text, fontWeight: '700', fontSize: 15 },
});
