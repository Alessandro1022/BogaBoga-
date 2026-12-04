// Finishes a running job: get the result from fal, copy the video into our own
// storage, mark the job succeeded – or fail it (with automatic refund).
// Called by the fal webhook (fast path) and by the reconciler (safety net).
// A database lease guarantees the two never process the same job at once.
import { extractVideo, type ProviderApi } from "./fal.ts";
import { errorMessage } from "./http.ts";
import { videoObjectPath } from "./jobs.ts";
import { log } from "./log.ts";
import type { Job } from "./types.ts";

export type KnownOutcome =
  | { kind: "ok"; output: unknown }
  | { kind: "error"; message: string };

export type FinalizeResult = "succeeded" | "failed" | "waiting" | "skipped" | "retry";

export interface FinalizeDeps {
  rpc: <T>(fn: string, args: Record<string, unknown>) => Promise<T>;
  /** client for job.provider (fal, dashscope …) */
  clientFor: (provider: string) => ProviderApi;
  uploadVideo: (path: string, bytes: Uint8Array, contentType: string) => Promise<void>;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** fail + refund jobs that have been running longer than this */
  jobTimeoutMs?: number;
  /** fail + refund after this many finalisation attempts */
  maxAttempts?: number;
  /** max bytes we accept for one video */
  maxVideoBytes?: number;
}

const LEASE_SECONDS = 300;

export async function finalizeJob(
  deps: FinalizeDeps,
  jobId: string,
  known?: KnownOutcome,
): Promise<FinalizeResult> {
  const now = deps.now ?? Date.now;
  const jobTimeoutMs = deps.jobTimeoutMs ?? 30 * 60_000;
  const maxAttempts = deps.maxAttempts ?? 8;

  const job = await deps.rpc<Job | null>("claim_job_lease", { p_job_id: jobId, p_seconds: LEASE_SECONDS });
  if (!job) return "skipped"; // finished already, or someone else is on it

  const fail = async (reason: string): Promise<FinalizeResult> => {
    await deps.rpc<boolean>("fail_job", { p_job_id: job.id, p_error: reason, p_refund: true });
    log.warn("job.failed", { job_id: job.id, model: job.model, reason });
    return "failed";
  };
  const release = async (): Promise<void> => {
    await deps.rpc("release_job_lease", { p_job_id: job.id });
  };

  try {
    let outcome = known;

    if (!outcome) {
      const api = deps.clientFor(job.provider);
      if (!job.provider_status_url || !job.provider_response_url) {
        return await fail("missing_provider_urls");
      }

      const status = await api.status(job.provider_status_url);

      if (status.status !== "COMPLETED") {
        const startedAt = Date.parse(job.submitted_at ?? job.created_at);
        if (now() - startedAt > jobTimeoutMs) {
          await api.cancel(job.provider_cancel_url);
          return await fail("timeout");
        }
        await release();
        return "waiting";
      }

      if (status.error) {
        outcome = { kind: "error", message: `${status.error_type ?? "error"}: ${status.error}` };
      } else {
        const result = await api.result(job.provider_response_url);
        if (result.ok) {
          outcome = { kind: "ok", output: result.output };
        } else if (result.inProgress) {
          await release();
          return "waiting";
        } else {
          outcome = { kind: "error", message: result.message };
        }
      }
    }

    if (outcome.kind === "error") {
      return await fail(`provider_error: ${outcome.message}`);
    }

    const video = extractVideo(outcome.output);
    if (!video) return await fail("provider_returned_no_video");

    const { bytes, contentType } = await downloadVideo(
      deps.fetchFn ?? fetch,
      video.url,
      video.contentType,
      deps.maxVideoBytes ?? 200 * 1024 * 1024,
    );
    const path = videoObjectPath(job, contentType);
    await deps.uploadVideo(path, bytes, contentType);

    const meta = {
      content_type: contentType,
      file_size: bytes.byteLength,
      width: video.width,
      height: video.height,
      duration: video.duration,
      fps: video.fps,
      seed: pick(outcome.output, "seed"),
      expanded_prompt: pick(outcome.output, "expanded_prompt") ?? pick(outcome.output, "actual_prompt"),
    };
    await deps.rpc<boolean>("complete_job", { p_job_id: job.id, p_output_path: path, p_output_meta: meta });
    log.info("job.succeeded", { job_id: job.id, model: job.model, bytes: bytes.byteLength });
    return "succeeded";
  } catch (err) {
    const message = errorMessage(err);
    log.error("job.finalize_error", { job_id: job.id, attempt: job.finalize_attempts, error: message });
    try {
      if (job.finalize_attempts >= maxAttempts) return await fail(`finalize_failed: ${message}`);
      await release();
    } catch (inner) {
      // lease expires on its own after LEASE_SECONDS; the reconciler will retry
      log.error("job.release_error", { job_id: job.id, error: errorMessage(inner) });
    }
    return "retry";
  }
}

function pick(output: unknown, key: string): unknown {
  if (output && typeof output === "object" && key in output) {
    return (output as Record<string, unknown>)[key] ?? null;
  }
  return null;
}

async function downloadVideo(
  fetchFn: typeof fetch,
  url: string,
  declaredType: string | null,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const res = await fetchFn(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`video download failed (${res.status})`);
    const length = Number(res.headers.get("content-length") ?? "0");
    if (length > maxBytes) throw new Error(`video too large (${length} bytes)`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0) throw new Error("video download was empty");
    if (bytes.byteLength > maxBytes) throw new Error(`video too large (${bytes.byteLength} bytes)`);
    const headerType = res.headers.get("content-type")?.split(";")[0].trim();
    const contentType = [declaredType, headerType].find((t) => t && t.startsWith("video/")) ?? "video/mp4";
    return { bytes, contentType };
  } finally {
    clearTimeout(timer);
  }
}
