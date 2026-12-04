-- Second video provider: Alibaba Cloud Model Studio (DashScope) for the Wan
-- models. New Model Studio accounts in the Singapore region get a free quota
-- per model (valid 90 days), so these presets are the cheap test path.
--
-- presets.provider decides which API a preset runs on; create_job copies it
-- onto the job via a trigger (so create_job itself stays unchanged).

alter table public.presets
  add column if not exists provider text not null default 'fal';

alter table public.presets
  drop constraint if exists presets_provider_check;
alter table public.presets
  add constraint presets_provider_check check (provider in ('fal', 'dashscope'));

alter table public.jobs
  drop constraint if exists jobs_provider_check;
alter table public.jobs
  add constraint jobs_provider_check check (provider in ('fal', 'dashscope'));

create or replace function public.jobs_set_provider()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  select p.provider into new.provider from public.presets p where p.id = new.preset_id;
  new.provider := coalesce(new.provider, 'fal');
  return new;
end;
$$;

revoke all on function public.jobs_set_provider() from public, anon, authenticated;

drop trigger if exists jobs_set_provider on public.jobs;
create trigger jobs_set_provider before insert on public.jobs
  for each row execute function public.jobs_set_provider();

-- Cinematic Shot → Wan 2.2 text-to-video, vertical 480P, 5 s (free quota)
update public.presets set
  provider          = 'dashscope',
  model             = 'wan2.2-t2v-plus',
  image_field       = 'img_url',
  params            = '{"size": "480*832", "duration": 5, "prompt_extend": true, "watermark": false}',
  credit_cost       = 2,
  provider_cost_usd = 0
where id = 'cinematic-shot';

-- New: animate a photo with Wan 2.2 image-to-video, 480P, 5 s (free quota)
insert into public.presets (
  id, title, description, category, mode, provider, model, image_field,
  prompt_template, default_prompt, prompt_required, params,
  credit_cost, provider_cost_usd, sort_order, pro_only
) values (
  'bring-to-life', 'Bring to Life', 'Upload a photo and watch it move.', 'general', 'image',
  'dashscope', 'wan2.2-i2v-flash', 'img_url',
  '{{prompt}}. Natural, smooth motion, cinematic lighting.',
  'The subject comes to life with subtle natural movement, gentle camera push-in', false,
  '{"resolution": "480P", "duration": 5, "prompt_extend": true, "watermark": false}',
  2, 0, 5, false
)
on conflict (id) do update set
  title             = excluded.title,
  description       = excluded.description,
  mode              = excluded.mode,
  provider          = excluded.provider,
  model             = excluded.model,
  image_field       = excluded.image_field,
  prompt_template   = excluded.prompt_template,
  default_prompt    = excluded.default_prompt,
  prompt_required   = excluded.prompt_required,
  params            = excluded.params,
  credit_cost       = excluded.credit_cost,
  provider_cost_usd = excluded.provider_cost_usd,
  sort_order        = excluded.sort_order,
  pro_only          = excluded.pro_only,
  is_active         = true;
