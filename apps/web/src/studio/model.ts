import { at as curveAt } from "./animation";
export type Shot = {
  start: number;
  end: number;
  energy: number;
  incoming: string;
  outgoing: string;
  subject?: string;
  action?: string;
  framing?: string;
  lighting?: string;
  quality_score?: number;
  histogram?: number[];
  tags?: string[];
  motion_direction?: string;
};
export type Kind = "visual" | "audio";
export type Asset = {
  id: string;
  name: string;
  kind: "video" | "image" | "audio";
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  peaks: number[];
  rms: number[];
};
export type Marker = {
  id: string;
  frame: number;
  label: string;
  color: string;
};
export type Point = { frame: number; db: number };
export type TransformKey = {
  frame: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
};
export type CurveKey = {
  frame: number;
  value: number;
  mode: string;
  incoming?: [number, number] | null;
  outgoing?: [number, number] | null;
};
export type Axis = "x" | "y" | "rotation" | "scale" | "opacity" | "speed";
export type Matte = {
  shape: number;
  invert: boolean;
  feather: number;
  blend: number;
  x: number;
  y: number;
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
};
export type PlaceholderMeta = {
  index: number;
  label: string;
  motion: string;
  framing: string;
  energy: number;
};
export type ColorCurves = {
  knots: number[][];
  qualify: boolean;
  hue: number;
  width: number;
  saturation: number;
  low: number;
  high: number;
};
export type EffectUnit = {
  kind: number;
  enabled: boolean;
  amount: number;
  radius: number;
  color: number[];
  smooth: number;
  spill: number;
  choke: number;
};
export type Clip = {
  voiceMaster?: {
    live?: boolean;
    hz: number;
    q: number;
    gain: number;
    threshold: number;
  };
  labelColor?: number;
  subject?: { feather: number; choke: number; threshold: number; blur: number };
  interpolation?: "nearest" | "blend" | "flow";
  isolation?: number;
  modulators?: (import("./creative").Binding & { audio: string })[];
  pen?: {
    points: number[][];
    feather: number;
    expansion: number;
    invert: boolean;
  };
  effects?: EffectUnit[];
  colorCurves?: ColorCurves;
  placeholder?: PlaceholderMeta;
  matte?: Matte;
  curves?: Partial<Record<Axis | string, CurveKey[]>>;
  wheels?: number[][];
  blur?: number;
  id: string;
  name: string;
  assetId: string | null;
  text: string | null;
  start: number;
  duration: number;
  sourceIn: number;
  speed: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  fadeBlack?: boolean;
  shape?: {
    kind: string;
    width: number;
    height: number;
    stroke: number;
    outline: string;
    radius: number;
    shadow: number;
  };
  titleStyle?: {
    shadow?: number;
    outline?: string | null;
    stroke?: number;
    background?: string | null;
    alpha?: number;
    padding?: number;
    radius?: number;
  };
  fontId?: string;
  look?: string;
  lookName?: string;
  intensity?: number;
  adjustment?: boolean;
  fontSize: number;
  color: string;
  gainDb: number;
  fadeCurve?: "linear" | "exponential" | "logarithmic";
  fadeIn: number;
  fadeOut: number;
  keys: Point[];
  motion?: TransformKey[];
  beats?: number[];
  beatMarks?: BeatMark[];
  markers: Marker[];
  link: string | null;
  caption: boolean;
  fill: "stereo" | "leftFromRight" | "rightFromLeft" | "mono";
  pan: number;
  maintainPitch: boolean;
  reverse: boolean;
  disabled: boolean;
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  compound?: { tracks: Track[]; transitions: Join[]; markers?: Marker[] };
};
export type Strip = {
  curves?: { gain?: CurveKey[] };
  bands?: number[][];
  dynamics?: boolean;
  limiter?: boolean;
  room?: number;
  delay?: number;
  bpm?: number;
  isolation?: number;
  db: number;
  pan: number;
  eq: boolean;
  compressor: boolean;
  mute?: boolean;
};
export type Track = {
  mix?: Strip;
  id: string;
  kind: Kind;
  locked: boolean;
  muted: boolean;
  solo: boolean;
  clips: Clip[];
};
export const transitions = {
  fade: "Cross dissolve",
  fadeblack: "Dip to black",
  wipeleft: "Wipe left",
  slideleft: "Slide left",
  fadewhite: "Dip to white",
  hblur: "Smooth blur dissolve",
  flash: "Film flash",
  slideright: "Slide right",
  slideup: "Slide up",
  pushleft: "Push left",
  whip: "Whip pan",
  wiperight: "Wipe right",
  diagonal: "Diagonal wipe",
  circleopen: "Circle open",
  circleclose: "Circle close",
  zoomin: "Zoom in",
  zoomout: "Zoom out",
  morph: "Optical-Flow Morph Cut",
  power: "Constant power",
  exponential: "Exponential fade",
};
export type Effect = keyof typeof transitions;
export type Join = {
  id: string;
  kind: Effect;
  left: string;
  right: string;
  duration: number;
};
export type Project = {
  organization?: import("./bins").Organization;
  colorSpace?: "srgb" | "pq" | "p3";
  master?: Strip;
  editDna?: Record<string, string | number>;
  transcripts?: Record<string, { word: string; start: number; end: number }[]>;
  sequences?: {
    name: string;
    tracks: Track[];
    markers: Marker[];
    transitions: Join[];
    width: number;
    height: number;
    aspect: Project["aspect"];
    master?: Strip;
  }[];
  sequenceName?: string;
  shotIndex?: Record<string, Shot[]>;
  version: 3;
  schemaVersion: 4;
  projectId: string;
  width: number;
  height: number;
  legacy?: unknown;
  name: string;
  fps: number;
  aspect: "16:9" | "9:16" | "1:1" | "4:3" | "custom";
  proxyMode?: "auto" | "off" | "half" | "quarter";
  assets: Asset[];
  tracks: Track[];
  markers: Marker[];
  transitions: Join[];
};
export const uid = () => crypto.randomUUID();
export const track = (kind: Kind): Track => ({
  id: uid(),
  kind,
  locked: false,
  muted: false,
  solo: false,
  clips: [],
});
export const blank = (name = "Untitled sequence"): Project => ({
  version: 3,
  schemaVersion: 4,
  projectId: uid(),
  width: 1920,
  height: 1080,
  name,
  fps: 30,
  aspect: "16:9",
  assets: [],
  tracks: [track("visual"), track("visual"), track("audio")],
  markers: [],
  transitions: [],
});
export const end = (p: Project) =>
  Math.max(
    0,
    ...p.tracks.flatMap((t) => t.clips.map((c) => c.start + c.duration)),
  );
export const time = (f: number, fps: number) => {
  const n = Math.max(0, Math.floor(f));
  return [
    Math.floor(n / fps / 60),
    Math.floor(n / fps) % 60,
    n - Math.floor(Math.floor(n / fps) * fps),
  ]
    .map((v) => String(v).padStart(2, "0"))
    .join(":");
};
export const clip = (name: string, start: number, duration: number): Clip => ({
  id: uid(),
  name,
  start,
  duration,
  sourceIn: 0,
  speed: 1,
  x: 0.5,
  y: 0.5,
  scale: 1,
  opacity: 1,
  fontSize: 76,
  color: "#ffffff",
  gainDb: 0,
  fadeIn: 0,
  fadeOut: 0,
  assetId: null,
  text: null,
  keys: [],
  markers: [],
  link: null,
  caption: false,
  fill: "stereo",
  pan: 0,
  maintainPitch: true,
  reverse: false,
  disabled: false,
  exposure: 0,
  contrast: 1,
  saturation: 1,
  temperature: 0,
});
export function locate(p: Project, id: string) {
  for (const t of p.tracks) {
    const c = t.clips.find((c) => c.id === id);
    if (c) return { t, c };
  }
}
export function place(t: Track, c: Clip) {
  if (t.locked) throw Error("Unlock the track first");
  if (
    c.start < 0 ||
    c.duration < 1 ||
    t.clips.some(
      (v) =>
        v.id !== c.id &&
        v.start < c.start + c.duration &&
        v.start + v.duration > c.start,
    )
  )
    throw Error("That range is occupied");
  t.clips.push(c);
}
export function insert(
  p: Project,
  a: Asset,
  at: number,
  tid?: string,
  range?: { start: number; end: number },
) {
  const t = tid
    ? p.tracks.find((t) => t.id === tid)
    : p.tracks.find(
        (t) => t.kind === (a.kind === "audio" ? "audio" : "visual"),
      );
  if (
    !t ||
    (t.kind === "audio" && !a.hasAudio) ||
    (t.kind === "visual" && a.kind === "audio")
  )
    throw Error("Choose a compatible track");
  const c = clip(
    a.name,
    at,
    a.kind === "image"
      ? Math.round(p.fps * 4)
      : Math.max(1, Math.floor(a.durationSec * p.fps + 0.0001)),
  );
  c.assetId = a.id;
  if (range) {
    const stop = Math.min(a.durationSec, range.end);
    if (
      !Number.isFinite(range.start) ||
      !Number.isFinite(stop) ||
      range.start < 0 ||
      stop - range.start < 1 / p.fps - 1e-7
    )
      throw Error("Choose a source range of at least one frame");
    c.sourceIn = range.start;
    c.duration = Math.max(1, Math.floor((stop - range.start) * p.fps + 1e-7));
  }
  place(t, c);
  if (t.kind === "visual" && a.hasAudio) {
    const companion = { ...c, id: uid(), keys: [], markers: [], link: uid() };
    c.link = companion.link;
    let dest = p.tracks.find(
      (t) =>
        t.kind === "audio" &&
        !t.locked &&
        !t.clips.some(
          (v) =>
            v.start < c.start + c.duration && v.start + v.duration > c.start,
        ),
    );
    if (!dest) {
      dest = track("audio");
      p.tracks.push(dest);
    }
    place(dest, companion);
  }
  return c;
}
export function adjustment(p: Project, at: number, tid?: string) {
  const c = clip("Adjustment layer", at, Math.round(3 * p.fps));
  c.adjustment = true;
  let t = tid
    ? p.tracks.find((t) => t.id === tid)
    : p.tracks.filter((t) => t.kind === "visual").at(-1);
  if (
    !tid &&
    (!t ||
      t.locked ||
      t.clips.some(
        (k) => k.start < at + c.duration && k.start + k.duration > at,
      ))
  ) {
    t = track("visual");
    p.tracks.push(t);
  }
  if (!t || t.kind !== "visual") throw Error("Choose a visual track");
  place(t, c);
  return c;
}
export function title(
  p: Project,
  at: number,
  text: string,
  caption = false,
  duration = Math.round(p.fps * 3),
) {
  let t = p.tracks.filter((t) => t.kind === "visual").at(-1)!;
  if (
    t.locked ||
    t.clips.some((c) => c.start < at + duration && c.start + c.duration > at)
  ) {
    t = track("visual");
    p.tracks.push(t);
  }
  const c = clip(caption ? "Caption" : "Title", at, duration);
  c.text = text;
  c.caption = caption;
  c.y = caption ? 0.83 : 0.5;
  place(t, c);
  return c;
}
function linked(p: Project, id: string) {
  const hit = locate(p, id);
  if (!hit) throw Error("Select a clip");
  const group = p.tracks.flatMap((t) =>
    t.clips
      .filter((c) => c.id === id || (hit.c.link && c.link === hit.c.link))
      .map((c) => ({ t, c })),
  );
  if (group.some((x) => x.t.locked)) throw Error("Unlock linked tracks first");
  return group;
}
export function transformAt(c: Clip, frame: number): TransformKey {
  const pose = baseTransform(c, frame);
  for (const axis of ["x", "y", "scale", "rotation"] as const)
    pose[axis] = curveAt(c.curves?.[axis] || [], frame, pose[axis])[0];
  return pose;
}
function baseTransform(c: Clip, frame: number): TransformKey {
  const keys = c.motion || [];
  if (!keys.length)
    return { frame, x: c.x, y: c.y, scale: c.scale, rotation: 0 };
  const next = keys.findIndex((k) => k.frame >= frame);
  if (next <= 0) return { ...keys[next === 0 ? 0 : keys.length - 1], frame };
  const a = keys[next - 1],
    b = keys[next],
    u = (frame - a.frame) / (b.frame - a.frame);
  const mix = (x: number, y: number) => x + (y - x) * u;
  return {
    frame,
    x: mix(a.x, b.x),
    y: mix(a.y, b.y),
    scale: mix(a.scale, b.scale),
    rotation: mix(a.rotation, b.rotation),
  };
}
export function setTransform(c: Clip, key: TransformKey) {
  c.motion = [
    ...(c.motion || []).filter((k) => k.frame !== key.frame),
    key,
  ].sort((a, b) => a.frame - b.frame);
}
function sliceMotion(c: Clip, at: number, len: number) {
  const beats = (c.beats || [])
    .map((f) => f - at)
    .filter((f) => f >= 0 && f < len);
  const motion = c.motion?.length
    ? [
        { ...transformAt(c, at), frame: 0 },
        ...c.motion
          .filter((k) => k.frame > at && k.frame < at + len - 1)
          .map((k) => ({ ...k, frame: k.frame - at })),
        ...(len > 1
          ? [{ ...transformAt(c, at + len - 1), frame: len - 1 }]
          : []),
      ]
    : [];
  const curves: Clip["curves"] = {};
  for (const axis of Object.keys(c.curves || {}) as Axis[]) {
    const k = c.curves![axis]!;
    if (!k.length) continue;
    const edge = (f: number) => ({
      ...(k.filter((v) => v.frame <= f).at(-1) || k[0]),
      frame: f - at,
      value: curveAt(k, f)[0],
    });
    curves[axis] = [
      edge(at),
      ...k
        .filter((v) => v.frame > at && v.frame < at + len - 1)
        .map((v) => ({ ...v, frame: v.frame - at })),
      ...(len > 1 ? [edge(at + len - 1)] : []),
    ];
  }
  const beatMarks = c.beatMarks
    ?.filter((m) => m.frame >= at && m.frame < at + len)
    .map((m) => ({ ...m, frame: m.frame - at }));
  return { beats, beatMarks, motion, curves };
}
export function remapMotion(c: Clip, f: (n: number) => number, beatFrame = f) {
  c.motion = [
    ...new Map(
      (c.motion || []).map((k) => [f(k.frame), { ...k, frame: f(k.frame) }]),
    ).values(),
  ].sort((a, b) => a.frame - b.frame);
  if (c.beatMarks)
    c.beatMarks = [
      ...new Map(
        c.beatMarks.map((m) => [
          beatFrame(m.frame),
          { ...m, frame: beatFrame(m.frame) },
        ]),
      ).values(),
    ].sort((a, b) => a.frame - b.frame);
  c.beats = [...new Set((c.beats || []).map(beatFrame))].sort((a, b) => a - b);
}
export function dbAt(c: Clip, frame: number) {
  if (c.curves?.gain?.length)
    return Math.max(-80, Math.min(24, curveAt(c.curves.gain, frame)[0]));
  if (!c.keys.length) return 0;
  const next = c.keys.findIndex((k) => k.frame >= frame);
  if (next < 0) return c.keys.at(-1)!.db;
  if (next === 0) return c.keys[0].db;
  const a = c.keys[next - 1],
    b = c.keys[next];
  return a.db + ((b.db - a.db) * (frame - a.frame)) / (b.frame - a.frame);
}
export function fadeLevel(t: number, shape: Clip["fadeCurve"]) {
  t = Math.min(1, Math.max(0, t));
  return shape === "exponential"
    ? t * t
    : shape === "logarithmic"
      ? Math.sqrt(t)
      : t;
}
export function amplitude(c: Clip, n: number) {
  return (
    10 ** ((c.gainDb + dbAt(c, n)) / 20) *
    fadeLevel(c.fadeIn ? n / c.fadeIn : 1, c.fadeCurve) *
    fadeLevel(c.fadeOut ? (c.duration - n) / c.fadeOut : 1, c.fadeCurve)
  );
}
export function boundTrim(
  p: Project,
  id: string,
  edge: "in" | "out",
  frame: number,
) {
  for (const { c } of linked(p, id)) {
    const asset = p.assets.find((a) => a.id === c.assetId);
    const length = c.compound
      ? Math.max(
          0,
          ...c.compound.tracks.flatMap((t) =>
            t.clips.map((q) => q.start + q.duration),
          ),
        ) / p.fps
      : asset?.kind === "image"
        ? undefined
        : asset?.durationSec;
    const before = Math.floor((c.sourceIn * p.fps) / c.speed + 1e-6);
    const after =
      length === undefined
        ? Infinity
        : Math.max(
            0,
            Math.floor(((length - c.sourceIn) * p.fps) / c.speed + 1e-6) -
              c.duration,
          );
    if (edge === "in")
      frame = Math.min(
        c.start + c.duration - 1,
        Math.max(
          frame,
          0,
          length === undefined ? 0 : c.start - (c.reverse ? after : before),
        ),
      );
    else
      frame = Math.max(
        c.start + 1,
        Math.min(
          frame,
          c.start +
            c.duration +
            (c.reverse && length !== undefined ? before : after),
        ),
      );
  }
  return frame;
}
export function trim(
  p: Project,
  id: string,
  edge: "in" | "out",
  frame: number,
  ripple = false,
) {
  for (const { t, c } of linked(p, id)) {
    const before = c.start,
      delta = frame - before,
      old = c.duration;
    const n = edge === "in" ? old - delta : delta;
    if (ripple)
      for (const other of t.clips)
        if (other.id !== c.id && other.start >= before + old)
          other.start += n - old;
    if (n < 1 || frame < 0) throw Error("Keep at least one frame");
    const a = p.assets.find((a) => a.id === c.assetId);
    const src =
      c.sourceIn +
      (a?.kind !== "image" && (a || c.compound)
        ? ((c.reverse
            ? edge === "out"
              ? old - n
              : 0
            : edge === "in"
              ? delta
              : 0) *
            c.speed) /
          p.fps
        : 0);
    if (
      src < -0.00001 ||
      (c.compound &&
        Math.round(src * p.fps) + n >
          Math.max(
            0,
            ...c.compound.tracks.flatMap((t) =>
              t.clips.map((k) => k.start + k.duration),
            ),
          )) ||
      (a &&
        a.kind !== "image" &&
        src + (n * c.speed) / p.fps > a.durationSec + 0.0001)
    )
      throw Error("Reached the source boundary");
    if (
      t.clips.some(
        (v) =>
          v.id !== id &&
          v.id !== c.id &&
          v.start <
            (ripple ? before + n : edge === "out" ? frame : before + old) &&
          v.start + v.duration >
            (ripple ? before : edge === "in" ? frame : before),
      )
    )
      throw Error("Adjacent clip blocks trim");
    const at = edge === "in" ? delta : 0;
    Object.assign(c, sliceMotion(c, at, n));
    const last = dbAt(c, at + n - 1),
      first = dbAt(c, at);
    if (c.keys.length) {
      c.keys = c.keys
        .map((k) => ({ ...k, frame: k.frame - at }))
        .filter((k) => k.frame > 0 && k.frame < n - 1);
      c.keys.unshift({ frame: 0, db: first });
      if (n > 1) c.keys.push({ frame: n - 1, db: last });
    }
    c.markers = c.markers
      .map((m) => ({ ...m, frame: m.frame - at }))
      .filter((m) => m.frame >= 0 && m.frame < n);
    c.start = !ripple && edge === "in" ? frame : before;
    c.duration = n;
    c.sourceIn = Math.max(0, src);
    c.fadeIn = Math.min(c.fadeIn, n);
    c.fadeOut = Math.min(c.fadeOut, n);
  }
  clean(p);
}
export function split(p: Project, id: string, frame: number) {
  const group = linked(p, id),
    newLink = group.length > 1 ? uid() : null;
  for (const { t, c } of group) {
    const d = frame - c.start;
    if (d <= 0 || d >= c.duration) throw Error("Split inside the clip");
    const right = {
      ...c,
      id: uid(),
      start: frame,
      duration: c.duration - d,
      ...sliceMotion(c, d, c.duration - d),
      sourceIn: c.sourceIn + (c.reverse ? 0 : d * c.speed) / p.fps,
      keys: c.keys
        .filter((k) => k.frame > d)
        .map((k) => ({ ...k, frame: k.frame - d })),
      markers: c.markers
        .filter((m) => m.frame >= d)
        .map((m) => ({ ...m, frame: m.frame - d })),
      link: newLink,
      fadeIn: 0,
    };
    if (c.keys.length) {
      right.keys.unshift({ frame: 0, db: dbAt(c, d) });
      const db = dbAt(c, d - 1);
      c.keys = c.keys.filter((k) => k.frame < d - 1);
      c.keys.push({ frame: d - 1, db });
    }
    c.markers = c.markers.filter((m) => m.frame < d);
    if (c.reverse) c.sourceIn += ((c.duration - d) * c.speed) / p.fps;
    Object.assign(c, sliceMotion(c, 0, d));
    c.duration = d;
    c.fadeOut = 0;
    c.fadeIn = Math.min(c.fadeIn, d);
    right.fadeOut = Math.min(right.fadeOut, right.duration);
    t.clips.push(right);
    for (const tr of p.transitions) if (tr.left === c.id) tr.left = right.id;
  }
  clean(p);
}
export function move(p: Project, id: string, tid: string, at: number) {
  const group = linked(p, id),
    hit = locate(p, id)!,
    dest = p.tracks.find((t) => t.id === tid);
  if (!dest || dest.kind !== hit.t.kind)
    throw Error("Choose a compatible track");
  const delta = at - hit.c.start;
  for (const { t, c } of group) {
    t.clips = t.clips.filter((x) => x.id !== c.id);
    c.start += delta;
    place(c.id === id ? dest : t, c);
  }
  clean(p);
}
export function erase(p: Project, id: string, ripple = false) {
  for (const { t, c } of linked(p, id)) {
    t.clips = t.clips.filter((x) => x.id !== c.id);
    if (ripple)
      for (const v of t.clips)
        if (v.start >= c.start + c.duration) v.start -= c.duration;
  }
  clean(p);
}
export function seam(
  p: Project,
  left: string,
  right: string,
  kind: Effect,
  duration: number,
) {
  const a = locate(p, left),
    b = locate(p, right);
  if (
    !a ||
    !b ||
    a.t.id !== b.t.id ||
    a.c.start + a.c.duration !== b.c.start ||
    a.t.locked ||
    a.c.adjustment ||
    b.c.adjustment ||
    ["power", "exponential"].includes(kind) !== (a.t.kind === "audio")
  )
    throw Error("Drop this transition on a compatible cut");
  const max = Math.min(a.c.duration, b.c.duration, p.fps * 2);
  if (max < 2) throw Error("Cut is too short");
  const value = {
    id: uid(),
    left,
    right,
    kind,
    duration: Math.min(max, Math.max(2, Math.round(duration))),
  };
  p.transitions = p.transitions.filter((tr) => tr.left !== left);
  p.transitions.push(value);
  return value;
}
export function clean(p: Project) {
  p.transitions = p.transitions.filter((x) => {
    const a = locate(p, x.left),
      b = locate(p, x.right);
    return (
      a &&
      b &&
      a.t.id === b.t.id &&
      a.c.start + a.c.duration === b.c.start &&
      x.duration <= Math.min(a.c.duration, b.c.duration)
    );
  });
}
export function sample(p: Project, c: Clip, frame: number) {
  if (c.disabled) return null;
  const inc = p.transitions.find(
      (t) => t.right === c.id && !locate(p, t.left)?.c.disabled,
    ),
    out = p.transitions.find(
      (t) => t.left === c.id && !locate(p, t.right)?.c.disabled,
    );
  const local = frame - c.start;
  const a = inc?.duration || 0,
    b = out?.duration || 0;
  const pre = Math.floor(a / 2),
    tail = Math.floor(b / 2);
  if (local < -pre || local >= c.duration + (b - tail)) return null;
  if (a && local < a - pre) {
    const u = (local + pre) / a;
    return {
      local: u * (a - pre),
      rate: (a - pre) / a,
      mix: u,
      effect: inc!.kind,
      incoming: true,
    };
  }
  if (b && local >= c.duration - tail) {
    const u = (local - c.duration + tail) / b;
    return {
      local: c.duration - tail + u * tail,
      rate: tail / b,
      mix: u,
      effect: out!.kind,
      incoming: false,
    };
  }
  return { local, rate: 1, mix: 1, effect: null, incoming: false };
}
export function addMarker(p: Project, id: string | null, frame: number) {
  const hit = id ? locate(p, id) : null;
  if (hit?.t.locked) throw Error("Unlock the clip track");
  const f = frame - (hit?.c.start || 0);
  if (hit && (f < 0 || f >= hit.c.duration))
    throw Error("Place the playhead inside the selected clip");
  const marker = { id: uid(), frame: f, label: "Marker", color: "#e2a74a" };
  (hit ? hit.c.markers : p.markers).push(marker);
  return marker;
}
function legacyProjectId(v: any) {
  const { migrationAssets, ...original } = v;
  let hash = 0xcbf29ce484222325n;
  for (const ch of JSON.stringify(original)) {
    hash = BigInt.asUintN(
      64,
      (hash ^ BigInt(ch.codePointAt(0)!)) * 0x100000001b3n,
    );
  }
  return "legacy-project-" + hash.toString(16);
}
export function migrate(v: any): Project {
  if (v.schemaVersion != null && v.schemaVersion !== 4)
    throw Error("Unsupported project schema version");
  if (v.version === 3) {
    if (v.schemaVersion !== 4) throw Error("Missing schemaVersion 4");
    return v;
  }
  if (v.version === 2) {
    if (v.schemaVersion != null) throw Error("Inconsistent project version");
    return {
      ...v,
      version: 3,
      schemaVersion: 4,
      projectId: legacyProjectId(v),
      width: 1920,
      height: 1080,
      legacy: v,
      tracks: v.tracks.map((t: Track) => ({
        ...t,
        clips: t.clips.map((c) => ({
          ...clip(c.name, c.start, c.duration),
          ...c,
          maintainPitch: false,
        })),
      })),
    };
  }
  if (v.version !== 1) throw Error("Unsupported project format");
  const p = blank(v.name);
  p.fps = v.fps;
  p.aspect = v.aspect;
  p.tracks = [];
  p.assets = v.migrationAssets.map((pair: any) => pair.asset);
  const ids = new Map<string, string>(
    v.migrationAssets.map((pair: any) => [pair.old, pair.asset.id]),
  );
  for (const role of [
    "video",
    "overlay",
    "graphics",
    "captions",
    "audio",
    "music",
  ]) {
    const old = v.tracks.find((t: any) => t.role === role);
    if (!old) continue;
    const kind = role === "music" || role === "audio" ? "audio" : "visual";
    const layers: Track[] = [];
    for (const o of [...old.clips].sort((a, b) => a.start - b.start)) {
      const c: Clip = {
        ...clip(o.name, o.start, o.duration),
        assetId: ids.get(o.assetId) ?? null,
        text: o.text,
        speed: o.speed,
        sourceIn: o.sourceIn,
        x: o.x,
        y: o.y,
        fontSize: o.fontSize,
        scale: o.scale,
        opacity: o.opacity,
        color: o.color,
        fadeIn: o.fadeIn,
        fadeOut: o.fadeOut,
        gainDb: Math.max(-60, 20 * Math.log10(Math.max(0.001, o.gain))),
        caption: role === "captions",
      };
      let t = layers.find((t) =>
        t.clips.every((v) => v.start + v.duration <= c.start),
      );
      if (!t) {
        t = track(kind);
        layers.push(t);
      }
      t.clips.push(c);
      if (
        kind === "visual" &&
        p.assets.find((a) => a.id === c.assetId)?.hasAudio
      ) {
        const audio = track("audio");
        audio.muted = old.muted;
        audio.locked = old.locked;
        c.link = uid();
        audio.clips.push({ ...c, id: uid(), markers: [], keys: [] });
        p.tracks.push(audio);
      }
    }
    for (const t of layers) {
      t.muted = old.muted;
      t.locked = old.locked;
      p.tracks.push(t);
    }
  }
  for (const k of ["visual", "audio"] as const)
    if (!p.tracks.some((t) => t.kind === k)) p.tracks.push(track(k));
  p.projectId = legacyProjectId(v);
  const { migrationAssets, ...original } = v;
  p.legacy = original;
  p.markers = v.markers.map((m: any) => ({ ...m, color: "#e2a74a" }));
  // Use stable IDs for generated legacy layers and link groups.
  const links = new Map<string, string>();
  for (const [i, t] of p.tracks.entries()) {
    t.id = "legacy-track-" + i;
    for (const [j, c] of t.clips.entries()) {
      c.id = "legacy-clip-" + i + "-" + j;
      c.maintainPitch = false;
      if (c.link) {
        if (!links.has(c.link)) links.set(c.link, "legacy-link-" + links.size);
        c.link = links.get(c.link)!;
      }
    }
  }
  return p;
}

export type BeatMark = {
  frame: number;
  kind: "kick" | "snare" | "hat" | "accent";
  strength: number;
};
