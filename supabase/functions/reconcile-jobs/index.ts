// POST /functions/v1/reconcile-jobs   (header x-cron-secret)
// Runs every minute via pg_cron (see migration 005). Safety net that makes the
// system self-healing:
//   • running jobs whose webhook never arrived (or providers without webhooks,
//     like DashScope) → ask the provider, finish or wait
//   • jobs running longer than app_config.job_timeout_minutes → cancel + refund
//   • jobs stuck in "pending" (submit crashed) → fail + refund
//   • input images older than app_config.input_retention_days → deleted
import { adminClient, rpc, uploadVideo } from "../_shared/db.ts";
import { config } from "../_shared/env.ts";
import { finalizeJob, type FinalizeResult } from "../_shared/finalize.ts";
import { timingSafeEqual } from "../_shared/crypto.ts";
import { errorMessage, handler, HttpError, json } from "../_shared/http.ts";
import { log } from "../_shared/log.ts";
import { providerClients } from "../_shared/providers.ts";
import { appSecret } from "../_shared/secrets.ts";
import type { Job } from "../_shared/types.ts";

const TIME_BUDGET_MS = 45_000;
const CONCURRENCY = 4;

Deno.serve(handler("reconcile-jobs", async (req) => {
  const provided = req.headers.get("x-cron-secret") ?? "";
  if (!provided || !timingSafeEqual(provided, await appSecret("CRON_SECRET"))) {
    throw new HttpError(401, "unauthorized");
  }

  const started = Date.now();
  const summary: Record<string, number> = {};
  const bump = (key: string) => (summary[key] = (summary[key] ?? 0) + 1);

  const { data: cfg } = await adminClient()
    .from("app_config")
    .select("job_timeout_minutes")
    .eq("id", true)
    .maybeSingle<{ job_timeout_minutes: number }>();
  const jobTimeoutMs = (cfg?.job_timeout_minutes ?? 30) * 60_000;

  // ------------------------------------------------------------ jobs ------
  const due = await rpc<Job[]>("jobs_due_for_reconcile", { p_limit: 25 });

  for (const job of due.filter((j) => j.status === "pending")) {
    const failed = await rpc<boolean>("fail_job", {
      p_job_id: job.id,
      p_error: "submission_timeout",
      p_refund: true,
    });
    bump(failed ? "pending_failed" : "pending_skipped");
  }

  const running = due.filter((j) => j.status === "running");
  if (running.length > 0) {
    // provider keys are only needed for providers that actually have running jobs
    const clientFor = providerClients();
    const queue = [...running];

    const worker = async () => {
      while (queue.length > 0 && Date.now() - started < TIME_BUDGET_MS) {
        const job = queue.shift()!;
        let result: FinalizeResult;
        try {
          result = await finalizeJob(
            { rpc, clientFor, uploadVideo, jobTimeoutMs, maxAttempts: config.maxFinalizeAttempts },
            job.id,
          );
        } catch (err) {
          log.error("reconcile.finalize_crash", { job_id: job.id, error: errorMessage(err) });
          result = "retry";
        }
        bump(result);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, running.length) }, worker));
  }

  // ---------------------------------------------------------- purge -------
  if (Date.now() - started < TIME_BUDGET_MS) {
    try {
      const rows = await rpc<Array<{ job_id: string; input_image_path: string }>>("inputs_due_for_purge", {
        p_limit: 100,
      });
      if (rows.length > 0) {
        const paths = [...new Set(rows.map((r) => r.input_image_path))];
        const { error } = await adminClient().storage.from("inputs").remove(paths);
        if (error) throw new Error(error.message);
        summary.inputs_purged = await rpc<number>("mark_inputs_purged", { p_job_ids: rows.map((r) => r.job_id) });
      }
    } catch (err) {
      log.error("reconcile.purge_error", { error: errorMessage(err) });
    }
  }

  const result = { ok: true, due: due.length, ms: Date.now() - started, ...summary };
  if (due.length > 0 || summary.inputs_purged) log.info("reconcile.done", result);
  return json(200, result);
}));
