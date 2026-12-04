import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";
import { supabaseSecretKey, supabaseUrl } from "./env.ts";

let admin: SupabaseClient | undefined;

/** Service-role client. Bypasses RLS – only ever used server-side. */
export function adminClient(): SupabaseClient {
  admin ??= createClient(supabaseUrl(), supabaseSecretKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { "x-client-info": "videoapp-edge" } },
  });
  return admin;
}

export class DbError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
  }
}

/** Typed wrapper around supabase.rpc that throws DbError on failure. */
export async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await adminClient().rpc(fn, args);
  if (error) throw new DbError(error.message, error.code);
  return data as T;
}

export async function uploadVideo(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await adminClient()
    .storage.from("videos")
    .upload(path, bytes, { contentType, upsert: true, cacheControl: "31536000" });
  if (error) throw new DbError(`video upload failed: ${error.message}`);
}

export async function signedInputUrl(path: string, expiresInSeconds = 7200): Promise<string | null> {
  const { data, error } = await adminClient().storage.from("inputs").createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

/** Remove every object under `<prefix>/` in a bucket (paths are flat: <user_id>/<file>). */
export async function removeFolder(bucket: string, prefix: string): Promise<number> {
  const storage = adminClient().storage.from(bucket);
  let removed = 0;
  for (let round = 0; round < 50; round++) {
    const { data, error } = await storage.list(prefix, { limit: 100, offset: 0 });
    if (error) throw new DbError(`list ${bucket}/${prefix} failed: ${error.message}`);
    const files = (data ?? []).filter((o) => o.name && o.id !== null).map((o) => `${prefix}/${o.name}`);
    if (files.length === 0) break;
    const { error: rmError } = await storage.remove(files);
    if (rmError) throw new DbError(`remove from ${bucket} failed: ${rmError.message}`);
    removed += files.length;
  }
  return removed;
}
