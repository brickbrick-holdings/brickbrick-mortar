import { useRef, useState } from "react";
import {
  transformAt,
  locate,
  type Project,
  type Clip,
  type Matte,
} from "./model";
import { defaults } from "./MatteControls";
import { dimensions } from "./edits";
import { at } from "./animation";
import { edit, beginTransaction, commitTransaction } from "./session";
type Drag = {
  kind: string;
  x: number;
  y: number;
  frame: number;
  w: number;
  h: number;
  angle: number;
  pose: ReturnType<typeof transformAt>;
  mask: Matte;
  stretch: number;
};
const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, v));
const channels = {
  x: "maskX",
  y: "maskY",
  height: "maskHeight",
  width: "maskWidth",
  left: "cropLeft",
  right: "cropRight",
  top: "cropTop",
  bottom: "cropBottom",
};
function set(c: Clip, key: string, f: number, v: number, base: () => void) {
  const keys = c.curves?.[key] || [];
  if (
    !keys.length &&
    key !== "rotation" &&
    key !== "stretchY" &&
    !(c.motion?.length && ["x", "y", "scale"].includes(key))
  ) {
    base();
    return;
  }
  const next = keys.filter((k) => k.frame !== f);
  next.push({
    mode: "Linear",
    ...keys.find((k) => k.frame === f),
    frame: f,
    value: v,
  });
  (c.curves ??= {})[key] = next.sort((a, b) => a.frame - b.frame);
}
export function MonitorOverlay({
  project,
  id,
  frame,
  mode,
}: {
  project: Project;
  id: string;
  frame: number;
  mode: string;
}) {
  const drag = useRef<Drag | null>(null),
    [guides, guide] = useState<number[]>([]);
  const hit = locate(project, id);
  if (
    !hit ||
    hit.t.locked ||
    hit.t.kind !== "visual" ||
    hit.c.disabled ||
    hit.t.muted
  )
    return null;
  const { c } = hit,
    f = frame - c.start;
  if (f < 0 || f >= c.duration) return null;
  const a = project.assets.find((a) => a.id === c.assetId);
  const [w, h] = dimensions(project),
    pose = transformAt(c, f),
    fit = a ? Math.min(w / a.width, h / a.height) : 1;
  const stretch = at(c.curves?.stretchY || [], f, 1)[0];
  const width = (a?.width || w) * fit * pose.scale,
    height = (a?.height || h) * fit * pose.scale * stretch;
  const x = pose.x * w,
    y = pose.y * h;
  const mask = { ...(c.matte || defaults) };
  for (const k of Object.keys(channels) as (keyof typeof channels)[])
    mask[k] = at(c.curves?.[channels[k]] || [], f, mask[k])[0];
  function local(e: React.PointerEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return [
      ((e.clientX - r.left) * w) / r.width,
      ((e.clientY - r.top) * h) / r.height,
    ];
  }
  function finish(cancel: boolean) {
    if (drag.current) {
      drag.current = null;
      commitTransaction(cancel);
      guide([]);
    }
  }
  const size = Math.max(7, w / 100);
  const handle = (kind: string, x: number, y: number) => (
    <rect
      key={kind}
      data-handle={kind}
      aria-label={kind + " handle"}
      x={x - size / 2}
      y={y - size / 2}
      width={size}
      height={size}
      style={{
        cursor:
          kind === "Rotate"
            ? "grab"
            : kind === "Position"
              ? "move"
              : "crosshair",
      }}
    />
  );
  const left = -width / 2 + mask.left * width,
    right = width / 2 - mask.right * width,
    top = -height / 2 + mask.top * height,
    bottom = height / 2 - mask.bottom * height;
  const cx = (mask.x - 0.5) * width,
    cy = (mask.y - 0.5) * height;
  return (
    <svg
      className="overlay10"
      viewBox={"0 0 " + w + " " + h}
      preserveAspectRatio="none"
      onPointerDown={(e) => {
        const kind = (e.target as SVGElement).dataset.handle;
        if (!kind || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const [px, py] = local(e);
        beginTransaction();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          kind,
          x: px,
          y: py,
          w: width,
          h: height,
          frame: f,
          angle: Math.atan2(py - y, px - x),
          pose,
          mask,
          stretch,
        };
      }}
      onPointerUp={() => finish(false)}
      onPointerCancel={() => finish(true)}
      onLostPointerCapture={() => finish(true)}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const [px, py] = local(e),
          rx = px - d.x,
          ry = py - d.y,
          ang = (d.pose.rotation * Math.PI) / 180,
          dx = (rx * Math.cos(ang) + ry * Math.sin(ang)) / d.w,
          dy = (ry * Math.cos(ang) - rx * Math.sin(ang)) / d.h;
        const line: number[] = [];
        const snap = (v: number, axis: number) => {
          if (!e.altKey)
            for (const m of [1 / 3, 0.5, 2 / 3])
              if (Math.abs(v - m) < 0.009) {
                line[axis] = m;
                return m;
              }
          return v;
        };
        edit((p) => {
          const target = locate(p, id)?.c;
          if (!target) return;
          const change = (k: "x" | "y" | "scale", v: number) =>
            set(target, k, d.frame, v, () => (target[k] = v));
          const matte = (k: keyof typeof channels, v: number) =>
            set(target, channels[k], d.frame, v, () => {
              (target.matte ??= { ...defaults })[k] = v;
            });
          if (d.kind === "Position") {
            change("x", clamp(snap(d.pose.x + rx / w, 0), -8, 9));
            change("y", clamp(snap(d.pose.y + ry / h, 1), -8, 9));
          } else if (d.kind === "Rotate") {
            const delta =
              Math.atan2(py - d.pose.y * h, px - d.pose.x * w) - d.angle;
            const angle =
              d.pose.rotation +
              (Math.atan2(Math.sin(delta), Math.cos(delta)) * 180) / Math.PI;
            set(
              target,
              "rotation",
              d.frame,
              clamp(
                e.shiftKey ? Math.round(angle / 15) * 15 : angle,
                -360,
                360,
              ),
              () => {},
            );
          } else if (d.kind.startsWith("Scale")) {
            const sx = 1 + (d.kind.endsWith("left") ? -2 : 2) * dx,
              sy = 1 + (d.kind.includes("top") ? -2 : 2) * dy;
            const z = clamp(
              d.pose.scale * (e.shiftKey ? sx : (sx + sy) / 2),
              0.05,
              8,
            );
            change("scale", z);
            if (e.shiftKey)
              set(
                target,
                "stretchY",
                d.frame,
                clamp((d.pose.scale * d.stretch * sy) / z, 0.05, 8),
                () => {},
              );
          } else if (d.kind === "Mask center") {
            matte("x", clamp(d.mask.x + dx, 0, 1));
            matte("y", clamp(d.mask.y + dy, 0, 1));
          } else if (d.kind === "Mask size") {
            matte("width", clamp(d.mask.width + dx * 2, 0.01, 1));
            matte("height", clamp(d.mask.height + dy * 2, 0.01, 1));
          } else {
            const k = d.kind.slice(5) as "left" | "top" | "bottom" | "right";
            matte(
              k,
              clamp(
                d.mask[k] + { left: dx, right: -dx, top: dy, bottom: -dy }[k],
                0,
                0.49,
              ),
            );
          }
        });
        guide(line);
      }}
    >
      {guides[0] && <path d={"M" + guides[0] * w + " 0v" + h} />}
      {guides[1] && <path d={"M0 " + guides[1] * h + "h" + w} />}
      <g
        transform={
          "translate(" + x + " " + y + ") rotate(" + pose.rotation + ")"
        }
      >
        {mode === "Transform" ? (
          <>
            <rect
              x={-width / 2}
              y={-height / 2}
              width={width}
              height={height}
              data-handle="Position"
              className="move10"
            />
            {[-1, 1].flatMap((i) =>
              [-1, 1].map((j) =>
                handle(
                  "Scale " +
                    (j < 0 ? "top " : "bottom ") +
                    (i < 0 ? "left" : "right"),
                  (i * width) / 2,
                  (j * height) / 2,
                ),
              ),
            )}
            <path
              d={
                "M0 " +
                -height / 2 +
                "v" +
                -size * 2 +
                " M-" +
                size +
                " 0h" +
                2 * size +
                " M0 -" +
                size +
                "v" +
                2 * size
              }
            />
            {handle("Rotate", 0, -height / 2 - size * 2)}
            {handle("Position", 0, 0)}
          </>
        ) : mode === "Crop" ? (
          <>
            <rect x={left} y={top} width={right - left} height={bottom - top} />
            {handle("Crop left", left, (top + bottom) / 2)}
            {handle("Crop right", right, (top + bottom) / 2)}
            {handle("Crop top", (left + right) / 2, top)}
            {handle("Crop bottom", (left + right) / 2, bottom)}
          </>
        ) : mask.shape ? (
          <>
            <rect
              x={cx - (mask.width * width) / 2}
              y={cy - (mask.height * height) / 2}
              width={mask.width * width}
              height={mask.height * height}
              rx={mask.shape === 2 ? (mask.width * width) / 2 : 0}
              ry={mask.shape === 2 ? (mask.height * height) / 2 : 0}
            />
            {handle("Mask center", cx, cy)}
            {handle(
              "Mask size",
              cx + (width * mask.width) / 2,
              cy + (height * mask.height) / 2,
            )}
          </>
        ) : null}
      </g>
    </svg>
  );
}
