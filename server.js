import express from "express";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3001);
const databaseFile = process.env.DB_PATH || path.join(__dirname, "data", "supplier-hub.sqlite");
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

const readState = sqlite.prepare("SELECT payload, updated_at FROM app_state WHERE id = 1");
const writeState = sqlite.prepare(`
  INSERT INTO app_state (id, payload, updated_at)
  VALUES (1, ?, ?)
  ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
`);

if (!readState.get()) {
  writeState.run(JSON.stringify(initialDatabase), new Date().toISOString());
}

function validateDatabase(value) {
  if (!value || typeof value !== "object") return "Database body is required";
  if (!Array.isArray(value.suppliers) || !Array.isArray(value.offers) || !Array.isArray(value.purchases)) {
    return "suppliers, offers and purchases must be arrays";
  }
  if (value.suppliers.length > 1000 || value.offers.length > 100000 || value.purchases.length > 100000) {
    return "Database exceeds allowed record limits";
  }
  const supplierIds = new Set(value.suppliers.map((item) => item?.id));
  for (const supplier of value.suppliers) {
    if (!supplier || typeof supplier.id !== "string" || typeof supplier.name !== "string" || typeof supplier.username !== "string") {
      return "Every supplier must have string id, name and username";
    }
  }
  for (const offer of value.offers) {
    if (!offer || typeof offer.id !== "string" || typeof offer.title !== "string" || !supplierIds.has(offer.supplierId)) {
      return "Every offer must have an id, title and existing supplier";
    }
    if (!Number.isFinite(Number(offer.price)) || Number(offer.price) < 0 || !Number.isFinite(Number(offer.stock)) || Number(offer.stock) < 0) {
      return "Offer price and stock must be non-negative numbers";
    }
  }
  for (const purchase of value.purchases) {
    if (!purchase || typeof purchase.id !== "string" || typeof purchase.title !== "string") {
      return "Every purchase must have an id and title";
    }
  }
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, "utf8") > 8 * 1024 * 1024) return "Database payload is too large";
  return null;
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "8mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, database: "sqlite", timestamp: new Date().toISOString() });
});

app.get("/api/database", (_req, res) => {
  const row = readState.get();
  if (!row) return res.status(500).json({ error: "Database state is missing" });
  try {
    res.json({ database: JSON.parse(row.payload), updatedAt: row.updated_at });
  } catch {
    res.status(500).json({ error: "Database state is corrupted" });
  }
});

app.put("/api/database", (req, res) => {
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

// The application is intentionally local-only until authentication is added.
if (process.env.NODE_ENV === "production") {
  const dist = path.join(__dirname, "dist");
  app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(dist, "index.html"), (error) => {
      if (error) next(error);
    });
  });
}

app.listen(port, "127.0.0.1", () => {
  console.log(`Supplier Market Hub API listening on http://127.0.0.1:${port}`);
  console.log(`SQLite database: ${databaseFile}`);
});

function closeDatabase() {
  try { sqlite.close(); } catch {}
}
process.on("SIGINT", () => { closeDatabase(); process.exit(0); });
process.on("SIGTERM", () => { closeDatabase(); process.exit(0); });
