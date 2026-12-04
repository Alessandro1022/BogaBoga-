import { log } from "./log.ts";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
  }
}

export const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders, ...headers },
  });
}

/** Wraps a handler with CORS preflight, method check and uniform error responses. */
export function handler(
  name: string,
  fn: (req: Request) => Promise<Response>,
  methods: string[] = ["POST"],
): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    if (!methods.includes(req.method)) return json(405, { error: "method_not_allowed" });
    try {
      return await fn(req);
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status >= 500) log.error(`${name}.error`, { code: err.code, message: err.message });
        return json(err.status, { error: err.code, message: err.message, details: err.details });
      }
      log.error(`${name}.unhandled`, { error: errorMessage(err) });
      return json(500, { error: "internal_error" });
    }
  };
}

export async function readJson<T = unknown>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "invalid_json");
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/** Run work after the response is sent (Supabase EdgeRuntime.waitUntil), falling back to fire-and-forget. */
export function runInBackground(name: string, promise: Promise<unknown>): void {
  const guarded = promise.catch((err) => log.error(`${name}.background_error`, { error: errorMessage(err) }));
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(guarded);
}
