import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { strict as assert } from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import Database from "better-sqlite3";
import { normalizeLegacyDatabase, validateDatabase } from "../shared/database-schema.js";
import { startServer as startTelegramServer } from "../server.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "supplier-hub-test-"));
const databaseFile = path.join(tempDir, "test.sqlite");
let child = null;
let output = "";

function startServer() {
  output = "";
  const process = spawn(globalThis.process.execPath, ["server.js"], {
    cwd: globalThis.process.cwd(),
    env: { ...globalThis.process.env, DB_PATH: databaseFile, PORT: "0", NODE_ENV: "test" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  process.stdout.on("data", (chunk) => { output += chunk.toString(); });
  process.stderr.on("data", (chunk) => { output += chunk.toString(); });
  return process;
}

async function stopServer(process) {
  if (!process || process.exitCode !== null) return;
  await new Promise((resolve) => {
    const finish = () => resolve();
    process.once("exit", finish);
    try {
      process.kill("SIGTERM");
    } catch {
      process.off("exit", finish);
      resolve();
    }
  });
}

async function waitForServer(process, { allowUnhealthy = false } = {}) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (process.exitCode !== null) {
      throw new Error("Server exited before becoming ready. Logs:\n" + output);
    }

    const match = output.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
    if (match) {
      const port = Number(match[1]);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (response.ok || (allowUnhealthy && response.status === 503)) return port;
      } catch {}
    }
    await delay(200);
  }
  throw new Error("Server did not start. Logs:\n" + output);
}

async function getRawHttpStatus(port, hostHeader) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let response = "";
    socket.setTimeout(5000, () => {
      socket.destroy(new Error("Timed out while testing raw HTTP Host header."));
    });
    socket.once("connect", () => {
      socket.write(
        "GET /api/health HTTP/1.1\r\n" +
        "Host: " + hostHeader + "\r\n" +
        "Connection: close\r\n\r\n"
      );
    });
    socket.on("data", (chunk) => { response += chunk.toString("utf8"); });
    socket.once("end", () => {
      const match = response.match(/^HTTP\/1\.[01] (\d{3})/);
      if (!match) return reject(new Error("Invalid HTTP response: " + response.slice(0, 200)));
      resolve(Number(match[1]));
    });
    socket.once("error", reject);
  });
}

const getDatabase = (port) =>
  fetch(`http://127.0.0.1:${port}/api/database`).then(async (response) => {
    assert.equal(response.status, 200, "Database read must succeed");
    return response.json();
  });

const saveDatabase = (port, database, baseUpdatedAt) =>
  fetch(`http://127.0.0.1:${port}/api/database`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      database,
      ...(baseUpdatedAt ? { baseUpdatedAt } : {})
    })
  });

try {
  const legacyDocument = {
    suppliers: [{ id: "legacy-shop", name: "Legacy supplier", username: "legacy_supplier", balance: 0 }],
    offers: [{
      id: "legacy-offer", supplierId: "legacy-shop", title: "Legacy item",
      category: "Test", price: 1.5, stock: 2.5, minOrder: 5, maxOrder: 2
    }],
    purchases: []
  };
  const migrated = normalizeLegacyDatabase(legacyDocument);
  assert.equal(migrated.offers[0].stock, 2.5, "Legacy fractional stock must not be discarded");
  assert.equal(migrated.offers[0].minOrder, 5);
  assert.equal(migrated.offers[0].maxOrder, 5, "Invalid legacy max order must be raised to the minimum");
  assert.equal(validateDatabase(migrated), null, "Normalized legacy data must remain valid");

  child = startServer();
  let port = await waitForServer(child);
  const first = await getDatabase(port);
  assert.equal(first.database.suppliers[0].username, "sandromania_bot");

  const rebindStatus = await getRawHttpStatus(port, "attacker.example");
  assert.equal(rebindStatus, 403, "Untrusted Host headers must be rejected");

  const missingRoute = await fetch(`http://127.0.0.1:${port}/api/not-a-route`);
  assert.equal(missingRoute.status, 404, "Unknown API routes must return 404");
  assert.equal((await missingRoute.json()).error, "API route not found");

  const apiRoot = await fetch(`http://127.0.0.1:${port}/api`);
  assert.equal(apiRoot.status, 404, "The bare /api path must not return the SPA document");
  assert.equal((await apiRoot.json()).error, "API route not found");



  const malformedJson = await fetch(`http://127.0.0.1:${port}/api/database`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: '{"database":'
  });
  assert.equal(malformedJson.status, 400, "Malformed JSON must return 400");
  assert.equal((await malformedJson.json()).error, "Invalid JSON request body");

  // Invalid records must be rejected without changing the last good database.
  const invalid = {
    ...first.database,
    offers: [{
      id: "invalid-offer",
      supplierId: "sandromania",
      title: "Invalid order range",
      category: "Test",
      price: 10,
      stock: 5,
      minOrder: 6,
      maxOrder: 2
    }]
  };
  const negativeBalance = {
    ...first.database,
    suppliers: first.database.suppliers.map((supplier) => ({ ...supplier, balance: -0.01 }))
  };
  const rejectedBalance = await saveDatabase(port, negativeBalance);
  assert.equal(rejectedBalance.status, 400, "Negative supplier balances must be rejected");

  const rejected = await saveDatabase(port, invalid);
  assert.equal(rejected.status, 400, "Invalid min/max order values must be rejected");
  const afterRejectedWrite = await getDatabase(port);
  assert.deepEqual(afterRejectedWrite.database, first.database, "Rejected writes must not alter stored data");

  const changed = {
    ...first.database,
    suppliers: [...first.database.suppliers, {
      id: "test-shop", name: "Test supplier", username: "test_supplier_bot",
      balance: 10, apiEnabled: false
    }],
    offers: [{
      id: "test-offer", supplierId: "test-shop", title: "Test product",
      category: "Test", price: 12.5, stock: 7, minOrder: 2, maxOrder: 5
    }]
  };
  const saved = await saveDatabase(port, changed, first.updatedAt);
  assert.equal(saved.status, 200, "A write based on the latest SQLite revision must succeed");
  const savedPayload = await saved.json();
  assert.ok(savedPayload.updatedAt, "Successful database writes must return the new revision");

  const staleDatabase = {
    ...changed,
    suppliers: changed.suppliers.map((supplier) =>
      supplier.id === "test-shop" ? { ...supplier, balance: 99 } : supplier
    )
  };
  const staleWrite = await saveDatabase(port, staleDatabase, first.updatedAt);
  assert.equal(staleWrite.status, 409, "A stale client revision must not overwrite newer Telegram catalogue data");
  const stalePayload = await staleWrite.json();
  assert.deepEqual(stalePayload.database, changed, "A revision conflict must return the current server snapshot");
  const afterConflict = await getDatabase(port);
  assert.deepEqual(afterConflict.database, changed, "A stale write must not alter the current SQLite state");

  const currentRevisionWrite = await saveDatabase(port, staleDatabase, savedPayload.updatedAt);
  assert.equal(currentRevisionWrite.status, 200, "A retry using the returned current revision must succeed");

  await stopServer(child);
  child = null;

  // Restart on a newly assigned port and reopen the same SQLite file.
  child = startServer();
  port = await waitForServer(child);
  const afterRestart = await getDatabase(port);
  assert.deepEqual(afterRestart.database, staleDatabase, "All records must survive server restart after a conflict-safe retry");

  const invalidQuantity = {
    ...staleDatabase,
    purchases: [{
      id: "bad-order", offerId: "test-offer", title: "Test product",
      quantity: 1.5, unitPrice: 12.5, total: 18.75,
      status: "Local", createdAt: new Date().toISOString()
    }]
  };
  const rejectedQuantity = await saveDatabase(port, invalidQuantity);
  assert.equal(rejectedQuantity.status, 400, "Fractional order quantities must be rejected");
  const afterSecondRejectedWrite = await getDatabase(port);
  assert.deepEqual(afterSecondRejectedWrite.database, staleDatabase, "Rejected order data must not replace good data");

  await stopServer(child);
  child = null;

  // Simulate damaged SQLite JSON and verify that a valid backup can repair the main database.
  const damagedDb = new Database(databaseFile);
  damagedDb.prepare("UPDATE app_state SET payload = ? WHERE id = 1").run("{broken-json");
  damagedDb.close();

  child = startServer();
  port = await waitForServer(child, { allowUnhealthy: true });
  const unhealthy = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(unhealthy.status, 503, "Health must detect damaged SQLite JSON");
  const repair = await saveDatabase(port, staleDatabase);
  assert.equal(repair.status, 200, "A valid backup must be able to repair damaged SQLite JSON");
  const healthy = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(healthy.status, 200, "Health must recover after valid backup import");
  const repaired = await getDatabase(port);
  assert.deepEqual(repaired.database, staleDatabase, "Repaired SQLite state must equal the imported backup");

  // Exercise a 1.2.8 SQLite file to verify the reply-keyboard column migration.
  const telegramDatabaseFile = path.join(tempDir, "telegram.sqlite");
  const legacyTelegramDatabase = new Database(telegramDatabaseFile);
  legacyTelegramDatabase.exec(`
    CREATE TABLE telegram_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      direction TEXT NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
      supplier_username TEXT NOT NULL,
      message_id INTEGER,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  legacyTelegramDatabase.prepare("INSERT INTO telegram_messages (direction, supplier_username, message_id, text, created_at) VALUES (?, ?, ?, ?, ?)")
    .run("incoming", "legacy_supplier", 4, "Old 1.2.8 message", new Date().toISOString());
  legacyTelegramDatabase.close();

  // Exercise account-level Telegram monitor API without sending live login details.
  let savedTelegramSession = null;
  let clearedTelegramSession = false;
  let fakeTelegramClient = null;
  const fakeTelegramEvents = [];

  class FakeTelegramSession {
    constructor(value = "") { this.value = value; }
    save() { return "fake-mtproto-session"; }
  }
  class FakeNewMessage {
    constructor(options) { this.kind = "new-message"; this.options = options; }
  }
  class FakeEditedMessage {
    constructor(options) { this.kind = "edited-message"; this.options = options; }
  }
  class FakeTelegramClient {
    constructor(session, apiId, apiHash) {
      fakeTelegramClient = this;
      this.session = session;
      this.apiId = apiId;
      this.apiHash = apiHash;
      this.handlers = [];
    }
    async connect() {}
    async checkAuthorization() { return true; }
    async getMe() { return { bot: false, firstName: "Smoke", username: "smoke_test_user" }; }
    async start(options) {
      const code = await options.phoneCode();
      if (code !== "12345") throw new Error("Unexpected fake Telegram verification code.");
    }
    addEventHandler(handler, builder) {
      this.handlers.push({ handler, builder });
      fakeTelegramEvents.push(builder.kind);
    }
    removeEventHandler() {}
    async disconnect() {}
    async sendMessage() { return { id: 700 }; }
    async getInputEntity(username) { return { username }; }
    async getMessages(_peer, params) {
      const entry = this.mockMessages?.get(Number(params.ids));
      return entry ? [entry] : [];
    }
    async invoke() { return { ok: true }; }
  }

  const telegramServer = await startTelegramServer({
    host: "127.0.0.1",
    port: 0,
    databaseFile: telegramDatabaseFile,
    serveStatic: false,
    telegramAccountStore: {
      load: async () => savedTelegramSession,
      save: async (value) => { savedTelegramSession = value; },
      clear: async () => { savedTelegramSession = null; clearedTelegramSession = true; }
    },
    telegramLibraryLoader: async () => ({
      TelegramClient: FakeTelegramClient,
      StringSession: FakeTelegramSession,
      NewMessage: FakeNewMessage,
      EditedMessage: FakeEditedMessage,
      Api: {}
    })
  });
  try {
    const telegramBase = "http://" + telegramServer.host + ":" + telegramServer.port;
    const initialTelegramStatus = await (await fetch(telegramBase + "/api/telegram/status")).json();
    assert.equal(initialTelegramStatus.status.connected, false, "Telegram must start disconnected without a saved user session");

    const monitorStatus = await (await fetch(telegramBase + "/api/telegram/monitor/status")).json();
    assert.equal(monitorStatus.suppliers[0].username, "sandromania_bot", "The configured Sandromania supplier must remain present");
    assert.equal(monitorStatus.suppliers[0].monitorEnabled, true, "Existing suppliers must be eligible for automatic monitoring by default");
    assert.equal(monitorStatus.suppliers[0].monitorIntervalMinutes, 15, "New suppliers must receive the conservative default interval");

    const emptyPriceChanges = await (await fetch(telegramBase + "/api/telegram/price-changes?username=sandromania_bot&limit=10")).json();
    assert.deepEqual(emptyPriceChanges.changes, [], "A new supplier must start with an empty price-change history");
    const invalidPriceChangesFilter = await fetch(telegramBase + "/api/telegram/price-changes?username=bad%20username");
    assert.equal(invalidPriceChangesFilter.status, 400, "The price-change history must validate Telegram usernames");

    const invalidLogin = await fetch(telegramBase + "/api/telegram/login/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiId: "not-an-id", apiHash: "bad", phone: "123" })
    });
    assert.equal(invalidLogin.status, 400, "Invalid MTProto credentials must be rejected before attempting network login");

    const configResponse = await fetch(telegramBase + "/api/telegram/monitor/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "sandromania_bot", enabled: true, command: "/catalog", intervalMinutes: 2 })
    });
    assert.equal(configResponse.status, 200, "Supplier monitor settings must be editable");
    const savedConfig = await configResponse.json();
    assert.equal(savedConfig.supplier.monitorCommand, "/catalog");
    assert.equal(savedConfig.supplier.monitorIntervalMinutes, 5, "Monitor intervals must be clamped to at least five minutes");

    const disconnectedRun = await fetch(telegramBase + "/api/telegram/monitor/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(disconnectedRun.status, 400, "A live monitor run must require a connected user account");

    const disconnectedButton = await fetch(telegramBase + "/api/telegram/button", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "sandromania_bot", messageId: 1, rowIndex: 0, buttonIndex: 0 })
    });
    assert.equal(disconnectedButton.status, 400, "Manual supplier keyboard actions must require a connected user account");

    const migratedHistory = await (await fetch(telegramBase + "/api/telegram/messages?username=legacy_supplier")).json();
    assert.equal(migratedHistory.messages[0]?.text, "Old 1.2.8 message", "Existing Telegram history must survive the 1.2.8 database migration");
    assert.equal(migratedHistory.messages[0]?.replyMarkup, null, "Old messages must receive a null keyboard after migration");

    // A manually created offer with the same title as a supplier item must not be overwritten.
    const beforeCatalog = await (await fetch(telegramBase + "/api/database")).json();
    const manualClaude = {
      id: "manual-claude",
      supplierId: "sandromania",
      title: "Claude Pro",
      category: "Claude",
      subtitle: "Manual card",
      kind: "Manual",
      price: 999,
      stock: 3,
      minOrder: 1,
      maxOrder: 10,
      description: "Manually entered product",
      apiAvailable: false
    };
    const manualDatabase = {
      ...beforeCatalog.database,
      offers: [...beforeCatalog.database.offers, manualClaude]
    };
    const savedManual = await saveDatabase(telegramServer.port, manualDatabase, beforeCatalog.updatedAt);
    assert.equal(savedManual.status, 200, "A manual offer must be persisted before Telegram import.");

    const loginStart = await fetch(telegramBase + "/api/telegram/login/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        apiId: 123456,
        apiHash: "0123456789abcdef0123456789abcdef",
        phone: "+79990000000"
      })
    });
    assert.equal(loginStart.status, 200, "A fake MTProto login must reach the code challenge.");
    const loginState = await loginStart.json();
    assert.equal(loginState.status.loginStep, "code");

    const loginCode = await fetch(telegramBase + "/api/telegram/login/code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "12345" })
    });
    assert.equal(loginCode.status, 200, "The fake verification code must be accepted.");

    let connected = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const status = await (await fetch(telegramBase + "/api/telegram/status")).json();
      if (status.status.connected) { connected = true; break; }
      await delay(5);
    }
    assert.equal(connected, true, "Telegram user session must activate after verification.");
    assert.deepEqual(fakeTelegramEvents, ["new-message", "edited-message"]);

    const messageHandler = fakeTelegramClient.handlers.find((entry) => entry.builder.kind === "new-message")?.handler;
    const editedHandler = fakeTelegramClient.handlers.find((entry) => entry.builder.kind === "edited-message")?.handler;
    assert.equal(typeof messageHandler, "function", "The server must subscribe to incoming messages.");
    assert.equal(typeof editedHandler, "function", "The server must subscribe to message edits.");

    const botSender = async () => ({ bot: true, username: "sandromania_bot" });
    const date1 = new Date("2026-12-06T12:00:00.000Z");
    await messageHandler({
      isPrivate: true,
      message: {
        id: 101, date: date1,
        text: "GPT Plus — 100 ₽ — остаток: 10 шт.",
        replyMarkup: null,
        getSender: botSender
      }
    });
    let importedDatabase = await getDatabase(telegramServer.port);
    const importedGpt = importedDatabase.database.offers.find((offer) => offer.telegramManaged && offer.title === "GPT Plus");
    assert.ok(importedGpt, "A supplier message must create a Telegram-managed product.");
    assert.equal(importedGpt.price, 100);
    assert.equal(importedGpt.stock, 10);
    assert.equal(importedGpt.manualPriceOverride, false);
    assert.equal(importedGpt.manualStockOverride, false);

    await editedHandler({
      isPrivate: true,
      message: {
        id: 101, date: date1,
        editDate: new Date("2026-12-06T12:01:00.000Z"),
        text: "GPT Plus — 90 ₽ — остаток: 7 шт.",
        replyMarkup: null,
        getSender: botSender
      }
    });
    importedDatabase = await getDatabase(telegramServer.port);
    const changedGpt = importedDatabase.database.offers.find((offer) => offer.id === importedGpt.id);
    assert.equal(changedGpt.price, 90, "An edited supplier message must update an imported price.");
    assert.equal(changedGpt.stock, 7, "An edited supplier message must update an imported stock value.");

    const priceHistory = await (await fetch(telegramBase + "/api/telegram/price-changes?username=sandromania_bot")).json();
    assert.equal(priceHistory.changes.length, 1, "The price update must appear in the supplier price history.");
    assert.equal(priceHistory.changes[0].oldPrice, 100);
    assert.equal(priceHistory.changes[0].newPrice, 90);
    assert.equal(priceHistory.changes[0].delta, -10);

    // Manually pinned values must remain untouched by the next supplier update.
    const beforePin = await getDatabase(telegramServer.port);
    const pinnedDatabase = {
      ...beforePin.database,
      offers: beforePin.database.offers.map((offer) => offer.id === changedGpt.id
        ? {
            ...offer,
            price: 85,
            stock: 5,
            manualPriceOverride: true,
            manualStockOverride: true,
            stockStatus: "manual_override"
          }
        : offer)
    };
    const pinSave = await saveDatabase(telegramServer.port, pinnedDatabase, beforePin.updatedAt);
    assert.equal(pinSave.status, 200, "Manual price and stock overrides must save.");
    await editedHandler({
      isPrivate: true,
      message: {
        id: 101, date: date1,
        editDate: new Date("2026-12-06T12:02:00.000Z"),
        text: "GPT Plus — 80 ₽ — остаток: 2 шт.",
        replyMarkup: null,
        getSender: botSender
      }
    });
    importedDatabase = await getDatabase(telegramServer.port);
    const stillPinned = importedDatabase.database.offers.find((offer) => offer.id === changedGpt.id);
    assert.equal(stillPinned.price, 85, "A pinned manual price must not be overwritten.");
    assert.equal(stillPinned.stock, 5, "A pinned manual stock value must not be overwritten.");
    assert.equal(stillPinned.stockStatus, "manual_override");
    const unchangedPriceHistory = await (await fetch(telegramBase + "/api/telegram/price-changes?username=sandromania_bot")).json();
    assert.equal(unchangedPriceHistory.changes.length, 1, "Pinned prices must not produce automatic price-change entries.");

    // A manual product must remain unchanged, while Telegram gets its own managed row.
    await messageHandler({
      isPrivate: true,
      message: {
        id: 102,
        date: new Date("2026-12-06T12:03:00.000Z"),
        text: "Claude Pro — 300 ₽ — остаток: 5 шт.",
        replyMarkup: null,
        getSender: botSender
      }
    });
    importedDatabase = await getDatabase(telegramServer.port);
    const untouchedManualClaude = importedDatabase.database.offers.find((offer) => offer.id === "manual-claude");
    assert.equal(untouchedManualClaude.price, 999, "A manual offer with the same title must not be overwritten.");
    assert.equal(untouchedManualClaude.stock, 3);
    assert.ok(importedDatabase.database.offers.some((offer) =>
      offer.telegramManaged && offer.title === "Claude Pro" && offer.id !== "manual-claude"
    ), "The Telegram product must be stored as its own managed offer.");

    const disconnectedTelegram = await fetch(telegramBase + "/api/telegram/disconnect", { method: "POST" });
    assert.equal(disconnectedTelegram.status, 200, "Telegram disconnect route must succeed");
    assert.equal(clearedTelegramSession, true, "Disconnect must clear the encrypted user-session storage adapter");
    const finalTelegramStatus = await (await fetch(telegramBase + "/api/telegram/status")).json();
    assert.equal(finalTelegramStatus.status.connected, false, "Disconnected status must not retain an active user session.");
  } finally {
    await telegramServer.close();
  }

  console.log("PASS: SQLite persistence, recovery, MTProto monitor API, supplier settings and Telegram history migration.");
} finally {
  await stopServer(child);
  fs.rmSync(tempDir, { recursive: true, force: true });
}
