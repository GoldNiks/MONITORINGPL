import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeLegacyDatabase, validateDatabase } from "../shared/database-schema.js";
import { mergeDatabaseSnapshots } from "../shared/database-merge.js";
import TelegramPanel from "./TelegramPanel.jsx";\nimport SourcesPanel from "./SourcesPanel.jsx";
import {
  AlertCircle, ArrowDown, ArrowUp, Bot, Check, ChevronDown, Download,
  ExternalLink, FileJson, Filter, Globe2, KeyRound, Layers3, MoreHorizontal,
  Package, Pencil, Plus, RefreshCw, Search, SearchX, Settings2, ShoppingCart,
  SlidersHorizontal, Store, Trash2, Upload, Wallet, X, Zap
} from "lucide-react";

const STORAGE_KEY = "supplier-market-hub:v1";

const SAMPLE = {
  sampleData: false,
  suppliers: [
    {
      id: "sandromania",
      name: "Sandromania",
      username: "sandromania_bot",
      balance: 0,
      apiEnabled: false,
      connectionStatus: "documentation_required"
    }
  ],
  offers: [],
  purchases: []
};

function readLocalBackup() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { database: SAMPLE, pending: false, available: false };
    const value = JSON.parse(raw);
    const backup = value?.format === "AI_SHOP_HUB_LOCAL_BACKUP_V2"
      ? { database: value.database, pending: value.pending === true, revision: value.revision }
      : { database: value, pending: false };
    const database = normalizeLegacyDatabase(backup.database);
    const validationError = validateDatabase(database);
    if (validationError) throw new Error(validationError);
    return { ...backup, database, available: true };
  } catch (error) {
    console.error("Could not read local catalog backup", error);
    return { database: SAMPLE, pending: false, available: false };
  }
}

const money = (v) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(Number(v) || 0) + " ₽";
const hasPurchasableStock = (offer) => Number(offer.stock) >= Number(offer.minOrder || 1);

function Modal({ title, note, onClose, children, wide = false }) {
  return <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
    <section className={"modal " + (wide ? "wide" : "")}>
      <header className="modal-head"><div><h2>{title}</h2>{note && <p>{note}</p>}</div><button className="icon-btn" onClick={onClose}><X size={17} /></button></header>
      {children}
    </section>
  </div>;
}

function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export default function App() {
  const [localBackup] = useState(readLocalBackup);
  const [db, setDb] = useState(() => localBackup.database);
  const [saved, setSaved] = useState(false);
  const [databaseReady, setDatabaseReady] = useState(false);
  const [canWriteDatabase, setCanWriteDatabase] = useState(false);
  const [databaseMode, setDatabaseMode] = useState("Подключаем базу данных");
  const [activeSupplier, setActiveSupplier] = useState("all");
  const [activeCategory, setActiveCategory] = useState("Все");
  const [activeId, setActiveId] = useState(null);
  const [query, setQuery] = useState("");
  const [onlyStock, setOnlyStock] = useState(true);
  const [onlyApi, setOnlyApi] = useState(false);
  const [ascending, setAscending] = useState(true);
  const [modal, setModal] = useState("");
  const [editId, setEditId] = useState(null);
  const [toast, setToast] = useState("");
  const [supplierForm, setSupplierForm] = useState({ name: "", username: "", balance: "0", apiEnabled: false });
  const [offerForm, setOfferForm] = useState({ supplierId: "", title: "", category: "ChatGPT & Codex", subtitle: "", price: "", stock: "", minOrder: "1", maxOrder: "100", kind: "Standard", description: "", apiAvailable: false, manualPriceOverride: false, manualStockOverride: false });
  const [quantity, setQuantity] = useState("1");
  const [memo, setMemo] = useState("");
  const [collapsed, setCollapsed] = useState({});
  const hasLocalChanges = useMemo(() => JSON.stringify(db) !== JSON.stringify(SAMPLE), [db]);
  const fileRef = useRef(null);
  const searchRef = useRef(null);
  const saveQueueRef = useRef(Promise.resolve());
  const backendUpdatedAtRef = useRef("");
  const backendDatabaseRef = useRef(null);
  const latestDatabaseRef = useRef(db);
  latestDatabaseRef.current = db;

  useEffect(() => {
    let active = true;
    fetch("/api/database")
      .then((response) => {
        if (!response.ok) throw new Error("Backend is unavailable");
        return response.json();
      })
      .then((payload) => {
        const database = normalizeLegacyDatabase(payload.database);
        const validationError = validateDatabase(database);
        if (validationError) throw new Error("Сохранённая база повреждена: " + validationError);
        if (active) {
          backendUpdatedAtRef.current = payload.updatedAt || "";
          backendDatabaseRef.current = database;
          // A pending local snapshot means the previous save did not receive confirmation.
          // Restore it instead of silently overwriting it with an older SQLite snapshot.
          setDb(localBackup.pending ? localBackup.database : database);
          setDatabaseMode(localBackup.pending ? "Восстановление локальной копии" : "SQLite");
          setCanWriteDatabase(true);
        }
      })
      .catch((error) => {
        console.warn("SQLite backend unavailable; browser storage fallback:", error);
        if (active) {
          setDatabaseMode("Резерв браузера");
          setCanWriteDatabase(Boolean(localBackup.available));
          if (localBackup.available) setDb(localBackup.database);
        }
      })
      .finally(() => {
        if (active) setDatabaseReady(true);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!databaseReady) return;
    // Do not turn the initial demo state into a pending backup when SQLite failed to load.
    if (!canWriteDatabase && !localBackup.available && !hasLocalChanges) return;
    setSaved(false);
    setDatabaseMode("Сохранение...");
    const revision = crypto.randomUUID();
    const backup = {
      format: "AI_SHOP_HUB_LOCAL_BACKUP_V2",
      revision,
      pending: true,
      savedAt: new Date().toISOString(),
      database: db
    };

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(backup));
    } catch (error) {
      console.error("Browser backup failed", error);
    }

    let active = true;
    if (!canWriteDatabase) {
      setDatabaseMode("Локальная копия · ожидает подключения SQLite");
      return () => { active = false; };
    }

    const timer = window.setTimeout(() => {
      // Serialize writes so an older snapshot cannot finish after and overwrite a newer one.
      const task = saveQueueRef.current.catch(() => {}).then(async () => {
        const snapshot = latestDatabaseRef.current;
        const baseUpdatedAt = backendUpdatedAtRef.current;
        const response = await fetch("/api/database", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ database: snapshot, baseUpdatedAt })
        });
        const body = await response.json().catch(() => null);
        if (response.status === 409 && body?.database && body?.updatedAt) {
          const remote = normalizeLegacyDatabase(body.database);
          const base = backendDatabaseRef.current || remote;
          const merged = mergeDatabaseSnapshots(base, snapshot, remote);
          backendDatabaseRef.current = remote;
          backendUpdatedAtRef.current = body.updatedAt;
          latestDatabaseRef.current = merged;
          setDb(merged);
          throw new Error("CONFLICT_RESOLVED");
        }
        if (!response.ok) {
          throw new Error(body?.error || "SQLite save failed");
        }
        return { ...body, snapshot };
      });
      saveQueueRef.current = task.catch(() => {});

      task
        .then((payload) => {
          if (!active) return;
          backendUpdatedAtRef.current = payload.updatedAt || backendUpdatedAtRef.current;
          backendDatabaseRef.current = payload.snapshot;
          try {
            const current = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
            if (current?.revision === revision) {
              localStorage.setItem(STORAGE_KEY, JSON.stringify({
                ...current,
                pending: false,
                syncedAt: payload.updatedAt || new Date().toISOString()
              }));
            }
          } catch (error) {
            console.error("Could not mark local backup as synchronized", error);
          }
          setSaved(true);
          setDatabaseMode("SQLite");
        })
        .catch((error) => {
          if (error?.message !== "CONFLICT_RESOLVED") console.error("SQLite backend save failed:", error);
          if (active) {
            setSaved(false);
            setDatabaseMode("Резерв браузера · ожидает синхронизации");
          }
        });
    }, 120);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [db, databaseReady, canWriteDatabase]);

  useEffect(() => {
    if (!databaseReady || !canWriteDatabase) return;
    let active = true;
    const syncCatalog = async () => {
      if (!active || !saved) return;
      const localSnapshot = latestDatabaseRef.current;
      try {
        const response = await fetch("/api/database");
        if (!response.ok) return;
        const payload = await response.json();
        if (!active || latestDatabaseRef.current !== localSnapshot) return;
        if (!payload?.updatedAt || payload.updatedAt === backendUpdatedAtRef.current) return;
        const nextDatabase = normalizeLegacyDatabase(payload.database);
        if (validateDatabase(nextDatabase)) return;
        backendUpdatedAtRef.current = payload.updatedAt;
        backendDatabaseRef.current = nextDatabase;
        setDb(nextDatabase);
      } catch (error) {
        console.warn("Could not sync Telegram catalog updates:", error);
      }
    };
    const timer = window.setInterval(syncCatalog, 2200);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [databaseReady, canWriteDatabase, saved]);

  useEffect(() => {
    const keyHandler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === "Escape") setModal("");
    };
    window.addEventListener("keydown", keyHandler);
    return () => window.removeEventListener("keydown", keyHandler);
  }, []);

  const toastMsg = (message) => {
    setToast(message);
    window.clearTimeout(window.__hubToast);
    window.__hubToast = window.setTimeout(() => setToast(""), 3200);
  };

  const suppliersById = useMemo(() => new Map(db.suppliers.map((s) => [s.id, s])), [db.suppliers]);
  const chosen = db.offers.find((o) => o.id === activeId) || null;
  const chosenSupplier = chosen ? suppliersById.get(chosen.supplierId) : null;

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    return db.offers.filter((o) => {
      const shop = suppliersById.get(o.supplierId);
      const searchOk = !text || [o.title, o.category, o.subtitle, o.kind, shop?.name, shop?.username].filter(Boolean).join(" ").toLowerCase().includes(text);
      const supplierOk = activeSupplier === "all" || o.supplierId === activeSupplier;
      const categoryOk = activeCategory === "Все" || o.category === activeCategory;
      const stockUnknown = ["unknown", "price_only"].includes(o.stockStatus);\n      const stockOk = !onlyStock || hasPurchasableStock(o) || stockUnknown;
      const apiOk = !onlyApi || (o.apiAvailable && shop?.apiEnabled);
      return searchOk && supplierOk && categoryOk && stockOk && apiOk;
    }).sort((a, b) => ascending ? Number(a.price) - Number(b.price) : Number(b.price) - Number(a.price));
  }, [db.offers, suppliersById, query, activeSupplier, activeCategory, onlyStock, onlyApi, ascending]);

  const counts = useMemo(() => {
    const result = Object.create(null);
    db.offers.forEach((o) => { result[o.category] = (result[o.category] || 0) + 1; });
    return result;
  }, [db.offers]);

  const grouped = useMemo(() => {
    const result = Object.create(null);
    filtered.forEach((o) => { (result[o.category] ||= []).push(o); });
    return Object.entries(result);
  }, [filtered]);

  const offerCounts = useMemo(() => {
    const result = Object.create(null);
    db.offers.forEach((o) => { result[o.supplierId] = (result[o.supplierId] || 0) + 1; });
    return result;
  }, [db.offers]);

  const wallet = db.suppliers.reduce((sum, s) => sum + (Number(s.balance) || 0), 0);
  const inStock = db.offers.filter(hasPurchasableStock).length;
  const hasDemo = db.suppliers.some((s) => s.demo) || db.offers.some((o) => o.demo);

  const clearFilters = () => { setActiveSupplier("all"); setActiveCategory("Все"); setQuery(""); setOnlyStock(false); setOnlyApi(false); };
  const clearSamples = () => {
    if (!window.confirm("Удалить все примерные товары и площадки?")) return;
    const demoSupplierIds = new Set(db.suppliers.filter((supplier) => supplier.demo).map((supplier) => supplier.id));
    setDb({
      sampleData: false,
      suppliers: db.suppliers.filter((supplier) => !supplier.demo),
      offers: db.offers.filter((offer) => !offer.demo && !demoSupplierIds.has(offer.supplierId)),
      purchases: db.purchases
    });
    setActiveSupplier("all"); setActiveCategory("Все"); setActiveId(null);
    toastMsg("Демо-каталог очищен.");
  };

  const saveSupplier = (e) => {
    e.preventDefault();
    const name = supplierForm.name.trim();
    const username = supplierForm.username.trim().replace(/^@/, "");
    if (!name) return toastMsg("Укажи название поставщика.");
    if (name.length > 200) return toastMsg("Название площадки не должно превышать 200 символов.");
    if (username && !/^[a-zA-Z0-9_]{5,32}$/.test(username)) return toastMsg("Telegram username должен содержать 5–32 символа: латиница, цифры и _.");
    if (username && db.suppliers.some((supplier) => supplier.id !== editId && supplier.username === username)) return toastMsg("Поставщик с таким Telegram username уже добавлен.");
    const balance = Number(supplierForm.balance);
    if (!Number.isFinite(balance) || balance < 0) return toastMsg("Баланс должен быть неотрицательным числом.");
    const id = editId || "shop-" + crypto.randomUUID();
    const existing = editId ? db.suppliers.find((supplier) => supplier.id === editId) : null;
    const item = { ...existing, id, name, username, balance, apiEnabled: Boolean(supplierForm.apiEnabled) };
    setDb((d) => ({ ...d, sampleData: false, suppliers: editId ? d.suppliers.map((s) => s.id === editId ? item : s) : [...d.suppliers, item] }));
    setActiveSupplier(id); setModal(""); setEditId(null);
    toastMsg("Площадка сохранена в базе данных.");
  };

  const deleteSupplier = (supplier) => {
    if (!window.confirm("Удалить " + supplier.name + " и все его товары?")) return false;
    const offers = db.offers.filter((o) => o.supplierId !== supplier.id);
    setDb((d) => ({ ...d, sampleData: false, suppliers: d.suppliers.filter((s) => s.id !== supplier.id), offers }));
    if (activeSupplier === supplier.id) setActiveSupplier("all");
    if (chosen?.supplierId === supplier.id) setActiveId(offers[0]?.id || null);
    toastMsg("Площадка удалена.");
    return true;
  };

  const openSupplier = (supplier) => {
    setEditId(supplier.id);
    setSupplierForm({ name: supplier.name, username: supplier.username || "", balance: String(supplier.balance || 0), apiEnabled: Boolean(supplier.apiEnabled) });
    setModal("supplier");
  };

  const openOffer = (offer = null) => {
    if (!db.suppliers.length) { toastMsg("Сначала добавь поставщика."); setModal("supplier"); setEditId(null); return; }
    setEditId(offer?.id || null);
    setOfferForm(offer ? {
      supplierId: offer.supplierId, title: offer.title, category: offer.category, subtitle: offer.subtitle || "",
      price: String(offer.price), stock: String(offer.stock), minOrder: String(offer.minOrder || 1),
      maxOrder: String(offer.maxOrder || 100), kind: offer.kind || "Standard", description: offer.description || "",
      apiAvailable: Boolean(offer.apiAvailable),
      manualPriceOverride: Boolean(offer.manualPriceOverride),
      manualStockOverride: Boolean(offer.manualStockOverride)
    } : {
      supplierId: activeSupplier !== "all" ? activeSupplier : db.suppliers[0].id, title: "", category: "ChatGPT & Codex",
      subtitle: "", price: "", stock: "", minOrder: "1", maxOrder: "100", kind: "Standard", description: "", apiAvailable: false,
      manualPriceOverride: false, manualStockOverride: false
    });
    setModal("offer");
  };

  const saveOffer = (e) => {
    e.preventDefault();
    const price = Number(String(offerForm.price).replace(",", "."));
    const stock = Number(offerForm.stock);
    const minOrder = Number(offerForm.minOrder);
    const maxOrder = Number(offerForm.maxOrder);
    if (!offerForm.title.trim()) return toastMsg("Укажи название товара.");
    if (String(offerForm.price).trim() === "" || String(offerForm.stock).trim() === "") return toastMsg("Укажи цену и остаток товара.");
    if (offerForm.title.trim().length > 300 || offerForm.subtitle.trim().length > 300 || offerForm.kind.trim().length > 300 || offerForm.description.trim().length > 10000) return toastMsg("Проверь длину названия, подписи, типа выдачи и описания.");
    if (!Number.isFinite(price) || price < 0 || !Number.isFinite(stock) || stock < 0) return toastMsg("Цена должна быть неотрицательной, а остаток — конечным неотрицательным числом.");
    if (!Number.isSafeInteger(minOrder) || minOrder < 1 || !Number.isSafeInteger(maxOrder) || maxOrder < minOrder) return toastMsg("Проверь минимальный и максимальный размер заказа.");
    if (!suppliersById.has(offerForm.supplierId)) return toastMsg("Выбери поставщика.");
    const id = editId || "item-" + crypto.randomUUID();
    const existing = editId ? db.offers.find((offer) => offer.id === editId) : null;
    const item = {
      ...existing,
      ...offerForm,
      id,
      title: offerForm.title.trim(),
      subtitle: offerForm.subtitle.trim(),
      price,
      stock,
      minOrder,
      maxOrder,
      description: offerForm.description.trim(),
      apiAvailable: Boolean(offerForm.apiAvailable),
      manualPriceOverride: Boolean(offerForm.manualPriceOverride),
      manualStockOverride: Boolean(offerForm.manualStockOverride),
      stockStatus: offerForm.manualStockOverride
        ? "manual_override"
        : existing?.manualStockOverride
          ? "unknown"
          : existing?.stockStatus
    };
    setDb((d) => ({ ...d, sampleData: false, offers: editId ? d.offers.map((o) => o.id === editId ? item : o) : [...d.offers, item] }));
    setActiveId(id); setActiveSupplier("all"); setActiveCategory("Все"); setModal(""); setEditId(null);
    toastMsg("Предложение сохранено.");
  };

  const deleteOffer = (offer) => {
    if (!window.confirm("Удалить товар " + offer.title + "?")) return;
    const rest = db.offers.filter((o) => o.id !== offer.id);
    setDb((d) => ({ ...d, sampleData: false, offers: rest }));
    setActiveId(rest[0]?.id || null);
    toastMsg("Товар удалён.");
  };

  const makePurchase = (e) => {
    e.preventDefault();
    if (!chosen || !chosenSupplier) return;
    const qty = Number(quantity);
    const minOrder = Number(chosen.minOrder || 1);
    const maxOrder = Number(chosen.maxOrder || 100);
    const stock = Number(chosen.stock);
    if (!Number.isSafeInteger(qty) || qty < minOrder || qty > maxOrder || qty > stock) {
      return toastMsg("Количество должно быть целым числом от " + minOrder + " до " + Math.min(maxOrder, stock) + ".");
    }
    if (memo.length > 5000) return toastMsg("Комментарий не должен превышать 5000 символов.");
    const unitPrice = Number(chosen.price);
    const total = qty * unitPrice;
    if (!Number.isFinite(total)) return toastMsg("Не удалось рассчитать сумму заявки.");
    const order = {
      id: "REQ-" + crypto.randomUUID(), offerId: chosen.id, title: chosen.title,
      supplier: chosenSupplier.name, username: chosenSupplier.username, quantity: qty,
      unitPrice, total, memo,
      status: "Локальная заявка · не отправлена", createdAt: new Date().toISOString()
    };
    setDb((d) => ({ ...d, purchases: [order, ...d.purchases] }));
    setModal(""); toastMsg("Заявка сохранена. Поставщику ничего не отправлено.");
  };

  const exportData = () => {
    const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), ...db }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "supplier-hub-backup.json"; document.body.appendChild(a); a.click(); a.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastMsg("Резервная копия выгружена.");
  };

  const importData = async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    if (!window.confirm("Импорт заменит текущие площадки, товары и заявки. Продолжить?")) { e.target.value = ""; return; }
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error("Файл резервной копии больше 32 МБ.");
      const raw = JSON.parse(await file.text());
      const next = normalizeLegacyDatabase(raw?.database || raw);
      const validationError = validateDatabase(next);
      if (validationError) throw new Error(validationError);
      setCanWriteDatabase(true);
      setDatabaseMode("Восстановление из резервной копии");
      setDb({ sampleData: false, suppliers: next.suppliers, offers: next.offers, purchases: next.purchases });
      setActiveId(next.offers[0]?.id || null); setActiveSupplier("all"); setActiveCategory("Все");
      toastMsg("Резервная копия проверена. Восстанавливаем основную базу SQLite...");
    } catch (error) { toastMsg(error.message || "Не удалось импортировать файл."); }
    finally { e.target.value = ""; }
  };

  return <div className="app" data-database-ready={databaseReady ? "true" : "false"}>
    <header className="top-header">
      <div className="brand"><div className="brand-icon"><Layers3 size={18} /></div><div><strong>AI Shop Hub</strong><small>SUPPLIER CATALOG</small></div></div>
      <div className="global-search"><Search size={15} /><input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Поиск по каталогу (RU/EN, cloud, 7d, Ultra)..." /><kbd>Ctrl+K</kbd></div>
      <div className="top-actions">
        <span className="currency-pill">₽</span>
        <button onClick={() => setModal("sources")}><Globe2 size={13} /> Источники</button>\n        <button onClick={() => setModal("tools")}><Settings2 size={13} /> Инструменты</button>
        <button onClick={() => setModal("receipts")}><FileJson size={13} /> Заявки <small>{db.purchases.length}</small></button>
        <button onClick={() => setModal("keys")}><KeyRound size={13} /> Ключи</button>
        <button onClick={() => fetch("/api/health").then((r) => { if (!r.ok) throw new Error(); return r.json(); }).then(() => { setCanWriteDatabase(true); setDatabaseMode("SQLite"); toastMsg("SQLite доступна. Локальная копия будет синхронизирована."); }).catch(() => toastMsg("Локальный сервер базы недоступен."))}><RefreshCw size={13} /> Проверить БД</button>
      </div>
    </header>

    <div className="category-toolbar">
      <div className="category-scroll">
        <button className={"category-chip " + (activeCategory === "Все" ? "active" : "")} onClick={() => { setActiveCategory("Все"); setActiveSupplier("all"); }}>Все <small>{db.offers.length}</small></button>
        {Object.entries(counts).map(([name, count]) => <button key={name} className={"category-chip " + (activeCategory === name ? "active" : "")} onClick={() => { setActiveCategory(name); setActiveSupplier("all"); }}>{name} <small>{count}</small></button>)}
      </div>
      <div className="toggles"><label><input type="checkbox" checked={onlyApi} onChange={(e) => setOnlyApi(e.target.checked)} /> API</label><label><input type="checkbox" checked={onlyStock} onChange={(e) => setOnlyStock(e.target.checked)} /> В наличии</label><button title="Фильтры" onClick={() => setModal("filters")}><SlidersHorizontal size={14} /></button></div>
    </div>

    <div className="workspace">
      <aside className="supplier-sidebar">
        <div className="side-head"><strong>Площадки</strong><button onClick={clearFilters}>Сбросить</button></div>
        <button className={"all-platforms " + (activeSupplier === "all" ? "selected" : "")} onClick={() => setActiveSupplier("all")}><Store size={14} /> <span>Все площадки</span> <strong>{db.offers.length}</strong></button>
        <div className="wallet-row"><span><Wallet size={13} /> Кошельки</span><strong>{money(wallet)}</strong></div>
        <div className="supplier-list">
          {db.suppliers.map((s) => <div key={s.id} className={"supplier-row " + (activeSupplier === s.id ? "selected" : "")}>
            <button className="supplier-main" onClick={() => setActiveSupplier(activeSupplier === s.id ? "all" : s.id)}>
              <span className="supplier-avatar">{s.name.slice(0, 1).toUpperCase()}</span>
              <span className="supplier-copy"><strong>{s.name}</strong>{Number(s.balance) > 0 && <small>{money(s.balance)}</small>}</span>
              <span className="supplier-count">{offerCounts[s.id] ?? 0}</span>
            </button>
            <button className="supplier-more" onClick={() => openSupplier(s)} title="Редактировать площадку"><MoreHorizontal size={14} /></button>
          </div>)}
        </div>
        <button className="add-supplier" onClick={() => { setEditId(null); setSupplierForm({ name: "", username: "", balance: "0", apiEnabled: false }); setModal("supplier"); }}><Plus size={13} /> Добавить площадку</button>
        <div className="side-bottom"><span className="save-dot"></span><span>{saved ? "База данных сохранена" : "Сохранение..."}</span></div>
      </aside>

      <main className="catalog">
        <div className="catalog-head">
          <div className="column-head"><span>Товар</span><span>Магазин</span><button onClick={() => setAscending(!ascending)}>Цена {ascending ? <ArrowUp size={12} /> : <ArrowDown size={12} />}</button><span>Остаток</span></div>
          <button className="add-offer" onClick={() => openOffer()}><Plus size={13} /> Добавить товар</button>
        </div>

        {hasDemo && <div className="sample-warning"><AlertCircle size={13} /><span>Демо-данные по предоставленному скриншоту. Они не подключены к Telegram и не обновляются автоматически.</span><button onClick={clearSamples}>Очистить примеры</button></div>}

        {grouped.length ? <div className="groups">
          {grouped.map(([category, offers]) => <section className="offer-group" key={category}>
            <button className="group-head" onClick={() => setCollapsed((c) => ({ ...c, [category]: c[category] !== true }))}>
              <ChevronDown size={13} className={collapsed[category] === true ? "rotated" : ""} />
              <span className={"group-logo " + (category.includes("Claude") ? "claude" : category.includes("Gemini") ? "gemini" : category.includes("ChatGPT") ? "chatgpt" : "")}>{category.includes("Claude") ? "✳" : category.includes("Gemini") ? "✦" : category.includes("ChatGPT") ? "◎" : category.includes("Apple") ? "●" : "◈"}</span>
              <strong>{category}</strong>
              <small>{category === "Claude" ? "Pro · Max · CDK · KYC · Access" : category === "Gemini & Antigravity" ? "Pro · Plus · Ultra · Veo · Antigravity" : category === "ChatGPT & Codex" ? "Plus · Go · Pro · Codex · Team" : "Предложения поставщиков"}</small>
              <span className="min-price">от {money(Math.min(...offers.map((o) => Number(o.price) || 0)))}</span><span className="group-count">{offers.length}/{counts[category] ?? offers.length}</span>
            </button>
            {collapsed[category] !== true && offers.map((offer) => {
              const supplier = suppliersById.get(offer.supplierId);
              return <button key={offer.id} className={"offer-row " + (activeId === offer.id ? "selected" : "")} onClick={() => setActiveId(offer.id)}>
                <span className="offer-product"><span className="offer-logo">{category.includes("Claude") ? "✳" : category.includes("Gemini") ? "✦" : category.includes("ChatGPT") ? "◎" : category.includes("Apple") ? "●" : "◈"}</span><span><strong>{offer.title}</strong><small>{offer.subtitle || offer.kind}</small></span></span>
                <span className="offer-supplier"><i>{supplier?.name?.slice(0, 1) || "?"}</i>{supplier?.name || "—"}{supplier?.apiEnabled && offer.apiAvailable && <Zap size={10} className="bolt" />}</span>
                <strong className={"offer-price " + (offer.price <= 100 ? "green" : "")}>{money(offer.price)}</strong>
                <span className={"offer-stock " + (!hasPurchasableStock(offer) || Number(offer.stock) <= 5 ? "low" : "")}>{["unknown", "price_only"].includes(offer.stockStatus) ? "—" : offer.stock}</span>
              </button>;
            })}
          </section>)}
        </div> : <div className="empty-catalog"><SearchX size={25} /><strong>{db.offers.length ? "Ничего не найдено" : "Каталог пуст"}</strong><span>{db.offers.length ? "Измени поиск или фильтры." : "Добавь площадку и затем товары с ценами и остатками."}</span><button onClick={db.offers.length ? clearFilters : () => { setModal("supplier"); setEditId(null); }}>{db.offers.length ? "Сбросить фильтры" : "Добавить первую площадку"}</button></div>}
        <div className="catalog-foot"><span>Площадки: {db.suppliers.length} · Предложения: {filtered.length}</span><span>В наличии: {filtered.filter(hasPurchasableStock).length}</span></div>
      </main>

      <aside className="details">
        {chosen && chosenSupplier ? <>
          <div className="detail-supplier"><span className="seller-avatar">{chosenSupplier.name.slice(0, 1).toUpperCase()}</span><strong>{chosenSupplier.name}</strong><small>#{String(chosenSupplier.id).slice(-4)}</small>{chosenSupplier.apiEnabled && <Zap size={12} className="bolt" />}<button onClick={() => setActiveId(null)}><X size={15} /></button></div>
          <h2>{chosen.title}</h2>
          <div className="tags"><span>{chosen.kind || "standard"}</span><span>{chosen.category}</span></div>
          <div className="detail-stats"><div><small>Цена</small><strong>{money(chosen.price)}</strong></div><div><small>Остаток</small><strong>{["unknown", "price_only"].includes(chosen.stockStatus) ? "—" : chosen.stock + " шт."}</strong><em>Мин: {chosen.minOrder || 1} · Макс: {chosen.maxOrder || "—"}</em></div></div>
          <div className="balance-line"><span>Баланс в магазине</span><strong>{money(chosenSupplier.balance || 0)}</strong></div>
          <div className="description"><strong>Описание товара</strong><div>{chosen.description || "Поставщик не указал текстовое описание товара."}<ul><li>Категория: {chosen.category}</li><li>Тип выдачи: {chosen.kind || "standard"}</li><li>Покупка по API: {chosen.apiAvailable && chosenSupplier.apiEnabled ? "Заявлена" : "Не подтверждена"}</li></ul></div></div>
          <div className="detail-bottom">
            <button className="buy-button" disabled={!hasPurchasableStock(chosen)} onClick={() => { setQuantity(String(chosen.minOrder || 1)); setMemo(""); setModal("purchase"); }}><ShoppingCart size={14} /> Создать заявку</button>
            {chosenSupplier.username && <button className="telegram-button" onClick={() => window.open("https://t.me/" + chosenSupplier.username.replace(/^@/, ""), "_blank", "noopener,noreferrer")}><ExternalLink size={13} /> Открыть в Telegram</button>}
            <div className="detail-actions"><button onClick={() => openOffer(chosen)}><Pencil size={12} /> Изменить</button><button onClick={() => deleteOffer(chosen)}><Trash2 size={12} /> Удалить</button></div>
            <small className="caveat">Покупка пока создаёт локальную заявку. Реальная отправка боту и оплата не подключены.</small>
          </div>
        </> : <div className="detail-empty"><Package size={28} /><strong>Выбери товар</strong><span>Здесь появятся цена, остаток, баланс и описание предложения.</span></div>}
      </aside>
    </div>

    <footer className="statusbar"><span><i></i> {hasDemo ? "Есть демонстрационные записи" : "Локальная база"}</span><span>Площадки: {db.suppliers.length}</span><span>В наличии: {inStock}/{db.offers.length}</span><span className="status-save">{saved ? "База: " + databaseMode + " · сохранено" : "База: " + databaseMode + " · сохранение..."}</span></footer>

    {modal === "supplier" && <Modal title={editId ? "Редактировать площадку" : "Добавить площадку"} note="Изменения автоматически сохраняются в локальной базе SQLite." onClose={() => setModal("")}>
      <form className="form" onSubmit={saveSupplier}>
        <Field label="Название магазина"><input autoFocus maxLength={200} value={supplierForm.name} onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })} placeholder="Например, Grade Market" /></Field>
        <Field label="Telegram username (необязательно)"><div className="prefix-input"><span>@</span><input value={supplierForm.username} onChange={(e) => setSupplierForm({ ...supplierForm, username: e.target.value.replace(/^@/, "") })} placeholder="Можно оставить пустым" /></div></Field>
        <Field label="Баланс в магазине, ₽"><input type="number" min="0" step="0.01" value={supplierForm.balance} onChange={(e) => setSupplierForm({ ...supplierForm, balance: e.target.value })} /></Field>
        <label className="check-card"><input type="checkbox" checked={supplierForm.apiEnabled} onChange={(e) => setSupplierForm({ ...supplierForm, apiEnabled: e.target.checked })} /><span><b>У поставщика есть Partner API</b><small>Это пометка, а не действующее подключение.</small></span></label>
        <div className="form-note"><AlertCircle size={13} /> Telegram username нужен только для переписки с ботом. Публичные сайты, каналы, RSS и JSON подключаются отдельно через «Источники».</div>
        <div className="form-actions"><button type="button" onClick={() => setModal("")}>Отмена</button><button className="primary" type="submit"><Check size={13} /> Сохранить</button></div>
      </form>
      {editId && <button className="delete-shop" onClick={() => { const s = db.suppliers.find((x) => x.id === editId); if (s && deleteSupplier(s)) setModal(""); }}><Trash2 size={13} /> Удалить площадку</button>}
    </Modal>}

    {modal === "offer" && <Modal title={editId ? "Изменить товар" : "Добавить товар"} note="Заполни карточку предложения поставщика." onClose={() => setModal("")}>
      <form className="form" onSubmit={saveOffer}>
        <Field label="Поставщик"><select value={offerForm.supplierId} onChange={(e) => setOfferForm({ ...offerForm, supplierId: e.target.value })}>{db.suppliers.map((s) => <option value={s.id} key={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Название товара"><input autoFocus maxLength={300} value={offerForm.title} onChange={(e) => setOfferForm({ ...offerForm, title: e.target.value })} placeholder="ChatGPT Plus 1m CDK" /></Field>
        <div className="two-fields"><Field label="Категория"><select value={offerForm.category} onChange={(e) => setOfferForm({ ...offerForm, category: e.target.value })}><option>Claude</option><option>Gemini & Antigravity</option><option>ChatGPT & Codex</option><option>Perplexity</option><option>Apple</option><option>Adobe</option><option>AI API</option><option>Прочее</option></select></Field><Field label="Тип выдачи"><input maxLength={300} value={offerForm.kind} onChange={(e) => setOfferForm({ ...offerForm, kind: e.target.value })} placeholder="CDK / Card" /></Field></div>
        <Field label="Подпись"><input maxLength={300} value={offerForm.subtitle} onChange={(e) => setOfferForm({ ...offerForm, subtitle: e.target.value })} placeholder="Pro · 1m · CDK" /></Field>
        <div className="two-fields"><Field label="Цена, ₽"><input type="number" min="0" step="0.01" value={offerForm.price} onChange={(e) => setOfferForm({ ...offerForm, price: e.target.value })} /></Field><Field label="Остаток"><input type="number" min="0" step="any" value={offerForm.stock} onChange={(e) => setOfferForm({ ...offerForm, stock: e.target.value })} /></Field></div>
        <div className="two-fields"><Field label="Мин. заказ"><input type="number" min="1" value={offerForm.minOrder} onChange={(e) => setOfferForm({ ...offerForm, minOrder: e.target.value })} /></Field><Field label="Макс. заказ"><input type="number" min="1" value={offerForm.maxOrder} onChange={(e) => setOfferForm({ ...offerForm, maxOrder: e.target.value })} /></Field></div>
        <Field label="Описание"><textarea rows="3" maxLength={10000} value={offerForm.description} onChange={(e) => setOfferForm({ ...offerForm, description: e.target.value })} /></Field>
        <label className="check-card"><input type="checkbox" checked={offerForm.apiAvailable} onChange={(e) => setOfferForm({ ...offerForm, apiAvailable: e.target.checked })} /><span><b>У товара заявлена покупка через API</b><small>Фильтр по пометке, не реальная интеграция.</small></span></label>
        {editId && db.offers.some((offer) => offer.id === editId && (offer.telegramUpdatedAt || offer.sourceUpdatedAt || offer.sourceManaged)) && <>
          <label className="check-card"><input type="checkbox" checked={offerForm.manualPriceOverride} onChange={(e) => setOfferForm({ ...offerForm, manualPriceOverride: e.target.checked })} /><span><b>Закрепить ручную цену</b><small>Отключить автоматическое обновление цены из источника поставщика.</small></span></label>
          <label className="check-card"><input type="checkbox" checked={offerForm.manualStockOverride} onChange={(e) => setOfferForm({ ...offerForm, manualStockOverride: e.target.checked })} /><span><b>Закрепить ручной остаток</b><small>Отключить автоматическое обновление остатка из источника поставщика.</small></span></label>
        </>}
        <div className="form-actions"><button type="button" onClick={() => setModal("")}>Отмена</button><button className="primary" type="submit"><Check size={13} /> Сохранить товар</button></div>
      </form>
    </Modal>}

    {modal === "purchase" && chosen && chosenSupplier && <Modal title="Покупка товара" note="Создание локальной заявки, без отправки и списания денег." onClose={() => setModal("")}>
      <form className="form" onSubmit={makePurchase}>
        <div className="purchase-product"><strong>{chosen.title}</strong><small>{chosenSupplier.name} · {money(chosen.price)} за штуку</small></div>
        <Field label="Количество"><input autoFocus type="number" min={chosen.minOrder || 1} max={Math.min(Number(chosen.maxOrder || 100), Number(chosen.stock))} step="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></Field>
        <Field label="Комментарий"><textarea rows="2" maxLength={5000} value={memo} onChange={(e) => setMemo(e.target.value)} /></Field>
        <div className="purchase-total"><span>Итого</span><strong>{money((Number(quantity) || 0) * Number(chosen.price))}</strong></div>
        <div className="form-note"><AlertCircle size={13} /> Заявка попадёт в историю заявок. Для реальной покупки нужна интеграция API этого магазина.</div>
        <div className="form-actions"><button type="button" onClick={() => setModal("")}>Отмена</button><button className="primary" type="submit"><ShoppingCart size={13} /> Создать заявку</button></div>
      </form>
    </Modal>}

    {modal === "receipts" && <Modal title="История заявок" note="История локальных заявок, не отправленных поставщикам." onClose={() => setModal("")} wide>
      {db.purchases.length ? <div className="receipt-list">{db.purchases.map((p) => <div className="receipt-row" key={p.id}><div><b>{p.title}</b><small>{p.supplier} · @{p.username} · {new Date(p.createdAt).toLocaleString("ru-RU")}</small><small>{p.id} · {p.status}</small></div><strong>{money(p.total)}<small>{p.quantity} × {money(p.unitPrice)}</small></strong></div>)}</div> : <div className="empty-modal">Заявок пока нет</div>}
      <div className="form-actions"><button onClick={() => setModal("")}>Закрыть</button></div>
    </Modal>}

    {modal === "tools" && <Modal title="Инструменты" note="Резервное копирование локальной базы." onClose={() => setModal("")}>
      <div className="tool-buttons"><button onClick={exportData}><Download size={16} /><span><b>Экспортировать каталог</b><small>Сохранить магазины, товары и заявки в JSON.</small></span></button><button onClick={() => fileRef.current?.click()}><Upload size={16} /><span><b>Импортировать каталог</b><small>Восстановить данные из JSON-файла.</small></span></button><input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importData} /></div>
      <div className="form-actions"><button onClick={() => setModal("")}>Закрыть</button></div>
    </Modal>}

    {modal === "sources" && <Modal title="Источники данных" note="Автоматический мониторинг без отправки команд поставщикам." onClose={() => setModal("")} wide>
      <SourcesPanel
        suppliers={db.suppliers}
        onSaveSources={(supplierId, sources) => {
          setDb((current) => ({
            ...current,
            suppliers: current.suppliers.map((supplier) => supplier.id === supplierId ? { ...supplier, sources } : supplier)
          }));
        }}
        onImportProducts={(supplierId, products, fileName) => {
          const timestamp = new Date().toISOString();
          setDb((current) => {
            const offers = [...current.offers];
            for (const product of products) {
              const title = String(product.title || "").trim().slice(0, 300);
              const normalizedTitle = title.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
              if (!normalizedTitle || !Number.isFinite(Number(product.price)) || Number(product.price) < 0) continue;
              const existing = offers.find((offer) =>
                offer.supplierId === supplierId &&
                offer.sourceManaged === true &&
                offer.title.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{N}]+/gu, " ").trim() === normalizedTitle
              );
              const stockKnown = product.stock !== null && product.stock !== undefined && Number.isFinite(Number(product.stock));
              if (existing) {
                if (!existing.manualPriceOverride) existing.price = Number(product.price);
                if (!existing.manualStockOverride && stockKnown) existing.stock = Number(product.stock);
                if (!existing.manualStockOverride) existing.stockStatus = stockKnown ? "verified" : "price_only";
                existing.sourceId = "file-import:" + supplierId;
                existing.sourceUpdatedAt = timestamp;
                existing.description = "Импортировано из " + fileName;
              } else {
                offers.push({
                  id: "file-" + crypto.randomUUID(),
                  supplierId,
                  title,
                  category: /chatgpt|openai|codex/i.test(title) ? "ChatGPT & Codex"
                    : /claude|anthropic/i.test(title) ? "Claude"
                    : /gemini|google/i.test(title) ? "Gemini & Antigravity"
                    : /perplexity/i.test(title) ? "Perplexity"
                    : /adobe/i.test(title) ? "Adobe"
                    : /apple/i.test(title) ? "Apple"
                    : "Прочее",
                  subtitle: "Импортированный прайс",
                  kind: "Source",
                  price: Number(product.price),
                  stock: stockKnown ? Number(product.stock) : 0,
                  minOrder: 1,
                  maxOrder: 100,
                  description: "Импортировано из " + fileName,
                  apiAvailable: false,
                  sourceManaged: true,
                  sourceId: "file-import:" + supplierId,
                  sourceUpdatedAt: timestamp,
                  manualPriceOverride: false,
                  manualStockOverride: false,
                  stockStatus: stockKnown ? "verified" : "price_only"
                });
              }
            }
            return { ...current, sampleData: false, offers };
          });
          toastMsg("Прайс импортирован. Каталог обновится автоматически.");
        }}
        onRefreshDatabase={async () => {
          const response = await fetch("/api/database");
          if (!response.ok) throw new Error("Не удалось обновить каталог из SQLite.");
          const payload = await response.json();
          const nextDatabase = normalizeLegacyDatabase(payload.database);
          const validationError = validateDatabase(nextDatabase);
          if (validationError) throw new Error(validationError);
          backendUpdatedAtRef.current = payload.updatedAt || "";
          backendDatabaseRef.current = nextDatabase;
          latestDatabaseRef.current = nextDatabase;
          setDb(nextDatabase);
          setDatabaseMode("SQLite");
          setSaved(true);
        }}
      />
      <div className="form-actions"><button onClick={() => setModal("")}>Закрыть</button></div>
    </Modal>}

    {modal === "keys" && <Modal title="API и подключения" note="Подключение и текстовый мониторинг Telegram-поставщиков." onClose={() => setModal("")} wide>
      <TelegramPanel suppliers={db.suppliers.filter((supplier) => supplier.username)} onToast={toastMsg} />
      <div className="form-note" style={{ marginTop: 10 }}><AlertCircle size={13} /> Реальное оформление закупки, обновление каталога и остатка требуют протокола или Partner API поставщика. Кнопка создания заявки в каталоге пока не списывает деньги.</div>
      <div className="form-actions"><button onClick={() => setModal("")}>Закрыть</button></div>
    </Modal>}

    {modal === "filters" && <Modal title="Фильтры" note="Настрой выдачу предложений." onClose={() => setModal("")}>
      <div className="filter-opts"><label><input type="checkbox" checked={onlyStock} onChange={(e) => setOnlyStock(e.target.checked)} /> Только в наличии</label><label><input type="checkbox" checked={onlyApi} onChange={(e) => setOnlyApi(e.target.checked)} /> Только API-предложения</label></div>
      <div className="form-actions"><button onClick={clearFilters}>Сбросить</button><button className="primary" onClick={() => setModal("")}>Применить</button></div>
    </Modal>}

    {toast && <div className="toast"><Check size={14} />{toast}<button onClick={() => setToast("")}><X size={13} /></button></div>}
  </div>;
}