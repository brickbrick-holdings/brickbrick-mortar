import test from "node:test";
import assert from "node:assert/strict";
import {
  blank,
  track,
  clip,
  insert,
  split,
  trim,
  move,
  seam,
  sample,
  addMarker,
  erase,
  locate,
  title,
  dbAt,
  amplitude,
  migrate,
  type Asset,
} from "../apps/web/src/studio/model";
const av: Asset = {
  id: "camera",
  kind: "video",
  name: "Cam",
  durationSec: 4,
  width: 320,
  height: 180,
  hasAudio: true,
  peaks: [0.5],
  rms: [0.32],
};
const setup = () => {
  const p = blank();
  p.assets.push(av);
  const c = insert(p, av, 0);
  const audio = p.tracks.find((t) => t.kind === "audio")!;
  return { p, c, a: audio.clips[0], audio };
};
test("linked insert, vertical move, split and source trim keep A/V on the same frames", () => {
  const { p, c, a } = setup();
  assert.ok(c.link && c.link === a.link);
  const top = track("visual");
  p.tracks.push(top);
  move(p, c.id, top.id, 8);
  assert.equal(a.start, 8);
  assert.equal(locate(p, c.id)?.t.id, top.id);
  split(p, c.id, 68);
  const right = top.clips.find((v) => v.start === 68)!;
  const rightAudio = p.tracks
    .flatMap((t) => t.clips)
    .find((v) => v.id !== right.id && v.link === right.link)!;
  assert.equal(rightAudio.sourceIn, 2);
  trim(p, right.id, "in", 83);
  assert.equal(right.duration, 45);
  assert.equal(rightAudio.start, 83);
  assert.equal(right.sourceIn, 2.5);
});
test("unified V tracks allow graphics and video, preserving bottom-to-top ordering", () => {
  const { p, c } = setup();
  const upper = title(p, 0, "Title");
  assert.equal(locate(p, upper.id)?.t, p.tracks[1]);
  const next = title(p, 0, "Caption", true);
  assert.equal(
    p.tracks.filter((t) => t.kind === "visual").at(-1),
    locate(p, next.id)?.t,
  );
  assert.equal(locate(p, c.id)?.t, p.tracks[0]);
  assert.throws(() => move(p, c.id, p.tracks[2].id, 0), /compatible/);
});
test("clip markers follow move, trim, split and ripple separately from ruler markers", () => {
  const { p, c, a } = setup();
  const m = addMarker(p, c.id, 75),
    audioCue = addMarker(p, a.id, 81),
    r = addMarker(p, null, 18);
  split(p, c.id, 60);
  const right = p.tracks[0].clips[1];
  assert.equal(right.markers[0].frame, 15);
  erase(p, c.id, true);
  assert.equal(right.start, 0);
  trim(p, right.id, "in", 5);
  assert.equal(right.markers[0].frame, 10);
  move(p, right.id, p.tracks[1].id, 20);
  assert.equal(right.start + right.markers[0].frame, 30);
  assert.equal(right.markers[0].id, m.id);
  assert.equal(
    p.tracks
      .flatMap((t) => t.clips)
      .flatMap((c) => c.markers)
      .find((v) => v.id === audioCue.id)?.frame,
    16,
  );
  assert.equal(p.markers[0], r);
});
test("seam preview spans the cut, covers exactly the neighbors and disappears after separation", () => {
  const { p, c } = setup();
  split(p, c.id, 60);
  const b = p.tracks[0].clips[1],
    j = seam(p, c.id, b.id, "fade", 18);
  assert.equal(sample(p, b, 50), null);
  assert.equal(sample(p, c, 69), null);
  assert.equal(sample(p, b, 60)?.mix, 0.5);
  assert.equal(sample(p, c, 60)?.mix, 0.5);
  assert.equal(sample(p, b, 60)?.local, 4.5);
  assert.equal(sample(p, c, 60)?.local, 55.5);
  assert.throws(() => seam(p, c.id, b.id, "power", 18), /compatible/);
  move(p, b.id, p.tracks[0].id, 70);
  assert.ok(!p.transitions.includes(j));
});
test("volume interpolation, manual fades and split interpolate the held endpoints", () => {
  const { p, a } = setup();
  a.keys = [
    { frame: 10, db: -20 },
    { frame: 50, db: 0 },
  ];
  a.fadeIn = 20;
  a.fadeOut = 25;
  assert.equal(dbAt(a, 30), -10);
  assert.ok(Math.abs(amplitude(a, 10) - 0.05) < 1e-7);
  assert.equal(amplitude(a, 120), 0);
  split(p, a.id, 30);
  const b = locate(p, a.id)!.t.clips[1];
  assert.equal(b.keys[0].db, -10);
  assert.equal(a.keys.at(-1)!.db, -10.5);
  assert.equal(b.fadeOut, 25);
});
test("a locked linked track prevents edits and a second simultaneous camera gets free audio", () => {
  const { p, c, audio } = setup();
  audio.locked = true;
  assert.throws(() => split(p, c.id, 60), /Unlock/);
  const two = insert(p, av, 0, p.tracks[1].id);
  assert.ok(two.link);
  assert.equal(p.tracks.filter((t) => t.kind === "audio").length, 2);
});
test("previous projects migrate to editable linked media, labels, gains and visual roles", () => {
  const legacy = { ...clip("Old", 0, 60), assetId: "old", gain: 0.5 };
  const p = migrate({
    version: 1,
    name: "Old project",
    fps: 30,
    aspect: "9:16",
    migrationAssets: [{ old: "old", asset: av }],
    tracks: [{ role: "video", clips: [legacy], locked: false, muted: false }],
    markers: [{ id: "cue", frame: 2, label: "Cue" }],
  });
  assert.equal(p.version, 2);
  assert.ok(p.tracks.find((t) => t.kind === "visual")?.clips[0].link);
  assert.equal(
    p.tracks.find((t) => t.kind === "audio")?.clips[0].assetId,
    av.id,
  );
  assert.ok(Math.abs(p.tracks[0].clips[0].gainDb + 6.02) < 0.01);
  assert.equal(p.markers[0].label, "Cue");
});
