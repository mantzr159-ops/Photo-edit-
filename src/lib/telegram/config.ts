/** ✏️ Edit this file to change the shop name, services and prices shown by the bot. */
export const BOT_NAME = "Lumora Studio";

export interface Service {
  name: string;
  price: string;
}

export const SERVICES: Service[] = [
  { name: "تعديل صورة احترافي", price: "حسب الطلب" },
  { name: "تصميم بوست سوشيال ميديا", price: "حسب الطلب" },
  { name: "تصميم شعار (لوغو)", price: "حسب الطلب" },
  { name: "تصميم بوستر أو إعلان", price: "حسب الطلب" },
];
