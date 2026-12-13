const { app, BrowserWindow, dialog, Menu, session } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomBytes } = require("node:crypto");
const { mediaTools } = require("./media-tools.cjs");
const fs = require("node:fs/promises");
const externalData = process.env.CUTROOM_DESKTOP_DATA_DIR;
if (externalData) app.setPath("userData", path.resolve(externalData));
let window,
  backend,
  quitting = false;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (backend && !quitting) {
      event.preventDefault();
      quitting = true;
      backend.close().finally(() => app.quit());
    }
  });
  app
    .whenReady()
    .then(launch)
    .catch((e) => {
      dialog.showErrorBox(
        "Cutroom could not start",
        e.message +
          "\n\nFor offline setup, place ffmpeg.exe and ffprobe.exe in a media-tools folder beside the portable executable.",
      );
      app.quit();
    });
}
async function launch() {
  Menu.setApplicationMenu(null);
  const userData = app.getPath("userData");
  await fs.mkdir(userData, { recursive: true });
  const win = (window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 850,
    minHeight: 650,
    title: "Cutroom",
    backgroundColor: "#101113",
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false,
    },
  }));
  const welcome = path.join(__dirname, "startup.html");
  await win.loadFile(welcome);
  const progress = (text) => {
    if (!win.isDestroyed())
      void win.webContents
        .executeJavaScript(
          'document.querySelector("p").textContent=' + JSON.stringify(text),
        )
        .catch(() => {});
  };
  const tools = await mediaTools(
    userData,
    process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath),
    progress,
  );
  if (win.isDestroyed()) return;
  progress("Opening your timeline…");
  const studio = path.join(process.resourcesPath, "studio");
  const secret = randomBytes(32).toString("hex");
  Object.assign(process.env, {
    FFMPEG_PATH: tools[0],
    FFPROBE_PATH: tools[1],
    CUTROOM_ROOT: studio,
    CUTROOM_DATA_DIR: path.join(userData, "projects"),
    CUTROOM_PORT: "0",
    CUTROOM_SESSION: secret,
  });
  backend = await import(pathToFileURL(path.join(studio, "server.mjs")).href);
  const origin = backend.address;
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_c, _p, reply) => reply(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeSendHeaders(
    { urls: [origin + "/*"] },
    (details, done) => {
      details.requestHeaders["X-Cutroom-Session"] = secret;
      done({ requestHeaders: details.requestHeaders });
    },
  );
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  win.webContents.on("will-prevent-unload", (event) => {
    // Keep the window open unless the user explicitly discards pending writes.
    const choice = dialog.showMessageBoxSync(win, {
      type: "question",
      buttons: ["Keep editing", "Discard and close"],
      defaultId: 0,
      cancelId: 0,
      message: "Changes are still saving. Close Cutroom?",
    });
    if (choice === 1) event.preventDefault();
  });
  await win.loadURL(origin);
}
