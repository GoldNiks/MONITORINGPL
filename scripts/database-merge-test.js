import assert from "node:assert/strict";
import { mergeDatabaseSnapshots } from "../shared/database-merge.js";

const base = {
  sampleData: false,
  suppliers: [{
    id: "shop",
    name: "Test supplier",
    username: "test_supplier",
    balance: 100,
    lastMonitorStatus: "Ожидает опроса"
  }],
  offers: [{
    id: "tg-main",
    supplierId: "shop",
    title: "GPT Plus",
    category: "ChatGPT & Codex",
    price: 100,
    stock: 10,
    minOrder: 1,
    maxOrder: 10,
    description: "Исходное описание",
    telegramUpdatedAt: "2026-12-06T10:00:00.000Z",
    manualPriceOverride: false,
    manualStockOverride: false
  }],
  purchases: []
};

const local = structuredClone(base);
local.suppliers[0].balance = 75;
local.offers[0].stock = 8;
local.offers[0].manualStockOverride = true;
local.offers[0].description = "Ручное описание";
local.purchases.push({
  id: "REQ-LOCAL",
  title: "GPT Plus",
  quantity: 1,
  unitPrice: 100,
  total: 100
});

const remote = structuredClone(base);
remote.suppliers[0].lastMonitorStatus = "Данные каталога обновлены";
remote.suppliers[0].lastMonitorUpdatedAt = "2026-12-06T10:05:00.000Z";
remote.offers[0].price = 90;
remote.offers[0].stock = 7;
remote.offers[0].telegramUpdatedAt = "2026-12-06T10:05:00.000Z";
remote.offers[0].description = "Ответ поставщика";
remote.offers.push({
  id: "tg-added",
  supplierId: "shop",
  title: "Claude Pro",
  category: "Claude",
  price: 150,
  stock: 4,
  minOrder: 1,
  maxOrder: 100,
  telegramUpdatedAt: "2026-12-06T10:05:00.000Z"
});

const merged = mergeDatabaseSnapshots(base, local, remote);
assert.equal(merged.suppliers[0].balance, 75, "The local balance edit must be retained.");
assert.equal(merged.suppliers[0].lastMonitorStatus, "Данные каталога обновлены", "The remote monitoring status must be retained.");
assert.equal(merged.offers.length, 2, "New offers discovered by Telegram must be retained.");
assert.equal(merged.offers[0].price, 90, "A remote price update must merge when the local price was not edited.");
assert.equal(merged.offers[0].stock, 8, "A local manual stock edit must win over the remote stock update.");
assert.equal(merged.offers[0].manualStockOverride, true, "The local manual stock lock must be retained.");
assert.equal(merged.offers[0].telegramUpdatedAt, "2026-12-06T10:05:00.000Z", "The remote supplier timestamp must be retained.");
assert.equal(merged.offers[0].description, "Ручное описание", "The independent local description edit must be retained.");
assert.equal(merged.offers[1].title, "Claude Pro");
assert.equal(merged.purchases[0].id, "REQ-LOCAL", "Local purchase records must survive a Telegram catalog sync.");

const localPriceEdit = structuredClone(local);
localPriceEdit.offers[0].price = 80;
localPriceEdit.offers[0].manualPriceOverride = true;
const mergedSameField = mergeDatabaseSnapshots(base, localPriceEdit, remote);
assert.equal(mergedSameField.offers[0].price, 80, "An explicit local edit wins when both sides change the same field.");
assert.equal(mergedSameField.offers[0].manualPriceOverride, true);

const localDelete = structuredClone(base);
localDelete.offers = [];
const mergedDelete = mergeDatabaseSnapshots(base, localDelete, remote);
assert.equal(mergedDelete.offers.some((offer) => offer.id === "tg-main"), false, "An explicit local deletion must win over a concurrent update.");
assert.equal(mergedDelete.offers.some((offer) => offer.id === "tg-added"), true, "Remote additions must still be retained.");

const localAdd = structuredClone(base);
localAdd.offers.push({
  id: "manual-added",
  supplierId: "shop",
  title: "Manual item",
  category: "Other",
  price: 10,
  stock: 2,
  minOrder: 1,
  maxOrder: 10
});
const mergedAdds = mergeDatabaseSnapshots(base, localAdd, remote);
assert.equal(mergedAdds.offers.some((offer) => offer.id === "manual-added"), true, "Local additions must be retained.");
assert.equal(mergedAdds.offers.some((offer) => offer.id === "tg-added"), true, "Remote additions must be retained.");

console.log("PASS: Three-way merge protects local edits and retains concurrent Telegram catalog changes.");
