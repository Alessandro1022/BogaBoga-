#!/usr/bin/env bash
# Terminal alternative to the "Deploy backend" GitHub Action: pushes Edge
# Function secrets to your linked Supabase project and stores the reconciler
# URL/secret in Vault so pg_cron can call it.
#
#   supabase link --project-ref <ref>     (once)
#   supabase db push --remote             (migrations first – configure_reconciler lives there)
#   cp supabase/functions/.env.example supabase/functions/.env   and fill in FAL_KEY etc.
#   ./scripts/set-secrets.sh
#
# WEBHOOK_SECRET, CRON_SECRET and REVENUECAT_WEBHOOK_AUTH are generated if empty.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/supabase/functions/.env"

[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE – copy .env.example first"; exit 1; }

fill_secret() {
  local name="$1"
  if ! grep -qE "^${name}=.+" "$ENV_FILE"; then
    local value
    value="$(openssl rand -hex 32)"
    if grep -qE "^${name}=" "$ENV_FILE"; then
      sed -i.bak "s|^${name}=.*|${name}=${value}|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
    else
      echo "${name}=${value}" >> "$ENV_FILE"
    fi
    echo "generated ${name}"
  fi
}

fill_secret WEBHOOK_SECRET
fill_secret CRON_SECRET
fill_secret REVENUECAT_WEBHOOK_AUTH   # replace with your own value when you set up RevenueCat

grep -qE "^FAL_KEY=.+" "$ENV_FILE" || { echo "Set FAL_KEY in $ENV_FILE"; exit 1; }

echo "→ supabase secrets set"
supabase secrets set --env-file "$ENV_FILE" --yes

PROJECT_REF="$(cat "$ROOT/supabase/.temp/project-ref" 2>/dev/null || true)"
CRON_SECRET="$(grep -E '^CRON_SECRET=' "$ENV_FILE" | cut -d= -f2-)"
[ -n "$PROJECT_REF" ] || { echo "Run 'supabase link --project-ref <ref>' first"; exit 1; }

echo "→ pointing pg_cron at reconcile-jobs (Vault)"
supabase db query --remote --yes \
  "select public.configure_reconciler('https://${PROJECT_REF}.supabase.co', '${CRON_SECRET}');" > /dev/null

echo "Done."
