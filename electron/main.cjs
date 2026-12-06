const { app, BrowserWindow, shell, dialog } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

let apiServer = null;
let mainWindow = null;
let shuttingDown = false;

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

      const userDataDirectory = path.join(app.getPath("userData"), "data");
      fs.mkdirSync(userDataDirectory, { recursive: true });
      const databaseFile = path.join(userDataDirectory, "supplier-hub.sqlite");

      const { startServer } = await import("../server.js");
      apiServer = await startServer({
        host: "127.0.0.1",
        port: app.isPackaged ? 0 : 3001,
        databaseFile,
        serveStatic: app.isPackaged
      });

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
          shell.openExternal(url).catch((error) => console.error("External link error:", error));
        }
        return { action: "deny" };
      });

      mainWindow.once("ready-to-show", () => mainWindow?.show());
      mainWindow.on("closed", () => { mainWindow = null; });

      const devUrl = process.env.VITE_DEV_SERVER_URL;
      if (!app.isPackaged && devUrl) {
        await mainWindow.loadURL(devUrl);
      } else {
        await mainWindow.loadURL(`http://127.0.0.1:${apiServer.port}`);
      }

      if (!app.isPackaged) {
        mainWindow.webContents.openDevTools({ mode: "detach" });
      }
    } catch (error) {
      console.error("AI Shop Hub startup failed:", error);
      dialog.showErrorBox(
        "AI Shop Hub не удалось запустить",
        error?.stack || error?.message || String(error)
      );
      await shutdown();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && !shuttingDown) {
      app.relaunch();
      app.exit(0);
    }
  });

  app.on("before-quit", () => {
    shutdown();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (apiServer) {
    const current = apiServer;
    apiServer = null;
    try {
      await current.close();
    } catch (error) {
      console.error("Error closing local database:", error);
    }
  }
}
