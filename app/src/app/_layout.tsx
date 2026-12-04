import { DarkTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { type PropsWithChildren, useEffect } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { Colors } from '@/constants/theme';
import { isSupabaseConfigured } from '@/lib/env';
import { AuthProvider, useAuth } from '@/providers/auth-provider';
import { DataProvider } from '@/providers/data-provider';

void SplashScreen.preventAutoHideAsync();

const theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: Colors.accent,
    background: Colors.background,
    card: Colors.background,
    text: Colors.text,
    border: Colors.border,
  },
};

export default function RootLayout() {
  return (
    <AuthProvider>
      <ThemeProvider value={theme}>
        <StatusBar style="light" />
        <RootNavigator />
      </ThemeProvider>
    </AuthProvider>
  );
}

function RootNavigator() {
  const { session, loading } = useAuth();

  useEffect(() => {
    if (!loading) void SplashScreen.hideAsync();
  }, [loading]);

  if (!isSupabaseConfigured) return <MissingConfig />;
  if (loading) return null;

  const signedIn = session !== null;

  return (
    <DataProvider>
      <WebFrame>
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: Colors.background },
            headerTintColor: Colors.text,
            headerShadowVisible: false,
            contentStyle: { backgroundColor: Colors.background },
          }}>
          <Stack.Protected guard={signedIn}>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="create/[presetId]" options={{ title: '', headerBackTitle: 'Back' }} />
            <Stack.Screen name="job/[id]" options={{ title: 'Your video', headerBackTitle: 'Back' }} />
            <Stack.Screen name="store" options={{ presentation: 'modal', title: 'Get credits' }} />
          </Stack.Protected>
          <Stack.Protected guard={!signedIn}>
            <Stack.Screen name="login" options={{ headerShown: false }} />
          </Stack.Protected>
        </Stack>
      </WebFrame>
    </DataProvider>
  );
}

/** On desktop browsers, keep the app phone-width and centred. */
function WebFrame({ children }: PropsWithChildren) {
  if (Platform.OS !== 'web') return <>{children}</>;
  return (
    <View style={styles.webOuter}>
      <View style={styles.webInner}>{children}</View>
    </View>
  );
}

function MissingConfig() {
  useEffect(() => {
    void SplashScreen.hideAsync();
  }, []);
  return (
    <View style={styles.missing}>
      <Text style={styles.missingTitle}>Configuration missing</Text>
      <Text style={styles.missingBody}>
        Copy app/.env.example to app/.env and fill in EXPO_PUBLIC_SUPABASE_URL and
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, then restart Expo.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  webOuter: { flex: 1, backgroundColor: Colors.background, alignItems: 'center' },
  webInner: { flex: 1, width: '100%', maxWidth: 560 },
  missing: { flex: 1, backgroundColor: Colors.background, justifyContent: 'center', padding: 32, gap: 12 },
  missingTitle: { color: Colors.text, fontSize: 22, fontWeight: '700' },
  missingBody: { color: Colors.textSecondary, fontSize: 15, lineHeight: 22 },
});
