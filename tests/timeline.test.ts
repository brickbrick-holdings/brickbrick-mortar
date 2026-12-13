import test from "node:test";
import assert from "node:assert/strict";
import {
  blank,
  insertAsset,
  insertText,
  move,
  projectSchema,
  remove,
  split,
  trim,
  type Asset,
} from "../packages/timeline-schema/dist/index.js";

function videoProject() {
  const p = blank();
  const a: Asset = {
    id: "camera",
    kind: "video",
    name: "Camera",
    durationSec: 10,
    width: 1920,
    height: 1080,
    hasAudio: true,
    peaks: [0.4, 0.6],
  };
  p.assets.push(a);
  const c = insertAsset(p, a, "video", 0);
  return { p, c };
}
test("a split preserves timing and source offsets at double speed", () => {
  const { p, c } = videoProject();
  c.speed = 2;
  c.duration = 150;
  const next = split(p, c.id, 60);
  assert.equal(c.duration, 60);
  assert.equal(next.sourceIn, 4);
  assert.equal(next.duration, 90);
  assert.doesNotThrow(() => projectSchema.parse(p));
});
test("trims keep the remaining source range and ripple closes only the cut track", () => {
  const { p, c } = videoProject();
  const next = split(p, c.id, 120);
  const overlay = insertText(p, 120, "Title");
  trim(p, c.id, "in", 30);
  assert.equal(c.sourceIn, 1);
  remove(p, c.id, true);
  assert.equal(next.start, 30);
  assert.equal(overlay.start, 120);
  assert.doesNotThrow(() => projectSchema.parse(p));
});
test("locks prevent edits and validation rejects overlaps and incompatible tracks", () => {
  const { p, c } = videoProject();
  p.tracks[0].locked = true;
  assert.throws(() => split(p, c.id, 30), /Unlock/);
  p.tracks[0].locked = false;
  const next = split(p, c.id, 120);
  move(p, next.id, "video", 119);
  assert.equal(projectSchema.safeParse(p).success, false);
  next.start = 120;
  move(p, next.id, "audio", 0);
  assert.equal(projectSchema.safeParse(p).success, false);
});
test("versioned projects reject missing assets and out-of-source edits", () => {
  const { p, c } = videoProject();
  c.sourceIn = 2;
  assert.equal(projectSchema.safeParse(p).success, false);
  c.sourceIn = 0;
  p.assets = [];
  assert.equal(projectSchema.safeParse(p).success, false);
  assert.equal(projectSchema.parse(blank()).version, 1);
});
