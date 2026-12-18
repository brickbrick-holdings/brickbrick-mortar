import { test } from "node:test";
import assert from "node:assert/strict";
import { blank, insert } from "../apps/web/src/studio/model";
import { threePoint } from "../apps/web/src/studio/sourceEdit";
import { at } from "../apps/web/src/studio/animation";
const asset = {
  id: "v",
  name: "take",
  kind: "video" as const,
  durationSec: 2,
  width: 640,
  height: 360,
  hasAudio: true,
  peaks: [],
  rms: [],
};
test("three point edit preserves linked source and honors lift and extract", () => {
  for (const [cmd, duration] of [
    [",", 75],
    [".", 60],
    [";", 60],
    ["'", 45],
  ] as const) {
    const p = blank();
    insert(p, asset, 0);
    threePoint(p, asset, 10, 15, 30, cmd, p.tracks[0].id, p.tracks[2].id);
    for (const i of [0, 2]) {
      const clips = p.tracks[i].clips.sort((a, b) => a.start - b.start);
      assert.equal(
        Math.max(...clips.map((c) => c.start + c.duration)),
        duration,
      );
      assert.equal(clips[0].duration, 10);
      assert.ok(clips.every((c) => c.link));
      if (cmd === "," || cmd === ".") assert.equal(clips[1].sourceIn, 0.5);
    }
  }
});
test("velocity matches numerical slope and hold remains flat", () => {
  for (const mode of [
    "Linear",
    "Hold",
    "Ease In",
    "Ease Out",
    "Auto Bezier",
    "Continuous Bezier",
  ]) {
    const keys = [
      { frame: 0, value: 1, mode, outgoing: [0.2, 0.9] as [number, number] },
      { frame: 40, value: 2, mode },
    ];
    assert.ok(
      Math.abs(
        at(keys, 18)[1] - (at(keys, 18.01)[0] - at(keys, 17.99)[0]) / 0.02,
      ) < 1e-5,
    );
    if (mode === "Hold") assert.equal(at(keys, 39)[0], 1);
  }
});
