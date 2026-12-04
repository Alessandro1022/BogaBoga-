import { useEffect, useState } from 'react';

import { signedUrl } from '@/lib/media';

/** Signed URL for a private object, or null while loading / when path is empty. */
export function useSignedUrl(bucket: 'videos' | 'inputs', path: string | null | undefined): string | null {
  const [result, setResult] = useState<{ key: string; url: string } | null>(null);
  const key = path ? `${bucket}/${path}` : null;

  useEffect(() => {
    if (!path) return;
    let active = true;
    signedUrl(bucket, path)
      .then((url) => {
        if (active) setResult({ key: `${bucket}/${path}`, url });
      })
      .catch(() => {
        // leave the placeholder in place
      });
    return () => {
      active = false;
    };
  }, [bucket, path]);

  return result && result.key === key ? result.url : null;
}
