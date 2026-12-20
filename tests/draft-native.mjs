import { expect } from "@playwright/test";
import { tsImport } from "tsx/esm/api";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import http from "node:http";

export async function check({ invoke, root, page, live = false }) {
  const { clip, blank } = await tsImport(
    "../apps/web/src/studio/model.ts",
    import.meta.url,
  );
  const media = async (name, color) => {
    const path = join(root, name + ".mp4");
    execFileSync(
      resolve(".tools/ffmpeg.exe"),
      [
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=" + color + ":size=320x180:rate=30:duration=15",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=15",
        "-c:v",
        "libx264",
        "-g",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        path,
      ],
      { windowsHide: true },
    );
    return invoke("import_media", { path });
  };
  const cam = await media("talk", "red"),
    bin = await media("ocean", "blue");
  const p = blank("Draft exercise");
  const previous = await invoke("load_project");
  p.projectId = previous.project.projectId;
  p.assets = [cam, bin];
  const [v1, v2, a1] = p.tracks;
  v1.id = "V1";
  v2.id = "V2";
  a1.id = "A1";
  v1.clips = [0, 1, 2, 3].map((i) => ({
    ...clip("Scene " + i, i * 90, 90),
    id: "v" + i,
    assetId: cam.id,
    sourceIn: i * 3,
  }));
  p.transcripts = {
    [cam.id]: [
      { word: "the", start: 2, end: 2.2 },
      { word: "ocean", start: 2.3, end: 2.7 },
    ],
  };
  a1.clips = [
    {
      ...clip("Music", 0, 360),
      id: "song",
      assetId: cam.id,
      beats: [8, 30, 120, 320],
      beatMarks: [8, 30, 120, 320].map((frame, i) => ({
        frame,
        strength: 1,
        kind: i % 2 ? "snare" : "kick",
      })),
    },
  ];
  await invoke("save_project", { revision: previous.revision, project: p });
  const cases = [
    [
      "Place a rounded picture in picture on V2 with a drop shadow.",
      [{ op: "query_timeline" }, { op: "inspect_frame", frame: 0 }],
      [
        {
          op: "duplicate_clip",
          id: "v0",
          newId: "pip",
          trackId: "V2",
          start: 0,
        },
        { op: "set_transform", id: "pip", x: 0.7, scale: 0.4 },
        { op: "set_mask", id: "pip", shape: "rounded", radius: 0.12 },
        { op: "set_effects", id: "pip", effects: [{ kind: "dropShadow" }] },
      ],
      (q) =>
        q.tracks[1].clips[0]?.pen?.points.length === 8 &&
        q.tracks[1].clips[0].effects[0].kind === 5,
    ],
    [
      "Fit the last four clips evenly ending on the final snare.",
      [{ op: "query_beats", kind: "snare" }],
      [{ op: "fit_clips", ids: ["v0", "v1", "v2", "v3"], end: 320 }],
      (q) =>
        q.tracks[0].clips.every(
          (c, i) => c.duration === 80 && c.start === 80 * i,
        ),
    ],
    [
      "Mark kicks red and snares purple.",
      [{ op: "query_beats" }],
      [
        { op: "batch_mark_beats", kind: "kick", color: "#ff0000" },
        { op: "batch_mark_beats", kind: "snare", color: "#8800ff" },
      ],
      (q) =>
        q.markers.length === 4 &&
        q.markers.find((m) => m.frame === 320)?.color === "#8800ff",
    ],
    [
      "Slow the second clip to 0.4x with optical flow and fade it to black.",
      [{ op: "inspect_clip", id: "v1" }],
      [
        { op: "set_speed", id: "v1", speed: 0.4, interpolation: "flow" },
        { op: "set_fades", id: "v1", fadeOut: 20, fadeBlack: true },
      ],
      (q) => {
        const c = q.tracks[0].clips[1];
        return (
          c.fadeBlack &&
          c.fadeOut === 20 &&
          c.speed === 0.4 &&
          c.interpolation === "flow"
        );
      },
    ],
    [
      "After ten seconds warm up the shot, add contrast, film grain and halation.",
      [{ op: "query_timeline", start: 300 }],
      [
        { op: "split_clip", id: "v3", frame: 300, newId: "tail" },
        { op: "set_color", id: "tail", temperature: 0.42, contrast: 1.2 },
        { op: "set_effects", id: "tail", effects: ["filmGrain", "halation"] },
      ],
      (q) =>
        q.tracks[0].clips.some(
          (c) =>
            c.start === 300 && c.temperature > 0.4 && c.effects?.length === 2,
        ),
    ],
    [
      "Overlay ocean B-roll from the bin when I say the ocean.",
      [{ op: "query_assets" }, { op: "query_transcript", phrase: "the ocean" }],
      [
        {
          op: "macro_broll_on_transcript",
          phrase: "the ocean",
          assetId: bin.id,
          duration: 45,
        },
      ],
      (q) =>
        q.tracks.some((t) =>
          t.clips.some((c) => c.assetId === bin.id && c.start === 60),
        ),
    ],
    [
      "Drive scale and bloom on the second shot with the kick.",
      [{ op: "query_beats", kind: "kick" }],
      [
        {
          op: "set_modulator",
          id: "v1",
          audio: "song",
          source: "kick",
          target: "scale",
        },
        {
          op: "set_modulator",
          id: "v1",
          audio: "song",
          source: "kick",
          target: "bloom",
        },
      ],
      (q) => q.tracks[0].clips[1].curves?.fx9?.some((k) => k.value > 0),
    ],
    [
      "Move that inset right and reduce it to 35 percent.",
      [
        { op: "set_transform", id: "pip", x: 0.8 },
        { op: "set_transform", id: "pip", scale: 14 },
      ],
      [{ op: "set_transform", id: "pip", x: 0.8, scale: 0.35 }],
      (q) =>
        q.tracks[1].clips[0]?.scale === 0.35 && q.tracks[1].clips[0].x === 0.8,
    ],
  ];
  let index = 0,
    round = 0,
    problem;
  const server = http.createServer(async (req, res) => {
    try {
      let raw = "";
      for await (const part of req) raw += part;
      const body = JSON.parse(raw),
        prompt = body.messages[0].content;
      assert(prompt.includes(cases[index][0]));
      const names =
        body.tools[0].function.parameters.properties.operations.items.properties
          .op.enum;
      assert(names.includes("set_mask") && names.includes("query_beats"));
      if (index === 7) {
        assert(prompt.includes("revisionDiff") && prompt.includes(cases[0][0]));
        if (round) assert(prompt.includes("rolled back"));
      }
      if (round && index === 0) assert(prompt.includes("rgbGrid4x4"));
      assert(round < 2);
      const ops = cases[index][++round];
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    type: "function",
                    function: {
                      name: "propose_edits",
                      arguments: JSON.stringify({
                        operations: ops.map(({ op, ...args }) => ({
                          op,
                          argsJson: JSON.stringify(args),
                        })),
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      );
    } catch (e) {
      problem = e;
      res.writeHead(400);
      res.end();
    }
  });
  try {
    const settings = await invoke("get_settings");
    if (!live) {
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      Object.assign(settings, {
        managed: false,
        provider: "local",
        model: "test-planner",
        localUrl: "http://127.0.0.1:" + server.address().port + "/v1",
      });
    } else {
      if (
        ![
          "https://brickbrick-mortar.web.app",
          "https://mortar.brick-brick.org",
        ].includes(process.env.MORTAR_CLOUD_ORIGIN)
      )
        throw Error("Explicitly select a Mortar deployment");
      console.log("Awaiting desktop sign-in");
      const balance = await invoke("cloud_login");
      assert.equal(balance.tier, "unlimited");
      assert.equal((await invoke("cloud_balance")).tier, "unlimited");
      console.log("Unlimited balance verified");
      if (
        process.env.MORTAR_CLOUD_ORIGIN === "https://mortar.brick-brick.org"
      ) {
        const review = (action, extra = {}) =>
          invoke("review_cut", {
            project: p,
            action,
            comment: null,
            resolved: null,
            ...extra,
          });
        const link = await review("share");
        const url = new URL(link.url);
        assert.equal(url.origin, process.env.MORTAR_CLOUD_ORIGIN);
        const token = url.pathname.split("/").pop();
        const post = await fetch(url.origin + "/api/v1/review/comment", {
          method: "POST",
          headers: {
            "X-Mortar-Review": token,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            name: "Editor",
            frame: 12,
            text: "Check the cut.",
          }),
        });
        assert.equal(post.status, 200);
        const reply = await review("sync");
        const target = reply.comments.find((c) => c.frame === 12);
        assert.ok(target);
        const updated = await review("resolve", {
          comment: target.id,
          resolved: true,
        });
        assert(updated.comments.some((c) => c.id === target.id && c.resolved));
        console.log("PASS production desktop share, comment, sync and resolve");
      }
      Object.assign(settings, {
        managed: true,
        provider: "deepseek",
        model: "deepseek-flash",
      });
    }
    await invoke("set_settings", { settings });
    await page.reload();
    const assistant = page.locator(".assistant3"),
      button = (name) =>
        assistant.getByRole("button", { name, exact: true }).last();
    await assistant.getByLabel("Plan with project context").check();
    const saved = async () => (await invoke("load_project")).project;
    const send = async (text, recipe = false) => {
      const input = assistant.getByLabel("Assistant message");
      await input.fill(text);
      if (recipe) {
        await assistant.locator(".director-tools summary").click();
        await button("Save current prompt").click();
        await input.fill("");
        await button(text).click();
        await assistant.locator(".director-tools summary").click();
      } else await button("Send message").click();
      await expect(button("Review changes")).toBeVisible({
        timeout: live ? 180000 : 15000,
      });
      await expect(page.getByLabel("Draft comparison")).toBeVisible();
      await button("Review changes").click();
      await expect(button("Preview draft")).toBeVisible();
      await expect(page.getByLabel("Draft comparison")).toBeVisible();
      await button("Preview draft").click();
      await expect(
        page.getByLabel("Draft comparison").getByText("After"),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.getByText("Draft preview", { exact: true }),
      ).toBeVisible();
    };
    const keep = async (test) => {
      await button("Keep selected").click();
      await expect
        .poll(async () => !!test(await saved()), { timeout: 12000 })
        .toBe(true);
    };
    const undo = async () => {
      await button("Undo").click();
      await expect
        .poll(async () => {
          const q = await saved();
          return (
            q.tracks[1].clips.length === 0 &&
            q.markers.length === 0 &&
            q.tracks[0].clips.length === 4 &&
            q.tracks[0].clips[1].speed === 1 &&
            q.tracks[0].clips[0].duration === 90 &&
            q.tracks.length === 3 &&
            !q.tracks[0].clips[1].modulators?.length
          );
        })
        .toBe(true);
    };
    if (live) {
      for (const [msg, verify] of [
        [
          "Use batch_mark_beats to mark all kick hits red (#ff0000) on the sequence and all snare hits purple (#8800ff). Query the beat grid first.",
          cases[2][3],
        ],
        [
          "Use set_speed on the second V1 clip, id v1, to 0.4 with flow interpolation. Also use set_fades to set fadeBlack true and fadeOut 20 frames. Keep the clip duration.",
          cases[3][3],
        ],
      ]) {
        await send(msg);
        await keep(verify);
        await undo();
        console.log("PASS live Firebase plan, preview, keep and undo");
      }
    } else {
      for (index of [0, 7, 1, 2, 3, 4, 5, 6]) {
        round = 0;
        await send(cases[index][0], index === 0);
        assert.equal(round, 2);
        assert.equal((await saved()).tracks[1].clips.length, 0);
        if (index !== 0) {
          await keep(cases[index][3]);
          await undo();
        } else {
          await expect(assistant.locator(".draft-review").last()).toContainText(
            "pip",
          );
        }
        console.log("PASS controlled desktop draft", index + 1);
      }
      await page.reload();
      await assistant.locator(".director-tools summary").click();
      await expect(button(cases[0][0])).toBeVisible();
      await button("Remove saved prompt " + cases[0][0]).click();
      await expect(button(cases[0][0])).toHaveCount(0);
      console.log("PASS recipe restore and removal");
    }
  } finally {
    if (live) await invoke("cloud_logout").catch(() => {});
    server.closeAllConnections();
    server.close();
    if (problem) throw problem;
  }
}
