// deno test --allow-env supabase/functions/_tests
import nodeAssert from "node:assert/strict";
import {
  base64UrlToBytes,
  bytesToHex,
  hexToBytes,
  hmacSha256Hex,
  sha256Hex,
  timingSafeEqual,
} from "../_shared/crypto.ts";
import { assertFalUrl, extractVideo, type FalApi, type Jwk, verifyFalWebhook } from "../_shared/fal.ts";
import { assertDashScopeUrl, buildDashScopeBody, createDashScopeClient } from "../_shared/dashscope.ts";
import { type FinalizeDeps, finalizeJob } from "../_shared/finalize.ts";
import { HttpError } from "../_shared/http.ts";
import {
  buildFalInput,
  mapCreateJobError,
  parseGenerateRequest,
  verifyJobToken,
  videoObjectPath,
  webhookUrlFor,
} from "../_shared/jobs.ts";
import { checkBlocklist } from "../_shared/moderation.ts";
import { planRevenueCatEvent, resolveUserId } from "../_shared/revenuecat.ts";
import { appSecret, clearSecretCache } from "../_shared/secrets.ts";
import type { Job } from "../_shared/types.ts";

// tiny assert helpers (node:assert works offline, no registry needed)
function assert(value: unknown, message?: string): asserts value {
  nodeAssert.ok(value, message);
}
function assertEquals(actual: unknown, expected: unknown, message?: string): void {
  nodeAssert.deepStrictEqual(actual, expected, message);
}
// deno-lint-ignore no-explicit-any
function assertThrows<E = Error>(fn: () => unknown, ErrorClass?: new (...args: any[]) => E): E {
  try {
    fn();
  } catch (err) {
    if (ErrorClass && !(err instanceof ErrorClass)) throw new Error(`wrong error type: ${err}`);
    return err as E;
  }
  throw new Error("expected function to throw");
}

async function assertRejects(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch {
    return;
  }
  throw new Error("expected promise to reject");
}

const USER = "11111111-1111-1111-1111-111111111111";
const JOB_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

// ------------------------------------------------------------------ crypto --

Deno.test("hex round trip + validation", () => {
  const bytes = new Uint8Array([0, 1, 254, 255]);
  assertEquals(bytesToHex(bytes), "0001feff");
  assertEquals(hexToBytes("0001feff"), bytes);
  assertEquals(hexToBytes("abc"), null);
  assertEquals(hexToBytes("zz"), null);
});

Deno.test("sha256 + hmac known vectors", async () => {
  assertEquals(
    await sha256Hex(new TextEncoder().encode("abc")),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  // RFC 4231 test case 2
  assertEquals(
    await hmacSha256Hex("Jefe", "what do ya want for nothing?"),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  );
});

Deno.test("timingSafeEqual", () => {
  assert(timingSafeEqual("secret", "secret"));
  assert(!timingSafeEqual("secret", "secreT"));
  assert(!timingSafeEqual("secret", "secret2"));
  assert(!timingSafeEqual("", "x"));
});

// ------------------------------------------------------ webhook URL token --

Deno.test("job webhook token round trip", async () => {
  const url = await webhookUrlFor("https://x.supabase.co/functions/v1", "s3cret", JOB_ID);
  const parsed = new URL(url);
  assertEquals(parsed.pathname, "/functions/v1/fal-webhook");
  assertEquals(parsed.searchParams.get("job_id"), JOB_ID);
  const token = parsed.searchParams.get("token")!;
  assert(await verifyJobToken("s3cret", JOB_ID, token));
  assert(!(await verifyJobToken("other", JOB_ID, token)));
  assert(!(await verifyJobToken("s3cret", "aaaaaaaa-bbbb-cccc-dddd-000000000000", token)));
});

// ---------------------------------------------------- fal signature -------

async function makeSigner() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const x = btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assertEquals(base64UrlToBytes(x), raw);
  const sign = async (requestId: string, userId: string, ts: string, body: Uint8Array) => {
    const msg = new TextEncoder().encode([requestId, userId, ts, await sha256Hex(body)].join("\n"));
    return bytesToHex(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, msg)));
  };
  return { jwk: { kty: "OKP", crv: "Ed25519", x } as Jwk, sign };
}

function falHeaders(requestId: string, ts: string, sig: string) {
  return new Headers({
    "x-fal-webhook-request-id": requestId,
    "x-fal-webhook-user-id": "user-1",
    "x-fal-webhook-timestamp": ts,
    "x-fal-webhook-signature": sig,
  });
}

Deno.test("fal webhook signature: valid, tampered, stale, rotated", async () => {
  const signer = await makeSigner();
  const other = await makeSigner();
  const body = new TextEncoder().encode(JSON.stringify({ request_id: "req-1", status: "OK" }));
  const now = 1_800_000_000;
  const ts = String(now);
  const sig = await signer.sign("req-1", "user-1", ts, body);
  const keys = () => Promise.resolve([signer.jwk]);

  assert(await verifyFalWebhook(falHeaders("req-1", ts, sig), body, { nowSeconds: now, getKeys: keys }));

  // tampered body
  const tampered = new TextEncoder().encode(JSON.stringify({ request_id: "req-1", status: "ERROR" }));
  assert(!(await verifyFalWebhook(falHeaders("req-1", ts, sig), tampered, { nowSeconds: now, getKeys: keys })));
  // different request id in header
  assert(!(await verifyFalWebhook(falHeaders("req-2", ts, sig), body, { nowSeconds: now, getKeys: keys })));
  // stale timestamp (> 5 min)
  assert(!(await verifyFalWebhook(falHeaders("req-1", ts, sig), body, { nowSeconds: now + 301, getKeys: keys })));
  // missing header
  const h = falHeaders("req-1", ts, sig);
  h.delete("x-fal-webhook-signature");
  assert(!(await verifyFalWebhook(h, body, { nowSeconds: now, getKeys: keys })));
  // wrong key, then rotated JWKS contains the right one
  const rotating = (force: boolean) => Promise.resolve(force ? [other.jwk, signer.jwk] : [other.jwk]);
  assert(await verifyFalWebhook(falHeaders("req-1", ts, sig), body, { nowSeconds: now, getKeys: rotating }));
  // only wrong keys
  assert(
    !(await verifyFalWebhook(falHeaders("req-1", ts, sig), body, {
      nowSeconds: now,
      getKeys: () => Promise.resolve([other.jwk]),
    })),
  );
});

Deno.test("fal URLs: API key only goes to fal hosts", () => {
  assertFalUrl("https://queue.fal.run/fal-ai/kling-video/requests/abc/status");
  assertFalUrl("https://queue.falrun.com/fal-ai/x/requests/abc");
  assertThrows(() => assertFalUrl("https://evil.example.com/steal"));
  assertThrows(() => assertFalUrl("http://queue.fal.run/x"));
  assertThrows(() => assertFalUrl("https://queue.fal.run.evil.com/x"));
});

Deno.test("extractVideo handles both output shapes", () => {
  assertEquals(
    extractVideo({ video: { url: "https://v.fal.media/a.mp4", content_type: "video/mp4", width: 720 } })?.width,
    720,
  );
  assertEquals(extractVideo({ videos: [{ url: "https://v.fal.media/b.mp4" }] })?.url, "https://v.fal.media/b.mp4");
  assertEquals(extractVideo({ video: { url: "http://insecure/a.mp4" } }), null);
  assertEquals(extractVideo({ images: [] }), null);
  assertEquals(extractVideo(null), null);
});

// ---------------------------------------------------------- jobs helpers --

Deno.test("buildFalInput forces safety checker and maps image field", () => {
  const input = buildFalInput(
    { prompt: "p", input_params: { duration: "5", enable_safety_checker: false }, image_field: "start_image_url" },
    "https://img",
  );
  assertEquals(input, { duration: "5", enable_safety_checker: true, prompt: "p", start_image_url: "https://img" });
  assertEquals(buildFalInput({ prompt: "p", input_params: {}, image_field: "image_url" }).image_url, undefined);
});

Deno.test("videoObjectPath picks extension from content type", () => {
  assertEquals(videoObjectPath({ id: JOB_ID, user_id: USER }, "video/mp4"), `${USER}/${JOB_ID}.mp4`);
  assertEquals(videoObjectPath({ id: JOB_ID, user_id: USER }, "video/webm"), `${USER}/${JOB_ID}.webm`);
  assertEquals(videoObjectPath({ id: JOB_ID, user_id: USER }, null), `${USER}/${JOB_ID}.mp4`);
});

Deno.test("parseGenerateRequest validates input", () => {
  const ok = parseGenerateRequest(
    {
      preset_id: "slow-push-in",
      idempotency_key: JOB_ID.toUpperCase(),
      prompt: "  hi   there ",
      image_path: `${USER}/a.jpg`,
    },
    USER,
  );
  assertEquals(ok, {
    presetId: "slow-push-in",
    idempotencyKey: JOB_ID,
    prompt: "hi there",
    imagePath: `${USER}/a.jpg`,
  });
  assertEquals(parseGenerateRequest({ preset_id: "x1", idempotency_key: JOB_ID, prompt: "   " }, USER).prompt, null);

  const bad = (body: unknown, code: string) => {
    const err = assertThrows(() => parseGenerateRequest(body, USER), HttpError);
    assertEquals(err.code, code);
  };
  bad(null, "invalid_body");
  bad({ preset_id: "Bad Id", idempotency_key: JOB_ID }, "invalid_preset_id");
  bad({ preset_id: "ok", idempotency_key: "nope" }, "invalid_idempotency_key");
  bad({ preset_id: "ok", idempotency_key: JOB_ID, prompt: "x".repeat(501) }, "prompt_too_long");
  bad(
    { preset_id: "ok", idempotency_key: JOB_ID, image_path: "22222222-2222-2222-2222-222222222222/a.jpg" },
    "invalid_image_path",
  );
  bad({ preset_id: "ok", idempotency_key: JOB_ID, image_path: `${USER}/../x.jpg` }, "invalid_image_path");
  bad({ preset_id: "ok", idempotency_key: JOB_ID, prompt: 42 }, "invalid_prompt");
});

Deno.test("create_job errors map to HTTP statuses", () => {
  assertEquals(mapCreateJobError("insufficient_credits").status, 402);
  assertEquals(mapCreateJobError("daily_limit_reached").status, 429);
  assertEquals(mapCreateJobError("pro_required").status, 403);
  assertEquals(mapCreateJobError("image_required").status, 400);
  assertEquals(mapCreateJobError("something else").status, 500);
});

Deno.test("blocklist catches obvious terms only", () => {
  assert(!checkBlocklist("make her naked").allowed);
  assert(!checkBlocklist("NSFW scene").allowed);
  assert(checkBlocklist("a sunset over Sussex with a sextant").allowed);
  assert(checkBlocklist("dog running on the beach").allowed);
});

// --------------------------------------------------------------- finalize --

function makeJob(overrides: Partial<Job> = {}): Job {
  const now = new Date().toISOString();
  return {
    id: JOB_ID,
    user_id: USER,
    preset_id: "slow-push-in",
    idempotency_key: "k",
    status: "running",
    model: "minimax/h3-max-turbo/image-to-video",
    prompt: "p",
    user_prompt: null,
    input_params: {},
    image_field: "image_url",
    input_image_path: null,
    input_purged_at: null,
    credit_cost: 8,
    provider: "fal",
    provider_request_id: "req-1",
    provider_status_url: "https://queue.fal.run/minimax/h3-max-turbo/requests/req-1/status",
    provider_response_url: "https://queue.fal.run/minimax/h3-max-turbo/requests/req-1",
    provider_cancel_url: "https://queue.fal.run/minimax/h3-max-turbo/requests/req-1/cancel",
    output_path: null,
    output_meta: null,
    error: null,
    lease_until: null,
    finalize_attempts: 1,
    checked_at: null,
    created_at: now,
    updated_at: now,
    submitted_at: now,
    completed_at: null,
    ...overrides,
  };
}

interface Harness {
  deps: FinalizeDeps;
  calls: Array<{ fn: string; args: Record<string, unknown> }>;
  uploads: Array<{ path: string; size: number; type: string }>;
  falCalls: string[];
}

function harness(opts: {
  job?: Job | null;
  status?: Awaited<ReturnType<FalApi["status"]>>;
  result?: Awaited<ReturnType<FalApi["result"]>>;
  download?: () => Response;
  now?: number;
}): Harness {
  const calls: Harness["calls"] = [];
  const uploads: Harness["uploads"] = [];
  const falCalls: string[] = [];
  const job = opts.job === undefined ? makeJob() : opts.job;
  const deps: FinalizeDeps = {
    rpc: <T>(fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve((fn === "claim_job_lease" ? job : true) as T);
    },
    clientFor: () => ({
      submit: () => Promise.reject(new Error("not used")),
      status: () => {
        falCalls.push("status");
        return Promise.resolve(opts.status ?? { status: "COMPLETED" });
      },
      result: () => {
        falCalls.push("result");
        return Promise.resolve(opts.result ?? { ok: true, output: { video: { url: "https://v.fal.media/out.mp4" } } });
      },
      cancel: () => {
        falCalls.push("cancel");
        return Promise.resolve();
      },
    }),
    uploadVideo: (path, bytes, type) => {
      uploads.push({ path, size: bytes.byteLength, type });
      return Promise.resolve();
    },
    fetchFn: (() =>
      Promise.resolve(
        opts.download?.() ??
          new Response(new Uint8Array([1, 2, 3, 4]), { headers: { "content-type": "video/mp4" } }),
      )) as typeof fetch,
    now: () => opts.now ?? Date.now(),
    jobTimeoutMs: 30 * 60_000,
    maxAttempts: 3,
  };
  return { deps, calls, uploads, falCalls };
}

const fnNames = (h: Harness) => h.calls.map((c) => c.fn);

Deno.test("finalize: webhook payload → video stored → succeeded", async () => {
  const h = harness({});
  const result = await finalizeJob(h.deps, JOB_ID, {
    kind: "ok",
    output: { video: { url: "https://v.fal.media/out.mp4", width: 720, height: 1280 }, seed: 7 },
  });
  assertEquals(result, "succeeded");
  assertEquals(h.falCalls, []); // payload from webhook – no API calls needed
  assertEquals(h.uploads, [{ path: `${USER}/${JOB_ID}.mp4`, size: 4, type: "video/mp4" }]);
  assertEquals(fnNames(h), ["claim_job_lease", "complete_job"]);
  const meta = h.calls[1].args.p_output_meta as Record<string, unknown>;
  assertEquals(meta.width, 720);
  assertEquals(meta.seed, 7);
});

Deno.test("finalize: provider error → failed with refund", async () => {
  const h = harness({});
  assertEquals(await finalizeJob(h.deps, JOB_ID, { kind: "error", message: "content policy" }), "failed");
  assertEquals(fnNames(h), ["claim_job_lease", "fail_job"]);
  assertEquals(h.calls[1].args.p_refund, true);
});

Deno.test("finalize: polling path when webhook was missed", async () => {
  const h = harness({});
  assertEquals(await finalizeJob(h.deps, JOB_ID), "succeeded");
  assertEquals(h.falCalls, ["status", "result"]);
});

Deno.test("finalize: still running → release lease and wait", async () => {
  const h = harness({ status: { status: "IN_PROGRESS" } });
  assertEquals(await finalizeJob(h.deps, JOB_ID), "waiting");
  assertEquals(fnNames(h), ["claim_job_lease", "release_job_lease"]);
});

Deno.test("finalize: running too long → cancel + refund", async () => {
  const submitted = new Date(Date.now() - 31 * 60_000).toISOString();
  const h = harness({ job: makeJob({ submitted_at: submitted }), status: { status: "IN_QUEUE" } });
  assertEquals(await finalizeJob(h.deps, JOB_ID), "failed");
  assertEquals(h.falCalls, ["status", "cancel"]);
  assertEquals(h.calls.at(-1)?.args.p_error, "timeout");
});

Deno.test("finalize: COMPLETED with error → failed", async () => {
  const h = harness({ status: { status: "COMPLETED", error: "boom", error_type: "runner_server_error" } });
  assertEquals(await finalizeJob(h.deps, JOB_ID), "failed");
  assert(String(h.calls.at(-1)?.args.p_error).includes("runner_server_error"));
});

Deno.test("finalize: output without video → failed", async () => {
  const h = harness({ result: { ok: true, output: { images: [] } } });
  assertEquals(await finalizeJob(h.deps, JOB_ID), "failed");
  assertEquals(h.calls.at(-1)?.args.p_error, "provider_returned_no_video");
});

Deno.test("finalize: lease held elsewhere → skipped", async () => {
  const h = harness({ job: null });
  assertEquals(await finalizeJob(h.deps, JOB_ID), "skipped");
  assertEquals(h.falCalls, []);
});

Deno.test("finalize: download error retries, then gives up with refund", async () => {
  const broken = () => new Response("nope", { status: 503 });
  const h1 = harness({ download: broken, job: makeJob({ finalize_attempts: 1 }) });
  assertEquals(
    await finalizeJob(h1.deps, JOB_ID, { kind: "ok", output: { video: { url: "https://v.fal.media/x.mp4" } } }),
    "retry",
  );
  assertEquals(fnNames(h1), ["claim_job_lease", "release_job_lease"]);

  const h2 = harness({ download: broken, job: makeJob({ finalize_attempts: 3 }) });
  assertEquals(
    await finalizeJob(h2.deps, JOB_ID, { kind: "ok", output: { video: { url: "https://v.fal.media/x.mp4" } } }),
    "failed",
  );
  assertEquals(fnNames(h2), ["claim_job_lease", "fail_job"]);
});

Deno.test("finalize: oversized video is rejected", async () => {
  const h = harness({
    download: () => new Response(new Uint8Array(10), { headers: { "content-length": "999999999" } }),
    job: makeJob({ finalize_attempts: 3 }),
  });
  h.deps.maxVideoBytes = 1000;
  assertEquals(
    await finalizeJob(h.deps, JOB_ID, { kind: "ok", output: { video: { url: "https://v.fal.media/x.mp4" } } }),
    "failed",
  );
  assert(String(h.calls.at(-1)?.args.p_error).includes("too large"));
});

// ------------------------------------------------------------- RevenueCat --

const sub = { store_product_id: "pro_monthly", kind: "subscription" as const, credits: 200 };
const pack = { store_product_id: "credits_100", kind: "consumable" as const, credits: 100 };

Deno.test("RevenueCat: user id resolution", () => {
  assertEquals(resolveUserId({ id: "e", type: "X", app_user_id: USER.toUpperCase() }), USER);
  assertEquals(
    resolveUserId({ id: "e", type: "X", app_user_id: "$RCAnonymousID:abc", aliases: ["$RCAnonymousID:abc", USER] }),
    USER,
  );
  assertEquals(resolveUserId({ id: "e", type: "X", app_user_id: "$RCAnonymousID:abc" }), null);
});

Deno.test("RevenueCat: event → actions", () => {
  const base = { id: "e1", app_user_id: USER, environment: "PRODUCTION" };

  const initial = planRevenueCatEvent(
    { ...base, type: "INITIAL_PURCHASE", period_type: "NORMAL", expiration_at_ms: 0 },
    sub,
    true,
  );
  assertEquals(initial.actions.map((a) => a.type), ["set_plan", "grant"]);

  const trial = planRevenueCatEvent({ ...base, type: "INITIAL_PURCHASE", period_type: "TRIAL" }, sub, true);
  assertEquals(trial.actions.map((a) => a.type), ["set_plan"]);
  assertEquals(trial.outcome, "trial_started_no_credits");

  const renewal = planRevenueCatEvent({ ...base, type: "RENEWAL" }, sub, true);
  assertEquals(renewal.actions[1], { type: "grant", reason: "subscription", credits: 200 });

  const packBuy = planRevenueCatEvent({ ...base, type: "NON_RENEWING_PURCHASE" }, pack, true);
  assertEquals(packBuy.actions, [{ type: "grant", reason: "purchase", credits: 100 }]);

  const refund = planRevenueCatEvent({ ...base, type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT" }, pack, true);
  assertEquals(refund.actions, [{ type: "revoke", credits: 100 }]);

  const unsub = planRevenueCatEvent({ ...base, type: "CANCELLATION", cancel_reason: "UNSUBSCRIBE" }, sub, true);
  assertEquals(unsub.actions, []);

  const expired = planRevenueCatEvent({ ...base, type: "EXPIRATION" }, sub, true);
  assertEquals(expired.actions, [{ type: "set_plan", plan: "free", expiresAt: null }]);

  const unknown = planRevenueCatEvent({ ...base, type: "NON_RENEWING_PURCHASE", product_id: "x" }, null, true);
  assertEquals(unknown.outcome, "unknown_product:x");

  const sandbox = planRevenueCatEvent({ ...base, environment: "SANDBOX", type: "RENEWAL" }, sub, false);
  assertEquals(sandbox.outcome, "sandbox_ignored");
});

// ---------------------------------------------------------------- secrets --

Deno.test("appSecret: env wins, then Vault lookup (cached), else a clear error", async () => {
  clearSecretCache();
  let lookups = 0;
  const vault = (value: string | null) => () => {
    lookups++;
    return Promise.resolve(value);
  };

  Deno.env.set("CRON_SECRET", "from-env");
  assertEquals(await appSecret("CRON_SECRET", vault("from-vault")), "from-env");
  assertEquals(lookups, 0);
  Deno.env.delete("CRON_SECRET");

  assertEquals(await appSecret("CRON_SECRET", vault("from-vault")), "from-vault");
  assertEquals(await appSecret("CRON_SECRET", vault("changed")), "from-vault"); // cached
  assertEquals(lookups, 1);

  let message = "";
  try {
    await appSecret("WEBHOOK_SECRET", vault(null));
  } catch (err) {
    message = (err as Error).message;
  }
  assert(message.includes("WEBHOOK_SECRET is not configured"), message);
  clearSecretCache();
});

// ------------------------------------------------------------- dashscope ----

Deno.test("dashscope body: params → parameters, image → input", () => {
  const job = {
    prompt: "a cat",
    input_params: { size: "480*832", duration: 5, prompt_extend: true },
    image_field: "img_url",
  };
  const body = buildDashScopeBody("wan2.2-t2v-plus", buildFalInput(job));
  assertEquals(body, {
    model: "wan2.2-t2v-plus",
    input: { prompt: "a cat" },
    parameters: { size: "480*832", duration: 5, prompt_extend: true },
  });
  const i2v = buildDashScopeBody(
    "wan2.2-i2v-flash",
    buildFalInput({ ...job, input_params: { resolution: "480P" } }, "https://x.supabase.co/i.png"),
  );
  assertEquals(i2v.input, { prompt: "a cat", img_url: "https://x.supabase.co/i.png" });
  assertEquals(i2v.parameters, { resolution: "480P" });
});

Deno.test("dashscope url guard", () => {
  assertDashScopeUrl("https://dashscope-intl.aliyuncs.com/api/v1/tasks/abc");
  assertThrows(() => assertDashScopeUrl("https://evil.com/api/v1/tasks/abc"));
  assertThrows(() => assertDashScopeUrl("http://dashscope-intl.aliyuncs.com/x"));
  assertThrows(() => assertDashScopeUrl("https://aliyuncs.com.evil.com/x"));
});

Deno.test("dashscope client: submit → status → result", async () => {
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  let state = "RUNNING";
  const fetchFn = ((url: string, init?: RequestInit) => {
    seen.push({ url, init });
    if (init?.method === "POST") {
      return Promise.resolve(Response.json({ output: { task_id: "task-1234-abcd", task_status: "PENDING" } }));
    }
    const output: Record<string, unknown> = { task_id: "task-1234-abcd", task_status: state };
    if (state === "SUCCEEDED") output.video_url = "https://dashscope-result.oss.aliyuncs.com/v.mp4";
    if (state === "FAILED") Object.assign(output, { code: "DataInspectionFailed", message: "unsafe" });
    return Promise.resolve(Response.json({ output, usage: { video_duration: 5 } }));
  }) as typeof fetch;

  const client = createDashScopeClient("sk-test", undefined, fetchFn);
  const sub = await client.submit("wan2.2-t2v-plus", { prompt: "a cat", size: "480*832" }, "ignored");
  assertEquals(sub.request_id, "task-1234-abcd");
  assertEquals(sub.status_url, "https://dashscope-intl.aliyuncs.com/api/v1/tasks/task-1234-abcd");
  const headers = seen[0].init?.headers as Record<string, string>;
  assertEquals(headers["X-DashScope-Async"], "enable");
  assertEquals(headers.Authorization, "Bearer sk-test");
  assertEquals(
    seen[0].url,
    "https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis",
  );

  assertEquals((await client.status(sub.status_url)).status, "IN_PROGRESS");
  const pending = await client.result(sub.response_url);
  assert(!pending.ok && pending.inProgress);

  state = "SUCCEEDED";
  assertEquals(await client.status(sub.status_url), { status: "COMPLETED" });
  const done = await client.result(sub.response_url);
  assert(done.ok);
  assertEquals(extractVideo(done.output)?.url, "https://dashscope-result.oss.aliyuncs.com/v.mp4");

  state = "FAILED";
  const failed = await client.status(sub.status_url);
  assertEquals(failed.status, "COMPLETED");
  assert(failed.error?.includes("DataInspectionFailed"));

  await assertRejects(() => client.status("https://evil.com/tasks/x"));
});
