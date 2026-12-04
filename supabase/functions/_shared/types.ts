export type JobStatus = "pending" | "running" | "succeeded" | "failed";

/** Row of public.jobs (as returned by the SQL functions via to_jsonb). */
export interface Job {
  id: string;
  user_id: string;
  preset_id: string;
  idempotency_key: string;
  status: JobStatus;
  model: string;
  prompt: string;
  user_prompt: string | null;
  input_params: Record<string, unknown>;
  image_field: string;
  input_image_path: string | null;
  input_purged_at: string | null;
  credit_cost: number;
  provider: string;
  provider_request_id: string | null;
  provider_status_url: string | null;
  provider_response_url: string | null;
  provider_cancel_url: string | null;
  output_path: string | null;
  output_meta: Record<string, unknown> | null;
  error: string | null;
  lease_until: string | null;
  finalize_attempts: number;
  checked_at: string | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  completed_at: string | null;
}

/** What the app gets back from generate (no provider internals). */
export interface PublicJob {
  id: string;
  preset_id: string;
  status: JobStatus;
  user_prompt: string | null;
  credit_cost: number;
  output_path: string | null;
  created_at: string;
}

export function toPublicJob(job: Job): PublicJob {
  return {
    id: job.id,
    preset_id: job.preset_id,
    status: job.status,
    user_prompt: job.user_prompt,
    credit_cost: job.credit_cost,
    output_path: job.output_path,
    created_at: job.created_at,
  };
}

export interface CreateJobResult {
  created: boolean;
  job: Job;
}
