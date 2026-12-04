// POST /functions/v1/generate
// Body: { preset_id, idempotency_key (uuid), prompt?, image_path? }
// → 202 { job }   (poll/subscribe to the job row for progress)
//
// 1. auth  2. validate  3. moderate  4. create_job (charges credits atomically)
// 5. submit to the preset's provider (fal / DashScope) with a signed webhook URL  6. on submit failure → refund
import { requireUser } from "../_shared/auth.ts";
import { DbError, rpc, signedInputUrl } from "../_shared/db.ts";
import { config } from "../_shared/env.ts";
import { errorMessage, handler, HttpError, json, readJson } from "../_shared/http.ts";
import { buildFalInput, mapCreateJobError, parseGenerateRequest, webhookUrlFor } from "../_shared/jobs.ts";
import { log } from "../_shared/log.ts";
import { providerClients } from "../_shared/providers.ts";
import { moderateImage, moderateText } from "../_shared/moderation.ts";
import { appSecret } from "../_shared/secrets.ts";
import { type CreateJobResult, toPublicJob } from "../_shared/types.ts";

Deno.serve(handler("generate", async (req) => {
  const user = await requireUser(req);
  const body = parseGenerateRequest(await readJson(req), user.id);

  // --- moderation (before any money is spent) -----------------------------
  const textCheck = await moderateText(body.prompt, config.openaiApiKey);
  if (!textCheck.allowed) {
    log.warn("generate.prompt_rejected", { user_id: user.id, reason: textCheck.reason });
    throw new HttpError(422, "prompt_rejected", "That prompt isn't allowed");
  }

  let imageUrl: string | null = null;
  if (body.imagePath) {
    imageUrl = await signedInputUrl(body.imagePath, 2 * 60 * 60);
    if (!imageUrl) throw new HttpError(400, "image_not_found", "Upload the image again");
    const imageCheck = await moderateImage(imageUrl, config.openaiApiKey);
    if (!imageCheck.allowed) {
      log.warn("generate.image_rejected", { user_id: user.id, reason: imageCheck.reason });
      throw new HttpError(422, "image_rejected", "That image isn't allowed");
    }
  }

  // --- create job + charge credits (atomic, idempotent) --------------------
  let created: CreateJobResult;
  try {
    created = await rpc<CreateJobResult>("create_job", {
      p_user_id: user.id,
      p_preset_id: body.presetId,
      p_idempotency_key: body.idempotencyKey,
      p_user_prompt: body.prompt,
      p_input_image_path: body.imagePath,
    });
  } catch (err) {
    if (err instanceof DbError) throw mapCreateJobError(err.message);
    throw err;
  }

  const job = created.job;
  if (!created.created) {
    // same idempotency key as an earlier request → return that job, charge nothing
    return json(200, { job: toPublicJob(job), replayed: true });
  }

  // --- submit to the provider ---------------------------------------------------------
  try {
    const provider = providerClients()(job.provider);
    const webhookUrl = await webhookUrlFor(config.publicFunctionsUrl, await appSecret("WEBHOOK_SECRET"), job.id);
    const submission = await provider.submit(job.model, buildFalInput(job, imageUrl), webhookUrl);

    await rpc<boolean>("mark_job_submitted", {
      p_job_id: job.id,
      p_request_id: submission.request_id,
      p_status_url: submission.status_url,
      p_response_url: submission.response_url,
      p_cancel_url: submission.cancel_url,
    });

    log.info("generate.submitted", {
      job_id: job.id,
      user_id: user.id,
      preset_id: job.preset_id,
      model: job.model,
      provider: job.provider,
      request_id: submission.request_id,
    });
    return json(202, { job: { ...toPublicJob(job), status: "running" } });
  } catch (err) {
    const message = errorMessage(err);
    log.error("generate.submit_failed", { job_id: job.id, model: job.model, error: message });
    await rpc<boolean>("fail_job", { p_job_id: job.id, p_error: `submit_failed: ${message}`, p_refund: true })
      .catch((e) => log.error("generate.refund_failed", { job_id: job.id, error: errorMessage(e) }));
    throw new HttpError(502, "provider_unavailable", "The video service is busy – your credits were refunded");
  }
}));
