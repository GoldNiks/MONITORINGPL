# Integration contracts

Build each integration behind a server-side adapter. UI components must never call vendor services directly.

## Playerok adapter

Normalized entities:

- `Listing`: external_id, title, category, price, status, stock_hint, updated_at
- `Order`: external_id, listing_id, status, gross_amount, platform_fee, created_at, completed_at
- `SellerSnapshot`: collected_at, balance (optional), rating (optional), review_count (optional), active_listing_count

A connector must declare its authentication method, supported scopes, rate limits, pagination strategy, and freshness timestamp. Prefer an official documented integration or a seller export. Do not reverse engineer private endpoints or store a user's Playerok password in the app.

## Telegram supplier adapter

Each supplier adapter must define:

- Telegram peer / bot username
- Supported transport (vendor API, Bot API bot-to-bot, or explicitly approved account-client integration)
- Catalogue request and response parser
- Product identity mapping
- Stock/availability parser
- Price and currency parser
- Request interval and rate limits
- Purchase draft format and confirmation requirements
- Failure states: timeout, blocked, unsupported transport, stale price, out of stock, ambiguous product

Telegram Bot API bot-to-bot private messaging is available only when both bots have enabled Bot-to-Bot Communication Mode. A supplier that does not support a viable transport must remain marked as not connected; never infer stock or prices.

## Purchasing safety

1. Polling and parsing are read-only.
2. Price/stock changes are stored with timestamps and source message identifiers.
3. Before placing an order, re-check price and availability.
4. Never submit a payment automatically in the initial release.
5. The user must review supplier, exact SKU, quantity, unit price, total, and delivery method before an order is sent.
6. Every purchase attempt must have an idempotency key and an audit record.
