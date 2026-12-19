import { type Project, trim, end } from "./model";
import { clone } from "./edits";
export function rangeProject(input: Project, start: number, stop: number) {
  const p = clone(input);
  stop = Math.min(stop, end(p));
  if (start < 0 || stop <= start)
    throw Error("Set both In and Out within the timeline");
  const ids = new Map<string, number>();
  const joins = p.transitions;
  p.transitions = [];
  for (const t of p.tracks) {
    t.clips = t.clips.filter(
      (c) => c.start < stop && c.start + c.duration > start,
    );
    for (const c of t.clips) c.link = null;
  }
  for (const t of p.tracks) {
    t.locked = false;
    for (const c of t.clips) {
      if (c.start + c.duration > stop) trim(p, c.id, "out", stop);
      if (c.start < start) trim(p, c.id, "in", start);
      c.start -= start;
      ids.set(c.id, c.duration);
    }
  }
  p.transitions = joins
    .filter((j) => ids.has(j.left) && ids.has(j.right))
    .map((j) => ({
      ...j,
      duration: Math.min(j.duration, ids.get(j.left)!, ids.get(j.right)!),
    }))
    .filter((j) => j.duration >= 2);
  p.markers = p.markers
    .filter((m) => m.frame >= start && m.frame < stop)
    .map((m) => ({ ...m, frame: m.frame - start }));
  if (!ids.size) throw Error("No clips in range");
  return p;
}
