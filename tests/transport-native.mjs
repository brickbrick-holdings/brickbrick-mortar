import { strict as assert } from "node:assert";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { expect } from "@playwright/test";
export async function check({ root, page, invoke }) {
  const delay = (ms) => page.waitForTimeout(ms);
  assert.equal(await invoke("legacy_media"), false);
  const path = join(root, "shots.mp4");
  execFileSync(
    resolve(".tools/ffmpeg.exe"),
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=black:s=640x360:r=30:d=4,drawbox=color=white:t=fill:enable='between(t,1,1.99)+gte(t,3)'",
      "-f",
      "lavfi",
      "-i",
      "sine=duration=4:sample_rate=48000",
      "-ac",
      "2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      path,
    ],
    { windowsHide: true },
  );
  const asset = await invoke("import_media", { path });
  const { project, revision } = await invoke("load_project");
  project.assets = [asset];
  if (process.argv.includes("--wheel-pan")) {
    project.tracks = Array.from({ length: 25 }, (_, i) => ({
      id: "scroll-" + i,
      kind: i < 12 ? "visual" : "audio",
      locked: false,
      solo: false,
      muted: false,
      clips: [],
    }));
  }
  await invoke("save_project", { project, revision });
  await page.reload();
  await page.locator(".asset3").first().click();
  await delay(1400);
  if (process.argv.includes("--wheel-pan")) {
    const port = page.locator(".nle-scroll");
    const rect = await port.boundingBox();
    const pan = async (delta, ctrl = false) => {
      await page.mouse.move(rect.x + rect.width * 0.58, rect.y + 55);
      if (ctrl) await page.keyboard.down("Control");
      await page.mouse.wheel(0, delta);
      if (ctrl) await page.keyboard.up("Control");
      await delay(280);
      return port.evaluate((el) => el.scrollLeft);
    };
    // End an anchored zoom with an unmodified wheel before the layout commit.
    const before = await port.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const send = (altKey, deltaY) =>
        el.dispatchEvent(
          new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            altKey,
            deltaY,
            clientX: r.x + r.width * 0.55,
            clientY: r.y + 60,
          }),
        );
      send(true, -20);
      const live = !!el.querySelector("[data-zooming]");
      const start = el.scrollLeft;
      send(false, 60);
      return {
        live,
        start,
        expected: el.scrollLeft,
        range: el.scrollWidth - el.clientWidth,
      };
    });
    await delay(350);
    const after = await port.evaluate((el) => el.scrollLeft);
    console.log("Pan after zoom", before, after);
    assert(
      before.live &&
        before.range > 0 &&
        before.expected > before.start &&
        Math.abs(after - before.expected) <= 1,
      "Pan reset on zoom settlement",
    );
    const micro = await port.evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let i = 0; i < 40; i++)
        el.dispatchEvent(
          new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            deltaY: 0.25,
            clientX: r.x + r.width * 0.55,
            clientY: r.y + 60,
          }),
        );
      return el.scrollLeft;
    });
    assert(Math.abs(micro - after - 10) < 1, "Lost fine wheel movement");
    const left = await pan(-30);
    assert(left < after);
    assert((await pan(85)) > left);
    const axes = () =>
      port.evaluate((el) => ({
        x: el.scrollLeft,
        y: el.scrollTop,
        max: el.scrollHeight - el.clientHeight,
        width: el.querySelector(".nle-content").style.width,
        ratio: devicePixelRatio,
      }));
    const origin = await axes();
    assert(origin.max > 0);
    await pan(120, true);
    const down = await axes();
    assert(down.y > origin.y);
    assert.equal(down.x, origin.x);
    assert.equal(down.width, origin.width);
    assert.equal(down.ratio, origin.ratio);
    await pan(6000, true);
    // CSSOM rounds scrollHeight to integers but scrollTop uses device pixels.
    // Compare to the real scrollbar endpoint at the current display scale.
    const wheelBottom = (await axes()).y;
    const scrollbarBottom = await port.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    assert.equal(wheelBottom, scrollbarBottom);
    await pan(-6000, true);
    assert.deepEqual(await axes(), { ...origin, y: 0 });
    console.log(
      "PASS Ctrl-wheel vertical scrollbar end to end without page zoom or horizontal drift",
    );
    await page.getByRole("slider", { name: "Zoom", exact: true }).focus();
    await page.keyboard.press("End");
    await delay(350);
    const x = await port.evaluate((el) => el.scrollLeft);
    assert((await pan(530)) > x + 400);
    assert((await pan(-530)) <= x + 1);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    console.log(
      "PASS immediate zoom, physical wheel navigation, Ctrl-wheel and maximum zoom",
    );
    return;
  }
  await page.evaluate(() => {
    const fn = AudioParam.prototype.linearRampToValueAtTime;
    window.ramps = [];
    window.audit = [];
    const set = AudioParam.prototype.setValueAtTime;
    const create = AudioContext.prototype.createGain;
    const pause = HTMLMediaElement.prototype.pause;
    const play = HTMLMediaElement.prototype.play;
    const nodes = new WeakMap();
    const anchors = new WeakMap();
    // Measure the editor's own fixture at the master bus, before the OS mixer.
    // Only aggregate measurements of the synthetic sine are retained.
    const connect = AudioNode.prototype.connect;
    const stats = (window.fixtureSignal = {
      worklet: false,
      peak: 0,
      step: 0,
      segments: 0,
      jumps: [],
    });
    AudioNode.prototype.connect = function (target, ...options) {
      const result = connect.call(this, target, ...options);
      if (this instanceof AudioWorkletNode) stats.worklet = true;
      if (target === this.context.destination && this instanceof GainNode) {
        // ScriptProcessor can discard entire 4096-frame blocks on a UI stall.
        // Drain the audio stream instead. The tap has no speakers or microphone.
        const tap = this.context.createMediaStreamDestination();
        tap.channelCount = 1;
        connect.call(this, tap);
        const track = tap.stream.getAudioTracks()[0];
        const processor = new MediaStreamTrackProcessor({
          track,
          maxBufferSize: 100,
        });
        const reader = processor.readable.getReader();
        let last = 0,
          quiet = 4800;
        stats.blocks = 0;
        void (async () => {
          for (;;) {
            const { value: packet, done } = await reader.read();
            if (done) return;
            try {
              const data = new Float32Array(packet.numberOfFrames);
              packet.copyTo(data, { planeIndex: 0, format: "f32-planar" });
              for (const [i, v] of data.entries()) {
                const step = Math.abs(v - last);
                if (step > 0.02 && stats.jumps.length < 8)
                  stats.jumps.push([last, v, stats.segments, quiet, i]);
                stats.peak = Math.max(stats.peak, Math.abs(v));
                stats.step = Math.max(stats.step, step);
                if (Math.abs(v) > 0.002) {
                  if (quiet > packet.sampleRate * 0.03) stats.segments++;
                  quiet = 0;
                } else quiet++;
                last = v;
              }
              stats.blocks++;
            } finally {
              packet.close();
            }
          }
        })().catch(() => {
          stats.failed = true;
        });
      }
      return result;
    };
    AudioContext.prototype.createGain = function () {
      const node = create.call(this);
      nodes.set(node.gain, this);
      return node;
    };
    AudioParam.prototype.setValueAtTime = function (v, t) {
      anchors.set(this, t);
      if (v === 0.0001) window.audit.push({ action: "start", at: t });
      return set.call(this, v, t);
    };
    AudioParam.prototype.linearRampToValueAtTime = function (v, t) {
      window.ramps.push(v);
      const context = nodes.get(this);
      if (context)
        window.audit.push({
          action: "ramp",
          v,
          // Measure against the scheduled hold. The audio device clock can
          // advance a render quantum between these two JavaScript calls.
          duration: t - anchors.get(this),
          at: t - context.currentTime,
          time: performance.now(),
        });
      return fn.call(this, v, t);
    };
    HTMLMediaElement.prototype.pause = function () {
      window.audit.push({ action: "pause", time: performance.now() });
      return pause.call(this);
    };
    HTMLMediaElement.prototype.play = function () {
      window.audit.push({ action: "play", time: performance.now() });
      return play.call(this);
    };
  });
  for (let i = 0; i < 3; i++) {
    await page.getByLabel("Play", { exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => window.ramps.some((v) => v > 0)))
      .toBe(true);
    // A scheduled gain ramp can precede the first decoded block. Confirm
    // actual sound before testing the release, including on a cold device.
    await expect
      .poll(() => page.evaluate(() => window.fixtureSignal.segments), {
        timeout: 1800,
      })
      .toBe(i + 1);
    await delay(180);
    await page.evaluate(() => {
      window.ramps = [];
    });
    await page.getByLabel("Pause", { exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => window.ramps.at(-1)))
      .toBe(0.0001);
    await page.evaluate(() => {
      window.ramps = [];
    });
    await delay(100);
  }
  await delay(220);
  const signal = await page.evaluate(() => window.fixtureSignal);
  console.log("Master sine measurement", JSON.stringify(signal));
  assert.ok(
    !signal.failed && signal.blocks > 0,
    "Audio meter failed to initialize",
  );
  assert(signal.worklet, "Transport worklet was not active");
  assert.equal(signal.segments, 3);
  assert(
    signal.peak > 0.03 && signal.step < 0.02,
    "Discontinuity on 440 Hz playback",
  );
  const events = await page.evaluate(() => window.audit);
  const releases = events.filter((e) => e.action === "ramp" && e.v === 0.0001);
  assert(releases.length >= 3);
  for (const e of releases) {
    assert(Math.abs(e.duration - 0.008) < 1e-6);
    const paused = events.find((x) => x.action === "pause" && x.time > e.time);
    assert(
      paused && paused.time - e.time >= 8,
      "media paused before the fade completed",
    );
  }
  assert(events.filter((e) => e.action === "start").length >= 3);
  assert(
    events.filter(
      (e) =>
        e.action === "ramp" && e.v > 0.0001 && Math.abs(e.at - 0.008) < 0.003,
    ).length >= 3,
  );
  console.log("PASS gain release and restart x3 on native timeline");
  const clip = page.locator(".nle-clip.picture").first();
  const trim = clip.locator(".trim-edge.out").first();
  const width = async () => Math.round((await clip.boundingBox()).width);
  const orig = await width();
  const drag = async (dx) => {
    const { x, y, width: w, height: h } = await trim.boundingBox();
    await page.mouse.move(x + w / 2, y + h / 2);
    await page.mouse.down();
    await page.mouse.move(x + w / 2 + dx, y + h / 2, { steps: 15 });
    await delay(160);
    const during = await width();
    await page.mouse.up();
    await delay(900);
    const p = (await invoke("load_project")).project;
    const spans = p.tracks.flatMap((t) => t.clips.map((c) => c.duration));
    console.log(
      "drag",
      dx,
      "width",
      orig,
      during,
      await width(),
      "linked durations",
      spans,
    );
    assert(
      during <= orig + 1 &&
        (await width()) <= orig + 1 &&
        spans.length === 2 &&
        spans[0] === spans[1] &&
        spans[0] <= 120,
    );
    return spans[0];
  };
  assert.equal(await drag(145), 120);
  assert((await drag(-Math.round(orig / 3))) < 120);
  assert.equal(await drag(Math.round(orig / 2)), 120);
  console.log("PASS real trim, drag preview and linked-source cap");

  const port = page.locator(".nle-scroll");
  const header = page.locator(".ruler3 .track-head");
  const box = await port.boundingBox();
  const fixed = await header.boundingBox();
  const edge = fixed.x + fixed.width;
  const y = fixed.y + fixed.height / 2;
  const label = await page.locator(".new-visual").boundingBox();
  const scrub = async () => {
    await page.mouse.move(edge + 120, y);
    await page.mouse.down();
    await page.mouse.move(edge + 220, label.y + label.height / 2, { steps: 6 });
    await page.mouse.move(edge - 68, label.y + label.height / 2, { steps: 8 });
    await page.mouse.up();
    await delay(200);
    assert.equal(
      await page.evaluate(() => window.getSelection().toString()),
      "",
    );
  };
  await scrub();
  await page.mouse.move(edge + 75, label.y + label.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge + 235, label.y + label.height / 2, { steps: 6 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), "");
  const scrollX = () => port.evaluate((el) => el.scrollLeft);
  const pan = async (amount) => {
    await page.mouse.move(edge + 330, y);
    await page.mouse.wheel(0, amount);
    await delay(320);
  };
  await pan(140);
  assert((await scrollX()) > 0);
  assert(Math.abs((await header.boundingBox()).x - fixed.x) < 1);
  assert((await page.locator(".new-visual > span").boundingBox()).x >= edge);
  const blocked = await page.evaluate(
    ({ x, top, bot }) => {
      const layers = [];
      for (let y = top; y < bot; y += 3) {
        const el = document.elementFromPoint(x, y);
        if (el?.closest(".nle-lane,.new-visual,.ticks,.nle-clip"))
          layers.push(el.className);
      }
      return layers;
    },
    { x: edge - 42, top: box.y + 2, bot: box.y + box.height - 20 },
  );
  assert.deepEqual(blocked, []);
  await scrub();
  assert((await page.locator(".playhead3").boundingBox()).x >= edge - 3);
  console.log(
    "PASS no ruler or drop label text selection, fixed gutter, bounded playhead",
  );
  await pan(Math.round(box.width * 1.6));
  const parkedAt = await scrollX();
  assert(parkedAt > box.width);
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  const unchanged = (await invoke("load_project")).project;
  assert.equal(
    Math.max(
      ...unchanged.tracks.flatMap((t) =>
        t.clips.map((c) => c.start + c.duration),
      ),
    ),
    120,
  );
  const lane = page.locator(".nle-lane").first();
  const ppf = Number(await lane.getAttribute("data-ppf"));
  const row = await lane.boundingBox();
  const assetTile = await page.locator(".asset3").first().boundingBox();
  const target = edge + 250;
  await page.mouse.move(assetTile.x + 24, assetTile.y + 22);
  await page.mouse.down();
  await page.mouse.move(target, row.y + row.height / 2, { steps: 16 });
  await page.mouse.up();
  const starts = async () =>
    (await invoke("load_project")).project.tracks.flatMap((t) =>
      t.clips.filter((c) => c.start > 120).map((c) => c.start),
    );
  await expect.poll(async () => (await starts()).length).toBe(2);
  const [image, sound] = await starts();
  assert.equal(image, sound);
  assert(Math.abs(image - Math.round((parkedAt + 250) / ppf)) <= 1);
  const placed = await page.locator(".nle-clip.picture").first().boundingBox();
  assert(
    Math.abs(placed.x - target) < 5,
    "New clip moved after extending the sequence",
  );
  console.log(
    "PASS ordinary wheel beyond the cut and linked drop at frame",
    image,
  );
}
