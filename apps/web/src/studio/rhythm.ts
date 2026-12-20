import type { BeatMark } from "./model";
export const drumColors = {
  kick: "#f5c542",
  snare: "#4da6ff",
  hat: "#5eead4",
  accent: "#f97316",
};
export type Filter = BeatMark["kind"] | "all";
export function marks(c: Clip, filter: Filter) {
  if (!c.beatMarks?.length)
    return filter === "all"
      ? (c.beats || []).map((frame) => ({
          frame,
          kind: undefined,
          strength: 1,
        }))
      : [];
  return filter === "all"
    ? c.beatMarks
    : c.beatMarks.filter((m) => m.kind === filter);
}
import {
  uid,
  dbAt,
  transformAt,
  locate,
  type Project,
  type Clip,
  type Point,
  type TransformKey,
} from "./model";

const palette = {
  red: "#ef4444",
  orange: "#f97316",
  yellow: "#facc15",
  green: "#22c55e",
  blue: "#3b82f6",
  purple: "#a855f7",
  pink: "#ec4899",
  white: "#ffffff",
};
type DrumPalette = Partial<Record<BeatMark["kind"], string>>;

export function drumRequest(raw: string): DrumPalette | undefined {
  if (!/\b(mark|markers?|label|colou?r(?:-code)?)\b/i.test(raw)) return;
  const colors: DrumPalette = {};
  const pairs = raw
    .toLowerCase()
    .matchAll(
      /\b(kick|snare|hat|accent)s?\b\s*(?:(?:as|in|to|with|are)\s+|[:=]\s*)?(red|orange|yellow|green|blue|purple|pink|white|#[a-f0-9]{6})\b/g,
    );
  for (const [, drum, color] of pairs)
    colors[drum as BeatMark["kind"]] =
      palette[color as keyof typeof palette] ?? color;
  return Object.keys(colors).length ? colors : undefined;
}

// Reuse the local classifier's speed-adjusted, clip-relative hits. Keep the
// ruler markers independently editable and preserve the original beat grid.
export function drumMarkers(p: Project, hits: Automation, colors: DrumPalette) {
  let count = 0;
  for (const change of hits.changes) {
    const target = locate(p, change.clipId);
    if (!target || target.t.locked)
      throw Error("Select an unlocked music clip");
    const byFrame = new Map(p.markers.map((m) => [m.label + "/" + m.frame, m]));
    for (const beat of change.beatMarks ?? []) {
      const color = colors[beat.kind];
      if (!color) continue;
      const label = beat.kind[0].toUpperCase() + beat.kind.slice(1);
      const frame = target.c.start + beat.frame;
      const old = byFrame.get(label + "/" + frame);
      if (old) old.color = color;
      else p.markers.push({ id: uid(), frame, label, color });
      count++;
    }
  }
  if (!count) throw Error("No matching drum hits in the selected audio");
  return count;
}

export type RhythmTool =
  | "detect_beats"
  | "add_camera_shake"
  | "beat_pulse"
  | "auto_duck_audio";
export type RhythmRequest = {
  op: RhythmTool;
  clipId?: string;
  musicClipId?: string;
  dialogueTrackId?: string;
  timestamps?: number[];
  intensity?: number;
  decayMs?: number;
  duckDb?: number;
};
export type Automation = {
  op: "automation";
  label: string;
  changes: {
    clipId: string;
    beats?: number[];
    beatMarks?: BeatMark[];
    motion?: TransformKey[];
    keys?: Point[];
  }[];
};
type Invoke = <T>(command: string, args: Record<string, unknown>) => Promise<T>;
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));
const overlap = (a: Clip, b: Clip) =>
  a.start < b.start + b.duration && b.start < a.start + a.duration;
const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);

export function beatMotion(
  c: Clip,
  beats: number[],
  fps: number,
  pulse: boolean,
  intensity = 0.6,
  decayMs = 180,
) {
  const keys = new Map((c.motion || []).map((k) => [k.frame, k]));
  const ticks = unique(beats.filter((b) => b >= 0 && b < c.duration));
  ticks.forEach((b, i) => {
    const last = Math.min(
      c.duration - 1,
      ticks[i + 1] === undefined ? c.duration - 1 : ticks[i + 1] - 1,
      b + Math.max(2, Math.round((decayMs * fps) / 1000)),
    );
    if (b > 0 && !keys.has(b - 1)) keys.set(b - 1, transformAt(c, b - 1));
    const write = (frame: number, weight: number) => {
      const k = transformAt(c, frame),
        strength = clamp(intensity, 0, 1) * weight,
        side = i % 2 ? -1 : 1;
      keys.set(frame, {
        ...k,
        x: clamp(k.x + (pulse ? 0 : side * 0.022 * strength), -1, 2),
        y: clamp(k.y + (pulse ? 0 : -side * 0.015 * strength), -1, 2),
        scale: clamp(
          k.scale * (1 + Math.abs(strength) * (pulse ? 0.095 : 0.055)),
          0.05,
          8,
        ),
        rotation: clamp(
          k.rotation + (pulse ? 0 : side * 2.4 * strength),
          -360,
          360,
        ),
      });
    };
    write(b, 1);
    if (!pulse && last - b >= 3)
      write(b + Math.round((last - b) * 0.42), -0.45);
    if (last > b) keys.set(last, transformAt(c, last));
  });
  return [...keys.values()].sort((a, b) => a.frame - b.frame);
}
export function duckEnvelope(
  c: Clip,
  intervals: number[][],
  fps: number,
  duckDb: number,
) {
  const end = c.duration - 1,
    attack = Math.max(1, Math.round(0.1 * fps)),
    release = Math.max(1, Math.round(0.22 * fps));
  const spans: number[][] = [];
  for (const [a, b] of intervals
    .filter(([a, b]) => b >= 0 && a <= end)
    .sort((a, b) => a[0] - b[0])) {
    const last = spans.at(-1);
    if (last && a - last[1] <= attack + release) last[1] = Math.max(last[1], b);
    else spans.push([a, b]);
  }
  if (!spans.length) throw Error("No overlapping dialogue was detected");
  const frames = unique([
    0,
    end,
    ...c.keys.map((k) => k.frame),
    ...spans.flatMap(([a, b]) =>
      [a - attack, a, b, b + release].map((f) => clamp(f, 0, end)),
    ),
  ]);
  return frames.map((frame) => {
    let weight = 0;
    for (const [a, b] of spans) {
      if (a - attack > frame) break;
      weight = Math.max(
        weight,
        Math.min(
          1,
          (frame - a + attack) / attack,
          (b + release - frame) / release,
        ),
      );
    }
    return { frame, db: clamp(dbAt(c, frame) + duckDb * weight, -60, 12) };
  });
}
export function applyAutomation(p: Project, a: Automation) {
  for (const change of a.changes) {
    const h = locate(p, change.clipId);
    if (!h || h.t.locked) throw Error("Unlock the affected tracks first");
    if (change.motion) h.c.motion = change.motion;
    if (change.beats) {
      h.c.beats = change.beats;
      h.c.beatMarks = change.beatMarks;
    }
    if (change.keys) h.c.keys = change.keys;
  }
}
export async function analyze(
  p: Project,
  req: RhythmRequest,
  selection: string,
  invoke: Invoke,
  frame = 0,
): Promise<Automation> {
  const audio = req.op === "auto_duck_audio" || req.op === "detect_beats";
  const id = req.clipId || req.musicClipId || selection;
  let target = id ? locate(p, id) : undefined;
  if (!target && !id) {
    const options = p.tracks
      .filter((t) => t.kind === (audio ? "audio" : "visual"))
      .flatMap((t) =>
        t.clips.filter(
          (c) =>
            !c.disabled && c.start <= frame && frame < c.start + c.duration,
        ),
      );
    if (options.length === 1) target = locate(p, options[0].id);
  }
  if (
    !target ||
    target.t.kind !== (audio ? "audio" : "visual") ||
    !target.c.assetId
  )
    throw Error(
      audio
        ? "Select the music clip on an audio track"
        : "Select the video clip to animate",
    );
  if (selection && id !== selection)
    throw Error("Choose the target clip before applying this edit");
  if (target.t.locked) throw Error("Unlock the selected track");
  const c = target.c;
  const params = (a: Clip) => ({
    id: a.assetId,
    start: a.sourceIn,
    duration: (a.duration * a.speed) / p.fps,
  });
  const detect = async (music: Clip) => {
    const hits = await invoke<BeatMark[]>("classify_beats", {
      ...params(music),
      fps: p.fps,
    });
    const compact = new Map<number, BeatMark>();
    for (const hit of hits) {
      const n = Math.round(hit.frame / music.speed);
      const frame = music.reverse ? music.duration - 1 - n : n;
      if (
        frame >= 0 &&
        frame < music.duration &&
        hit.strength > (compact.get(frame)?.strength ?? -1)
      )
        compact.set(frame, { ...hit, frame });
    }
    const frames = [...compact.keys()].sort((a, b) => a - b);
    if (!frames.length)
      throw Error("No distinct beats were detected in the selected audio");
    return { beats: frames, beatMarks: frames.map((f) => compact.get(f)!) };
  };
  if (req.op === "detect_beats") {
    const { beats, beatMarks } = await detect(c);
    return {
      op: "automation",
      label: "Mark " + beats.length + " beats on " + c.name,
      changes: [{ clipId: c.id, beats, beatMarks }],
    };
  }
  if (req.op === "auto_duck_audio") {
    const tracks = p.tracks.filter(
      (t) =>
        t.kind === "audio" &&
        t.id !== target.t.id &&
        !t.muted &&
        t.clips.some((v) => !v.disabled && v.assetId && overlap(c, v)),
    );
    const dialogue = req.dialogueTrackId
      ? tracks.find((t) => t.id === req.dialogueTrackId)
      : tracks.length === 1
        ? tracks[0]
        : null;
    if (!dialogue)
      throw Error(
        tracks.length
          ? "Choose a dialogue track"
          : "Add dialogue on a separate overlapping audio track",
      );
    const intervals: number[][] = [];
    for (const d of dialogue.clips.filter(
      (v) => v.assetId && !v.disabled && overlap(v, c),
    )) {
      const words = await invoke<
        { word: string; start: number; end: number }[]
      >("transcribe_clip", { ...params(d), localOnly: true });
      for (const w of words.filter(
        (w) => w.word.trim() && !/^(?:\[.*\]|\(.*\))$/.test(w.word.trim()),
      )) {
        const a = Math.round((w.start * p.fps) / d.speed),
          b = Math.round((w.end * p.fps) / d.speed);
        intervals.push([
          d.start - c.start + (d.reverse ? d.duration - b : a),
          d.start - c.start + (d.reverse ? d.duration - a : b),
        ]);
      }
    }
    const keys = duckEnvelope(
      c,
      intervals,
      p.fps,
      clamp(req.duckDb ?? -12, -48, 0),
    );
    return {
      op: "automation",
      label: "Duck " + c.name + " under dialogue",
      changes: [{ clipId: c.id, keys }],
    };
  }
  const changes: Automation["changes"] = [];
  let ticks = req.timestamps?.map((t) => Math.round(t * p.fps) - c.start);
  if (!ticks?.length) {
    const audioClips = p.tracks
      .filter((t) => t.kind === "audio" && !t.muted)
      .flatMap((t) =>
        t.clips.filter((a) => !a.disabled && a.assetId && overlap(a, c)),
      );
    const music = req.musicClipId
      ? audioClips.find((a) => a.id === req.musicClipId)
      : audioClips.find((a) => a.beats?.length) ||
        audioClips.find((a) => !a.link) ||
        audioClips[0];
    if (!music) throw Error("Add an audio clip underneath the video");
    const { beats, beatMarks } = music.beats?.length
      ? { beats: music.beats, beatMarks: music.beatMarks }
      : await detect(music);
    if (!music.beats?.length)
      changes.push({ clipId: music.id, beats, beatMarks });
    ticks = beats.map((b) => music.start + b - c.start);
  }
  ticks = ticks.filter((f) => f >= 0 && f < c.duration);
  if (!ticks.length) throw Error("No beats overlap the video clip");
  const pulse = req.op === "beat_pulse";
  changes.push({
    clipId: c.id,
    motion: beatMotion(c, ticks, p.fps, pulse, req.intensity, req.decayMs),
  });
  return {
    op: "automation",
    label:
      (pulse ? "Pulse" : "Shake") +
      " " +
      c.name +
      " on " +
      ticks.length +
      " beats",
    changes,
  };
}
