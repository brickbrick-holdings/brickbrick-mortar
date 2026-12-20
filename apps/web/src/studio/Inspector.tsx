import { Isolation } from "./Isolation";
import { CreativeControls } from "./CreativeControls";
import { MatchReference } from "./MatchReference";
import { MatteControls } from "./MatteControls";
import { openNest, paths, selectedIds } from "./session";
import type { Asset } from "./model";
import { ScrubInput, AnimatedInput } from "./ScrubInput";
import { FontPicker } from "./FontPicker";
import { useState } from "react";
import { Graph, Wheels, ColorSplines } from "./Controls";
import { locate, transformAt, setTransform, type Clip } from "./model";
import { retime, expand, linkClips } from "./edits";
import {
  gestureBase,
  edit,
  error,
  ipc,
  ui,
  useProject,
  useUI,
} from "./session";
export function Inspector() {
  const p = useProject((s) => s.project),
    id = useUI((s) => s.selected),
    playhead = useUI((s) => s.frame),
    snap = useUI((s) => s.snap),
    hit = locate(p, id),
    [tab, T] = useState(useUI.getState().workspace === "Color" ? "Color" : ""),
    [busy, B] = useState(false);
  if (!hit) return <p>Select a timeline clip.</p>;
  const { c, t } = hit;
  if (c.compound)
    return (
      <>
        <h2>{c.name}</h2>
        <button onClick={() => void openNest(id)}>Open nested sequence</button>
        <button
          onClick={() =>
            edit((p) => {
              const ids = expand(p, id);
              ui({ selected: ids[0], multi: ids });
            })
          }
        >
          Expand compound clip
        </button>
      </>
    );
  const audio =
    t.kind === "audio"
      ? c
      : p.tracks
          .filter((t) => t.kind === "audio")
          .flatMap((t) => t.clips)
          .find((v) => c.link && v.link === c.link);
  const tabs = [
    ...(t.kind === "visual" ? ["Video"] : []),
    ...(audio ? ["Audio"] : []),
    ...(c.assetId ? ["Speed"] : []),
    ...(t.kind === "visual" && (c.assetId || c.adjustment) ? ["Color"] : []),
  ];
  const active = tabs.includes(tab) ? tab : tabs[0];
  const target = active === "Audio" && audio ? audio : c;
  const eq = target.voiceMaster ?? { hz: 2700, q: 1, gain: 2, threshold: -18 };
  const relative = Math.min(c.duration - 1, Math.max(0, playhead - c.start));
  const ticks = p.tracks
    .flatMap((t) =>
      t.clips.flatMap((a) => (a.beats || []).map((b) => a.start + b - c.start)),
    )
    .filter((b) => b >= 0 && b < c.duration && Math.abs(b - relative) <= 2);
  const keyframe =
    snap && ticks.length
      ? ticks.sort((a, b) => Math.abs(a - relative) - Math.abs(b - relative))[0]
      : relative;
  const pose = transformAt(c, keyframe);
  const field = (k: keyof Clip, v: unknown) =>
    edit((p) => {
      const h = locate(p, target.id)!;
      if (h.t.locked) throw Error("Unlock the track first");
      Object.assign(h.c, { [k]: v });
    });
  const fades = (
    <>
      {" "}
      {(["fadeIn", "fadeOut"] as const).map((k) => (
        <ScrubInput
          key={k}
          label={k === "fadeIn" ? "Fade in (s)" : "Fade out (s)"}
          min={0}
          max={target.duration / p.fps}
          step={1 / p.fps}
          reset={0}
          value={target[k] / p.fps}
          change={(v) => field(k, Math.round(v * p.fps))}
        />
      ))}
    </>
  );
  const style = target.titleStyle || {};
  const patch = (value: Partial<NonNullable<Clip["titleStyle"]>>) =>
    field("titleStyle", { ...style, ...value });
  const slider = (
    label: string,
    key: "stroke" | "alpha" | "padding" | "radius" | "shadow",
    max: number,
    step = 1,
  ) => (
    <ScrubInput
      label={label}
      min={0}
      max={max}
      step={step}
      reset={0}
      value={style[key] ?? 0}
      change={(v) => patch({ [key]: v })}
    />
  );
  const range = (
    label: string,
    k:
      | "gainDb"
      | "pan"
      | "exposure"
      | "contrast"
      | "saturation"
      | "temperature"
      | "opacity"
      | "x"
      | "y"
      | "scale"
      | "fontSize",
    min: number,
    max: number,
    step: number,
  ) => {
    const props = {
      label,
      min,
      max,
      step,
      value: target[k],
      reset:
        k === "fontSize"
          ? 76
          : ["opacity", "contrast", "saturation", "scale"].includes(k)
            ? 1
            : 0,
      change: (v: number) => field(k, v),
    };
    return ["gainDb", "pan", "fontSize"].includes(k) ? (
      <ScrubInput {...props} />
    ) : (
      <AnimatedInput
        {...props}
        c={target}
        frame={relative}
        axis={k}
        write={field}
      />
    );
  };
  return (
    <>
      <h2>{c.name}</h2>
      <div className="chips3 inspector-tabs">
        {tabs.map((k) => (
          <button aria-pressed={k === active} key={k} onClick={() => T(k)}>
            {k}
          </button>
        ))}
      </div>
      {active === "Video" && !t.locked && (
        <CreativeControls key={id} c={c} p={p} />
      )}
      <details key={active} open className="section11">
        <summary>{active} controls</summary>
        <fieldset disabled={t.locked}>
          {active === "Audio" ? (
            <>
              <label>
                Fill channel
                <select
                  aria-label="Fill channel"
                  value={target.fill}
                  onChange={(e) => field("fill", e.target.value)}
                >
                  {Object.entries({
                    stereo: "Stereo (Default)",
                    leftFromRight: "Fill Left with Right",
                    rightFromLeft: "Fill Right with Left",
                    mono: "Mix to Mono",
                  }).map(([v, n]) => (
                    <option value={v} key={v}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <Isolation
                value={target.isolation}
                change={(v) => field("isolation", v)}
              />
              {range("Gain (dB)", "gainDb", -24, 24, 0.1)}
              <Graph gain c={target} frame={keyframe} write={field} />
              {range("Pan", "pan", -1, 1, 0.01)}
              <label>
                Fade curve
                <select
                  value={target.fadeCurve || "linear"}
                  onChange={(e) => field("fadeCurve", e.target.value)}
                >
                  <option value="linear">Linear</option>
                  <option value="exponential">Exponential</option>
                  <option value="logarithmic">Logarithmic</option>
                </select>
              </label>
              {fades}{" "}
              <button
                disabled={busy}
                onClick={async () => {
                  B(true);
                  try {
                    const gain = await ipc<number>("normal_gain", {
                      id: target.assetId,
                      start: target.sourceIn,
                      duration: (target.duration * target.speed) / p.fps,
                      fill: target.fill,
                      pan: target.pan,
                    });
                    field("gainDb", gain);
                  } catch (e) {
                    error(e);
                  } finally {
                    B(false);
                  }
                }}
              >
                {busy ? "Measuring…" : "Normalize to -1 dBFS"}
              </button>
              <details>
                <summary>Voice master</summary>
                <label>
                  <input
                    type="checkbox"
                    checked={!!eq.live}
                    onChange={(e) =>
                      field("voiceMaster", {
                        ...eq,
                        live: e.currentTarget.checked,
                      })
                    }
                  />
                  Process in preview and export
                </label>
                {(
                  [
                    ["hz", "EQ frequency (Hz)", 30, 16000, 1],
                    ["q", "Q", 0.1, 12, 0.1],
                    ["gain", "EQ gain (dB)", -18, 18, 0.1],
                    ["threshold", "Compressor threshold (dB)", -60, 0, 1],
                  ] as const
                ).map(([k, name, min, max, step]) => (
                  <ScrubInput
                    key={k}
                    label={name}
                    min={min}
                    max={max}
                    step={step}
                    reset={{ hz: 2700, q: 1, gain: 2, threshold: -18 }[k]}
                    value={eq[k]}
                    change={(v) =>
                      field("voiceMaster", { ...eq, [k]: v, live: true })
                    }
                  />
                ))}
                <p>
                  Adjust a value to hear the EQ and 4:1 compression with a -1 dB
                  ceiling. Applying to a copy measures the full source and
                  switches off live processing.
                </p>
                <button
                  disabled={busy}
                  onClick={async () => {
                    B(true);
                    try {
                      const { asset, lufs } = await ipc<{
                        asset: Asset;
                        lufs: number | null;
                      }>("master_audio", { id: target.assetId, ...eq });
                      await paths([asset]);
                      if (useProject.getState().project !== p)
                        throw Error("Timeline changed. Try again.");
                      if (
                        edit((d) => {
                          const h = locate(d, target.id)!;
                          if (h.t.locked) throw Error("Unlock the audio track");
                          if (!d.assets.some((a) => a.id === asset.id))
                            d.assets.push(asset);
                          h.c.assetId = asset.id;
                          h.c.voiceMaster = { ...eq, live: false };
                          h.c.name = asset.name;
                        })
                      )
                        ui({
                          status:
                            lufs == null
                              ? "Too short or silent for integrated loudness"
                              : lufs.toFixed(1) + " LUFS integrated",
                        });
                    } catch (e) {
                      error(e);
                    } finally {
                      B(false);
                    }
                  }}
                >
                  Apply to a copy
                </button>
              </details>
            </>
          ) : active === "Speed" ? (
            <>
              <Graph
                key={"speed" + c.id}
                c={c}
                frame={relative}
                speed
                write={field}
              />
              <label>
                Interpolation
                <select
                  value={c.interpolation || "nearest"}
                  onChange={(e) => field("interpolation", e.target.value)}
                >
                  <option value="nearest">Nearest</option>
                  <option value="blend">Frame Blend</option>
                  <option value="flow">Optical Flow</option>
                </select>
              </label>
              <ScrubInput
                label="Speed multiplier"
                min={0.25}
                max={4}
                step={0.05}
                reset={1}
                value={c.speed}
                change={(speed) =>
                  edit((p) => {
                    const base = gestureBase();
                    if (base) {
                      p.tracks = structuredClone(base.tracks);
                      p.transitions = structuredClone(base.transitions);
                    }
                    retime(p, id, { speed });
                  })
                }
              />
              {(["maintainPitch", "reverse"] as const).map((k) => (
                <label className="check" key={k}>
                  <input
                    type="checkbox"
                    checked={c[k]}
                    onChange={(e) =>
                      edit((p) => retime(p, id, { [k]: e.target.checked }))
                    }
                  />
                  {k === "reverse" ? "Reverse clip" : "Maintain pitch"}
                </label>
              ))}
            </>
          ) : active === "Color" ? (
            <>
              {c.assetId && (
                <MatchReference key={c.id} c={c} p={p} at={relative} />
              )}
              <label>
                Project color space
                <select
                  value={p.colorSpace || "srgb"}
                  onChange={(e) =>
                    edit((doc) => {
                      doc.colorSpace = e.target.value as typeof p.colorSpace;
                    })
                  }
                >
                  <option value="srgb">Standard SDR</option>
                  <option value="pq">Rec.2020 / PQ</option>
                  <option value="p3">Display P3</option>
                </select>
              </label>
              <label>
                Film stock
                <select
                  value=""
                  onChange={(e) => {
                    const [grain, size, halo, spread] = e.target.value
                      .split(",")
                      .map(Number);
                    const unit = (
                      kind: number,
                      amount: number,
                      radius: number,
                    ) => ({
                      kind,
                      amount,
                      radius,
                      enabled: true,
                      color: [1, 0.35, 0.12],
                      smooth: 0.5,
                      spill: 0,
                      choke: 0,
                    });
                    field("effects", [
                      ...(c.effects || []).filter(
                        (x) => x.kind !== 3 && x.kind !== 10,
                      ),
                      ...(grain
                        ? [unit(10, halo, spread), unit(3, grain, size)]
                        : []),
                    ]);
                  }}
                >
                  <option value="" disabled>
                    Apply to effects
                  </option>
                  <option value="0.30,4,0.30,8">16mm</option>
                  <option value="0.17,2,0.18,5">35mm</option>
                  <option value="0.12,2,0.25,6">Kodak 2383</option>
                  <option value="0.14,3,0.12,4">Fuji Eterna</option>
                  <option value="0">Clear grain and halation</option>
                </select>
              </label>
              <label>
                Film look
                <select
                  value={c.look || ""}
                  onChange={(e) => field("look", e.target.value)}
                >
                  <option value="">None</option>
                  {Object.entries({
                    clean: "Clean Rec.709",
                    warm: "Warm Film",
                    cool: "Cool Matte",
                    mono: "High Contrast B&W",
                    ...(c.lookName && c.look?.length === 64
                      ? { [c.look]: c.lookName }
                      : {}),
                  }).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                onClick={async () => {
                  try {
                    const v = await ipc<[string, string] | null>("import_look");
                    if (v)
                      edit((p) => {
                        const h = locate(p, c.id);
                        if (!h || h.t.locked) throw Error("Unlock the track");
                        h.c.look = v[0];
                        h.c.lookName = v[1];
                      });
                  } catch (e) {
                    error(e);
                  }
                }}
              >
                Import .cube LUT
              </button>
              {c.look && (
                <AnimatedInput
                  c={c}
                  axis="intensity"
                  write={field}
                  frame={relative}
                  label="LUT intensity"
                  min={0}
                  max={1}
                  step={0.01}
                  reset={1}
                  value={c.intensity ?? 1}
                  change={(v) => field("intensity", v)}
                />
              )}
              {c.adjustment && (
                <button
                  onClick={() =>
                    edit((p) => {
                      const h = locate(p, c.id)!;
                      if (h.t.locked) throw Error("Unlock the track");
                      const span = Math.min(h.c.duration, Math.round(p.fps));
                      for (let i = 0; i < span; i += 2)
                        setTransform(h.c, {
                          frame: i,
                          x: 0.5 + Math.sin(i * 7) * 0.019 * (1 - i / span),
                          y: 0.5 + Math.cos(i * 11) * 0.013 * (1 - i / span),
                          rotation: Math.sin(i) * 1.2 * (1 - i / span),
                          scale: 1.06,
                        });
                      setTransform(h.c, {
                        frame: span - 1,
                        x: 0.5,
                        y: 0.5,
                        scale: 1,
                        rotation: 0,
                      });
                    })
                  }
                >
                  Apply camera shake
                </button>
              )}
              <ColorSplines c={c} write={field} />
              <Wheels c={c} write={field} frame={relative} />
              {range("Exposure (EV)", "exposure", -3, 3, 0.05)}
              {range("Contrast", "contrast", 0, 3, 0.01)}
              {range("Saturation", "saturation", 0, 3, 0.01)}
              {range("Temperature", "temperature", -1, 1, 0.01)}
            </>
          ) : (
            <>
              {c.shape && (
                <>
                  <label>
                    Fill
                    <input
                      type="color"
                      value={c.color}
                      onChange={(e) => field("color", e.target.value)}
                    />
                  </label>
                  <label>
                    Stroke color
                    <input
                      type="color"
                      value={c.shape.outline}
                      onChange={(e) =>
                        field("shape", { ...c.shape, outline: e.target.value })
                      }
                    />
                  </label>
                  {(
                    ["width", "height", "radius", "stroke", "shadow"] as const
                  ).map((k, i) => (
                    <AnimatedInput
                      key={k}
                      c={c}
                      write={field}
                      axis={
                        [
                          "shapeWidth",
                          "shapeHeight",
                          "radius",
                          "stroke",
                          "shadow",
                        ][i]
                      }
                      label={
                        [
                          "Width",
                          "Height",
                          "Corner radius",
                          "Stroke",
                          "Shadow",
                        ][i]
                      }
                      min={i < 2 ? 0.001 : 0}
                      max={[1, 1, 512, 96, 1][i]}
                      step={i === 2 || i === 3 ? 1 : 0.001}
                      reset={[0.37, 0.22, 32, 0, 0.18][i]}
                      value={c.shape![k]}
                      frame={keyframe}
                      change={(v) => field("shape", { ...c.shape, [k]: v })}
                    />
                  ))}
                </>
              )}
              {c.text !== null && (
                <>
                  <label>
                    Layer text
                    <textarea
                      aria-label="Layer text"
                      value={c.text}
                      onChange={(e) =>
                        field("text", e.target.value.slice(0, 2000))
                      }
                    />
                  </label>
                  <FontPicker
                    id={c.fontId || ""}
                    choose={(id) => field("fontId", id)}
                  />
                  {range("Size", "fontSize", 8, 300, 1)}
                  <input
                    type="color"
                    aria-label="Text color"
                    value={c.color}
                    onChange={(e) => field("color", e.target.value)}
                  />
                </>
              )}
              {!!c.motion?.length && (
                <select
                  aria-label="Transform keyframes"
                  value={
                    c.motion.some((k) => k.frame === relative) ? relative : ""
                  }
                  onChange={(e) =>
                    ui({
                      frame: c.start + Number(e.target.value),
                      playing: false,
                    })
                  }
                >
                  <option value="" disabled>
                    Motion keys
                  </option>
                  {c.motion.map((k) => (
                    <option key={k.frame} value={k.frame}>
                      Frame {c.start + k.frame}
                    </option>
                  ))}
                </select>
              )}
              {(["scale", "rotation", "x", "y"] as const).map((k) => {
                const label = {
                  scale: "Scale",
                  rotation: "Rotation",
                  x: "Horizontal position",
                  y: "Vertical position",
                }[k];
                const [min, max, step] =
                  k === "scale"
                    ? [0.05, 8, 0.01]
                    : k === "rotation"
                      ? [-360, 360, 0.1]
                      : [-8, 9, 0.01];
                return (
                  <AnimatedInput
                    key={k}
                    c={c}
                    axis={k}
                    write={field}
                    frame={keyframe}
                    label={label}
                    min={min}
                    max={max}
                    step={step}
                    reset={k === "scale" ? 1 : k === "rotation" ? 0 : 0.5}
                    value={pose[k]}
                    change={(v) => {
                      if (k !== "rotation") field(k, v);
                    }}
                  />
                );
              })}
              <AnimatedInput
                c={c}
                write={field}
                frame={relative}
                axis="blur"
                label="Gaussian blur"
                min={0}
                max={100}
                step={0.25}
                unit=" px"
                reset={0}
                value={c.blur ?? 0}
                change={(v) => field("blur", v)}
              />
              <MatteControls c={c} frame={relative} write={field} />
              <Graph key={c.id} c={c} frame={relative} write={field} />
              {range("Opacity", "opacity", 0, 1, 0.01)}
              {fades}
              <label>
                Fade to
                <select
                  value={c.fadeBlack ? "black" : "transparent"}
                  onChange={(e) =>
                    field("fadeBlack", e.target.value === "black")
                  }
                >
                  <option value="transparent">Transparent</option>
                  <option value="black">Black</option>
                </select>
              </label>
              {c.text != null && (
                <>
                  {slider("Drop shadow", "shadow", 1, 0.01)}
                  <label>
                    <input
                      type="checkbox"
                      checked={!!style.outline}
                      onChange={(e) =>
                        patch({
                          outline: e.target.checked ? "#161616" : null,
                          stroke: style.stroke || 3,
                        })
                      }
                    />
                    Outline
                  </label>
                  {style.outline && (
                    <>
                      <label>
                        Outline color
                        <input
                          type="color"
                          value={style.outline}
                          onChange={(e) => patch({ outline: e.target.value })}
                        />
                      </label>
                      {slider("Stroke (px)", "stroke", 12)}
                    </>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      checked={!!style.background}
                      onChange={(e) =>
                        patch({
                          background: e.target.checked ? "#181818" : null,
                          alpha: style.alpha || 0.8,
                          padding: style.padding || 16,
                          radius: style.radius || 8,
                        })
                      }
                    />
                    Background box
                  </label>
                  {style.background && (
                    <>
                      <label>
                        Box color
                        <input
                          type="color"
                          value={style.background}
                          onChange={(e) =>
                            patch({ background: e.target.value })
                          }
                        />
                      </label>
                      {slider("Box opacity", "alpha", 1, 0.01)}
                      {slider("Padding", "padding", 128)}
                      {slider("Corner radius", "radius", 128)}
                    </>
                  )}
                </>
              )}
            </>
          )}
          {c.link && (
            <button onClick={() => edit((p) => linkClips(p, selectedIds()))}>
              Unlink audio and video
            </button>
          )}
        </fieldset>
      </details>
    </>
  );
}
