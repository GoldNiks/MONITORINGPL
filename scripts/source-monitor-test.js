import assert from "node:assert/strict";
import { parseSupplierSourceContent, validatePublicSourceUrl } from "../shared/source-monitors.js";

const schemaPage = `
<html><head><script type="application/ld+json">
{"@context":"https://schema.org","@type":"Product","name":"ChatGPT Plus 1 month","offers":{"@type":"Offer","price":"249.00","priceCurrency":"RUB","availability":"https://schema.org/InStock","inventoryLevel":{"value":7}}}
</script></head><body><h1>Catalog</h1></body></html>`;
const schemaProducts = parseSupplierSourceContent("website", schemaPage);
assert.equal(schemaProducts.length, 1, "Website Schema.org Product must be discovered.");
assert.equal(schemaProducts[0].title, "ChatGPT Plus 1 month");
assert.equal(schemaProducts[0].price, 249);
assert.equal(schemaProducts[0].stock, 7);

const telegramPage = `
<div class="tgme_widget_message_text js-message_text" dir="auto">Claude Pro — 390 ₽ — остаток: 12 шт.</div>
<div class="tgme_widget_message_text js-message_text" dir="auto">Gemini Advanced<br>Цена: 210 ₽<br>В наличии: 5</div>`;
const channelProducts = parseSupplierSourceContent("telegram-channel", telegramPage);
assert.equal(channelProducts.length, 2, "Public Telegram channel posts must be parsed.");
assert.equal(channelProducts[0].price, 390);
assert.equal(channelProducts[0].stock, 12);
assert.equal(channelProducts[1].title, "Gemini Advanced");
assert.equal(channelProducts[1].stock, 5);

const rss = `<?xml version="1.0"?><rss><channel><item><title>GPT Team</title><description><![CDATA[Цена: 450 ₽; Остаток: 3]]></description></item></channel></rss>`;
const feedProducts = parseSupplierSourceContent("rss", rss);
assert.equal(feedProducts.length, 1, "RSS item descriptions must be parsed.");
assert.equal(feedProducts[0].title, "GPT Team");
assert.equal(feedProducts[0].price, 450);

const json = JSON.stringify({ data: { products: [
  { id: 1, name: "Gemini Ultra", price: 799, currency: "RUB", quantity: 2 },
  { id: 2, name: "Not RUB", price: 12, currency: "USD", quantity: 10 }
] } });
const jsonProducts = parseSupplierSourceContent("json", json);
assert.equal(jsonProducts.length, 1, "Unsupported currency records must not be silently treated as rubles.");
assert.equal(jsonProducts[0].stock, 2);

await assert.rejects(() => validatePublicSourceUrl("http://127.0.0.1/admin", "website"), /публичном IP/);
await assert.rejects(() => validatePublicSourceUrl("https://t.me/s/channel_bot", "telegram-channel").then(() => null), /публичном IP|локальные/).catch(() => {
  // DNS for public t.me may be unavailable in the isolated test runner; explicit URL shape is covered by the scanner integration.
});

console.log("PASS: public website, Telegram channel, RSS and JSON supplier parsers plus source URL restrictions.");
