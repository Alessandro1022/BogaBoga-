// POST /functions/v1/revenuecat-webhook
// RevenueCat → Integrations → Webhooks. Set the Authorization header value to
// the same string as the REVENUECAT_WEBHOOK_AUTH secret.
// Grants credits for purchases/renewals, tracks the Pro plan, claws back
// credits on store refunds. Every event is processed exactly once.
import { timingSafeEqual } from "../_shared/crypto.ts";
import { adminClient, rpc } from "../_shared/db.ts";
import { config } from "../_shared/env.ts";
import { errorMessage, handler, HttpError, json, readJson } from "../_shared/http.ts";
import { log } from "../_shared/log.ts";
import { appSecret } from "../_shared/secrets.ts";
import { type CreditProduct, planRevenueCatEvent, type RcEvent, resolveUserId } from "../_shared/revenuecat.ts";

async function authorized(header: string | null): Promise<boolean> {
  if (!header) return false;
  const secret = await appSecret("REVENUECAT_WEBHOOK_AUTH");
  return timingSafeEqual(header, secret) || timingSafeEqual(header, `Bearer ${secret}`);
}

Deno.serve(handler("revenuecat-webhook", async (req) => {
  if (!(await authorized(req.headers.get("authorization")))) throw new HttpError(401, "unauthorized");

  const body = await readJson<{ event?: RcEvent }>(req);
  const event = body.event;
  if (!event?.id || !event.type) throw new HttpError(400, "invalid_event");

  const record = await rpc<{ already_processed: boolean }>("record_revenuecat_event", {
    p_event_id: event.id,
    p_type: event.type,
    p_app_user_id: event.app_user_id ?? null,
    p_environment: event.environment ?? null,
    p_payload: body,
  });
  if (record.already_processed) return json(200, { ok: true, duplicate: true });

  const finish = (userId: string | null, outcome: string) =>
    rpc("finish_revenuecat_event", { p_event_id: event.id, p_user_id: userId, p_outcome: outcome });

  const userId = resolveUserId(event);
  if (!userId && event.type !== "TEST") {
    await finish(null, "no_supabase_user_id");
    log.warn("revenuecat.no_user", { event_id: event.id, type: event.type });
    return json(200, { ok: true, ignored: "no_user" });
  }

  if (userId) {
    const { data: profile } = await adminClient().from("profiles").select("id").eq("id", userId).maybeSingle();
    if (!profile) {
      await finish(null, "user_not_found");
      return json(200, { ok: true, ignored: "user_not_found" });
    }
  }

  let product: CreditProduct | null = null;
  if (event.product_id) {
    const { data } = await adminClient()
      .from("products")
      .select("store_product_id, kind, credits")
      .eq("store_product_id", event.product_id)
      .maybeSingle<CreditProduct>();
    product = data ?? null;
  }

  const plan = planRevenueCatEvent(event, product, config.revenuecatAllowSandbox);
  const metadata = {
    event_type: event.type,
    product_id: event.product_id ?? null,
    environment: event.environment ?? null,
    transaction_id: event.transaction_id ?? null,
  };

  try {
    for (const action of plan.actions) {
      if (!userId) break;
      if (action.type === "grant") {
        await rpc("grant_credits", {
          p_user_id: userId,
          p_amount: action.credits,
          p_reason: action.reason,
          p_external_id: `rc:${event.id}`,
          p_metadata: metadata,
        });
      } else if (action.type === "revoke") {
        await rpc("revoke_credits", {
          p_user_id: userId,
          p_amount: action.credits,
          p_external_id: `rc:${event.id}`,
          p_metadata: metadata,
        });
      } else if (action.type === "set_plan") {
        await rpc("set_plan", { p_user_id: userId, p_plan: action.plan, p_expires_at: action.expiresAt });
      }
    }
  } catch (err) {
    // not marked processed → RevenueCat retries; grants are idempotent anyway
    log.error("revenuecat.action_failed", { event_id: event.id, error: errorMessage(err) });
    throw new HttpError(500, "processing_failed");
  }

  await finish(userId, plan.outcome);
  log.info("revenuecat.processed", { event_id: event.id, type: event.type, user_id: userId, outcome: plan.outcome });
  return json(200, { ok: true, outcome: plan.outcome });
}));
