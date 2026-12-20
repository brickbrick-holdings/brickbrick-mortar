import assert from "node:assert/strict";
import test from "node:test";
import {
  binFilter,
  organization,
  labelColor,
} from "../apps/web/src/studio/bins";
import { at, easeSegment, easings } from "../apps/web/src/studio/animation";
import { clip, blank, track, type Asset } from "../apps/web/src/studio/model";
import { attributes } from "../apps/web/src/studio/edits";
test("smart bins include child bins, motion analysis, nested use and label overrides", () => {
  const p = blank("Bin test"),
    v = track("visual"),
    a = { id: "file", kind: "video", name: "Reel" } as Asset;
  const c = clip("Shot", 0, 60);
  c.assetId = a.id;
  const parent = clip("Nested", 0, 60);
  parent.compound = { tracks: [{ ...v, clips: [c] }], transitions: [] };
  v.clips = [parent];
  p.tracks = [v];
  const b = organization(p);
  b.folders.push(
    { id: "day", name: "Day", parent: "" },
    { id: "take", name: "Take", parent: "day" },
  );
  b.files.file = "take";
  b.labels.file = 1;
  p.shotIndex = {
    file: [{ start: 0, end: 1, energy: 0.45, incoming: "", outgoing: "" }],
  };
  assert(binFilter(p, "High Motion", "day", "REE")(a));
  assert(!binFilter(p, "Unused", "day", "")(a));
  assert(!binFilter(p, "Audio", "", "")(a));
  const color = labelColor(p, c);
  assert(color);
  c.labelColor = 2;
  assert.notEqual(labelColor(p, c), color);
});
test("easing presets keep endpoints and leave adjacent handles editable", () => {
  for (const name of Object.keys(easings) as (keyof typeof easings)[]) {
    const keys = [
      { frame: 0, value: 1, mode: "Linear" },
      { frame: 30, value: 2, mode: "Linear" },
    ];
    const result = easeSegment(keys, 15, name);
    assert.equal(at(result, 0)[0], 1);
    assert.equal(at(result, 30)[0], 2);
    assert.ok(
      Array.from({ length: 31 }, (_, f) =>
        at(result, f).every(Number.isFinite),
      ).every(Boolean),
    );
    assert.equal(keys[0].mode, "Linear");
    if (name === "Overshoot") assert(at(result, 22)[0] > 2);
  }
});
test("selective paste deep copies effects and only requested automation", () => {
  const p = blank("Test"),
    v = track("visual"),
    src = clip("A", 0, 100),
    dst = clip("B", 120, 40);
  src.subject = { threshold: 0.3, choke: 0, feather: 0.15, blur: 0 };
  src.gainDb = -9;
  src.exposure = 1;
  src.curves = {
    exposure: [
      { frame: 20, value: 0.3, mode: "Linear" },
      { frame: 78, value: 0.4, mode: "Linear" },
    ],
  };
  dst.curves = { scale: [{ frame: 0, value: 0.8, mode: "Linear" }] };
  v.clips = [src, dst];
  p.tracks = [v];
  attributes(p, src, [dst.id], ["effects", "color"]);
  assert.equal(dst.exposure, 1);
  assert.equal(dst.gainDb, 0);
  assert.notEqual(dst.subject, src.subject);
  assert.equal(dst.subject?.threshold, 0.3);
  assert.equal(dst.curves.exposure?.length, 1);
  assert.equal(dst.curves.scale?.[0].value, 0.8);
});
