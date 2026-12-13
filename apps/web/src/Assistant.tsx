import { useState, useEffect, useRef } from "react";
import {
  Mic,
  ArrowRight,
  Square,
  MessageSquare,
  SlidersHorizontal,
  X,
  AudioLines,
} from "lucide-react";
import { getClip, type Proposal } from "@mortar/timeline-schema";
import { useEditor, useUI, api, report, flush } from "./store";
import {
  useReview,
  addProposal,
  toggleReview,
  resolveProposal,
} from "./review";
const post = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
type Settings = {
  provider: string;
  model: string;
  localUrl: string;
  speech: string;
  visionModel: string;
  indexMedia: boolean;
  configured: string[];
  persistent: boolean;
};
export function KeySettings({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null),
    [settings, S] = useState<Settings>(),
    [keys, K] = useState<Record<string, string>>({}),
    [error, E] = useState("");
  useEffect(() => {
    ref.current?.showModal();
    api<Settings>("settings")
      .then(S)
      .catch((e) => E(e.message));
  }, []);
  return (
    <dialog ref={ref} onCancel={close} className="keys">
      <header>
        <h2>Settings / Keys</h2>
        <button aria-label="Close settings" onClick={close}>
          <X />
        </button>
      </header>
      {settings && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api("settings", {
                ...post({ ...settings, keys }),
                method: "PUT",
              });
              close();
            } catch (err) {
              E((err as Error).message);
            }
          }}
        >
          <p>
            {settings.persistent
              ? "Keys are encrypted for this Windows user."
              : "Keys are kept in memory for this session."}{" "}
            Configured providers receive the media or text needed for your
            request.
          </p>
          <label>
            Reasoning provider
            <select
              value={settings.provider}
              onChange={(e) => S({ ...settings, provider: e.target.value })}
            >
              {[
                "builtin",
                "local",
                "openai",
                "anthropic",
                "deepseek",
                "openrouter",
              ].map((v) => (
                <option value={v} key={v}>
                  {
                    {
                      builtin: "Built-in commands",
                      local: "Local OpenAI-compatible",
                      openai: "OpenAI",
                      anthropic: "Anthropic",
                      deepseek: "DeepSeek",
                      openrouter: "OpenRouter",
                    }[v]
                  }
                </option>
              ))}
            </select>
          </label>
          {settings.provider !== "builtin" && (
            <label>
              Model ID
              <input
                required
                value={settings.model}
                onChange={(e) => S({ ...settings, model: e.target.value })}
              />
            </label>
          )}
          {settings.provider === "local" && (
            <label>
              Local endpoint
              <input
                value={settings.localUrl}
                onChange={(e) => S({ ...settings, localUrl: e.target.value })}
              />
            </label>
          )}
          <label>
            Speech provider
            <select
              value={settings.speech}
              onChange={(e) => S({ ...settings, speech: e.target.value })}
            >
              <option value="whisper">OpenAI Whisper</option>
              <option value="deepgram">Deepgram</option>
            </select>
          </label>
          <label>
            Gemini vision model
            <input
              value={settings.visionModel}
              onChange={(e) => S({ ...settings, visionModel: e.target.value })}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.indexMedia}
              onChange={(e) => S({ ...settings, indexMedia: e.target.checked })}
            />
            Index imported visuals with Gemini
          </label>
          <details open>
            <summary>Provider keys</summary>
            {[
              "openai",
              "deepseek",
              "anthropic",
              "openrouter",
              "gemini",
              "deepgram",
              "local",
            ].map((k) => (
              <label key={k}>
                {k}
                <input
                  aria-label={k + " key"}
                  type="password"
                  autoComplete="off"
                  placeholder={
                    settings.configured.includes(k) ? "Saved ••••" : "Enter key"
                  }
                  value={keys[k] ?? ""}
                  onChange={(e) => K({ ...keys, [k]: e.target.value })}
                />
                {settings.configured.includes(k) && (
                  <button type="button" onClick={() => K({ ...keys, [k]: "" })}>
                    {keys[k] === "" ? "Will remove" : "Remove"}
                  </button>
                )}
              </label>
            ))}
          </details>
          <button className="primary">Save settings</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
export function Assistant({ openSettings }: { openSettings: () => void }) {
  const p = useEditor((s) => s.project),
    selected = useUI((s) => s.selected),
    clip = selected ? getClip(p, selected)?.c : null,
    scope = clip ? clip.name + " selected" : "Whole project";
  const { entries } = useReview(),
    [message, M] = useState(""),
    [busy, B] = useState(""),
    [error, E] = useState(""),
    [recording, R] = useState(false),
    [vibe, V] = useState(false),
    [compact, C] = useState(false);
  const voice = useRef<MediaRecorder | null>(null),
    capture = useRef<{ at: number; selected: string | null } | null>(null),
    box = useRef<HTMLDivElement>(null),
    released = useRef(false),
    starting = useRef(false);
  async function send(text: string) {
    if (busy || !text.trim()) return;
    B(text);
    E("");
    M("");
    const ctx = capture.current ?? {
      at: useUI.getState().frame,
      selected: useUI.getState().selected,
    };
    capture.current = null;
    try {
      const revision = await flush(),
        base = useEditor.getState().project;
      const result = await api<Proposal>(
        "assistant",
        post({ message: text, revision, ...ctx, vibe }),
      );
      addProposal(
        text,
        ctx.selected
          ? getClip(base, ctx.selected)?.c.name + " selected"
          : "Whole project",
        base,
        result,
      );
    } catch (err) {
      E((err as Error).message);
      M(text);
    } finally {
      B("");
    }
  }
  async function startVoice() {
    if (starting.current || voice.current || busy) return;
    starting.current = true;
    released.current = false;
    capture.current = {
      at: useUI.getState().frame,
      selected: useUI.getState().selected,
    };
    E("");
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (released.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const rec = new MediaRecorder(stream);
      voice.current = rec;
      const chunks: BlobPart[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream?.getTracks().forEach((t) => t.stop());
        voice.current = null;
        R(false);
        B("Transcribing…");
        try {
          const form = new FormData();
          form.append(
            "file",
            new Blob(chunks, { type: rec.mimeType }),
            "command.webm",
          );
          const res = await api<{ text: string }>("dictate", {
            method: "POST",
            body: form,
          });
          M(res.text);
          if (!res.text) E("No speech detected.");
        } catch (e) {
          E((e as Error).message);
        } finally {
          B("");
        }
      };
      rec.start();
      R(true);
      setTimeout(() => {
        if (rec.state === "recording") rec.stop();
      }, 90000);
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      E((e as Error).message);
    } finally {
      starting.current = false;
    }
  }
  const stop = () => {
    released.current = true;
    if (voice.current?.state === "recording") voice.current.stop();
  };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (
        e.code !== "KeyV" ||
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        document.querySelector("dialog[open]") ||
        (e.target as HTMLElement)?.closest("input,textarea,select")
      )
        return;
      e.preventDefault();
      void startVoice();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "KeyV") stop();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", stop);
    };
  }, [busy]);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [entries, busy, error]);
  return (
    <aside className={"assistant " + (compact ? "assistant-open" : "")}>
      <header>
        <h2>Assistant</h2>
        <span className="scope" title={scope}>
          {scope}
        </span>
        <button
          className="small-assistant"
          onClick={() => C(!compact)}
          aria-label="Toggle assistant"
        >
          <MessageSquare />
        </button>
      </header>
      <div className="conversation" ref={box}>
        {!entries.length && !busy && (
          <div className="empty-thread">
            <span className="conversation-mark">
              <AudioLines />
            </span>
            <h3>Edit with the assistant</h3>
            <p>Describe a change, then review it on the timeline.</p>
          </div>
        )}
        {entries.map((e) => (
          <div key={e.id} className="exchange">
            <p className="user-bubble">{e.message}</p>
            <div className="reply">
              <small>{e.scope}</small>
              <p>{e.result.summary}</p>
              {Object.entries(e.result.counts).map(([label, n]) => (
                <div className="count" key={label}>
                  <span>{label}</span>
                  <b>{n}</b>
                </div>
              ))}
              {e.result.changes.length > 0 && (
                <div className="reply-actions">
                  {e.status === "pending" ? (
                    <button
                      className="primary"
                      onClick={() => toggleReview(e.id)}
                    >
                      Review changes
                    </button>
                  ) : (
                    <span>
                      {e.status === "kept" ? "Changes kept" : "Reverted"}
                    </span>
                  )}
                  {e.status !== "reverted" && (
                    <button
                      aria-label="Undo proposal"
                      onClick={() => resolveProposal(e.id, false)}
                    >
                      Undo
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <p role="status">
            {busy === "Transcribing…" ? busy : "Preparing changes…"}
          </p>
        )}
        {error && (
          <p className="reply" role="alert">
            {error} <button onClick={openSettings}>Settings / Keys</button>
          </p>
        )}
        <div className="suggest">
          {[
            "Make it 9:16",
            "Normalize audio",
            "Add music",
            "Translate captions",
          ].map((t) => (
            <button
              key={t}
              onClick={() => {
                M(t);
                capture.current = null;
                document
                  .querySelector<HTMLInputElement>(".compose input")
                  ?.focus();
              }}
            >
              {t}
            </button>
          ))}
        </div>
      </div>
      <div className="composer">
        <label className="vibe">
          <input
            type="checkbox"
            checked={vibe}
            onChange={(e) => V(e.target.checked)}
          />
          Soften jump cuts
        </label>
        <form
          className="compose"
          onSubmit={(e) => {
            e.preventDefault();
            void send(message);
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
            aria-label={recording ? "Stop dictation" : "Dictate command"}
            aria-pressed={recording}
            onClick={() => (recording ? stop() : void startVoice())}
          >
            {recording ? <Square /> : <Mic />}
          </button>
          <button
            className="primary"
            aria-label="Send message"
            disabled={!message.trim() || !!busy || recording}
          >
            <ArrowRight />
          </button>
        </form>
      </div>
    </aside>
  );
}
