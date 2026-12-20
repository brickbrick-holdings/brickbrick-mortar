import { useRef, useState } from "react";
import { type Project, uid } from "./model";
import { colors, organization } from "./bins";
import { edit } from "./session";

export function Labels({ choose }: { choose: (n: number) => void }) {
  return (
    <div className="labels15" role="group" aria-label="Label Color">
      <span>Label Color</span>
      {colors.map(([name, color], i) => (
        <button
          type="button"
          key={name}
          title={name}
          aria-label={name}
          style={{ backgroundColor: color }}
          onClick={() => choose(i)}
        />
      ))}
      <button
        type="button"
        title="Clear label"
        aria-label="Clear label"
        onClick={() => choose(-1)}
      >
        ×
      </button>
    </div>
  );
}
export function BinTools({
  p,
  folder,
  select,
}: {
  p: Project;
  folder: string;
  select: (id: string) => void;
}) {
  const folders = p.organization?.folders ?? [],
    current = folders.find((f) => f.id === folder);
  const [name, setName] = useState(""),
    [rename, setRename] = useState(false),
    dialog = useRef<HTMLDialogElement>(null);
  function start(existing: boolean) {
    setRename(existing);
    setName(existing ? (current?.name ?? "") : "");
    dialog.current?.showModal();
  }
  const path = (id: string) => {
    const visited = new Set<string>();
    let depth = 0;
    while (id && !visited.has(id)) {
      visited.add(id);
      depth++;
      id = folders.find((f) => f.id === id)?.parent ?? "";
    }
    return Math.min(6, depth);
  };
  return (
    <div className="bins15">
      <div>
        <button
          data-folder=""
          aria-pressed={!current}
          onClick={() => select("")}
        >
          All folders
        </button>
        <button
          onClick={() => start(false)}
          title={current ? "Inside " + current.name : "At the top level"}
        >
          New folder
        </button>
        {current && <button onClick={() => start(true)}>Rename</button>}
      </div>
      {folders.length > 0 && (
        <div className="folderTree15">
          {folders.map((f) => (
            <button
              key={f.id}
              data-folder={f.id}
              title={"Drop media in " + f.name}
              style={{ paddingLeft: 6 + path(f.parent) * 12 }}
              onClick={() => select(f.id)}
              aria-pressed={folder === f.id}
            >
              {f.name}
            </button>
          ))}
        </div>
      )}
      <dialog className="modal3" ref={dialog} aria-label="Folder name">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            const id = rename ? folder : uid();
            if (
              edit((d) => {
                const bins = organization(d);
                if (rename)
                  bins.folders.find((f) => f.id === id)!.name = name.trim();
                else
                  bins.folders.push({
                    id,
                    name: name.trim(),
                    parent: current?.id ?? "",
                  });
              })
            ) {
              select(id);
              dialog.current?.close();
            }
          }}
        >
          <h3>
            {rename
              ? "Rename folder"
              : current
                ? "New folder in " + current.name
                : "New folder"}
          </h3>
          <input
            autoFocus
            aria-label="Folder name"
            maxLength={80}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button disabled={!name.trim()}>
            {rename ? "Rename" : "Create"}
          </button>
        </form>
      </dialog>
    </div>
  );
}
