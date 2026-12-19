import {
  clip,
  track,
  uid,
  type BeatMark,
  type Clip,
  type Asset,
  type Project,
  type PlaceholderMeta,
} from "./model";
export type Plan = {
  version: number;
  fps: number;
  slots: {
    start: number;
    duration: number;
    placeholder: PlaceholderMeta;
    transition: "whip" | "fade" | "flash" | "";
    marks: BeatMark[];
    ramp: number;
  }[];
};
export function buildTemplate(p: Project, plan: Plan, offset: number) {
  if (
    plan.version !== 1 ||
    !Number.isFinite(plan.fps) ||
    plan.fps < 1 ||
    plan.fps > 240 ||
    !Array.isArray(plan.slots) ||
    plan.slots.length < 1 ||
    plan.slots.length > 4096 ||
    p.tracks.length >= 64
  )
    throw Error("Unsupported template or too many tracks");
  const t = track("visual"),
    rate = p.fps / plan.fps;
  let at = 0;
  for (const [i, slot] of plan.slots.entries()) {
    const { start, duration, placeholder: h, ramp, marks } = slot;
    if (
      start !== at ||
      !Number.isSafeInteger(duration) ||
      duration <= 0 ||
      start + duration > plan.fps * 86400 ||
      !Number.isFinite(ramp) ||
      Math.abs(ramp) > 0.71 ||
      h.index !== i + 1 ||
      !Number.isFinite(h.energy) ||
      h.energy < 0 ||
      h.energy > 1 ||
      ![h.label, h.motion, h.framing].every(
        (s) => typeof s === "string" && s.length <= 40,
      ) ||
      !h.label.trim() ||
      !["", "whip", "fade", "flash"].includes(slot.transition) ||
      !Array.isArray(marks)
    )
      throw Error("Invalid shot in template");
    at += duration;
    const f = Math.round(start * rate),
      n = Math.round(at * rate) - f;
    if (n < 1) throw Error("The project frame rate is too low for these cuts");
    const c = clip(
      "#" + (i + 1) + " · " + (n / p.fps).toFixed(2) + "s · " + h.label,
      offset + f,
      n,
    );
    c.placeholder = { ...h };
    const curves: NonNullable<Clip["curves"]> = {};
    const pair = (a: number, b: number) => [
      { frame: 0, value: a, mode: "Linear" as const },
      { frame: n - 1, value: b, mode: "Linear" as const },
    ];
    if (n > 1) {
      const k = Math.max(0.03, h.energy * 0.22);
      if (h.motion === "left" || h.motion === "right") {
        const dx = ((h.motion === "left" ? 1 : -1) * k) / 2;
        curves.x = pair(0.5 + dx, 0.5 - dx);
        c.scale = 1 + k;
      } else if (h.motion === "zoom-in" || h.motion === "zoom-out")
        curves.scale = h.motion === "zoom-in" ? pair(1, 1 + k) : pair(1 + k, 1);
      if (Math.abs(ramp) > 0.08) curves.speed = pair(1 - ramp, 1 + ramp);
    }
    c.curves = curves;
    const hits = new Map<number, BeatMark>();
    for (const m of marks) {
      if (
        !Number.isSafeInteger(m.frame) ||
        m.frame < 0 ||
        m.frame >= duration ||
        !["kick", "snare", "hat", "accent"].includes(m.kind) ||
        !Number.isFinite(m.strength) ||
        m.strength < 0 ||
        m.strength > 1
      )
        throw Error("Invalid beat in template");
      const frame = Math.min(n - 1, Math.round(m.frame * rate));
      hits.set(frame, { frame, kind: m.kind, strength: m.strength });
    }
    c.beatMarks = [...hits.values()].sort((a, b) => a.frame - b.frame);
    c.beats = c.beatMarks.map((m) => m.frame);
    const left = t.clips.at(-1),
      kind = plan.slots[i - 1]?.transition;
    if (left && kind && Math.min(n, left.duration) >= 2)
      p.transitions.push({
        id: uid(),
        left: left.id,
        right: c.id,
        kind,
        duration: Math.min(
          kind === "flash" ? 3 : 6,
          n,
          left.duration,
          Math.floor(p.fps) * 2,
        ),
      });
    t.clips.push(c);
  }
  p.tracks.push(t);
  return t.clips[0].id;
}
export function replaceSlot(c: Clip, a: Asset, fps: number) {
  if (!c.placeholder || a.kind === "audio")
    throw Error("Drop a video or still onto a template slot");
  const speed =
    a.kind === "image" ? 1 : Math.min(1, (a.durationSec * fps) / c.duration);
  if (speed < 0.05) throw Error("This video is too short for the slot");
  c.speed = speed;
  c.sourceIn =
    a.kind === "image"
      ? 0
      : Math.max(0, (a.durationSec - (c.duration * speed) / fps) / 2);
  c.assetId = a.id;
  c.name = a.name;
  delete c.placeholder;
}
