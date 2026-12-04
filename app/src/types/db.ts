// Database types for the tables the app reads (RLS limits rows to the user).
// Regenerate the full file after schema changes with:
//   npx supabase gen types typescript --linked > src/types/db.ts

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type JobStatus = 'pending' | 'running' | 'succeeded' | 'failed';
export type PlanTier = 'free' | 'pro';
export type PresetMode = 'text' | 'image';
export type ProductKind = 'consumable' | 'subscription';

export type Profile = {
  id: string;
  credits: number;
  plan: PlanTier;
  plan_expires_at: string | null;
  is_blocked: boolean;
  created_at: string;
  updated_at: string;
};

export type Preset = {
  id: string;
  title: string;
  description: string;
  category: string;
  mode: PresetMode;
  model: string;
  image_field: string;
  prompt_template: string;
  default_prompt: string;
  prompt_required: boolean;
  params: Json;
  credit_cost: number;
  provider_cost_usd: number | null;
  preview_video_url: string | null;
  thumbnail_url: string | null;
  sort_order: number;
  is_active: boolean;
  pro_only: boolean;
  created_at: string;
  updated_at: string;
};

export type Product = {
  store_product_id: string;
  kind: ProductKind;
  credits: number;
  title: string;
  sort_order: number;
  is_active: boolean;
  created_at: string;
};

export type Job = {
  id: string;
  user_id: string;
  preset_id: string;
  idempotency_key: string;
  status: JobStatus;
  model: string;
  prompt: string;
  user_prompt: string | null;
  input_params: Json;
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
  output_meta: Json | null;
  error: string | null;
  lease_until: string | null;
  finalize_attempts: number;
  checked_at: string | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  completed_at: string | null;
};

export type LedgerEntry = {
  id: number;
  user_id: string;
  delta: number;
  balance_after: number;
  reason: string;
  job_id: string | null;
  external_id: string | null;
  metadata: Json;
  created_at: string;
};

type Table<Row> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

export type Database = {
  public: {
    Tables: {
      profiles: Table<Profile>;
      presets: Table<Preset>;
      products: Table<Product>;
      jobs: Table<Job>;
      credit_ledger: Table<LedgerEntry>;
    };
    Views: { [_ in never]: never };
    Functions: { [_ in never]: never };
    Enums: {
      job_status: JobStatus;
      plan_tier: PlanTier;
      preset_mode: PresetMode;
      product_kind: ProductKind;
    };
    CompositeTypes: { [_ in never]: never };
  };
};

/** Columns the app loads for lists (keeps payloads small). */
export const JOB_COLUMNS =
  'id, user_id, preset_id, status, user_prompt, credit_cost, output_path, input_image_path, input_purged_at, error, created_at, completed_at' as const;

export type JobListItem = Pick<
  Job,
  | 'id'
  | 'user_id'
  | 'preset_id'
  | 'status'
  | 'user_prompt'
  | 'credit_cost'
  | 'output_path'
  | 'input_image_path'
  | 'input_purged_at'
  | 'error'
  | 'created_at'
  | 'completed_at'
>;
