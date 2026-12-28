import "server-only";
import { rateLimit } from "@/lib/ai/rate-limit";
import { getImageProvider, getTextProvider } from "@/lib/ai/registry";
import { removeBackground } from "@/lib/ai/remove-bg";
import { ProviderNotConfiguredError, type ChatTurn } from "@/lib/ai/providers/types";
import { STYLE_PROMPTS } from "@/lib/ai/schema";
import type { Keyboard, Telegram, TgCallback, TgMessage, TgUpdate } from "./api";
import { BOT_NAME, SERVICES } from "./config";
import { EDITS, addText, applyEdit, isEditId, toJpeg, type EditId } from "./image";

/*
 * Multi-step flows keep no server state (serverless instances come and go):
 * each step is a Telegram "reply", and the message replied to says which step it is.
 */
const ASK_TEXT = "✍️ اكتب النص اللي تريده على الصورة (رد على هاي الرسالة)";
const ASK_IMAGE = "🎨 اوصف الصورة اللي تريدها (رد على هاي الرسالة)";
const ASK_DESIGN = "🖼 اوصف التصميم اللي تريده (رد على هاي الرسالة)";
const ASK_ORDER = "🛒 طلب خدمة: ";
/** Ends every order sent to the owner; the bot writes it last, so customer text can't forge it. */
const ORDER_ID = /#U(\d+)$/;

const DAY = 86_400_000;
const MAX_TEXT_ON_IMAGE = 200;
const MAX_PROMPT = 1000;

const MENU: Keyboard = {
  inline_keyboard: [
    [{ text: "📷 تعديل صورة", callback_data: "menu:edit" }],
    [
      { text: "🎨 توليد صورة", callback_data: "menu:image" },
      { text: "🖼 توليد تصميم", callback_data: "menu:design" },
    ],
    [
      { text: "💬 محادثة", callback_data: "menu:chat" },
      { text: "🛒 الخدمات والطلب", callback_data: "menu:services" },
    ],
  ],
};

const editButtons = (Object.keys(EDITS) as EditId[]).map((id) => ({ text: EDITS[id].label, callback_data: `edit:${id}` }));
const EDIT_MENU: Keyboard = {
  inline_keyboard: [
    ...Array.from({ length: Math.ceil(editButtons.length / 2) }, (_, i) => editButtons.slice(i * 2, i * 2 + 2)),
    [
      { text: "✍️ إضافة نص", callback_data: "edit:text" },
      { text: "✂️ إزالة الخلفية", callback_data: "edit:nobg" },
    ],
  ],
};

const WELCOME = `هلا بيك في ${BOT_NAME} 👋

شنو أكدر أسويلك:
📷 دزلي صورة وأعدلها
🎨 /image وصف الصورة
🖼 /design وصف التصميم
💬 اكتب أي سؤال وأجاوبك
🛒 /services الخدمات والطلب`;

const serviceList = () => SERVICES.map((s) => `• ${s.name}: ${s.price}`).join("\n");

const chatSystem = () => `أنت مساعد بوت تيليجرام اسمه ${BOT_NAME} لتعديل الصور والتصميم. جاوب باللهجة العراقية بشكل ودود ومختصر، أو بلغة المستخدم إذا كتب بغير العربي. اكتب نص عادي بدون Markdown.
البوت يسوي هاي الأشياء: تعديل صورة (المستخدم يدز صورة وتطلعله أزرار)، توليد صورة بأمر /image، توليد تصميم بأمر /design، وعرض الخدمات واستلام الطلبات بأمر /services. أنت ما تكدر تنفذها من المحادثة، فوجه المستخدم للأمر المناسب.
الخدمات والأسعار:
${serviceList()}
لا تخترع أسعار أو مواعيد أو خدمات مو موجودة هنا.`;

const PROMPT_WRITER =
  "Rewrite the user's request as one concise English prompt for an image generation model. Keep every detail they asked for. Keep any wording that must appear inside the image in its original language, in quotes. Output only the prompt.";

/** Recent chat turns per user. Best effort: held in memory, so it resets when the server instance does. */
const histories = new Map<number, ChatTurn[]>();
const HISTORY_TURNS = 12;

function imageFileId(m?: TgMessage): string | undefined {
  if (m?.photo?.length) return m.photo[m.photo.length - 1].file_id;
  if (m?.document && /^image\/(png|jpeg|webp)$/.test(m.document.mime_type ?? "")) return m.document.file_id;
  return undefined;
}

export async function handleUpdate(update: TgUpdate, tg: Telegram): Promise<void> {
  const msg = update.message ?? update.callback_query?.message;
  if (!msg) return;
  try {
    if (update.callback_query) await onCallback(update.callback_query, msg, tg);
    else await onMessage(msg, tg);
  } catch (e) {
    console.error("[telegram]", e instanceof Error ? e.message : e);
    const text =
      e instanceof ProviderNotConfiguredError ? "⚠️ هاي الميزة مو مفعلة حالياً." : "⚠️ صار خطأ وما كملت العملية. جرب مرة ثانية بعد شوية.";
    await tg.sendMessage(msg.chat.id, text).catch(() => {});
  }
}

async function onMessage(msg: TgMessage, tg: Telegram) {
  const chatId = msg.chat.id;
  if (!msg.from || msg.from.is_bot) return;
  const text = (msg.text ?? msg.caption ?? "").trim();
  const command = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]+))?$/.exec(msg.text ?? "");

  if (command?.[1] === "id") return tg.sendMessage(chatId, String(chatId));

  const replied = msg.reply_to_message?.from?.is_bot ? msg.reply_to_message : undefined;
  const prompt = replied?.text ?? replied?.caption ?? "";

  // The owner replies to an order → deliver the reply to that customer.
  const customer = String(chatId) === process.env.TELEGRAM_ADMIN_CHAT_ID ? ORDER_ID.exec(prompt)?.[1] : undefined;
  if (customer) {
    await tg.copyMessage(customer, chatId, msg.message_id);
    return tg.sendMessage(chatId, "✅ وصل ردك للزبون.");
  }

  if (msg.chat.type !== "private") return;

  if (command) {
    const arg = command[2]?.trim();
    switch (command[1]) {
      case "start":
      case "help":
        return tg.sendMessage(chatId, WELCOME, MENU);
      case "services":
        return sendServices(chatId, tg);
      case "image":
      case "design":
        return arg ? generate(chatId, arg, command[1], tg) : ask(chatId, command[1] === "image" ? ASK_IMAGE : ASK_DESIGN, tg);
      case "reset":
        histories.delete(chatId);
        return tg.sendMessage(chatId, "🧹 بدينا محادثة جديدة.");
      default:
        return tg.sendMessage(chatId, "ما أعرف هذا الأمر. اكتب /help حتى تشوف القائمة.");
    }
  }

  if (prompt.startsWith(ASK_ORDER)) return placeOrder(msg, prompt.slice(ASK_ORDER.length).split("\n")[0], text, tg);
  if (prompt === ASK_TEXT && msg.text) return writeText(chatId, imageFileId(replied), text, tg);
  if (prompt === ASK_IMAGE && msg.text) return generate(chatId, text, "image", tg);
  if (prompt === ASK_DESIGN && msg.text) return generate(chatId, text, "design", tg);

  if (imageFileId(msg)) return tg.sendMessage(chatId, "شنو تريد أسوي بالصورة؟ 👇", EDIT_MENU, msg.message_id);
  if (msg.text) return chat(chatId, text, tg);
  return tg.sendMessage(chatId, "أستقبل نص أو صور (PNG, JPG, WebP) بس 🙏", MENU);
}

async function onCallback(cb: TgCallback, msg: TgMessage, tg: Telegram) {
  // Stops the button's spinner; an expired callback must not block the action itself.
  await tg.answerCallback(cb.id).catch(() => {});
  if (msg.chat.type !== "private") return;
  const chatId = msg.chat.id;
  const [kind, value = ""] = (cb.data ?? "").split(":");

  if (kind === "menu") {
    if (value === "edit") return tg.sendMessage(chatId, "📷 دزلي الصورة اللي تريد تعدلها.");
    if (value === "image") return ask(chatId, ASK_IMAGE, tg);
    if (value === "design") return ask(chatId, ASK_DESIGN, tg);
    if (value === "chat") return tg.sendMessage(chatId, "💬 تفضل، اكتب سؤالك.");
    if (value === "services") return sendServices(chatId, tg);
  }
  if (kind === "order") {
    const service = SERVICES[Number(value)];
    if (service) return ask(chatId, `${ASK_ORDER}${service.name}\n\nرد على هاي الرسالة بتفاصيل طلبك ورقم هاتفك (تكدر ترفق صورة).`, tg);
  }
  if (kind === "edit") {
    // Edited results carry the image themselves; the first menu is a reply to the user's image.
    const fileId = imageFileId(msg) ?? imageFileId(msg.reply_to_message);
    if (!fileId) return tg.sendMessage(chatId, "ما لكيت الصورة، دزها مرة ثانية.");
    if (value === "text") {
      const kindOf = (imageFileId(msg) ? msg : msg.reply_to_message)?.photo ? "photo" : "document";
      return tg.sendImage(kindOf, chatId, fileId, ASK_TEXT, { force_reply: true });
    }
    if (value === "nobg") return cutout(chatId, fileId, tg);
    if (isEditId(value)) {
      if (!(await allow(chatId, "edit", 20, 60_000, tg))) return;
      await tg.chatAction(chatId, "upload_photo").catch(() => {});
      const out = await applyEdit(await tg.download(fileId), value);
      return tg.sendImage("photo", chatId, out, `✅ ${EDITS[value].label}`, EDIT_MENU);
    }
  }
}

const ask = (chatId: number, text: string, tg: Telegram) => tg.sendMessage(chatId, text, { force_reply: true });

async function allow(chatId: number, what: string, limit: number, windowMs: number, tg: Telegram) {
  if (rateLimit(`tg:${what}:${chatId}`, limit, windowMs).ok) return true;
  await tg.sendMessage(chatId, windowMs >= DAY ? "وصلت الحد اليومي لهاي الميزة. ارجع باجر 🙏" : "شوية شوية 😅 انتظر دقيقة وجرب مرة ثانية.");
  return false;
}

const dailyLimit = (name: string, fallback: number) => {
  const n = Number(process.env[name] || fallback);
  return Number.isFinite(n) ? n : fallback;
};

async function writeText(chatId: number, fileId: string | undefined, text: string, tg: Telegram) {
  if (!fileId) return tg.sendMessage(chatId, "ما لكيت الصورة، دزها مرة ثانية.");
  if (text.length > MAX_TEXT_ON_IMAGE) return tg.sendMessage(chatId, `النص طويل، خليه أقل من ${MAX_TEXT_ON_IMAGE} حرف.`);
  if (!(await allow(chatId, "edit", 20, 60_000, tg))) return;
  await tg.chatAction(chatId, "upload_photo").catch(() => {});
  return tg.sendImage("photo", chatId, await addText(await tg.download(fileId), text), "✅ انضاف النص", EDIT_MENU);
}

async function cutout(chatId: number, fileId: string, tg: Telegram) {
  const key = process.env.REMOVE_BG_API_KEY;
  if (!key) throw new ProviderNotConfiguredError("Background removal is not configured.", "Set REMOVE_BG_API_KEY.");
  if (!(await allow(chatId, "image", dailyLimit("TELEGRAM_DAILY_IMAGES", 10), DAY, tg))) return;
  await tg.chatAction(chatId, "upload_photo").catch(() => {});
  const png = await removeBackground(new Blob([new Uint8Array(await tg.download(fileId))]), key);
  // Sent as a file: Telegram photos lose transparency.
  return tg.sendImage("document", chatId, Buffer.from(png), "✅ انشالت الخلفية");
}

async function generate(chatId: number, request: string, mode: "image" | "design", tg: Telegram) {
  if (request.length < 3) return tg.sendMessage(chatId, "اكتب وصف أوضح شوية.");
  if (request.length > MAX_PROMPT) return tg.sendMessage(chatId, `الوصف طويل، خليه أقل من ${MAX_PROMPT} حرف.`);
  const provider = getImageProvider();
  if (!(await allow(chatId, "image", dailyLimit("TELEGRAM_DAILY_IMAGES", 10), DAY, tg))) return;
  await tg.sendMessage(chatId, "⏳ دا أشتغل عليها، تاخذ شوية وقت...");

  // Image models follow English prompts better; if the rewrite fails, the original still works.
  const text = getTextProvider();
  const prompt = text.isAI ? await text.chat(PROMPT_WRITER, [{ role: "user", content: request }]).catch(() => request) : request;
  const style = mode === "design" ? "professional graphic design, poster layout, strong typography and visual hierarchy" : STYLE_PROMPTS.photorealistic;
  const aspect = mode === "design" ? "4:5" : "1:1";
  const [image] = await provider.generate({ prompt: request, style: "photorealistic", aspect, count: 1 }, `${prompt}. Style: ${style}.`);
  if (!image) throw new Error("Image provider returned no image");
  const bytes = Buffer.from(image.dataUrl.slice(image.dataUrl.indexOf(",") + 1), "base64");
  return tg.sendImage("photo", chatId, await toJpeg(bytes), "✅ جاهزة! تكدر تعدل عليها 👇", EDIT_MENU);
}

async function chat(chatId: number, text: string, tg: Telegram) {
  const provider = getTextProvider();
  if (!provider.isAI) return tg.sendMessage(chatId, "المحادثة الذكية مو مفعلة حالياً. هاي الأشياء اللي أكدر أسويها:", MENU);
  if (!(await allow(chatId, "chat-minute", 10, 60_000, tg))) return;
  if (!(await allow(chatId, "chat", dailyLimit("TELEGRAM_DAILY_CHATS", 100), DAY, tg))) return;
  await tg.chatAction(chatId, "typing").catch(() => {});
  const turns: ChatTurn[] = [...(histories.get(chatId) ?? []), { role: "user", content: text }];
  const answer = await provider.chat(chatSystem(), turns);
  histories.delete(chatId); // re-insert so the map stays ordered by last use
  histories.set(chatId, [...turns, { role: "assistant" as const, content: answer }].slice(-HISTORY_TURNS));
  if (histories.size > 1000) histories.delete(histories.keys().next().value!);
  return tg.sendMessage(chatId, answer);
}

function sendServices(chatId: number, tg: Telegram) {
  return tg.sendMessage(chatId, `🛒 خدماتنا:\n\n${serviceList()}\n\nاختار الخدمة حتى تطلب:`, {
    inline_keyboard: SERVICES.map((s, i) => [{ text: s.name, callback_data: `order:${i}` }]),
  });
}

async function placeOrder(msg: TgMessage, service: string, details: string, tg: Telegram) {
  const chatId = msg.chat.id;
  const admin = process.env.TELEGRAM_ADMIN_CHAT_ID;
  if (!admin) {
    console.error("[telegram] order not delivered: TELEGRAM_ADMIN_CHAT_ID is not set");
    return tg.sendMessage(chatId, "⚠️ استلام الطلبات مو مفعل حالياً، طلبك ما وصل.");
  }
  if (!details && !imageFileId(msg)) return tg.sendMessage(chatId, "اكتب تفاصيل الطلب كنص، أو صورة وياها شرح.");
  if (!(await allow(chatId, "order", 5, 60_000 * 10, tg))) return;
  const from = msg.from!;
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ") + (from.username ? ` (@${from.username})` : "");
  if (!msg.text) await tg.copyMessage(admin, chatId, msg.message_id);
  // Trimmed to stay one message, so the id at the end is always on the message the owner replies to.
  await tg.sendMessage(admin, `🔔 طلب جديد\nالخدمة: ${service}\nالزبون: ${name}\n\n${details.slice(0, 3000)}\n\n↩️ رد على هاي الرسالة حتى يوصل ردك للزبون\n#U${chatId}`);
  return tg.sendMessage(chatId, "✅ وصل طلبك! راح نرد عليك هنا قريباً.");
}
