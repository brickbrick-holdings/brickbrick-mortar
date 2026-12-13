import { useEffect, useRef, useState } from "react";
import {
  Film,
  Layers,
  Type,
  Captions,
  AudioLines,
  Music2,
  Lock,
  LockOpen,
  Volume2,
  VolumeX,
  Magnet,
  Scissors,
  Minus,
  Plus,
  Flag,
  Trash2,
} from "lucide-react";
import {
  roles,
  labels,
  endFrame,
  tc,
  split,
  trim,
  move,
  remove,
  getClip,
  insertAsset,
  type Clip,
  type Role,
} from "@cutroom/timeline-schema";
import { useEditor, useUI, ui, seek, edit } from "./store";
const icons = {
  video: Film,
  overlay: Layers,
  graphics: Type,
  captions: Captions,
  audio: AudioLines,
  music: Music2,
};
export function Wave({ peaks }: { peaks: number[] }) {
  const max = Math.max(0.001, ...peaks);
  return (
    <svg
      className="wave"
      preserveAspectRatio="none"
      viewBox={"0 0 " + peaks.length + " 50"}
      aria-hidden="true"
    >
      {peaks.map((p, i) => (
        <path
          key={i}
          d={"M" + i + " " + (25 - (22 * p) / max) + "v" + (44 * p) / max}
          stroke="currentColor"
          strokeWidth=".7"
        />
      ))}
    </svg>
  );
}
export function Timeline() {
  const p = useEditor((s) => s.project),
    { frame, selected } = useUI(),
    [zoom, setZoom] = useState(1),
    [snap, setSnap] = useState(true);
  const scroll = useRef<HTMLDivElement>(null),
    [viewport, setViewport] = useState(900),
    [ghost, setGhost] = useState<{
      id: string;
      start: number;
      duration: number;
    } | null>(null);
  const drag = useRef<{
    id: string;
    x: number;
    start: number;
    duration: number;
    edge: "in" | "out" | "move";
  } | null>(null);
  useEffect(() => {
    const ro = new ResizeObserver((entries) =>
      setViewport(entries[0].contentRect.width),
    );
    ro.observe(scroll.current!);
    return () => ro.disconnect();
  }, []);
  const label = viewport < 650 ? 98 : 128,
    end = endFrame(p),
    maxFrame = Math.max(
      p.fps * 16,
      Math.ceil(
        (Math.max(end, ...p.markers.map((m) => m.frame)) / p.fps + 2) / 2,
      ) *
        2 *
        p.fps,
    );
  const width = Math.max(180, (viewport - label - 2) * zoom),
    ppf = width / maxFrame;
  const quantize = (n: number, id?: string) => {
    const rounded = Math.max(0, Math.round(n));
    if (!snap) return rounded;
    const pts = [
      frame,
      ...p.markers.map((m) => m.frame),
      ...p.tracks.flatMap((t) =>
        t.clips
          .filter((c) => c.id !== id)
          .flatMap((c) => [c.start, c.start + c.duration]),
      ),
    ];
    const nearest = pts.reduce(
      (best, v) =>
        Math.abs(v - rounded) < Math.abs(best - rounded) ? v : best,
      Infinity,
    );
    return Math.abs(nearest - rounded) * ppf <= 6 ? nearest : rounded;
  };
  const toFrame = (e: React.PointerEvent<HTMLElement>) =>
    seek((e.clientX - e.currentTarget.getBoundingClientRect().left) / ppf);
  function marker() {
    edit((d) => {
      d.markers.push({
        id: crypto.randomUUID(),
        frame,
        label: "Marker " + (d.markers.length + 1),
      });
    });
  }
  function begin(
    e: React.PointerEvent<HTMLElement>,
    c: Clip,
    edge: "in" | "out" | "move",
    locked: boolean,
  ) {
    e.stopPropagation();
    ui({ selected: c.id, playing: false });
    if (locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      id: c.id,
      x: e.clientX,
      start: c.start,
      duration: c.duration,
      edge,
    };
  }
  function proposed(e: React.PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d) return;
    const at = quantize(
      (d.edge === "out" ? d.start + d.duration : d.start) +
        (e.clientX - d.x) / ppf,
      d.id,
    );
    const start = d.edge === "out" ? d.start : at,
      duration =
        d.edge === "in"
          ? d.duration + d.start - at
          : d.edge === "out"
            ? at - d.start
            : d.duration;
    return { id: d.id, start, duration: Math.max(1, duration) };
  }
  function finish(e: React.PointerEvent<HTMLElement>) {
    const d = drag.current,
      prop = proposed(e);
    drag.current = null;
    setGhost(null);
    if (!d || !prop || Math.abs(d.x - e.clientX) < 3) return;
    if (d.edge === "move") {
      const role = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>("[data-role]")?.dataset.role as Role | undefined;
      edit((doc) =>
        move(doc, d.id, role ?? getClip(doc, d.id)!.t.role, prop.start),
      );
    } else {
      const edge = d.edge;
      edit((doc) =>
        trim(
          doc,
          d.id,
          edge,
          edge === "in" ? prop.start : prop.start + prop.duration,
        ),
      );
    }
  }
  const ticks = Math.max(1, Math.ceil(65 / ppf / p.fps));
  return (
    <section className="timeline panel">
      <header className="timeline-tools">
        <h2>Timeline</h2>
        <span className="rule" />
        <button
          title="Split selected clip (S)"
          aria-label="Split selected clip"
          disabled={!selected}
          onClick={() =>
            selected &&
            edit((d) => {
              split(d, selected, frame);
            })
          }
        >
          <Scissors />
        </button>
        <button
          title="Delete selected clip"
          disabled={!selected}
          onClick={() => selected && edit((d) => remove(d, selected, false))}
        >
          <Trash2 />
        </button>
        <button title="Add marker" onClick={marker}>
          <Flag />
        </button>
        <button
          aria-pressed={snap}
          title="Snap to cuts, markers and playhead"
          onClick={() => setSnap(!snap)}
        >
          <Magnet />
        </button>
        <div className="spacer" />
        <span className="fps">{p.fps} FPS</span>
        <button
          aria-label="Zoom timeline out"
          onClick={() => setZoom(Math.max(1, zoom - 0.5))}
        >
          <Minus />
        </button>
        <input
          aria-label="Timeline zoom"
          type="range"
          min="1"
          max="8"
          step=".25"
          value={zoom}
          onChange={(e) => setZoom(+e.target.value)}
        />
        <button
          aria-label="Zoom timeline in"
          onClick={() => setZoom(Math.min(8, zoom + 0.5))}
        >
          <Plus />
        </button>
      </header>
      <div className="timeline-scroll" ref={scroll}>
        <div
          className="timeline-content"
          style={
            {
              width: width + label,
              "--gutter": label + "px",
            } as React.CSSProperties
          }
        >
          <div className="time-row">
            <div className="timecode-head">{tc(frame, p.fps)}</div>
            <div
              className="ruler"
              onPointerDown={(e) => {
                ui({ playing: false });
                e.currentTarget.setPointerCapture(e.pointerId);
                toFrame(e);
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1) toFrame(e);
              }}
            >
              {Array.from(
                { length: Math.ceil(maxFrame / p.fps / ticks) },
                (_, i) => (
                  <span key={i} style={{ left: i * ticks * p.fps * ppf }}>
                    {Math.floor((i * ticks) / 60)}:
                    {String((i * ticks) % 60).padStart(2, "0")}
                  </span>
                ),
              )}
              {p.markers.map((m) => (
                <button
                  className="mark"
                  aria-label={"Seek to " + m.label}
                  title={m.label}
                  key={m.id}
                  style={{ left: m.frame * ppf }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => seek(m.frame)}
                />
              ))}
            </div>
          </div>
          {roles.map((role) => {
            const t = p.tracks.find((t) => t.role === role)!,
              Icon = icons[role];
            return (
              <div
                className={"track-row " + role + (t.muted ? " muted" : "")}
                data-role={role}
                key={role}
              >
                <div className="track-label">
                  <Icon />
                  <span>{labels[role]}</span>
                  <button
                    aria-label={(t.locked ? "Unlock " : "Lock ") + labels[role]}
                    aria-pressed={t.locked}
                    onClick={() =>
                      edit((d) => {
                        d.tracks.find((t) => t.role === role)!.locked =
                          !t.locked;
                      })
                    }
                  >
                    {t.locked ? <Lock /> : <LockOpen />}
                  </button>
                  <button
                    aria-label={(t.muted ? "Unmute " : "Mute ") + labels[role]}
                    aria-pressed={t.muted}
                    onClick={() =>
                      edit((d) => {
                        d.tracks.find((t) => t.role === role)!.muted = !t.muted;
                      })
                    }
                  >
                    {t.muted ? <VolumeX /> : <Volume2 />}
                  </button>
                </div>
                <div
                  className="lane"
                  onPointerDown={(e) => {
                    if (e.target === e.currentTarget) {
                      ui({ selected: null, playing: false });
                      toFrame(e);
                    }
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    const id = e.dataTransfer.getData(
                      "application/x-cutroom-asset",
                    );
                    if (!id) return;
                    e.preventDefault();
                    const at = quantize(
                      (e.clientX -
                        e.currentTarget.getBoundingClientRect().left) /
                        ppf,
                    );
                    edit((d) => {
                      const a = d.assets.find((a) => a.id === id);
                      if (a) insertAsset(d, a, role, at);
                    });
                  }}
                >
                  {t.clips.map((c) => {
                    const a = p.assets.find((a) => a.id === c.assetId),
                      g = ghost?.id === c.id ? ghost : c;
                    return (
                      <div
                        key={c.id}
                        tabIndex={0}
                        role="button"
                        aria-label={"Select clip " + (c.text ?? c.name)}
                        aria-pressed={selected === c.id}
                        className={
                          "clip " + (selected === c.id ? "chosen " : "") + role
                        }
                        style={{
                          left: g.start * ppf,
                          width: Math.max(2, g.duration * ppf - 1),
                        }}
                        onFocus={() => ui({ selected: c.id })}
                        onPointerDown={(e) => begin(e, c, "move", t.locked)}
                        onPointerMove={(e) => {
                          const g = proposed(e);
                          if (g) setGhost(g);
                        }}
                        onPointerUp={finish}
                        onPointerCancel={() => {
                          setGhost(null);
                          drag.current = null;
                        }}
                      >
                        {a && a.kind !== "audio" && (
                          <div
                            className="filmstrip"
                            style={{
                              backgroundImage:
                                "url(/api/assets/" + a.id + "/thumb)",
                            }}
                          />
                        )}
                        {a?.kind === "audio" && <Wave peaks={a.peaks} />}
                        <span className="clip-name">
                          {c.text !== null ? <Type size={12} /> : null}
                          {c.text ?? c.name}
                        </span>
                        <span
                          className="handle left"
                          title="Trim in"
                          onPointerDown={(e) => begin(e, c, "in", t.locked)}
                        />
                        <span
                          className="handle right"
                          title="Trim out"
                          onPointerDown={(e) => begin(e, c, "out", t.locked)}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div className="head-guide" style={{ left: label + frame * ppf }}>
            <i />
          </div>
        </div>
      </div>
    </section>
  );
}
