import { NextResponse, after, type NextRequest } from "next/server";
import type { TgUpdate } from "@/lib/telegram/api";
import { authorizeTelegram } from "@/lib/telegram/auth";
import { handleUpdate } from "@/lib/telegram/bot";

export const runtime = "nodejs";
export const maxDuration = 180;

/** Telegram webhook. Only requests carrying the secret registered with setWebhook are accepted. */
export async function POST(req: NextRequest) {
  const auth = authorizeTelegram(req);
  if (auth.error) return auth.error;
  const update = (await req.json().catch(() => null)) as TgUpdate | null;
  // Acknowledge first: Telegram re-sends updates that are slow to answer, which would repeat paid work.
  if (update) after(() => handleUpdate(update, auth.tg));
  return NextResponse.json({ ok: true });
}
