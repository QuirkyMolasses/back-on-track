/** Code that is shipped gzipped, since the host takes no files over 25 MiB. */
export async function unpacked(url: string) {
  const packed = await fetch(url);
  if (!packed.ok || !packed.body)
    throw new Error('The encryption could not be loaded.');
  return new Response(
    packed.body.pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer();
}
