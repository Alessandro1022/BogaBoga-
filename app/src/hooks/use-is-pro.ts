import { useState } from 'react';

import type { Profile } from '@/types/db';

export function isProActive(profile: Pick<Profile, 'plan' | 'plan_expires_at'> | null, now: number): boolean {
  if (!profile || profile.plan !== 'pro') return false;
  return !profile.plan_expires_at || Date.parse(profile.plan_expires_at) > now;
}

/** Pro status for render (time captured once per mount – the webhook flips the plan on expiry anyway). */
export function useIsPro(profile: Pick<Profile, 'plan' | 'plan_expires_at'> | null): boolean {
  const [now] = useState(Date.now);
  return isProActive(profile, now);
}
