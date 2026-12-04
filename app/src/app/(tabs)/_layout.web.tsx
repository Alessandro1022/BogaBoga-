// Web uses a classic bottom tab bar (the native tab bar is iOS/Android only).
import { Tabs } from 'expo-router';
import { type ColorValue, Text } from 'react-native';

import { Colors } from '@/constants/theme';

const glyph = (char: string) =>
  function TabGlyph({ color }: { color: ColorValue }) {
    return <Text style={{ color, fontSize: 18, lineHeight: 22 }}>{char}</Text>;
  };

const CreateIcon = glyph('✦');
const LibraryIcon = glyph('▶');
const AccountIcon = glyph('◉');

export default function TabsLayoutWeb() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: Colors.accent,
        tabBarInactiveTintColor: Colors.textMuted,
        tabBarStyle: { backgroundColor: Colors.background, borderTopColor: Colors.border },
        sceneStyle: { backgroundColor: Colors.background },
      }}>
      <Tabs.Screen name="index" options={{ title: 'Create', tabBarIcon: CreateIcon }} />
      <Tabs.Screen name="library" options={{ title: 'Library', tabBarIcon: LibraryIcon }} />
      <Tabs.Screen name="account" options={{ title: 'Account', tabBarIcon: AccountIcon }} />
    </Tabs>
  );
}
