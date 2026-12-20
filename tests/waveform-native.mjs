import { expect } from "@playwright/test";
import { tsImport } from "tsx/esm/api";
import { join } from "node:path";
import { writeFile, readFile, rename } from "node:fs/promises";
import assert from "node:assert/strict";
function clicks() {
  const wav = Buffer.alloc(44 + 48000 * 3 * 4);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(192000, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 0; i < 1600; i++) {
    wav.writeInt16LE(30000, 44 + (15 * 1600 + i) * 4);
    wav.writeInt16LE(1100, 46 + (45 * 1600 + i) * 4);
  }
  return wav;
}
export async function check({ page, invoke, root }) {
  const { blank, insert } = await tsImport(
    "../apps/web/src/studio/model.ts",
    import.meta.url,
  );
  const path = join(root, "impulse.wav");
  await writeFile(path, clicks());
  const a = await invoke("import_media", { path });
  assert(a.hasAudio && a.peaks.length && a.rms.length);
  const sidecar = join(root, "assets", a.id, "wave.bin");
  const bytes = await readFile(sidecar);

  const params = {
    id: a.id,
    startSec: 0,
    endSec: 3,
    columns: 1440,
    stereo: true,
  };

  const { waveReader } = await tsImport(
    "../apps/web/src/studio/WaveIndex.ts",
    import.meta.url,
  );
  const mapped = await page.evaluate(async (args) => {
    const t = performance.now();
    const data = await window.mortarWaveformDetail({
      ...args,
      mapIndex: true,
    });
    return {
      ms: performance.now() - t,
      bytes: Array.from(new Uint8Array(data)),
    };
  }, params);
  console.log("First viewport waveform_detail after import (ms)", mapped.ms);
  if (process.platform === "win32")
    assert(mapped.ms <= 2, "First imported viewport exceeded 2 ms");
  assert.deepEqual(Buffer.from(mapped.bytes), bytes);
  await rename(sidecar, sidecar + ".test");
  await invoke("waveform_detail", params);
  assert.deepEqual(await readFile(sidecar), bytes);
  const index = Uint8Array.from(mapped.bytes).buffer;
  const detail = waveReader(async () => index);
  const ms = [];
  for (let i = 0; i < 31; i++) {
    const q = {
      ...params,
      columns: [17, 120, 1440][i % 3] + (i % 5),
      stereo: i % 2 === 0,
      startSec: i * 0.003,
    };
    const raw = await page.evaluate(
      async (args) =>
        Array.from(
          new Uint8Array(
            await window.__TAURI__.core.invoke("waveform_detail", args),
          ),
        ),
      q,
    );
    const t = performance.now();
    const packed = await detail(q);
    ms.push(performance.now() - t);
    assert.deepEqual(new Uint8Array(packed), Uint8Array.from(raw));
  }
  ms.sort((a, b) => a - b);
  console.log(
    "Index IPC setup (ms)",
    mapped.ms,
    "Mapped ranges median, p95, max (ms)",
    ms[15],
    ms[29],
    ms[30],
  );
  const project = blank("Stereo impulse");
  project.fps = 30;
  project.assets = [a];
  insert(project, a, 0);
  const track = project.tracks.find((t) => t.clips.length);
  assert.equal(track.clips[0].duration, 90);
  await invoke("save_project", {
    project,
    revision: (await invoke("load_project")).revision,
  });
  await page.reload();
  const lane = page.locator('[data-lane="' + track.id + '"]');
  const canvas = lane.locator("canvas.waveform");
  await expect(canvas).toHaveAttribute("data-detail", "ready");
  await expect(canvas).toHaveAttribute("data-channels", "1");
  const wheel = async (altKey, deltaY) =>
    page.locator(".nle-scroll").evaluate(
      (el, { altKey, deltaY }) => {
        const x = el.querySelector(".ticks").getBoundingClientRect().left + 1;
        el.dispatchEvent(
          new WheelEvent("wheel", {
            altKey,
            shiftKey: !altKey,
            deltaY,
            clientX: x,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { altKey, deltaY },
    );
  for (let i = 0; i < 4; i++) {
    await wheel(false, -120);
    await page.waitForTimeout(50);
  }
  await expect(canvas).toHaveAttribute("data-channels", "2");
  async function inspect(frame, channel) {
    await expect(canvas).toHaveAttribute("data-detail", "ready");
    const ppf = Number(await lane.getAttribute("data-ppf"));
    const ticks = await page.locator(".ticks").boundingBox();
    await page.mouse.click(ticks.x + ppf * frame, ticks.y + 10);
    const result = await canvas.evaluate((el, ch) => {
      const { width: w, height: h } = el;
      const data = el.getContext("2d").getImageData(0, 0, w, h).data;
      const style = getComputedStyle(document.documentElement);
      const inks = ["--waveform-peak", "--waveform-rms"].map((k) =>
        parseInt(style.getPropertyValue(k).trim().slice(1), 16),
      );
      const r = el.getBoundingClientRect();
      const cursor = document
        .querySelector(".playhead3")
        .getBoundingClientRect().left;
      const counts = Array.from({ length: w }, (_, x) => {
        let n = 0;
        for (
          let y = Math.floor((h * ch) / 2);
          y < Math.floor((h * (ch + 1)) / 2);
          y++
        ) {
          const off = (y * w + x) * 4;
          if (
            inks.includes(
              (data[off] << 16) + (data[off + 1] << 8) + data[off + 2],
            )
          )
            n++;
        }
        return n;
      });
      const peak = counts.findIndex((v) => v > 1);
      return {
        peak,
        height: Math.max(...counts),
        length: counts.filter((n) => n > 1).length,
        drift: Math.abs(r.x + (peak * r.width) / w - cursor),
        width: w,
        expected: Math.ceil(r.width * devicePixelRatio),
      };
    }, channel);
    console.log("Rendered impulse", frame, ppf, result);
    assert.equal(result.width, result.expected);
    assert(result.height >= 4 && result.peak >= 0);
    assert(result.drift <= 1, "Transient does not meet the playhead");
    return result;
  }
  const first = await inspect(15, 0);
  const right = await inspect(45, 1);
  assert(right.height < first.height);
  await wheel(true, -300);
  await page.waitForTimeout(530);
  const second = await inspect(15, 0);
  assert(second.length > first.length);
  await page.getByRole("button", { name: "Rectified waveforms" }).click();
  await page.waitForTimeout(200);
  await inspect(15, 0);
  assert(ms[30] < 2, "Mapped waveform detail exceeded 2 ms");
  console.log(
    "PASS native stereo waveform, quiet signal, lazy repair, zoom detail, centered and rectified alignment",
  );
}
