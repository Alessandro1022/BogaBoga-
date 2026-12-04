-- Behavioural tests for the credit + job logic and RLS.
-- Run with: ./scripts/test-db.sh   (spins up a throwaway Postgres)
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create schema t;

create function t.assert(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is not true then
    raise exception 'ASSERTION FAILED: %', msg;
  end if;
end $$;

-- run p_sql and require that it raises an exception whose message contains p_expected
create function t.expect_error(p_sql text, p_expected text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if position(p_expected in sqlerrm) = 0 then
      raise exception 'expected error "%" but got "%" for: %', p_expected, sqlerrm, p_sql;
    end if;
    return;
  end;
  raise exception 'expected error "%" but statement succeeded: %', p_expected, p_sql;
end $$;

create function t.credits(p uuid) returns integer language sql as $$
  select credits from public.profiles where id = p
$$;

create function t.ledger_sum(p uuid) returns integer language sql as $$
  select coalesce(sum(delta), 0)::integer from public.credit_ledger where user_id = p
$$;

-- fixed ids
create function t.a() returns uuid language sql immutable as $$ select '11111111-1111-1111-1111-111111111111'::uuid $$;
create function t.b() returns uuid language sql immutable as $$ select '22222222-2222-2222-2222-222222222222'::uuid $$;

grant usage on schema t to public;
grant execute on all functions in schema t to public;

-- =============================================================== sign-up ====
insert into auth.users (id, email) values (t.a(), 'a@example.com'), (t.b(), 'b@example.com');

select t.assert(t.credits(t.a()) = 10, 'signup bonus gives 10 credits');
select t.assert(t.ledger_sum(t.a()) = 10, 'ledger matches balance after signup');
select t.assert(
  (select count(*) from public.credit_ledger where user_id = t.a() and reason = 'signup_bonus') = 1,
  'exactly one signup ledger row');

-- ======================================================= create_job rules ===
select t.expect_error($$ select public.create_job(t.a(), 'slow-push-in', gen_random_uuid()) $$, 'image_required');
select t.expect_error($$ select public.create_job(t.a(), 'nope', gen_random_uuid()) $$, 'preset_not_found');
select t.expect_error($$ select public.create_job(t.a(), 'cinematic-shot', gen_random_uuid(), '  ') $$, 'prompt_required');
select t.expect_error($$ select public.create_job(t.a(), 'cinematic-shot', gen_random_uuid(), 'a city', '11111111-1111-1111-1111-111111111111/x.jpg') $$, 'image_not_allowed');
select t.expect_error($$ select public.create_job(t.a(), 'slow-push-in', gen_random_uuid(), null, '22222222-2222-2222-2222-222222222222/x.jpg') $$, 'invalid_image_path');
select t.expect_error($$ select public.create_job(t.a(), 'slow-push-in', gen_random_uuid(), null, '11111111-1111-1111-1111-111111111111/../x.jpg') $$, 'invalid_image_path');
select t.expect_error($$ select public.create_job(t.a(), 'drone-reveal', gen_random_uuid(), null, '11111111-1111-1111-1111-111111111111/x.jpg') $$, 'pro_required');
select t.expect_error($$ select public.create_job(t.a(), 'cinematic-shot', gen_random_uuid(), repeat('x', 501)) $$, 'prompt_too_long');
select t.assert(t.credits(t.a()) = 10, 'failed validations never charge');

-- ======================================================= happy path ========
do $$
declare
  r jsonb;
  r2 jsonb;
  k uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
begin
  r := public.create_job(t.a(), 'slow-push-in', k, null, t.a()::text || '/one.jpg');
  perform t.assert((r ->> 'created')::boolean, 'job created');
  perform t.assert(t.credits(t.a()) = 2, 'charged 8 credits');
  perform t.assert(r -> 'job' ->> 'status' = 'pending', 'starts pending');
  perform t.assert(
    r -> 'job' ->> 'prompt' like 'The subject of the photo. The camera performs a slow%',
    'default prompt rendered: ' || (r -> 'job' ->> 'prompt'));
  perform t.assert((r -> 'job' -> 'input_params' ->> 'resolution') = '768P', 'params snapshotted');

  -- idempotent replay: same key → same job, no second charge
  r2 := public.create_job(t.a(), 'slow-push-in', k, null, t.a()::text || '/one.jpg');
  perform t.assert(not (r2 ->> 'created')::boolean, 'replay not created');
  perform t.assert(r2 -> 'job' ->> 'id' = r -> 'job' ->> 'id', 'replay returns same job');
  perform t.assert(t.credits(t.a()) = 2, 'replay not charged');
end $$;

select t.expect_error(
  $$ select public.create_job(t.a(), 'slow-push-in', gen_random_uuid(), null, '11111111-1111-1111-1111-111111111111/two.jpg') $$,
  'insufficient_credits');

-- ============================================== purchases are idempotent ===
do $$
declare r jsonb;
begin
  r := public.grant_credits(t.a(), 100, 'purchase', 'rc-evt-1');
  perform t.assert((r ->> 'applied')::boolean, 'grant applied');
  r := public.grant_credits(t.a(), 100, 'purchase', 'rc-evt-1');
  perform t.assert(not (r ->> 'applied')::boolean, 'duplicate grant ignored');
  perform t.assert(t.credits(t.a()) = 102, 'balance 102 after one grant');
  perform t.assert(t.ledger_sum(t.a()) = t.credits(t.a()), 'ledger == balance');
end $$;

select t.expect_error($$ select public.grant_credits(t.a(), 5, 'generation', 'x') $$, 'invalid_reason');
select t.expect_error($$ select public.grant_credits(t.a(), 0, 'purchase', 'x') $$, 'invalid_amount');

-- ============================================== lifecycle + leases =========
do $$
declare
  j uuid := (select id from public.jobs where idempotency_key = 'aaaaaaaa-0000-0000-0000-000000000001');
  l jsonb;
begin
  perform t.assert(public.mark_job_submitted(j, 'req-1', 'https://s', 'https://r', 'https://c'), 'submitted');
  perform t.assert(not public.mark_job_submitted(j, 'req-x', 'a', 'b', 'c'), 'cannot submit twice');

  l := public.claim_job_lease(j, 60);
  perform t.assert(l is not null and l ->> 'id' = j::text, 'lease claimed');
  perform t.assert(public.claim_job_lease(j, 60) is null, 'lease is exclusive');
  perform public.release_job_lease(j);
  perform t.assert(public.claim_job_lease(j, 60) is not null, 'lease re-claimable after release');

  perform t.assert(public.complete_job(j, t.a()::text || '/' || j || '.mp4', '{"w":1}'), 'completed');
  perform t.assert(not public.complete_job(j, 'x', '{}'), 'complete is one-shot');
  perform t.assert(not public.fail_job(j, 'late error'), 'cannot fail a succeeded job');
  perform t.assert(public.claim_job_lease(j, 60) is null, 'no lease on finished job');
  perform t.assert(t.credits(t.a()) = 102, 'no refund for succeeded job');
end $$;

-- ============================================== failure → refund once ======
do $$
declare
  r jsonb;
  j uuid;
begin
  r := public.create_job(t.a(), 'handheld', gen_random_uuid(), 'me waving', t.a()::text || '/three.jpg');
  j := (r -> 'job' ->> 'id')::uuid;
  perform t.assert(t.credits(t.a()) = 97, 'charged 5');
  perform t.assert(r -> 'job' ->> 'prompt' like 'me waving. Natural handheld%', 'user prompt used');
  perform public.mark_job_submitted(j, 'req-2', 's', 'r', 'c');

  perform t.assert(public.fail_job(j, 'provider exploded'), 'failed');
  perform t.assert(t.credits(t.a()) = 102, 'refunded');
  perform t.assert(not public.fail_job(j, 'again'), 'fail is one-shot');
  perform t.assert(t.credits(t.a()) = 102, 'refund exactly once');
  perform t.assert(
    (select count(*) from public.credit_ledger where job_id = j and reason = 'refund') = 1,
    'one refund ledger row');
  perform t.assert(t.ledger_sum(t.a()) = t.credits(t.a()), 'ledger == balance after refund');
end $$;

-- pending job that never got submitted can also be failed + refunded
do $$
declare r jsonb;
begin
  r := public.create_job(t.a(), 'handheld', gen_random_uuid(), null, t.a()::text || '/four.jpg');
  perform t.assert(public.fail_job((r -> 'job' ->> 'id')::uuid, 'submit_failed'), 'pending → failed');
  perform t.assert(t.credits(t.a()) = 102, 'pending failure refunded');
end $$;

-- ============================================== limits =====================
update public.app_config set free_daily_limit = 3, max_active_jobs = 1;

do $$
declare r jsonb;
begin
  -- today: 1 succeeded (counts) + 2 failed (don't count) → 1 used of 3
  r := public.create_job(t.a(), 'handheld', gen_random_uuid(), null, t.a()::text || '/five.jpg');
  perform t.assert((r ->> 'created')::boolean, 'third job allowed');
end $$;

select t.expect_error(
  $$ select public.create_job(t.a(), 'handheld', gen_random_uuid(), null, '11111111-1111-1111-1111-111111111111/six.jpg') $$,
  'too_many_active_jobs');

update public.app_config set max_active_jobs = 5;

do $$
declare r jsonb;
begin
  r := public.create_job(t.a(), 'handheld', gen_random_uuid(), null, t.a()::text || '/seven.jpg');
  perform t.assert((r ->> 'created')::boolean, 'fourth job allowed (3 of 3 used)');
end $$;

select t.expect_error(
  $$ select public.create_job(t.a(), 'handheld', gen_random_uuid(), null, '11111111-1111-1111-1111-111111111111/eight.jpg') $$,
  'daily_limit_reached');

update public.app_config set free_daily_limit = 5, max_active_jobs = 2;

-- ============================================== pro plan ===================
select public.set_plan(t.a(), 'pro', now() + interval '30 days');
do $$
declare r jsonb;
begin
  update public.jobs set status = 'succeeded', completed_at = now() where user_id = t.a() and status = 'pending';
  r := public.create_job(t.a(), 'drone-reveal', gen_random_uuid(), null, t.a()::text || '/nine.jpg');
  perform t.assert((r ->> 'created')::boolean, 'pro can use pro_only preset');
end $$;
select public.set_plan(t.a(), 'pro', now() - interval '1 day');
select t.expect_error(
  $$ select public.create_job(t.a(), 'drone-reveal', gen_random_uuid(), null, '11111111-1111-1111-1111-111111111111/ten.jpg') $$,
  'pro_required');
select public.set_plan(t.a(), 'free');
select t.assert((select plan_expires_at is null from public.profiles where id = t.a()), 'free clears expiry');

-- ============================================== revocation clamps ==========
do $$
declare
  r jsonb;
  before integer := t.credits(t.b());
begin
  r := public.revoke_credits(t.b(), 1000, 'refund-evt-1');
  perform t.assert((r ->> 'revoked')::integer = before, 'revokes only what exists');
  perform t.assert(t.credits(t.b()) = 0, 'never negative');
  r := public.revoke_credits(t.b(), 1000, 'refund-evt-1');
  perform t.assert((r ->> 'revoked')::integer = 0, 'replay revokes nothing');
  perform t.assert(t.ledger_sum(t.b()) = 0, 'ledger == balance for b');
end $$;

-- ============================================== blocked users ==============
update public.profiles set is_blocked = true where id = t.b();
select public.grant_credits(t.b(), 50, 'admin_adjustment', 'adm-1');
select t.expect_error(
  $$ select public.create_job(t.b(), 'cinematic-shot', gen_random_uuid(), 'a quiet harbour at dawn') $$,
  'account_blocked');
update public.profiles set is_blocked = false where id = t.b();

-- text preset renders the user prompt
do $$
declare r jsonb;
begin
  r := public.create_job(t.b(), 'cinematic-shot', gen_random_uuid(), '   a quiet   harbour at dawn  ');
  perform t.assert(r -> 'job' ->> 'prompt' = 'a quiet harbour at dawn. Cinematic, highly detailed, natural lighting, smooth camera movement.',
    'prompt normalised: ' || (r -> 'job' ->> 'prompt'));
  perform t.assert(r -> 'job' ->> 'user_prompt' = 'a quiet harbour at dawn', 'user prompt normalised');
  -- provider is copied from the preset
  perform t.assert(r -> 'job' ->> 'provider' = 'dashscope', 'wan preset runs on dashscope');
  perform t.assert(r -> 'job' ->> 'model' = 'wan2.2-t2v-plus', 'wan model snapshotted');
  perform t.assert(r -> 'job' -> 'input_params' ->> 'size' = '480*832', 'wan params snapshotted');
end $$;

do $$
begin
  perform t.assert((select provider from public.presets where id = 'slow-push-in') = 'fal', 'fal presets untouched');
  perform t.assert((select provider from public.presets where id = 'bring-to-life') = 'dashscope', 'bring-to-life on dashscope');
  perform t.expect_error($q$ update public.presets set provider = 'nope' where id = 'orbit' $q$, 'presets_provider_check');
end $$;

-- ============================================== reconciler queries =========
do $$
declare
  j uuid;
  n integer;
begin
  select id into j from public.jobs where user_id = t.b() limit 1;
  perform public.mark_job_submitted(j, 'req-b', 's', 'r', 'c');
  perform t.assert(not exists (select 1 from public.jobs_due_for_reconcile(10) where id = j), 'fresh job not due');

  update public.jobs set submitted_at = now() - interval '5 minutes' where id = j;
  perform t.assert(exists (select 1 from public.jobs_due_for_reconcile(10) where id = j), 'old running job due');

  perform public.claim_job_lease(j, 300);
  perform t.assert(not exists (select 1 from public.jobs_due_for_reconcile(10) where id = j), 'leased job not due');
  perform public.release_job_lease(j);
  perform t.assert(not exists (select 1 from public.jobs_due_for_reconcile(10) where id = j), 'just-checked job not due');

  -- stale pending (submission crashed)
  update public.jobs set status = 'pending', created_at = now() - interval '10 minutes' where id = j;
  perform t.assert(exists (select 1 from public.jobs_due_for_reconcile(10) where id = j), 'stale pending job due');
  perform public.fail_job(j, 'submission_timeout');

  -- input purge
  update public.jobs set completed_at = now() - interval '40 days'
  where user_id = t.a() and status = 'succeeded';
  select count(*) into n from public.inputs_due_for_purge(100);
  perform t.assert(n >= 1, 'old inputs due for purge');
  perform public.mark_inputs_purged(array(select job_id from public.inputs_due_for_purge(100)));
  select count(*) into n from public.inputs_due_for_purge(100);
  perform t.assert(n = 0, 'purged inputs not returned again');
end $$;

-- ============================================== RevenueCat dedupe ==========
do $$
declare r jsonb;
begin
  r := public.record_revenuecat_event('evt-9', 'INITIAL_PURCHASE', t.a()::text, 'SANDBOX', '{}');
  perform t.assert(not (r ->> 'already_processed')::boolean, 'first delivery');
  perform public.finish_revenuecat_event('evt-9', t.a(), 'granted');
  r := public.record_revenuecat_event('evt-9', 'INITIAL_PURCHASE', t.a()::text, 'SANDBOX', '{}');
  perform t.assert((r ->> 'already_processed')::boolean, 'redelivery detected');
end $$;

-- ============================================== reconciler config ==========
select public.configure_reconciler('https://abcdefghijklmnopqrst.supabase.co', repeat('a', 64));
select public.configure_reconciler('https://abcdefghijklmnopqrst.supabase.co', repeat('b', 64));
select t.assert((select count(*) from vault.secrets) = 2, 'vault has exactly two secrets after re-run');
select t.assert((select secret from vault.secrets where name = 'cron_secret') = repeat('b', 64), 'cron secret updated');
select t.expect_error($$ select public.configure_reconciler('not a url', repeat('a', 64)) $$, 'invalid_project_url');
select t.expect_error($$ select public.configure_reconciler('https://x.supabase.co', 'short') $$, 'cron_secret_too_short');

-- ============================================== app secrets (Vault) ========
delete from vault.secrets;
do $$
declare r jsonb;
begin
  r := public.ensure_app_secrets('https://abcdefghijklmnopqrst.supabase.co');
  perform t.assert(jsonb_array_length(r -> 'created') = 3, 'creates 3 secrets on first run: ' || r::text);
  perform t.assert(length(public.app_secret('CRON_SECRET')) = 64, 'cron secret is 64 hex chars');
  perform t.assert(public.app_secret('WEBHOOK_SECRET') <> public.app_secret('CRON_SECRET'), 'secrets differ');
  perform t.assert(public.app_secret('project_url') is null, 'app_secret only exposes the allow-listed names');

  r := public.ensure_app_secrets('https://abcdefghijklmnopqrst.supabase.co');
  perform t.assert(jsonb_array_length(r -> 'created') = 0, 'second run creates nothing');
  perform t.assert((select count(*) from vault.secrets) = 4, 'project_url + 3 secrets');
end $$;
select t.expect_error($$ select public.ensure_app_secrets('nope') $$, 'invalid_project_url');

-- ============================================== global invariant ===========
select t.assert(
  not exists (
    select 1 from public.profiles p
    where p.credits <> (select coalesce(sum(delta), 0) from public.credit_ledger l where l.user_id = p.id)
  ),
  'every balance equals its ledger sum');

-- ============================================== RLS ========================
set role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', t.a(), 'role', 'authenticated')::text, false);

select t.assert((select count(*) from public.profiles) = 1, 'A sees only own profile');
select t.assert((select count(*) from public.jobs where user_id = t.b()) = 0, 'A cannot see B jobs');
select t.assert((select count(*) from public.jobs) > 0, 'A sees own jobs');
select t.assert((select count(*) from public.credit_ledger where user_id = t.b()) = 0, 'A cannot see B ledger');
select t.assert((select count(*) from public.presets) = 8, 'catalogue readable');
select t.expect_error($$ update public.profiles set credits = 999999 $$, 'permission denied');
select t.expect_error($$ insert into public.credit_ledger (user_id, delta, balance_after, reason) values (t.a(), 5, 5, 'purchase') $$, 'permission denied');
select t.expect_error($$ update public.jobs set status = 'succeeded' $$, 'permission denied');
select t.expect_error($$ select public.create_job(t.a(), 'handheld', gen_random_uuid()) $$, 'permission denied');
select t.expect_error($$ select public.grant_credits(t.a(), 1000, 'purchase', 'hack') $$, 'permission denied');
select t.expect_error($$ select public.apply_credit_delta(t.a(), 1000, 'purchase') $$, 'permission denied');
select t.expect_error($$ select * from public.app_config $$, 'permission denied');
select t.expect_error($$ select public.configure_reconciler('https://x.supabase.co', repeat('a', 64)) $$, 'permission denied');
select t.expect_error($$ select public.app_secret('CRON_SECRET') $$, 'permission denied');
select t.expect_error($$ select public.ensure_app_secrets('https://x.supabase.co') $$, 'permission denied');
select t.expect_error($$ truncate public.jobs $$, 'permission denied');

-- storage policies
insert into storage.objects (bucket_id, name) values ('inputs', '11111111-1111-1111-1111-111111111111/ok.jpg');
select t.expect_error(
  $$ insert into storage.objects (bucket_id, name) values ('inputs', '22222222-2222-2222-2222-222222222222/evil.jpg') $$,
  'row-level security');
select t.expect_error(
  $$ insert into storage.objects (bucket_id, name) values ('videos', '11111111-1111-1111-1111-111111111111/fake.mp4') $$,
  'row-level security');

-- delete own finished job works, running job is protected
do $$
declare n integer;
begin
  delete from public.jobs where user_id = t.a() and status = 'succeeded';
  get diagnostics n = row_count;
  perform t.assert(n > 0, 'can delete own finished jobs');
end $$;

reset role;
select set_config('request.jwt.claims', '', false);

do $$
declare
  r jsonb;
  j uuid;
  n integer;
begin
  r := public.create_job(t.a(), 'handheld', gen_random_uuid(), null, t.a()::text || '/eleven.jpg');
  j := (r -> 'job' ->> 'id')::uuid;
  execute 'set role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', t.a())::text, true);
  delete from public.jobs where id = j;
  get diagnostics n = row_count;
  execute 'reset role';
  perform t.assert(n = 0, 'cannot delete in-flight job');
end $$;

-- anon sees the catalogue but nothing personal
set role anon;
select set_config('request.jwt.claims', '', false);
select t.assert((select count(*) from public.presets) = 8, 'anon sees presets');
select t.assert((select count(*) from public.products) = 3, 'anon sees products');
select t.assert((select count(*) from public.jobs) = 0, 'anon sees no jobs');
reset role;

-- ============================================== account deletion ===========
delete from auth.users where id = t.b();
select t.assert(not exists (select 1 from public.profiles where id = t.b()), 'profile cascades');
select t.assert(not exists (select 1 from public.jobs where user_id = t.b()), 'jobs cascade');
select t.assert(not exists (select 1 from public.credit_ledger where user_id = t.b()), 'ledger cascades');

select 'ALL DATABASE TESTS PASSED' as result;
