import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import {
  Captions,
  FolderOpen,
  Download,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Redo2,
  Search,
  Type,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  endFrame,
  insertAsset,
  insertText,
  remove,
  split,
  type Asset,
} from "@cutroom/timeline-schema";
import { SequenceDialog } from "./SequenceDialog";
import Preview, { togglePlay } from "./Preview";
import Inspector from "./Inspector";
import { Timeline, Wave } from "./Timeline";
import {
  api,
  edit,
  flush,
  loadProject,
  report,
  seek,
  ui,
  useEditor,
  useUI,
} from "./store";
const logo = (
  <svg
    viewBox="0 0 32 32"
    width="27"
    height="27"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M3 5h26L18 16h-8L21 5M3 14v13h26V14l-9 9H9v-9"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinejoin="bevel"
    />
  </svg>
);
function ExportDialog({ close }: { close: () => void }) {
  const p = useEditor((s) => s.project),
    [height, H] = useState<1080 | 2160>(1080),
    [format, F] = useState("mp4"),
    [captions, C] = useState(true),
    [normalize, N] = useState(false);
  const [job, J] = useState<{
      id: string;
      status: string;
      error?: string;
    } | null>(null),
    [busy, B] = useState(false),
    [error, E] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (job?.status !== "rendering") return;
    let active = true;
    const id = setInterval(() => {
      void api<typeof job>("exports/" + job.id)
        .then((v) => {
          if (active) J(v);
        })
        .catch((e) => {
          if (active) E(e.message);
        });
    }, 500);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [job?.id, job?.status]);
  async function start() {
    B(true);
    E("");
    try {
      const rev = await flush();
      J(
        await api("exports", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            revision: rev,
            options: { format, height, captions, normalize },
          }),
        }),
      );
    } catch (e) {
      E((e as Error).message);
    } finally {
      B(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        if (busy || job?.status === "rendering") e.preventDefault();
        else close();
      }}
    >
      <header>
        <h2>Export sequence</h2>
        <button
          aria-label="Close export"
          disabled={busy || job?.status === "rendering"}
          onClick={close}
        >
          <X />
        </button>
      </header>
      <p>
        {p.name} · {(endFrame(p) / p.fps).toFixed(2)} s · {p.fps} fps
      </p>
      <fieldset disabled={!!job || busy}>
        <label>
          Resolution
          <select
            value={height}
            onChange={(e) => H(+e.target.value as 1080 | 2160)}
          >
            <option value="1080">1080p</option>
            <option value="2160">4K UHD</option>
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
            checked={captions}
            onChange={(e) => C(e.target.checked)}
          />
          Burn caption track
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
      {(error || job?.error) && <p role="alert">{error || job?.error}</p>}
      {job?.status === "done" ? (
        <a
          className="primary"
          href={"/api/exports/" + job.id + "/file"}
          download
        >
          <Download />
          Download {format.toUpperCase()}
        </a>
      ) : (
        <button
          className="primary"
          disabled={busy || job?.status === "rendering" || !endFrame(p)}
          onClick={start}
        >
          {job?.status === "rendering"
            ? "Rendering on this device…"
            : busy
              ? "Saving…"
              : "Render " + format.toUpperCase()}
        </button>
      )}
    </dialog>
  );
}
export default function App() {
  const p = useEditor((s) => s.project),
    s = useUI(),
    past = useStore(useEditor.temporal, (s) => s.pastStates.length),
    future = useStore(useEditor.temporal, (s) => s.futureStates.length);
  const [collapsed, collapse] = useState(false),
    [filter, setFilter] = useState(""),
    [pending, setPending] = useState(""),
    [modal, setModal] = useState(false),
    [drag, setDrag] = useState(false),
    [drawer, D] = useState(false),
    [tab, T] = useState<"all" | "audio" | "visual">("all");
  const [sequences, setSequences] = useState(false);
  const file = useRef<HTMLInputElement>(null),
    initialized = useRef(false),
    [fatal, setFatal] = useState("");
  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      void loadProject().catch((e) => setFatal(e.message));
    }
  }, []);
  useEffect(() => {
    if (!s.message) return;
    const time = setTimeout(() => ui({ message: "" }), 6000);
    return () => clearTimeout(time);
  }, [s.message]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (
        modal ||
        sequences ||
        (e.target instanceof HTMLElement &&
          (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(
            e.target.tagName,
          ) ||
            e.target.isContentEditable))
      )
        return;
      const { frame, selected } = useUI.getState();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        const h = useEditor.temporal.getState();
        if (e.shiftKey) h.redo();
        else h.undo();
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      }
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        ui({ playing: false });
        seek(
          frame + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? p.fps : 1),
        );
      }
      if (selected && e.key.toLowerCase() === "s")
        edit((d) => {
          split(d, selected, frame);
        });
      if (selected && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        edit((d) => remove(d, selected, e.shiftKey));
      }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [modal, sequences, p.fps]);
  function add(a: Asset) {
    edit((d) => {
      const role = a.kind === "audio" ? "audio" : "video",
        t = d.tracks.find((t) => t.role === role)!;
      const c = insertAsset(
        d,
        a,
        role,
        Math.max(0, ...t.clips.map((c) => c.start + c.duration)),
      );
      const { id, start } = c;
      queueMicrotask(() => {
        ui({ selected: id, playing: false });
        seek(start);
      });
    });
  }
  async function upload(files: FileList | File[] | null) {
    if (!files) return;
    const errors: string[] = [];
    for (const f of Array.from(files)) {
      setPending(f.name);
      try {
        const form = new FormData();
        form.append("file", f);
        const a = await api<Asset>("assets", { method: "POST", body: form });
        edit((d) => {
          d.assets.push(a);
        });
      } catch (e) {
        errors.push(f.name + ": " + (e as Error).message);
      }
    }
    setPending("");
    if (errors.length) report(errors.join(" · "));
    if (file.current) file.current.value = "";
  }
  function text(role: "graphics" | "captions") {
    let id = "";
    edit((d) => {
      const c = insertText(
        d,
        s.frame,
        role === "graphics" ? "New title" : "New caption",
        role,
      );
      id = c.id;
    });
    if (id) {
      ui({ selected: id });
      D(true);
    }
  }
  const visible = p.assets.filter(
    (a) =>
      a.name.toLowerCase().includes(filter.toLowerCase()) &&
      (tab === "all" || (tab === "audio") === (a.kind === "audio")),
  );
  if (!s.loaded)
    return (
      <main className="load">
        <h1>Cutroom</h1>
        <p>{fatal || "Opening local sequence…"}</p>
        {fatal && <button onClick={() => location.reload()}>Retry</button>}
      </main>
    );
  return (
    <main
      className={
        "workspace " +
        (collapsed ? "collapsed " : "") +
        (drawer ? "show-inspector" : "")
      }
    >
      <header className="topbar">
        <div className="wordmark">
          {logo}
          <b>CUTROOM</b>
        </div>
        <span className="brand-divider" />
        <button
          title="Open sequence settings"
          aria-label="Open sequence settings"
          onClick={() => {
            ui({ playing: false });
            setSequences(true);
          }}
        >
          <FolderOpen />
        </button>
        <input
          aria-label="Project title"
          className="project-title"
          key={p.name}
          defaultValue={p.name}
          onBlur={(e) => {
            const name = e.target.value.trim();
            if (name && name !== p.name)
              edit((d) => {
                d.name = name;
              });
            else e.target.value = p.name;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        <span className="save-status">
          <i />
          {s.saving}
        </span>
        <div className="spacer" />
        <button
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
          disabled={!past}
          onClick={() => useEditor.temporal.getState().undo()}
        >
          <Undo2 />
        </button>
        <button
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
          disabled={!future}
          onClick={() => useEditor.temporal.getState().redo()}
        >
          <Redo2 />
        </button>
        <span className="brand-divider" />
        <button
          className="primary"
          onClick={() => {
            ui({ playing: false });
            setModal(true);
          }}
        >
          <Download />
          Export
        </button>
      </header>
      <div className="worktop">
        <aside
          className={"bin panel " + (drag ? "file-over" : "")}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setDrag(true);
            }
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            if (e.dataTransfer.files.length) {
              e.preventDefault();
              setDrag(false);
              void upload(e.dataTransfer.files);
            }
          }}
        >
          <header className="panel-head">
            <h2>Media bin</h2>
            <button
              title={collapsed ? "Expand media bin" : "Collapse media bin"}
              aria-label={collapsed ? "Expand media bin" : "Collapse media bin"}
              onClick={() => collapse(!collapsed)}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </button>
          </header>
          <div className="bin-inner">
            <button
              className="import"
              onClick={() => file.current?.click()}
              disabled={!!pending}
            >
              <Upload />
              {pending ? "Importing…" : "Import media"}
            </button>
            <input
              ref={file}
              aria-label="Choose media files"
              type="file"
              multiple
              accept=".mp4,.mov,.webm,.mp3,.wav,.png,.jpg,.jpeg,.svg"
              hidden
              onChange={(e) => void upload(e.target.files)}
            />
            <label className="search">
              <Search />
              <input
                placeholder="Find media"
                aria-label="Find media"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
            <div className="bin-filter">
              <h3>
                Assets{" "}
                <span>{p.assets.length.toString().padStart(2, "0")}</span>
              </h3>
              <select
                aria-label="Filter assets"
                value={tab}
                onChange={(e) => T(e.target.value as typeof tab)}
              >
                <option value="all">All media</option>
                <option value="visual">Visual</option>
                <option value="audio">Audio</option>
              </select>
            </div>
            <div className="asset-list">
              {visible.map((a) => (
                <button
                  className="asset"
                  draggable
                  key={a.id}
                  title={"Append " + a.name + " to timeline"}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("application/x-cutroom-asset", a.id);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                  onClick={() => add(a)}
                >
                  <span className={"thumb " + a.kind}>
                    {a.kind === "audio" ? (
                      <Wave peaks={a.peaks} />
                    ) : (
                      <img alt="" src={"/api/assets/" + a.id + "/thumb"} />
                    )}
                  </span>
                  <span className="asset-desc">
                    <strong>{a.name}</strong>
                    <small>
                      {a.kind === "image"
                        ? a.width + " × " + a.height
                        : a.durationSec.toFixed(1) + " s"}{" "}
                      · {a.kind}
                    </small>
                  </span>
                  <Plus className="append" />
                </button>
              ))}
              {!visible.length && <p className="hint">No matching assets.</p>}
            </div>
            <div className="bin-insert">
              <h3>Layers</h3>
              <button onClick={() => text("graphics")}>
                <Type />
                Add title
                <Plus />
              </button>
              <button onClick={() => text("captions")}>
                <Captions />
                Add caption
                <Plus />
              </button>
            </div>
          </div>
        </aside>
        <Preview />
        <Inspector />
      </div>
      <Timeline />
      <footer>
        <span>
          <i className="status-dot" />
          Local workspace
        </span>
        <button className="inspect-toggle" onClick={() => D(!drawer)}>
          Inspector
        </button>
        <span className="shortcut">
          <kbd>Space</kbd> Play / pause <kbd>S</kbd> Split <kbd>← →</kbd> Step
        </span>
      </footer>
      {s.message && (
        <div className="toast" role="alert">
          {s.message}
          <button aria-label="Dismiss" onClick={() => ui({ message: "" })}>
            <X />
          </button>
        </div>
      )}
      {sequences && <SequenceDialog close={() => setSequences(false)} />}
      {modal && <ExportDialog close={() => setModal(false)} />}
    </main>
  );
}
