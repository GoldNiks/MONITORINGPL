import assert from "node:assert/strict";
import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";
import { NewMessage, EditedMessage } from "teleproto/events";
import { Api } from "teleproto/tl";
import { createTelegramUserConnector } from "../shared/telegram-user.js";

assert.equal(typeof TelegramClient, "function", "The MTProto client must be importable");
assert.equal(typeof StringSession, "function", "StringSession must be importable");
assert.equal(typeof NewMessage, "function", "The incoming message event builder must be importable");
assert.equal(typeof EditedMessage, "function", "The edited message event builder must be importable");
assert.equal(typeof Api?.messages?.GetBotCallbackAnswer, "function", "MTProto callback queries must be available");

const client = new TelegramClient(new StringSession(""), 123456, "0123456789abcdef0123456789abcdef", {
  connectionRetries: 0
});
assert.equal(typeof client.start, "function");
assert.equal(typeof client.sendMessage, "function");
assert.equal(typeof client.addEventHandler, "function");
let cleared = false;
const connector = createTelegramUserConnector({
  accountStore: {
    load: async () => null,
    save: async () => {},
    clear: async () => { cleared = true; }
  }
});
assert.equal(connector.getStatus().connected, false);
await connector.restore();
assert.equal(connector.getStatus().connected, false);
await assert.rejects(
  connector.beginLogin({ apiId: "bad", apiHash: "bad", phone: "123" }),
  /API ID/
);
await assert.rejects(
  connector.sendMessage("sandromania_bot", "/start"),
  /обычный Telegram-аккаунт/
);
await connector.disconnect({ clearStore: true });
assert.equal(cleared, true);

console.log("PASS: MTProto imports, user-account connector lifecycle and offline validation.");
