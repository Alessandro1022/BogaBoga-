import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Body, Button, Card, Pill, Title } from '@/components/ui';
import { Colors, Spacing } from '@/constants/theme';
import { useIsPro } from '@/hooks/use-is-pro';
import { ApiError, deleteAccount } from '@/lib/api';
import { confirmAction, notify } from '@/lib/dialog';
import { env } from '@/lib/env';
import { purchasesAvailable, restorePurchases } from '@/lib/purchases';
import { useAuth } from '@/providers/auth-provider';
import { useData } from '@/providers/data-provider';

export default function AccountScreen() {
  const { email, signOut } = useAuth();
  const { profile, refresh } = useData();
  const router = useRouter();
  const [busy, setBusy] = useState<'restore' | 'delete' | null>(null);

  const isPro = useIsPro(profile);

  const onRestore = async () => {
    setBusy('restore');
    try {
      await restorePurchases();
      notify('Purchases restored', 'Any active subscription is linked to this account again.');
      await refresh();
    } catch (err) {
      notify('Restore failed', err instanceof Error ? err.message : 'Try again later.');
    } finally {
      setBusy(null);
    }
  };

  const onDelete = async () => {
    const confirmed = await confirmAction({
      title: 'Delete account?',
      message:
        'Your videos, uploads and remaining credits are deleted permanently. ' +
        'An active subscription must be cancelled separately in Settings → Apple ID → Subscriptions.',
      confirmText: 'Delete',
      destructive: true,
    });
    if (!confirmed) return;
    setBusy('delete');
    try {
      await deleteAccount();
      await signOut();
    } catch (err) {
      notify('Could not delete account', err instanceof ApiError ? err.message : 'Try again later.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.container} contentInsetAdjustmentBehavior="automatic">
        <Title>Account</Title>

        <Card>
          <View style={styles.rowBetween}>
            <Body muted>{email ?? 'Signed in with Apple'}</Body>
            <Pill label={isPro ? 'PRO' : 'FREE'} color={isPro ? Colors.pro : Colors.textSecondary} />
          </View>
          <Text style={styles.credits}>⚡ {profile?.credits ?? 0}</Text>
          <Body muted>credits available</Body>
          {isPro && profile?.plan_expires_at && (
            <Body muted>Pro renews {new Date(profile.plan_expires_at).toLocaleDateString()}</Body>
          )}
          <Button title="Get more credits" onPress={() => router.push('/store')} style={styles.topGap} />
          {purchasesAvailable() && (
            <Button title="Restore purchases" variant="ghost" onPress={onRestore} loading={busy === 'restore'} />
          )}
        </Card>

        <Card>
          <LinkRow label="Terms of Use" url={env.termsUrl} />
          <LinkRow label="Privacy Policy" url={env.privacyUrl} />
          {!!env.supportEmail && (
            <Button
              title="Contact support"
              variant="ghost"
              onPress={() => Linking.openURL(`mailto:${env.supportEmail}`)}
            />
          )}
        </Card>

        <Button title="Sign out" variant="secondary" onPress={() => void signOut()} />
        <Button title="Delete account" variant="danger" onPress={() => void onDelete()} loading={busy === 'delete'} />
      </ScrollView>
    </SafeAreaView>
  );
}

function LinkRow({ label, url }: { label: string; url: string }) {
  if (!url) return null;
  return <Button title={label} variant="ghost" onPress={() => void WebBrowser.openBrowserAsync(url)} />;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  container: { padding: Spacing.lg, gap: Spacing.lg, paddingBottom: 120 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  credits: { color: Colors.text, fontSize: 40, fontWeight: '800', marginTop: Spacing.sm },
  topGap: { marginTop: Spacing.md },
});
