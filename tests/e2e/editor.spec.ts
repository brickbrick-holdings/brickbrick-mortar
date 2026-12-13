import { test, expect } from "@playwright/test";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

let dir: string, server: ChildProcess, origin: string;
const root = process.cwd(),
  headers = { "x-mortar-client": "local" };
function binary(name: string) {
  const local = path.join(
    root,
    ".tools",
    name + (process.platform === "win32" ? ".exe" : ""),
  );
  return (
    process.env[name.toUpperCase() + "_PATH"] ||
    (existsSync(local) ? local : name)
  );
}
test.beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mortar-e2e-"));
  server = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: root,
    env: { ...process.env, MORTAR_PORT: "0", MORTAR_DATA_DIR: dir },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  origin = await new Promise<string>((resolve, reject) => {
    let out = "";
    server.stdout!.on("data", (b) => {
      out += b;
      const url = out.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (url) resolve(url[0]);
    });
    server.stderr!.on("data", (b) => {
      out += b;
    });
    server.once("error", reject);
    server.once("exit", (code) =>
      reject(Error("Service exited " + code + " " + out)),
    );
  });
});
test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const exit = new Promise((r) => server.once("exit", r));
    server.kill();
    await exit;
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("import, split, undo, edit, save, reopen and render an actual H.264 movie", async ({
  page,
  request,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(origin);
  await expect(
    page.getByRole("textbox", { name: "Project title" }),
  ).toHaveValue("Lunar field study");
  await expect
    .poll(() =>
      page.locator("canvas").evaluate((el) => {
        const c = el as HTMLCanvasElement;
        const v = c
          .getContext("2d")!
          .getImageData(0, 0, c.width, c.height).data;
        let nonblack = 0;
        for (let i = 0; i < v.length; i += 400) if (v[i] > 60) nonblack++;
        return nonblack;
      }),
    )
    .toBeGreaterThan(150);
  await page.screenshot({ path: info.outputPath("workspace.png") });
  const clip = page.getByRole("button", {
    name: "Select clip Traverse 01.mp4",
    exact: true,
  });
  await clip.click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("s");
  await expect(clip).toHaveCount(2);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(clip).toHaveCount(1);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(clip).toHaveCount(2);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Media", exact: true })
    .click();
  const sample = path.join(dir, "art.svg");
  await writeFile(
    sample,
    '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><circle cx="25" cy="25" r="20" fill="red"/></svg>',
  );
  await page
    .getByLabel("Choose media files")
    .setInputFiles([
      sample,
      path.join(root, "examples/lunar-study/portrait.jpg"),
    ]);
  await expect(page.getByTitle("Append art.svg to timeline")).toBeVisible();
  await expect(page.locator(".asset")).toHaveCount(6);
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Text", exact: true })
    .click();
  await page.getByRole("button", { name: "Add title", exact: true }).click();
  await page.getByLabel("Layer text").fill("Phase one");
  await expect(
    page.getByRole("button", { name: "Select clip Phase one", exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      JSON.stringify(
        (await (await request.get(origin + "/api/project")).json()).project
          .tracks,
      ),
    )
    .toContain("Phase one");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Select clip Phase one", exact: true }),
  ).toBeVisible();
  const state = await (await request.get(origin + "/api/project")).json();
  expect(
    (
      await request.put(origin + "/api/project", {
        headers,
        data: { revision: 0, project: state.project },
      })
    ).status(),
  ).toBe(409);
  const frame = await request.get(origin + "/api/assets/traverse/frame?at=1");
  expect(frame.ok()).toBe(true);
  expect((await frame.body()).subarray(0, 2).toString("hex")).toBe("ffd8");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Render MP4" }).click();
  const link = page.getByRole("link", { name: "Download MP4" });
  await expect(link).toBeVisible({ timeout: 150000 });
  const movie = await request.get(origin + (await link.getAttribute("href")));
  expect(movie.ok()).toBe(true);
  const dest = path.join(dir, "verified.mp4");
  await writeFile(dest, await movie.body());
  const metadata = JSON.parse(
    execFileSync(
      binary("ffprobe"),
      ["-v", "error", "-show_streams", "-show_format", "-of", "json", dest],
      { encoding: "utf8" },
    ),
  );
  expect(
    metadata.streams.find((s: any) => s.codec_type === "video"),
  ).toMatchObject({ codec_name: "h264", width: 1920, height: 1080 });
  expect(metadata.streams.some((s: any) => s.codec_name === "aac")).toBe(true);
  expect(Number(metadata.format.duration)).toBeCloseTo(13, 1);
  expect(errors).toEqual([]);
});

test("starts a portrait 60 fps sequence and renders a short 4K WebM", async ({
  page,
  request,
}) => {
  await page.goto(origin);
  await page.getByLabel("Open sequence settings").click();
  await page.getByLabel("New sequence name").fill("Vertical study");
  await page
    .getByRole("dialog")
    .getByRole("combobox", { name: /^Canvas/ })
    .selectOption("9:16");
  await page.getByRole("combobox", { name: /^Timebase/ }).selectOption("60");
  await page.getByRole("button", { name: "Create sequence" }).click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Text", exact: true })
    .click();
  await page.getByRole("button", { name: "Add caption", exact: true }).click();
  const length = page.getByLabel("Length (s)", { exact: true });
  await page.getByRole("combobox", { name: /^Entrance/ }).selectOption("pop");
  await length.fill("0.2");
  await length.press("Enter");
  await expect
    .poll(async () => {
      const p = (await (await request.get(origin + "/api/project")).json())
        .project;
      return [
        p.fps,
        p.aspect,
        p.tracks.find((t: any) => t.role === "captions")?.clips[0]?.duration,
      ];
    })
    .toEqual([60, "9:16", 12]);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page
    .getByRole("combobox", { name: /^Resolution/ })
    .selectOption("2160");
  await page.getByRole("combobox", { name: /^Format/ }).selectOption("webm");
  await page.getByLabel("Normalize audio").check();
  await page.getByRole("button", { name: "Render WEBM" }).click();
  const link = page.getByRole("link", { name: "Download WEBM" });
  await expect(link).toBeVisible({ timeout: 150000 });
  const dest = path.join(dir, "vertical.webm");
  await writeFile(
    dest,
    await (
      await request.get(origin + (await link.getAttribute("href")))
    ).body(),
  );
  const { streams } = JSON.parse(
    execFileSync(
      binary("ffprobe"),
      ["-v", "error", "-show_streams", "-of", "json", dest],
      { encoding: "utf8" },
    ),
  );
  expect(streams.find((s: any) => s.codec_type === "video")).toMatchObject({
    codec_name: "vp9",
    width: 2160,
    height: 3840,
    avg_frame_rate: "60/1",
  });
  expect(streams.some((s: any) => s.codec_name === "opus")).toBe(true);
});

test("native imports handle MOV, WebM, MP3 and PNG with playable proxies", async ({
  request,
}) => {
  const sourceVideo = path.join(root, "examples/lunar-study/traverse.mp4"),
    sourceAudio = path.join(root, "examples/lunar-study/room-tone.wav");
  const formats = [
    [".mov", sourceVideo, "-c:v", "copy"],
    [".webm", sourceVideo, "-c:v", "libvpx-vp9"],
    [".mp3", sourceAudio, "-c:a", "libmp3lame"],
    [".png", sourceVideo, "-frames:v", "1"],
  ];
  for (const [ext, input, ...opts] of formats) {
    const dst = path.join(dir, "input" + ext);
    execFileSync(
      binary("ffmpeg"),
      ["-v", "error", "-y", "-i", input, "-t", "0.3", ...opts, dst],
      { windowsHide: true },
    );
    const res = await request.post(origin + "/api/assets", {
      headers,
      multipart: {
        file: {
          name: "input" + ext,
          mimeType: "application/octet-stream",
          buffer: await readFile(dst),
        },
      },
    });
    expect(res.ok(), await res.text()).toBe(true);
    const a = await res.json();
    expect(
      (await request.get(origin + "/api/assets/" + a.id + "/proxy")).ok(),
    ).toBe(true);
    if (ext === ".mp3")
      expect(
        (
          await (
            await request.get(origin + "/api/assets/" + a.id + "/waveform")
          ).json()
        ).peaks.length,
      ).toBeGreaterThan(0);
  }
});

test("both themes fit desktop sizes; proposal review, partial acceptance, undo and scope", async ({
  page,
  request,
}, info) => {
  page.setDefaultTimeout(12000);
  await page.goto(origin);
  await page.getByLabel("Project title").waitFor();
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [850, 650],
  ]) {
    await page.setViewportSize({ width, height });
    for (const theme of ["dark", "light"]) {
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await page.getByLabel("Toggle theme").click();
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.documentElement.scrollHeight <= innerHeight,
        ),
      ).toBe(true);
      const preview = await page.locator("canvas").boundingBox();
      expect(preview!.height).toBeGreaterThan(60);
      await page.screenshot({
        path: info.outputPath(theme + "-" + width + ".png"),
      });
    }
  }
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = await page.locator(".stage canvas").boundingBox();
  await page.getByLabel("Collapse context panel").click();
  await expect(page.locator(".context")).toHaveCount(0);
  await page.keyboard.press("]");
  await expect(page.locator(".context")).toBeVisible();
  expect(before!.width).toBeGreaterThan(100);
  await page.getByLabel("Assistant message").fill("Make it 1:1");
  await page.getByLabel("Send message").click();
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("button", { name: "Keep all" }).click();
  await expect(page.getByLabel("Canvas aspect ratio")).toHaveValue("1:1");
  await page.getByLabel("Undo proposal").click();
  await expect(page.getByLabel("Canvas aspect ratio")).not.toHaveValue("1:1");
  const { createServer } = await import("node:http");
  const model = createServer(async (req, res) => {
    expect(req.url).toBe("/v1/chat/completions");
    let body = "";
    for await (const part of req) body += part;
    const data = JSON.parse(body);
    expect(data.model).toBe("fixture-model");
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify([
                { tool: "add_marker", start: 0, text: "A" },
                { tool: "add_marker", start: 0.1, text: "B" },
              ]),
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  try {
    const addr = model.address() as { port: number };
    const config = await request.put(origin + "/api/settings", {
      headers,
      data: {
        provider: "local",
        model: "fixture-model",
        localUrl: "http://127.0.0.1:" + addr.port + "/v1",
        keys: { local: "test-only" },
      },
    });
    expect(config.ok()).toBe(true);
    expect(await config.text()).not.toContain("test-only");
    await page.getByLabel("Assistant message").fill("Place two beat markers");
    await page.getByLabel("Send message").click();
    await page.getByRole("button", { name: "Review changes" }).last().click();
    await page.getByLabel("Include marker 2").click();
    await page.getByRole("button", { name: "Keep selected" }).click();
    await expect(page.getByLabel("Seek to A", { exact: true })).toHaveCount(1);
    await expect(page.getByLabel("Seek to B", { exact: true })).toHaveCount(0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      model.close((e) => (e ? reject(e) : resolve())),
    );
  }
});

test("dictated commands retain the recording playhead and operating-system files drop onto a track", async ({
  page,
  context,
  request,
}) => {
  page.setDefaultTimeout(15000);
  await context.grantPermissions(["microphone"], { origin });
  await page.goto(origin);
  await page.getByLabel("Open sequence settings").click();
  await page.getByLabel("New sequence name").fill("Voice and drop");
  await page.getByRole("button", { name: "Create sequence" }).click();
  const bytes = [
    ...(await readFile(path.join(root, "examples/lunar-study/traverse.mp4"))),
  ];
  const transfer = await page.evaluateHandle((data) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([new Uint8Array(data)], "Dropped footage.mp4", {
        type: "video/mp4",
      }),
    );
    return transfer;
  }, bytes);
  const lane = page.locator(".track-row.video .lane");
  const bounds = await lane.boundingBox();
  await lane.dispatchEvent("drop", {
    dataTransfer: transfer,
    clientX: bounds!.x,
    clientY: bounds!.y + 5,
  });
  await expect(
    page.getByRole("button", { name: "Select clip Dropped footage.mp4" }),
  ).toHaveCount(1);
  await page.route("**/api/dictate", async (route) => {
    expect(route.request().postDataBuffer()!.length).toBeGreaterThan(200);
    await route.fulfill({ json: { text: "mark here" } });
  });
  await page.getByLabel("Play", { exact: true }).click();
  await page.keyboard.down("v");
  await expect(page.getByLabel("Stop dictation")).toBeVisible();
  await expect
    .poll(async () => page.locator(".transport .tc").innerText())
    .not.toContain("00:00.0 /");
  await page.keyboard.up("v");
  await expect(page.getByLabel("Assistant message")).toHaveValue("mark here");
  await page.getByLabel("Pause", { exact: true }).click();
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/assistant"));
  await page.getByLabel("Send message").click();
  const at = (await sent).postDataJSON().at;
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("button", { name: "Keep all" }).click();
  await expect
    .poll(async () => {
      const d = await (await request.get(origin + "/api/project")).json();
      return d.project.markers.find((m: any) => m.label === "Marker")?.frame;
    })
    .toBe(at);
});
