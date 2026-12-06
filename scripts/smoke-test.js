import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { strict as assert } from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "supplier-hub-test-"));
const databaseFile = path.join(tempDir, "test.sqlite");
const port = 39173;
let child = null;
let output = "";

function startServer() {
  const process = spawn(globalThis.process.execPath, ["server.js"], {
    cwd: globalThis.process.cwd(),
    env: { ...globalThis.process.env, DB_PATH: databaseFile, PORT: String(port), NODE_ENV: "test" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  process.stdout.on("data", (chunk) => { output += chunk.toString(); });
  process.stderr.on("data", (chunk) => { output += chunk.toString(); });
  return process;
}

async function stopServer(process) {
  if (!process || process.exitCode !== null) return;
  await new Promise((resolve) => {
    process.once("exit", resolve);
    process.kill("SIGTERM");
  });
}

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

const getDatabase = () =>
  fetch(`http://127.0.0.1:${port}/api/database`).then((response) => response.json());

try {
  child = startServer();
  await waitForServer();
  const first = await getDatabase();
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

  await stopServer(child);
  child = null;

  // Reopen the same SQLite file in a fresh server process.
  child = startServer();
  await waitForServer();
  const afterRestart = await getDatabase();
  assert.equal(afterRestart.database.suppliers.length, 2);
  assert.equal(afterRestart.database.suppliers[1].name, "Test supplier");
  console.log("PASS: SQLite data survives server restart.");
} finally {
  await stopServer(child);
  fs.rmSync(tempDir, { recursive: true, force: true });
}
