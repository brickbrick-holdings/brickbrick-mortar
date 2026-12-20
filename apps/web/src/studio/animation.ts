import type { CurveKey } from "./model";
function cubic([a, b, c, d]: number[], t: number) {
  const u = 1 - t;
  return [
    u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d,
    3 * (u * u * (b - a) + 2 * u * t * (c - b) + t * t * (d - c)),
  ];
}
export function at(keys: CurveKey[], frame: number, fallback = 0) {
  if (!keys.length) return [fallback, 0];
  const i = keys.findIndex((k) => k.frame > frame);
  if (i <= 0) return [keys[i === 0 ? 0 : keys.length - 1].value, 0];
  const a = keys[i - 1],
    b = keys[i],
    d = b.value - a.value,
    n = b.frame - a.frame,
    x = (frame - a.frame) / n;
  switch (a.mode) {
    case "Hold":
      return [a.value, 0];
    case "Linear":
      return [a.value + x * d, d / n];
    case "Ease In":
      return [a.value + x * x * d, (2 * x * d) / n];
    case "Ease Out":
      return [b.value - (1 - x) ** 2 * d, (2 * (1 - x) * d) / n];
    case "Auto Bezier":
      return [a.value + x * x * (3 - 2 * x) * d, (6 * x * (1 - x) * d) / n];
  }
  const [l, p] = a.outgoing ?? [1 / 3, 0],
    [r, q] = b.incoming ?? [1 / 3, 0],
    xs = [0, l, 1 - r, 1];
  let u = x;
  for (let k = 0; k < 8; k++) {
    const [v, g] = cubic(xs, u);
    u = Math.min(1, Math.max(0, u - (v - x) / Math.max(g, 1e-7)));
  }
  const [v, g] = cubic([a.value, a.value + p, b.value + q, b.value], u);
  return [v, g / (n * Math.max(cubic(xs, u)[1], 1e-7))];
}

export const easings = {
  Linear: [0.33, 0.33, 0.67, 0.67],
  "Ease In/Out": [0.42, 0, 0.58, 1],
  "Expo Out": [0.16, 1, 0.3, 1],
  "Whip Snap": [0.76, -0.12, 0.24, 1.12],
  Overshoot: [0.25, 1.45, 0.55, 1],
  "Cine Smooth": [0.65, 0, 0.35, 1],
} as const;
export function easeSegment(
  keys: CurveKey[],
  frame: number,
  name: keyof typeof easings,
) {
  if (keys.length < 2) return keys;
  const out = keys.map((k) => ({ ...k }));
  const index = keys.findIndex((k) => k.frame > frame);
  const j = index < 0 ? keys.length - 2 : Math.max(0, index - 1);
  const a = out[j],
    b = out[j + 1],
    d = b.value - a.value;
  const [x1, y1, x2, y2] = easings[name];
  a.mode = name === "Linear" ? "Linear" : "Continuous Bezier";
  a.outgoing = [x1, y1 * d];
  b.incoming = [1 - x2, (y2 - 1) * d];
  return out;
}
