-- =============================================================================
-- 002 · Business logic
-- All credit and job state changes go through these functions. They are
-- SECURITY DEFINER and only executable by service_role (see end of file), so
-- the app can never change credits or job status directly.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- apply_credit_delta: the ONLY place credits change.
-- Atomic (row lock on the profile) and idempotent (unique ledger indexes).
-- ---------------------------------------------------------------------------
create or replace function public.apply_credit_delta(
  p_user_id     uuid,
  p_delta       integer,
  p_reason      public.ledger_reason,
  p_job_id      uuid  default null,
  p_external_id text  default null,
  p_metadata    jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance     integer;
  v_new_balance integer;
  v_ledger_id   bigint;
begin
  if p_delta is null or p_delta = 0 then
    raise exception 'invalid_delta';
  end if;

  select credits into v_balance
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    raise exception 'profile_not_found';
  end if;

  -- idempotent replay → no-op
  if (p_external_id is not null and exists (
        select 1 from public.credit_ledger
        where reason = p_reason and external_id = p_external_id))
     or (p_job_id is not null and exists (
        select 1 from public.credit_ledger
        where job_id = p_job_id and reason = p_reason))
  then
    return jsonb_build_object('applied', false, 'balance', v_balance);
  end if;

  v_new_balance := v_balance + p_delta;
  if v_new_balance < 0 then
    raise exception 'insufficient_credits';
  end if;

  insert into public.credit_ledger (user_id, delta, balance_after, reason, job_id, external_id, metadata)
  values (p_user_id, p_delta, v_new_balance, p_reason, p_job_id, p_external_id, coalesce(p_metadata, '{}'::jsonb))
  on conflict do nothing
  returning id into v_ledger_id;

  if v_ledger_id is null then
    return jsonb_build_object('applied', false, 'balance', v_balance);
  end if;

  update public.profiles set credits = v_new_balance where id = p_user_id;

  return jsonb_build_object('applied', true, 'balance', v_new_balance, 'ledger_id', v_ledger_id);
end
$$;

-- ---------------------------------------------------------------------------
-- grant_credits / revoke_credits: used by the RevenueCat webhook.
-- ---------------------------------------------------------------------------
create or replace function public.grant_credits(
  p_user_id     uuid,
  p_amount      integer,
  p_reason      public.ledger_reason,
  p_external_id text,
  p_metadata    jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'invalid_amount';
  end if;
  if p_reason not in ('signup_bonus', 'purchase', 'subscription', 'admin_adjustment') then
    raise exception 'invalid_reason';
  end if;
  return public.apply_credit_delta(p_user_id, p_amount, p_reason, null, p_external_id, p_metadata);
end
$$;

-- Takes back up to p_amount credits (never below zero) – used for store refunds.
create or replace function public.revoke_credits(
  p_user_id     uuid,
  p_amount      integer,
  p_external_id text,
  p_metadata    jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance integer;
  v_take    integer;
  v_result  jsonb;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'invalid_amount';
  end if;

  select credits into v_balance from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'profile_not_found';
  end if;

  v_take := least(p_amount, v_balance);
  if v_take = 0 then
    return jsonb_build_object('applied', false, 'balance', v_balance, 'revoked', 0);
  end if;

  v_result := public.apply_credit_delta(
    p_user_id, -v_take, 'revocation', null, p_external_id,
    coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object('requested', p_amount)
  );

  return v_result || jsonb_build_object(
    'revoked', case when (v_result ->> 'applied')::boolean then v_take else 0 end
  );
end
$$;

create or replace function public.set_plan(
  p_user_id    uuid,
  p_plan       public.plan_tier,
  p_expires_at timestamptz default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
  set plan = p_plan,
      plan_expires_at = case when p_plan = 'free' then null else p_expires_at end
  where id = p_user_id;
end
$$;

-- ---------------------------------------------------------------------------
-- New user → profile + sign-up bonus
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bonus integer;
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;

  select signup_bonus_credits into v_bonus from public.app_config where id;
  if coalesce(v_bonus, 0) > 0 then
    perform public.apply_credit_delta(
      new.id, v_bonus, 'signup_bonus', null, 'signup:' || new.id::text, '{}'::jsonb
    );
  end if;

  return new;
end
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- create_job: validates everything, charges credits, creates the job.
-- Idempotent on (user_id, idempotency_key): retrying the same request returns
-- the existing job instead of charging twice.
-- Errors are raised with stable codes that the edge function maps to HTTP.
-- ---------------------------------------------------------------------------
create or replace function public.create_job(
  p_user_id          uuid,
  p_preset_id        text,
  p_idempotency_key  uuid,
  p_user_prompt      text default null,
  p_input_image_path text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile     public.profiles;
  v_preset      public.presets;
  v_cfg         public.app_config;
  v_job         public.jobs;
  v_is_pro      boolean;
  v_active      integer;
  v_recent      integer;
  v_limit       integer;
  v_user_prompt text;
  v_prompt      text;
begin
  -- lock the profile: serialises all job creation for this user
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'profile_not_found';
  end if;

  select * into v_job
  from public.jobs
  where user_id = p_user_id and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('created', false, 'job', to_jsonb(v_job));
  end if;

  if v_profile.is_blocked then
    raise exception 'account_blocked';
  end if;

  select * into v_preset from public.presets where id = p_preset_id and is_active;
  if not found then
    raise exception 'preset_not_found';
  end if;

  v_is_pro := v_profile.plan = 'pro'
              and (v_profile.plan_expires_at is null or v_profile.plan_expires_at > now());

  if v_preset.pro_only and not v_is_pro then
    raise exception 'pro_required';
  end if;

  v_user_prompt := nullif(btrim(regexp_replace(coalesce(p_user_prompt, ''), '\s+', ' ', 'g')), '');

  if v_user_prompt is not null and char_length(v_user_prompt) > 500 then
    raise exception 'prompt_too_long';
  end if;
  if v_preset.prompt_required and (v_user_prompt is null or char_length(v_user_prompt) < 3) then
    raise exception 'prompt_required';
  end if;

  if v_preset.mode = 'image' and p_input_image_path is null then
    raise exception 'image_required';
  end if;
  if v_preset.mode = 'text' and p_input_image_path is not null then
    raise exception 'image_not_allowed';
  end if;
  if p_input_image_path is not null and (
       split_part(p_input_image_path, '/', 1) <> p_user_id::text
       or position('..' in p_input_image_path) > 0
     ) then
    raise exception 'invalid_image_path';
  end if;

  select * into v_cfg from public.app_config where id;

  select count(*) into v_active
  from public.jobs
  where user_id = p_user_id and status in ('pending', 'running');
  if v_active >= v_cfg.max_active_jobs then
    raise exception 'too_many_active_jobs';
  end if;

  v_limit := case when v_is_pro then v_cfg.pro_daily_limit else v_cfg.free_daily_limit end;
  select count(*) into v_recent
  from public.jobs
  where user_id = p_user_id
    and created_at > now() - interval '24 hours'
    and status <> 'failed';                       -- failed jobs were refunded, don't count them
  if v_recent >= v_limit then
    raise exception 'daily_limit_reached';
  end if;

  if v_profile.credits < v_preset.credit_cost then
    raise exception 'insufficient_credits';
  end if;

  -- render the prompt
  v_prompt := replace(v_preset.prompt_template, '{{prompt}}', coalesce(v_user_prompt, v_preset.default_prompt));
  v_prompt := btrim(regexp_replace(v_prompt, '\s+', ' ', 'g'));
  v_prompt := regexp_replace(v_prompt, '^[\s\.,;:]+', '');

  insert into public.jobs (
    user_id, preset_id, idempotency_key, model, prompt, user_prompt,
    input_params, image_field, input_image_path, credit_cost
  ) values (
    p_user_id, v_preset.id, p_idempotency_key, v_preset.model, v_prompt, v_user_prompt,
    v_preset.params, v_preset.image_field, p_input_image_path, v_preset.credit_cost
  )
  returning * into v_job;

  perform public.apply_credit_delta(
    p_user_id, -v_preset.credit_cost, 'generation', v_job.id, null,
    jsonb_build_object('preset_id', v_preset.id)
  );

  return jsonb_build_object('created', true, 'job', to_jsonb(v_job));
end
$$;

-- ---------------------------------------------------------------------------
-- Job lifecycle
--   pending ──submit──▶ running ──▶ succeeded
--      │                  │
--      └──────────────────┴──▶ failed (+ automatic refund, exactly once)
-- ---------------------------------------------------------------------------
create or replace function public.mark_job_submitted(
  p_job_id       uuid,
  p_request_id   text,
  p_status_url   text,
  p_response_url text,
  p_cancel_url   text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.jobs
  set status                = 'running',
      provider_request_id   = p_request_id,
      provider_status_url   = p_status_url,
      provider_response_url = p_response_url,
      provider_cancel_url   = p_cancel_url,
      submitted_at          = now()
  where id = p_job_id and status = 'pending';
  return found;
end
$$;

-- Lease so the webhook and the reconciler never finalise the same job at once.
-- Returns the job as jsonb, or null if someone else holds the lease / job is done.
create or replace function public.claim_job_lease(
  p_job_id  uuid,
  p_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.jobs;
begin
  update public.jobs
  set lease_until       = now() + make_interval(secs => p_seconds),
      finalize_attempts = finalize_attempts + 1
  where id = p_job_id
    and status = 'running'
    and (lease_until is null or lease_until < now())
  returning * into v_job;

  if not found then
    return null;
  end if;
  return to_jsonb(v_job);
end
$$;

create or replace function public.release_job_lease(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.jobs
  set lease_until = null,
      checked_at  = now()
  where id = p_job_id and status = 'running';
end
$$;

create or replace function public.complete_job(
  p_job_id      uuid,
  p_output_path text,
  p_output_meta jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.jobs
  set status       = 'succeeded',
      output_path  = p_output_path,
      output_meta  = coalesce(p_output_meta, '{}'::jsonb),
      error        = null,
      completed_at = now(),
      lease_until  = null,
      checked_at   = now()
  where id = p_job_id and status = 'running';
  return found;
end
$$;

create or replace function public.fail_job(
  p_job_id uuid,
  p_error  text,
  p_refund boolean default true
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.jobs;
begin
  update public.jobs
  set status       = 'failed',
      error        = left(coalesce(p_error, 'unknown_error'), 1000),
      completed_at = now(),
      lease_until  = null,
      checked_at   = now()
  where id = p_job_id and status in ('pending', 'running')
  returning * into v_job;

  if not found then
    return false;
  end if;

  if p_refund then
    perform public.apply_credit_delta(
      v_job.user_id, v_job.credit_cost, 'refund', v_job.id, null,
      jsonb_build_object('error', left(coalesce(p_error, ''), 200))
    );
  end if;

  return true;
end
$$;

-- ---------------------------------------------------------------------------
-- Reconciler helpers (called every minute by pg_cron → reconcile-jobs)
-- ---------------------------------------------------------------------------
create or replace function public.jobs_due_for_reconcile(p_limit integer default 25)
returns setof public.jobs
language sql
security definer
set search_path = ''
stable
as $$
  select *
  from public.jobs
  where (
          status = 'running'
          and submitted_at < now() - interval '45 seconds'
          and (lease_until is null or lease_until < now())
          and (checked_at is null or checked_at < now() - interval '45 seconds')
        )
     or (
          status = 'pending'
          and created_at < now() - interval '3 minutes'
        )
  order by coalesce(checked_at, submitted_at, created_at)
  limit greatest(1, least(p_limit, 100));
$$;

create or replace function public.inputs_due_for_purge(p_limit integer default 50)
returns table (job_id uuid, input_image_path text)
language sql
security definer
set search_path = ''
stable
as $$
  select j.id, j.input_image_path
  from public.jobs j
  cross join public.app_config c
  where c.id
    and j.input_image_path is not null
    and j.input_purged_at is null
    and j.status in ('succeeded', 'failed')
    and j.completed_at < now() - make_interval(days => c.input_retention_days)
  order by j.completed_at
  limit greatest(1, least(p_limit, 500));
$$;

create or replace function public.mark_inputs_purged(p_job_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.jobs
  set input_purged_at = now()
  where id = any (p_job_ids) and input_purged_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- ---------------------------------------------------------------------------
-- RevenueCat event log (dedupe + audit trail)
-- ---------------------------------------------------------------------------
create or replace function public.record_revenuecat_event(
  p_event_id    text,
  p_type        text,
  p_app_user_id text,
  p_environment text,
  p_payload     jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_processed_at timestamptz;
begin
  insert into public.revenuecat_events (id, type, app_user_id, environment, payload)
  values (p_event_id, p_type, p_app_user_id, p_environment, p_payload)
  on conflict (id) do nothing;

  select processed_at into v_processed_at from public.revenuecat_events where id = p_event_id;
  return jsonb_build_object('already_processed', v_processed_at is not null);
end
$$;

create or replace function public.finish_revenuecat_event(
  p_event_id text,
  p_user_id  uuid,
  p_outcome  text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.revenuecat_events
  set user_id = p_user_id,
      outcome = left(p_outcome, 500),
      processed_at = now()
  where id = p_event_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Lock down: none of these are callable from the app (anon/authenticated).
-- Only service_role (edge functions) may execute them.
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'apply_credit_delta', 'grant_credits', 'revoke_credits', 'set_plan',
        'handle_new_user', 'create_job', 'mark_job_submitted', 'claim_job_lease',
        'release_job_lease', 'complete_job', 'fail_job', 'jobs_due_for_reconcile',
        'inputs_due_for_purge', 'mark_inputs_purged', 'record_revenuecat_event',
        'finish_revenuecat_event', 'touch_updated_at'
      )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end
$$;
