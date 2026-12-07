import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, Bot, Check, Clock3, ExternalLink, LoaderCircle, LockKeyhole, MessageSquare, RefreshCw, Send, ShieldCheck, Unplug } from "lucide-react";

async function request(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result?.error || ("HTTP " + response.status));
  return result;
}

const normalizeUsername = (value) => String(value || "").replace(/^@/, "").toLowerCase();

function formatDate(value) {
  if (!value) return "ещё не проверялся";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("ru-RU");
}

function keyboardRows(markup) {
  if (!markup || typeof markup !== "object") return [];
  return markup.inline_keyboard || markup.keyboard || [];
}

export default function TelegramBusinessPanel({ suppliers = [], onToast = () => {}, initialSelectedUsername = "" }) {
  const [status, setStatus] = useState({
    connected: false,
    botConnected: false,
    businessConnected: false,
    polling: false,
    botUsername: null,
    businessConnectionId: null,
    businessRights: {},
    lastError: ""
  });
  const [monitorRows, setMonitorRows] = useState([]);
  const [messages, setMessages] = useState([]);
  const [priceChanges, setPriceChanges] = useState([]);
  const [selectedUsername, setSelectedUsername] = useState(normalizeUsername(initialSelectedUsername || suppliers[0]?.username));
  const [token, setToken] = useState("");
  const [draft, setDraft] = useState("");
  const [settings, setSettings] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lastRun, setLastRun] = useState("");
  const [sendingButton, setSendingButton] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [statusPayload, monitorPayload, messagePayload, pricePayload] = await Promise.all([
        request("/api/telegram/business/status"),
        request("/api/telegram/monitor/status"),
        request("/api/telegram/messages?" + new URLSearchParams({ username: selectedUsername, limit: "50" })),
        request("/api/telegram/price-changes?" + new URLSearchParams({ username: selectedUsername, limit: "30" }))
      ]);
      setStatus(statusPayload.status);
      const rows = Array.isArray(monitorPayload.suppliers) ? monitorPayload.suppliers : [];
      setMonitorRows(rows);
      setMessages(Array.isArray(messagePayload.messages) ? messagePayload.messages : []);
      setPriceChanges(Array.isArray(pricePayload.changes) ? pricePayload.changes : []);
      setSettings((current) => {
        const next = { ...current };
        for (const supplier of rows) {
          if (!next[supplier.username]) {
            next[supplier.username] = {
              enabled: supplier.monitorEnabled,
              command: supplier.monitorCommand || "/start",
              intervalMinutes: String(supplier.monitorIntervalMinutes || 15)
            };
          }
        }
        return next;
      });
      setError("");
    } catch (refreshError) {
      setError(refreshError.message || "Не удалось обновить состояние Business-бота.");
    }
  }, [selectedUsername]);

  useEffect(() => {
    if (initialSelectedUsername) setSelectedUsername(normalizeUsername(initialSelectedUsername));
  }, [initialSelectedUsername]);

  useEffect(() => {
    if (!selectedUsername && suppliers[0]?.username) {
      setSelectedUsername(normalizeUsername(suppliers[0].username));
    } else if (selectedUsername && !suppliers.some((supplier) => normalizeUsername(supplier.username) === selectedUsername)) {
      setSelectedUsername(normalizeUsername(suppliers[0]?.username));
    }
  }, [suppliers, selectedUsername]);

  useEffect(() => {
    let active = true;
    const run = async () => { if (active) await refresh(); };
    void run();
    const timer = window.setInterval(run, 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [refresh]);

  const selectedSupplier = useMemo(
    () => monitorRows.find((supplier) => normalizeUsername(supplier.username) === selectedUsername) || null,
    [monitorRows, selectedUsername]
  );

  const connect = async (event) => {
    event.preventDefault();
    if (!token.trim()) return setError("Вставь токен своего бота из @BotFather.");
    setBusy(true);
    setError("");
    try {
      const result = await request("/api/telegram/business/connect", { token: token.trim() });
      setStatus(result.status);
      setToken("");
      onToast("Bot API подключён. Ожидаю Business-подключение к аккаунту Telegram.");
      await refresh();
    } catch (connectError) {
      setError(connectError.message || "Не удалось подключить Business-бота.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!window.confirm("Отключить Business-бота и удалить зашифрованный токен из приложения? Связь с бизнес-аккаунтом Telegram при этом нужно отключать отдельно в настройках Telegram.")) return;
    setBusy(true);
    setError("");
    try {
      const result = await request("/api/telegram/business/disconnect", {});
      setStatus(result.status);
      setMessages([]);
      onToast("Business-бот отключён от AI Shop Hub.");
    } catch (disconnectError) {
      setError(disconnectError.message || "Не удалось отключить Business-бота.");
    } finally {
      setBusy(false);
    }
  };

  const runMonitor = async () => {
    setBusy(true);
    setError("");
    setLastRun("Запрашиваем каталоги поставщиков…");
    try {
      const result = await request("/api/telegram/monitor/run", {});
      const message = "Команда отправлена: " + result.scanned + ", пропущено по расписанию: " + result.skipped;
      setLastRun(message);
      onToast(message);
      await refresh();
    } catch (monitorError) {
      setError(monitorError.message || "Не удалось запустить мониторинг.");
      setLastRun("");
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async (supplier) => {
    const value = settings[supplier.username] || {};
    setBusy(true);
    setError("");
    try {
      await request("/api/telegram/monitor/config", {
        username: supplier.username,
        enabled: value.enabled !== false,
        command: value.command || "/start",
        intervalMinutes: value.intervalMinutes || "15"
      });
      onToast("Настройки @" + supplier.username + " сохранены.");
      await refresh();
    } catch (saveError) {
      setError(saveError.message || "Не удалось сохранить параметры поставщика.");
    } finally {
      setBusy(false);
    }
  };

  const sendManual = async (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !selectedUsername) return;
    setBusy(true);
    setError("");
    try {
      await request("/api/telegram/business/send", { username: selectedUsername, text });
      setDraft("");
      await refresh();
    } catch (sendError) {
      setError(sendError.message || "Не удалось отправить сообщение поставщику.");
    } finally {
      setBusy(false);
    }
  };

  const sendKeyboardText = async (message, rowIndex, buttonIndex, button) => {
    const key = [message.id, rowIndex, buttonIndex].join(":");
    if (button.callback_data || button.url || button.web_app) {
      setError("Эта inline-кнопка требует callback другого бота или открывает внешний URL. Bot API Business не может нажать такой callback; используй текстовые кнопки поставщика или MTProto.");
      return;
    }
    const label = String(button.text || "").trim();
    if (!label) return;
    const navigationOnly = /^(?:каталог|товары|ассортимент|категории|цены|прайс|остатки|наличие|назад|главное меню|помощь|products?|catalog|categories|prices?|stock|availability|back|main menu|help)$/i.test(label);
    if (!navigationOnly && !window.confirm("Отправить поставщику текст кнопки «" + label + "»? Это может перейти к оформлению заказа или оплате.")) return;

    setSendingButton(key);
    setError("");
    try {
      await request("/api/telegram/business/button", {
        username: message.supplierUsername,
        messageId: message.messageId,
        rowIndex,
        buttonIndex,
        replyMarkup: message.replyMarkup
      });
      await refresh();
    } catch (buttonError) {
      setError(buttonError.message || "Не удалось отправить текст кнопки.");
    } finally {
      setSendingButton("");
    }
  };

  const connectionRight = status.businessRights?.can_reply === true;

  return <div className="telegram-panel telegram-business-panel">
    <section className="telegram-connect-card">
      <div className="telegram-connect-head">
        <span className="telegram-icon"><Bot size={17} /></span>
        <div>
          <b>Telegram Business Bot API</b>
          <small>{status.botConnected
            ? "@" + status.botUsername + (status.botName ? " · " + status.botName : "")
            : "Доступ к чатам поставщиков через Business Chat Access Mode"}</small>
        </div>
        <span className={"telegram-state " + (status.lastError ? "fault" : status.connected ? "online" : "")}>
          {status.lastError ? "Ошибка" : status.connected ? "Business подключён" : status.botConnected ? "Ожидает Business" : "Не подключён"}
        </span>
      </div>

      {!status.botConnected && <form className="form telegram-login-form" onSubmit={connect}>
        <div className="telegram-login-info">
          <LockKeyhole size={15} />
          <span>Токен хранится в Windows DPAPI. API ID, API Hash и номер телефона здесь не нужны.</span>
        </div>
        <label className="field"><span>Токен собственного Telegram-бота</span><input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder="123456789:AA..." /></label>
        <div className="form-actions"><button className="primary" type="submit" disabled={busy}>{busy ? <LoaderCircle size={13} /> : <ShieldCheck size={13} />} Подключить бота</button></div>
      </form>}

      {status.botConnected && <div className="telegram-connected-actions">
        <div className="telegram-login-info"><ShieldCheck size={15} /><span>Токен сохранён локально. Получение Business-обновлений: {status.polling ? "работает" : "остановлено"}.</span></div>
        <button type="button" onClick={disconnect} disabled={busy}><Unplug size={13} /> Отключить бота</button>
      </div>}

      <div className="telegram-business-setup">
        <b>Однократная настройка в Telegram</b>
        <ol>
          <li>В <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> включи для своего бота <b>Business Mode</b> и <b>Bot-to-Bot Communication Mode</b>.</li>
          <li>В Telegram открой <b>Настройки → Telegram Business → Чат-боты</b> и подключи этого бота.</li>
          <li>Разреши доступ к существующим чатам с поставщиками, чтение сообщений и отправку ответов.</li>
          <li>После подключения вернись сюда: статус станет «Business подключён».</li>
        </ol>
        <small>Bot-to-Bot режим нужен только твоему боту. Поставщикам не требуется включать его у себя. Inline callback-кнопки других ботов ограничены Bot API; обычные текстовые и reply-кнопки поддерживаются.</small>
      </div>

      {status.businessConnected && <div className="telegram-login-info">
        <Check size={15} />
        <span>Бизнес-аккаунт подключён. Право отправки сообщений: {connectionRight ? "есть" : "нет"}.</span>
      </div>}
      {status.lastError && <div className="telegram-error"><AlertCircle size={13} />{status.lastError}</div>}
    </section>

    <section className="telegram-monitor-card">
      <div className="telegram-section-head">
        <div><b>Мониторинг поставщиков</b><small>Запрос ассортимента и обновление цен/остатков по ответам ботов.</small></div>
        <button className="primary" type="button" onClick={runMonitor} disabled={busy || !status.connected}>
          {busy ? <LoaderCircle size={13} className="telegram-spin" /> : <RefreshCw size={13} />} Проверить всех
        </button>
      </div>
      {lastRun && <div className="telegram-run-status"><Check size={13} />{lastRun}</div>}
      {monitorRows.length ? <div className="telegram-supplier-list">
        {monitorRows.map((supplier) => {
          const value = settings[supplier.username] || {};
          return <div className="telegram-supplier-config" key={supplier.id}>
            <div className="telegram-supplier-title">
              <label><input type="checkbox" checked={value.enabled !== false} onChange={(event) => setSettings((current) => ({ ...current, [supplier.username]: { ...value, enabled: event.target.checked } }))} /><b>{supplier.name}</b></label>
              <span className={supplier.lastMonitorError ? "fault" : supplier.lastTelegramMessageAt ? "online" : ""}>{supplier.lastMonitorStatus || "Ожидает опроса"}</span>
            </div>
            <div className="telegram-supplier-settings">
              <label><span>Username</span><input value={"@" + supplier.username} readOnly /></label>
              <label><span>Команда</span><input value={value.command || "/start"} onChange={(event) => setSettings((current) => ({ ...current, [supplier.username]: { ...value, command: event.target.value } }))} /></label>
              <label><span>Интервал, мин.</span><input type="number" min="5" max="1440" value={value.intervalMinutes || "15"} onChange={(event) => setSettings((current) => ({ ...current, [supplier.username]: { ...value, intervalMinutes: event.target.value } }))} /></label>
              <button type="button" onClick={() => saveSettings(supplier)} disabled={busy}>Сохранить</button>
            </div>
            <small><Clock3 size={11} /> Последний ответ: {formatDate(supplier.lastTelegramMessageAt)} · Распознано товаров: {supplier.lastMonitorParsedCount || 0}</small>
            {supplier.lastMonitorError && <small className="fault">{supplier.lastMonitorError}</small>}
          </div>;
        })}
      </div> : <div className="empty-modal">Добавь поставщиков слева, указав их Telegram username. Каталог заполнится после получения ответов.</div>}
    </section>

    <section className="telegram-chat-card">
      <div className="telegram-section-head">
        <div><b><MessageSquare size={14} /> Чат с поставщиком</b><small>Входящие сообщения и клавиатуры поставщика.</small></div>
        <select value={selectedUsername} onChange={(event) => setSelectedUsername(event.target.value)}>
          {suppliers.filter((supplier) => supplier.username).map((supplier) => <option value={normalizeUsername(supplier.username)} key={supplier.id}>{supplier.name} · @{normalizeUsername(supplier.username)}</option>)}
        </select>
      </div>
      <div className="telegram-messages">
        {messages.length ? messages.map((message) => {
          const rows = keyboardRows(message.replyMarkup);
          return <article className={"telegram-message " + message.direction} key={message.id}>
            <small>{message.direction === "incoming" ? "Поставщик" : "Отправлено"} · {formatDate(message.createdAt)}</small>
            <div>{message.text}</div>
            {rows.map((row, rowIndex) => Array.isArray(row) && <div className="telegram-message-buttons" key={rowIndex}>
              {row.map((button, buttonIndex) => {
                const key = [message.id, rowIndex, buttonIndex].join(":");
                const disabled = Boolean(button.callback_data || button.url || button.web_app);
                return <button type="button" key={buttonIndex} disabled={disabled || Boolean(sendingButton)} onClick={() => void sendKeyboardText(message, rowIndex, buttonIndex, button)} title={disabled ? "Требуется inline callback, недоступный через Bot API Business" : "Отправить текст кнопки"}>
                  {sendingButton === key ? <LoaderCircle size={11} className="telegram-spin" /> : null}{button.text}
                </button>;
              })}
            </div>)}
          </article>;
        }) : <div className="empty-modal">Сообщений пока нет. Запусти проверку поставщика или отправь /start.</div>}
      </div>
      <form className="telegram-compose" onSubmit={sendManual}>
        <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Команда или сообщение поставщику…" maxLength={4096} disabled={!status.connected || !selectedUsername} />
        <button type="submit" className="primary" disabled={!status.connected || busy || !draft.trim() || !selectedUsername}>{busy ? <LoaderCircle size={13} /> : <Send size={13} />} Отправить</button>
      </form>
    </section>

    {!!priceChanges.length && <section className="telegram-history-card">
      <div className="telegram-section-head"><div><b>Изменения закупочных цен</b><small>Последние изменения от выбранного поставщика.</small></div></div>
      {priceChanges.slice(0, 20).map((change) => <div className="telegram-price-change" key={change.id}>
        <div><b>{change.offerTitle}</b><small>{formatDate(change.createdAt)}</small></div>
        <div><span>{Number(change.oldPrice).toLocaleString("ru-RU")} ₽ → {Number(change.newPrice).toLocaleString("ru-RU")} ₽</span><strong className={Number(change.delta) > 0 ? "increase" : "decrease"}>{Number(change.changePercent).toLocaleString("ru-RU", { maximumFractionDigits: 2 })}%</strong></div>
      </div>)}
    </section>}

    {error && <div className="telegram-error"><AlertCircle size={13} />{error}</div>}
  </div>;
}
