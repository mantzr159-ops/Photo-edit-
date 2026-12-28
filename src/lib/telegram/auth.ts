import "server-only";
import { timingSafeEqual } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { Telegram } from "./api";

/** Checks the shared secret; returns the bot client, or the error response to send. */
export function authorizeTelegram(req: NextRequest): { tg: Telegram; secret: string; error?: undefined } | { error: NextResponse } {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!token || !secret) return { error: NextResponse.json({ error: "Telegram bot is not configured" }, { status: 503 }) };
  const given = Buffer.from(req.headers.get("x-telegram-bot-api-secret-token") ?? "");
  const expected = Buffer.from(secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  return { tg: new Telegram(token), secret };
}
