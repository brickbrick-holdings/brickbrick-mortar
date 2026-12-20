import { useRef, useState, useEffect, type ReactNode } from "react";
import { beginTransaction, commitTransaction, seek } from "./session";
import { at } from "./animation";
import type { Clip, CurveKey } from "./model";
type Props = {
  label: string;
  min: number;
  max: number;
  value: number;
  step: number;
  reset: number;
  unit?: string;
  change: (v: number) => void;
  children?: ReactNode;
};

export function scrubPosition(v: number, min: number, max: number) {
  if (max <= min) return 0;
  const u = Math.min(max, Math.max(min, v));
  if (min < 0 && max > 0) return 0.5 + (0.5 * u) / (u < 0 ? -min : max);
  return min > 0 && max / Math.max(1, min) >= 20
    ? Math.log(u / min) / Math.log(max / min)
    : (u - min) / (max - min);
}
export function scrubValue(t: number, min: number, max: number, step: number) {
  if (t <= 0) return min;
  if (t >= 1) return max;
  const raw =
    min < 0 && max > 0
      ? (2 * t - 1) * (t < 0.5 ? -min : max)
      : min > 0 && max / Math.max(1, min) >= 20
        ? min * Math.pow(max / min, t)
        : min + t * (max - min);
  return Math.max(
    min,
    Math.min(max, +(Math.round(raw / step) * step).toFixed(7)),
  );
}
export function ScrubInput({
  label,
  min,
  max,
  value,
  step,
  reset,
  unit = "",
  change,
  children,
}: Props) {
  const [draft, type] = useState<string | null>(null);
  const drag = useRef<{
      id: number;
      x: number;
      y: number;
      t: number;
      moved: boolean;
      readout: boolean;
    } | null>(null),
    active = useRef(false),
    row = useRef<HTMLDivElement>(null),
    last = useRef(value);
  const percent =
    /^(Opacity|Scale|Box opacity|LUT intensity|Voice isolation strength|Room send|Delay ·)/i.test(
      label,
    ) && max <= 10;
  const suffix =
    unit ||
    (percent
      ? "%"
      : /Hz\)/i.test(label)
        ? " Hz"
        : /dB\)| fader$/i.test(label)
          ? " dB"
          : /EV\)/.test(label)
            ? " EV"
            : /Rotation/.test(label)
              ? "°"
              : /\(s\)/.test(label)
                ? " s"
                : label === "Speed multiplier"
                  ? "×"
                  : "");
  const fmt = (n: number) => +(n * (percent ? 100 : 1)).toFixed(6);
  const places = suffix === " EV" ? 2 : /dB|°/.test(suffix) ? 1 : 0;
  const display =
    (suffix === " EV" && value >= 0 ? "+" : "") +
    fmt(value).toLocaleString("en-US", {
      minimumFractionDigits: places,
      maximumFractionDigits: Math.max(places, step >= 1 ? 0 : 3),
    }) +
    suffix;
  const t = scrubPosition(value, min, max),
    zero = min < 0 && max > 0 ? 0.5 : 0;
  const apply = (n: number) => {
    if (!Number.isFinite(n)) return;
    const v = Math.max(min, Math.min(max, +n.toFixed(7)));
    if (v !== last.current) {
      last.current = v;
      change(v);
    }
  };
  last.current = value;
  function begin() {
    if (!active.current) {
      active.current = true;
      beginTransaction();
    }
  }
  function end(cancel = false) {
    drag.current = null;
    if (active.current) {
      active.current = false;
      commitTransaction(cancel);
    }
  }
  useEffect(() => () => end(), []);
  function start() {
    begin();
    type(String(fmt(value)));
  }
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    if (
      e.ctrlKey ||
      !e.deltaY ||
      drag.current ||
      (!e.shiftKey && !row.current?.contains(document.activeElement))
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    apply(last.current - Math.sign(e.deltaY) * step * (e.altKey ? 3 : 1));
    if (draft !== null) type(String(fmt(last.current)));
  };
  useEffect(() => {
    const el = row.current!;
    const onWheel = (e: WheelEvent) => wheel.current(e);
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  return (
    <div ref={row} className="scrub10">
      <button
        type="button"
        aria-label={"Reset " + label}
        title={"Reset to " + fmt(reset) + suffix}
        className="reset10"
        data-edited={Math.abs(value - reset) > 1e-6}
        onClick={() => apply(reset)}
      >
        •
      </button>
      {draft === null ? (
        <button
          type="button"
          role="slider"
          className="drag10"
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={display}
          title={
            label +
            " · Drag to adjust, Shift for precision, Alt for speed. Double-click label to reset."
          }
          onDoubleClick={(e) => {
            if (!(e.target as Element).closest("b")) apply(reset);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              end(true);
              return;
            }
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              start();
              return;
            }
            if (
              [
                "ArrowLeft",
                "ArrowDown",
                "ArrowRight",
                "ArrowUp",
                "Home",
                "End",
              ].includes(e.key)
            ) {
              e.preventDefault();
              apply(
                e.key === "Home"
                  ? min
                  : e.key === "End"
                    ? max
                    : last.current +
                      (/Left|Down/.test(e.key) ? -1 : 1) *
                        step *
                        (e.altKey ? 3 : e.shiftKey ? 0.1 : 1),
              );
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || drag.current) return;
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              t,
              moved: false,
              readout: !!(e.target as Element).closest("b"),
            };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d || d.id !== e.pointerId) return;
            const dx =
              / fader$/.test(label) &&
              Math.abs(e.clientY - d.y) > Math.abs(e.clientX - d.x)
                ? d.y - e.clientY
                : e.clientX - d.x;
            if (!d.moved && Math.abs(dx) < 2) return;
            d.moved = true;
            begin();
            d.x = e.clientX;
            d.y = e.clientY;
            d.t = Math.max(
              0,
              Math.min(
                1,
                d.t + (dx / 220) * (e.shiftKey ? 0.1 : e.altKey ? 3 : 1),
              ),
            );
            apply(scrubValue(d.t, min, max, step));
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            if (!d || d.id !== e.pointerId) return;
            end(false);
            if (!d.moved && d.readout) start();
          }}
          onLostPointerCapture={() => {
            if (drag.current) end(false);
          }}
          onPointerCancel={() => {
            if (drag.current) end(false);
          }}
        >
          <i
            style={{
              left: Math.min(zero, t) * 100 + "%",
              width: Math.abs(t - zero) * 100 + "%",
            }}
          />
          <span>{label.replace(/ \((EV|dB|Hz|s)\)$/, "")}</span>
          <b>{display}</b>
        </button>
      ) : (
        <input
          type="text"
          inputMode="decimal"
          autoFocus
          aria-label={label + " exact value"}
          value={draft}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            const raw = e.target.value;
            if (!/^[+-]?\d*\.?\d*$/.test(raw)) return;
            type(raw);
            if (/\d/.test(raw)) apply(Number(raw) / (percent ? 100 : 1));
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              e.preventDefault();
              end(true);
              type(null);
            } else if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (["ArrowUp", "ArrowDown"].includes(e.key)) {
              e.preventDefault();
              apply(
                last.current +
                  (e.key === "ArrowUp" ? 1 : -1) *
                    step *
                    (e.altKey ? 3 : e.shiftKey ? 0.1 : 1),
              );
              type(String(fmt(last.current)));
            }
          }}
          onBlur={() => {
            end(!/\d/.test(draft));
            type(null);
          }}
        />
      )}
      {children}
    </div>
  );
}
export function AnimatedInput({
  c,
  axis,
  frame,
  write,
  ...props
}: Props & {
  c: Clip;
  axis: string;
  frame: number;
  write: (k: keyof Clip, v: unknown) => void;
}) {
  const keys = c.curves?.[axis] || [],
    key = keys.find((k) => k.frame === frame),
    prev = keys.filter((k) => k.frame < frame).at(-1),
    next = keys.find((k) => k.frame > frame),
    value = at(keys, frame, props.value)[0];
  function set(v?: number) {
    const list: CurveKey[] = keys.filter((k) => k.frame !== frame);
    if (v !== undefined)
      list.push({ ...key, frame, value: v, mode: key?.mode || "Linear" });
    write("curves", {
      ...c.curves,
      [axis]: list.sort((a, b) => a.frame - b.frame),
    });
  }
  return (
    <ScrubInput
      {...props}
      value={value}
      change={(v) =>
        keys.length ||
        axis === "rotation" ||
        (["x", "y", "scale"].includes(axis) && c.motion?.length)
          ? set(v)
          : props.change(v)
      }
    >
      <button
        aria-label={"Previous " + props.label + " key"}
        disabled={!prev}
        onClick={() => seek(c.start + prev!.frame)}
      >
        ‹
      </button>
      <button
        aria-label={props.label + " keyframe"}
        aria-pressed={!!key}
        onClick={() => set(key ? undefined : value)}
      >
        {key ? "◆" : "◇"}
      </button>
      <button
        aria-label={"Next " + props.label + " key"}
        disabled={!next}
        onClick={() => seek(c.start + next!.frame)}
      >
        ›
      </button>
    </ScrubInput>
  );
}
