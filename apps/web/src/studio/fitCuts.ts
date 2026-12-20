import { type Project, clean, place, remapMotion } from "./model";
import { items } from "./edits";

export function fitRequest(raw: string) {
  return (
    /(?:right(?:most)?|furthest|farthest)/i.test(raw) &&
    /(?:equal|same|even)/i.test(raw) &&
    /audio|music/i.test(raw) &&
    /cut|split/i.test(raw) &&
    /\b(4|four)\b/i.test(raw)
  );
}
export function fitCuts(p: Project) {
  const visual = p.tracks
    .filter((t) => t.kind === "visual")
    .flatMap((t) => t.clips)
    .filter(
      (c) =>
        !c.disabled &&
        p.assets.some(
          (a) =>
            a.id === c.assetId && a.kind === "video" && /\.mp4$/i.test(a.name),
        ),
    )
    .sort((a, b) => a.start - b.start)
    .slice(-4);
  if (visual.length !== 4)
    throw Error("Place four MP4 clips before fitting them to music");
  const tracks = p.tracks.filter((t) => t.kind === "audio" && !t.muted);
  const music = tracks
    .map((t) =>
      t.clips
        .filter(
          (c) =>
            !c.disabled && !visual.some((v) => v.link && c.link === v.link),
        )
        .sort((a, b) => a.start - b.start),
    )
    .find((cs) => cs.length > 1);
  if (!music)
    throw Error("Split the main audio where the four shots should end");
  const first = music[0].start,
    last = music[0].start + music[0].duration;
  if (last - first < 4) throw Error("The first audio section is too short");
  const groups = visual.map((v) => items(p, [v.id], true));
  const moving = new Set(groups.flat().map(({ c }) => c.id));
  for (const t of p.tracks) t.clips = t.clips.filter((c) => !moving.has(c.id));
  for (const [i, group] of groups.entries()) {
    const offset = (n: number) => first + Math.round((n * (last - first)) / 4);
    const duration = offset(i + 1) - offset(i);
    for (const { t, c } of group) {
      if (t.locked || c.curves?.speed?.length)
        throw Error(
          "Unlock the shots and remove variable speed ramps before fitting",
        );
      const old = c.duration,
        src = p.assets.find((a) => a.id === c.assetId);
      if (!src) throw Error("Relink the source first");
      if (
        ((src.durationSec - c.sourceIn) * p.fps) / c.speed <
        duration - 0.001
      ) {
        const rate = (old * c.speed) / duration;
        if (rate < 0.25 || rate > 4)
          throw Error("The selected shot needs more source footage");
        c.speed = rate;
      }
      const scale = (v: number) =>
        Math.min(duration - 1, Math.round((v * duration) / old));
      remapMotion(c, scale);
      c.markers.forEach((m) => (m.frame = scale(m.frame)));
      c.keys = [
        ...new Map(
          c.keys.map((k) => [scale(k.frame), { ...k, frame: scale(k.frame) }]),
        ).values(),
      ];
      c.start = offset(i);
      c.duration = duration;
      c.fadeIn = Math.min(c.fadeIn, duration);
      c.fadeOut = Math.min(c.fadeOut, duration);
      place(t, c);
    }
  }
  clean(p);
  return last;
}
