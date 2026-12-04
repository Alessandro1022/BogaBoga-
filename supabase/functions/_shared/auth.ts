import { adminClient } from "./db.ts";
import { HttpError } from "./http.ts";

export interface AuthUser {
  id: string;
  email: string | null;
}

/** Validates the caller's Supabase access token (Authorization: Bearer <jwt>). */
export async function requireUser(req: Request): Promise<AuthUser> {
  const header = req.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new HttpError(401, "unauthorized", "Missing access token");

  const { data, error } = await adminClient().auth.getUser(match[1].trim());
  if (error || !data?.user) throw new HttpError(401, "unauthorized", "Invalid or expired session");

  return { id: data.user.id, email: data.user.email ?? null };
}
