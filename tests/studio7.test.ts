import test from "node:test";
import assert from "node:assert/strict";
import { blank, insert, boundTrim, trim } from "../apps/web/src/studio/model";
test("drag preview cannot exceed a linked source, including reverse and rate changes", () => {
  const p = blank();
  const a = {
    id: "source",
    kind: "video" as const,
    name: "video",
    durationSec: 4,
    hasAudio: true,
    width: 100,
    height: 100,
    peaks: [],
    rms: [],
  };
  p.assets.push(a);
  const visual = insert(p, a, 60);
  const audio = p.tracks.find((t) => t.kind === "audio")!.clips[0];
  for (const c of [visual, audio]) {
    assert.equal(boundTrim(p, c.id, "out", 500), 180);
    assert.equal(boundTrim(p, c.id, "in", 0), 60);
  }
  trim(p, visual.id, "out", 150);
  for (const c of [visual, audio]) {
    c.reverse = true;
    assert.equal(boundTrim(p, c.id, "out", 500), 150);
  }
  assert.equal(boundTrim(p, visual.id, "in", 0), 30);
  for (const c of [visual, audio]) {
    c.reverse = false;
    c.duration = 30;
    c.speed = 2;
  }
  assert.equal(boundTrim(p, visual.id, "out", 500), 120);
  assert.equal(boundTrim(p, audio.id, "out", 500), 120);
});
