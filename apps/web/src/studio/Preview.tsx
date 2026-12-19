import { useEffect, useRef } from "react";
import { sample, type Project, type Clip } from "./model";
import { playable } from "./edits";
import { ipc, useUI } from "./session";

const cache = new Map<string, { frame: number; image: ImageBitmap }>();
let bytes = 0;
// Only present cache coverage for the current resolution and compare view.
let activeView = "";
const limit = 128 * 1024 * 1024;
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
  screen: CanvasRenderingContext2D,
  fail: (reason: string) => void,
  refresh: () => void,
) {
  let alive = true,
    pending = false,
    last = "",
    current: Project | undefined;
  void ipc<string>("graphics_driver")
    .then((name) => (surface.dataset.gpu = name))
    .catch(() => {});
  const show = (image: ImageBitmap, k: string) => {
    if (k === last) return;
    screen.drawImage(image, 0, 0, surface.width, surface.height);
    surface.dataset.presented = String(
      Number(surface.dataset.presented || 0) + 1,
    );
    last = k;
    window.dispatchEvent(new Event("mortar-frame"));
  };
  return {
    close() {
      alive = false;
    },
    draw(p: Project, f: number) {
      current = p;
      const { compare, wipe, gradeBypass } = useUI.getState();
      const fraction = gradeBypass ? 1 : compare ? wipe / 100 : 0;
      const view = "@" + surface.width + "x" + surface.height + "/" + fraction;
      if (view !== activeView) {
        activeView = view;
        window.dispatchEvent(new Event("mortar-cache"));
      }
      const k = key(p, f) + view,
        cached = cache.get(k);
      if (cached) {
        cache.delete(k);
        cache.set(k, cached);
        show(cached.image, k);
        return;
      }
      if (pending) return;
      const tracks = p.tracks
        .filter((t) => t.kind === "visual" && !t.muted)
        .map((t) => ({ ...t, clips: t.clips.filter((c) => sample(p, c, f)) }));
      const width = surface.width,
        height = surface.height;
      pending = true;
      const render = (raw: boolean) =>
        ipc<ArrayBuffer>("preview_frame", {
          project: {
            ...p,
            assets: [],
            markers: [],
            editDna: undefined,
            shotIndex: undefined,
            tracks: raw
              ? tracks.map((t) => ({
                  ...t,
                  clips: t.clips.map((c) => ({
                    ...c,
                    exposure: 0,
                    saturation: 1,
                    temperature: 0,
                    contrast: 1,
                    look: "",
                    wheels: undefined,
                    colorCurves: undefined,
                    curves: Object.fromEntries(
                      Object.entries(c.curves || {}).filter(
                        ([k]) =>
                          ![
                            "exposure",
                            "temperature",
                            "saturation",
                            "contrast",
                            "intensity",
                          ].includes(k),
                      ),
                    ),
                  })),
                }))
              : tracks,
          },
          frame: f,
          width,
          height,
        });
      void render(fraction === 1)
        .then(async (data) => {
          if (fraction > 0 && fraction < 1) {
            const left = new Uint8Array(await render(true)),
              target = new Uint8Array(data),
              n = Math.round(width * fraction) * 4;
            for (let row = 0; row < height; row++) {
              const offset = row * width * 4;
              target.set(left.subarray(offset, offset + n), offset);
            }
          }
          const bitmap = await createImageBitmap(
            new ImageData(new Uint8ClampedArray(data), width, height),
          );
          if (!alive) {
            bitmap.close();
            return;
          }
          bytes += width * height * 4;
          cache.set(k, { frame: f, image: bitmap });
          while (bytes > limit && cache.size > 1) {
            const [id, item] = cache.entries().next().value!;
            bytes -= item.image.width * item.image.height * 4;
            item.image.close();
            cache.delete(id);
          }
          if (
            current === p &&
            view === activeView &&
            (useUI.getState().playing || useUI.getState().frame === f)
          ) {
            show(bitmap, k);
          }
          window.dispatchEvent(new Event("mortar-cache"));
        })
        .catch((e) => {
          if (alive) fail(String(e));
        })
        .finally(() => {
          pending = false;
          if (alive && !useUI.getState().playing) refresh();
        });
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
      for (const [k, v] of cache)
        if (k.endsWith(activeView) && key(p, v.frame) + activeView === k)
          ctx.fillRect(v.frame * step, 0, Math.max(1, step + 0.4), 3);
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
