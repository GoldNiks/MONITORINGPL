import assert from "node:assert/strict";
import { parseSupplierCatalog } from "../shared/telegram-parser.js";

const basic = parseSupplierCatalog("ChatGPT Plus 1 month — 290 ₽ — остаток: 15 шт");
assert.equal(basic.length, 1);
assert.deepEqual(
  { title: basic[0].title, price: basic[0].price, stock: basic[0].stock },
  { title: "ChatGPT Plus 1 month", price: 290, stock: 15 }
);

const labelled = parseSupplierCatalog("Claude Pro — цена: 450 руб. в наличии");
assert.equal(labelled.length, 1);
assert.equal(labelled[0].title, "Claude Pro");
assert.equal(labelled[0].price, 450);
assert.equal(labelled[0].stock, 1, "An explicit in-stock marker should map to one available unit when quantity is omitted");

const unavailable = parseSupplierCatalog("Gemini Advanced - 300 ₽ - нет в наличии");
assert.equal(unavailable.length, 1);
assert.equal(unavailable[0].price, 300);
assert.equal(unavailable[0].stock, 0);

const trailingUnit = parseSupplierCatalog("Perpetual access — 90 ₽ — 15 шт.");
assert.equal(trailingUnit[0]?.stock, 15, "A quantity written before the Russian unit suffix must be parsed");

const suffixTitle = parseSupplierCatalog("290 ₽ — GPT Plus — остаток: 7");
assert.deepEqual(
  suffixTitle.map(({ title, price, stock }) => ({ title, price, stock })),
  [{ title: "GPT Plus", price: 290, stock: 7 }],
  "The parser must handle supplier button captions that put the price before the product name"
);
const keyboardCatalog = parseSupplierCatalog([
  "Выберите товар",
  "ChatGPT Plus — 290 ₽ — остаток: 12",
  "Claude Pro — 450 ₽ — остаток: 5"
].join("\\n"));
assert.equal(keyboardCatalog.length, 2, "Product rows exposed only as keyboard labels must be parseable");

const multi = parseSupplierCatalog([
  "Каталог поставщика",
  "• ChatGPT Plus — 399 ₽ — остаток: 8",
  "• Claude Pro — 499 ₽ — stock: 12",
  "• Gemini Advanced — 299 ₽ — доступно",
  "Баланс: 2500 ₽"
].join("\n"));
assert.equal(multi.length, 3, "The parser should ignore menu headings and account balance lines");
assert.deepEqual(multi.map((row) => row.price), [399, 499, 299]);
assert.deepEqual(multi.map((row) => row.stock), [8, 12, 1]);

assert.equal(parseSupplierCatalog("Подписка без цены").length, 0);
assert.equal(parseSupplierCatalog("ChatGPT Plus — 5 USD — stock: 10").length, 0);
assert.equal(parseSupplierCatalog("Оплатить заказ на 500 ₽").length, 0);
assert.equal(parseSupplierCatalog("Claude Pro\nБаланс: 5000 ₽").length, 0, "A supplier account balance must not be assigned to the preceding product");
const titledDescription = parseSupplierCatalog("ChatGPT Plus\nДоступ на 30 дней\nЦена: 250 ₽");
assert.equal(titledDescription[0]?.title, "ChatGPT Plus", "Product descriptions must not overwrite the pending product title");
assert.equal(parseSupplierCatalog("ChatGPT Plus — 290 ₽\nChatGPT Plus — 290 ₽").length, 1, "Duplicate product lines must be collapsed");

const multiLineBlocks = parseSupplierCatalog([
  "ChatGPT Plus 1 month",
  "Цена: 290 ₽",
  "Остаток: 15 шт.",
  "Claude Pro",
  "450 руб.",
  "Доступно: 8",
  "Баланс: 5000 ₽"
].join("\n"));
assert.equal(multiLineBlocks.length, 2, "Multi-line supplier product blocks must be recognized");
assert.deepEqual(
  multiLineBlocks.map(({ title, price, stock }) => ({ title, price, stock })),
  [
    { title: "ChatGPT Plus 1 month", price: 290, stock: 15 },
    { title: "Claude Pro", price: 450, stock: 8 }
  ]
);

console.log("PASS: Telegram supplier price and stock parser.");
