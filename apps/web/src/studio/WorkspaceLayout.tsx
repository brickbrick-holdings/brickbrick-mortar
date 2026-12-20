import { useState, useEffect, useRef, type ReactNode } from "react";
import {
  PanelLeft,
  PanelRight,
  Columns2,
  Command,
  RotateCcw,
  Search,
} from "lucide-react";
import {
  ui,
  documentAction,
  error,
  useUI,
  useProject,
  beginTransaction,
  commitTransaction,
} from "./session";
import { Inspector } from "./Inspector";
import { Monitor } from "./Monitor";
import { Source } from "./Source";
import { Assistant } from "./Assistant";
import { Mixer } from "./Mixer";
import { Scopes } from "./Scopes";
const presets = {
  Edit: [292, 332, 0.42],
  Color: [242, 372, 0.3],
  Audio: [240, 330, 0.38],
  Compact: [220, 290, 0.48],
};
type Mode = keyof typeof presets;
const key = "mortar-workspace-v9";
const read = (mode: Mode) => {
  const def = presets[mode];
  try {
    const v = JSON.parse(localStorage.getItem(key + mode) || "{}");
    return {
      l: Number(v.l) || def[0],
      r: Number(v.r) || def[1],
      h: Number(v.h) || def[2],
      leftHidden: v.leftHidden ?? mode === "Audio",
      rightHidden: v.rightHidden ?? mode === "Compact",
      dock: v.dock ?? (mode === "Color" ? "Inspector" : "Assistant"),
      dual: !!v.dual,
    };
  } catch {
    return {
      l: def[0],
      r: def[1],
      h: def[2],
      leftHidden: false,
      rightHidden: false,
      dock: "Assistant",
      dual: false,
    };
  }
};
function choose(mode: Mode) {
  const { l, r, h, ...rest } = read(mode);
  localStorage.setItem(key, mode);
  ui({ ...rest, workspace: mode });
  layout(l, r, h);
}
function layout(l: number, r: number, h: number) {
  const style = document.documentElement.style;
  style.setProperty("--user-left", l + "px");
  style.setProperty("--user-right", r + "px");
  style.setProperty("--timeline-height", Math.round(innerHeight * h) + "px");
}
function update(delta: Parameters<typeof ui>[0] & object) {
  const mode = useUI.getState().workspace as Mode;
  localStorage.setItem(key + mode, JSON.stringify({ ...read(mode), ...delta }));
  ui(delta);
}
export function WorkspaceButtons({
  settings,
  exportMovie,
}: {
  settings: () => void;
  exportMovie: () => void;
}) {
  const workspace = useUI((s) => s.workspace),
    leftHidden = useUI((s) => s.leftHidden),
    rightHidden = useUI((s) => s.rightHidden),
    dualMode = useUI((s) => s.dual),
    [find, setFind] = useState(""),
    [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const saved = localStorage.getItem(key);
    choose((saved && Object.hasOwn(presets, saved) ? saved : "Edit") as Mode);
    const keyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setFind("");
        setOpen(true);
      }
    };
    let owned = false;
    const start = (e: PointerEvent) => {
      if (
        (e.target as Element)?.closest?.(
          "input[type=range],.wheel8,.graph8 svg,.scrub9,.pan9",
        )
      ) {
        owned = true;
        beginTransaction();
      }
    };
    const finish = () => {
        if (owned) {
          owned = false;
          commitTransaction();
        }
      },
      abort = () => {
        if (owned) {
          owned = false;
          commitTransaction(true);
        }
      };
    const resize = () => {
      const { l, r, h } = read(useUI.getState().workspace as Mode);
      layout(l, r, h);
    };
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("resize", resize);
    window.addEventListener("pointerdown", start, true);
    window.addEventListener("pointerup", finish);
    window.addEventListener("blur", finish);
    window.addEventListener("pointercancel", abort);
    return () => {
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointerdown", start, true);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("blur", finish);
      window.removeEventListener("pointercancel", abort);
    };
  }, []);
  useEffect(() => {
    if (open) ref.current?.showModal();
  }, [open]);
  const toggleLeft = () => update({ leftHidden: !leftHidden });
  const toggleRight = () => update({ rightHidden: !rightHidden });
  const toggleDual = () => update({ dual: !dualMode });
  const acts: [string, () => void][] = [
    ["Save", () => void documentAction("save").catch(error)],
    ["Save As .mortar", () => void documentAction("as").catch(error)],
    ["Open .mortar", () => void documentAction("open").catch(error)],
    ["Settings", settings],
    ["Export sequence", exportMovie],
    ["Toggle media bin", toggleLeft],
    ["Show assistant", () => update({ dock: "Assistant", rightHidden: false })],
    ["Show inspector", () => update({ dock: "Inspector", rightHidden: false })],
    [
      "Reset workspace",
      () => {
        localStorage.removeItem(key + workspace);
        choose(workspace as Mode);
      },
    ],
    ...(Object.keys(presets) as Mode[]).map(
      (m) => [m + " workspace", () => choose(m)] as [string, () => void],
    ),
  ];
  const visible = acts.filter(([a]) =>
    a.toLowerCase().includes(find.toLowerCase()),
  );
  const run = (f: () => void) => {
    setOpen(false);
    f();
  };
  return (
    <>
      <div className="modes9" aria-label="Workspace">
        {(Object.keys(presets) as Mode[]).map((m) => (
          <button
            key={m}
            aria-label={m + " workspace"}
            onClick={() => choose(m)}
            aria-pressed={workspace === m}
          >
            {m}
          </button>
        ))}
      </div>
      <div className="docks9">
        <button
          aria-label="Toggle media bin"
          aria-pressed={!leftHidden}
          onClick={toggleLeft}
        >
          <PanelLeft />
        </button>
        <button
          aria-label="Dual monitor"
          title="Show Source and Program together"
          aria-pressed={dualMode}
          onClick={toggleDual}
        >
          <Columns2 />
        </button>
        <button
          aria-label="Toggle right dock"
          aria-pressed={!rightHidden}
          onClick={toggleRight}
        >
          <PanelRight />
        </button>
        <button
          aria-label="Command palette"
          title="Command palette (Ctrl+K)"
          onClick={() => {
            setFind("");
            setOpen(true);
          }}
        >
          <Command />
        </button>
      </div>
      {open && (
        <dialog
          className="modal3 command9"
          ref={ref}
          onCancel={() => setOpen(false)}
        >
          <header>
            <Search />
            <input
              aria-label="Find a command"
              autoFocus
              placeholder="Find a command"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && visible.length) run(visible[0][1]);
              }}
            />
          </header>
          {visible.map(([label, f]) => (
            <button key={label} onClick={() => run(f)}>
              {label.includes("Reset") && <RotateCcw />}
              {label}
            </button>
          ))}
        </dialog>
      )}
    </>
  );
}
export function Splitter({ side }: { side: "l" | "r" | "h" }) {
  const mode = useUI((s) => s.workspace) as Mode,
    idx = side === "l" ? 0 : side === "r" ? 1 : 2;
  const limits = () =>
    side === "l"
      ? [220, 460]
      : side === "r"
        ? [280, 480]
        : [170, innerHeight - 235];
  const [min, max] = limits();
  function set(el: HTMLElement, v: number) {
    const pos = Math.max(min, Math.min(max, v)),
      cfg = read(mode);
    const k = side === "h" ? pos / innerHeight : pos;
    cfg[side] = k;
    localStorage.setItem(key + mode, JSON.stringify(cfg));
    layout(cfg.l, cfg.r, cfg.h);
    el.setAttribute("aria-valuenow", String(Math.round(pos)));
  }
  const value = read(mode)[side] * (side === "h" ? innerHeight : 1);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={"Resize " + ["media bin", "right dock", "timeline"][idx]}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-orientation={idx === 2 ? "horizontal" : "vertical"}
      className={idx === 2 ? "timeline-splitter" : "split9"}
      onDoubleClick={(e) =>
        set(
          e.currentTarget,
          presets[mode][idx] * (side === "h" ? innerHeight : 1),
        )
      }
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          set(
            e.currentTarget,
            side === "l"
              ? e.clientX
              : side === "r"
                ? innerWidth - e.clientX
                : innerHeight - e.clientY,
          );
      }}
      onKeyDown={(e) => {
        if (e.key.startsWith("Arrow")) {
          e.stopPropagation();
          e.preventDefault();
          set(
            e.currentTarget,
            Number(e.currentTarget.getAttribute("aria-valuenow")) +
              (["ArrowRight", "ArrowDown"].includes(e.key) ? 12 : -12) *
                (side === "l" ? 1 : -1),
          );
        }
      }}
    />
  );
}
export function Deck({
  bin,
  settings,
}: {
  bin: ReactNode;
  settings: () => void;
}) {
  const workspace = useUI((s) => s.workspace),
    leftHidden = useUI((s) => s.leftHidden),
    rightHidden = useUI((s) => s.rightHidden),
    dualMode = useUI((s) => s.dual),
    dock = useUI((s) => s.dock),
    source = useUI((s) => s.source),
    asset = useProject((x) => x.project.assets.find((a) => a.id === source)),
    [win, W] = useState(innerWidth);
  useEffect(() => {
    const f = () => W(innerWidth);
    window.addEventListener("resize", f);
    return () => window.removeEventListener("resize", f);
  }, []);
  const left =
      !leftHidden && !(!rightHidden && win < 940 && dock === "Inspector"),
    right = !rightHidden && (!left || win >= 940),
    both = win >= 1600 && dock === "Both";
  const dual = dualMode && !!asset && win >= 1150;
  return (
    <div
      className="upper3"
      data-mode={workspace}
      style={{
        gridTemplateColumns:
          (left ? "min(var(--user-left,292px),30vw) 5px " : "") +
          "minmax(0,1fr)" +
          (right ? " 5px min(var(--user-right,332px),34vw)" : ""),
      }}
    >
      {left && (
        <>
          {bin}
          <Splitter side="l" />
        </>
      )}
      <section className="center9">
        <div className="monitors9">
          {asset && <Source key={asset.id} a={asset} />}{" "}
          {(!asset || dual) && <Monitor />}
        </div>
        {workspace === "Color" && <Scopes />}
        {workspace === "Audio" && <Mixer />}
      </section>
      {right && <Splitter side="r" />}
      <section hidden={!right} className={"dock9" + (both ? " stacked9" : "")}>
        <nav aria-label="Editing panels">
          {(win >= 1600
            ? ["Inspector", "Assistant", "Both"]
            : ["Inspector", "Assistant"]
          ).map((v) => (
            <button
              key={v}
              aria-pressed={
                v === dock || (!both && dock === "Both" && v === "Inspector")
              }
              onClick={() => update({ dock: v })}
            >
              {v}
            </button>
          ))}
        </nav>
        <div className="library-body properties9" hidden={dock === "Assistant"}>
          <Inspector key={workspace} />
        </div>
        <div className="agent9" hidden={dock !== "Assistant" && !both}>
          <Assistant settings={settings} />
        </div>
      </section>
    </div>
  );
}
