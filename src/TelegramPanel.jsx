import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Bot, Check, LoaderCircle, RefreshCw, Send, ShieldCheck, Unplug } from "lucide-react";

async function readJson(response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error || ("HTTP " + response.status));
  return payload;
}

function explainTelegramError(value) {
  const message = String(value || "");
  if (/USER_BOT_TO_BOT_DISABLED|bot.?to.?bot.*disabled/i.test(message)) {
    return "Telegram отклонил личное сообщение. Включи Bot-to-Bot Communication у собственного бота и у поставщика.";
  }
  if (/webhook|can't use getUpdates/i.test(message)) {
    return "У бота активен webhook. Для опроса в AI Shop Hub нужно отключить webhook: Telegram не разрешает одновременно getUpdates и webhook.";
  }
  return message;
}

export default function TelegramPanel({ suppliers = [], onToast = () => {} }) {
  const [status, setStatus] = useState({ connected: false, polling: false, botUsername: null, lastError: "" });
  const [messages, setMessages] = useState([]);
  const [token, setToken] = useState("");
  const [selectedUsername, setSelectedUsername] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const messageQuery = new URLSearchParams({ limit: "100" });
      if (selectedUsername) messageQuery.set("username", selectedUsername);
      const [statusPayload, messagesPayload] = await Promise.all([
        fetch("/api/telegram/status").then(readJson),
        fetch("/api/telegram/messages?" + messageQuery.toString()).then(readJson)
      ]);
      setStatus(statusPayload.status);
      setMessages(Array.isArray(messagesPayload.messages) ? messagesPayload.messages : []);
    } catch (refreshError) {
      setError(explainTelegramError(refreshError.message || "Не удалось получить состояние Telegram."));
    }
  }, [selectedUsername]);

  useEffect(() => {
    if (!selectedUsername && suppliers[0]?.username) {
      setSelectedUsername(String(suppliers[0].username).replace(/^@/, "").toLowerCase());
    } else if (selectedUsername && !suppliers.some((supplier) => supplier.username?.toLowerCase() === selectedUsername)) {
      setSelectedUsername(String(suppliers[0]?.username || "").replace(/^@/, "").toLowerCase());
    }
  }, [suppliers, selectedUsername]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await refresh();
    };
    void run();
    const timer = window.setInterval(run, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  const connect = async (event) => {
    event.preventDefault();
    if (!token.trim()) return setError("Вставь токен собственного Telegram-бота.");
    setBusy(true);
    setError("");
    try {
      const payload = await readJson(await fetch("/api/telegram/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim() })
      }));
      setStatus(payload.status);
      setToken("");
      onToast("Telegram-бот подключён: @" + payload.status.botUsername);
      await refresh();
    } catch (connectError) {
      setError(explainTelegramError(connectError.message || "Не удалось подключить Telegram-бота."));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!window.confirm("Отключить Telegram-бота и удалить сохранённый токен из приложения?")) return;
    setBusy(true);
    setError("");
    try {
      const payload = await readJson(await fetch("/api/telegram/disconnect", { method: "POST" }));
      setStatus(payload.status);
      setMessages([]);
      onToast("Telegram-бот отключён.");
    } catch (disconnectError) {
      setError(explainTelegramError(disconnectError.message || "Не удалось отключить Telegram."));
    } finally {
      setBusy(false);
    }
  };

  const send = async (event, textOverride) => {
    event?.preventDefault?.();
    const text = String(textOverride ?? draft).trim();
    if (!selectedUsername) return setError("Сначала добавь поставщика в список площадок.");
    if (!text) return;
    setBusy(true);
    setError("");
    try {
      await readJson(await fetch("/api/telegram/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: selectedUsername, text })
      }));
      setDraft("");
      await refresh();
    } catch (sendError) {
      setError(explainTelegramError(sendError.message || "Не удалось отправить сообщение поставщику."));
    } finally {
      setBusy(false);
    }
  };

  const visibleMessages = messages
    .filter((message) => message.supplierUsername === selectedUsername)
    .slice(-60);

  return <div className="telegram-panel">
    <section className="telegram-connect-card">
      <div className="telegram-connect-head">
        <span className="telegram-icon"><Bot size={17} /></span>
        <div><b>Подключение Telegram</b><small>{status.connected ? "Бот @" + status.botUsername : "Собственный бот для обмена сообщениями с поставщиками"}</small></div>
        <span className={"telegram-state " + (status.lastError ? "fault" : status.connected && status.polling ? "online" : "")}>{status.lastError ? "Ошибка" : status.connected ? (status.polling ? "На связи" : "Подключён") : "Не подключён"}</span>
      </div>
      {!status.connected ? <form className="telegram-token-form" onSubmit={connect}>
        <input type="password" autoComplete="new-password" spellCheck="false" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Токен бота от @BotFather" aria-label="Токен собственного Telegram-бота" />
        <button className="primary" type="submit" disabled={busy}>{busy ? <LoaderCircle size={13} className="telegram-spin" /> : <ShieldCheck size={13} />} Подключить</button>
      </form> : <div className="telegram-connected-actions">
        <span><Check size={13} /> Токен проверен через getMe и хранится в зашифрованном виде</span>
        <button type="button" onClick={disconnect} disabled={busy}><Unplug size={13} /> Отключить</button>
      </div>}
      {status.lastError && <div className="telegram-inline-error">{explainTelegramError(status.lastError)}</div>}
    </section>

    <div className="telegram-requirement">
      <AlertCircle size={15} />
      <div><b>Важно: ограничение Telegram</b><span>Создай своего бота через @BotFather и включи Bot-to-Bot Communication у обоих ботов. Обычные кнопки ответа поставщика появятся под сообщением и их можно отправить отсюда. Inline-кнопки оплаты и callback требуют действия человека в Telegram или отдельной интеграции.</span></div>
    </div>

    <section className="telegram-chat-card">
      <div className="telegram-chat-head">
        <div><b>Переписка с поставщиком</b><small>Показываются текстовые сообщения от подключённых ботов</small></div>
        <button type="button" onClick={() => void refresh()} title="Обновить"><RefreshCw size={13} /></button>
      </div>
      <div className="telegram-chat-tools">
        <select value={selectedUsername} onChange={(event) => setSelectedUsername(event.target.value)} aria-label="Поставщик Telegram">
          {suppliers.map((supplier) => <option value={String(supplier.username).replace(/^@/, "").toLowerCase()} key={supplier.id}>{supplier.name} · @{supplier.username}</option>)}
        </select>
        <button type="button" disabled={!status.connected || !selectedUsername || busy} onClick={() => void send(null, "/start")}>Отправить /start</button>
      </div>
      <div className="telegram-messages">
        {!visibleMessages.length ? <div className="telegram-empty">{status.connected ? "Сообщений пока нет. Отправь /start или команду поставщику." : "Подключи собственного Telegram-бота, чтобы начать обмен."}</div> : visibleMessages.map((message) => {
          const replyKeyboard = message.direction === "incoming" && Array.isArray(message.replyMarkup?.keyboard)
            ? message.replyMarkup.keyboard
            : null;
          const inlineKeyboard = message.direction === "incoming" && Array.isArray(message.replyMarkup?.inline_keyboard)
            ? message.replyMarkup.inline_keyboard
            : null;
          return <div className={"telegram-message " + message.direction} key={message.id}>
            <div className="telegram-message-meta"><span>{message.direction === "outgoing" ? "Вы → @" + message.supplierUsername : "@" + message.supplierUsername}</span><time>{new Date(message.createdAt).toLocaleString("ru-RU")}</time></div>
            <div className="telegram-message-text">{message.text}</div>
            {replyKeyboard?.length > 0 && <div className="telegram-reply-keyboard">
              <small>Кнопки ответа поставщика</small>
              {replyKeyboard.map((row, rowIndex) => <div className="telegram-keyboard-row" key={rowIndex}>
                {row.map((button, buttonIndex) => {
                  const label = String(button?.text || "").trim();
                  const requiresUserAction = Boolean(
                    button?.request_contact || button?.request_location || button?.request_poll ||
                    button?.request_users || button?.request_chat || button?.request_user ||
                    button?.request_managed_bot || button?.request_business_connection ||
                    button?.request_write_access || button?.request_wallet || button?.web_app
                  );
                  return <button type="button" key={buttonIndex} disabled={!status.connected || busy || !label || requiresUserAction}
                    title={requiresUserAction ? "Эту кнопку должен нажать человек в Telegram." : "Отправить поставщику: " + label}
                    onClick={() => void send(null, label)}>{label || "Кнопка"}</button>;
                })}
              </div>)}
            </div>}
            {inlineKeyboard?.length > 0 && <div className="telegram-inline-keyboard">
              <small>Inline-кнопки требуют callback от пользователя в Telegram. Здесь они показаны только для чтения.</small>
              {inlineKeyboard.map((row, rowIndex) => <div className="telegram-keyboard-row" key={rowIndex}>
                {row.map((button, buttonIndex) => <span className="telegram-inline-key" key={buttonIndex}>{button?.text || "Кнопка"}</span>)}
              </div>)}
            </div>}
          </div>;
        })}
      </div>
      <form className="telegram-compose" onSubmit={send}>
        <input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={4096} placeholder="Команда или сообщение поставщику..." disabled={!status.connected || !selectedUsername} />
        <button type="submit" disabled={!status.connected || !selectedUsername || !draft.trim() || busy} title="Отправить"><Send size={14} /></button>
      </form>
    </section>
    {error && <div className="telegram-error">{error}<button type="button" onClick={() => setError("")}>×</button></div>}
    <div className="telegram-footnote">Поддерживаются текстовые команды и обычные reply-клавиатуры поставщика. Inline-кнопки с callback, каталог, остатки, баланс и реальные закупки не синхронизируются без API или отдельного протокола поставщика.</div>
  </div>;
}
