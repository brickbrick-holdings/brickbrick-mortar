import { qaRoot, disposeRoot } from "../tests/qa-root.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, readdir, writeFile } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import { resolve, join, basename } from "node:path";

import net from "node:net";
import { chromium, expect } from "@playwright/test";

const [, , previous, expected] = process.argv;
if (!previous || !expected)
  throw Error(
    "Supply an older updater-enabled EXE and the expected stable release EXE",
  );
import pkg from "../package.json" with { type: "json" };
const stageTest = process.argv.includes("--stage-test");
const mode = process.argv[4] === "--stage-test" ? undefined : process.argv[4];
if (!mode) {
  for (const layout of ["portable", "installed", "custom"])
    execFileSync(
      process.execPath,
      [
        process.argv[1],
        previous,
        expected,
        layout,
        ...(stageTest ? ["--stage-test"] : []),
      ],
      { stdio: "inherit", windowsHide: true },
    );
  process.exit(0);
}
const root = await qaRoot("mortar-update-"),
  exe = join(
    root,
    mode === "portable" ? "Mortar-0.7.0-windows-x64.exe" : "mortar.exe",
  ),
  next =
    mode === "portable"
      ? join(root, "Mortar-" + pkg.version + "-windows-x64.exe")
      : exe;
const key =
  "HKCU\\Software\\BrickBrick\\Mortar\\UpdateTests\\" + basename(root);
const registry = (...args) =>
  execFileSync("reg.exe", args, { windowsHide: true, encoding: "utf8" });
if (mode === "installed") {
  await writeFile(join(root, "Uninstall.exe"), "QA layout only");
  for (const [name, v] of [
    ["InstallLocation", root],
    ["DisplayVersion", "0.7.0"],
  ])
    registry("ADD", key, "/v", name, "/t", "REG_SZ", "/d", v, "/f");
}
await copyFile(resolve(previous), exe);
// Since 0.8, a fresh native profile starts with an empty sequence.
const title = "Untitled sequence";
const hash = async (p) => {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(p)) h.update(chunk);
  return h.digest("hex");
};
const digest = await hash(resolve(expected));
assert.notEqual(await hash(exe), digest);
const port = await new Promise((done) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => {
    const n = s.address().port;
    s.close(() => done(n));
  });
});
const url = "http://127.0.0.1:" + port;
async function connect() {
  await expect
    .poll(
      () =>
        fetch(url + "/json/list")
          .then((r) => r.json())
          .then((list) => list.some((p) => p.url.includes("tauri.localhost")))
          .catch(() => false),
      { timeout: 45000 },
    )
    .toBe(true);
  const b = await chromium.connectOverCDP(url);
  return [b, b.contexts()[0].pages()[0]];
}
const launch = {
  env: {
    ...process.env,
    MORTAR_DATA_DIR: root,
    WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
  },
  stdio: "ignore",
  windowsHide: true,
};
const initial = spawn(exe, [], launch);
const exit = new Promise((done) => initial.once("exit", done));
let browser, page;
try {
  [browser, page] = await connect();
  await expect(page.getByLabel("Project title")).toHaveText(title, {
    timeout: 60000,
  });
  const projectId = () =>
    page.evaluate(
      async () =>
        (await window.__TAURI__.core.invoke("load_project")).project.projectId,
    );
  const id = await projectId();
  assert.ok(id);
  const before = await page.locator(".nle-lane").count();
  await page.getByLabel("Add visual track").click();
  await expect(page.locator(".nle-lane")).toHaveCount(before + 1);
  const tracks = await page.locator(".nle-lane").count();
  await page.getByLabel("Toggle theme").click();
  const theme = await page.locator("html").getAttribute("data-theme");
  if (stageTest) {
    // Exercise the actual installer stage before a stable feed exists. The
    // published run below also tests discovery, signature and download.
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() =>
              window.__TAURI__.core.invoke("load_project"),
            )
          ).project.tracks.length,
      )
      .toBe(tracks);
    await browser.close();
    initial.kill();
    await exit;
    const stage = join(root, ".mortar-stage-" + randomUUID() + ".exe");
    await copyFile(resolve(expected), stage);
    const child = spawn(stage, ["--mortar-install", basename(exe)], launch);
    await expect.poll(() => child.exitCode, { timeout: 20000 }).toBe(0);
  } else {
    await page
      .getByRole("button", { name: "Update & Restart" })
      .click({ timeout: 60000 });
    await expect.poll(() => initial.exitCode, { timeout: 120000 }).toBe(0);
    await exit;
  }
  await expect
    .poll(() => hash(next).catch(() => ""), { timeout: 20000 })
    .toBe(digest);
  if (next !== exe) assert(!(await readdir(root)).includes(basename(exe)));
  [browser, page] = await connect();
  await expect(page.getByLabel("Project title")).toHaveText(title);
  await expect(
    page.getByText("Updated to Mortar v" + pkg.version, { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Mortar v" + pkg.version + " | " + title);
  await expect
    .poll(() =>
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "Get-Process | Where-Object {$_.Path -eq $env:MORTAR_QA_UPDATE_EXE} | Select-Object -ExpandProperty MainWindowTitle",
        ],
        {
          encoding: "utf8",
          windowsHide: true,
          env: { ...process.env, MORTAR_QA_UPDATE_EXE: next },
        },
      ).trim(),
    )
    .toBe("Mortar v" + pkg.version + " | " + title);
  await page
    .getByRole("button", { name: "Settings", exact: true })
    .first()
    .click();
  const about = page.locator(".about15");
  await expect(about).toContainText("Mortar v" + pkg.version);
  await expect(about).toContainText(
    mode === "installed" ? "Installed" : "Portable",
  );
  if (mode === "installed")
    assert.ok(
      registry("QUERY", key, "/v", "DisplayVersion")
        .trim()
        .endsWith(pkg.version),
    );
  await page.keyboard.press("Escape");
  assert.equal(await projectId(), id);
  await expect(page.locator(".nle-lane")).toHaveCount(tracks);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  assert.equal(
    await page.evaluate(() => window.__TAURI__.core.invoke("check_update")),
    null,
  );
  await expect
    .poll(
      () =>
        readdir(root).then(
          (xs) => xs.filter((x) => x.startsWith(".mortar-stage-")).length,
        ),
      { timeout: 12000 },
    )
    .toBe(0);
  console.log(
    stageTest ? "PASS installer stage" : "PASS published updater",
    mode,
    "version, title, toast, executable digest, project, tracks, theme",
    digest,
  );
} finally {
  await browser?.close().catch(() => {});
  if (initial.exitCode === null) initial.kill();
  // The replacement is a new process. Match its exact private QA path before closing it.
  const script =
    "$target=$env:MORTAR_QA_UPDATE_EXE; Get-Process -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $target} | ForEach-Object { [void]$_.CloseMainWindow(); if(-not $_.WaitForExit(3000)){$_.Kill()} }; exit 0";
  execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    env: { ...process.env, MORTAR_QA_UPDATE_EXE: next },
    windowsHide: true,
  });
  if (mode === "installed") registry("DELETE", key, "/f");
  await disposeRoot(root);
}
