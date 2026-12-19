import { ScrubInput } from "./ScrubInput";
import { useState, useRef } from "react";
import { type Axis, type Clip, type CurveKey, transformAt } from "./model";
import { at } from "./animation";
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
}: {
  c: Clip;
  frame: number;
  write: Write;
  speed?: boolean;
}) {
  const [axis, A] = useState<Axis>(speed ? "speed" : "scale"),
    [velocity, V] = useState(false);
  const drag = useRef<{
    i: number;
    side: "incoming" | "outgoing" | "point";
    lo: number;
    hi: number;
  } | null>(null);
  const base =
    axis === "speed"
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
      <summary>Value &amp; velocity graph</summary>
      <div>
        {!speed && (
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
        <button aria-pressed={!velocity} onClick={() => V(false)}>
          Value
        </button>
        <button aria-pressed={velocity} onClick={() => V(true)}>
          Velocity
        </button>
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
              axis === "scale"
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
            Math.min(0.5, (mx - x(k.frame)) / (x(other.frame) - x(k.frame))),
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
      <label>
        Frame {frame}
        <input
          aria-label="Graph value"
          type="number"
          ref={(el) => {
            if (el && document.activeElement !== el)
              el.value = String(+value.toFixed(4));
          }}
          defaultValue={+value.toFixed(4)}
          step=".01"
          onBlur={(e) => {
            const val = Number(e.target.value);
            if (Number.isFinite(val) && val !== +value.toFixed(4))
              set({
                value:
                  axis === "speed" ? Math.max(0.05, Math.min(16, val)) : val,
              });
          }}
        />
      </label>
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
export function Wheels({ c, write }: { c: Clip; write: Write }) {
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
                  e.currentTarget.setPointerCapture(e.pointerId);
                  update(e);
                }}
                onPointerMove={update}
                onDoubleClick={() => change(i, [0, 0, 0])}
              >
                <i
                  style={{ left: 50 + x * 50 + "%", top: 50 + y * 50 + "%" }}
                />
              </div>
              <ScrubInput
                label={label + " lightness"}
                min={-1}
                max={1}
                step={0.01}
                reset={0}
                value={b}
                change={(v) => change(i, [x, y, v])}
              />
            </div>
          );
        })}
      </div>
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
