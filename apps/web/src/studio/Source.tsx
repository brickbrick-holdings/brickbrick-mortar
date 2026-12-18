import { useState, useRef, useEffect } from "react";
import { time, type Asset } from "./model";
import { edit, useUI, useProject, ui } from "./session";
import { threePoint } from "./sourceEdit";
export function Source({ a }: { a: Asset }) {
  const p = useProject((s) => s.project),
    src = useUI((s) => s.paths[a.id]?.original),
    ref = useRef<HTMLVideoElement>(null);
  const n =
    a.kind === "image"
      ? Math.round(4 * p.fps)
      : Math.max(1, Math.floor(a.durationSec * p.fps + 0.0001));
  const [start, I] = useState(0),
    [end, O] = useState(n),
    [pos, P] = useState(0);
  const tracks = (kind: string) => p.tracks.filter((t) => t.kind === kind);
  const [video, V] = useState(
      tracks("visual").find((t) => !t.locked)?.id || "",
    ),
    [audio, A] = useState(tracks("audio").find((t) => !t.locked)?.id || "");
  const act = (k: string) => {
    if (k === "escape") return ui({ source: "" });
    if (k === "i") return I(pos);
    if (k === "o") return O(pos + 1);
    if (k === " ") {
      if (ref.current?.paused) void ref.current.play();
      else ref.current?.pause();
      return;
    }
    const at = useUI.getState().frame;
    let selected = "";
    if (
      edit((d) => {
        selected = threePoint(d, a, at, start, end, k, video, audio);
      })
    ) {
      ui({
        source: "",
        selected,
        frame: at,
        playing: false,
        status: time(end - start, p.fps) + " at " + time(at, p.fps),
      });
    }
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        !["i", "o", ",", ".", ";", "'", "escape", " "].includes(k) ||
        (e.target as HTMLElement).closest(
          "textarea,dialog,[contenteditable=true],input:not([type=range])",
        )
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      act(k);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  });
  return (
    <section className="source8">
      <header>
        <strong>Source · {a.name}</strong>
        <button onClick={() => act("escape")}>Program</button>
      </header>
      {a.kind === "image" ? (
        <img src={src} alt={a.name} />
      ) : (
        <video
          controls
          src={src}
          ref={ref}
          onTimeUpdate={(e) =>
            P(Math.min(n - 1, Math.floor(e.currentTarget.currentTime * p.fps)))
          }
        />
      )}
      <input
        type="range"
        min={0}
        max={n - 1}
        value={pos}
        aria-label="Source position"
        onChange={(e) => {
          const f = +e.target.value;
          P(f);
          if (ref.current) ref.current.currentTime = f / p.fps;
        }}
      />
      <div>
        <button onClick={() => act("i")}>I · {time(start, p.fps)}</button>
        <button onClick={() => act("o")}>O · {time(end - 1, p.fps)}</button>
        {a.kind !== "audio" && (
          <select
            aria-label="Video target"
            value={video}
            onChange={(e) => V(e.target.value)}
          >
            {tracks("visual").map((t, j) => (
              <option key={t.id} value={t.id} disabled={t.locked}>
                V{j + 1}
              </option>
            ))}
          </select>
        )}
        {a.hasAudio && (
          <select
            aria-label="Audio target"
            value={audio}
            onChange={(e) => A(e.target.value)}
          >
            {tracks("audio").map((t, j) => (
              <option key={t.id} value={t.id} disabled={t.locked}>
                A{j + 1}
              </option>
            ))}
          </select>
        )}
      </div>
      <div>
        {[
          [",", "Insert"],
          [".", "Overwrite"],
          [";", "Lift"],
          ["'", "Extract"],
        ].map(([key, label]) => (
          <button key={key} onClick={() => act(key)}>
            {label} ({key})
          </button>
        ))}
      </div>
    </section>
  );
}
