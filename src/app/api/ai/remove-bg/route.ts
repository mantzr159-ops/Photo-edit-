import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { guardAIRequest, aiError } from "@/lib/ai/guard";
import { removeBackground } from "@/lib/ai/remove-bg";

export const runtime = "nodejs";
export const maxDuration = 60;
const MAX = 10 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Background removal via remove.bg (server-side; key never exposed). */
export async function POST(req: NextRequest) {
  const g = await guardAIRequest(req, "remove-bg", { maxBytes: MAX + 50_000, limit: 10 });
  if (g.error) return g.error;
  const key = process.env.REMOVE_BG_API_KEY;
  if (!key)
    return aiError(503, {
      error: "Cloud background removal is not configured.",
      code: "not_configured",
      setup: "Set REMOVE_BG_API_KEY (remove.bg) on the server. The basic in-browser remover works without it.",
    });
  const form = await req.formData().catch(() => null);
  const file = form?.get("image");
  if (!(file instanceof Blob)) return aiError(400, { error: "Missing image", code: "invalid" });
  if (file.size > MAX || !TYPES.includes(file.type)) return aiError(400, { error: "Image must be PNG/JPEG/WebP under 10 MB", code: "invalid" });
  try {
    return new NextResponse(await removeBackground(file, key), { headers: { "Content-Type": "image/png", "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[ai/remove-bg]", e);
    return aiError(502, { error: e instanceof Error ? e.message : "Background removal failed", code: "provider_error" });
  }
}
