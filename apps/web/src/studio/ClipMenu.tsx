import { Labels } from "./BinTools";
import { closeGaps } from "./edits";
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import {
  attributes,
  clone,
  compound,
  extractAudio,
  fragment,
  linkClips,
  paste,
  removeClips,
  type Fragment,
  type Group,
} from "./edits";
import { locate, track, split, type Clip, type Asset } from "./model";
import { edit, error, selectedIds, ui, useProject, useUI } from "./session";
import { analyze, applyAutomation, type RhythmRequest } from "./rhythm";
import { ipc } from "./session";
async function rhythmAction(req: RhythmRequest) {
  const p = useProject.getState().project,
    s = useUI.getState();
  try {
    ui({ busy: "Analyzing timeline audio locally…" });
    const a = await analyze(p, req, s.selected, ipc, s.frame);
    if (useProject.getState().project !== p)
      throw Error("The timeline changed. Run the action again.");
    if (edit((d) => applyAutomation(d, a))) ui({ status: a.label });
  } catch (e) {
    error(e);
  } finally {
    ui({ busy: "" });
  }
}
import { markHere, removeSelected } from "./Timeline";
let copied: { fragment: Fragment; assets: Asset[]; fps: number } | undefined;
let copiedAttributes: Clip | undefined;
function select(ids: string[]) {
  ui({ selected: ids[0] || "", multi: ids, marker: "", join: "" });
}
function perform(action: string) {
  const p = useProject.getState().project,
    s = useUI.getState(),
    ids = selectedIds(),
    first = locate(p, s.selected);
  try {
    if (action === "paste" && copied) {
      const data = copied;
      if (p.fps !== data.fps)
        throw Error("Match the destination project frame rate before pasting");
      edit((d) => {
        for (const a of data.assets)
          if (!d.assets.some((x) => x.id === a.id)) d.assets.push(clone(a));
        select(paste(d, data.fragment, s.frame));
      });
      return;
    }
    if (action === "all") {
      select(p.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      return;
    }
    if (!first) return;
    switch (action) {
      case "closeGaps":
        edit((d) => closeGaps(d, ids.length > 1 ? ids : [], first.t.id));
        break;
      case "copy":
      case "cut": {
        const f = fragment(p, ids);
        copied = { fragment: f, assets: p.assets, fps: p.fps };
        if (action === "cut" && edit((d) => removeClips(d, ids, s.ripple)))
          select([]);
        break;
      }
      case "duplicate": {
        const f = fragment(p, ids);
        edit((d) => select(paste(d, f, f.start + f.duration)));
        break;
      }
      case "attributes":
        copiedAttributes = clone(first.c);
        break;
      case "split":
        edit((d) => {
          const seen = new Set<string>();
          for (const id of ids) {
            const h = locate(d, id);
            if (
              !h ||
              seen.has(h.c.link || id) ||
              s.frame <= h.c.start ||
              s.frame >= h.c.start + h.c.duration
            )
              continue;
            seen.add(h.c.link || id);
            split(d, id, s.frame);
          }
        });
        break;
      case "delete":
        removeSelected();
        break;
      case "ripple":
        if (edit((d) => removeClips(d, ids, true))) select([]);
        break;
      case "link":
        edit((d) => linkClips(d, ids));
        break;
      case "extract":
        edit((d) => extractAudio(d, first.c.id));
        break;
      case "disable":
        edit((d) => {
          const groups = new Set(
            ids.map((id) => locate(d, id)?.c.link).filter(Boolean),
          );
          for (const t of d.tracks)
            for (const c of t.clips)
              if (ids.includes(c.id) || (c.link && groups.has(c.link))) {
                if (t.locked) throw Error("Unlock the track first");
                c.disabled = !first.c.disabled;
              }
        });
        break;
      case "compound":
        edit((d) => select([compound(d, ids)]));
        break;
      case "marker":
        markHere();
        break;
      case "export": {
        const f = fragment(p, ids);
        for (const kind of ["audio", "visual"] as const)
          if (!f.tracks.some((t) => t.kind === kind))
            f.tracks.push(track(kind));
        window.dispatchEvent(
          new CustomEvent("export-selection", {
            detail: {
              ...p,
              name: p.name + " selection",
              tracks: f.tracks,
              transitions: f.transitions,
              markers: [],
            },
          }),
        );
        break;
      }
    }
  } catch (e) {
    error(e);
  }
}
export function clipShortcut(e: KeyboardEvent) {
  const key = e.key.toLowerCase();
  const action =
    e.ctrlKey || e.metaKey
      ? (
          {
            a: "all",
            c: "copy",
            x: "cut",
            v: "paste",
            d: "duplicate",
            l: "link",
          } as Record<string, string>
        )[key]
      : e.shiftKey && key === "e"
        ? "disable"
        : e.shiftKey && key === "delete"
          ? "ripple"
          : key === "s"
            ? "split"
            : undefined;
  if (action) {
    e.preventDefault();
    perform(action);
    return true;
  }
  return false;
}
const labels: Record<Group, string> = {
  transform: "Transform",
  effects: "Effects",
  color: "Color",
  audio: "Audio",
  speed: "Speed and direction",
};
export function ClipMenu() {
  const p = useProject((s) => s.project),
    s = useUI(),
    hit = locate(p, s.selected);
  const [pos, setPos] = useState<{
      x: number;
      y: number;
      track?: string;
    } | null>(null),
    [dialogue, chooseDialogue] = useState(false),
    [picking, pick] = useState(false),
    [groups, setGroups] = useState<Group[]>([
      "transform",
      "color",
      "audio",
      "effects",
    ]);
  const menu = useRef<HTMLDivElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const open = (e: Event) => setPos((e as CustomEvent).detail);
    const outside = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) setPos(null);
    };
    const esc = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.altKey &&
        /^[cv]$/i.test(e.key) &&
        !document.querySelector("dialog[open]") &&
        !(e.target as HTMLElement)?.closest(
          "input,select,textarea,[contenteditable=true]",
        )
      ) {
        e.preventDefault();
        if (e.key.toLowerCase() === "c") perform("attributes");
        else if (copiedAttributes && selectedIds().length) pick(true);
        else
          ui({ status: "Copy attributes and select destination clips first." });
      }
      if (e.key === "Escape") setPos(null);
    };
    window.addEventListener("clip-menu", open);
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("clip-menu", open);
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, []);
  useEffect(() => {
    if (picking || dialogue) dialog.current?.showModal();
  }, [picking, dialogue]);
  useLayoutEffect(() => {
    const el = menu.current;
    if (pos && el) {
      el.style.left =
        Math.max(4, Math.min(pos.x, innerWidth - el.offsetWidth - 4)) + "px";
      el.style.top =
        Math.max(4, Math.min(pos.y, innerHeight - el.offsetHeight - 4)) + "px";
      el.querySelector("button")?.focus();
    }
  }, [pos]);
  if (dialogue && hit)
    return (
      <dialog
        className="modal3"
        ref={dialog}
        onCancel={() => chooseDialogue(false)}
      >
        <h2>Duck under dialogue</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const id = new FormData(e.currentTarget).get("dialogue") as string;
            chooseDialogue(false);
            void rhythmAction({ op: "auto_duck_audio", dialogueTrackId: id });
          }}
        >
          <label>
            Dialogue track
            <select name="dialogue" required>
              {p.tracks
                .filter((t) => t.kind === "audio")
                .map(
                  (t, i) =>
                    t.id !== hit.t.id &&
                    !t.muted &&
                    t.clips.some(
                      (a) =>
                        !a.disabled &&
                        a.start < hit.c.start + hit.c.duration &&
                        a.start + a.duration > hit.c.start,
                    ) && (
                      <option value={t.id} key={t.id}>
                        A{i + 1} · {t.clips.map((c) => c.name).join(", ")}
                      </option>
                    ),
                )}
            </select>
          </label>
          <footer>
            <button type="button" onClick={() => chooseDialogue(false)}>
              Cancel
            </button>
            <button className="primary">Apply ducking</button>
          </footer>
        </form>
      </dialog>
    );
  if (picking && hit)
    return (
      <dialog ref={dialog} className="modal3" onCancel={() => pick(false)}>
        <h2>Paste attributes</h2>
        {(Object.keys(labels) as Group[]).map((group) => (
          <label className="check" key={group}>
            <input
              type="checkbox"
              checked={groups.includes(group)}
              onChange={(e) =>
                setGroups(
                  e.target.checked
                    ? [...groups, group]
                    : groups.filter((x) => x !== group),
                )
              }
            />
            {labels[group]}
          </label>
        ))}
        <footer>
          <button onClick={() => pick(false)}>Cancel</button>
          <button
            className="primary"
            disabled={!groups.length}
            onClick={() => {
              if (
                copiedAttributes &&
                edit((d) =>
                  attributes(d, copiedAttributes!, selectedIds(), groups),
                )
              )
                pick(false);
            }}
          >
            Apply attributes
          </button>
        </footer>
      </dialog>
    );
  if (pos?.track) {
    const track = p.tracks.find((t) => t.id === pos.track);
    return (
      <div
        className="clip-menu"
        role="menu"
        ref={menu}
        style={{ left: pos.x, top: pos.y }}
      >
        <button
          role="menuitem"
          disabled={!track || track.locked}
          onClick={() => {
            if (track) edit((d) => closeGaps(d, [], track.id));
            setPos(null);
          }}
        >
          Close gaps on track
        </button>
      </div>
    );
  }
  if (!pos || !hit) return null;
  const selection = selectedIds();
  const unlink = selection.some((id) => locate(p, id)?.c.link);
  const button = (id: string, label: string, hint = "", disabled = false) => (
    <button
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        setPos(null);
        if (id === "picker") pick(true);
        else if (id === "auto_duck_audio") {
          const tracks = p.tracks.filter(
            (t) =>
              t.kind === "audio" &&
              t.id !== hit.t.id &&
              !t.muted &&
              t.clips.some(
                (c) =>
                  !c.disabled &&
                  c.start < hit.c.start + hit.c.duration &&
                  c.start + c.duration > hit.c.start,
              ),
          );
          if (tracks.length > 1) chooseDialogue(true);
          else void rhythmAction({ op: "auto_duck_audio" });
        } else if (
          id === "detect_beats" ||
          id === "add_camera_shake" ||
          id === "beat_pulse"
        )
          void rhythmAction({ op: id });
        else perform(id);
      }}
    >
      {label}
      <kbd>
        {/Mac|iPhone|iPad/.test(navigator.platform)
          ? hint.replace("Ctrl", "Cmd")
          : hint}
      </kbd>
    </button>
  );
  return (
    <div
      className="clip-menu"
      role="menu"
      ref={menu}
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={(e) => {
        if (["ArrowDown", "ArrowUp"].includes(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          const rows = Array.from(
            menu.current!.querySelectorAll<HTMLButtonElement>("button:enabled"),
          ).filter((b) => b.getClientRects().length);
          rows[
            (rows.indexOf(document.activeElement as HTMLButtonElement) +
              (e.key === "ArrowDown" ? 1 : -1) +
              rows.length) %
              rows.length
          ]?.focus();
        }
      }}
    >
      {button("closeGaps", "Close gaps", "", hit.t.locked)}
      {hit.t.kind === "audio" ? (
        <>
          {button("detect_beats", "Detect Beats", "", hit.t.locked)}
          {button(
            "auto_duck_audio",
            "Auto-Duck Under Dialogue",
            "",
            hit.t.locked,
          )}
        </>
      ) : (
        <>
          {button(
            "add_camera_shake",
            "Screen Shake on Beats",
            "",
            hit.t.locked,
          )}
          {button("beat_pulse", "Beat Pulse", "", hit.t.locked)}
        </>
      )}
      <hr />
      <Labels
        choose={(n) => {
          edit((d) => {
            for (const id of selection) {
              const h = locate(d, id);
              if (h && !h.t.locked) h.c.labelColor = n;
            }
          });
          setPos(null);
        }}
      />
      <details open className="group10">
        <summary>Edit</summary>
        {button("copy", "Copy", "Ctrl+C")}
        {button("cut", "Cut", "Ctrl+X")}
        {button("paste", "Paste", "Ctrl+V", !copied)}
        {button("duplicate", "Duplicate", "Ctrl+D")}
      </details>
      <hr />
      <details className="group10">
        <summary>Attributes</summary>
        {button("attributes", "Copy attributes", "Ctrl+Alt+C")}
        {button(
          "picker",
          "Paste attributes...",
          "Ctrl+Alt+V",
          !copiedAttributes,
        )}
      </details>
      <hr />
      {button(
        "split",
        "Split at playhead",
        "S",
        !selectedIds().some((id) => {
          const c = locate(p, id)?.c;
          return c && s.frame > c.start && s.frame < c.start + c.duration;
        }),
      )}
      {button("delete", "Delete", "Del")}
      {button("ripple", "Ripple delete", "Shift+Del")}
      <hr />
      {button(
        "link",
        unlink ? "Unlink audio and video" : "Link selected",
        "Ctrl+L",
        !unlink && selection.length !== 2,
      )}
      {button(
        "extract",
        "Extract audio",
        "",
        hit.t.kind !== "visual" ||
          !p.assets.find((a) => a.id === hit.c.assetId)?.hasAudio,
      )}
      {button(
        "disable",
        hit.c.disabled ? "Enable clip" : "Disable clip",
        "Shift+E",
      )}
      {button("compound", "Create compound clip")}
      {button("marker", "Add clip marker", "M")}
      <hr />
      {button("export", "Export selected clips")}
    </div>
  );
}
