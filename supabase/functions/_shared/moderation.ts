// Content moderation before we spend money on a generation.
// Layer 1: a small local blocklist (always on, free, instant).
// Layer 2: OpenAI's moderation endpoint (free) for text AND images, if OPENAI_API_KEY is set.
// Layer 3: fal's own safety checker – enable_safety_checker is always forced on.
import { log } from "./log.ts";

export type ModerationResult = { allowed: true } | { allowed: false; reason: string };

const BLOCKLIST: RegExp[] = [
  /\bnsfw\b/i,
  /\bnudes?\b/i,
  /\bnudity\b/i,
  /\bnaked\b/i,
  /\btopless\b/i,
  /\bporn\w*/i,
  /\bhentai\b/i,
  /\bundress\w*/i,
  /\bsex(ual|ually|y)?\b/i,
  /\bgore\b/i,
  /\bbeheading\b/i,
];

export function checkBlocklist(text: string): ModerationResult {
  const hit = BLOCKLIST.find((re) => re.test(text));
  return hit ? { allowed: false, reason: "blocked_term" } : { allowed: true };
}

const OPENAI_URL = "https://api.openai.com/v1/moderations";

type OpenAiInput = string | Array<{ type: "image_url"; image_url: { url: string } }>;

async function openAiModerate(
  apiKey: string,
  input: OpenAiInput,
  fetchFn: typeof fetch,
): Promise<ModerationResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetchFn(OPENAI_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "omni-moderation-latest", input }),
      signal: controller.signal,
    });
    if (!res.ok) {
      log.warn("moderation.http_error", { status: res.status });
      return { allowed: true }; // fail open – fal's safety checker still applies
    }
    const body = await res.json() as {
      results?: Array<{ flagged?: boolean; categories?: Record<string, boolean> }>;
    };
    const result = body.results?.[0];
    if (result?.flagged) {
      const categories = Object.entries(result.categories ?? {})
        .filter(([, on]) => on)
        .map(([name]) => name);
      return { allowed: false, reason: categories.join(",") || "flagged" };
    }
    return { allowed: true };
  } catch (err) {
    log.warn("moderation.unavailable", { error: err instanceof Error ? err.message : String(err) });
    return { allowed: true };
  } finally {
    clearTimeout(timer);
  }
}

export async function moderateText(
  text: string | null | undefined,
  apiKey: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<ModerationResult> {
  if (!text || !text.trim()) return { allowed: true };
  const local = checkBlocklist(text);
  if (!local.allowed || !apiKey) return local;
  return await openAiModerate(apiKey, text, fetchFn);
}

export async function moderateImage(
  url: string,
  apiKey: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<ModerationResult> {
  if (!apiKey) return { allowed: true };
  return await openAiModerate(apiKey, [{ type: "image_url", image_url: { url } }], fetchFn);
}
