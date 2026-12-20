import { useMemo, useState } from "react";
import { FileDown, Trash2 } from "lucide-react";
import { locate, time, type Project, type Shot, type Clip } from "./model";
import {
  MomentIndex,
  placeMoment,
  savePreset,
  applyPreset,
  type Preset,
  type Moment,
} from "./Moments";
import { audioSources, beatsFor } from "./creative";
import { ui, useUI, useProject, edit, error, ipc } from "./session";
import { libraryPointer } from "./Timeline";
import "./library-tools.css";

function current(p: Project) {
  if (useProject.getState().project !== p)
    throw Error("The project changed. Try again on the current cut.");
}
type Words = NonNullable<Project["transcripts"]>[string];
export function MomentResults({
  query,
  filter,
}: {
  query: string;
  filter: string;
}) {
  const p = useProject((s) => s.project),
    [status, set] = useState("");
  const { assets, shotIndex, transcripts } = p;
  const index = useMemo(
    () => new MomentIndex({ assets, shotIndex, transcripts }),
    [assets, shotIndex, transcripts],
  );
  const files = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const results = useMemo(
    () =>
      index
        .search(query, 100)
        .filter(
          (row) =>
            filter === "All" ||
            files.get(row.id)?.kind === filter.toLowerCase(),
        )
        .slice(0, 40),
    [index, query, files, filter],
  );
  async function scan() {
    const sources = assets.filter(
      (a) => a.kind === "video" || a.kind === "audio",
    );
    const shots: Record<string, Shot[]> = {},
      words: Record<string, Words> = {};
    const failed: string[] = [];
    try {
      for (const [i, a] of sources.entries()) {
        set("Indexing " + (i + 1) + " / " + sources.length);
        try {
          const list = await ipc<Words>("local_words", { id: a.id });
          if (list.length) words[a.id] = list;
          if (a.kind === "video")
            shots[a.id] = await ipc<Shot[]>("index_shots", {
              id: a.id,
              fps: p.fps,
              semantic: false,
              existing: shotIndex?.[a.id] ?? null,
            });
        } catch {
          failed.push(a.name);
        }
        current(p);
      }
      if (
        edit((d) => {
          if (Object.keys(words).length)
            d.transcripts = { ...d.transcripts, ...words };
          if (Object.keys(shots).length)
            d.shotIndex = { ...d.shotIndex, ...shots };
        })
      )
        ui({
          status: failed.length
            ? "Could not index " + failed.join(", ")
            : "Indexed local shots and available transcripts",
        });
    } catch (e) {
      error(e);
    } finally {
      set("");
    }
  }
  function place(row: Moment, at = useUI.getState().frame, lane?: string) {
    let id = "";
    if (
      edit((d) => {
        id = placeMoment(d, row, at, lane).id;
      })
    )
      ui({
        selected: id,
        status: "Inserted " + row.kind + " from " + files.get(row.id)?.name,
      });
  }
  if (!assets.some((a) => a.kind !== "image")) return null;
  return (
    <section className="moments13" aria-label="Search moments">
      <button
        disabled={!!status}
        onClick={() => void scan()}
        title="Analyze color and movement on device. Include existing transcripts and shot descriptions."
      >
        {status || "Index locally"}
      </button>
      {results.length > 0 && <h3>Moments</h3>}
      {results.map((row, i) => (
        <button
          key={row.id + ":" + i}
          className="item13"
          onPointerDown={(e) =>
            libraryPointer(e, "", "", (lane, at) => place(row, at, lane))
          }
          onClick={() => place(row)}
          title={row.label + ". Click to insert or drag to a track."}
        >
          <span>{row.label}</span>
          <small>
            {time(Math.round(row.start * p.fps), p.fps)} ·{" "}
            {files.get(row.id)?.name}
          </small>
        </button>
      ))}
    </section>
  );
}

const key = "mortar.presets.v1";
function library(): Preset[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(data))
      return data.filter(
        (v) =>
          v?.version === 1 &&
          v.grade &&
          Array.isArray(v.modulators) &&
          typeof v.name === "string",
      );
  } catch {
    /* Browser storage is unavailable in some restricted profiles. */
  }
  return [];
}
export function PresetLibrary() {
  const [items, update] = useState(library),
    [name, type] = useState(""),
    [busy, set] = useState("");
  const p = useProject((s) => s.project),
    selected = useUI((s) => s.selected);
  const hit = locate(p, selected),
    visual = hit?.t.kind === "visual";
  async function perform(label: string, run: () => Promise<void>) {
    set(label);
    try {
      await run();
    } catch (e) {
      error(e);
    } finally {
      set("");
    }
  }
  function store(items: Preset[]) {
    localStorage.setItem(key, JSON.stringify(items));
    update(items);
  }
  function add(s: Preset) {
    const list = library();
    if (list.some((row) => row.name === s.name))
      throw Error("This preset name is in use");
    store([s, ...list]);
    type("");
  }
  async function apply(s: Preset, id: string) {
    const dest = locate(p, id);
    if (!dest || dest.t.kind !== "visual" || dest.t.locked)
      throw Error("Choose an unlocked visual clip");
    const c = dest.c;
    let prepared: Parameters<typeof applyPreset>[3];
    if (s.modulators.length) {
      const sound = audioSources(p).find(
        (a) =>
          !a.disabled &&
          a.start < c.start + c.duration &&
          a.start + a.duration > c.start,
      );
      if (!sound) throw Error("Add overlapping audio first");
      const hits = s.modulators.some((m) => !["rms", "sub"].includes(m.source))
        ? await beatsFor(p, sound, ipc)
        : [];
      const bass = s.modulators.some((m) => m.source === "sub")
        ? await ipc<number[]>("sub_bass", {
            id: sound.assetId,
            start: sound.sourceIn,
            duration: (sound.duration * sound.speed) / p.fps,
          })
        : undefined;
      prepared = {
        audio: sound.id,
        hits,
        bindings: s.modulators.map((m) =>
          m.source === "sub" ? { ...m, bass, bassStart: sound.sourceIn } : m,
        ),
      };
    }
    current(p);
    if (edit((d) => applyPreset(d, id, s, prepared)))
      ui({ selected: id, status: "Applied " + s.name });
  }
  async function match(whole: boolean) {
    const result = await ipc<[string, Partial<Clip>][]>("match_shots", {
      project: p,
      selected: whole ? null : selected,
    });
    current(p);
    if (
      edit((d) => {
        for (const [id, grade] of result) {
          const target = locate(d, id);
          if (!target || target.t.locked)
            throw Error("A target is unavailable");
          const c = target.c;
          if (c.modulators?.some((m) => m.target === "exposure"))
            throw Error("Remove reactive exposure before matching " + c.name);
          for (const prop of [
            "exposure",
            "contrast",
            "saturation",
            "temperature",
            "intensity",
            "liftY",
            "gammaY",
            "gainY",
          ])
            delete c.curves?.[prop];
          delete c.colorCurves;
          Object.assign(c, grade, { lookName: "" });
        }
      })
    )
      ui({
        status:
          "Matched " +
          result.length +
          " shots. Undo to restore the original grades.",
      });
  }
  return (
    <fieldset className="presets13" disabled={!!busy}>
      <legend>Presets</legend>
      <input
        aria-label="Preset name"
        maxLength={80}
        value={name}
        placeholder="Preset name"
        onChange={(e) => type(e.target.value)}
      />
      <div>
        <button
          className="primary"
          disabled={!visual || !name.trim()}
          onClick={() =>
            void perform("Saving", async () => {
              if (hit) add(savePreset(name, hit.c));
            })
          }
        >
          Save from clip
        </button>
        <button
          onClick={() =>
            void perform("Opening", async () => {
              const value = await ipc<Preset | null>("import_preset");
              if (value) add(value);
            })
          }
        >
          Import
        </button>
      </div>
      <small role="status">
        {busy ||
          (items.length
            ? "Click to apply or drag onto a clip."
            : "Save a visual clip’s grade, effects and reactive controls.")}
      </small>
      {items.map((s, i) => (
        <div key={s.name}>
          <button
            className="item13"
            onClick={() => void perform("Applying", () => apply(s, selected))}
            onPointerDown={(e) =>
              libraryPointer(e, "", "", (lane, at) => {
                const id = p.tracks
                  .find((t) => t.id === lane)
                  ?.clips.find(
                    (c) => c.start <= at && at < c.start + c.duration,
                  )?.id;
                if (id) void perform("Applying", () => apply(s, id));
                else error("Drop this preset onto a clip");
              })
            }
          >
            <span>{s.name}</span>
            <small>
              {s.grade.effects?.length ?? 0} FX · {s.modulators.length} reactive
            </small>
          </button>
          <button
            aria-label={"Export " + s.name}
            title="Export .mortar-preset"
            onClick={() =>
              void perform("Exporting", async () => {
                if (await ipc<boolean>("export_preset", { preset: s }))
                  ui({ status: "Exported " + s.name });
              })
            }
          >
            <FileDown />
          </button>
          <button
            aria-label={"Remove " + s.name}
            title="Remove from library"
            onClick={() =>
              void perform("Removing", async () => {
                store(items.filter((_, j) => j !== i));
              })
            }
          >
            <Trash2 />
          </button>
        </div>
      ))}
      <h3>Shot matching</h3>
      <button
        disabled={!visual}
        onClick={() => void perform("Matching", () => match(false))}
      >
        Match Color to Previous Shot
      </button>
      <button
        onClick={() => void perform("Matching sequence", () => match(true))}
      >
        Match whole sequence
      </button>
      <small>
        Each unlocked video track uses its first shot as the starting reference.
        Matching replaces the target grades.
      </small>
    </fieldset>
  );
}
