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
} from "@mortar/timeline-schema";
import {
  Moon,
  Sun,
  Settings2,
  ChevronLeft,
  ChevronRight,
  Disc,
  Square,
} from "lucide-react";
import {
  type Project,
  type Role,
  getClip,
  writable,
  clockTime,
  swapTake,
} from "@mortar/timeline-schema";
import { Assistant, KeySettings } from "./Assistant";
import { SequenceDialog } from "./SequenceDialog";
import Preview, { togglePlay } from "./Preview";
import Inspector from "./Inspector";
import { Timeline, Wave } from "./Timeline";
import {
  api,
  uploadMedia,
  edit,
  flush,
  loadProject,
  report,
  seek,
  ui,
  useEditor,
  useUI,
} from "./store";
function ExportDialog({ close }: { close: () => void }) {
  const p = useEditor((s) => s.project),
    [height, H] = useState<1080 | 2160>(1080),
    [format, F] = useState("mp4"),
    [captions, C] = useState(true),
    [normalize, N] = useState(!!p.normalize);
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

const railIcons = {
  Media: "M4 5h16v14H4z M10 9l5 3-5 3z",
  Text: "M5 6h14M12 6v13M9 19h6",
  Audio:
    "M9 18V6l10-2v12 M9 18a2 2 0 11-4 0 2 2 0 014 0z M19 16a2 2 0 11-4 0 2 2 0 014 0z",
  Transitions: "M4 7h6v10H4z M14 7h6v10h-6z",
  Effects: "M12 4v16M4 12h16M6.5 6.5l11 11M17.5 6.5l-11 11",
  Stock: "M3 6h18v12H3z M3 10h18",
  Record: "M12 8a4 4 0 100 8 4 4 0 000-8z M12 3a9 9 0 100 18 9 9 0 000-18z",
  Clip: "M4 8h10M18 8h2M4 16h2M10 16h10 M14 5v6 M6 13v6",
};
type Panel = keyof typeof railIcons;
function Brick() {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 26 26"
      fill="currentColor"
      aria-hidden="true"
    >
      {[
        [2, 4, 10],
        [14, 4, 10],
        [2, 13, 4],
        [8, 13, 10],
        [20, 13, 4],
      ].map(([x, y, w]) => (
        <rect key={x + "-" + y} x={x} y={y} width={w} height="7" rx="1.5" />
      ))}
    </svg>
  );
}
function RecordPanel() {
  const rec = useRef<MediaRecorder | null>(null),
    [on, O] = useState(false);
  useEffect(
    () => () => {
      if (rec.current?.state === "recording") rec.current.stop();
    },
    [],
  );
  async function record() {
    if (on) {
      rec.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const bytes: BlobPart[] = [];
      recorder.ondataavailable = (e) => bytes.push(e.data);
      recorder.onstop = () => {
        O(false);
        stream.getTracks().forEach((t) => t.stop());
        void uploadMedia([
          new File(bytes, "Voice recording " + Date.now() + ".webm", {
            type: recorder.mimeType,
          }),
        ]);
      };
      rec.current = recorder;
      recorder.start();
      O(true);
    } catch (e) {
      report(e);
    }
  }
  return (
    <button onClick={() => void record()}>
      {on ? <Square /> : <Disc />}
      {on ? "Stop and import" : "Record microphone"}
    </button>
  );
}
function ClipPanel({ mode }: { mode: Panel }) {
  const p = useEditor((s) => s.project),
    id = useUI((s) => s.selected),
    obj = id ? getClip(p, id) : null,
    [tab, T] = useState("Video");
  if (!obj || !id)
    return (
      <p className="hint">Select a timeline clip to edit its properties.</p>
    );
  const { c, t } = obj;
  const field = (v: Partial<typeof c>) =>
    edit((d) => {
      Object.assign(writable(d, id).c, v);
    });
  const slider = (
    label: string,
    value: number,
    max: number,
    fn: (n: number) => void,
    step = 1,
    min = 0,
  ) => (
    <label className="slider">
      {label}
      <output>{Number(value.toFixed(2))}</output>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => fn(+e.target.value)}
      />
    </label>
  );
  return (
    <>
      <div className="clip-heading">
        <h2>{c.text ?? c.name}</h2>
        <small>
          {t.role} · {clockTime(c.start, p.fps)} /{" "}
          {clockTime(c.start + c.duration, p.fps)}
        </small>
      </div>
      <fieldset disabled={t.locked} className="clip-controls">
        {mode === "Clip" && (
          <div className="segment">
            {["Video", "Audio", "Speed", "Color"].map((n) => (
              <button key={n} aria-pressed={tab === n} onClick={() => T(n)}>
                {n}
              </button>
            ))}
          </div>
        )}
        {mode === "Clip" && tab === "Video" && (
          <>
            <div className="fit">
              {["Fill", "Fit", "Crop"].map((x) => (
                <button
                  key={x}
                  aria-pressed={
                    x === (c.crop ? "Crop" : c.scale === 1 ? "Fit" : "Fill")
                  }
                  onClick={() => {
                    const a = p.assets.find((a) => a.id === c.assetId),
                      ratio =
                        p.aspect === "16:9"
                          ? 16 / 9
                          : p.aspect === "9:16"
                            ? 9 / 16
                            : 1,
                      r = a && a.height ? a.width / a.height : ratio;
                    field({
                      crop: x === "Crop" ? 0.1 : 0,
                      scale:
                        x === "Fill"
                          ? Math.min(4, Math.max(r / ratio, ratio / r))
                          : 1,
                    });
                  }}
                >
                  {x}
                </button>
              ))}
            </div>
            {slider("Scale", c.scale * 100, 200, (n) =>
              field({ scale: Math.max(0.05, n / 100) }),
            )}
            {slider("Opacity", c.opacity * 100, 100, (n) =>
              field({ opacity: n / 100 }),
            )}
            {slider(
              "Fade in",
              Math.round((c.fadeIn / c.duration) * 100),
              100,
              (n) => field({ fadeIn: Math.round((n * c.duration) / 100) }),
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={!!c.keyGreen}
                onChange={(e) => field({ keyGreen: e.target.checked })}
              />
              Remove background <small>(green screen)</small>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={!!c.denoise}
                onChange={(e) => field({ denoise: e.target.checked })}
              />
              Clean up audio on export
            </label>
          </>
        )}
        {((mode === "Clip" && tab === "Audio") || mode === "Audio") &&
          slider("Gain", c.gain * 100, 200, (n) => field({ gain: n / 100 }))}
        {mode === "Clip" &&
          tab === "Speed" &&
          slider(
            "Playback speed",
            c.speed,
            4,
            (n) =>
              field({
                speed: n,
                duration: Math.max(1, Math.floor((c.duration * c.speed) / n)),
              }),
            0.25,
            0.25,
          )}
        {((mode === "Clip" && tab === "Color") || mode === "Effects") &&
          slider(
            "Saturation",
            c.saturation ?? 1,
            2,
            (n) => field({ saturation: n }),
            0.05,
          )}
        {mode === "Transitions" && (
          <>
            {slider("Fade in (frames)", c.fadeIn, c.duration, (n) =>
              field({ fadeIn: n }),
            )}
            {slider("Fade out (frames)", c.fadeOut, c.duration, (n) =>
              field({ fadeOut: n }),
            )}
          </>
        )}
        {c.takes?.length && (
          <details>
            <summary>Take lanes ({c.takes.length})</summary>
            {c.takes.map((take, i) => (
              <button key={i} onClick={() => edit((d) => swapTake(d, id, i))}>
                {take.label}
              </button>
            ))}
          </details>
        )}
      </fieldset>
      {mode === "Clip" && (
        <details open={c.text !== null}>
          <summary>Full clip controls</summary>
          <Inspector />
        </details>
      )}
    </>
  );
}
export default function App() {
  const p = useEditor((s) => s.project),
    s = useUI(),
    [panel, P] = useState<Panel>("Media"),
    [collapsed, C] = useState(false),
    [workspace, W] = useState("Edit"),
    [modal, M] = useState(""),
    [filter, F] = useState(""),
    [kind, K] = useState("All"),
    [pending, B] = useState(false),
    [fatal, E] = useState(""),
    [theme, H] = useState(localStorage.getItem("mortar-theme") || "dark");
  const file = useRef<HTMLInputElement>(null),
    init = useRef(false);
  const open = (v: Panel) => {
    P(v);
    C(false);
  };
  useEffect(() => {
    if (!init.current) {
      init.current = true;
      loadProject().catch((e) => E(e.message));
      api<{ theme: string | null }>("theme")
        .then((v) => {
          if (v.theme) H(v.theme);
        })
        .catch(report);
    }
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("mortar-theme", theme);
  }, [theme]);
  useEffect(() => {
    if (s.message) {
      const t = setTimeout(() => ui({ message: "" }), 7500);
      return () => clearTimeout(t);
    }
  }, [s.message]);
  useEffect(() => {
    const inspect = () => open("Clip");
    window.addEventListener("inspect-clip", inspect);
    return () => window.removeEventListener("inspect-clip", inspect);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        modal ||
        (e.target as HTMLElement)?.closest(
          "input,select,textarea,[contenteditable=true]",
        )
      )
        return;
      const st = useUI.getState();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        const h = useEditor.temporal.getState();
        if (e.shiftKey) h.redo();
        else h.undo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      switch (e.key.toLowerCase()) {
        case " ":
          e.preventDefault();
          togglePlay();
          break;
        case "j":
          ui({ shuttle: -1, playing: true });
          break;
        case "k":
          ui({ playing: false, shuttle: 1 });
          break;
        case "l":
          ui({ shuttle: 1, playing: true });
          break;
        case "[":
          C(true);
          break;
        case "]":
          C(false);
          break;
        case "arrowright":
        case "arrowleft":
          e.preventDefault();
          ui({ playing: false });
          seek(
            st.frame +
              (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? p.fps : 1),
          );
          break;
        case "s":
          if (st.selected)
            edit((d) => {
              split(d, st.selected!, st.frame);
            });
          break;
        case "delete":
        case "backspace":
          e.preventDefault();
          if (st.selected) edit((d) => remove(d, st.selected!, e.shiftKey));
          break;
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [modal, p.fps]);
  async function upload(files: FileList | null) {
    if (!files) return;
    B(true);
    try {
      await uploadMedia(Array.from(files));
    } finally {
      B(false);
      if (file.current) file.current.value = "";
    }
  }
  function text(role: "graphics" | "captions") {
    let id = "";
    if (
      edit((d) => {
        id = insertText(
          d,
          s.frame,
          role === "graphics" ? "New title" : "New caption",
          role,
        ).id;
      })
    ) {
      ui({ selected: id });
      open("Clip");
    }
  }
  const append = (a: Asset) =>
    edit((d) => {
      const role = a.kind === "audio" ? "audio" : "video",
        track = d.tracks.find((t) => t.role === role)!;
      const c = insertAsset(
        d,
        a,
        role,
        Math.max(0, ...track.clips.map((c) => c.start + c.duration)),
      );
      ui({ selected: c.id, playing: false });
      seek(c.start);
    });
  if (!s.loaded)
    return (
      <main className="load">
        <h1>Mortar</h1>
        <p>{fatal || "Opening local sequence…"}</p>
      </main>
    );
  const media = p.assets.filter(
    (a) =>
      a.name.toLowerCase().includes(filter.toLowerCase()) &&
      (kind === "All" ||
        { Video: "video", Audio: "audio", Images: "image" }[kind] === a.kind) &&
      (panel !== "Stock" ||
        ["traverse", "portrait", "rover", "tone"].includes(a.id)),
  );
  return (
    <main className={"studio " + (collapsed ? "folded" : "")}>
      <header className="brandbar">
        <div className="identity">
          <Brick />
          <b>Mortar</b>
          <button
            className="project-open"
            aria-label="Open sequence settings"
            title="Sequence files and settings"
            onClick={() => M("sequence")}
          >
            <FolderOpen />
          </button>
          <input
            aria-label="Project title"
            key={p.name}
            defaultValue={p.name}
            onBlur={(e) => {
              const n = e.target.value.trim();
              if (n && n !== p.name)
                edit((d) => {
                  d.name = n;
                });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
        </div>
        <nav className="workspace-tabs">
          {["Edit", "Captions", "Audio", "Brand"].map((n) => (
            <button
              key={n}
              aria-pressed={workspace === n}
              onClick={() => {
                W(n);
                open(n === "Edit" ? "Media" : n === "Audio" ? "Audio" : "Text");
              }}
            >
              {n}
            </button>
          ))}
        </nav>
        <div className="top-actions">
          <button
            aria-label="Toggle theme"
            title="Toggle light or dark theme"
            onClick={() => {
              const next = theme === "dark" ? "light" : "dark";
              H(next);
              void api("theme", {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ theme: next }),
              }).catch(report);
            }}
          >
            {theme === "dark" ? <Moon /> : <Sun />}
          </button>
          <button aria-label="Settings / Keys" onClick={() => M("keys")}>
            <Settings2 />
          </button>
          <button className="outlined" onClick={() => M("sequence")}>
            Share
          </button>
          <button
            className="primary"
            onClick={() => {
              ui({ playing: false });
              M("export");
            }}
          >
            Export
          </button>
        </div>
      </header>
      <nav className="rail">
        {(Object.keys(railIcons) as Panel[]).map((n) => (
          <button
            key={n}
            aria-pressed={!collapsed && panel === n}
            onClick={() => open(n)}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={railIcons[n]} />
            </svg>
            {n}
          </button>
        ))}
        <button
          className="panel-toggle"
          title={collapsed ? "Expand context panel" : "Collapse context panel"}
          aria-label={
            collapsed ? "Expand context panel" : "Collapse context panel"
          }
          onClick={() => C(!collapsed)}
        >
          {collapsed ? <ChevronRight /> : <ChevronLeft />}
        </button>
      </nav>
      <input
        ref={file}
        hidden
        aria-label="Choose media files"
        type="file"
        multiple
        accept=".mp4,.mov,.webm,.mp3,.wav,.png,.jpg,.jpeg,.svg"
        onChange={(e) => void upload(e.target.files)}
      />
      {!collapsed && (
        <aside
          className="context"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            if (e.dataTransfer.files.length) {
              e.preventDefault();
              void upload(e.dataTransfer.files);
            }
          }}
        >
          {panel === "Media" || panel === "Stock" ? (
            <>
              <header>
                <h2>{panel === "Stock" ? "Stock media" : "Your media"}</h2>
                <button
                  className="outlined"
                  onClick={() => file.current?.click()}
                  disabled={pending}
                >
                  <Plus />
                  {pending ? "Importing…" : "Import"}
                </button>
              </header>
              <label className="media-search">
                <Search />
                <input
                  aria-label="Search media"
                  placeholder="Search media"
                  value={filter}
                  onChange={(e) => F(e.target.value)}
                />
              </label>
              <div className="filters">
                {["All", "Video", "Audio", "Images"].map((n) => (
                  <button
                    aria-pressed={kind === n}
                    key={n}
                    onClick={() => K(n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <div className="media-grid">
                {media.map((a) => (
                  <button
                    className="asset"
                    key={a.id}
                    draggable
                    title={"Append " + a.name + " to timeline"}
                    onDragStart={(e) =>
                      e.dataTransfer.setData("application/x-mortar-asset", a.id)
                    }
                    onClick={() => append(a)}
                  >
                    <span className={"media-thumb " + a.kind}>
                      {a.kind === "audio" ? (
                        <Wave peaks={a.peaks} />
                      ) : (
                        <img src={"/api/assets/" + a.id + "/thumb"} alt="" />
                      )}
                      <small>
                        {a.kind === "image"
                          ? "Still"
                          : clockTime(a.durationSec * 30, 30)}
                      </small>
                    </span>
                    <strong>{a.name}</strong>
                  </button>
                ))}
              </div>
              {!media.length && <p>No matching media.</p>}
              <details className="script">
                <summary>Script for takes</summary>
                <textarea
                  aria-label="Script for takes"
                  placeholder="Paste your script"
                  value={p.script || ""}
                  onChange={(e) =>
                    edit((d) => {
                      d.script = e.target.value;
                    })
                  }
                />
              </details>
            </>
          ) : panel === "Text" ? (
            <>
              <h2>
                {workspace === "Brand"
                  ? "Brand titles"
                  : workspace === "Captions"
                    ? "Captions"
                    : "Text"}
              </h2>
              <button className="outlined" onClick={() => text("graphics")}>
                <Type />
                Add title
              </button>
              <button className="outlined" onClick={() => text("captions")}>
                <Captions />
                Add caption
              </button>
            </>
          ) : panel === "Record" ? (
            <>
              <h2>Record</h2>
              <RecordPanel />
            </>
          ) : (
            <>
              {panel !== "Clip" && <h2>{panel}</h2>}
              <ClipPanel mode={panel} />
              {panel === "Audio" && (
                <button onClick={() => file.current?.click()}>
                  <Plus />
                  Import audio
                </button>
              )}
            </>
          )}
        </aside>
      )}
      <div className="center">
        <Preview />
        <Timeline />
      </div>
      <Assistant openSettings={() => M("keys")} />
      {s.message && (
        <div className="toast" role="alert">
          {s.message}
          <button aria-label="Dismiss" onClick={() => ui({ message: "" })}>
            <X />
          </button>
        </div>
      )}
      {modal === "keys" && <KeySettings close={() => M("")} />}
      {modal === "export" && <ExportDialog close={() => M("")} />}
      {modal === "sequence" && <SequenceDialog close={() => M("")} />}
    </main>
  );
}
