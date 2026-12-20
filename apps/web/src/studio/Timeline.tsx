import { organization, labelColor } from "./bins";
import { draftClips } from "./editor14";
import { useDraft } from "./session";
import { range as waveRange, paintDetail } from "./Waveform";
import { Sequences } from "./CreativeControls";
import { replaceSlot } from "./template";
import { marks, drumColors, type Filter } from "./rhythm";
import { flushSync } from "react-dom";
import { proTrim, openNest, closeNest } from "./session";
import { Cursor, TimecodeReadout } from "./Readouts";
import { useLayoutEffect as layoutEffect } from "react";
import { CacheLine } from "./Preview";
import { historyStep } from "./session";
import { items, moveSelection, expand, removeClips } from "./edits";
import { selectedIds } from "./session";
import { memo, useCallback, useMemo, useEffect, useRef, useState } from "react";
import {
  Eye,
  EyeOff,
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
  onDrop?: (lane: string, frame: number) => void,
) {
  if (e.button !== 0) return;
  const el = e.currentTarget,
    x = e.clientX,
    y = e.clientY;
  el.setPointerCapture(e.pointerId);
  let slot: HTMLElement | null = null;
  const move = (p: PointerEvent) => {
    if (asset) {
      const next =
        document
          .elementFromPoint(p.clientX, p.clientY)
          ?.closest<HTMLElement>("[data-slot],[data-folder]") ?? null;
      if (next !== slot) {
        slot?.classList.remove("replace10");
        slot = next;
        slot?.classList.add("replace10");
      }
    }
    if (Math.hypot(p.clientX - x, p.clientY - y) > 5)
      el.classList.add("dragging");
  };
  const clear = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", clear);
    slot?.classList.remove("replace10");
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
    const folder = document
      .elementFromPoint(p.clientX, p.clientY)
      ?.closest<HTMLElement>("[data-folder]")?.dataset.folder;
    if (asset && folder !== undefined) {
      edit((d) => {
        const b = organization(d);
        if (folder) b.files[asset] = folder;
        else delete b.files[asset];
      });
      return;
    }
    const at = dropPosition(p.clientX, p.clientY);
    if (at && onDrop) return onDrop(at.id, at.frame);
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
// Cache the actual samples in memory. Repeated cuts do not need a second
// decoder or an image element, even when displayed on different tracks.
const waveImages = new WeakMap<Asset, Map<string, HTMLCanvasElement>>();
function raster(a: Asset, c: Clip, fps: number, pixels: number) {
  const w = Math.min(8192, Math.max(128, 2 ** Math.ceil(Math.log2(pixels))));
  const key = [
    c.sourceIn,
    c.duration,
    c.speed,
    c.reverse,
    fps,
    w,
    document.documentElement.dataset.theme,
  ].join("/");
  const atlas = waveImages.get(a) ?? new Map<string, HTMLCanvasElement>();
  const prior = atlas.get(key);
  if (prior) return prior;
  const el = document.createElement("canvas"),
    h = 96;
  el.width = w;
  el.height = h;
  const ctx = el.getContext("2d", { willReadFrequently: true })!,
    colors = getComputedStyle(document.documentElement);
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
  if (atlas.size >= 6) atlas.delete(atlas.keys().next().value!);
  atlas.set(key, el);
  waveImages.set(a, atlas);
  return el;
}

type LanePaint = {
  asset: Asset;
  c: Clip;
  x: number;
  w: number;
  thumb?: string;
  strip?: boolean;
};
const stills = new WeakMap<Asset, { url: string; image: HTMLImageElement }>();
const LaneRaster = memo(
  function LaneRaster({
    items,
    rectified,
    track,
    origin,
    ppf,
    zooming,
    sound,
    width,
    height,
    fps,
  }: {
    items: LanePaint[];
    rectified: boolean;
    track: Track;
    origin: number;
    ppf: number;
    zooming: boolean;
    sound: boolean;
    width: number;
    height: number;
    fps: number;
  }) {
    const ref = useRef<HTMLCanvasElement>(null);
    const previous = useRef<{
      origin: number;
      ppf: number;
      track: Track;
      width: number;
      height: number;
      ratio: number;
    } | null>(null);
    const ratio = sound ? devicePixelRatio : Math.min(devicePixelRatio, 2);
    layoutEffect(() => {
      const el = ref.current!;
      const prior = previous.current;
      // Reuse the existing raster only while it covers every new pixel.
      // Clip hit targets and the playhead always use the new frame geometry.
      if (
        zooming &&
        prior &&
        prior.track === track &&
        prior.width === width &&
        prior.height === height &&
        prior.ratio === ratio
      ) {
        const factor = ppf / prior.ppf;
        const shift = prior.origin * factor - origin;
        if (shift <= 0 && shift + prior.width * factor >= width) {
          // Keep the same texture through a wheel burst. The track tile
          // clips the scaled raster to the visible region and overscan.
          el.style.transform =
            "translate3d(" + shift + "px,0,0) scaleX(" + factor + ")";
          return;
        }
      }
      el.style.removeProperty("transform");
      previous.current = { origin, ppf, track, width, height, ratio };
      const ctx = el.getContext("2d", { willReadFrequently: true })!;
      const pending = new Set<HTMLImageElement>();
      const detail = new Map<Clip, { data: Uint16Array; start: number }>();
      let closed = false,
        repaint = 0;
      const stereo = height + 9 >= 52;
      const paint = () => {
        const base = getComputedStyle(
          document.documentElement,
        ).getPropertyValue(sound ? "--clip-audio" : "--clip-video");
        ctx.setTransform(el.width / width, 0, 0, el.height / height, 0, 0);
        ctx.clearRect(0, 0, width, height);
        for (const { asset, c, x, w, thumb, strip } of items) {
          const left = x,
            right = x + Math.max(3, w);
          if (right <= 0 || left >= width) continue;
          ctx.save();
          ctx.globalAlpha = c.disabled ? 0.48 : 1;
          ctx.fillStyle = base;
          ctx.fillRect(left, 0, right - left, height);
          if (sound) {
            const peak = detail.get(c);
            if (peak)
              paintDetail(
                ctx,
                peak.data,
                peak.start,
                stereo,
                !!c.reverse,
                rectified,
                getComputedStyle(document.documentElement),
              );
            else
              ctx.drawImage(
                raster(asset, c, fps, (right - left) * ratio),
                left,
                0,
                right - left,
                height,
              );
          } else if (thumb) {
            let cached = stills.get(asset);
            if (cached?.url !== thumb) {
              const image = new Image();
              image.src = thumb;
              cached = { url: thumb, image };
              stills.set(asset, cached);
            }
            const img = cached.image;
            if (!img.complete) {
              img.addEventListener("load", paint, { once: true });
              pending.add(img);
            } else if (img.naturalWidth && img.naturalHeight) {
              const step = Math.max(
                1,
                (height * img.naturalWidth) /
                  img.naturalHeight /
                  (strip ? 12 : 1),
              );
              ctx.beginPath();
              ctx.rect(left, 0, right - left, height);
              ctx.clip();
              ctx.globalAlpha *= 0.8;
              // Start at the first visible repeat, including on hour-long clips.
              const from = left + Math.max(0, Math.floor(-left / step)) * step;
              for (let x = from; x < Math.min(width, right); x += step)
                if (strip) {
                  const pos = Math.min(
                    1,
                    (x - left + step / 2) / (right - left),
                  );
                  const at =
                    c.sourceIn +
                    ((c.reverse ? 1 - pos : pos) * c.duration * c.speed) / fps;
                  const index = Math.max(
                    0,
                    Math.min(11, Math.floor((at / asset.durationSec) * 12)),
                  );
                  ctx.drawImage(
                    img,
                    index * 128,
                    0,
                    128,
                    72,
                    x,
                    0,
                    step,
                    height,
                  );
                } else ctx.drawImage(img, x, 0, step, height);
            }
          }
          ctx.restore();
        }
      };
      paint();
      if (sound) {
        el.dataset.detail = "overview";
        el.dataset.channels = stereo ? "2" : "1";
      }
      // Zoom gestures use the existing overview. Rebuild just the visible
      // physical columns after the last wheel event, never the full source.
      const timer =
        sound && !zooming
          ? window.setTimeout(() => {
              const scale = el.width / width;
              for (const { asset, c, x, w } of items) {
                const left = Math.max(0, Math.round(x * scale)),
                  right = Math.min(el.width, Math.round((x + w) * scale));
                const columns = right - left;
                if (columns < 2 || !asset.hasAudio || w <= 0) continue;
                const first = Math.max(0, (left / scale - x) / w),
                  last = Math.min(1, (right / scale - x) / w);
                void waveRange(asset, c, first, last, columns, fps, stereo)
                  .then((data) => {
                    if (closed) return;
                    detail.set(c, { data, start: left });
                    if (!repaint)
                      repaint = requestAnimationFrame(() => {
                        repaint = 0;
                        if (closed) return;
                        paint();
                        el.dataset.detail = "ready";
                      });
                  })
                  .catch(() => {
                    /* Legacy-only audio retains its stored overview. */
                  });
              }
            }, 55)
          : 0;
      const palette = new MutationObserver(paint);
      palette.observe(document.documentElement, {
        attributeFilter: ["data-theme"],
      });
      return () => {
        closed = true;
        clearTimeout(timer);
        cancelAnimationFrame(repaint);
        palette.disconnect();
        for (const img of pending) img.removeEventListener("load", paint);
      };
    }, [
      items,
      sound,
      width,
      height,
      fps,
      ratio,
      track,
      origin,
      ppf,
      zooming,
      rectified,
    ]);
    return (
      <canvas
        ref={ref}
        aria-hidden
        className={sound ? "lane-paint waveform" : "lane-paint thumbstrip"}
        width={Math.ceil(width * ratio)}
        height={Math.ceil(height * ratio)}
        style={{ width, height }}
      />
    );
  },
  (a, b) =>
    a.track === b.track &&
    a.origin === b.origin &&
    a.ppf === b.ppf &&
    a.zooming === b.zooming &&
    a.width === b.width &&
    a.height === b.height &&
    a.sound === b.sound &&
    a.rectified === b.rectified &&
    a.fps === b.fps &&
    a.items.length === b.items.length &&
    a.items.every((x, i) => {
      const y = b.items[i];
      return (
        x.asset === y.asset &&
        x.c === y.c &&
        x.x === y.x &&
        x.w === y.w &&
        x.thumb === y.thumb
      );
    }),
);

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
  unsnapped?: number;
  precision?: string;
  edge?: "in" | "out";
  delta?: number;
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
  scrollX: number;
};
// Keep four more spans for dropping material past the edit. Blank space
// never becomes a clip, an export range or a change to the project.
const spans = 5;
// WebView uses float32 device scroll positions and six significant figures
// for serialized CSS lengths. Prefer the nearest representable anchored pair.
function anchoredScale(
  at: number,
  x: number,
  raw: number,
  old: number,
  min: number,
  max: number,
  dpr: number,
) {
  const origin = Math.round((at * raw - x) * dpr);
  if (at <= 0 || origin <= 0 || raw === max || raw === min)
    return { target: Math.max(0, origin / dpr), exact: raw };
  const radius = Math.min(
    320,
    Math.floor(Math.min(0.032 * raw, Math.abs(raw - old) * 0.25) * at * dpr),
  );
  let best = Infinity,
    result = { target: origin / dpr, exact: raw };
  for (let delta = 0; delta <= radius; delta++) {
    for (const sign of [1, -1]) {
      const target = Math.fround((origin + delta * sign) / dpr);
      const exact = Number(((target + x) / at + 144).toPrecision(6)) - 144;
      if (exact < min || exact > max || target < 0) continue;
      const drift = Math.abs(at * exact - target - x);
      if (drift === 0 && (target + x) / exact === at) return { target, exact };
      if (drift < best) {
        best = drift;
        result = { target, exact };
      }
    }
  }
  return result;
}
export function Timeline() {
  const pending = useDraft();
  const [timelineZoom, setZoom] = useState(1);
  const zoomPreview = useRef<HTMLCanvasElement>(null);
  const previewAnimation = useRef(0);
  useEffect(() => () => cancelAnimationFrame(previewAnimation.current), []);
  function previewWindow(left: number, span: number, scale: number) {
    const el = zoomPreview.current;
    if (!el) return;
    // The tiny overview changes every frame. Keep its text raster on
    // the CPU so a first gesture never has to compile a GPU glyph shader.
    const ctx = el.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    // Show exactly which slice of the full cut the pointer is zooming into.
    const started = performance.now();
    const ink =
      document.documentElement.dataset.theme === "light"
        ? "#33302b"
        : "#eceae5";
    cancelAnimationFrame(previewAnimation.current);
    const draw = (now: number) => {
      ctx.clearRect(0, 0, 220, 40);
      const age = now - started;
      if (age >= 260) return;
      ctx.fillStyle = ink;
      ctx.globalAlpha = Math.min(1, (260 - age) / 150);
      ctx.font = "20px monospace";
      ctx.fillText(scale.toFixed(1) + "×", 4, 23);
      ctx.fillRect(left * 220, 32, Math.max(2, span * 220), 5);
      ctx.globalAlpha *= 0.25;
      ctx.fillRect(0, 32, 220, 5);
      previewAnimation.current = requestAnimationFrame(draw);
    };
    draw(started);
  }
  const [rectified, setRectified] = useState(
    () => localStorage.getItem("mortar-rectified") === "1",
  );
  const p = useProject((s) => s.project),
    s = {
      zoom: timelineZoom,
      rangeIn: useUI((v) => v.rangeIn),
      rangeOut: useUI((v) => v.rangeOut),
      loopRange: useUI((v) => v.loopRange),
      row: useUI((v) => v.row),
      snap: useUI((v) => v.snap),
      tool: useUI((v) => v.tool),
      ripple: useUI((v) => v.ripple),
      marker: useUI((v) => v.marker),
      join: useUI((v) => v.join),
      nest: useUI((v) => v.nest),
      paths: useUI((v) => v.paths),
      multi: useUI((v) => v.multi),
      selected: useUI((v) => v.selected),
    },
    { pastStates, futureStates } = useStore(useProject.temporal),
    scroller = useRef<HTMLDivElement>(null),
    [view, W] = useState(1000),
    [ghost, G] = useState<Drag | null>(null),
    drag = useRef<Drag | null>(null),
    [hover, H] = useState<{ id: string; f: number } | null>(null);
  useEffect(() => {
    const fit = () => {
      setZoom(1);
      if (scroller.current) scroller.current.scrollLeft = 0;
    };
    window.addEventListener("fit-sequence", fit);
    return () => window.removeEventListener("fit-sequence", fit);
  }, []);
  const [box, setBox] = useState<{
    x: number;
    y: number;
    right: number;
    bottom: number;
  } | null>(null);
  const origin = useRef<{ x: number; y: number; ids: string[] } | null>(null);
  const seekFrame = useRef(0),
    seekAnimation = useRef(0);
  const proposed = pending.base === p ? pending.candidate : undefined;
  const diffs = useMemo(
    () => (proposed ? draftClips(p, proposed) : undefined),
    [p, proposed],
  );
  function scrub(frame: number) {
    seekFrame.current = frame;
    if (!seekAnimation.current)
      seekAnimation.current = requestAnimationFrame(() => {
        seekAnimation.current = 0;
        ui({ frame: Math.max(0, Math.round(seekFrame.current)) });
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
  const panRemainder = useRef(0);
  const verticalRemainder = useRef(0);
  const scroll = useRef(0),
    [, refresh] = useState(0);
  // Keep overview clips simple until the wheel stream stops. The input
  // remains interactive and selected clips keep all handles throughout.
  const detailTimer = useRef(0);
  const gestureStart = useRef<number | null>(null);
  const revealDetails = () => {
    clearTimeout(detailTimer.current);
    if (gestureStart.current !== null) {
      gestureStart.current = null;
      refresh((k) => k + 1);
    }
  };
  useEffect(() => () => clearTimeout(detailTimer.current), []);
  const live = useRef<{ width: number; timer: number; offset: number } | null>(
    null,
  );
  // Keep unrelated commits from shifting the rendered clip window during a gesture.
  const offset = live.current?.offset ?? Math.floor(scroll.current / 128) * 128;
  const content = useRef<HTMLDivElement>(null);
  // Track tiles include the visible area and the same overscan as clip culling.
  const tileLeft = Math.max(0, offset - 200);
  const tileWidth = view + 528;
  const fit = useMemo(
    () =>
      Math.max(
        p.fps * 12,
        Math.max(end(p), proposed ? end(proposed) : 0) + p.fps * 2,
      ),
    [p, proposed],
  );
  const previous = useRef({ fit, id: p.projectId });
  // A drop in empty space must stay under the pointer when the cut grows.
  const preserve = scroll.current > 0 && previous.current.id === p.projectId;
  const zoom = preserve
    ? Math.min(64, Math.max(1, (s.zoom * fit) / previous.current.fit))
    : s.zoom;
  layoutEffect(() => {
    previous.current = { fit, id: p.projectId };
    if (s.zoom !== zoom) setZoom(zoom);
  }, [fit, zoom, s.zoom, p.projectId]);
  const gutter = 144,
    total = fit,
    base = Math.max(1, view - gutter - 5),
    width = Math.max(0.04 * total, base * zoom),
    ppf = width / total;
  // Handle the initial seek at the ruler itself. Drag moves still coalesce
  // on animation frames, with pointer capture preserved across the gesture.
  const bindRuler = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const down = (e: PointerEvent) => {
        if (
          e.button !== 0 ||
          (e.target instanceof Element && e.target.closest("button"))
        )
          return;
        e.preventDefault();
        cancelAnimationFrame(seekAnimation.current);
        seekAnimation.current = 0;
        const frame = Math.max(
          0,
          Math.round((e.clientX - node.getBoundingClientRect().left) / ppf),
        );
        ui({ playing: false, join: "", marker: "", frame });
        if (node.isConnected && e.buttons === 1)
          node.setPointerCapture(e.pointerId);
      };
      node.addEventListener("pointerdown", down);
      return () => node.removeEventListener("pointerdown", down);
    },
    [ppf],
  );
  layoutEffect(() => {
    if (!live.current && scroller.current)
      scroller.current.scrollLeft = scroll.current;
  }, [width]);
  const extraTracks =
    proposed?.tracks
      .filter((t) => !p.tracks.some((a) => a.id === t.id))
      .map((t) => ({ ...t, clips: [], locked: true })) ?? [];
  const lanes = extraTracks.length ? [...p.tracks, ...extraTracks] : p.tracks;
  const visual = lanes.filter((t) => t.kind === "visual"),
    audio = lanes.filter((t) => t.kind === "audio");
  useEffect(() => {
    const el = scroller.current!;
    const ro = new ResizeObserver(() => W(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = scroller.current!;
    const node = content.current!;
    const tiles = Array.from(
      node.querySelectorAll<HTMLElement>(".track-window"),
    );
    const finishGesture = () => {
      if (!node.hasAttribute("data-zooming")) return;
      node.removeAttribute("data-zooming");
      node.dispatchEvent(new Event("zoomend"));
    };
    const cursor = node.querySelector<HTMLElement>(".playhead3");
    const ruler = node.querySelector<HTMLElement>(".ticks");
    function unscale() {
      ruler?.style.removeProperty("transform");
      for (const tile of tiles) tile.style.removeProperty("transform");
      finishGesture();
      cursor?.style.removeProperty("--gesture-scale");
    }
    const settle = () => {
      revealDetails();
      if (!live.current) return;
      const { width, timer } = live.current;
      clearTimeout(timer);
      live.current = null;
      unscale();
      setZoom(width / base);
      refresh((k) => k + 1);
    };
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey && !e.altKey) {
        e.preventDefault();
        settle();
        const unit =
          e.deltaMode === 1 ? s.row : e.deltaMode === 2 ? el.clientHeight : 1;
        const wanted =
          el.scrollTop + verticalRemainder.current + unit * e.deltaY;
        el.scrollTop = wanted;
        const rest = wanted - el.scrollTop;
        verticalRemainder.current = Math.abs(rest) < 1 ? rest : 0;
        return;
      }
      if (!e.altKey && !e.shiftKey) {
        // Keep vertical track navigation when the header has rows to scroll.
        if (
          el.scrollHeight > el.clientHeight &&
          Math.abs(e.deltaY) > Math.abs(e.deltaX) &&
          e.clientX < el.getBoundingClientRect().left + gutter
        )
          return;
        e.preventDefault();
        settle();
        const units = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? base : 1;
        const delta =
          Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        // WebView rounds scrollLeft to device pixels. Carry fine wheel deltas
        // forward and publish the offset before a pending zoom layout runs.
        const wanted = el.scrollLeft + panRemainder.current + units * delta;
        el.scrollLeft = wanted;
        const x = el.scrollLeft;
        panRemainder.current = Math.abs(wanted - x) < 1 ? wanted - x : 0;
        if (Math.floor(scroll.current / 128) !== Math.floor(x / 128))
          refresh((k) => k + 1);
        scroll.current = x;
        return;
      }
      e.preventDefault();
      if (e.altKey) {
        panRemainder.current = 0;
        const x = Math.max(
          0,
          e.clientX - el.getBoundingClientRect().left - gutter,
        );
        const old = live.current?.width ?? width;
        const at = (el.scrollLeft + x) / old;
        const min = Math.max(0.04 * total, base);
        const raw = Math.max(
          min,
          Math.min(64 * base, old * Math.exp(-e.deltaY * 0.0025)),
        );
        if (raw === old) return;
        const { target, exact } = anchoredScale(
          at,
          x,
          raw,
          old,
          min,
          base * 64,
          devicePixelRatio,
        );
        previewWindow(target / exact, (view - gutter) / exact, exact / base);
        // Resize the existing clip geometry during a gesture. Reconcile only
        // when the old overscan no longer covers the visible time span.
        if (live.current) clearTimeout(live.current.timer);
        scroll.current = target;
        clearTimeout(detailTimer.current);
        if (
          (target * width) / exact < offset - 190 ||
          ((target + view) * width) / exact > offset + view + 315 ||
          target + view > width * spans + gutter ||
          exact > width * 1.4 ||
          exact < width * 0.7
        ) {
          live.current = null;
          unscale();
          gestureStart.current ??= ppf;
          detailTimer.current = window.setTimeout(revealDetails, 240);
          // Commit a new tile range in this event. The next wheel input
          // must see the new extent and anchor even in a fast burst.
          flushSync(() => {
            setZoom(exact / base);
            refresh((k) => k + 1);
          });
        } else {
          live.current = {
            width: exact,
            offset,
            timer: window.setTimeout(settle, 240),
          };
          const scale = exact / width;
          // Ruler and media share one scale. Hold the rows at their committed
          // width so each tick skips laying out every track and sticky header.
          if (ruler) ruler.style.transform = `scaleX(${scale})`;
          // Transform only the bounded raster. The lane stays in layout so
          // hit-testing and drops continue to use timeline coordinates.
          const transform = `translate3d(${(scale - 1) * tileLeft}px,0,0) scaleX(${scale})`;
          for (const tile of tiles) tile.style.transform = transform;
          if (!node.hasAttribute("data-zooming"))
            node.setAttribute("data-zooming", "");
          cursor?.style.setProperty("--gesture-scale", String(scale));
          node.style.width = exact + gutter + "px";
          el.scrollLeft = target;
        }
      } else
        ui({
          row: Math.max(36, Math.min(110, s.row - (e.deltaY > 0 ? 4 : -4))),
        });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("pointerdown", settle, true);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("pointerdown", settle, true);
      if (live.current) {
        gestureStart.current = null;
        unscale();
        clearTimeout(live.current.timer);
        live.current = null;
      }
    };
  }, [base, total, s.row, width, offset, view, p.tracks, tileLeft]);
  const assetById = useMemo(
    () => new Map(p.assets.map((a) => [a.id, a])),
    [p.assets],
  );
  const [drum, setDrum] = useState<Filter>("all");
  const beatMap = useMemo(() => {
    const out = new Map<number, ReturnType<typeof marks>[number]>();
    for (const t of p.tracks)
      for (const c of t.clips)
        for (const m of marks(c, drum)) {
          const f = m.frame + c.start;
          if ((out.get(f)?.strength ?? -1) < m.strength) out.set(f, m);
        }
    return out;
  }, [p.tracks, drum]);
  const beatFrames = useMemo(
    () => [...beatMap.keys()].sort((a, b) => a - b),
    [beatMap],
  );
  function tick(
    m: ReturnType<typeof marks>[number],
    frame: number,
    left: string,
  ) {
    return (
      <i
        aria-hidden="true"
        key={frame}
        className="beat-tick"
        data-drum={m.kind}
        style={{
          left,
          backgroundColor: m.kind ? drumColors[m.kind] : undefined,
          opacity: 0.65 + m.strength * 0.35,
        }}
      />
    );
  }
  function snap(n: number, id?: string) {
    n = Math.max(0, Math.round(n));
    if (!s.snap) return n;
    let best = n,
      dist = 7 / ppf;
    for (const v of [
      ...beatFrames,
      useUI.getState().frame,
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
    if (["move", "in", "out"].includes(mode) && s.tool === "razor") {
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
      scrollX: scroll.current,
    };
    if (
      ["move", "in", "out"].includes(mode) &&
      !["move", "razor"].includes(s.tool)
    ) {
      d.precision = s.tool;
      d.edge =
        mode === "in" || (mode === "move" && f < c.start + c.duration / 2)
          ? "in"
          : "out";
    }
    drag.current = d;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function update(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const delta = Math.round(
        (e.clientX - d.x + scroll.current - d.scrollX) / ppf,
      ),
      hit = dropPosition(e.clientX, e.clientY),
      c = locate(
        p,
        d.mode === "join"
          ? p.transitions.find((t) => t.id === d.id)!.left
          : d.id,
      )!.c;
    const val = { ...d };
    if (d.precision) {
      const edge = c.start + (d.edge === "in" ? 0 : c.duration);
      val.delta =
        d.precision === "slip" ? delta : snap(edge + delta, c.id) - edge;
      val.label =
        d.precision + " " + (val.delta > 0 ? "+" : "") + val.delta + "f";
      G(val);
      return val;
    }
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
      val.unsnapped = d.base + raw;
      const target = p.tracks.find((t) => t.id === hit?.id);
      const source = p.tracks.find((t) => t.id === d.owner);
      val.dest =
        hit?.id === "new" && source?.kind === "visual"
          ? "new"
          : target && source?.kind === target.kind
            ? target.id
            : d.owner;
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
    const d = drag.current;
    let v: ReturnType<typeof update>;
    try {
      v = update(e);
    } finally {
      drag.current = null;
      G(null);
      if (e.currentTarget.hasPointerCapture(e.pointerId))
        e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!d || !v || Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) < 2)
      return;
    if (d.precision && d.edge) {
      void proTrim(d.precision, d.id, d.edge, v.delta ?? 0);
      return;
    }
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
          try {
            moveSelection(p, selectedIds(), c.id, dest, v.start);
          } catch (e) {
            if (v.unsnapped == null || v.unsnapped === v.start) throw e;
            moveSelection(p, selectedIds(), c.id, dest, v.unsnapped);
          }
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
        const slot = t?.clips.find(
          (k) =>
            k.placeholder &&
            k.start <= pos.frame &&
            k.start + k.duration > pos.frame,
        );
        if (slot && a) {
          if (t?.locked) throw Error("Unlock the template track");
          replaceSlot(slot, a, p.fps);
          ui({ selected: slot.id, multi: [] });
        } else if (t && a) insert(p, a, snap(pos.frame), t.id);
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
  const percent = (frame: number, duration = total * spans) =>
    (frame * 100) / Math.max(duration, 1) + "%";
  const markerButton = (
    m: { id: string; frame: number; label: string; color: string },
    left: string,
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
    const paint: LanePaint[] = [];
    return (
      <div
        className="nle-row"
        data-proposal={extraTracks.some((a) => a.id === t.id) || undefined}
        style={{ height: s.row }}
        key={t.id}
      >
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
            title={sound ? "Mute track" : t.muted ? "Show track" : "Hide track"}
            aria-pressed={t.muted}
            onClick={() =>
              edit((p) => {
                p.tracks.find((v) => v.id === t.id)!.muted = !t.muted;
              })
            }
          >
            {sound ? "M" : t.muted ? <EyeOff /> : <Eye />}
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
          data-tool={s.tool}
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
                f: snap((e.clientX - el.getBoundingClientRect().left) / ppf),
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
          <div
            className="track-window"
            style={{ left: tileLeft, width: tileWidth }}
          >
            {diffs?.get(t.id)?.map(({ clip, kind }) => (
              <i
                key={kind + clip.id}
                data-diff={kind}
                className="diff14"
                style={{
                  left: clip.start * ppf - tileLeft,
                  width: Math.max(2, clip.duration * ppf),
                }}
              />
            ))}
            {t.clips.map((c) => {
              if (
                view > 0 &&
                c.id !== s.selected &&
                ((c.start + c.duration) * ppf < offset - 200 ||
                  c.start * ppf > offset + view + 328)
              )
                return null;
              const a = c.assetId ? assetById.get(c.assetId) : undefined,
                own = ghost?.id === c.id ? ghost : null,
                show =
                  own && ["move", "in", "out"].includes(own.mode)
                    ? own
                    : ghost && movingIds.has(c.id)
                      ? { ...c, start: c.start + ghost.start - ghost.base }
                      : c;
              const strip = a && s.paths[a.id]?.filmstrip;
              const thumb = strip || (a && s.paths[a.id]?.thumb);
              const painted = !!a && (sound || !!thumb);
              if (a && painted)
                paint.push({
                  asset: a,
                  c,
                  x: show.start * ppf - tileLeft,
                  w: show.duration * ppf,
                  strip: !!strip,
                  thumb: thumb || undefined,
                });
              const displayGain = own?.mode === "gain" ? own.db : c.gainDb;
              const fadeIn = own?.mode === "fadeIn" ? own.duration : c.fadeIn,
                fadeOut = own?.mode === "fadeOut" ? own.duration : c.fadeOut;
              // At overview sizes the fade handles would overlap both trims.
              // Keep the edges draggable and reveal fine controls on selection.
              const detail =
                show.duration * Math.min(ppf, gestureStart.current ?? ppf) >=
                  36 ||
                own ||
                c.id === s.selected ||
                s.multi.includes(c.id);
              const gainPts = [
                { frame: 0, db: dbAt(c, 0) },
                ...c.keys,
                { frame: c.duration, db: dbAt(c, c.duration) },
              ];
              return (
                <div
                  role="button"
                  tabIndex={0}
                  data-slot={c.placeholder?.index}
                  data-clip-id={c.id}
                  data-overview={!detail || undefined}
                  title={detail ? undefined : (c.text ?? c.name)}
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
                  style={{
                    borderTop: labelColor(p, c)
                      ? "3px solid " + labelColor(p, c)
                      : undefined,
                    backgroundColor: painted ? "transparent" : undefined,
                    left: show.start * ppf - tileLeft,
                    width: show.duration * ppf,
                    minWidth: 3,
                  }}
                  onPointerDown={(e) => {
                    let mode: PointerMode = "move";
                    if (
                      !detail &&
                      s.tool !== "razor" &&
                      !e.ctrlKey &&
                      !e.shiftKey &&
                      !e.metaKey
                    ) {
                      const { left, right, width } =
                        e.currentTarget.getBoundingClientRect();
                      const edge = Math.min(5, width / 4);
                      if (e.clientX < left + edge) mode = "in";
                      else if (e.clientX > right - edge) mode = "out";
                    }
                    begin(e, mode, c, t);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!selectedIds().includes(c.id))
                      ui({
                        selected: c.id,
                        panel: "Clip",
                        marker: "",
                        join: "",
                      });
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
                  onLostPointerCapture={() => {
                    drag.current = null;
                    G(null);
                  }}
                  onPointerCancel={() => {
                    drag.current = null;
                    G(null);
                  }}
                >
                  {(detail || c.placeholder) && (
                    <span className="nle-name">{c.text ?? c.name}</span>
                  )}
                  {detail && !sound && (
                    <div className="badges10">
                      {c.placeholder
                        ? "TPL"
                        : c.compound
                          ? "CMP"
                          : c.adjustment
                            ? "ADJ"
                            : ""}
                      {c.speed !== 1
                        ? " " + Number(c.speed.toFixed(2)) + "x"
                        : ""}
                      {c.look ? " LUT" : ""}
                      {c.link ? " ∞" : ""}
                    </div>
                  )}
                  {detail &&
                    !sound &&
                    [
                      ...new Set(
                        Object.values(c.curves || {}).flatMap(
                          (ks) => ks?.map((k) => k.frame) ?? [],
                        ),
                      ),
                    ].map((frame) => (
                      <button
                        key={frame}
                        className="diamond10"
                        style={{ left: percent(frame, c.duration) }}
                        title={"Go to keyframe " + frame}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          ui({
                            selected: c.id,
                            frame: c.start + frame,
                            playing: false,
                          });
                        }}
                      >
                        ◆
                      </button>
                    ))}
                  {sound &&
                    (detail ||
                      c.keys.length > 0 ||
                      fadeIn > 0 ||
                      fadeOut > 0) && (
                      <>
                        <svg
                          className="rubber"
                          viewBox="0 0 100 100"
                          preserveAspectRatio="none"
                        >
                          {(fadeIn > 0 || fadeOut > 0) && (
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
                          )}
                          <polyline
                            points={gainPts
                              .map(
                                (k) =>
                                  (100 *
                                    (own?.mode === "key" &&
                                    c.keys[own.key] === k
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
                                    (own?.mode === "key" &&
                                    c.keys[own.key] === k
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
                            style={{
                              pointerEvents: "stroke",
                              cursor: "ns-resize",
                            }}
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
                              left: percent(
                                own?.mode === "key" && own.key === i
                                  ? own.start
                                  : k.frame,
                                show.duration,
                              ),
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
                  {detail &&
                    (["fadeIn", "fadeOut"] as const).map((edge) => (
                      <i
                        key={edge}
                        title={
                          (sound ? "Audio" : "Video") +
                          (edge === "fadeIn" ? " fade in" : " fade out")
                        }
                        className="fade-handle"
                        style={
                          edge === "fadeIn"
                            ? {
                                left:
                                  "max(10px," +
                                  percent(fadeIn, show.duration) +
                                  ")",
                              }
                            : {
                                right:
                                  "max(10px," +
                                  percent(fadeOut, show.duration) +
                                  ")",
                              }
                        }
                        onPointerDown={(e) => begin(e, edge, c, t)}
                      />
                    ))}
                  {marks(c, drum).map((m) =>
                    tick(m, m.frame, percent(m.frame, show.duration)),
                  )}
                  {c.markers.map((m) =>
                    markerButton(m, percent(m.frame, show.duration), c.id),
                  )}
                  {detail && (
                    <>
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
                    </>
                  )}
                  {own && <span className="drag-tip">{own.label}</span>}
                </div>
              );
            })}
            {paint.length > 0 && (
              <LaneRaster
                rectified={sound && rectified}
                sound={sound}
                items={paint}
                track={t}
                origin={tileLeft}
                ppf={ppf}
                zooming={gestureStart.current !== null && !ghost}
                width={tileWidth}
                height={s.row - 9}
                fps={p.fps}
              />
            )}
            {p.transitions.map((j) => {
              const c = t.clips.find((c) => c.id === j.right);
              if (!c) return null;
              const dur = ghost?.id === j.id ? ghost.duration : j.duration;
              if (
                (c.start + dur / 2) * ppf < tileLeft ||
                (c.start - dur / 2) * ppf > tileLeft + tileWidth
              )
                return null;
              return (
                <div
                  role="button"
                  tabIndex={0}
                  key={j.id}
                  title={transitions[j.kind]}
                  aria-label={"Select " + transitions[j.kind]}
                  className={
                    "join-block " + (s.join === j.id ? "selected" : "")
                  }
                  style={{
                    left: (c.start - dur / 2) * ppf - tileLeft,
                    width: dur * ppf,
                    minWidth: 10,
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
          </div>
          {hover?.id === t.id && (
            <i className="snap-cursor" style={{ left: percent(hover.f) }} />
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
  const tickSpan = interval * ppf;
  const firstTick = Math.max(0, Math.floor((offset - 256) / tickSpan));
  const lastTick = Math.min(
    Math.ceil((offset + view + 384) / tickSpan),
    Math.ceil((total * spans) / interval),
  );
  return (
    <section className="nle">
      <header className="nle-toolbar">
        {proposed && (
          <span className="seg14" aria-label="Draft comparison">
            {["Before", "After"].map((label, i) => (
              <button
                key={label}
                aria-pressed={!!pending.project === !!i}
                onClick={() => {
                  ui({ playing: false });
                  useDraft.setState({ project: i ? proposed : undefined });
                }}
              >
                {label}
              </button>
            ))}
          </span>
        )}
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
          <Sequences />
        )}
        <button
          className="waveform-mode"
          title="Switch between centered and rectified waveforms"
          aria-label="Rectified waveforms"
          aria-pressed={rectified}
          onClick={() => {
            setRectified(!rectified);
            localStorage.setItem("mortar-rectified", rectified ? "0" : "1");
          }}
        >
          <svg
            width="17"
            height="16"
            viewBox="0 0 18 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <path
              d={
                rectified
                  ? "M2 14V9M5 14V5M8 14V2M11 14V8M14 14V4M17 14V10"
                  : "M2 10V6M5 12V4M8 15V1M11 11V5M14 13V3M17 10V6"
              }
            />
          </svg>
        </button>
        {p.tracks.some((t) => t.clips.some((c) => c.beatMarks?.length)) && (
          <select
            aria-label="Snap to percussion"
            title="Filter beat ticks and snapping"
            value={drum}
            onChange={(e) => setDrum(e.target.value as Filter)}
          >
            <option value="all">All beats</option>
            <option value="kick">Kick</option>
            <option value="snare">Snare</option>
            <option value="hat">Hat</option>
            <option value="accent">Accent</option>
          </select>
        )}
        <div className="toolset" role="group" aria-label="Timeline tools">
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
          {(
            [
              ["roll", "B", "Roll"],
              ["slip", "Y", "Slip"],
              ["slide", "U", "Slide"],
              ["stretch", "R", "Rate stretch"],
            ] as const
          ).map(([tool, letter, label]) => (
            <button
              key={tool}
              aria-label={label + " tool"}
              title={label + " (" + letter + ")"}
              aria-pressed={s.tool === tool}
              onClick={() => ui({ tool })}
            >
              {letter}
            </button>
          ))}
          {s.rangeIn >= 0 && s.rangeOut > s.rangeIn && (
            <button
              title="Loop I/O range"
              aria-pressed={s.loopRange}
              onClick={() => ui({ loopRange: !s.loopRange })}
            >
              Loop
            </button>
          )}
          {(s.rangeIn >= 0 || s.rangeOut >= 0) && (
            <button
              title="Clear I/O range"
              onClick={() =>
                ui({ rangeIn: -1, rangeOut: -1, loopRange: false })
              }
            >
              Clear I/O
            </button>
          )}
          <button
            title="Timeline marker (M)"
            aria-label="Timeline marker"
            onClick={() => freshMarker(false)}
          >
            <Flag />
          </button>
          <button
            title="Ripple mode"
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
          <canvas
            ref={zoomPreview}
            className="zoom15"
            width="220"
            height="40"
            aria-hidden="true"
          />
          Zoom{" "}
          <input
            type="range"
            min={1}
            max={64}
            step={0.1}
            value={s.zoom}
            onChange={(e) => setZoom(+e.target.value)}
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
        onScroll={(e) => {
          const x = e.currentTarget.scrollLeft;
          if (
            !live.current &&
            Math.floor(scroll.current / 128) !== Math.floor(x / 128)
          )
            refresh((k) => k + 1);
          scroll.current = x;
        }}
      >
        <div
          ref={content}
          className="nle-content"
          style={{ width: width + gutter }}
        >
          <div className="nle-strip" style={{ width: width * spans + gutter }}>
            <div className="nle-rows">
              <div className="nle-row ruler3">
                <div className="track-head">
                  <TimecodeReadout fps={p.fps} />
                </div>
                <div
                  className="ticks"
                  ref={bindRuler}
                  onPointerMove={(e) => {
                    if (
                      e.buttons === 1 &&
                      e.currentTarget.hasPointerCapture(e.pointerId)
                    ) {
                      const rect = scroller.current!.getBoundingClientRect();
                      const x = Math.max(
                        rect.left + gutter,
                        Math.min(rect.right - 1, e.clientX),
                      );
                      scrub(
                        (x - e.currentTarget.getBoundingClientRect().left) /
                          ppf,
                      );
                    }
                  }}
                >
                  {(
                    [
                      ["I", s.rangeIn],
                      ["O", s.rangeOut],
                    ] as const
                  ).map(
                    ([letter, f]) =>
                      f >= 0 && (
                        <b
                          key={letter}
                          className="range10"
                          style={{ left: percent(f) }}
                        >
                          {letter}
                        </b>
                      ),
                  )}
                  <CacheLine project={p} total={total * spans} />
                  {Array.from({ length: lastTick - firstTick }, (_, index) => {
                    const i = firstTick + index;
                    return (
                      <span key={i} style={{ left: percent(i * interval) }}>
                        {time(i * interval, p.fps).slice(0, 5)}
                      </span>
                    );
                  })}
                  {beatFrames.map((f) => tick(beatMap.get(f)!, f, percent(f)))}
                  {p.markers.map((m) => markerButton(m, percent(m.frame)))}
                </div>
              </div>
              <div
                className="new-visual"
                data-lane="new"
                data-ppf={ppf}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => drop(e, "new")}
              >
                <span>Drop above V tracks to add a layer</span>
              </div>
              {[...visual].reverse().map((t, i) => row(t, visual.length - i))}
              <div className="av-divider" />
              {audio.map((t, i) => row(t, i + 1))}
              <Cursor ppf={ppf} left={gutter} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
