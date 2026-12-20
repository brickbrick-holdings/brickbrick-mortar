import {
  fragment,
  paste,
  retime,
  attributes,
  compound,
  expand,
  playable,
  dimensions,
  conform,
  removeClips,
  linkClips,
} from "../apps/web/src/studio/edits";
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
  assert.equal(p.version, 3);
  assert.equal(p.schemaVersion, 4);
  assert.ok(p.tracks.find((t) => t.kind === "visual")?.clips[0].link);
  assert.equal(
    p.tracks.find((t) => t.kind === "audio")?.clips[0].assetId,
    av.id,
  );
  assert.ok(Math.abs(p.tracks[0].clips[0].gainDb + 6.02) < 0.01);
  assert.equal(p.markers[0].label, "Cue");
});

test("paste attributes selectively across linked clips and scale speed, fades and markers", () => {
  const { p, c, a } = setup();
  const source = {
    ...c,
    scale: 1.5,
    exposure: 1.4,
    fill: "mono" as const,
    pan: -0.75,
    speed: 2,
    reverse: true,
    maintainPitch: true,
  };
  a.markers.push({ frame: 90, id: "cue", label: "Cue", color: "#ffaa00" });
  attributes(p, source, [c.id, a.id], ["speed", "audio", "color"]);
  assert.equal(c.scale, 1);
  assert.equal(c.exposure, 1.4);
  assert.equal(a.pan, -0.75);
  assert.equal(a.fill, "mono");
  assert.equal(c.duration, 60);
  assert.equal(a.duration, 60);
  assert.equal(a.markers[0].frame, 45);
  assert.equal(c.reverse, true);
  trim(p, c.id, "in", 12);
  assert.equal(c.sourceIn, 0);
  trim(p, c.id, "out", 48);
  assert.equal(c.sourceIn, 0.8);
});
test("compound clips preserve linked content, trims, preview timing, nesting and expansion", () => {
  const { p, c } = setup();
  const wrapper = compound(p, [c.id]);
  trim(p, wrapper, "in", 15);
  trim(p, wrapper, "out", 100);
  const outer = compound(p, [wrapper]);
  const flat = playable(p);
  const visible = flat.tracks
    .flatMap((t) => t.clips)
    .filter((c) => !c.disabled);
  assert.equal(visible.length, 2);
  for (const c of visible) {
    assert.equal(c.start, 15);
    assert.equal(c.duration, 85);
    assert.equal(c.sourceIn, 0.5);
    assert.ok(c.id.length <= 90);
  }
  const back = expand(p, outer);
  const parts = expand(p, back[0]).map((id) => locate(p, id)!.c);
  assert.equal(parts.length, 2);
  assert.ok(parts[0].link && parts[0].link === parts[1].link);
  assert.throws(() => trim(p, parts[0].id, "out", 160));
});
test("unlink checks every selected pair and its partner before editing", () => {
  const { p, c } = setup();
  const copy = paste(p, fragment(p, [c.id]), 120);
  const other = paste(p, fragment(p, [c.id]), 240);
  const partner = locate(p, copy[1])!;
  partner.t.locked = true;
  assert.throws(() => linkClips(p, [c.id, copy[0]]), /Unlock/);
  assert.ok(c.link && partner.c.link);
  partner.t.locked = false;
  linkClips(p, [c.id, ...copy]);
  assert.ok(
    p.tracks
      .flatMap((t) => t.clips)
      .filter((v) => !other.includes(v.id))
      .every((v) => !v.link),
  );
  assert.ok(other.every((id) => locate(p, id)!.c.link));
});
test("copy, duplicate, unlink, link and ripple preserve originals and independent IDs", () => {
  const { p, c } = setup();
  const f = fragment(p, [c.id]);
  const copy = paste(p, f, 120);
  assert.equal(copy.length, 2);
  const [x, y] = copy.map((id) => locate(p, id)!.c);
  assert.ok(x.link === y.link && x.link !== c.link);
  linkClips(p, [x.id]);
  assert.equal(y.link, null);
  linkClips(p, copy);
  removeClips(p, [c.id], true);
  assert.equal(x.start, 0);
  assert.equal(y.start, 0);
  assert.equal(locate(p, c.id), undefined);
});
test("v0.3 migration is deterministic and archives every source field", () => {
  const { p } = setup();
  const old = JSON.parse(JSON.stringify(p));
  delete old.schemaVersion;
  old.version = 2;
  old.pluginMetadata = { opaque: 32 };
  old.tracks.forEach((t: any) =>
    t.clips.forEach((c: any) => {
      delete c.fill;
      delete c.maintainPitch;
    }),
  );
  const copy = structuredClone(old);
  const m = migrate(old);
  assert.deepEqual(old, copy);
  assert.deepEqual(migrate(old), m);
  assert.deepEqual(m.legacy, copy);
  assert.equal(m.tracks[0].clips[0].maintainPitch, false);
  assert.equal(m.tracks[0].clips[0].fill, "stereo");
  assert.throws(() => migrate({ ...old, schemaVersion: 5 }));
});
test("4:3, arbitrary canvas and decimal frame rates preserve source boundaries", () => {
  const { p, c, a } = setup();
  p.aspect = "4:3";
  assert.deepEqual(dimensions(p), [1440, 1080]);
  p.aspect = "custom";
  p.width = 803;
  p.height = 601;
  assert.deepEqual(dimensions(p), [803, 601]);
  a.keys.push({ frame: 119, db: 6 });
  conform(p, 23.976);
  assert.equal(p.fps, 23.976);
  assert.equal(c.duration, a.duration);
  assert.ok(c.duration / p.fps <= 4.001);
  assert.ok(a.keys[0].frame < a.duration);
});
