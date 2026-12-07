import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../server.js";

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "ai-shop-hub-desktop-"));
let server;

try {
  const databaseFile = path.join(tempDirectory, "test.sqlite");
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databaseFile,
    serveStatic: true
  });

  const baseUrl = "http://" + server.host + ":" + server.port + "/";
  const pageResponse = await fetch(baseUrl);
  assert.equal(pageResponse.status, 200, "Production root page must return HTTP 200");

  const html = await pageResponse.text();
  assert.match(html, /<div id="root"><\/div>/, "Production page must contain React root");

  const scriptPath = html.match(/<script[^>]+src="([^"]+\.js)"/i)?.[1];
  assert.ok(scriptPath, "Built React JavaScript entry must be present in index.html");
  const scriptResponse = await fetch(new URL(scriptPath, baseUrl));
  assert.equal(scriptResponse.status, 200, "Built React JavaScript must be served");
  const script = await scriptResponse.text();
  assert.ok(script.includes("Каталог пуст"), "Served JavaScript must contain the actual application UI");
  assert.ok(script.includes("Подключить бота"), "Production UI must contain Telegram Business bot setup.");
  assert.ok(script.includes("Открыть чат поставщика"), "Product details must route to the supplier chat.");
  assert.ok(!script.includes("Добавить товар"), "Production catalog must not expose manual product creation.");
  assert.ok(!script.includes("Создать заявку"), "Production UI must not present a local-only record as a real purchase.");

  const stylePath = html.match(/<link[^>]+href="([^"]+\.css)"/i)?.[1];
  assert.ok(stylePath, "Built CSS must be present in index.html");
  const styleResponse = await fetch(new URL(stylePath, baseUrl));
  assert.equal(styleResponse.status, 200, "Built application CSS must be served");

  const postToSpa = await fetch(new URL("not-a-route", baseUrl), { method: "POST" });
  assert.equal(postToSpa.status, 404, "Production SPA fallback must reject non-GET methods");
  assert.ok((postToSpa.headers.get("content-type") || "").includes("text/plain"), "Non-GET requests must not receive the SPA HTML document");

  const healthResponse = await fetch(new URL("api/health", baseUrl));
  assert.equal(healthResponse.status, 200, "Local API health route must remain available");

  console.log("PASS: packaged React HTML, JS, CSS and local API routes are served correctly.");
} finally {
  if (server) await server.close();
  fs.rmSync(tempDirectory, { recursive: true, force: true });
}
