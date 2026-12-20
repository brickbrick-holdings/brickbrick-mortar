import { useState, useEffect } from "react";
import {
  addEffect,
  effects,
  align,
  audioSources,
  beatsFor,
  bind,
  lag,
  nestSequence,
  pin,
  portraitSequence,
  settings,
  switchSequence,
  trackSource,
} from "./creative";
import {
  edit,
  error,
  ipc,
  seek,
  selectedIds,
  ui,
  useProject,
  useUI,
} from "./session";
import { locate, type Clip, type Project } from "./model";
import { at } from "./animation";

export function Sequences() {
  const p = useProject((s) => s.project),
    s = useUI();
  const [busy, B] = useState(false);
  const change = (index: number) => {
    if (s.playing) return error("Pause playback to change sequences");
    edit((d) => switchSequence(d, index));
    ui({ selected: "", frame: 0 });
  };
  const ids = selectedIds();
  return (
    <>
      <nav className="sequences11" aria-label="Sequences">
        <button aria-pressed="true" disabled>
          {p.sequenceName ?? "Timeline"}
        </button>
        {p.sequences?.map((v, i) => (
          <button key={v.name} onClick={() => change(i)}>
            {v.name}
          </button>
        ))}
        <select
          aria-label="Sequence actions"
          value=""
          onChange={(e) => {
            const val = e.target.value;
            if (val === "new" || val === "duplicate")
              change(val === "new" ? -1 : -2);
            else if (val)
              edit((d) => {
                const selected = nestSequence(d, +val, s.frame);
                ui({ selected });
              });
          }}
        >
          <option value="" disabled>
            +
          </option>
          <option value="new">New sequence</option>
          <option value="duplicate">Duplicate sequence</option>
          {p.sequences?.map((v, i) => (
            <option key={i} value={i}>
              Nest {v.name}
            </option>
          ))}
        </select>
      </nav>
      {ids.length === 2 && (
        <button
          disabled={busy}
          onClick={async () => {
            B(true);
            try {
              const seconds = await lag(p, ids, ipc);
              if (useProject.getState().project !== p)
                throw Error("Timeline changed while matching");
              edit((d) => align(d, ids[0], ids[1], seconds));
            } catch (e) {
              error(e);
            } finally {
              B(false);
            }
          }}
        >
          {busy ? "Matching…" : "Sync by audio"}
        </button>
      )}
    </>
  );
}
export function CreativeControls({ p, c }: { p: Project; c: Clip }) {
  const [source, A] = useState(""),
    [params, P] = useState(settings),
    [target, T] = useState(""),
    [busy, B] = useState(false),
    [pick, Q] = useState(false);
  const tracks = audioSources(p),
    sound = tracks.find((t) => t.id === source) ?? tracks[0];
  const targets = p.tracks
    .filter((t) => t.kind === "visual" && !t.locked)
    .flatMap((t) => t.clips)
    .filter(
      (v) =>
        v.id !== c.id &&
        v.start < c.start + c.duration &&
        v.start + v.duration > c.start &&
        !v.compound,
    );
  const safe = async (fn: () => Promise<(d: Project) => void>) => {
    B(true);
    try {
      const apply = await fn();
      if (useProject.getState().project !== p)
        throw Error("Timeline changed. Try again.");
      edit(apply);
    } catch (e) {
      error(e);
    } finally {
      B(false);
    }
  };
  useEffect(() => {
    if (!pick) return;
    const canvas = document.querySelector<HTMLCanvasElement>(
      'canvas[aria-label="Program preview"]',
    );
    if (!canvas) {
      Q(false);
      return;
    }
    const cancel = (e: KeyboardEvent) => {
      if (e.key === "Escape") Q(false);
    };
    const click = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      Q(false);
      const rect = canvas.getBoundingClientRect();
      void safe(async () => {
        const points = await trackSource(
          p,
          c,
          (e.clientX - rect.left) / rect.width,
          (e.clientY - rect.top) / rect.height,
          ipc,
        );
        return (d) => pin(d, c.id, target, points);
      });
    };
    canvas.classList.add("pick11");
    canvas.addEventListener("pointerdown", click, true);
    window.addEventListener("keydown", cancel);
    return () => {
      canvas.classList.remove("pick11");
      canvas.removeEventListener("pointerdown", click, true);
      window.removeEventListener("keydown", cancel);
    };
  }, [pick, target, c, p]);
  return (
    <>
      {c.pen && (
        <details className="bind11" open>
          <summary>Pen mask · {c.pen.points.length} points</summary>
          <small>
            Drag to draw handles. Shift-drag a point to reshape it. Move a point
            later in the shot to animate it.
          </small>
          {(["feather", "expansion"] as const).map((k) => (
            <label key={k}>
              {k === "feather" ? "Feather" : "Expansion"}
              <input
                type="range"
                min={k === "feather" ? 0 : -0.5}
                max=".5"
                step=".001"
                value={c.pen![k]}
                onChange={(e) =>
                  edit((d) => {
                    locate(d, c.id)!.c.pen![k] = +e.target.value;
                  })
                }
              />
            </label>
          ))}
          <button
            aria-pressed={c.pen.invert}
            onClick={() =>
              edit((d) => {
                locate(d, c.id)!.c.pen!.invert = !c.pen!.invert;
              })
            }
          >
            Invert path
          </button>
          <button
            onClick={() =>
              edit((d) => {
                const v = locate(d, c.id)!.c;
                delete v.pen;
                for (const k of Object.keys(v.curves ?? {}))
                  if (k.startsWith("pen")) delete v.curves![k];
              })
            }
          >
            Clear path
          </button>
        </details>
      )}
      <Effects c={c} />
      {sound && (
        <details className="bind11">
          <summary>Audio modulation</summary>
          {c.modulators?.map((m) => (
            <div className="unit11" key={m.target}>
              <button
                onClick={() => {
                  A(m.audio);
                  P(m);
                }}
              >
                {m.source} to {m.target}
              </button>
              <button
                title="Keep keys and disconnect audio"
                onClick={() =>
                  edit((p) => {
                    const v = locate(p, c.id)!.c;
                    v.modulators = v.modulators?.filter(
                      (b) => b.target !== m.target,
                    );
                  })
                }
              >
                Detach
              </button>
            </div>
          ))}
          <select
            aria-label="Audio source"
            value={sound.id}
            onChange={(e) => A(e.target.value)}
          >
            {tracks.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} · {v.start}f
              </option>
            ))}
          </select>
          <label>
            Signal
            <select
              value={params.source}
              onChange={(e) => P({ ...params, source: e.target.value })}
            >
              <option value="kick">Kick</option>
              <option value="snare">Snare</option>
              <option value="hat">Hi-hat</option>
              <option value="sub">Sub-bass</option>
              <option value="rms">RMS energy</option>
            </select>
          </label>
          <label>
            Target
            <select
              value={params.target}
              onChange={(e) => P({ ...params, target: e.target.value })}
            >
              <option value="scale">Scale</option>
              <option value="shake">Camera shake</option>
              <option value="exposure">Exposure</option>
              <option value="blur">Blur</option>
              <option value="aberration">Chromatic aberration</option>
              <option value="bloom">Bloom</option>
              <option value="halation">Halation</option>
            </select>
          </label>
          {(
            [
              ["amount", "Amount", 100, 1],
              ["attack", "Attack ms", 500, 1],
              ["decay", "Decay ms", 2000, 1],
              ["threshold", "Threshold", 1, 0.01],
            ] as const
          ).map(([k, label, max, step]) => (
            <label key={k}>
              {label}
              <input
                type="number"
                value={params[k]}
                min={0}
                max={max}
                step={step}
                onChange={(e) =>
                  P({
                    ...params,
                    [k]: Math.min(max, Math.max(0, +e.target.value)),
                  })
                }
              />
            </label>
          ))}
          <button
            disabled={busy}
            onClick={() =>
              void safe(async () => {
                if (params.source === "sub") {
                  const bass = await ipc<number[]>("sub_bass", {
                    id: sound.assetId,
                    start: sound.sourceIn,
                    duration: (sound.duration * sound.speed) / p.fps,
                  });
                  return (d) =>
                    bind(d, c.id, sound.id, [], {
                      ...params,
                      bass,
                      bassStart: sound.sourceIn,
                    });
                }
                const hits =
                  params.source === "rms" ? [] : await beatsFor(p, sound, ipc);
                return (d) => bind(d, c.id, sound.id, hits, params);
              })
            }
          >
            {busy ? "Analyzing…" : "Create reactive keyframes"}
          </button>
        </details>
      )}
      {p.assets.some((a) => a.id === c.assetId && a.kind === "video") && (
        <details className="bind11">
          <summary>Point tracker</summary>
          <button
            disabled={busy}
            onClick={() => void safe(() => portraitSequence(p, ipc))}
          >
            {busy ? "Tracking…" : "Reframe sequence to 9:16"}
          </button>
          <label>
            Apply to
            <select
              aria-label="Tracking destination"
              value={target}
              onChange={(e) => T(e.target.value)}
            >
              <option value="">Reframe to 9:16</option>
              <option value="mosaic">Track a mosaic</option>
              {!!c.matte?.shape && <option value="matte">Pin the mask</option>}
              {(c.pen?.points.length ?? 0) >= 3 && (
                <option value="pen">Pin the pen path</option>
              )}
              {targets.map((v) => (
                <option value={v.id} key={v.id}>
                  Pin {v.text || v.name}
                </option>
              ))}
            </select>
          </label>
          <small>
            {target === "mosaic"
              ? "Track from the first frame. Review the full shot for tracking drift."
              : "Uses the first frame. Replaces position and scale keys on the target."}
          </small>
          <button
            disabled={busy}
            onClick={() => {
              seek(c.start);
              Q(!pick);
            }}
          >
            {pick
              ? "Click a point in Program or cancel"
              : busy
                ? "Tracking…"
                : "Choose tracking point"}
          </button>
        </details>
      )}
    </>
  );
}

function Effects({ c }: { c: Clip }) {
  const frame = useUI((s) =>
    Math.max(0, Math.min(c.duration - 1, s.frame - c.start)),
  );
  const change = (fn: (d: Clip) => void) =>
    edit((p) => {
      const dst = locate(p, c.id);
      if (dst && !dst.t.locked) fn(dst.c);
    });
  return (
    <details className="bind11">
      <summary>Effects · {c.effects?.length ?? 0}</summary>
      <select
        aria-label="Add effect"
        value=""
        onChange={(e) => {
          const n = +e.target.value;
          change((d) => addEffect(d, n));
        }}
      >
        <option value="" disabled>
          Add effect
        </option>
        {effects.map(
          (name, i) =>
            !!name &&
            !c.effects?.some((v) => v.kind === i) && (
              <option key={name} value={i}>
                {name}
              </option>
            ),
        )}
      </select>
      {c.effects?.map((v, i) => {
        const title = effects[v.kind],
          axis = "fx" + v.kind,
          keys = c.curves?.[axis] ?? [],
          amount = at(keys, frame, v.amount)[0];
        const write = (n: number, remove = false) =>
          change((d) => {
            const list = keys.filter((k) => k.frame !== frame);
            if (!remove) list.push({ frame, value: n, mode: "Linear" });
            (d.curves ??= {})[axis] = list.sort((a, b) => a.frame - b.frame);
          });
        const move = (n: number) =>
          change((d) => {
            const list = d.effects!;
            list.splice(i + n, 0, ...list.splice(i, 1));
          });
        const set = (k: string, value: unknown) =>
          change((d) => Object.assign(d.effects![i], { [k]: value }));
        return (
          <section className="unit11" key={v.kind}>
            <div>
              <button
                aria-pressed={v.enabled}
                title={"Toggle " + title}
                onClick={() => set("enabled", !v.enabled)}
              >
                {title}
              </button>
              <button
                title="Move earlier"
                disabled={i === 0}
                onClick={() => move(-1)}
              >
                ↑
              </button>
              <button
                title="Move later"
                disabled={i === c.effects!.length - 1}
                onClick={() => move(1)}
              >
                ↓
              </button>
              <button
                title={"Remove " + title}
                onClick={() =>
                  change((d) => {
                    d.effects!.splice(i, 1);
                    if (d.curves) {
                      delete d.curves[axis];
                      if (v.kind === 12)
                        for (const name of ["mosaicX", "mosaicY", "mosaicSize"])
                          delete d.curves[name];
                    }
                    const name = (
                      { 4: "aberration", 9: "bloom", 10: "halation" } as Record<
                        number,
                        string
                      >
                    )[v.kind];
                    if (name)
                      d.modulators = d.modulators?.filter(
                        (m) => m.target !== name,
                      );
                  })
                }
              >
                ×
              </button>
            </div>
            <label>
              {v.kind === 1 ? "Similarity" : "Amount"}
              <input
                type="range"
                min="0"
                max="1"
                step=".01"
                value={amount}
                onChange={(e) =>
                  keys.length
                    ? write(+e.target.value)
                    : set("amount", +e.target.value)
                }
              />
              <button
                title="Toggle keyframe at playhead"
                aria-pressed={keys.some((k) => k.frame === frame)}
                onClick={() =>
                  write(
                    amount,
                    keys.some((k) => k.frame === frame),
                  )
                }
              >
                ◇
              </button>
            </label>
            {(v.kind === 1 || v.kind === 5) && (
              <label>
                Color
                <input
                  type="color"
                  value={
                    "#" +
                    v.color
                      .map((n) =>
                        Math.round(n * 255)
                          .toString(16)
                          .padStart(2, "0"),
                      )
                      .join("")
                  }
                  onChange={(e) =>
                    set(
                      "color",
                      e.target.value
                        .slice(1)
                        .match(/../g)!
                        .map((x) => parseInt(x, 16) / 255),
                    )
                  }
                />
              </label>
            )}
            {v.kind >= 4 && (
              <label>
                {v.kind === 12 ? "Block size" : "Radius"}
                <input
                  type="range"
                  min="0"
                  max="64"
                  step=".5"
                  value={v.radius}
                  onChange={(e) => set("radius", +e.target.value)}
                />
              </label>
            )}
            {(["smooth", "spill", "choke"] as const).map(
              (k) =>
                (v.kind === 1 || (v.kind === 6 && k === "smooth")) && (
                  <label key={k}>
                    {v.kind === 6
                      ? "Angle"
                      : k === "smooth"
                        ? "Smoothness"
                        : k === "spill"
                          ? "Spill suppression"
                          : "Matte choke"}
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step=".01"
                      value={v[k]}
                      onChange={(e) => set(k, +e.target.value)}
                    />
                  </label>
                ),
            )}
          </section>
        );
      })}
    </details>
  );
}
