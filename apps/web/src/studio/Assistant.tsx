import { PromptRecipes } from "./PromptRecipes";
import { useDraft, dismissDraft } from "./session";
import { fitCuts, fitRequest } from "./fitCuts";
import { wordsFor } from "./Transcript";
import { cleanup, transcript, kinetic, ripple } from "./speechEdit";
import {
  audioSources,
  beatsFor,
  bind,
  settings as pulseDefaults,
  trackSource,
  portraitSequence,
  pin,
} from "./creative";
import { track, clip, end } from "./model";
import { TemplateTools } from "./TemplateTools";
import { historyStep } from "./session";
import { selectedIds } from "./session";
import { UpdateCheck } from "./Updates";
import { recordPCM } from "./microphone";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Mic, ScanEye, X } from "lucide-react";
import { z } from "zod";
import { produce } from "immer";
import { time, erase, locate, split, title, uid, type Project } from "./model";
import { edit, ipc, ui, useUI, useProject } from "./session";
import {
  analyze,
  applyAutomation,
  drumRequest,
  drumMarkers,
  type Automation,
} from "./rhythm";
const rhythmOp = z.object({
  op: z.enum([
    "detect_beats",
    "add_camera_shake",
    "beat_pulse",
    "auto_duck_audio",
  ]),
  clipId: z.string().optional(),
  musicClipId: z.string().optional(),
  dialogueTrackId: z.string().optional(),
  timestamps: z.array(z.number().nonnegative()).max(10000).optional(),
  decayMs: z.number().min(32).max(3000).optional(),
  intensity: z.number().min(0).max(1).optional(),
  duckDb: z.number().min(-48).max(0).optional(),
});
type Settings = {
  discord: boolean;
  discordName: boolean;
  provider: string;
  managed: boolean;
  thinkingBudget: number;
  model: string;
  localUrl: string;
  visionModel: string;
  speech: string;
  speechModel: string;
  speechByok: boolean;
  configured: string[];
};
const providerModels: Record<string, string> = {
  builtin: "",
  gemini: "gemini-3.1-flash-lite",
  openai: "gpt-4o-mini",
  deepseek: "deepseek-flash",
  anthropic: "claude-sonnet-4-5",
  openrouter: "openai/gpt-4o-mini",
  local: "local-model",
};
export function Keys({ close }: { close: () => void }) {
  const [legacy, setLegacy] = useState(useUI.getState().legacy);
  const [s, S] = useState<Settings>(),
    [keys, K] = useState<Record<string, string>>({}),
    [err, E] = useState(""),
    [notice, N] = useState(""),
    [saving, Saving] = useState(false);
  const [balance, B] = useState<{
      tier?: string;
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
  async function save(test = false) {
    if (!s || saving) return;
    Saving(true);
    E("");
    N("");
    try {
      const data = await ipc<Settings>("set_settings", {
        settings: { ...s, keys },
      });
      await ipc("legacy_media", { enabled: legacy });
      ui({ legacy });
      S(data);
      window.dispatchEvent(new Event("presence-settings"));
      K({});
      N("Saved");
      if (test) {
        N("Saved. Testing connection…");
        const result = await ipc<string>("test_provider");
        N("Saved. " + result);
      }
    } catch (e) {
      E(String(e));
      N("");
    } finally {
      Saving(false);
    }
  }
  return (
    <dialog className="modal3" ref={ref} onCancel={close}>
      <header>
        <h2>Provider settings</h2>
        <button aria-label="Close settings" onClick={close}>
          <X />
        </button>
      </header>
      <UpdateCheck />
      {s && (
        <details className="presence12">
          <summary>General</summary>
          <label>
            Idle preview cache
            <select
              defaultValue={localStorage.getItem("mortar-render-mib") ?? "2048"}
              onChange={(e) => {
                localStorage.setItem("mortar-render-mib", e.target.value);
                window.dispatchEvent(new Event("mortar-cache-size"));
              }}
            >
              {[0, 256, 512, 1024, 2048, 4096, 8192, 16384].map((n) => (
                <option value={n} key={n}>
                  {!n ? "Off" : n < 1024 ? n + " MiB" : n / 1024 + " GiB"}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={s.discord}
              onChange={(e) => S({ ...s, discord: e.target.checked })}
            />
            Discord Rich Presence
          </label>
          <label>
            <input
              type="checkbox"
              disabled={!s.discord}
              checked={s.discordName}
              onChange={(e) => S({ ...s, discordName: e.target.checked })}
            />
            Show project name in Discord
          </label>
        </details>
      )}
      <label
        style={{ display: "flex", gap: 8, padding: 10, alignItems: "center" }}
      >
        <input
          type="checkbox"
          checked={legacy}
          onChange={(e) => setLegacy(e.target.checked)}
        />
        Use legacy FFmpeg for media (optional download on Windows)
      </label>
      {s && (
        <form
          onChange={() => {
            N("");
            E("");
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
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
                  provider: managed ? "deepseek" : s.provider,
                  model: managed ? "deepseek-flash" : s.model,
                  visionModel: managed
                    ? "gemini-3.1-flash-lite"
                    : s.visionModel,
                  speech: managed ? "local" : s.speech,
                  speechByok: managed ? false : s.speechByok,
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
                  {balance.tier === "unlimited" ? (
                    <strong>Unlimited Sandbox</strong>
                  ) : (
                    <>
                      {(balance.remainingMicrocents / 1e8).toLocaleString(
                        "en-US",
                        {
                          style: "currency",
                          currency: "USD",
                        },
                      )}{" "}
                      /{" "}
                      {(balance.limitCents / 100).toLocaleString("en-US", {
                        style: "currency",
                        currency: "USD",
                      })}{" "}
                      remaining this month{" "}
                    </>
                  )}{" "}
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
              onChange={(e) =>
                S({
                  ...s,
                  provider: e.target.value,
                  model: providerModels[e.target.value],
                })
              }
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
                .filter((k) => !s.managed || ["gemini", "deepseek"].includes(k))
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
          <label>
            Local speech model
            <select
              value={s.speechModel}
              onChange={(e) => S({ ...s, speechModel: e.target.value })}
            >
              <option value="tiny.en">Tiny English (fast, 77.7 MB)</option>
              <option value="base.en">Base English (148 MB)</option>
            </select>
          </label>
          <datalist id="reason-models">
            <option value="deepseek-flash" />
            <option value="gemini-3.1-flash-lite" />
            <option value="gemini-2.5-pro" />
            <option value="gemini-2.5-flash" />
            {!s.managed && <option value="gemini-3.5-flash-lite" />}
          </datalist>
          {s.provider === "gemini" &&
            (s.managed
              ? /^(models\/)?gemini-2\.5-pro$/
              : /^(models\/)?gemini-2\.5-(pro|flash)$/
            ).test(s.model.trim()) && (
              <p>
                {s.managed
                  ? "If Google returns 404 for Pro, Mortar retries with Gemini Flash."
                  : "If Google returns 404 for this model, Mortar retries with Gemini 3.5 Flash-Lite."}
              </p>
            )}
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
              onChange={(e) =>
                S({
                  ...s,
                  speech: e.target.value,
                  speechByok: e.target.value !== "local",
                })
              }
            >
              <option value="local">Local whisper.cpp (free)</option>
              {!s.managed && (
                <option value="whisper">OpenAI Whisper (BYOK)</option>
              )}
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
                  onChange={(e) => {
                    const next = { ...keys };
                    if (e.target.value) next[k] = e.target.value;
                    else delete next[k];
                    K(next);
                  }}
                />
                {s.configured.includes(k) && (
                  <button type="button" onClick={() => K({ ...keys, [k]: "" })}>
                    {keys[k] === "" ? "Will clear" : "Clear"}
                  </button>
                )}
              </label>
            ))}
          <footer>
            <button
              type="button"
              disabled={saving || s.provider === "builtin"}
              onClick={() => void save(true)}
            >
              Save and test
            </button>
            <button disabled={saving} className="primary">
              Save settings
            </button>
          </footer>
          {notice && <p role="status">{notice}</p>}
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
  z.object({
    op: z.literal("removeRange"),
    id: z.string(),
    frame: z.number().int(),
    end: z.number().int(),
  }),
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
type Op =
  | z.infer<typeof op>
  | Automation
  | { op: "director"; label: string; project: Project };
const recipes = [
  [
    "macro.grade_project",
    "Grade project",
    "Grade all unlocked shots. Try a warm, cool, vivid or monochrome look.",
  ],
  [
    "macro.story_cut",
    "Story cut",
    "Assemble a 30s arc from your bin with dialogue and music.",
  ],
  [
    "macro.pacing",
    "Tighten pacing",
    "Shape the first 30 seconds with editable speed keys.",
  ],
  [
    "macro.beat_montage",
    "Beat montage",
    "Cut indexed shots to the music track.",
  ],
  [
    "macro.jl_cut",
    "J cut",
    "Lead the picture by six frames. Type L cut for a trailing edit.",
  ],
  [
    "macro.broll_on_transcript",
    "B-roll on transcript",
    "Select a cutaway. Quote a phrase in your request to target it.",
  ],
  [
    "macro.mix_and_level",
    "Mix and level",
    "Select music to duck beneath dialogue. Target -16 LUFS.",
  ],
  [
    "match",
    "Smart match-cut ordering",
    "Order shots by their incoming and outgoing motion.",
  ],
  [
    "assemble",
    "Find high movement shots",
    "Build a new track using local motion scores.",
  ],
  ["hype", "TikTok", "Punch in on kicks, alternate flashes and whip pans."],
  [
    "anime",
    "Anime / AMV",
    "Cut on transients with decaying shake and rotation.",
  ],
  [
    "talk",
    "Talking head",
    "Leave room for speech. Subtle push every two seconds or longer.",
  ],
  [
    "cinema",
    "Cinematic",
    "Longer shots with gentle dissolves and slow pushes.",
  ],
  [
    "ramp",
    "Speed ramp",
    "Ease into a beat on one selected video. Keep the sound at 1x.",
  ],
  ["sync", "Sync to beat", "Straight cuts without effects."],
  [
    "review",
    "Check my edit",
    "Mark gaps, quiet passages, static shots, high peaks and loose cuts.",
  ],
  [
    "repair",
    "Fix peaks",
    "Reduce overloaded audio and mark other pacing issues.",
  ],
] as const;
function recipeFor(text: string) {
  if (
    /\b(?:colou?r[ -]?)?grad(?:e|ing)\b/i.test(text) &&
    /\b(?:(?:entire|whole|full|my|the) (?:project|timeline|sequence|edit|video|cut)|all (?:the |my )?(?:shots|clips|videos)|everything)\b/i.test(
      text,
    ) &&
    !/\b(?:don't|not|never|except|only|skip|exclude)\b/i.test(text)
  )
    return "macro.grade_project";
  if (
    /story[ -]cut|rough[ -]cut|story assembly|(?:product|energy|build.*|create.*) montage/i.test(
      text,
    )
  )
    return "macro.story_cut";
  if (/\b[jl][ -]cut\b/i.test(text)) return "macro.jl_cut";
  if (/b.?roll.*(transcript|say|spoken|dialogue|")/i.test(text))
    return "macro.broll_on_transcript";
  if (/mix and level|level .*lufs/i.test(text)) return "macro.mix_and_level";
  if (/beat montage/i.test(text)) return "macro.beat_montage";
  if (/^tighten pacing(?: in the first \d+ seconds)?$/i.test(text))
    return "macro.pacing";
  if (
    [/tighten|pacing/i, /zoom|punch.in/i, /duck/i, /match.?cut|b.roll/i].filter(
      (r) => r.test(text),
    ).length >= 2
  )
    return "compound";
  if (/match.?cut|motion.flow/i.test(text)) return "match";
  if (/find.*(shots?|movement|close.?ups?)|assemble|rough.?cut/i.test(text))
    return "assemble";
  if (/(?:speed|velocity).?ramp/i.test(text)) return "ramp";
  if (/fix (?:the )?(?:peaks|clipping)/i.test(text)) return "repair";
  if (/critique|pacing|check my edit|off.beat|dead air|review my/i.test(text))
    return "review";
  if (/anime|\bamv\b/i.test(text)) return "anime";
  if (/tik.?tok|short.form|hype/i.test(text)) return "hype";
  if (/talking.head/i.test(text)) return "talk";
  if (/cinematic|slow.burn/i.test(text)) return "cinema";
  if (
    /\b(kicks?|snares?|claps?|(?:hi[- ]?)?hats?|cymbals?|downbeats?|accents?)\b/i.test(
      text,
    )
  ) {
    if (/\bflash(?:es)?\b/i.test(text)) return "flash";
    if (/\b(cut|cuts|sync|split)\b/i.test(text)) return "sync";
  }
  if (/sync.*beat|cut.*beat|beat.*sync/i.test(text)) return "sync";
}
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
      case "director":
        Object.assign(p, a.project);
        break;
      case "automation":
        applyAutomation(p, a);
        break;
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
      case "removeRange": {
        const h = locate(p, a.id);
        if (
          !h ||
          !selected ||
          selected !== a.id ||
          a.frame < h.c.start ||
          a.end > h.c.start + h.c.duration ||
          a.end <= a.frame
        )
          throw Error("Invalid cleanup range");
        if (a.end < h.c.start + h.c.duration) split(p, a.id, a.end);
        if (a.frame > h.c.start) split(p, a.id, a.frame);
        const cut = h.t.clips.find((c) => c.start === a.frame);
        if (!cut) throw Error("Cleanup range changed");
        erase(p, cut.id, true);
        break;
      }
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
type RevisionDiff = { count: number; changes: unknown[]; omitted: number };
type Entry = {
  diff?: RevisionDiff;
  request: string;
  summary: string;
  base: Project;
  scope: string;
  ops: Op[];
  included: boolean[];
  applied?: Project;
  state: string;
};
function TimelineDiff({ base, draft }: { base: Project; draft: Project }) {
  const width = Math.max(1, end(base), end(draft));
  const before = new Map(
    base.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)),
  );
  const after = new Map(
    draft.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)),
  );
  const rows = Array.from(
    new Set([...base.tracks, ...draft.tracks].map((t) => t.id)),
  ).filter(
    (id) =>
      base.tracks.find((t) => t.id === id) !==
      draft.tracks.find((t) => t.id === id),
  );
  if (!rows.length) return null;
  const removed = Array.from(before.keys()).filter(
    (id) => !after.has(id),
  ).length;
  const added = Array.from(after.keys()).filter((id) => !before.has(id)).length;
  const changed = Array.from(after).filter(
    ([id, c]) => before.has(id) && before.get(id) !== c,
  ).length;
  return (
    <figure className="diff11" aria-label="Timeline changes">
      <figcaption>
        {added} added · {changed} edited · {removed} removed
      </figcaption>
      {[base, draft].map((p, i) => (
        <div key={i}>
          <small>
            {i ? "Draft" : "Before"} · {time(end(p), p.fps)}
          </small>
          <svg width="100%" height={rows.length * 10} aria-hidden="true">
            {rows.map((id, j) => (
              <g key={id}>
                <rect width="100%" y={j * 10} height="9" fill="var(--well)" />
                {p.tracks
                  .find((t) => t.id === id)
                  ?.clips.map((c) => {
                    const edited = before.get(c.id) !== after.get(c.id);
                    return (
                      <rect
                        key={c.id}
                        x={(100 * c.start) / width + "%"}
                        y={j * 10 + 1}
                        width={(100 * c.duration) / width + "%"}
                        height="7"
                        rx="1"
                        fill={
                          !edited
                            ? "var(--line-strong)"
                            : i
                              ? "var(--ink)"
                              : "none"
                        }
                        stroke={edited ? "var(--ink)" : "var(--well)"}
                        strokeDasharray={edited && !i ? "2 2" : undefined}
                      />
                    );
                  })}
              </g>
            ))}
          </svg>
        </div>
      ))}
    </figure>
  );
}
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
  const [spotCheck, CheckFrames] = useState(false);
  const [plan, setPlan] = useState(false);
  const draft = useDraft();
  useEffect(
    () => () => {
      dismissDraft();
    },
    [p],
  );
  useEffect(() => {
    L([]);
    R(-1);
  }, [p.projectId]);
  const [strength, Strength] = useState(1),
    [step, Step] = useState(1);
  useEffect(() => {
    Strength(Number(p.editDna?.impact ?? 1));
    Step(Number(p.editDna?.beatStep ?? 1));
  }, [p.projectId]);
  const [download, Download] = useState<{
    name: string;
    received: number;
    total: number;
  } | null>(null);
  const mic = useRef<null | (() => void)>(null),
    starting = useRef(false),
    held = useRef(false),
    voiceAt = useRef<{ id: string; frame: number } | null>(null),
    log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [entries, err, busy, review]);
  async function send(raw = message, vision = false) {
    if (busy || !raw.trim()) return;
    let base = useProject.getState().project;
    const parent = draft.base === base ? draft.project : undefined;
    let diff: RevisionDiff | undefined;
    const agent = async () => {
      const history = entries
        .filter((e) => e.base.projectId === base.projectId)
        .slice(-10)
        .map((e) => ({
          request: e.request.slice(0, 320),
          response: e.summary.slice(0, 160),
          state: e.state,
          revisionDiff: e.diff,
        }));
      const result = await ipc<unknown>("assistant_edits", {
        message: raw,
        project: parent ?? base,
        context: {
          frame,
          selected: id || null,
          selection: selectedIds(),
          history,
        },
      });
      if (
        result &&
        typeof result === "object" &&
        "project" in result &&
        "diff" in result
      ) {
        const reply = result as {
          project: Project;
          summary: string;
          diff: RevisionDiff;
          issues: number;
        };
        diff = reply.diff;
        return {
          summary:
            reply.summary +
            (reply.issues ? " " + reply.issues + " items to check." : ""),
          ops: [
            { op: "director", label: "Draft edits", project: reply.project },
          ] as Op[],
        };
      }
      if (result && typeof result === "object" && "explanation" in result)
        return { summary: String(result.explanation), ops: [] as Op[] };
      const suggested: Op[] = [];
      for (const item of z
        .array(z.union([op, rhythmOp]))
        .max(200)
        .parse(result)) {
        const tool = rhythmOp.safeParse(item);
        suggested.push(
          tool.success
            ? await analyze(parent ?? base, tool.data, id, ipc, frame)
            : op.parse(item),
        );
      }
      if (parent && suggested.length) {
        const next = produce(parent, (d) => apply(d, suggested, id));
        return {
          summary: "Updated draft",
          ops: [
            { op: "director", project: next, label: "Draft edits" },
          ] as Op[],
        };
      }
      return { summary: "", ops: suggested };
    };
    const id = voiceAt.current?.id ?? s.selected,
      frame = voiceAt.current?.frame ?? s.frame,
      found = locate(base, id);
    voiceAt.current = null;
    B("Preparing edits…");
    E("");
    M("");
    try {
      let ops: Op[] = [],
        summary = "";
      const recipe = recipeFor(raw);
      const skill = /silence.*retake|retake.*silence/i.test(raw)
        ? "cleanup"
        : /kinetic|word.?pop/i.test(raw) && /caption/i.test(raw)
          ? "captions"
          : /kick/i.test(raw) && /scale|pulse/i.test(raw)
            ? "pulse"
            : /auto.?reframe|reframe.*9:16/i.test(raw)
              ? "reframe"
              : /b.?roll/i.test(raw) && /from (the |my )?bin/i.test(raw)
                ? "illustrate"
                : "";
      const drumColors = !vision && drumRequest(raw);
      if (!vision && (plan || parent)) {
        B("Planning against your timeline…");
        ({ summary, ops } = await agent());
      } else if (drumColors) {
        const hits = await analyze(
          base,
          { op: "detect_beats" },
          id,
          ipc,
          frame,
        );
        const draft = produce(base, (d) => {
          const count = drumMarkers(d, hits, drumColors);
          summary =
            "Color " + count + (count === 1 ? " drum marker" : " drum markers");
        });
        ops = [{ op: "director", project: draft, label: summary }];
      } else if (!vision && fitRequest(raw)) {
        const draft = produce(base, (d) => {
          const last = fitCuts(d);
          summary =
            "Fit the four rightmost MP4 shots to the first audio cut at " +
            time(last, d.fps);
        });
        ops = [{ op: "director", project: draft, label: summary }];
      } else if (skill && !vision && recipe !== "macro.story_cut") {
        if (!found) throw Error("Select a timeline clip first");
        const c = found.c;
        let draft: Project;
        if (skill === "cleanup" || skill === "captions") {
          const words = await wordsFor(base, c),
            spans = transcript(base, c, words);
          summary =
            skill === "cleanup"
              ? "Ripple speech cuts with audio crossfades"
              : "Bold Pop captions";
          draft = produce(base, (d) => {
            (d.transcripts ??= {})[c.assetId!] = words;
            if (skill === "cleanup")
              ripple(
                d,
                id,
                cleanup(base, c, spans),
                Math.min(2, Math.floor(0.08 * d.fps)),
              );
            else kinetic(d, spans, 2);
          });
        } else if (skill === "pulse") {
          const a = audioSources(base).find(
            (a) =>
              a.start < c.start + c.duration && a.start + a.duration > c.start,
          );
          if (!a) throw Error("Place music under the shot first");
          const hits = await beatsFor(base, a, ipc);
          draft = produce(base, (d) => {
            bind(d, id, a.id, hits, pulseDefaults);
            if (/halation/i.test(raw))
              bind(d, id, a.id, hits, {
                ...pulseDefaults,
                target: "halation",
                amount: 22,
              });
          });
          summary =
            "Pulse scale on detected kicks" +
            (/halation/i.test(raw) ? " and add subtle halation" : "");
        } else if (skill === "reframe") {
          if (/sequence|entire|whole|all clips/i.test(raw)) {
            const applyPortrait = await portraitSequence(base, ipc);
            draft = produce(base, applyPortrait);
            summary = "Track each visible video shot in 9:16";
          } else {
            const path = await trackSource(base, c, c.x, c.y, ipc);
            draft = produce(base, (d) => pin(d, id, "", path));
            summary = "Follow center subject in 9:16";
          }
        } else {
          const options = base.assets.filter(
            (a) => a.id !== c.assetId && a.kind === "video",
          );
          if (!options.length) throw Error("Import a second video for B-roll");
          draft = produce(base, (d) => {
            const lane = track("visual");
            let pos = c.start;
            for (const asset of options) {
              const length = Math.min(
                Math.round(asset.durationSec * d.fps),
                Math.round(3 * d.fps),
                c.start + c.duration - pos,
              );
              if (length <= 0) break;
              lane.clips.push({
                ...clip(asset.name, pos, length),
                assetId: asset.id,
              });
              pos += length;
            }
            d.tracks.push(lane);
          });
          summary = "Overlay silent B-roll in bin order";
        }
        ops = [{ op: "director", project: draft, label: summary }];
      } else if (recipe && !vision) {
        if (
          recipe === "macro.story_cut" ||
          recipe === "macro.beat_montage" ||
          recipe === "match" ||
          recipe === "assemble" ||
          (recipe === "compound" && /match|b.roll/i.test(raw))
        ) {
          const semantic = /close.?up|framing|subject|lighting/i.test(raw);
          const ids = new Set(
            base.tracks
              .filter((t) => t.kind === "visual" && !t.muted)
              .flatMap((t) => t.clips.map((c) => c.assetId)),
          );
          for (const a of base.assets.filter(
            (a) =>
              (recipe === "macro.story_cut" || ids.has(a.id)) &&
              a.kind === "video",
          )) {
            const existing = base.shotIndex?.[a.id];
            if (
              existing?.length &&
              (!semantic || existing.every((v) => v.framing))
            )
              continue;
            B(
              (semantic ? "Indexing with Gemini · " : "Indexing locally · ") +
                a.name,
            );
            const shots = await ipc<import("./model").Shot[]>("index_shots", {
              id: a.id,
              fps: base.fps,
              semantic,
              existing,
            });
            if (useProject.getState().project !== base)
              throw Error(
                "Timeline changed while indexing. Retry with the current cut.",
              );
            edit((d) => {
              d.shotIndex ??= {};
              d.shotIndex[a.id] = shots;
            });
            base = useProject.getState().project;
          }
        }
        B("Measuring audio and checking cuts...");
        const stride = Number(
          raw.match(/every (\d+)(?:nd|th|rd)? beat/i)?.[1] || step,
        );
        const reply = await ipc<{ summary: string; project: Project }>(
          "director",
          {
            project: base,
            ids: selectedIds(),
            recipe,
            checkFrames: spotCheck,
            prompt: raw,
            strength,
            stride: Math.max(1, stride),
            half: stride === 0.5 || /half.beat/i.test(raw),
          },
        );
        summary = reply.summary;
        ops = [
          {
            op: "director",
            label:
              recipe === "compound"
                ? "Combined timeline edit"
                : recipes.find((r) => r[0] === recipe)![1],
            project: reply.project,
          },
        ];
      } else if (vision) {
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
      else if (
        /^(generate|add|transcribe) captions|^clean fillers and pauses/i.test(
          raw,
        )
      ) {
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
        const timed = words
          .filter((w) => w.word.trim())
          .map((w) => {
            const a = Math.round((w.start * p.fps) / c.speed),
              b = Math.round((w.end * p.fps) / c.speed);
            return {
              word: w.word.trim(),
              start: Math.max(
                c.start,
                c.start + (c.reverse ? c.duration - b : a),
              ),
              end: Math.min(
                c.start + c.duration,
                c.start + (c.reverse ? c.duration - a : b),
              ),
            };
          })
          .filter((w) => w.start < c.start + c.duration)
          .sort((a, b) => a.start - b.start);
        if (!timed.length) throw Error("No speech detected in this clip");
        if (/^clean fillers and pauses/i.test(raw)) {
          const cuts: { frame: number; end: number }[] = [];
          for (let i = 0; i < timed.length; i++) {
            const w = timed[i],
              prev = timed[i - 1];
            if (prev && w.start - prev.end >= p.fps * 0.8)
              cuts.push({
                frame: prev.end + Math.round(0.12 * p.fps),
                end: w.start - Math.round(0.12 * p.fps),
              });
            if (/^(?:um+|uh+|erm+)[.,!?]?$/i.test(w.word))
              cuts.push({ frame: w.start, end: w.end });
          }
          for (const r of cuts.filter((r) => r.end > r.frame).reverse())
            ops.push({ op: "removeRange", id: c.id, ...r });
          summary = ops.length
            ? "Review filler and pause cuts"
            : "No fillers or long pauses found";
        } else {
          for (let i = 0; i < timed.length; i++) {
            const w = timed[i];
            const stop = Math.min(
              c.start + c.duration,
              timed[i + 1]?.start ?? Infinity,
              Math.max(w.start + 1, w.end),
            );
            if (stop > w.start)
              ops.push({
                op: "title",
                caption: true,
                text: w.word,
                frame: w.start,
                duration: stop - w.start,
              });
          }
        }
      } else {
        const local = /^(?:detect|find) (?:the )?beats[.!]?$/i.test(raw)
          ? "detect_beats"
          : /^(?:add )?(?:screen|camera) shake (?:on|to) (?:the )?beat(?:s)?(?: with the song)?[.!]?$/i.test(
                raw,
              )
            ? "add_camera_shake"
            : /^(?:add )?beat pulse[.!]?$/i.test(raw)
              ? "beat_pulse"
              : /^duck (?:the )?music under (?:the )?dialogue[.!]?$/i.test(raw)
                ? "auto_duck_audio"
                : null;
        if (local) ops = [await analyze(base, { op: local }, id, ipc, frame)];
        else {
          ({ summary, ops } = await agent());
        }
      }
      if (useProject.getState().project !== base)
        throw Error("The timeline changed. Send the request again.");
      if (parent && ops.length) dismissDraft();
      const candidate = produce(base, (d) => apply(d, ops, id));
      if (ops.length)
        useDraft.setState({
          base,
          candidate:
            ops.length === 1 && ops[0].op === "director"
              ? ops[0].project
              : candidate,
          project: undefined,
        });
      L((v) => [
        ...v.slice(-29),
        {
          diff,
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
      Download(null);
    }
  }
  useEffect(() => {
    const fn = (e: Event) =>
      void send(
        (e as CustomEvent).detail === "cleanup"
          ? "Clean fillers and pauses"
          : "Generate captions",
      );
    window.addEventListener("mortar-captions", fn);
    return () => window.removeEventListener("mortar-captions", fn);
  }, [s.selected, p, busy]);
  useEffect(() => {
    const off = window.__TAURI__.event.listen<{
      name: string;
      received: number;
      total: number;
    }>("speech-download", (e) =>
      Download(e.payload.received < e.payload.total ? e.payload : null),
    );
    return () => {
      void off.then((f) => f());
    };
  }, []);
  async function dictate(fromKey = false) {
    if (mic.current) {
      if (!fromKey) mic.current();
      return;
    }
    if (starting.current || busy) return;
    starting.current = true;
    E("");
    const st = useUI.getState();
    const at = { frame: st.frame, id: st.selected };
    voiceAt.current = at;
    try {
      B("Preparing speech…");
      await ipc("prepare_speech");
      if (fromKey && !held.current) return;
      const stop = await recordPCM(
        async (bytes) => {
          mic.current = null;
          V(false);
          B("Transcribing…");
          try {
            const words = await ipc<{ word: string }[]>("dictate", {
              bytes: Array.from(bytes),
            });
            if (!words.length) throw Error("No speech detected");
            M(words.map((w) => w.word).join(" "));
            voiceAt.current = at;
          } catch (e) {
            E(String(e));
          } finally {
            B("");
            Download(null);
          }
        },
        (e) => {
          mic.current = null;
          V(false);
          B("");
          E(String(e));
        },
      );
      mic.current = stop;
      V(true);
      if (fromKey && !held.current) stop();
    } catch (e) {
      E(String(e));
    } finally {
      starting.current = false;
      B("");
      Download(null);
    }
  }
  useEffect(() => {
    let holdTimer: number | undefined;
    const down = (e: KeyboardEvent) => {
      if (
        e.code !== "Space" ||
        e.ctrlKey ||
        !e.altKey ||
        e.metaKey ||
        e.repeat ||
        document.querySelector("dialog[open]") ||
        (e.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable]",
        )
      )
        return;
      e.preventDefault();
      held.current = true;
      holdTimer = window.setTimeout(() => {
        if (held.current) void dictate(true);
      }, 230);
    };
    const up = () => {
      window.clearTimeout(holdTimer);
      if (held.current) {
        held.current = false;
        mic.current?.();
      }
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.code === "Space" || e.key === "Alt") up();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", up);
    return () => {
      window.clearTimeout(holdTimer);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", up);
    };
  }, [busy]);
  return (
    <aside className="assistant3">
      <header>
        <strong>Assistant</strong>
        <span title={selected?.c.name}>
          {selected?.c.name || "Whole sequence"}
        </span>
      </header>
      <div className="thread3" ref={log}>
        <label
          className="check plan-edit"
          title="Use the selected AI provider for multi-step edits, including custom prompts that resemble a local recipe"
        >
          <input
            type="checkbox"
            checked={plan}
            onChange={(e) => setPlan(e.target.checked)}
          />
          Plan with project context
        </label>
        <details className="director-tools">
          <summary>Director · Shot tools and recipes</summary>
          <PromptRecipes
            message={message}
            busy={!!busy}
            run={(s) => void send(s)}
          />
          <TemplateTools />
          <small>
            Motion indexing stays local. Requests for close-ups, framing,
            subjects or lighting send contact sheets to your Gemini provider.
          </small>
          <label>
            <input
              type="checkbox"
              checked={spotCheck}
              onChange={(e) => CheckFrames(e.target.checked)}
            />{" "}
            Check edited frames locally
          </label>
          <label>
            Impact {strength.toFixed(1)}
            <input
              aria-label="Impact"
              type="range"
              min="0"
              max="2"
              step="0.1"
              value={strength}
              onChange={(e) => Strength(+e.target.value)}
            />
          </label>
          <label>
            Cut every{" "}
            <select value={step} onChange={(e) => Step(+e.target.value)}>
              {[0.5, 1, 2, 4, 8].map((n) => (
                <option value={n} key={n}>
                  {n} beat{n === 1 ? "" : "s"}
                </option>
              ))}
            </select>
          </label>
          {recipes.map(([key, title, hint]) => (
            <button
              key={key}
              type="button"
              disabled={!!busy}
              title={hint}
              onClick={() => void send(title)}
            >
              {title}
              <small>{hint}</small>
            </button>
          ))}
        </details>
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
                <button
                  onClick={() => {
                    if (p !== entry.base) {
                      E("The timeline changed. Send the request again.");
                      return;
                    }
                    try {
                      const ops = entry.ops.filter((_, j) => entry.included[j]);
                      const candidate =
                        ops.length === 1 && ops[0].op === "director"
                          ? ops[0].project
                          : produce(entry.base, (d) =>
                              apply(d, ops, entry.scope),
                            );
                      useDraft.setState({
                        base: entry.base,
                        candidate,
                        project: undefined,
                      });
                      R(i);
                    } catch (e) {
                      E(String(e));
                    }
                  }}
                >
                  Review changes
                </button>
              ) : (
                <>
                  {entry.ops.map((o, j) =>
                    entry.included[j] && o.op === "director" ? (
                      <div key={j} className="draft-review">
                        <TimelineDiff base={entry.base} draft={o.project} />
                        {entry.diff && (
                          <small>
                            {entry.diff.changes
                              .map((row) =>
                                Array.isArray(row)
                                  ? row.flat().join(" · ")
                                  : "",
                              )
                              .join(" / ")}
                          </small>
                        )}
                        <button
                          type="button"
                          disabled={p !== entry.base}
                          aria-pressed={draft.project === o.project}
                          onClick={() => {
                            ui({ playing: false });
                            if (draft.project === o.project)
                              useDraft.setState({ project: undefined });
                            else
                              useDraft.setState({
                                base: p,
                                project: o.project,
                                candidate: o.project,
                              });
                          }}
                        >
                          {draft.project === o.project
                            ? "Show original"
                            : "Preview draft"}
                        </button>
                      </div>
                    ) : null,
                  )}
                  {entry.ops.map((o, j) => (
                    <label className="check" key={j}>
                      <input
                        type="checkbox"
                        checked={entry.included[j]}
                        onChange={() => {
                          const selected = entry.ops.filter((_, k) =>
                            k === j ? !entry.included[k] : entry.included[k],
                          );
                          try {
                            const candidate = produce(entry.base, (d) =>
                              apply(d, selected, entry.scope),
                            );
                            useDraft.setState({
                              base: entry.base,
                              candidate,
                              project: draft.project ? candidate : undefined,
                            });
                          } catch {
                            dismissDraft();
                          }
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
                          );
                        }}
                      />
                      {o.op === "automation" || o.op === "director"
                        ? o.label
                        : o.op}{" "}
                      {"frame" in o ? "· " + o.frame + "f" : ""}
                    </label>
                  ))}
                  <button
                    onClick={() => {
                      dismissDraft();
                      if (useProject.getState().project !== entry.base) {
                        E("The timeline changed. Send the request again.");
                        return;
                      }
                      if (
                        edit((d) => {
                          apply(
                            d,
                            entry.ops.filter((_, j) => entry.included[j]),
                            entry.scope,
                          );
                          d.editDna = {
                            ...d.editDna,
                            accepted: Number(d.editDna?.accepted || 0) + 1,
                            impact: strength,
                            beatStep: step,
                          };
                        })
                      )
                        L((v) =>
                          v.map((e, n) =>
                            n === i
                              ? {
                                  ...e,
                                  state: "Applied",
                                  applied: useProject.getState().project,
                                }
                              : e,
                          ),
                        );
                    }}
                  >
                    Keep selected
                  </button>
                  <button
                    onClick={() => {
                      dismissDraft();
                      L((v) =>
                        v.map((e, n) =>
                          n === i ? { ...e, state: "Reverted" } : e,
                        ),
                      );
                    }}
                  >
                    Revert
                  </button>
                </>
              ))}
            {entry.state === "Applied" && entry.applied === p && (
              <button
                onClick={() => {
                  historyStep("undo");
                  L((v) =>
                    v.map((e, n) => (i === n ? { ...e, state: "Undone" } : e)),
                  );
                }}
              >
                Undo
              </button>
            )}
            {entry.state !== "pending" && <small>{entry.state}</small>}
          </article>
        ))}
        {busy && <p role="status">{busy}</p>}
        {download && (
          <label>
            Downloading {download.name}
            <progress value={download.received} max={download.total} />
            {Math.round((download.received / download.total) * 100)}%
          </label>
        )}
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
        {message && voiceAt.current && (
          <small title="Dictation playhead position">
            {time(voiceAt.current.frame, p.fps)}
          </small>
        )}
        <input
          aria-label="Assistant message"
          placeholder={
            voiceAt.current
              ? "Dictated at frame " + voiceAt.current.frame
              : "Message"
          }
          value={message}
          onChange={(e) => M(e.target.value)}
        />
        <button
          type="button"
          disabled={!!busy}
          title="Hold Alt+Space to dictate"
          data-recording={recording}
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
