import test from "node:test";
import assert from "node:assert/strict";
import {
  blank,
  insert,
  locate,
  track,
  type Asset,
} from "../apps/web/src/studio/model";
import {
  transcript,
  ripple,
  kinetic,
  cleanup,
  styles,
} from "../apps/web/src/studio/speechEdit";
const av: Asset = {
  id: "camera",
  kind: "video",
  name: "Cam",
  durationSec: 4,
  width: 320,
  height: 180,
  hasAudio: true,
  peaks: [0.5],
  rms: [0],
};
function fixture() {
  const p = blank();
  p.assets.push(av);
  const c = insert(p, av, 0);
  p.transcripts = {
    camera: [
      { word: "Good", start: 0, end: 0.5 },
      { word: "um", start: 0.5, end: 1 },
      { word: "morning", start: 2, end: 3 },
    ],
  };
  return { p, c };
}
test("Transcript cuts linked media, protects locked audio and leaves a short equal-power seam", () => {
  const { p, c } = fixture(),
    spans = transcript(p, c);
  assert.equal(cleanup(p, c, spans).length, 2);
  p.tracks[2].locked = true;
  assert.throws(() => ripple(p, c.id, [spans[1]]), /Unlock/);
  p.tracks[2].locked = false;
  ripple(p, c.id, [spans[1]]);
  for (const t of p.tracks.filter((t) => t.clips.length))
    assert.deepEqual(
      t.clips.map((c) => [c.start, c.duration, c.sourceIn]),
      [
        [0, 15, 0],
        [15, 90, 1],
      ],
    );
  assert.equal(p.transitions[0].kind, "power");
  assert.equal(transcript(p, p.tracks[2].clips[1])[0].start, 45);
});
test("Caption presets make editable timed words and skip pauses", () => {
  for (const style of styles.keys()) {
    const { p, c } = fixture();
    kinetic(p, transcript(p, c), style);
    const text = p.tracks.flatMap((t) => t.clips).filter((c) => c.caption);
    assert.deepEqual(
      text.map((c) => c.start),
      [0, 15, 60],
    );
    assert.ok(text.every((c) => c.curves?.scale?.length));
  }
});

import {
  align,
  bind,
  settings,
  switchSequence,
  nestSequence,
  pin,
} from "../apps/web/src/studio/creative";
test("Kick pulses peak at the hit and decay back to the neutral scale", () => {
  const { p, c } = fixture();
  bind(
    p,
    c.id,
    p.tracks[2].clips[0].id,
    [{ frame: 30, strength: 1, kind: "kick" }],
    settings,
  );
  assert.equal(c.curves?.scale?.find((k) => k.frame === 30)?.value, 1.12);
  assert.equal(c.curves?.scale?.at(-1)?.value, 1);
});
test("Sequence snapshots have independent timelines and nest without recursion", () => {
  const { p, c } = fixture();
  switchSequence(p, -2);
  locate(p, c.id)!.c.gainDb = -4;
  switchSequence(p, 0);
  assert.equal(locate(p, c.id)?.c.gainDb, 0);
  assert.ok(locate(p, nestSequence(p, 0, 120))?.c.compound);
});
test("Subframe trim follows a linked pair and portrait pans stay within bounds", () => {
  const { p, c } = fixture();
  p.tracks.push(track("audio"));
  const b = { ...p.tracks[2].clips[0], id: "external", link: null };
  p.tracks.at(-1)!.clips.push(b);
  align(p, c.id, b.id, 0.015);
  assert.equal(b.start, 1);
  assert.ok(Math.abs(b.sourceIn - (1 / 30 - 0.015)) < 1e-7);
  pin(
    p,
    c.id,
    "",
    Array.from({ length: c.duration }, () => [0.8, 0.5, 1]),
  );
  assert.equal(p.aspect, "9:16");
  assert.ok(c.curves!.x![0].value < 0.5);
});

import { updateBindings } from "../apps/web/src/studio/creative";
test("A moving sound source moves linked modulation without a playback loop", () => {
  const { p, c } = fixture(),
    a = p.tracks[2].clips[0];
  bind(p, c.id, a.id, [{ frame: 10, kind: "kick", strength: 1 }], settings);
  const old = structuredClone(p);
  a.start = 30;
  updateBindings(p, old);
  assert.equal(c.curves?.scale?.find((v) => v.frame === 40)?.value, 1.12);
  assert.deepEqual(a.beats, [10]);
});

test("Tracked pens preserve handle offsets and mosaics follow source coordinates", () => {
  const { p, c } = fixture();
  c.pen = {
    points: [
      [0.4, 0.25, 0.1, 0],
      [0.6, 0.25, 0, 0],
      [0.5, 0.6, 0, 0],
    ],
    feather: 0.01,
    expansion: 0,
    invert: false,
  };
  const motion = Array.from({ length: c.duration }, (_, i) =>
    i ? [0.7, 0.4, 1.5] : [0.5, 0.25, 1],
  );
  pin(p, c.id, "pen", motion);
  assert.ok(Math.abs(c.curves!.pen0![1].value - 0.55) < 1e-6);
  assert.ok(Math.abs(c.curves!.pen2![1].value - 0.15) < 1e-6);
  pin(p, c.id, "mosaic", motion);
  assert.equal(c.effects![0].kind, 12);
  assert.equal(c.curves!.mosaicX![1].value, 0.7);
  assert.equal(c.curves!.mosaicSize![1].value, 0.14 * 1.5);
});

test("Silence cleanup rolls sound ahead and keeps the incoming phrase in sync", () => {
  const { p, c } = fixture();
  const spans = transcript(p, c);
  const pause = cleanup(p, c, spans).filter((w) => w.pause);
  ripple(p, c.id, pause, 2);
  const v = p.tracks[0].clips[1],
    a = p.tracks[2].clips[1];
  assert.equal(a.start + 2, v.start);
  assert.equal(a.duration - 2, v.duration);
  assert.ok(Math.abs(a.sourceIn + 2 / p.fps - v.sourceIn) < 1e-7);
  assert.equal(p.transitions[0].kind, "power");
});
test("Sub-bass follows the sampled envelope independently of drum markers", () => {
  const { p, c } = fixture(),
    a = p.tracks[2].clips[0];
  const bass = Array(410).fill(0);
  bass[100] = 1;
  bind(p, c.id, a.id, [], { ...settings, source: "sub", bass, bassStart: 0 });
  assert.equal(c.curves?.scale?.find((k) => k.frame === 30)?.value, 1.12);
  assert.ok(!a.beatMarks?.length);
});

import { portraitSequence } from "../apps/web/src/studio/creative";
test("Sequence portrait analysis is atomic and restarts tracking on every cut", async () => {
  const { p, c } = fixture();
  const second = insert(p, av, c.duration);
  let shots = 0;
  const commit = await portraitSequence(p, async <T>() => {
    shots++;
    return Array.from({ length: c.duration }, () => [
      shots === 1 ? 0.25 : 0.75,
      0.5,
      1,
    ]) as T;
  });
  assert.equal(shots, 2);
  assert.equal(p.aspect, "16:9");
  commit(p);
  assert.equal(p.aspect, "9:16");
  assert.ok(c.curves!.x![0].value > 0.5);
  assert.ok(second.curves!.x![0].value < 0.5);
});
