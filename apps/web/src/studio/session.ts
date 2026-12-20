import { updateBindings } from "./creative";
import { create } from "zustand";
import { produce } from "immer";
import { temporal } from "zundo";
import {
  blank,
  migrate,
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
// Review never enters the undo, save, export or collaboration streams.
export const useDraft = create<{
  base?: Project;
  project?: Project;
  candidate?: Project;
}>(() => ({}));
export function monitorProject() {
  const draft = useDraft.getState(),
    current = useProject.getState().project;
  return current === draft.base && draft.project ? draft.project : current;
}
export function dismissDraft() {
  useDraft.setState({
    base: undefined,
    project: undefined,
    candidate: undefined,
  });
}
export const usePlayhead = create(() => ({ frame: 0 }));
let transaction: Project | undefined;
export function beginTransaction() {
  if (transaction) return;
  transaction = useProject.getState().project;
  useProject.temporal.getState().pause();
}
export function previewEdit(fn: (p: Project) => void) {
  beginTransaction();
  return edit(fn);
}
export function commitTransaction(cancel = false) {
  if (!transaction) return;
  const base = transaction,
    result = useProject.getState().project;
  if (base !== result) {
    if (cancel) useProject.setState({ project: base });
    else
      useProject.temporal.setState(({ pastStates }) => ({
        pastStates: [...pastStates.slice(-79), { project: base }],
        futureStates: [],
      }));
  }
  transaction = undefined;
  useProject.temporal.getState().resume();
  if (!cancel && base !== result && unsubscribe) saveChange(result, base);
}
export function gestureBase() {
  return transaction;
}
export const useUI = create(() => ({
  source: "",
  dock: "Assistant",
  bin: "Media",
  dirty: false,
  fileDirty: true,
  filePath: "",
  fileBusy: false,
  workspace: "Edit",
  nest: "",
  rightHidden: false,
  leftHidden: false,
  dual: false,
  legacy: false,
  gradeBypass: false,
  compare: false,
  wipe: 50,
  proxyRevision: 0,
  previewFactor: 1,
  renderPct: -1,
  renderFormat: "",
  frame: 0,
  playing: false,
  shuttle: 1,
  selected: "",
  multi: [] as string[],
  join: "",
  marker: "",
  tool: "move" as "move" | "razor" | "roll" | "slip" | "slide" | "stretch",
  rangeIn: -1,
  rangeOut: -1,
  loopRange: false,
  panel: "Media",
  status: "",
  busy: "",
  setup: "" as "" | "working" | "failed" | "relink",
  setupMessage: "",
  loaded: false,
  row: 42,
  snap: true,
  ripple: false,
  paths: {} as Record<
    string,
    { proxy: string; original: string; filmstrip?: string; thumb: string }
  >,
}));
type UIState = ReturnType<typeof useUI.getState>;
// Subscribe before panel selectors run. A paused seek should submit the frame
// to the GPU before synchronously updating the timeline and inspector.
type MonitorListener = (next: UIState, previous: UIState) => void;
const monitors = new Set<MonitorListener>();
useUI.subscribe((next, previous) => {
  for (const draw of monitors) draw(next, previous);
});
export function subscribeMonitor(draw: MonitorListener) {
  monitors.add(draw);
  return () => monitors.delete(draw);
}
export const ui = (
  update: Partial<UIState> | ((state: UIState) => Partial<UIState>),
) => {
  if (typeof update === "function") {
    useUI.setState(update);
    return;
  }
  if (update.panel === "Clip")
    update = { ...update, dock: "Inspector", rightHidden: false };
  else if (update.panel)
    update = { ...update, bin: update.panel, leftHidden: false };
  if (
    update.playing === false &&
    update.frame === undefined &&
    useUI.getState().playing
  )
    update = { ...update, frame: usePlayhead.getState().frame };
  useUI.setState(
    "selected" in update && !("multi" in update)
      ? { ...update, multi: [] }
      : update,
  );
  if (update.frame !== undefined)
    usePlayhead.setState({ frame: useUI.getState().frame });
};
export const selectedIds = () => {
  const s = useUI.getState();
  return Array.from(new Set([s.selected, ...s.multi].filter(Boolean)));
};
export const error = (e: unknown) =>
  ui({ status: String(e instanceof Error ? e.message : e) });
export function edit(fn: (p: Project) => void) {
  try {
    const before = useProject.getState().project;
    const p = produce(before, (d) => {
      fn(d);
      if (before.tracks.some((t) => t.clips.some((c) => c.modulators?.length)))
        updateBindings(d, before);
      if (
        d.editDna?.accepted === before.editDna?.accepted &&
        d.editDna?.rejected === before.editDna?.rejected
      ) {
        const recent = useUI.getState().selected;
        const previous = before.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === recent);
        const current =
          previous &&
          d.tracks.flatMap((t) => t.clips).find((c) => c.id === recent);
        if (previous && current) {
          for (const prop of [
            "fadeIn",
            "fadeOut",
            "fontSize",
            "color",
            "speed",
          ] as const) {
            if (previous[prop] !== current[prop]) {
              d.editDna ??= {};
              d.editDna[prop] = current[prop];
            }
          }
        }
      }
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
  if (transaction) return;
  if (pending) return pending;
  pending = (async () => {
    while (!transaction && written !== useProject.getState().project) {
      const p = useProject.getState().project;
      await committed;
      if (p !== useProject.getState().project) continue;
      if (invalid) throw invalid;
      rev = await ipc<number>("save_project", {
        revision: rev,
        project: rootProject(p),
      });
      written = p;
      if (useProject.getState().project === p) {
        ui({ dirty: false });
        await ipc("set_dirty", { dirty: false });
      }
    }
  })().finally(() => {
    pending = undefined;
  });
  return pending;
}
export async function paths(assets: Asset[]) {
  const entries = await Promise.all(
    assets.map(async (a) => {
      const p = await ipc<{
        proxy: string;
        original: string;
        ready: boolean;
        filmstrip?: string | null;
        thumb: string | null;
      }>("media_paths", { id: a.id });
      return [
        a.id,
        {
          proxy: window.__TAURI__.core.convertFileSrc(p.proxy),
          original: window.__TAURI__.core.convertFileSrc(p.original),
          filmstrip: p.filmstrip
            ? window.__TAURI__.core.convertFileSrc(p.filmstrip)
            : undefined,
          thumb: p.thumb ? window.__TAURI__.core.convertFileSrc(p.thumb) : "",
        },
      ];
    }),
  );
  ui((s) => ({ paths: { ...s.paths, ...Object.fromEntries(entries) } }));
  for (const asset of assets.filter((a) => a.kind === "video"))
    void ipc<string>("prepare_scrub", { id: asset.id })
      .then((path) => {
        const current = useUI.getState().paths[asset.id];
        if (current)
          ui((s) => ({
            paths: {
              ...s.paths,
              [asset.id]: {
                ...current,
                proxy: window.__TAURI__.core.convertFileSrc(path),
              },
            },
          }));
      })
      .catch(error);
}
// The timeline in focus can be a child. Saves always serialize the complete root.
type Nest = {
  parent: Project;
  id: string;
  child: Project;
  frame: number;
  past: ReturnType<typeof useProject.temporal.getState>["pastStates"];
  future: ReturnType<typeof useProject.temporal.getState>["futureStates"];
};
const stack: Nest[] = [];
function joinNested(child: Project, n: Nest): Project {
  if (n.child === child) return n.parent;
  return produce(n.parent, (p) => {
    const h = p.tracks.flatMap((t) => t.clips).find((c) => c.id === n.id)!;
    const span = end(child) - Math.round(h.sourceIn * p.fps);
    if (span < 1)
      throw Error(
        "A nested sequence needs at least one visible frame. Undo or restore its content.",
      );
    h.duration = Math.min(h.duration, span);
    h.fadeIn = Math.min(h.fadeIn, h.duration);
    h.fadeOut = Math.min(h.fadeOut, h.duration);
    h.compound = {
      tracks: child.tracks,
      transitions: child.transitions,
      markers: child.markers,
    };
    p.assets = child.assets;
    p.shotIndex = child.shotIndex;
    p.organization = child.organization;
    p.transcripts = child.transcripts;
  });
}
export function rootProject(child: Project) {
  return stack.reduceRight(joinNested, child);
}
function focusSequence(project: Project, frame: number, selected: string) {
  unsubscribe?.();
  const temporal = useProject.temporal.getState();
  temporal.pause();
  useProject.setState({ project });
  temporal.clear();
  temporal.resume();
  written = project;
  subscribeSave();
  ui({
    playing: false,
    frame,
    selected,
    source: "",
    join: "",
    marker: "",
    nest: stack.length ? project.name : "",
  });
}
export async function openNest(id: string) {
  try {
    await flush();
    const parent = useProject.getState().project,
      t = parent.tracks.find((t) => t.clips.some((c) => c.id === id)),
      c = t?.clips.find((c) => c.id === id);
    if (!c?.compound || !t) return;
    if (t.locked) throw Error("Unlock the parent track first");
    const tracks = c.compound.tracks.slice();
    for (const kind of ["audio", "visual"] as const)
      if (!tracks.some((t) => t.kind === kind)) tracks.push(track(kind));
    const child = {
      ...parent,
      name: c.name,
      master: undefined,
      tracks,
      transitions: c.compound.transitions,
      markers: c.compound.markers || [],
    };
    const { pastStates: past, futureStates: future } =
      useProject.temporal.getState();
    const frame = usePlayhead.getState().frame;
    stack.push({ parent, id, frame, child, past, future });
    focusSequence(
      child,
      Math.max(
        0,
        Math.min(
          end(child) - 1,
          frame - c.start + Math.round(c.sourceIn * child.fps),
        ),
      ),
      "",
    );
  } catch (e) {
    error(e);
  }
}
export async function closeNest() {
  const n = stack.at(-1);
  if (!n) return;
  try {
    await flush();
    if (n !== stack.at(-1)) return;
    const parent = joinNested(useProject.getState().project, n);
    stack.pop();
    focusSequence(n.parent, n.frame, n.id);
    useProject.temporal.setState({
      pastStates: n.past,
      futureStates: n.future,
    });
    if (parent !== n.parent) useProject.setState({ project: parent });
  } catch (e) {
    error(e);
  }
}
let generation = 0;
let unsubscribe: (() => void) | undefined;
// Preserve synchronous drawing and gesture feedback. Serialize authoritative validation
// and native history updates in the same order as the optimistic editor snapshots.
let committed = Promise.resolve();
let invalid: unknown;
let moveHistory = "";
export function historyStep(direction: "undo" | "redo") {
  moveHistory = "history." + direction;
  try {
    useProject.temporal.getState()[direction]();
  } finally {
    moveHistory = "";
  }
}
function nativeCommit(project: Project, command: string) {
  committed = committed.then(async () => {
    try {
      if (invalid || command === "timeline.open")
        await ipc("timeline_command", {
          id: "timeline.open",
          args: { project },
        });
      else
        await ipc("timeline_command", {
          id: command,
          args: command === "timeline.replace" ? { project } : {},
        });
      invalid = undefined;
    } catch (e) {
      invalid = e;
      if (project === useProject.getState().project) error(e);
    }
  });
}
function subscribeSave() {
  unsubscribe?.();
  nativeCommit(useProject.getState().project, "timeline.open");
  unsubscribe = useProject.subscribe(({ project }, { project: old }) => {
    if (!transaction) saveChange(project, old);
  });
}
function saveChange(project: Project, old: Project) {
  const state = useUI.getState();
  if (
    !state.dirty ||
    !state.fileDirty ||
    project === savedDoc ||
    old.projectId !== project.projectId
  )
    ui({
      dirty: true,
      fileDirty: project !== savedDoc,
      ...(old.projectId !== project.projectId ? { filePath: "" } : {}),
    });
  nativeCommit(
    project,
    project.projectId !== old.projectId
      ? "timeline.open"
      : moveHistory || "timeline.replace",
  );
  void ipc("set_dirty", { dirty: true }).catch(error);
  clearTimeout(timer);
  timer = setTimeout(() => flush().catch(error), 200);
}
export async function skipExample() {
  ++generation;
  ui({ setup: "", setupMessage: "" });
  await ipc("cancel_example");
  await flush();
}
export async function loadExample() {
  const initial = useProject.getState().project,
    run = ++generation;
  ui({ setup: "working", setupMessage: "Checking local media tools" });
  try {
    const media = await ipc<Asset[]>("demo_media");
    if (run !== generation) return;
    const p = blank("Lunar field study");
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
    await paths(media);
    if (run !== generation) return;
    if (useProject.getState().project !== initial) {
      ui({ setup: "", setupMessage: "" });
      return;
    }
    useProject.setState({ project: p });
    useProject.temporal.getState().clear();
    await flush();
    ui({ setup: "", setupMessage: "", status: "Example sequence ready" });
  } catch (e) {
    if (run === generation) ui({ setup: "failed", setupMessage: String(e) });
  }
}
export async function reconnectMedia() {
  const p = useProject.getState().project,
    updated = await resolveMedia(p);
  if (useProject.getState().project === p) {
    useProject.setState({ project: updated });
    await flush();
    ui({ setup: "", setupMessage: "" });
  }
}
export async function start() {
  const data = await ipc<{ revision: number; project: Project | null }>(
    "load_project",
  );
  rev = data.revision;
  const p = data.project ? migrate(data.project) : blank();
  useProject.setState({ project: p });
  useProject.temporal.getState().clear();
  written = data.project === p ? p : undefined;
  subscribeSave();
  await restoreLink(p).catch(error);
  const legacy = await ipc<boolean>("legacy_media");
  ui({ loaded: true, busy: "", legacy });
  if (!data.project && legacy) {
    void loadExample();
    return;
  }
  try {
    await paths(p.assets);
    await flush();
  } catch (e) {
    ui({ setup: "relink", setupMessage: String(e) });
  }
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

export async function resolveMedia(doc: Project) {
  let p = doc;
  for (const asset of doc.assets) {
    try {
      await paths([asset]);
    } catch {
      const replacement = await ipc<Asset>("relink_asset", { asset });
      await paths([replacement]);
      p = produce(p, (d) => {
        d.assets[d.assets.findIndex((a) => a.id === asset.id)] = replacement;
        const update = (tracks: Project["tracks"]) => {
          for (const t of tracks)
            for (const c of t.clips) {
              if (c.assetId === asset.id) c.assetId = replacement.id;
              if (c.compound) update(c.compound.tracks);
            }
        };
        update(d.tracks);
        for (const sequence of d.sequences ?? []) update(sequence.tracks);
        if (d.transcripts && replacement.id !== asset.id)
          delete d.transcripts[asset.id];
      });
    }
  }
  return p;
}
export async function switchProject(doc: Project) {
  if (stack.length)
    throw Error("Return to the parent timeline before switching projects");
  await flush();
  const project = await resolveMedia(migrate(doc));
  useProject.setState({ project });
  useProject.temporal.getState().clear();
  ui({
    frame: 0,
    selected: "",
    multi: [],
    join: "",
    marker: "",
    playing: false,
  });
  await flush();
  await restoreLink(project);
}

export async function proTrim(
  mode: string,
  id: string,
  edge: "in" | "out",
  delta: number,
) {
  if (!delta) return;
  const base = useProject.getState().project;
  try {
    const project = await ipc<Project>("execute_edit", {
      id: "trim." + mode,
      project: base,
      args: { id, edge, delta },
    });
    if (base !== useProject.getState().project)
      throw Error("The timeline changed during trim");
    useProject.setState({ project });
    ui({ status: mode + " · " + delta + " frames" });
  } catch (e) {
    error(e);
  }
}

let savedDoc: Project | undefined;
async function restoreLink(project: Project) {
  savedDoc = undefined;
  ui({ filePath: "", fileDirty: true });
  const link = await ipc<{ path: string; clean: boolean } | null>(
    "project_link",
    { project },
  );
  if (useProject.getState().project.projectId !== project.projectId) return;
  if (link?.clean) savedDoc = project;
  ui({
    filePath: link?.path ?? "",
    fileDirty: useProject.getState().project !== savedDoc,
  });
}
export async function documentAction(action: "save" | "as" | "open") {
  if (useUI.getState().fileBusy) return;
  ui({ fileBusy: true, playing: false });
  try {
    commitTransaction();
    await flush();
    if (action === "open") {
      if (stack.length)
        throw Error("Return to the parent timeline before opening a file");
      const doc = await ipc<Project | null>("project_file", { save: null });
      if (doc) await switchProject(doc);
      return;
    }
    const snapshot = useProject.getState().project;
    const file = await ipc<{ name: string; path: string } | null>(
      "project_file",
      { save: rootProject(snapshot), saveAs: action === "as" },
    );
    if (
      file &&
      snapshot.projectId === useProject.getState().project.projectId
    ) {
      savedDoc = snapshot;
      ui({
        filePath: file.path,
        fileDirty: useProject.getState().project !== savedDoc,
        status: "Saved " + file.name,
      });
    }
  } finally {
    ui({ fileBusy: false });
  }
}
