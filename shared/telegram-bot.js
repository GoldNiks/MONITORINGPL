const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeUsername(value) {
  const username = String(value || "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{5,32}$/.test(username)) {
    throw new Error("Укажи корректный Telegram username поставщика.");
  }
  return username;
}

export function createTelegramBotConnector({
  tokenStore,
  fetchImpl = globalThis.fetch,
  onMessage = async () => {},
  loadOffset = async () => 0,
  saveOffset = async () => {},
  pollTimeoutSeconds = 15,
  pollRetryDelayMs = 1500
} = {}) {
  let token = "";
  let bot = null;
  let polling = false;
  let stopped = true;
  let pollTask = null;
  let activeController = null;
  let offset = 0;
  let lastError = "";
  let lastMessageAt = null;

  const status = () => ({
    connected: Boolean(token && bot),
    polling,
    botUsername: bot?.username || null,
    botName: bot?.first_name || null,
    lastError,
    lastMessageAt,
    mode: "telegram-bot-api"
  });

  async function request(method, payload = {}, authToken = token, signal) {
    if (!authToken) throw new Error("Сначала подключи Telegram-бота.");
    const response = await fetchImpl("https://api.telegram.org/bot" + authToken + "/" + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) {
      const description = String(body?.description || ("Telegram API вернул HTTP " + response.status));
      const error = new Error(description);
      error.telegramCode = Number(body?.error_code) || response.status;
      throw error;
    }
    return body.result;
  }

  async function stopPolling() {
    stopped = true;
    activeController?.abort();
    if (pollTask) {
      try { await pollTask; } catch {}
    }
    pollTask = null;
    activeController = null;
    polling = false;
  }

  async function runPollingLoop() {
    while (!stopped && token) {
      const controller = new AbortController();
      activeController = controller;
      try {
        const updates = await request("getUpdates", {
          offset,
          timeout: pollTimeoutSeconds,
          allowed_updates: ["message"]
        }, token, controller.signal);

        lastError = "";
        for (const update of updates || []) {
          if (!Number.isSafeInteger(update?.update_id)) continue;

          const message = update.message;
          if (message && message.chat?.type === "private" && message.from?.is_bot) {
            const username = message.from.username
              ? String(message.from.username).replace(/^@/, "").toLowerCase()
              : "bot_" + String(message.from.id || "unknown");
            const text = String(message.text || message.caption || (message.photo ? "[Фото]" : message.document ? "[Файл]" : "[Сообщение без текста]")).slice(0, 4096);
            const createdAt = new Date(Number(message.date || Math.floor(Date.now() / 1000)) * 1000).toISOString();
            await onMessage({
              direction: "incoming",
              supplierUsername: username,
              messageId: Number(message.message_id) || null,
              text,
              replyMarkup: message.reply_markup && typeof message.reply_markup === "object" ? message.reply_markup : null,
              createdAt
            });
            lastMessageAt = createdAt;
          }

          // Advance Telegram's offset only after the message is durably stored.
          // If SQLite write fails, Telegram will return the update again instead of losing it.
          offset = Math.max(offset, update.update_id + 1);
          await saveOffset(offset);
        }

        if (!updates?.length && !stopped) await sleep(pollRetryDelayMs);
      } catch (error) {
        if (stopped || error?.name === "AbortError") break;
        lastError = error?.message || "Не удалось получить обновления Telegram.";
        // getUpdates cannot run while a webhook is configured, and repeated
        // retries would only hammer Telegram. Stop and surface the exact issue.
        if (error?.telegramCode === 409) break;
        await sleep(Math.max(pollRetryDelayMs, 2500));
      } finally {
        if (activeController === controller) activeController = null;
      }
    }
  }

  function startPolling() {
    if (pollTask || !token) return;
    stopped = false;
    polling = true;
    pollTask = runPollingLoop()
      .catch((error) => { lastError = error?.message || "Ошибка опроса Telegram."; })
      .finally(() => {
        polling = false;
        pollTask = null;
        activeController = null;
      });
  }

  async function connect(candidate) {
    const nextToken = String(candidate || "").trim();
    if (!/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(nextToken)) {
      throw new Error("Токен бота выглядит некорректно. Скопируй его целиком из @BotFather.");
    }
    if (!tokenStore || typeof tokenStore.save !== "function") {
      throw new Error("В этой сборке недоступно защищённое хранилище токена.");
    }

    await stopPolling();
    const botInfo = await request("getMe", {}, nextToken);
    if (!botInfo?.is_bot || !botInfo?.username) {
      throw new Error("Telegram не подтвердил, что этот токен принадлежит боту.");
    }

    await tokenStore.save(nextToken);
    token = nextToken;
    bot = botInfo;
    lastError = "";
    offset = Math.max(0, Number(await loadOffset()) || 0);
    startPolling();
    return status();
  }

  async function restore() {
    if (!tokenStore || typeof tokenStore.load !== "function") return status();

    try {
      const stored = await tokenStore.load();
      if (!stored) return status();
      const botInfo = await request("getMe", {}, stored);
      if (!botInfo?.is_bot || !botInfo?.username) throw new Error("Сохранённый токен не принадлежит Telegram-боту.");
      token = stored;
      bot = botInfo;
      offset = Math.max(0, Number(await loadOffset()) || 0);
      lastError = "";
      startPolling();
    } catch (error) {
      token = "";
      bot = null;
      lastError = error?.message || "Не удалось восстановить Telegram-подключение.";
    }
    return status();
  }

  async function sendMessage(usernameValue, textValue) {
    if (!token || !bot) throw new Error("Сначала подключи собственного Telegram-бота.");
    const username = normalizeUsername(usernameValue);
    const text = String(textValue || "").trim();
    if (!text) throw new Error("Сообщение не может быть пустым.");
    if (text.length > 4096) throw new Error("Сообщение Telegram не должно превышать 4096 символов.");

    const sent = await request("sendMessage", { chat_id: "@" + username, text });
    const createdAt = new Date().toISOString();
    await onMessage({
      direction: "outgoing",
      supplierUsername: username,
      messageId: Number(sent?.message_id) || null,
      text,
      replyMarkup: null,
      createdAt
    });
    lastMessageAt = createdAt;
    return { messageId: Number(sent?.message_id) || null, supplierUsername: username, createdAt };
  }

  async function disconnect() {
    await stopPolling();
    token = "";
    bot = null;
    lastError = "";
    lastMessageAt = null;
    if (tokenStore && typeof tokenStore.clear === "function") await tokenStore.clear();
    return status();
  }

  async function shutdown() {
    await stopPolling();
  }

  return { connect, restore, sendMessage, disconnect, shutdown, getStatus: status };
}
