import { useEffect, useRef, useState } from "react";
import { ArrowUp, Mic, ScanEye, X } from "lucide-react";
import { z } from "zod";
import { produce } from "immer";
import { erase, locate, split, title, uid, type Project } from "./model";
import { edit, ipc, useUI, useProject } from "./session";
type Settings = {
  provider: string;
  managed: boolean;
  thinkingBudget: number;
  model: string;
  localUrl: string;
  visionModel: string;
  speech: string;
  configured: string[];
};
export function Keys({ close }: { close: () => void }) {
  const [s, S] = useState<Settings>(),
    [keys, K] = useState<Record<string, string>>({}),
    [err, E] = useState("");
  const [balance, B] = useState<{
      remainingMicrocents: number;
      limitCents: number;
    }>(),
    [connecting, C] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    ipc<Settings>("get_settings")
      .then((v) => {
        S(v);
        if (v.managed)
          ipc<typeof balance>("cloud_balance")
            .then(B)
            .catch((e) => E(String(e)));
      })
      .catch((e) => E(String(e)));
  }, []);
  return (
    <dialog className="modal3" ref={ref} onCancel={close}>
      <header>
        <h2>Provider settings</h2>
        <button aria-label="Close settings" onClick={close}>
          <X />
        </button>
      </header>
      {s && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await ipc("set_settings", { settings: { ...s, keys } });
              close();
            } catch (e) {
              E(String(e));
            }
          }}
        >
          <label>
            Account mode
            <select
              value={s.managed ? "cloud" : "byok"}
              onChange={(e) => {
                const managed = e.target.value === "cloud";
                S({
                  ...s,
                  managed,
                  provider: managed ? "gemini" : s.provider,
                  model: managed ? "gemini-2.5-flash" : s.model,
                  speech: managed ? "whisper" : s.speech,
                });
              }}
            >
              <option value="byok">Bring your own key</option>
              <option value="cloud">Mortar Cloud</option>
            </select>
          </label>
          {s.managed && (
            <>
              <button
                type="button"
                disabled={connecting}
                onClick={async () => {
                  C(true);
                  E("");
                  try {
                    B(await ipc("cloud_login"));
                  } catch (e) {
                    E(String(e));
                  } finally {
                    C(false);
                  }
                }}
              >
                {connecting ? "Waiting for Google…" : "Sign in with Google"}
              </button>
              {balance && (
                <p>
                  {(balance.remainingMicrocents / 1e8).toLocaleString("en-US", {
                    style: "currency",
                    currency: "USD",
                  })}{" "}
                  / {(balance.limitCents / 100).toFixed(2)} remaining this month{" "}
                  <button
                    type="button"
                    onClick={() =>
                      ipc("cloud_logout")
                        .then(() => B(undefined))
                        .catch((e) => E(String(e)))
                    }
                  >
                    Sign out
                  </button>
                </p>
              )}
            </>
          )}
          {!s.managed && (
            <p>
              Keys are encrypted for this Windows account. Requests use the
              providers you select.
            </p>
          )}
          <label>
            Reasoning
            <select
              value={s.provider}
              onChange={(e) => S({ ...s, provider: e.target.value })}
            >
              {[
                "builtin",
                "gemini",
                "openai",
                "deepseek",
                "openrouter",
                "anthropic",
                "local",
              ]
                .filter(
                  (k) =>
                    !s.managed || ["openai", "gemini", "deepseek"].includes(k),
                )
                .map((k) => (
                  <option key={k}>{k}</option>
                ))}
            </select>
          </label>
          {s.provider !== "builtin" && (
            <label>
              Model ID
              <input
                list="reason-models"
                required
                value={s.model}
                onChange={(e) => S({ ...s, model: e.target.value })}
              />
            </label>
          )}
          <datalist id="reason-models">
            <option value="gemini-2.5-pro" />
            <option value="gemini-2.5-flash" />
          </datalist>
          {s.provider === "gemini" && (
            <label>
              Thinking budget
              <input
                aria-label="Thinking budget"
                type="number"
                min={-1}
                max={32768}
                value={s.thinkingBudget}
                onChange={(e) => S({ ...s, thinkingBudget: +e.target.value })}
              />
            </label>
          )}
          {s.provider === "local" && (
            <label>
              Local endpoint
              <input
                value={s.localUrl}
                onChange={(e) => S({ ...s, localUrl: e.target.value })}
              />
            </label>
          )}
          <label>
            Speech
            <select
              value={s.speech}
              onChange={(e) => S({ ...s, speech: e.target.value })}
            >
              <option>whisper</option>
              {!s.managed && <option>deepgram</option>}
            </select>
          </label>
          <label>
            Vision model
            <input
              value={s.visionModel}
              onChange={(e) => S({ ...s, visionModel: e.target.value })}
            />
          </label>
          {!s.managed &&
            [
              "openai",
              "anthropic",
              "deepseek",
              "openrouter",
              "local",
              "gemini",
              "deepgram",
            ].map((k) => (
              <label key={k}>
                {k} key
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={s.configured.includes(k) ? "Saved" : "Enter key"}
                  value={keys[k] ?? ""}
                  onChange={(e) => K({ ...keys, [k]: e.target.value })}
                />
                {s.configured.includes(k) && (
                  <button type="button" onClick={() => K({ ...keys, [k]: "" })}>
                    {keys[k] === "" ? "Will clear" : "Clear"}
                  </button>
                )}
              </label>
            ))}
          <button className="primary">Save settings</button>
        </form>
      )}
      {err && <p role="alert">{err}</p>}
    </dialog>
  );
}
const op = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("marker"),
    frame: z.number().int().nonnegative(),
    label: z.string().max(100),
  }),
  z.object({
    op: z.literal("title"),
    frame: z.number().int().nonnegative(),
    text: z.string().max(300),
    duration: z.number().int().min(1).optional(),
    caption: z.boolean().optional(),
  }),
  z.object({ op: z.literal("split"), id: z.string(), frame: z.number().int() }),
  z.object({ op: z.literal("delete"), id: z.string() }),
  z.object({
    op: z.literal("aspect"),
    aspect: z.enum(["16:9", "9:16", "1:1"]),
  }),
  z.object({
    op: z.literal("gain"),
    id: z.string(),
    db: z.number().min(-60).max(12),
  }),
]);
type Op = z.infer<typeof op>;
function apply(p: Project, list: Op[], selected: string) {
  const scope = selected ? locate(p, selected) : null;
  for (const a of list) {
    if (scope && "id" in a && a.id !== selected)
      throw Error("The proposal exceeds the selected clip");
    if (
      scope &&
      "frame" in a &&
      (a.frame < scope.c.start || a.frame >= scope.c.start + scope.c.duration)
    )
      throw Error("The proposed time is outside the clip");
    switch (a.op) {
      case "marker":
        p.markers.push({
          id: uid(),
          frame: a.frame,
          label: a.label,
          color: "#e2a74a",
        });
        break;
      case "title":
        title(p, a.frame, a.text, !!a.caption, a.duration);
        break;
      case "split":
        split(p, a.id, a.frame);
        break;
      case "delete":
        erase(p, a.id);
        break;
      case "aspect":
        p.aspect = a.aspect;
        break;
      case "gain": {
        const hit = locate(p, a.id);
        if (!hit || hit.t.kind !== "audio" || hit.t.locked)
          throw Error("Select an unlocked audio clip");
        hit.c.gainDb = a.db;
        break;
      }
    }
  }
}
type Entry = {
  request: string;
  summary: string;
  base: Project;
  scope: string;
  ops: Op[];
  included: boolean[];
  state: string;
};
export function Assistant({ settings }: { settings: () => void }) {
  const s = useUI(),
    p = useProject((v) => v.project),
    selected = locate(p, s.selected),
    [message, M] = useState(""),
    [entries, L] = useState<Entry[]>([]),
    [busy, B] = useState(""),
    [err, E] = useState(""),
    [review, R] = useState(-1),
    [recording, V] = useState(false);
  const mic = useRef<MediaRecorder | null>(null),
    voiceAt = useRef<{ id: string; frame: number } | null>(null),
    log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [entries, err, busy, review]);
  async function send(raw = message, vision = false) {
    if (busy || !raw.trim()) return;
    const base = useProject.getState().project,
      id = voiceAt.current?.id ?? s.selected,
      frame = voiceAt.current?.frame ?? s.frame,
      found = locate(base, id);
    voiceAt.current = null;
    B("Preparing edits…");
    E("");
    M("");
    try {
      let ops: Op[] = [],
        summary = "";
      if (vision) {
        if (!found?.c.assetId || found.t.kind !== "visual")
          throw Error("Select a visual media clip");
        summary = await ipc<string>("inspect_frame", {
          id: found.c.assetId,
          at:
            found.c.sourceIn +
            (Math.max(
              0,
              Math.min(found.c.duration - 1, frame - found.c.start),
            ) *
              found.c.speed) /
              p.fps,
          question: raw,
        });
      } else if (/^mark here[.!]?$/i.test(raw))
        ops = [{ op: "marker", frame, label: "Marker" }];
      else if (/^split here[.!]?$/i.test(raw) && id)
        ops = [{ op: "split", id, frame }];
      else if (/^make it (9:16|16:9|1:1)$/i.test(raw))
        ops = [
          {
            op: "aspect",
            aspect: raw.split(" ").at(-1) as "9:16" | "16:9" | "1:1",
          },
        ];
      else if (/^(generate|add|transcribe) captions/i.test(raw)) {
        if (
          !found?.c.assetId ||
          !base.assets.find((a) => a.id === found.c.assetId)?.hasAudio
        )
          throw Error("Select a clip with speech first");
        const c = found.c;
        const words = await ipc<{ word: string; start: number; end: number }[]>(
          "transcribe_clip",
          {
            id: c.assetId,
            start: c.sourceIn,
            duration: (c.duration * c.speed) / p.fps,
          },
        );
        for (let i = 0; i < words.length; ) {
          const group = [words[i++]];
          while (
            i < words.length &&
            group.length < 7 &&
            words[i].start - group.at(-1)!.end < 0.7
          )
            group.push(words[i++]);
          const at = c.start + Math.round((group[0].start * p.fps) / c.speed);
          if (at < c.start + c.duration)
            ops.push({
              op: "title",
              caption: true,
              text: group.map((w) => w.word).join(" "),
              frame: at,
              duration: Math.max(
                1,
                Math.min(
                  c.start + c.duration - at,
                  Math.round(
                    ((group.at(-1)!.end - group[0].start) * p.fps) / c.speed,
                  ),
                ),
              ),
            });
        }
      } else
        ops = z
          .array(op)
          .max(200)
          .parse(
            await ipc("assistant_edits", {
              message: raw,
              context: {
                frame,
                fps: p.fps,
                selected: id || null,
                tracks: p.tracks.map((t) => ({
                  kind: t.kind,
                  clips: t.clips.map((c) => ({
                    id: c.id,
                    name: c.name,
                    start: c.start,
                    duration: c.duration,
                  })),
                })),
              },
            }),
          );
      produce(base, (d) => apply(d, ops, id));
      L((v) => [
        ...v,
        {
          request: raw,
          summary:
            summary ||
            (ops.length
              ? ops.length +
                " proposed " +
                (ops.length === 1 ? "edit." : "edits.")
              : "No matching edits."),
          base,
          scope: id,
          ops,
          included: ops.map(() => true),
          state: "pending",
        },
      ]);
    } catch (e) {
      E(String(e));
      M(raw);
    } finally {
      B("");
    }
  }
  useEffect(() => {
    const fn = () => void send("Generate captions");
    window.addEventListener("mortar-captions", fn);
    return () => window.removeEventListener("mortar-captions", fn);
  }, [s.selected, p, busy]);
  async function dictate() {
    if (mic.current) {
      mic.current.stop();
      return;
    }
    try {
      const st = useUI.getState();
      voiceAt.current = { frame: st.frame, id: st.selected };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      mic.current = rec;
      const chunks: BlobPart[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        V(false);
        mic.current = null;
        B("Transcribing…");
        try {
          const words = await ipc<{ word: string }[]>("dictate", {
            bytes: Array.from(
              new Uint8Array(await new Blob(chunks).arrayBuffer()),
            ),
          });
          M(words.map((w) => w.word).join(" "));
        } catch (e) {
          E(String(e));
        } finally {
          B("");
        }
      };
      rec.start();
      V(true);
      setTimeout(() => {
        if (rec.state === "recording") rec.stop();
      }, 60000);
    } catch (e) {
      E(String(e));
    }
  }
  return (
    <aside className="assistant3">
      <header>
        <strong>Assistant</strong>
        <span title={selected?.c.name}>
          {selected?.c.name || "Whole sequence"}
        </span>
      </header>
      <div className="thread3" ref={log}>
        {entries.length === 0 && (
          <div className="assist-intro">
            <h3>Timeline edits</h3>
            <p>
              Describe an edit, then review the changes before applying them.
            </p>
            <button onClick={() => void send("Mark here")}>Mark here</button>
            <button onClick={() => void send("Make it 9:16")}>
              Make it 9:16
            </button>
          </div>
        )}
        {entries.map((entry, i) => (
          <article key={i}>
            <b>{entry.request}</b>
            <p>{entry.summary}</p>
            {entry.ops.length > 0 &&
              entry.state === "pending" &&
              (review !== i ? (
                <button onClick={() => R(i)}>Review changes</button>
              ) : (
                <>
                  {entry.ops.map((o, j) => (
                    <label className="check" key={j}>
                      <input
                        type="checkbox"
                        checked={entry.included[j]}
                        onChange={() =>
                          L((v) =>
                            v.map((e, n) =>
                              n === i
                                ? {
                                    ...e,
                                    included: e.included.map((b, k) =>
                                      k === j ? !b : b,
                                    ),
                                  }
                                : e,
                            ),
                          )
                        }
                      />
                      {o.op} {"frame" in o ? "· " + o.frame + "f" : ""}
                    </label>
                  ))}
                  <button
                    onClick={() => {
                      if (useProject.getState().project !== entry.base) {
                        E("The timeline changed. Send the request again.");
                        return;
                      }
                      if (
                        edit((d) =>
                          apply(
                            d,
                            entry.ops.filter((_, j) => entry.included[j]),
                            entry.scope,
                          ),
                        )
                      )
                        L((v) =>
                          v.map((e, n) =>
                            n === i ? { ...e, state: "Applied" } : e,
                          ),
                        );
                    }}
                  >
                    Keep selected
                  </button>
                  <button
                    onClick={() =>
                      L((v) =>
                        v.map((e, n) =>
                          n === i ? { ...e, state: "Reverted" } : e,
                        ),
                      )
                    }
                  >
                    Revert
                  </button>
                </>
              ))}
            {entry.state !== "pending" && <small>{entry.state}</small>}
          </article>
        ))}
        {busy && <p role="status">{busy}</p>}
        {err && (
          <p role="alert">
            {err} <button onClick={settings}>Settings</button>
          </p>
        )}
      </div>
      <form
        className="ask3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          aria-label="Assistant message"
          placeholder="Message"
          value={message}
          onChange={(e) => M(e.target.value)}
        />
        <button
          type="button"
          disabled={!!busy}
          aria-label={recording ? "Stop dictation" : "Dictate"}
          onClick={() => void dictate()}
        >
          <Mic />
        </button>
        <button
          type="button"
          aria-label="Ask about selected frame"
          disabled={!!busy || !message.trim() || selected?.t.kind !== "visual"}
          onClick={() => void send(message, true)}
        >
          <ScanEye />
        </button>
        <button
          className="primary"
          aria-label="Send message"
          disabled={!!busy || !message.trim()}
        >
          <ArrowUp />
        </button>
      </form>
    </aside>
  );
}
