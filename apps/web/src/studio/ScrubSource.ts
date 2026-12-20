import { sample, type Clip, type Project } from "./model";
import { ipc } from "./session";
import type { yuvCanvas } from "./YuvCanvas";
type Strip = {
  mortarSource: string;
  id: string;
  first: number;
  period: number;
  w: number;
  h: number;
  start: number;
  matrix: number;
};
type Bridge = EventTarget & { releaseBuffer: (b: ArrayBuffer) => void };
type Title = { w: number; h: number; bytes: Uint8Array; x: number; y: number };
export type ScrubFrame = {
  w: number;
  h: number;
  matrix: number;
  clip: Clip;
  title?: Title;
};
const plain = (c: Clip) =>
  !c.matte &&
  !c.motion?.length &&
  !c.effects?.length &&
  !c.modulators?.length &&
  !c.pen &&
  !c.wheels &&
  !c.colorCurves &&
  !c.look &&
  !c.fadeIn &&
  !c.fadeOut &&
  !c.blur &&
  !c.reverse &&
  !c.adjustment &&
  !c.compound &&
  !c.placeholder &&
  c.scale === 1 &&
  c.opacity === 1 &&
  !Object.values(c.curves ?? {}).some((v) => v?.length) &&
  (!c.interpolation || c.interpolation === "nearest");
// Source strips are not timeline frames. The current primary grade and native
// title are composited on demand. Complex layers use the full Rust compositor.
export function scrubSource(
  canvas: HTMLCanvasElement,
  gl: NonNullable<ReturnType<typeof yuvCanvas>>,
) {
  const b = (window as Window & { chrome?: { webview?: Bridge } }).chrome
    ?.webview;
  const frames: Uint8Array[] = [];
  const buffers: ArrayBuffer[] = [];
  let source: Strip | undefined,
    active = "",
    asset = "",
    glyphKey = "",
    glyph: Title | undefined;
  const clear = () => {
    for (const raw of buffers) b?.releaseBuffer(raw);
    buffers.length = frames.length = 0;
    source = undefined;
    glyph = undefined;
    glyphKey = active = asset = "";
    delete canvas.dataset.scrubFrames;
  };
  const receive = (event: Event) => {
    const e = event as Event & {
      additionalData?: Strip;
      getBuffer: () => ArrayBuffer;
    };
    const meta = e.additionalData;
    if (!meta?.mortarSource) return;
    const bytes = e.getBuffer();
    if (meta.mortarSource !== active || meta.id !== asset) {
      b?.releaseBuffer(bytes);
      return;
    }
    const n = meta.w * meta.h * 1.5;
    if (!n || bytes.byteLength % n || meta.start !== frames.length) {
      b?.releaseBuffer(bytes);
      return;
    }
    source = meta;
    buffers.push(bytes);
    for (let offset = 0; offset < bytes.byteLength; offset += n)
      frames.push(new Uint8Array(bytes, offset, n));
    canvas.dataset.scrubFrames = String(frames.length);
  };
  b?.addEventListener("sharedbufferreceived", receive);
  return {
    clear,
    close() {
      b?.removeEventListener("sharedbufferreceived", receive);
      clear();
    },
    draw(p: Project, frame: number, revision: string) {
      const { width, height } = canvas;
      if (
        !b ||
        !revision ||
        p.transitions.length ||
        p.proxyMode === "half" ||
        p.proxyMode === "quarter" ||
        Math.max(width, height) > 960
      )
        return false;
      const list = p.tracks.flatMap((t) =>
        t.kind === "visual" && !t.muted
          ? t.clips.filter((c) => sample(p, c, frame))
          : [],
      );
      const [base, top] = list;
      if (
        !base?.assetId ||
        !plain(base) ||
        base.x !== 0.5 ||
        base.y !== 0.5 ||
        list.length > 2
      )
        return false;
      if (
        top &&
        (!top.text ||
          !plain(top) ||
          top.assetId ||
          top.exposure ||
          top.temperature ||
          top.contrast !== 1 ||
          top.saturation !== 1)
      )
        return false;
      if (active !== revision || asset !== base.assetId) {
        clear();
        active = revision;
        asset = base.assetId;
        void ipc("scrub_source", { revision, id: asset }).catch(() => {});
      }
      if (top) {
        const key = [revision, top.id, width, height].join("/");
        if (key !== glyphKey) {
          glyphKey = key;
          glyph = undefined;
          void ipc<ArrayBuffer>("scrub_glyphs", {
            revision,
            id: top.id,
            width,
            height,
          })
            .then((raw) => {
              if (glyphKey !== key) return;
              const [w, h] = new Uint32Array(raw, 0, 2);
              if (w * h * 4 + 8 === raw.byteLength)
                glyph = {
                  w,
                  h,
                  bytes: new Uint8Array(raw, 8),
                  x: top.x,
                  y: top.y,
                };
            })
            .catch(() => {});
        }
        if (!glyph) return false;
      }
      if (
        !source ||
        width > source.w ||
        height > source.h ||
        width * source.h !== height * source.w
      )
        return false;
      const t = base.sourceIn + ((frame - base.start) * base.speed) / p.fps;
      const plane = frames[Math.round((t - source.first) / source.period)];
      if (!plane) return false;
      gl.draw(plane, undefined, 0, {
        ...source,
        clip: base,
        title: top ? glyph : undefined,
      });
      return true;
    },
  };
}
