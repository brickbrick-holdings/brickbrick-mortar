import { z } from "zod";

export const VERSION = 1;
export const MAX_FRAMES = 648000;
export const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const frame = z.number().int().min(0).max(MAX_FRAMES);
const length = frame.min(1);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const roleSchema = z.enum([
  "video",
  "overlay",
  "graphics",
  "captions",
  "audio",
  "music",
]);
export type Role = z.infer<typeof roleSchema>;
export const roles = roleSchema.options;
export const labels: Record<Role, string> = {
  video: "Video",
  overlay: "B-roll",
  graphics: "Graphics",
  captions: "Captions",
  audio: "Audio",
  music: "Music",
};
export const assetSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(180),
  kind: z.enum(["video", "image", "audio"]),
  durationSec: z.number().nonnegative().max(86400),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  hasAudio: z.boolean(),
  peaks: z.array(z.number().min(0).max(1)).max(512),
});
export type Asset = z.infer<typeof assetSchema>;
export const clipSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(180),
  assetId: idSchema.nullable(),
  start: frame,
  duration: length,
  sourceIn: z.number().nonnegative().max(86400),
  speed: z.number().min(0.25).max(4),
  gain: z.number().min(0).max(2),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  scale: z.number().min(0.05).max(4),
  crop: z.number().min(0).max(0.45).default(0),
  font: z.enum(["sans", "serif", "mono"]).default("sans"),
  bold: z.boolean().default(true),
  animation: z.enum(["none", "fade", "slide", "pop"]).default("none"),
  rotation: z.number().min(-180).max(180),
  opacity: z.number().min(0).max(1),
  fadeIn: frame,
  fadeOut: frame,
  text: z.string().max(300).nullable(),
  fontSize: z.number().min(12).max(240),
  color,
  box: z.boolean(),
});
export type Clip = z.infer<typeof clipSchema>;
const trackSchema = z.object({
  role: roleSchema,
  locked: z.boolean(),
  muted: z.boolean(),
  clips: z.array(clipSchema).max(500),
});
export type Track = z.infer<typeof trackSchema>;
export const markerSchema = z.object({
  id: idSchema,
  frame,
  label: z.string().max(120),
});
export const projectSchema = z
  .object({
    version: z.literal(VERSION),
    name: z.string().trim().min(1).max(120),
    fps: z.union([z.literal(30), z.literal(60)]),
    aspect: z.enum(["16:9", "9:16"]),
    assets: z.array(assetSchema).max(1000),
    tracks: z.array(trackSchema).length(6),
    markers: z.array(markerSchema).max(2000),
  })
  .superRefine((p, ctx) => {
    const problem = (message: string) =>
      ctx.addIssue({ code: "custom", message });
    if (new Set(p.tracks.map((t) => t.role)).size !== roles.length)
      problem("Each track role must occur once");
    const assets = new Map(p.assets.map((a) => [a.id, a]));
    if (assets.size !== p.assets.length) problem("Duplicate asset identifier");
    const ids = new Set<string>();
    for (const t of p.tracks) {
      let end = 0;
      for (const c of [...t.clips].sort((a, b) => a.start - b.start)) {
        if (ids.has(c.id)) problem("Duplicate clip identifier");
        ids.add(c.id);
        if (c.start < end || c.start + c.duration > MAX_FRAMES)
          problem("Clips must fit the track without overlap");
        end = c.start + c.duration;
        if (c.text !== null) {
          if (!["graphics", "captions"].includes(t.role) || c.assetId !== null)
            problem("Text belongs on a graphics or captions track");
        } else {
          const a = c.assetId && assets.get(c.assetId);
          if (!a || !accepts(t.role, a.kind))
            problem("Media kind does not match track");
          else if (
            a.kind !== "image" &&
            c.sourceIn + (c.duration * c.speed) / p.fps > a.durationSec + 0.0001
          )
            problem("Clip exceeds its source");
        }
      }
    }
    if (new Set(p.markers.map((m) => m.id)).size !== p.markers.length)
      problem("Duplicate marker identifier");
  });
export type Project = z.infer<typeof projectSchema>;
export function blank(name = "Untitled sequence"): Project {
  return {
    version: 1,
    name,
    aspect: "16:9",
    fps: 30,
    assets: [],
    markers: [],
    tracks: roles.map((role) => ({
      role,
      muted: false,
      locked: false,
      clips: [],
    })),
  };
}
export const endFrame = (p: Project) =>
  Math.max(
    0,
    ...p.tracks.map((t) =>
      t.clips.reduce((n, c) => Math.max(n, c.start + c.duration), 0),
    ),
  );
export const accepts = (r: Role, k: Asset["kind"]) =>
  k === "audio"
    ? r === "audio" || r === "music"
    : r === "video" || r === "overlay";
export const defaultClip = (
  name: string,
  start: number,
  duration: number,
): Clip => ({
  id: crypto.randomUUID(),
  assetId: null,
  name,
  start,
  duration,
  sourceIn: 0,
  speed: 1,
  gain: 1,
  crop: 0,
  font: "sans",
  bold: true,
  animation: "none",
  x: 0.5,
  y: 0.5,
  scale: 1,
  rotation: 0,
  opacity: 1,
  fadeIn: 0,
  fadeOut: 0,
  text: null,
  fontSize: 88,
  color: "#ffffff",
  box: false,
});
export function nextSpace(t: Track, start: number, duration: number) {
  for (const c of [...t.clips].sort((a, b) => a.start - b.start)) {
    if (start + duration <= c.start) break;
    if (start < c.start + c.duration) start = c.start + c.duration;
  }
  return start;
}
export function getClip(p: Project, id: string) {
  for (const t of p.tracks) {
    const c = t.clips.find((c) => c.id === id);
    if (c) return { t, c };
  }
}
export function writable(p: Project, id: string) {
  const found = getClip(p, id);
  if (!found) throw Error("Select a clip first");
  if (found.t.locked) throw Error("Unlock this track to edit");
  return found;
}
export function insertAsset(p: Project, asset: Asset, role: Role, at: number) {
  const t = p.tracks.find((t) => t.role === role)!;
  if (t.locked || !accepts(role, asset.kind))
    throw Error("Select an unlocked, compatible track");
  const duration =
    asset.kind === "image"
      ? p.fps * 4
      : Math.floor(asset.durationSec * p.fps + 0.00001);
  if (duration < 1) throw Error("The asset is shorter than one frame");
  const c = defaultClip(asset.name, nextSpace(t, at, duration), duration);
  c.assetId = asset.id;
  t.clips.push(c);
  return c;
}
export function insertText(
  p: Project,
  at: number,
  text = "Title",
  role: "graphics" | "captions" = "graphics",
) {
  const t = p.tracks.find((t) => t.role === role)!;
  if (t.locked) throw Error("Unlock the text track");
  const duration = p.fps * 3;
  const c = defaultClip("Text", nextSpace(t, at, duration), duration);
  c.text = text;
  c.y = 0.75;
  t.clips.push(c);
  return c;
}
export function split(p: Project, id: string, at: number) {
  const { t, c } = writable(p, id);
  const left = at - c.start;
  if (left <= 0 || left >= c.duration)
    throw Error("Place the playhead inside the selected clip");
  const right = {
    ...c,
    id: crypto.randomUUID(),
    start: at,
    duration: c.duration - left,
    sourceIn: c.sourceIn + (left * c.speed) / p.fps,
    fadeIn: 0,
  };
  c.duration = left;
  c.fadeOut = 0;
  t.clips.push(right);
  return right;
}
export function trim(p: Project, id: string, edge: "in" | "out", at: number) {
  const { c } = writable(p, id);
  if (edge === "in") {
    const delta = at - c.start;
    if (c.duration <= delta) throw Error("Keep at least one frame");
    const still =
      c.text !== null ||
      p.assets.find((a) => a.id === c.assetId)?.kind === "image";
    c.sourceIn = still ? 0 : c.sourceIn + (delta * c.speed) / p.fps;
    c.start = at;
    c.duration -= delta;
  } else {
    c.duration = at - c.start;
  }
}
export function remove(p: Project, id: string, ripple: boolean) {
  const { t, c } = writable(p, id);
  t.clips = t.clips.filter((x) => x.id !== id);
  if (ripple)
    for (const other of t.clips)
      if (other.start >= c.start + c.duration) other.start -= c.duration;
}
export function move(p: Project, id: string, role: Role, at: number) {
  const { t, c } = writable(p, id);
  const dest = p.tracks.find((t) => t.role === role)!;
  if (dest.locked) throw Error("Destination track is locked");
  t.clips = t.clips.filter((x) => x.id !== id);
  c.start = at;
  dest.clips.push(c);
}
export const fonts = {
  sans: "Arial",
  serif: "Times New Roman",
  mono: "Courier New",
};
export const entranceSeconds = 0.28;
export function entrance(c: Clip, frame: number, fps: number) {
  const remainder = Math.pow(
    1 - Math.min(1, Math.max(0, frame) / (fps * entranceSeconds)),
    2,
  );
  return {
    opacity: c.animation === "fade" ? 1 - remainder : 1,
    scale: c.animation === "pop" ? 1 - 0.2 * remainder : 1,
    shift: c.animation === "slide" ? 0.26 * remainder : 0,
  };
}
export function alpha(c: Clip, local: number) {
  return (
    c.opacity *
    Math.max(
      0,
      Math.min(
        1,
        c.fadeIn ? local / c.fadeIn : 1,
        c.fadeOut ? (c.duration - local) / c.fadeOut : 1,
      ),
    )
  );
}
export function tc(frame: number, fps: number) {
  const s = Math.floor(frame / fps);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, frame % fps]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
