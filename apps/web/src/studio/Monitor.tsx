import { angles, cameraAt, cutAngle } from "./editor14";
import { MonitorOverlay } from "./MonitorOverlay";
import { at as curveValue } from "./animation";
import { TimecodeReadout } from "./Readouts";
import { presenter } from "./Preview";
import { lookPreview } from "./LookPreview";
import { useEffect, useRef, useState } from "react";
import { Play, Pause, SkipBack, SkipForward } from "lucide-react";
import {
  amplitude,
  transformAt,
  setTransform,
  end,
  sample,
  time,
  type Asset,
  type Project,
} from "./model";
import { dimensions, playable } from "./edits";
import { prune } from "./bus";
import {
  VU,
  Grades,
  channelStrip,
  armTransport,
  prepareTransport,
} from "./Signal";
import {
  subscribeMonitor,
  usePlayhead,
  ipc,
  error,
  ui,
  useUI,
  useProject,
  useDraft,
  monitorProject,
  seek,
  edit,
} from "./session";
let audio: AudioContext | undefined;
export async function play(direction = 1) {
  if (!audio) audio = new AudioContext({ sampleRate: 48000 });
  void audio.resume();
  await prepareTransport(audio);
  armTransport();
  const s = useUI.getState();
  const total = end(monitorProject());
  if (!total) return;
  ui({
    playing: true,
    shuttle: direction,
    frame:
      direction > 0 && s.frame >= total
        ? 0
        : direction < 0 && s.frame === 0
          ? total
          : s.frame,
  });
}
export function toggle() {
  if (useUI.getState().playing) ui({ playing: false });
  else play();
}
type Source = {
  el: HTMLVideoElement | HTMLAudioElement | HTMLImageElement;
  gain?: GainNode;
  stopping?: number;
  node?: MediaElementAudioSourceNode;
  url: string;
  strip?: ReturnType<typeof channelStrip>;
};
function hold(gain: AudioParam, t: number) {
  // Anchor the start explicitly. Otherwise a previous ramp may be the
  // only scheduled point when the decoder is restarted.
  const v = gain.value;
  gain.cancelScheduledValues(t);
  gain.setValueAtTime(v, t);
}
import { fadeBeforePause, rampSeconds, silence } from "./Signal";
function release(src: Source) {
  const el = src.el;
  if (
    !(el instanceof HTMLMediaElement) ||
    src.stopping !== undefined ||
    el.paused
  )
    return;
  if (!src.gain || !audio) {
    el.pause();
    return;
  }
  const gain = src.gain.gain,
    t = audio.currentTime;
  armTransport();
  hold(gain, t);
  fadeBeforePause(gain, t);
  const ctx = audio,
    deadline = performance.now() + 250;
  const finish = () => {
    // A busy audio device can lag behind the wall clock timer.
    if (
      performance.now() < deadline &&
      ctx.state === "running" &&
      ctx.currentTime < t + rampSeconds + 128 / ctx.sampleRate
    ) {
      src.stopping = window.setTimeout(finish, 4);
      return;
    }
    src.stopping = undefined;
    el.pause();
  };
  src.stopping = window.setTimeout(finish, 16);
}
export function Monitor() {
  const [zoom, Z] = useState(0),
    [guide, G] = useState(""),
    [pan, P] = useState({ x: 0, y: 0 });
  const space = useRef(false),
    panOrigin = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    function down(e: KeyboardEvent) {
      if (
        (e.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true]",
        )
      )
        return;
      if (e.code === "KeyD" && e.shiftKey && !e.repeat) {
        e.preventDefault();
        ui({ gradeBypass: !useUI.getState().gradeBypass });
      }
      if (e.code === "Space" && !e.altKey) space.current = true;
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") space.current = false;
    };
    const blur = () => {
      space.current = false;
      panOrigin.current = null;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);
  const [multiCam, showMulti] = useState(false);
  const [overlay, handles] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useProject((s) => s.project),
    draft = useDraft(),
    previewing = draft.base === current && !!draft.project,
    project = previewing ? draft.project! : current,
    s = useUI();
  const count = angles(project).length,
    available = !previewing && count >= 2 && count <= 4,
    quad = available && multiCam;
  const hit = useRef<
      { id: string; x: number; y: number; w: number; h: number }[]
    >([]),
    drag = useRef<{
      id: string;
      x: number;
      y: number;
      offsetX: number;
      offsetY: number;
    } | null>(null);
  useEffect(() => {
    const surface = canvas.current!,
      layer = document.createElement("canvas"),
      ctx = layer.getContext("2d")!;
    let fallback = false;
    const native = presenter(
      surface,
      (e) => {
        fallback = true;
        previous = null;
        wake();
        ui({ status: "Preview fallback: " + e });
      },
      () => {
        previous = null;
        wake();
      },
    );
    const screen = native.screen;
    let fitWidth = 0;
    const observer = new ResizeObserver(([entry]) => {
      fitWidth = Math.ceil(entry.contentRect.width * devicePixelRatio);
      previous = null;
      wake();
    });
    observer.observe(surface.parentElement!);
    let previous: unknown,
      idleFrame = -1,
      idleSelection = "",
      previousPaths: unknown,
      waiting = true;
    const cache = new Map<string, Source>();
    let last = performance.now(),
      carry = 0,
      raf = 0;
    const looks = lookPreview(() => {
      previous = null;
      wake();
    });
    const graded = document.createElement("canvas"),
      gradeCtx = graded.getContext("2d")!;
    const titleImages = new Map<string, HTMLImageElement | null>();
    const reversed = new Map<string, string>();
    const source = (
      id: string,
      a: Asset,
      audioOnly: boolean,
      c: import("./model").Clip,
      fps: number,
    ) => {
      const file = useUI.getState().paths[a.id];
      let url =
        monitorProject().proxyMode === "off" ? file?.original : file?.proxy;
      if (audioOnly && c.curves?.speed?.length) {
        const key = JSON.stringify([
          a.id,
          c.sourceIn,
          c.duration,
          c.speed,
          fps,
          c.maintainPitch,
          c.reverse,
          c.curves.speed,
        ]);
        if (!reversed.has(key)) {
          reversed.set(key, "");
          ipc<string>("ramp_audio", {
            project: playable(monitorProject()),
            clipId: c.id,
          })
            .then((path) => {
              reversed.set(key, window.__TAURI__.core.convertFileSrc(path));
              previous = null;
              wake();
            })
            .catch((e) => {
              reversed.delete(key);
              error(e);
            });
        }
        url = reversed.get(key) || "";
      } else if (c.reverse && a.kind !== "image") {
        const k = [a.id, c.sourceIn, c.duration, c.speed, fps, audioOnly].join(
          "/",
        );
        if (!reversed.has(k)) {
          reversed.set(k, "");
          ipc<string>("reverse_media", {
            id: a.id,
            start: c.sourceIn,
            duration: (c.duration * c.speed) / fps,
            audio: audioOnly,
          })
            .then((path) => {
              reversed.set(k, window.__TAURI__.core.convertFileSrc(path));
              previous = null;
              wake();
            })
            .catch(error);
        }
        url = reversed.get(k) || "";
      }
      if (!url) return;
      let v = cache.get(id);
      if (v?.url === url) return v;
      if (v?.el instanceof HTMLMediaElement) v.el.pause();
      v?.strip?.disconnect();
      v?.node?.disconnect();
      v?.gain?.disconnect();
      let el: Source["el"];
      if (a.kind === "image") el = new Image();
      else {
        el = document.createElement(audioOnly ? "audio" : "video");
        el.preload = "auto";
        el.muted = !audioOnly;
        if (el instanceof HTMLVideoElement) el.playsInline = true;
      }
      el.crossOrigin = "anonymous";
      el.src = url;
      v = { el, url };
      cache.set(id, v);
      return v;
    };
    let disposed = false;
    function wake() {
      if (!raf && !disposed) raf = requestAnimationFrame(draw);
    }
    function draw(now: number) {
      raf = 0;
      const p = playable(monitorProject()),
        st = useUI.getState(),
        total = end(p);
      if (st.playing) {
        carry += Math.max(0, Math.min(0.25, (now - last) / 1000)) * p.fps;
        const tick = Math.floor(carry);
        carry -= tick;
        if (tick) {
          const frame = usePlayhead.getState().frame + tick * st.shuttle;
          const stop = Math.min(st.rangeOut, total);
          if (
            st.loopRange &&
            st.rangeIn >= 0 &&
            stop > st.rangeIn &&
            (frame < st.rangeIn || frame >= stop)
          ) {
            const length = stop - st.rangeIn;
            usePlayhead.setState({
              frame:
                st.rangeIn +
                ((((frame - st.rangeIn) % length) + length) % length),
            });
          } else if (frame < 0 || frame >= total)
            ui({ playing: false, frame: Math.max(0, Math.min(total, frame)) });
          else usePlayhead.setState({ frame });
        }
      } else carry = 0;
      last = now;
      const { playing, shuttle } = useUI.getState(),
        frame = usePlayhead.getState().frame,
        f = frame === total ? Math.max(0, total - 1) : frame,
        [pw, ph] = dimensions(p),
        useNative = !fallback && !st.legacy && !drag.current,
        fit =
          surface.parentElement?.dataset.zoom === "0" &&
          !document.fullscreenElement &&
          fitWidth > 0,
        factor = Math.min(
          1,
          (useNative ? 1920 : 1280) / Math.max(pw, ph),
          fit ? fitWidth / pw : 1,
        ),
        w = Math.max(4, Math.round((pw * factor * st.previewFactor) / 4) * 4),
        h = Math.max(2, Math.round((ph * factor * st.previewFactor) / 2) * 2);
      if (
        !playing &&
        !waiting &&
        !drag.current &&
        previousPaths === st.paths &&
        previous === p &&
        idleFrame === frame &&
        idleSelection === st.selected
      ) {
        return;
      }
      previous = p;
      previousPaths = st.paths;
      idleFrame = playing ? -1 : frame;
      idleSelection = st.selected;
      waiting = false;
      if (surface.width !== w || surface.height !== h) {
        surface.width = layer.width = w;
        surface.height = layer.height = h;
        if (screen.canvas !== surface) {
          screen.canvas.width = w;
          screen.canvas.height = h;
        }
      }
      if (useNative) native.draw(monitorProject(), f);
      else {
        screen.fillStyle = "#000";
        screen.fillRect(0, 0, w, h);
      }
      hit.current = [];
      const alive = new Set<string>();
      prune(p.tracks.map((t) => t.id));
      const solo = p.tracks.some((t) => t.kind === "audio" && t.solo);
      for (const t of p.tracks) {
        const sound = t.kind === "audio";
        if (t.muted || (sound && solo && !t.solo)) continue;
        const layers = t.clips
          .map((c) => ({ c, s: sample(p, c, f) }))
          .filter((v) => v.s)
          .sort((x, y) => x.c.start - y.c.start);
        if (!sound && useNative) {
          if (!t.locked)
            for (const { c, s } of layers) {
              if (!s) continue;
              const a = p.assets.find((v) => v.id === c.assetId),
                pose = transformAt(c, s.local);
              const iw = a?.width || w,
                ih = a?.height || h,
                k = Math.min(w / iw, h / ih) * pose.scale;
              hit.current.push({
                id: c.id,
                x: pose.x * w,
                y: pose.y * h,
                w: iw * k,
                h: ih * k,
              });
            }
          continue;
        }
        if (!sound) ctx.clearRect(0, 0, w, h);
        for (const { c, s } of layers) {
          if (!s || c.disabled) continue;
          const a = p.assets.find((a) => a.id === c.assetId);
          let drawable: CanvasImageSource | undefined;
          if (a) {
            const src = source(c.id, a, sound, c, p.fps);
            if (!src) continue;
            alive.add(c.id);
            const el = src.el;
            if (el instanceof HTMLMediaElement) {
              if (sound) {
                if (!playing || shuttle <= 0) {
                  release(src);
                  continue;
                }
                if (src.stopping !== undefined) {
                  clearTimeout(src.stopping);
                  src.stopping = undefined;
                }
              }
              const starting = el.paused;
              el.preservesPitch = c.maintainPitch;
              const ramp = sound && !!c.curves?.speed?.length;
              const offset = ramp
                  ? s.local / p.fps
                  : (c.reverse ? 0 : c.sourceIn) + (s.local * c.speed) / p.fps,
                rate = (ramp ? 1 : c.speed) * s.rate;
              el.playbackRate = Math.min(
                16,
                Math.max(0.0625, rate * Math.abs(shuttle)),
              );
              if (
                el.readyState >= 1 &&
                !el.seeking &&
                Math.abs(el.currentTime - offset) >
                  (playing && shuttle > 0 ? 0.12 : 0.001 / p.fps)
              )
                el.currentTime = Math.max(
                  0,
                  Math.min(
                    (ramp ? c.duration / p.fps : a.durationSec) - 0.001,
                    offset,
                  ),
                );
              if ((!playing || shuttle < 0) && !el.paused) el.pause();
              if (sound && audio) {
                if (!src.node) {
                  src.gain = audio.createGain();
                  src.node = audio.createMediaElementSource(el);
                  src.strip = channelStrip(audio, src.node, src.gain);
                }
                src.strip!.set(c, t.id, t.mix, p.master, f);
                const level = (n: number) => {
                  const x = sample(p, c, n);
                  if (!x) return 0;
                  return (
                    amplitude(c, x.local) *
                    (x.effect === "power"
                      ? x.incoming
                        ? Math.sin((x.mix * Math.PI) / 2)
                        : Math.cos((x.mix * Math.PI) / 2)
                      : x.effect === "exponential"
                        ? (x.incoming ? x.mix : 1 - x.mix) ** 2
                        : 1)
                  );
                };
                const gain = src.gain!.gain;
                hold(gain, audio.currentTime);
                if (starting) {
                  armTransport();
                  gain.setValueAtTime(silence, audio.currentTime);
                  void el.play().catch(() => {});
                }
                gain.linearRampToValueAtTime(
                  level(f),
                  audio.currentTime + rampSeconds,
                );
                if (playing)
                  gain.linearRampToValueAtTime(
                    level(f + 1),
                    audio.currentTime + 1 / p.fps,
                  );
              }
              if (!sound && playing && shuttle > 0 && starting)
                void el.play().catch(() => {});
              if (el instanceof HTMLVideoElement && el.readyState >= 2)
                drawable = el;
              if (el.readyState < 2 || el.seeking) waiting = true;
            } else if (el.complete && el.naturalWidth) drawable = el;
            else waiting = true;
          }
          if (c.adjustment) drawable = screen.canvas;
          if (c.placeholder) {
            ctx.save();
            ctx.fillStyle = "#191a1c";
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = "#eceae6";
            ctx.font = "600 " + Math.max(12, h / 16) + "px sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(
              "#" + c.placeholder.index + "  /  " + c.placeholder.label,
              w / 2,
              h / 2,
            );
            ctx.restore();
            screen.drawImage(layer, 0, 0);
            continue;
          }
          if (sound || (!drawable && !c.text)) continue;
          ctx.save();
          const pose = transformAt(c, s.local);
          const fade =
            (c.fadeIn ? Math.min(1, s.local / c.fadeIn) : 1) *
            (c.fadeOut ? Math.min(1, (c.duration - s.local) / c.fadeOut) : 1);
          if (c.fadeBlack && (c.fadeIn || c.fadeOut)) {
            ctx.fillStyle = "black";
            ctx.fillRect(0, 0, w, h);
          }
          let alpha = c.opacity * fade,
            x = (drag.current?.id === c.id ? drag.current.x : pose.x) * w,
            y = (drag.current?.id === c.id ? drag.current.y : pose.y) * h;
          const u = s.mix,
            fx = s.effect,
            incoming = s.incoming;
          let zoom = 1;
          if (
            fx === "fade" ||
            fx === "morph" ||
            fx === "hblur" ||
            fx === "flash" ||
            fx === "zoomin" ||
            fx === "zoomout"
          ) {
            alpha *= incoming ? u : 1 - u;
            if (incoming) ctx.globalCompositeOperation = "lighter";
            if (fx === "hblur")
              ctx.filter = "blur(" + Math.sin(u * Math.PI) * w * 0.012 + "px)";
            if (fx === "zoomin" && !incoming) zoom = 1 + u;
            if (fx === "zoomout" && incoming) zoom = 2 - u;
          } else if (fx === "fadeblack" || fx === "fadewhite") {
            if (incoming !== u >= 0.5) {
              ctx.restore();
              continue;
            }
            const k = Math.abs(2 * u - 1);
            ctx.filter =
              fx === "fadeblack"
                ? "brightness(" + k + ")"
                : "contrast(" + k + ") brightness(1)";
            if (fx === "fadewhite")
              ctx.filter = "invert(1) brightness(" + k + ") invert(1)";
          } else if (
            incoming &&
            fx &&
            [
              "wipeleft",
              "wiperight",
              "diagonal",
              "circleopen",
              "circleclose",
            ].includes(fx)
          ) {
            ctx.beginPath();
            if (fx === "diagonal") {
              ctx.moveTo(0, 0);
              ctx.lineTo(w * u * 2, 0);
              ctx.lineTo(0, h * u * 2);
              ctx.closePath();
            } else if (fx.startsWith("circle")) {
              if (fx === "circleclose") ctx.rect(0, 0, w, h);
              ctx.arc(
                w / 2,
                h / 2,
                Math.hypot(w, h) * 0.5 * (fx === "circleopen" ? u : 1 - u),
                0,
                2 * Math.PI,
              );
            } else ctx.rect(fx === "wipeleft" ? w * (1 - u) : 0, 0, w * u, h);
            ctx.clip("evenodd");
          } else if (fx === "slideleft" && incoming) x += w * (1 - u);
          else if (fx === "slideright" && incoming) x -= w * (1 - u);
          else if (fx === "slideup" && incoming) y += h * (1 - u);
          else if (fx === "pushleft" || fx === "whip") {
            const t = fx === "whip" ? u * u * (3 - 2 * u) : u;
            x += w * (incoming ? 1 - t : -t);
          }
          if (zoom !== 1) {
            ctx.translate(w / 2, h / 2);
            ctx.scale(zoom, zoom);
            ctx.translate(-w / 2, -h / 2);
          }
          const rawFilter = ctx.filter;
          const split = st.gradeBypass
            ? w
            : st.compare
              ? Math.round((w * st.wipe) / 100)
              : 0;
          if (
            split < w &&
            drawable &&
            (c.exposure ||
              c.contrast !== 1 ||
              c.saturation !== 1 ||
              c.temperature)
          ) {
            ctx.filter =
              (ctx.filter === "none" ? "" : ctx.filter + " ") +
              "url(#grade-" +
              c.id +
              ")";
          }
          ctx.translate(x, y);
          ctx.rotate((pose.rotation * Math.PI) / 180);
          ctx.translate(-x, -y);
          ctx.globalAlpha = alpha;
          let ww = 0,
            hh = 0;
          if (drawable && (a || c.adjustment)) {
            const iw = a?.width || w,
              ih = a?.height || h;
            const scale = Math.min(w / iw, h / ih) * pose.scale;
            ww = iw * scale;
            hh =
              ih * scale * curveValue(c.curves?.stretchY || [], s.local, 1)[0];
            if (split > 0 && split < w) {
              // Keep the wipe fixed in screen space while the clip rotates or zooms.
              const transform = ctx.getTransform();
              ctx.save();
              ctx.resetTransform();
              ctx.beginPath();
              ctx.rect(0, 0, split, h);
              ctx.clip();
              ctx.setTransform(transform);
              ctx.filter = rawFilter;
              ctx.drawImage(drawable, x - ww / 2, y - hh / 2, ww, hh);
              ctx.restore();
              ctx.resetTransform();
              ctx.beginPath();
              ctx.rect(split, 0, w - split, h);
              ctx.clip();
              ctx.setTransform(transform);
            }
            if (split < w && c.look && c.intensity !== 0) {
              const gw = Math.max(
                  1,
                  Math.round(iw * Math.min(1, w / iw, h / ih)),
                ),
                gh = Math.max(1, Math.round(ih * Math.min(1, w / iw, h / ih)));
              if (graded.width !== gw || graded.height !== gh) {
                graded.width = gw;
                graded.height = gh;
              }
              gradeCtx.clearRect(0, 0, gw, gh);
              gradeCtx.filter = ctx.filter;
              ctx.filter = "none";
              gradeCtx.drawImage(drawable, 0, 0, gw, gh);
              drawable = looks.draw(graded, c.look, c.intensity ?? 1);
            }
            ctx.drawImage(drawable, x - ww / 2, y - hh / 2, ww, hh);
          } else {
            const rasterScale = c.motion?.length ? c.scale : pose.scale;
            const size = (c.fontSize * rasterScale * h) / 1080;
            const displayScale = pose.scale / Math.max(0.001, rasterScale);
            const key = JSON.stringify([
              c.fontId,
              c.text,
              c.color,
              size,
              pw,
              ph,
              c.titleStyle,
            ]);
            if (!titleImages.has(key)) {
              titleImages.set(key, null);
              ipc<string>("title_image", {
                id: c.fontId || "",
                text: c.text || "",
                color: c.color,
                size: Math.max(1, (c.fontSize * rasterScale * ph) / 1080),
                style: c.titleStyle || {},
                width: pw,
                height: ph,
              })
                .then((path) => {
                  const im = new Image();
                  im.crossOrigin = "anonymous";
                  im.onload = () => {
                    titleImages.set(key, im);
                    previous = null;
                    wake();
                  };
                  im.src = window.__TAURI__.core.convertFileSrc(path);
                })
                .catch(error);
            }
            const image = titleImages.get(key);
            if (image)
              ctx.drawImage(
                image,
                x - (w * displayScale) / 2,
                y - (h * displayScale) / 2,
                w * displayScale,
                h * displayScale,
              );
            const lines = (c.text || "").split("\n");
            ww = Math.min(
              w,
              Math.max(...lines.map((l) => l.length)) *
                size *
                displayScale *
                0.6,
            );
            hh = size * displayScale * 1.2 * lines.length;
          }
          ctx.restore();
          if (fx === "flash" && incoming) {
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            ctx.fillStyle =
              "rgba(255,255,255," + (1 - Math.abs(2 * u - 1)) ** 4 + ")";
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
          }
          if (!t.locked) hit.current.push({ id: c.id, x, y, w: ww, h: hh });
          if (c.id === st.selected && !playing) {
            ctx.strokeStyle = "#c8452d";
            ctx.lineWidth = 2;
            ctx.strokeRect(x - ww / 2, y - hh / 2, ww, hh);
          }
        }
        if (!sound) screen.drawImage(layer, 0, 0);
      }
      for (const [id, src] of cache) {
        if (
          !alive.has(id) &&
          src.el instanceof HTMLMediaElement &&
          !src.el.paused
        )
          release(src);
        if (!p.tracks.some((t) => t.clips.some((c) => c.id === id))) {
          src.strip?.disconnect();
          src.node?.disconnect();
          src.gain?.disconnect();
          cache.delete(id);
        }
      }
      if (!useNative) {
        native.legacy();
        window.dispatchEvent(new Event("mortar-frame"));
      }
      if (playing || waiting || drag.current) wake();
    }
    const unproject = useProject.subscribe(wake);
    const unDraft = useDraft.subscribe(() => {
      previous = null;
      wake();
    });
    const unUI = subscribeMonitor((next, prev) => {
      if (
        !next.playing &&
        !prev.playing &&
        next.frame !== prev.frame &&
        !fallback &&
        !next.legacy &&
        !drag.current &&
        surface.width % 4 === 0 &&
        surface.height % 2 === 0
      ) {
        const p = monitorProject();
        const f =
          next.frame === end(p) ? Math.max(0, next.frame - 1) : next.frame;
        native.draw(p, f);
      }
      if (next.playing && !prev.playing) {
        last = performance.now();
        carry = 0;
      }
      if (
        next.playing !== prev.playing ||
        next.selected !== prev.selected ||
        next.frame !== prev.frame ||
        next.paths !== prev.paths ||
        next.proxyRevision !== prev.proxyRevision ||
        next.gradeBypass !== prev.gradeBypass ||
        next.compare !== prev.compare ||
        next.wipe !== prev.wipe ||
        next.previewFactor !== prev.previewFactor ||
        next.legacy !== prev.legacy
      ) {
        previous = null;
        wake();
      }
    });
    wake();
    return () => {
      disposed = true;
      unproject();
      unDraft();
      unUI();
      cancelAnimationFrame(raf);
      observer.disconnect();
      native.close();
      looks.close();
      for (const src of cache.values()) {
        if (src.el instanceof HTMLMediaElement) src.el.pause();
        src.gain?.disconnect();
        src.strip?.disconnect();
        src.node?.disconnect();
      }
    };
  }, []);
  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / r.width,
      y: (e.clientY - r.top) / r.height,
    };
  };
  return (
    <section className="screen">
      <Grades
        clips={playable(project)
          .tracks.filter((t) => t.kind === "visual")
          .flatMap((t) => t.clips)}
      />
      <div className="monitor-head">
        <strong>{previewing ? "Draft preview" : "Program"}</strong>
        {available && (
          <button
            aria-label="Multicam View"
            aria-pressed={quad}
            onClick={() => showMulti(!quad)}
          >
            Multicam
          </button>
        )}
        <select
          aria-label="On-screen controls"
          value={overlay}
          onChange={(e) => handles(e.target.value)}
        >
          <option value="">Gizmo</option>
          <option>Transform</option>
          <option>Crop</option>
          <option>Mask</option>
          <option>Pen mask</option>
        </select>
        <select
          value={zoom}
          aria-label="Viewport zoom"
          onChange={(e) => {
            Z(+e.target.value);
            P({ x: 0, y: 0 });
          }}
        >
          <option value={0}>Fit</option>
          {[50, 100, 200].map((n) => (
            <option key={n} value={n}>
              {n}%
            </option>
          ))}
        </select>
        <select
          aria-label="Preview quality"
          value={s.previewFactor}
          onChange={(e) => ui({ previewFactor: +e.target.value })}
        >
          <option value={1}>Full</option>
          <option value={0.5}>1/2</option>
          <option value={0.25}>1/4</option>
        </select>
        <select
          aria-label="Monitor guides"
          value={guide}
          onChange={(e) => G(e.target.value)}
        >
          <option value="">Guides</option>
          <option value="grid">Grid</option>
          <option value="safe">Safe margins</option>
        </select>
        <button
          aria-pressed={s.gradeBypass}
          onClick={() => ui({ gradeBypass: !s.gradeBypass })}
          title="Grade bypass (Shift+D)"
        >
          Bypass
        </button>
        <button
          aria-pressed={s.compare}
          title="Compare before and after"
          onClick={() => ui({ compare: !s.compare, gradeBypass: false })}
        >
          A/B
        </button>
        {s.compare && (
          <input
            type="range"
            min="0"
            max="100"
            aria-label="Comparison wipe"
            value={s.wipe}
            onChange={(e) => ui({ wipe: +e.target.value })}
          />
        )}
        <button
          title="Fullscreen"
          onClick={(e) =>
            void (document.fullscreenElement
              ? document.exitFullscreen()
              : e.currentTarget.closest(".screen")?.requestFullscreen())
          }
        >
          Full screen
        </button>
        <span>{project.fps} FPS</span>
      </div>
      <div
        className="viewport"
        onPointerDownCapture={(e) => {
          if (!space.current) return;
          window.dispatchEvent(new Event("mortar-pan"));
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          panOrigin.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
        }}
        onPointerMove={(e) => {
          const a = panOrigin.current;
          if (a) P({ x: e.clientX - a.x, y: e.clientY - a.y });
        }}
        onLostPointerCapture={() => (panOrigin.current = null)}
      >
        <div
          className="plane10"
          data-zoom={zoom}
          style={{
            aspectRatio: dimensions(project).join(" / "),
            width: zoom
              ? (dimensions(project)[0] * zoom) / 100
              : "min(100cqw, calc(100cqh * " +
                dimensions(project)[0] / dimensions(project)[1] +
                "))",
            transform: "translate(" + pan.x + "px," + pan.y + "px)",
          }}
        >
          {quad && <Multicam project={project} />}
          {!quad && !previewing && !!overlay && !s.playing && (
            <MonitorOverlay
              mode={overlay}
              project={project}
              id={s.selected}
              frame={s.frame}
            />
          )}
          {guide && (
            <svg
              className="guides10"
              viewBox="0 0 300 300"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path
                vectorEffect="non-scaling-stroke"
                d={
                  guide === "safe"
                    ? "M15 15H285V285H15Z M30 30H270V270H30Z"
                    : "M100 0V300M200 0V300M0 100H300M0 200H300"
                }
              />
            </svg>
          )}
          {s.compare && !s.gradeBypass && (
            <i className="wipe10" style={{ left: s.wipe + "%" }} />
          )}
          <canvas
            aria-label="Program preview"
            ref={canvas}
            style={{ aspectRatio: dimensions(project).join(" / ") }}
            onPointerDown={(e) => {
              if (previewing) return;
              const pt = pos(e),
                w = e.currentTarget.width,
                h = e.currentTarget.height;
              const hbox = [...hit.current]
                .reverse()
                .find(
                  (hb) =>
                    Math.abs(pt.x * w - hb.x) <= hb.w / 2 &&
                    Math.abs(pt.y * h - hb.y) <= hb.h / 2,
                );
              if (!hbox) return;
              ui({
                selected: hbox.id,
                playing: false,
                panel: "Clip",
                marker: "",
                join: "",
              });
              drag.current = {
                id: hbox.id,
                x: hbox.x / w,
                y: hbox.y / h,
                offsetX: pt.x - hbox.x / w,
                offsetY: pt.y - hbox.y / h,
              };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d) {
                const pt = pos(e);
                d.x = Math.max(0, Math.min(1, pt.x - d.offsetX));
                d.y = Math.max(0, Math.min(1, pt.y - d.offsetY));
              }
            }}
            onPointerCancel={() => (drag.current = null)}
            onPointerUp={() => {
              const d = drag.current;
              drag.current = null;
              if (d)
                edit((p) => {
                  const c = p.tracks
                    .flatMap((t) => t.clips)
                    .find((c) => c.id === d.id);
                  if (c?.motion?.length) {
                    const at = Math.max(
                      0,
                      Math.min(
                        c.duration - 1,
                        useUI.getState().frame - c.start,
                      ),
                    );
                    setTransform(c, { ...transformAt(c, at), x: d.x, y: d.y });
                  } else if (c) {
                    c.x = d.x;
                    c.y = d.y;
                  }
                });
            }}
          />
        </div>
      </div>
      <div className="transport3">
        <VU />
        <span>
          <TimecodeReadout fps={project.fps} />{" "}
          <small>/ {time(end(project), project.fps)}</small>
        </span>
        <button
          aria-label="Go to start"
          onClick={() => {
            ui({ playing: false });
            seek(0);
          }}
        >
          <SkipBack />
        </button>
        <button
          className="play3"
          aria-label={s.playing ? "Pause" : "Play"}
          onClick={toggle}
        >
          {s.playing ? <Pause /> : <Play />}
        </button>
        <button
          aria-label="Go to end"
          onClick={() => {
            ui({ playing: false });
            seek(end(project));
          }}
        >
          <SkipForward />
        </button>
        <select
          aria-label="Canvas aspect"
          value={project.aspect}
          onChange={(e) =>
            edit((p) => {
              p.aspect = e.target.value as Project["aspect"];
            })
          }
        >
          {[
            "16:9",
            "9:16",
            "4:3",
            "1:1",
            ...(project.aspect === "custom" ? ["custom"] : []),
          ].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </div>
    </section>
  );
}

function Multicam({ project }: { project: Project }) {
  const grid = useRef<HTMLDivElement>(null);
  const choose = (i: number) =>
    edit((p) => cutAngle(p, Math.round(usePlayhead.getState().frame), i));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.repeat ||
        !/^([1-4])$/.test(e.key) ||
        (e.target as HTMLElement)?.closest?.(
          "input,textarea,select,[contenteditable=true]",
        ) ||
        document.querySelector("dialog[open]")
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      choose(+e.key - 1);
    };
    let raf = 0;
    function refresh() {
      const state = useUI.getState(),
        frame = usePlayhead.getState().frame;
      const list = cameraAt(project, frame),
        active = list.reduce((last, c, i) => (c && !c.disabled ? i : last), -1);
      grid.current?.querySelectorAll("video").forEach((v, i) => {
        const c = list[i],
          el = v.parentElement as HTMLButtonElement;
        el.disabled = !c;
        el.setAttribute("aria-pressed", String(i === active));
        v.hidden = !c;
        if (!c) return v.pause();
        const paths = state.paths[c.assetId!],
          url = paths?.proxy || paths?.original;
        if (!url) return;
        if (v.dataset.url !== url) {
          v.src = url;
          v.dataset.url = url;
        }
        const local = frame - c.start,
          at =
            c.sourceIn +
            ((c.reverse ? c.duration - 1 - local : local) * c.speed) /
              project.fps;
        const run = state.playing && !c.reverse && state.shuttle > 0;
        if (
          !v.seeking &&
          Math.abs(v.currentTime - at) > (run ? 0.09 : 0.5 / project.fps)
        )
          v.currentTime = Math.max(0, at);
        if (run) {
          v.playbackRate = Math.max(0.1, Math.min(8, c.speed * state.shuttle));
          if (v.paused) void v.play().catch(() => {});
        } else v.pause();
      });
      raf = requestAnimationFrame(refresh);
    }
    refresh();
    window.addEventListener("keydown", key, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", key, true);
    };
  }, [project]);
  return (
    <div ref={grid} className="angles14">
      {angles(project).map((t, i) => (
        <button
          key={t.id}
          aria-label={"Angle " + (i + 1)}
          onClick={() => choose(i)}
        >
          <video muted playsInline preload="auto" />
          <b>{i + 1}</b>
        </button>
      ))}
    </div>
  );
}
