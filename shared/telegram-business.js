const SAFE_MENU_LABEL = /^(?:каталог|товары|ассортимент|категории|цены|прайс|остатки|наличие|назад|главное меню|помощь|products?|catalog|categories|prices?|stock|availability|back|main menu|help)$/i;
const UNSAFE_MENU_LABEL = /(?:купить|покупк|заказ|заказать|оплат|плат[её]ж|баланс|пополн|активир|продл|подписк|checkout|purchase|order|pay|payment|balance|top.?up|activate|renew)/i;

const normalizeUsername = (value) => String(value || "").trim().replace(/^@/, "").toLowerCase();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createTelegramBusinessConnector({
  accountStore = null,
  onMessage = async () => {},
  onStatus = async () => {},
  fetchImpl = globalThis.fetch,
  apiBaseUrl = "https://api.telegram.org",
  pollTimeoutSeconds = 20,
  pollRequestTimeoutMs = 30_000,
  startPollingAutomatically = true,
  now = () => Date.now()
} = {}) {
  let token = "";
  let account = null;
  let connection = null;
  let updateOffset = 0;
  let polling = false;
  let stopping = false;
  let pollTask = null;
  let pollController = null;
  let lastError = "";
  let lastMessageAt = null;
  let autoFollowCounts = new Map();
  let autoFollowSeen = new Set();
  let lastUpdateAt = null;

  const state = () => ({
    mode: "telegram-business",
    connected: Boolean(account && connection?.is_enabled && connection?.id),
    botConnected: Boolean(account),
    businessConnected: Boolean(connection?.is_enabled && connection?.id),
    polling,
    botUsername: account?.username || null,
    botName: account?.first_name || null,
    businessConnectionId: connection?.id || null,
    businessUserId: connection?.user?.id || null,
    businessUserName: [connection?.user?.first_name, connection?.user?.last_name].filter(Boolean).join(" ") || null,
    businessRights: connection?.rights || {},
    connectedAt: connection?.date ? new Date(Number(connection.date) * 1000).toISOString() : null,
    lastMessageAt,
    lastUpdateAt,
    lastError
  });

  async function notifyStatus() {
    try { await onStatus(state()); } catch {}
  }

  async function saveCredentials() {
    if (!accountStore || typeof accountStore.save !== "function" || !token) return;
    await accountStore.save(JSON.stringify({
      token,
      updateOffset,
      businessConnectionId: connection?.id || null
    }));
  }

  async function call(method, payload = {}, { signal } = {}) {
    if (!token) throw new Error("Сначала подключи Business-бота.");
    if (typeof fetchImpl !== "function") throw new Error("В этой среде недоступен HTTPS-клиент Telegram Bot API.");
    const response = await fetchImpl(apiBaseUrl + "/bot" + token + "/" + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: signal || AbortSignal.timeout(pollRequestTimeoutMs)
    });
    let result;
    try { result = await response.json(); } catch { throw new Error("Telegram Bot API вернул не JSON."); }
    if (!response.ok || result?.ok !== true) {
      const description = String(result?.description || ("HTTP " + response.status));
      const error = new Error(description);
      error.errorCode = Number(result?.error_code) || response.status;
      error.parameters = result?.parameters || null;
      throw error;
    }
    return result.result;
  }

  function setConnection(value) {
    if (!value || typeof value !== "object") return;
    connection = {
      id: String(value.id || ""),
      user: value.user || null,
      rights: value.rights || {},
      date: Number(value.date) || 0,
      is_enabled: value.is_enabled === true
    };
  }

  async function sendMessage(usernameValue, textValue, { replyToMessageId = null } = {}) {
    if (!account) throw new Error("Business-бот не подключён.");
    if (!connection?.is_enabled || !connection.id) {
      throw new Error("Telegram Business ещё не подключён к боту. Открой Telegram Business → Чат-боты и подключи этого бота.");
    }
    if (connection.rights?.can_reply !== true) {
      throw new Error("У Business-бота нет права отвечать. При подключении выдай право «Отправлять сообщения».");
    }
    const username = normalizeUsername(usernameValue);
    if (!/^[a-z0-9_]{5,32}$/.test(username)) throw new Error("Некорректный username поставщика.");
    const text = String(textValue || "").trim();
    if (!text) throw new Error("Сообщение не может быть пустым.");
    if (text.length > 4096) throw new Error("Сообщение Telegram не должно превышать 4096 символов.");
    const payload = {
      business_connection_id: connection.id,
      chat_id: "@" + username,
      text
    };
    if (Number.isSafeInteger(Number(replyToMessageId)) && Number(replyToMessageId) > 0) {
      payload.reply_parameters = { message_id: Number(replyToMessageId) };
    }
    const sent = await call("sendMessage", payload);
    const createdAt = new Date().toISOString();
    await onMessage({
      direction: "outgoing",
      supplierUsername: username,
      messageId: Number(sent?.message_id) || null,
      text,
      replyMarkup: sent?.reply_markup || null,
      createdAt
    });
    lastMessageAt = createdAt;
    await notifyStatus();
    return {
      supplierUsername: username,
      messageId: Number(sent?.message_id) || null,
      createdAt
    };
  }

  async function autoFollowMenu(username, message) {
    if (!message?.reply_markup || !connection?.id) return;
    const messageId = Number(message.message_id) || 0;
    const markup = message.reply_markup;
    const rows = [
      ...(Array.isArray(markup.keyboard) ? markup.keyboard : []),
      ...(Array.isArray(markup.inline_keyboard) ? markup.inline_keyboard : [])
    ];
    if (!messageId || rows.length === 0) return;
    const uniqueKey = username + ":" + messageId + ":" + String(message.edit_date || "") + ":" + String(message.text || "").slice(0, 100);
    if (autoFollowSeen.has(uniqueKey)) return;
    autoFollowSeen.add(uniqueKey);
    if ((autoFollowCounts.get(username) || 0) >= 6) return;

    const labels = [];
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      for (const button of row) {
        const label = String(button?.text || "").trim();
        if (!label || label.length > 80 || !SAFE_MENU_LABEL.test(label) || UNSAFE_MENU_LABEL.test(label)) continue;
        if (!labels.includes(label)) labels.push(label);
      }
    }

    // Business Bot API cannot execute callbacks belonging to another bot.
    // Sending a safe navigation label as text works with reply-keyboard/text menus.
    // Keep this deliberately read-only and bounded to avoid bot-to-bot reply loops.
    for (const label of labels.slice(0, 2)) {
      if ((autoFollowCounts.get(username) || 0) >= 6) break;
      try {
        await sendMessage(username, label, { replyToMessageId: messageId });
        autoFollowCounts.set(username, (autoFollowCounts.get(username) || 0) + 1);
      } catch (error) {
        lastError = error?.message || "Не удалось открыть раздел каталога.";
        await notifyStatus();
        break;
      }
    }
    if (autoFollowSeen.size > 5000) {
      autoFollowSeen = new Set(Array.from(autoFollowSeen).slice(-2000));
    }
  }

  async function handleUpdate(update) {
    if (!update || typeof update !== "object") return;
    lastUpdateAt = new Date(now()).toISOString();

    if (update.business_connection) {
      setConnection(update.business_connection);
      await saveCredentials();
      lastError = connection.is_enabled
        ? ""
        : "Business-подключение к Telegram отключено.";
      await notifyStatus();
      return;
    }

    const message = update.business_message || update.edited_business_message;
    if (!message) return;
    const sender = message.from || {};
    const username = normalizeUsername(sender.username || message.chat?.username);
    if (!username || !/^[a-z0-9_]{5,32}$/.test(username)) return;
    if (sender.is_bot !== true) return;
    if (message.chat?.type && message.chat.type !== "private") return;

    const createdAt = message.edit_date
      ? new Date(Number(message.edit_date) * 1000).toISOString()
      : new Date(Number(message.date || Math.floor(now() / 1000)) * 1000).toISOString();
    const text = String(message.text || message.caption || (message.document ? "[Документ]" : message.photo ? "[Фото]" : "[Сообщение без текста]")).slice(0, 4096);
    await onMessage({
      direction: "incoming",
      supplierUsername: username,
      messageId: Number(message.message_id) || null,
      text,
      replyMarkup: message.reply_markup || null,
      createdAt
    });
    lastMessageAt = createdAt;
    lastError = "";
    await notifyStatus();
    if (update.business_message) await autoFollowMenu(username, message);
  }

  async function pollingLoop() {
    if (pollTask) return pollTask;
    stopping = false;
    polling = true;
    pollTask = (async () => {
      while (!stopping && token) {
        try {
          pollController = new AbortController();
          const updates = await call("getUpdates", {
            offset: updateOffset,
            timeout: pollTimeoutSeconds,
            allowed_updates: ["business_connection", "business_message", "edited_business_message", "deleted_business_messages"]
          }, { signal: pollController.signal });
          for (const update of updates || []) {
            if (stopping) break;
            await handleUpdate(update);
            updateOffset = Math.max(updateOffset, Number(update.update_id) + 1);
            await saveCredentials();
          }
          if (updates?.length) await notifyStatus();
          else await sleep(250);
        } catch (error) {
          if (stopping || error?.name === "AbortError") break;
          lastError = error?.message || "Ошибка получения Business-обновлений Telegram.";
          await notifyStatus();
          const retryAfter = Number(error?.parameters?.retry_after);
          await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 2500);
        } finally {
          pollController = null;
        }
      }
    })().finally(() => {
      polling = false;
      pollTask = null;
      void notifyStatus();
    });
    return pollTask;
  }

  async function verifyBot(value) {
    const candidate = String(value || "").trim();
    if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(candidate)) {
      throw new Error("Укажи корректный токен своего бота из @BotFather.");
    }
    const previousToken = token;
    token = candidate;
    try {
      const me = await call("getMe");
      if (!me?.is_bot || !me?.username) throw new Error("Указанный токен не принадлежит Telegram-боту.");
      if (me.can_connect_to_business === false) {
        throw new Error("Для этого бота не включён Business Mode. В @BotFather открой настройки бота и включи Business Mode, затем повтори подключение.");
      }
      const webhook = await call("getWebhookInfo");
      if (webhook?.url) {
        throw new Error("У этого бота уже настроен webhook. Для работы в AI Shop Hub бот должен получать обновления через getUpdates; сначала отключи прежний webhook у этого же бота.");
      }
      return me;
    } catch (error) {
      token = previousToken;
      throw error;
    }
  }

  async function connect(tokenValue) {
    await stopPolling();
    lastError = "";
    connection = null;
    const me = await verifyBot(tokenValue);
    account = {
      id: Number(me.id),
      username: String(me.username),
      first_name: String(me.first_name || "")
    };
    token = String(tokenValue).trim();
    updateOffset = 0;
    autoFollowCounts.clear();
    autoFollowSeen.clear();
    await saveCredentials();
    await notifyStatus();
    if (startPollingAutomatically) void pollingLoop();
    return state();
  }

  async function restore() {
    if (!accountStore || typeof accountStore.load !== "function") return state();
    try {
      const raw = await accountStore.load();
      if (!raw) return state();
      const saved = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!saved?.token) return state();
      token = String(saved.token);
      updateOffset = Math.max(0, Number(saved.updateOffset) || 0);
      account = await call("getMe");
      if (!account?.is_bot || !account?.username) throw new Error("Сохранённый токен больше не принадлежит доступному Telegram-боту.");
      if (account.can_connect_to_business === false) throw new Error("У бота отключён Business Mode в @BotFather.");
      if (saved.businessConnectionId) {
        try {
          const existing = await call("getBusinessConnection", { business_connection_id: saved.businessConnectionId });
          setConnection(existing);
        } catch {
          connection = null;
        }
      }
      const webhook = await call("getWebhookInfo");
      if (webhook?.url) throw new Error("У Business-бота настроен webhook; отключи webhook для режима локального приложения.");
      lastError = "";
      await notifyStatus();
      if (startPollingAutomatically) void pollingLoop();
      return state();
    } catch (error) {
      lastError = error?.message || "Не удалось восстановить Business-бота.";
      await notifyStatus();
      return state();
    }
  }

  async function stopPolling() {
    stopping = true;
    try { pollController?.abort(); } catch {}
    if (pollTask) {
      try { await pollTask; } catch {}
    }
    polling = false;
  }

  async function disconnect({ clearStore = false } = {}) {
    await stopPolling();
    token = "";
    account = null;
    connection = null;
    updateOffset = 0;
    lastError = "";
    lastMessageAt = null;
    autoFollowCounts.clear();
    autoFollowSeen.clear();
    if (clearStore && accountStore && typeof accountStore.clear === "function") {
      await accountStore.clear();
    }
    await notifyStatus();
    return state();
  }

  async function shutdown() {
    await stopPolling();
  }

  async function sendButton(usernameValue, messageIdValue, rowIndexValue, buttonIndexValue, markupValue = null) {
    const username = normalizeUsername(usernameValue);
    const messageId = Number(messageIdValue);
    const rowIndex = Number(rowIndexValue);
    const buttonIndex = Number(buttonIndexValue);
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw new Error("Некорректный ID сообщения Telegram.");
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex > 100) throw new Error("Некорректный ряд кнопки.");
    if (!Number.isSafeInteger(buttonIndex) || buttonIndex < 0 || buttonIndex > 50) throw new Error("Некорректный номер кнопки.");
    const rows = markupValue?.inline_keyboard || markupValue?.keyboard || [];
    const row = rows[rowIndex];
    const button = Array.isArray(row) ? row[buttonIndex] : null;
    if (!button?.text) throw new Error("Кнопка больше не доступна.");
    const label = String(button.text).trim();
    if (button.callback_data || button.url || button.web_app) {
      throw new Error("Эта inline-кнопка вызывает callback или внешний URL. Bot API Business может отправить текст кнопки, но не может нажать callback другого бота.");
    }
    return sendMessage(username, label, { replyToMessageId: messageId });
  }

  return {
    getStatus: state,
    connect,
    restore,
    disconnect,
    shutdown,
    sendMessage,
    sendButton,
    scanSupplier: async (username, command = "/start") => {
      autoFollowCounts.set(normalizeUsername(username), 0);
      return sendMessage(username, command);
    },
    handleUpdate
  };
}
