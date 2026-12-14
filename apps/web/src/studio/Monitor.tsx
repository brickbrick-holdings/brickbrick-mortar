import { useEffect, useRef } from "react";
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
import { VU, Grades, channelStrip } from "./Signal";
import { ipc, error, ui, useUI, useProject, seek, edit } from "./session";
let audio: AudioContext | undefined;
export function play(direction = 1) {
  if (!audio) audio = new AudioContext();
  void audio.resume();
  const s = useUI.getState();
  const total = end(useProject.getState().project);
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
  node?: MediaElementAudioSourceNode;
  url: string;
  strip?: ReturnType<typeof channelStrip>;
};
export function Monitor() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const project = useProject((s) => s.project),
    s = useUI();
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
      screen = surface.getContext("2d")!,
      layer = document.createElement("canvas"),
      ctx = layer.getContext("2d")!;
    let previous: unknown,
      idleFrame = -1,
      idleSelection = "",
      waiting = true;
    const cache = new Map<string, Source>();
    let last = performance.now(),
      carry = 0,
      raf = 0;
    const reversed = new Map<string, string>();
    const source = (
      id: string,
      a: Asset,
      audioOnly: boolean,
      c: import("./model").Clip,
      fps: number,
    ) => {
      let url = useUI.getState().paths[a.id]?.proxy;
      if (c.reverse && a.kind !== "image") {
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
    function draw(now: number) {
      const p = playable(useProject.getState().project),
        st = useUI.getState(),
        total = end(p);
      if (st.playing) {
        carry += Math.min(0.25, (now - last) / 1000) * p.fps;
        const tick = Math.floor(carry);
        carry -= tick;
        if (tick) {
          const frame = st.frame + tick * st.shuttle;
          ui({
            frame: Math.max(0, Math.min(total, frame)),
            playing: frame >= 0 && frame < total,
          });
        }
      } else carry = 0;
      last = now;
      const { frame, playing, shuttle } = useUI.getState(),
        f = Math.min(frame, Math.max(0, total - 1)),
        [pw, ph] = dimensions(p),
        factor = Math.min(1, 1280 / Math.max(pw, ph)),
        w = Math.max(1, Math.round(pw * factor)),
        h = Math.max(1, Math.round(ph * factor));
      if (
        !playing &&
        !waiting &&
        !drag.current &&
        previous === p &&
        idleFrame === frame &&
        idleSelection === st.selected
      ) {
        raf = requestAnimationFrame(draw);
        return;
      }
      previous = p;
      idleFrame = playing ? -1 : frame;
      idleSelection = st.selected;
      waiting = false;
      if (surface.width !== w || surface.height !== h) {
        surface.width = layer.width = w;
        surface.height = layer.height = h;
      }
      screen.fillStyle = "#000";
      screen.fillRect(0, 0, w, h);
      hit.current = [];
      const alive = new Set<string>();
      const solo = p.tracks.some((t) => t.kind === "audio" && t.solo);
      for (const t of p.tracks) {
        const sound = t.kind === "audio";
        if (t.muted || (sound && solo && !t.solo)) continue;
        const layers = t.clips
          .map((c) => ({ c, s: sample(p, c, f) }))
          .filter((v) => v.s)
          .sort((x, y) => x.c.start - y.c.start);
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
              el.preservesPitch = c.maintainPitch;
              const offset =
                  (c.reverse ? 0 : c.sourceIn) + (s.local * c.speed) / p.fps,
                rate = c.speed * s.rate;
              el.playbackRate = Math.max(0.0625, rate);
              if (
                el.readyState >= 1 &&
                !el.seeking &&
                Math.abs(el.currentTime - offset) >
                  (playing && shuttle > 0 ? 0.12 : 0.014)
              )
                el.currentTime = Math.max(
                  0,
                  Math.min(a.durationSec - 0.001, offset),
                );
              if (playing && shuttle > 0 && el.paused)
                void el.play().catch(() => {});
              else if ((!playing || shuttle < 0) && !el.paused) el.pause();
              if (sound && audio) {
                if (!src.node) {
                  src.gain = audio.createGain();
                  src.node = audio.createMediaElementSource(el);
                  src.strip = channelStrip(audio, src.node, src.gain);
                }
                src.strip!.set(c);
                const level = (n: number) => {
                  const x = sample(p, c, n);
                  if (!x) return 0;
                  return (
                    amplitude(c, x.local) *
                    (x.effect === "power"
                      ? x.incoming
                        ? Math.sin((x.mix * Math.PI) / 2)
                        : Math.cos((x.mix * Math.PI) / 2)
                      : 1)
                  );
                };
                const gain = src.gain!.gain;
                gain.cancelScheduledValues(audio.currentTime);
                gain.setValueAtTime(level(f), audio.currentTime);
                if (playing)
                  gain.linearRampToValueAtTime(
                    level(f + 1),
                    audio.currentTime + 1 / p.fps,
                  );
              }
              if (el instanceof HTMLVideoElement && el.readyState >= 2)
                drawable = el;
              if (el.readyState < 2 || el.seeking) waiting = true;
            } else if (el.complete && el.naturalWidth) drawable = el;
            else waiting = true;
          }
          if (sound || (!drawable && !c.text)) continue;
          ctx.save();
          const pose = transformAt(c, s.local);
          let alpha = c.opacity,
            x = (drag.current?.id === c.id ? drag.current.x : pose.x) * w,
            y = (drag.current?.id === c.id ? drag.current.y : pose.y) * h;
          if (s.effect === "fade") {
            alpha *= s.incoming ? s.mix : 1 - s.mix;
            if (s.incoming) ctx.globalCompositeOperation = "lighter";
          } else if (s.effect === "fadeblack") {
            if (s.incoming !== s.mix >= 0.5) {
              ctx.restore();
              continue;
            }
            ctx.filter = "brightness(" + Math.abs(2 * s.mix - 1) + ")";
          } else if (s.effect === "wipeleft" && s.incoming) {
            ctx.beginPath();
            ctx.rect(w * (1 - s.mix), 0, w * s.mix, h);
            ctx.clip();
          } else if (s.effect === "slideleft")
            x += (s.incoming ? 1 - s.mix : -s.mix) * w;
          if (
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
          if (drawable && a) {
            const scale = Math.min(w / a.width, h / a.height) * pose.scale;
            ww = a.width * scale;
            hh = a.height * scale;
            ctx.drawImage(drawable, x - ww / 2, y - hh / 2, ww, hh);
          } else {
            const size = (c.fontSize * pose.scale * h) / 1080;
            ctx.fillStyle = c.color;
            ctx.font = size + "px Arial";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            const lines = (c.text || "").split("\n");
            hh = size * 1.2 * lines.length;
            ww = Math.max(...lines.map((line) => ctx.measureText(line).width));
            lines.forEach((line, i) =>
              ctx.fillText(
                line,
                x,
                y + (i - (lines.length - 1) / 2) * size * 1.2,
              ),
            );
          }
          ctx.restore();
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
          src.el.pause();
        if (!p.tracks.some((t) => t.clips.some((c) => c.id === id))) {
          src.strip?.disconnect();
          src.node?.disconnect();
          src.gain?.disconnect();
          cache.delete(id);
        }
      }
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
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
        <strong>Program</strong>
        <span>{project.fps} FPS</span>
      </div>
      <div className="viewport">
        <canvas
          aria-label="Program preview"
          ref={canvas}
          style={{ aspectRatio: dimensions(project).join(" / ") }}
          onPointerDown={(e) => {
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
                    Math.min(c.duration - 1, useUI.getState().frame - c.start),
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
      <div className="transport3">
        <VU />
        <span>
          {time(s.frame, project.fps)}{" "}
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
