import { AnimatedInput, ScrubInput } from "./ScrubInput";
import { useState, useRef } from "react";
import { type Axis, type Clip, type CurveKey, transformAt } from "./model";
import { at, easings, easeSegment } from "./animation";
import {
  beginTransaction,
  commitTransaction,
  ipc,
  seek,
  error,
  ui,
} from "./session";
type Write = (key: keyof Clip, v: unknown) => void;
export function Graph({
  c,
  frame,
  write,
  speed = false,
  gain = false,
}: {
  c: Clip;
  frame: number;
  write: Write;
  speed?: boolean;
  gain?: boolean;
}) {
  const [axis, A] = useState<Axis | "gain">(
      gain ? "gain" : speed ? "speed" : "scale",
    ),
    [velocity, V] = useState(false);
  const drag = useRef<{
    i: number;
    side: "incoming" | "outgoing" | "point";
    lo: number;
    hi: number;
  } | null>(null);
  const base =
    axis === "gain"
      ? 0
      : axis === "speed"
        ? 1
        : axis === "opacity"
          ? c.opacity
          : transformAt(c, frame)[axis];
  const keys = c.curves?.[axis] || [],
    end = Math.max(1, c.duration - 1);
  const [value, dv] = at(keys, frame, base);
  const i = keys.findIndex((k) => k.frame === frame);
  const prev = keys.filter((k) => k.frame < frame).at(-1),
    next = keys.find((k) => k.frame > frame);
  function change(data: CurveKey[]) {
    write("curves", {
      ...c.curves,
      [axis]: data.sort((a, b) => a.frame - b.frame),
    });
  }
  function set(v: Partial<CurveKey>) {
    change([
      ...keys.filter((k) => k.frame !== frame),
      { ...(keys[i] ?? { frame, mode: "Auto Bezier", value }), ...v },
    ]);
  }
  const points = Array.from(
    { length: 151 },
    (_, j) => at(keys, (j * end) / 150, base)[velocity ? 1 : 0],
  );
  const low = Math.min(...points),
    high = Math.max(...points),
    margin = Math.max(0.1, (high - low) * 0.25);
  const lo = drag.current?.lo ?? low - margin,
    hi = drag.current?.hi ?? high + margin;
  const x = (f: number) => 10 + (f * 260) / end,
    y = (v: number) => 106 - (96 * (v - lo)) / (hi - lo);
  const mode = keys[i]?.mode || "Auto Bezier";
  return (
    <details className="graph8">
      <summary>
        {gain ? "Gain automation (dB)" : "Value & velocity graph"}
      </summary>
      <div>
        {!speed && !gain && (
          <select
            aria-label="Animated property"
            value={axis}
            onChange={(e) => A(e.target.value as Axis)}
          >
            {(["x", "y", "scale", "rotation", "opacity"] as const).map((k) => (
              <option key={k} value={k}>
                {k === "x" || k === "y" ? "Position " + k.toUpperCase() : k}
              </option>
            ))}
          </select>
        )}
        <span className="graph-mode">
          <button aria-pressed={!velocity} onClick={() => V(false)}>
            Value
          </button>
          <button aria-pressed={velocity} onClick={() => V(true)}>
            Velocity
          </button>
        </span>
      </div>
      <svg
        viewBox="0 0 280 116"
        onPointerUp={() => {
          if (drag.current) commitTransaction();
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          if (drag.current) commitTransaction(true);
          drag.current = null;
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !e.buttons) return;
          const r = e.currentTarget.getBoundingClientRect(),
            mx = ((e.clientX - r.left) * 280) / r.width,
            my = ((e.clientY - r.top) * 116) / r.height;
          if (d.side === "point") {
            const first = (keys[d.i - 1]?.frame ?? -1) + 1,
              last = (keys[d.i + 1]?.frame ?? c.duration) - 1;
            const f = Math.min(
              last,
              Math.max(first, Math.round(((mx - 10) * end) / 260)),
            );
            const [min, max] =
              axis === "gain"
                ? [-60, 12]
                : axis === "scale"
                  ? [0.05, 8]
                  : axis === "speed"
                    ? [0.05, 16]
                    : axis === "opacity"
                      ? [0, 1]
                      : axis === "rotation"
                        ? [-360, 360]
                        : [-8, 9];
            const v = Math.max(
              min,
              Math.min(max, lo + ((106 - my) * (hi - lo)) / 96),
            );
            change(
              keys.map((k, j) =>
                j === d.i ? { ...k, frame: f, value: v } : k,
              ),
            );
            seek(c.start + f);
            return;
          }
          const k = keys[d.i],
            incoming = d.side === "incoming",
            other = keys[d.i + (incoming ? -1 : 1)];
          const f = Math.max(
            0.001,
            Math.min(0.9, (mx - x(k.frame)) / (x(other.frame) - x(k.frame))),
          );
          const dy = lo + ((106 - my) * (hi - lo)) / 96 - k.value;
          const opposite = incoming ? "outgoing" : "incoming",
            otherSide = keys[d.i + (incoming ? 1 : -1)];
          const v = { ...k, [d.side]: [f, dy] };
          if (otherSide) {
            const r = k[opposite]?.[0] ?? 1 / 3;
            v[opposite] = [
              r,
              (-dy * r * Math.abs(k.frame - otherSide.frame)) /
                (f * Math.abs(k.frame - other.frame)),
            ];
          }
          change(keys.map((p, j) => (j === d.i ? v : p)));
        }}
      >
        <path
          d="M10 10H270 M10 34H270 M10 58H270 M10 82H270 M75 10V106 M140 10V106 M205 10V106"
          stroke="currentColor"
          opacity=".14"
        />
        <path
          d={"M10 106H270 M" + x(frame) + " 6V110"}
          stroke="currentColor"
          opacity=".4"
          fill="none"
        />
        <polyline
          stroke="#e39159"
          strokeWidth="2"
          fill="none"
          points={points
            .map((p, j) => x((j * end) / 150) + "," + y(p))
            .join(" ")}
        />
        {keys.map((k, j) => (
          <g key={k.frame}>
            {!velocity &&
              (["outgoing", "incoming"] as const).map((side) => {
                const adj = keys[j + (side === "incoming" ? -1 : 1)];
                if (
                  !adj ||
                  (side === "incoming" ? adj : k).mode !== "Continuous Bezier"
                )
                  return null;
                const [f, a] = k[side] || [1 / 3, 0],
                  xx = x(k.frame + (adj.frame - k.frame) * f),
                  yy = y(k.value + a);
                return (
                  <g key={side}>
                    <line
                      x1={x(k.frame)}
                      y1={y(k.value)}
                      x2={xx}
                      y2={yy}
                      stroke="currentColor"
                    />
                    <circle
                      cx={xx}
                      cy={yy}
                      r="4"
                      fill="#71abcf"
                      onPointerDown={(e) => {
                        e.currentTarget.ownerSVGElement!.setPointerCapture(
                          e.pointerId,
                        );
                        beginTransaction();
                        drag.current = { i: j, side, lo, hi };
                      }}
                    />
                  </g>
                );
              })}
            <circle
              cx={x(k.frame)}
              cy={y(velocity ? at(keys, k.frame)[1] : k.value)}
              r="4"
              fill={frame === k.frame ? "#e39159" : "currentColor"}
              style={{ cursor: velocity ? "pointer" : "move" }}
              onPointerDown={(e) => {
                seek(c.start + k.frame);
                if (velocity) return;
                beginTransaction();
                e.currentTarget.ownerSVGElement!.setPointerCapture(e.pointerId);
                drag.current = { i: j, side: "point", lo, hi };
              }}
            />
          </g>
        ))}
      </svg>
      <div>
        <button disabled={!prev} onClick={() => seek(c.start + prev!.frame)}>
          Prev
        </button>
        <button
          onClick={() =>
            i < 0 ? set({}) : change(keys.filter((k) => k.frame !== frame))
          }
        >
          {i < 0 ? "Add key" : "Remove key"}
        </button>
        <button disabled={!next} onClick={() => seek(c.start + next!.frame)}>
          Next
        </button>
      </div>
      <ScrubInput
        label="Graph value"
        min={
          axis === "gain"
            ? -60
            : axis === "speed"
              ? 0.05
              : axis === "scale"
                ? 0.05
                : axis === "opacity"
                  ? 0
                  : axis === "rotation"
                    ? -360
                    : -2
        }
        max={
          axis === "gain"
            ? 12
            : axis === "speed"
              ? 16
              : axis === "scale"
                ? 8
                : axis === "opacity"
                  ? 1
                  : axis === "rotation"
                    ? 360
                    : 2
        }
        value={value}
        step={0.01}
        reset={["scale", "speed", "opacity"].includes(axis) ? 1 : 0}
        change={(value) => set({ value })}
      />
      <div className="easings15" aria-label="Easing presets">
        {(Object.keys(easings) as (keyof typeof easings)[]).map((name) => {
          const [x, y, z, w] = easings[name];
          return (
            <button
              type="button"
              key={name}
              title={
                keys.length < 2
                  ? "Add two keyframes first"
                  : "Apply to the segment at the playhead"
              }
              disabled={keys.length < 2}
              onClick={() => change(easeSegment(keys, frame, name))}
            >
              <svg aria-hidden="true" viewBox="0 -5 24 28">
                <path
                  stroke="currentColor"
                  strokeWidth="1.7"
                  fill="none"
                  d={[
                    "M1 20 C",
                    1 + x * 22,
                    20 - y * 18,
                    1 + z * 22,
                    20 - w * 18,
                    23,
                    2,
                  ].join(" ")}
                />
              </svg>
              {name}
            </button>
          );
        })}
      </div>
      <label>
        Interpolation
        <select value={mode} onChange={(e) => set({ mode: e.target.value })}>
          {[
            "Linear",
            "Hold",
            "Ease In",
            "Ease Out",
            "Auto Bezier",
            "Continuous Bezier",
          ].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </label>
      <small>
        {dv.toFixed(4)} per frame
        {speed ? " · Relative to clip speed. Duration stays fixed." : ""}
      </small>
    </details>
  );
}
export function Wheels({
  c,
  write,
  frame,
}: {
  c: Clip;
  write: Write;
  frame: number;
}) {
  const wheels = c.wheels || [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const change = (i: number, v: number[]) =>
    write(
      "wheels",
      wheels.map((p, j) => (i === j ? v : p)),
    );
  return (
    <>
      <div className="wheels8">
        {["Shadows", "Midtones", "Highlights"].map((label, i) => {
          const [x, y, b] = wheels[i];
          const update = (e: React.PointerEvent<HTMLDivElement>) => {
            if (!e.buttons) return;
            const r = e.currentTarget.getBoundingClientRect(),
              x = (2 * (e.clientX - r.left)) / r.width - 1,
              y = (2 * (e.clientY - r.top)) / r.height - 1,
              len = Math.max(1, Math.hypot(x, y));
            change(i, [x / len, y / len, b]);
          };
          return (
            <div key={label}>
              {label}
              <div
                className="wheel8"
                onPointerDown={(e) => {
                  beginTransaction();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  update(e);
                }}
                onPointerMove={update}
                onLostPointerCapture={() => commitTransaction()}
                onPointerCancel={() => commitTransaction(true)}
                onDoubleClick={() => change(i, [0, 0, 0])}
              >
                <i
                  style={{ left: 50 + x * 50 + "%", top: 50 + y * 50 + "%" }}
                />
              </div>
            </div>
          );
        })}
      </div>
      {["Shadows", "Midtones", "Highlights"].map((label, i) => {
        const [x, y, b] = wheels[i];
        return (
          <AnimatedInput
            key={label}
            c={c}
            write={write}
            frame={frame}
            axis={["liftY", "gammaY", "gainY"][i]}
            label={label + " lightness"}
            min={-1}
            max={1}
            step={0.01}
            reset={0}
            value={b}
            change={(v) => change(i, [x, y, v])}
          />
        );
      })}
      <button
        onClick={() =>
          void ipc<boolean>("export_grade", { clip: c })
            .then((ok) => {
              if (ok) ui({ status: "Grade saved" });
            })
            .catch(error)
        }
      >
        Export as .cube LUT
      </button>
    </>
  );
}

const curveNames = [
  "Luma",
  "Red",
  "Green",
  "Blue",
  "Hue vs Hue",
  "Hue vs Sat",
  "Hue vs Luma",
];
export function ColorSplines({ c, write }: { c: Clip; write: Write }) {
  const [channel, select] = useState(0),
    [knot, focus] = useState(3);
  const dragging = useRef<number | null>(null);
  const s = c.colorCurves ?? {
    knots: curveNames.map(() => Array(7).fill(0)),
    qualify: false,
    hue: 0,
    width: 0.2,
    saturation: 0.15,
    low: 0,
    high: 1,
  };
  const hue = channel > 3,
    points = s.knots[channel];
  const base = (i: number) => (hue ? 0.5 : i / 6);
  function value(i: number, v: number) {
    const k = s.knots.map((a) => [...a]);
    k[channel][i] = Math.max(-0.5, Math.min(0.5, v));
    if (hue && (i === 0 || i === 6))
      k[channel][0] = k[channel][6] = k[channel][i];
    write("colorCurves", { ...s, knots: k });
  }
  const axis = (v: number) => 110 - 100 * Math.max(0, Math.min(1, v));
  const path = Array.from({ length: 121 }, (_, n) => {
    const i = Math.min(5, Math.floor(n / 20)),
      x = n / 20 - i;
    const [a, b, c, d] = [i - 1, i, i + 1, i + 2].map(
      (j) => points[hue ? (j + 6) % 6 : Math.min(6, Math.max(0, j))],
    );
    const y =
      b +
      0.5 *
        x *
        (c - a + x * (2 * a - 5 * b + 4 * c - d + x * (3 * (b - c) + d - a)));
    return [10 + n * 2, axis((hue ? 0.5 : n / 120) + y)].join(",");
  }).join(" ");
  return (
    <details className="spline10">
      <summary>Curves and HSL qualifier</summary>
      <select
        aria-label="Color curve"
        value={channel}
        onChange={(e) => select(+e.target.value)}
      >
        {curveNames.map((v, i) => (
          <option value={i} key={v}>
            {v}
          </option>
        ))}
      </select>
      <svg
        viewBox="0 0 260 120"
        onPointerMove={(e) => {
          if (dragging.current === null) return;
          const r = e.currentTarget.getBoundingClientRect(),
            at = dragging.current;
          value(
            at,
            (110 - (120 * (e.clientY - r.top)) / r.height) / 100 - base(at),
          );
        }}
        onLostPointerCapture={() => {
          dragging.current = null;
          commitTransaction();
        }}
        onPointerCancel={() => {
          dragging.current = null;
          commitTransaction(true);
        }}
      >
        <path
          d="M10 10H250V110H10Z M10 35H250 M10 60H250 M10 85H250 M70 10V110 M130 10V110 M190 10V110"
          fill="none"
          stroke="currentColor"
          opacity=".22"
        />
        <polyline
          points={path}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
        />
        {points.map((v, i) => (
          <circle
            key={i}
            cx={10 + 40 * i}
            cy={axis(base(i) + v)}
            r={4}
            fill={i === knot ? "var(--accent)" : "currentColor"}
            onPointerDown={(e) => {
              beginTransaction();
              focus(i);
              dragging.current = i;
              e.currentTarget.ownerSVGElement!.setPointerCapture(e.pointerId);
            }}
          />
        ))}
      </svg>
      <select
        aria-label="Curve control point"
        value={knot}
        onChange={(e) => focus(+e.target.value)}
      >
        {points.map((_, i) => (
          <option key={i} value={i}>
            {hue ? 60 * i + "°" : Math.round((i / 6) * 100) + "%"}
          </option>
        ))}
      </select>
      <ScrubInput
        label="Offset"
        min={-0.5}
        max={0.5}
        step={0.005}
        value={points[knot]}
        reset={0}
        change={(v) => value(knot, v)}
      />
      <label>
        <input
          type="checkbox"
          checked={s.qualify}
          onChange={(e) =>
            write("colorCurves", { ...s, qualify: e.target.checked })
          }
        />
        Limit curves to HSL range
      </label>
      {s.qualify &&
        (
          [
            ["hue", "Hue", 0],
            ["width", "Width", 0.2],
            ["saturation", "Minimum saturation", 0.15],
            ["low", "Minimum lightness", 0],
            ["high", "Maximum lightness", 1],
          ] as const
        ).map(([key, label, reset]) => (
          <ScrubInput
            key={key}
            label={label}
            reset={reset}
            value={s[key]}
            min={key === "high" ? s.low : 0}
            max={key === "low" ? s.high : 1}
            step={0.005}
            change={(v) => write("colorCurves", { ...s, [key]: v })}
          />
        ))}
      <button onClick={() => write("colorCurves", undefined)}>
        Reset all curves
      </button>
    </details>
  );
}
