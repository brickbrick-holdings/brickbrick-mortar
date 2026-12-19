import { useState } from "react";
import { buildTemplate, type Plan } from "./template";
import { ipc, edit, ui, error, useProject, useUI, paths } from "./session";
import type { Asset } from "./model";
export function TemplateTools() {
  const assets = useProject((s) => s.project.assets).filter(
    (a) => a.kind === "video",
  );
  const [id, select] = useState(""),
    [beats, mark] = useState(true),
    [busy, set] = useState(false),
    [plan, save] = useState<Plan>();
  async function run(mode: "make" | "save" | "open") {
    set(true);
    try {
      if (mode === "save") {
        if (await ipc<Plan | null>("template_file", { plan }))
          ui({ status: "Saved the timing template without source media." });
        return;
      }
      let source = id;
      if (mode === "make" && !source) {
        const [path] = await ipc<string[]>("choose_media");
        if (!path) return;
        const asset = await ipc<Asset>("import_media", { path });
        if (asset.kind !== "video") throw Error("Choose an example video");
        await paths([asset]);
        edit((d) => {
          d.assets.push(asset);
        });
        source = asset.id;
        select(source);
      }
      const p = useProject.getState().project,
        offset = useUI.getState().frame;
      const data =
        mode === "open"
          ? await ipc<Plan | null>("template_file", { plan: null })
          : await ipc<Plan>("template_video", {
              id: source,
              fps: p.fps,
              includeBeats: beats,
            });
      if (!data) return;
      if (useProject.getState().project !== p)
        throw Error("Timeline changed. Try again on the current cut.");
      let first = "";
      edit((d) => {
        first = buildTemplate(d, data, offset);
      });
      if (first) {
        save(data);
        ui({
          selected: first,
          multi: [],
          status:
            "Template added on a new track. Drop media onto the numbered slots.",
        });
      }
    } catch (e) {
      error(e);
    } finally {
      set(false);
    }
  }
  return (
    <fieldset disabled={busy} className="template10">
      <legend>Reference edit</legend>
      <select
        aria-label="Example video"
        value={id}
        onChange={(e) => select(e.target.value)}
      >
        <option value="">Choose video from disk</option>
        {assets.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
      <label>
        <input
          type="checkbox"
          checked={beats}
          onChange={(e) => mark(e.target.checked)}
        />
        Include beat ticks
      </label>
      <button onClick={() => void run("make")}>
        {busy ? "Working…" : "Create Template from Example Video"}
      </button>
      <button onClick={() => void run("open")}>Open .mortar-template</button>
      {plan && (
        <button onClick={() => void run("save")}>
          Save as Template (.mortar-template)
        </button>
      )}
    </fieldset>
  );
}
