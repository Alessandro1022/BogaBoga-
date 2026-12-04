-- =============================================================================
-- 008 · App secrets in Vault
-- Edge Functions read WEBHOOK_SECRET / CRON_SECRET / REVENUECAT_WEBHOOK_AUTH
-- from their environment when set (CLI / GitHub deploy) and otherwise from
-- Vault via app_secret(). ensure_app_secrets() creates the missing ones with
-- random values, so a project can be configured without typing secrets.
-- =============================================================================

create or replace function public.app_secret(p_name text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select decrypted_secret
  from vault.decrypted_secrets
  where name = lower(p_name)
    and lower(p_name) in ('webhook_secret', 'cron_secret', 'revenuecat_webhook_auth')
  limit 1
$$;

create or replace function public.ensure_app_secrets(p_project_url text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id      uuid;
  v_name    text;
  v_created text[] := '{}';
begin
  if p_project_url is null or p_project_url !~ '^https?://[^/]+$' then
    raise exception 'invalid_project_url: expected https://<ref>.supabase.co';
  end if;

  select id into v_id from vault.secrets where name = 'project_url';
  if v_id is null then
    perform vault.create_secret(p_project_url, 'project_url');
  else
    perform vault.update_secret(v_id, p_project_url);
  end if;

  foreach v_name in array array['cron_secret', 'webhook_secret', 'revenuecat_webhook_auth'] loop
    if not exists (select 1 from vault.secrets where name = v_name) then
      -- 2 × gen_random_uuid() = 244 random bits from the server's strong RNG
      perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), v_name);
      v_created := v_created || v_name;
    end if;
  end loop;

  return jsonb_build_object('project_url', p_project_url, 'created', to_jsonb(v_created));
end
$$;

revoke all on function public.app_secret(text) from public, anon, authenticated;
revoke all on function public.ensure_app_secrets(text) from public, anon, authenticated;
grant execute on function public.app_secret(text) to service_role;
grant execute on function public.ensure_app_secrets(text) to service_role;
