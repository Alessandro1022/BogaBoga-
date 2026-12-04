import type { JobStatus } from '@/types/db';

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return new Date(iso).toLocaleDateString();
}

export function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function credits(n: number): string {
  return `${n} ${n === 1 ? 'credit' : 'credits'}`;
}

export const STATUS_LABEL: Record<JobStatus, string> = {
  pending: 'Queued',
  running: 'Generating',
  succeeded: 'Ready',
  failed: 'Failed',
};

/** Turn backend error strings into something a user can read. */
export function friendlyJobError(error: string | null): string {
  if (!error) return 'Something went wrong.';
  if (error.startsWith('timeout')) return 'The video took too long to generate.';
  if (/safety|content|policy|nsfw/i.test(error)) return 'The video was blocked by the safety filter.';
  if (error.startsWith('submit_failed') || error.startsWith('submission_timeout')) {
    return 'The video service was busy.';
  }
  return 'The video service had a problem.';
}
