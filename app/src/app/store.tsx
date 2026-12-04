import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { PurchasesPackage } from 'react-native-purchases';

import { Body, Button, Card, Pill } from '@/components/ui';
import { Colors, Spacing } from '@/constants/theme';
import { notify } from '@/lib/dialog';
import { env } from '@/lib/env';
import { loadPackages, purchase, purchasesAvailable, restorePurchases } from '@/lib/purchases';
import { useData } from '@/providers/data-provider';

export default function StoreScreen() {
  const { products, profile } = useData();
  const router = useRouter();
  const [packages, setPackages] = useState<PurchasesPackage[] | null>(() => (purchasesAvailable() ? null : []));
  const [error, setError] = useState<string | null>(null);
  const [buying, setBuying] = useState<string | null>(null);

  useEffect(() => {
    if (!purchasesAvailable()) return;
    loadPackages()
      .then(setPackages)
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Could not load the store.');
        setPackages([]);
      });
  }, []);

  const productFor = (pkg: PurchasesPackage) => products.find((p) => p.store_product_id === pkg.product.identifier);

  const buy = async (pkg: PurchasesPackage) => {
    setBuying(pkg.identifier);
    try {
      const outcome = await purchase(pkg);
      if (outcome === 'purchased') {
        notify('Thank you!', 'Your credits will appear in a few seconds.');
        router.back();
      }
    } catch (err) {
      notify('Purchase failed', err instanceof Error ? err.message : 'Try again.');
    } finally {
      setBuying(null);
    }
  };

  const restore = async () => {
    try {
      await restorePurchases();
      notify('Purchases restored');
    } catch (err) {
      notify('Restore failed', err instanceof Error ? err.message : 'Try again.');
    }
  };

  const hasSubscription = (packages ?? []).some((p) => productFor(p)?.kind === 'subscription');

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.balance}>⚡ {profile?.credits ?? 0}</Text>
      <Body muted style={styles.center}>
        credits available
      </Body>

      {packages === null && <ActivityIndicator color={Colors.text} style={styles.loader} />}

      {packages !== null && packages.length === 0 && (
        <Card>
          <Body>{error ?? 'Purchases are not available in this build.'}</Body>
          <Body muted>
            In-app purchases need a development or TestFlight build with RevenueCat configured. See the README.
          </Body>
        </Card>
      )}

      {(packages ?? []).map((pkg) => {
        const product = productFor(pkg);
        const isSub = product?.kind === 'subscription';
        return (
          <Card key={pkg.identifier}>
            <View style={styles.rowBetween}>
              <Text style={styles.productTitle}>{product?.title ?? pkg.product.title}</Text>
              {isSub && <Pill label="PRO" color={Colors.pro} />}
            </View>
            {product && (
              <Body muted>
                {isSub ? `${product.credits} credits every month + Pro presets` : `${product.credits} credits`}
              </Body>
            )}
            <Button
              title={isSub ? `${pkg.product.priceString} / month` : pkg.product.priceString}
              loading={buying === pkg.identifier}
              disabled={buying !== null}
              onPress={() => buy(pkg)}
              style={styles.topGap}
            />
          </Card>
        );
      })}

      {purchasesAvailable() && <Button title="Restore purchases" variant="ghost" onPress={restore} />}

      {hasSubscription && (
        <Text style={styles.legal}>
          Pro renews automatically each month until cancelled. Payment is charged to your Apple ID at confirmation.
          Cancel at least 24 hours before the period ends in Settings → Apple ID → Subscriptions. Credits do not
          expire.{' '}
          {!!env.termsUrl && (
            <Text style={styles.link} onPress={() => void WebBrowser.openBrowserAsync(env.termsUrl)}>
              Terms
            </Text>
          )}
          {!!env.termsUrl && !!env.privacyUrl && ' · '}
          {!!env.privacyUrl && (
            <Text style={styles.link} onPress={() => void WebBrowser.openBrowserAsync(env.privacyUrl)}>
              Privacy
            </Text>
          )}
        </Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: Spacing.lg, gap: Spacing.md, paddingBottom: Spacing.xxl * 2 },
  balance: { color: Colors.text, fontSize: 44, fontWeight: '800', textAlign: 'center', marginTop: Spacing.md },
  center: { textAlign: 'center' },
  loader: { marginTop: Spacing.xl },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  productTitle: { color: Colors.text, fontSize: 18, fontWeight: '700' },
  topGap: { marginTop: Spacing.sm },
  legal: { color: Colors.textMuted, fontSize: 12, lineHeight: 17, marginTop: Spacing.md },
  link: { color: Colors.textSecondary, textDecorationLine: 'underline' },
});
