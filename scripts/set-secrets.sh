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
# WEBHOOK_SECRET, CRON_SECRET and REVENUECAT_WEBHOOK_AUTH live in Supabase Vault (created
# once by ensure_app_secrets) unless you set them in the .env file to override.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/supabase/functions/.env"

[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE – copy .env.example first"; exit 1; }

grep -qE "^FAL_KEY=.+" "$ENV_FILE" || { echo "Set FAL_KEY in $ENV_FILE"; exit 1; }

echo "→ supabase secrets set"
supabase secrets set --env-file "$ENV_FILE" --yes

PROJECT_REF="$(cat "$ROOT/supabase/.temp/project-ref" 2>/dev/null || true)"
CRON_SECRET="$(grep -E '^CRON_SECRET=' "$ENV_FILE" | cut -d= -f2- || true)"
[ -n "$PROJECT_REF" ] || { echo "Run 'supabase link --project-ref <ref>' first"; exit 1; }

echo "→ Vault secrets (created once) + pg_cron target"
sql="select public.ensure_app_secrets('https://${PROJECT_REF}.supabase.co');"
if [ -n "$CRON_SECRET" ]; then
  sql="$sql select public.configure_reconciler('https://${PROJECT_REF}.supabase.co', '${CRON_SECRET}');"
fi
supabase db query --remote --yes "$sql" > /dev/null

echo "Done."
