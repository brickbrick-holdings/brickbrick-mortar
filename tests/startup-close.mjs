import { qaRoot, disposeRoot } from "../tests/qa-root.mjs";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, link, access } from "node:fs/promises";

import { join, resolve } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";
const exe = resolve(
  process.env.MORTAR_QA_EXE || "release/v0.15.0/Mortar-0.15.0-windows-x64.exe",
);
const ps = (script) =>
  execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, encoding: "utf8" },
  ).trim();
const exists = async (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const manual = process.argv.includes("--manual");
for (const mode of manual
  ? ["stalled-probe"]
  : [
      "blocked-download",
      "stalled-probe",
      "skip-and-retry",
      "dirty-quit",
      "export-quit",
    ]) {
  if (process.argv.includes("--guarded") && !mode.endsWith("-quit")) continue;
  const root = await qaRoot("mortar-close-");
  await writeFile(join(root, "legacy.enabled"), "1");
  const pidFile = join(root, "probe.pid");
  let proxy;
  const port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const n = s.address().port;
      s.close(() => resolve(n));
    });
  });
  let contacted = 0;
  const sockets = new Set();
  if (mode !== "stalled-probe") {
    proxy = net.createServer((socket) => {
      contacted++;
      socket.on("error", () => {});
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      if (mode === "skip-and-retry")
        socket.end("HTTP/1.1 502 Test failure\r\nContent-Length: 0\r\n\r\n");
    });
    await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  } else {
    // A deliberately stalled media child makes the native-window shutdown regression deterministic.
    const dir = join(root, "tools", "ffmpeg-9.1");
    await mkdir(dir, { recursive: true });
    await link(resolve(".tools/ffmpeg.exe"), join(dir, "ffmpeg.exe"));
    const src = join(root, "Probe.cs");
    await writeFile(
      src,
      'using System;using System.IO;using System.Diagnostics;using System.Threading;class Probe{static void Main(){var exe=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"ffmpeg.exe");var args=new ProcessStartInfo(exe,"-nostdin -v error -re -f lavfi -i anullsrc -f null -");args.UseShellExecute=false;args.CreateNoWindow=true;var ff=Process.Start(args);File.WriteAllText(Environment.GetEnvironmentVariable("MORTAR_QA_PROBE_PID"),Process.GetCurrentProcess().Id+" "+ff.Id);ff.WaitForExit();}}',
    );
    execFileSync(
      join(
        process.env.WINDIR,
        "Microsoft.NET",
        "Framework64",
        "v4.0.30319",
        "csc.exe",
      ),
      ["/nologo", "/target:exe", "/out:" + join(dir, "ffprobe.exe"), src],
      { windowsHide: true },
    );
  }
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      MORTAR_DATA_DIR: root,
      MORTAR_QA_PROBE_PID: pidFile,
      WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
      ...(proxy
        ? {
            HTTPS_PROXY: "http://127.0.0.1:" + proxy.address().port,
            HTTP_PROXY: "http://127.0.0.1:" + proxy.address().port,
            NO_PROXY: "127.0.0.1,localhost",
          }
        : {}),
    },
    stdio: "ignore",
  });
  const closed = new Promise((r) => child.once("exit", r));
  let browser;
  try {
    const t = Date.now();
    await expect
      .poll(
        () =>
          fetch("http://127.0.0.1:" + port + "/json/list")
            .then((r) => r.json())
            .then((x) => x.length)
            .catch(() => 0),
        { timeout: 20000 },
      )
      .toBeGreaterThan(0);
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
    const page = browser.contexts()[0].pages()[0];
    await page
      .getByRole("separator", { name: "Resize timeline" })
      .waitFor({ timeout: 10000 });
    const shellMs = Date.now() - t;
    let childPids = [];
    if (mode === "skip-and-retry") {
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await retry.click({ timeout: 30000 });
      await retry.waitFor();
      await page
        .getByRole("button", { name: "Skip example / Open blank project" })
        .click();
      await expect(page.locator(".setup-notice")).toHaveCount(0);
      await expect(page.getByLabel("Project title")).toHaveText(
        "Untitled sequence",
      );
    }
    if (mode === "stalled-probe") {
      await expect.poll(() => exists(pidFile), { timeout: 15000 }).toBe(true);
      childPids = (await readFile(pidFile, "utf8"))
        .trim()
        .split(" ")
        .map(Number);
      assert.ok(
        childPids.length === 2 &&
          childPids.every((p) => Number.isInteger(p) && p > 0),
      );
    }
    if (mode === "blocked-download") {
      await expect.poll(() => contacted).toBeGreaterThan(0);
      await expect(
        page.getByText("Connecting to the FFmpeg download"),
      ).toBeVisible();
    }
    const guarded = mode === "dirty-quit" || mode === "export-quit";
    if (guarded) {
      await page
        .getByRole("button", { name: "Skip example / Open blank project" })
        .click();
      await page.keyboard.press("t");
      await expect
        .poll(() =>
          page.evaluate(
            async () =>
              (
                await window.__TAURI__.core.invoke("load_project")
              ).project?.tracks.flatMap((t) => t.clips).length,
          ),
        )
        .toBe(1);
      await page.waitForTimeout(400);
      if (mode === "dirty-quit") {
        await page.evaluate(() =>
          window.__TAURI__.core.invoke("set_dirty", { dirty: true }),
        );
      } else {
        const duplicate = await page.evaluate(
          async (path) => {
            const { project } =
              await window.__TAURI__.core.invoke("load_project");
            const request = {
              project,
              path,
              height: 240,
              captions: true,
              normalize: false,
            };
            // Concurrent Tauri calls can acquire the lock in either order.
            // The loser must be rejected while the winner is still exporting.
            const attempt = () =>
              window.__TAURI__.core
                .invoke("export_project", request)
                .then(() => "unexpected export completion", String);
            return Promise.race([attempt(), attempt()]);
          },
          join(root, "export.mp4"),
        );
        assert.match(duplicate, /export is already running/);
      }
    }
    if (manual)
      console.log(
        "Windows title bar ready for manual close",
        child.pid,
        "FFmpeg",
        childPids[1],
      );
    const closeStart = Date.now();
    if (!manual)
      assert.equal(
        ps("(Get-Process -Id " + child.pid + ").CloseMainWindow()"),
        "True",
      );
    if (guarded) {
      const choose = (button) =>
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-File",
            resolve("tests/choose-quit.ps1"),
            "-OwnerProcess",
            String(child.pid),
            "-Button",
            button,
          ],
          { windowsHide: true, timeout: 12000 },
        );
      choose("Keep editing");
      assert.equal(child.exitCode, null);
      assert.equal(
        ps("(Get-Process -Id " + child.pid + ").CloseMainWindow()"),
        "True",
      );
      choose(mode === "dirty-quit" ? "Quit anyway" : "Cancel & Quit");
    }
    const code = await Promise.race([
      closed,
      delay(manual ? 120000 : 6000, undefined, { ref: false }).then(
        () => "timeout",
      ),
    ]);
    const elapsed = Date.now() - closeStart;
    assert.equal(code, 0, "Native Close must terminate Mortar");
    for (const id of childPids)
      assert.equal(
        ps(
          "$null -eq (Get-Process -Id " +
            id +
            " -ErrorAction SilentlyContinue)",
        ),
        "True",
      );
    console.log(
      "PASS",
      mode,
      "shell ms",
      shellMs,
      manual ? "operator interaction ms" : "Windows quit flow ms",
      elapsed,
      childPids.length ? "probe and real FFmpeg both exited" : "",
    );
  } finally {
    await browser?.close().catch(() => {});
    if (child.exitCode === null) child.kill();
    for (const s of sockets) s.destroy();
    proxy?.close();
    await disposeRoot(root);
  }
}
