import type { Asset, Clip } from "./model";
import { ipc } from "./session";

import { waveReader } from "./WaveIndex";
const waveformDetail = waveReader((args) =>
  ipc<ArrayBuffer>("waveform_detail", args),
);
// Cache source ranges rather than stretched pictures. Identical cuts share one read.
const ranges = new Map<string, Promise<Uint16Array>>();
export function range(
  asset: Asset,
  c: Clip,
  first: number,
  last: number,
  columns: number,
  fps: number,
  stereo: boolean,
) {
  const duration = (c.duration * c.speed) / fps;
  const startSec = c.sourceIn + (c.reverse ? 1 - last : first) * duration;
  const endSec = c.sourceIn + (c.reverse ? 1 - first : last) * duration;
  const id = asset.id;
  const key = [id, startSec, endSec, columns, stereo].join("/");
  const hit = ranges.get(key);
  if (hit) {
    ranges.delete(key);
    ranges.set(key, hit);
    return hit;
  }
  const request = waveformDetail({
    id,
    startSec,
    endSec,
    columns,
    stereo,
  })
    .then((data) => {
      const v = new Uint16Array(data);
      if (v.length !== columns * (stereo ? 4 : 2))
        throw Error("Incomplete audio detail");
      return v;
    })
    .catch((e) => {
      ranges.delete(key);
      throw e;
    });
  if (ranges.size >= 128) ranges.delete(ranges.keys().next().value!);
  ranges.set(key, request);
  return request;
}
const db = new Float32Array(65536);
for (let i = 1; i < db.length; i++)
  db[i] = Math.max(0, 1 + (20 * Math.log10(i / 65535)) / 48);
export function paintDetail(
  ctx: CanvasRenderingContext2D,
  data: Uint16Array,
  left: number,
  stereo: boolean,
  reverse: boolean,
  rectified: boolean,
  style: CSSStyleDeclaration,
) {
  const channels = stereo ? 2 : 1,
    columns = data.length / (2 * channels),
    height = ctx.canvas.height;
  ctx.save();
  ctx.resetTransform();
  for (let ch = 0; ch < channels; ch++) {
    const y = Math.floor((height * ch) / channels),
      bottom = Math.floor((height * (ch + 1)) / channels);
    const available = bottom - y - 2;
    for (let level = 0; level < 2; level++) {
      ctx.fillStyle = style
        .getPropertyValue(level ? "--waveform-rms" : "--waveform-peak")
        .trim();
      for (let x = 0; x < columns; x++) {
        const sample =
          (reverse ? columns - x - 1 : x) * 2 * channels +
          level * channels +
          ch;
        const extent = Math.round(db[data[sample]] * available);
        if (!extent) continue;
        const top = rectified
          ? bottom - 1 - extent
          : y + 1 + Math.floor((available - extent) / 2);
        ctx.fillRect(left + x, top, 1, extent);
      }
    }
  }
  ctx.restore();
}
