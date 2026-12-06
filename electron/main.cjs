const { app, BrowserWindow, shell, dialog } = require("electron");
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

      const { startServer } = await import("../server.js");
      apiServer = await startServer({
        host: "127.0.0.1",
        port: app.isPackaged ? PACKAGED_API_PORT : 3001,
        databaseFile,
        serveStatic: app.isPackaged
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
          log("PACKAGED ELECTRON VISIBLE WINDOW SMOKE TEST PASSED", visibleState);
          await shutdown();
          app.exit(0);
          return;
        }
        mainWindow.show();
      } catch (error) {
        log("Renderer did not mount:", error);
        if (smokeTestMode) {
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
