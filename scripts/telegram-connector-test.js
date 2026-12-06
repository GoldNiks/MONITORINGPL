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

const registeredEvents = [];
const incomingMessages = [];
let savedSession = null;
let disconnected = false;
let mockClient = null;

class MockSession {
  constructor(value = "") { this.value = value; }
  save() { return "mock-session-string"; }
}

class MockNewMessage {
  constructor(options) { this.kind = "new-message"; this.options = options; }
}

class MockEditedMessage {
  constructor(options) { this.kind = "edited-message"; this.options = options; }
}

class MockTelegramClient {
  constructor(session, apiId, apiHash) {
    mockClient = this;
    this.session = session;
    this.apiId = apiId;
    this.apiHash = apiHash;
    this.handlers = [];
  }
  async connect() {}
  async checkAuthorization() { return true; }
  async getMe() { return { bot: false, firstName: "Test", username: "test_account" }; }
  addEventHandler(handler, builder) {
    this.handlers.push({ handler, builder });
    registeredEvents.push(builder.kind);
  }
  removeEventHandler() {}
  async disconnect() { disconnected = true; }
  async sendMessage() { throw new Error("The lifecycle test must not send live Telegram messages."); }
}

const connector = createTelegramUserConnector({
  accountStore: {
    load: async () => JSON.stringify({
      apiId: 123456,
      apiHash: "0123456789abcdef0123456789abcdef",
      phone: "+79990000000",
      session: "saved-session"
    }),
    save: async (value) => { savedSession = JSON.parse(value); },
    clear: async () => { savedSession = null; }
  },
  onMessage: async (message) => { incomingMessages.push(message); },
  libraryLoader: async () => ({
    TelegramClient: MockTelegramClient,
    StringSession: MockSession,
    NewMessage: MockNewMessage,
    EditedMessage: MockEditedMessage,
    Api
  })
});

assert.equal(connector.getStatus().connected, false);
await connector.restore();
assert.equal(connector.getStatus().connected, true, "A saved MTProto session must restore as a connected account.");
assert.equal(connector.getStatus().accountUsername, "test_account");
assert.deepEqual(
  registeredEvents,
  ["new-message", "edited-message"],
  "Both new and edited Telegram messages must be registered after restoring a saved session."
);
assert.equal(savedSession?.session, "mock-session-string", "Restored sessions must remain persisted.");

const incomingRegistration = mockClient.handlers.find((entry) => entry.builder.kind === "new-message");
assert.ok(incomingRegistration, "A new-message handler must be registered.");
await incomingRegistration.handler({
  isPrivate: true,
  message: {
    id: 44,
    date: new Date("2026-12-06T12:00:00.000Z"),
    text: "GPT Plus — 290 ₽",
    replyMarkup: null,
    getSender: async () => ({ bot: true, username: "sandromania_bot" })
  }
});
assert.equal(incomingMessages.length, 1, "Incoming supplier messages must reach the persistence callback.");
assert.equal(incomingMessages[0].supplierUsername, "sandromania_bot");
assert.equal(incomingMessages[0].messageId, 44);
assert.equal(incomingMessages[0].text, "GPT Plus — 290 ₽");

const editedRegistration = mockClient.handlers.find((entry) => entry.builder.kind === "edited-message");
assert.ok(editedRegistration, "An edited-message handler must be registered.");
await editedRegistration.handler({
  isPrivate: true,
  message: {
    id: 44,
    date: new Date("2026-12-06T12:00:00.000Z"),
    editDate: new Date("2026-12-06T12:01:00.000Z"),
    text: "GPT Plus — 250 ₽",
    replyMarkup: null,
    getSender: async () => ({ bot: true, username: "sandromania_bot" })
  }
});
assert.equal(incomingMessages.length, 2, "Edited supplier messages must be forwarded to the persistence callback.");
assert.equal(incomingMessages[1].text, "GPT Plus — 250 ₽");

await connector.shutdown();
assert.equal(connector.getStatus().connected, false, "Shutdown must clear the in-memory connection state.");
assert.equal(disconnected, true, "Shutdown must disconnect the MTProto transport.");


let cleared = false;
const disconnectedConnector = createTelegramUserConnector({
  accountStore: {
    load: async () => null,
    save: async () => {},
    clear: async () => { cleared = true; }
  }
});
assert.equal(disconnectedConnector.getStatus().connected, false);
await disconnectedConnector.restore();
assert.equal(disconnectedConnector.getStatus().connected, false);
await assert.rejects(
  disconnectedConnector.beginLogin({ apiId: "bad", apiHash: "bad", phone: "123" }),
  /API ID/
);
await assert.rejects(
  disconnectedConnector.sendMessage("sandromania_bot", "/start"),
  /обычный Telegram-аккаунт/
);
await disconnectedConnector.disconnect({ clearStore: true });
assert.equal(cleared, true);

console.log("PASS: MTProto imports, saved-session restore, new/edited update subscriptions and offline validation.");
