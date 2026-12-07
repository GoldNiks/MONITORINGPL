const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const isNonEmptyString = (value, maxLength) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;

const isOptionalString = (value, maxLength) =>
  value === undefined || (typeof value === "string" && value.length <= maxLength);

const isFiniteNumber = (value, { min = -Infinity, integer = false } = {}) => {
  if (value === null || value === undefined || typeof value === "boolean" || (typeof value === "string" && value.trim() === "")) {
    return false;
  }
  const number = Number(value);
  return Number.isFinite(number) && number >= min && (!integer || Number.isSafeInteger(number));
};

/**
 * Validate the persisted application document before it can replace the live database.
 * Returns null for a valid document, otherwise a human-readable validation error.
 */
export function normalizeLegacyDatabase(value) {
  if (!isRecord(value) || !Array.isArray(value.offers)) return value;
  return {
    ...value,
    offers: value.offers.map((offer) => {
      if (!isRecord(offer)) return offer;
      const minCandidate = Number(offer.minOrder ?? 1);
      const minOrder = Number.isSafeInteger(minCandidate) && minCandidate >= 1 ? minCandidate : 1;
      const maxCandidate = Number(offer.maxOrder ?? 100);
      let maxOrder = Number.isSafeInteger(maxCandidate) && maxCandidate >= 1 ? maxCandidate : Math.max(100, minOrder);
      if (maxOrder < minOrder) maxOrder = minOrder;
      return { ...offer, minOrder, maxOrder };
    })
  };
}

/**
 * Validate the persisted application document before it can replace the live database.
 * Returns null for a valid document, otherwise a human-readable validation error.
 */
export function validateDatabase(value) {
  if (!isRecord(value)) return "Файл базы данных должен содержать объект.";
  if (!Array.isArray(value.suppliers) || !Array.isArray(value.offers) || !Array.isArray(value.purchases)) {
    return "В базе должны быть массивы площадок, товаров и заявок.";
  }
  if (value.suppliers.length > 1000 || value.offers.length > 100000 || value.purchases.length > 100000) {
    return "В базе слишком много записей.";
  }

  const supplierIds = new Set();
  for (const supplier of value.suppliers) {
    if (!isRecord(supplier) || !isNonEmptyString(supplier.id, 128) ||
        !isNonEmptyString(supplier.name, 200) ||
        (supplier.username !== undefined && supplier.username !== "" &&
          (typeof supplier.username !== "string" || !/^[a-zA-Z0-9_]{5,32}$/.test(supplier.username)))) {
      return "У каждой площадки должны быть уникальный ID, название и корректный Telegram username.";
    }
    if (supplierIds.has(supplier.id)) return "В базе обнаружены повторяющиеся ID площадок.";
    supplierIds.add(supplier.id);

    if (supplier.balance !== undefined && !isFiniteNumber(supplier.balance, { min: 0 })) {
      return "Баланс площадки должен быть конечным неотрицательным числом.";
    }
    if (supplier.apiEnabled !== undefined && typeof supplier.apiEnabled !== "boolean") {
      return "Флаг Partner API площадки должен быть логическим значением.";
    }

    if (supplier.sources !== undefined) {
      if (!Array.isArray(supplier.sources) || supplier.sources.length > 30) {
        return "У площадки должно быть не более 30 источников данных.";
      }
      const sourceIds = new Set();
      for (const source of supplier.sources) {
        if (!isRecord(source) ||
            !isNonEmptyString(source.id, 128) ||
            !["website", "telegram-channel", "rss", "json"].includes(source.type) ||
            !isNonEmptyString(source.url, 2000)) {
          return "У каждого источника должны быть ID, поддерживаемый тип и адрес.";
        }
        if (sourceIds.has(source.id)) return "У площадки обнаружены повторяющиеся ID источников.";
        sourceIds.add(source.id);
        if (source.name !== undefined && !isOptionalString(source.name, 120)) {
          return "Название источника слишком длинное.";
        }
        if (source.enabled !== undefined && typeof source.enabled !== "boolean") {
          return "Флаг активности источника должен быть логическим значением.";
        }
        if (source.intervalMinutes !== undefined &&
            !isFiniteNumber(source.intervalMinutes, { min: 5, integer: true })) {
          return "Интервал источника должен быть целым числом не менее 5 минут.";
        }
        for (const field of ["lastCheckedAt", "lastStatus", "lastError"]) {
          if (!isOptionalString(source[field], 500)) return "Статус источника слишком длинный.";
        }
      }
    }
  }

  const offerIds = new Set();
  for (const offer of value.offers) {
    if (!isRecord(offer) || !isNonEmptyString(offer.id, 128) ||
        !isNonEmptyString(offer.title, 300) ||
        !isNonEmptyString(offer.category, 100) ||
        typeof offer.supplierId !== "string" || !supplierIds.has(offer.supplierId)) {
      return "У каждого товара должны быть уникальный ID, название, категория и существующая площадка.";
    }
    if (offerIds.has(offer.id)) return "В базе обнаружены повторяющиеся ID товаров.";
    offerIds.add(offer.id);

    if (!isFiniteNumber(offer.price, { min: 0 }) ||
        !isFiniteNumber(offer.stock, { min: 0 })) {
      return "Цена и остаток должны быть конечными неотрицательными числами.";
    }
    const minOrder = offer.minOrder === undefined ? 1 : offer.minOrder;
    const maxOrder = offer.maxOrder === undefined ? 100 : offer.maxOrder;
    if (!isFiniteNumber(minOrder, { min: 1, integer: true }) ||
        !isFiniteNumber(maxOrder, { min: 1, integer: true }) ||
        Number(maxOrder) < Number(minOrder)) {
      return "Минимальный и максимальный заказ должны быть целыми числами, причём максимум не меньше минимума.";
    }
    for (const field of ["subtitle", "kind", "description"]) {
      if (!isOptionalString(offer[field], field === "description" ? 10000 : 300)) {
        return "В товаре обнаружено слишком длинное текстовое поле.";
      }
    }
    if (offer.apiAvailable !== undefined && typeof offer.apiAvailable !== "boolean") {
      return "Флаг API товара должен быть логическим значением.";
    }
    if (offer.telegramManaged !== undefined && typeof offer.telegramManaged !== "boolean") {
      return "Флаг управления товаром через Telegram должен быть логическим значением.";
    }
    for (const field of ["manualPriceOverride", "manualStockOverride"]) {
      if (offer[field] !== undefined && typeof offer[field] !== "boolean") {
        return "Флаги ручного закрепления цены и остатка должны быть логическими значениями.";
      }
    }
  }

  const purchaseIds = new Set();
  for (const purchase of value.purchases) {
    if (!isRecord(purchase) || !isNonEmptyString(purchase.id, 128) ||
        !isNonEmptyString(purchase.title, 300)) {
      return "У каждой заявки должны быть уникальный ID и название товара.";
    }
    if (purchaseIds.has(purchase.id)) return "В базе обнаружены повторяющиеся ID заявок.";
    purchaseIds.add(purchase.id);

    if (!isFiniteNumber(purchase.quantity, { min: 1, integer: true }) ||
        !isFiniteNumber(purchase.unitPrice, { min: 0 }) ||
        !isFiniteNumber(purchase.total, { min: 0 })) {
      return "Количество, цена и сумма заявки содержат недопустимые значения.";
    }
    const expectedTotal = Number(purchase.quantity) * Number(purchase.unitPrice);
    if (Math.abs(Number(purchase.total) - expectedTotal) > Math.max(0.01, Math.abs(expectedTotal) * 1e-9)) {
      return "Сумма заявки не совпадает с количеством и ценой.";
    }
    if (purchase.createdAt !== undefined &&
        (typeof purchase.createdAt !== "string" || Number.isNaN(Date.parse(purchase.createdAt)))) {
      return "У заявки указана некорректная дата.";
    }
    for (const field of ["supplier", "username", "memo", "status"]) {
      if (!isOptionalString(purchase[field], field === "memo" ? 5000 : 300)) {
        return "В заявке обнаружено слишком длинное текстовое поле.";
      }
    }
  }

  if (new TextEncoder().encode(JSON.stringify(value)).length > 8 * 1024 * 1024) {
    return "Размер базы превышает 8 МБ.";
  }
  return null;
}
