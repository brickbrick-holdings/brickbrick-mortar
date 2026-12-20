import { positionKeys, moveWaypoint } from "./editor14";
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
  const penDrag = useRef<{
    index: number;
    handle: boolean;
    anchor: number[];
  } | null>(null);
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
  if (mode === "Pen mask") {
    const pts = (c.pen?.points ?? []).map((pt, i) =>
      pt.map((n, j) => at(c.curves?.["pen" + (4 * i + j)] ?? [], f, n)[0]),
    );
    const position = (e: React.PointerEvent<SVGSVGElement>) => {
      const [sx, sy] = local(e),
        a = (pose.rotation * Math.PI) / 180;
      return [
        clamp(
          0.5 + ((sx - x) * Math.cos(a) + (sy - y) * Math.sin(a)) / width,
          0,
          1,
        ),
        clamp(
          0.5 + ((sy - y) * Math.cos(a) - (sx - x) * Math.sin(a)) / height,
          0,
          1,
        ),
      ];
    };
    const path = pts
      .map(([u, v, dx, dy], i) => {
        const b = pts[(i + 1) % pts.length];
        return (
          (i === 0 ? "M" + u + " " + v : "") +
          " C" +
          (u + dx) +
          " " +
          (v + dy) +
          " " +
          (b[0] - b[2]) +
          " " +
          (b[1] - b[3]) +
          " " +
          b[0] +
          " " +
          b[1]
        );
      })
      .join(" ");
    const stop = (cancel: boolean) => {
      if (penDrag.current) {
        penDrag.current = null;
        commitTransaction(cancel);
      }
    };
    return (
      <svg
        className="overlay10 pen11"
        aria-label="Draw pen mask"
        viewBox={"0 0 " + w + " " + h}
        preserveAspectRatio="none"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          const k = (e.target as SVGElement).dataset.point;
          const index = k === undefined ? pts.length : +k;
          if (index >= 32) return;
          beginTransaction();
          const anchor = pts[index] ?? position(e);
          penDrag.current = {
            index,
            anchor,
            handle: k === undefined || e.shiftKey,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          if (k === undefined)
            edit((d) => {
              const clip = locate(d, id)!.c;
              (clip.pen ??= {
                points: [],
                feather: 0.005,
                expansion: 0,
                invert: false,
              }).points.push([...anchor, 0, 0]);
            });
        }}
        onPointerMove={(e) => {
          const drag = penDrag.current;
          if (!drag) return;
          const [u, v] = position(e),
            { index, anchor, handle } = drag;
          const vals = handle ? [u - anchor[0], v - anchor[1]] : [u, v];
          edit((d) => {
            const clip = locate(d, id)!.c;
            for (let n = 0; n < 2; n++) {
              const j = n + (handle ? 2 : 0),
                axis = "pen" + (4 * index + j),
                point = clip.pen!.points[index];
              if (f > 0 && !clip.curves?.[axis]?.length)
                (clip.curves ??= {})[axis] = [
                  { frame: 0, value: point[j], mode: "Linear" },
                ];
              set(clip, axis, f, vals[n], () => (point[j] = vals[n]));
            }
          });
        }}
        onPointerUp={() => stop(false)}
        onLostPointerCapture={() => stop(false)}
        onPointerCancel={() => stop(true)}
      >
        <g
          transform={
            "translate(" + x + " " + y + ") rotate(" + pose.rotation + ")"
          }
        >
          <path
            d={path}
            transform={
              "translate(" +
              -width / 2 +
              " " +
              -height / 2 +
              ") scale(" +
              width +
              " " +
              height +
              ")"
            }
          />
          {pts.map(([u, v, dx, dy], i) => (
            <g
              key={i}
              transform={
                "translate(" +
                (u - 0.5) * width +
                " " +
                (v - 0.5) * height +
                ")"
              }
            >
              <path
                d={
                  "M" +
                  -dx * width +
                  " " +
                  -dy * height +
                  "L" +
                  dx * width +
                  " " +
                  dy * height
                }
                strokeDasharray="5 4"
              />
              <circle
                data-point={i}
                r={size * 0.55}
                fill="var(--ink)"
                stroke="var(--bg)"
              />
            </g>
          ))}
        </g>
      </svg>
    );
  }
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
        if (d.kind.startsWith("path:")) {
          const [, frame, side] = d.kind.split(":");
          edit((p) =>
            moveWaypoint(
              locate(p, id)!.c,
              +frame,
              side as "point" | "incoming" | "outgoing",
              px / w,
              py / h,
            ),
          );
          return;
        }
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
      {mode === "Transform" && <Trajectory c={c} w={w} h={h} />}
    </svg>
  );
}
function Trajectory({ c, w, h }: { c: Clip; w: number; h: number }) {
  const frames = positionKeys(c);
  if (frames.length < 2) return null;
  const pts = frames.map((f) => transformAt(c, f));
  const path = frames.slice(1).flatMap((t, i) =>
    Array.from({ length: 33 }, (_, k) => {
      const pose = transformAt(c, frames[i] + (k * (t - frames[i])) / 32);
      return pose.x * w + "," + pose.y * h;
    }),
  );
  const r = w / 105;
  return (
    <g className="motion14">
      <polyline fill="none" points={path.join(" ")} strokeDasharray="4 2" />
      {pts.map(({ frame, x, y }, i) => (
        <g key={frame}>
          {(["incoming", "outgoing"] as const).map((side) => {
            const delta = side === "incoming" ? -1 : 1,
              next = pts[i + delta];
            if (!next) return null;
            const offset = (k: "x" | "y") =>
              c.curves?.[k]?.find((v) => v.frame === frame)?.[side]?.[1] ??
              ((next[k] - (k === "x" ? x : y)) / 3 || delta * 0.03);
            const a = (x + offset("x")) * w,
              b = (y + offset("y")) * h;
            return (
              <g key={side}>
                <line x1={x * w} y1={y * h} x2={a} y2={b} />
                <circle
                  aria-label={side + " tangent " + frame}
                  data-handle={"path:" + frame + ":" + side}
                  cx={a}
                  cy={b}
                  r={r * 0.74}
                />
              </g>
            );
          })}
          <rect
            aria-label={"Waypoint " + frame}
            data-handle={"path:" + frame + ":point"}
            x={x * w - r}
            y={y * h - r}
            width={2 * r}
            height={2 * r}
          />
        </g>
      ))}
    </g>
  );
}
