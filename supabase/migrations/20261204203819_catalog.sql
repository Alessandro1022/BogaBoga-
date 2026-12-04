-- =============================================================================
-- 006 · Starter catalogue: presets + store products
--
-- Credit math (Dec 2026 fal list prices, 1 credit sold ≈ $0.05):
--   MiniMax H3 Max Turbo 480P  $0.025/s × 5 s = $0.125 →  5 credits
--   MiniMax H3 Max Turbo 768P  $0.040/s × 5 s = $0.200 →  8 credits
--   Wan 2.5 480p               $0.050/s × 5 s = $0.250 → 10 credits
--   Kling 2.5 Turbo Pro        $0.070/s × 5 s = $0.350 → 14 credits
-- ≈ 2× markup. Re-check provider prices before launch – they change often.
-- Edit/extend presets later from the Supabase table editor; no deploy needed.
-- =============================================================================

insert into public.presets (
  id, title, description, category, mode, model, image_field,
  prompt_template, default_prompt, prompt_required, params,
  credit_cost, provider_cost_usd, sort_order, pro_only
) values
(
  'slow-push-in', 'Slow Push-In', 'Smooth cinematic dolly toward your subject.', 'camera', 'image',
  'minimax/h3-max-turbo/image-to-video', 'image_url',
  '{{prompt}}. The camera performs a slow, smooth dolly push-in toward the subject, cinematic lighting, shallow depth of field.',
  'The subject of the photo', false,
  '{"duration": 5, "resolution": "768P", "prompt_expansion_mode": "balanced"}',
  8, 0.200, 10, false
),
(
  'crash-zoom', 'Crash Zoom', 'A fast, punchy zoom straight into the subject.', 'camera', 'image',
  'minimax/h3-max-turbo/image-to-video', 'image_url',
  '{{prompt}}. Sudden fast crash zoom straight into the subject with dramatic energy and slight motion blur, then the camera holds steady.',
  'The subject of the photo', false,
  '{"duration": 5, "resolution": "768P", "prompt_expansion_mode": "balanced"}',
  8, 0.200, 20, false
),
(
  'handheld', 'Handheld Vlog', 'Natural handheld motion, like it was filmed on a phone.', 'style', 'image',
  'minimax/h3-max-turbo/image-to-video', 'image_url',
  '{{prompt}}. Natural handheld camera with subtle shake, the subject moves naturally, realistic phone footage.',
  'The person in the photo', false,
  '{"duration": 5, "resolution": "480P", "prompt_expansion_mode": "balanced"}',
  5, 0.125, 30, false
),
(
  'orbit', 'Orbit', 'The camera circles around your subject.', 'camera', 'image',
  'fal-ai/kling-video/v2.5-turbo/pro/image-to-video', 'image_url',
  '{{prompt}}. The camera orbits smoothly around the subject in one continuous arc, the subject stays centered and sharp, cinematic.',
  'The subject of the photo', false,
  '{"duration": "5", "negative_prompt": "blur, distort, low quality, warped face", "cfg_scale": 0.5}',
  14, 0.350, 40, false
),
(
  'drone-reveal', 'Drone Reveal', 'Pull back and rise to reveal the whole scene.', 'camera', 'image',
  'fal-ai/kling-video/v2.5-turbo/pro/image-to-video', 'image_url',
  '{{prompt}}. The camera pulls back and rises like a drone, revealing the wider environment around the subject, smooth aerial movement.',
  'The scene in the photo', false,
  '{"duration": "5", "negative_prompt": "blur, distort, low quality", "cfg_scale": 0.5}',
  14, 0.350, 50, true
),
(
  'anime-motion', 'Anime Motion', 'Turns your photo into a hand-drawn anime shot.', 'style', 'image',
  'fal-ai/wan-25-preview/image-to-video', 'image_url',
  '{{prompt}}. Animated in a vibrant hand-drawn anime style with expressive motion and a dynamic camera.',
  'The subject of the photo', false,
  '{"duration": "5", "resolution": "480p", "enable_prompt_expansion": true, "negative_prompt": "low quality, blurry, distorted"}',
  10, 0.250, 60, false
),
(
  'cinematic-shot', 'Cinematic Shot', 'Describe any scene and get a vertical cinematic clip.', 'text', 'text',
  'minimax/h3-max-turbo/text-to-video', 'image_url',
  '{{prompt}}. Cinematic, highly detailed, natural lighting, smooth camera movement.',
  '', true,
  '{"duration": 5, "resolution": "768P", "aspect_ratio": "9:16", "prompt_expansion_mode": "balanced"}',
  8, 0.200, 70, false
)
on conflict (id) do update set
  title             = excluded.title,
  description       = excluded.description,
  category          = excluded.category,
  mode              = excluded.mode,
  model             = excluded.model,
  image_field       = excluded.image_field,
  prompt_template   = excluded.prompt_template,
  default_prompt    = excluded.default_prompt,
  prompt_required   = excluded.prompt_required,
  params            = excluded.params,
  credit_cost       = excluded.credit_cost,
  provider_cost_usd = excluded.provider_cost_usd,
  sort_order        = excluded.sort_order,
  pro_only          = excluded.pro_only;

-- Product ids must match App Store Connect + RevenueCat exactly.
insert into public.products (store_product_id, kind, credits, title, sort_order) values
  ('credits_100', 'consumable',   100, '100 credits',          10),
  ('credits_550', 'consumable',   550, '550 credits',          20),
  ('pro_monthly', 'subscription', 200, 'Pro · 200 credits/mo', 30)
on conflict (store_product_id) do update set
  kind       = excluded.kind,
  credits    = excluded.credits,
  title      = excluded.title,
  sort_order = excluded.sort_order;
