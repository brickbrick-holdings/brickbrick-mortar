import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
export async function check({ invoke, page, sample, offline, root, ff }) {
  const wav = await readFile(sample);
  const settings = await invoke("get_settings");
  assert.equal(settings.speech, "local");
  await page.evaluate(async () => {
    window.downloads = [];
    await window.__TAURI__.event.listen("speech-download", (e) =>
      window.downloads.push(e.payload),
    );
  });
  await invoke("prepare_speech");
  const events = await page.evaluate(() => window.downloads);
  if (offline) assert.equal(events.length, 0);
  else
    assert.ok(
      events.some(
        (e) => e.name === "ggml-tiny.en.bin" && e.received === 77704715,
      ),
    );
  const asset = await invoke("import_media", { path: sample });
  const settingsWithCloud = {
    ...settings,
    managed: true,
    provider: "deepseek",
    model: "deepseek-flash",
    keys: {},
  };
  await invoke("set_settings", { settings: settingsWithCloud });
  const start = performance.now(),
    words = await invoke("dictate", { bytes: [...wav] }),
    dictateMs = Math.round(performance.now() - start);
  const at = performance.now(),
    captions = await invoke("transcribe_clip", {
      id: asset.id,
      start: 0,
      duration: asset.durationSec,
    }),
    captionMs = Math.round(performance.now() - at);
  for (const ws of [words, captions]) {
    const transcript = ws.map((w) => w.word).join(" ");
    assert.match(transcript, /marker/i);
    assert.ok(ws.length >= 6, transcript);
    for (const [i, w] of ws.entries()) {
      assert.ok(
        w.start >= 0 && w.end >= w.start && w.end <= asset.durationSec + 0.03,
        JSON.stringify(w),
      );
      if (i) assert.ok(w.start >= ws[i - 1].start);
    }
  }
  console.log(
    JSON.stringify({
      offline,
      duration: asset.durationSec,
      model: settings.speechModel,
      dictateMs,
      captionMs,
      words: words.length,
    }),
  );
  await page.getByLabel("Dictate", { exact: true }).click();
  await expect(page.getByLabel("Stop dictation")).toBeVisible({
    timeout: 12000,
  });
  await page.waitForTimeout(4500);
  await page.getByLabel("Stop dictation").click();
  await expect(page.getByLabel("Assistant message")).toHaveValue(/marker/i, {
    timeout: 25000,
  });
  await page.getByLabel("Assistant message").fill("");
  await page.getByLabel("Go to start").click();
  await page.keyboard.down("v");
  await expect(page.getByLabel("Stop dictation")).toBeVisible();
  await page.waitForTimeout(4300);
  await page.keyboard.up("v");
  await expect(page.getByLabel("Assistant message")).toHaveValue(/marker/i, {
    timeout: 25000,
  });
  if (!offline) {
    await invoke("set_settings", {
      settings: { ...settingsWithCloud, speechModel: "base.en" },
    });
    await invoke("prepare_speech");
    const started = performance.now();
    const baseWords = await invoke("dictate", { bytes: [...wav] });
    assert.match(baseWords.map((w) => w.word).join(" "), /marker/i);
    assert.ok(
      await page.evaluate(() =>
        window.downloads.some(
          (e) => e.name === "ggml-base.en.bin" && e.received === 147964211,
        ),
      ),
    );
    console.log(
      "base.en dictation (ms)",
      Math.round(performance.now() - started),
    );
    await invoke("set_settings", { settings: settingsWithCloud });
  }
  const spaced = join(root, "pause-test.wav");
  execFileSync(
    ff,
    [
      "-v",
      "error",
      "-i",
      sample,
      "-filter_complex",
      "[0:a]asplit[a][b];[a]apad=pad_dur=3[p];[p][b]concat=n=2:v=0:a=1[out]",
      "-map",
      "[out]",
      spaced,
    ],
    { windowsHide: true },
  );
  const spacedAsset = await invoke("import_media", { path: spaced });
  const saved = await invoke("load_project");
  saved.project.assets.push(spacedAsset);
  await invoke("save_project", {
    revision: saved.revision,
    project: saved.project,
  });
  await page.reload();
  await page.getByTitle("Append " + spacedAsset.name).click();
  await page
    .getByRole("button", { name: "Captions panel", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Generate from selected clip" })
    .click();
  await page.getByText("Review changes", { exact: true }).click();
  await page.getByText("Keep selected", { exact: true }).click();
  await expect
    .poll(
      async () =>
        (await invoke("load_project")).project.tracks
          .flatMap((t) => t.clips)
          .filter((c) => c.caption && /marker/i.test(c.text)).length,
    )
    .toBeGreaterThan(0);
  await page.getByRole("button", { name: "Review fillers and pauses" }).click();
  await page.getByText("Review changes", { exact: true }).click();
  await expect(page.getByText(/removeRange/).first()).toBeVisible();
  await page.getByText("Keep selected", { exact: true }).click();
  await expect(page.getByText("Applied", { exact: true })).toHaveCount(2);
  console.log(
    "PASS generated word captions and reviewed pause removal on the timeline",
  );
  console.log(
    "PASS local engine, word timings, Mic and hold-V recording with managed mode and no session",
  );
}
