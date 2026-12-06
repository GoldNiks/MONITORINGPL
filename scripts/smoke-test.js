import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { strict as assert } from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "supplier-hub-test-"));
const databaseFile = path.join(tempDir, "test.sqlite");
const port = 39173;
const child = spawn(process.execPath, ["server.js"], {
  cwd: process.cwd(),
  env: { ...process.env, DB_PATH: databaseFile, PORT: String(port), NODE_ENV: "test" },
  stdio: ["ignore", "pipe", "pipe"]
});

let output = "";
child.stdout.on("data", (chunk) => { output += chunk.toString(); });
child.stderr.on("data", (chunk) => { output += chunk.toString(); });

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) return;
    } catch {}
    await delay(200);
  }
  throw new Error("Server did not start. Logs:\n" + output);
}

try {
  await waitForServer();
  const first = await fetch(`http://127.0.0.1:${port}/api/database`).then((r) => r.json());
  assert.equal(first.database.suppliers[0].username, "sandromania_bot");
  const changed = {
    ...first.database,
    suppliers: [...first.database.suppliers, {
      id: "test-shop", name: "Test supplier", username: "test_supplier_bot",
      balance: 10, apiEnabled: false
    }]
  };
  const saved = await fetch(`http://127.0.0.1:${port}/api/database`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ database: changed })
  });
  assert.equal(saved.status, 200);
  const second = await fetch(`http://127.0.0.1:${port}/api/database`).then((r) => r.json());
  assert.equal(second.database.suppliers.length, 2);
  assert.equal(second.database.suppliers[1].name, "Test supplier");
  console.log("PASS: SQLite API health, initial provider seed, save and reload persistence.");
} finally {
  child.kill("SIGTERM");
  await delay(200);
  fs.rmSync(tempDir, { recursive: true, force: true });
}
