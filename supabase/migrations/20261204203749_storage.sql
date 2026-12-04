-- =============================================================================
-- 004 · Storage
--   inputs  (private) – user uploads, path: <user_id>/<uuid>.jpg
--   videos  (private) – finished clips, path: <user_id>/<job_id>.mp4
--   assets  (public)  – preset thumbnails / preview loops that you upload
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('inputs', 'inputs', false,  10 * 1024 * 1024, array['image/jpeg', 'image/png', 'image/webp']),
  ('videos', 'videos', false, 200 * 1024 * 1024, array['video/mp4', 'video/quicktime', 'video/webm']),
  ('assets', 'assets', true,   50 * 1024 * 1024, array['image/jpeg', 'image/png', 'image/webp', 'video/mp4'])
on conflict (id) do nothing;

-- inputs: users upload, read and delete inside their own folder ----------------
create policy inputs_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'inputs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy inputs_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'inputs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy inputs_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'inputs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- videos: written by the backend only; users can read/delete their own --------
create policy videos_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'videos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy videos_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'videos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
