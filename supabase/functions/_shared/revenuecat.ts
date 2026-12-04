// Pure decision logic for RevenueCat webhook events (easy to unit test).
// https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields
import { UUID_RE } from "./jobs.ts";

export interface RcEvent {
  id: string;
  type: string;
  app_user_id?: string | null;
  original_app_user_id?: string | null;
  aliases?: string[] | null;
  product_id?: string | null;
  period_type?: string | null; // NORMAL | TRIAL | INTRO | PREPAID
  environment?: string | null; // SANDBOX | PRODUCTION
  expiration_at_ms?: number | null;
  cancel_reason?: string | null;
  transaction_id?: string | null;
}

export interface CreditProduct {
  store_product_id: string;
  kind: "consumable" | "subscription";
  credits: number;
}

export type RcAction =
  | { type: "grant"; reason: "purchase" | "subscription"; credits: number }
  | { type: "revoke"; credits: number }
  | { type: "set_plan"; plan: "pro" | "free"; expiresAt: string | null };

export interface RcPlan {
  actions: RcAction[];
  outcome: string;
}

/** The app logs in to RevenueCat with the Supabase user id, so look for a UUID. */
export function resolveUserId(event: RcEvent): string | null {
  const candidates = [event.app_user_id, event.original_app_user_id, ...(event.aliases ?? [])];
  const hit = candidates.find((c): c is string => typeof c === "string" && UUID_RE.test(c));
  return hit ? hit.toLowerCase() : null;
}

function expiry(event: RcEvent): string | null {
  return typeof event.expiration_at_ms === "number" ? new Date(event.expiration_at_ms).toISOString() : null;
}

export function planRevenueCatEvent(
  event: RcEvent,
  product: CreditProduct | null,
  allowSandbox: boolean,
): RcPlan {
  if (event.environment === "SANDBOX" && !allowSandbox) return { actions: [], outcome: "sandbox_ignored" };

  switch (event.type) {
    case "TEST":
      return { actions: [], outcome: "test" };

    case "INITIAL_PURCHASE":
    case "RENEWAL": {
      if (!product) return { actions: [], outcome: `unknown_product:${event.product_id ?? "?"}` };
      if (product.kind === "consumable") {
        return { actions: [{ type: "grant", reason: "purchase", credits: product.credits }], outcome: "granted" };
      }
      const setPro: RcAction = { type: "set_plan", plan: "pro", expiresAt: expiry(event) };
      // Free trials don't get credits (they would cost you real money);
      // credits arrive with the first paid RENEWAL.
      if (event.period_type === "TRIAL") return { actions: [setPro], outcome: "trial_started_no_credits" };
      return {
        actions: [setPro, { type: "grant", reason: "subscription", credits: product.credits }],
        outcome: "granted",
      };
    }

    case "NON_RENEWING_PURCHASE": {
      if (!product) return { actions: [], outcome: `unknown_product:${event.product_id ?? "?"}` };
      return { actions: [{ type: "grant", reason: "purchase", credits: product.credits }], outcome: "granted" };
    }

    case "SUBSCRIPTION_EXTENDED":
      return { actions: [{ type: "set_plan", plan: "pro", expiresAt: expiry(event) }], outcome: "extended" };

    case "EXPIRATION":
      return { actions: [{ type: "set_plan", plan: "free", expiresAt: null }], outcome: "expired" };

    case "CANCELLATION": {
      // CUSTOMER_SUPPORT = Apple/Google refunded the purchase → take the credits back
      if (event.cancel_reason === "CUSTOMER_SUPPORT" && product) {
        return { actions: [{ type: "revoke", credits: product.credits }], outcome: "refund_revoked" };
      }
      return { actions: [], outcome: `cancellation_${(event.cancel_reason ?? "unknown").toLowerCase()}` };
    }

    case "PRODUCT_CHANGE":
      // App Store sends a RENEWAL for the new product when it takes effect
      return { actions: [], outcome: "product_change_waits_for_renewal" };

    default:
      return { actions: [], outcome: `ignored:${event.type}` };
  }
}
