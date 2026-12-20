import { useState } from "react";
import { locate, type Project, type Clip } from "./model";
import { edit, error, ipc, seek, ui, useProject, useUI } from "./session";
import {
  cleanup,
  defaults,
  transcript,
  kinetic,
  styles,
  ripple,
  type Word,
  type Span,
} from "./speechEdit";
export async function wordsFor(p: Project, c: Clip) {
  const a = p.assets.find((v) => v.id === c.assetId);
  if (!a?.hasAudio) throw Error("Select a clip with speech");
  return (
    p.transcripts?.[a.id] ??
    (await ipc<Word[]>("transcribe_clip", {
      id: a.id,
      start: 0,
      duration: a.durationSec,
      localOnly: true,
    }))
  );
}
export function Transcript() {
  const p = useProject((s) => s.project),
    id = useUI((s) => s.selected),
    c = locate(p, id)?.c;
  const [busy, B] = useState(false),
    [style, S] = useState(2),
    [range, R] = useState([-1, -1]),
    [config, C] = useState(defaults);
  const asset = p.assets.find((a) => a.id === c?.assetId);
  if (!c || !asset?.hasAudio)
    return <p>Select an audio or video clip with speech.</p>;
  if (c.curves?.speed?.length)
    return <p>Flatten the speed ramp to edit speech.</p>;
  const words = p.transcripts?.[asset.id];
  const spans = transcript(p, c);
  const lo = Math.min(...range),
    hi = Math.max(...range),
    chosen = lo < 0 ? [] : spans.slice(lo, hi + 1);
  const cut = (items: Span[], smooth = false) => {
    edit((d) => {
      const selected = ripple(
        d,
        id,
        items,
        smooth ? Math.min(2, Math.floor(config.pad * p.fps)) : 0,
      );
      ui({ selected });
    });
    R([-1, -1]);
  };
  return (
    <section className="speech11">
      <h3>Transcript</h3>
      {!words ? (
        <button
          disabled={busy}
          onClick={async () => {
            B(true);
            try {
              const list = await wordsFor(p, c);
              if (!list.length) throw Error("No speech detected");
              if (useProject.getState().project !== p)
                throw Error("The timeline changed. Try again.");
              edit((d) => {
                (d.transcripts ??= {})[asset.id] = list;
              });
            } catch (e) {
              error(e);
            } finally {
              B(false);
            }
          }}
        >
          {busy ? "Listening locally…" : "Transcribe locally"}
        </button>
      ) : (
        <>
          <div
            className="words11"
            role="group"
            aria-label="Transcript words"
            onKeyDown={(e) => {
              if (["Delete", "Backspace"].includes(e.key)) {
                e.stopPropagation();
                e.preventDefault();
                if (chosen.length) cut(chosen);
              }
              if (e.key === "Escape") R([-1, -1]);
            }}
          >
            {spans.map((w, i) => (
              <button
                key={i}
                aria-pressed={lo <= i && i <= hi}
                title={"Frame " + w.start}
                onClick={(e) => {
                  seek(w.start);
                  R([e.shiftKey && range[0] >= 0 ? range[0] : i, i]);
                }}
              >
                {w.pause
                  ? ((w.end - w.start) / p.fps).toFixed(2) + "s"
                  : w.word}
              </button>
            ))}
          </div>
          <small>
            Shift-click to select a range. Delete ripples linked clips.
          </small>
          <button disabled={!chosen.length} onClick={() => cut(chosen)}>
            Cut selection
          </button>
          <details>
            <summary>Silence and retakes</summary>
            {(
              [
                ["db", "Silence dB", -80, 0, 1],
                ["min", "Minimum s", 0.1, 5, 0.05],
                ["pad", "Padding s", 0, 1, 0.01],
              ] as const
            ).map(([k, name, min, max, step]) => (
              <label key={k}>
                {name}
                <input
                  type="number"
                  min={min}
                  max={max}
                  step={step}
                  value={config[k]}
                  onChange={(e) =>
                    C({
                      ...config,
                      [k]: Math.min(max, Math.max(min, +e.target.value)),
                    })
                  }
                />
              </label>
            ))}
            <button
              onClick={() => {
                const list = cleanup(p, c, spans, config);
                if (list.length) cut(list, true);
                else error("No silences, fillers or repeated phrases found");
              }}
            >
              Remove silences and retakes
            </button>
          </details>
          <select
            aria-label="Kinetic caption style"
            value={style}
            onChange={(e) => S(+e.target.value)}
          >
            {styles.map(([name], i) => (
              <option value={i} key={name}>
                {name}
              </option>
            ))}
          </select>
          <button
            onClick={() =>
              edit((d) => kinetic(d, chosen.length ? chosen : spans, style))
            }
          >
            Add kinetic captions
          </button>
        </>
      )}
    </section>
  );
}
