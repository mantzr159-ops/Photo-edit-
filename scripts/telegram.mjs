#!/usr/bin/env node
/**
 * npm run bot:setup -- https://your-site.com   register the webhook and command menu
 * npm run bot:dev                              local testing: forwards messages to http://localhost:3000
 *                                              (removes the live webhook; run bot:setup again afterwards)
 */
const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_API_URL: base = "https://api.telegram.org" } = process.env;
const [mode, arg] = process.argv.slice(2);
const PATH = "/api/telegram/webhook";
const allowed_updates = ["message", "callback_query"];

function fail(message) {
  console.error(message);
  process.exit(1);
}
if (!token || !secret) fail("Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in .env.local first.");
if (!/^[A-Za-z0-9_-]{16,256}$/.test(secret)) fail("TELEGRAM_WEBHOOK_SECRET must be 16-256 characters: letters, digits, _ or -.");

async function api(method, body = {}) {
  const res = await fetch(`${base || "https://api.telegram.org"}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`${method}: ${data.description}`);
  return data.result;
}

const setCommands = () =>
  api("setMyCommands", {
    commands: [
      { command: "start", description: "القائمة الرئيسية" },
      { command: "image", description: "توليد صورة من وصف" },
      { command: "design", description: "توليد تصميم من وصف" },
      { command: "services", description: "الخدمات والطلب" },
      { command: "reset", description: "محادثة جديدة" },
    ],
  });

try {
  const me = await api("getMe");
  if (mode === "setup") {
    if (!arg?.startsWith("https://")) fail("Usage: npm run bot:setup -- https://your-site.com");
    const url = new URL(PATH, arg).href;
    await api("setWebhook", { url, secret_token: secret, allowed_updates });
    await setCommands();
    console.log(`✅ @${me.username} → ${url}`);
  } else if (mode === "dev") {
    await api("deleteWebhook");
    await setCommands();
    const target = (arg || "http://localhost:3000") + PATH;
    console.log(`✅ @${me.username} → ${target}  (Ctrl+C to stop)`);
    let offset;
    for (;;) {
      try {
        for (const update of await api("getUpdates", { offset, timeout: 30, allowed_updates })) {
          const res = await fetch(target, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret },
            body: JSON.stringify(update),
          });
          if (!res.ok) console.error(`App answered ${res.status}`);
          offset = update.update_id + 1;
        }
      } catch (e) {
        console.error(e.message, "- retrying");
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  } else fail("Usage: telegram.mjs setup <https-url> | dev");
} catch (e) {
  fail(e.message);
}
