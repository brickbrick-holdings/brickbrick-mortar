import { useEffect, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { blank, migrate, uid, type Project } from "./model";
import {
  documentAction,
  edit,
  flush,
  ipc,
  switchProject,
  useProject,
} from "./session";
import { clone, conform, dimensions } from "./edits";
export const rateList = (
  <datalist id="mortar-frame-rates">
    {[24, 25, 30, 50, 60].map((n) => (
      <option key={n} value={n} />
    ))}
  </datalist>
);
export function Projects({ close }: { close: () => void }) {
  const p = useProject((s) => s.project),
    ref = useRef<HTMLDialogElement>(null),
    [name, N] = useState(p.name),
    [aspect, A] = useState(p.aspect),
    [width, W] = useState(dimensions(p)[0]),
    [height, H] = useState(dimensions(p)[1]),
    [proxy, setProxy] = useState(
      p.proxyMode === "auto" ? "off" : p.proxyMode || "off",
    ),
    [fps, F] = useState(p.fps),
    [err, E] = useState(""),
    [busy, B] = useState(false),
    [tab, T] = useState("Switch project"),
    [recent, R] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    ref.current?.showModal();
    flush()
      .then(() => ipc<typeof recent>("recent_projects"))
      .then(R)
      .catch((e) => E(String(e)));
  }, []);
  async function action(fn: () => Promise<void>) {
    B(true);
    E("");
    try {
      await fn();
      close();
    } catch (e) {
      E(String(e));
    } finally {
      B(false);
    }
  }
  function setup(d: Project) {
    conform(d, fps);
    d.proxyMode = proxy;
    d.aspect = aspect;
    d.width = width;
    d.height = height;
    [d.width, d.height] = dimensions(d);
  }
  async function files(cmd: string, save: boolean) {
    if (cmd === "project_file") return documentAction(save ? "as" : "open");
    const raw = await ipc<Project | null>(cmd, { save: save ? p : null });
    if (raw) await switchProject(migrate(raw));
  }
  return (
    <dialog
      ref={ref}
      className="modal3 projects4"
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else close();
      }}
    >
      <header>
        <h2>Projects</h2>
        <button disabled={busy} aria-label="Close projects" onClick={close}>
          <X />
        </button>
      </header>
      <fieldset disabled={busy}>
        <nav className="project-tabs" aria-label="Project views">
          {[
            "Switch project",
            "New project",
            "Rename",
            "Duplicate",
            "Project settings",
          ].map((v) => (
            <button
              aria-pressed={tab === v}
              key={v}
              onClick={() => {
                T(v);
                N(
                  v === "New project"
                    ? "Untitled project"
                    : v === "Duplicate"
                      ? p.name + " copy"
                      : p.name,
                );
                E("");
              }}
            >
              {v}
            </button>
          ))}
        </nav>
        {tab === "Switch project" ? (
          <>
            <h3>Recent projects</h3>
            <div className="recent-projects">
              {recent.map((r) => (
                <button
                  key={r.id}
                  disabled={r.id === p.projectId}
                  onClick={() =>
                    void action(async () =>
                      switchProject(await ipc("recent_project", { id: r.id })),
                    )
                  }
                >
                  {r.name}
                  {r.id === p.projectId ? " · Open" : ""}
                </button>
              ))}
            </div>
            <footer>
              {[
                ["Open project file", "project_file", false],
                ["Save project file", "project_file", true],
                ["Import portable project", "portable_project", false],
                [
                  "Export portable project (.mortar.zip)",
                  "portable_project",
                  true,
                ],
              ].map(([label, cmd, save]) => (
                <button
                  key={String(label)}
                  onClick={() =>
                    void action(() => files(String(cmd), Boolean(save)))
                  }
                >
                  {label}
                </button>
              ))}
            </footer>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action(async () => {
                if (tab === "New project" || tab === "Duplicate") {
                  const d = tab === "Duplicate" ? clone(p) : blank();
                  d.name = name.trim();
                  d.projectId = uid();
                  if (tab === "New project") setup(d);
                  await switchProject(d);
                } else {
                  if (
                    !edit((d) => {
                      if (tab === "Rename") d.name = name.trim();
                      else setup(d);
                    })
                  )
                    throw Error("Check the project settings");
                  await flush();
                }
              });
            }}
          >
            {tab !== "Project settings" && (
              <label>
                Project name
                <input
                  required
                  pattern=".*\S.*"
                  value={name}
                  maxLength={120}
                  onChange={(e) => N(e.target.value)}
                />
              </label>
            )}
            {(tab === "Project settings" || tab === "New project") && (
              <>
                <label>
                  Proxy Mode
                  <select
                    value={proxy}
                    onChange={(e) =>
                      setProxy(e.target.value as "half" | "quarter" | "off")
                    }
                  >
                    <option value="half">Half resolution</option>
                    <option value="quarter">Quarter resolution</option>
                    <option value="off">Off</option>
                  </select>
                </label>
                <label>
                  Canvas
                  <select
                    value={aspect}
                    onChange={(e) => A(e.target.value as Project["aspect"])}
                  >
                    {["16:9", "9:16", "1:1", "4:3", "custom"].map((x) => (
                      <option key={x} value={x}>
                        {x === "custom" ? "Custom resolution" : x}
                      </option>
                    ))}
                  </select>
                </label>
                {aspect === "custom" && (
                  <>
                    <label>
                      Width
                      <input
                        type="number"
                        required
                        min="2"
                        max="8192"
                        value={width || ""}
                        onChange={(e) => W(e.target.valueAsNumber)}
                      />
                    </label>
                    <label>
                      Height
                      <input
                        type="number"
                        required
                        min="2"
                        max="8192"
                        value={height || ""}
                        onChange={(e) => H(e.target.valueAsNumber)}
                      />
                    </label>
                  </>
                )}
                <label>
                  Project FPS
                  <input
                    type="number"
                    min="1"
                    max="240"
                    step="any"
                    required
                    list="mortar-frame-rates"
                    value={fps || ""}
                    onChange={(e) => F(e.target.valueAsNumber)}
                  />
                </label>
                {rateList}
              </>
            )}
            <button className="primary">
              {tab === "New project"
                ? "Create project"
                : tab === "Duplicate"
                  ? "Duplicate project"
                  : "Save changes"}
            </button>
          </form>
        )}
      </fieldset>
      {err && <p role="alert">{err}</p>}
    </dialog>
  );
}
export function ProjectButton({
  name,
  open,
}: {
  name: string;
  open: () => void;
}) {
  return (
    <button
      className="project-button"
      aria-label="Project title"
      title="Switch project or change project settings"
      onClick={open}
    >
      {name}
      <ChevronDown />
    </button>
  );
}
