-- =============================================================================
-- 007 · configure_reconciler(url, secret)
-- Stores the values pg_cron needs to call reconcile-jobs in Supabase Vault.
-- Called by the deploy workflow / scripts/set-secrets.sh – never by the app.
-- =============================================================================

create or replace function public.configure_reconciler(p_project_url text, p_cron_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_project_url is null or p_project_url !~ '^https?://[^/]+$' then
    raise exception 'invalid_project_url: expected https://<ref>.supabase.co';
  end if;
  if p_cron_secret is null or length(p_cron_secret) < 32 then
    raise exception 'cron_secret_too_short';
  end if;

  select id into v_id from vault.secrets where name = 'project_url';
  if v_id is null then
    perform vault.create_secret(p_project_url, 'project_url');
  else
    perform vault.update_secret(v_id, p_project_url);
  end if;

  select id into v_id from vault.secrets where name = 'cron_secret';
  if v_id is null then
    perform vault.create_secret(p_cron_secret, 'cron_secret');
  else
    perform vault.update_secret(v_id, p_cron_secret);
  end if;
end
$$;

revoke all on function public.configure_reconciler(text, text) from public, anon, authenticated;
grant execute on function public.configure_reconciler(text, text) to service_role;
