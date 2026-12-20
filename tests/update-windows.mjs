import { qaRoot, disposeRoot } from "../tests/qa-root.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, readdir } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import { resolve, join } from "node:path";

import net from "node:net";
import { chromium, expect } from "@playwright/test";

const [, , previous, expected] = process.argv;
if (!previous || !expected)
  throw Error(
    "Supply an older updater-enabled EXE and the expected stable release EXE",
  );
const root = await qaRoot("mortar-update-"),
  exe = join(root, "Mortar.exe");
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
const initial = spawn(exe, [], {
  env: {
    ...process.env,
    MORTAR_DATA_DIR: root,
    WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
  },
  stdio: "ignore",
  windowsHide: true,
});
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
  await page
    .getByRole("button", { name: "Update & Restart" })
    .click({ timeout: 60000 });
  await expect.poll(() => initial.exitCode, { timeout: 120000 }).toBe(0);
  await exit;
  await expect.poll(() => hash(exe), { timeout: 20000 }).toBe(digest);
  [browser, page] = await connect();
  await expect(page.getByLabel("Project title")).toHaveText(title);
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
    "PASS published updater, verified executable digest, relaunched project, saved tracks and theme",
    digest,
  );
} finally {
  await browser?.close().catch(() => {});
  if (initial.exitCode === null) initial.kill();
  // The replacement is a new process. Match its exact private QA path before closing it.
  const script =
    "$target=$env:MORTAR_QA_UPDATE_EXE; Get-Process -Name Mortar -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $target} | ForEach-Object { [void]$_.CloseMainWindow(); if(-not $_.WaitForExit(3000)){$_.Kill()} }; exit 0";
  execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    env: { ...process.env, MORTAR_QA_UPDATE_EXE: exe },
    windowsHide: true,
  });
  await disposeRoot(root);
}
