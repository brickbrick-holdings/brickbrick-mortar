import {
  type Project,
  type Clip,
  locate,
  split,
  erase,
  seam,
  title,
} from "./model";
export type Word = { word: string; start: number; end: number };
export type Span = Word & { pause?: boolean };
export function transcript(
  p: Project,
  c: Clip,
  words = p.transcripts?.[c.assetId ?? ""] ?? [],
): Span[] {
  if (c.curves?.speed?.length)
    throw Error("Flatten the speed ramp before editing speech");
  const f = (time: number) =>
    Math.max(
      0,
      Math.min(c.duration, Math.round(((time - c.sourceIn) * p.fps) / c.speed)),
    );
  const result: Span[] = [];
  for (const w of c.reverse ? [...words].reverse() : words) {
    const start = c.start + (c.reverse ? c.duration - f(w.end) : f(w.start)),
      end = c.start + (c.reverse ? c.duration - f(w.start) : f(w.end));
    if (end <= start || !w.word.trim()) continue;
    const prev = result.at(-1);
    if (prev && start > prev.end)
      result.push({ start: prev.end, end: start, word: "", pause: true });
    result.push({ word: w.word.trim(), start, end });
  }
  return result;
}
export const defaults = { db: -35, min: 0.42, pad: 0.08 };
export function cleanup(p: Project, c: Clip, spans: Span[], opt = defaults) {
  const a = p.assets.find((a) => a.id === c.assetId)!;
  const cuts: Span[] = [],
    words = spans.filter((w) => !w.pause);
  const pad = Math.round(opt.pad * p.fps);
  for (const w of spans) {
    if (
      !w.pause ||
      w.end - w.start < opt.min * p.fps ||
      w.end - w.start <= pad * 2
    )
      continue;
    const time = (n: number) =>
      c.sourceIn +
      ((c.reverse ? c.start + c.duration - n : n - c.start) * c.speed) / p.fps;
    const [i, j] = [time(w.start + pad), time(w.end - pad)]
      .sort((a, b) => a - b)
      .map((t) => (t * a.rms.length) / a.durationSec);
    if (
      !a.rms.length ||
      !a.rms
        .slice(Math.floor(i), Math.ceil(j))
        .every((v) => v <= 10 ** (opt.db / 20))
    )
      continue;
    cuts.push({ ...w, start: w.start + pad, end: w.end - pad });
  }
  const norm = (w: Word) => w.word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  for (let i = 0; i < words.length; i++) {
    if (/^(uh+|um+|erm+|hmm+)$/.test(norm(words[i]))) cuts.push(words[i]);
    for (
      let n = Math.min(10, Math.floor((words.length - i) / 2));
      n >= 2;
      n--
    ) {
      if (words[i + n].start - words[i + n - 1].end > 2 * p.fps) continue;
      if (
        words
          .slice(i, i + n)
          .every((w, j) => norm(w) && norm(w) === norm(words[i + n + j]))
      ) {
        cuts.push({ ...words[i], end: words[i + n - 1].end });
        i += n - 1;
        break;
      }
    }
  }
  return cuts;
}
export function ripple(p: Project, id: string, cuts: Span[], lead = 0) {
  const hit = locate(p, id);
  if (!hit || !cuts.length) throw Error("Select words or a pause to cut");
  const { c, t } = hit;
  const sound = p.tracks.find(
    (x) =>
      x.kind === "audio" &&
      x.clips.some((v) => v.id === id || (c.link && v.link === c.link)),
  );
  const ranges: Span[] = [];
  for (const w of [...cuts].sort((a, b) => a.start - b.start)) {
    if (w.start < c.start || w.end > c.start + c.duration || w.end <= w.start)
      throw Error("Transcript out of date");
    const prev = ranges.at(-1);
    if (prev && w.start <= prev.end) {
      prev.pause = prev.pause && w.pause;
      prev.end = Math.max(prev.end, w.end);
    } else ranges.push({ ...w });
  }
  const joins: { id: string; available: number }[] = [];
  let next = id;
  for (const w of ranges.reverse()) {
    if (w.end < c.start + c.duration) split(p, id, w.end);
    if (w.start > c.start) split(p, id, w.start);
    const mid = t.clips.find((v) => v.start === w.start)!;
    erase(p, mid.id, true);
    if (mid.id === id)
      next =
        t.clips.find((v) => v.start === w.start && v.assetId === c.assetId)
          ?.id ?? "";
    const l = sound?.clips.find((v) => v.start + v.duration === w.start),
      r = sound?.clips.find((v) => v.start === w.start);
    if (l && r && Math.min(l.duration, r.duration) >= 2) {
      seam(p, l.id, r.id, "power", 2);
      if (
        lead &&
        w.pause &&
        l.link &&
        r.link &&
        l.assetId === c.assetId &&
        r.assetId === c.assetId
      )
        joins.push({ id: r.id, available: w.end - w.start });
    }
  }
  // Roll only audio and only into verified silent handles. Keep the source
  // clock at the video cut and the last sample of each right clip unchanged.
  for (const { id: right, available } of joins) {
    const r = sound?.clips.find((v) => v.id === right);
    const l = sound?.clips.find((v) => v.start + v.duration === r?.start);
    if (
      !l ||
      !r ||
      [l, r].some(
        (v) =>
          v.reverse ||
          v.keys.length ||
          v.markers.length ||
          v.fadeIn ||
          v.fadeOut ||
          Object.keys(v.curves ?? {}).length,
      )
    )
      continue;
    const n = Math.min(
      lead,
      available,
      l.duration - 2,
      Math.floor((r.sourceIn * p.fps) / r.speed),
    );
    if (n <= 0) continue;
    l.duration -= n;
    r.start -= n;
    r.duration += n;
    r.sourceIn -= (n * r.speed) / p.fps;
  }
  return next;
}
export const styles = [
  ["Editorial Serif", "newsreader", 72, "#fff6de", 0.79, 0.5],
  ["Documentary Lower Third", "dmsans", 52, "#ffffff", 0.85, 0.28],
  ["Bold Pop", "anton", 96, "#ffe863", 0.72, 0.5],
  ["Minimal Clean", "inter", 54, "#ffffff", 0.81, 0.5],
  ["Cinema Subtitle", "crimsontext", 58, "#fffcf0", 0.88, 0.5],
  ["Kinetic Split", "bebasneue", 110, "#f2fc9e", 0.68, 0.43],
  ["Monospace Tech", "jetbrainsmono", 54, "#bbffdc", 0.77, 0.5],
  ["High-Contrast Box", "archivoblack", 70, "#ffffff", 0.8, 0.5],
] as const;
export function kinetic(p: Project, spans: Span[], style: number) {
  const [, font, size, color, y, x] = styles[style];
  const words = spans.filter((w) => !w.pause);
  if (!words.length) throw Error("No speech in this selection");
  for (const [i, w] of words.entries()) {
    const length = Math.min(w.end, words[i + 1]?.start ?? Infinity) - w.start;
    if (length <= 0) continue;
    const c = title(
      p,
      w.start,
      style === 2 || style === 5 ? w.word.toUpperCase() : w.word,
      true,
      length,
    );
    Object.assign(c, {
      fontId: "builtin-" + font,
      fontSize: size,
      color,
      y,
      x: style === 5 && i % 2 ? 1 - x : x,
      titleStyle: {
        shadow: 0.55,
        stroke: style === 2 ? 3 : 1,
        outline: "#131313",
        ...(style === 7 || style === 6
          ? { background: "#101113", alpha: 0.94, padding: 10, radius: 4 }
          : {}),
      },
    });
    if (length > 1)
      c.curves = {
        scale: [
          { frame: 0, value: style === 2 ? 0.68 : 0.87, mode: "Ease Out" },
          {
            frame: Math.min(3, length - 1),
            value: length > 4 ? 1.08 : 1,
            mode: "Ease In",
          },
          ...(length > 4
            ? [{ frame: Math.min(6, length - 1), value: 1, mode: "Linear" }]
            : []),
        ],
      };
  }
}
