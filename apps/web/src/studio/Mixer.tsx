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
            title="80 Hz low cut"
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
