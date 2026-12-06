const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeUsername(value) {
  const username = String(value || "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{5,32}$/.test(username)) {
    throw new Error("Укажи корректный Telegram username поставщика.");
  }
  return username;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const SAFE_MENU_LABEL = /(?:каталог|товар|ассортимент|тариф|подписк|пакет|цен[аы]?|прайс|остат|налич|products?|catalog|prices?|stock|availability)/i;
const UNSAFE_MENU_LABEL = /(?:купить|покуп|заказ|оплат|плат[её]ж|пополн|активир|вывод|checkout|purchase|order|payment|pay|buy|withdraw|balance)/i;

function markupForUi(markup) {
  if (!markup || !Array.isArray(markup.rows)) return null;
  const rows = markup.rows.map((row) => (row.buttons || []).map((button) => ({
    text: String(button.text || "").slice(0, 100),
    type: String(button.className || button.constructor?.name || "button"),
    hasCallback: Boolean(button.data)
  })));
  const className = String(markup.className || markup.constructor?.name || "");
  return /Inline/i.test(className)
    ? { inline_keyboard: rows }
    : { keyboard: rows };
}

export function createTelegramUserConnector({
  accountStore,
  onMessage = async () => {},
  onStatus = async () => {},
  loginTimeoutMs = 180000,
  libraryLoader = null,
  actionIntervalMs = 2500
} = {}) {
  let client = null;
  let account = null;
  let telegramApi = null;
  let loginTask = null;
  let pendingLoginClient = null;
  let currentCodeInput = null;
  let currentPasswordInput = null;
  let currentEmailInput = null;
  let currentEmailCodeInput = null;
  let stepSignal = deferred();
  let loginStep = "";
  let loginHint = "";
  let lastError = "";
  let lastMessageAt = null;
  let eventHandler = null;
  let eventBuilder = null;
  let editEventBuilder = null;
  const autoFollowCounts = new Map();
  const autoFollowSeen = new Set();
  let telegramActionQueue = Promise.resolve();
  let nextTelegramActionAt = 0;

  async function runTelegramAction(action) {
    const run = async () => {
      const waitMs = Math.max(0, nextTelegramActionAt - Date.now());
      if (waitMs) await sleep(waitMs);
      try {
        const result = await action();
        nextTelegramActionAt = Date.now() + Math.max(0, Number(actionIntervalMs) || 0);
        return result;
      } catch (error) {
        const message = String(error?.message || error || "");
        const waitMatch = message.match(/FLOOD_WAIT_(\d+)/i);
        const waitSeconds = Math.max(Number(error?.seconds) || 0, Number(waitMatch?.[1]) || 0);
        if (waitSeconds > 0) nextTelegramActionAt = Math.max(nextTelegramActionAt, Date.now() + waitSeconds * 1000);
        throw error;
      }
    };
    const pending = telegramActionQueue.then(run, run);
    telegramActionQueue = pending.catch(() => {});
    return pending;
  }

  const state = () => ({
    connected: Boolean(client && account),
    connecting: Boolean(loginTask && !account),
    loginStep,
    loginHint,
    accountName: account?.firstName
      ? [account.firstName, account.lastName].filter(Boolean).join(" ")
      : null,
    accountUsername: account?.username || null,
    phone: account?.phone || null,
    lastError,
    lastMessageAt,
    mode: "telegram-mtproto-user"
  });

  function setLoginStep(value, hint = "") {
    loginStep = value;
    loginHint = hint;
    stepSignal.resolve();
    stepSignal = deferred();
    void onStatus(state()).catch(() => {});
  }

  async function loadLibrary() {
    if (typeof libraryLoader === "function") return libraryLoader();
    const [clientModule, sessionModule, eventModule, tlModule] = await Promise.all([
      import("teleproto"),
      import("teleproto/sessions"),
      import("teleproto/events"),
      import("teleproto/tl")
    ]);
    return {
      TelegramClient: clientModule.TelegramClient,
      StringSession: sessionModule.StringSession,
      NewMessage: eventModule.NewMessage,
      EditedMessage: eventModule.EditedMessage,
      Api: tlModule.Api
    };
  }

  function buildClient(credentials, savedSession = "") {
    return loadLibrary().then(({ TelegramClient, StringSession, NewMessage, EditedMessage, Api }) => {
      const session = new StringSession(savedSession);
      const telegramClient = new TelegramClient(
        session,
        Number(credentials.apiId),
        String(credentials.apiHash),
        {
          connectionRetries: 5,
          requestRetries: 3,
          retryDelay: 1000,
          floodSleepThreshold: 5,
          catchUp: true,
          sequentialUpdates: true
        }
      );
      return { telegramClient, NewMessage, EditedMessage, Api };
    });
  }

  async function persistSession() {
    if (!client || !account || !account.apiId || !account.apiHash) return;
    if (accountStore && typeof accountStore.save === "function") {
      await accountStore.save(JSON.stringify({
        apiId: account.apiId,
        apiHash: account.apiHash,
        phone: account.phone || "",
        session: client.session.save()
      }));
    }
  }

  async function detachEvents() {
    if (client && eventHandler && eventBuilder) {
      try { client.removeEventHandler(eventHandler, eventBuilder); } catch {}
    }
    if (client && eventHandler && editEventBuilder) {
      try { client.removeEventHandler(eventHandler, editEventBuilder); } catch {}
    }
    eventHandler = null;
    eventBuilder = null;
    editEventBuilder = null;
  }

  async function autoFollowMenu(username, message, Api) {
    if (!client || !message?.replyMarkup?.rows?.length) return;
    const messageId = Number(message.id) || 0;
    const editVersion = String(message.editDate || "") + ":" +
      String(message.text || "").slice(0, 128) + ":" +
      JSON.stringify(markupForUi(message.replyMarkup));
    const dedupeKey = username + ":" + messageId + ":" + editVersion;
    if (!messageId || autoFollowSeen.has(dedupeKey)) return;
    autoFollowSeen.add(dedupeKey);

    const sentCount = autoFollowCounts.get(username) || 0;
    if (sentCount >= 6) return;

    const buttons = [];
    for (const row of message.replyMarkup.rows || []) {
      for (const button of row.buttons || []) {
        const label = String(button.text || "").trim();
        if (!label || label.length > 100 || !SAFE_MENU_LABEL.test(label) || UNSAFE_MENU_LABEL.test(label)) continue;
        buttons.push(button);
      }
    }

    // Follow only read-only catalogue/price/stock branches. Purchase, payment,
    // activation and balance buttons are deliberately never triggered.
    for (const button of buttons.slice(0, 2)) {
      if ((autoFollowCounts.get(username) || 0) >= 6) break;
      try {
        const buttonType = String(button.className || button.constructor?.name || "");
        if (!button.data && !/^KeyboardButton$/.test(buttonType)) continue;
        const actionResult = await runTelegramAction(async () => {
          if (button.data) {
            const peer = await client.getInputEntity("@" + username);
            return client.invoke(new Api.messages.GetBotCallbackAnswer({
              peer,
              msgId: messageId,
              data: button.data
            }));
          }
          return client.sendMessage("@" + username, { message: String(button.text).trim() });
        });
        const actionAt = new Date().toISOString();
        await onMessage({
          direction: "outgoing",
          supplierUsername: username,
          messageId: Number(actionResult?.id) || null,
          text: String(button.text).trim(),
          replyMarkup: null,
          createdAt: actionAt
        });
        lastMessageAt = actionAt;
        autoFollowCounts.set(username, (autoFollowCounts.get(username) || 0) + 1);
      } catch (error) {
        lastError = error?.message || "Не удалось открыть раздел каталога поставщика.";
        void onStatus(state()).catch(() => {});
        break;
      }
    }

    if (autoFollowSeen.size > 5000) {
      const keep = Array.from(autoFollowSeen).slice(-2000);
      autoFollowSeen.clear();
      for (const key of keep) autoFollowSeen.add(key);
    }
  }

  async function attachEvents(NewMessage, EditedMessage, Api) {
    await detachEvents();
    eventBuilder = new NewMessage({ incoming: true });
    editEventBuilder = new EditedMessage({ incoming: true });
    eventHandler = async (event) => {
      try {
        const message = event?.message;
        if (!message || !(event.isPrivate === true || message.isPrivate === true)) return;
        const sender = await message.getSender();
        if (!sender?.bot || !sender?.username) return;

        const username = normalizeUsername(sender.username);
        const text = String(message.text || "").slice(0, 4096);
        const messageTime = message.date instanceof Date
          ? message.date.getTime()
          : Number(message.date || Math.floor(Date.now() / 1000)) * 1000;
        const createdAt = new Date(messageTime).toISOString();
        await onMessage({
          direction: "incoming",
          supplierUsername: username,
          messageId: Number(message.id) || null,
          text: text || (message.media ? "[Сообщение с вложением]" : "[Сообщение без текста]"),
          replyMarkup: markupForUi(message.replyMarkup),
          createdAt
        });
        lastMessageAt = createdAt;
        void onStatus(state()).catch(() => {});
        await autoFollowMenu(username, message, Api);
        await persistSession();
      } catch (error) {
        lastError = error?.message || "Не удалось обработать сообщение поставщика.";
        void onStatus(state()).catch(() => {});
      }
    };
    client.addEventHandler(eventHandler, eventBuilder);
    client.addEventHandler(eventHandler, editEventBuilder);
  }

  async function activateClient(telegramClient, libraries, credentials) {
    const me = await telegramClient.getMe();
    if (!me || me.bot) throw new Error("Telegram вернул бота вместо обычного пользовательского аккаунта.");
    client = telegramClient;
    telegramApi = libraries.Api;
    account = {
      apiId: Number(credentials.apiId),
      apiHash: String(credentials.apiHash),
      phone: String(credentials.phone || ""),
      firstName: me.firstName || "",
      lastName: me.lastName || "",
      username: me.username || null
    };
    loginStep = "";
    loginHint = "";
    lastError = "";
    autoFollowCounts.clear();
    autoFollowSeen.clear();
    await attachEvents(libraries.NewMessage, libraries.EditedMessage, libraries.Api);
    await persistSession();
    await onStatus(state());
    return state();
  }

  async function beginLogin(input) {
    const apiId = Number(input?.apiId);
    const apiHash = String(input?.apiHash || "").trim();
    const phone = String(input?.phone || "").trim();
    if (!Number.isSafeInteger(apiId) || apiId < 1 || apiId > 2147483647) {
      throw new Error("API ID должен быть целым числом из my.telegram.org.");
    }
    if (!/^[a-f0-9]{32}$/i.test(apiHash)) {
      throw new Error("API Hash должен содержать 32 шестнадцатеричных символа.");
    }
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
      throw new Error("Укажи номер Telegram в международном формате, например +79990000000.");
    }
    if (!accountStore || typeof accountStore.save !== "function") {
      throw new Error("В этой сборке недоступно защищённое хранилище Telegram-сессии.");
    }

    await disconnect({ clearStore: false });
    const libraries = await loadLibrary();
    const telegramClient = new libraries.TelegramClient(
      new libraries.StringSession(""),
      apiId,
      apiHash,
      {
        connectionRetries: 5,
        requestRetries: 3,
        retryDelay: 1000,
        floodSleepThreshold: 5,
        catchUp: true,
        sequentialUpdates: true
      }
    );

    currentCodeInput = null;
    currentPasswordInput = null;
    currentEmailInput = null;
    currentEmailCodeInput = null;
    stepSignal = deferred();
    const firstLoginStep = stepSignal.promise;
    pendingLoginClient = telegramClient;
    loginTask = telegramClient.start({
      phoneNumber: async () => phone,
      phoneCode: async () => {
        const input = deferred();
        currentCodeInput = input;
        setLoginStep("code");
        return input.promise;
      },
      password: async (hint) => {
        const input = deferred();
        currentPasswordInput = input;
        setLoginStep("password", String(hint || ""));
        return input.promise;
      },
      emailAddress: async () => {
        const input = deferred();
        currentEmailInput = input;
        setLoginStep("email");
        return input.promise;
      },
      emailVerification: async () => {
        const input = deferred();
        currentEmailCodeInput = input;
        setLoginStep("email_code");
        return input.promise;
      },
      onError: async (error) => {
        lastError = error?.message || "Telegram не принял данные авторизации.";
        void onStatus(state()).catch(() => {});
        return false;
      }
    }).then(async () => {
      await activateClient(telegramClient, libraries, { apiId, apiHash, phone });
      loginTask = null;
      pendingLoginClient = null;
      currentCodeInput = currentPasswordInput = currentEmailInput = currentEmailCodeInput = null;
    }).catch(async (error) => {
      lastError = error?.message || "Не удалось авторизовать Telegram-аккаунт.";
      loginStep = "error";
      loginTask = null;
      pendingLoginClient = null;
      currentCodeInput = currentPasswordInput = currentEmailInput = currentEmailCodeInput = null;
      try { await telegramClient.disconnect(); } catch {}
      await onStatus(state());
    });

    let loginTimer;
    const timeout = new Promise((_, reject) => {
      loginTimer = setTimeout(() => reject(new Error("Telegram не запросил подтверждение авторизации за отведённое время.")), loginTimeoutMs);
    });
    try {
      await Promise.race([firstLoginStep, timeout, loginTask]);
    } catch (error) {
      lastError = error?.message || "Не удалось начать авторизацию Telegram.";
      loginStep = "error";
      try { await telegramClient.disconnect(); } catch {}
      loginTask = null;
      pendingLoginClient = null;
      currentCodeInput = currentPasswordInput = currentEmailInput = currentEmailCodeInput = null;
      stepSignal = deferred();
      await onStatus(state());
      throw error;
    } finally {
      clearTimeout(loginTimer);
    }
    if (loginStep === "error") throw new Error(lastError || "Telegram не разрешил вход.");
    return state();
  }

  async function submitCode(value) {
    const code = String(value || "").replace(/\s/g, "");
    if (!/^\d{4,8}$/.test(code)) throw new Error("Введи код из Telegram.");
    if (!currentCodeInput) throw new Error("Сейчас приложение не ожидает код Telegram.");
    lastError = "";
    setLoginStep("authorizing");
    currentCodeInput.resolve(code);
    currentCodeInput = null;
    return state();
  }

  async function submitPassword(value) {
    const password = String(value || "");
    if (!password) throw new Error("Введи пароль двухэтапной проверки Telegram.");
    if (!currentPasswordInput) throw new Error("Сейчас приложение не ожидает пароль Telegram.");
    lastError = "";
    setLoginStep("authorizing");
    currentPasswordInput.resolve(password);
    currentPasswordInput = null;
    return state();
  }

  async function submitEmail(value) {
    const email = String(value || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Укажи корректный адрес электронной почты.");
    if (!currentEmailInput) throw new Error("Сейчас приложение не ожидает адрес электронной почты.");
    setLoginStep("authorizing");
    currentEmailInput.resolve(email);
    currentEmailInput = null;
    return state();
  }

  async function submitEmailCode(value) {
    const code = String(value || "").trim();
    if (!code) throw new Error("Введи код подтверждения электронной почты.");
    if (!currentEmailCodeInput) throw new Error("Сейчас приложение не ожидает код электронной почты.");
    setLoginStep("authorizing");
    currentEmailCodeInput.resolve(code);
    currentEmailCodeInput = null;
    return state();
  }

  async function restore() {
    if (!accountStore || typeof accountStore.load !== "function") return state();
    let restoreClient = null;
    try {
      const raw = await accountStore.load();
      if (!raw) return state();
      const saved = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!saved?.apiId || !saved?.apiHash || !saved?.session) return state();
      const built = await buildClient(saved, saved.session);
      restoreClient = built.telegramClient;
      await restoreClient.connect();
      if (!(await restoreClient.checkAuthorization())) {
        throw new Error("Сохранённая Telegram-сессия больше не авторизована. Подключи аккаунт заново.");
      }
      await activateClient(restoreClient, built, saved);
      restoreClient = null;
      return state();
    } catch (error) {
      if (restoreClient) {
        try { await restoreClient.disconnect(); } catch {}
      }
      client = null;
      account = null;
      telegramApi = null;
      lastError = error?.message || "Не удалось восстановить Telegram-сессию.";
      await onStatus(state());
      return state();
    }
  }

  async function sendMessage(usernameValue, textValue) {
    if (!client || !account) throw new Error("Сначала подключи обычный Telegram-аккаунт.");
    const username = normalizeUsername(usernameValue);
    const text = String(textValue || "").trim();
    if (!text) throw new Error("Сообщение не может быть пустым.");
    if (text.length > 4096) throw new Error("Сообщение Telegram не должно превышать 4096 символов.");
    const sent = await runTelegramAction(() =>
      client.sendMessage("@" + username, { message: text })
    );
    const createdAt = new Date().toISOString();
    await onMessage({
      direction: "outgoing",
      supplierUsername: username,
      messageId: Number(sent?.id) || null,
      text,
      replyMarkup: null,
      createdAt
    });
    lastMessageAt = createdAt;
    await persistSession();
    return { messageId: Number(sent?.id) || null, supplierUsername: username, createdAt };
  }

  async function scanSupplier(usernameValue, commandValue = "/start") {
    const username = normalizeUsername(usernameValue);
    const command = String(commandValue || "/start").trim().slice(0, 4096) || "/start";
    autoFollowCounts.set(username, 0);
    await sendMessage(username, command);
    return { supplierUsername: username, command, requestedAt: new Date().toISOString() };
  }

  async function clickButton(usernameValue, messageIdValue, rowIndexValue, buttonIndexValue) {
    if (!client || !account || !telegramApi) throw new Error("Сначала подключи обычный Telegram-аккаунт.");
    const username = normalizeUsername(usernameValue);
    const messageId = Number(messageIdValue);
    const rowIndex = Number(rowIndexValue);
    const buttonIndex = Number(buttonIndexValue);
    if (!Number.isSafeInteger(messageId) || messageId < 1) throw new Error("Некорректный ID Telegram-сообщения.");
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex > 100) throw new Error("Некорректный ряд кнопки.");
    if (!Number.isSafeInteger(buttonIndex) || buttonIndex < 0 || buttonIndex > 50) throw new Error("Некорректный номер кнопки.");

    const peer = await client.getInputEntity("@" + username);
    const result = await client.getMessages(peer, { ids: messageId });
    const sourceMessage = Array.isArray(result) ? result[0] : result;
    if (!sourceMessage || Number(sourceMessage.id) !== messageId) {
      throw new Error("Исходное сообщение с этой кнопкой больше недоступно в Telegram.");
    }
    const button = sourceMessage.replyMarkup?.rows?.[rowIndex]?.buttons?.[buttonIndex];
    if (!button) throw new Error("Кнопка больше не существует в этом сообщении.");

    const label = String(button.text || "").trim();
    if (!label) throw new Error("У кнопки нет текстовой подписи.");
    let actionResult;
    if (button.data) {
      actionResult = await runTelegramAction(() => client.invoke(new telegramApi.messages.GetBotCallbackAnswer({
        peer,
        msgId: messageId,
        data: button.data
      })));
    } else {
      const buttonType = String(button.className || button.constructor?.name || "");
      if (!/^KeyboardButton$/.test(buttonType)) {
        throw new Error("Это внешняя ссылка или специальная Telegram-кнопка. Открой её непосредственно в Telegram.");
      }
      actionResult = await runTelegramAction(() => client.sendMessage("@" + username, { message: label }));
    }

    const createdAt = new Date().toISOString();
    await onMessage({
      direction: "outgoing",
      supplierUsername: username,
      messageId: Number(actionResult?.id) || null,
      text: label,
      replyMarkup: null,
      createdAt
    });
    lastMessageAt = createdAt;
    await persistSession();
    return { supplierUsername: username, messageId, text: label, createdAt, callback: Boolean(button.data) };
  }

  async function disconnect({ clearStore = false } = {}) {
    const inputs = [currentCodeInput, currentPasswordInput, currentEmailInput, currentEmailCodeInput];
    for (const input of inputs) {
      try { input?.reject(new Error("Авторизация Telegram отменена.")); } catch {}
    }
    await detachEvents();
    const oldClient = client;
    const oldLoginClient = pendingLoginClient;
    client = null;
    pendingLoginClient = null;
    account = null;
    telegramApi = null;
    loginTask = null;
    currentCodeInput = currentPasswordInput = currentEmailInput = currentEmailCodeInput = null;
    loginStep = "";
    loginHint = "";
    lastError = "";
    lastMessageAt = null;
    if (oldClient) {
      try { await oldClient.disconnect(); } catch {}
    }
    if (oldLoginClient && oldLoginClient !== oldClient) {
      try { await oldLoginClient.disconnect(); } catch {}
    }
    stepSignal = deferred();
    if (clearStore && accountStore && typeof accountStore.clear === "function") await accountStore.clear();
    await onStatus(state());
    return state();
  }

  async function shutdown() {
    await detachEvents();
    const oldClient = client;
    const oldLoginClient = pendingLoginClient;
    if (oldClient) {
      try { await persistSession(); } catch {}
      try { await oldClient.disconnect(); } catch {}
    }
    if (oldLoginClient && oldLoginClient !== oldClient) {
      try { await oldLoginClient.disconnect(); } catch {}
    }
    client = null;
    account = null;
    telegramApi = null;
    pendingLoginClient = null;
    loginTask = null;
  }

  return {
    beginLogin,
    submitCode,
    submitPassword,
    submitEmail,
    submitEmailCode,
    restore,
    sendMessage,
    scanSupplier,
    clickButton,
    disconnect,
    shutdown,
    getStatus: state
  };
}
