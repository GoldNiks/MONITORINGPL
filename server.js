import express from "express";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDatabase } from "./shared/database-schema.js";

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
  serveStatic = process.env.NODE_ENV === "production"
} = {}) {
  fs.mkdirSync(path.dirname(databaseFile), { recursive: true });

  const sqlite = new Database(databaseFile);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS app_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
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

  const api = express();
  api.disable("x-powered-by");
  api.use(express.json({ limit: "8mb" }));

  api.get("/api/health", (_req, res) => {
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

  if (serveStatic) {
    const dist = path.join(__dirname, "dist");
    api.use(express.static(dist));
    api.use((req, res, next) => {
      if (req.path.startsWith("/api/")) return next();
      res.sendFile(path.join(dist, "index.html"), (error) => {
        if (error) next(error);
      });
    });
  }

  const httpServer = await new Promise((resolve, reject) => {
    const instance = api.listen(port, host);
    instance.once("listening", () => resolve(instance));
    instance.once("error", reject);
  });
  const address = httpServer.address();
  const actualPort = typeof address === "object" && address ? address.port : port;

  console.log(`AI Shop Hub API listening on http://${host}:${actualPort}`);
  console.log(`SQLite database: ${databaseFile}`);

  return {
    port: actualPort,
    host,
    databaseFile,
    close: () => new Promise((resolve, reject) => {
      httpServer.close((error) => {
        try {
          sqlite.close();
        } catch (closeError) {
          if (!error) error = closeError;
        }
        if (error) reject(error);
        else resolve();
      });
    })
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
