import { timingSafeEqual } from "crypto";
import { NextResponse, after, type NextRequest } from "next/server";
import { Telegram, type TgUpdate } from "@/lib/telegram/api";
import { handleUpdate } from "@/lib/telegram/bot";

export const runtime = "nodejs";
export const maxDuration = 180;

/** Telegram webhook. Only requests carrying the secret registered with setWebhook are accepted. */
export async function POST(req: NextRequest) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!token || !secret) return NextResponse.json({ error: "Telegram bot is not configured" }, { status: 503 });
  const given = Buffer.from(req.headers.get("x-telegram-bot-api-secret-token") ?? "");
  const expected = Buffer.from(secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const update = (await req.json().catch(() => null)) as TgUpdate | null;
  // Acknowledge first: Telegram re-sends updates that are slow to answer, which would repeat paid work.
  if (update) after(() => handleUpdate(update, new Telegram(token)));
  return NextResponse.json({ ok: true });
}
