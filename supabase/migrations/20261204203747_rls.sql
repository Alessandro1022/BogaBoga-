-- =============================================================================
-- 003 · Row Level Security
-- The app can READ its own data. It can never write credits, jobs or profiles
-- directly – every write goes through the edge functions (service_role).
-- =============================================================================

alter table public.app_config        enable row level security;
alter table public.profiles          enable row level security;
alter table public.presets           enable row level security;
alter table public.products          enable row level security;
alter table public.jobs              enable row level security;
alter table public.credit_ledger     enable row level security;
alter table public.revenuecat_events enable row level security;

-- app_config, revenuecat_events: no policies → service_role only.

-- profiles ---------------------------------------------------------------------
create policy profiles_select_own on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

-- presets / products: public catalogue ------------------------------------------
create policy presets_select_active on public.presets
  for select to anon, authenticated
  using (is_active);

create policy products_select_active on public.products
  for select to anon, authenticated
  using (is_active);

-- jobs -------------------------------------------------------------------------
create policy jobs_select_own on public.jobs
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- users may delete their own finished jobs (in-flight jobs can't be removed)
create policy jobs_delete_own_finished on public.jobs
  for delete to authenticated
  using ((select auth.uid()) = user_id and status in ('succeeded', 'failed'));

-- credit_ledger ----------------------------------------------------------------
create policy credit_ledger_select_own on public.credit_ledger
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- Defence in depth: even if someone adds a permissive policy by mistake, the
-- client roles have no write privileges on the money/state tables.
revoke insert, update, delete on public.profiles, public.credit_ledger,
  public.app_config, public.revenuecat_events, public.presets, public.products
  from anon, authenticated;
revoke insert, update on public.jobs from anon, authenticated;
revoke delete on public.jobs from anon;
revoke select on public.app_config, public.revenuecat_events from anon, authenticated;
-- TRUNCATE bypasses RLS – the API roles never need it
revoke truncate on public.profiles, public.credit_ledger, public.app_config, public.revenuecat_events,
  public.presets, public.products, public.jobs
  from anon, authenticated;
