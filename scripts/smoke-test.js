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

const saveDatabase = (port, database) =>
  fetch(`http://127.0.0.1:${port}/api/database`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ database })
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
  const saved = await saveDatabase(port, changed);
  assert.equal(saved.status, 200, "Valid data must be saved");

  await stopServer(child);
  child = null;

  // Restart on a newly assigned port and reopen the same SQLite file.
  child = startServer();
  port = await waitForServer(child);
  const afterRestart = await getDatabase(port);
  assert.deepEqual(afterRestart.database, changed, "All records must survive server restart");

  const invalidQuantity = {
    ...changed,
    purchases: [{
      id: "bad-order", offerId: "test-offer", title: "Test product",
      quantity: 1.5, unitPrice: 12.5, total: 18.75,
      status: "Local", createdAt: new Date().toISOString()
    }]
  };
  const rejectedQuantity = await saveDatabase(port, invalidQuantity);
  assert.equal(rejectedQuantity.status, 400, "Fractional order quantities must be rejected");
  const afterSecondRejectedWrite = await getDatabase(port);
  assert.deepEqual(afterSecondRejectedWrite.database, changed, "Rejected order data must not replace good data");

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
  const repair = await saveDatabase(port, changed);
  assert.equal(repair.status, 200, "A valid backup must be able to repair damaged SQLite JSON");
  const healthy = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(healthy.status, 200, "Health must recover after valid backup import");
  const repaired = await getDatabase(port);
  assert.deepEqual(repaired.database, changed, "Repaired SQLite state must equal the imported backup");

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

  // Exercise the real Telegram integration routes with a deterministic fake Bot API.
  let savedTelegramToken = null;
  const supplierUpdate = {
    update_id: 501,
    message: {
      message_id: 31,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 7001, type: "private" },
      from: { id: 8001, is_bot: true, username: "sandromania_bot" },
      text: "Каталог поставщика доступен",
      reply_markup: {
        keyboard: [[{ text: "Каталог" }, { text: "Баланс" }]],
        resize_keyboard: true
      }
    }
  };
  let deliveredUpdates = [supplierUpdate];
  const telegramFetch = async (url, options = {}) => {
    const method = String(url).split("/").pop();
    const body = JSON.parse(options.body || "{}");
    const result = method === "getMe"
      ? { id: 9001, is_bot: true, first_name: "AI Shop Hub", username: "ai_shop_hub_test_bot" }
      : method === "sendMessage"
        ? { message_id: 41, date: Math.floor(Date.now() / 1000), chat: { id: 8001, type: "private" }, text: body.text }
        : method === "getUpdates"
          ? deliveredUpdates.splice(0)
          : null;
    if (method === "sendMessage" && body.chat_id === "@blocked_bot") {
      return { ok: false, status: 403, json: async () => ({ ok: false, error_code: 403, description: "Forbidden: bot-to-bot communication is disabled" }) };
    }
    if (!result && method !== "getUpdates") {
      return { ok: false, status: 400, json: async () => ({ ok: false, error_code: 400, description: "Unsupported test method" }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  };
  const telegramServer = await startTelegramServer({
    host: "127.0.0.1",
    port: 0,
    databaseFile: telegramDatabaseFile,
    serveStatic: false,
    telegramTokenStore: {
      load: async () => savedTelegramToken,
      save: async (value) => { savedTelegramToken = value; },
      clear: async () => { savedTelegramToken = null; }
    },
    telegramFetch,
    telegramPollTimeoutSeconds: 0,
    telegramPollRetryDelayMs: 5
  });
  try {
    const telegramBase = "http://" + telegramServer.host + ":" + telegramServer.port;
    const initialTelegramStatus = await (await fetch(telegramBase + "/api/telegram/status")).json();
    assert.equal(initialTelegramStatus.status.connected, false, "Telegram must start disconnected without a stored token");

    const connectedTelegram = await fetch(telegramBase + "/api/telegram/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_1234567890" })
    });
    assert.equal(connectedTelegram.status, 200, "A valid test token must connect");
    const connectedPayload = await connectedTelegram.json();
    assert.equal(connectedPayload.status.botUsername, "ai_shop_hub_test_bot");
    assert.equal(savedTelegramToken, "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_1234567890", "Token must be passed to the secure storage adapter");
    assert.ok(!JSON.stringify(connectedPayload).includes(savedTelegramToken), "API responses must never expose the bot token");

    const sentTelegram = await fetch(telegramBase + "/api/telegram/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "sandromania_bot", text: "/start" })
    });
    assert.equal(sentTelegram.status, 200, "Sending a text command to a supplier must use Telegram sendMessage");

    const blockedTelegram = await fetch(telegramBase + "/api/telegram/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "blocked_bot", text: "/start" })
    });
    assert.equal(blockedTelegram.status, 400, "A bot-to-bot permission error must be shown instead of being hidden");
    assert.match((await blockedTelegram.json()).error, /bot-to-bot communication is disabled/i);

    let receivedTelegramMessages = [];
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await fetch(telegramBase + "/api/telegram/messages?username=sandromania_bot");
      receivedTelegramMessages = (await response.json()).messages;
      if (receivedTelegramMessages.some((message) => message.direction === "incoming")) break;
      await delay(20);
    }
    assert.ok(receivedTelegramMessages.some((message) => message.direction === "outgoing" && message.text === "/start"), "Outgoing supplier commands must be recorded");
    const supplierReply = receivedTelegramMessages.find((message) => message.direction === "incoming" && message.text === "Каталог поставщика доступен");
    assert.ok(supplierReply, "Bot replies must be polled and stored");
    assert.deepEqual(supplierReply.replyMarkup?.keyboard?.[0]?.map((button) => button.text), ["Каталог", "Баланс"], "Reply-keyboard buttons must be preserved for quick responses");

    // Replayed updates must not create duplicate history entries.
    deliveredUpdates = [supplierUpdate];
    await delay(80);
    const afterReplay = await (await fetch(telegramBase + "/api/telegram/messages?username=sandromania_bot")).json();
    assert.equal(afterReplay.messages.filter((message) => message.direction === "incoming" && message.messageId === 31).length, 1, "Repeated Telegram updates must be deduplicated");

    const migratedHistory = await (await fetch(telegramBase + "/api/telegram/messages?username=legacy_supplier")).json();
    assert.equal(migratedHistory.messages[0]?.text, "Old 1.2.8 message", "Existing Telegram history must survive the 1.2.8 database migration");
    assert.equal(migratedHistory.messages[0]?.replyMarkup, null, "Old messages must receive a null keyboard after migration");

    const disconnectedTelegram = await fetch(telegramBase + "/api/telegram/disconnect", { method: "POST" });
    assert.equal(disconnectedTelegram.status, 200, "Telegram disconnect route must succeed");
    assert.equal(savedTelegramToken, null, "Disconnect must clear the encrypted-token storage adapter");
    const finalTelegramStatus = await (await fetch(telegramBase + "/api/telegram/status")).json();
    assert.equal(finalTelegramStatus.status.connected, false, "Disconnected status must not retain an active token");
  } finally {
    await telegramServer.close();
  }

  console.log("PASS: SQLite, validation, recovery, Telegram storage, polling, keyboard persistence, history migration, deduplication and permission errors.");
} finally {
  await stopServer(child);
  fs.rmSync(tempDir, { recursive: true, force: true });
}
