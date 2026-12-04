import { File } from 'expo-file-system';

/** Reads a local file (file:// URI) into memory – native implementation. */
export async function readBytes(uri: string): Promise<ArrayBuffer> {
  return await new File(uri).arrayBuffer();
}
