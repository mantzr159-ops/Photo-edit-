import { NextResponse, type NextRequest } from "next/server";
import { authorizeTelegram } from "@/lib/telegram/auth";

export const runtime = "nodejs";

/** Points Telegram at this site, using the token already stored on the server. Safe to repeat. */
export async function POST(req: NextRequest) {
  const auth = authorizeTelegram(req);
  if (auth.error) return auth.error;
  try {
    const url = new URL("/api/telegram/webhook", process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : req.nextUrl.origin).href;
    return NextResponse.json({ ok: true, url, bot: await auth.tg.register(url, auth.secret) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Setup failed" }, { status: 502 });
  }
}
