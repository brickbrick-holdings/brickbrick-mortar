import { openNest, closeNest } from "./session";
import { Cursor, TimecodeReadout } from "./Readouts";
import { useLayoutEffect as layoutEffect } from "react";
import { CacheLine } from "./Preview";
import { historyStep } from "./session";
import { items, moveSelection, expand, removeClips } from "./edits";
import { selectedIds } from "./session";
import { useEffect, useRef, useState } from "react";
import {
  MousePointer2,
  Scissors,
  Flag,
  Magnet,
  Undo2,
  Redo2,
  Plus,
  Lock,
  Unlock,
  Trash2,
} from "lucide-react";
import { useStore } from "zustand";
import {
  addMarker,
  adjustment,
  dbAt,
  fadeLevel,
  boundTrim,
  end,
  erase,
  insert,
  locate,
  move,
  seam,
  split,
  time,
  track,
  transitions,
  trim,
  type Asset,
  type Clip,
  type Effect,
  type Track,
} from "./model";
import { edit, error, seek, ui, useProject, useUI } from "./session";
export function dropPosition(x: number, y: number) {
  const lane = document
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>("[data-lane]");
  if (!lane) return;
  return {
    id: lane.dataset.lane!,
    frame: Math.max(
      0,
      Math.round(
        (x - lane.getBoundingClientRect().left) / Number(lane.dataset.ppf),
      ),
    ),
  };
}
export function libraryPointer(
  e: React.PointerEvent<HTMLElement>,
  asset: string,
  fx: Effect | "",
) {
  if (e.button !== 0) return;
  const el = e.currentTarget,
    x = e.clientX,
    y = e.clientY;
  el.setPointerCapture(e.pointerId);
  const move = (p: PointerEvent) => {
    if (Math.hypot(p.clientX - x, p.clientY - y) > 5)
      el.classList.add("dragging");
  };
  const clear = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", clear);
    el.classList.remove("dragging");
  };
  const up = (p: PointerEvent) => {
    clear();
    if (Math.hypot(p.clientX - x, p.clientY - y) < 5) return;
    el.addEventListener(
      "click",
      (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      },
      { capture: true, once: true },
    );
    const at = dropPosition(p.clientX, p.clientY);
    if (at)
      window.dispatchEvent(
        new CustomEvent("mortar-library-drop", {
          detail: { ...at, asset, fx },
        }),
      );
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", clear);
}
function heightDB(db: number) {
  return Math.max(
    0.03,
    Math.min(0.97, db >= 0 ? (24 - db) / 96 : 0.25 + (-db / 60) * 0.72),
  );
}
function Wave({
  a,
  c,
  width,
  fps,
}: {
  a: Asset;
  c: Clip;
  width: number;
  fps: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current!,
      h = Math.max(
        64,
        Math.round(el.getBoundingClientRect().height * devicePixelRatio),
      ),
      w = Math.max(1, Math.min(4096, Math.ceil(width * devicePixelRatio)));
    el.width = w;
    el.height = h;
    const ctx = el.getContext("2d")!,
      colors = getComputedStyle(el);
    const peakInk = colors.getPropertyValue("--waveform-peak"),
      rmsInk = colors.getPropertyValue("--waveform-rms");
    for (let i = 0; i < w; i++) {
      const lo =
          ((c.sourceIn + ((i / w) * c.duration * c.speed) / fps) /
            a.durationSec) *
          a.peaks.length,
        hi =
          ((c.sourceIn + (((i + 1) / w) * c.duration * c.speed) / fps) /
            a.durationSec) *
          a.peaks.length;
      let peak = 0,
        rms = 0;
      for (
        let j = Math.floor(lo);
        j < Math.max(Math.ceil(hi), Math.floor(lo) + 1);
        j++
      ) {
        peak = Math.max(peak, a.peaks[j] || 0);
        rms = Math.max(rms, a.rms[j] || 0);
      }
      for (const [level, col] of [
        [peak, rmsInk],
        [rms, peakInk],
      ] as const) {
        const d = Math.max(0.3, Math.sqrt(Math.min(1, level)) * h * 0.48);
        ctx.fillStyle = col;
        ctx.fillRect(c.reverse ? w - 1 - i : i, h / 2 - d, 1, d * 2);
      }
    }
  }, [a, c.sourceIn, c.duration, c.speed, c.reverse, width, fps]);
  return (
    <canvas
      className="waveform"
      ref={ref}
      aria-label={"Waveform for " + c.name}
    />
  );
}
export function removeSelected() {
  const s = useUI.getState();
  if (s.marker)
    edit((p) => {
      p.markers = p.markers.filter((m) => m.id !== s.marker);
      for (const t of p.tracks)
        for (const c of t.clips)
          c.markers = c.markers.filter((m) => m.id !== s.marker);
    });
  else if (s.join)
    edit((p) => {
      p.transitions = p.transitions.filter((j) => j.id !== s.join);
    });
  else if (s.selected) edit((p) => removeClips(p, selectedIds(), s.ripple));
  ui({ selected: "", marker: "", join: "" });
}
function freshMarker(onClip: boolean) {
  const s = useUI.getState();
  let id = "";
  if (
    edit((p) => {
      id = addMarker(p, onClip ? s.selected : null, s.frame).id;
    })
  )
    ui({ marker: id, join: "" });
}
export const markHere = () => freshMarker(true);
type PointerMode =
  | "move"
  | "in"
  | "out"
  | "gain"
  | "key"
  | "fadeIn"
  | "fadeOut"
  | "join";
type Drag = {
  mode: PointerMode;
  id: string;
  owner: string;
  x: number;
  y: number;
  base: number;
  key: number;
  start: number;
  duration: number;
  db: number;
  label: string;
  dest: string;
};
export function Timeline() {
  const p = useProject((s) => s.project),
    s = useUI(),
    { pastStates, futureStates } = useStore(useProject.temporal),
    scroller = useRef<HTMLDivElement>(null),
    [view, W] = useState(1000),
    [ghost, G] = useState<Drag | null>(null),
    drag = useRef<Drag | null>(null),
    [hover, H] = useState<{ id: string; f: number } | null>(null);
  const [box, setBox] = useState<{
    x: number;
    y: number;
    right: number;
    bottom: number;
  } | null>(null);
  const origin = useRef<{ x: number; y: number; ids: string[] } | null>(null);
  const seekFrame = useRef(0),
    seekAnimation = useRef(0);
  function scrub(frame: number) {
    seekFrame.current = frame;
    if (!seekAnimation.current)
      seekAnimation.current = requestAnimationFrame(() => {
        seekAnimation.current = 0;
        seek(seekFrame.current);
      });
  }
  useEffect(() => () => cancelAnimationFrame(seekAnimation.current), []);
  function marquee(e: React.PointerEvent) {
    const o = origin.current;
    if (!o) return;
    if (Math.abs(o.x - e.clientX) + Math.abs(o.y - e.clientY) < 4) return;
    const b = {
      x: Math.min(o.x, e.clientX),
      y: Math.min(o.y, e.clientY),
      right: Math.max(o.x, e.clientX),
      bottom: Math.max(o.y, e.clientY),
    };
    setBox(b);
    const ids = new Set(o.ids);
    for (const el of scroller.current!.querySelectorAll<HTMLElement>(
      "[data-clip-id]",
    )) {
      const r = el.getBoundingClientRect();
      if (
        r.right > b.x &&
        r.left < b.right &&
        r.bottom > b.y &&
        r.top < b.bottom
      )
        ids.add(el.dataset.clipId!);
    }
    ui({
      selected: [...ids].at(-1) || "",
      multi: [...ids],
      marker: "",
      join: "",
    });
  }
  const [offset, scrollToX] = useState(0);
  const anchor = useRef<{ at: number; x: number } | null>(null);
  const gutter = 144,
    total = Math.max(p.fps * 12, end(p) + p.fps * 2),
    ppf = Math.max(0.04, ((view - gutter - 5) / total) * s.zoom),
    width = Math.max(view - gutter - 5, total * ppf);
  layoutEffect(() => {
    if (anchor.current && scroller.current) {
      scroller.current.scrollLeft = anchor.current.at * ppf - anchor.current.x;
      scrollToX(scroller.current.scrollLeft);
      anchor.current = null;
    }
  }, [ppf]);
  const visual = p.tracks.filter((t) => t.kind === "visual"),
    audio = p.tracks.filter((t) => t.kind === "audio");
  useEffect(() => {
    const el = scroller.current!;
    const ro = new ResizeObserver(() => W(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = scroller.current!;
    const wheel = (e: WheelEvent) => {
      if (!e.altKey && !e.ctrlKey && !e.shiftKey) return;
      e.preventDefault();
      if (e.altKey) {
        const x = e.clientX - el.getBoundingClientRect().left - gutter,
          old = s.zoom,
          next = Math.max(1, Math.min(64, old * Math.exp(-e.deltaY * 0.0025))),
          content = el.scrollLeft + x;
        if (next !== old) anchor.current = { at: content / ppf, x };
        ui({ zoom: next });
      } else if (e.ctrlKey) el.scrollLeft += e.deltaY || e.deltaX;
      else
        ui({
          row: Math.max(36, Math.min(110, s.row - (e.deltaY > 0 ? 4 : -4))),
        });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [s.zoom, s.row]);
  const beatFrames = [
    ...new Set(
      p.tracks.flatMap((t) =>
        t.clips.flatMap((c) => (c.beats || []).map((b) => c.start + b)),
      ),
    ),
  ].sort((a, b) => a - b);
  function snap(n: number, id?: string) {
    n = Math.max(0, Math.round(n));
    if (!s.snap) return n;
    let best = n,
      dist = 7 / ppf;
    for (const v of [
      ...beatFrames,
      s.frame,
      ...p.markers.map((m) => m.frame),
      ...p.tracks.flatMap((t) =>
        t.clips
          .filter(
            (c) =>
              (!id || !selectedIds().includes(c.id)) &&
              c.id !== id &&
              (!id || !c.link || c.link !== locate(p, id)?.c.link),
          )
          .flatMap((c) => [c.start, c.start + c.duration]),
      ),
    ])
      if (Math.abs(n - v) < dist) {
        dist = Math.abs(n - v);
        best = v;
      }
    return best;
  }
  function begin(
    e: React.PointerEvent<HTMLElement>,
    mode: PointerMode,
    c: Clip,
    t: Track,
    key = -1,
    joinId = "",
  ) {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (mode === "move" && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      const ids = selectedIds();
      const next = ids.includes(c.id)
        ? ids.filter((id) => id !== c.id)
        : [...ids, c.id];
      ui({
        selected: next.at(-1) || "",
        multi: next,
        panel: "Clip",
        marker: "",
        join: "",
      });
      return;
    }
    if (t.locked) {
      error("Unlock this track first");
      return;
    }
    const lane = e.currentTarget.closest<HTMLElement>("[data-lane]")!;
    const f = Math.floor((e.clientX - lane.getBoundingClientRect().left) / ppf);
    if (mode === "move" && s.tool === "razor") {
      edit((p) => split(p, c.id, snap(f, c.id)));
      return;
    }
    if (mode === "gain" && (e.ctrlKey || e.metaKey)) {
      const at = Math.max(0, Math.min(c.duration - 1, snap(f, c.id) - c.start));
      edit((p) => {
        const target = locate(p, c.id)!.c;
        if (!target.keys.some((k) => k.frame === at))
          target.keys.push({ frame: at, db: dbAt(target, at) });
        target.keys.sort((a, b) => a.frame - b.frame);
      });
      return;
    }
    ui({
      selected: c.id,
      multi:
        mode === "move" && selectedIds().includes(c.id) ? selectedIds() : [],
      marker: "",
      join: joinId,
      playing: false,
      ...(mode === "move" ? { panel: "Clip" } : {}),
    });
    const d: Drag = {
      mode,
      id: joinId || c.id,
      owner: t.id,
      x: e.clientX,
      y: e.clientY,
      base:
        mode === "join"
          ? p.transitions.find((j) => j.id === joinId)!.duration
          : mode === "fadeIn"
            ? c.fadeIn
            : mode === "fadeOut"
              ? c.fadeOut
              : mode === "key"
                ? c.keys[key].frame
                : mode === "out"
                  ? c.start + c.duration
                  : c.start,
      key,
      start: c.start,
      duration: c.duration,
      db: mode === "key" ? c.keys[key].db : c.gainDb,
      label: "",
      dest: t.id,
    };
    drag.current = d;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function update(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const delta = Math.round((e.clientX - d.x) / ppf),
      hit = dropPosition(e.clientX, e.clientY),
      c = locate(
        p,
        d.mode === "join"
          ? p.transitions.find((t) => t.id === d.id)!.left
          : d.id,
      )!.c;
    const val = { ...d };
    if (d.mode === "move") {
      const group = items(p, selectedIds(), true),
        lo = Math.min(...group.map((g) => g.c.start)),
        hi = Math.max(...group.map((g) => g.c.start + g.c.duration));
      const raw = Math.max(-lo, delta),
        left = snap(lo + raw, c.id) - lo,
        right = snap(hi + raw, c.id) - hi;
      val.start =
        d.base +
        Math.max(
          -lo,
          left !== raw &&
            (right === raw || Math.abs(left - raw) <= Math.abs(right - raw))
            ? left
            : right,
        );
      val.dest = hit?.id || d.owner;
      val.label = time(val.start, p.fps);
    } else if (d.mode === "in" || d.mode === "out") {
      const at = boundTrim(p, c.id, d.mode, snap(d.base + delta, c.id));
      val.start = d.mode === "in" ? at : c.start;
      val.duration = d.mode === "in" ? c.start + c.duration - at : at - c.start;
      val.label = time(at, p.fps);
    } else if (d.mode === "gain" || d.mode === "key") {
      val.start = Math.max(
        0,
        Math.min(
          c.duration - 1,
          snap(c.start + d.base + delta, c.id) - c.start,
        ),
      );
      val.db = Math.max(
        -60,
        Math.min(
          d.mode === "key" ? 12 : 24,
          Math.round(
            (d.db + ((d.y - e.clientY) * (d.db > 0 ? 48 : 80)) / s.row) * 10,
          ) / 10,
        ),
      );
      val.label = val.db + " dB";
    } else {
      val.duration = Math.max(
        d.mode === "join" ? 2 : 0,
        Math.min(
          d.mode === "join" ? p.fps * 2 : c.duration,
          d.base +
            (d.mode === "fadeOut"
              ? -delta
              : d.mode === "join"
                ? delta * (d.key === 0 ? -2 : 2)
                : delta),
        ),
      );
      val.label =
        (d.mode === "fadeIn"
          ? "Fade in: "
          : d.mode === "fadeOut"
            ? "Fade out: "
            : "") +
        (val.duration / p.fps).toFixed(2) +
        " s";
    }
    G(val);
    return val;
  }
  function finish(e: React.PointerEvent) {
    const d = drag.current,
      v = update(e);
    drag.current = null;
    G(null);
    if (!d || !v || Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) < 2)
      return;
    edit((p) => {
      const c = locate(p, d.id)?.c;
      if (d.mode === "join") {
        const j = p.transitions.find((j) => j.id === d.id)!;
        j.duration = Math.min(
          v.duration,
          locate(p, j.left)!.c.duration,
          locate(p, j.right)!.c.duration,
        );
        return;
      }
      if (!c) return;
      switch (d.mode) {
        case "move": {
          let dest = v.dest;
          if (dest === "new") {
            if (locate(p, c.id)!.t.kind !== "visual")
              throw Error("Add audio below the divider");
            const t = track("visual");
            p.tracks.push(t);
            dest = t.id;
          }
          moveSelection(p, selectedIds(), c.id, dest, v.start);
          break;
        }
        case "in":
        case "out":
          trim(
            p,
            c.id,
            d.mode,
            d.mode === "in" ? v.start : v.start + v.duration,
            s.ripple,
          );
          break;
        case "gain":
          c.gainDb = v.db;
          break;
        case "key": {
          const k = c.keys[d.key];
          k.db = v.db;
          k.frame = Math.max(
            (c.keys[d.key - 1]?.frame ?? -1) + 1,
            Math.min((c.keys[d.key + 1]?.frame ?? c.duration) - 1, v.start),
          );
          break;
        }
        case "fadeIn":
        case "fadeOut":
          c[d.mode] = v.duration;
          break;
      }
    });
  }
  useEffect(() => {
    const handler = (e: Event) => {
      const { id, frame, asset, fx } = (e as CustomEvent).detail;
      applyDrop(id, { frame }, asset, fx);
    };
    window.addEventListener("mortar-library-drop", handler);
    return () => window.removeEventListener("mortar-library-drop", handler);
  });
  function drop(e: React.DragEvent, tid: string) {
    e.preventDefault();
    const pos = dropPosition(e.clientX, e.clientY);
    if (pos)
      applyDrop(
        tid,
        pos,
        e.dataTransfer.getData("mortar/asset"),
        e.dataTransfer.getData("mortar/transition") as Effect,
      );
  }
  function applyDrop(
    tid: string,
    pos: { frame: number },
    asset: string,
    fx: Effect | "",
  ) {
    H(null);
    edit((p) => {
      let t = p.tracks.find((t) => t.id === tid);
      if (asset) {
        if (tid === "new") {
          t = track("visual");
          p.tracks.push(t);
        }
        if (asset === "adjustment-layer" && t) {
          const c = adjustment(p, snap(pos.frame), t.id);
          ui({ selected: c.id, panel: "Clip" });
          return;
        }
        const a = p.assets.find((a) => a.id === asset);
        if (t && a) insert(p, a, snap(pos.frame), t.id);
      } else if (fx && t) {
        const sorted = [...t.clips].sort((a, b) => a.start - b.start);
        const pairs = sorted
          .slice(1)
          .map((r, i) => ({ l: sorted[i], r }))
          .filter(({ l, r }) => l.start + l.duration === r.start)
          .sort(
            (a, b) =>
              Math.abs(a.r.start - pos.frame) - Math.abs(b.r.start - pos.frame),
          );
        const pair = pairs[0];
        if (!pair || Math.abs(pair.r.start - pos.frame) * ppf > 24)
          throw Error("Drop on the seam between adjacent clips");
        seam(p, pair.l.id, pair.r.id, fx, p.fps);
      }
    });
  }
  const markerButton = (
    m: { id: string; frame: number; label: string; color: string },
    left: number,
    owner = "",
  ) => (
    <button
      key={m.id}
      className="pin"
      style={{ left, background: m.color }}
      title={m.label}
      aria-label={"Edit marker " + m.label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        ui({ marker: m.id, join: "", selected: owner });
        seek(m.frame + (owner ? locate(p, owner)!.c.start : 0));
      }}
    />
  );
  const movingIds = new Set(
    ghost?.mode === "move"
      ? items(p, selectedIds(), true).map((h) => h.c.id)
      : [],
  );
  function trackMenu(e: React.MouseEvent, id: string) {
    e.preventDefault();
    window.dispatchEvent(
      new CustomEvent("clip-menu", {
        detail: { x: e.clientX, y: e.clientY, track: id },
      }),
    );
  }
  function row(t: Track, n: number) {
    const sound = t.kind === "audio";
    return (
      <div className="nle-row" style={{ height: s.row }} key={t.id}>
        <div className="track-head" onContextMenu={(e) => trackMenu(e, t.id)}>
          <b>
            {sound ? "A" : "V"}
            {n}
          </b>
          {n === 1 ? (
            <button
              className="track-add"
              aria-label={sound ? "Add audio track" : "Add visual track"}
              title={sound ? "Add audio track" : "Add visual track"}
              onClick={() =>
                edit((p) => {
                  p.tracks.push(track(t.kind));
                })
              }
            >
              <Plus />
            </button>
          ) : (
            <span aria-hidden="true" className="track-add-space" />
          )}
          <button
            title="Mute track"
            aria-pressed={t.muted}
            onClick={() =>
              edit((p) => {
                p.tracks.find((v) => v.id === t.id)!.muted = !t.muted;
              })
            }
          >
            M
          </button>
          {sound && (
            <button
              title="Solo track"
              aria-pressed={t.solo}
              onClick={() =>
                edit((p) => {
                  p.tracks.find((v) => v.id === t.id)!.solo = !t.solo;
                })
              }
            >
              S
            </button>
          )}
          <button
            title="Lock track"
            aria-pressed={t.locked}
            onClick={() =>
              edit((p) => {
                p.tracks.find((v) => v.id === t.id)!.locked = !t.locked;
              })
            }
          >
            {t.locked ? <Lock /> : <Unlock />}
          </button>
          <button
            title="Remove empty track"
            disabled={!!t.clips.length || (sound ? audio : visual).length === 1}
            onClick={() =>
              edit((p) => {
                p.tracks = p.tracks.filter((v) => v.id !== t.id);
              })
            }
          >
            −
          </button>
        </div>
        <div
          className="nle-lane"
          data-lane={t.id}
          onContextMenu={(e) => {
            if (e.target === e.currentTarget) trackMenu(e, t.id);
          }}
          data-ppf={ppf}
          onDragOver={(e) => {
            e.preventDefault();
            const d = dropPosition(e.clientX, e.clientY);
            if (d) H({ id: t.id, f: snap(d.frame) });
          }}
          onDragLeave={() => H(null)}
          onDrop={(e) => drop(e, t.id)}
          onPointerUp={() => {
            origin.current = null;
            setBox(null);
          }}
          onPointerCancel={() => {
            origin.current = null;
            setBox(null);
          }}
          onPointerMove={(e) => {
            if (origin.current) {
              marquee(e);
              return;
            }
            if (s.tool === "razor" && !drag.current) {
              const el = e.currentTarget;
              H({
                id: t.id,
                f: Math.floor(
                  (e.clientX - el.getBoundingClientRect().left) / ppf,
                ),
              });
            }
          }}
          onPointerDown={(e) => {
            if (e.button === 0 && e.target === e.currentTarget) {
              const ids = e.shiftKey || e.ctrlKey ? selectedIds() : [];
              origin.current = { x: e.clientX, y: e.clientY, ids };
              e.currentTarget.setPointerCapture(e.pointerId);
              scrub(
                (e.clientX - e.currentTarget.getBoundingClientRect().left) /
                  ppf,
              );
              ui({
                selected: ids.at(-1) || "",
                multi: ids,
                marker: "",
                join: "",
                playing: false,
              });
            }
          }}
        >
          {t.clips.map((c) => {
            if (
              view > 0 &&
              c.id !== s.selected &&
              ((c.start + c.duration) * ppf < offset - 200 ||
                c.start * ppf > offset + view + 200)
            )
              return null;
            const a = p.assets.find((a) => a.id === c.assetId),
              own = ghost?.id === c.id ? ghost : null,
              show =
                own && ["move", "in", "out"].includes(own.mode)
                  ? own
                  : ghost && movingIds.has(c.id)
                    ? { ...c, start: c.start + ghost.start - ghost.base }
                    : c,
              w = Math.max(3, show.duration * ppf);
            const displayGain = own?.mode === "gain" ? own.db : c.gainDb;
            const fadeIn = own?.mode === "fadeIn" ? own.duration : c.fadeIn,
              fadeOut = own?.mode === "fadeOut" ? own.duration : c.fadeOut;
            const gainPts = [
              { frame: 0, db: dbAt(c, 0) },
              ...c.keys,
              { frame: c.duration, db: dbAt(c, c.duration) },
            ];
            return (
              <div
                role="button"
                tabIndex={0}
                data-clip-id={c.id}
                aria-label={"Select clip " + (c.text ?? c.name)}
                key={c.id}
                className={
                  "nle-clip " +
                  (sound ? "sound" : c.text ? "titleclip" : "picture") +
                  (s.selected === c.id || s.multi.includes(c.id)
                    ? " selected"
                    : "") +
                  (c.disabled ? " disabled-clip" : "")
                }
                style={{ left: show.start * ppf, width: w }}
                onPointerDown={(e) => begin(e, "move", c, t)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (!selectedIds().includes(c.id))
                    ui({ selected: c.id, panel: "Clip", marker: "", join: "" });
                  window.dispatchEvent(
                    new CustomEvent("clip-menu", {
                      detail: { x: e.clientX, y: e.clientY },
                    }),
                  );
                }}
                onDoubleClick={() => {
                  if (c.compound) void openNest(c.id);
                }}
                onPointerMove={update}
                onPointerUp={finish}
                onPointerCancel={() => {
                  drag.current = null;
                  G(null);
                }}
              >
                {sound && a ? (
                  <Wave a={a} c={c} width={w} fps={p.fps} />
                ) : a && s.paths[a.id]?.thumb ? (
                  <span
                    className="thumbstrip"
                    style={{
                      backgroundImage:
                        "url(" + JSON.stringify(s.paths[a.id].thumb) + ")",
                    }}
                  />
                ) : null}
                <span className="nle-name">{c.text ?? c.name}</span>
                {sound && (
                  <>
                    <svg
                      className="rubber"
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                    >
                      <path
                        d={[false, true]
                          .map((out) => {
                            const points = Array.from(
                              { length: 25 },
                              (_, i) => {
                                const t = i / 24,
                                  x =
                                    (t * 100 * (out ? fadeOut : fadeIn)) /
                                    c.duration;
                                return (
                                  (out ? 100 - x : x) +
                                  " " +
                                  (100 - 100 * fadeLevel(t, c.fadeCurve))
                                );
                              },
                            );
                            return (
                              "M" +
                              (out ? 100 : 0) +
                              " 0 L" +
                              points.join(" L") +
                              " Z"
                            );
                          })
                          .join(" ")}
                        fill="#101d18"
                        fillOpacity=".5"
                        stroke="#cfdfcf"
                        strokeOpacity=".6"
                        strokeWidth=".7"
                        vectorEffect="non-scaling-stroke"
                      />
                      <polyline
                        points={gainPts
                          .map(
                            (k) =>
                              (100 *
                                (own?.mode === "key" && c.keys[own.key] === k
                                  ? own.start
                                  : k.frame)) /
                                c.duration +
                              "," +
                              100 *
                                heightDB(
                                  displayGain +
                                    (own?.mode === "key" &&
                                    c.keys[own.key] === k
                                      ? own.db
                                      : k.db),
                                ),
                          )
                          .join(" ")}
                        fill="none"
                        className="gain-line"
                        stroke="#fff7ed"
                        strokeWidth="2"
                        vectorEffect="non-scaling-stroke"
                      />
                      <polyline
                        aria-label="Volume line"
                        points={gainPts
                          .map(
                            (k) =>
                              (100 *
                                (own?.mode === "key" && c.keys[own.key] === k
                                  ? own.start
                                  : k.frame)) /
                                c.duration +
                              "," +
                              100 *
                                heightDB(
                                  displayGain +
                                    (own?.mode === "key" &&
                                    c.keys[own.key] === k
                                      ? own.db
                                      : k.db),
                                ),
                          )
                          .join(" ")}
                        fill="none"
                        stroke="transparent"
                        strokeWidth="10"
                        vectorEffect="non-scaling-stroke"
                        style={{ pointerEvents: "stroke", cursor: "ns-resize" }}
                        onPointerDown={(e) =>
                          begin(
                            e as unknown as React.PointerEvent<HTMLElement>,
                            "gain",
                            c,
                            t,
                          )
                        }
                      />
                    </svg>
                    {c.keys.map((k, i) => (
                      <i
                        className="gain-key"
                        role="button"
                        aria-label={"Gain keyframe " + (i + 1)}
                        key={i}
                        style={{
                          left:
                            (own?.mode === "key" && own.key === i
                              ? own.start
                              : k.frame) * ppf,
                          top:
                            heightDB(
                              c.gainDb +
                                (own?.mode === "key" && own.key === i
                                  ? own.db
                                  : k.db),
                            ) *
                              100 +
                            "%",
                        }}
                        onPointerDown={(e) => begin(e, "key", c, t, i)}
                      />
                    ))}
                  </>
                )}
                {(["fadeIn", "fadeOut"] as const).map((edge) => (
                  <i
                    key={edge}
                    title={
                      (sound ? "Audio" : "Video") +
                      (edge === "fadeIn" ? " fade in" : " fade out")
                    }
                    className="fade-handle"
                    style={
                      edge === "fadeIn"
                        ? { left: Math.max(3, fadeIn * ppf) }
                        : { right: Math.max(3, fadeOut * ppf) }
                    }
                    onPointerDown={(e) => begin(e, edge, c, t)}
                  />
                ))}
                {(c.beats || []).map((f) => (
                  <i
                    aria-hidden="true"
                    key={f}
                    className="beat-tick"
                    style={{ left: f * ppf }}
                  />
                ))}
                {c.markers.map((m) => markerButton(m, m.frame * ppf, c.id))}
                <i
                  className="trim-edge in"
                  title="Trim in"
                  onPointerDown={(e) => begin(e, "in", c, t)}
                />
                <i
                  className="trim-edge out"
                  title="Trim out"
                  onPointerDown={(e) => begin(e, "out", c, t)}
                />
                {own && <span className="drag-tip">{own.label}</span>}
              </div>
            );
          })}
          {p.transitions.map((j) => {
            const c = t.clips.find((c) => c.id === j.right);
            if (!c) return null;
            const dur = ghost?.id === j.id ? ghost.duration : j.duration;
            return (
              <div
                role="button"
                tabIndex={0}
                key={j.id}
                title={transitions[j.kind]}
                aria-label={"Select " + transitions[j.kind]}
                className={"join-block " + (s.join === j.id ? "selected" : "")}
                style={{
                  left: (c.start - dur / 2) * ppf,
                  width: Math.max(10, dur * ppf),
                }}
                onClick={() => ui({ join: j.id, selected: "", marker: "" })}
                onPointerMove={update}
                onPointerUp={finish}
              >
                <i
                  className="trim-edge in"
                  onPointerDown={(e) => begin(e, "join", c, t, 0, j.id)}
                />
                {transitions[j.kind]}
                <i
                  className="trim-edge out"
                  onPointerDown={(e) => begin(e, "join", c, t, 1, j.id)}
                />
              </div>
            );
          })}
          {hover?.id === t.id && (
            <i className="snap-cursor" style={{ left: hover.f * ppf }} />
          )}
        </div>
      </div>
    );
  }
  const marker = [
    ...p.markers,
    ...p.tracks.flatMap((t) => t.clips.flatMap((c) => c.markers)),
  ].find((m) => m.id === s.marker);
  function setMarker(values: Partial<typeof marker>) {
    edit((p) => {
      const m = [
        ...p.markers,
        ...p.tracks.flatMap((t) => t.clips.flatMap((c) => c.markers)),
      ].find((m) => m.id === s.marker);
      if (m) Object.assign(m, values);
    });
  }
  const interval = Math.max(1, Math.ceil(68 / (ppf * p.fps))) * p.fps;
  return (
    <section className="nle">
      <header className="nle-toolbar">
        {box && (
          <div
            className="selection-marquee"
            style={{
              left: box.x,
              top: box.y,
              width: box.right - box.x,
              height: box.bottom - box.y,
            }}
          />
        )}
        {s.nest ? (
          <div className="nest9">
            <button onClick={() => void closeNest()}>Parent timeline</button>
            <b>{s.nest}</b>
          </div>
        ) : (
          <strong>Timeline</strong>
        )}
        <div className="toolset">
          <button
            aria-label="Selection tool"
            title="Selection (V)"
            aria-pressed={s.tool === "move"}
            onClick={() => ui({ tool: "move" })}
          >
            <MousePointer2 />
          </button>
          <button
            aria-label="Razor tool"
            title="Razor (C)"
            aria-pressed={s.tool === "razor"}
            onClick={() => ui({ tool: "razor" })}
          >
            <Scissors />
          </button>
          <button
            title="Timeline marker (M)"
            aria-label="Timeline marker"
            onClick={() => freshMarker(false)}
          >
            <Flag />
          </button>
          <button
            title="Ripple mode (R)"
            aria-label="Ripple mode"
            aria-pressed={s.ripple}
            onClick={() => ui({ ripple: !s.ripple })}
          >
            Ripple
          </button>
          <button
            title="Snap"
            aria-pressed={s.snap}
            onClick={() => ui({ snap: !s.snap })}
          >
            <Magnet />
          </button>
        </div>
        <button
          title="Undo"
          disabled={!pastStates.length}
          onClick={() => historyStep("undo")}
        >
          <Undo2 />
        </button>
        <button
          title="Redo"
          disabled={!futureStates.length}
          onClick={() => historyStep("redo")}
        >
          <Redo2 />
        </button>
        <button
          title="Delete selection"
          disabled={!s.selected && !s.marker && !s.join}
          onClick={removeSelected}
        >
          <Trash2 />
        </button>
        <div className="spacer" />
        <label>
          Zoom{" "}
          <input
            type="range"
            min={1}
            max={64}
            step={0.1}
            value={s.zoom}
            onChange={(e) => ui({ zoom: +e.target.value })}
          />
        </label>
      </header>
      {marker && (
        <div className="marker-editor">
          <Flag />
          <input
            aria-label="Marker label"
            value={marker.label}
            onChange={(e) => setMarker({ label: e.target.value })}
          />
          <input
            aria-label="Marker color"
            type="color"
            value={marker.color}
            onChange={(e) => setMarker({ color: e.target.value })}
          />
          <button onClick={removeSelected}>Delete marker</button>
          <button onClick={() => ui({ marker: "" })}>Done</button>
        </div>
      )}
      <div
        className="nle-scroll"
        ref={scroller}
        onScroll={(e) => scrollToX(e.currentTarget.scrollLeft)}
      >
        <div className="nle-content" style={{ width: width + gutter }}>
          <div className="nle-row ruler3">
            <div className="track-head">
              <TimecodeReadout fps={p.fps} />
            </div>
            <div
              className="ticks"
              onPointerDown={(e) => {
                if (e.target instanceof HTMLButtonElement) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                ui({ playing: false, selected: "", join: "", marker: "" });
                scrub(
                  (e.clientX - e.currentTarget.getBoundingClientRect().left) /
                    ppf,
                );
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1)
                  scrub(
                    (e.clientX - e.currentTarget.getBoundingClientRect().left) /
                      ppf,
                  );
              }}
            >
              <CacheLine project={p} ppf={ppf} width={width} />
              {Array.from({ length: Math.ceil(total / interval) }, (_, i) => (
                <span key={i} style={{ left: i * interval * ppf }}>
                  {time(i * interval, p.fps).slice(0, 5)}
                </span>
              ))}
              {beatFrames.map((f) => (
                <i
                  aria-hidden="true"
                  key={f}
                  className="beat-tick"
                  style={{ left: f * ppf }}
                />
              ))}
              {p.markers.map((m) => markerButton(m, m.frame * ppf))}
            </div>
          </div>
          <div
            className="new-visual"
            data-lane="new"
            data-ppf={ppf}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => drop(e, "new")}
          >
            Drop above V tracks to add a layer
          </div>
          {[...visual].reverse().map((t, i) => row(t, visual.length - i))}
          <div className="av-divider" />
          {audio.map((t, i) => row(t, i + 1))}
          <Cursor ppf={ppf} left={gutter} />
        </div>
      </div>
    </section>
  );
}
