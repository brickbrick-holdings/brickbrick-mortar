import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test("stdio resources, compact changes and history", () => {
  const bin = fileURLToPath(
    new URL(
      "../../crates/target/release/mortar-cli" +
        (process.platform === "win32" ? ".exe" : ""),
      import.meta.url,
    ),
  );
  const track = (kind) => ({
    kind,
    id: kind,
    locked: false,
    muted: false,
    solo: false,
    clips: [],
  });
  const project = {
    name: "Demo",
    version: 3,
    schemaVersion: 4,
    fps: 30,
    aspect: "16:9",
    markers: [],
    assets: [],
    transitions: [],
    tracks: [track("visual"), track("audio")],
  };
  const messages = [];
  const send = (method, params = {}) =>
    messages.push(
      JSON.stringify({
        jsonrpc: "2.0",
        id: messages.length + 1,
        method,
        params,
      }),
    );
  const call = (name, args) => send("tools/call", { name, arguments: args });
  send("initialize", { protocolVersion: "2025-11-25" });
  send("tools/list");
  call("timeline.replace", { project });
  project.tracks[0].muted = true;
  call("timeline.replace", { project });
  send("resources/read", { uri: "mortar://project/diff/1" });
  call("history.undo", {});
  send("resources/read", { uri: "mortar://project/outline" });
  call("context.diff", { from: 1 });
  const raw = execFileSync(bin, ["mcp"], {
    input: messages.join("\n") + "\n",
    encoding: "utf8",
    windowsHide: true,
  });
  const results = raw
    .trim()
    .split(/\r?\n/)
    .map((line, i) => {
      const msg = JSON.parse(line);
      assert.equal(msg.id, i + 1);
      assert(!msg.error);
      assert(!msg.result.isError);
      return msg.result;
    });
  assert(results[0].capabilities.resources);
  for (const id of [
    "jl_cut",
    "broll_on_transcript",
    "mix_and_level",
    "pacing",
    "beat_montage",
  ]) {
    assert(results[1].tools.some((t) => t.name === "macro." + id));
  }
  assert(results[1].tools.every((t) => t.inputSchema.type === "object"));
  assert.equal(results[2].structuredContent.revision, 1);
  assert(JSON.stringify(results[3]).length < 4096);
  assert.equal(JSON.parse(results[4].contents[0].text).diff.count, 1);
  assert.equal(results[5].structuredContent.revision, 3);
  assert.equal(JSON.parse(results[6].contents[0].text).outline.fps, 30);
  assert.equal(results[7].structuredContent.diff.count, 0);
});
