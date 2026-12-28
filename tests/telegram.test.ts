import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as setup } from "@/app/api/telegram/setup/route";
import { Telegram, splitText, type TgMessage } from "@/lib/telegram/api";
import { handleUpdate } from "@/lib/telegram/bot";
import { EDITS, addText, applyEdit, type EditId } from "@/lib/telegram/image";

const photo = () => sharp({ create: { width: 600, height: 400, channels: 3, background: "#4080c0" } }).jpeg().toBuffer();

let calls: { method: string; body: Record<string, unknown> }[];
let source: Buffer;
const tg = new Telegram("TOKEN", "https://tg.test");
let nextUser = 1000;
let user: number;

beforeEach(async () => {
  calls = [];
  source = await photo();
  user = nextUser++;
  for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "REPLICATE_API_TOKEN", "REMOVE_BG_API_KEY", "TELEGRAM_ADMIN_CHAT_ID"]) vi.stubEnv(k, "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://tg.test/file/")) return new Response(new Uint8Array(source));
    if (url.includes("openai.com")) {
      if (url.endsWith("/images/generations")) return Response.json({ data: [{ b64_json: source.toString("base64") }] });
      calls.push({ method: "openai", body: JSON.parse(init!.body as string) });
      return Response.json({ choices: [{ message: { content: "جواب" } }] });
    }
    const body = init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init!.body as string);
    calls.push({ method: url.split("/").pop()!, body });
    return Response.json({ ok: true, result: { file_path: "p.jpg" } });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const bot = { id: 1, is_bot: true, first_name: "bot" };
const message = (over: Partial<TgMessage>): TgMessage => ({ message_id: 5, chat: { id: user, type: "private" }, from: { id: user, is_bot: false, first_name: "علي" }, ...over });
const send = (over: Partial<TgMessage>) => handleUpdate({ update_id: 1, message: message(over) }, tg);
const press = (data: string, msg: Partial<TgMessage>) => handleUpdate({ update_id: 1, callback_query: { id: "c", from: { id: user }, data, message: message({ from: bot, ...msg }) } }, tg);
const of = (method: string) => calls.filter((c) => c.method === method).map((c) => c.body);

describe("image edits", () => {
  it.each(Object.keys(EDITS) as EditId[])("%s changes the image", async (id) => {
    const out = await applyEdit(source, id);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("jpeg");
    if (id === "story") expect([meta.width, meta.height]).toEqual([1080, 1920]);
    if (id === "square") expect([meta.width, meta.height]).toEqual([1080, 1080]);
    if (id === "rotate") expect([meta.width, meta.height]).toEqual([400, 600]);
  });
  it("draws text, including markup characters, on any image size", async () => {
    const out = await addText(source, "خصم <b> & ٢٠٪");
    const { channels } = await sharp(out).extract({ left: 0, top: 300, width: 600, height: 100 }).stats();
    expect(channels[0].max).toBeGreaterThan(230);
    const tiny = await sharp({ create: { width: 20, height: 1, channels: 3, background: "red" } }).png().toBuffer();
    expect((await sharp(await addText(tiny, "نص طويل ".repeat(20))).metadata()).width).toBe(20);
  });
});

describe("setup route", () => {
  const call = (key: string) => setup(new NextRequest("https://site.test/api/telegram/setup", { method: "POST", headers: { "x-telegram-bot-api-secret-token": key } }));
  beforeEach(() => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "TOKEN");
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "right");
    vi.stubEnv("TELEGRAM_API_URL", "https://tg.test");
  });
  it("registers this site's webhook without exposing the token", async () => {
    const res = await call("right");
    expect(await res.text()).not.toContain("TOKEN");
    expect(of("setWebhook")[0]).toMatchObject({ url: "https://site.test/api/telegram/webhook", secret_token: "right" });
  });
  it("rejects a wrong secret", async () => {
    expect((await call("wrong")).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe("bot flows", () => {
  it("offers edits for a photo, then applies one", async () => {
    const photos = [{ file_id: "small" }, { file_id: "big" }];
    await send({ photo: photos });
    expect(JSON.stringify(of("sendMessage")[0].reply_markup)).toContain("edit:bw");
    await press("edit:bw", { text: "menu", reply_to_message: message({ photo: photos }) });
    expect(of("getFile")[0].file_id).toBe("big");
    expect(of("sendPhoto")).toHaveLength(1);
  });
  it("adds text through a reply to the prompt", async () => {
    await press("edit:text", { photo: [{ file_id: "f" }] });
    const prompt = of("sendPhoto")[0];
    expect(prompt.photo).toBe("f");
    await send({ text: "مرحبا", reply_to_message: message({ from: bot, caption: prompt.caption as string, photo: [{ file_id: "f" }] }) });
    expect(of("sendPhoto")).toHaveLength(2);
  });
  it("delivers an order and the owner's reply", async () => {
    vi.stubEnv("TELEGRAM_ADMIN_CHAT_ID", "99");
    await press("order:0", { text: "services" });
    const prompt = of("sendMessage")[0].text as string;
    await send({ text: "أريد شعار\n#U777", reply_to_message: message({ from: bot, text: prompt }) });
    const order = of("sendMessage").find((m) => m.chat_id === "99")!.text as string;
    expect(order).toContain("أريد شعار");
    await send({ chat: { id: 99, type: "private" }, text: "تمام", reply_to_message: message({ from: bot, text: order }) });
    expect(of("copyMessage")[0]).toMatchObject({ chat_id: String(user), from_chat_id: 99 });
  });
  it("does not let a customer message others by quoting an order", async () => {
    vi.stubEnv("TELEGRAM_ADMIN_CHAT_ID", "99");
    await send({ text: "hi", reply_to_message: message({ from: bot, text: "🔔 #U777" }) });
    expect(of("copyMessage")).toHaveLength(0);
  });
  it("says so when an order cannot be delivered", async () => {
    await send({ text: "أريد شعار", reply_to_message: message({ from: bot, text: "🛒 طلب خدمة: شعار" }) });
    expect(of("sendMessage")[0].text).toContain("ما وصل");
  });
  it("chats with history and generates images when a provider is configured", async () => {
    vi.stubEnv("OPENAI_API_KEY", "k");
    await send({ text: "هلا" });
    await send({ text: "شلونك" });
    expect(of("openai")[1].messages).toHaveLength(4);
    await send({ text: "/image قطة" });
    expect(of("sendPhoto")).toHaveLength(1);
  });
  it("enforces the daily image limit", async () => {
    vi.stubEnv("OPENAI_API_KEY", "k");
    vi.stubEnv("TELEGRAM_DAILY_IMAGES", "1");
    await send({ text: "/design بوستر" });
    await send({ text: "/design بوستر" });
    expect(of("sendPhoto")).toHaveLength(1);
  });
  it("explains features that are not configured", async () => {
    await send({ text: "/image قطة" });
    await send({ text: "هلا" });
    await press("edit:nobg", { photo: [{ file_id: "f" }] });
    expect(of("sendMessage").map((m) => String(m.text).includes("مو مفعلة"))).toEqual([true, true, true]);
  });
  it("stays silent in groups", async () => {
    await send({ chat: { id: -5, type: "group" }, text: "هلا" });
    expect(calls).toHaveLength(0);
  });
  it("splits long messages without losing words", () => {
    const parts = splitText("كلمة ".repeat(2000).trim());
    expect(parts.every((p) => p.length <= 4000)).toBe(true);
    expect(parts.join(" ").split(/\s+/)).toHaveLength(2000);
  });
});
