import "server-only";
import path from "path";
import sharp, { type Sharp } from "sharp";

const FONT = path.join(process.cwd(), "src/lib/telegram/fonts/Cairo.ttf");
const MAX_SIDE = 2560;

/** One-tap edits, keyed by the id carried in the button's callback data. */
export const EDITS = {
  bright: { label: "☀️ تفتيح", run: (s: Sharp) => s.modulate({ brightness: 1.2 }) },
  dark: { label: "🌙 تغميق", run: (s: Sharp) => s.modulate({ brightness: 0.8 }) },
  vivid: { label: "🌈 ألوان أقوى", run: (s: Sharp) => s.modulate({ saturation: 1.4 }) },
  bw: { label: "⚫ أبيض وأسود", run: (s: Sharp) => s.grayscale() },
  warm: { label: "🔥 دافئ", run: (s: Sharp) => s.linear([1.1, 1.02, 0.88], [0, 0, 0]) },
  cool: { label: "❄️ بارد", run: (s: Sharp) => s.linear([0.9, 1, 1.12], [0, 0, 0]) },
  sharpen: { label: "🔍 توضيح", run: (s: Sharp) => s.sharpen({ sigma: 1.5 }) },
  blur: { label: "💧 ضبابي", run: (s: Sharp) => s.blur(8) },
  rotate: { label: "🔄 تدوير", run: (s: Sharp) => s.rotate(90) },
  square: { label: "⬜ مربع 1:1", run: (s: Sharp) => s.resize(1080, 1080, { fit: "cover", position: "attention" }) },
  story: { label: "📱 ستوري 9:16", run: (s: Sharp) => s.resize(1080, 1920, { fit: "cover", position: "attention" }) },
} as const;
export type EditId = keyof typeof EDITS;
export const isEditId = (id: string): id is EditId => Object.hasOwn(EDITS, id);

/** Decode, apply EXIF orientation, flatten transparency and cap the size (lossless, so edits don't compound JPEG loss). */
function normalise(input: Buffer) {
  return sharp(input, { limitInputPixels: 60_000_000 })
    .rotate()
    .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .png({ compressionLevel: 1 })
    .toBuffer({ resolveWithObject: true });
}

export async function applyEdit(input: Buffer, id: EditId): Promise<Buffer> {
  const { data } = await normalise(input);
  return EDITS[id].run(sharp(data)).jpeg({ quality: 92 }).toBuffer();
}

const escapeMarkup = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Write text (Arabic or Latin) on a translucent band at the bottom of the image. */
export async function addText(input: Buffer, text: string): Promise<Buffer> {
  const { data, info } = await normalise(input);
  const { width, height } = info;
  const pad = Math.max(2, Math.round(Math.min(width, height) * 0.04));
  const maxW = Math.max(1, width - pad * 2);
  const maxH = Math.max(1, Math.round(height * 0.4));
  const rendered = await sharp({
    text: {
      text: `<span foreground="white">${escapeMarkup(text)}</span>`,
      font: `Cairo Bold ${Math.max(8, Math.round(width / 14))}`,
      fontfile: FONT,
      rgba: true,
      align: "centre",
      width: maxW,
      wrap: "word-char",
      dpi: 72,
    },
  })
    .png()
    .toBuffer();
  const label = await sharp(rendered).resize(maxW, maxH, { fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
  const bandH = Math.min(height, label.info.height + pad * 2);
  return sharp(data)
    .composite([
      { input: { create: { width, height: bandH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.55 } } }, left: 0, top: height - bandH },
      { input: label.data, left: Math.round((width - label.info.width) / 2), top: height - bandH + Math.round((bandH - label.info.height) / 2) },
    ])
    .jpeg({ quality: 92 })
    .toBuffer();
}

export async function toJpeg(input: Buffer): Promise<Buffer> {
  const { data } = await normalise(input);
  return sharp(data).jpeg({ quality: 92 }).toBuffer();
}
