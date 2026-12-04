// Minimal fal.ai queue client (no SDK) + webhook signature verification.
// Docs: https://fal.ai/docs/documentation/model-apis/inference/queue
//       https://fal.ai/docs/documentation/model-apis/inference/webhooks
import { base64UrlToBytes, hexToBytes, sha256Hex } from "./crypto.ts";

export const FAL_QUEUE_BASE = "https://queue.fal.run";
export const FAL_JWKS_URL = "https://rest.fal.ai/.well-known/jwks.json";

export interface FalSubmission {
  request_id: string;
  status_url: string;
  response_url: string;
  cancel_url: string | null;
}

export interface FalStatus {
  status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";
  request_id?: string;
  queue_position?: number;
  /** present only when a COMPLETED request failed */
  error?: string;
  error_type?: string;
}

export type FalResult =
  | { ok: true; output: unknown }
  | { ok: false; inProgress: boolean; httpStatus: number; message: string };

export class FalError extends Error {
  constructor(message: string, public readonly httpStatus?: number) {
    super(message);
  }
}

export interface FalApi {
  submit(model: string, input: Record<string, unknown>, webhookUrl: string): Promise<FalSubmission>;
  status(statusUrl: string): Promise<FalStatus>;
  result(responseUrl: string): Promise<FalResult>;
  cancel(cancelUrl: string | null | undefined): Promise<void>;
}

/** Every video provider (fal, DashScope …) implements this same shape. */
export type ProviderApi = FalApi;

const MODEL_ID = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)+$/i;
const ALLOWED_HOSTS = [/^queue\.fal\.run$/, /\.fal\.run$/, /^queue\.falrun\.com$/, /\.fal\.ai$/];

/** We only ever send the API key to fal's own hosts. */
export function assertFalUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new FalError(`invalid fal url: ${url}`);
  }
  if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.some((re) => re.test(parsed.hostname))) {
    throw new FalError(`refusing to call non-fal host: ${parsed.hostname}`);
  }
  return parsed;
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function describe(body: unknown): string {
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    return typeof detail === "string" ? detail : JSON.stringify(detail);
  }
  return typeof body === "string" ? body.slice(0, 300) : JSON.stringify(body)?.slice(0, 300) ?? "";
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function createFalClient(apiKey: string, fetchFn: typeof fetch = fetch): FalApi {
  const authHeaders = { Authorization: `Key ${apiKey}` };

  return {
    async submit(model, input, webhookUrl) {
      if (!MODEL_ID.test(model)) throw new FalError(`invalid model id: ${model}`);
      const url = `${FAL_QUEUE_BASE}/${model}?fal_webhook=${encodeURIComponent(webhookUrl)}`;
      const res = await fetchWithTimeout(fetchFn, url, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }, 20_000);
      const body = await readBody(res) as Partial<FalSubmission> | null;
      if (!res.ok) throw new FalError(`submit failed (${res.status}): ${describe(body)}`, res.status);
      if (!body?.request_id || !body.status_url || !body.response_url) {
        throw new FalError("submit returned an unexpected response");
      }
      return {
        request_id: body.request_id,
        status_url: body.status_url,
        response_url: body.response_url,
        cancel_url: body.cancel_url ?? null,
      };
    },

    async status(statusUrl) {
      assertFalUrl(statusUrl);
      const res = await fetchWithTimeout(fetchFn, statusUrl, { headers: authHeaders }, 15_000);
      const body = await readBody(res) as FalStatus | null;
      if (res.status === 200 || res.status === 202) {
        if (!body || typeof body !== "object" || !("status" in body)) {
          throw new FalError("status returned an unexpected response", res.status);
        }
        return body;
      }
      throw new FalError(`status failed (${res.status}): ${describe(body)}`, res.status);
    },

    async result(responseUrl) {
      assertFalUrl(responseUrl);
      const res = await fetchWithTimeout(fetchFn, responseUrl, { headers: authHeaders }, 20_000);
      const body = await readBody(res);
      if (res.ok) return { ok: true, output: body };
      const message = describe(body);
      return {
        ok: false,
        httpStatus: res.status,
        inProgress: res.status === 400 && /in progress/i.test(message),
        message: `${res.status}: ${message}`,
      };
    },

    async cancel(cancelUrl) {
      if (!cancelUrl) return;
      try {
        assertFalUrl(cancelUrl);
        await fetchWithTimeout(fetchFn, cancelUrl, { method: "PUT", headers: authHeaders }, 10_000);
      } catch {
        // best effort – the job is failed + refunded either way
      }
    },
  };
}

// ----------------------------------------------------------------- output ----

export interface VideoOutput {
  url: string;
  contentType: string | null;
  fileSize: number | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  fps: number | null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Finds the video in a model's output ({ video: {...} } or { videos: [{...}] }). */
export function extractVideo(output: unknown): VideoOutput | null {
  if (!output || typeof output !== "object") return null;
  const o = output as Record<string, unknown>;
  const candidate = (o.video ?? (Array.isArray(o.videos) ? o.videos[0] : undefined)) as
    | Record<string, unknown>
    | undefined;
  if (!candidate || typeof candidate !== "object") return null;
  const url = candidate.url;
  if (typeof url !== "string" || !/^https:\/\//.test(url)) return null;
  return {
    url,
    contentType: typeof candidate.content_type === "string" ? candidate.content_type : null,
    fileSize: num(candidate.file_size),
    width: num(candidate.width),
    height: num(candidate.height),
    duration: num(candidate.duration),
    fps: num(candidate.fps),
  };
}

// ------------------------------------------------------- webhook signature --

export interface Jwk {
  x?: string;
  kty?: string;
  crv?: string;
  kid?: string;
}

let jwksCache: { keys: Jwk[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 24 * 60 * 60 * 1000;

export async function fetchFalJwks(fetchFn: typeof fetch = fetch, force = false): Promise<Jwk[]> {
  if (jwksCache) {
    const age = Date.now() - jwksCache.fetchedAt;
    // a forced refresh is rate limited to once a minute
    if ((!force && age < JWKS_TTL_MS) || (force && age < 60_000)) return jwksCache.keys;
  }
  const res = await fetchWithTimeout(fetchFn, FAL_JWKS_URL, {}, 10_000);
  if (!res.ok) throw new FalError(`jwks fetch failed (${res.status})`, res.status);
  const body = await res.json() as { keys?: Jwk[] };
  jwksCache = { keys: Array.isArray(body.keys) ? body.keys : [], fetchedAt: Date.now() };
  return jwksCache.keys;
}

export interface VerifyOptions {
  nowSeconds?: number;
  /** returns the JWKS; `force` asks for a fresh copy (key rotation) */
  getKeys?: (force: boolean) => Promise<Jwk[]>;
}

async function verifyWithKeys(keys: Jwk[], signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  for (const jwk of keys) {
    if (!jwk.x) continue;
    let raw: Uint8Array;
    try {
      raw = base64UrlToBytes(jwk.x);
    } catch {
      continue;
    }
    if (raw.length !== 32) continue;
    try {
      const key = await crypto.subtle.importKey("raw", raw as BufferSource, { name: "Ed25519" }, false, ["verify"]);
      if (await crypto.subtle.verify({ name: "Ed25519" }, key, signature as BufferSource, message as BufferSource)) {
        return true;
      }
    } catch {
      // malformed key – try the next one
    }
  }
  return false;
}

/**
 * Verifies X-Fal-Webhook-* headers:
 * message = request_id \n user_id \n timestamp \n hex(sha256(raw body)), Ed25519 over JWKS keys.
 */
export async function verifyFalWebhook(
  headers: Headers,
  rawBody: Uint8Array,
  opts: VerifyOptions = {},
): Promise<boolean> {
  const requestId = headers.get("x-fal-webhook-request-id");
  const userId = headers.get("x-fal-webhook-user-id");
  const timestamp = headers.get("x-fal-webhook-timestamp");
  const signatureHex = headers.get("x-fal-webhook-signature");
  if (!requestId || !userId || !timestamp || !signatureHex) return false;

  const ts = Number(timestamp);
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 300) return false;

  const signature = hexToBytes(signatureHex);
  if (!signature || signature.length !== 64) return false;

  const bodyHash = await sha256Hex(rawBody);
  const message = new TextEncoder().encode([requestId, userId, timestamp, bodyHash].join("\n"));

  const getKeys = opts.getKeys ?? ((force: boolean) => fetchFalJwks(fetch, force));
  if (await verifyWithKeys(await getKeys(false), signature, message)) return true;
  // keys may have rotated – retry once with a fresh JWKS
  return await verifyWithKeys(await getKeys(true), signature, message);
}

// ------------------------------------------------------- webhook payload ----

export interface FalWebhookPayload {
  request_id?: string;
  gateway_request_id?: string;
  status?: "OK" | "ERROR";
  payload?: unknown;
  error?: string;
  payload_error?: string;
}
