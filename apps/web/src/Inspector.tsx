import {
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  Trash2,
  AlignCenter,
  Flag,
  Plus,
} from "lucide-react";
import {
  getClip,
  writable,
  remove,
  endFrame,
  type Project,
  type Clip,
  labels,
} from "@cutroom/timeline-schema";
import { useEditor, useUI, edit, ui, seek } from "./store";
function Field({
  name,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (n: number) => void;
}) {
  return (
    <label className="numfield">
      <span>{name}</span>
      <input
        aria-label={name}
        type="number"
        min={min}
        max={max}
        step={step}
        key={value}
        defaultValue={Number(value.toFixed(3))}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const n = e.currentTarget.valueAsNumber;
          if (Number.isFinite(n) && n >= min && n <= max && n !== value)
            onChange(n);
          else e.currentTarget.value = String(Number(value.toFixed(3)));
        }}
      />
    </label>
  );
}
export default function Inspector() {
  const p = useEditor((s) => s.project),
    selected = useUI((s) => s.selected),
    found = selected ? getClip(p, selected) : undefined;
  const field = (cb: (c: Clip, doc: Project) => void) => {
    if (selected) edit((d) => cb(writable(d, selected).c, d));
  };
  const swap = (dir: number) => {
    if (!selected) return;
    edit((d) => {
      const { t, c } = writable(d, selected),
        ordered = [...t.clips].sort((a, b) => a.start - b.start),
        peer = ordered[ordered.indexOf(c) + dir];
      if (!peer) return;
      const first = dir === 1 ? c : peer,
        second = dir === 1 ? peer : c,
        initial = first.start,
        gap = second.start - initial - first.duration;
      second.start = initial;
      first.start = initial + second.duration + gap;
    });
  };
  const c = found?.c;
  return (
    <aside className="inspector panel">
      <header className="panel-head">
        <h2>
          <SlidersHorizontal /> Inspector
        </h2>
        {c && (
          <button
            title="Show sequence settings"
            onClick={() => ui({ selected: null })}
          >
            <AlignCenter />
          </button>
        )}
      </header>
      {c && found ? (
        <div className="inspector-body">
          <div className="ins-title">
            <small>{labels[found.t.role]} clip</small>
            <h3>{c.text !== null ? "Text layer" : c.name}</h3>
          </div>
          <fieldset disabled={found.t.locked}>
            <legend>Timing</legend>
            <div className="fields">
              <Field
                name="Start (s)"
                min={0}
                max={21600}
                step={1 / p.fps}
                value={c.start / p.fps}
                onChange={(v) =>
                  field((c) => {
                    c.start = Math.round(v * p.fps);
                  })
                }
              />
              <Field
                name="Length (s)"
                min={1 / p.fps}
                max={21600}
                step={1 / p.fps}
                value={c.duration / p.fps}
                onChange={(v) =>
                  field((c) => {
                    c.duration = Math.round(v * p.fps);
                  })
                }
              />
            </div>
            {c.assetId &&
              p.assets.find((a) => a.id === c.assetId)?.kind !== "image" && (
                <div className="fields">
                  <Field
                    name="Source in (s)"
                    min={0}
                    max={7200}
                    step={0.01}
                    value={c.sourceIn}
                    onChange={(v) =>
                      field((c) => {
                        c.sourceIn = v;
                      })
                    }
                  />
                  <Field
                    name="Speed"
                    min={0.25}
                    max={4}
                    step={0.25}
                    value={c.speed}
                    onChange={(v) =>
                      field((c) => {
                        c.duration = Math.max(
                          1,
                          Math.floor((c.duration * c.speed) / v),
                        );
                        c.speed = v;
                      })
                    }
                  />
                </div>
              )}
          </fieldset>
          <fieldset disabled={found.t.locked}>
            <legend>Transform</legend>
            <div className="fields">
              <Field
                name="X (%)"
                min={0}
                max={100}
                value={c.x * 100}
                onChange={(v) =>
                  field((c) => {
                    c.x = v / 100;
                  })
                }
              />
              <Field
                name="Y (%)"
                min={0}
                max={100}
                value={c.y * 100}
                onChange={(v) =>
                  field((c) => {
                    c.y = v / 100;
                  })
                }
              />
              <Field
                name="Scale (%)"
                min={5}
                max={400}
                value={c.scale * 100}
                onChange={(v) =>
                  field((c) => {
                    c.scale = v / 100;
                  })
                }
              />
              <Field
                name="Rotation (°)"
                min={-180}
                max={180}
                value={c.rotation}
                onChange={(v) =>
                  field((c) => {
                    c.rotation = v;
                  })
                }
              />
              <Field
                name="Opacity (%)"
                min={0}
                max={100}
                value={c.opacity * 100}
                onChange={(v) =>
                  field((c) => {
                    c.opacity = v / 100;
                  })
                }
              />
              {c.assetId &&
                p.assets.find((a) => a.id === c.assetId)?.kind !== "audio" && (
                  <Field
                    name="Crop (%)"
                    min={0}
                    max={45}
                    value={c.crop * 100}
                    onChange={(v) =>
                      field((c) => {
                        c.crop = v / 100;
                      })
                    }
                  />
                )}{" "}
              {c.assetId &&
                p.assets.find((a) => a.id === c.assetId)?.hasAudio && (
                  <Field
                    name="Gain (%)"
                    min={0}
                    max={200}
                    value={c.gain * 100}
                    onChange={(v) =>
                      field((c) => {
                        c.gain = v / 100;
                      })
                    }
                  />
                )}
            </div>
          </fieldset>
          {c.text !== null && (
            <fieldset disabled={found.t.locked}>
              <legend>Text</legend>
              <textarea
                aria-label="Layer text"
                value={c.text}
                maxLength={300}
                onChange={(e) =>
                  field((c) => {
                    c.text = e.target.value;
                  })
                }
              />
              <div className="fields">
                <label className="numfield">
                  Entrance
                  <select
                    value={c.animation}
                    onChange={(e) =>
                      field((clip) => {
                        clip.animation = e.target.value as Clip["animation"];
                      })
                    }
                  >
                    <option value="none">None</option>
                    <option value="fade">Fade</option>
                    <option value="slide">Slide</option>
                    <option value="pop">Pop</option>
                  </select>
                </label>
                <label className="numfield">
                  Typeface
                  <select
                    value={c.font}
                    onChange={(e) =>
                      field((c) => {
                        c.font = e.target.value as Clip["font"];
                      })
                    }
                  >
                    <option value="sans">Sans serif</option>
                    <option value="serif">Serif</option>
                    <option value="mono">Monospace</option>
                  </select>
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={c.bold}
                    onChange={(e) =>
                      field((c) => {
                        c.bold = e.target.checked;
                      })
                    }
                  />
                  Bold
                </label>
                <Field
                  name="Font size"
                  min={12}
                  max={240}
                  value={c.fontSize}
                  onChange={(v) =>
                    field((c) => {
                      c.fontSize = v;
                    })
                  }
                />
                <label className="numfield">
                  Color
                  <input
                    aria-label="Text color"
                    type="color"
                    value={c.color}
                    onChange={(e) =>
                      field((c) => {
                        c.color = e.target.value;
                      })
                    }
                  />
                </label>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={c.box}
                  onChange={(e) =>
                    field((c) => {
                      c.box = e.target.checked;
                    })
                  }
                />{" "}
                Background box
              </label>
            </fieldset>
          )}
          <fieldset disabled={found.t.locked}>
            <legend>Fades</legend>
            <div className="fields">
              <Field
                name="Fade in (s)"
                min={0}
                max={c.duration / p.fps}
                step={0.1}
                value={c.fadeIn / p.fps}
                onChange={(v) =>
                  field((c) => {
                    c.fadeIn = Math.round(v * p.fps);
                  })
                }
              />
              <Field
                name="Fade out (s)"
                min={0}
                max={c.duration / p.fps}
                step={0.1}
                value={c.fadeOut / p.fps}
                onChange={(v) =>
                  field((c) => {
                    c.fadeOut = Math.round(v * p.fps);
                  })
                }
              />
            </div>
          </fieldset>
          <div className="ins-actions">
            <button title="Move before previous clip" onClick={() => swap(-1)}>
              <ChevronLeft /> Earlier
            </button>
            <button title="Move after next clip" onClick={() => swap(1)}>
              Later <ChevronRight />
            </button>
          </div>
          <button
            className="wide-btn"
            onClick={() => selected && edit((d) => remove(d, selected, true))}
          >
            <Trash2 />
            Ripple delete
          </button>
        </div>
      ) : (
        <div className="inspector-body">
          <div className="ins-title">
            <small>Sequence</small>
            <h3>{p.name}</h3>
          </div>
          <fieldset>
            <legend>Format</legend>
            <dl>
              <dt>Canvas</dt>
              <dd>{p.aspect}</dd>
              <dt>Timebase</dt>
              <dd>{p.fps} fps</dd>
              <dt>Duration</dt>
              <dd>{(endFrame(p) / p.fps).toFixed(2)} s</dd>
            </dl>
          </fieldset>
          <fieldset>
            <legend>Markers</legend>
            {p.markers.length === 0 ? (
              <p className="muted-text">No markers in this sequence.</p>
            ) : (
              p.markers.map((m) => (
                <div className="marker-item" key={m.id}>
                  <button onClick={() => seek(m.frame)}>
                    <Flag />
                    {m.label}
                  </button>
                  <button
                    aria-label={"Remove " + m.label}
                    onClick={() =>
                      edit((d) => {
                        d.markers = d.markers.filter((v) => v.id !== m.id);
                      })
                    }
                  >
                    <Trash2 />
                  </button>
                </div>
              ))
            )}
            <button
              className="wide-btn"
              onClick={() =>
                edit((d) => {
                  d.markers.push({
                    id: crypto.randomUUID(),
                    frame: useUI.getState().frame,
                    label: "Marker " + (d.markers.length + 1),
                  });
                })
              }
            >
              <Plus />
              Add marker
            </button>
          </fieldset>
          <p className="hint">
            Select a timeline clip to adjust its timing, position and fades.
          </p>
        </div>
      )}
    </aside>
  );
}
