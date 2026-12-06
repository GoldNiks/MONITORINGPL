const PRICE_WITH_CURRENCY = /(?:([\d][\d\s.,\u00a0]*)\s*(?:₽|руб(?:\.|лей|ля)?|rub|rur)(?![a-z])|(?:₽|руб(?:\.|лей|ля)?|rub|rur)\s*([\d][\d\s.,\u00a0]*))/i;
const PRICE_LABEL = /(?:цена|стоимость|price)\s*[:=]\s*([\d][\d\s.,]*)/i;
const STOCK_NUMBER = /(?:остат(?:ок|ки)|в наличии|доступно|количество|stock|quantity|qty|шт\.?)\s*[:=–—-]?\s*([\d][\d\s.,]*)/i;
const STOCK_BEFORE_UNIT = /([\d][\d\s.,]*)\s*(?:шт\.?|units?)\b/i;
const NEGATIVE_STOCK = /(?:нет в наличии|не в наличии|отсутствует|закончился|закончились|sold\s*out|out\s*of\s*stock)/i;
const POSITIVE_STOCK = /(?:в наличии|доступно|есть в наличии|in stock|available)/i;
const CURRENCY_ONLY = /(?:₽|руб(?:\.|лей|ля)?|rub|rur)/i;

function parseNumeric(value) {
  let text = String(value || "").replace(/[\s\u00a0]/g, "");
  if (!text) return null;
  if (text.includes(",") && text.includes(".")) {
    if (text.lastIndexOf(",") > text.lastIndexOf(".")) text = text.replace(/\./g, "").replace(",", ".");
    else text = text.replace(/,/g, "");
  } else if (text.includes(",")) {
    text = text.replace(",", ".");
  }
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function cleanTitle(value) {
  return String(value || "")
    .replace(/^\s*(?:[•·▪▫\-–—]|\d{1,3}[.)])\s*/, "")
    .replace(/\b(?:цена|стоимость|price)\s*[:=].*$/i, "")
    .replace(/\b(?:остат(?:ок|ки)|в наличии|доступно|количество|stock|quantity|qty)\s*[:=–—-]?.*$/i, "")
    .replace(/[|;,]\s*$/, "")
    .replace(/\s*[|;]\s*$/, "")
    .replace(/[\s:–—-]+$/, "")
    .trim();
}

/**
 * Conservative parser for common one-product-per-line supplier bot replies.
 * It only emits a row when a ruble price is explicit (or explicitly labelled).
 */
export function parseSupplierCatalog(text) {
  const lines = String(text || "")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[\u200B-\u200D\uFEFF]/g, "").trim())
    .filter(Boolean);

  const products = [];
  const seen = new Set();

  for (const rawLine of lines) {
    if (rawLine.length > 500) continue;
    const priceMatch = rawLine.match(PRICE_WITH_CURRENCY);
    const labelledPrice = rawLine.match(PRICE_LABEL);
    if (!priceMatch && !(labelledPrice && CURRENCY_ONLY.test(rawLine))) continue;

    const priceText = priceMatch ? (priceMatch[1] || priceMatch[2]) : labelledPrice[1];
    const price = parseNumeric(priceText);
    if (price === null) continue;

    const stockMatch = rawLine.match(STOCK_NUMBER) || rawLine.match(STOCK_BEFORE_UNIT);
    let stock = stockMatch ? parseNumeric(stockMatch[1]) : null;
    if (NEGATIVE_STOCK.test(rawLine)) stock = 0;
    else if (stock === null && POSITIVE_STOCK.test(rawLine)) stock = 1;

    let titleSource = rawLine;
    if (priceMatch) {
      const matchIndex = rawLine.search(PRICE_WITH_CURRENCY);
      if (matchIndex >= 0) titleSource = rawLine.slice(0, matchIndex);
    } else {
      titleSource = rawLine.slice(0, rawLine.search(PRICE_LABEL));
    }

    const title = cleanTitle(titleSource)
      .replace(/(?:₽|руб(?:\.|лей|ля)?|rub|rur)\s*$/i, "")
      .replace(/\s*[—–-]\s*$/, "")
      .trim();
    if (title.length < 2 || title.length > 180) continue;
    if (/^(каталог|товары|прайс|цены|остатки|наличие|меню|баланс|помощь)$/i.test(title)) continue;
    if (/(?:баланс|оплатить|оплата|пополнить|заказ на|payment|checkout)/i.test(title)) continue;

    const key = title.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    products.push({ title, price, stock, rawLine });
  }

  return products.slice(0, 250);
}
