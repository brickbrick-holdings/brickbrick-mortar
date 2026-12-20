import { scrubSource } from "./ScrubSource";
import { useEffect, useRef } from "react";
import { end, sample, type Project, type Clip } from "./model";
import { previewPool } from "./PreviewPool";
import { yuvCanvas } from "./YuvCanvas";
import { ipc, useUI } from "./session";

type Cached = {
  // Weak ownership avoids pinning the edit history with cached pixels.
  project: WeakRef<Project>;
  proxy: number;
  frame: number;
  data: Uint8Array<ArrayBuffer>;
  raw?: Uint8Array<ArrayBuffer>;
  split: number;
};
const cache = new Map<string, Cached>();
let bytes = 0;
// Only present cache coverage for the current resolution and compare view.
let activeView = "";
let coverage:
  | { project: Project; tag: string; frames: Set<number> }
  | undefined;
export const diskLimit = () =>
  Number(localStorage.getItem("mortar-render-mib") ?? 2048);
const memory =
  (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
const limit = (memory >= 8 ? 256 : 128) * 1024 * 1024;
const digests = new WeakMap<Clip, string>();
function hash(c: Clip) {
  let id = digests.get(c);
  if (id) return id;
  const data = JSON.stringify(c);
  let a = 2166136261,
    b = 65599;
  for (let i = 0; i < data.length; i++) {
    a = Math.imul(a ^ data.charCodeAt(i), 16777619);
    b = Math.imul(b ^ data.charCodeAt(i), 65599);
  }
  id = (a >>> 0).toString(36) + "." + (b >>> 0).toString(36);
  digests.set(c, id);
  return id;
}
function key(p: Project, f: number) {
  const parts = [
    p.proxyMode,
    p.colorSpace,
    useUI.getState().proxyRevision,
    p.fps,
    p.aspect,
    p.width,
    p.height,
    f,
  ].join("/");
  return (
    parts +
    "/" +
    p.tracks
      .flatMap((t) =>
        t.kind === "visual" && !t.muted
          ? t.clips.flatMap((c) => {
              const s = sample(p, c, f);
              if (!s) return [];
              return [hash(c) + ":" + s.effect + ":" + s.mix + ":" + s.local];
            })
          : [],
      )
      .join("/")
  );
}
export function presenter(
  surface: HTMLCanvasElement,
  fail: (reason: string) => void,
  refresh: () => void,
) {
  const gl = yuvCanvas(surface),
    pool = gl ? previewPool(surface) : null,
    planes = gl ? scrubSource(surface, gl) : null;
  const screen = (gl ? document.createElement("canvas") : surface).getContext(
    "2d",
  )!;
  const mode = gl ? "nv12" : "rgba";
  surface.dataset.transport = mode;
  let alive = true,
    last = "",
    revision = "",
    current: Project | undefined,
    proxy = -1,
    ready = Promise.resolve(),
    synced = "",
    wanted = "",
    view = "",
    serial = 0,
    notice = 0,
    lastNotify = 0;
  const running = new Set<string>();
  let horizon = 0,
    duration = 0;
  void ipc<string>("graphics_driver")
    .then((name) => (surface.dataset.gpu = name))
    .catch(() => {});
  function notify() {
    const emit = () => {
      window.clearTimeout(notice);
      notice = 0;
      lastNotify = performance.now();
      window.dispatchEvent(new Event("mortar-cache"));
    };
    if (!useUI.getState().playing || performance.now() - lastNotify >= 250)
      emit();
    else if (!notice)
      notice = window.setTimeout(emit, 250 - (performance.now() - lastNotify));
  }
  let timer = 0,
    idle = false,
    lastPose = "",
    atFrame = 0;
  const off = window.__TAURI__.event.listen<[string, number, number, number[]]>(
    "idle-frames",
    ({ payload: [rev, w, h, frames] }) => {
      if (
        !alive ||
        !idle ||
        rev !== revision ||
        !current ||
        surface.width !== w ||
        surface.height !== h
      )
        return;
      if (coverage?.project !== current || coverage.tag !== view)
        coverage = { project: current, tag: view, frames: new Set() };
      frames.forEach((f) => coverage!.frames.add(f));
      surface.dataset.idleFrames = String(coverage.frames.size);
      notify();
    },
  );
  function cancel() {
    clearTimeout(timer);
    if (idle) void ipc("cancel_idle").catch(() => {});
    idle = false;
    lastPose = "";
  }
  function arm() {
    cancel();
    if (
      !alive ||
      !current ||
      useUI.getState().playing ||
      !view.endsWith("/color")
    )
      return;
    lastPose = revision + view + ":" + atFrame;
    timer = window.setTimeout(() => {
      if (!alive || useUI.getState().playing || synced !== revision) return;
      idle = true;
      void ipc("idle_preview", {
        revision,
        frame: atFrame,
        cap: diskLimit(),
      }).catch(() => {});
    }, 1520);
  }
  function resizeCache() {
    coverage = undefined;
    notify();
    arm();
  }
  // Zoom and pan compete for the GPU even if the playhead never moves.
  // Reset the idle deadline on every wheel tick, including inertial scroll.
  function navigate(event: WheelEvent) {
    if (event.target instanceof Element && event.target.closest(".nle-scroll"))
      arm();
  }
  window.addEventListener("wheel", navigate, { capture: true, passive: true });
  window.addEventListener("mortar-cache-size", resizeCache);
  const unsubscribe = useUI.subscribe((n, b) => {
    if (n.playing !== b.playing) {
      if (n.playing) cancel();
      else arm();
    }
    if (!n.playing && b.playing) notify();
  });
  function show(frame: Cached, k: string, split: number) {
    if (k === last || !alive || k !== wanted) return;
    const { width: w, height: h } = surface;
    if (gl) gl.draw(frame.data, frame.raw, split);
    else {
      screen.putImageData(
        new ImageData(new Uint8ClampedArray(frame.data.buffer), w, h),
        0,
        0,
      );
      if (frame.raw)
        screen.putImageData(
          new ImageData(new Uint8ClampedArray(frame.raw.buffer), w, h),
          0,
          0,
          0,
          0,
          Math.round(w * split),
          h,
        );
    }
    presented(k, frame.frame);
  }
  function presented(k: string, frame: number) {
    last = k;
    surface.dataset.presented = String(
      Number(surface.dataset.presented || 0) + 1,
    );
    surface.dataset.frame = String(frame);
    window.dispatchEvent(new Event("mortar-frame"));
  }
  return {
    screen,
    legacy() {
      wanted = last = "";
      gl?.legacy(screen.canvas);
    },
    close() {
      alive = false;
      cancel();
      void off.then((stop) => stop());
      window.removeEventListener("wheel", navigate, true);
      window.removeEventListener("mortar-cache-size", resizeCache);
      if (coverage?.project === current) coverage = undefined;
      unsubscribe();
      clearTimeout(notice);
      planes?.close();
      pool?.close();
      gl?.close();
    },
    draw(p: Project, f: number) {
      const state = useUI.getState(),
        { compare, wipe, gradeBypass, playing, proxyRevision } = state;
      const fraction = gradeBypass ? 1 : compare ? wipe / 100 : 0,
        width = surface.width,
        height = surface.height;
      const tag =
        "@" +
        mode +
        width +
        "x" +
        height +
        "/" +
        (fraction === 1 ? "raw" : fraction > 0 ? "ab" : "color");
      if (p !== current || proxy !== proxyRevision) {
        planes?.clear();
        current = p;
        proxy = proxyRevision;
        duration = end(p);
        horizon = 0;
        revision = crypto.randomUUID();
        const rev = revision;
        ready = ready
          .catch(() => {})
          .then(async () => {
            if (!alive || rev !== revision) return;
            await ipc<void>("sync_preview_project", {
              revision: rev,
              project: p,
            });
            synced = rev;
          });
        last = "";
      }
      if (activeView !== tag || view !== tag) {
        gl?.clearFrames();
        activeView = view = tag;
        last = "";
        horizon = 0;
        notify();
      }
      atFrame = f;
      if (!playing && lastPose !== revision + view + ":" + f) arm();
      const token = revision;
      const shuttle = playing ? state.shuttle : 0;
      // Absorb decode and WebView jitter without evicting recent history.
      // Reduced resolution leaves room for a larger nearby scrub window.
      const fill = pool && playing && shuttle === 1 && !compare;
      const scrub = state.previewFactor < 1 && width * height <= 960 * 540;
      const ahead = fill
        ? Math.min(
            Math.ceil(p.fps * (scrub ? 8 : 0.4)),
            Math.floor(limit / (width * height * 2)),
          )
        : 2;
      if (!fill || horizon < f || horizon > f + ahead) horizon = f;
      for (let i = 0; i <= (playing ? ahead : 0); i++) {
        if (i === 3) i = Math.max(i, horizon - f);
        if (i > ahead) break;
        const at = f + i * shuttle;
        if (at < 0 || at > 648000 || (i > 0 && at >= duration)) break;
        if (i > 2 && running.size >= 3) break;
        if (i > 2) horizon = at + 1;
        const k = key(p, at) + tag,
          request = token + k;
        if (i === 0) wanted = k;
        const hit = cache.get(k);
        if (hit) {
          if (scrub && playing && !hit.raw)
            gl?.prepare(hit.data, width, height);
          if (i === 0) {
            surface.dataset.cache = "hit";
            if (hit.split !== fraction) {
              last = "";
              hit.split = fraction;
            }
            cache.delete(k);
            cache.set(k, hit);
            show(hit, k, fraction);
          }
          continue;
        }
        if (
          !playing &&
          i === 0 &&
          fraction === 0 &&
          scrub &&
          synced === token &&
          planes?.draw(p, at, token)
        ) {
          surface.dataset.cache = "render";
          presented(k, at);
          continue;
        }
        if (running.has(request) || running.size >= 3) continue;
        running.add(request);
        const fetchFrame = (rawGrade: boolean) => {
          const req = {
            revision: token,
            frame: at,
            width,
            height,
            rawGrade,
            shuttle,
          };
          return pool
            ? pool.read(req, width * height * 1.5)
            : ipc<ArrayBuffer>("preview_frame", req);
        };
        const generation = ++serial;
        // Submit seeks before React processes the rest of the pointer event.
        // Only a project change needs a round trip before requesting pixels.
        const requestFrame = async () => {
          if (synced !== token) await ready;
          if (
            !alive ||
            token !== revision ||
            view !== tag ||
            (!useUI.getState().playing && wanted !== k)
          )
            return;
          const [data, raw] = await Promise.all([
            fetchFrame(fraction === 1),
            fraction > 0 && fraction < 1 ? fetchFrame(true) : undefined,
          ]);
          if (!alive || token !== revision || view !== tag) return;
          const sample: Cached = {
            project: new WeakRef(p),
            proxy: proxyRevision,
            data: new Uint8Array(data),
            raw: raw ? new Uint8Array(raw) : undefined,
            frame: at,
            split: fraction,
          };
          if (scrub && playing && !raw) gl?.prepare(sample.data, width, height);
          if (!cache.has(k)) {
            bytes += data.byteLength + (raw?.byteLength || 0);
            cache.set(k, sample);
            while (bytes > limit && cache.size > 1) {
              const [id, item] = cache.entries().next().value!;
              bytes -= item.data.byteLength + (item.raw?.byteLength || 0);
              cache.delete(id);
            }
          }
          if (wanted === k) {
            surface.dataset.cache = "render";
            show(sample, k, fraction);
          }
          notify();
        };
        void requestFrame()
          .catch((e) => {
            if (!alive || token !== revision || view !== tag || wanted !== k)
              return;
            if (/Preview changed|worker is busy/.test(String(e))) {
              refresh();
              return;
            }
            fail(String(e));
          })
          .finally(() => {
            running.delete(request);
            if (
              alive &&
              !useUI.getState().playing &&
              wanted &&
              last !== wanted &&
              (!running.size || serial === generation)
            )
              refresh();
          });
      }
    },
  };
}
export function CacheLine({
  project,
  total,
}: {
  project: Project;
  total: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const p = project,
      el = ref.current!,
      ctx = el.getContext("2d")!;
    const size = Math.min(16384, Math.max(1024, total)),
      step = size / total;
    el.width = size;
    const timeline = el.closest(".nle-content");
    let raf = 0,
      dirty = false;
    const paint = () => {
      raf = 0;
      if (timeline?.hasAttribute("data-zooming")) {
        dirty = true;
        return;
      }
      dirty = false;
      ctx.clearRect(0, 0, size, 3);
      const clips = p.tracks.flatMap((t) =>
        t.kind === "visual" && !t.muted
          ? t.clips.filter((c) => !c.disabled)
          : [],
      );
      for (const heavy of [false, true]) {
        ctx.fillStyle = heavy ? "#d25440" : "#d3a649";
        for (const c of clips)
          if (
            !!(
              c.look ||
              c.wheels ||
              c.curves ||
              c.adjustment ||
              c.text ||
              c.motion?.length
            ) === heavy
          )
            ctx.fillRect(c.start * step, 0, c.duration * step, 3);
      }
      ctx.fillStyle = "#56a87a";
      if (coverage?.project === p && coverage.tag === activeView)
        for (const f of coverage.frames)
          ctx.fillRect(f * step, 0, Math.max(1, step + 0.4), 3);
      // The common case is another frame for the same immutable snapshot.
      // Only re-check the active layers after an edit, undo or proxy change.
      const proxy = useUI.getState().proxyRevision;
      for (const [k, v] of cache) {
        if (!k.endsWith(activeView) || proxy !== v.proxy) continue;
        if (v.project.deref() !== p) {
          if (key(p, v.frame) + activeView !== k) continue;
          v.project = new WeakRef(p);
        }
        ctx.fillRect(v.frame * step, 0, Math.max(1, step + 0.4), 3);
      }
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const resume = () => {
      if (dirty) schedule();
    };
    paint();
    timeline?.addEventListener("zoomend", resume);
    window.addEventListener("mortar-cache", schedule);
    return () => {
      cancelAnimationFrame(raf);
      timeline?.removeEventListener("zoomend", resume);
      window.removeEventListener("mortar-cache", schedule);
    };
  }, [project, total]);
  return (
    <canvas
      height="3"
      aria-label="Green cached, yellow real time, red effect"
      ref={ref}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: "100%",
        height: 3,
        pointerEvents: "none",
      }}
    />
  );
}
