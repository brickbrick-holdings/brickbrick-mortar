import {
  clip,
  place,
  split,
  uid,
  clean,
  type Project,
  type Asset,
} from "./model";
export function threePoint(
  p: Project,
  a: Asset,
  at: number,
  markIn: number,
  markOut: number,
  command: string,
  video: string,
  audio: string,
) {
  const span = markOut - markIn;
  const max =
    a.kind === "image"
      ? Math.round(4 * p.fps)
      : Math.floor(a.durationSec * p.fps + 0.0001);
  if (markIn < 0 || markOut > max || span < 1 || at < 0)
    throw Error("Choose an in point before the out point");
  const lift = command === ";" || command === "'",
    insert = command === ",",
    ripple = command === "'";
  const tracks = p.tracks.filter(
    (t) =>
      (t.id === video && a.kind !== "audio") || (t.id === audio && a.hasAudio),
  );
  if (!tracks.length || tracks.some((t) => t.locked))
    throw Error("Select unlocked destination tracks");
  const check = (start: number, end: number) => {
    for (const t of tracks)
      for (const c of t.clips) {
        if (c.start >= end || c.start + c.duration <= start || !c.link)
          continue;
        if (
          p.tracks.some(
            (other) =>
              !tracks.includes(other) &&
              other.clips.some((v) => v.link === c.link),
          )
        )
          throw Error("Target both linked tracks first");
      }
  };
  check(at, insert || ripple ? Infinity : at + span);
  for (const edge of insert ? [at] : [at, at + span])
    for (const t of tracks) {
      const c = t.clips.find(
        (v) => v.start < edge && v.start + v.duration > edge,
      );
      if (c) split(p, c.id, edge);
    }
  const link = tracks.length > 1 ? uid() : null;
  let selected = "";
  for (const t of tracks) {
    if (!insert)
      t.clips = t.clips.filter((c) => c.start < at || c.start >= at + span);
    if (insert || ripple)
      for (const c of t.clips)
        if (c.start >= at) c.start += insert ? span : -span;
    if (!lift) {
      const c = {
        ...clip(a.name, at, span),
        sourceIn: a.kind === "image" ? 0 : markIn / p.fps,
        link,
        assetId: a.id,
      };
      place(t, c);
      selected ||= c.id;
    }
  }
  clean(p);
  return selected;
}
