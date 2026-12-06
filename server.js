import express from "express";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDatabase } from "./shared/database-schema.js";
import { createTelegramBotConnector } from "./shared/telegram-bot.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const initialDatabase = {
  sampleData: false,
  suppliers: [{
    id: "sandromania",
    name: "Sandromania",
    username: "sandromania_bot",
    balance: 0,
    apiEnabled: false,
    connectionStatus: "documentation_required"
  }],
  offers: [],
  purchases: []
};

export async function startServer({
  host = "127.0.0.1",
  port = Number(process.env.PORT || 3001),
  databaseFile = process.env.DB_PATH || path.join(__dirname, "data", "supplier-hub.sqlite"),
  serveStatic = process.env.NODE_ENV === "production",
  telegramTokenStore = null,
  telegramFetch = globalThis.fetch,
  telegramPollTimeoutSeconds = 15,
  telegramPollRetryDelayMs = 1500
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


  const insertTelegramMessage = sqlite.prepare("INSERT OR IGNORE INTO telegram_messages (direction, supplier_username, message_id, text, reply_markup_json, created_at) VALUES (?, ?, ?, ?, ?, ?)");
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
  const telegram = createTelegramBotConnector({
    tokenStore: telegramTokenStore,
    fetchImpl: telegramFetch,
    pollTimeoutSeconds: telegramPollTimeoutSeconds,
    pollRetryDelayMs: telegramPollRetryDelayMs,
    loadOffset: async () => Number(readTelegramOffset.get()?.last_update_id) || 0,
    saveOffset: async (value) => { writeTelegramOffset.run(Math.max(0, Math.floor(Number(value) || 0))); },
    onMessage: async (message) => {
      const username = String(message.supplierUsername || "").replace(/^@/, "").toLowerCase();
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
    }
  });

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

  api.post("/api/telegram/connect", async (req, res) => {
    try {
      const status = await telegram.connect(req.body?.token);
      res.json({ ok: true, status });
    } catch (error) {
      const message = error?.message || "Не удалось подключить Telegram-бота.";
      res.status(message.includes("защищённое хранилище") ? 503 : 400).json({ error: message });
    }
  });

  api.post("/api/telegram/disconnect", async (_req, res) => {
    try {
      const status = await telegram.disconnect();
      res.json({ ok: true, status });
    } catch (error) {
      res.status(500).json({ error: error?.message || "Не удалось отключить Telegram-бота." });
    }
  });

  api.post("/api/telegram/send", async (req, res) => {
    try {
      const result = await telegram.sendMessage(req.body?.username, req.body?.text);
      res.json({ ok: true, message: result });
    } catch (error) {
      res.status(error?.telegramCode === 401 ? 401 : 400).json({ error: error?.message || "Не удалось отправить сообщение Telegram." });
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

    const timestamp = new Date().toISOString();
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
  void telegram.restore().catch((error) => console.error("Could not restore Telegram connection:", error?.message || error));

  return {
    port: actualPort,
    host,
    databaseFile,
    close: async () => {
      await telegram.shutdown();
      await new Promise((resolve, reject) => {
        httpServer.close((error) => {
          try { sqlite.close(); } catch (closeError) { if (!error) error = closeError; }
          if (error) reject(error);
          else resolve();
        });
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
