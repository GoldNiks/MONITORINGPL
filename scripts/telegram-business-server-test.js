import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../server.js";

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "ai-shop-hub-business-"));
let server;
let updateBatchDelivered = false;
const apiCalls = [];
let businessConnection = {
  id: "server-test-connection",
  user: { id: 999, first_name: "Server Test" },
  rights: { can_reply: true, can_read_messages: true },
  date: Math.floor(Date.now() / 1000),
  is_enabled: true
};

const fakeFetch = async (url, options = {}) => {
  const method = String(url).split("/").at(-1);
  const payload = options.body ? JSON.parse(options.body) : {};
  apiCalls.push({ method, payload });
  let result;
  if (method === "getMe") {
    result = { id: 100001, is_bot: true, first_name: "Hub", username: "hub_server_test_bot", can_connect_to_business: true };
  } else if (method === "getWebhookInfo") {
    result = { url: "" };
  } else if (method === "getUpdates") {
    if (!updateBatchDelivered) {
      updateBatchDelivered = true;
      result = [
        { update_id: 1, business_connection: businessConnection },
        {
          update_id: 2,
          business_message: {
            message_id: 88,
            date: Math.floor(Date.now() / 1000),
            chat: { id: 888, type: "private", username: "sandromania_bot" },
            from: { id: 889, is_bot: true, username: "sandromania_bot" },
            text: "GPT Plus — 250 ₽ — остаток: 10 шт."
          }
        }
      ];
    } else {
      result = [];
    }
  } else if (method === "sendMessage") {
    result = {
      message_id: 500 + apiCalls.filter((call) => call.method === "sendMessage").length,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 888, type: "private", username: "sandromania_bot" },
      text: payload.text
    };
  } else if (method === "getBusinessConnection") {
    result = businessConnection;
  } else {
    throw new Error("Unexpected Bot API method: " + method);
  }
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, result })
  };
};

try {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databaseFile: path.join(tempDirectory, "business.sqlite"),
    serveStatic: false,
    telegramBusinessStore: {
      load: async () => null,
      save: async () => {},
      clear: async () => {}
    },
    telegramBusinessFetch: fakeFetch
  });

  const baseUrl = "http://" + server.host + ":" + server.port;
  const statusBefore = await fetch(baseUrl + "/api/telegram/business/status").then((response) => response.json());
  assert.equal(statusBefore.status.botConnected, false);

  const connectedResponse = await fetch(baseUrl + "/api/telegram/business/connect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_123456789" })
  });
  assert.equal(connectedResponse.status, 200);
  assert.equal((await connectedResponse.json()).status.botConnected, true);

  let connected = null;
  let database = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    connected = await fetch(baseUrl + "/api/telegram/business/status").then((response) => response.json());
    const databasePayload = await fetch(baseUrl + "/api/database").then((response) => response.json());
    database = databasePayload.database;
    if (connected.status.connected && database.offers.some((offer) => offer.title === "GPT Plus")) break;
  }
  assert.equal(connected.status.connected, true, "Business connection updates must flow through getUpdates.");
  const offer = database.offers.find((item) => item.title === "GPT Plus");
  assert.ok(offer, "A supplier product must appear in the shared catalogue after its bot sends a Business message.");
  assert.equal(Number(offer.price), 250);
  assert.equal(Number(offer.stock), 10);

  const runResponse = await fetch(baseUrl + "/api/telegram/monitor/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
  assert.equal(runResponse.status, 200, "The monitor must run through Business without MTProto login.");
  const runPayload = await runResponse.json();
  assert.equal(runPayload.scanned, 1);
  const startRequest = apiCalls.find((call) => call.method === "sendMessage" && call.payload.text === "/start");
  assert.ok(startRequest, "The supplier monitor must send the configured /start command.");
  assert.equal(startRequest.payload.business_connection_id, "server-test-connection");
  assert.equal(startRequest.payload.chat_id, "@sandromania_bot");

  const chatResponse = await fetch(baseUrl + "/api/telegram/business/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "sandromania_bot", text: "Проверка соединения" })
  });
  assert.equal(chatResponse.status, 200);
  const chatRequest = apiCalls.find((call) => call.method === "sendMessage" && call.payload.text === "Проверка соединения");
  assert.ok(chatRequest);
  assert.equal(chatRequest.payload.business_connection_id, "server-test-connection");

  const disconnect = await fetch(baseUrl + "/api/telegram/business/disconnect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(disconnect.status, 200);
  assert.equal((await disconnect.json()).status.botConnected, false);

  console.log("PASS: Business connect/status, long polling, incoming supplier catalog, automatic database insertion, monitor /start and outgoing Business message.");
} finally {
  if (server) await server.close();
  fs.rmSync(tempDirectory, { recursive: true, force: true });
}
