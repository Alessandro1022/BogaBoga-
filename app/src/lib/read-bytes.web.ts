/** Reads a blob:/data: URI into memory – web implementation. */
export async function readBytes(uri: string): Promise<ArrayBuffer> {
  const response = await fetch(uri);
  if (!response.ok) throw new Error(`Could not read the image (${response.status})`);
  return await response.arrayBuffer();
}
