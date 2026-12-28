import "server-only";

/** The subset of Telegram's Bot API types the bot uses. */
export interface TgPhoto {
  file_id: string;
}
export interface TgMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: { id: number; is_bot: boolean; first_name: string; last_name?: string; username?: string };
  text?: string;
  caption?: string;
  photo?: TgPhoto[];
  document?: { file_id: string; mime_type?: string };
  reply_to_message?: TgMessage;
}
export interface TgCallback {
  id: string;
  from: { id: number };
  data?: string;
  message?: TgMessage;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}
export type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] };
export type ReplyMarkup = Keyboard | { force_reply: true; input_field_placeholder?: string };

const MAX_DOWNLOAD = 20 * 1024 * 1024;

/** Minimal Telegram client. Errors never contain the request URL, because the URL holds the token. */
export class Telegram {
  constructor(private token: string, private base = process.env.TELEGRAM_API_URL || "https://api.telegram.org") {}

  private async call<T = unknown>(method: string, body: Record<string, unknown> | FormData): Promise<T> {
    const form = body instanceof FormData;
    const res = await fetch(`${this.base}/bot${this.token}/${method}`, {
      method: "POST",
      headers: form ? undefined : { "Content-Type": "application/json" },
      body: form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const data = await res.json().catch(() => null);
    if (!data?.ok) throw new Error(`Telegram ${method} failed: ${data?.description ?? res.status}`);
    return data.result as T;
  }

  /** Register the webhook and command menu; returns the bot's username. */
  async register(url: string, secret: string): Promise<string> {
    const me = await this.call<{ username: string }>("getMe", {});
    await this.call("setWebhook", { url, secret_token: secret, allowed_updates: ["message", "callback_query"] });
    await this.call("setMyCommands", {
      commands: [
        { command: "start", description: "القائمة الرئيسية" },
        { command: "image", description: "توليد صورة من وصف" },
        { command: "design", description: "توليد تصميم من وصف" },
        { command: "services", description: "الخدمات والطلب" },
        { command: "reset", description: "محادثة جديدة" },
      ],
    });
    return me.username;
  }

  async sendMessage(chatId: number | string, text: string, markup?: ReplyMarkup, replyTo?: number) {
    const parts = splitText(text);
    for (const [i, part] of parts.entries()) {
      await this.call("sendMessage", {
        chat_id: chatId,
        text: part,
        ...(markup && i === parts.length - 1 ? { reply_markup: markup } : {}),
        ...(replyTo && i === 0 ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
      });
    }
  }

  /** Send new image bytes, or re-send an image Telegram already has (by file_id). */
  async sendImage(kind: "photo" | "document", chatId: number, image: Buffer | string, caption?: string, markup?: ReplyMarkup) {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (typeof image === "string") form.append(kind, image);
    else form.append(kind, new Blob([new Uint8Array(image)]), kind === "photo" ? "image.jpg" : "image.png");
    if (caption) form.append("caption", caption.slice(0, 1024));
    if (markup) form.append("reply_markup", JSON.stringify(markup));
    await this.call(kind === "photo" ? "sendPhoto" : "sendDocument", form);
  }

  copyMessage(to: number | string, from: number, messageId: number) {
    return this.call("copyMessage", { chat_id: to, from_chat_id: from, message_id: messageId });
  }

  answerCallback(id: string) {
    return this.call("answerCallbackQuery", { callback_query_id: id });
  }

  chatAction(chatId: number, action: "typing" | "upload_photo") {
    return this.call("sendChatAction", { chat_id: chatId, action });
  }

  async download(fileId: string): Promise<Buffer> {
    const file = await this.call<{ file_path: string }>("getFile", { file_id: fileId });
    const res = await fetch(`${this.base}/file/bot${this.token}/${file.file_path}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Telegram file download failed: ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD) throw new Error("Telegram file is too large");
    return buf;
  }
}

/** Telegram rejects messages over 4096 characters; break at newlines or spaces where possible. */
export function splitText(text: string, max = 4000): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const slice = rest.slice(0, max);
    const at = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(" "));
    const cut = at > max / 2 ? at : max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}
