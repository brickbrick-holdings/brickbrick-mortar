import assert from "node:assert/strict";
import test from "node:test";
import { blank, clip, seam, transitions } from "../apps/web/src/studio/model";
import {
  MomentIndex,
  placeMoment,
  applyPreset,
  savePreset,
} from "../apps/web/src/studio/Moments";
const TPS = 254016000000;
function sample() {
  const p = blank();
  p.assets = [
    {
      id: "a",
      kind: "video",
      name: "Day 2",
      durationSec: 3600,
      width: 1280,
      height: 720,
      hasAudio: true,
      peaks: [],
      rms: [],
    },
  ];
  p.shotIndex = {
    a: Array.from({ length: 10000 }, (_, i) => ({
      start: (i * TPS) / 3,
      end: ((i + 1) * TPS) / 3,
      incoming: "static",
      outgoing: "static",
      energy: i === 600 ? 0.4 : 0.02,
      framing: i === 600 ? "close-up" : "wide",
      subject: i === 600 ? "runner" : "street",
      histogram: i === 600 ? [10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] : [],
    })),
  };
  p.transcripts = {
    a: [
      { start: 7, end: 7.3, word: "hello" },
      { start: 7.4, end: 8, word: "world!" },
    ],
  };
  return p;
}
test("local search locates shot tags, motion, color and word spans", () => {
  const p = sample(),
    index = new MomentIndex(p);
  const start = performance.now(),
    rows = index.search("find a fast red close up of the runner");
  const ms = performance.now() - start;
  assert(ms <= 20, "Lookup took " + ms + " ms");
  console.log("Local search, 10000 shots (ms)", ms);
  assert.equal(rows[0].start, 200);
  const hit = index.search("hello world")[0];
  assert.equal(hit.start, 7);
  assert.equal(hit.end, 8);
  const added = placeMoment(p, hit, 34, p.tracks[0].id);
  assert.equal(added.sourceIn, 7);
  assert.equal(added.duration, 30);
  assert.equal(p.tracks[2].clips[0].sourceIn, 7);
  assert.equal(p.tracks[2].clips[0].link, added.link);
});
test("grade and effect presets preserve timing and rebind the target audio", () => {
  const p = sample();
  const a = {
    ...clip("From", 0, 20),
    exposure: 0.4,
    assetId: "a",
    temperature: 0.15,
    modulators: [
      {
        audio: "old",
        source: "kick",
        target: "scale",
        attack: 10,
        decay: 180,
        threshold: 0.1,
        amount: 15,
      },
    ],
  };
  const b = { ...clip("To", 30, 60), assetId: "a" };
  p.tracks[0].clips = [a, b];
  p.tracks[2].clips = [
    {
      ...clip("Music", 0, 100),
      id: "sound",
      assetId: "a",
      beats: [47],
      beatMarks: [{ frame: 47, kind: "kick", strength: 1 }],
    },
  ];
  const preset = savePreset("Summer", a);
  assert(!JSON.stringify(preset).includes('"old"'));
  applyPreset(p, b.id, preset);
  assert.equal(b.start, 30);
  assert.equal(b.duration, 60);
  assert.equal(b.temperature, 0.15);
  assert.equal(b.exposure, 0.4);
  assert.equal(p.tracks[0].clips[1].modulators?.[0].audio, "sound");
  assert(p.tracks[0].clips[1].curves?.scale?.some((k) => k.value > 1));
  p.tracks[0].locked = true;
  assert.throws(() => applyPreset(p, b.id, preset));
});
test("optical flow morph is a visual seam", () => {
  const p = blank();
  const a = clip("Left", 0, 30),
    b = clip("Right", 30, 30);
  p.tracks[0].clips = [a, b];
  seam(p, a.id, b.id, "morph", 12);
  assert.equal(p.transitions[0].kind, "morph");
  assert.match(transitions.morph, /Morph Cut/);
});
