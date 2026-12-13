const {
  app,
  BrowserWindow,
  dialog,
  Menu,
  session,
  safeStorage,
} = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { randomBytes } = require("node:crypto");
const { mediaTools } = require("./media-tools.cjs");
const fs = require("node:fs/promises");
const externalData = process.env.MORTAR_DESKTOP_DATA_DIR;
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
        "Mortar could not start",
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
    title: "Mortar",
    backgroundColor: "#0E1015",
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
  const locationFile = path.join(userData, "library-location.json");
  const defaultProjects = path.join(userData, "projects");
  let projects = defaultProjects;
  try {
    const name = JSON.parse(await fs.readFile(locationFile, "utf8"));
    if (/^library-[a-f0-9-]+$/.test(name)) projects = path.join(userData, name);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  globalThis.mortarPickLibrary = async (validate) => {
    const result = await dialog.showOpenDialog(win, {
      title: "Import a previous projects folder",
      properties: ["openDirectory"],
    });
    if (result.canceled) return false;
    let folder = result.filePaths[0];
    if (!(await fs.stat(path.join(folder, "project.json")).catch(() => null)))
      folder = path.join(folder, "projects");
    const saved = JSON.parse(
      await fs.readFile(path.join(folder, "project.json"), "utf8"),
    );
    validate(saved);
    if (
      !(await fs.stat(path.join(folder, "assets")).then((s) => s.isDirectory()))
    )
      throw Error("Choose a projects folder with its original assets");
    const id = "library-" + require("node:crypto").randomUUID(),
      target = path.join(userData, id);
    await fs.mkdir(target);
    try {
      await fs.cp(path.join(folder, "assets"), path.join(target, "assets"), {
        recursive: true,
      });
      await fs.copyFile(
        path.join(folder, "project.json"),
        path.join(target, "project.json"),
      );
      const tmp = locationFile + ".tmp";
      await fs.writeFile(tmp, JSON.stringify(id));
      await fs.rename(tmp, locationFile);
    } catch (e) {
      await fs.rm(target, { recursive: true, force: true });
      throw e;
    }
    setTimeout(() => {
      app.relaunch({
        execPath: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
        args: [],
      });
      app.quit();
    }, 700);
    return true;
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
    MORTAR_ROOT: studio,
    MORTAR_DATA_DIR: projects,
    MORTAR_PREFERENCES_DIR: userData,
    MORTAR_PORT: "0",
    MORTAR_SESSION: secret,
  });
  if (safeStorage.isEncryptionAvailable()) globalThis.mortarVault = safeStorage;
  backend = await import(pathToFileURL(path.join(studio, "server.mjs")).href);
  const origin = backend.address;
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((contents, permission, reply, details) =>
    reply(
      contents === win.webContents &&
        new URL(contents.getURL()).origin === origin &&
        permission === "media" &&
        !details.mediaTypes?.includes("video"),
    ),
  );
  ses.setPermissionCheckHandler(
    (contents, permission, requestingOrigin, details) =>
      contents === win.webContents &&
      permission === "media" &&
      new URL(requestingOrigin).origin === origin &&
      details.mediaType !== "video",
  );
  ses.webRequest.onBeforeSendHeaders(
    { urls: [origin + "/*"] },
    (details, done) => {
      details.requestHeaders["X-Mortar-Session"] = secret;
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
      message: "Changes are still saving. Close Mortar?",
    });
    if (choice === 1) event.preventDefault();
  });
  await win.loadURL(origin);
}
