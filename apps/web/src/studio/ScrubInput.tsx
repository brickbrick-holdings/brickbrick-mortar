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
  const [draft, type] = useState<string | null>(null),
    pointer = useRef<{
      id: number;
      x: number;
      value: number;
      moved: boolean;
    } | null>(null),
    cancel = useRef(false);
  function apply(v: number) {
    if (Number.isFinite(v))
      change(Math.max(min, Math.min(max, Math.round(v * 1e6) / 1e6)));
  }
  function end(rollback = false) {
    if (pointer.current?.moved) commitTransaction(rollback);
    pointer.current = null;
  }
  useEffect(
    () => () => {
      if (pointer.current?.moved) commitTransaction(true);
    },
    [],
  );
  const start = () => {
    cancel.current = false;
    type(String(+value.toFixed(5)));
  };
  return (
    <div className="scrub10">
      <button
        type="button"
        aria-label={"Reset " + label}
        title={"Reset to " + reset}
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
          onDoubleClick={() => apply(reset)}
          onKeyDown={(e) => {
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
              e.stopPropagation();
              apply(
                e.key === "Home"
                  ? min
                  : e.key === "End"
                    ? max
                    : value +
                      (["ArrowLeft", "ArrowDown"].includes(e.key) ? -1 : 1) *
                        step *
                        (e.shiftKey ? 0.1 : 1),
              );
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            pointer.current = {
              id: e.pointerId,
              x: e.clientX,
              value,
              moved: false,
            };
          }}
          onPointerMove={(e) => {
            const d = pointer.current;
            if (!d || d.id !== e.pointerId) return;
            const dx = e.clientX - d.x;
            if (!d.moved && Math.abs(dx) < 2) return;
            if (!d.moved) {
              beginTransaction();
              d.moved = true;
            }
            apply(d.value + dx * step * (e.shiftKey ? 0.1 : 1));
          }}
          onPointerUp={(e) => {
            const d = pointer.current;
            if (!d || e.pointerId !== d.id) return;
            end();
            if (!d.moved) start();
          }}
          onLostPointerCapture={() => end(true)}
          onPointerCancel={() => end(true)}
        >
          <i
            style={{
              width:
                Math.min(
                  100,
                  Math.max(0, (100 * (value - min)) / (max - min)),
                ) + "%",
            }}
          />
          <span>{label}</span>
          <b>
            {+value.toFixed(4)}
            {unit}
          </b>
        </button>
      ) : (
        <input
          aria-label={label + " exact value"}
          type="number"
          autoFocus
          step="any"
          min={min}
          max={max}
          value={draft}
          onFocus={(e) => e.target.select()}
          onChange={(e) => type(e.target.value)}
          onDoubleClick={() => {
            cancel.current = true;
            type(null);
            apply(reset);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              cancel.current = true;
              type(null);
            } else if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={() => {
            if (!cancel.current && draft.trim()) apply(Number(draft));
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
