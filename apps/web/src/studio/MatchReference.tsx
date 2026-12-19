import { useEffect, useState } from "react";
import { type Clip, type Project, locate } from "./model";
import { edit, error, ipc, useProject, ui } from "./session";
type Result = Pick<
  Clip,
  | "exposure"
  | "contrast"
  | "temperature"
  | "saturation"
  | "wheels"
  | "intensity"
  | "look"
> & { refinement?: "applied" | "fallback" };
export function MatchReference({
  c,
  p,
  at,
}: {
  c: Clip;
  p: Project;
  at: number;
}) {
  const [source, choose] = useState(""),
    [refAt, seek] = useState(0),
    [lut, table] = useState(true),
    [vision, available] = useState(""),
    [refine, ai] = useState(false),
    [busy, work] = useState(false);
  useEffect(() => {
    void ipc<{
      managed: boolean;
      configured: string[];
      provider: string;
      localUrl: string;
    }>("get_settings")
      .then((v) =>
        available(
          v.managed
            ? "Mortar Cloud"
            : v.provider === "local" && /\/v1beta\/?$/.test(v.localUrl)
              ? "the local vision endpoint"
              : v.configured.includes("gemini")
                ? "Gemini"
                : "",
        ),
      )
      .catch(() => available(""));
  }, []);
  const other = p.tracks
    .filter((t) => t.kind === "visual")
    .flatMap((t) => t.clips.filter((k) => !!k.assetId));
  const reference = other.find((v) => v.id === source);
  async function run() {
    work(true);
    try {
      const result = await ipc<Result | null>("match_grade", {
        clip: c,
        at,
        fps: p.fps,
        reference: reference ?? null,
        refAt,
        lut,
        refine: !!vision && refine,
      });
      if (!result) return;
      if (useProject.getState().project !== p)
        throw Error("The timeline changed. Match again on the current clip.");
      const { refinement, ...values } = result;
      edit((d) => {
        const h = locate(d, c.id);
        if (!h || h.t.locked) throw Error("Unlock this track first");
        Object.assign(h.c, values, {
          lookName: result.look ? "Reference · 17³" : "",
        });
      });
      ui({
        status:
          refinement === "fallback"
            ? "AI refinement unavailable. Applied the local match."
            : refinement === "applied"
              ? "AI refinement applied. Use A/B in Program to compare."
              : "Matched grade applied. Use A/B in Program to compare.",
      });
    } catch (e) {
      error(e);
    } finally {
      work(false);
    }
  }
  return (
    <fieldset disabled={busy} className="match10">
      <legend>Reference</legend>
      <select
        aria-label="Reference source"
        value={source}
        onChange={(e) => {
          choose(e.target.value);
          seek(0);
        }}
      >
        <option value="">Image from disk</option>
        {other.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name} · {v.start}
          </option>
        ))}
      </select>
      {reference && (
        <label>
          Frame in clip
          <input
            type="number"
            min={0}
            max={reference.duration - 1}
            value={refAt}
            onChange={(e) =>
              seek(
                Math.max(
                  0,
                  Math.min(reference.duration - 1, Math.round(+e.target.value)),
                ),
              )
            }
          />
        </label>
      )}
      <label>
        <input
          type="checkbox"
          checked={lut}
          onChange={(e) => table(e.target.checked)}
        />
        Match tonal curve with LUT
      </label>
      {vision && (
        <label>
          <input
            type="checkbox"
            checked={refine}
            onChange={(e) => ai(e.target.checked)}
          />
          AI Refine Grade
        </label>
      )}
      {vision && refine && (
        <p>Send the reference and graded frame to {vision}.</p>
      )}
      <button onClick={run}>
        {busy
          ? "Matching grade…"
          : reference
            ? "Match Reference Frame"
            : "Match Reference Image"}
      </button>
    </fieldset>
  );
}
