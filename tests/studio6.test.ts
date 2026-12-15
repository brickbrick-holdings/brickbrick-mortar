import test from "node:test";
import assert from "node:assert/strict";
import {
  blank,
  clip,
  track,
  place,
  trim,
  amplitude,
  locate,
} from "../apps/web/src/studio/model";
import {
  moveSelection,
  removeClips,
  closeGaps,
} from "../apps/web/src/studio/edits";
test("group move preserves offsets and rejects occupied tracks before moving anything", () => {
  const p = blank(),
    a = p.tracks[0],
    b = track("visual");
  p.tracks.push(b);
  const x = clip("one", 0, 10),
    y = clip("two", 12, 5),
    obstacle = clip("blocked", 32, 3);
  place(a, x);
  place(b, y);
  place(b, obstacle);
  assert.throws(() => moveSelection(p, [x.id, y.id], x.id, a.id, 20));
  assert.equal(x.start, 0);
  moveSelection(p, [x.id, y.id], x.id, a.id, 5);
  assert.equal(y.start, 17);
  removeClips(p, [x.id, y.id], true);
  assert.ok(!locate(p, x.id) && !locate(p, y.id));
  assert.equal(obstacle.start, 27);
});
test("ripple trim and close gaps preserve relative order and adjacent cuts", () => {
  const p = blank(),
    t = p.tracks[0],
    a = clip("title", 4, 10),
    b = clip("next", 18, 5);
  place(t, a);
  place(t, b);
  trim(p, a.id, "out", 11, true);
  assert.equal(b.start, 15);
  closeGaps(p, [], t.id);
  assert.deepEqual(
    t.clips.map((c) => c.start),
    [0, 7],
  );
});
test("audio fade curves interpolate at their documented midpoints", () => {
  const c = clip("audio", 0, 100);
  c.fadeIn = 20;
  for (const [curve, value] of [
    ["linear", 0.5],
    ["exponential", 0.25],
    ["logarithmic", Math.sqrt(0.5)],
  ] as const) {
    c.fadeCurve = curve;
    assert.equal(amplitude(c, 10), value);
  }
});
