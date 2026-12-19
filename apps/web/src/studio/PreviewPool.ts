import { ipc } from "./session";
type Delivery = Event & {
  additionalData?: { mortarPreview: string; size: number; count: number };
  getBuffer: () => ArrayBuffer;
};
type Bridge = EventTarget & { releaseBuffer: (b: ArrayBuffer) => void };
export function previewPool(canvas: HTMLCanvasElement) {
  const bridge = (window as Window & { chrome?: { webview?: Bridge } }).chrome
    ?.webview;
  const id = crypto.randomUUID(),
    free: number[] = [];
  let shared: ArrayBuffer | undefined,
    size = 0,
    pending = 0,
    closed = false;
  const release = () => {
    if (shared && !pending && closed) {
      bridge?.releaseBuffer(shared);
      shared = undefined;
    }
  };
  const receive = (event: Event) => {
    const e = event as Delivery;
    if (e.additionalData?.mortarPreview !== id) return;
    shared = e.getBuffer();
    size = e.additionalData.size;
    for (let i = 0; i < e.additionalData.count; i++) free.push(i);
    canvas.dataset.shared = "true";
    bridge?.removeEventListener("sharedbufferreceived", receive);
    release();
  };
  if (bridge) {
    bridge.addEventListener("sharedbufferreceived", receive);
    void ipc("preview_pool", { id }).catch(() =>
      bridge.removeEventListener("sharedbufferreceived", receive),
    );
  }
  return {
    async read(request: object, n: number) {
      const slot = shared && n <= size ? free.pop() : undefined;
      if (slot === undefined)
        return ipc<ArrayBuffer>("preview_frame_nv12", request);
      pending++;
      try {
        await ipc("preview_frame_nv12", { ...request, slot, pool: id });
        return shared!.slice(slot * size, slot * size + n);
      } finally {
        pending--;
        free.push(slot);
        release();
      }
    },
    close() {
      closed = true;
      bridge?.removeEventListener("sharedbufferreceived", receive);
      release();
    },
  };
}
