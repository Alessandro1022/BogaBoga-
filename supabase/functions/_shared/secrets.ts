// Shared secrets: environment variable first (CLI / GitHub deploy), otherwise
// Supabase Vault via public.app_secret() (set up by ensure_app_secrets()).
import { rpc } from "./db.ts";

export type AppSecretName = "WEBHOOK_SECRET" | "CRON_SECRET" | "REVENUECAT_WEBHOOK_AUTH";

const cache = new Map<AppSecretName, { value: string; fetchedAt: number }>();
const TTL_MS = 5 * 60_000;

export async function appSecret(
  name: AppSecretName,
  lookup: (name: AppSecretName) => Promise<string | null> = (n) => rpc<string | null>("app_secret", { p_name: n }),
): Promise<string> {
  const fromEnv = Deno.env.get(name)?.trim();
  if (fromEnv) return fromEnv;

  const hit = cache.get(name);
  if (hit && Date.now() - hit.fetchedAt < TTL_MS) return hit.value;

  const value = (await lookup(name))?.trim();
  if (!value) {
    throw new Error(`${name} is not configured: set it as an Edge Function secret or run ensure_app_secrets()`);
  }
  cache.set(name, { value, fetchedAt: Date.now() });
  return value;
}

/** For tests. */
export function clearSecretCache(): void {
  cache.clear();
}
