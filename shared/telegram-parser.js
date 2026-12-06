const PRICE_WITH_CURRENCY = /(?:([\d][\d\s.,\u00a0]*)\s*(?:₽|р\.?|руб(?:\.|лей|ля)?|rub|rur)(?![a-z])|(?:₽|р\.?|руб(?:\.|лей|ля)?|rub|rur)\s*([\d][\d\s.,\u00a0]*))/i;
const PRICE_LABEL = /(?:цена|стоимость|price)\s*[:=]\s*([\d][\d\s.,]*)/i;
const STOCK_NUMBER = /(?:остат(?:ок|ки)|в наличии|доступно|количество|stock|quantity|qty|шт\.?)\s*[:=–—-]?\s*([\d][\d\s.,]*)/i;
const STOCK_BEFORE_UNIT = /([\d][\d\s.,]*)\s*(?:шт\.?|units?)/i;
const NEGATIVE_STOCK = /(?:нет в наличии|не в наличии|отсутствует|закончился|закончились|sold\s*out|out\s*of\s*stock)/i;
const POSITIVE_STOCK = /(?:в наличии|доступно|есть в наличии|in stock|available)/i;
const CURRENCY_ONLY = /(?:₽|р\.?|руб(?:\.|лей|ля)?|rub|rur)/i;
const BALANCE_OR_ORDER = /(?:баланс|к оплате|итого|сумма заказа|оплатить|оплата|платёж|платеж|пополнить|заказать|заказ|купить|покупка|checkout|purchase|payment|pay|withdraw|balance)/i;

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
    .replace(/(?:цена|стоимость|price)\s*[:=].*$/i, "")
    .replace(/(?:остат(?:ок|ки)|в наличии|доступно|количество|stock|quantity|qty)\s*[:=–—-]?.*$/i, "")
    .replace(/(?:₽|р\.?|руб(?:\.|лей|ля)?|rub|rur)\s*$/i, "")
    .replace(/[|;,]\s*$/, "")
    .replace(/\s*[|;]\s*$/, "")
    .replace(/[\s:–—-]+$/, "")
    .trim();
}

function isMetaOrUnsafeTitle(value) {
  const title = String(value || "").trim();
  if (title.length < 2 || title.length > 180) return true;
  if (BALANCE_OR_ORDER.test(title)) return true;
  return /^(?:каталог|товары|прайс|цены|остатки|наличие|меню|помощь|раздел|категория|выберите товар|доступные товары|цена|стоимость|price|stock|quantity|qty|остаток|количество|в наличии|доступно)$/i.test(title);
}

function getStock(line) {
  const stockMatch = line.match(STOCK_NUMBER) || line.match(STOCK_BEFORE_UNIT);
  if (stockMatch) return parseNumeric(stockMatch[1]);
  if (NEGATIVE_STOCK.test(line)) return 0;
  if (POSITIVE_STOCK.test(line)) return 1;
  return null;
}

/**
 * Parses common Telegram supplier formats:
 * 1) "Product — 290 ₽ — остаток: 15"
 * 2) "Product\nЦена: 290 ₽\nОстаток: 15 шт."
 * Unknown formats are ignored instead of inventing prices or quantities.
 */
export function parseSupplierCatalog(text) {
  const lines = String(text || "")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[\u200B-\u200D\uFEFF]/g, "").trim())
    .filter(Boolean);

  const products = [];
  const byKey = new Map();
  let pendingTitle = "";
  let pendingStock = null;
  let activeProduct = null;

  const saveProduct = (title, price, stock, rawLine) => {
    const normalizedTitle = title.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!normalizedTitle) return null;
    let product = byKey.get(normalizedTitle);
    if (!product) {
      product = { title, price, stock, rawLine };
      byKey.set(normalizedTitle, product);
      products.push(product);
    } else {
      product.price = price;
      if (stock !== null) product.stock = stock;
      product.rawLine = rawLine;
    }
    return product;
  };

  for (const rawLine of lines) {
    if (rawLine.length > 500) continue;
    if (BALANCE_OR_ORDER.test(rawLine)) {
      pendingTitle = "";
      pendingStock = null;
      activeProduct = null;
      continue;
    }

    const priceMatch = rawLine.match(PRICE_WITH_CURRENCY);
    const labelledPrice = rawLine.match(PRICE_LABEL);
    const hasExplicitCurrency = CURRENCY_ONLY.test(rawLine);
    const priceText = priceMatch
      ? (priceMatch[1] || priceMatch[2])
      : labelledPrice && hasExplicitCurrency
        ? labelledPrice[1]
        : null;

    if (priceText !== null) {
      const price = parseNumeric(priceText);
      if (price === null) continue;
      const priceIndex = priceMatch ? rawLine.search(PRICE_WITH_CURRENCY) : rawLine.search(PRICE_LABEL);
      const matchedPrice = priceMatch?.[0] || labelledPrice?.[0] || "";
      const prefix = priceIndex >= 0 ? rawLine.slice(0, priceIndex) : "";
      const suffix = priceIndex >= 0 ? rawLine.slice(priceIndex + matchedPrice.length) : "";
      const prefixTitle = cleanTitle(prefix);
      const suffixTitle = cleanTitle(suffix.replace(/^[\\s|;,:–—-]+/, ""));
      const candidateTitle = !isMetaOrUnsafeTitle(prefixTitle)
        ? prefixTitle
        : !isMetaOrUnsafeTitle(suffixTitle)
          ? suffixTitle
          : "";
      const title = !isMetaOrUnsafeTitle(candidateTitle)
        ? candidateTitle
        : pendingTitle;
      if (isMetaOrUnsafeTitle(title)) {
        pendingTitle = "";
        continue;
      }
      const stock = getStock(rawLine) ?? pendingStock;
      activeProduct = saveProduct(title, price, stock, rawLine);
      pendingTitle = "";
      pendingStock = null;
      continue;
    }

    const stock = getStock(rawLine);
    if (stock !== null) {
      if (activeProduct) {
        activeProduct.stock = stock;
        activeProduct.rawLine += " | " + rawLine;
      } else {
        pendingStock = stock;
      }
      continue;
    }

    if (/^(?:каталог|товары|прайс|цены|остатки|наличие|меню|помощь|раздел|категория)/i.test(rawLine)) continue;
    if (/(?:цена|стоимость|price|stock|quantity|qty)\s*[:=]/i.test(rawLine)) continue;

    const candidateTitle = cleanTitle(rawLine);
    if (isMetaOrUnsafeTitle(candidateTitle)) continue;
    if (!pendingTitle) pendingTitle = candidateTitle;
    pendingStock = null;
    activeProduct = null;
  }

  return products.slice(0, 250);
}
