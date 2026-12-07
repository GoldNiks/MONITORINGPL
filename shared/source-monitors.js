import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { parseSupplierCatalog } from "./telegram-parser.js";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const REDIRECT_LIMIT = 4;

const normalizeText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

function decodeHtml(value) {
  return String(value || "")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_match, number) => String.fromCodePoint(Number(number)))
    .replace(/&#x([\da-f]+);/gi, (_match, number) => String.fromCodePoint(parseInt(number, 16)));
}

function htmlToText(value) {
  return decodeHtml(String(value || "")
    .replace(/<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>/gi, "$1")
    .replace(/<(script|style|noscript|svg|iframe)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|section|h[1-6]|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  let text = value.replace(/[^\d,.\-]/g, "");
  if (!text || text.includes("-")) return null;
  if (text.includes(",") && text.includes(".")) {
    if (text.lastIndexOf(",") > text.lastIndexOf(".")) {
      text = text.replace(/\./g, "").replace(",", ".");
    } else {
      text = text.replace(/,/g, "");
    }
  } else if (text.includes(",")) {
    text = text.replace(",", ".");
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== "");
}

function readStock(record, offer) {
  const inventory = firstValue(
    record.inventoryLevel?.value,
    record.inventoryLevel,
    record.stock,
    record.quantity,
    record.qty,
    record.availableQuantity,
    offer?.inventoryLevel?.value,
    offer?.inventoryLevel,
    offer?.stock,
    offer?.quantity
  );
  const numeric = parseNumber(inventory);
  if (numeric !== null) return numeric;
  const availability = String(firstValue(record.availability, offer?.availability, "")).toLowerCase();
  if (/outofstock|soldout|unavailable|нет в наличии|закончился/.test(availability)) return 0;
  if (/instock|in_stock|available|в наличии/.test(availability)) return 1;
  return null;
}

function productFromRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const offer = Array.isArray(record.offers) ? record.offers[0] : record.offers;
  const title = normalizeText(firstValue(record.name, record.title, record.productName, record.label));
  const priceValue = firstValue(
    offer?.price,
    offer?.lowPrice,
    offer?.priceSpecification?.price,
    record.price,
    record.priceValue,
    record.cost,
    record.amount
  );
  const currency = String(firstValue(offer?.priceCurrency, record.priceCurrency, record.currency, "RUB")).toUpperCase();
  if (!title || !/^(?:RUB|RUR|₽|РУБ(?:ЛЕЙ|ЛЯ|Ь)?)$/.test(currency)) return null;
  const price = parseNumber(priceValue);
  if (price === null) return null;
  return {
    title: title.slice(0, 300),
    price,
    stock: readStock(record, offer),
    rawLine: title + " — " + price + " ₽"
  };
}

function collectJsonProducts(root) {
  const results = [];
  const seenObjects = new Set();
  const stack = [root];
  while (stack.length && results.length < 5000) {
    const current = stack.pop();
    if (!current || typeof current !== "object" || seenObjects.has(current)) continue;
    seenObjects.add(current);
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    const product = productFromRecord(current);
    if (product) results.push(product);
    for (const [key, value] of Object.entries(current)) {
      if (value && typeof value === "object" && key !== "image") stack.push(value);
    }
  }
  const byTitle = new Map();
  for (const product of results) byTitle.set(product.title.toLocaleLowerCase("ru-RU"), product);
  return [...byTitle.values()].slice(0, 250);
}

function collectJsonLd(html) {
  const records = [];
  const scripts = String(html || "").matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const match of scripts) {
    try {
      records.push(JSON.parse(decodeHtml(match[1])));
    } catch {
      // Ignore malformed JSON-LD blocks and keep scanning other supported page data.
    }
  }
  return collectJsonProducts(records);
}

function collectTelegramPosts(html) {
  const posts = [];
  const pattern = /<div[^>]*class=["'][^"']*tgme_widget_message_text[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
  for (const match of String(html || "").matchAll(pattern)) {
    const text = htmlToText(match[1]);
    if (text) posts.push(text);
  }
  return posts;
}

function collectFeedItems(xml) {
  const blocks = [];
  const pattern = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  for (const match of String(xml || "").matchAll(pattern)) {
    const title = match[2].match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
    const description = match[2].match(/<(?:description|summary|content:encoded|content)[^>]*>([\s\S]*?)<\/(?:description|summary|content:encoded|content)>/i)?.[1] || "";
    const content = [htmlToText(title), htmlToText(description)].filter(Boolean).join("\n");
    if (content) blocks.push(content);
  }
  return blocks;
}

function mergeParsedProducts(...groups) {
  const byTitle = new Map();
  for (const product of groups.flat()) {
    if (!product?.title || !Number.isFinite(product.price)) continue;
    const key = product.title.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!key) continue;
    const existing = byTitle.get(key);
    if (!existing || product.stock !== null) byTitle.set(key, product);
  }
  return [...byTitle.values()].slice(0, 250);
}

export function parseSupplierSourceContent(type, body) {
  const content = String(body || "");
  if (!content.trim()) return [];
  let structured = [];
  let textBlocks = [];

  if (type === "website") {
    structured = collectJsonLd(content);
    textBlocks = [htmlToText(content)];
  } else if (type === "telegram-channel") {
    textBlocks = collectTelegramPosts(content);
    if (!textBlocks.length) textBlocks = [htmlToText(content)];
  } else if (type === "rss") {
    textBlocks = collectFeedItems(content);
    if (!textBlocks.length) textBlocks = [htmlToText(content)];
  } else if (type === "json") {
    try {
      structured = collectJsonProducts(JSON.parse(content));
    } catch {
      textBlocks = [htmlToText(content)];
    }
  } else {
    throw new Error("Неподдерживаемый тип источника.");
  }

  const parsedText = textBlocks.flatMap((text) => parseSupplierCatalog(text));
  return mergeParsedProducts(structured, parsedText);
}

function isPrivateAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    const [a, b] = parts;
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19));
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    return normalized === "::" || normalized === "::1" ||
      normalized.startsWith("fc") || normalized.startsWith("fd") ||
      normalized.startsWith("fe8") || normalized.startsWith("fe9") ||
      normalized.startsWith("fea") || normalized.startsWith("feb") ||
      normalized.startsWith("ff") || normalized.startsWith("::ffff:") ;
  }
  return true;
}

export async function validatePublicSourceUrl(rawUrl, type) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Укажи корректный адрес источника.");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("Разрешены только публичные HTTP/HTTPS-адреса без логина и пароля.");
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("Локальные и внутренние адреса нельзя использовать как источник.");
  }
  if (type === "telegram-channel" && !/^t\.me$/i.test(hostname)) {
    throw new Error("Для публичного канала укажи ссылку вида https://t.me/s/username.");
  }
  if (type === "telegram-channel" && !/^\/s\/[a-zA-Z0-9_]{5,32}\/?$/.test(parsed.pathname)) {
    throw new Error("Нужна публичная лента канала: https://t.me/s/username.");
  }
  const addresses = isIP(hostname) ? [{ address: hostname }] : await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("Источник должен находиться на публичном IP-адресе.");
  }
  return parsed;
}

async function readLimitedBody(response) {
  const declaredSize = Number(response.headers.get("content-length") || 0);
  if (declaredSize > MAX_RESPONSE_BYTES) throw new Error("Страница источника превышает лимит 4 МБ.");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("Страница источника превышает лимит 4 МБ.");
    }
    chunks.push(Buffer.from(value));
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

export async function fetchSupplierSource(source) {
  const type = String(source?.type || "");
  if (!["website", "telegram-channel", "rss", "json"].includes(type)) {
    throw new Error("Неподдерживаемый тип источника.");
  }
  let url = await validatePublicSourceUrl(source.url, type);
  let response = null;
  for (let redirect = 0; redirect <= REDIRECT_LIMIT; redirect += 1) {
    response = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        "Accept": type === "json" ? "application/json" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "User-Agent": "AI-Shop-Hub/1.4 (+public supplier catalog monitoring)"
      }
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || redirect === REDIRECT_LIMIT) throw new Error("Слишком много перенаправлений источника.");
      url = await validatePublicSourceUrl(new URL(location, url).toString(), type);
      continue;
    }
    break;
  }
  if (!response?.ok) throw new Error("Источник вернул HTTP " + (response?.status || "ошибку сети") + ".");
  const body = await readLimitedBody(response);
  const products = parseSupplierSourceContent(type, body);
  return {
    products,
    checkedUrl: url.toString(),
    responseType: response.headers.get("content-type") || "",
    bytes: Buffer.byteLength(body, "utf8")
  };
}
