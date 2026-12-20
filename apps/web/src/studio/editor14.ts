import {
  split,
  transformAt,
  type Clip,
  type Project,
  type CurveKey,
} from "./model";
export const positionKeys = (c: Clip) =>
  Array.from(
    new Set(
      [...(c.motion ?? []), ...(c.curves?.x ?? []), ...(c.curves?.y ?? [])].map(
        (k) => k.frame,
      ),
    ),
  ).sort((a, b) => a - b);
export function moveWaypoint(
  c: Clip,
  f: number,
  side: "point" | "incoming" | "outgoing",
  x: number,
  y: number,
) {
  const times = positionKeys(c);
  const points = times.map((t) => transformAt(c, t));
  c.curves ??= {};
  for (const axis of ["x", "y"] as const) {
    const old = c.curves[axis] ?? [];
    const keys: CurveKey[] = points.map(
      (p) =>
        old.find((k) => k.frame === p.frame) ?? {
          frame: p.frame,
          value: p[axis],
          mode: "Linear",
        },
    );
    const i = times.indexOf(f);
    if (i < 0) return;
    const key = keys[i],
      coord = axis === "x" ? x : y;
    if (side === "point") key.value = Math.min(9, Math.max(-8, coord));
    else {
      const out = side === "outgoing",
        j = out ? i : i - 1;
      if (!keys[j] || !keys[j + 1]) continue;
      keys[j].mode = "Continuous Bezier";
      key[side] = [1 / 3, coord - key.value];
    }
    c.curves[axis] = keys;
  }
}
export function angles(p: Project) {
  const ids = new Set(
    p.assets.filter((a) => a.kind === "video").map((a) => a.id),
  );
  return p.tracks.filter(
    (t) =>
      t.kind === "visual" &&
      !t.muted &&
      t.clips.some((c) => ids.has(c.assetId ?? "")),
  );
}
export function cameraAt(p: Project, f: number) {
  return angles(p).map((t) =>
    t.clips.find(
      (c) =>
        c.start <= f &&
        f < c.start + c.duration &&
        p.assets.some((a) => a.kind === "video" && a.id === c.assetId),
    ),
  );
}
export function cutAngle(p: Project, f: number, index: number) {
  const cams = cameraAt(p, f),
    tracks = angles(p);
  if (!cams[index] || cams.filter(Boolean).length < 2 || cams.length > 4)
    throw Error("Choose a frame with synchronized cameras.");
  if (tracks.some((t) => t.locked))
    throw Error("Unlock the camera tracks first.");
  cams.forEach((c, i) => {
    if (!c || c.disabled === (i !== index)) return;
    if (c.start < f) {
      // Isolate the video edit. Audio rolls across the switch uncut.
      const link = c.link;
      c.link = null;
      split(p, c.id, f);
      c.link = link;
    }
    const after = tracks[i].clips.find(
      (a) => a.start === f && a.assetId === c.assetId,
    );
    if (!after) throw Error("Cannot switch camera here.");
    after.disabled = i !== index;
  });
}
export function draftClips(base: Project, after: Project) {
  const result = new Map<
    string,
    { clip: Clip; kind: "added" | "modified" | "removed" }[]
  >();
  const index = (p: Project) =>
    new Map(
      p.tracks.flatMap((t) => t.clips.map((c) => [c.id, { c, t }] as const)),
    );
  const a = index(base),
    b = index(after);
  function put(id: string, clip: Clip, kind: "added" | "modified" | "removed") {
    const list = result.get(id) ?? [];
    list.push({ clip, kind });
    result.set(id, list);
  }
  for (const [id, { c, t }] of a) {
    const next = b.get(id);
    if (
      !next ||
      next.t.id !== t.id ||
      c.start !== next.c.start ||
      c.duration !== next.c.duration
    )
      put(t.id, c, "removed");
  }
  for (const [id, { c, t }] of b) {
    const old = a.get(id);
    if (!old || old.t.id !== t.id) put(t.id, c, "added");
    else if (old.c !== c && JSON.stringify(old.c) !== JSON.stringify(c))
      put(t.id, c, "modified");
  }
  return result;
}
