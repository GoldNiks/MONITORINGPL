import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, Bot, Check, Clock3, LoaderCircle, RefreshCw, Send, ShieldCheck, Unplug } from "lucide-react";

async function readJson(response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error || ("HTTP " + response.status));
  return payload;
}

const api = async (path, body) => readJson(await fetch(path, {
  method: body === undefined ? "GET" : "POST",
  ...(body === undefined ? {} : {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  })
}));

function formatDate(value) {
  if (!value) return "ещё не проверялся";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("ru-RU");
}

export default function TelegramPanel({ suppliers = [], onToast = () => {} }) {
  const [status, setStatus] = useState({
    connected: false, connecting: false, loginStep: "", accountName: null, accountUsername: null, lastError: ""
  });
  const [monitorRows, setMonitorRows] = useState([]);
  const [priceChanges, setPriceChanges] = useState([]);
  const [messages, setMessages] = useState([]);
  const [selectedUsername, setSelectedUsername] = useState("");
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [draft, setDraft] = useState("");
  const [settings, setSettings] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lastRun, setLastRun] = useState("");
  const [clickingButton, setClickingButton] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [statusPayload, monitorPayload, messagePayload, pricePayload] = await Promise.all([
        api("/api/telegram/status"),
        api("/api/telegram/monitor/status"),
        api("/api/telegram/messages?" + new URLSearchParams({ username: selectedUsername, limit: "50" }).toString()),
        api("/api/telegram/price-changes?" + new URLSearchParams({ username: selectedUsername, limit: "30" }).toString())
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
    } catch (refreshError) {
      setError(refreshError.message || "Не удалось обновить состояние Telegram.");
    }
  }, [selectedUsername]);

  useEffect(() => {
    if (!selectedUsername && suppliers[0]?.username) {
      setSelectedUsername(String(suppliers[0].username).replace(/^@/, "").toLowerCase());
    } else if (selectedUsername && !suppliers.some((supplier) =>
      String(supplier.username || "").replace(/^@/, "").toLowerCase() === selectedUsername
    )) {
      setSelectedUsername(String(suppliers[0]?.username || "").replace(/^@/, "").toLowerCase());
    }
  }, [suppliers, selectedUsername]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (active) await refresh();
    };
    void run();
    const timer = window.setInterval(run, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  const startLogin = async (event) => {
    event.preventDefault();
    if (!apiId.trim() || !apiHash.trim() || !phone.trim()) {
      setError("Заполни API ID, API Hash и номер Telegram.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/telegram/login/start", { apiId: apiId.trim(), apiHash: apiHash.trim(), phone: phone.trim() });
      setStatus(result.status);
      await refresh();
    } catch (loginError) {
      setError(loginError.message || "Не удалось начать вход в Telegram.");
    } finally {
      setBusy(false);
    }
  };

  const submitChallenge = async (event, endpoint, value, clear) => {
    event.preventDefault();
    if (!String(value || "").trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await api(endpoint, value);
      setStatus(result.status);
      clear("");
      await refresh();
    } catch (challengeError) {
      setError(challengeError.message || "Telegram не принял подтверждение.");
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!window.confirm("Отключить Telegram-аккаунт и удалить зашифрованную сессию из приложения?")) return;
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/telegram/disconnect", {});
      setStatus(result.status);
      setMessages([]);
      onToast("Telegram-аккаунт отключён.");
    } catch (disconnectError) {
      setError(disconnectError.message || "Не удалось отключить Telegram.");
    } finally {
      setBusy(false);
    }
  };

  const runMonitor = async () => {
    setBusy(true);
    setError("");
    setLastRun("Опрос поставщиков запущен…");
    try {
      const result = await api("/api/telegram/monitor/run", {});
      const message = "Запрос отправлен: " + result.scanned + ", пропущено по расписанию: " + result.skipped;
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
      await api("/api/telegram/monitor/config", {
        username: supplier.username,
        enabled: value.enabled !== false,
        command: value.command || "/start",
        intervalMinutes: value.intervalMinutes || "15"
      });
      onToast("Параметры опроса @" + supplier.username + " сохранены.");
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
      await api("/api/telegram/send", { username: selectedUsername, text });
      setDraft("");
      await refresh();
    } catch (sendError) {
      setError(sendError.message || "Не удалось отправить команду поставщику.");
    } finally {
      setBusy(false);
    }
  };

  const clickTelegramButton = async (message, rowIndex, buttonIndex, button) => {
    const key = [message.id, rowIndex, buttonIndex].join(":");
    const navigationOnly = /^(?:каталог|товары|ассортимент|категории|цены|прайс|остатки|наличие|назад|главное меню|помощь|products?|catalog|categories|prices?|stock|availability|back|main menu|help)$/i.test(String(button.text || "").trim());
    const risky = !navigationOnly;
    if (risky && !window.confirm(
      "Поставщик предлагает действие «" + button.text + "». Оно может оформить заказ, открыть оплату или изменить баланс. Продолжить вручную?"
    )) return;

    setClickingButton(key);
    setError("");
    try {
      await api("/api/telegram/button", {
        username: message.supplierUsername,
        messageId: message.messageId,
        rowIndex,
        buttonIndex
      });
      await refresh();
    } catch (buttonError) {
      setError(buttonError.message || "Не удалось выполнить кнопку поставщика.");
    } finally {
      setClickingButton("");
    }
  };

  const selectedSupplier = useMemo(
    () => monitorRows.find((supplier) => supplier.username === selectedUsername) || null,
    [monitorRows, selectedUsername]
  );
  const challenge = status.loginStep || "";

  return <div className="telegram-panel">
    <section className="telegram-connect-card">
      <div className="telegram-connect-head">
        <span className="telegram-icon"><Bot size={17} /></span>
        <div>
          <b>Telegram-аккаунт</b>
          <small>{status.connected
            ? (status.accountName || "Личный аккаунт") + (status.accountUsername ? " · @" + status.accountUsername : "")
            : "Подключение обычного аккаунта через MTProto, не через BotFather"}</small>
        </div>
        <span className={"telegram-state " + (status.lastError ? "fault" : status.connected ? "online" : "")}>
          {status.lastError ? "Ошибка" : status.connected ? "Подключён" : status.connecting ? "Вход…" : "Не подключён"}
        </span>
      </div>

      {!status.connected && (!challenge || challenge === "error") && <form className="form telegram-login-form" onSubmit={startLogin}>
        <div className="telegram-login-info">
          <ShieldCheck size={15} />
          <span>API ID и API Hash получаются для твоего Telegram-аккаунта в <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">my.telegram.org/apps</a>. Сессия хранится локально в Windows DPAPI.</span>
        </div>
        <div className="two-fields">
          <label className="field"><span>API ID</span><input value={apiId} onChange={(event) => setApiId(event.target.value)} inputMode="numeric" placeholder="Например, 12345678" /></label>
          <label className="field"><span>API Hash</span><input value={apiHash} onChange={(event) => setApiHash(event.target.value)} autoComplete="off" placeholder="32 символа" /></label>
        </div>
        <label className="field"><span>Номер телефона Telegram</span><input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+79990000000" autoComplete="tel" /></label>
        <div className="form-actions"><button className="primary" type="submit" disabled={busy}>{busy ? <LoaderCircle size={13} /> : <ShieldCheck size={13} />} Подключить аккаунт</button></div>
      </form>}

      {challenge === "code" && <form className="telegram-token-form" onSubmit={(event) => submitChallenge(event, "/api/telegram/login/code", { code }, setCode)}>
        <input autoFocus value={code} onChange={(event) => setCode(event.target.value)} placeholder="Код из Telegram" autoComplete="one-time-code" />
        <button className="primary" disabled={busy}>Подтвердить</button>
      </form>}
      {challenge === "password" && <form className="telegram-token-form" onSubmit={(event) => submitChallenge(event, "/api/telegram/login/password", { password }, setPassword)}>
        <input autoFocus type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Пароль двухэтапной проверки" autoComplete="current-password" />
        <button className="primary" disabled={busy}>Подтвердить</button>
      </form>}
      {challenge === "email" && <form className="telegram-token-form" onSubmit={(event) => submitChallenge(event, "/api/telegram/login/email", { email }, setEmail)}>
        <input autoFocus type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Электронная почта" autoComplete="email" />
        <button className="primary" disabled={busy}>Продолжить</button>
      </form>}
      {challenge === "email_code" && <form className="telegram-token-form" onSubmit={(event) => submitChallenge(event, "/api/telegram/login/email-code", { code: emailCode }, setEmailCode)}>
        <input autoFocus value={emailCode} onChange={(event) => setEmailCode(event.target.value)} placeholder="Код из письма" autoComplete="one-time-code" />
        <button className="primary" disabled={busy}>Подтвердить</button>
      </form>}
      {challenge === "authorizing" && <div className="telegram-connected-actions"><span><LoaderCircle size={13} className="telegram-spin" /> Telegram проверяет данные входа…</span></div>}
      {status.connected && <div className="telegram-connected-actions">
        <span><Check size={13} /> Обычный аккаунт подключён. Сессия зашифрована локально.</span>
        <button type="button" onClick={disconnect} disabled={busy}><Unplug size={13} /> Отключить</button>
      </div>}
      {status.lastError && <div className="telegram-inline-error">{status.lastError}</div>}
    </section>

    <div className="telegram-requirement">
      <AlertCircle size={15} />
      <div><b>Как работает опрос</b><span>Приложение обращается к каждому добавленному Telegram-боту от имени твоего аккаунта, отправляет команду и проходит только явно распознанные кнопки каталога, цен и остатков. Кнопки покупки, оплаты, баланса и пополнения не нажимаются автоматически.</span></div>
    </div>
    <div className="telegram-security-warning">
      <AlertCircle size={14} />
      Telegram может ограничивать аккаунты за автоматизированные действия. Запросы отправляются последовательно с паузой и учитывают FLOOD_WAIT; не ставь слишком частый интервал. Используй аккаунт на свой риск и только для поставщиков, с которыми у тебя есть доступ к переписке.
    </div>

    <section className="telegram-chat-card">
      <div className="telegram-chat-head">
        <div><b>Автоматический мониторинг поставщиков</b><small>Проверка по расписанию и обновление общей таблицы товаров</small></div>
        <button type="button" onClick={() => void refresh()} title="Обновить"><RefreshCw size={13} /></button>
      </div>
      <div className="telegram-monitor-toolbar">
        <div className="telegram-monitor-summary"><Clock3 size={14} /><span>Интервал по умолчанию: 15 минут · Последние ответы обновляют каталог автоматически</span></div>
        <button type="button" className="telegram-monitor-run" onClick={() => void runMonitor()} disabled={!status.connected || busy}>
          {busy ? <LoaderCircle size={13} className="telegram-spin" /> : <RefreshCw size={13} />} Проверить все сейчас
        </button>
      </div>
      {lastRun && <div className="telegram-monitor-result">{lastRun}</div>}
      <div className="telegram-supplier-monitors">
        {!monitorRows.length ? <div className="telegram-empty">Добавь поставщиков в левом списке площадок — они появятся здесь.</div> : monitorRows.map((supplier) => {
          const value = settings[supplier.username] || {
            enabled: supplier.monitorEnabled, command: supplier.monitorCommand || "/start",
            intervalMinutes: String(supplier.monitorIntervalMinutes || 15)
          };
          return <div className="telegram-supplier-monitor" key={supplier.id}>
            <div className="telegram-monitor-title">
              <div><b>{supplier.name}</b><small>@{supplier.username}</small></div>
              <span className={supplier.lastMonitorError ? "fault" : supplier.lastMonitorUpdatedAt ? "updated" : ""}>{supplier.lastMonitorStatus}</span>
            </div>
            <div className="telegram-monitor-fields">
              <label><span>Команда запуска каталога</span><input value={value.command} onChange={(event) => setSettings((current) => ({ ...current, [supplier.username]: { ...value, command: event.target.value } }))} placeholder="/start" /></label>
              <label><span>Интервал, мин.</span><input type="number" min="5" max="1440" value={value.intervalMinutes} onChange={(event) => setSettings((current) => ({ ...current, [supplier.username]: { ...value, intervalMinutes: event.target.value } }))} /></label>
              <label className="telegram-monitor-toggle"><input type="checkbox" checked={value.enabled !== false} onChange={(event) => setSettings((current) => ({ ...current, [supplier.username]: { ...value, enabled: event.target.checked } }))} /><span>Опрос включён</span></label>
              <button type="button" onClick={() => void saveSettings(supplier)} disabled={busy}>Сохранить</button>
              <button type="button" onClick={() => { setSelectedUsername(supplier.username); void api("/api/telegram/monitor/run", { username: supplier.username }).then(() => refresh()).catch((runError) => setError(runError.message)); }} disabled={!status.connected || busy}>Проверить</button>
            </div>
            <div className="telegram-monitor-meta">
              <span>Последний запрос: {formatDate(supplier.lastMonitorRequestedAt)}</span>
              <span>Распознано товаров: {supplier.lastMonitorParsedCount || 0}</span>
            </div>
            {supplier.lastMonitorError && <div className="telegram-inline-error">{supplier.lastMonitorError}</div>}
          </div>;
        })}
      </div>
      <div className="telegram-chat-tools">
        <select value={selectedUsername} onChange={(event) => setSelectedUsername(event.target.value)} aria-label="Поставщик Telegram">
          {monitorRows.map((supplier) => <option value={supplier.username} key={supplier.id}>{supplier.name} · @{supplier.username}</option>)}
        </select>
        <span>{selectedSupplier?.lastMonitorStatus || ""}</span>
      </div>
      <div className="telegram-price-history">
        <div className="telegram-price-history-head"><b>История изменения цен</b><span>{priceChanges.length} изменений</span></div>
        {!priceChanges.length ? <div className="telegram-empty compact">Пока нет зафиксированных изменений цен</div> : priceChanges.slice(0, 10).map((change) => {
          const increased = Number(change.delta) > 0;
          return <div className="telegram-price-change" key={change.id}>
            <div className="telegram-price-change-info">
              <b>{change.offerTitle}</b>
              <small>{formatDate(change.createdAt)}</small>
            </div>
            <div className="telegram-price-change-values">
              <span>{Number(change.oldPrice).toLocaleString("ru-RU")} ₽ → {Number(change.newPrice).toLocaleString("ru-RU")} ₽</span>
              <strong className={increased ? "increase" : "decrease"}>{Number(change.oldPrice) === 0 ? "—" : (increased ? "+" : "") + Number(change.changePercent).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + "%"}</strong>
            </div>
          </div>;
        })}
      </div>
      <div className="telegram-messages">
        {!messages.length ? <div className="telegram-empty">Здесь появятся ответы Telegram-поставщика. Распознанные цены и остатки попадут в общий каталог.</div> : messages.slice(-24).map((message) => {
          const keyboard = message.replyMarkup?.inline_keyboard || message.replyMarkup?.keyboard || [];
          return <div className={"telegram-message " + message.direction} key={message.id}>
            <div className="telegram-message-meta"><span>{message.direction === "outgoing" ? "Запрос → @" + message.supplierUsername : "@" + message.supplierUsername}</span><time>{formatDate(message.createdAt)}</time></div>
            <div className="telegram-message-text">{message.text}</div>
            {!!keyboard.length && <div className="telegram-message-keyboard">
              <small>Кнопки поставщика</small>
              {keyboard.map((row, rowIndex) => <div className="telegram-message-keyboard-row" key={rowIndex}>
                {(Array.isArray(row) ? row : []).map((button, buttonIndex) => {
                  const type = String(button.type || "");
                  const canClick = Boolean(button.hasCallback) || /Callback/i.test(type) || type === "KeyboardButton";
                  const key = [message.id, rowIndex, buttonIndex].join(":");
                  return <button
                    type="button"
                    key={buttonIndex}
                    disabled={!status.connected || !canClick || clickingButton === key || busy}
                    title={!canClick ? "Эту специальную кнопку открой в Telegram" : "Выполнить действие в чате поставщика"}
                    onClick={() => void clickTelegramButton(message, rowIndex, buttonIndex, button)}
                  >
                    {clickingButton === key ? <LoaderCircle size={11} className="telegram-spin" /> : null}
                    {button.text}
                  </button>;
                })}
              </div>)}
            </div>}
          </div>;
        })}
      </div>
      <form className="telegram-compose" onSubmit={sendManual}>
        <input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={4096} placeholder="Дополнительная команда поставщику…" disabled={!status.connected || !selectedUsername} />
        <button type="submit" disabled={!status.connected || !selectedUsername || !draft.trim() || busy} title="Отправить"><Send size={14} /></button>
      </form>
    </section>
    {error && <div className="telegram-error">{error}<button type="button" onClick={() => setError("")}>×</button></div>}
    <div className="telegram-footnote">Данные с явной ценой в ₽ и распознанным названием автоматически создают или обновляют товар. Неизвестный формат ответа сохраняется в истории, но не подменяет цену или остаток догадкой.</div>
  </div>;
}
