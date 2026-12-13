import { useEffect, useRef, useState } from "react";
import { X, Download, FolderOpen } from "lucide-react";
import { blank, projectSchema, type Project } from "@mortar/timeline-schema";
import { edit, useEditor, ui, api, flush } from "./store";

export function SequenceDialog({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null),
    file = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("Untitled sequence"),
    [fps, setFps] = useState<30 | 60>(30);
  const [aspect, setAspect] = useState<Project["aspect"]>("16:9"),
    [error, setError] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  function replace(doc: Project) {
    const current = useEditor.getState().project;
    const library = new Map(current.assets.map((a) => [a.id, a]));
    for (const a of doc.assets)
      if (!library.has(a.id))
        throw Error(
          "Original media for " +
            a.name +
            " is missing from this local library.",
        );
    if (
      edit((p) => {
        Object.assign(p, doc, { assets: [...library.values()] });
      })
    ) {
      ui({ frame: 0, playing: false, selected: null });
      close();
    }
  }
  function download() {
    const doc = useEditor.getState().project;
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = href;
    a.download =
      (doc.name.replace(/[^\w.-]+/g, "-") || "sequence") + ".mortar.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  }
  return (
    <dialog ref={ref} onCancel={close}>
      <header>
        <h2>Sequence</h2>
        <button aria-label="Close sequence settings" onClick={close}>
          <X />
        </button>
      </header>
      <p>Save a sequence to reopen it with the media on this device.</p>
      <div className="ins-actions">
        <button onClick={download}>
          <Download />
          Save project file
        </button>
        <button onClick={() => file.current?.click()}>
          <FolderOpen />
          Open project file
        </button>
      </div>
      <input
        ref={file}
        type="file"
        accept=".json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          try {
            if (f.size > 4 * 1024 * 1024)
              throw Error("Project file is too large");
            replace(projectSchema.parse(JSON.parse(await f.text())));
          } catch (err) {
            setError((err as Error).message);
          }
          if (file.current) file.current.value = "";
        }}
      />
      <details>
        <summary>Import a previous desktop library</summary>
        <p>
          Choose its projects folder to copy the timeline and original media
          into Mortar. The desktop app will reopen the copy.
        </p>
        <button
          onClick={async () => {
            try {
              await flush();
              await api("import-library", { method: "POST" });
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          Choose library folder
        </button>
      </details>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const doc = blank(name.trim());
          doc.fps = fps;
          doc.aspect = aspect;
          replace(doc);
        }}
      >
        <fieldset>
          <legend>New sequence</legend>
          <label>
            Name
            <input
              aria-label="New sequence name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={120}
            />
          </label>
          <label>
            Canvas
            <select
              value={aspect}
              onChange={(e) => setAspect(e.target.value as Project["aspect"])}
            >
              <option>16:9</option>
              <option>9:16</option>
              <option>1:1</option>
            </select>
          </label>
          <label>
            Timebase
            <select
              value={fps}
              onChange={(e) => setFps(+e.target.value as 30 | 60)}
            >
              <option value="30">30 fps</option>
              <option value="60">60 fps</option>
            </select>
          </label>
        </fieldset>
        <p>
          Starts an empty timeline with your current media bin. Undo restores
          the previous edit in this session.
        </p>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={!name.trim()}>
          Create sequence
        </button>
      </form>
    </dialog>
  );
}
