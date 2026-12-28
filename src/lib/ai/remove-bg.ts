import "server-only";

/** Cloud background removal via remove.bg. Returns a transparent PNG. */
export async function removeBackground(image: Blob, key: string): Promise<ArrayBuffer> {
  const out = new FormData();
  out.append("image_file", image, "image");
  out.append("size", "auto");
  const res = await fetch("https://api.remove.bg/v1.0/removebg", { method: "POST", headers: { "X-Api-Key": key }, body: out, signal: AbortSignal.timeout(55_000) });
  if (!res.ok) throw new Error(`Background removal failed (${res.status})`);
  return res.arrayBuffer();
}
