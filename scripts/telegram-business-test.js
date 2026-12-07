import assert from "node:assert/strict";
import { createTelegramBusinessConnector } from "../shared/telegram-business.js";

const token = "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_123456789";
const requests = [];
const saved = [];
const messages = [];
let businessConnection = null;

const fakeFetch = async (url, options = {}) => {
  const method = String(url).split("/").at(-1);
  const payload = options.body ? JSON.parse(options.body) : {};
  requests.push({ method, payload });
  let result;
  if (method === "getMe") {
    result = { id: 123456789, is_bot: true, first_name: "Shop Hub", username: "shop_hub_test_bot", can_connect_to_business: true };
  } else if (method === "getWebhookInfo") {
    result = { url: "" };
  } else if (method === "sendMessage") {
    result = {
      message_id: 501 + requests.filter((item) => item.method === "sendMessage").length,
      date: 1796600000,
      chat: { id: 777, type: "private", username: "vendor_bot" },
      text: payload.text
    };
  } else if (method === "getBusinessConnection") {
    result = businessConnection;
  } else {
    throw new Error("Unexpected fake Bot API method: " + method);
  }
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, result })
  };
};

const store = {
  load: async () => null,
  save: async (value) => { saved.push(JSON.parse(value)); },
  clear: async () => { saved.length = 0; }
};

const connector = createTelegramBusinessConnector({
  accountStore: store,
  onMessage: async (message) => { messages.push(message); },
  fetchImpl: fakeFetch,
  startPollingAutomatically: false,
  now: () => Date.parse("2026-12-07T10:00:00Z")
});

const disabledBusinessConnector = createTelegramBusinessConnector({
  accountStore: { save: async () => {}, load: async () => null, clear: async () => {} },
  fetchImpl: async (url) => {
    const method = String(url).split("/").at(-1);
    const result = method === "getMe"
      ? { id: 1, is_bot: true, username: "not_business_bot", can_connect_to_business: false }
      : { url: "" };
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  },
  startPollingAutomatically: false
});
await assert.rejects(
  disabledBusinessConnector.connect(token),
  /Business Mode/
);

assert.equal(connector.getStatus().connected, false);
const initial = await connector.connect(token);
assert.equal(initial.botConnected, true, "Bot token must be verified and connected.");
assert.equal(initial.botUsername, "shop_hub_test_bot");
assert.equal(initial.businessConnected, false, "Token connection alone must not be reported as a linked Business account.");
assert.equal(saved[0]?.token, token, "The verified token must be written to the protected store.");
assert.ok(requests.some((item) => item.method === "getWebhookInfo"), "Existing webhook mode must be checked before long polling.");

businessConnection = {
  id: "business-connection-123",
  user: { id: 555, first_name: "Test", last_name: "Account" },
  rights: { can_reply: true, can_read_messages: true },
  date: 1796600000,
  is_enabled: true
};
await connector.handleUpdate({ update_id: 1, business_connection: businessConnection });
assert.equal(connector.getStatus().connected, true, "Business connection updates must activate supplier monitoring.");
assert.equal(connector.getStatus().businessConnectionId, "business-connection-123");
assert.equal(connector.getStatus().businessRights.can_reply, true);

await connector.handleUpdate({
  update_id: 2,
  business_message: {
    message_id: 77,
    date: 1796600000,
    chat: { id: 777, type: "private", username: "vendor_bot" },
    from: { id: 888, is_bot: true, username: "vendor_bot" },
    text: "Выбери раздел каталога",
    reply_markup: {
      keyboard: [[{ text: "Каталог" }, { text: "Оплатить" }]],
      resize_keyboard: true
    }
  }
});
assert.equal(messages[0]?.direction, "incoming");
assert.equal(messages[0]?.supplierUsername, "vendor_bot");
assert.equal(messages[0]?.text, "Выбери раздел каталога");

const automaticCatalogRequest = requests.find((item) =>
  item.method === "sendMessage" && item.payload.text === "Каталог"
);
assert.ok(automaticCatalogRequest, "A safe read-only catalogue entry must be followed automatically.");
assert.equal(automaticCatalogRequest.payload.business_connection_id, "business-connection-123");
assert.equal(automaticCatalogRequest.payload.chat_id, "@vendor_bot");
assert.equal(automaticCatalogRequest.payload.reply_parameters.message_id, 77);
assert.equal(requests.some((item) => item.method === "sendMessage" && item.payload.text === "Оплатить"), false,
  "Purchase/payment buttons must never be auto-followed.");
assert.equal(messages[1]?.direction, "outgoing");
assert.equal(messages[1]?.text, "Каталог");

await connector.sendMessage("vendor_bot", "/start");
const manualRequest = requests.filter((item) => item.method === "sendMessage").at(-1);
assert.equal(manualRequest.payload.business_connection_id, "business-connection-123");
assert.equal(manualRequest.payload.text, "/start");

await connector.sendButton("vendor_bot", 77, 0, 0, {
  keyboard: [[{ text: "Назад" }]]
});
const replyButtonRequest = requests.filter((item) => item.method === "sendMessage").at(-1);
assert.equal(replyButtonRequest.payload.text, "Назад");
assert.equal(replyButtonRequest.payload.reply_parameters.message_id, 77);

await assert.rejects(
  connector.sendButton("vendor_bot", 77, 0, 0, {
    inline_keyboard: [[{ text: "Продолжить", callback_data: "checkout" }]]
  }),
  /не может нажать callback/
);

const storedBusinessConnection = saved.at(-1)?.businessConnectionId;
assert.equal(storedBusinessConnection, "business-connection-123", "Business connection ID must be saved together with the bot token.");

await connector.shutdown();
assert.equal(connector.getStatus().polling, false);
await connector.disconnect({ clearStore: true });
assert.equal(connector.getStatus().botConnected, false);
assert.equal(saved.length, 0);

const restoreStore = {
  load: async () => JSON.stringify({
    token,
    updateOffset: 12,
    businessConnectionId: "business-connection-123"
  }),
  save: async () => {},
  clear: async () => {}
};
const restoreConnector = createTelegramBusinessConnector({
  accountStore: restoreStore,
  onMessage: async () => {},
  fetchImpl: fakeFetch,
  startPollingAutomatically: false
});
const restored = await restoreConnector.restore();
assert.equal(restored.botConnected, true, "A saved Bot API token must restore without MTProto credentials.");
assert.equal(restored.businessConnected, true, "The stored Business connection must be restored by ID.");
await restoreConnector.shutdown();

console.log("PASS: Telegram Business token verification, Business connection, bot-to-bot catalogue message, no automatic purchase, reply keyboard and secure restoration.");
