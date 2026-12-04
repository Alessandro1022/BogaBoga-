import type { JobListItem } from '@/types/db';

import { forgetMedia } from './media';
import { supabase } from './supabase';

/** Deletes a finished job and its video (RLS only allows succeeded/failed jobs). */
export async function deleteJob(job: Pick<JobListItem, 'id' | 'output_path'>): Promise<void> {
  if (job.output_path) {
    await supabase.storage.from('videos').remove([job.output_path]);
    forgetMedia(job.output_path);
  }
  const { error } = await supabase.from('jobs').delete().eq('id', job.id);
  if (error) throw new Error(error.message);
}
