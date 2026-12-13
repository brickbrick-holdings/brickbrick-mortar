import { displayText, clockTime } from "@mortar/timeline-schema";
import { useEffect, useRef, useState } from "react";
import { Maximize, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import {
  alpha,
  entrance,
  fonts,
  endFrame,
  getClip,
  roles,
  tc,
  writable,
  type Project,
  type Clip,
  type Asset,
} from "@mortar/timeline-schema";
import { edit, ui, useEditor, useUI, seek } from "./store";

let audioContext: AudioContext | undefined;
const url = (id: string) => "/api/assets/" + id + "/proxy";
type Media = HTMLImageElement | HTMLVideoElement | HTMLAudioElement;
function mediaFor(a: Asset): Media {
  if (a.kind === "image") {
    const img = new Image();
    img.src = url(a.id);
    return img;
  }
  const el = document.createElement(a.kind === "video" ? "video" : "audio");
  el.preload = "auto";
  el.src = url(a.id);
  if (el instanceof HTMLVideoElement) el.playsInline = true;
  return el;
}
export function togglePlay() {
  const s = useUI.getState(),
    end = endFrame(useEditor.getState().project);
  if (!end) return;
  if (!s.playing) {
    audioContext ??= new AudioContext();
    void audioContext.resume().catch(() => {});
  }
  ui({
    playing: !s.playing,
    shuttle: 1,
    frame: !s.playing && s.frame >= end ? 0 : s.frame,
  });
}
export default function Preview() {
  const doc = useEditor((s) => s.project),
    { frame, playing, selected } = useUI();
  const greenCanvas = useRef<HTMLCanvasElement | null>(null);
  const ref = useRef<HTMLCanvasElement>(null),
    container = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    id: string;
    mode: "move" | "scale" | "rotate";
    x: number;
    y: number;
    c: Clip;
    dx: number;
    dy: number;
    scale: number;
    rotation: number;
  } | null>(null);
  const bounds = useRef<
    { id: string; x: number; y: number; w: number; h: number }[]
  >([]);
  const [handles, setHandles] = useState(true);
  const show = useRef(true);
  show.current = handles;
  useEffect(() => {
    const surface = ref.current!,
      ctx = surface.getContext("2d")!;
    const media = new Map<
      string,
      { assetId: string; el: Media; gain?: GainNode }
    >();
    let raf = 0,
      wasPlaying = false,
      lastTime = 0,
      carry = 0;
    let lastProject: Project | undefined;
    const draw = (now: number) => {
      const p = useEditor.getState().project;
      const st = useUI.getState();
      const w = p.aspect === "16:9" ? 1280 : 720,
        h = p.aspect === "9:16" ? 1280 : 720;
      if (surface.width !== w || surface.height !== h) {
        surface.width = w;
        surface.height = h;
      }
      if (lastProject !== p) {
        for (const [key, { el }] of media) {
          if (!getClip(p, key)) {
            if (el instanceof HTMLMediaElement) {
              el.pause();
              el.removeAttribute("src");
              el.load();
            }
            media.get(key)?.gain?.disconnect();
            media.delete(key);
          }
        }
        lastProject = p;
      }
      const end = endFrame(p);
      if (st.playing && wasPlaying) {
        carry += Math.max(0, (now - lastTime) / 1000) * p.fps;
        const tick = Math.floor(carry);
        carry -= tick;
        if (tick) {
          const next = Math.max(0, Math.min(end, st.frame + tick * st.shuttle));
          ui({ frame: next, playing: st.shuttle < 0 ? next > 0 : next < end });
        }
      } else carry = 0;
      wasPlaying = st.playing;
      lastTime = now;
      const { frame: head, playing: run, selected: id } = useUI.getState(),
        f = head === end && end ? end - 1 : head;
      ctx.fillStyle = "#08090a";
      ctx.fillRect(0, 0, w, h);
      const active = new Set<string>();
      bounds.current = [];
      for (const role of roles) {
        const track = p.tracks.find((t) => t.role === role)!;
        if (track.muted) continue;
        for (const c of track.clips.filter(
          (c) =>
            c.start <= f &&
            c.start +
              c.duration +
              (c.crossfadeOut ? Math.ceil(0.03 * p.fps) : 0) >
              f,
        )) {
          const local = f - c.start,
            a = p.assets.find((a) => a.id === c.assetId);
          let drawable: CanvasImageSource | undefined;
          if (a) {
            let src = media.get(c.id);
            if (!src || src.assetId !== a.id) {
              if (src?.el instanceof HTMLMediaElement) src.el.pause();
              src = { assetId: a.id, el: mediaFor(a) };
              media.set(c.id, src);
            }
            active.add(c.id);
            const el = src.el;
            if (el instanceof HTMLMediaElement) {
              const target = c.sourceIn + (local * c.speed) / p.fps;
              if (
                el.readyState >= 1 &&
                !el.seeking &&
                Math.abs(el.currentTime - target) > (run ? 0.13 : 0.012)
              ) {
                try {
                  el.currentTime = target;
                } catch {
                  /* metadata is loading */
                }
              }
              el.playbackRate = c.speed;
              const level =
                c.gain *
                (local >= c.duration
                  ? Math.max(0, 1 - (local - c.duration) / (0.03 * p.fps))
                  : 1) *
                Math.max(
                  0,
                  Math.min(
                    1,
                    c.fadeIn ? local / c.fadeIn : 1,
                    c.fadeOut ? (c.duration - local) / c.fadeOut : 1,
                  ),
                );
              if (a.hasAudio && audioContext && !src.gain) {
                const gain = audioContext.createGain();
                audioContext.createMediaElementSource(el).connect(gain);
                gain.connect(audioContext.destination);
                src.gain = gain;
              }
              if (src.gain) {
                src.gain.gain.value = level;
                el.volume = 1;
              } else el.volume = Math.min(1, level);
              el.muted = c.gain === 0;
              if (run && st.shuttle > 0 && el.paused && !el.ended)
                void el.play().catch(() => {});
              else if ((!run || st.shuttle < 0) && !el.paused) el.pause();
              if (el instanceof HTMLVideoElement && el.readyState >= 2)
                drawable = el;
            } else if (el.complete && el.naturalWidth) drawable = el;
          }
          if (local >= c.duration || (!drawable && c.text === null)) continue;
          const g = gesture.current?.id === c.id ? gesture.current : null,
            x = (g ? g.dx : c.x) * w,
            y = (g ? g.dy : c.y) * h,
            scale = g ? g.scale : c.scale;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(((g ? g.rotation : c.rotation) * Math.PI) / 180);
          ctx.scale(scale, scale);
          ctx.globalAlpha = alpha(c, local);
          let ww = 0,
            hh = 0;
          if (drawable && a) {
            const fit = Math.min(w / a.width, h / a.height);
            ww = a.width * fit;
            hh = a.height * fit;
            const source = drawable as HTMLVideoElement | HTMLImageElement;
            const sw =
                source instanceof HTMLVideoElement
                  ? source.videoWidth
                  : source.naturalWidth,
              sh =
                source instanceof HTMLVideoElement
                  ? source.videoHeight
                  : source.naturalHeight;
            ctx.filter = "saturate(" + (c.saturation ?? 1) + ")";
            let visual: CanvasImageSource = drawable;
            if (c.keyGreen) {
              const cache =
                greenCanvas.current ??
                (greenCanvas.current = document.createElement("canvas"));
              cache.width = Math.min(sw, 640);
              cache.height = Math.max(1, Math.round((cache.width * sh) / sw));
              const k = cache.getContext("2d", { willReadFrequently: true })!;
              k.drawImage(drawable, 0, 0, cache.width, cache.height);
              const image = k.getImageData(0, 0, cache.width, cache.height);
              for (let j = 0; j < image.data.length; j += 4) {
                const d = image.data;
                if (
                  d[j + 1] > 60 &&
                  d[j + 1] > d[j] * 1.5 &&
                  d[j + 1] > d[j + 2] * 1.5
                )
                  d[j + 3] = 0;
              }
              k.putImageData(image, 0, 0);
              visual = cache;
            }
            ctx.drawImage(
              visual,
              (c.keyGreen ? greenCanvas.current!.width : sw) * c.crop,
              (c.keyGreen ? greenCanvas.current!.height : sh) * c.crop,
              (c.keyGreen ? greenCanvas.current!.width : sw) * (1 - 2 * c.crop),
              (c.keyGreen ? greenCanvas.current!.height : sh) *
                (1 - 2 * c.crop),
              -ww / 2,
              -hh / 2,
              ww,
              hh,
            );
          } else {
            const size = (c.fontSize * h) / 1080;
            const anim = entrance(c, local, p.fps);
            ctx.globalAlpha *= anim.opacity;
            ctx.translate(0, anim.shift * size);
            ctx.scale(anim.scale, anim.scale);
            ctx.font =
              (c.bold ? "bold " : "normal ") +
              size +
              'px "' +
              fonts[c.font] +
              '"';
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            const lines = displayText(p, c, f).split(/\r?\n/);
            ww = Math.max(1, ...lines.map((s) => ctx.measureText(s).width));
            hh = size * 1.2 * lines.length;
            if (c.box) {
              ctx.fillStyle = "rgba(17,17,17,.8)";
              ctx.fillRect(
                -ww / 2 - size * 0.12,
                -hh / 2,
                ww + size * 0.24,
                hh,
              );
            }
            ctx.fillStyle = c.color;
            lines.forEach((s, i) =>
              ctx.fillText(s, 0, (i - (lines.length - 1) / 2) * size * 1.2),
            );
          }
          ctx.restore();
          if (g) {
            ctx.save();
            ctx.strokeStyle = "#C8452D";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            if (Math.abs(g.dx - 0.5) < 0.015) {
              ctx.moveTo(w / 2, 0);
              ctx.lineTo(w / 2, h);
            }
            if (Math.abs(g.dy - 0.5) < 0.015) {
              ctx.moveTo(0, h / 2);
              ctx.lineTo(w, h / 2);
            }
            ctx.stroke();
            ctx.restore();
          }
          if (!track.locked)
            bounds.current.push({
              id: c.id,
              x,
              y,
              w: ww * scale,
              h: hh * scale,
            });
          if (c.id === id && show.current && !run) {
            ctx.save();
            ctx.strokeStyle = "#C8452D";
            ctx.lineWidth = 2;
            ctx.strokeRect(
              x - (ww * scale) / 2,
              y - (hh * scale) / 2,
              ww * scale,
              hh * scale,
            );
            ctx.fillStyle = "#C8452D";
            ctx.fillRect(
              x + (ww * scale) / 2 - 5,
              y + (hh * scale) / 2 - 5,
              10,
              10,
            );
            ctx.restore();
          }
        }
      }
      for (const [key, { el }] of media)
        if (!active.has(key) && el instanceof HTMLMediaElement && !el.paused)
          el.pause();
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      for (const { el } of media.values())
        if (el instanceof HTMLMediaElement) {
          el.pause();
          el.removeAttribute("src");
          el.load();
        }
    };
  }, []);
  const position = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) / r.width,
      y: (e.clientY - r.top) / r.height,
    };
  };
  return (
    <section className="monitor panel">
      <div className="stage" ref={container}>
        <canvas
          ref={ref}
          aria-label="Program preview. Drag a layer to reposition it"
          className={
            doc.aspect === "16:9"
              ? "wide"
              : doc.aspect === "1:1"
                ? "square"
                : "tall"
          }
          onPointerDown={(e) => {
            if (!show.current) return;
            const pt = position(e),
              el = e.currentTarget,
              px = pt.x * el.width,
              py = pt.y * el.height;
            const hit = bounds.current
              .slice()
              .reverse()
              .find(
                (b) =>
                  Math.abs(px - b.x) <= b.w / 2 + 8 &&
                  Math.abs(py - b.y) <= b.h / 2 + 8,
              );
            if (!hit) return;
            const c = getClip(doc, hit.id)!.c;
            const corner =
              Math.abs(px - hit.x - hit.w / 2) < 16 &&
              Math.abs(py - hit.y - hit.h / 2) < 16;
            ui({ selected: c.id, playing: false });
            window.dispatchEvent(new Event("inspect-clip"));
            gesture.current = {
              id: c.id,
              c: { ...c },
              mode: e.altKey ? "rotate" : corner ? "scale" : "move",
              x: pt.x,
              y: pt.y,
              dx: c.x,
              dy: c.y,
              scale: c.scale,
              rotation: c.rotation,
            };
            el.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const g = gesture.current;
            if (!g) return;
            const pt = position(e);
            if (g.mode === "move") {
              g.dx = Math.min(1, Math.max(0, g.c.x + pt.x - g.x));
              g.dy = Math.min(1, Math.max(0, g.c.y + pt.y - g.y));
            }
            if (g.mode === "scale") {
              const radius = Math.hypot(g.x - g.c.x, g.y - g.c.y) || 1;
              g.scale = Math.min(
                4,
                Math.max(
                  0.05,
                  (g.c.scale * Math.hypot(pt.x - g.c.x, pt.y - g.c.y)) / radius,
                ),
              );
            }
            if (g.mode === "rotate")
              g.rotation = Math.max(
                -180,
                Math.min(180, g.c.rotation + (pt.x - g.x) * 360),
              );
          }}
          onPointerCancel={() => {
            gesture.current = null;
          }}
          onPointerUp={() => {
            const g = gesture.current;
            if (!g) return;
            gesture.current = null;
            if (
              g.dx !== g.c.x ||
              g.dy !== g.c.y ||
              g.scale !== g.c.scale ||
              g.rotation !== g.c.rotation
            )
              edit((p) =>
                Object.assign(writable(p, g.id).c, {
                  x: g.dx,
                  y: g.dy,
                  scale: g.scale,
                  rotation: g.rotation,
                }),
              );
          }}
        />
      </div>
      <div className="transport">
        <span className="tc">
          {clockTime(frame, doc.fps)}{" "}
          <small>/ {clockTime(endFrame(doc), doc.fps)}</small>
        </span>
        <div className="transport-buttons">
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
            className="play"
            aria-label={playing ? "Pause" : "Play"}
            onClick={togglePlay}
          >
            {playing ? <Pause /> : <Play />}
          </button>
          <button
            aria-label="Go to end"
            onClick={() => {
              ui({ playing: false });
              seek(endFrame(doc));
            }}
          >
            <SkipForward />
          </button>
        </div>
        <select
          aria-label="Canvas aspect ratio"
          value={doc.aspect}
          onChange={(e) =>
            edit((p) => {
              p.aspect = e.target.value as Project["aspect"];
            })
          }
        >
          {["16:9", "9:16", "1:1"].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <div className="view-tools">
          <button
            title="Show layer handles"
            aria-pressed={handles}
            onClick={() => setHandles(!handles)}
          >
            Handles
          </button>
          <button
            title="Fullscreen preview"
            onClick={() => void container.current?.requestFullscreen()}
          >
            <Maximize />
          </button>
        </div>
      </div>
    </section>
  );
}
