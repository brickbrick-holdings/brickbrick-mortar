import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  applyChanges,
  displayText,
  endFrame,
  blank,
  defaultClip,
  pacingHeat,
  swapTake,
  type Change,
} from "../packages/timeline-schema/src/index.js";

test("word timing, independently selectable cuts, audio blends and counters share the project clock", () => {
  const p = blank();
  p.assets = [
    {
      id: "v",
      kind: "video",
      name: "Shot",
      width: 320,
      height: 180,
      durationSec: 10,
      peaks: [0.5, 0.8],
      hasAudio: true,
    },
  ];
  const c = defaultClip("Shot", 0, 300);
  c.assetId = "v";
  p.tracks[0].clips.push(c);
  const changes: Change[] = [
    { kind: "cut", id: c.id, start: 45, end: 60, vibe: true },
    { kind: "cut", id: c.id, start: 120, end: 150, vibe: true },
    {
      kind: "text",
      role: "captions",
      start: 150,
      end: 180,
      text: "hello",
      words: [{ word: "hello", start: 150, end: 180 }],
    },
    { kind: "marker", start: 30, text: "Clap" },
    {
      kind: "text",
      role: "graphics",
      start: 0,
      end: 200,
      text: "0",
      counter: "Clap",
    },
  ];
  const result = applyChanges(p, changes);
  assert.equal(p.tracks[0].clips.length, 1);
  assert.equal(endFrame(result), 255);
  assert.equal(result.tracks[0].clips.filter((c) => c.crossfadeOut).length, 2);
  const cap = result.tracks[3].clips[0];
  assert.equal(cap.start, 105);
  assert.equal(cap.words![0].start, 105);
  const counter = result.tracks[2].clips[0];
  assert.equal(displayText(result, counter, 29), "0");
  assert.equal(displayText(result, counter, 30), "1");
  assert.equal(endFrame(applyChanges(p, [changes[0]])), 285);
  assert.ok(pacingHeat(result, 300).some((v) => v > 0));
  const alt = applyChanges(p, [
    {
      kind: "takes",
      id: c.id,
      alternatives: [
        { sourceIn: 0, duration: 60, label: "Take 1" },
        { sourceIn: 3, duration: 90, label: "Take 2" },
      ],
    },
  ]);
  swapTake(alt, c.id, 1);
  assert.equal(alt.tracks[0].clips[0].sourceIn, 3);
  p.tracks[0].locked = true;
  assert.throws(() => applyChanges(p, changes), /Unlock/);
});

test("provider adapters, native audio/keyframes, stored summaries and take lanes on synthetic responses", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mortar-provider-test-"));
  process.env.MORTAR_DATA_DIR = dir;
  try {
    const { init, saved, library, importMedia } =
      await import("../apps/server/src/library.js");
    await init();
    const { saveSettings, reason, transcribe, publicSettings } =
      await import("../apps/server/src/providers.js");
    const { plan } = await import("../apps/server/src/assistant.js");
    const { summary } = await import("../apps/server/src/analysis.js");
    const state = (await import("../apps/server/src/library.js")).saved.project;
    const music = state.tracks.find((t) => t.role === "music")!.clips[0];
    let calls = 0,
      seenFrames = 0,
      mode = "cleanup";
    const fakeWords = [
      { word: "Hello", start: 0, end: 0.25 },
      { word: "um", start: 0.3, end: 0.6 },
      { word: "world", start: 1.9, end: 2.3 },
    ];
    const fixtureKey = "synthetic-test-key";
    t.mock.method(
      globalThis,
      "fetch",
      async (url: string, req: RequestInit) => {
        calls++;
        let out: unknown;
        if (url.includes("transcriptions")) {
          assert.ok(req.body instanceof FormData);
          assert.equal(req.body.get("timestamp_granularities[]"), "word");
          out = { words: fakeWords };
        } else if (url.includes("deepgram")) {
          assert.equal(
            (req.headers as Record<string, string>).Authorization,
            "Token " + fixtureKey,
          );
          out = {
            results: { channels: [{ alternatives: [{ words: fakeWords }] }] },
          };
        } else if (url.includes("googleapis")) {
          const body = JSON.parse(String(req.body));
          seenFrames += body.contents[0].parts.filter(
            (p: any) => p.inlineData?.mimeType === "image/jpeg",
          ).length;
          const value = body.contents[0].parts[0].text.includes("description")
            ? { summary: "Lunar landscape" }
            : [{ start: 0.5, end: 1 }];
          out = {
            candidates: [
              { content: { parts: [{ text: JSON.stringify(value) }] } },
            ],
          };
        } else {
          const input = JSON.parse(String(req.body)),
            system = input.system || input.messages[0].content;
          const value = system.includes("alternate performances")
            ? [
                { first: 0, last: 0 },
                { first: 2, last: 2 },
              ]
            : system.includes("Choose one relevant")
              ? { id: "extra" }
              : mode === "comp"
                ? [{ tool: "comp_takes" }]
                : mode === "broll"
                  ? [{ tool: "match_broll" }]
                  : mode === "events"
                    ? [
                        { tool: "find_visual_events", text: "Clap" },
                        { tool: "event_counter", text: "Clap" },
                      ]
                    : [{ tool: "add_marker", text: "Proof" }];
          out = url.includes("anthropic")
            ? { content: [{ type: "text", text: JSON.stringify(value) }] }
            : { choices: [{ message: { content: JSON.stringify(value) } }] };
        }
        return new Response(JSON.stringify(out), {
          headers: { "content-type": "application/json" },
        });
      },
    );
    const overlappingTitle = await plan(
      state,
      "put Happy Birthday right here",
      null,
      15,
      false,
    );
    const withTitle = applyChanges(state, overlappingTitle.changes);
    assert.ok(
      withTitle.tracks[2].clips.some(
        (c) => c.text === "Happy Birthday" && c.start === 15,
      ),
    );
    const keys = Object.fromEntries(
      [
        "openai",
        "deepseek",
        "openrouter",
        "anthropic",
        "gemini",
        "deepgram",
        "local",
      ].map((k) => [k, fixtureKey]),
    );
    for (const provider of [
      "openai",
      "deepseek",
      "openrouter",
      "anthropic",
      "local",
    ]) {
      await saveSettings({ provider, keys, model: "fixture" });
      assert.equal((await reason("tool", "test"))[0].tool, "add_marker");
    }
    assert.ok(!JSON.stringify(publicSettings()).includes(fixtureKey));
    await saveSettings({
      provider: "openai",
      model: "fixture",
      speech: "deepgram",
    });
    assert.equal((await transcribe(Buffer.from([0]), "audio/webm")).length, 3);
    await saveSettings({
      provider: "openai",
      model: "fixture",
      speech: "whisper",
    });
    const cleanup = await plan(
      state,
      "Cut the ums and long pauses, then add captions",
      music.id,
      0,
      true,
    );
    const liveCut = await plan(state, "cut that pause", music.id, 30, false);
    assert.deepEqual(liveCut.changes, [
      { kind: "cut", id: music.id, start: 18, end: 57, vibe: false },
    ]);
    assert.equal(cleanup.counts["Filler words removed"], 1);
    assert.equal(cleanup.counts["Pauses trimmed"], 1);
    assert.ok(
      applyChanges(state, cleanup.changes).tracks.find(
        (t) => t.role === "captions",
      )!.clips.length,
    );
    mode = "comp";
    state.script = "Hello world";
    const comp = await plan(state, "choose performances", music.id, 0, false);
    const takes = applyChanges(state, comp.changes).tracks.find(
      (t) => t.role === "music",
    )!.clips[0].takes;
    assert.equal(takes?.length, 2);
    mode = "events";
    const shot = state.tracks[0].clips[0];
    const events = await plan(state, "count claps", shot.id, 0, false);
    assert.equal(events.counts.Markers, 1);
    assert.equal(events.counts.Counters, 1);
    assert.ok(seenFrames > 0);
    assert.equal(
      displayText(
        applyChanges(state, events.changes),
        applyChanges(state, events.changes).tracks[2].clips.at(-1)!,
        30,
      ),
      "1",
    );
    const asset = await importMedia(
      path.join(process.cwd(), "examples/lunar-study/boulder.jpg"),
      "Extra.jpg",
      "extra",
    );
    state.assets.push(asset);
    assert.equal(await summary(asset), "Lunar landscape");
    const first = calls;
    await summary(asset);
    assert.equal(calls, first);
    mode = "broll";
    const match = await plan(
      state,
      "cover my jump cuts with relevant B-roll",
      null,
      0,
      false,
    );
    assert.ok(applyChanges(state, match.changes).tracks[1].clips.length >= 1);
  } finally {
    delete process.env.MORTAR_DATA_DIR;
    await rm(dir, { recursive: true, force: true });
  }
});
