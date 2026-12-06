import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, ArrowDown, ArrowUp, Bot, Check, ChevronDown, Download,
  ExternalLink, FileJson, Filter, KeyRound, Layers3, MoreHorizontal,
  Package, Pencil, Plus, RefreshCw, Search, SearchX, Settings2, ShoppingCart,
  SlidersHorizontal, Store, Trash2, Upload, Wallet, X, Zap
} from "lucide-react";

const STORAGE_KEY = "supplier-market-hub:v1";

const SAMPLE = {
  sampleData: true,
  suppliers: [
    { id: "grade", name: "Grade Market", username: "grade_market_bot", balance: 0, apiEnabled: false },
    { id: "pallas", name: "Pallas Store", username: "pallas_store_bot", balance: 0, apiEnabled: false },
    { id: "socrate", name: "Socrate Store", username: "socrate_store_bot", balance: 0, apiEnabled: false },
    { id: "ahlis", name: "AhlisShop", username: "ahlisshop_bot", balance: 0, apiEnabled: false },
    { id: "aethel", name: "Aethel Store", username: "aethel_store_bot", balance: 0, apiEnabled: false },
    { id: "sandro", name: "sandromania", username: "sandromania", balance: 37, apiEnabled: true },
    { id: "piggy", name: "PiggyAI_Bot", username: "PiggyAI_Bot", balance: 0, apiEnabled: false },
    { id: "aicenter", name: "AI Center VN", username: "ai_center_vn_bot", balance: 0, apiEnabled: false }
  ],
  offers: [
    { id: "claude", supplierId: "sandro", title: "claude pro 6-7d pro", category: "Claude", subtitle: "Pro · 7d", price: 667, stock: 18, minOrder: 1, maxOrder: 100, kind: "Pro", description: "Доступ Claude Pro на 7 дней.", apiAvailable: true },
    { id: "gemini-card", supplierId: "sandro", title: "Gemini plus 12m (card)", category: "Gemini & Antigravity", subtitle: "Plus · 12m · карта", price: 66, stock: 1603, minOrder: 1, maxOrder: 500, kind: "Card", description: "Подписка Gemini Plus.", apiAvailable: true },
    { id: "gemini-cdk", supplierId: "sandro", title: "Gemini pro 3m CDK (no card)", category: "Gemini & Antigravity", subtitle: "Pro · CDK", price: 183, stock: 268, minOrder: 1, maxOrder: 200, kind: "CDK", description: "Код активации Gemini Pro.", apiAvailable: true },
    { id: "chat-go", supplierId: "sandro", title: "ChatGPT GO CDK 1m", category: "ChatGPT & Codex", subtitle: "GO · 1m · CDK", price: 375, stock: 49, minOrder: 1, maxOrder: 50, kind: "CDK", description: "Доступ ChatGPT GO на один месяц.", apiAvailable: true },
    { id: "chat-plus", supplierId: "sandro", title: "ChatGPT plus 1m CDK", category: "ChatGPT & Codex", subtitle: "Plus · 1m", price: 1384, stock: 52, minOrder: 1, maxOrder: 50, kind: "CDK", description: "Доступ ChatGPT Plus на один месяц.", apiAvailable: true },
    { id: "chat-pro100", supplierId: "sandro", title: "ChatGPT PRO 100$ CDK", category: "ChatGPT & Codex", subtitle: "Pro · CDK", price: 7671, stock: 6, minOrder: 1, maxOrder: 5, kind: "CDK", description: "Позиция ChatGPT PRO.", apiAvailable: true },
    { id: "chat-pro200", supplierId: "sandro", title: "ChatGPT PRO 200$ CDK", category: "ChatGPT & Codex", subtitle: "Pro · CDK", price: 12840, stock: 2, minOrder: 1, maxOrder: 2, kind: "CDK", description: "Позиция ChatGPT PRO.", apiAvailable: true },
    { id: "trial", supplierId: "sandro", title: "trial card 1$", category: "ChatGPT & Codex", subtitle: "Trial card · standard", price: 334, stock: 3, minOrder: 1, maxOrder: 100, kind: "Trial card", description: "Partner API не отдаёт текстовое описание товара. Подробности смотрите в Telegram-боте.", apiAvailable: true },
    { id: "perplexity", supplierId: "sandro", title: "Perplexity pro 1m", category: "Perplexity", subtitle: "Pro · 1m", price: 625, stock: 2, minOrder: 1, maxOrder: 10, kind: "Pro", description: "Доступ Perplexity Pro на один месяц.", apiAvailable: true },
    { id: "apple", supplierId: "sandro", title: "Apple Music Premium (до 6 месяцев) INDIVIDUAL", category: "Apple", subtitle: "Apple Music · Individual", price: 21, stock: 1038, minOrder: 1, maxOrder: 500, kind: "Individual", description: "Apple Music Individual.", apiAvailable: true }
  ],
  purchases: []
};

SAMPLE.suppliers.forEach((supplier, index) => {
  supplier.demo = true;
  supplier.catalogCount = [104, 5, 10, 35, 18, 12, 90, 209][index];
});
SAMPLE.offers.forEach((offer) => { offer.demo = true; });

function loadDb() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return SAMPLE;
    const value = JSON.parse(raw);
    if (!Array.isArray(value.suppliers) || !Array.isArray(value.offers) || !Array.isArray(value.purchases)) throw new Error("bad local data");
    return value;
  } catch (error) {
    console.error("Could not read local catalog", error);
    return SAMPLE;
  }
}

const money = (v) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(Number(v) || 0) + " ₽";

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
  const [db, setDb] = useState(loadDb);
  const [saved, setSaved] = useState(false);
  const [activeSupplier, setActiveSupplier] = useState("all");
  const [activeCategory, setActiveCategory] = useState("Все");
  const [activeId, setActiveId] = useState("trial");
  const [query, setQuery] = useState("");
  const [onlyStock, setOnlyStock] = useState(true);
  const [onlyApi, setOnlyApi] = useState(false);
  const [ascending, setAscending] = useState(true);
  const [modal, setModal] = useState("");
  const [editId, setEditId] = useState(null);
  const [toast, setToast] = useState("");
  const [supplierForm, setSupplierForm] = useState({ name: "", username: "", balance: "0", apiEnabled: false });
  const [offerForm, setOfferForm] = useState({ supplierId: "", title: "", category: "ChatGPT & Codex", subtitle: "", price: "", stock: "", minOrder: "1", maxOrder: "100", kind: "Standard", description: "", apiAvailable: false });
  const [quantity, setQuantity] = useState("1");
  const [memo, setMemo] = useState("");
  const [collapsed, setCollapsed] = useState({});
  const fileRef = useRef(null);
  const searchRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
      setSaved(true);
    } catch (error) {
      console.error("Could not save local catalog", error);
      setSaved(false);
    }
  }, [db]);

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
      const stockOk = !onlyStock || Number(o.stock) > 0;
      const apiOk = !onlyApi || (o.apiAvailable && shop?.apiEnabled);
      return searchOk && supplierOk && categoryOk && stockOk && apiOk;
    }).sort((a, b) => ascending ? Number(a.price) - Number(b.price) : Number(b.price) - Number(a.price));
  }, [db.offers, suppliersById, query, activeSupplier, activeCategory, onlyStock, onlyApi, ascending]);

  const counts = useMemo(() => {
    const result = {};
    db.offers.forEach((o) => { result[o.category] = (result[o.category] || 0) + 1; });
    return result;
  }, [db.offers]);

  const grouped = useMemo(() => {
    const result = {};
    filtered.forEach((o) => { (result[o.category] ||= []).push(o); });
    return Object.entries(result);
  }, [filtered]);

  const offerCounts = useMemo(() => {
    const result = {};
    db.offers.forEach((o) => { result[o.supplierId] = (result[o.supplierId] || 0) + 1; });
    return result;
  }, [db.offers]);

  const wallet = db.suppliers.reduce((sum, s) => sum + (Number(s.balance) || 0), 0);
  const inStock = db.offers.filter((o) => Number(o.stock) > 0).length;
  const hasDemo = db.suppliers.some((s) => s.demo) || db.offers.some((o) => o.demo);

  const clearFilters = () => { setActiveSupplier("all"); setActiveCategory("Все"); setQuery(""); setOnlyStock(false); setOnlyApi(false); };
  const clearSamples = () => {
    if (!window.confirm("Удалить все примерные товары и площадки?")) return;
    setDb({
      sampleData: false,
      suppliers: db.suppliers.filter((supplier) => !supplier.demo),
      offers: db.offers.filter((offer) => !offer.demo),
      purchases: db.purchases
    });
    setActiveSupplier("all"); setActiveCategory("Все"); setActiveId(null);
    toastMsg("Демо-каталог очищен.");
  };

  const saveSupplier = (e) => {
    e.preventDefault();
    const name = supplierForm.name.trim();
    const username = supplierForm.username.trim().replace(/^@/, "");
    if (!name || !username) return toastMsg("Заполни название и Telegram username.");
    if (!/^[a-zA-Z0-9_]{5,32}$/.test(username)) return toastMsg("Telegram username должен содержать 5–32 символа: латиница, цифры и _.");
    const id = editId || "shop-" + crypto.randomUUID();
    const item = { id, name, username, balance: Number(supplierForm.balance) || 0, apiEnabled: Boolean(supplierForm.apiEnabled) };
    setDb((d) => ({ ...d, sampleData: false, suppliers: editId ? d.suppliers.map((s) => s.id === editId ? item : s) : [...d.suppliers, item] }));
    setActiveSupplier(id); setModal(""); setEditId(null);
    toastMsg("Площадка сохранена в браузере.");
  };

  const deleteSupplier = (supplier) => {
    if (!window.confirm("Удалить " + supplier.name + " и все его товары?")) return;
    const offers = db.offers.filter((o) => o.supplierId !== supplier.id);
    setDb((d) => ({ ...d, sampleData: false, suppliers: d.suppliers.filter((s) => s.id !== supplier.id), offers }));
    if (activeSupplier === supplier.id) setActiveSupplier("all");
    if (chosen?.supplierId === supplier.id) setActiveId(offers[0]?.id || null);
    toastMsg("Площадка удалена.");
  };

  const openSupplier = (supplier) => {
    setEditId(supplier.id);
    setSupplierForm({ name: supplier.name, username: supplier.username, balance: String(supplier.balance || 0), apiEnabled: Boolean(supplier.apiEnabled) });
    setModal("supplier");
  };

  const openOffer = (offer = null) => {
    if (!db.suppliers.length) { toastMsg("Сначала добавь поставщика."); setModal("supplier"); setEditId(null); return; }
    setEditId(offer?.id || null);
    setOfferForm(offer ? {
      supplierId: offer.supplierId, title: offer.title, category: offer.category, subtitle: offer.subtitle || "",
      price: String(offer.price), stock: String(offer.stock), minOrder: String(offer.minOrder || 1),
      maxOrder: String(offer.maxOrder || 100), kind: offer.kind || "Standard", description: offer.description || "",
      apiAvailable: Boolean(offer.apiAvailable)
    } : {
      supplierId: activeSupplier !== "all" ? activeSupplier : db.suppliers[0].id, title: "", category: "ChatGPT & Codex",
      subtitle: "", price: "", stock: "", minOrder: "1", maxOrder: "100", kind: "Standard", description: "", apiAvailable: false
    });
    setModal("offer");
  };

  const saveOffer = (e) => {
    e.preventDefault();
    const price = Number(String(offerForm.price).replace(",", "."));
    const stock = Number(offerForm.stock);
    if (!offerForm.title.trim()) return toastMsg("Укажи название товара.");
    if (!Number.isFinite(price) || price < 0 || !Number.isFinite(stock) || stock < 0) return toastMsg("Проверь цену и остаток.");
    if (!suppliersById.has(offerForm.supplierId)) return toastMsg("Выбери поставщика.");
    const id = editId || "item-" + crypto.randomUUID();
    const item = { ...offerForm, id, title: offerForm.title.trim(), subtitle: offerForm.subtitle.trim(), price, stock, minOrder: Math.max(1, Number(offerForm.minOrder) || 1), maxOrder: Math.max(1, Number(offerForm.maxOrder) || 100), description: offerForm.description.trim(), apiAvailable: Boolean(offerForm.apiAvailable) };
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
    const qty = Math.floor(Number(quantity));
    if (!Number.isFinite(qty) || qty < 1 || qty > Number(chosen.stock)) return toastMsg("Количество должно быть от 1 до остатка.");
    const order = {
      id: "REQ-" + Date.now().toString().slice(-7), offerId: chosen.id, title: chosen.title,
      supplier: chosenSupplier.name, username: chosenSupplier.username, quantity: qty,
      unitPrice: Number(chosen.price), total: qty * Number(chosen.price), memo,
      status: "Локальная заявка · не отправлена", createdAt: new Date().toISOString()
    };
    setDb((d) => ({ ...d, purchases: [order, ...d.purchases] }));
    setModal(""); toastMsg("Заявка сохранена. Поставщику ничего не отправлено.");
  };

  const exportData = () => {
    const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), ...db }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "supplier-hub-backup.json"; a.click(); URL.revokeObjectURL(url);
    toastMsg("Резервная копия выгружена.");
  };

  const importData = async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const next = raw.database || raw;
      if (!Array.isArray(next.suppliers) || !Array.isArray(next.offers) || !Array.isArray(next.purchases)) throw new Error("Неверный формат файла.");
      setDb({ sampleData: false, suppliers: next.suppliers, offers: next.offers, purchases: next.purchases });
      setActiveId(next.offers[0]?.id || null); setActiveSupplier("all"); setActiveCategory("Все");
      toastMsg("Резервная копия импортирована.");
    } catch (error) { toastMsg(error.message || "Не удалось импортировать файл."); }
    finally { e.target.value = ""; }
  };

  return <div className="app">
    <header className="top-header">
      <div className="brand"><div className="brand-icon"><Layers3 size={18} /></div><div><strong>AI Shop Hub</strong><small>SUPPLIER CATALOG</small></div></div>
      <div className="global-search"><Search size={15} /><input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Поиск по каталогу (RU/EN, cloud, 7d, Ultra)..." /><kbd>Ctrl+K</kbd></div>
      <div className="top-actions">
        <span className="currency-pill">₽ <small>$</small></span>
        <button onClick={() => setModal("tools")}><Settings2 size={13} /> Инструменты</button>
        <button onClick={() => setModal("receipts")}><FileJson size={13} /> Чеки <small>{db.purchases.length}</small></button>
        <button onClick={() => setModal("keys")}><KeyRound size={13} /> Ключи</button>
        <button onClick={() => toastMsg("Каталог сохранён локально. Автоопрос Telegram пока не подключён.")}><RefreshCw size={13} /> Обновить</button>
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
              <span className="supplier-count">{supplier.catalogCount ?? offerCounts[s.id] ?? "—"}</span>
            </button>
            <button className="supplier-more" onClick={() => openSupplier(s)} title="Редактировать площадку"><MoreHorizontal size={14} /></button>
          </div>)}
        </div>
        <button className="add-supplier" onClick={() => { setEditId(null); setSupplierForm({ name: "", username: "", balance: "0", apiEnabled: false }); setModal("supplier"); }}><Plus size={13} /> Добавить площадку</button>
        <div className="side-bottom"><span className="save-dot"></span><span>{saved ? "Данные сохранены" : "Сохранение..."}</span></div>
      </aside>

      <main className="catalog">
        <div className="catalog-head">
          <div className="column-head"><span>Товар</span><span>Магазин</span><button onClick={() => setAscending(!ascending)}>Цена {ascending ? <ArrowUp size={12} /> : <ArrowDown size={12} />}</button><span>Остаток</span></div>
          <button className="add-offer" onClick={() => openOffer()}><Plus size={13} /> Добавить товар</button>
        </div>

        {hasDemo && <div className="sample-warning"><AlertCircle size={13} /><span>Демо-данные по предоставленному скриншоту. Они не подключены к Telegram и не обновляются автоматически.</span><button onClick={clearSamples}>Очистить примеры</button></div>}

        {grouped.length ? <div className="groups">
          {grouped.map(([category, offers]) => <section className="offer-group" key={category}>
            <button className="group-head" onClick={() => setCollapsed((c) => ({ ...c, [category]: !c[category] }))}>
              <ChevronDown size={13} className={collapsed[category] ? "rotated" : ""} />
              <span className={"group-logo " + (category.includes("Claude") ? "claude" : category.includes("Gemini") ? "gemini" : category.includes("ChatGPT") ? "chatgpt" : "")}>{category.includes("Claude") ? "✳" : category.includes("Gemini") ? "✦" : category.includes("ChatGPT") ? "◎" : category.includes("Apple") ? "●" : "◈"}</span>
              <strong>{category}</strong>
              <small>{category === "Claude" ? "Pro · Max · CDK · KYC · Access" : category === "Gemini & Antigravity" ? "Pro · Plus · Ultra · Veo · Antigravity" : category === "ChatGPT & Codex" ? "Plus · Go · Pro · Codex · Team" : "Предложения поставщиков"}</small>
              <span className="min-price">от {money(Math.min(...offers.map((o) => Number(o.price) || 0)))}</span><span className="group-count">{offers.length}/{offers.length}</span>
            </button>
            {!collapsed[category] && offers.map((offer) => {
              const supplier = suppliersById.get(offer.supplierId);
              return <button key={offer.id} className={"offer-row " + (activeId === offer.id ? "selected" : "")} onClick={() => setActiveId(offer.id)}>
                <span className="offer-product"><span className="offer-logo">{category.includes("Claude") ? "✳" : category.includes("Gemini") ? "✦" : category.includes("ChatGPT") ? "◎" : category.includes("Apple") ? "●" : "◈"}</span><span><strong>{offer.title}</strong><small>{offer.subtitle || offer.kind}</small></span></span>
                <span className="offer-supplier"><i>{supplier?.name?.slice(0, 1) || "?"}</i>{supplier?.name || "—"}{supplier?.apiEnabled && offer.apiAvailable && <Zap size={10} className="bolt" />}</span>
                <strong className={"offer-price " + (offer.price <= 100 ? "green" : "")}>{money(offer.price)}</strong>
                <span className={"offer-stock " + (Number(offer.stock) <= 5 ? "low" : "")}>{offer.stock}</span>
              </button>;
            })}
          </section>)}
        </div> : <div className="empty-catalog"><SearchX size={25} /><strong>{db.offers.length ? "Ничего не найдено" : "Каталог пуст"}</strong><span>{db.offers.length ? "Измени поиск или фильтры." : "Добавь площадку и затем товары с ценами и остатками."}</span><button onClick={db.offers.length ? clearFilters : () => { setModal("supplier"); setEditId(null); }}>{db.offers.length ? "Сбросить фильтры" : "Добавить первую площадку"}</button></div>}
        <div className="catalog-foot"><span>Площадки: {db.suppliers.length} · Предложения: {filtered.length}</span><span>В наличии: {filtered.filter((o) => Number(o.stock) > 0).length}</span></div>
      </main>

      <aside className="details">
        {chosen && chosenSupplier ? <>
          <div className="detail-supplier"><span className="seller-avatar">{chosenSupplier.name.slice(0, 1).toUpperCase()}</span><strong>{chosenSupplier.name}</strong><small>#{String(chosenSupplier.id).slice(-4)}</small>{chosenSupplier.apiEnabled && <Zap size={12} className="bolt" />}<button onClick={() => setActiveId(null)}><X size={15} /></button></div>
          <h2>{chosen.title}</h2>
          <div className="tags"><span>{chosen.kind || "standard"}</span><span>{chosen.category}</span></div>
          <div className="detail-stats"><div><small>Цена</small><strong>{money(chosen.price)}</strong><em>≈ {"$" + (Number(chosen.price) / 83).toFixed(2)}</em></div><div><small>Остаток</small><strong>{chosen.stock} шт.</strong><em>Мин: {chosen.minOrder || 1} · Макс: {chosen.maxOrder || "—"}</em></div></div>
          <div className="balance-line"><span>Баланс в магазине</span><strong>{money(chosenSupplier.balance || 0)}</strong></div>
          <div className="description"><strong>Описание товара</strong><div>{chosen.description || "Поставщик не указал текстовое описание товара."}<ul><li>Категория: {chosen.category}</li><li>Тип выдачи: {chosen.kind || "standard"}</li><li>Покупка по API: {chosen.apiAvailable && chosenSupplier.apiEnabled ? "Заявлена" : "Не подтверждена"}</li></ul></div></div>
          <div className="detail-bottom">
            <button className="buy-button" disabled={Number(chosen.stock) < 1} onClick={() => { setQuantity(String(chosen.minOrder || 1)); setMemo(""); setModal("purchase"); }}><ShoppingCart size={14} /> Купить через API</button>
            <button className="telegram-button" onClick={() => window.open("https://t.me/" + chosenSupplier.username.replace(/^@/, ""), "_blank", "noopener,noreferrer")}><ExternalLink size={13} /> Открыть в Telegram</button>
            <div className="detail-actions"><button onClick={() => openOffer(chosen)}><Pencil size={12} /> Изменить</button><button onClick={() => deleteOffer(chosen)}><Trash2 size={12} /> Удалить</button></div>
            <small className="caveat">Покупка пока создаёт локальную заявку. Реальная отправка боту и оплата не подключены.</small>
          </div>
        </> : <div className="detail-empty"><Package size={28} /><strong>Выбери товар</strong><span>Здесь появятся цена, остаток, баланс и описание предложения.</span></div>}
      </aside>
    </div>

    <footer className="statusbar"><span><i></i> {hasDemo ? "Есть демонстрационные записи" : "Локальная база"}</span><span>Площадки: {db.suppliers.length}</span><span>В наличии: {inStock}/{db.offers.length}</span><span className="status-save">{saved ? "Сохранено в браузере" : "Сохранение..."}</span></footer>

    {modal === "supplier" && <Modal title={editId ? "Редактировать площадку" : "Добавить площадку"} note="Данные сохраняются в браузере автоматически." onClose={() => setModal("")}>
      <form className="form" onSubmit={saveSupplier}>
        <Field label="Название магазина"><input autoFocus value={supplierForm.name} onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })} placeholder="Например, Grade Market" /></Field>
        <Field label="Telegram username"><div className="prefix-input"><span>@</span><input value={supplierForm.username} onChange={(e) => setSupplierForm({ ...supplierForm, username: e.target.value.replace(/^@/, "") })} placeholder="supplier_bot" /></div></Field>
        <Field label="Баланс в магазине, ₽"><input type="number" min="0" step="0.01" value={supplierForm.balance} onChange={(e) => setSupplierForm({ ...supplierForm, balance: e.target.value })} /></Field>
        <label className="check-card"><input type="checkbox" checked={supplierForm.apiEnabled} onChange={(e) => setSupplierForm({ ...supplierForm, apiEnabled: e.target.checked })} /><span><b>Поставщик заявляет поддержку API-заказов</b><small>Это пометка, а не действующее подключение.</small></span></label>
        <div className="form-note"><AlertCircle size={13} /> Для автоопроса понадобится отдельный адаптер под формат конкретного Telegram-бота.</div>
        <div className="form-actions"><button type="button" onClick={() => setModal("")}>Отмена</button><button className="primary" type="submit"><Check size={13} /> Сохранить</button></div>
      </form>
      {editId && <button className="delete-shop" onClick={() => { const s = db.suppliers.find((x) => x.id === editId); if (s) deleteSupplier(s); setModal(""); }}><Trash2 size={13} /> Удалить площадку</button>}
    </Modal>}

    {modal === "offer" && <Modal title={editId ? "Изменить товар" : "Добавить товар"} note="Заполни карточку предложения поставщика." onClose={() => setModal("")}>
      <form className="form" onSubmit={saveOffer}>
        <Field label="Поставщик"><select value={offerForm.supplierId} onChange={(e) => setOfferForm({ ...offerForm, supplierId: e.target.value })}>{db.suppliers.map((s) => <option value={s.id} key={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Название товара"><input autoFocus value={offerForm.title} onChange={(e) => setOfferForm({ ...offerForm, title: e.target.value })} placeholder="ChatGPT Plus 1m CDK" /></Field>
        <div className="two-fields"><Field label="Категория"><select value={offerForm.category} onChange={(e) => setOfferForm({ ...offerForm, category: e.target.value })}><option>Claude</option><option>Gemini & Antigravity</option><option>ChatGPT & Codex</option><option>Perplexity</option><option>Apple</option><option>Adobe</option><option>AI API</option><option>Прочее</option></select></Field><Field label="Тип выдачи"><input value={offerForm.kind} onChange={(e) => setOfferForm({ ...offerForm, kind: e.target.value })} placeholder="CDK / Card" /></Field></div>
        <Field label="Подпись"><input value={offerForm.subtitle} onChange={(e) => setOfferForm({ ...offerForm, subtitle: e.target.value })} placeholder="Pro · 1m · CDK" /></Field>
        <div className="two-fields"><Field label="Цена, ₽"><input type="number" min="0" step="0.01" value={offerForm.price} onChange={(e) => setOfferForm({ ...offerForm, price: e.target.value })} /></Field><Field label="Остаток"><input type="number" min="0" step="1" value={offerForm.stock} onChange={(e) => setOfferForm({ ...offerForm, stock: e.target.value })} /></Field></div>
        <div className="two-fields"><Field label="Мин. заказ"><input type="number" min="1" value={offerForm.minOrder} onChange={(e) => setOfferForm({ ...offerForm, minOrder: e.target.value })} /></Field><Field label="Макс. заказ"><input type="number" min="1" value={offerForm.maxOrder} onChange={(e) => setOfferForm({ ...offerForm, maxOrder: e.target.value })} /></Field></div>
        <Field label="Описание"><textarea rows="3" value={offerForm.description} onChange={(e) => setOfferForm({ ...offerForm, description: e.target.value })} /></Field>
        <label className="check-card"><input type="checkbox" checked={offerForm.apiAvailable} onChange={(e) => setOfferForm({ ...offerForm, apiAvailable: e.target.checked })} /><span><b>У товара заявлена покупка через API</b><small>Фильтр по пометке, не реальная интеграция.</small></span></label>
        <div className="form-actions"><button type="button" onClick={() => setModal("")}>Отмена</button><button className="primary" type="submit"><Check size={13} /> Сохранить товар</button></div>
      </form>
    </Modal>}

    {modal === "purchase" && chosen && chosenSupplier && <Modal title="Покупка товара" note="Создание локальной заявки, без отправки и списания денег." onClose={() => setModal("")}>
      <form className="form" onSubmit={makePurchase}>
        <div className="purchase-product"><strong>{chosen.title}</strong><small>{chosenSupplier.name} · {money(chosen.price)} за штуку</small></div>
        <Field label="Количество"><input autoFocus type="number" min="1" max={chosen.stock} value={quantity} onChange={(e) => setQuantity(e.target.value)} /></Field>
        <Field label="Комментарий"><textarea rows="2" value={memo} onChange={(e) => setMemo(e.target.value)} /></Field>
        <div className="purchase-total"><span>Итого</span><strong>{money((Number(quantity) || 0) * Number(chosen.price))}</strong></div>
        <div className="form-note"><AlertCircle size={13} /> Заявка попадёт в историю «Чеки». Для реальной покупки нужна интеграция API этого магазина.</div>
        <div className="form-actions"><button type="button" onClick={() => setModal("")}>Отмена</button><button className="primary" type="submit"><ShoppingCart size={13} /> Создать заявку</button></div>
      </form>
    </Modal>}

    {modal === "receipts" && <Modal title="Заявки и чеки" note="История заявок, сохранённых в этой программе." onClose={() => setModal("")} wide>
      {db.purchases.length ? <div className="receipt-list">{db.purchases.map((p) => <div className="receipt-row" key={p.id}><div><b>{p.title}</b><small>{p.supplier} · @{p.username} · {new Date(p.createdAt).toLocaleString("ru-RU")}</small><small>{p.id} · {p.status}</small></div><strong>{money(p.total)}<small>{p.quantity} × {money(p.unitPrice)}</small></strong></div>)}</div> : <div className="empty-modal">Заявок пока нет</div>}
      <div className="form-actions"><button onClick={() => setModal("")}>Закрыть</button></div>
    </Modal>}

    {modal === "tools" && <Modal title="Инструменты" note="Резервное копирование локальной базы." onClose={() => setModal("")}>
      <div className="tool-buttons"><button onClick={exportData}><Download size={16} /><span><b>Экспортировать каталог</b><small>Сохранить магазины, товары и заявки в JSON.</small></span></button><button onClick={() => fileRef.current?.click()}><Upload size={16} /><span><b>Импортировать каталог</b><small>Восстановить данные из JSON-файла.</small></span></button><input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importData} /></div>
      <div className="form-actions"><button onClick={() => setModal("")}>Закрыть</button></div>
    </Modal>}

    {modal === "keys" && <Modal title="API и подключения" note="Состояние интеграций приложения." onClose={() => setModal("")}>
      <div className="integration"><Bot size={18} /><div><b>Telegram-поставщики</b><small>Список магазинов и переходы в Telegram работают. Автоматический опрос требует серверного адаптера под каждого бота.</small><em>Не подключено</em></div></div>
      <div className="integration"><KeyRound size={18} /><div><b>Покупка по API</b><small>Флажки API в карточках пока справочные. Заявки сохраняются локально.</small><em>Не подключено</em></div></div>
      <div className="form-note"><AlertCircle size={13} /> Не вставляй API-ключи в эту версию: защищённого серверного хранилища секретов ещё нет.</div>
      <div className="form-actions"><button onClick={() => setModal("")}>Понятно</button></div>
    </Modal>}

    {modal === "filters" && <Modal title="Фильтры" note="Настрой выдачу предложений." onClose={() => setModal("")}>
      <div className="filter-opts"><label><input type="checkbox" checked={onlyStock} onChange={(e) => setOnlyStock(e.target.checked)} /> Только в наличии</label><label><input type="checkbox" checked={onlyApi} onChange={(e) => setOnlyApi(e.target.checked)} /> Только API-предложения</label></div>
      <div className="form-actions"><button onClick={clearFilters}>Сбросить</button><button className="primary" onClick={() => setModal("")}>Применить</button></div>
    </Modal>}

    {toast && <div className="toast"><Check size={14} />{toast}<button onClick={() => setToast("")}><X size={13} /></button></div>}
  </div>;
}