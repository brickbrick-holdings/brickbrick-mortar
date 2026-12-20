import {
  clip,
  track,
  uid,
  locate,
  clean,
  erase,
  place,
  trim,
  dbAt,
  remapMotion,
  type Project,
  type Clip,
  type Track,
  type Join,
} from "./model";
export function dimensions(p: Project): [number, number] {
  return p.aspect === "custom"
    ? [p.width, p.height]
    : p.aspect === "4:3"
      ? [1440, 1080]
      : p.aspect === "9:16"
        ? [1080, 1920]
        : p.aspect === "1:1"
          ? [1080, 1080]
          : [1920, 1080];
}
export const controls = {
  transform: ["x", "y", "scale", "opacity", "motion"],
  color: [
    "contrast",
    "saturation",
    "temperature",
    "exposure",
    "look",
    "lookName",
    "intensity",
    "colorCurves",
    "wheels",
  ],
  effects: ["effects", "matte", "subject", "pen", "blur"],
  audio: [
    "voiceMaster",
    "isolation",
    "gainDb",
    "fill",
    "pan",
    "keys",
    "fadeIn",
    "fadeOut",
    "fadeCurve",
  ],
  speed: ["speed", "maintainPitch", "reverse"],
} as const;
export type Group = keyof typeof controls;
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
export function items(p: Project, ids: string[], links = false) {
  const list = ids.map((id) => locate(p, id)).filter((x) => !!x);
  const groups = new Set(list.map((h) => h.c.link).filter(Boolean));
  return p.tracks.flatMap((t) =>
    t.clips
      .filter(
        (c) => ids.includes(c.id) || (links && c.link && groups.has(c.link)),
      )
      .map((c) => ({ t, c })),
  );
}
export function moveSelection(
  p: Project,
  ids: string[],
  anchor: string,
  destination: string,
  at: number,
) {
  const group = items(p, ids, true),
    hit = locate(p, anchor)!,
    dest = p.tracks.find((t) => t.id === destination);
  if (!dest || dest.kind !== hit.t.kind)
    throw Error("Choose a compatible track");
  const lanes = p.tracks.filter((t) => t.kind === hit.t.kind),
    shift = lanes.indexOf(dest) - lanes.indexOf(hit.t);
  const delta = Math.max(
    at - hit.c.start,
    -Math.min(...group.map((h) => h.c.start)),
  );
  const moving = new Set(group.map((h) => h.c.id));
  const spareAudio: Track[] = [];
  const placements = group.map(({ t, c }) => {
    let target = t.kind === hit.t.kind ? lanes[lanes.indexOf(t) + shift] : t;
    if (!target || target.locked || t.locked)
      throw Error("The selection needs unlocked destination tracks");
    const start = c.start + delta;
    const occupied = (lane: Track) =>
      lane.clips.some(
        (v) =>
          !moving.has(v.id) &&
          v.start < start + c.duration &&
          v.start + v.duration > start,
      );
    if (occupied(target)) {
      if (
        t.kind !== "audio" ||
        hit.t.kind !== "visual" ||
        !c.link ||
        ids.includes(c.id)
      )
        throw Error("Make room for the selection");
      if (p.tracks.length + spareAudio.length >= 64)
        throw Error("Make room for linked sound");
      target = track("audio");
      spareAudio.push(target);
    }
    return { target, c, start };
  });
  p.tracks.push(...spareAudio);
  for (const t of p.tracks) t.clips = t.clips.filter((c) => !moving.has(c.id));
  for (const { target, c, start } of placements) {
    c.start = start;
    place(target, c);
  }
  clean(p);
}
export function closeGaps(p: Project, ids: string[], trackId: string) {
  const targets = ids.length
    ? ids
    : (p.tracks.find((t) => t.id === trackId)?.clips || []).map((c) => c.id);
  const ordered = targets
    .map((id) => locate(p, id))
    .filter((h) => !!h)
    .sort((a, b) => a.c.start - b.c.start);
  const visited = new Set<string>();
  for (const { c } of ordered) {
    if (visited.has(c.id)) continue;
    const group = items(p, [c.id], true),
      members = new Set(group.map((h) => h.c.id));
    for (const id of members) visited.add(id);
    if (group.some((h) => h.t.locked)) continue;
    const gap = Math.min(
      ...group.map(({ t, c }) => {
        const previousEnd = t.clips.reduce(
          (end, v) =>
            !members.has(v.id) && v.start < c.start
              ? Math.max(end, v.start + v.duration)
              : end,
          0,
        );
        return Math.max(0, c.start - previousEnd);
      }),
    );
    for (const { c } of group) c.start -= gap;
  }
  clean(p);
}
export function retime(
  p: Project,
  id: string,
  changes: Partial<Pick<Clip, "speed" | "reverse" | "maintainPitch">>,
) {
  for (const { t, c } of items(p, [id], true)) {
    if (t.locked || c.compound)
      throw Error("Unlock the tracks or expand the compound first");
    const rate = changes.speed ?? c.speed;
    if (!Number.isFinite(rate) || rate < 0.25 || rate > 4)
      throw Error("Use a speed from 0.25x to 4x");
    const old = c.duration;
    const len = Math.max(1, Math.floor((old * c.speed) / rate + 1e-6));
    if (
      t.clips.some(
        (a) =>
          a.id !== c.id &&
          a.start < c.start + len &&
          a.start + a.duration > c.start,
      )
    )
      throw Error("Make room for the slower clip");
    const scale = (n: number) =>
      Math.max(0, Math.min(len - 1, Math.round((n * len) / old)));
    remapMotion(c, scale, (f) =>
      changes.reverse !== undefined && changes.reverse !== c.reverse
        ? len - 1 - scale(f)
        : scale(f),
    );
    c.markers.forEach((m) => (m.frame = scale(m.frame)));
    c.keys = [
      ...new Map(
        c.keys.map((k) => [scale(k.frame), { ...k, frame: scale(k.frame) }]),
      ).values(),
    ];
    c.fadeIn = Math.min(len, Math.round((c.fadeIn * len) / old));
    c.fadeOut = Math.min(len, Math.round((c.fadeOut * len) / old));
    c.duration = len;
    Object.assign(c, changes);
  }
  clean(p);
}
export function attributes(
  p: Project,
  source: Clip,
  ids: string[],
  groups: Group[],
) {
  const visited = new Set<string>();
  for (const { t, c } of items(p, ids)) {
    if (t.locked || c.compound)
      throw Error("Expand compound clips and unlock tracks first");
    if (groups.includes("speed") && !visited.has(c.link || c.id)) {
      visited.add(c.link || c.id);
      retime(p, c.id, {
        speed: source.speed,
        reverse: source.reverse,
        maintainPitch: source.maintainPitch,
      });
    }
    for (const group of groups.filter((g) => g !== "speed"))
      for (const k of controls[group]) {
        if (k === "motion") {
          c.motion = (source.motion || [])
            .filter((k) => k.frame < c.duration)
            .map((k) => ({ ...k }));
        } else if (k === "keys") {
          c.keys = source.keys
            .filter((x) => x.frame < c.duration)
            .map((x) => ({ ...x }));
        } else if (k === "fadeIn" || k === "fadeOut") {
          c[k] = Math.min(c.duration, source[k]);
        } else
          Object.assign(c, {
            [k]: source[k] === undefined ? undefined : clone(source[k]),
          });
      }
    const axes = (key: string): Group =>
      /^(x|y|scale|rotation|opacity|stretchY)$/.test(key)
        ? "transform"
        : /^(contrast|temperature|exposure|intensity|saturation|liftY|gammaY|gainY)$/.test(
              key,
            )
          ? "color"
          : key === "gain"
            ? "audio"
            : key === "speed"
              ? "speed"
              : "effects";
    for (const key of new Set([
      ...Object.keys(c.curves ?? {}),
      ...Object.keys(source.curves ?? {}),
    ])) {
      if (!groups.includes(axes(key))) continue;
      const keys = source.curves?.[key];
      if (keys?.length)
        (c.curves ??= {})[key] = clone(
          keys.filter((k) => k.frame < c.duration),
        );
      else if (c.curves) delete c.curves[key];
    }
  }
}
export function fragment(p: Project, ids: string[], includeLinks = true) {
  const hits = items(p, ids, includeLinks);
  if (!hits.length) throw Error("Select clips first");
  const start = Math.min(...hits.map((h) => h.c.start)),
    stop = Math.max(...hits.map((h) => h.c.start + h.c.duration)),
    set = new Set(hits.map((h) => h.c.id));
  return {
    duration: stop - start,
    start,
    tracks: p.tracks
      .filter((t) => hits.some((h) => h.t === t))
      .map((t) => ({
        ...clone(t),
        clips: t.clips
          .filter((c) => set.has(c.id))
          .map((c) => ({ ...clone(c), start: c.start - start })),
      })),
    transitions: clone(
      p.transitions.filter((j) => set.has(j.left) && set.has(j.right)),
    ),
  };
}
export type Fragment = ReturnType<typeof fragment>;
export function paste(p: Project, f: Fragment, at: number) {
  const ids = new Map<string, string>();
  const rename = (id: string) => {
    if (!ids.has(id)) ids.set(id, uid());
    return ids.get(id)!;
  };
  const selected: string[] = [];
  for (const old of f.tracks) {
    let dest = p.tracks.find((t) => t.id === old.id);
    const occupied = dest?.clips.some((c) =>
      old.clips.some(
        (src) =>
          c.start < at + src.start + src.duration &&
          c.start + c.duration > at + src.start,
      ),
    );
    if (!dest || dest.locked || occupied) {
      dest = track(old.kind);
      p.tracks.push(dest);
    }
    for (const src of old.clips) {
      const c = clone(src);
      c.id = rename(c.id);
      c.start += at;
      c.link = c.link ? rename(c.link) : null;
      c.markers.forEach((m) => (m.id = uid()));
      place(dest, c);
      selected.push(c.id);
    }
  }
  p.transitions.push(
    ...f.transitions.map((j) => ({
      ...j,
      id: uid(),
      left: rename(j.left),
      right: rename(j.right),
    })),
  );
  return selected;
}
export function removeClips(p: Project, ids: string[], ripple = false) {
  const hits = items(p, ids, true);
  if (hits.some((h) => h.t.locked)) throw Error("Unlock the selected tracks");
  for (const { c } of hits.sort((a, b) => b.c.start - a.c.start))
    if (locate(p, c.id)) erase(p, c.id, ripple);
}
export function linkClips(p: Project, ids: string[]) {
  const hits = items(p, ids);
  if (hits.some((h) => h.c.link)) {
    const linked = items(p, ids, true).filter((h) => h.c.link);
    if (linked.some((h) => h.t.locked)) throw Error("Unlock the linked tracks");
    for (const h of linked) h.c.link = null;
    return;
  }
  if (
    hits.length !== 2 ||
    hits[0].t.kind === hits[1].t.kind ||
    hits.some((h) => h.t.locked || h.c.link) ||
    hits[0].c.start !== hits[1].c.start ||
    hits[0].c.duration !== hits[1].c.duration
  )
    throw Error(
      "Select one unlinked visual clip and one audio clip with matching start and duration",
    );
  hits[0].c.link = hits[1].c.link = uid();
}
export function extractAudio(p: Project, id: string) {
  const h = locate(p, id);
  if (
    !h ||
    h.t.kind !== "visual" ||
    h.t.locked ||
    !p.assets.find((a) => a.id === h.c.assetId)?.hasAudio
  )
    throw Error("Select an unlocked video with audio");
  if (h.c.link) {
    linkClips(p, [id]);
    return;
  }
  const c = { ...clone(h.c), id: uid(), link: null, markers: [] };
  let dest = p.tracks.find(
    (t) =>
      t.kind === "audio" &&
      !t.locked &&
      t.clips.every(
        (x) =>
          x.start >= c.start + c.duration || x.start + x.duration <= c.start,
      ),
  );
  if (!dest) {
    dest = track("audio");
    p.tracks.push(dest);
  }
  place(dest, c);
}
export function compound(p: Project, ids: string[]) {
  const f = fragment(p, ids);
  removeClips(p, ids);
  const c = clip("Compound clip", f.start, f.duration);
  c.compound = { tracks: f.tracks, transitions: f.transitions };
  let dest = p.tracks.find(
    (t) => t.id === f.tracks.filter((t) => t.kind === "visual").at(-1)?.id,
  );
  if (
    !dest ||
    dest.clips.some(
      (x) => x.start < c.start + c.duration && x.start + x.duration > c.start,
    )
  ) {
    dest = track("visual");
    p.tracks.push(dest);
  }
  place(dest, c);
  return c.id;
}
function sliced(p: Project, c: Clip) {
  const q = {
    ...p,
    tracks: clone(c.compound!.tracks),
    transitions: clone(c.compound!.transitions),
  };
  const start = Math.round(c.sourceIn * p.fps),
    stop = start + c.duration;
  const links = new Map<string, string | null>();
  for (const t of q.tracks) {
    t.clips = t.clips.filter(
      (k) => k.start < stop && k.start + k.duration > start,
    );
    for (const k of t.clips) {
      links.set(k.id, k.link);
      k.link = null;
    }
  }
  for (const t of q.tracks) {
    const lock = t.locked;
    t.locked = false;
    for (const k of t.clips) {
      if (k.start < start) trim(q, k.id, "in", start);
      if (k.start + k.duration > stop) trim(q, k.id, "out", stop);
    }
    t.locked = lock;
  }
  for (const t of q.tracks)
    for (const k of t.clips) {
      k.start -= start;
      k.link = links.get(k.id) || null;
    }
  clean(q);
  return q;
}
export function expand(p: Project, id: string) {
  const h = locate(p, id);
  if (!h?.c.compound || h.t.locked) throw Error("Select an unlocked compound");
  const c = h.c,
    q = sliced(p, c);
  removeClips(p, [id]);
  return paste(
    p,
    {
      start: 0,
      duration: c.duration,
      tracks: q.tracks,
      transitions: q.transitions,
    },
    c.start,
  );
}
const cache = new WeakMap<Project, Project>();
export function playable(p: Project): Project {
  if (!p.tracks.some((t) => t.clips.some((c) => c.compound))) return p;
  const cached = cache.get(p);
  if (cached) return cached;
  const result = { ...p, tracks: [] as Track[], transitions: [] as Join[] };
  const reserved = new Set([
    ...p.assets.map((a) => a.id),
    ...p.markers.map((m) => m.id),
    ...p.transitions.map((j) => j.id),
    ...p.tracks.flatMap((t) => [
      t.id,
      ...t.clips.flatMap((c) => [c.id, ...c.markers.map((m) => m.id)]),
    ]),
  ]);
  let serial = 0;
  const next = () => {
    let id;
    do {
      id = "nested-" + serial++;
    } while (reserved.has(id));
    return id;
  };
  for (const t of p.tracks) {
    const clips = t.clips.filter((c) => !c.compound);
    result.tracks.push({ ...t, clips });
    for (const j of p.transitions)
      if (
        clips.some((c) => c.id === j.left) &&
        clips.some((c) => c.id === j.right)
      )
        result.transitions.push(j);
    for (const wrap of t.clips.filter((c) => c.compound)) {
      // A disabled timing placeholder preserves blank tails after trimming or muting a group.
      clips.push({
        ...wrap,
        assetId: null,
        text: "",
        compound: undefined,
        disabled: true,
      });
      if (wrap.disabled || t.muted) continue;
      const nested = playable(sliced(p, wrap));
      const remap = new Map<string, string>();
      for (const child of nested.tracks) {
        if (!child.clips.length) continue;
        result.tracks.push({
          ...child,
          id: next(),
          clips: child.clips.map((c) => {
            const id = next();
            remap.set(c.id, id);
            return {
              ...c,
              id,
              link: null,
              markers: c.markers.map((m) => ({ ...m, id: next() })),
              start: wrap.start + c.start,
            };
          }),
        });
      }
      result.transitions.push(
        ...nested.transitions.map((j) => ({
          ...j,
          id: next(),
          left: remap.get(j.left)!,
          right: remap.get(j.right)!,
        })),
      );
    }
  }
  cache.set(p, result);
  return result;
}
export function conform(p: Project, rate: number) {
  if (!Number.isFinite(rate) || rate < 1 || rate > 240)
    throw Error("Choose 1 through 240 fps");
  if (rate === p.fps) return;
  const old = p.fps,
    f = (n: number) => Math.round((n * rate) / old);
  const rescale = (tracks: Track[], joins: Join[]) => {
    for (const t of tracks)
      for (const c of t.clips) {
        const start = f(c.start),
          len = Math.max(1, f(c.start + c.duration) - start);
        if (c.compound) rescale(c.compound.tracks, c.compound.transitions);
        c.start = start;
        c.duration = len;
        const a = p.assets.find((a) => a.id === c.assetId);
        if (a && a.kind !== "image")
          c.duration = Math.min(
            len,
            Math.max(
              1,
              Math.floor(
                ((a.durationSec - c.sourceIn) * rate) / c.speed + 0.00001,
              ),
            ),
          );
        const count = c.duration;
        remapMotion(c, (n) => Math.min(count - 1, f(n)));
        c.keys = [
          ...new Map(
            c.keys.map((k) => [
              Math.min(count - 1, f(k.frame)),
              { ...k, frame: Math.min(count - 1, f(k.frame)) },
            ]),
          ).values(),
        ];
        c.markers.forEach((m) => (m.frame = Math.min(count - 1, f(m.frame))));
        c.fadeIn = Math.min(count, f(c.fadeIn));
        c.fadeOut = Math.min(count, f(c.fadeOut));
      }
    joins.forEach((j) => (j.duration = Math.max(2, f(j.duration))));
  };
  rescale(p.tracks, p.transitions);
  for (const s of p.sequences ?? []) {
    rescale(s.tracks, s.transitions);
    s.markers.forEach((m) => (m.frame = f(m.frame)));
  }
  p.markers.forEach((m) => (m.frame = f(m.frame)));
  p.fps = rate;
  clean(p);
}

// Keep the parent visual layer intact for Rust pre-composition. Audio clips
// are already windowed and remapped by playable, including linked trims.
export function renderProject(p: Project): Project {
  const flat = playable(p);
  if (flat === p) return p;
  const tracks = [
    ...p.tracks.filter((t) => t.kind === "visual"),
    ...flat.tracks.filter((t) => t.kind === "audio"),
  ];
  const ids = new Set(tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const joins = [...p.transitions, ...flat.transitions];
  const transitions = joins.filter(
    (j, i) =>
      ids.has(j.left) &&
      ids.has(j.right) &&
      joins.findIndex((v) => v.id === j.id) === i,
  );
  return { ...p, tracks, transitions };
}
