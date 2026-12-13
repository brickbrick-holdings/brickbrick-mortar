import { type Asset, type Role, insertAsset } from "@mortar/timeline-schema";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { temporal } from "zundo";
import {
  projectSchema,
  blank,
  endFrame,
  type Project,
} from "@mortar/timeline-schema";

type Editor = {
  project: Project;
  edit: (recipe: (p: Project) => void) => void;
};
export const useEditor = create<Editor>()(
  temporal(
    immer((set) => ({
      project: blank(),
      edit: (recipe) =>
        set((s) => {
          recipe(s.project);
          const result = projectSchema.safeParse(s.project);
          if (!result.success) throw Error(result.error.issues[0].message);
        }),
    })),
    {
      limit: 80,
      partialize: (s) => ({ project: s.project }),
      equality: (a, b) => a.project === b.project,
    },
  ),
);
export const useUI = create<{
  frame: number;
  playing: boolean;
  shuttle: number;
  selected: string | null;
  message: string;
  saving: string;
  loaded: boolean;
}>(() => ({
  frame: 0,
  shuttle: 1,
  playing: false,
  selected: null,
  message: "",
  saving: "Loading",
  loaded: false,
}));
export const ui = useUI.setState;
export function seek(n: number) {
  ui({
    frame: Math.min(
      endFrame(useEditor.getState().project),
      Math.max(0, Math.round(n)),
    ),
  });
}
export function report(e: unknown) {
  ui({ message: e instanceof Error ? e.message : String(e) });
}
export function edit(recipe: (p: Project) => void) {
  try {
    useEditor.getState().edit(recipe);
    return true;
  } catch (e) {
    report(e);
    return false;
  }
}
export async function api<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const res = await fetch("/api/" + url, {
    ...options,
    headers: { "x-mortar-client": "local", ...options.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw Error(body.error || res.statusText);
  }
  return res.json();
}
let revision = 0,
  written: Project | undefined,
  saving: Promise<number> | undefined,
  timer: ReturnType<typeof setTimeout> | undefined;
export async function loadProject() {
  const state = await api<{ project: Project; revision: number }>("project");
  revision = state.revision;
  const project = projectSchema.parse(state.project);
  useEditor.setState({ project });
  written = useEditor.getState().project;
  useEditor.temporal.getState().clear();
  ui({ loaded: true, saving: "Saved locally", frame: 0 });
  return useEditor.subscribe((s) => {
    if (s.project === written && !saving) {
      ui({ saving: "Saved locally" });
      return;
    }
    ui({ saving: "Saving" });
    clearTimeout(timer);
    timer = setTimeout(() => void flush().catch(report), 250);
  });
}
export function flush(): Promise<number> {
  clearTimeout(timer);
  if (saving) return saving;
  saving = (async () => {
    while (written !== useEditor.getState().project) {
      const p = useEditor.getState().project;
      const out = await api<{ revision: number }>("project", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project: p, revision }),
      });
      written = p;
      revision = out.revision;
    }
    ui({ saving: "Saved locally" });
    return revision;
  })()
    .catch((e) => {
      ui({ saving: "Save failed" });
      throw e;
    })
    .finally(() => {
      saving = undefined;
    });
  return saving;
}
window.addEventListener("beforeunload", (e) => {
  if (useUI.getState().loaded && written !== useEditor.getState().project) {
    e.preventDefault();
    e.returnValue = "";
  }
});

export async function uploadMedia(
  files: File[],
  target?: { role: Role; at: number },
) {
  let at = target?.at ?? 0;
  for (const f of files) {
    const form = new FormData();
    form.append("file", f);
    try {
      const a = await api<Asset>("assets", { method: "POST", body: form });
      edit((d) => {
        d.assets.push(a);
      });
      if (target)
        edit((d) => {
          const c = insertAsset(d, a, target.role, at);
          at = c.start + c.duration;
        });
    } catch (e) {
      report(e);
    }
  }
}
