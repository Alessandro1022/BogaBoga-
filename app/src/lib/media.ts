import { File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import * as Sharing from 'expo-sharing';

import { supabase } from './supabase';

type Bucket = 'videos' | 'inputs';

const cache = new Map<string, { url: string; expiresAt: number }>();
const TTL_SECONDS = 60 * 60;

/** Private bucket → short-lived signed URL (cached for most of its lifetime). */
export async function signedUrl(bucket: Bucket, path: string): Promise<string> {
  const key = `${bucket}/${path}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.url;

  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, TTL_SECONDS);
  if (error || !data?.signedUrl) throw new Error(error?.message ?? 'Could not load media');
  cache.set(key, { url: data.signedUrl, expiresAt: Date.now() + (TTL_SECONDS - 300) * 1000 });
  return data.signedUrl;
}

async function downloadVideo(path: string): Promise<File> {
  const name = path.split('/').pop() ?? 'video.mp4';
  const destination = new File(Paths.cache, name);
  if (destination.exists) return destination;
  return await File.downloadFileAsync(await signedUrl('videos', path), destination, { idempotent: true });
}

export async function saveVideoToPhotos(path: string): Promise<void> {
  const permission = await MediaLibrary.requestPermissionsAsync(true);
  if (!permission.granted) throw new Error('Allow photo library access in Settings to save videos.');
  const file = await downloadVideo(path);
  await MediaLibrary.Asset.create(file.uri);
}

export async function shareVideo(path: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  const file = await downloadVideo(path);
  await Sharing.shareAsync(file.uri, { mimeType: 'video/mp4', UTI: 'public.mpeg-4' });
}

export function forgetMedia(path: string): void {
  cache.delete(`videos/${path}`);
  const name = path.split('/').pop();
  if (!name) return;
  try {
    const local = new File(Paths.cache, name);
    if (local.exists) local.delete();
  } catch {
    // cache cleanup is best effort
  }
}
