import { insert, locate, type Clip, type Project, type Shot } from "./model";
import { audioSources, bind, type Binding } from "./creative";
const ticks = 254016000000;
export type Moment = {
  id: string;
  start: number;
  end: number;
  label: string;
  kind: "speech" | "shot";
};
const colors = [
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "purple",
  "pink",
  "black",
  "gray",
  "white",
  "brown",
];
const aliases = new Map(
  Object.entries({
    closeup: "tight",
    close: "tight",
    portrait: "tight",
    quick: "fast",
    rapid: "fast",
    energetic: "fast",
    moving: "motion",
    movement: "motion",
    dynamic: "fast",
    still: "static",
    stationary: "static",
    slow: "static",
    crimson: "red",
    scarlet: "red",
    golden: "yellow",
    violet: "purple",
    grey: "gray",
    sunny: "bright",
    dark: "lowlight",
    night: "lowlight",
    walking: "walk",
    running: "run",
    runner: "run",
    smiling: "smile",
    laughing: "laugh",
  }),
);
const filler = new Set(
  "a an and at by clip clips cut find for from in is me my of on please shot shots show that the this to up with where someone says".split(
    " ",
  ),
);
const words = (s: string): string[] =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const normalize = (s: string) => words(s).map((t) => aliases.get(t) ?? t);
function describe(s: Shot) {
  const counts = s.histogram ?? [];
  const sum = counts.reduce((n, x) => n + x, 0);
  const tags = colors.filter((_, i) => sum > 0 && counts[i] / sum >= 0.12);
  if (tags.some((x) => ["red", "orange", "yellow", "brown"].includes(x)))
    tags.push("warm");
  if (tags.some((x) => ["cyan", "blue", "green"].includes(x)))
    tags.push("cool");
  if (tags.includes("black")) tags.push("lowlight");
  if (tags.includes("white")) tags.push("bright");
  return [
    s.subject,
    s.action,
    s.framing,
    s.lighting,
    s.motion_direction,
    s.incoming,
    s.outgoing,
    ...(s.tags ?? []),
    ...tags,
    s.energy > 0.1 ? "fast motion" : s.energy < 0.025 ? "static" : "motion",
  ]
    .filter(Boolean)
    .join(" ");
}
export class MomentIndex {
  private postings = new Map<string, Set<number>>();
  private shots: Moment[] = [];
  private spoken = new Map<string, Array<{ id: string; pos: number }>>();
  private transcripts: NonNullable<Project["transcripts"]>;
  constructor(p: Pick<Project, "assets" | "shotIndex" | "transcripts">) {
    this.transcripts = p.transcripts ?? {};
    for (const asset of p.assets) {
      const id = asset.id;
      for (const shot of p.shotIndex?.[id] ?? []) {
        const label = describe(shot),
          start = shot.start / ticks,
          end = Math.min(asset.durationSec, shot.end / ticks);
        if (!(end > start && start >= 0)) continue;
        const i = this.shots.push({ id, label, start, end, kind: "shot" }) - 1;
        for (const t of normalize(label)) {
          if (!this.postings.has(t)) this.postings.set(t, new Set());
          this.postings.get(t)!.add(i);
        }
      }
      const list = this.transcripts[id] ?? [];
      list.forEach((v, pos) => {
        for (const t of words(v.word)) {
          if (!this.spoken.has(t)) this.spoken.set(t, []);
          this.spoken.get(t)!.push({ id, pos });
        }
      });
    }
  }
  search(q: string, limit = 40): Moment[] {
    const phrase = words(
      q.replace(/^.*?\b(?:say|says|said|saying)\s+/i, ""),
    ).slice(0, 24);
    const result: Moment[] = [];
    if (!phrase.length) return result;
    for (const { id, pos } of this.spoken.get(phrase[0]) ?? []) {
      const span = this.transcripts[id].slice(pos, pos + phrase.length);
      if (
        span.length !== phrase.length ||
        span.some(
          (v, i) =>
            !words(v.word).includes(phrase[i]) ||
            (i > 0 && v.start - span[i - 1].end > 1.2),
        )
      )
        continue;
      result.push({
        id,
        start: span[0].start,
        end: span[span.length - 1].end,
        label: span.map((v) => v.word).join(" "),
        kind: "speech",
      });
      if (result.length >= limit) return result;
    }
    const sets = [...new Set(normalize(q).filter((t) => !filler.has(t)))]
      .slice(0, 24)
      .map((t) => this.postings.get(t))
      .sort((a, b) => (a?.size ?? 0) - (b?.size ?? 0));
    if (!sets.length || sets.some((t) => !t)) return result;
    for (const i of sets[0]!) {
      if (sets.every((s) => s!.has(i))) result.push(this.shots[i]);
      if (result.length >= limit) break;
    }
    return result;
  }
}
export function placeMoment(
  p: Project,
  row: Moment,
  at: number,
  track?: string,
) {
  const asset = p.assets.find((a) => a.id === row.id);
  if (!asset) throw Error("Missing source media");
  return insert(p, asset, at, track, row);
}
const gradeKeys = [
  "exposure",
  "temperature",
  "contrast",
  "saturation",
  "look",
  "lookName",
  "intensity",
  "colorCurves",
  "wheels",
  "effects",
  "blur",
] as const;
type Grade = Pick<Clip, (typeof gradeKeys)[number]>;
export type Preset = {
  version: 1;
  name: string;
  grade: Grade;
  modulators: Binding[];
  curves: NonNullable<Clip["curves"]>;
  frames: number;
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const reactive = (target: string) =>
  target === "shake"
    ? ["x", "y"]
    : [
        (
          { aberration: "fx4", bloom: "fx9", halation: "fx10" } as Record<
            string,
            string
          >
        )[target] ?? target,
      ];
const grading =
  /^(?:fx(?:[1-9]|10|12)|blur|intensity|liftY|gammaY|gainY|temperature|saturation|contrast|exposure|mosaicX|mosaicY|mosaicSize)$/;
export function savePreset(name: string, c: Clip): Preset {
  if (!name.trim() || name.trim().length > 80)
    throw Error("Give the preset a name up to 80 characters");
  const grade = Object.fromEntries(gradeKeys.map((k) => [k, c[k]])) as Grade;
  const modulators = (c.modulators ?? []).map(
    ({ audio, bass, bassStart, ...m }) => m,
  );
  const linked = new Set(modulators.flatMap((m) => reactive(m.target)));
  const curves = Object.fromEntries(
    Object.entries(c.curves ?? {}).filter(
      ([axis]) => grading.test(axis) && !linked.has(axis),
    ),
  );
  return clone({
    version: 1,
    name: name.trim(),
    grade,
    modulators,
    curves,
    frames: c.duration,
  });
}
export function applyPreset(
  p: Project,
  id: string,
  s: Preset,
  prepared?: { audio: string; bindings: Binding[]; hits?: Clip["beatMarks"] },
) {
  const dest = locate(p, id);
  if (!dest || dest.t.kind !== "visual" || dest.t.locked)
    throw Error("Choose an unlocked visual clip");
  const c = dest.c,
    curves = (c.curves ??= {});
  for (const old of c.modulators ?? [])
    for (const key of reactive(old.target)) delete curves[key];
  for (const key of Object.keys(curves))
    if (grading.test(key)) delete curves[key];
  for (const k of gradeKeys) delete (c as Partial<Clip>)[k];
  Object.assign(c, clone(s.grade));
  for (const [axis, keys] of Object.entries(s.curves)) {
    if (!keys?.length || !grading.test(axis)) continue;
    const byFrame = new Map<number, (typeof keys)[number]>();
    for (const key of keys) {
      const frame = Math.round(
        (key.frame * (c.duration - 1)) / Math.max(1, s.frames - 1),
      );
      byFrame.set(frame, { ...key, frame });
    }
    curves[axis] = [...byFrame.values()];
  }
  c.modulators = [];
  if (!s.modulators.length) return;
  const audio = audioSources(p).find((a) =>
    prepared
      ? a.id === prepared.audio
      : a.start < c.start + c.duration && a.start + a.duration > c.start,
  );
  if (!audio)
    throw Error(
      "Place audio beneath the clip before applying a reactive preset",
    );
  for (const m of prepared?.bindings ?? s.modulators) {
    for (const axis of reactive(m.target)) delete curves[axis];
    bind(p, c.id, audio.id, prepared?.hits ?? audio.beatMarks ?? [], m);
  }
}
