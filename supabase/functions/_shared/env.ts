// Typed access to environment variables. Getters are lazy so modules can be
// imported in tests without every secret being present.

function optional(name: string): string | undefined {
  const value = Deno.env.get(name);
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

function required(name: string): string {
  const value = optional(name);
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

function flag(name: string, fallback: boolean): boolean {
  const value = optional(name)?.toLowerCase();
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value);
}

function int(name: string, fallback: number): number {
  const value = Number(optional(name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function supabaseUrl(): string {
  return required("SUPABASE_URL").replace(/\/+$/, "");
}

/** Secret (service role) key. Supports both the new key system and legacy keys. */
export function supabaseSecretKey(): string {
  const keys = optional("SUPABASE_SECRET_KEYS");
  if (keys) {
    try {
      const parsed = JSON.parse(keys) as Record<string, unknown>;
      const key = parsed["default"] ?? Object.values(parsed)[0];
      if (typeof key === "string" && key.length > 0) return key;
    } catch {
      // fall through to the legacy key
    }
  }
  return required("SUPABASE_SERVICE_ROLE_KEY");
}

export const config = {
  /** fal.ai API key */
  get falKey() {
    return required("FAL_KEY");
  },
  /** Random secret used to sign webhook URLs (openssl rand -hex 32) */
  get webhookSecret() {
    return required("WEBHOOK_SECRET");
  },
  /** Shared secret between pg_cron and reconcile-jobs */
  get cronSecret() {
    return required("CRON_SECRET");
  },
  /** Value you put in RevenueCat → Integrations → Webhooks → Authorization header */
  get revenuecatWebhookAuth() {
    return required("REVENUECAT_WEBHOOK_AUTH");
  },
  /** Optional: RevenueCat secret API key (sk_...) to delete customers on account deletion */
  get revenuecatSecretApiKey() {
    return optional("REVENUECAT_SECRET_API_KEY");
  },
  /** Optional: enables prompt + image moderation via OpenAI's free moderation API */
  get openaiApiKey() {
    return optional("OPENAI_API_KEY");
  },
  /** Public base URL of your functions (override when developing behind a tunnel) */
  get publicFunctionsUrl() {
    return (optional("PUBLIC_FUNCTIONS_URL") ?? `${supabaseUrl()}/functions/v1`).replace(/\/+$/, "");
  },
  /** Verify fal's Ed25519 webhook signature (in addition to the signed URL token) */
  get falVerifySignature() {
    return flag("FAL_VERIFY_SIGNATURE", true);
  },
  /** Accept RevenueCat SANDBOX events (needed for TestFlight) */
  get revenuecatAllowSandbox() {
    return flag("REVENUECAT_ALLOW_SANDBOX", true);
  },
  /** Give up on a job (refund) after this many finalisation attempts */
  get maxFinalizeAttempts() {
    return int("MAX_FINALIZE_ATTEMPTS", 8);
  },
};
