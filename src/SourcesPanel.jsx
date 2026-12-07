import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, Clock3, FileUp, Globe2, LoaderCircle, Plus, RefreshCw, Trash2 } from "lucide-react";

const SOURCE_TYPES = [
  { value: "website", label: "Сайт магазина", hint: "Публичная страница каталога" },
  { value: "telegram-channel", label: "Публичный Telegram-канал", hint: "Лента https://t.me/s/username" },
  { value: "rss", label: "RSS / Atom", hint: "Публичная XML-лента" },
  { value: "json", label: "JSON API", hint: "Публичный JSON без авторизации" }
];

const normalized = (value) => String(value || "").trim().toLowerCase();
const field = (row, keys) => {
  for (const key of keys) {
    const found = Object.entries(row || {}).find(([name]) => normalized(name) === normalized(key));
    if (found && found[1] !== undefined && found[1] !== null && found[1] !== "") return found[1];
  }
  return null;
};

function parsePrice(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  let text = String(value ?? "").replace(/[^\d,.\-]/g, "");
  if (!text || text.includes("-")) return null;
  if (text.includes(",") && text.includes(".")) {
    text = text.lastIndexOf(",") > text.lastIndexOf(".")
      ? text.replace(/\./g, "").replace(",", ".")
      : text.replace(/,/g, "");
  } else {
    text = text.replace(",", ".");
  }
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function parseStock(value) {
  if (value === null || value === undefined || value === "") return null;
  const numericText = String(value).replace(",", ".").replace(/[^\d.]/g, "");
  const number = numericText ? Number(numericText) : null;
  if (number !== null && Number.isFinite(number) && number >= 0) return number;
  const text = normalized(value);
  if (/^(нет|0|out of stock|sold out|unavailable)$/.test(text)) return 0;
  if (/^(да|есть|в наличии|in stock|available)$/.test(text)) return 1;
  return null;
}

function parseCsv(text) {
  const firstLine = String(text).split(/\r?\n/, 1)[0] || "";
  const delimiter = ([";", "\t", ","].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length))[0];
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const input = String(text).replace(/^\uFEFF/, "");
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (character === '"') {
      if (quoted && input[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === delimiter && !quoted) {
      row.push(cell.trim()); cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell.trim()); cell = "";
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else {
      cell += character;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) throw new Error("CSV должен содержать строку заголовков и хотя бы один товар.");

  const headers = rows[0].map((value) => normalized(value));
  const titleIndex = headers.findIndex((value) => ["title", "name", "product", "product_name", "название", "товар"].includes(value));
  const priceIndex = headers.findIndex((value) => ["price", "cost", "цена", "стоимость"].includes(value));
  const stockIndex = headers.findIndex((value) => ["stock", "quantity", "qty", "остаток", "количество", "наличие"].includes(value));
  if (titleIndex < 0 || priceIndex < 0) throw new Error("В CSV нужны столбцы «название» и «цена» (title/name и price).");

  return rows.slice(1).map((cells) => ({
    title: String(cells[titleIndex] || "").trim(),
    price: parsePrice(cells[priceIndex]),
    stock: stockIndex < 0 ? null : parseStock(cells[stockIndex])
  })).filter((item) => item.title && item.price !== null);
}

function collectJsonRows(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectJsonRows(item, depth + 1));
  if (typeof value !== "object") return [];
  const title = field(value, ["title", "name", "product", "product_name", "название", "товар"]);
  const price = parsePrice(field(value, ["price", "cost", "цена", "стоимость"]));
  if (title && price !== null) {
    return [{
      title: String(title).trim(),
      price,
      stock: parseStock(field(value, ["stock", "quantity", "qty", "остаток", "количество", "наличие"]))
    }];
  }
  return Object.values(value).filter((entry) => entry && typeof entry === "object")
    .flatMap((entry) => collectJsonRows(entry, depth + 1));
}

function formatDate(value) {
  if (!value) return "Ещё не проверялся";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Дата неизвестна" : date.toLocaleString("ru-RU");
}

async function parseImportFile(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error("Файл больше 5 МБ.");
  const text = await file.text();
  let products;
  if (file.name.toLowerCase().endsWith(".json")) {
    let payload;
    try { payload = JSON.parse(text); } catch { throw new Error("Файл JSON повреждён."); }
    products = collectJsonRows(payload.products ?? payload.items ?? payload.data ?? payload);
  } else {
    products = parseCsv(text);
  }
  if (!products.length) throw new Error("В файле не найдены строки с названием и ценой.");
  if (products.length > 5000) throw new Error("В одном файле разрешено не более 5000 товаров.");
  return products.slice(0, 5000);
}

export default function SourcesPanel({
  suppliers = [],
  onSaveSources = () => {},
  onImportProducts = () => {},
  onRefreshDatabase = async () => {}
}) {
  const [supplierId, setSupplierId] = useState(suppliers[0]?.id || "");
  const [type, setType] = useState("website");
  const [url, setUrl] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState("15");
  const [busyId, setBusyId] = useState("");
  const [message, setMessage] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [intervalDrafts, setIntervalDrafts] = useState({});
  const [priceChanges, setPriceChanges] = useState([]);
  const fileRef = useRef(null);

  const selectedSupplier = useMemo(
    () => suppliers.find((supplier) => supplier.id === supplierId) || suppliers[0] || null,
    [suppliers, supplierId]
  );
  const sources = Array.isArray(selectedSupplier?.sources) ? selectedSupplier.sources : [];

  useEffect(() => {
    let active = true;
    const loadHistory = async () => {
      if (!selectedSupplier?.id) {
        setPriceChanges([]);
        return;
      }
      try {
        const response = await fetch("/api/sources/price-changes?" + new URLSearchParams({ supplierId: selectedSupplier.id, limit: "30" }));
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(payload?.error || "Не удалось загрузить историю цен.");
        if (active) setPriceChanges(Array.isArray(payload.changes) ? payload.changes : []);
      } catch {
        if (active) setPriceChanges([]);
      }
    };
    void loadHistory();
    const timer = window.setInterval(loadHistory, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedSupplier?.id]);

  const saveSources = (nextSources) => {
    if (selectedSupplier) onSaveSources(selectedSupplier.id, nextSources);
  };

  const addSource = (event) => {
    event.preventDefault();
    const cleanUrl = url.trim();
    const interval = Number(intervalMinutes);
    if (!selectedSupplier) return setMessage("Сначала добавь поставщика.");
    if (!/^https?:\/\//i.test(cleanUrl)) return setMessage("Источник должен начинаться с http:// или https://.");
    if (!Number.isSafeInteger(interval) || interval < 5 || interval > 1440) return setMessage("Интервал должен быть от 5 до 1440 минут.");
    if (sources.some((source) => source.url === cleanUrl && source.type === type)) return setMessage("Такой источник уже добавлен.");
    saveSources([...sources, {
      id: "source-" + crypto.randomUUID(),
      type,
      url: cleanUrl,
      enabled: true,
      intervalMinutes: interval,
      lastStatus: "Ожидает первой проверки",
      lastError: ""
    }]);
    setUrl("");
    setMessage("Источник добавлен. Запусти первую проверку кнопкой справа.");
  };

  const scanSource = async (source) => {
    if (!selectedSupplier) return;
    setBusyId(source.id);
    setMessage("");
    try {
      const response = await fetch("/api/sources/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ supplierId: selectedSupplier.id, sourceId: source.id })
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.error || "Не удалось проверить источник.");
      const result = payload.results?.find((item) => item.sourceId === source.id);
      if (result?.ok) {
        setMessage("Проверка завершена. Найдено: " + result.products + ", обновлено: " + result.updated + ".");
      } else {
        throw new Error(result?.error || "Источник не ответил.");
      }
      await onRefreshDatabase();
      const historyResponse = await fetch("/api/sources/price-changes?" + new URLSearchParams({ supplierId: selectedSupplier.id, limit: "30" }));
      const historyPayload = await historyResponse.json().catch(() => null);
      if (historyResponse.ok) setPriceChanges(Array.isArray(historyPayload?.changes) ? historyPayload.changes : []);
    } catch (error) {
      setMessage(error?.message || "Ошибка проверки источника.");
    } finally {
      setBusyId("");
    }
  };

  const toggleSource = (source) => {
    saveSources(sources.map((item) => item.id === source.id ? { ...item, enabled: item.enabled === false } : item));
  };

  const removeSource = (source) => {
    if (!window.confirm("Удалить источник " + source.url + "? Уже найденные товары останутся в каталоге.")) return;
    saveSources(sources.filter((item) => item.id !== source.id));
  };

  const updateInterval = (source) => {
    const raw = intervalDrafts[source.id] ?? String(source.intervalMinutes || 15);
    const interval = Number(raw);
    if (!Number.isSafeInteger(interval) || interval < 5 || interval > 1440) {
      setIntervalDrafts((current) => ({ ...current, [source.id]: String(source.intervalMinutes || 15) }));
      setMessage("Интервал должен быть целым числом от 5 до 1440 минут.");
      return;
    }
    saveSources(sources.map((item) => item.id === source.id ? { ...item, intervalMinutes: interval } : item));
    setIntervalDrafts((current) => ({ ...current, [source.id]: String(interval) }));
  };

  const importFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file || !selectedSupplier) return;
    setImportBusy(true);
    setMessage("");
    try {
      const products = await parseImportFile(file);
      onImportProducts(selectedSupplier.id, products, file.name);
      setMessage("Импортировано товаров: " + products.length + ".");
    } catch (error) {
      setMessage(error?.message || "Не удалось импортировать прайс.");
    } finally {
      setImportBusy(false);
      event.target.value = "";
    }
  };

  return <div className="sources-panel">
    <div className="sources-intro">
      <Globe2 size={17} />
      <div><b>Пассивный мониторинг без команд Telegram</b><span>Добавляй публичные страницы, каналы, RSS и JSON API. Приложение само проверяет их по расписанию и обновляет каталог, когда удаётся достоверно распознать цену.</span></div>
    </div>

    <div className="sources-toolbar">
      <label><span>Поставщик</span><select value={selectedSupplier?.id || ""} onChange={(event) => setSupplierId(event.target.value)} disabled={!suppliers.length}>
        {!suppliers.length ? <option value="">Нет поставщиков</option> : suppliers.map((supplier) => <option value={supplier.id} key={supplier.id}>{supplier.name}</option>)}
      </select></label>
      <button type="button" onClick={() => fileRef.current?.click()} disabled={!selectedSupplier || importBusy}>
        {importBusy ? <LoaderCircle size={13} className="telegram-spin" /> : <FileUp size={13} />} Импорт CSV / JSON
      </button>
      <input ref={fileRef} type="file" accept=".csv,.json,text/csv,application/json" hidden onChange={importFile} />
    </div>

    <form className="sources-add-form" onSubmit={addSource}>
      <label><span>Тип источника</span><select value={type} onChange={(event) => setType(event.target.value)}>
        {SOURCE_TYPES.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
      </select></label>
      <label className="sources-url-field"><span>Адрес источника</span><input value={url} onChange={(event) => setUrl(event.target.value)} placeholder={type === "telegram-channel" ? "https://t.me/s/channel_name" : "https://example.com/catalog"} /></label>
      <label className="sources-interval-field"><span>Интервал, мин.</span><input type="number" min="5" max="1440" step="1" value={intervalMinutes} onChange={(event) => setIntervalMinutes(event.target.value)} /></label>
      <button type="submit" className="sources-add-button" disabled={!selectedSupplier}><Plus size={13} /> Добавить</button>
    </form>

    {sources.length ? <div className="sources-list">
      <div className="sources-list-head"><b>Подключённые источники</b><span>{sources.length}</span></div>
      {sources.map((source) => {
        const label = SOURCE_TYPES.find((option) => option.value === source.type)?.label || source.type;
        const isBusy = busyId === source.id;
        return <article className="source-row" key={source.id}>
          <div className="source-row-main">
            <div className="source-row-title"><b>{label}</b><span className={source.lastError ? "fault" : source.lastCheckedAt ? "updated" : ""}>{source.lastStatus || "Ожидает проверки"}</span></div>
            <a href={source.url} target="_blank" rel="noreferrer">{source.url}</a>
            <small><Clock3 size={11} /> Последняя проверка: {formatDate(source.lastCheckedAt)} · Интервал: {source.intervalMinutes || 15} мин.</small>
            {source.lastError && <p className="source-error">{source.lastError}</p>}
          </div>
          <div className="source-row-actions">
            <label className="source-enabled"><input type="checkbox" checked={source.enabled !== false} onChange={() => toggleSource(source)} /><span>Активен</span></label>
            <label className="source-interval"><input type="number" min="5" max="1440" step="1" value={intervalDrafts[source.id] ?? String(source.intervalMinutes || 15)} onChange={(event) => setIntervalDrafts((current) => ({ ...current, [source.id]: event.target.value }))} onBlur={() => updateInterval(source)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); updateInterval(source); } }} aria-label="Интервал проверки в минутах" /> мин.</label>
            <button type="button" onClick={() => void scanSource(source)} disabled={Boolean(busyId)} title="Проверить сейчас">
              {isBusy ? <LoaderCircle size={12} className="telegram-spin" /> : <RefreshCw size={12} />} Проверить
            </button>
            <button type="button" className="source-remove" onClick={() => removeSource(source)} title="Удалить источник"><Trash2 size={12} /></button>
          </div>
        </article>;
      })}
    </div> : <div className="sources-empty"><Globe2 size={21} /><b>Источники ещё не добавлены</b><span>Добавь публичный адрес или загрузи прайс CSV/JSON.</span></div>}

    {!!priceChanges.length && <div className="sources-list sources-price-history">
      <div className="sources-list-head"><b>История изменения цен</b><span>{priceChanges.length}</span></div>
      {priceChanges.slice(0, 20).map((change) => {
        const increased = Number(change.delta) > 0;
        return <div className="sources-price-change" key={change.id}>
          <div><b>{change.offerTitle}</b><small>{formatDate(change.createdAt)}</small></div>
          <div><span>{Number(change.oldPrice).toLocaleString("ru-RU")} ₽ → {Number(change.newPrice).toLocaleString("ru-RU")} ₽</span>
            <strong className={increased ? "increase" : "decrease"}>{Number(change.oldPrice) === 0 ? "—" : (increased ? "+" : "") + Number(change.changePercent).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + "%"}</strong>
          </div>
        </div>;
      })}
    </div>}
    {message && <div className="sources-message"><AlertCircle size={13} />{message}</div>}
    <div className="sources-footnote">Важно: мониторинг не отправляет сообщения поставщикам и не требует их настройки. Закрытые каталоги, страницы с обязательным входом, антибот-защита и JavaScript-каталоги могут не отдавать товары. Отсутствующий остаток остаётся неизвестным, а не превращается в «0».</div>
  </div>;
}
