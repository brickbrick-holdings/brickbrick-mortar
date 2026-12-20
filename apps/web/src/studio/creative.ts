import {
  type Clip,
  type BeatMark,
  type Project,
  type CurveKey,
  locate,
  track,
  clip,
  clean,
  end,
  place,
} from "./model";
import { clone, dimensions } from "./edits";
export type Invoke = <T>(cmd: string, args?: object) => Promise<T>;
export const effects = [
  "",
  "Chroma key",
  "Vignette",
  "Film grain",
  "Chromatic aberration",
  "Drop shadow",
  "Directional blur",
  "Radial blur",
  "Sharpen",
  "Bloom",
  "Halation",
  "", // Reserved for flattened path segments.
  "Mosaic",
];
export function addEffect(c: Clip, kind: number) {
  if (c.effects?.some((v) => v.kind === kind))
    throw Error("This effect is already in the rack");
  (c.effects ??= []).push({
    kind,
    enabled: true,
    amount: kind === 1 ? 0.18 : kind === 12 ? 1 : 0.4,
    radius: kind === 8 ? 1 : kind === 12 ? 18 : 6,
    color: kind === 1 ? [0, 1, 0] : kind === 12 ? [0.5, 0.5, 1] : [0, 0, 0],
    smooth: kind === 6 ? 0 : 0.14,
    spill: 0.5,
    choke: 0,
  });
}
export const settings = {
  source: "kick",
  target: "scale",
  amount: 12,
  attack: 40,
  decay: 220,
  threshold: 0.2,
};
export type Binding = typeof settings & { bass?: number[]; bassStart?: number };
export function audioSources(p: Project) {
  return p.tracks
    .filter((t) => t.kind === "audio")
    .flatMap((t) => t.clips)
    .filter((c) => c.assetId);
}
export async function beatsFor(p: Project, a: Clip, invoke: Invoke) {
  if (a.beatMarks?.length) return a.beatMarks;
  const hits = await invoke<BeatMark[]>("classify_beats", {
    id: a.assetId,
    start: a.sourceIn,
    duration: (a.duration * a.speed) / p.fps,
    fps: p.fps,
  });
  return hits
    .map((h) => ({
      ...h,
      frame:
        (a.reverse ? a.duration - 1 : 0) +
        (a.reverse ? -1 : 1) * Math.round(h.frame / a.speed),
    }))
    .filter((h) => h.frame >= 0 && h.frame < a.duration);
}
export function bind(
  p: Project,
  id: string,
  audioId: string,
  hits: BeatMark[],
  s: Binding,
  refresh = false,
) {
  const dest = locate(p, id),
    a = locate(p, audioId)?.c;
  if (!dest || dest.t.kind !== "visual" || dest.t.locked || !a)
    throw Error("Choose unlocked video and a sound source");
  const c = dest.c;
  const src = p.assets.find((v) => v.id === a.assetId);
  if (!src) throw Error("Missing audio");
  if (c.duration > 4096)
    throw Error("Split this shot into sections under 4096 frames");
  if (c.curves?.speed?.length || a.curves?.speed?.length)
    throw Error("Flatten speed ramps before binding");
  const signal = new Float32Array(c.duration);
  if (s.source === "rms" || s.source === "sub") {
    for (let i = 0; i < c.duration; i++) {
      const n = c.start + i - a.start;
      if (n < 0 || n >= a.duration) continue;
      const seconds =
        a.sourceIn + ((a.reverse ? a.duration - 1 - n : n) * a.speed) / p.fps;
      signal[i] =
        s.source === "sub"
          ? (s.bass?.[Math.floor((seconds - (s.bassStart ?? 0)) * 100)] ?? 0)
          : (src.rms[
              Math.floor((seconds / src.durationSec) * src.rms.length)
            ] ?? 0);
    }
  } else
    for (const h of hits) {
      const f = a.start + h.frame - c.start;
      if (h.kind === s.source && f >= 0 && f < c.duration)
        signal[f] = Math.max(signal[f], h.strength);
    }
  const attack = Math.round((s.attack * p.fps) / 1000),
    decay = Math.max(1, Math.round((s.decay * p.fps) / 1000));
  const envelope = new Float32Array(c.duration);
  signal.forEach((v, i) => {
    if (v <= 0 || v < s.threshold) return;
    for (
      let n = Math.max(0, i - attack);
      n <= Math.min(c.duration - 1, i + decay);
      n++
    ) {
      const value =
        Math.min(1, v) *
        (n < i ? 1 - (i - n) / attack : (1 - (n - i) / decay) ** 2);
      envelope[n] = Math.max(envelope[n], value);
    }
  });
  if (!refresh && !envelope.some((v) => v > 0))
    throw Error("No matching audio in this shot. Check overlap and threshold.");
  if (!refresh && hits.length) {
    const unique = new Map<number, BeatMark>();
    for (const h of hits)
      if (h.strength > (unique.get(h.frame)?.strength ?? -1))
        unique.set(h.frame, h);
    a.beatMarks = [...unique.values()].sort((a, b) => a.frame - b.frame);
    a.beats = [...new Set([...(a.beats ?? []), ...unique.keys()])].sort(
      (a, b) => a - b,
    );
  }
  const existing = c.modulators?.find((m) => m.target === s.target);
  if (existing)
    for (const axis of axes(s.target)) if (c.curves) delete c.curves[axis];
  if (!refresh) {
    c.modulators = [
      ...(c.modulators ?? []).filter((m) => m.target !== s.target),
      { ...s, audio: audioId },
    ];
  }
  const add = (axis: string, base: number, factor: number, max: number) => {
    if (c.curves?.[axis]?.length)
      throw Error("Clear existing " + axis + " keys before binding");
    const keys: CurveKey[] = [];
    envelope.forEach((v, frame) => {
      if (
        !v &&
        frame > 0 &&
        frame < c.duration - 1 &&
        !envelope[frame + 1] &&
        !envelope[frame - 1]
      )
        return;
      const phase =
        axis === "x"
          ? Math.sin(frame * 2.399 + 1)
          : axis === "y"
            ? Math.cos(frame * 1.761)
            : 1;
      keys.push({
        frame,
        mode: "Linear",
        value: Math.min(max, base + factor * v * s.amount * phase),
      });
    });
    (c.curves ??= {})[axis] = keys;
  };
  if (["bloom", "aberration", "halation"].includes(s.target)) {
    const k = s.target === "bloom" ? 9 : s.target === "halation" ? 10 : 4;
    if (!c.effects?.some((v) => v.kind === k)) addEffect(c, k);
    add("fx" + k, 0, 0.01, 1);
  } else if (s.target === "shake") {
    add("x", c.x, 0.0006, 9);
    add("y", c.y, 0.0006, 9);
  } else if (s.target === "exposure") add("exposure", c.exposure, 0.03, 3);
  else if (s.target === "blur") add("blur", c.blur ?? 0, 1, 100);
  else add("scale", c.scale, 0.01 * c.scale, 8);
}
export type Motion = [number, number, number][];
export function trackSource(
  p: Project,
  c: Clip,
  x: number,
  y: number,
  invoke: Invoke,
) {
  const asset = p.assets.find((a) => a.id === c.assetId);
  if (
    !asset ||
    asset.kind !== "video" ||
    c.reverse ||
    c.curves?.speed?.length ||
    c.motion?.length ||
    c.curves?.scale?.length ||
    c.curves?.x?.length ||
    c.curves?.y?.length
  )
    throw Error("Select a forward video shot without animated transforms");
  const [w, h] = dimensions(p),
    fit = c.scale * Math.min(w / asset.width, h / asset.height);
  return invoke<Motion>("track_point", {
    id: c.assetId,
    start: c.sourceIn,
    frames: c.duration,
    step: c.speed / p.fps,
    x: 0.5 + ((x - c.x) * w) / (fit * asset.width),
    y: 0.5 + ((y - c.y) * h) / (fit * asset.height),
  });
}
export async function portraitSequence(p: Project, invoke: Invoke) {
  const paths = new Map<string, Motion>();
  for (const t of p.tracks) {
    if (t.kind !== "visual" || t.muted) continue;
    for (const c of t.clips) {
      const a = p.assets.find((v) => v.id === c.assetId);
      if (a?.kind !== "video" || a.width / a.height <= 9 / 16) continue;
      if (t.locked)
        throw Error("Unlock all active video tracks before reframing");
      paths.set(c.id, await trackSource(p, c, c.x, c.y, invoke));
    }
  }
  if (!paths.size) throw Error("Place a landscape video in the sequence first");
  return (d: Project) => {
    for (const [id, path] of paths) pin(d, id, "", path);
  };
}
export function pin(p: Project, id: string, target: string, points: Motion) {
  const own = target === "matte" || target === "pen" || target === "mosaic";
  const hit = locate(p, id),
    dest = locate(p, own ? id : target || id);
  if (
    !hit ||
    !dest ||
    dest.t.locked ||
    dest.t.kind !== "visual" ||
    points.length !== hit.c.duration ||
    !points.length
  )
    throw Error("Choose an unlocked target in this shot");
  const c = hit.c,
    d = dest.c,
    asset = p.assets.find((v) => v.id === c.assetId)!;
  const [w, h] = dimensions(p),
    fit = c.scale * Math.min(w / asset.width, h / asset.height);
  const keys = (map: (pt: number[], i: number) => number) =>
    points
      .map((v, i) => ({
        frame: i + c.start - d.start,
        mode: "Auto Bezier",
        value: map(v, i),
      }))
      .filter((k) => k.frame >= 0 && k.frame < d.duration);
  if (own) {
    const curves = (d.curves ??= {});
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    if (target === "mosaic") {
      if (!d.effects?.some((v) => v.kind === 12)) addEffect(d, 12);
      const unit = d.effects!.find((v) => v.kind === 12)!;
      unit.enabled = true;
      unit.color = [points[0][0], points[0][1], 0.14];
      curves.mosaicX = keys(([x]) => clamp(x));
      curves.mosaicY = keys(([, y]) => clamp(y));
      curves.mosaicSize = keys(([, , s]) => clamp(0.14 * s));
    } else if (target === "matte") {
      if (!d.matte?.shape)
        throw Error("Choose a rectangle or ellipse mask first");
      const m = d.matte;
      curves.maskX = keys(([x]) => clamp(x));
      curves.maskY = keys(([, y]) => clamp(y));
      curves.maskWidth = keys(([, , s]) => Math.max(0.001, clamp(m.width * s)));
      curves.maskHeight = keys(([, , s]) =>
        Math.max(0.001, clamp(m.height * s)),
      );
    } else {
      if (!d.pen || d.pen.points.length < 3)
        throw Error("Close the pen mask before tracking");
      d.pen.points.forEach((point, i) =>
        point.forEach((v, j) => {
          curves["pen" + (i * 4 + j)] = keys((pt) =>
            Math.max(
              -4,
              Math.min(
                4,
                j < 2 ? pt[j] + (v - points[0][j]) * pt[2] : v * pt[2],
              ),
            ),
          );
        }),
      );
    }
  } else if (target) {
    const x = keys(([x]) => c.x + ((x - 0.5) * fit * asset.width) / w);
    if (!x.length) throw Error("Target must overlap the tracked shot");
    d.curves = {
      ...d.curves,
      x,
      y: keys(([, y]) => c.y + ((y - 0.5) * fit * asset.height) / h),
      scale: keys(([, , s]) => Math.max(0.05, Math.min(8, d.scale * s))),
    };
  } else {
    const factor = ((asset.width / asset.height) * 16) / 9;
    if (factor < 1 || factor > 8) throw Error("Choose landscape footage");
    p.aspect = "9:16";
    p.width = 1080;
    p.height = 1920;
    d.scale = factor;
    d.y = 0.5;
    d.curves = {
      ...d.curves,
      x: keys((_, i) => {
        const window = points.slice(Math.max(0, i - 5), i + 6),
          x = window.reduce((n, v) => n + v[0], 0) / window.length;
        return Math.max(
          1 - factor / 2,
          Math.min(factor / 2, 0.5 + (0.5 - x) * factor),
        );
      }),
    };
  }
}
export function align(p: Project, id: string, other: string, seconds: number) {
  const a = locate(p, id),
    b = locate(p, other);
  if (
    !a ||
    !b ||
    a.t.id === b.t.id ||
    (a.c.link && a.c.link === b.c.link) ||
    !Number.isFinite(seconds)
  )
    throw Error("Select two independent recordings on separate tracks");
  const desired = a.c.start + seconds * p.fps;
  const at = Math.ceil(desired - 1e-7),
    trim = (at - desired) / p.fps;
  if (at < 0)
    throw Error("Move the reference later to leave room for the other clip");
  const affected = p.tracks.flatMap((t) =>
    t.clips
      .filter((v) => v.id === other || (b.c.link && v.link === b.c.link))
      .map((c) => ({ t, c })),
  );
  for (const { t, c } of affected) {
    if (t.locked) throw Error("Unlock the linked tracks");
    const n = c.start + at - b.c.start;
    if (
      n < 0 ||
      t.clips.some(
        (v) =>
          v.id !== c.id && v.start < n + c.duration && v.start + v.duration > n,
      )
    )
      throw Error("Sync would overlap another clip");
  }
  const delta = at - b.c.start;
  for (const { c } of affected) {
    c.start += delta;
    c.sourceIn += Math.max(0, trim);
    if (trim > 1e-6) c.duration = Math.max(1, c.duration - 1);
  }
  clean(p);
}
export async function lag(p: Project, ids: string[], invoke: Invoke) {
  const [a, b] = ids.map((v) => locate(p, v)?.c);
  if (
    ids.length !== 2 ||
    ![a, b].every(
      (c) =>
        c &&
        c.speed === 1 &&
        !c.reverse &&
        !c.curves?.speed?.length &&
        p.assets.some((v) => v.id === c.assetId && v.hasAudio),
    )
  )
    throw Error("Select two recordings with original-speed audio");
  return invoke<number>("align_audio", {
    a: a!.assetId,
    b: b!.assetId,
    startA: a!.sourceIn,
    startB: b!.sourceIn,
    duration: Math.min(90, a!.duration / p.fps, b!.duration / p.fps),
  });
}
export function switchSequence(p: Project, index: number) {
  const list = (p.sequences ??= []);
  const { tracks, markers, transitions, width, height, aspect, master } = p;
  const active = {
    name: p.sequenceName ?? "Sequence 1",
    tracks,
    markers,
    transitions,
    width,
    height,
    aspect,
    master,
  };
  let next = list[index];
  if (index < 0) {
    next = { ...clone(active), name: "Sequence " + (list.length + 2) };
    if (index === -1)
      Object.assign(next, {
        tracks: [track("visual"), track("visual"), track("audio")],
        markers: [],
        transitions: [],
      });
    list.push(active);
  } else if (next) list[index] = active;
  else throw Error("Missing sequence");
  const { name, ...body } = next;
  Object.assign(p, body, { sequenceName: name, master: next.master });
}
export function nestSequence(p: Project, i: number, at: number) {
  const s = p.sequences?.[i];
  if (!s) throw Error("Select another sequence to nest");
  const len = end({ ...p, tracks: s.tracks });
  if (!len) throw Error("Sequence is empty");
  const t = track("visual"),
    c = clip(s.name, at, len);
  c.compound = clone({
    tracks: s.tracks,
    transitions: s.transitions,
    markers: s.markers,
  });
  place(t, c);
  p.tracks.push(t);
  return c.id;
}

function axes(target: string) {
  if (target === "shake") return ["x", "y"];
  return [
    (
      { bloom: "fx9", aberration: "fx4", halation: "fx10" } as Record<
        string,
        string
      >
    )[target] ?? target,
  ];
}
// Re-sample on editorial changes only. The native preview and export consume
// the same frame-domain curves, including when the source is later detached.
export function updateBindings(p: Project, prev: Project) {
  const old = new Map(
    prev.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)),
  );
  const changed = (a: Clip, b?: Clip) =>
    !b ||
    a.start !== b.start ||
    a.duration !== b.duration ||
    a.speed !== b.speed ||
    a.reverse !== b.reverse ||
    a.sourceIn !== b.sourceIn;
  for (const track of p.tracks) {
    if (track.locked || track.kind !== "visual") continue;
    for (const c of track.clips) {
      if (!c.modulators?.length) continue;
      const prior = old.get(c.id);
      for (const m of [...c.modulators]) {
        const a = locate(p, m.audio)?.c;
        if (
          !a ||
          c.duration > 4096 ||
          c.curves?.speed?.length ||
          a.curves?.speed?.length
        ) {
          c.modulators = c.modulators.filter((v) => v.target !== m.target);
          continue;
        }
        const before = old.get(a.id);
        const edited =
          changed(c, prior) ||
          changed(a, before) ||
          c.scale !== prior?.scale ||
          c.x !== prior?.x ||
          c.y !== prior?.y ||
          c.exposure !== prior?.exposure ||
          c.blur !== prior?.blur ||
          JSON.stringify(a.beatMarks) !== JSON.stringify(before?.beatMarks);
        if (edited) bind(p, c.id, a.id, a.beatMarks ?? [], m, true);
      }
    }
  }
}
