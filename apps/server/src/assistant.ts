import { z } from "zod";
import {
  getClip,
  endFrame,
  changeSchema,
  type Project,
  type Change,
  type Clip,
  type Proposal,
} from "@mortar/timeline-schema";
import { getSettings, reason } from "./providers.js";
import { speechWords, visualEvents, summary } from "./analysis.js";
const names = [
  "cut_range",
  "split_clip",
  "remove_fillers_and_pauses",
  "add_marker",
  "add_text_overlay",
  "generate_captions",
  "translate_captions",
  "change_aspect_ratio",
  "normalize_audio",
  "find_visual_events",
  "add_music",
  "match_broll",
  "comp_takes",
  "event_counter",
] as const;
const intent = z.object({
  tool: z.enum(names),
  text: z.string().max(300).optional(),
  start: z.number().nonnegative().optional(),
  end: z.number().nonnegative().optional(),
  aspect: z.enum(["16:9", "9:16", "1:1"]).optional(),
  action: z.enum(["cut", "mark"]).optional(),
});
type Intent = z.infer<typeof intent>;
function shortcuts(message: string): Intent[] | undefined {
  const m = message.toLowerCase().trim(),
    ratio = m.match(/16:9|9:16|1:1/);
  if (
    ratio &&
    /^(make|set|change|switch|convert)\b/.test(m) &&
    !/[;,]|\band\b/.test(m)
  )
    return [
      { tool: "change_aspect_ratio", aspect: ratio[0] as Project["aspect"] },
    ];
  if (/^(?:cut|remove|trim) (?:this|that) pause(?: here)?[.!]?$/i.test(m))
    return [{ tool: "remove_fillers_and_pauses", text: "pause at playhead" }];
  if (/^add music[.!]?$/.test(m)) return [{ tool: "add_music" }];
  if (/^normalize audio[.!]?$/.test(m)) return [{ tool: "normalize_audio" }];
  if (/^mark here[.!]?$/.test(m))
    return [{ tool: "add_marker", text: "Marker" }];
  if (/^split( here| clip| the clip)?[.!]?$/.test(m))
    return [{ tool: "split_clip" }];
  const t = message.match(
    /^(?:put|add (?:text|title))\s+["“]?(.+?)["”]?(?: right here| here)$/i,
  );
  if (t) return [{ tool: "add_text_overlay", text: t[1] }];
  if (/^(?:generate|add) captions[.!]?$/.test(m))
    return [{ tool: "generate_captions" }];
  if (
    /^(?:cut|remove) (?:the )?(?:ums|fillers|filler words) and (?:long )?pauses(?:,? then add captions)?[.!]?$/.test(
      m,
    )
  )
    return [
      { tool: "remove_fillers_and_pauses" },
      ...(/captions/.test(m) ? [{ tool: "generate_captions" as const }] : []),
    ];
  if (/cover .*jump cuts.*b-roll/i.test(m))
    return [{ tool: "match_broll", text: message }];
  if (/^(?:comp|match) (?:script|takes)/.test(m))
    return [{ tool: "comp_takes" }];
  return undefined;
}
export async function plan(
  p: Project,
  message: string,
  selected: string | null,
  at: number,
  vibe: boolean,
): Promise<Proposal> {
  const active = selected ? getClip(p, selected) : undefined;
  if (selected && !active) throw Error("Selected clip has changed");
  const all = p.tracks.flatMap((t) => t.clips.map((c) => ({ t, c }))),
    scope = active ? [active] : all;
  const context = scope.map(({ t, c }) => ({
    track: t.role,
    id: c.id,
    name: c.name,
    text: c.text,
    from: c.start / p.fps,
    to: (c.start + c.duration) / p.fps,
  }));
  const intents =
    shortcuts(message) ??
    z
      .array(intent)
      .min(1)
      .max(16)
      .parse(
        await reason(
          "Return only a JSON array of Mortar tool calls. Allowed tool names: " +
            names.join(", ") +
            ". Fields: tool, text (label, event query or target language), start/end (timeline seconds), aspect (16:9,9:16,1:1), action (cut or mark). For event counts call find_visual_events then event_counter with the same short event label. For cleanup plus captions call both tools. Never invent words, events or timestamps. Use supplied playhead for here. Tool results must stay in scope.",
          {
            message,
            playhead: at / p.fps,
            scope: active ? "selected clip" : "whole project",
            clips: context,
          },
        ),
      );
  const changes: Change[] = [],
    counts: Record<string, number> = {};
  const count = (k: string, n = 1) => {
    counts[k] = (counts[k] || 0) + n;
  };
  const audible = scope.filter(
    ({ c, t }) =>
      !t.muted &&
      c.assetId &&
      p.assets.find((a) => a.id === c.assetId)?.hasAudio,
  );
  const words = new Map<string, Awaited<ReturnType<typeof speechWords>>>();
  const transcript = async (c: Clip) => {
    if (!words.has(c.id)) words.set(c.id, await speechWords(c, p.fps));
    return words.get(c.id)!;
  };
  const clipAt = (frame: number) =>
    active?.c ||
    scope.find(
      ({ c, t }) =>
        t.role === "video" && c.start <= frame && c.start + c.duration > frame,
    )?.c;
  const clipsWithSpeech = () => {
    if (!audible.length) throw Error("Select a clip with an audio stream");
    return audible;
  };
  const first = active?.c.start ?? 0,
    last = active ? first + active.c.duration : endFrame(p);
  for (const call of intents) {
    const frame = Math.round((call.start ?? at / p.fps) * p.fps);
    const within = (n: number) => {
      if (active && (n < first || n >= last))
        throw Error(
          "The playhead or requested time is outside the selected clip",
        );
      return n;
    };
    switch (call.tool) {
      case "change_aspect_ratio":
        if (!call.aspect) throw Error("Specify an aspect ratio");
        changes.push({ kind: "aspect", value: call.aspect });
        count("Canvas changes");
        break;
      case "normalize_audio":
        if (active && !audible.length) throw Error("Select a clip with audio");
        changes.push({
          kind: "normalize",
          ...(active ? { id: active.c.id } : {}),
        });
        count("Audio adjustments");
        break;
      case "add_marker":
        changes.push({
          kind: "marker",
          start: within(frame),
          text: call.text || "Marker",
        });
        count("Markers");
        break;
      case "split_clip": {
        const c = clipAt(within(frame));
        if (!c) throw Error("Place the playhead inside a clip");
        changes.push({ kind: "split", id: c.id, start: frame });
        count("Splits");
        break;
      }
      case "cut_range": {
        if (call.end === undefined) throw Error("Specify the cut end");
        const to = Math.round(call.end * p.fps);
        for (const { c, t } of scope.filter(
          (o) => active || o.t.role === "video",
        )) {
          const start = Math.max(frame, c.start),
            end = Math.min(to, c.start + c.duration);
          if (end > start && !t.locked) {
            changes.push({ kind: "cut", id: c.id, start, end, vibe });
            count("Cuts");
          }
        }
        break;
      }
      case "add_text_overlay":
      case "event_counter": {
        const counter = call.tool === "event_counter",
          pos = counter ? first : within(frame);
        changes.push({
          kind: "text",
          role: "graphics",
          text: counter ? "0" : call.text || "Title",
          start: pos,
          end: counter
            ? Math.max(pos + 1, last)
            : Math.max(
                pos + 1,
                Math.min(
                  active ? last : Infinity,
                  call.end === undefined
                    ? pos + 3 * p.fps
                    : Math.round(call.end * p.fps),
                ),
              ),
          ...(counter ? { counter: call.text || "Event" } : {}),
        });
        count(counter ? "Counters" : "Titles");
        break;
      }
      case "remove_fillers_and_pauses":
      case "generate_captions": {
        for (const { c } of clipsWithSpeech()) {
          const ws = await transcript(c);
          if (
            call.tool === "remove_fillers_and_pauses" &&
            call.text === "pause at playhead"
          ) {
            if (at < c.start || at >= c.start + c.duration) continue;
            const boundaries = [
              ...ws.map((w, i) => ({
                start: i ? ws[i - 1].end : c.start,
                end: w.start,
              })),
              { start: ws.at(-1)?.end ?? c.start, end: c.start + c.duration },
            ];
            const gap = boundaries.find(
              (b) =>
                b.start <= at && at < b.end && b.end - b.start >= p.fps * 0.35,
            );
            if (gap) {
              changes.push({
                kind: "cut",
                id: c.id,
                start: gap.start,
                end: gap.end,
                vibe,
              });
              count("Pauses trimmed");
            }
            continue;
          }
          if (call.tool === "remove_fillers_and_pauses") {
            for (const [i, w] of ws.entries()) {
              if (/^(um+|uh+|erm+|hmm+)[.,!?]?$/i.test(w.text)) {
                changes.push({
                  kind: "cut",
                  id: c.id,
                  start: w.start,
                  end: w.end,
                  vibe,
                });
                count("Filler words removed");
              }
              const prev = i ? ws[i - 1].end : c.start;
              if (w.start - prev >= 0.7 * p.fps) {
                changes.push({
                  kind: "cut",
                  id: c.id,
                  start: prev + Math.round(0.12 * p.fps),
                  end: w.start,
                  vibe,
                });
                count("Pauses trimmed");
              }
            }
          } else {
            const keep = ws.filter(
              (w) =>
                !changes.some(
                  (x) =>
                    x.kind === "cut" &&
                    x.id === c.id &&
                    x.start <= w.start &&
                    x.end >= w.end,
                ),
            );
            for (let i = 0; i < keep.length; ) {
              const group = [keep[i++]];
              while (
                i < keep.length &&
                group.length < 7 &&
                keep[i].start - group.at(-1)!.end < p.fps * 0.65
              )
                group.push(keep[i++]);
              changes.push({
                kind: "text",
                role: "captions",
                start: group[0].start,
                end: group.at(-1)!.end,
                text: group.map((w) => w.text).join(" "),
                words: group.map((w) => ({
                  word: w.text,
                  start: w.start,
                  end: w.end,
                })),
              });
              count("Caption lines");
            }
          }
        }
        break;
      }
      case "translate_captions": {
        const captions = all.filter(
          ({ t, c }) =>
            t.role === "captions" && c.start >= first && c.start < last,
        );
        if (!captions.length) throw Error("Add captions in this scope first");
        const out = z
          .array(z.string().min(1).max(300))
          .length(captions.length)
          .parse(
            await reason(
              "Translate the caption strings to the requested language. Return a JSON array, same length and order.",
              { language: call.text, captions: captions.map((x) => x.c.text) },
            ),
          );
        captions.forEach(({ c }, i) =>
          changes.push({ kind: "translate", id: c.id, text: out[i] }),
        );
        count("Caption lines translated", out.length);
        break;
      }
      case "find_visual_events": {
        for (const { c } of scope.filter(
          ({ c, t }) =>
            (t.role === "video" || t.role === "overlay") &&
            p.assets.find((a) => a.id === c.assetId)?.kind === "video",
        )) {
          const label = call.text || "Event";
          for (const e of await visualEvents(c, p.fps, label)) {
            changes.push(
              call.action === "cut"
                ? { kind: "cut", id: c.id, ...e, vibe }
                : { kind: "marker", start: e.start, text: label },
            );
            count(call.action === "cut" ? "Cuts" : "Markers");
          }
        }
        break;
      }
      case "add_music": {
        const a = p.assets.find((a) => a.kind === "audio");
        if (!a) throw Error("Import an audio file first");
        const t = p.tracks.find((t) => t.role === "music")!,
          start = Math.max(first, ...t.clips.map((c) => c.start + c.duration));
        const end = active
          ? Math.min(last, start + Math.floor(a.durationSec * p.fps))
          : start + Math.floor(a.durationSec * p.fps);
        if (end <= start)
          throw Error("The music track is occupied in this scope");
        changes.push({ kind: "music", assetId: a.id, start, end });
        count("Music clips");
        break;
      }
      case "match_broll": {
        const footage = p.assets.filter(
          (a) =>
            a.kind !== "audio" &&
            !p.tracks
              .find((t) => t.role === "video")!
              .clips.some((c) => c.assetId === a.id),
        );
        if (!footage.length)
          throw Error("Import B-roll that is separate from the main video");
        const shots = scope
          .filter((x) => x.t.role === "video")
          .sort((a, b) => a.c.start - b.c.start);
        const candidates = await Promise.all(
          footage.map(async (a) => ({ id: a.id, summary: await summary(a) })),
        );
        for (const { c } of shots.filter((x) => x.c.start > 0)) {
          const original = p.assets.find((a) => a.id === c.assetId)!;
          const choice = z.object({ id: z.string() }).parse(
            await reason("Choose one relevant B-roll asset ID. Return {id}.", {
              context: await summary(original),
              candidates,
              request: message,
            }),
          );
          const a = footage.find((a) => a.id === choice.id);
          if (!a) continue;
          changes.push({
            kind: "broll",
            assetId: a.id,
            start: c.start,
            end:
              c.start +
              Math.min(
                c.duration,
                p.fps * 2,
                Math.max(1, Math.floor((a.durationSec || 2) * p.fps)),
              ),
          });
          count("B-roll inserts");
        }
        break;
      }
      case "comp_takes": {
        if (!p.script) throw Error("Paste your script in Media first");
        for (const { c } of clipsWithSpeech()) {
          const ws = await transcript(c);
          if (!ws.length) continue;
          const ranges = z
            .array(
              z.object({
                first: z.number().int().nonnegative(),
                last: z.number().int().nonnegative(),
              }),
            )
            .max(100)
            .parse(
              await reason(
                "Find alternate performances of the supplied script in this transcript. Return an array of {first,last} inclusive word indices, best complete take first. Empty if no alternatives.",
                { script: p.script, words: ws.map((w) => w.text) },
              ),
            );
          const valid = ranges.filter(
            (r) => ws[r.first] && ws[r.last] && r.last >= r.first,
          );
          if (valid.length < 2) continue;
          changes.push({
            kind: "takes",
            id: c.id,
            alternatives: valid.map((r, i) => ({
              label: "Take " + (i + 1),
              sourceIn:
                c.sourceIn + ((ws[r.first].start - c.start) * c.speed) / p.fps,
              duration: ws[r.last].end - ws[r.first].start,
            })),
          });
          count("Alternate takes", valid.length - 1);
        }
        break;
      }
    }
  }
  return {
    summary: changes.length
      ? "Review " +
        changes.length +
        " proposed " +
        (changes.length === 1 ? "change." : "changes.")
      : "No matching edits in this scope.",
    counts,
    changes: changes.map((c) => changeSchema.parse(c)),
  };
}
