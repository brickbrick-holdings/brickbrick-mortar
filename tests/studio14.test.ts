import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blank,
  clip,
  track,
  transformAt,
  dbAt,
  type Asset,
} from "../apps/web/src/studio/model";
import {
  moveWaypoint,
  cutAngle,
  cameraAt,
  draftClips,
} from "../apps/web/src/studio/editor14";
import { graphic, shapes, titles } from "../apps/web/src/studio/graphics";
import { flat, rackParams } from "../apps/web/src/studio/bus";

test("Only a neutral strip can take the direct audio path", () => {
  const active = (s: Parameters<typeof rackParams>[0]) =>
    rackParams(s, 0).slice(0, 9).some(Boolean);
  assert.equal(active(flat), false);
  for (const control of [
    { db: -3 },
    { pan: 0.2 },
    { mute: true },
    { eq: true },
    { compressor: true },
    { dynamics: true },
    { limiter: true },
    { room: 0.2 },
    { delay: 0.4 },
    { curves: { gain: [{ frame: 0, value: -8, mode: "linear" }] } },
  ])
    assert.ok(active({ ...flat, ...control }));
});

test("Ten editable titles and six vector primitives", () => {
  for (const vector of [false, true]) {
    const p = blank();
    (vector ? shapes : titles).forEach((_, i) => {
      const c = graphic(p, 150 * i, i, vector);
      if (vector) {
        assert.equal(c.shape?.kind, shapes[i]);
        assert.equal(c.text, null);
      } else {
        assert.ok(c.text);
        assert.ok(Object.keys(c.curves ?? {}).length);
      }
    });
  }
});
test("Position tangent and gain easing use the sampled curves", () => {
  const c = clip("Take", 0, 90);
  c.motion = [0, 30].map((frame) => ({
    frame,
    x: frame / 30,
    y: 0.5,
    scale: 1,
    rotation: 0,
  }));
  moveWaypoint(c, 0, "outgoing", 0.3, 0.85);
  assert.ok(transformAt(c, 15).y > 0.58);
  c.curves!.gain = [
    { frame: 0, value: -20, mode: "Ease In" },
    { frame: 30, value: 0, mode: "Linear" },
  ];
  assert.equal(dbAt(c, 15), -15);
});
test("Multicam keeps audio running and diff separates changed, added and removed clips", () => {
  const p = blank();
  p.tracks = [track("visual"), track("visual"), track("audio")];
  for (const [i, t] of p.tracks.entries()) {
    const id = "a" + i;
    p.assets.push({ id, kind: i === 2 ? "audio" : "video" } as Asset);
    t.clips = [{ ...clip(id, 0, 120), assetId: id }];
  }
  const before = structuredClone(p);
  cutAngle(p, 20, 0);
  cutAngle(p, 55, 1);
  assert.equal(cameraAt(p, 25)[1]?.disabled, true);
  assert.equal(cameraAt(p, 55)[1]?.disabled, false);
  assert.deepEqual(p.tracks[2], before.tracks[2]);
  const kinds = new Set(
    [...draftClips(before, p).values()].flat().map((v) => v.kind),
  );
  assert.equal(kinds.size, 3);
});
