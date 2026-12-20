import { useState, useRef, useEffect } from "react";
import { edit, ipc, ui, useProject } from "./session";
import { syncReview, type Review, type Note } from "./reviews";
import { time } from "./model";
export function Share({ close }: { close: () => void }) {
  const p = useProject((s) => s.project),
    dialog = useRef<HTMLDialogElement>(null);
  const [r, R] = useState<Review>(),
    [busy, B] = useState(false),
    [message, M] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  async function call(action: string, n?: Note) {
    B(true);
    M("");
    try {
      const result = await ipc<Review>("review_cut", {
        action,
        project: p,
        comment: n?.id,
        resolved: !n?.resolved,
      });
      if (useProject.getState().project.projectId !== p.projectId) return;
      R(result);
      if (result.comments.length)
        edit((project) => syncReview(project, result));
      M(
        action === "share"
          ? "Copy your private link below."
          : result.comments.length +
              (result.comments.length === 1
                ? " review comment"
                : " review comments"),
      );
    } catch (e) {
      M(String(e));
    } finally {
      B(false);
    }
  }
  return (
    <dialog className="modal3 review12" ref={dialog} onCancel={close}>
      <header>
        <h2>Share for Review</h2>
        <button onClick={close}>Close</button>
      </header>
      <p>
        Share a 360p copy with anyone who has the link. Links expire in seven
        days. Sign in to Mortar Cloud first.
      </p>
      <button
        className="primary"
        disabled={busy}
        onClick={() => void call("share")}
      >
        Share for Review
      </button>
      <button disabled={busy} onClick={() => void call("sync")}>
        Sync Review Comments
      </button>
      {busy && (
        <button onClick={() => void ipc("cancel_export")}>Cancel render</button>
      )}
      <p role="status">{busy ? "Preparing review…" : message}</p>
      {r && (
        <>
          <input
            aria-label="Private review link"
            readOnly
            value={r.url}
            onFocus={(e) => e.target.select()}
          />
          <button
            onClick={() =>
              void navigator.clipboard.writeText(r.url).then(
                () => M("Link copied"),
                () => M("Select the link and copy it."),
              )
            }
          >
            Copy link
          </button>
          {r.comments.map((c) => (
            <label key={c.id}>
              <input
                type="checkbox"
                checked={c.resolved}
                aria-label={"Resolve " + c.name}
                disabled={busy}
                onChange={() => void call("resolve", c)}
              />
              <button
                onClick={() =>
                  ui({ frame: Math.round((c.frame * p.fps) / r.fps) })
                }
              >
                {time(c.frame, r.fps)}
              </button>{" "}
              {c.name} · {c.text}
            </label>
          ))}
        </>
      )}
    </dialog>
  );
}
