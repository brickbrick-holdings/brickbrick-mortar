import { bands } from "./bus";
import { Graph } from "./Controls";
import { clip, end } from "./model";
import { beginTransaction, commitTransaction } from "./session";
import { useMemo, useState } from "react";
import { Isolation } from "./Isolation";
import { useEffect, useRef } from "react";
import { flat, readChannel } from "./bus";
import { edit, useProject, useUI } from "./session";
import type { Strip, Track } from "./model";
function Levels({ id }: { id: string }) {
  const el = useRef<HTMLDivElement>(null),
    playing = useUI((s) => s.playing);
  useEffect(() => {
    const target = el.current!,
      buf = new Float32Array(32768);
    const tick = () => {
      const { peaks, loudness } = readChannel(id, buf);
      for (let i = 0; i < 2; i++) {
        const v = peaks[i] ?? -Infinity,
          node = target.children[i] as HTMLElement;
        node.style.transform =
          "scaleY(" + Math.max(0, Math.min(1, 1 + v / 60)) + ")";
        node.style.background =
          v >= 0 ? "#ec6247" : v >= -6 ? "#edb45e" : "#5db697";
        node.title = (i ? "R " : "L ") + v.toFixed(1) + " dBFS";
      }
      target.children[2].textContent = loudness + " LUFS";
    };
    const timer = playing ? setInterval(tick, 60) : setTimeout(tick, 480);
    tick();
    return () => clearTimeout(timer);
  }, [playing, id]);
  return (
    <div
      className="levels9"
      aria-label="Stereo peaks and momentary loudness"
      ref={el}
    >
      <i />
      <i />
      <output />
    </div>
  );
}
function Channel({
  track,
  label,
  mix = flat,
}: {
  track?: Track;
  label: string;
  mix?: Strip;
}) {
  const rack = useRef<HTMLDialogElement>(null);
  const change = (delta: Partial<Strip>) =>
    edit((p) => {
      const next = { ...mix, ...delta };
      if (track) p.tracks.find((t) => t.id === track.id)!.mix = next;
      else p.master = next;
    });
  const flag = (k: "muted" | "solo") =>
    edit((p) => {
      const t = p.tracks.find((t) => t.id === track?.id)!;
      t[k] = !t[k];
    });
  return (
    <section className="channel9" aria-label={label + " channel"}>
      <header>
        <b>{label}</b>
        <button
          aria-label={"Mute " + label}
          aria-pressed={track ? track.muted : !!mix.mute}
          onClick={() => (track ? flag("muted") : change({ mute: !mix.mute }))}
        >
          M
        </button>
        {track && (
          <button
            aria-label={"Solo " + label}
            aria-pressed={track.solo}
            onClick={() => flag("solo")}
          >
            S
          </button>
        )}
      </header>
      <div className="strip9">
        <input
          aria-label={label + " fader"}
          type="range"
          min={-60}
          max={12}
          step={0.1}
          value={mix.db}
          onChange={(e) => change({ db: e.currentTarget.valueAsNumber })}
          onDoubleClick={() => change({ db: 0 })}
        />
        <Levels id={track?.id || ""} />
        <div>
          <label className="pan9" title={"Pan " + Math.round(mix.pan * 100)}>
            <i style={{ transform: "rotate(" + mix.pan * 135 + "deg)" }} />
            <input
              type="range"
              aria-label={label + " pan"}
              min={-1}
              max={1}
              step={0.01}
              value={mix.pan}
              onChange={(e) => change({ pan: e.currentTarget.valueAsNumber })}
              onDoubleClick={() => change({ pan: 0 })}
            />
          </label>
          <button
            title="Toggle five-band EQ"
            aria-pressed={mix.eq}
            onClick={() => change({ eq: !mix.eq })}
          >
            EQ
          </button>
          <button
            title="3:1 compression above -12 dB"
            aria-pressed={mix.compressor}
            onClick={() => change({ compressor: !mix.compressor })}
          >
            Comp
          </button>
        </div>
      </div>
      {track && (
        <Isolation
          value={mix.isolation}
          change={(isolation) => change({ isolation })}
        />
      )}
      <small>{mix.db.toFixed(1)} dB</small>
      <button onClick={() => rack.current?.showModal()}>Inserts</button>
      <dialog
        ref={rack}
        className="modal3 rack14"
        aria-label={label + " inserts"}
      >
        <header>
          <h2>{label} · Inserts &amp; sends</h2>
          <button onClick={() => rack.current?.close()}>Done</button>
        </header>
        <Rack mix={mix} change={change} />
      </dialog>
    </section>
  );
}
export function Mixer() {
  const tracks = useProject((s) => s.project.tracks),
    master = useProject((s) => s.project.master);
  return (
    <section className="mixer9" aria-label="Track mixer">
      {tracks
        .filter((t) => t.kind === "audio")
        .map((t, i) => (
          <Channel key={t.id} label={"A" + (i + 1)} track={t} mix={t.mix} />
        ))}
      <Channel label="Master" mix={master} />
    </section>
  );
}

const names = ["High pass", "Low shelf", "Low mid", "High mid", "High shelf"];
const xFreq = (hz: number) => 12 + Math.log10(hz / 20) * 112;
const yDb = (db: number) => 94 - db * 4;
let analysis: OfflineAudioContext | undefined;
function response(data: number[][]) {
  const ctx = (analysis ??= new OfflineAudioContext(1, 128, 48000));
  const freq = Float32Array.from(
    { length: 169 },
    (_, i) => 20 * 10 ** (i / 56),
  );
  const mag = new Float32Array(freq.length),
    phase = new Float32Array(freq.length);
  const gains = new Float32Array(freq.length);
  data.forEach(([f, g, q], i) => {
    const node = ctx.createBiquadFilter();
    node.type = (
      ["highpass", "lowshelf", "peaking", "peaking", "highshelf"] as const
    )[i];
    node.frequency.value = f;
    node.gain.value = g;
    node.Q.value = i ? q : 20 * Math.log10(q);
    node.getFrequencyResponse(freq, mag, phase);
    mag.forEach((v, j) => (gains[j] += 20 * Math.log10(Math.max(0.0001, v))));
  });
  return Array.from(
    gains,
    (g, i) => 12 + i * 2 + "," + Math.min(181, yDb(g)),
  ).join(" ");
}
function Rack({
  mix,
  change,
}: {
  mix: Strip;
  change: (v: Partial<Strip>) => void;
}) {
  const [selected, S] = useState(2),
    drag = useRef(-1),
    points = mix.bands ?? bands;
  const project = useProject((s) => s.project),
    frame = useUI((s) => s.frame);
  const path = useMemo(() => response(points), [points]);
  const update = (i: number, values: number[]) =>
    change({ eq: true, bands: points.map((pt, j) => (j === i ? values : pt)) });
  const finish = (cancel = false) => {
    if (drag.current >= 0) commitTransaction(cancel);
    drag.current = -1;
  };
  const lane = {
    ...clip("Bus", 0, Math.max(2, end(project))),
    curves: mix.curves,
  };
  return (
    <>
      <div className="seg14">
        {(["eq", "dynamics", "limiter"] as const).map((k, i) => (
          <button
            key={k}
            aria-pressed={!!mix[k]}
            onClick={() => change({ [k]: !mix[k] })}
          >
            {["5-band EQ", "Multiband", "True peak"][i]}
          </button>
        ))}
      </div>
      <svg
        viewBox="0 0 360 200"
        aria-label="Parametric EQ"
        onPointerUp={() => finish()}
        onPointerCancel={() => finish(true)}
        onLostPointerCapture={() => finish(true)}
        onPointerMove={(e) => {
          const i = drag.current;
          if (i < 0) return;
          const r = e.currentTarget.getBoundingClientRect(),
            x = (360 * (e.clientX - r.left)) / r.width,
            y = (200 * (e.clientY - r.top)) / r.height;
          update(i, [
            Math.round(20 * 10 ** Math.min(3, Math.max(0, (x - 12) / 112))),
            i
              ? Math.max(-18, Math.min(18, Math.round((94 - y) * 2.5) / 10))
              : 0,
            points[i][2],
          ]);
        }}
      >
        {[20, 100, 1000, 10000, 20000].map((f) => (
          <g key={f}>
            <path d={"M" + xFreq(f) + " 6v175"} />
            <text textAnchor="middle" x={xFreq(f)} y={196}>
              {f >= 1000 ? f / 1000 + "k" : f}
            </text>
          </g>
        ))}
        {[-12, 0, 12].map((v) => (
          <path d={"M12 " + yDb(v) + "h336"} key={v} />
        ))}
        <polyline
          points={path}
          stroke="var(--sel)"
          fill="none"
          strokeWidth={1.8}
        />
        {points.map(([f, g], i) => (
          <circle
            key={i}
            aria-label={names[i]}
            fill={i === selected ? "var(--accent)" : "var(--ink)"}
            stroke="var(--well)"
            cx={xFreq(f)}
            cy={yDb(i ? g : -3)}
            r={6}
            onPointerDown={(e) => {
              S(i);
              drag.current = i;
              beginTransaction();
              e.currentTarget.ownerSVGElement!.setPointerCapture(e.pointerId);
            }}
          />
        ))}
      </svg>
      <select
        value={selected}
        aria-label="Band"
        onChange={(e) => S(+e.target.value)}
      >
        {names.map((n, i) => (
          <option key={n} value={i}>
            {n}
          </option>
        ))}
      </select>
      {["Frequency (Hz)", "Gain (dB)", "Q"].map((n, j) =>
        (j === 1 && !selected) ||
        (j === 2 && [1, 4].includes(selected)) ? null : (
          <label key={n}>
            {n}
            <input
              type="range"
              min={[20, -18, 0.1][j]}
              max={[20000, 18, 12][j]}
              step={j ? 0.1 : 1}
              value={points[selected][j]}
              onChange={(e) =>
                update(
                  selected,
                  points[selected].map((v, k) =>
                    k === j ? +e.target.value : v,
                  ),
                )
              }
            />
            <output>{+points[selected][j].toFixed(2)}</output>
          </label>
        ),
      )}
      {(["room", "delay", "bpm"] as const).map((k, i) => (
        <label key={k}>
          {["Room send", "Delay · ⅛", "Tempo (BPM)"][i]}
          <input
            type="range"
            min={i === 2 ? 30 : 0}
            max={i === 2 ? 300 : 1}
            step={i === 2 ? 1 : 0.01}
            value={mix[k] ?? (i === 2 ? 120 : 0)}
            onChange={(e) => change({ [k]: +e.target.value })}
          />
          <output>{mix[k] ?? (i === 2 ? 120 : 0)}</output>
        </label>
      ))}
      <Graph
        gain
        c={lane}
        frame={frame}
        write={(_, curves) => change({ curves: curves as Strip["curves"] })}
      />
    </>
  );
}
