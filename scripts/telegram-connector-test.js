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
const sentMessages = [];
const callbackActions = [];
let currentMessageForButton = null;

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
  async start(options) {
    const code = await options.phoneCode();
    if (code !== "12345") throw new Error("Unexpected fake verification code.");
  }
  async getInputEntity(username) { return { username }; }
  async getMessages() { return currentMessageForButton; }
  async invoke(request) { callbackActions.push(request); return { ok: true }; }
  async sendMessage(peer, payload) {
    sentMessages.push({ peer, ...payload });
    return { id: 55 };
  }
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
    text: "Выбери раздел каталога",
    replyMarkup: {
      className: "ReplyKeyboardMarkup",
      rows: [{ buttons: [
        { text: "Каталог", className: "KeyboardButton" },
        { text: "Купить подписку", className: "KeyboardButton" },
        { text: "Каталог на сайте", className: "KeyboardButtonUrl" }
      ] }]
    },
    getSender: async () => ({ bot: true, username: "sandromania_bot" })
  }
});
assert.equal(incomingMessages.length, 1, "Incoming supplier messages must reach the persistence callback.");
assert.equal(incomingMessages[0].supplierUsername, "sandromania_bot");
assert.equal(incomingMessages[0].messageId, 44);
assert.equal(incomingMessages[0].text, "Выбери раздел каталога");
assert.equal(sentMessages.length, 1, "Only the read-only text catalogue button should be triggered.");
assert.deepEqual(sentMessages[0], { peer: "@sandromania_bot", message: "Каталог" });
assert.equal(incomingMessages[1]?.direction, "outgoing", "Automatic menu navigation must be saved in the chat history.");
assert.equal(incomingMessages[1]?.text, "Каталог");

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
assert.equal(incomingMessages.length, 3, "Edited supplier messages must be forwarded to the persistence callback.");
assert.equal(incomingMessages[2].text, "GPT Plus — 250 ₽");

currentMessageForButton = {
  id: 45,
  replyMarkup: {
    rows: [{ buttons: [{
      text: "Оплатить",
      className: "KeyboardButtonCallback",
      data: new Uint8Array([1, 2, 3])
    }] }]
  }
};
const callbackResult = await connector.clickButton("sandromania_bot", 45, 0, 0);
assert.equal(callbackResult.callback, true, "Inline callback buttons must be executed through MTProto.");
assert.equal(callbackActions.length, 1, "The callback action must reach Telegram.");
assert.equal(incomingMessages[3]?.direction, "outgoing");
assert.equal(incomingMessages[3]?.text, "Оплатить", "Manual callback clicks must be saved in the history.");

currentMessageForButton = {
  id: 46,
  replyMarkup: {
    rows: [{ buttons: [{ text: "Claude", className: "KeyboardButton" }] }]
  }
};
const replyResult = await connector.clickButton("sandromania_bot", 46, 0, 0);
assert.equal(replyResult.callback, false, "Reply-keyboard buttons must send their text as a normal message.");
assert.equal(sentMessages.at(-1)?.message, "Claude");
assert.equal(incomingMessages[4]?.text, "Claude");

currentMessageForButton = {
  id: 47,
  replyMarkup: {
    rows: [{ buttons: [{ text: "Каталог", className: "KeyboardButtonUrl" }] }]
  }
};
await assert.rejects(
  connector.clickButton("sandromania_bot", 47, 0, 0),
  /внешняя ссылка/
);

await connector.shutdown();
assert.equal(connector.getStatus().connected, false, "Shutdown must clear the in-memory connection state.");
assert.equal(disconnected, true, "Shutdown must disconnect the MTProto transport.");

let loginSavedSession = null;
const loginConnector = createTelegramUserConnector({
  accountStore: {
    load: async () => null,
    save: async (value) => { loginSavedSession = JSON.parse(value); },
    clear: async () => { loginSavedSession = null; }
  },
  libraryLoader: async () => ({
    TelegramClient: MockTelegramClient,
    StringSession: MockSession,
    NewMessage: MockNewMessage,
    EditedMessage: MockEditedMessage,
    Api
  }),
  actionIntervalMs: 0
});
const loginStarted = await loginConnector.beginLogin({
  apiId: 123456,
  apiHash: "0123456789abcdef0123456789abcdef",
  phone: "+79990000000"
});
assert.equal(loginStarted.loginStep, "code", "Synchronous first-step callbacks must not be missed.");
await loginConnector.submitCode("12345");
for (let attempt = 0; attempt < 20 && !loginConnector.getStatus().connected; attempt += 1) {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
assert.equal(loginConnector.getStatus().connected, true, "A successful verification code must complete account activation.");
assert.equal(loginSavedSession?.session, "mock-session-string", "A newly authorized account must be saved.");
await loginConnector.shutdown();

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
