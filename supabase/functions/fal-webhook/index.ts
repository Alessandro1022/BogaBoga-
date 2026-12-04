// POST /functions/v1/fal-webhook?job_id=...&token=...
// Called by fal when a generation finishes. We acknowledge fast (fal times out
// after 15 s) and copy the video in the background.
//
// Security: (1) per-job HMAC token in the URL, (2) fal's Ed25519 signature,
// (3) request_id must match the job. fal retries on non-2xx, so every path is
// idempotent.
import { adminClient, rpc, uploadVideo } from "../_shared/db.ts";
import { config } from "../_shared/env.ts";
import { createFalClient, type FalWebhookPayload, verifyFalWebhook } from "../_shared/fal.ts";
import { finalizeJob, type KnownOutcome } from "../_shared/finalize.ts";
import { handler, json, runInBackground } from "../_shared/http.ts";
import { UUID_RE, verifyJobToken } from "../_shared/jobs.ts";
import { log } from "../_shared/log.ts";
import { appSecret } from "../_shared/secrets.ts";
import type { Job } from "../_shared/types.ts";

Deno.serve(handler("fal-webhook", async (req) => {
  const url = new URL(req.url);
  const jobId = url.searchParams.get("job_id") ?? "";
  const token = url.searchParams.get("token") ?? "";

  if (!UUID_RE.test(jobId) || !token || !(await verifyJobToken(await appSecret("WEBHOOK_SECRET"), jobId, token))) {
    log.warn("fal_webhook.bad_token", { job_id: jobId });
    return json(401, { error: "unauthorized" });
  }

  const raw = new Uint8Array(await req.arrayBuffer());

  if (config.falVerifySignature) {
    let valid = false;
    try {
      valid = await verifyFalWebhook(req.headers, raw);
    } catch (err) {
      log.error("fal_webhook.verify_error", { job_id: jobId, error: String(err) });
    }
    if (!valid) {
      // fal retries; the reconciler finishes the job anyway if this keeps failing
      log.warn("fal_webhook.bad_signature", { job_id: jobId });
      return json(401, { error: "invalid_signature" });
    }
  }

  let payload: FalWebhookPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return json(400, { error: "invalid_json" });
  }

  const { data: job, error } = await adminClient()
    .from("jobs")
    .select("id, status, provider_request_id")
    .eq("id", jobId)
    .maybeSingle<Pick<Job, "id" | "status" | "provider_request_id">>();

  if (error) {
    log.error("fal_webhook.db_error", { job_id: jobId, error: error.message });
    return json(500, { error: "db_error" }); // fal will retry
  }
  if (!job) return json(200, { ok: true, ignored: "job_not_found" }); // e.g. account deleted
  if (job.status === "pending") return json(503, { error: "job_not_ready" }); // submit not committed yet → retry
  if (job.status !== "running") return json(200, { ok: true, ignored: "already_finished" });
  if (payload.request_id && job.provider_request_id && payload.request_id !== job.provider_request_id) {
    log.warn("fal_webhook.request_mismatch", { job_id: jobId, got: payload.request_id });
    return json(200, { ok: true, ignored: "request_mismatch" });
  }

  let known: KnownOutcome | undefined;
  if (payload.status === "OK" && payload.payload) {
    known = { kind: "ok", output: payload.payload };
  } else if (payload.status === "ERROR") {
    known = { kind: "error", message: payload.error ?? "provider_error" };
  } // else (payload_error / unknown shape) → finalizeJob asks fal's API itself

  runInBackground(
    "fal-webhook",
    finalizeJob(
      {
        rpc,
        clientFor: () => createFalClient(config.falKey),
        uploadVideo,
        maxAttempts: config.maxFinalizeAttempts,
      },
      jobId,
      known,
    ).then((result) => log.info("fal_webhook.finalized", { job_id: jobId, result })),
  );

  return json(200, { ok: true });
}));
