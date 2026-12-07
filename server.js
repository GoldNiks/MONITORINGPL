import express from "express";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { validateDatabase } from "./shared/database-schema.js";
import { createTelegramUserConnector } from "./shared/telegram-user.js";
import { createTelegramBusinessConnector } from "./shared/telegram-business.js";
import { parseSupplierCatalog } from "./shared/telegram-parser.js";
import { fetchSupplierSource } from "./shared/source-monitors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const initialDatabase = {
  sampleData: false,
  suppliers: [{
    id: "sandromania",
    name: "Sandromania",
    username: "sandromania_bot",
    balance: 0,
    apiEnabled: false,
    connectionStatus: "telegram_user_account",
    monitorEnabled: true,
    monitorCommand: "/start",
    monitorIntervalMinutes: 15
  }],
  offers: [],
  purchases: []
};

export async function startServer({
  host = "127.0.0.1",
  port = Number(process.env.PORT || 3001),
  databaseFile = process.env.DB_PATH || path.join(__dirname, "data", "supplier-hub.sqlite"),
  serveStatic = process.env.NODE_ENV === "production",
  telegramAccountStore = null,
  telegramLibraryLoader = null,
  telegramBusinessStore = null,
  telegramBusinessFetch = globalThis.fetch
} = {}) {
  fs.mkdirSync(path.dirname(databaseFile), { recursive: true });

  const sqlite = new Database(databaseFile);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS telegram_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      direction TEXT NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
      supplier_username TEXT NOT NULL,
      message_id INTEGER,
      text TEXT NOT NULL,
      reply_markup_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_telegram_messages_username_id ON telegram_messages(supplier_username, id);
    CREATE TABLE IF NOT EXISTS telegram_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_update_id INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS supplier_price_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_username TEXT NOT NULL,
      supplier_name TEXT NOT NULL,
      offer_id TEXT NOT NULL,
      offer_title TEXT NOT NULL,
      old_price REAL NOT NULL,
      new_price REAL NOT NULL,
      delta REAL NOT NULL,
      change_percent REAL NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_supplier_price_changes_time
      ON supplier_price_changes(created_at DESC, supplier_username);
    INSERT OR IGNORE INTO telegram_state (id, last_update_id) VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS app_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  // Upgrade databases created by 1.2.8 without losing existing Telegram history.
  const telegramMessageColumns = sqlite.pragma("table_info(telegram_messages)");
  if (!telegramMessageColumns.some((column) => column.name === "reply_markup_json")) {
    sqlite.exec("ALTER TABLE telegram_messages ADD COLUMN reply_markup_json TEXT");
  }
  sqlite.exec(`
    DELETE FROM telegram_messages
    WHERE message_id IS NOT NULL
      AND id NOT IN (
        SELECT MAX(id)
        FROM telegram_messages
        WHERE message_id IS NOT NULL
        GROUP BY direction, supplier_username, message_id
      );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_telegram_messages_dedupe
      ON telegram_messages(direction, supplier_username, message_id);
  `);

  const readState = sqlite.prepare("SELECT payload, updated_at FROM app_state WHERE id = 1");
  const writeState = sqlite.prepare(`
    INSERT INTO app_state (id, payload, updated_at)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
  `);

  if (!readState.get()) {
    writeState.run(JSON.stringify(initialDatabase), new Date().toISOString());
  }


  const insertTelegramMessage = sqlite.prepare(`
    INSERT INTO telegram_messages (direction, supplier_username, message_id, text, reply_markup_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(direction, supplier_username, message_id) DO UPDATE SET
      text = excluded.text,
      reply_markup_json = excluded.reply_markup_json,
      created_at = excluded.created_at
  `);
  const pruneTelegramMessages = sqlite.prepare("DELETE FROM telegram_messages WHERE id NOT IN (SELECT id FROM telegram_messages ORDER BY id DESC LIMIT 5000)");
  const saveTelegramMessage = sqlite.transaction((message) => {
    const result = insertTelegramMessage.run(
      message.direction,
      message.username,
      message.messageId,
      message.text,
      message.replyMarkupJson,
      message.createdAt
    );
    if (result.changes) pruneTelegramMessages.run();
    return result.changes;
  });
  const listTelegramMessages = sqlite.prepare("SELECT id, direction, supplier_username AS supplierUsername, message_id AS messageId, text, reply_markup_json AS replyMarkupJson, created_at AS createdAt FROM telegram_messages WHERE (? = '' OR supplier_username = ?) ORDER BY id DESC LIMIT ?");
  const readTelegramOffset = sqlite.prepare("SELECT last_update_id FROM telegram_state WHERE id = 1");
  const writeTelegramOffset = sqlite.prepare("UPDATE telegram_state SET last_update_id = ? WHERE id = 1");
  const insertSupplierPriceChange = sqlite.prepare(`
    INSERT INTO supplier_price_changes (
      supplier_username, supplier_name, offer_id, offer_title,
      old_price, new_price, delta, change_percent, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const listSupplierPriceChanges = sqlite.prepare(`
    SELECT id, supplier_username AS supplierUsername, supplier_name AS supplierName,
      offer_id AS offerId, offer_title AS offerTitle, old_price AS oldPrice,
      new_price AS newPrice, delta, change_percent AS changePercent, created_at AS createdAt
    FROM supplier_price_changes
    WHERE (? = '' OR supplier_username = ?)
    ORDER BY id DESC LIMIT ?
  `);
  const pruneSupplierPriceChanges = sqlite.prepare(`
    DELETE FROM supplier_price_changes
    WHERE id NOT IN (SELECT id FROM supplier_price_changes ORDER BY id DESC LIMIT 5000)
  `);
  const readCurrentDatabase = () => {
    const row = readState.get();
    if (!row) throw new Error("Локальная база каталога недоступна.");
    const database = JSON.parse(row.payload);
    return database;
  };

  const nextDatabaseTimestamp = (previousValue = "") => {
    const previous = Date.parse(previousValue);
    const nextTime = Number.isFinite(previous) ? Math.max(Date.now(), previous + 1) : Date.now();
    return new Date(nextTime).toISOString();
  };

  const persistCurrentDatabase = (database) => {
    const current = readState.get();
    const timestamp = nextDatabaseTimestamp(current?.updated_at);
    writeState.run(JSON.stringify(database), timestamp);
    return timestamp;
  };

  const normalizeSupplierName = (value) => String(value || "").trim().replace(/^@/, "").toLowerCase();

  const persistIncomingMessage = async (message) => {
    const username = normalizeSupplierName(message.supplierUsername);
    if (!/^[a-z0-9_]{5,32}$/.test(username)) return;
    const replyMarkupJson = message.replyMarkup && typeof message.replyMarkup === "object"
      ? JSON.stringify(message.replyMarkup)
      : null;
    saveTelegramMessage({
      direction: message.direction,
      username,
      messageId: Number.isSafeInteger(Number(message.messageId)) && Number(message.messageId) > 0 ? Number(message.messageId) : null,
      text: String(message.text || "").slice(0, 4096),
      replyMarkupJson: replyMarkupJson && replyMarkupJson.length <= 65536 ? replyMarkupJson : null,
      createdAt: message.createdAt || new Date().toISOString()
    });

    if (message.direction !== "incoming") return;
    const keyboardRows = message.replyMarkup?.inline_keyboard || message.replyMarkup?.keyboard || [];
    const keyboardLines = Array.isArray(keyboardRows)
      ? keyboardRows.flatMap((row) => Array.isArray(row) ? row : [])
        .map((button) => typeof button === "string" ? button : String(button?.text || ""))
        .filter(Boolean)
      : [];
    const catalogText = [String(message.text || ""), ...keyboardLines].filter(Boolean).join("\n");
    const parsedProducts = parseSupplierCatalog(catalogText);
    const database = readCurrentDatabase();
    const supplier = database.suppliers.find((item) => normalizeSupplierName(item.username) === username);
    if (!supplier) return;

    const timestamp = message.createdAt || new Date().toISOString();
    supplier.lastTelegramMessageAt = timestamp;
    supplier.lastMonitorParsedCount = parsedProducts.length;
    supplier.lastMonitorStatus = parsedProducts.length
      ? "Данные каталога обновлены"
      : "Ответ получен, формат товаров не распознан";

    let changed = false;
    for (const parsed of parsedProducts) {
      const normalizedTitle = parsed.title.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      const existing = database.offers.find((offer) =>
        offer.supplierId === supplier.id &&
        (offer.telegramManaged === true || Boolean(offer.telegramUpdatedAt) || String(offer.id).startsWith("tg-")) &&
        offer.title.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{N}]+/gu, " ").trim() === normalizedTitle
      );

      if (existing) {
        const previousPrice = Number(existing.price);
        const currentPrice = Number(parsed.price);
        if (!existing.manualPriceOverride) {
          if (Number.isFinite(previousPrice) && Number.isFinite(currentPrice) && previousPrice !== currentPrice) {
            const delta = Number((currentPrice - previousPrice).toFixed(4));
            const changePercent = previousPrice === 0
              ? 0
              : Number(((delta / previousPrice) * 100).toFixed(2));
            insertSupplierPriceChange.run(
              username,
              supplier.name,
              existing.id,
              existing.title,
              previousPrice,
              currentPrice,
              delta,
              changePercent,
              timestamp
            );
            pruneSupplierPriceChanges.run();
          }
          existing.price = parsed.price;
        }
        if (!existing.manualStockOverride && parsed.stock !== null) {
          existing.stock = parsed.stock;
          existing.stockStatus = "verified";
        } else if (!existing.manualStockOverride && parsed.stock === null) {
          existing.stockStatus = "price_only";
        }
        existing.telegramUpdatedAt = timestamp;
        existing.description = "Последний ответ Telegram: " + parsed.rawLine;
      } else {
        database.offers.push({
          id: "tg-" + randomUUID(),
          supplierId: supplier.id,
          title: parsed.title,
          category: /chatgpt|openai|codex/i.test(parsed.title) ? "ChatGPT & Codex"
            : /claude|anthropic/i.test(parsed.title) ? "Claude"
            : /gemini|google/i.test(parsed.title) ? "Gemini & Antigravity"
            : "Прочее",
          subtitle: "Автоматически получено из Telegram",
          kind: "Telegram",
          price: parsed.price,
          stock: parsed.stock === null ? 0 : parsed.stock,
          minOrder: 1,
          maxOrder: 100,
          description: "Последний ответ Telegram: " + parsed.rawLine,
          apiAvailable: false,
          telegramManaged: true,
          manualPriceOverride: false,
          manualStockOverride: false,
          telegramUpdatedAt: timestamp,
          stockStatus: parsed.stock === null ? "unknown" : "verified"
        });
      }
      changed = true;
    }

    supplier.lastMonitorUpdatedAt = timestamp;
    if (changed || parsedProducts.length === 0) persistCurrentDatabase(database);
  };

  const telegram = createTelegramUserConnector({
    accountStore: telegramAccountStore,
    onMessage: persistIncomingMessage,
    libraryLoader: telegramLibraryLoader
  });

  const telegramBusiness = createTelegramBusinessConnector({
    accountStore: telegramBusinessStore,
    onMessage: persistIncomingMessage,
    fetchImpl: telegramBusinessFetch
  });

  let monitorBusy = false;
  let monitorTimer = null;

  const runSupplierMonitor = async ({ force = false, username = "" } = {}) => {
    const businessReady = telegramBusiness.getStatus().connected;
    const mtprotoReady = telegram.getStatus().connected;
    if (!businessReady && !mtprotoReady) {
      throw new Error("Сначала подключи своего бота к Telegram Business и дай ему доступ к чатам поставщиков.");
    }
    if (monitorBusy) return { busy: true, scanned: 0, skipped: 0 };
    monitorBusy = true;
    let scanned = 0;
    let skipped = 0;
    const results = [];
    try {
      const target = normalizeSupplierName(username);
      const suppliers = readCurrentDatabase().suppliers.filter((supplier) =>
        Boolean(supplier.username) &&
        (!target || normalizeSupplierName(supplier.username) === target) &&
        supplier.monitorEnabled !== false
      );

      const updateSupplier = (supplierUsername, mutate) => {
        const latestDatabase = readCurrentDatabase();
        const latestSupplier = latestDatabase.suppliers.find((item) =>
          normalizeSupplierName(item.username) === normalizeSupplierName(supplierUsername)
        );
        if (!latestSupplier) return null;
        mutate(latestSupplier);
        persistCurrentDatabase(latestDatabase);
        return latestSupplier;
      };

      for (const supplier of suppliers) {
        const intervalMinutes = Math.max(5, Math.min(1440, Number(supplier.monitorIntervalMinutes) || 15));
        const lastRequested = Date.parse(supplier.lastMonitorRequestedAt || "");
        if (!force && Number.isFinite(lastRequested) && Date.now() - lastRequested < intervalMinutes * 60_000) {
          skipped += 1;
          continue;
        }

        const requestedAt = new Date().toISOString();
        updateSupplier(supplier.username, (current) => {
          current.lastMonitorRequestedAt = requestedAt;
          current.lastMonitorStatus = "Запрашиваем каталог";
          current.lastMonitorError = "";
        });

        try {
          if (businessReady) {
            await telegramBusiness.scanSupplier(supplier.username, supplier.monitorCommand || "/start");
          } else {
            await telegram.scanSupplier(supplier.username, supplier.monitorCommand || "/start");
          }
          updateSupplier(supplier.username, (current) => {
            current.lastMonitorStatus = "Команда отправлена, ожидаем ответ";
          });
          scanned += 1;
          results.push({ username: supplier.username, ok: true });
        } catch (error) {
          const message = String(error?.message || "Не удалось запросить каталог поставщика").slice(0, 500);
          updateSupplier(supplier.username, (current) => {
            current.lastMonitorStatus = "Ошибка запроса";
            current.lastMonitorError = message;
          });
          results.push({ username: supplier.username, ok: false, error: message });
        }
        await sleep(1800);
      }

      return { busy: false, scanned, skipped, results };
    } finally {
      monitorBusy = false;
    }
  };

  monitorTimer = setInterval(() => {
    if ((!telegram.getStatus().connected && !telegramBusiness.getStatus().connected) || monitorBusy) return;
    void runSupplierMonitor({ force: false }).catch((error) => {
      console.error("Automatic Telegram supplier monitoring failed:", error?.message || error);
    });
  }, 60_000);


  let sourceMonitorBusy = false;
  let sourceMonitorTimer = null;

  const normalizedProductTitle = (value) => String(value || "")
    .toLocaleLowerCase("ru-RU")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

  const categoryForTitle = (title) => /chatgpt|openai|codex/i.test(title) ? "ChatGPT & Codex"
    : /claude|anthropic/i.test(title) ? "Claude"
    : /gemini|google/i.test(title) ? "Gemini & Antigravity"
    : /perplexity/i.test(title) ? "Perplexity"
    : /adobe/i.test(title) ? "Adobe"
    : /apple/i.test(title) ? "Apple"
    : "Прочее";

  const runSourceMonitor = async ({ force = false, supplierId = "", sourceId = "" } = {}) => {
    if (sourceMonitorBusy) return { busy: true, scanned: 0, skipped: 0, results: [] };
    sourceMonitorBusy = true;
    let scanned = 0;
    let skipped = 0;
    const results = [];
    try {
      const initial = readCurrentDatabase();
      const jobs = initial.suppliers.flatMap((supplier) =>
        (Array.isArray(supplier.sources) ? supplier.sources : [])
          .filter((source) =>
            source.enabled !== false &&
            (!supplierId || supplier.id === supplierId) &&
            (!sourceId || source.id === sourceId)
          )
          .map((source) => ({ supplierId: supplier.id, supplierName: supplier.name, source: { ...source } }))
      );

      for (const job of jobs) {
        const intervalMinutes = Math.max(5, Math.min(1440, Number(job.source.intervalMinutes) || 15));
        const lastChecked = Date.parse(job.source.lastCheckedAt || "");
        if (!force && Number.isFinite(lastChecked) && Date.now() - lastChecked < intervalMinutes * 60_000) {
          skipped += 1;
          continue;
        }

        const startedAt = new Date().toISOString();
        try {
          const result = await fetchSupplierSource(job.source);
          const timestamp = new Date().toISOString();
          const database = readCurrentDatabase();
          const supplier = database.suppliers.find((item) => item.id === job.supplierId);
          const source = supplier?.sources?.find((item) => item.id === job.source.id);
          if (!supplier || !source) {
            results.push({ supplierId: job.supplierId, sourceId: job.source.id, ok: false, error: "Источник был удалён во время проверки." });
            continue;
          }

          let updatedProducts = 0;
          for (const parsed of result.products) {
            const title = String(parsed.title || "").trim().slice(0, 300);
            const price = Number(parsed.price);
            if (!title || !Number.isFinite(price) || price < 0) continue;
            const key = normalizedProductTitle(title);
            if (!key) continue;

            const existing = database.offers.find((offer) =>
              offer.supplierId === supplier.id &&
              offer.sourceManaged === true &&
              normalizedProductTitle(offer.title) === key
            );
            if (existing) {
              const previousPrice = Number(existing.price);
              if (!existing.manualPriceOverride && Number.isFinite(previousPrice) && previousPrice !== price) {
                const delta = Number((price - previousPrice).toFixed(4));
                const changePercent = previousPrice === 0 ? 0 : Number(((delta / previousPrice) * 100).toFixed(2));
                const historyUsername = supplier.username || ("source_" + String(supplier.id).replace(/[^a-z0-9_]/gi, "_").slice(0, 20));
                insertSupplierPriceChange.run(
                  historyUsername,
                  supplier.name,
                  existing.id,
                  existing.title,
                  previousPrice,
                  price,
                  delta,
                  changePercent,
                  timestamp
                );
                pruneSupplierPriceChanges.run();
              }
              if (!existing.manualPriceOverride) existing.price = price;
              if (!existing.manualStockOverride) {
                if (parsed.stock === null || parsed.stock === undefined) {
                  existing.stockStatus = "price_only";
                } else {
                  existing.stock = parsed.stock;
                  existing.stockStatus = "verified";
                }
              }
              existing.sourceId = source.id;
              existing.sourceUpdatedAt = timestamp;
              existing.description = "Источник: " + source.url + (parsed.rawLine ? "\n" + parsed.rawLine : "");
            } else {
              database.offers.push({
                id: "src-" + randomUUID(),
                supplierId: supplier.id,
                title,
                category: categoryForTitle(title),
                subtitle: "Автоматически получено из " + ({
                  website: "сайта",
                  "telegram-channel": "публичного Telegram-канала",
                  rss: "RSS",
                  json: "JSON API"
                }[source.type] || "источника"),
                kind: "Source",
                price,
                stock: parsed.stock === null || parsed.stock === undefined ? 0 : parsed.stock,
                minOrder: 1,
                maxOrder: 100,
                description: "Источник: " + source.url + (parsed.rawLine ? "\n" + parsed.rawLine : ""),
                apiAvailable: false,
                sourceManaged: true,
                sourceId: source.id,
                sourceUpdatedAt: timestamp,
                manualPriceOverride: false,
                manualStockOverride: false,
                stockStatus: parsed.stock === null || parsed.stock === undefined ? "price_only" : "verified"
              });
            }
            updatedProducts += 1;
          }

          source.lastCheckedAt = timestamp;
          source.lastStatus = result.products.length
            ? "Получено товаров: " + result.products.length
            : "Источник доступен, товары не распознаны";
          source.lastParsedCount = result.products.length;
          source.lastError = "";
          source.lastResponseType = result.responseType.slice(0, 120);
          source.lastBytes = result.bytes;
          supplier.lastSourceScanAt = timestamp;
          persistCurrentDatabase(database);
          scanned += 1;
          results.push({
            supplierId: supplier.id,
            sourceId: source.id,
            ok: true,
            products: result.products.length,
            updated: updatedProducts
          });
        } catch (error) {
          const message = String(error?.message || "Не удалось проверить источник.").slice(0, 500);
          const database = readCurrentDatabase();
          const supplier = database.suppliers.find((item) => item.id === job.supplierId);
          const source = supplier?.sources?.find((item) => item.id === job.source.id);
          if (source) {
            source.lastCheckedAt = startedAt;
            source.lastStatus = "Ошибка проверки";
            source.lastError = message;
            persistCurrentDatabase(database);
          }
          results.push({ supplierId: job.supplierId, sourceId: job.source.id, ok: false, error: message });
        }
        await sleep(900);
      }
      return { busy: false, scanned, skipped, results };
    } finally {
      sourceMonitorBusy = false;
    }
  };

  sourceMonitorTimer = setInterval(() => {
    if (sourceMonitorBusy) return;
    void runSourceMonitor({ force: false }).catch((error) => {
      console.error("Automatic public supplier source monitoring failed:", error?.message || error);
    });
  }, 60_000);

  const api = express();
  let boundPort = port;
  api.disable("x-powered-by");
  api.use((req, res, next) => {
    const expectedHost = (host + ":" + boundPort).toLowerCase();
    const requestHost = String(req.headers.host || "").toLowerCase();
    if (requestHost !== expectedHost) {
      return res.status(403).json({ error: "Invalid Host header" });
    }
    next();
  });
  api.use(express.json({ limit: "8mb", strict: true }));
  api.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'self'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'");
    next();
  });


  api.get("/api/telegram/status", (_req, res) => {
    res.json({ status: telegram.getStatus() });
  });

  api.get("/api/telegram/business/status", (_req, res) => {
    res.json({ status: telegramBusiness.getStatus() });
  });

  api.post("/api/telegram/business/connect", async (req, res) => {
    try {
      const status = await telegramBusiness.connect(req.body?.token);
      res.json({ ok: true, status });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось подключить Business-бота." });
    }
  });

  api.post("/api/telegram/business/disconnect", async (_req, res) => {
    try {
      const status = await telegramBusiness.disconnect({ clearStore: true });
      res.json({ ok: true, status });
    } catch (error) {
      res.status(500).json({ error: error?.message || "Не удалось отключить Business-бота." });
    }
  });

  api.post("/api/telegram/business/send", async (req, res) => {
    try {
      const message = await telegramBusiness.sendMessage(req.body?.username, req.body?.text, {
        replyToMessageId: req.body?.replyToMessageId
      });
      res.json({ ok: true, message });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось отправить сообщение поставщику." });
    }
  });

  api.post("/api/telegram/business/button", async (req, res) => {
    try {
      const message = await telegramBusiness.sendButton(
        req.body?.username,
        req.body?.messageId,
        req.body?.rowIndex,
        req.body?.buttonIndex,
        req.body?.replyMarkup
      );
      res.json({ ok: true, message });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось отправить подпись кнопки поставщику." });
    }
  });

  api.get("/api/telegram/messages", (req, res) => {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 100;
    const username = String(req.query.username || "").trim().replace(/^@/, "").toLowerCase();
    if (username && !/^[a-z0-9_]{5,32}$/.test(username)) {
      return res.status(400).json({ error: "Некорректный Telegram username." });
    }
    const rows = listTelegramMessages.all(username, username, limit).reverse().map((row) => {
      let replyMarkup = null;
      if (row.replyMarkupJson) {
        try { replyMarkup = JSON.parse(row.replyMarkupJson); } catch {}
      }
      const { replyMarkupJson: _unused, ...message } = row;
      return { ...message, replyMarkup };
    });
    res.json({ messages: rows });
  });

  api.get("/api/telegram/price-changes", (req, res) => {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 30;
    const username = String(req.query.username || "").trim().replace(/^@/, "").toLowerCase();
    if (username && !/^[a-z0-9_]{5,32}$/.test(username)) {
      return res.status(400).json({ error: "Некорректный Telegram username." });
    }
    res.json({ changes: listSupplierPriceChanges.all(username, username, limit) });
  });

  api.get("/api/telegram/monitor/status", (_req, res) => {
    try {
      const database = readCurrentDatabase();
      res.json({
        suppliers: database.suppliers.filter((supplier) => Boolean(supplier.username)).map((supplier) => ({
          id: supplier.id,
          name: supplier.name,
          username: supplier.username,
          monitorEnabled: supplier.monitorEnabled !== false,
          monitorCommand: supplier.monitorCommand || "/start",
          monitorIntervalMinutes: Math.max(5, Number(supplier.monitorIntervalMinutes) || 15),
          lastMonitorRequestedAt: supplier.lastMonitorRequestedAt || null,
          lastTelegramMessageAt: supplier.lastTelegramMessageAt || null,
          lastMonitorUpdatedAt: supplier.lastMonitorUpdatedAt || null,
          lastMonitorParsedCount: Number(supplier.lastMonitorParsedCount) || 0,
          lastMonitorStatus: supplier.lastMonitorStatus || "Ожидает первого опроса",
          lastMonitorError: supplier.lastMonitorError || ""
        }))
      });
    } catch (error) {
      res.status(500).json({ error: error?.message || "Не удалось получить состояние мониторинга." });
    }
  });

  api.post("/api/telegram/login/start", async (req, res) => {
    try {
      const status = await telegram.beginLogin({
        apiId: req.body?.apiId,
        apiHash: req.body?.apiHash,
        phone: req.body?.phone
      });
      res.json({ ok: true, status });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось начать вход в Telegram." });
    }
  });

  api.post("/api/telegram/login/code", async (req, res) => {
    try {
      const status = await telegram.submitCode(req.body?.code);
      res.json({ ok: true, status });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось принять код Telegram." });
    }
  });

  api.post("/api/telegram/login/password", async (req, res) => {
    try {
      const status = await telegram.submitPassword(req.body?.password);
      res.json({ ok: true, status });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось принять пароль Telegram." });
    }
  });

  api.post("/api/telegram/login/email", async (req, res) => {
    try {
      const status = await telegram.submitEmail(req.body?.email);
      res.json({ ok: true, status });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось принять адрес электронной почты." });
    }
  });

  api.post("/api/telegram/login/email-code", async (req, res) => {
    try {
      const status = await telegram.submitEmailCode(req.body?.code);
      res.json({ ok: true, status });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось принять код электронной почты." });
    }
  });

  api.post("/api/telegram/disconnect", async (_req, res) => {
    try {
      const status = await telegram.disconnect({ clearStore: true });
      res.json({ ok: true, status });
    } catch (error) {
      res.status(500).json({ error: error?.message || "Не удалось отключить Telegram." });
    }
  });

  api.post("/api/telegram/send", async (req, res) => {
    try {
      const result = telegramBusiness.getStatus().connected
        ? await telegramBusiness.sendMessage(req.body?.username, req.body?.text)
        : await telegram.sendMessage(req.body?.username, req.body?.text);
      res.json({ ok: true, message: result });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось отправить сообщение поставщику." });
    }
  });

  api.post("/api/telegram/button", async (req, res) => {
    try {
      const result = telegramBusiness.getStatus().connected
        ? await telegramBusiness.sendButton(req.body?.username, req.body?.messageId, req.body?.rowIndex, req.body?.buttonIndex, req.body?.replyMarkup)
        : await telegram.clickButton(req.body?.username, req.body?.messageId, req.body?.rowIndex, req.body?.buttonIndex);
      res.json({ ok: true, message: result });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось нажать кнопку Telegram." });
    }
  });

  api.post("/api/telegram/monitor/run", async (req, res) => {
    try {
      const result = await runSupplierMonitor({
        force: true,
        username: req.body?.username || ""
      });
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось запустить мониторинг поставщиков." });
    }
  });

  api.post("/api/telegram/monitor/config", (req, res) => {
    try {
      const username = normalizeSupplierName(req.body?.username);
      const database = readCurrentDatabase();
      const supplier = database.suppliers.find((item) => normalizeSupplierName(item.username) === username);
      if (!supplier) return res.status(404).json({ error: "Поставщик не найден в каталоге." });
      const command = String(req.body?.command || "/start").trim().slice(0, 128) || "/start";
      if (command.length > 128 || command.includes("\n")) return res.status(400).json({ error: "Команда слишком длинная или содержит перенос строки." });
      const interval = Number(req.body?.intervalMinutes);
      supplier.monitorEnabled = req.body?.enabled !== false;
      supplier.monitorCommand = command;
      supplier.monitorIntervalMinutes = Number.isFinite(interval) ? Math.max(5, Math.min(1440, Math.floor(interval))) : 15;
      persistCurrentDatabase(database);
      res.json({ ok: true, supplier: {
        username: supplier.username,
        monitorEnabled: supplier.monitorEnabled,
        monitorCommand: supplier.monitorCommand,
        monitorIntervalMinutes: supplier.monitorIntervalMinutes
      }});
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось сохранить параметры мониторинга." });
    }
  });


  api.get("/api/sources/status", (_req, res) => {
    try {
      const database = readCurrentDatabase();
      res.json({
        suppliers: database.suppliers.map((supplier) => ({
          id: supplier.id,
          name: supplier.name,
          sources: (Array.isArray(supplier.sources) ? supplier.sources : []).map((source) => ({
            ...source,
            lastError: source.lastError || "",
            lastStatus: source.lastStatus || "Ожидает проверки"
          }))
        }))
      });
    } catch (error) {
      res.status(500).json({ error: error?.message || "Не удалось получить состояние источников." });
    }
  });

  api.get("/api/sources/price-changes", (req, res) => {
    try {
      const supplierId = String(req.query.supplierId || "").trim();
      if (!supplierId) return res.status(400).json({ error: "Не выбран поставщик." });
      const database = readCurrentDatabase();
      const supplier = database.suppliers.find((item) => item.id === supplierId);
      if (!supplier) return res.status(404).json({ error: "Поставщик не найден." });
      const historyUsername = supplier.username || ("source_" + String(supplier.id).replace(/[^a-z0-9_]/gi, "_").slice(0, 20));
      const rawLimit = Number(req.query.limit);
      const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 30;
      res.json({ changes: listSupplierPriceChanges.all(historyUsername, historyUsername, limit) });
    } catch (error) {
      res.status(500).json({ error: error?.message || "Не удалось получить историю изменения цен." });
    }
  });

  api.post("/api/sources/scan", async (req, res) => {
    try {
      const supplierId = String(req.body?.supplierId || "").trim();
      const sourceId = String(req.body?.sourceId || "").trim();
      if (!supplierId || !sourceId) return res.status(400).json({ error: "Не выбран поставщик или источник." });
      const database = readCurrentDatabase();
      const supplier = database.suppliers.find((item) => item.id === supplierId);
      const source = supplier?.sources?.find((item) => item.id === sourceId);
      if (!source) return res.status(404).json({ error: "Источник не найден." });
      const result = await runSourceMonitor({ force: true, supplierId, sourceId });
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({ error: error?.message || "Не удалось проверить источник." });
    }
  });

  api.get("/api/health", (_req, res) => {
    const row = readState.get();
    if (!row) return res.status(503).json({ ok: false, error: "Database state is missing" });
    try {
      const current = JSON.parse(row.payload);
      const validationError = validateDatabase(current);
      if (validationError) return res.status(503).json({ ok: false, error: validationError });
    } catch {
      return res.status(503).json({ ok: false, error: "Database state is corrupted" });
    }
    res.json({
      ok: true,
      application: "AI Shop Hub",
      database: "sqlite",
      timestamp: new Date().toISOString()
    });
  });

  api.get("/api/database", (_req, res) => {
    const row = readState.get();
    if (!row) return res.status(500).json({ error: "Database state is missing" });
    try {
      res.json({ database: JSON.parse(row.payload), updatedAt: row.updated_at });
    } catch {
      res.status(500).json({ error: "Database state is corrupted" });
    }
  });

  api.put("/api/database", (req, res) => {
    const value = req.body?.database;
    const validationError = validateDatabase(value);
    if (validationError) return res.status(400).json({ error: validationError });

    const baseUpdatedAt = req.body?.baseUpdatedAt;
    if (baseUpdatedAt !== undefined && (typeof baseUpdatedAt !== "string" || baseUpdatedAt.length > 64)) {
      return res.status(400).json({ error: "Некорректная версия базы данных." });
    }

    const current = readState.get();
    if (baseUpdatedAt && current && baseUpdatedAt !== current.updated_at) {
      try {
        return res.status(409).json({
          error: "База изменилась после последней синхронизации. Объединяем локальные и новые данные.",
          database: JSON.parse(current.payload),
          updatedAt: current.updated_at
        });
      } catch {
        return res.status(503).json({ error: "Текущая база повреждена. Сначала восстанови резервную копию." });
      }
    }

    const timestamp = nextDatabaseTimestamp(current?.updated_at);
    try {
      writeState.run(JSON.stringify(value), timestamp);
      res.json({ ok: true, updatedAt: timestamp });
    } catch (error) {
      console.error("SQLite write error:", error);
      res.status(500).json({ error: "Could not save database" });
    }
  });

  api.use((req, res, next) => {
    if (req.path === "/api" || req.path.startsWith("/api/")) {
      return res.status(404).json({ error: "API route not found" });
    }
    next();
  });

  if (serveStatic) {
    const dist = path.join(__dirname, "dist");
    api.use(express.static(dist));
    api.use((req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return res.status(404).type("text/plain").send("Not Found");
      }
      res.sendFile(path.join(dist, "index.html"), (error) => {
        if (error) next(error);
      });
    });
  }

  api.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error?.status === 413 ? 413 : (error instanceof SyntaxError && "body" in error ? 400 : 500);
    if (status >= 500) console.error("Unhandled API error:", error);
    const message = status === 413
      ? "Request body is too large"
      : status === 400
        ? "Invalid JSON request body"
        : "Internal server error";
    res.status(status).json({ error: message });
  });

  const httpServer = await new Promise((resolve, reject) => {
    const instance = api.listen(port, host);
    instance.once("listening", () => resolve(instance));
    instance.once("error", reject);
  });
  const address = httpServer.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  boundPort = actualPort;

  console.log(`AI Shop Hub API listening on http://${host}:${actualPort}`);
  console.log(`SQLite database: ${databaseFile}`);
  void telegram.restore().catch((error) => console.error("Could not restore MTProto connection:", error?.message || error));
  void telegramBusiness.restore().catch((error) => console.error("Could not restore Telegram Business bot:", error?.message || error));

  return {
    port: actualPort,
    host,
    databaseFile,
    close: async () => {
      if (monitorTimer) clearInterval(monitorTimer);
      if (sourceMonitorTimer) clearInterval(sourceMonitorTimer);
      await telegram.shutdown();
      await telegramBusiness.shutdown();
      await new Promise((resolve, reject) => {
        httpServer.close((error) => {
          try { sqlite.close(); } catch (closeError) { if (!error) error = closeError; }
          if (error) reject(error);
          else resolve();
        });
        // Closing the server stops new requests; terminate remaining keep-alive
        // connections (for example the renderer's polling fetches) so shutdown
        // cannot hang while waiting for the Electron window to exit.
        if (typeof httpServer.closeAllConnections === "function") {
          httpServer.closeAllConnections();
        }
      });
    }
  };
}

const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedFile === fileURLToPath(import.meta.url)) {
  const running = await startServer();
  const shutdown = async () => {
    try {
      await running.close();
    } finally {
      process.exit(0);
    }
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
