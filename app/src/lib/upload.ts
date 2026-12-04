import * as Crypto from 'expo-crypto';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import { readBytes } from './read-bytes';
import { supabase } from './supabase';

export type PickedImage = { uri: string; width: number; height: number; mimeType: string | null };

const MAX_SIDE = 1536; // providers accept up to ~2000px; smaller = faster + cheaper uploads
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

export async function pickImage(): Promise<PickedImage | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
  });
  if (result.canceled || !result.assets?.[0]) return null;
  const asset = result.assets[0];
  return { uri: asset.uri, width: asset.width, height: asset.height, mimeType: asset.mimeType ?? null };
}

/** Resize + re-encode as JPEG (strips alpha/HEIC). */
async function toJpeg(image: PickedImage): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  let ref = await ImageManipulator.manipulate(image.uri).renderAsync();
  if (Math.max(ref.width, ref.height) > MAX_SIDE) {
    const size = ref.width >= ref.height ? { width: MAX_SIDE } : { height: MAX_SIDE };
    ref = await ImageManipulator.manipulate(ref).resize(size).renderAsync();
  }
  const saved = await ref.saveAsync({ compress: 0.85, format: SaveFormat.JPEG });
  return { bytes: await readBytes(saved.uri), contentType: 'image/jpeg' };
}

/** Uploads to inputs/<user>/<uuid>.<ext> and returns the storage path. */
export async function uploadInputImage(userId: string, image: PickedImage): Promise<string> {
  let file: { bytes: ArrayBuffer; contentType: string };
  try {
    file = await toJpeg(image);
  } catch (err) {
    // e.g. an older browser without OffscreenCanvas: upload the original if it's a supported type
    if (!image.mimeType || !ALLOWED.includes(image.mimeType)) throw err;
    file = { bytes: await readBytes(image.uri), contentType: image.mimeType };
  }

  const ext = file.contentType === 'image/png' ? 'png' : file.contentType === 'image/webp' ? 'webp' : 'jpg';
  const path = `${userId}/${Crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('inputs').upload(path, file.bytes, {
    contentType: file.contentType,
    upsert: false,
  });
  if (error) throw new Error(`Upload failed: ${error.message}`);
  return path;
}
