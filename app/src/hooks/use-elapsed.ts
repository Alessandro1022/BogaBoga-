import { useEffect, useState } from 'react';

/** Seconds since `since`, ticking every second while `active`. */
export function useElapsed(since: string | null | undefined, active: boolean): number {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  if (!since) return 0;
  return Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
}
