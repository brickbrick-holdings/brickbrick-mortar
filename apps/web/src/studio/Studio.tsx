import { BinTools, Labels } from "./BinTools";
import { colors, binFilter, organization } from "./bins";
import { useShallow } from "zustand/react/shallow";
import { PresetLibrary, MomentResults } from "./LibraryTools";
import { Share } from "./Share";
import { Transcript } from "./Transcript";
import "./creative.css";
import { rangeProject } from "./range";
import "./studio10.css";
import { WorkspaceButtons, Deck, Splitter } from "./WorkspaceLayout";
import { webm } from "./webm";
import { documentAction, historyStep } from "./session";
import { proTrim } from "./session";
import { locate as trimTarget } from "./model";
import { Projects, ProjectButton, rateList } from "./Projects";
import { ClipMenu, clipShortcut } from "./ClipMenu";
import { clone, conform, dimensions, renderProject, playable } from "./edits";
import { useEffect, useRef, useState } from "react";
import {
  Save,
  Layers,
  Film,
  Type,
  Blend,
  BookMarked,
  SlidersHorizontal,
  Captions,
  Plus,
  Search,
  Settings2,
  Sun,
  Moon,
  Download,
  X,
} from "lucide-react";
import { graphic, shapeNames, titles } from "./graphics";
import { libraryPointer } from "./Timeline";
import { UpdateBanner } from "./Updates";
import mark from "../../../../src-tauri/icons/mark.svg";
import {
  end,
  insert,
  split,
  time,
  title,
  transitions,
  adjustment,
  type Effect,
  type Project,
} from "./model";
import {
  edit,
  error,
  flush,
  importFiles,
  loadExample,
  skipExample,
  reconnectMedia,
  ipc,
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
  Presets: BookMarked,
  Clip: SlidersHorizontal,
};
function Library() {
  const append = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(append.current), []);
  const p = useProject((s) => s.project),
    s = useUI(
      useShallow(({ bin, busy, dock, paths, rightHidden, selected }) => ({
        bin,
        busy,
        dock,
        paths,
        rightHidden,
        selected,
      })),
    ),
    [query, Q] = useState(""),
    [filter, F] = useState("All"),
    [folder, selectFolder] = useState(""),
    [labelAsset, chooseAsset] = useState("");
  const labelsPanel = useRef<HTMLDialogElement>(null);
  const scope = p.organization?.folders.some((f) => f.id === folder)
    ? folder
    : "";
  const visible = binFilter(p, filter, scope, query);
  function putGraphic(
    i: number,
    vector: boolean,
    lane?: string,
    frame = useUI.getState().frame,
  ) {
    let id = "";
    if (
      edit((p) => {
        id = graphic(p, frame, i, vector, lane).id;
      })
    )
      ui({ selected: id, multi: [id], panel: "Clip" });
  }
  const addText = (cap: boolean) => {
    let id = "";
    edit((d) => {
      id = title(
        d,
        useUI.getState().frame,
        cap ? "New caption" : "New title",
        cap,
      ).id;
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
            aria-pressed={
              name === "Clip"
                ? s.dock === "Inspector" && !s.rightHidden
                : s.bin === name
            }
            onClick={() => ui({ panel: name })}
          >
            <Icon />
            {name}
          </button>
        ))}
      </nav>
      <div className="library-body">
        {s.bin === "Media" ? (
          <>
            <header>
              <h2>Media</h2>
              <button
                aria-label="Add adjustment layer"
                title="Add or drag an adjustment layer"
                onPointerDown={(e) => libraryPointer(e, "adjustment-layer", "")}
                onClick={() =>
                  edit((d) => {
                    const c = adjustment(d, useUI.getState().frame);
                    ui({ selected: c.id, panel: "Clip" });
                  })
                }
              >
                <Layers />
              </button>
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
            <BinTools p={p} folder={scope} select={selectFolder} />
            <dialog
              className="modal3"
              ref={labelsPanel}
              aria-label="Asset Label Color"
            >
              <Labels
                choose={(n) => {
                  edit((d) => {
                    const b = organization(d);
                    if (n < 0) delete b.labels[labelAsset];
                    else b.labels[labelAsset] = n;
                  });
                  labelsPanel.current?.close();
                }}
              />
              <button onClick={() => labelsPanel.current?.close()}>
                Close
              </button>
            </dialog>
            <div className="chips3 smart15">
              {["All", "Video", "Audio", "Images", "High Motion", "Unused"].map(
                (k) => (
                  <button
                    key={k}
                    aria-label={"Filter " + k.toLowerCase()}
                    aria-pressed={filter === k}
                    onClick={() => F(k)}
                  >
                    {k === "All" ? "All Media" : k}
                  </button>
                ),
              )}
            </div>
            {filter === "High Motion" && !p.assets.some(visible) && (
              <small>Index shots to find high-motion footage.</small>
            )}
            <MomentResults query={query} filter={filter} />
            <div className="assetgrid3">
              {p.assets.filter(visible).map((a) => (
                <button
                  key={a.id}
                  className="asset3"
                  style={{
                    borderBottom:
                      p.organization?.labels[a.id] !== undefined
                        ? "3px solid " +
                          colors[p.organization.labels[a.id]]?.[1]
                        : undefined,
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    clearTimeout(append.current);
                    chooseAsset(a.id);
                    labelsPanel.current?.showModal();
                  }}
                  onPointerDown={(e) => libraryPointer(e, a.id, "")}
                  onDragStart={(e) => e.preventDefault()}
                  title={"Append " + a.name}
                  onDoubleClick={() => {
                    clearTimeout(append.current);
                    ui({ source: a.id, playing: false });
                  }}
                  onClick={(e) => {
                    if (e.detail > 1) {
                      clearTimeout(append.current);
                      return;
                    }
                    append.current = window.setTimeout(
                      () =>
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
                        }),
                      260,
                    );
                  }}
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
                              (a.peaks[Math.floor((i * a.peaks.length) / 55)] ||
                                0),
                          );
                          return (
                            <path
                              key={i}
                              d={"M" + i * 1.82 + " " + (20 - h / 2) + "v" + h}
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
                        : time(Math.floor(a.durationSec * p.fps), p.fps).slice(
                            0,
                            5,
                          )}
                    </small>
                  </span>
                  <b>{a.name}</b>
                </button>
              ))}
            </div>
          </>
        ) : s.bin === "Presets" ? (
          <PresetLibrary />
        ) : s.bin === "Transitions" ? (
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
                <small>
                  {["power", "exponential"].includes(k) ? "Audio" : "Video"}
                </small>
              </div>
            ))}
          </>
        ) : (
          <>
            <h2>{s.bin}</h2>
            <button
              className="outline"
              onClick={() => addText(s.bin === "Captions")}
            >
              <Plus />
              {s.bin === "Captions" ? "Add caption" : "Add title"}
            </button>
            {s.bin === "Text" &&
              [true, false].map((vector) => (
                <div key={String(vector)} className="graphics14">
                  <h3>{vector ? "Shapes" : "Motion titles"}</h3>
                  {(vector ? shapeNames : titles.map((t) => t[0])).map(
                    (name, i) => (
                      <button
                        key={name}
                        onClick={() => putGraphic(i, vector)}
                        onPointerDown={(e) =>
                          libraryPointer(e, "", "", (lane, at) =>
                            putGraphic(i, vector, lane, at),
                          )
                        }
                      >
                        <i aria-hidden="true">
                          {vector
                            ? ["▭", "▢", "◯", "╱", "→", "⬭"][i]
                            : "T" + String(i + 1).padStart(2, "0")}
                        </i>
                        {name}
                      </button>
                    ),
                  )}
                </div>
              ))}
            {s.bin === "Captions" && (
              <>
                <Transcript key={s.selected} />
                <button
                  onClick={() =>
                    window.dispatchEvent(new Event("mortar-captions"))
                  }
                >
                  Generate from selected clip
                </button>
                <button
                  onClick={() =>
                    window.dispatchEvent(
                      new CustomEvent("mortar-captions", { detail: "cleanup" }),
                    )
                  }
                >
                  Review fillers and pauses
                </button>
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
function Export({ close, p }: { close: () => void; p: Project }) {
  const [fps, Fps] = useState(p.fps),
    [aspect, Aspect] = useState(p.aspect),
    [width, W] = useState(dimensions(p)[0]),
    [height, H] = useState(dimensions(p)[1]),
    ref = useRef<HTMLDialogElement>(null),
    [size, S] = useState(0),
    [format, F] = useState("mp4"),
    [stem, Stem] = useState(""),
    [crf, Crf] = useState(22),
    [kbps, Kbps] = useState(0),
    [cap, C] = useState(true),
    [normalize, N] = useState(false),
    [quality, SetQuality] = useState("Balanced"),
    [portable, SetPortable] = useState(false),
    [progress, P] = useState(-1),
    [dest, D] = useState(""),
    [err, E] = useState("");
  const { rangeIn, rangeOut } = useUI.getState(),
    [useRange, Range] = useState(false);
  const audioOnly = ["wav", "flac", "aac"].includes(format);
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
      const out = useRange ? rangeProject(p, rangeIn, rangeOut) : clone(p);
      if (audioOnly && stem) {
        if (!out.tracks.find((t) => t.id === stem)?.clips.length)
          throw Error("That audio track is empty in this range");
        for (const t of out.tracks) {
          t.muted = t.id !== stem;
          t.solo = t.id === stem;
        }
      }
      conform(out, audioOnly ? p.fps : fps);
      out.aspect = aspect;
      out.width = width;
      out.height = height;
      if (
        aspect === "custom" &&
        ![width, height].every(
          (n) => Number.isInteger(n) && n >= 2 && n <= 8192,
        )
      )
        throw Error("Use a width and height between 2 and 8192");
      const path = await ipc<string | null>("choose_export", {
        name: p.name,
        format: format === "hevc" ? "mp4" : format,
      });
      if (!path) return;
      if (!useUI.getState().legacy) {
        if (useUI.getState().renderPct >= 0)
          throw Error("An export is already running");
        await flush();
        const stop = await window.__TAURI__.event.listen<number>(
          "render-progress",
          (e) => ui({ renderPct: e.payload }),
        );
        ui({
          renderPct: 0,
          renderFormat:
            (size === 2160 ? "4K" : (size || dimensions(out)[1]) + "p") +
            " " +
            (format === "hevc" ? "HEVC" : format.toUpperCase()),
        });
        close();
        void ipc("export_project", {
          project: renderProject(out),
          path,
          height: size,
          captions: cap,
          normalize,
          portable,
          hevc: format === "hevc",
          quality,
          ...(portable && quality === "Custom" ? { crf, kbps } : {}),
        })
          .then(() => ui({ status: "Exported " + path }))
          .catch((e) => ui({ status: String(e) }))
          .finally(() => {
            stop();
            ui({ renderPct: -1 });
          });
        return;
      }
      P(0);
      ui({ busy: "Exporting sequence…", playing: false });
      await flush();
      await ipc("export_project", {
        project: playable(out),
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
            <option value={0}>Project resolution</option>
            <option value={1080}>1080p</option>
            <option value={2160}>4K UHD</option>
          </select>
        </label>
        {rangeIn >= 0 && rangeOut > rangeIn && (
          <label>
            <input
              type="checkbox"
              checked={useRange}
              onChange={(e) => Range(e.target.checked)}
            />
            Export I/O range ({rangeOut - rangeIn} frames)
          </label>
        )}
        <label>
          Canvas
          <select
            value={aspect}
            onChange={(e) => Aspect(e.target.value as Project["aspect"])}
          >
            {["16:9", "9:16", "1:1", "4:3", "custom"].map((a) => (
              <option key={a} value={a}>
                {a === "custom" ? "Custom resolution" : a}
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
                min="2"
                max="8192"
                value={height || ""}
                onChange={(e) => H(e.target.valueAsNumber)}
              />
            </label>
          </>
        )}
        <label>
          Export FPS
          <input
            type="number"
            min="1"
            max="240"
            step="any"
            list="mortar-frame-rates"
            value={fps || ""}
            onChange={(e) => Fps(e.target.valueAsNumber)}
          />
        </label>
        {rateList}
        <label>
          Format
          <select value={format} onChange={(e) => F(e.target.value)}>
            <option value="mp4">MP4 / H.264</option>
            {!useUI.getState().legacy && (
              <>
                <option value="hevc">MP4 / HEVC Main 10 (hardware)</option>
                <option value="wav">WAV / 24-bit PCM</option>
                <option value="flac">FLAC / 24-bit</option>
                <option value="aac">AAC / ADTS</option>
              </>
            )}
            <option value="webm">
              {useUI.getState().legacy ? "WebM / VP9" : "WebM / VP8 + Opus"}
            </option>
          </select>
        </label>
        {audioOnly && (
          <label>
            Audio source
            <select value={stem} onChange={(e) => Stem(e.target.value)}>
              <option value="">Master mix</option>
              {p.tracks
                .filter((t) => t.kind === "audio")
                .map((t, i) => (
                  <option key={t.id} value={t.id}>
                    A{i + 1} · {t.clips[0]?.name ?? "Empty"}
                  </option>
                ))}
            </select>
          </label>
        )}
        {!useUI.getState().legacy && format === "mp4" && (
          <label className="check">
            <input
              type="checkbox"
              checked={portable}
              onChange={(e) => SetPortable(e.target.checked)}
            />
            Mortar software encoder
          </label>
        )}
        {portable && format === "mp4" && !useUI.getState().legacy && (
          <label>
            Quality
            <select
              value={quality}
              onChange={(e) => SetQuality(e.target.value)}
            >
              {["Draft", "Balanced", "High", "Archival", "Custom"].map((q) => (
                <option key={q}>{q}</option>
              ))}
            </select>
          </label>
        )}
        {portable && format === "mp4" && quality === "Custom" && (
          <>
            <label>
              CRF (14 to 36)
              <input
                type="number"
                min={14}
                max={36}
                value={crf}
                onChange={(e) => Crf(+e.target.value)}
              />
            </label>
            <label>
              Target kbps (0 for CRF)
              <input
                type="number"
                min={0}
                max={200000}
                value={kbps}
                onChange={(e) => Kbps(+e.target.value)}
              />
            </label>
          </>
        )}
        {!audioOnly && (
          <label className="check">
            <input
              type="checkbox"
              checked={cap}
              onChange={(e) => C(e.target.checked)}
            />
            Burn captions
          </label>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={normalize}
            onChange={(e) => N(e.target.checked)}
          />
          Normalize audio to -16 LUFS (limit -1 dBTP)
        </label>
      </fieldset>
      <details>
        <summary>Timeline and subtitle files</summary>
        {["fcpxml", "edl", "otio", "srt", "vtt"].map((format) => (
          <button
            type="button"
            key={format}
            disabled={busy}
            onClick={() =>
              void ipc<boolean>("interchange_file", { project: p, format })
                .then((done) => {
                  if (done) close();
                })
                .catch((e) => E(String(e)))
            }
          >
            {format.toUpperCase()}
          </button>
        ))}
      </details>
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
export default function Studio() {
  const p = useProject((s) => s.project),
    s = useUI(
      useShallow(
        ({
          busy,
          fileBusy,
          fileDirty,
          filePath,
          legacy,
          loaded,
          nest,
          renderFormat,
          renderPct,
          setup,
          setupMessage,
          status,
          workspace,
        }) => ({
          busy,
          fileBusy,
          fileDirty,
          filePath,
          legacy,
          loaded,
          nest,
          renderFormat,
          renderPct,
          setup,
          setupMessage,
          status,
          workspace,
        }),
      ),
    ),
    [modal, M] = useState(""),
    [selection, Selection] = useState<Project | null>(null),
    [theme, H] = useState(document.documentElement.dataset.theme || "dark"),
    started = useRef(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        void ipc("editor_fullscreen", { enabled: null }).catch(error);
      }
    };
    const screen = () =>
      void ipc("editor_fullscreen", {
        enabled: !!document.fullscreenElement,
      }).catch(error);
    window.addEventListener("keydown", key);
    document.addEventListener("fullscreenchange", screen);
    return () => {
      window.removeEventListener("keydown", key);
      document.removeEventListener("fullscreenchange", screen);
    };
  }, []);
  const activity =
    s.renderPct >= 0
      ? "Exporting " +
        s.renderFormat +
        " · " +
        Math.round(s.renderPct * 100) +
        "%"
      : s.workspace === "Color"
        ? "Color Grading · Scopes"
        : s.workspace === "Audio"
          ? "Audio Mixing"
          : s.workspace + " · " + dimensions(p)[1] + "p " + p.fps + "fps";
  useEffect(() => {
    if (!s.loaded) return;
    const send = () =>
      void ipc("presence", { name: p.name, state: activity }).catch(() => {});
    send();
    window.addEventListener("presence-settings", send);
    return () => window.removeEventListener("presence-settings", send);
  }, [p.name, activity, s.loaded]);
  useEffect(() => {
    const mode = p.proxyMode;
    if (s.legacy || !s.loaded || !mode || mode === "auto" || mode === "off")
      return;
    let active = true;
    void (async () => {
      for (const a of p.assets.filter((a) => a.kind === "video")) {
        if (!active) return;
        try {
          ui({ status: "Preparing " + mode + " resolution proxy · " + a.name });
          await ipc("build_proxy", { id: a.id, mode, fps: p.fps });
          if (active)
            ui((s) => ({
              proxyRevision: s.proxyRevision + 1,
              status: "Proxy ready · " + a.name,
            }));
        } catch (e) {
          if (active) error(e);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [p.proxyMode, p.assets, p.fps, s.loaded, s.legacy]);
  useEffect(() => {
    const webmListener = window.__TAURI__.event.listen<
      [number, number, number]
    >("webm-start", (e) => {
      void webm(e.payload);
    });
    const listener = (e: Event) => {
      Selection((e as CustomEvent).detail);
      M("export");
    };
    window.addEventListener("export-selection", listener);
    return () => {
      window.removeEventListener("export-selection", listener);
      void webmListener.then((f) => f());
    };
  }, []);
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
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "light" ? "#eceae6" : "#191a1c");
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
    const off = window.__TAURI__.event.listen<string>(
      "media-setup-progress",
      (e) => {
        if (useUI.getState().setup === "working")
          ui({ setupMessage: e.payload });
      },
    );
    return () => {
      void off.then((f) => f());
    };
  }, []);
  useEffect(() => {
    let jog = false,
      transportPending = false;
    const handle = (e: KeyboardEvent) => {
      const shortcut = e.key.toLowerCase();
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        (shortcut === "s" || shortcut === "o")
      ) {
        e.preventDefault();
        if (
          !e.repeat &&
          s.loaded &&
          !modal &&
          !document.querySelector("dialog[open]")
        )
          void documentAction(
            shortcut === "o" ? "open" : e.shiftKey ? "as" : "save",
          ).catch(error);
        return;
      }
      if (
        !s.loaded ||
        modal ||
        document.querySelector("dialog[open]") ||
        (e.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true],.words11",
        )
      )
        return;
      const key = e.key.toLowerCase(),
        st = useUI.getState();
      if (
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        (key === "q" || key === "w")
      ) {
        const project = useProject.getState().project;
        const hit =
          trimTarget(project, st.selected)?.c ??
          project.tracks
            .filter((t) => !t.locked && t.kind === "visual")
            .flatMap((t) => t.clips)
            .find((c) => st.frame > c.start && st.frame < c.start + c.duration);
        if (
          hit &&
          st.frame > hit.start &&
          st.frame < hit.start + hit.duration
        ) {
          e.preventDefault();
          void proTrim(
            "ripple",
            hit.id,
            key === "q" ? "in" : "out",
            st.frame - hit.start - (key === "q" ? 0 : hit.duration),
          );
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === "y") {
        e.preventDefault();
        historyStep("redo");
        return;
      }
      if ((e.metaKey || e.ctrlKey) && key === "z") {
        e.preventDefault();
        historyStep(e.shiftKey ? "redo" : "undo");
        return;
      }
      if (!e.altKey && clipShortcut(e)) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (st.source && ["i", "o"].includes(key)) return;
      switch (key) {
        case "i":
          ui({
            rangeIn: st.frame,
            ...(st.rangeOut <= st.frame
              ? { rangeOut: -1, loopRange: false }
              : {}),
          });
          break;
        case "o":
          ui({
            rangeOut: st.frame + 1,
            ...(st.frame < st.rangeIn ? { rangeIn: 0 } : {}),
          });
          break;
        case "b":
          ui({ tool: "roll" });
          break;
        case "u":
          ui({ tool: "slide" });
          break;
        case "y":
          ui({ tool: "slip" });
          break;
        case "z":
          if (e.shiftKey) {
            e.preventDefault();
            window.dispatchEvent(new Event("fit-sequence"));
          }
          break;
        case "arrowup":
        case "arrowdown": {
          e.preventDefault();
          const edges = useProject
            .getState()
            .project.tracks.flatMap((t) =>
              t.clips.flatMap((c) => [c.start, c.start + c.duration]),
            )
            .sort((a, b) => a - b);
          const n =
            key === "arrowup"
              ? edges.filter((f) => f < st.frame).at(-1)
              : edges.find((f) => f > st.frame);
          if (n != null) {
            ui({ playing: false });
            seek(n);
          }
          break;
        }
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
          if (!e.repeat) transportPending = true;
          break;
        case "j":
        case "l": {
          const way = key === "j" ? -1 : 1;
          if (jog) {
            ui({ playing: false });
            seek(st.frame + way);
          } else if (!e.repeat)
            void play(
              st.playing && Math.sign(st.shuttle) === way
                ? way * Math.min(8, 2 * Math.abs(st.shuttle))
                : way,
            );
          break;
        }
        case "k":
          jog = true;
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
          seek(
            st.frame + (key === "arrowright" ? 1 : -1) * (e.shiftKey ? 10 : 1),
          );
          break;
        case "escape":
          ui({ marker: "", join: "", selected: "", tool: "move" });
          break;
        case "r":
          ui({ tool: "stretch" });
          break;
        case "n":
          ui({ snap: !st.snap });
          break;
      }
    };
    window.addEventListener("keydown", handle);
    const release = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k") jog = false;
      if (e.code === "Space" && transportPending) {
        transportPending = false;
        if (!e.altKey && !document.querySelector("dialog[open]")) toggle();
      }
    };
    const cancelTransport = () => {
      transportPending = false;
    };
    const reset = () => {
      jog = false;
      cancelTransport();
    };
    window.addEventListener("mortar-pan", cancelTransport);
    window.addEventListener("keyup", release);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", handle);
      window.removeEventListener("mortar-pan", cancelTransport);
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", reset);
    };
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
        <UpdateBanner name={p.name} />
        {s.renderPct >= 0 && (
          <button
            aria-label="Cancel export"
            onClick={() => void ipc("cancel_export")}
          >
            Export {Math.floor(s.renderPct * 100)}% · Cancel
          </button>
        )}
        {s.nest ? (
          <b>{s.nest}</b>
        ) : (
          <ProjectButton name={p.name} open={() => M("sequence")} />
        )}
        <button
          className="save9"
          aria-label="Save project"
          disabled={s.fileBusy}
          data-dirty={s.fileDirty}
          title={
            "Save (Ctrl+S) · " +
            (s.filePath || "Choose a .mortar file") +
            (s.fileDirty ? " · Unsaved changes" : "")
          }
          onClick={() => void documentAction("save").catch(error)}
        >
          <Save size={15} />
          <span>Save</span>
        </button>
        <WorkspaceButtons
          settings={() => M("keys")}
          exportMovie={() => {
            if (s.renderPct < 0) {
              Selection(null);
              M("export");
            }
          }}
        />
        <button
          aria-label="Toggle theme"
          onClick={() => H(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? <Moon /> : <Sun />}
        </button>
        <button
          onClick={() => M("share")}
          title="Share for Review"
          aria-label="Share for Review"
        >
          Review
        </button>
        <button aria-label="Settings" onClick={() => M("keys")}>
          <Settings2 />
        </button>
        <button
          className="primary export11"
          onClick={() => {
            if (useUI.getState().renderPct >= 0) return;
            Selection(null);
            M("export");
          }}
        >
          <Download />
          Export
        </button>
      </header>
      <Deck bin={<Library />} settings={() => M("keys")} />
      <Splitter side="h" />
      <Timeline />
      <ClipMenu />
      {s.setup && (
        <div className="setup-notice" role="status">
          <span>{s.setupMessage}</span>
          {s.setup === "failed" && (
            <button onClick={() => void loadExample()}>Retry</button>
          )}
          {s.setup === "relink" ? (
            <button onClick={() => void reconnectMedia().catch(error)}>
              Relink media
            </button>
          ) : (
            <button onClick={() => void skipExample().catch(error)}>
              Skip example / Open blank project
            </button>
          )}
        </div>
      )}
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
      {modal === "sequence" && <Projects close={() => M("")} />}
      {modal === "share" && <Share close={() => M("")} />}
      {modal === "export" && <Export p={selection || p} close={() => M("")} />}
    </main>
  );
}
