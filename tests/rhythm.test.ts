import test from "node:test";
import assert from "node:assert/strict";
import {
  blank,
  clip,
  split,
  transformAt,
  track,
  dbAt,
} from "../apps/web/src/studio/model";
import {
  beatMotion,
  duckEnvelope,
  analyze,
  applyAutomation,
  drumRequest,
  drumMarkers,
} from "../apps/web/src/studio/rhythm";
test("shake and pulse generate editable keys and splits preserve interpolation", () => {
  const p = blank(),
    c = clip("picture", 0, 90);
  p.tracks[0].clips = [c];
  c.beats = [10, 40, 70];
  c.motion = beatMotion(c, c.beats, p.fps, false, 1, 180);
  assert.ok(transformAt(c, 10).rotation > 0);
  assert.ok(transformAt(c, 40).rotation < 0);
  assert.equal(transformAt(c, 16).rotation, 0);
  const right = transformAt(c, 12);
  split(p, c.id, 12);
  const second = p.tracks[0].clips[1];
  assert.deepEqual(second.beats, [28, 58]);
  assert.deepEqual(transformAt(second, 0), { ...right, frame: 0 });
  const sample = clip("pulse", 0, 90);
  sample.motion = beatMotion(sample, [8], 30, true, 1);
  assert.ok(transformAt(sample, 8).scale > 1);
  assert.equal(transformAt(sample, 8).rotation, 0);
});
test("local dialogue windows produce smooth attack/release and preserve existing automation", async () => {
  const p = blank(),
    music = clip("music", 30, 120),
    voice = clip("dialogue", 45, 75);
  music.assetId = "song";
  voice.assetId = "talk";
  music.keys = [
    { frame: 0, db: -2 },
    { frame: 119, db: -2 },
  ];
  p.tracks[2].clips = [music];
  const dialog = track("audio");
  dialog.clips = [voice];
  p.tracks.push(dialog);
  const result = await analyze(
    p,
    {
      op: "auto_duck_audio",
      musicClipId: music.id,
      dialogueTrackId: dialog.id,
      duckDb: -12,
    },
    music.id,
    async (cmd, args) => {
      assert.equal(cmd, "transcribe_clip");
      assert.equal(args.localOnly, true);
      return [
        { word: "Hello", start: 0.1, end: 0.5 },
        { word: "[music]", start: 1, end: 2 },
      ] as never;
    },
  );
  applyAutomation(p, result);
  assert.equal(dbAt(music, 0), -2);
  assert.equal(dbAt(music, 20), -14);
  assert.ok(Math.abs(dbAt(music, 36) - (-2 - 12 / 7)) < 0.0001);
  assert.equal(dbAt(music, 60), -2);
  assert.throws(() => duckEnvelope(music, [], 30, -12), /No overlapping/);
});
test("shake tool detects real source range and maps reversed audio to the video", async () => {
  const p = blank(),
    v = clip("Picture", 30, 80),
    a = clip("Song", 15, 120);
  v.assetId = "footage";
  a.assetId = "song";
  a.reverse = true;
  a.speed = 2;
  a.sourceIn = 1;
  p.tracks[0].clips = [v];
  p.tracks[2].clips = [a];
  const result = await analyze(
    p,
    { op: "add_camera_shake", clipId: v.id },
    v.id,
    async (cmd, args) => {
      assert.equal(cmd, "classify_beats");
      assert.deepEqual(args, { id: "song", start: 1, duration: 8, fps: 30 });
      return [2, 4, 6].map((n) => ({
        frame: n * 30,
        kind: "kick",
        strength: 1,
      })) as never;
    },
  );
  applyAutomation(p, result);
  assert.deepEqual(a.beats, [29, 59, 89]);
  assert.deepEqual(
    a.beatMarks?.map((m) => m.frame),
    a.beats,
  );
  assert.ok(v.motion!.some((k) => k.frame === 14 && k.rotation !== 0));
});

test("color classified drum markers at timeline frames without duplicating them", async () => {
  const p = blank(),
    music = clip("song", 30, 120);
  music.assetId = "track";
  music.speed = 2;
  p.tracks[2].clips = [music];
  const colors = drumRequest("mark snares pink/purple, kicks red")!;
  assert.equal(drumRequest("shake on kicks"), undefined);
  assert.equal(drumRequest("label hats purple")?.hat, "#a855f7");
  const result = await analyze(
    p,
    { op: "detect_beats" },
    music.id,
    async (cmd) => {
      assert.equal(cmd, "classify_beats");
      return [
        { frame: 10, strength: 1, kind: "kick" },
        { frame: 20, strength: 1, kind: "snare" },
        { frame: 30, strength: 1, kind: "hat" },
      ] as never;
    },
  );
  assert.equal(drumMarkers(p, result, colors), 2);
  drumMarkers(p, result, colors);
  assert.deepEqual(
    p.markers.map((m) => [m.frame, m.label, m.color]),
    [
      [35, "Kick", "#ef4444"],
      [40, "Snare", "#ec4899"],
    ],
  );
});
