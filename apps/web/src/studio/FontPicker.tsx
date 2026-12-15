import { useEffect, useState } from "react";
import { ipc, error } from "./session";
type Face = {
  id: string;
  family: string;
  group: "Imported" | "Built-in" | "System";
  style: string;
  weight: number;
  path: string;
  index: number;
};
const loaded = new Map<string, Promise<void>>();
function faceName(id: string) {
  return "Mortar-" + id;
}
function load(face: Face) {
  if (loaded.has(face.id)) return loaded.get(face.id)!;
  const task = ipc<string>("font_file", { id: face.id })
    .then(async (path) => {
      const f = new FontFace(
        faceName(face.id),
        "url(" +
          JSON.stringify(window.__TAURI__.core.convertFileSrc(path)) +
          ")",
      );
      await f.load();
      document.fonts.add(f);
    })
    .catch((e) => {
      loaded.delete(face.id);
      throw e;
    });
  loaded.set(face.id, task);
  return task;
}
export function FontPicker({
  id,
  choose,
}: {
  id: string;
  choose: (id: string) => void;
}) {
  const [fonts, setFonts] = useState<Face[]>([]),
    [open, show] = useState(false),
    [q, search] = useState("");
  const refresh = () => ipc<Face[]>("font_catalog").then(setFonts);
  useEffect(() => {
    void refresh().catch(error);
  }, []);
  const current = fonts.find((f) => f.id === id);
  const filtered = fonts.filter((f) =>
    (f.family + " " + f.style + " " + f.weight)
      .toLowerCase()
      .includes(q.toLowerCase()),
  );
  useEffect(() => {
    if (open)
      for (const f of filtered.filter((f) => f.group !== "System"))
        void load(f).catch(error);
  }, [open, fonts, q]);
  return (
    <div className="font-picker">
      <button
        type="button"
        aria-label="Choose font"
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        {current?.family || "Arial"} {current?.style} ▾
      </button>
      {open && (
        <div>
          <input
            aria-label="Search fonts"
            placeholder="Search fonts"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          <button
            onClick={async () => {
              try {
                const id = await ipc<string | null>("import_font");
                if (id) {
                  await refresh();
                  choose(id);
                  show(false);
                }
              } catch (e) {
                error(e);
              }
            }}
          >
            + Import Font
          </button>
          <div className="font-results">
            {(["Imported", "Built-in", "System"] as const).map((group) => {
              const fs = filtered.filter((f) => f.group === group);
              return (
                fs.length > 0 && (
                  <section key={group}>
                    <strong>{group}</strong>
                    {fs.map((f) => (
                      <button
                        key={f.id + "-" + f.path}
                        style={
                          group === "System"
                            ? {
                                fontFamily: JSON.stringify(f.family),
                                fontStyle: f.style.toLowerCase(),
                                fontWeight: f.weight,
                              }
                            : { fontFamily: faceName(f.id) }
                        }
                        onClick={() => {
                          choose(f.id);
                          show(false);
                        }}
                      >
                        {f.family} · {f.weight} {f.style}
                      </button>
                    ))}
                  </section>
                )
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
