import { create } from "zustand";
import { produce } from "immer";
import { temporal } from "zundo";
import {
  blank,
  insert,
  title,
  track,
  end,
  type Asset,
  type Project,
} from "./model";
declare global {
  interface Window {
    __TAURI__: {
      core: {
        invoke: <T>(cmd: string, args?: object) => Promise<T>;
        convertFileSrc: (path: string) => string;
      };
      event: {
        listen: <T>(
          event: string,
          fn: (e: { payload: T }) => void,
        ) => Promise<() => void>;
      };
      webview: {
        getCurrentWebview: () => {
          onDragDropEvent: (
            cb: (e: {
              payload: {
                type: string;
                paths: string[];
                position: { x: number; y: number };
              };
            }) => void,
          ) => Promise<() => void>;
        };
      };
    };
  }
}
export const ipc = <T>(cmd: string, args?: object) =>
  window.__TAURI__.core.invoke<T>(cmd, args);
export const useProject = create<{ project: Project }>()(
  temporal(() => ({ project: blank() }), { limit: 80 }),
);
export const useUI = create(() => ({
  frame: 0,
  playing: false,
  shuttle: 1,
  selected: "",
  join: "",
  marker: "",
  tool: "move" as "move" | "razor",
  panel: "Media",
  status: "",
  busy: "",
  loaded: false,
  zoom: 1,
  row: 42,
  snap: true,
  paths: {} as Record<string, { proxy: string; thumb: string }>,
}));
export const ui = useUI.setState;
export const error = (e: unknown) =>
  ui({ status: String(e instanceof Error ? e.message : e) });
export function edit(fn: (p: Project) => void) {
  try {
    const before = useProject.getState().project;
    const p = produce(before, (d) => {
      fn(d);
    });
    if (p.tracks.length > 64 || end(p) > 648000)
      throw Error("Sequences support up to 64 tracks and 648000 frames");
    if (p !== before) useProject.setState({ project: p });
    return true;
  } catch (e) {
    error(e);
    return false;
  }
}
let rev = 0,
  written: Project | undefined,
  pending: Promise<void> | undefined,
  timer: ReturnType<typeof setTimeout>;
export async function flush() {
  if (pending) return pending;
  pending = (async () => {
    while (written !== useProject.getState().project) {
      const p = useProject.getState().project;
      rev = await ipc<number>("save_project", { revision: rev, project: p });
      written = p;
    }
  })().finally(() => {
    pending = undefined;
  });
  return pending;
}
export async function paths(assets: Asset[]) {
  const entries = await Promise.all(
    assets.map(async (a) => {
      const p = await ipc<{ proxy: string; thumb: string | null }>(
        "media_paths",
        { id: a.id },
      );
      return [
        a.id,
        {
          proxy: window.__TAURI__.core.convertFileSrc(p.proxy),
          thumb: p.thumb ? window.__TAURI__.core.convertFileSrc(p.thumb) : "",
        },
      ];
    }),
  );
  ui((s) => ({ paths: { ...s.paths, ...Object.fromEntries(entries) } }));
}
export async function start() {
  const data = await ipc<{ revision: number; project: Project | null }>(
    "load_project",
  );
  rev = data.revision;
  let p = data.project;
  if (!p) {
    p = blank("Lunar field study");
    ui({ busy: "Preparing media tools and the example sequence…" });
    const media = await ipc<Asset[]>("demo_media");
    p.assets = media;
    let at = 0;
    for (const a of media) {
      const c = insert(p, a, a.kind === "audio" ? 0 : at);
      if (a.kind !== "audio") at += c.duration;
    }
    const c = title(p, 0, "LUNAR FIELD NOTES");
    c.fontSize = 78;
    c.y = 0.77;
    c.x = 0.34;
    p.markers.push({
      id: crypto.randomUUID(),
      frame: 150,
      label: "Portrait",
      color: "#e2a74a",
    });
  }
  await paths(p.assets);
  useProject.setState({ project: p });
  written = data.project ? p : undefined;
  useProject.temporal.getState().clear();
  await flush();
  useProject.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(() => flush().catch(error), 200);
  });
  ui({ loaded: true, busy: "" });
}
export async function importFiles(
  files?: string[],
  dest?: { id: string; frame: number },
) {
  try {
    files ??= await ipc<string[]>("choose_media");
    let target = dest?.id;
    let at = dest?.frame ?? 0;
    for (const path of files) {
      ui({ busy: "Importing " + path.split(/[\\/]/).pop() });
      const a = await ipc<Asset>("import_media", { path });
      await paths([a]);
      edit((p) => {
        p.assets.push(a);
      });
      if (target)
        edit((p) => {
          if (target === "new") {
            const t = track("visual");
            p.tracks.push(t);
            target = t.id;
          }
          const c = insert(p, a, at, target);
          at = c.start + c.duration;
        });
    }
  } catch (e) {
    error(e);
  } finally {
    ui({ busy: "" });
  }
}
export function seek(f: number) {
  ui({
    frame: Math.min(
      end(useProject.getState().project),
      Math.max(0, Math.round(f)),
    ),
  });
}
