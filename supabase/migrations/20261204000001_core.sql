-- =============================================================================
-- 001 · Core schema
-- profiles, presets, products, jobs, credit ledger, RevenueCat event log, config
-- =============================================================================

-- ---------------------------------------------------------------- enums ------
create type public.job_status    as enum ('pending', 'running', 'succeeded', 'failed');
create type public.plan_tier     as enum ('free', 'pro');
create type public.preset_mode   as enum ('text', 'image');
create type public.product_kind  as enum ('consumable', 'subscription');
create type public.ledger_reason as enum (
  'signup_bonus',      -- free credits on sign-up
  'purchase',          -- consumable credit pack
  'subscription',      -- monthly credits from a subscription
  'generation',        -- spent on a video job (negative)
  'refund',            -- job failed, credits returned
  'revocation',        -- store refund, credits taken back (negative)
  'admin_adjustment'   -- manual fix from the dashboard
);

-- ------------------------------------------------------- shared trigger ------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

-- ------------------------------------------------------------ app_config -----
-- Single-row table with tunables you can change from the dashboard without
-- redeploying anything.
create table public.app_config (
  id                    boolean primary key default true check (id),
  signup_bonus_credits  integer not null default 10  check (signup_bonus_credits >= 0),
  free_daily_limit      integer not null default 5   check (free_daily_limit >= 0),
  pro_daily_limit       integer not null default 100 check (pro_daily_limit >= 0),
  max_active_jobs       integer not null default 2   check (max_active_jobs > 0),
  input_retention_days  integer not null default 30  check (input_retention_days > 0),
  job_timeout_minutes   integer not null default 30  check (job_timeout_minutes > 0),
  updated_at            timestamptz not null default now()
);
insert into public.app_config default values;

create trigger app_config_touch before update on public.app_config
  for each row execute function public.touch_updated_at();

-- -------------------------------------------------------------- profiles -----
create table public.profiles (
  id               uuid primary key references auth.users (id) on delete cascade,
  credits          integer not null default 0 check (credits >= 0),
  plan             public.plan_tier not null default 'free',
  plan_expires_at  timestamptz,
  is_blocked       boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- --------------------------------------------------------------- presets -----
-- A preset is the product: a fixed model + fixed parameters + a prompt
-- template. Users only fill in {{prompt}} and (optionally) an image, so they
-- can never pick an expensive model/duration for a cheap price.
create table public.presets (
  id                 text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  title              text not null,
  description        text not null default '',
  category           text not null default 'general',
  mode               public.preset_mode not null,
  model              text not null,                          -- fal endpoint id
  image_field        text not null default 'image_url',      -- input field for the image
  prompt_template    text not null check (position('{{prompt}}' in prompt_template) > 0),
  default_prompt     text not null default '',               -- used when the user leaves prompt empty
  prompt_required    boolean not null default false,
  params             jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object'),
  credit_cost        integer not null check (credit_cost > 0),
  provider_cost_usd  numeric(10, 4),                         -- what one run costs you (margin tracking)
  preview_video_url  text,
  thumbnail_url      text,
  sort_order         integer not null default 100,
  is_active          boolean not null default true,
  pro_only           boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint presets_text_needs_prompt check (mode = 'image' or prompt_required),
  constraint presets_image_needs_default check (mode = 'text' or length(btrim(default_prompt)) > 0)
);

create index presets_listing_idx on public.presets (is_active, sort_order);

create trigger presets_touch before update on public.presets
  for each row execute function public.touch_updated_at();

-- -------------------------------------------------------------- products -----
-- Maps App Store product ids (configured in RevenueCat) to credits.
create table public.products (
  store_product_id  text primary key,
  kind              public.product_kind not null,
  credits           integer not null check (credits > 0),
  title             text not null,
  sort_order        integer not null default 100,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now()
);

-- ------------------------------------------------------------------ jobs -----
create table public.jobs (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null references public.profiles (id) on delete cascade,
  preset_id              text not null references public.presets (id) on update cascade,
  idempotency_key        uuid not null,
  status                 public.job_status not null default 'pending',

  -- snapshot of what was sent (presets can change later)
  model                  text not null,
  prompt                 text not null,          -- final rendered prompt
  user_prompt            text,                   -- what the user typed
  input_params           jsonb not null default '{}'::jsonb,
  image_field            text not null default 'image_url',
  input_image_path       text,                   -- object path in the "inputs" bucket
  input_purged_at        timestamptz,
  credit_cost            integer not null check (credit_cost > 0),

  -- provider bookkeeping
  provider               text not null default 'fal',
  provider_request_id    text unique,
  provider_status_url    text,
  provider_response_url  text,
  provider_cancel_url    text,

  -- result
  output_path            text,                   -- object path in the "videos" bucket
  output_meta            jsonb,
  error                  text,

  -- finalisation lease (webhook and reconciler never process the same job twice)
  lease_until            timestamptz,
  finalize_attempts      integer not null default 0,
  checked_at             timestamptz,

  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  submitted_at           timestamptz,
  completed_at           timestamptz,

  unique (user_id, idempotency_key),
  constraint jobs_image_path_owner check (
    input_image_path is null
    or (split_part(input_image_path, '/', 1) = user_id::text and position('..' in input_image_path) = 0)
  )
);

create index jobs_user_created_idx on public.jobs (user_id, created_at desc);
create index jobs_active_idx       on public.jobs (status, submitted_at) where status in ('pending', 'running');
create index jobs_purge_idx        on public.jobs (completed_at)
  where input_image_path is not null and input_purged_at is null;

create trigger jobs_touch before update on public.jobs
  for each row execute function public.touch_updated_at();

-- --------------------------------------------------------- credit_ledger -----
-- Append-only. profiles.credits is a cached balance; the ledger is the truth.
create table public.credit_ledger (
  id             bigint generated always as identity primary key,
  user_id        uuid not null references public.profiles (id) on delete cascade,
  delta          integer not null check (delta <> 0),
  balance_after  integer not null check (balance_after >= 0),
  reason         public.ledger_reason not null,
  job_id         uuid references public.jobs (id) on delete set null,
  external_id    text,                    -- e.g. RevenueCat event id → idempotency
  metadata       jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);

-- idempotency guards: one purchase per store event, one charge + one refund per job
create unique index credit_ledger_external_uq on public.credit_ledger (reason, external_id)
  where external_id is not null;
create unique index credit_ledger_job_uq on public.credit_ledger (job_id, reason)
  where job_id is not null;
create index credit_ledger_user_idx on public.credit_ledger (user_id, created_at desc);

-- ---------------------------------------------------- revenuecat_events ------
create table public.revenuecat_events (
  id            text primary key,          -- RevenueCat event.id
  type          text not null,
  app_user_id   text,
  user_id       uuid references public.profiles (id) on delete set null,
  environment   text,
  payload       jsonb not null,
  outcome       text,
  processed_at  timestamptz,
  received_at   timestamptz not null default now()
);
