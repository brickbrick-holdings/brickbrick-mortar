import { ipc } from "./session";
import type { WaveRange } from "./WaveIndex";
type Request = WaveRange & { mapIndex?: boolean };
type Bridge = EventTarget & { releaseBuffer: (b: ArrayBuffer) => void };
const web = (globalThis.window as Window & { chrome?: { webview?: Bridge } })
  ?.chrome?.webview;
const incoming = new Map<string, ArrayBuffer>();
// Import notifications are single-use. waveReader owns the viewport LRU.
web?.addEventListener("sharedbufferreceived", (event) => {
  const e = event as Event & {
    additionalData?: { mortarWave?: string };
    getBuffer: () => ArrayBuffer;
  };
  const id = e.additionalData?.mortarWave;
  if (!id) return;
  const data = e.getBuffer();
  try {
    if (incoming.size >= 8) incoming.delete(incoming.keys().next().value!);
    incoming.set(id, data.slice(0));
  } finally {
    web.releaseBuffer(data);
  }
});
export function fetchWave(args: Request): Promise<ArrayBuffer> {
  const data = args.mapIndex && incoming.get(args.id);
  if (data) {
    incoming.delete(args.id);
    return Promise.resolve(data);
  }
  return ipc<ArrayBuffer>("waveform_detail", args);
}
if (globalThis.window)
  Object.assign(window, { mortarWaveformDetail: fetchWave });
