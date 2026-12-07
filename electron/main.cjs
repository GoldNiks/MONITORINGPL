const { app, BrowserWindow, shell, dialog, safeStorage } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

let apiServer = null;
let mainWindow = null;
let shuttingDown = false;
let logFile = null;
const smokeTestMode = process.argv.includes("--smoke-test");
const PACKAGED_API_PORT = 38471;

function log(...values) {
  const line = new Date().toISOString() + " " + values.map((value) => {
    if (value instanceof Error) return value.stack || value.message;
    if (typeof value === "string") return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }).join(" ") + "\n";
  console.log(line.trimEnd());
  if (logFile) {
    try { fs.appendFileSync(logFile, line, "utf8"); } catch {}
  }
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

async function waitForRenderer(window) {
  const deadline = Date.now() + 20000;
  let lastState = null;

  while (Date.now() < deadline) {
    if (window.isDestroyed()) throw new Error("Окно приложения было закрыто во время запуска.");
    try {
      lastState = await window.webContents.executeJavaScript(
        '(() => { const root = document.getElementById("root"); const app = root?.querySelector(".app"); const error = root?.querySelector(".startup-error"); const rect = app?.getBoundingClientRect(); return { readyState: document.readyState, rootFound: !!root, mounted: !!app && app.dataset.databaseReady === "true" && !!app.querySelector(".top-header") && !!app.querySelector(".workspace") && !!app.querySelector(".statusbar") && !!rect && rect.width > 0 && rect.height > 0, appWidth: rect?.width || 0, appHeight: rect?.height || 0, errorBoundaryVisible: !!error, errorText: error?.querySelector("pre")?.innerText || null, title: document.title }; })()',
        true
      );
    } catch (error) {
      lastState = { probeError: error.message };
    }
    if (lastState?.errorBoundaryVisible) {
      throw new Error("React не смог отрисовать интерфейс: " + (lastState.errorText || "ошибка рендеринга"));
    }
    if (lastState && lastState.mounted) return lastState;
    await pause(250);
  }

  throw new Error("Интерфейс не отрисовался за 20 секунд. Состояние страницы: " + JSON.stringify(lastState));
}

async function runUiFunctionalSmoke(window) {
  const script = `(async () => {
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const setValue = (element, value) => {
      if (!element) throw new Error("Missing UI field while running functional smoke test.");
      const prototype = element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (!setter) throw new Error("Could not set a controlled form field.");
      setter.call(element, String(value));
      element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    };
    const submit = (form, label) => {
      if (!form) throw new Error("Missing " + label + " form.");
      const accepted = form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      return accepted;
    };

    const addSupplierButton = document.querySelector(".add-supplier");
    if (!addSupplierButton) throw new Error("Add supplier button is missing.");
    addSupplierButton.click();
    await pause(100);

    let form = document.querySelector(".modal .form");
    const supplierInputs = form?.querySelectorAll("input");
    if (!supplierInputs || supplierInputs.length < 3) throw new Error("Supplier form fields are missing.");
    setValue(supplierInputs[0], "__AI_SHOP_HUB_SMOKE_SUPPLIER__");
    setValue(supplierInputs[1], "aishop_hub_smoke_bot");
    setValue(supplierInputs[2], "50");
    submit(form, "supplier");
    await pause(250);

    const addOfferButton = document.querySelector(".add-offer");
    if (!addOfferButton) throw new Error("Add offer button is missing after supplier creation.");
    addOfferButton.click();
    await pause(100);

    form = document.querySelector(".modal .form");
    setValue(form?.querySelector('input[placeholder="ChatGPT Plus 1m CDK"]'), "__AI_SHOP_HUB_SMOKE_ITEM__");
    const numberInputs = form?.querySelectorAll('input[type="number"]');
    if (!numberInputs || numberInputs.length < 4) throw new Error("Offer numeric fields are missing.");
    setValue(numberInputs[0], "20.5");
    setValue(numberInputs[1], "5");
    setValue(numberInputs[2], "2");
    setValue(numberInputs[3], "3");
    submit(form, "offer");
    await pause(250);

    const buyButton = document.querySelector(".buy-button");
    if (!buyButton || buyButton.disabled) throw new Error("The new offer is not available for a local request.");
    buyButton.click();
    await pause(100);

    form = document.querySelector(".modal .form");
    const quantityInput = form?.querySelector('input[type="number"]');
    if (!quantityInput) throw new Error("Request quantity input is missing.");
    setValue(quantityInput, "1");
    submit(form, "purchase");
    await pause(100);
    const validationMessage = document.querySelector(".toast")?.innerText || "";
    if (!validationMessage.includes("Количество должно быть целым числом от 2 до 3")) {
      throw new Error("Minimum order validation did not reject quantity 1: " + validationMessage);
    }

    setValue(quantityInput, "2");
    submit(form, "purchase");

    let database = null;
    let supplier = null;
    let offer = null;
    let purchase = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await pause(200);
      const response = await fetch("/api/database");
      if (!response.ok) continue;
      const payload = await response.json();
      database = payload.database;
      supplier = database?.suppliers?.find((item) => item.username === "aishop_hub_smoke_bot");
      offer = database?.offers?.find((item) => item.title === "__AI_SHOP_HUB_SMOKE_ITEM__");
      purchase = offer && database?.purchases?.find((item) => item.offerId === offer.id && Number(item.quantity) === 2);
      if (supplier && offer && purchase) break;
    }

    if (!supplier || !offer || !purchase) {
      throw new Error("Supplier, offer and local request were not all persisted to SQLite.");
    }
    if (Number(purchase.total) !== 41 || Number(offer.stock) !== 5 || Number(supplier.balance) !== 50) {
      throw new Error("Local request changed stock/balance or calculated the wrong total.");
    }

    const secondOfferButton = document.querySelector(".add-offer");
    if (!secondOfferButton) throw new Error("Add offer button is missing for the availability test.");
    secondOfferButton.click();
    await pause(100);
    form = document.querySelector(".modal .form");
    setValue(form?.querySelector('input[placeholder="ChatGPT Plus 1m CDK"]'), "__AI_SHOP_HUB_SMOKE_STOCK_ITEM__");
    const unavailableNumbers = form?.querySelectorAll('input[type="number"]');
    if (!unavailableNumbers || unavailableNumbers.length < 4) throw new Error("Availability test fields are missing.");
    setValue(unavailableNumbers[0], "10");
    setValue(unavailableNumbers[1], "1");
    setValue(unavailableNumbers[2], "2");
    setValue(unavailableNumbers[3], "3");
    submit(form, "unavailable offer");
    await pause(300);

    const unavailableOfferRow = Array.from(document.querySelectorAll(".offer-row"))
      .find((element) => element.innerText.includes("__AI_SHOP_HUB_SMOKE_STOCK_ITEM__"));
    if (unavailableOfferRow) throw new Error("Offer with stock below its minimum order was shown as in stock.");
    const availabilitySummary = document.querySelector(".catalog-foot")?.innerText || "";
    if (!availabilitySummary.includes("В наличии: 1")) {
      throw new Error("In-stock counter does not exclude offers below minimum order: " + availabilitySummary);
    }
    const groupCountBeforeEdit = document.querySelector(".group-count")?.innerText || "";
    if (groupCountBeforeEdit !== "1/2") {
      throw new Error("Filtered group counter should show 1 of 2 offers: " + groupCountBeforeEdit);
    }

    const editButton = document.querySelector(".detail-actions button");
    if (!editButton) throw new Error("Offer edit button is missing.");
    editButton.click();
    await pause(100);
    form = document.querySelector(".modal .form");
    const editNumbers = form?.querySelectorAll('input[type="number"]');
    if (!editNumbers || editNumbers.length < 4) throw new Error("Edit offer numeric fields are missing.");
    setValue(editNumbers[1], "2.5");
    submit(form, "edit fractional stock");
    await pause(300);

    const editedOfferRow = Array.from(document.querySelectorAll(".offer-row"))
      .find((element) => element.innerText.includes("__AI_SHOP_HUB_SMOKE_STOCK_ITEM__"));
    if (!editedOfferRow || !editedOfferRow.innerText.includes("2.5")) {
      throw new Error("Editing a fractional stock value did not make the offer available.");
    }
    const groupCountAfterEdit = document.querySelector(".group-count")?.innerText || "";
    if (groupCountAfterEdit !== "2/2") {
      throw new Error("Group counter did not update after stock edit: " + groupCountAfterEdit);
    }

    let fractionalStockSaved = false;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await pause(150);
      const response = await fetch("/api/database");
      if (!response.ok) continue;
      const payload = await response.json();
      const savedOffer = payload.database?.offers?.find((item) => item.title === "__AI_SHOP_HUB_SMOKE_STOCK_ITEM__");
      if (savedOffer && Number(savedOffer.stock) === 2.5) {
        fractionalStockSaved = true;
        break;
      }
    }
    if (!fractionalStockSaved) throw new Error("Fractional stock edit was not persisted to SQLite.");

    const integrationsButton = [...document.querySelectorAll(".top-actions button")].find((button) => button.innerText.includes("Ключи"));
    if (!integrationsButton) throw new Error("Telegram integrations button is missing.");
    integrationsButton.click();
    await pause(150);
    const telegramPanelMounted = Boolean(document.querySelector(".telegram-panel .telegram-connect-card") && document.querySelector(".telegram-panel .telegram-chat-card"));
    if (!telegramPanelMounted) throw new Error("Telegram connection and message panel did not mount.");

    return {
      supplierCreated: true,
      offerCreated: true,
      minimumOrderValidation: true,
      stockBelowMinimumHidden: true,
      filteredGroupCounter: true,
      fractionalStockEditable: true,
      telegramPanelMounted,
      localRequestCreated: true,
      total: purchase.total,
      stockUnchanged: offer.stock,
      supplierBalanceUnchanged: supplier.balance
    };
  })()`;
  const result = await window.webContents.executeJavaScript(script, true);
  if (!result?.localRequestCreated) throw new Error("Packaged UI functional smoke test returned an invalid result.");
  return result;
}

async function showRendererError(window, error) {
  if (!window || window.isDestroyed()) return;
  const message = escapeHtml(error?.stack || error?.message || String(error));
  const logPath = escapeHtml(logFile || "журнал недоступен");
  const html = [
    '<!doctype html><html lang="ru"><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Ошибка запуска AI Shop Hub</title>',
    '<body style="margin:0;background:#09090b;color:#f4f4f5;font:14px/1.6 Segoe UI,Arial,sans-serif">',
    '<main style="max-width:900px;margin:9vh auto;padding:32px">',
    '<div style="color:#f87171;font-size:12px;letter-spacing:.12em;font-weight:700">AI SHOP HUB · STARTUP ERROR</div>',
    '<h1 style="font-size:28px;margin:12px 0">Не удалось загрузить интерфейс</h1>',
    '<p style="color:#a1a1aa">Приложение запустилось, но React-интерфейс не смог отобразиться. Подробности сохранены в журнале:</p>',
    '<pre style="white-space:pre-wrap;overflow-wrap:anywhere;background:#18181b;border:1px solid #3f3f46;border-radius:10px;padding:18px;color:#fecaca">',
    message,
    '</pre><p style="color:#a1a1aa">Файл журнала: <code>', logPath, '</code></p>',
    '<p style="color:#a1a1aa">Закрой это окно и отправь разработчику текст ошибки и журнал.</p>',
    '</main></body></html>'
  ].join("");

  try {
    await window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    window.show();
  } catch (fallbackError) {
    log("Could not display renderer diagnostic page:", fallbackError);
    dialog.showErrorBox("AI Shop Hub — ошибка интерфейса", String(error?.stack || error));
  }
}

// Avoid black windows caused by incompatible Windows GPU drivers.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-gpu-compositing");

process.on("uncaughtException", (error) => {
  log("Fatal main-process exception:", error);
  if (!smokeTestMode) {
    dialog.showErrorBox("AI Shop Hub — критическая ошибка", error?.stack || error?.message || String(error));
  }
  shutdown().finally(() => app.exit(1));
});
process.on("unhandledRejection", (error) => {
  log("Unhandled main-process rejection:", error);
  if (smokeTestMode) {
    shutdown().finally(() => app.exit(1));
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    showRendererError(mainWindow, new Error("Ошибка фоновой операции: " + (error?.stack || error?.message || String(error))));
  } else {
    dialog.showErrorBox("AI Shop Hub — ошибка запуска", error?.stack || error?.message || String(error));
    app.quit();
  }
});

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      app.setAppUserModelId("com.goldniks.aishophub");

      const logDirectory = process.env.AI_SHOP_HUB_LOG_DIR || path.join(app.getPath("userData"), "logs");
      fs.mkdirSync(logDirectory, { recursive: true });
      logFile = path.join(logDirectory, "ai-shop-hub.log");
      log("Starting AI Shop Hub", { version: app.getVersion(), packaged: app.isPackaged });

      const userDataDirectory = path.join(app.getPath("userData"), "data");
      fs.mkdirSync(userDataDirectory, { recursive: true });
      const databaseFile = path.join(userDataDirectory, "supplier-hub.sqlite");
      const telegramSecretsDirectory = path.join(userDataDirectory, "secrets");
      const telegramAccountFile = path.join(telegramSecretsDirectory, "telegram-account-session.bin");
      const telegramAccountStore = {
        load: () => {
          if (!fs.existsSync(telegramAccountFile)) return null;
          if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows не предоставил защищённое хранилище Telegram-сессии.");
          return safeStorage.decryptString(fs.readFileSync(telegramAccountFile));
        },
        save: (value) => {
          if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows не предоставил защищённое хранилище Telegram-сессии.");
          fs.mkdirSync(telegramSecretsDirectory, { recursive: true });
          fs.writeFileSync(telegramAccountFile, safeStorage.encryptString(String(value)));
        },
        clear: () => {
          fs.rmSync(telegramAccountFile, { force: true });
        }
      };

      const telegramBusinessFile = path.join(telegramSecretsDirectory, "telegram-business-bot.bin");
      const telegramBusinessStore = {
        load: () => {
          if (!fs.existsSync(telegramBusinessFile)) return null;
          if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows не предоставил защищённое хранилище токена Telegram Business-бота.");
          return safeStorage.decryptString(fs.readFileSync(telegramBusinessFile));
        },
        save: (value) => {
          if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows не предоставил защищённое хранилище токена Telegram Business-бота.");
          fs.mkdirSync(telegramSecretsDirectory, { recursive: true });
          fs.writeFileSync(telegramBusinessFile, safeStorage.encryptString(String(value)));
        },
        clear: () => {
          fs.rmSync(telegramBusinessFile, { force: true });
        }
      };

      const { startServer } = await import("../server.js");
      apiServer = await startServer({
        host: "127.0.0.1",
        port: app.isPackaged ? PACKAGED_API_PORT : 3001,
        databaseFile,
        serveStatic: app.isPackaged,
        telegramAccountStore,
        telegramBusinessStore
      });
      log("Local API started", { host: apiServer.host, port: apiServer.port });

      mainWindow = new BrowserWindow({
        width: 1480,
        height: 920,
        minWidth: 1050,
        minHeight: 680,
        show: false,
        autoHideMenuBar: true,
        backgroundColor: "#09090b",
        title: "AI Shop Hub",
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true
        }
      });

      mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith("https://t.me/") || url.startsWith("https://") || url.startsWith("http://")) {
          shell.openExternal(url).catch((error) => log("External link error:", error));
        }
        return { action: "deny" };
      });

      mainWindow.webContents.on("console-message", (_event, details) => {
        if (details && details.level >= 2) {
          log("Renderer console error:", details.message, "at", details.sourceId + ":" + details.lineNumber);
        }
      });
      mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (isMainFrame) log("Main frame failed to load:", { errorCode, errorDescription, validatedURL });
      });
      mainWindow.webContents.on("render-process-gone", (_event, details) => {
        log("Renderer process exited:", details);
        if (smokeTestMode) {
          shutdown().finally(() => app.exit(1));
          return;
        }
        showRendererError(mainWindow, new Error("Процесс интерфейса завершился: " + JSON.stringify(details)));
      });
      mainWindow.on("closed", () => { mainWindow = null; });

      const devUrl = process.env.VITE_DEV_SERVER_URL;
      const appUrl = !app.isPackaged && devUrl
        ? devUrl
        : "http://127.0.0.1:" + apiServer.port + "/";

      log("Loading renderer", appUrl);
      await mainWindow.loadURL(appUrl);

      try {
        const rendererState = await waitForRenderer(mainWindow);
        log("Renderer mounted successfully", rendererState);
        if (smokeTestMode) {
          mainWindow.show();
          await pause(500);
          const visibleState = await mainWindow.webContents.executeJavaScript(
            '(() => { const app = document.querySelector("#root .app"); const rect = app?.getBoundingClientRect(); return { width: rect?.width || 0, height: rect?.height || 0, ready: app?.dataset.databaseReady === "true" }; })()',
            true
          );
          if (!mainWindow.isVisible() || !visibleState.ready || visibleState.width <= 0 || visibleState.height <= 0) {
            throw new Error("Окно Electron не стало видимым или приложение не заняло клиентскую область: " + JSON.stringify(visibleState));
          }
          const renderedImage = await mainWindow.webContents.capturePage();
          const imageSize = renderedImage.getSize();
          const imageBitmap = renderedImage.toBitmap();
          const totalPixels = imageSize.width * imageSize.height;
          if (!totalPixels || imageBitmap.length < totalPixels * 4) {
            throw new Error("Не удалось получить изображение окна Electron для проверки.");
          }
          let visiblePixels = 0;
          for (let offset = 0; offset < totalPixels * 4; offset += 4) {
            const red = imageBitmap[offset];
            const green = imageBitmap[offset + 1];
            const blue = imageBitmap[offset + 2];
            if (Math.abs(red - 9) + Math.abs(green - 9) + Math.abs(blue - 11) > 18) visiblePixels += 1;
          }
          const visiblePixelRatio = visiblePixels / totalPixels;
          if (visiblePixelRatio < 0.005) {
            throw new Error("Снимок окна почти полностью чёрный: " + JSON.stringify({ imageSize, visiblePixelRatio }));
          }
          if (logFile) {
            try { fs.writeFileSync(path.join(path.dirname(logFile), "window-smoke.png"), renderedImage.toPNG()); }
            catch (error) { log("Could not save window smoke screenshot:", error); }
          }
          log("PACKAGED ELECTRON SCREENSHOT CONTENT TEST PASSED", {
            width: imageSize.width,
            height: imageSize.height,
            visiblePixelRatio: Number(visiblePixelRatio.toFixed(4))
          });
          log("PACKAGED ELECTRON VISIBLE WINDOW SMOKE TEST PASSED", visibleState);
          const uiState = await runUiFunctionalSmoke(mainWindow);
          log("PACKAGED ELECTRON UI CRUD SMOKE TEST PASSED", uiState);
          if (smokeTestMode && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.destroy();
            mainWindow = null;
          }
          await shutdown();
          app.exit(0);
          return;
        }
        mainWindow.show();
      } catch (error) {
        log("Renderer did not mount:", error);
        if (smokeTestMode) {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.destroy();
            mainWindow = null;
          }
          await shutdown();
          app.exit(1);
          return;
        }
        await showRendererError(mainWindow, error);
      }

      if (!app.isPackaged) {
        mainWindow.webContents.openDevTools({ mode: "detach" });
      }
    } catch (error) {
      log("AI Shop Hub startup failed:", error);
      if (smokeTestMode) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
          mainWindow = null;
        }
        await shutdown();
        app.exit(1);
        return;
      }
      dialog.showErrorBox(
        "AI Shop Hub не удалось запустить",
        error?.stack || error?.message || String(error)
      );
      await shutdown();
      app.quit();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && !shuttingDown) {
      app.relaunch();
      app.exit(0);
    }
  });

  let allowQuitAfterShutdown = false;
  app.on("before-quit", (event) => {
    if (allowQuitAfterShutdown) return;
    event.preventDefault();
    shutdown().finally(() => {
      allowQuitAfterShutdown = true;
      app.quit();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

let shutdownPromise = null;
function shutdown() {
  if (shutdownPromise) return shutdownPromise;
  shuttingDown = true;
  shutdownPromise = (async () => {
    if (apiServer) {
      const current = apiServer;
      apiServer = null;
      try {
        await current.close();
      } catch (error) {
        log("Error closing local database:", error);
      }
    }
  })();
  return shutdownPromise;
}
