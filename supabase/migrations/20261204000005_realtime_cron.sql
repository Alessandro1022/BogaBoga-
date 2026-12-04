-- =============================================================================
-- 005 · Realtime + scheduled reconciler
-- =============================================================================

-- Realtime: the app subscribes to its own jobs and profile (RLS applies).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'jobs'
    ) then
      alter publication supabase_realtime add table public.jobs;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profiles'
    ) then
      alter publication supabase_realtime add table public.profiles;
    end if;
  end if;
end
$$;

-- Reconciler: every minute, pg_cron calls the reconcile-jobs edge function.
-- It finishes jobs whose webhook never arrived, times out stuck jobs (with
-- refund) and purges old input images.
--
-- The URL and secret are read from Supabase Vault at run time, so the schedule
-- can be created before the secrets exist. Create them once (SQL editor):
--
--   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
--   select vault.create_secret('<same value as CRON_SECRET>',        'cron_secret');
--
-- If pg_cron / pg_net are unavailable this block only prints a notice.
do $$
begin
  begin
    create extension if not exists pg_net with schema extensions;
    create extension if not exists pg_cron;
  exception when others then
    raise notice 'pg_cron/pg_net not available (%) – schedule reconcile-jobs manually, see README', sqlerrm;
    return;
  end;

  perform cron.unschedule(jobid) from cron.job where jobname = 'reconcile-jobs';

  perform cron.schedule(
    'reconcile-jobs',
    '* * * * *',
    $cron$
      select net.http_post(
        url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
                   || '/functions/v1/reconcile-jobs',
        headers := jsonb_build_object(
                     'Content-Type', 'application/json',
                     'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
                   ),
        body    := '{}'::jsonb,
        timeout_milliseconds := 60000
      );
    $cron$
  );
end
$$;
