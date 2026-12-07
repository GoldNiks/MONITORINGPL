import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../server.js";

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "ai-shop-hub-sources-"));
let server;

try {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databaseFile: path.join(tempDirectory, "sources.sqlite"),
    serveStatic: false
  });

  const baseUrl = "http://" + server.host + ":" + server.port;
  const initialResponse = await fetch(baseUrl + "/api/database");
  assert.equal(initialResponse.status, 200);
  const initial = await initialResponse.json();

  const passiveSupplier = {
    id: "passive-shop",
    name: "Passive Shop",
    username: "",
    balance: 0,
    apiEnabled: false,
    sources: [{
      id: "private-test-source",
      type: "website",
      url: "http://127.0.0.1/private",
      enabled: true,
      intervalMinutes: 5
    }]
  };
  const database = {
    ...initial.database,
    suppliers: [...initial.database.suppliers, passiveSupplier]
  };
  const saved = await fetch(baseUrl + "/api/database", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ database, baseUpdatedAt: initial.updatedAt })
  });
  assert.equal(saved.status, 200, "A supplier without a Telegram username must be accepted.");
  assert.equal((await saved.json()).ok, true);

  const statusResponse = await fetch(baseUrl + "/api/sources/status");
  assert.equal(statusResponse.status, 200, "Passive source status route must be available.");
  const status = await statusResponse.json();
  const savedSupplier = status.suppliers.find((supplier) => supplier.id === "passive-shop");
  assert.ok(savedSupplier, "A supplier without Telegram must appear in source monitoring.");
  assert.equal(savedSupplier.sources.length, 1);

  const telegramStatusResponse = await fetch(baseUrl + "/api/telegram/monitor/status");
  assert.equal(telegramStatusResponse.status, 200);
  const telegramStatus = await telegramStatusResponse.json();
  assert.equal(
    telegramStatus.suppliers.some((supplier) => supplier.id === "passive-shop"),
    false,
    "Username-free suppliers must not be sent to the Telegram command monitor."
  );

  const scanResponse = await fetch(baseUrl + "/api/sources/scan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ supplierId: "passive-shop", sourceId: "private-test-source" })
  });
  assert.equal(scanResponse.status, 200, "A passive source scan must not require Telegram login.");
  const scan = await scanResponse.json();
  assert.equal(scan.ok, true);
  assert.equal(scan.results.length, 1);
  assert.equal(scan.results[0].ok, false, "Private network targets must be rejected before fetching.");
  assert.match(scan.results[0].error, /публичном IP/);

  const afterScan = await fetch(baseUrl + "/api/sources/status").then((response) => response.json());
  const failedSource = afterScan.suppliers.find((supplier) => supplier.id === "passive-shop").sources[0];
  assert.equal(failedSource.lastStatus, "Ошибка проверки");
  assert.match(failedSource.lastError, /публичном IP/);

  console.log("PASS: username-free supplier creation, passive source storage/status and scanning without Telegram login.");
} finally {
  if (server) await server.close();
  fs.rmSync(tempDirectory, { recursive: true, force: true });
}
