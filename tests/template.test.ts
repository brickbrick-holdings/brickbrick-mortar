import test from "node:test";
import assert from "node:assert/strict";
import { blank, clip, type Asset } from "../apps/web/src/studio/model";
import {
  buildTemplate,
  replaceSlot,
  type Plan,
} from "../apps/web/src/studio/template";
import { rangeProject } from "../apps/web/src/studio/range";
test("template replacement keeps curves, grade and joins, including cross-rate projects", () => {
  const p = blank();
  const plan: Plan = {
    fps: 60,
    version: 1,
    slots: [1, 2].map((index) => ({
      start: (index - 1) * 48,
      duration: 48,
      marks: [],
      placeholder: {
        index,
        motion: "left",
        label: "Moving",
        energy: 0.5,
        framing: "medium",
      },
      transition: "whip",
      ramp: 0.4,
    })),
  };
  buildTemplate(p, plan, 0);
  const c = p.tracks.at(-1)!.clips[0],
    curves = structuredClone(c.curves),
    seams = structuredClone(p.transitions);
  c.exposure = 1;
  replaceSlot(
    c,
    { id: "a", name: "shot", durationSec: 0.4, kind: "video" } as Asset,
    30,
  );
  assert.equal(c.duration, 24);
  assert.equal(c.speed, 0.5);
  assert.equal(c.exposure, 1);
  assert.ok(!c.placeholder);
  assert.deepEqual(c.curves, curves);
  assert.deepEqual(p.transitions, seams);
  assert.equal(c.curves?.speed?.length, 2);
  assert.throws(() => buildTemplate(p, { ...plan, version: 2 }, 0));
});
test("range trim is non-destructive and preserves local beats", () => {
  const p = blank(),
    c = clip("title", 30, 60);
  c.text = "test";
  c.beats = [5, 25, 40];
  c.beatMarks = [{ frame: 25, kind: "hat", strength: 1 }];
  p.tracks[0].clips.push(c);
  const r = rangeProject(p, 45, 68).tracks[0].clips[0];
  assert.deepEqual([r.start, r.duration, r.beatMarks?.[0].frame], [0, 23, 10]);
  assert.equal(c.duration, 60);
});
