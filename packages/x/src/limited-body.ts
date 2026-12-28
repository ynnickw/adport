/** Leaving the loop early cancels and unlocks the stream. */
export async function readLimited(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error('size');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
