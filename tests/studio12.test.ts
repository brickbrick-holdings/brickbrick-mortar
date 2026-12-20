import test from "node:test";
import assert from "node:assert/strict";
import { blank, clip } from "../apps/web/src/studio/model";
import { fitRequest, fitCuts } from "../apps/web/src/studio/fitCuts";
import { syncReview } from "../apps/web/src/studio/reviews";
import { moveSelection } from "../apps/web/src/studio/edits";
test("Frame comments retain identity, time and resolved state", () => {
  const p = blank(),
    note = {
      id: "a",
      name: "Reviewer",
      frame: 24,
      text: "Trim",
      resolved: false,
    };
  const r = { url: "", fps: 24, frames: 48, comments: [note] };
  syncReview(p, r);
  const color = p.markers[0].color;
  note.resolved = true;
  syncReview(p, r);
  assert.equal(p.markers.length, 1);
  assert.equal(p.markers[0].frame, 30);
  assert.notEqual(p.markers[0].color, color);
  assert.match(p.markers[0].label, /Done.*Reviewer.*Trim/);
});
test("Four rightmost MP4 shots fit 915 frames without gaps", () => {
  assert.ok(
    fitRequest(
      "take the 4 mp4s furthest on the right and make them equal length until the cut in the main audio track",
    ),
  );
  const p = blank();
  p.tracks[2].clips = [clip("Music", 0, 915), clip("Outro", 915, 300)];
  for (let i = 0; i < 4; i++) {
    const name = i + ".MP4";
    p.assets.push({
      id: name,
      name,
      kind: "video",
      durationSec: 10,
      width: 1280,
      height: 720,
      hasAudio: false,
      peaks: [],
      rms: [],
    });
    p.tracks[0].clips.push({ ...clip(name, 2000 + i * 40, 40), assetId: name });
  }
  assert.equal(fitCuts(p), 915);
  assert.deepEqual(
    p.tracks[0].clips.map((c) => c.start),
    [0, 229, 458, 686],
  );
});
test("Linked sound stays movable over occupied audio without overwriting the song", () => {
  const p = blank(),
    [a, b, t] = p.tracks,
    c = { ...clip("Video", 60, 30), link: "pair" };
  a.clips = [c];
  t.clips = [clip("Music", 0, 60), { ...clip("Linked", 60, 30), link: "pair" }];
  moveSelection(p, [c.id], c.id, b.id, 15);
  assert.equal(b.clips[0].start, 15);
  assert.equal(t.clips.length, 1);
  assert.equal(p.tracks[3].clips[0].start, 15);
  b.clips.unshift(clip("blocked", 0, 15));
  assert.throws(() => moveSelection(p, [c.id], c.id, b.id, 0));
  moveSelection(p, [c.id], c.id, b.id, 30);
  assert.equal(c.start, 30);
});
