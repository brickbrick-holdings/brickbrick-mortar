import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";

// Launch the actual portable distribution in a fresh, isolated user directory.
const exe = path.resolve(
  process.argv[2] || "release/Mortar-0.2.0-windows-x64.exe",
);
await access(exe);
const data = await mkdtemp(path.join(os.tmpdir(), "mortar-desktop-test-"));
const env = { ...process.env, MORTAR_DESKTOP_DATA_DIR: data };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(exe, ["--remote-debugging-port=0"], {
  env,
  windowsHide: true,
  stdio: "ignore",
});
let browser;
try {
  let port;
  for (let i = 0; i < 240 && !port; i++) {
    if (child.exitCode !== null)
      throw Error(
        "Portable executable exited during startup: " + child.exitCode,
      );
    try {
      port = Number(
        (await readFile(path.join(data, "DevToolsActivePort"), "utf8")).split(
          /\r?\n/,
        )[0],
      );
    } catch {}
    if (!port) await delay(500);
  }
  assert.ok(port, "Desktop debugging endpoint did not open");
  browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  const ctx = browser.contexts()[0];
  const page = ctx.pages()[0] || (await ctx.waitForEvent("page"));
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page
    .getByRole("textbox", { name: "Project title" })
    .waitFor({ timeout: 420000 });
  assert.equal(
    await page.getByLabel("Project title").inputValue(),
    "Lunar field study",
  );
  const origin = new URL(page.url()).origin;
  assert.equal(
    (await fetch(origin + "/api/project")).status,
    403,
    "Desktop API should require this window’s session",
  );
  await page.getByLabel("Settings / Keys").click();
  await page.getByText("Keys are encrypted", { exact: false }).waitFor();
  const fixture = "mortar-test-" + crypto.randomUUID();
  await page.getByLabel("local key", { exact: true }).fill(fixture);
  await page.getByRole("button", { name: "Save settings" }).click();
  await page.locator("dialog").waitFor({ state: "detached" });
  const sealed = await readFile(path.join(data, "assistant-settings.bin"));
  assert.ok(sealed.length > 0 && !sealed.includes(Buffer.from(fixture)));
  await page.getByLabel("Settings / Keys").click();
  await page.getByPlaceholder("Saved ••••").waitFor();
  assert.equal(
    await page.getByLabel("local key", { exact: true }).inputValue(),
    "",
  );
  await page.getByLabel("Close settings").click();
  await page.getByLabel("Assistant message").fill("mark here");
  await page.getByLabel("Send message").click();
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("button", { name: "Keep all" }).click();
  await page.getByLabel("Seek to Marker", { exact: true }).waitFor();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Text", exact: true })
    .click();
  await page.getByRole("button", { name: "Add caption", exact: true }).click();
  await page.getByLabel("Layer text").fill("Desktop export proof");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Render MP4" }).click();
  const download = page.getByRole("link", { name: "Download MP4" });
  await download.waitFor({ timeout: 180000 });
  const target = await download.getAttribute("href");
  const result = await page.evaluate(async (url) => {
    const r = await fetch(url);
    return { status: r.status, size: (await r.arrayBuffer()).byteLength };
  }, target);
  assert.equal(result.status, 200);
  assert.ok(result.size > 4096);
  const job = target.split("/")[3],
    file = path.join(data, "projects", "renders", job + ".mp4");
  const ffprobe =
    env.FFPROBE_PATH ||
    path.join(data, "media-tools", "ffmpeg-9.1", "ffprobe.exe");
  const meta = JSON.parse(
    execFileSync(
      ffprobe,
      ["-v", "error", "-show_streams", "-show_format", "-of", "json", file],
      { encoding: "utf8", windowsHide: true },
    ),
  );
  assert.equal(
    meta.streams.find((s) => s.codec_type === "video").codec_name,
    "h264",
  );
  assert.equal(
    meta.streams.find((s) => s.codec_type === "audio").codec_name,
    "aac",
  );
  assert.ok(Math.abs(+meta.format.duration - 13) < 0.04);
  assert.deepEqual(errors, []);
  console.log(
    "Portable EXE launched, edited and rendered a verified 13-second H.264/AAC movie.",
  );
} finally {
  if (browser) {
    const session = await browser.newBrowserCDPSession().catch(() => null);
    await session?.send("Browser.close").catch(() => {});
    await browser.close().catch(() => {});
  }
  if (child.exitCode === null)
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      delay(10000),
    ]);
  if (child.exitCode === null) {
    child.kill();
  }
  await rm(data, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 300,
  }).catch(() => console.warn("Isolated test data retained at " + data));
}
