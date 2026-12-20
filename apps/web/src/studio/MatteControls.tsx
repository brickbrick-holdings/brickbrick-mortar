import { AnimatedInput, ScrubInput } from "./ScrubInput";
import type { Clip, Matte } from "./model";
import { at } from "./animation";
export const defaults: Matte = {
  shape: 0,
  invert: false,
  feather: 0,
  blend: 0,
  x: 0.5,
  y: 0.5,
  width: 0.7,
  height: 0.7,
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
};
const modes = [
  "Normal",
  "Multiply",
  "Screen",
  "Overlay",
  "Soft light",
  "Hard light",
  "Add",
  "Darken",
  "Lighten",
  "Difference",
  "Exclusion",
  "Color",
];
const axes = {
  x: "maskX",
  y: "maskY",
  width: "maskWidth",
  height: "maskHeight",
  left: "cropLeft",
  right: "cropRight",
  top: "cropTop",
  bottom: "cropBottom",
};
export function MatteControls({
  c,
  frame,
  write,
}: {
  c: Clip;
  frame: number;
  write: (k: keyof Clip, v: unknown) => void;
}) {
  const m = c.matte || defaults,
    patch = (delta: Partial<Matte>) => write("matte", { ...m, ...delta });
  const slider = (k: keyof typeof axes) => {
    const axis = axes[k],
      keys = c.curves?.[axis] || [],
      value = at(keys, frame, m[k])[0];
    const label = axis.replace(/[A-Z]/, (v) => " " + v.toLowerCase());
    return (
      <AnimatedInput
        key={k}
        axis={axis}
        c={c}
        frame={frame}
        write={write}
        label={label}
        min={["width", "height"].includes(k) ? 0.01 : 0}
        max={axis.startsWith("crop") ? 0.49 : 1}
        step={0.005}
        value={value}
        reset={defaults[k]}
        change={(v) => patch({ [k]: v })}
      />
    );
  };
  return (
    <>
      {c.assetId && (
        <section className="subject15">
          <button
            type="button"
            aria-pressed={!!c.subject}
            onClick={() =>
              write(
                "subject",
                c.subject
                  ? undefined
                  : { threshold: 0.32, choke: 0, feather: 0.12, blur: 0 },
              )
            }
          >
            {c.subject
              ? "Remove subject mask"
              : "Isolate Subject / Remove Background"}
          </button>
          {c.subject && (
            <>
              <small>
                Local matte uses edge colors. For best results use a distinct
                background. Place replacement media on the track below.
              </small>
              {(["threshold", "choke", "feather", "blur"] as const).map(
                (k, i) => (
                  <ScrubInput
                    key={k}
                    label={
                      [
                        "Separation",
                        "Matte choke",
                        "Edge feather",
                        "Background blur",
                      ][i]
                    }
                    min={i === 1 ? -1 : 0}
                    max={1}
                    step={0.01}
                    value={c.subject![k]}
                    reset={[0.32, 0, 0.12, 0][i]}
                    change={(v) => write("subject", { ...c.subject, [k]: v })}
                  />
                ),
              )}
            </>
          )}
        </section>
      )}
      <details className="matte9">
        <summary>Mask, crop and blend</summary>
        <label>
          Blend
          <select
            value={m.blend}
            onChange={(e) => patch({ blend: Number(e.target.value) })}
          >
            {modes.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Mask
          <select
            value={m.shape}
            onChange={(e) => patch({ shape: Number(e.target.value) })}
          >
            <option value={0}>None</option>
            <option value={1}>Rectangle</option>
            <option value={2}>Ellipse</option>
          </select>
        </label>
        {!!m.shape && (
          <>
            {slider("x")}
            {slider("y")}
            {slider("width")}
            {slider("height")}
            <AnimatedInput
              c={c}
              axis="feather"
              frame={frame}
              write={write}
              label="Feather"
              min={0}
              max={1}
              step={0.01}
              reset={0}
              value={m.feather}
              change={(v) => patch({ feather: v })}
            />
            <label>
              <input
                type="checkbox"
                checked={m.invert}
                onChange={() => patch({ invert: !m.invert })}
              />
              Invert mask
            </label>
          </>
        )}
        <h4>Crop</h4>
        {slider("left")}
        {slider("right")}
        {slider("top")}
        {slider("bottom")}
      </details>
    </>
  );
}
