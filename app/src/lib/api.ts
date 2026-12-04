import { FunctionsHttpError } from '@supabase/supabase-js';

import type { JobStatus } from '@/types/db';

import { supabase } from './supabase';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
  }

  /** Network problems and 5xx are safe to retry with the same idempotency key. */
  get retryable(): boolean {
    return this.status === undefined || this.status >= 500;
  }
}

async function invoke<T>(name: string, body: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(name, { body });
  if (!error) return data as T;

  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response;
    let code = 'request_failed';
    let message = 'Something went wrong. Please try again.';
    try {
      const payload = (await response.json()) as { error?: string; message?: string };
      code = payload.error ?? code;
      message = payload.message ?? message;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(code, message, response.status);
  }
  throw new ApiError('network_error', 'Check your connection and try again.');
}

export type GeneratedJob = {
  id: string;
  preset_id: string;
  status: JobStatus;
  user_prompt: string | null;
  credit_cost: number;
  output_path: string | null;
  created_at: string;
};

export function generateVideo(input: {
  presetId: string;
  idempotencyKey: string;
  prompt?: string | null;
  imagePath?: string | null;
}): Promise<{ job: GeneratedJob; replayed?: boolean }> {
  return invoke('generate', {
    preset_id: input.presetId,
    idempotency_key: input.idempotencyKey,
    prompt: input.prompt ?? null,
    image_path: input.imagePath ?? null,
  });
}

export function deleteAccount(): Promise<{ ok: boolean }> {
  return invoke('delete-account');
}
