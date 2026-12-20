import { qaRoot, disposeRoot } from "../tests/qa-root.mjs";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import {
  writeFile,
  mkdir,
  link,
  copyFile,
  readFile,
  stat,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import net from "node:net";
import http from "node:http";

import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";
import pkg from "../package.json" with { type: "json" };
const root = await qaRoot("mortar-qa-");
const exe = resolve(
  process.env.MORTAR_QA_EXE ||
    "release/v" + pkg.version + "/Mortar-" + pkg.version + "-windows-x64.exe",
);
const native = process.argv.includes("--native");
if (!native) await writeFile(join(root, "legacy.enabled"), "1");
const cache = join(root, "tools", "ffmpeg-9.1");
const ff = join(cache, "ffmpeg.exe"),
  probe = join(cache, "ffprobe.exe");
if (
  !native &&
  !process.argv.includes("--cold") &&
  existsSync(".tools/ffmpeg.exe")
) {
  await mkdir(cache, { recursive: true });
  for (const name of ["ffmpeg.exe", "ffprobe.exe"])
    await link(resolve(".tools", name), join(cache, name)).catch(() =>
      copyFile(resolve(".tools", name), join(cache, name)),
    );
}
const rhythm = process.argv.includes("--rhythm"),
  speech = process.argv.includes("--speech") || rhythm,
  offline = process.env.MORTAR_QA_SPEECH_CACHE;
if (speech && offline) {
  const target = join(root, "tools", "speech");
  await mkdir(target, { recursive: true });
  for (const f of ["whisper-1.9.2.zip", "ggml-tiny.en.bin"])
    await copyFile(join(offline, f), join(target, f));
}
const sample = join(root, "voice.wav");
if (speech)
  execFileSync(
    "powershell.exe",
    ["-NoProfile", "-File", resolve("tests/speech-fixture.ps1"), sample],
    { windowsHide: true },
  );
console.log("QA workspace", root);
const port = await new Promise((r) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => {
    const n = s.address().port;
    s.close(() => r(n));
  });
});
const start = Date.now();
const child = spawn(exe, [], {
  env: {
    ...process.env,
    MORTAR_DATA_DIR: root,
    ...(offline
      ? {
          MORTAR_SPEECH_OFFLINE: "1",
          HTTPS_PROXY: "http://127.0.0.1:1",
          HTTP_PROXY: "http://127.0.0.1:1",
          NO_PROXY: "localhost,127.0.0.1",
        }
      : {}),
    WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      "--remote-debugging-port=" +
      port +
      (speech
        ? ' --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-audio-capture="' +
          sample +
          '"'
        : ""),
  },
  windowsHide: true,
});
let browser, page;
const invoke = (cmd, args) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI__.core.invoke(cmd, args),
    [cmd, args],
  );
const checked = (message) => console.log("PASS", message);
try {
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) throw Error("Mortar exited " + child.exitCode);
    try {
      const r = await fetch("http://127.0.0.1:" + port + "/json/list");
      if ((await r.json()).length) break;
    } catch {}
    await delay(100);
  }
  browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  page =
    browser.contexts()[0].pages()[0] ||
    (await browser.contexts()[0].waitForEvent("page"));
  page.on("pageerror", (e) => console.error("WebView error", e.message));
  page.on("console", (m) => {
    if (m.type() === "error") console.error("Console", m.text());
  });
  await page.locator(".bar3").waitFor({ timeout: 600000 });
  console.log("Ready (ms)", Date.now() - start);
  if (native && process.argv.includes("--studio15")) {
    await import("../tests/studio15-native.mjs").then((m) =>
      m.check({ root, invoke, page }),
    );
  } else if (native && process.argv.includes("--studio14")) {
    await import("../tests/studio14-native.mjs").then((m) =>
      m.check({ invoke, root, page, story: process.argv.includes("--story") }),
    );
  } else if (native && process.argv.includes("--drafts")) {
    await import("../tests/draft-native.mjs").then((m) =>
      m.check({
        root,
        invoke,
        page,
        live: process.argv.includes("--live-firebase"),
      }),
    );
  } else if (native && process.argv.includes("--stack")) {
    await import("../tests/studio13-native.mjs").then((m) =>
      m.check({ root, invoke, page }),
    );
  } else if (native && process.argv.includes("--waveform")) {
    await import("../tests/waveform-native.mjs").then((m) =>
      m.check({ root, invoke, page }),
    );
  } else if (native && process.argv.includes("--creative")) {
    await import("../tests/creative-native.mjs").then((m) =>
      m.check({ root, invoke, page }),
    );
  } else if (native && process.argv.includes("--studio10")) {
    await import("../tests/studio10-native.mjs").then((m) =>
      m.check({ root, invoke, page, pid: child.pid }),
    );
  } else if (native && process.argv.includes("--transport")) {
    await import("../tests/transport-native.mjs").then((m) =>
      m.check({ root, invoke, page }),
    );
  } else if (native && process.argv.includes("--save")) {
    await import("../tests/save-native.mjs").then((m) =>
      m.check({ page, invoke, pid: child.pid, root }),
    );
  } else if (native) {
    await import("../tests/studio8-native.mjs").then((m) =>
      m.check({ root, invoke, page }),
    );
  } else {
    await expect(page.getByLabel("Project title")).toHaveText(
      "Lunar field study",
      { timeout: 180000 },
    );
    await expect(page.locator(".asset3")).toHaveCount(4);
    if (process.argv.includes("--studio7")) {
      await import("../tests/studio7-native.mjs").then((m) =>
        m.check({ root, ff, probe, invoke, page }),
      );
    } else if (process.argv.includes("--studio6")) {
      await import("../tests/studio6-native.mjs").then((m) =>
        m.check({ root, ff, probe, invoke, page, pid: child.pid }),
      );
    } else if (process.argv.includes("--startup")) {
      console.log("PASS fresh profile shell and finished example");
    } else if (rhythm) {
      await import("../tests/rhythm-ui.mjs").then((m) =>
        m.check({ invoke, page, root, sample, ff }),
      );
    } else if (speech) {
      await import("../tests/speech-check.mjs").then((m) =>
        m.check({ invoke, page, root, sample, ff, offline: !!offline }),
      );
    } else {
      if (!process.argv.includes("--projects")) {
        const initial = await invoke("load_project");
        let doc = initial.project;
        assert.equal(doc.version, 3);
        assert.equal(doc.schemaVersion, 4);
        assert.ok(doc.tracks.length >= 3);
        const media = doc.assets.find((a) => a.kind === "video"),
          tone = doc.assets.find((a) => a.kind === "audio");
        const wave = await invoke("waveform_peaks", { id: tone.id });
        assert.equal(wave.rms.length, wave.peaks.length);
        assert.ok(wave.peaks.some((v, i) => v > 0.005 && v >= wave.rms[i]));
        const metadata = await invoke("probe_media", { id: media.id });
        assert.ok(metadata.streams.some((s) => s.codec_type === "video"));
        const jpg = await page.evaluate(
          async (id) =>
            Array.from(
              new Uint8Array(
                await window.__TAURI__.core.invoke("extract_frame", {
                  id,
                  at: 0.1,
                }),
              ).slice(0, 2),
            ),
          media.id,
        );
        assert.deepEqual(jpg, [255, 216]);
        await assert.rejects(
          invoke("save_project", {
            revision: initial.revision + 100,
            project: doc,
          }),
          /revision|changed/i,
        );
        checked(
          "project, probe, decoded waveform, frame extraction and stale-save rejection through Tauri IPC",
        );
        const settings = await invoke("get_settings");
        await invoke("set_settings", {
          settings: { ...settings, keys: { openai: "fixture-only-secret" } },
        });
        assert.ok((await invoke("get_settings")).configured.includes("openai"));
        assert.equal(
          (await readFile(join(root, "providers.bin"))).includes(
            "fixture-only-secret",
          ),
          false,
        );
        await invoke("set_settings", {
          settings: { ...settings, keys: { openai: "" } },
        });
        checked("Windows DPAPI key save and deletion");
        let captured;
        const fixture = http.createServer(async (req, res) => {
          let body = "";
          for await (const chunk of req) body += chunk;
          captured = {
            path: req.url,
            model: JSON.parse(body).model,
            auth: req.headers.authorization,
          };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                { message: { content: '[{"op":"aspect","aspect":"9:16"}]' } },
              ],
            }),
          );
        });
        await new Promise((done) => fixture.listen(0, "127.0.0.1", done));
        try {
          await invoke("set_settings", {
            settings: {
              ...settings,
              provider: "local",
              model: "test-model",
              localUrl: "http://127.0.0.1:" + fixture.address().port + "/v1",
              keys: { local: "test-only" },
            },
          });
          assert.deepEqual(
            await invoke("assistant_edits", {
              message: "Switch to portrait",
              context: { fps: 30, frame: 0, selected: null, tracks: [] },
            }),
            [{ op: "aspect", aspect: "9:16" }],
          );
          assert.deepEqual(captured, {
            path: "/v1/chat/completions",
            model: "test-model",
            auth: "Bearer test-only",
          });
        } finally {
          await invoke("set_settings", {
            settings: { ...settings, keys: { local: "" } },
          });
          fixture.closeAllConnections();
          await new Promise((done) => fixture.close(done));
        }
        checked(
          "native HTTP reasoning request against a loopback OpenAI-compatible fixture",
        );
        await expect
          .poll(() =>
            page
              .locator(".asset3 img")
              .first()
              .evaluate((img) => img.complete && img.naturalWidth > 0),
          )
          .toBe(true);
        await page.getByLabel("Play", { exact: true }).click();
        await delay(500);
        await page.getByLabel("Pause", { exact: true }).click();
        await expect
          .poll(() =>
            page.locator(".viewport canvas").evaluate((el) => {
              let d = el
                .getContext("2d")
                .getImageData(0, 0, el.width, el.height).data;
              let bright = 0;
              for (let i = 0; i < d.length; i += 256) if (d[i] > 40) bright++;
              return bright;
            }),
          )
          .toBeGreaterThan(100);
        await page.getByLabel("Go to start").click();
        await page
          .locator(".nle-clip.picture")
          .first()
          .click({ position: { x: 21, y: 22 } });
        await page.keyboard.press("m");
        const label = page.getByLabel("Marker label");
        await label.fill("Clip cue");
        await page.getByRole("button", { name: "Done", exact: true }).click();
        await expect(page.getByLabel("Edit marker Clip cue")).toHaveCount(1);
        await page.getByLabel("Timeline marker", { exact: true }).click();
        await page.getByLabel("Marker label").fill("Sequence cue");
        await page.getByRole("button", { name: "Done", exact: true }).click();
        await page.getByLabel("Add visual track").click();
        await page.getByLabel("Add audio track").click();
        checked(
          "media playback, editable clip and sequence markers, dynamic tracks",
        );
        const box = await page.locator(".nle-clip.sound").first().boundingBox();
        await page.keyboard.down("Control");
        await page.mouse.click(
          box.x + box.width * 0.32,
          box.y + box.height * 0.25,
        );
        await page.keyboard.up("Control");
        await expect(page.getByLabel("Gain keyframe 1")).toHaveCount(1);
        const drag = async (a, b) => {
          await page.mouse.move(a.x, a.y);
          await page.mouse.down();
          await page.mouse.move(b.x, b.y, { steps: 12 });
          await page.mouse.up();
        };
        const key = await page.getByLabel("Gain keyframe 1").boundingBox();
        await drag(
          { x: key.x + key.width / 2, y: key.y + key.height / 2 },
          { x: key.x + 28, y: key.y + 14 },
        );
        const fh = await page.locator(".fade-handle").first().boundingBox();
        await drag({ x: fh.x + 4, y: fh.y + 4 }, { x: fh.x + 36, y: fh.y + 4 });
        checked("waveform Ctrl-click key, key drag and fade handles");
        await page.getByLabel("Transitions panel").click();
        const fx = await page.locator(".fx-tile").first().boundingBox();
        const left = await page
          .locator(".nle-clip.picture")
          .first()
          .boundingBox();
        await drag(
          { x: fx.x + 20, y: fx.y + 10 },
          { x: left.x + left.width, y: left.y + left.height / 2 },
        );
        await expect(page.locator(".join-block")).toHaveCount(1);
        await page.locator(".join-block").click();
        await page.keyboard.press("Delete");
        await expect(page.locator(".join-block")).toHaveCount(0);
        await page.keyboard.press("Control+z");
        await expect(page.locator(".join-block")).toHaveCount(1);
        const seamBox = await page.locator(".join-block").boundingBox();
        await drag(
          { x: seamBox.x + seamBox.width - 2, y: seamBox.y + 8 },
          { x: seamBox.x + seamBox.width + 14, y: seamBox.y + 8 },
        );
        await expect
          .poll(
            async () => (await page.locator(".join-block").boundingBox()).width,
          )
          .toBeGreaterThan(seamBox.width + 8);
        const scroll = page.locator(".nle-scroll"),
          wheelBox = await scroll.boundingBox();
        await page.mouse.move(
          wheelBox.x + wheelBox.width * 0.65,
          wheelBox.y + 55,
        );
        const baseWidth = await page
          .locator(".nle-content")
          .evaluate((e) => e.offsetWidth);
        await page.keyboard.down("Alt");
        await page.mouse.wheel(0, -280);
        await page.keyboard.up("Alt");
        await expect
          .poll(() =>
            page.locator(".nle-content").evaluate((e) => e.offsetWidth),
          )
          .toBeGreaterThan(baseWidth);
        await expect
          .poll(() => scroll.evaluate((e) => e.scrollLeft))
          .toBeGreaterThan(0);
        assert.ok(
          await page
            .locator(".bar3")
            .evaluate((e) => e.offsetWidth <= window.innerWidth),
        );
        const initialLeft = await scroll.evaluate((e) => e.scrollLeft);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, 130);
        await page.keyboard.up("Control");
        await expect
          .poll(() => scroll.evaluate((e) => e.scrollLeft))
          .toBeGreaterThan(initialLeft);
        checked(
          "physical seam drop, resizing, deletion, undo, cursor zoom and horizontal pan",
        );
        await page
          .getByRole("button", { name: "Assistant", exact: true })
          .click();
        await page.getByLabel("Assistant message").fill("Mark here");
        await page.getByLabel("Send message").click();
        await page.getByText("Review changes", { exact: true }).click();
        await page.getByText("Keep selected", { exact: true }).click();
        await expect(page.getByText("Applied", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Export", exact: true }).click();
        await expect(page.getByText("Choose file and export")).toBeVisible();
        const destination = join(root, "desktop-export.mp4");
        await page.getByText("Choose file and export").click();
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            resolve("tests/save-dialog.ps1"),
            "-OwnerProcess",
            String(child.pid),
            "-Destination",
            destination,
          ],
          { windowsHide: true, timeout: 30000 },
        );
        await expect(page.locator(".modal3")).toContainText(
          "Saved to " + destination,
          { timeout: 180000 },
        );
        assert.ok((await stat(destination)).size > 10000);
        await page.getByLabel("Close export").click();
        checked("assistant proposal/review/apply and native export controls");
        await import("../tests/render-check.mjs").then((m) =>
          m.checkRender({ root, ff, probe, invoke, page }),
        );
      }
      await import("../tests/project-ui.mjs").then((m) =>
        m.projectUI({
          probe,
          page,
          invoke,
          root,
          dialog: (path) =>
            execFileSync(
              "powershell.exe",
              [
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                resolve("tests/save-dialog.ps1"),
                "-OwnerProcess",
                String(child.pid),
                "-Destination",
                path,
              ],
              { windowsHide: true, timeout: 30000 },
            ),
        }),
      );
    }
  }
  await page.screenshot({ path: join(root, "editor.png") });
  console.log("Desktop verification complete", root);
} catch (e) {
  if (page && !process.argv.includes("--live-firebase")) {
    console.error(
      "UI state",
      await page
        .locator("body")
        .innerText({ timeout: 3000 })
        .catch(() => "(not ready)"),
    );
    await page
      .screenshot({ path: join(root, "failure.png"), timeout: 3000 })
      .catch(() => {});
  }
  throw e;
} finally {
  try {
    if (page)
      await page
        .evaluate(() => window.__TAURI__.window.getCurrentWindow().destroy())
        .catch(() => {});
  } finally {
    await browser?.close().catch(() => {});
    if (child.exitCode === null) child.kill();
    await disposeRoot(root);
  }
}
