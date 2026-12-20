export type WaveRange = {
  id: string;
  startSec: number;
  endSec: number;
  columns: number;
  stereo: boolean;
};
type Fetch = (args: WaveRange & { mapIndex?: boolean }) => Promise<ArrayBuffer>;
// Keep at most 32 MiB of immutable packed bins across project edits.
export function waveReader(fetch: Fetch) {
  const maps = new Map<string, ArrayBuffer>();
  const pending = new Map<string, Promise<ArrayBuffer>>();
  let total = 0;
  function store(id: string, data: ArrayBuffer) {
    while (total + data.byteLength > 32 * 1024 * 1024 || maps.size >= 128) {
      const first = maps.keys().next().value!;
      total -= maps.get(first)!.byteLength;
      maps.delete(first);
    }
    maps.set(id, data);
    total += data.byteLength;
  }
  return async function waveformDetail(args: WaveRange): Promise<ArrayBuffer> {
    const { id, startSec, endSec, columns, stereo } = args;
    if (
      !Number.isInteger(columns) ||
      columns < 1 ||
      columns > 32768 ||
      !(startSec >= 0 && endSec > startSec && endSec <= 86401)
    )
      throw Error("Invalid waveform range");
    let data = maps.get(id);
    if (!data) {
      const flight = pending.get(id);
      if (flight) {
        await flight;
        data = maps.get(id);
      } else {
        const loading = fetch({ ...args, mapIndex: true });
        pending.set(id, loading);
        try {
          data = await loading;
          if (new TextDecoder().decode(data.slice(0, 8)) !== "MWAV0001") {
            store(id, new ArrayBuffer(0));
            return data;
          }
          const frames = Number(new DataView(data).getBigUint64(8, true));
          if (
            16 +
              8 *
                (Math.ceil(frames / 64) +
                  Math.ceil(frames / 512) +
                  Math.ceil(frames / 4096)) !==
            data.byteLength
          )
            throw Error("Invalid waveform index");
          store(id, data);
        } finally {
          pending.delete(id);
        }
      }
    }
    if (!data?.byteLength) return fetch(args);
    const frames = Number(new DataView(data).getBigUint64(8, true));
    const scale = ((endSec - startSec) * 48000) / columns;
    let step = 64,
      offset = 16;
    for (const next of [512, 4096]) {
      if (scale < next) break;
      offset += Math.ceil(frames / step) * 8;
      step = next;
    }
    const count = Math.ceil(frames / step);
    const input = new Uint16Array(data, offset, 4 * count);
    const out = new Uint16Array(columns * (stereo ? 4 : 2));
    let j = 0;
    const first = startSec * 48000;
    const narrow = scale < step;
    for (let x = 0; x < columns; x++) {
      const lo = first + x * scale;
      if (lo >= frames) break;
      const start = narrow
        ? Math.floor((lo + scale / 2) / step)
        : Math.ceil(lo / step);
      if (start >= count) break;
      const stop = narrow
        ? start + 1
        : Math.min(count, Math.ceil((lo + scale) / step));
      const pos = start * 4;
      let l = input[pos],
        r = input[pos + 1],
        a = input[pos + 2],
        b = input[pos + 3];
      for (let i = pos + 4; i < stop * 4; i += 4) {
        if (input[i] > l) l = input[i];
        if (input[i + 1] > r) r = input[i + 1];
        if (input[i + 2] > a) a = input[i + 2];
        if (input[i + 3] > b) b = input[i + 3];
      }
      if (stereo) {
        out[j++] = l;
        out[j++] = r;
        out[j++] = a;
        out[j++] = b;
      } else {
        out[j++] = l > r ? l : r;
        out[j++] = a > b ? a : b;
      }
    }
    return out.buffer;
  };
}
