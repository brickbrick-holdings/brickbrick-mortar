import { z } from "zod";
import {
  defaultClip,
  getClip,
  projectSchema,
  split,
  writable,
  type Project,
  type Clip,
  type Role,
} from "./index.js";

const frame = z.number().int().nonnegative(),
  id = z.string().min(1).max(80);
export const changeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("cut"),
    id,
    start: frame,
    end: frame,
    vibe: z.boolean().optional(),
  }),
  z.object({ kind: z.literal("split"), id, start: frame }),
  z.object({
    kind: z.literal("marker"),
    start: frame,
    text: z.string().max(120),
  }),
  z.object({
    kind: z.literal("text"),
    role: z.enum(["graphics", "captions"]),
    start: frame,
    end: frame,
    text: z.string().min(1).max(300),
    counter: z.string().max(120).optional(),
    words: z
      .array(z.object({ word: z.string(), start: frame, end: frame }))
      .max(1000)
      .optional(),
  }),
  z.object({ kind: z.literal("translate"), id, text: z.string().max(300) }),
  z.object({
    kind: z.literal("aspect"),
    value: z.enum(["16:9", "9:16", "1:1"]),
  }),
  z.object({ kind: z.literal("normalize"), id: id.optional() }),
  z.object({ kind: z.literal("music"), assetId: id, start: frame, end: frame }),
  z.object({ kind: z.literal("broll"), assetId: id, start: frame, end: frame }),
  z.object({
    kind: z.literal("takes"),
    id,
    alternatives: z
      .array(
        z.object({
          sourceIn: z.number().nonnegative(),
          duration: frame.min(1),
          label: z.string().max(120),
        }),
      )
      .min(1)
      .max(100),
  }),
]);
export type Change = z.infer<typeof changeSchema>;
export type Proposal = {
  summary: string;
  changes: Change[];
  counts: Record<string, number>;
};
export function applyChanges(base: Project, changes: Change[]): Project {
  const p = structuredClone(base);
  // Preserve original coordinates for independently selectable cuts. Ripple after insertions.
  const cuts = changes
    .filter((c) => c.kind === "cut")
    .sort((a, b) => b.start - a.start);
  const splits = changes
    .filter((c) => c.kind === "split")
    .sort((a, b) => b.start - a.start);
  for (const op of splits) split(p, op.id, op.start);
  for (const c of changes.filter(
    (c) => c.kind !== "cut" && c.kind !== "split",
  )) {
    if (c.kind === "aspect") p.aspect = c.value;
    if (c.kind === "normalize") {
      if (c.id) {
        const { c: clip } = writable(p, c.id);
        const peaks = p.assets.find((a) => a.id === clip.assetId)?.peaks || [];
        const peak = Math.max(0, ...peaks);
        if (!peak) throw Error("Select a clip with audible sound");
        clip.gain = Math.min(2, 0.9 / peak);
      } else p.normalize = true;
    }
    if (c.kind === "marker")
      p.markers.push({
        id: crypto.randomUUID(),
        frame: c.start,
        label: c.text,
      });
    if (c.kind === "translate") writable(p, c.id).c.text = c.text;
    if (c.kind === "takes") {
      const clip = writable(p, c.id).c;
      const a = p.assets.find((a) => a.id === clip.assetId);
      if (!a) throw Error("Select recorded footage");
      if (
        c.alternatives.some(
          (t) =>
            t.sourceIn + (t.duration * clip.speed) / p.fps >
            a.durationSec + 0.0001,
        )
      )
        throw Error("Take exceeds the source");
      clip.takes = c.alternatives;
      clip.sourceIn = c.alternatives[0].sourceIn;
      clip.duration = c.alternatives[0].duration;
    }
    if (c.kind === "text" || c.kind === "broll" || c.kind === "music") {
      const role =
        c.kind === "text" ? c.role : c.kind === "music" ? "music" : "overlay";
      const t = p.tracks.find((t) => t.role === role)!;
      if (t.locked) throw Error("Unlock the " + role + " track");
      const clip = defaultClip(
        c.kind === "text" ? c.text.slice(0, 80) : "B-roll",
        c.start,
        c.end - c.start,
      );
      if (c.kind === "text") {
        clip.text = c.text;
        clip.y = c.counter?.length ? 0.12 : 0.82;
        clip.x = c.counter?.length ? 0.9 : 0.5;
        clip.counter = c.counter;
        clip.words = c.words;
        clip.fontSize = 56;
        clip.box = true;
      } else {
        clip.assetId = c.assetId;
        clip.name = p.assets.find((a) => a.id === c.assetId)?.name || "Media";
        clip.gain = c.kind === "music" ? 0.65 : 0;
      }
      t.clips.push(clip);
    }
  }
  const rippleFrames = (n: number, ranges: { start: number; end: number }[]) =>
    n -
    ranges.reduce((v, r) => v + Math.max(0, Math.min(n, r.end) - r.start), 0);
  const byTrack = new Map<Role, { start: number; end: number }[]>();
  for (const cut of cuts) {
    const { c, t } = writable(p, cut.id);
    if (
      cut.end <= cut.start ||
      cut.start < c.start ||
      cut.end > c.start + c.duration
    )
      throw Error("Cut is outside the selected clip");
    let discarded: Clip = c;
    if (cut.end < c.start + c.duration) {
      const right = split(p, c.id, cut.end);
      if (cut.vibe) {
        right.scale = cuts.indexOf(cut) % 2 === 0 ? 1.08 : 1;
        right.fadeIn = Math.max(1, Math.round(0.03 * p.fps));
      }
    }
    if (cut.start > c.start) {
      discarded = split(p, c.id, cut.start);
      if (cut.vibe) c.crossfadeOut = true;
    }
    t.clips = t.clips.filter((k) => k.id !== discarded.id);
    const list = byTrack.get(t.role) || [];
    list.push(cut);
    byTrack.set(t.role, list);
  }
  for (const t of p.tracks) {
    const cuts = byTrack.get(t.role);
    if (cuts)
      for (const clip of t.clips) clip.start = rippleFrames(clip.start, cuts);
  }
  // Captions proposed alongside speech cleanup follow the kept speech on its source track.
  if (byTrack.size === 1) {
    const ranges = [...byTrack.values()][0];
    for (const change of changes) {
      if (change.kind !== "text" || change.role !== "captions") continue;
      const c = p.tracks
        .find((t) => t.role === "captions")!
        .clips.find(
          (c) =>
            c.start === change.start &&
            c.text === change.text &&
            !getClip(base, c.id),
        );
      if (c) {
        const end = rippleFrames(c.start + c.duration, ranges);
        c.start = rippleFrames(c.start, ranges);
        c.duration = Math.max(1, end - c.start);
        if (c.words)
          c.words = c.words.map((w) => ({
            ...w,
            start: rippleFrames(w.start, ranges),
            end: rippleFrames(w.end, ranges),
          }));
      }
    }
  }
  return projectSchema.parse(p);
}
