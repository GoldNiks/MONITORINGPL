import { useMemo, useRef, useState } from "react";
import {
  Activity, AlertCircle, ArrowDownRight, ArrowUpRight, BarChart3, Bell,
  Boxes, Check, ChevronDown, ChevronRight, CircleHelp, Clock3, Command,
  CreditCard, ExternalLink, FileDown, FileUp, Filter, LayoutDashboard,
  LifeBuoy, Link2, Menu, MoreHorizontal, Package, Plus, Search, Settings2,
  ShieldCheck, ShoppingBag, ShoppingCart, SlidersHorizontal, Sparkles,
  Store, TrendingDown, TrendingUp, Wallet, X, Zap
} from "lucide-react";
import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis
} from "recharts";

const seedProducts = [
  { id: 1, title: "TikTok · 10 000 просмотров", category: "TikTok", price: 90, sales: 42, revenue: 3780, status: "Активен", stock: "Безлимит" },
  { id: 2, title: "TikTok · 20 000 просмотров", category: "TikTok", price: 195, sales: 18, revenue: 3510, status: "Активен", stock: "Безлимит" },
  { id: 3, title: "Telegram · 10 000 просмотров", category: "Telegram", price: 105, sales: 31, revenue: 3255, status: "Активен", stock: "Безлимит" },
  { id: 4, title: "Telegram · 50 000 просмотров", category: "Telegram", price: 205, sales: 16, revenue: 3280, status: "Активен", stock: "Безлимит" },
  { id: 5, title: "Telegram · 1 000 подписчиков", category: "Telegram", price: 99, sales: 27, revenue: 2673, status: "Активен", stock: "Проверить" },
];

const salesSeries = [
  { day: "Пн", revenue: 2600, orders: 13 },
  { day: "Вт", revenue: 3200, orders: 18 },
  { day: "Ср", revenue: 2900, orders: 15 },
  { day: "Чт", revenue: 3700, orders: 21 },
  { day: "Пт", revenue: 3200, orders: 19 },
  { day: "Сб", revenue: 4400, orders: 25 },
  { day: "Вс", revenue: 4860, orders: 31 },
];

const demoOrders = [
  { id: "#PL-84291", item: "TikTok · 10 000 просмотров", amount: "90 ₽", status: "Завершён", time: "Сегодня, 14:32" },
  { id: "#PL-84288", item: "Telegram · 1 000 подписчиков", amount: "99 ₽", status: "Завершён", time: "Сегодня, 13:58" },
  { id: "#PL-84276", item: "Telegram · 10 000 просмотров", amount: "105 ₽", status: "В работе", time: "Сегодня, 13:21" },
  { id: "#PL-84263", item: "TikTok · 20 000 просмотров", amount: "195 ₽", status: "Завершён", time: "Сегодня, 12:47" },
];

const initialSuppliers = [
  { id: 1, name: "Пример: поставщик просмотров", username: "@example_views_bot", category: "Просмотры", status: "Не подключён", stock: "Нет данных", price: "—", checked: "—" },
  { id: 2, name: "Пример: поставщик подписчиков", username: "@example_subs_bot", category: "Подписчики", status: "Не подключён", stock: "Нет данных", price: "—", checked: "—" },
  { id: 3, name: "Пример: цифровые товары", username: "@example_digital_bot", category: "Цифровые товары", status: "Не подключён", stock: "Нет данных", price: "—", checked: "—" },
];

const rub = (value) => new Intl.NumberFormat("ru-RU").format(value) + " ₽";

function IconMark() {
  return <div className="brand-mark"><Activity size={19} strokeWidth={2.5} /></div>;
}

function MetricCard({ title, value, note, change, icon: Icon, tone = "purple" }) {
  const positive = String(change || "").startsWith("+");
  return (
    <div className="metric-card">
      <div className="metric-top">
        <span className="metric-label">{title}</span>
        <span className={`metric-icon ${tone}`}><Icon size={17} /></span>
      </div>
      <div className="metric-value">{value}</div>
      <div className="metric-bottom">
        <span className={`metric-change ${positive ? "positive" : "muted"}`}>
          {positive ? <ArrowUpRight size={13} /> : null}{change}
        </span>
        <span className="metric-note">{note}</span>
      </div>
    </div>
  );
}

function SectionTitle({ eyebrow, title, description, action }) {
  return (
    <div className="section-title">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}

function EmptyConnector({ onAdd }) {
  return (
    <div className="connect-card">
      <div className="connect-icon"><Link2 size={21} /></div>
      <div className="connect-copy">
        <strong>Подключения ещё не настроены</strong>
        <span>Добавь ботов поставщиков и источник данных Playerok. Пока здесь отображаются демонстрационные значения.</span>
      </div>
      <button className="button button-secondary" onClick={onAdd}><Plus size={15} /> Добавить поставщика</button>
    </div>
  );
}

function Modal({ title, description, onClose, children, wide = false }) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "modal-wide" : ""}`}>
        <div className="modal-head">
          <div><h2>{title}</h2><p>{description}</p></div>
          <button className="icon-button" onClick={onClose} aria-label="Закрыть"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState("sales");
  const [period, setPeriod] = useState("7d");
  const [search, setSearch] = useState("");
  const [products, setProducts] = useState(seedProducts);
  const [suppliers, setSuppliers] = useState(initialSuppliers);
  const [requests, setRequests] = useState([]);
  const [modal, setModal] = useState("");
  const [toast, setToast] = useState("");
  const [supplierForm, setSupplierForm] = useState({ name: "", username: "", category: "Просмотры" });
  const [purchaseForm, setPurchaseForm] = useState({ supplierId: "1", product: "TikTok · 10 000 просмотров", quantity: "1", unitPrice: "" });
  const [isDemo, setIsDemo] = useState(true);
  const fileInput = useRef(null);

  const filteredProducts = useMemo(() => products.filter((p) => p.title.toLowerCase().includes(search.toLowerCase())), [products, search]);
  const filteredSuppliers = useMemo(() => suppliers.filter((s) => (s.name + s.username + s.category).toLowerCase().includes(search.toLowerCase())), [suppliers, search]);

  const notify = (message) => {
    setToast(message);
    window.clearTimeout(window.__monitorToast);
    window.__monitorToast = window.setTimeout(() => setToast(""), 3200);
  };

  const handleCsv = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter(Boolean);
      if (lines.length < 2) throw new Error("В файле нет строк с данными");
      const delimiter = lines[0].includes(";") ? ";" : ",";
      const headers = lines[0].split(delimiter).map((x) => x.trim().replace(/^"|"$/g, "").toLowerCase());
      const findCol = (...names) => headers.findIndex((h) => names.some((n) => h.includes(n)));
      const titleCol = findCol("товар", "название", "product", "title");
      const priceCol = findCol("цена", "price", "сумма", "amount");
      const qtyCol = findCol("количество", "заказ", "orders", "qty");
      const revenueCol = findCol("выручка", "revenue", "итого");
      if (titleCol < 0) throw new Error("Не найден столбец с названием товара");
      const imported = lines.slice(1).map((line, i) => {
        const cells = line.split(delimiter).map((x) => x.trim().replace(/^"|"$/g, ""));
        const title = cells[titleCol] || "Без названия";
        const price = priceCol >= 0 ? Number((cells[priceCol] || "").replace(",", ".")) || 0 : 0;
        const sales = qtyCol >= 0 ? Number((cells[qtyCol] || "").replace(",", ".")) || 0 : 0;
        const revenue = revenueCol >= 0 ? Number((cells[revenueCol] || "").replace(",", ".")) || 0 : price * sales;
        return { id: Date.now() + i, title, category: /telegram/i.test(title) ? "Telegram" : /tiktok/i.test(title) ? "TikTok" : "Другое", price, sales, revenue, status: "Импортирован", stock: "—" };
      }).filter((p) => p.title !== "Без названия");
      if (!imported.length) throw new Error("Не удалось распознать товары");
      setProducts(imported);
      setIsDemo(false);
      notify(`Импортировано товаров: ${imported.length}`);
    } catch (error) {
      notify(error.message || "Не удалось прочитать CSV");
    } finally {
      event.target.value = "";
    }
  };

  const addSupplier = (event) => {
    event.preventDefault();
    if (!supplierForm.name.trim() || !supplierForm.username.trim()) {
      notify("Укажи название и username Telegram-бота");
      return;
    }
    const username = supplierForm.username.trim().startsWith("@") ? supplierForm.username.trim() : "@" + supplierForm.username.trim();
    setSuppliers((prev) => [...prev, {
      id: Date.now(), name: supplierForm.name.trim(), username, category: supplierForm.category,
      status: "Требует настройки", stock: "Ожидает подключения", price: "—", checked: "—"
    }]);
    setSupplierForm({ name: "", username: "", category: "Просмотры" });
    setModal("");
    notify("Поставщик добавлен в список. Для мониторинга нужен способ подключения.");
  };

  const createPurchaseRequest = (event) => {
    event.preventDefault();
    const quantity = Math.max(1, Number(purchaseForm.quantity) || 1);
    const unitPrice = Number(String(purchaseForm.unitPrice).replace(",", ".")) || 0;
    const supplier = suppliers.find((s) => String(s.id) === String(purchaseForm.supplierId));
    if (!supplier) return notify("Выбери поставщика");
    if (unitPrice <= 0) return notify("Укажи закупочную цену для расчёта");
    setRequests((prev) => [{
      id: "REQ-" + String(Date.now()).slice(-6),
      supplier: supplier.name,
      username: supplier.username,
      product: purchaseForm.product,
      quantity,
      unitPrice,
      total: quantity * unitPrice,
      status: "Черновик · не отправлен",
      created: new Date().toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    }, ...prev]);
    setModal("");
    notify("Черновик закупки создан. Деньги не списаны, поставщику ничего не отправлено.");
  };

  const currentTitle = activeTab === "sales" ? "Продажи Playerok" : "Закупка и поставщики";
  const currentSubtitle = activeTab === "sales"
    ? "Аналитика магазина, товары и динамика заказов"
    : "Мониторинг Telegram-продавцов и подготовка закупок";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <IconMark />
          <div><span className="brand-name">MONITORING<span>PL</span></span><small>SELLER WORKSPACE</small></div>
        </div>

        <div className="workspace-switch">
          <div className="workspace-avatar">S</div>
          <div className="workspace-info"><strong>SoftZone</strong><span>Мой магазин</span></div>
          <ChevronDown size={15} className="subtle-icon" />
        </div>

        <div className="nav-label">РАБОЧЕЕ ПРОСТРАНСТВО</div>
        <nav className="main-nav">
          <button className={activeTab === "sales" ? "nav-item active" : "nav-item"} onClick={() => { setActiveTab("sales"); setSearch(""); }}>
            <LayoutDashboard size={18} /><span>Продажи Playerok</span><span className="nav-pill">01</span>
          </button>
          <button className={activeTab === "procurement" ? "nav-item active" : "nav-item"} onClick={() => { setActiveTab("procurement"); setSearch(""); }}>
            <ShoppingCart size={18} /><span>Закупка</span><span className="nav-pill">02</span>
          </button>
        </nav>

        <div className="nav-label nav-label-spaced">УПРАВЛЕНИЕ</div>
        <nav className="main-nav">
          <button className="nav-item" onClick={() => notify("Раздел уведомлений будет подключён вместе с реальными источниками данных.")}><Bell size={18} /><span>Уведомления</span><span className="notification-dot" /></button>
          <button className="nav-item" onClick={() => notify("Настройки подключений появятся после выбора способа интеграции.")}><Settings2 size={18} /><span>Настройки</span></button>
        </nav>

        <div className="sidebar-spacer" />
        <div className="sidebar-status">
          <div className="status-orb" />
          <div><strong>Локальный режим</strong><span>Источники не подключены</span></div>
          <CircleHelp size={15} className="subtle-icon" />
        </div>
        <div className="sidebar-user">
          <div className="user-avatar">SZ</div>
          <div><strong>SoftZone</strong><span>Продавец</span></div>
          <MoreHorizontal size={18} className="subtle-icon" />
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumbs"><span>MONITORINGPL</span><ChevronRight size={14} /><strong>{currentTitle}</strong></div>
          <div className="topbar-actions">
            <div className="demo-indicator"><span />{isDemo ? "Демо-данные" : "Импортированные данные"}</div>
            <button className="icon-button top-bell" onClick={() => notify("Новых уведомлений нет")} aria-label="Уведомления"><Bell size={18} /><i /></button>
            <div className="top-avatar">SZ</div>
          </div>
        </header>

        <div className="page-wrap">
          <div className="page-heading-row">
            <SectionTitle
              eyebrow="ПАНЕЛЬ ПРОДАВЦА"
              title={currentTitle}
              description={currentSubtitle}
              action={activeTab === "sales" ? (
                <div className="heading-actions">
                  <input ref={fileInput} type="file" accept=".csv,text/csv" className="hidden-input" onChange={handleCsv} />
                  <button className="button button-secondary" onClick={() => fileInput.current?.click()}><FileUp size={16} /> Импорт CSV</button>
                  <button className="button button-primary" onClick={() => notify("Подключение Playerok появится после выбора официального или разрешённого источника данных.")}><Plus size={16} /> Подключить Playerok</button>
                </div>
              ) : (
                <div className="heading-actions">
                  <button className="button button-secondary" onClick={() => setModal("supplier")}><Plus size={16} /> Добавить поставщика</button>
                  <button className="button button-primary" onClick={() => setModal("purchase")}><ShoppingCart size={16} /> Новая закупка</button>
                </div>
              )}
            />
          </div>

          {activeTab === "sales" ? (
            <>
              <div className="notice-bar">
                <div className="notice-symbol"><AlertCircle size={17} /></div>
                <div><strong>Подключение Playerok ещё не настроено</strong><span>{isDemo ? "Сейчас показана демонстрационная панель. Импортируй CSV, чтобы заменить товары своими данными." : "Показаны данные из последнего CSV-импорта. Автоматическая синхронизация пока не активна."}</span></div>
                <button onClick={() => notify("Для автоматической синхронизации нужен поддерживаемый API или экспорт Playerok.")}>Подробнее <ChevronRight size={14} /></button>
              </div>

              <div className="metrics-grid">
                <MetricCard title="Выручка" value="24 860 ₽" note="к предыдущим 7 дням" change="+18,6%" icon={Wallet} />
                <MetricCard title="Заказы" value="142" note="к предыдущим 7 дням" change="+12,4%" icon={ShoppingBag} tone="blue" />
                <MetricCard title="Средний чек" value="175 ₽" note="за выбранный период" change="+5,2%" icon={CreditCard} tone="green" />
                <MetricCard title="Чистая прибыль" value="—" note="нужны себестоимость и комиссия" change="Нет расчёта" icon={Wallet} tone="orange" />
              </div>

              <div className="dashboard-grid">
                <section className="panel chart-panel">
                  <div className="panel-heading">
                    <div><h2>Динамика продаж</h2><p>Выручка по дням, демонстрационный пример</p></div>
                    <div className="segmented">
                      <button className={period === "7d" ? "selected" : ""} onClick={() => setPeriod("7d")}>7 дней</button>
                      <button className={period === "30d" ? "selected" : ""} onClick={() => setPeriod("30d")}>30 дней</button>
                      <button className={period === "90d" ? "selected" : ""} onClick={() => setPeriod("90d")}>90 дней</button>
                    </div>
                  </div>
                  <div className="chart-legend"><span><i className="legend-dot purple-dot" />Выручка</span><span className="chart-total">24 860 ₽ <small>за период</small></span></div>
                  <div className="chart-holder">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={period === "7d" ? salesSeries : salesSeries.map((x, i) => ({ ...x, revenue: Math.round(x.revenue * (period === "30d" ? 3.8 : 10.4)) }))} margin={{ top: 12, right: 12, left: -18, bottom: 0 }}>
                        <defs><linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#9565ff" stopOpacity={0.28} /><stop offset="100%" stopColor="#9565ff" stopOpacity={0.01} /></linearGradient></defs>
                        <CartesianGrid stroke="#25232e" strokeDasharray="3 5" vertical={false} />
                        <XAxis dataKey="day" axisLine={false} tickLine={false} tick={{ fill: "#777484", fontSize: 11 }} dy={10} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fill: "#777484", fontSize: 11 }} tickFormatter={(v) => v >= 1000 ? (v / 1000) + "к" : v} />
                        <Tooltip contentStyle={{ background: "#17151f", border: "1px solid #343040", borderRadius: 10, color: "#fff", fontSize: 12 }} formatter={(value) => [rub(value), "Выручка"]} />
                        <Area type="monotone" dataKey="revenue" stroke="#a27aff" strokeWidth={2.5} fill="url(#salesFill)" activeDot={{ r: 5, stroke: "#c5aaff", strokeWidth: 3, fill: "#7c4dff" }} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </section>

                <section className="panel insight-panel">
                  <div className="panel-heading"><div><h2>Сводка продавца</h2><p>Ключевые показатели</p></div><button className="icon-button" onClick={() => notify("Здесь появятся настройки сводки")}><MoreHorizontal size={18} /></button></div>
                  <div className="insight-row"><div className="insight-icon violet"><TrendingUp size={17} /></div><div className="insight-copy"><span>Конверсия в заказ</span><strong>—</strong><small>Нужны просмотры карточек</small></div></div>
                  <div className="insight-row"><div className="insight-icon blue"><Boxes size={17} /></div><div className="insight-copy"><span>Активные товары</span><strong>{products.length}</strong><small>Из импортированного списка</small></div></div>
                  <div className="insight-row"><div className="insight-icon orange"><Clock3 size={17} /></div><div className="insight-copy"><span>Среднее время выдачи</span><strong>—</strong><small>Нет данных по заказам</small></div></div>
                  <div className="insight-footer"><Sparkles size={15} /><span>После подключения появятся прогнозы и подсказки по товарам</span></div>
                </section>
              </div>

              <section className="panel table-panel">
                <div className="panel-heading table-heading">
                  <div><h2>Товары магазина</h2><p>Сравнение продаж и выручки по позициям</p></div>
                  <div className="table-actions">
                    <div className="search-field"><Search size={15} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Найти товар..." /></div>
                    <button className="icon-button" onClick={() => setSearch("")} title="Сбросить поиск"><SlidersHorizontal size={17} /></button>
                  </div>
                </div>
                <div className="table-scroll">
                  <table>
                    <thead><tr><th>ТОВАР</th><th>КАТЕГОРИЯ</th><th>ЦЕНА</th><th>ЗАКАЗЫ</th><th>ВЫРУЧКА</th><th>СТАТУС</th></tr></thead>
                    <tbody>
                      {filteredProducts.map((p) => (
                        <tr key={p.id}>
                          <td><div className="product-name"><div className="product-thumb"><Package size={17} /></div><strong>{p.title}</strong></div></td>
                          <td><span className="category-tag">{p.category}</span></td>
                          <td>{rub(p.price)}</td><td>{p.sales}</td><td className="table-strong">{rub(p.revenue)}</td>
                          <td><span className="status-chip"><i />{p.status}</span></td>
                        </tr>
                      ))}
                      {!filteredProducts.length && <tr><td colSpan="6" className="empty-table">Совпадений не найдено</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="table-footer"><span>Показано {filteredProducts.length} из {products.length} товаров</span><span className="demo-footnote">Показатели продаж — пример, не данные Playerok</span></div>
              </section>

              <section className="panel orders-panel">
                <div className="panel-heading"><div><h2>Последние заказы</h2><p>Пример таблицы заказов</p></div><button className="text-button" onClick={() => notify("Полная история заказов появится после подключения Playerok.")}>Вся история <ChevronRight size={14} /></button></div>
                <div className="orders-list">
                  {demoOrders.map((o) => <div className="order-row" key={o.id}><div className="order-icon"><ShoppingBag size={16} /></div><div className="order-main"><strong>{o.item}</strong><span>{o.id} · {o.time}</span></div><strong className="order-amount">{o.amount}</strong><span className={`order-status ${o.status === "Завершён" ? "done" : "pending"}`}>{o.status}</span></div>)}
                </div>
              </section>
            </>
          ) : (
            <>
              <div className="notice-bar supplier-notice">
                <div className="notice-symbol"><Zap size={17} /></div>
                <div><strong>Закупки работают в режиме черновиков</strong><span>Система пока не отправляет команды ботам и не списывает деньги. Сначала нужно настроить индивидуальный протокол каждого поставщика.</span></div>
                <button onClick={() => notify("Автоматизация включается отдельно для каждого поставщика после проверки сценария.")}>Как это работает <ChevronRight size={14} /></button>
              </div>

              <div className="metrics-grid procurement-metrics">
                <MetricCard title="Поставщики" value={String(suppliers.length)} note="добавлено в список" change="—" icon={Store} />
                <MetricCard title="Подключены" value="0" note="ожидают настройки" change="0 активных" icon={Link2} tone="blue" />
                <MetricCard title="Черновики закупок" value={String(requests.length)} note="создано в этой сессии" change="Без оплаты" icon={ShoppingCart} tone="green" />
                <MetricCard title="Мониторинг" value="Ожидание" note="проверка наличия и цены" change="Не запущен" icon={Activity} tone="orange" />
              </div>

              <section className="panel supplier-panel">
                <div className="panel-heading table-heading">
                  <div><h2>Telegram-поставщики</h2><p>Боты, у которых проверяем наличие и закупочную цену</p></div>
                  <div className="table-actions">
                    <div className="search-field"><Search size={15} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Найти поставщика..." /></div>
                    <button className="button button-secondary compact" onClick={() => setModal("supplier")}><Plus size={15} /> Добавить</button>
                  </div>
                </div>
                <div className="table-scroll">
                  <table className="supplier-table">
                    <thead><tr><th>ПОСТАВЩИК</th><th>КАТЕГОРИЯ</th><th>НАЛИЧИЕ</th><th>ЗАКУПОЧНАЯ ЦЕНА</th><th>СОСТОЯНИЕ</th><th>ПОСЛЕДНЯЯ ПРОВЕРКА</th></tr></thead>
                    <tbody>
                      {filteredSuppliers.map((s) => <tr key={s.id}>
                        <td><div className="supplier-name"><div className="telegram-mark">✈</div><div><strong>{s.name}</strong><span>{s.username}</span></div></div></td>
                        <td><span className="category-tag">{s.category}</span></td>
                        <td>{s.stock}</td><td>{s.price}</td>
                        <td><span className="connection-chip"><i />{s.status}</span></td><td className="muted-cell">{s.checked}</td>
                      </tr>)}
                      {!filteredSuppliers.length && <tr><td colSpan="6" className="empty-table">Поставщики не найдены</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="table-footer"><span>Всего поставщиков: {suppliers.length}</span><span className="demo-footnote">Статусы не означают, что боты уже опрашиваются</span></div>
              </section>

              <div className="two-column">
                <section className="panel purchase-panel">
                  <div className="panel-heading"><div><h2>Новая закупка</h2><p>Расчёт себестоимости и маржи до заказа</p></div><div className="panel-head-icon"><ShoppingCart size={17} /></div></div>
                  <div className="purchase-preview">
                    <div className="preview-product"><div className="preview-box"><Package size={21} /></div><div><strong>Выбери позицию</strong><span>Укажи поставщика, количество и цену</span></div></div>
                    <div className="preview-line"><span>Закупочная стоимость</span><strong>—</strong></div>
                    <div className="preview-line"><span>Цена продажи</span><strong>—</strong></div>
                    <div className="preview-line"><span>Потенциальная маржа</span><strong className="muted-cell">—</strong></div>
                    <button className="button button-primary full-button" onClick={() => setModal("purchase")}><Plus size={16} /> Рассчитать закупку</button>
                  </div>
                </section>

                <section className="panel requests-panel">
                  <div className="panel-heading"><div><h2>Заявки на закупку</h2><p>Черновики, созданные в этой сессии</p></div><span className="count-badge">{requests.length}</span></div>
                  {requests.length ? (
                    <div className="requests-list">{requests.slice(0, 4).map((r) => <div className="request-row" key={r.id}><div className="request-indicator"><Clock3 size={16} /></div><div className="request-info"><strong>{r.product}</strong><span>{r.supplier} · {r.quantity} шт. · {r.id}</span></div><div className="request-total"><strong>{rub(r.total)}</strong><span>Черновик</span></div></div>)}</div>
                  ) : (
                    <div className="empty-state"><div className="empty-icon"><FileDown size={21} /></div><strong>Заявок пока нет</strong><span>Создай черновик закупки, чтобы посчитать расходы и ожидаемую маржу</span><button className="text-button" onClick={() => setModal("purchase")}>Создать первую заявку <ChevronRight size={14} /></button></div>
                  )}
                </section>
              </div>

              <EmptyConnector onAdd={() => setModal("supplier")} />
            </>
          )}

          <footer className="page-footer"><span>MONITORINGPL <b>·</b> Seller Workspace</span><span>Изменения хранятся в текущей сессии браузера</span></footer>
        </div>
      </main>

      {modal === "supplier" && (
        <Modal title="Добавить Telegram-поставщика" description="Добавь бота в список. Это ещё не подключает его к мониторингу." onClose={() => setModal("")}>
          <form className="modal-form" onSubmit={addSupplier}>
            <label>Название поставщика<input value={supplierForm.name} onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })} placeholder="Например, Просмотры — опт" /></label>
            <label>Username Telegram-бота<input value={supplierForm.username} onChange={(e) => setSupplierForm({ ...supplierForm, username: e.target.value })} placeholder="@supplier_bot" /></label>
            <label>Категория<select value={supplierForm.category} onChange={(e) => setSupplierForm({ ...supplierForm, category: e.target.value })}><option>Просмотры</option><option>Подписчики</option><option>Цифровые товары</option><option>Игровые товары</option><option>Другое</option></select></label>
            <div className="form-note"><AlertCircle size={15} /><span>Для реального опроса бота нужно определить его команды, формат каталога, способ авторизации и подтверждения заказа.</span></div>
            <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal("")}>Отмена</button><button type="submit" className="button button-primary"><Plus size={15} /> Добавить в список</button></div>
          </form>
        </Modal>
      )}

      {modal === "purchase" && (
        <Modal title="Черновик закупки" description="Рассчитай сумму до отправки заказа поставщику." onClose={() => setModal("")}>
          <form className="modal-form" onSubmit={createPurchaseRequest}>
            <label>Поставщик<select value={purchaseForm.supplierId} onChange={(e) => setPurchaseForm({ ...purchaseForm, supplierId: e.target.value })}>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.username})</option>)}</select></label>
            <label>Товар<input value={purchaseForm.product} onChange={(e) => setPurchaseForm({ ...purchaseForm, product: e.target.value })} placeholder="Название позиции у поставщика" /></label>
            <div className="form-row">
              <label>Количество<input type="number" min="1" step="1" value={purchaseForm.quantity} onChange={(e) => setPurchaseForm({ ...purchaseForm, quantity: e.target.value })} /></label>
              <label>Цена за единицу, ₽<input type="number" min="0" step="0.01" value={purchaseForm.unitPrice} onChange={(e) => setPurchaseForm({ ...purchaseForm, unitPrice: e.target.value })} placeholder="0.00" /></label>
            </div>
            <div className="purchase-total"><span>Итого к закупке</span><strong>{rub((Math.max(1, Number(purchaseForm.quantity) || 1)) * (Number(String(purchaseForm.unitPrice).replace(",", ".")) || 0))}</strong></div>
            <div className="form-note"><ShieldCheck size={15} /><span>Это только локальный черновик. Сообщение боту не отправляется, платёж не выполняется.</span></div>
            <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal("")}>Отмена</button><button type="submit" className="button button-primary"><Check size={15} /> Создать черновик</button></div>
          </form>
        </Modal>
      )}

      {toast && <div className="toast"><Check size={16} /><span>{toast}</span><button onClick={() => setToast("")}><X size={14} /></button></div>}
    </div>
  );
}