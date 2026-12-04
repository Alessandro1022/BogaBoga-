import { hmacSha256Hex, timingSafeEqual } from "./crypto.ts";
import { HttpError } from "./http.ts";
import type { Job } from "./types.ts";

// ------------------------------------------------------------ webhook URL ----
// Every job gets its own webhook URL carrying an HMAC of the job id. Without
// WEBHOOK_SECRET nobody can forge a callback for a job.

async function jobToken(secret: string, jobId: string): Promise<string> {
  return await hmacSha256Hex(secret, `fal-webhook:${jobId}`);
}

export async function webhookUrlFor(baseUrl: string, secret: string, jobId: string): Promise<string> {
  const token = await jobToken(secret, jobId);
  return `${baseUrl}/fal-webhook?job_id=${encodeURIComponent(jobId)}&token=${token}`;
}

export async function verifyJobToken(secret: string, jobId: string, token: string): Promise<boolean> {
  return timingSafeEqual(await jobToken(secret, jobId), token);
}

// ---------------------------------------------------------- model input -----

/** Preset params + rendered prompt + image URL. The safety checker can't be turned off. */
export function buildFalInput(job: Pick<Job, "prompt" | "input_params" | "image_field">, imageUrl?: string | null) {
  const input: Record<string, unknown> = { ...(job.input_params ?? {}) };
  input.prompt = job.prompt;
  if (imageUrl) input[job.image_field || "image_url"] = imageUrl;
  input.enable_safety_checker = true;
  return input;
}

// ---------------------------------------------------------- storage path ----

export function videoExtension(contentType: string | null | undefined): string {
  if (contentType?.includes("webm")) return "webm";
  if (contentType?.includes("quicktime")) return "mov";
  return "mp4";
}

export function videoObjectPath(job: Pick<Job, "id" | "user_id">, contentType?: string | null): string {
  return `${job.user_id}/${job.id}.${videoExtension(contentType)}`;
}

// ------------------------------------------------------------ validation ----

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRESET_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const IMAGE_PATH_RE = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,128}$/i;

export interface GenerateRequest {
  presetId: string;
  idempotencyKey: string;
  prompt: string | null;
  imagePath: string | null;
}

export function parseGenerateRequest(body: unknown, userId: string): GenerateRequest {
  if (!body || typeof body !== "object") throw new HttpError(400, "invalid_body");
  const b = body as Record<string, unknown>;

  const presetId = b.preset_id;
  if (typeof presetId !== "string" || !PRESET_ID_RE.test(presetId)) {
    throw new HttpError(400, "invalid_preset_id");
  }

  const idempotencyKey = b.idempotency_key;
  if (typeof idempotencyKey !== "string" || !UUID_RE.test(idempotencyKey)) {
    throw new HttpError(400, "invalid_idempotency_key", "idempotency_key must be a UUID");
  }

  let prompt: string | null = null;
  if (b.prompt !== undefined && b.prompt !== null) {
    if (typeof b.prompt !== "string") throw new HttpError(400, "invalid_prompt");
    const trimmed = b.prompt.replace(/\s+/g, " ").trim();
    if (trimmed.length > 500) throw new HttpError(400, "prompt_too_long");
    prompt = trimmed.length ? trimmed : null;
  }

  let imagePath: string | null = null;
  if (b.image_path !== undefined && b.image_path !== null) {
    if (typeof b.image_path !== "string" || !IMAGE_PATH_RE.test(b.image_path) || b.image_path.includes("..")) {
      throw new HttpError(400, "invalid_image_path");
    }
    if (b.image_path.split("/")[0].toLowerCase() !== userId.toLowerCase()) {
      throw new HttpError(403, "invalid_image_path", "image must be in your own folder");
    }
    imagePath = b.image_path;
  }

  return { presetId, idempotencyKey: idempotencyKey.toLowerCase(), prompt, imagePath };
}

// --------------------------------------------- create_job error → HTTP ------

const CREATE_JOB_ERRORS: Record<string, { status: number; message: string }> = {
  insufficient_credits: { status: 402, message: "Not enough credits" },
  daily_limit_reached: { status: 429, message: "Daily limit reached – try again tomorrow" },
  too_many_active_jobs: { status: 429, message: "Wait for your current videos to finish" },
  pro_required: { status: 403, message: "This preset requires Pro" },
  account_blocked: { status: 403, message: "Account blocked" },
  preset_not_found: { status: 404, message: "Preset not found" },
  profile_not_found: { status: 404, message: "Profile not found" },
  image_required: { status: 400, message: "This preset needs an image" },
  image_not_allowed: { status: 400, message: "This preset does not take an image" },
  invalid_image_path: { status: 400, message: "Invalid image" },
  prompt_required: { status: 400, message: "Please describe what you want" },
  prompt_too_long: { status: 400, message: "Prompt is too long" },
};

export function mapCreateJobError(message: string): HttpError {
  const code = Object.keys(CREATE_JOB_ERRORS).find((c) => message.includes(c));
  if (!code) return new HttpError(500, "create_job_failed", message);
  const { status, message: text } = CREATE_JOB_ERRORS[code];
  return new HttpError(status, code, text);
}
