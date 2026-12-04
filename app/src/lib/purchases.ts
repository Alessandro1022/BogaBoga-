// RevenueCat wrapper. Purchases need a development build (not Expo Go) and an
// API key; without them the store shows a friendly "not available" state.
import { Platform } from 'react-native';
import Purchases, { type PurchasesPackage } from 'react-native-purchases';

import { env } from './env';

const apiKey = Platform.select({ ios: env.revenuecatIosKey, android: env.revenuecatAndroidKey, default: '' }) ?? '';

let configured = false;

export function purchasesAvailable(): boolean {
  return Platform.OS !== 'web' && apiKey.length > 0;
}

function ensureConfigured(): boolean {
  if (configured) return true;
  if (!purchasesAvailable()) return false;
  try {
    Purchases.configure({ apiKey });
    configured = true;
  } catch (err) {
    console.warn('RevenueCat configure failed', err);
  }
  return configured;
}

/** Link purchases to the Supabase user so the webhook can credit the right account. */
export async function identifyPurchaser(userId: string): Promise<void> {
  if (!ensureConfigured()) return;
  try {
    await Purchases.logIn(userId);
  } catch (err) {
    console.warn('RevenueCat logIn failed', err);
  }
}

export async function forgetPurchaser(): Promise<void> {
  if (!configured) return;
  try {
    if (!(await Purchases.isAnonymous())) await Purchases.logOut();
  } catch {
    // ignore – next login re-identifies
  }
}

export async function loadPackages(): Promise<PurchasesPackage[]> {
  if (!ensureConfigured()) return [];
  const offerings = await Purchases.getOfferings();
  return offerings.current?.availablePackages ?? [];
}

export type PurchaseOutcome = 'purchased' | 'cancelled';

export async function purchase(pkg: PurchasesPackage): Promise<PurchaseOutcome> {
  if (!ensureConfigured()) throw new Error('Purchases are not available in this build.');
  try {
    await Purchases.purchasePackage(pkg);
    return 'purchased';
  } catch (err) {
    if ((err as { userCancelled?: boolean | null }).userCancelled) return 'cancelled';
    throw err;
  }
}

export async function restorePurchases(): Promise<void> {
  if (!ensureConfigured()) throw new Error('Purchases are not available in this build.');
  await Purchases.restorePurchases();
}
