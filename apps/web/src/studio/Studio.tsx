import { useEffect, useRef, useState } from "react";
import {
  Film,
  Type,
  Blend,
  SlidersHorizontal,
  Captions,
  Plus,
  Search,
  FolderOpen,
  Settings2,
  Sun,
  Moon,
  Download,
  Link2Off,
  X,
} from "lucide-react";
import { libraryPointer } from "./Timeline";
import mark from "../../../../src-tauri/icons/mark.svg";
import {
  blank,
  end,
  insert,
  locate,
  migrate,
  split,
  time,
  title,
  transitions,
  type Clip,
  type Effect,
  type Project,
} from "./model";
import {
  edit,
  error,
  flush,
  importFiles,
  ipc,
  paths,
  seek,
  start,
  ui,
  useProject,
  useUI,
} from "./session";
import { Monitor, play, toggle } from "./Monitor";
import { Timeline, dropPosition, markHere, removeSelected } from "./Timeline";
import { Keys, Assistant } from "./Assistant";
const tabs = {
  Media: Film,
  Text: Type,
  Captions: Captions,
  Transitions: Blend,
  Clip: SlidersHorizontal,
};
function Props() {
  const p = useProject((s) => s.project),
    id = useUI((s) => s.selected),
    hit = locate(p, id);
  if (!hit) return <p className="hint3">Select a clip on the timeline.</p>;
  const { c, t } = hit;
  const field = (v: Partial<Clip>) =>
    edit((d) => {
      const f = locate(d, id)!;
      if (f.t.locked) throw Error("Unlock the track first");
      Object.assign(f.c, v);
    });
  const slider = (
    name: string,
    key: "scale" | "opacity" | "x" | "y" | "gainDb" | "fontSize",
    min: number,
    max: number,
    step: number,
  ) => (
    <label className="slider3">
      {name}
      <output>{Number(c[key].toFixed(2))}</output>
      <input
        aria-label={name}
        type="range"
        min={min}
        max={max}
        step={step}
        value={c[key]}
        onChange={(e) => field({ [key]: +e.target.value })}
      />
    </label>
  );
  return (
    <>
      <h2>{c.name}</h2>
      <small>
        {time(c.start, p.fps)} / {time(c.start + c.duration, p.fps)}
      </small>
      <fieldset disabled={t.locked}>
        {c.text !== null && (
          <>
            <label>
              Layer text
              <textarea
                aria-label="Layer text"
                maxLength={2000}
                value={c.text}
                onChange={(e) => field({ text: e.target.value.slice(0, 2000) })}
              />
            </label>
            {slider("Size", "fontSize", 8, 300, 1)}
            <label>
              Color
              <input
                type="color"
                value={c.color}
                onChange={(e) => field({ color: e.target.value })}
              />
            </label>
          </>
        )}
        {t.kind === "visual" ? (
          <>
            {slider("Scale", "scale", 0.05, 4, 0.01)}
            {slider("Opacity", "opacity", 0, 1, 0.01)}
            {slider("Horizontal position", "x", 0, 1, 0.01)}
            {slider("Vertical position", "y", 0, 1, 0.01)}
          </>
        ) : (
          <>
            {slider("Gain (dB)", "gainDb", -60, 12, 0.1)}
            <p className="hint3">
              Ctrl-click the volume line to add a keyframe. Drag the upper
              corners to fade.
            </p>
          </>
        )}
        {c.link && (
          <button
            onClick={() =>
              edit((d) => {
                for (const tr of d.tracks)
                  for (const x of tr.clips)
                    if (x.link === c.link) {
                      if (tr.locked) throw Error("Unlock both linked tracks");
                      x.link = null;
                    }
              })
            }
          >
            <Link2Off />
            Unlink audio and video
          </button>
        )}
      </fieldset>
    </>
  );
}
function Library() {
  const p = useProject((s) => s.project),
    s = useUI(),
    [query, Q] = useState(""),
    [filter, F] = useState("All");
  const addText = (cap: boolean) => {
    let id = "";
    edit((d) => {
      id = title(d, s.frame, cap ? "New caption" : "New title", cap).id;
    });
    ui({ selected: id, panel: "Clip" });
  };
  return (
    <aside className="library3">
      <nav>
        {Object.entries(tabs).map(([name, Icon]) => (
          <button
            key={name}
            aria-label={name + " panel"}
            aria-pressed={s.panel === name}
            onClick={() => ui({ panel: name })}
          >
            <Icon />
            {name}
          </button>
        ))}
      </nav>
      <div className="library-body">
        {s.panel === "Media" ? (
          <>
            <header>
              <h2>Your media</h2>
              <button
                className="outline"
                aria-label="Import media"
                disabled={!!s.busy}
                onClick={() => void importFiles()}
              >
                <Plus />
                Import
              </button>
            </header>
            <label className="search3">
              <Search />
              <input
                value={query}
                placeholder="Search media"
                aria-label="Search media"
                onChange={(e) => Q(e.target.value)}
              />
            </label>
            <div className="chips3">
              {["All", "Video", "Audio", "Images"].map((k) => (
                <button
                  key={k}
                  aria-pressed={filter === k}
                  onClick={() => F(k)}
                >
                  {k}
                </button>
              ))}
            </div>
            <div className="assetgrid3">
              {p.assets
                .filter(
                  (a) =>
                    a.name.toLowerCase().includes(query.toLowerCase()) &&
                    (filter === "All" ||
                      a.kind ===
                        { Video: "video", Audio: "audio", Images: "image" }[
                          filter
                        ]),
                )
                .map((a) => (
                  <button
                    key={a.id}
                    className="asset3"
                    onPointerDown={(e) => libraryPointer(e, a.id, "")}
                    onDragStart={(e) => e.preventDefault()}
                    title={"Append " + a.name}
                    onClick={() =>
                      edit((d) => {
                        const t = d.tracks.find(
                          (t) =>
                            t.kind ===
                            (a.kind === "audio" ? "audio" : "visual"),
                        )!;
                        const c = insert(
                          d,
                          a,
                          Math.max(
                            0,
                            ...t.clips.map((c) => c.start + c.duration),
                          ),
                          t.id,
                        );
                        ui({ selected: c.id });
                        seek(c.start);
                      })
                    }
                  >
                    <span>
                      {a.kind === "audio" ? (
                        <svg
                          viewBox="0 0 100 40"
                          preserveAspectRatio="none"
                          className="audio-art"
                        >
                          {Array.from({ length: 55 }, (_, i) => {
                            const h = Math.max(
                              1,
                              35 *
                                (a.peaks[
                                  Math.floor((i * a.peaks.length) / 55)
                                ] || 0),
                            );
                            return (
                              <path
                                key={i}
                                d={
                                  "M" + i * 1.82 + " " + (20 - h / 2) + "v" + h
                                }
                                stroke="currentColor"
                                strokeWidth="1.2"
                              />
                            );
                          })}
                        </svg>
                      ) : (
                        <img alt="" src={s.paths[a.id]?.thumb} />
                      )}
                      <small>
                        {a.kind === "image"
                          ? "Still"
                          : time(
                              Math.floor(a.durationSec * p.fps),
                              p.fps,
                            ).slice(0, 5)}
                      </small>
                    </span>
                    <b>{a.name}</b>
                  </button>
                ))}
            </div>
          </>
        ) : s.panel === "Clip" ? (
          <Props />
        ) : s.panel === "Transitions" ? (
          <>
            <h2>Transitions</h2>
            <p className="hint3">
              Drag onto a cut between adjacent clips. Drag either edge to change
              its length.
            </p>
            {Object.entries(transitions).map(([k, label]) => (
              <div
                key={k}
                className="fx-tile"
                onPointerDown={(e) => libraryPointer(e, "", k as Effect)}
              >
                <i className={"fx-icon " + k} />
                {label}
                <small>{k === "power" ? "Audio" : "Video"}</small>
              </div>
            ))}
          </>
        ) : (
          <>
            <h2>{s.panel}</h2>
            <button
              className="outline"
              onClick={() => addText(s.panel === "Captions")}
            >
              <Plus />
              {s.panel === "Captions" ? "Add caption" : "Add title"}
            </button>
            {s.panel === "Captions" && (
              <button
                onClick={() =>
                  window.dispatchEvent(new Event("mortar-captions"))
                }
              >
                Generate from selected clip
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
function Export({ close }: { close: () => void }) {
  const p = useProject((s) => s.project),
    ref = useRef<HTMLDialogElement>(null),
    [size, S] = useState(1080),
    [format, F] = useState("mp4"),
    [cap, C] = useState(true),
    [normalize, N] = useState(false),
    [progress, P] = useState(-1),
    [dest, D] = useState(""),
    [err, E] = useState("");
  const busy = progress >= 0 && progress < 1;
  useEffect(() => {
    ref.current?.showModal();
    const off = window.__TAURI__.event.listen<number>("render-progress", (e) =>
      P(Math.min(0.999, e.payload)),
    );
    return () => {
      void off.then((f) => f());
    };
  }, []);
  async function render() {
    try {
      E("");
      const path = await ipc<string | null>("choose_export", {
        name: p.name,
        format,
      });
      if (!path) return;
      P(0);
      ui({ busy: "Exporting sequence…", playing: false });
      await flush();
      await ipc("export_project", {
        project: p,
        path,
        height: size,
        captions: cap,
        normalize,
      });
      D(path);
      P(1);
    } catch (e) {
      E(String(e));
      P(-1);
    } finally {
      ui({ busy: "" });
    }
  }
  return (
    <dialog
      ref={ref}
      className="modal3"
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else close();
      }}
    >
      <header>
        <h2>Export sequence</h2>
        <button aria-label="Close export" disabled={busy} onClick={close}>
          <X />
        </button>
      </header>
      <p>
        {p.name} · {time(end(p), p.fps)} · {p.fps} fps
      </p>
      <fieldset disabled={busy}>
        <label>
          Resolution
          <select value={size} onChange={(e) => S(+e.target.value)}>
            <option value={1080}>1080p</option>
            <option value={2160}>4K UHD</option>
          </select>
        </label>
        <label>
          Format
          <select value={format} onChange={(e) => F(e.target.value)}>
            <option value="mp4">MP4 / H.264</option>
            <option value="webm">WebM / VP9</option>
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={cap}
            onChange={(e) => C(e.target.checked)}
          />
          Burn captions
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={normalize}
            onChange={(e) => N(e.target.checked)}
          />
          Normalize audio
        </label>
      </fieldset>
      {progress >= 0 && (
        <label>
          Render {Math.round(progress * 100)}%
          <progress value={progress} max={1} />
        </label>
      )}
      {dest && <p>Saved to {dest}</p>}
      {err && <p role="alert">{err}</p>}
      <button
        className="primary"
        disabled={busy || !end(p)}
        onClick={() => void render()}
      >
        Choose file and export
      </button>
    </dialog>
  );
}
function Sequence({ close }: { close: () => void }) {
  const p = useProject((s) => s.project),
    ref = useRef<HTMLDialogElement>(null),
    [name, N] = useState("Untitled sequence"),
    [fps, F] = useState<30 | 60>(30),
    [aspect, A] = useState<Project["aspect"]>("16:9"),
    [err, E] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const replace = (p: Project) => {
    useProject.setState({ project: p });
    ui({ frame: 0, playing: false, selected: "", join: "", marker: "" });
    close();
  };
  return (
    <dialog ref={ref} className="modal3" onCancel={close}>
      <header>
        <h2>Sequence</h2>
        <button aria-label="Close sequence" onClick={close}>
          <X />
        </button>
      </header>
      <button
        onClick={() =>
          void ipc("project_file", { save: p }).catch((e) => E(String(e)))
        }
      >
        Save project file
      </button>
      <button
        onClick={async () => {
          try {
            const raw = await ipc("project_file", { save: null });
            if (raw) {
              const doc = migrate(raw);
              await paths(doc.assets);
              replace(doc);
            }
          } catch (e) {
            E(String(e));
          }
        }}
      >
        Open project file
      </button>
      <p>For a v0.2 library, open its project.json beside the assets folder.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const doc = blank(name.trim());
          doc.fps = fps;
          doc.aspect = aspect;
          doc.assets = p.assets;
          replace(doc);
        }}
      >
        <label>
          Name
          <input
            aria-label="New sequence name"
            maxLength={120}
            required
            value={name}
            onChange={(e) => N(e.target.value)}
          />
        </label>
        <label>
          Timebase
          <select value={fps} onChange={(e) => F(+e.target.value as 30 | 60)}>
            <option>30</option>
            <option>60</option>
          </select>
        </label>
        <label>
          Canvas
          <select
            value={aspect}
            onChange={(e) => A(e.target.value as Project["aspect"])}
          >
            {["16:9", "9:16", "1:1"].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <button className="primary">Create sequence</button>
      </form>
      {err && <p role="alert">{err}</p>}
    </dialog>
  );
}
export default function Studio() {
  const p = useProject((s) => s.project),
    s = useUI(),
    [modal, M] = useState(""),
    [theme, H] = useState(localStorage.getItem("mortar-theme") || "dark"),
    started = useRef(false);
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      start().catch((e) => {
        error(e);
        ui({ busy: "" });
      });
    }
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("mortar-theme", theme);
  }, [theme]);
  useEffect(() => {
    if (!s.status) return;
    const t = setTimeout(() => ui({ status: "" }), 9000);
    return () => clearTimeout(t);
  }, [s.status]);
  useEffect(() => {
    const web = window.__TAURI__;
    if (!web) return;
    const off = web.webview.getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type !== "drop" || !e.payload.paths.length) return;
      const d = dropPosition(
        e.payload.position.x / devicePixelRatio,
        e.payload.position.y / devicePixelRatio,
      );
      void importFiles(e.payload.paths, d);
    });
    return () => {
      void off.then((f) => f());
    };
  }, []);
  useEffect(() => {
    const api = (window.__TAURI__ as any)?.window?.getCurrentWindow();
    if (!api) return;
    const stop = api.onCloseRequested(
      async (e: { preventDefault: () => void }) => {
        e.preventDefault();
        if (useUI.getState().busy) {
          error("Wait for the current media operation to finish");
          return;
        }
        try {
          if (useUI.getState().loaded) await flush();
          await api.destroy();
        } catch (err) {
          error(err);
        }
      },
    );
    return () => {
      void stop.then((f: () => void) => f());
    };
  }, []);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (
        !s.loaded ||
        modal ||
        (e.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true]",
        )
      )
        return;
      const key = e.key.toLowerCase(),
        st = useUI.getState();
      if ((e.metaKey || e.ctrlKey) && key === "z") {
        e.preventDefault();
        const h = useProject.temporal.getState();
        e.shiftKey ? h.redo() : h.undo();
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      switch (key) {
        case "v":
          ui({ tool: "move" });
          break;
        case "c":
          ui({ tool: "razor" });
          break;
        case "t": {
          let id = "";
          edit((p) => {
            id = title(p, st.frame, "New title").id;
          });
          ui({ selected: id, panel: "Clip" });
          break;
        }
        case "m":
          markHere();
          break;
        case "s":
          if (st.selected) edit((p) => split(p, st.selected, st.frame));
          break;
        case " ":
          e.preventDefault();
          toggle();
          break;
        case "j":
          play(-1);
          break;
        case "l":
          play(1);
          break;
        case "k":
          ui({ playing: false });
          break;
        case "delete":
        case "backspace":
          e.preventDefault();
          removeSelected();
          break;
        case "arrowright":
        case "arrowleft":
          e.preventDefault();
          ui({ playing: false });
          seek(st.frame + (key === "arrowright" ? 1 : -1));
          break;
        case "escape":
          ui({ marker: "", join: "", selected: "", tool: "move" });
          break;
        case "n":
          ui({ snap: !st.snap });
          break;
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [modal, s.loaded]);
  if (!s.loaded)
    return (
      <main className="launch3">
        <img src={mark} alt="" />
        <h1>Mortar</h1>
        <p>{s.status || s.busy || "Opening your workspace…"}</p>
        {s.status && <button onClick={() => location.reload()}>Retry</button>}
      </main>
    );
  return (
    <main className="studio3">
      <header className="bar3">
        <div className="brand3">
          <img src={mark} alt="" />
          <b>Mortar</b>
        </div>
        <i />
        <button
          title="Sequence files"
          aria-label="Sequence files"
          onClick={() => M("sequence")}
        >
          <FolderOpen />
        </button>
        <input
          aria-label="Project title"
          maxLength={120}
          key={p.name}
          defaultValue={p.name}
          onBlur={(e) => {
            const name = e.target.value.trim();
            if (name)
              edit((p) => {
                p.name = name;
              });
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        <div className="spacer" />
        <button
          aria-label="Toggle theme"
          onClick={() => H(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? <Moon /> : <Sun />}
        </button>
        <button aria-label="Settings" onClick={() => M("keys")}>
          <Settings2 />
        </button>
        <button className="primary" onClick={() => M("export")}>
          <Download />
          Export
        </button>
      </header>
      <div className="upper3">
        <Library />
        <Monitor />
        <Assistant settings={() => M("keys")} />
      </div>
      <Timeline />
      {(s.busy || s.status) && (
        <div className="toast3" role="status">
          {s.status || s.busy}
          {s.status && (
            <button aria-label="Dismiss" onClick={() => ui({ status: "" })}>
              <X />
            </button>
          )}
        </div>
      )}
      {modal === "keys" && <Keys close={() => M("")} />}
      {modal === "sequence" && <Sequence close={() => M("")} />}
      {modal === "export" && <Export close={() => M("")} />}
    </main>
  );
}
