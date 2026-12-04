// POST /functions/v1/delete-account
// Required by App Store guideline 5.1.1(v): users must be able to delete their
// account in the app. Deletes files, the RevenueCat customer (optional) and the
// auth user – which cascades to profile, jobs and ledger.
import { requireUser } from "../_shared/auth.ts";
import { adminClient, removeFolder } from "../_shared/db.ts";
import { config } from "../_shared/env.ts";
import { errorMessage, handler, HttpError, json } from "../_shared/http.ts";
import { log } from "../_shared/log.ts";

Deno.serve(handler("delete-account", async (req) => {
  const user = await requireUser(req);

  const removed = {
    inputs: await removeFolder("inputs", user.id),
    videos: await removeFolder("videos", user.id),
  };

  const rcKey = config.revenuecatSecretApiKey;
  if (rcKey) {
    try {
      const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(user.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${rcKey}` },
      });
      if (!res.ok && res.status !== 404) log.warn("delete_account.revenuecat_failed", { status: res.status });
    } catch (err) {
      log.warn("delete_account.revenuecat_error", { error: errorMessage(err) });
    }
  }

  const { error } = await adminClient().auth.admin.deleteUser(user.id);
  if (error) throw new HttpError(500, "delete_failed", error.message);

  log.info("delete_account.done", { user_id: user.id, ...removed });
  return json(200, { ok: true });
}));
