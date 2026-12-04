// Alibaba Cloud Model Studio (DashScope) client for the Wan video models.
// Docs: https://www.alibabacloud.com/help/en/model-studio/legacy-wan-text-to-video-api-reference
//       https://www.alibabacloud.com/help/en/model-studio/legacy-image-to-video-api-reference
//
// DashScope has no webhooks: we create an async task and the reconciler polls it
// every minute (tasks take 1–5 minutes). The client implements the same
// ProviderApi shape as the fal client, so finalizeJob works unchanged:
//   status_url = response_url = <base>/tasks/<task_id>
// New Model Studio accounts in the Singapore region get a free quota per model.
import type { FalResult, FalStatus, FalSubmission, ProviderApi } from "./fal.ts";

export const DASHSCOPE_DEFAULT_BASE = "https://dashscope-intl.aliyuncs.com/api/v1";

export class DashScopeError extends Error {
  constructor(message: string, public readonly httpStatus?: number) {
    super(message);
  }
}

const MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const TASK_ID = /^[A-Za-z0-9-]{8,128}$/;

/** The API key only ever goes to Alibaba Cloud hosts over https. */
export function assertDashScopeUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DashScopeError(`invalid dashscope url: ${url}`);
  }
  if (parsed.protocol !== "https:" || !/(^|\.)aliyuncs\.com$/.test(parsed.hostname)) {
    throw new DashScopeError(`refusing to call non-alibaba host: ${parsed.hostname}`);
  }
  return parsed;
}

interface TaskOutput {
  task_id?: string;
  task_status?: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELED" | "UNKNOWN";
  video_url?: string;
  orig_prompt?: string;
  actual_prompt?: string;
  code?: string;
  message?: string;
}

interface TaskBody {
  request_id?: string;
  output?: TaskOutput;
  usage?: Record<string, unknown>;
  code?: string;
  message?: string;
}

async function readBody(res: Response): Promise<TaskBody | null> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as TaskBody;
  } catch {
    return { message: text.slice(0, 300) };
  }
}

function describe(body: TaskBody | null): string {
  const code = body?.code ?? body?.output?.code;
  const message = body?.message ?? body?.output?.message;
  return [code, message].filter(Boolean).join(": ") || "no details";
}

async function fetchWithTimeout(fetchFn: typeof fetch, url: string, init: RequestInit, ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Builds the DashScope request body from a job.
 * Preset params are the API's `parameters` (e.g. size, resolution, duration,
 * prompt_extend); the image goes into `input[image_field]` (img_url).
 */
export function buildDashScopeBody(
  model: string,
  input: Record<string, unknown>,
): { model: string; input: Record<string, unknown>; parameters: Record<string, unknown> } {
  const { prompt, enable_safety_checker: _ignored, negative_prompt, ...rest } = input;
  const body: { model: string; input: Record<string, unknown>; parameters: Record<string, unknown> } = {
    model,
    input: { prompt },
    parameters: {},
  };
  if (typeof negative_prompt === "string") body.input.negative_prompt = negative_prompt;
  for (const [key, value] of Object.entries(rest)) {
    // image fields (img_url, first_frame_url …) belong to input, everything else is a parameter
    if (/(^img_url$|_url$)/.test(key)) body.input[key] = value;
    else body.parameters[key] = value;
  }
  return body;
}

export function createDashScopeClient(
  apiKey: string,
  baseUrl: string = DASHSCOPE_DEFAULT_BASE,
  fetchFn: typeof fetch = fetch,
): ProviderApi {
  const base = baseUrl.replace(/\/+$/, "");
  assertDashScopeUrl(base);
  const auth = { Authorization: `Bearer ${apiKey}` };

  async function getTask(taskUrl: string): Promise<{ res: Response; body: TaskBody | null }> {
    assertDashScopeUrl(taskUrl);
    const res = await fetchWithTimeout(fetchFn, taskUrl, { headers: auth }, 15_000);
    return { res, body: await readBody(res) };
  }

  return {
    async submit(model, input, _webhookUrl): Promise<FalSubmission> {
      if (!MODEL_ID.test(model)) throw new DashScopeError(`invalid model id: ${model}`);
      const res = await fetchWithTimeout(fetchFn, `${base}/services/aigc/video-generation/video-synthesis`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json", "X-DashScope-Async": "enable" },
        body: JSON.stringify(buildDashScopeBody(model, input)),
      }, 20_000);
      const body = await readBody(res);
      if (!res.ok) throw new DashScopeError(`submit failed (${res.status}): ${describe(body)}`, res.status);
      const taskId = body?.output?.task_id;
      if (!taskId || !TASK_ID.test(taskId)) throw new DashScopeError("submit returned no task_id");
      const taskUrl = `${base}/tasks/${taskId}`;
      return { request_id: taskId, status_url: taskUrl, response_url: taskUrl, cancel_url: null };
    },

    async status(statusUrl): Promise<FalStatus> {
      const { res, body } = await getTask(statusUrl);
      if (!res.ok) throw new DashScopeError(`status failed (${res.status}): ${describe(body)}`, res.status);
      const s = body?.output?.task_status;
      switch (s) {
        case "PENDING":
          return { status: "IN_QUEUE" };
        case "RUNNING":
          return { status: "IN_PROGRESS" };
        case "SUCCEEDED":
          return { status: "COMPLETED" };
        case "FAILED":
        case "CANCELED":
        case "UNKNOWN":
          return { status: "COMPLETED", error: describe(body), error_type: s.toLowerCase() };
        default:
          throw new DashScopeError(`status returned an unexpected response: ${describe(body)}`);
      }
    },

    async result(responseUrl): Promise<FalResult> {
      const { res, body } = await getTask(responseUrl);
      if (!res.ok) {
        return { ok: false, inProgress: false, httpStatus: res.status, message: `${res.status}: ${describe(body)}` };
      }
      const out = body?.output;
      if (out?.task_status === "PENDING" || out?.task_status === "RUNNING") {
        return { ok: false, inProgress: true, httpStatus: 200, message: out.task_status };
      }
      if (out?.task_status !== "SUCCEEDED" || !out.video_url) {
        return { ok: false, inProgress: false, httpStatus: 200, message: describe(body) };
      }
      // same shape as fal's output so extractVideo + finalize understand it
      return {
        ok: true,
        output: {
          video: { url: out.video_url, content_type: "video/mp4" },
          actual_prompt: out.actual_prompt ?? null,
          usage: body?.usage ?? null,
        },
      };
    },

    async cancel() {
      // DashScope can only cancel PENDING tasks; the job is failed + refunded either way
    },
  };
}
