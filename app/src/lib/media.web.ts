// Web versions of the media helpers: download instead of "Save to Photos",
// the browser share sheet (or a new tab) instead of the native share sheet.
import { Linking } from 'react-native';

import { supabase } from './supabase';

type Bucket = 'videos' | 'inputs';

const cache = new Map<string, { url: string; expiresAt: number }>();
const TTL_SECONDS = 60 * 60;

export async function signedUrl(bucket: Bucket, path: string): Promise<string> {
  const key = `${bucket}/${path}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.url;

  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, TTL_SECONDS);
  if (error || !data?.signedUrl) throw new Error(error?.message ?? 'Could not load media');
  cache.set(key, { url: data.signedUrl, expiresAt: Date.now() + (TTL_SECONDS - 300) * 1000 });
  return data.signedUrl;
}

/** Web: download the file (signed URL with Content-Disposition: attachment). */
export async function saveVideoToPhotos(path: string): Promise<void> {
  const name = path.split('/').pop() ?? 'video.mp4';
  const { data, error } = await supabase.storage.from('videos').createSignedUrl(path, 600, { download: name });
  if (error || !data?.signedUrl) throw new Error(error?.message ?? 'Could not create a download link');
  await Linking.openURL(data.signedUrl);
}

export async function shareVideo(path: string): Promise<void> {
  const url = await signedUrl('videos', path);
  const nav = globalThis.navigator as (Navigator & { share?: (data: ShareData) => Promise<void> }) | undefined;
  if (nav?.share) {
    try {
      await nav.share({ title: 'My video', url });
      return;
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
    }
  }
  await Linking.openURL(url);
}

export function forgetMedia(path: string): void {
  cache.delete(`videos/${path}`);
}
