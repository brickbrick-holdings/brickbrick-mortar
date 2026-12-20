import { useUI } from "./session";
import { useRef, useEffect } from "react";
import { prepareRack, route, voiceInsert } from "./bus";
import type { Clip, Strip } from "./model";
let meter:
  | { master: GainNode; left: AnalyserNode; right: AnalyserNode }
  | undefined;
let guard: AudioWorkletNode | undefined;
let voiceModule: WebAssembly.Module | undefined;
let ready: Promise<void> | undefined;
export function armTransport() {
  guard?.port.postMessage("transport");
}
export function prepareTransport(ctx: AudioContext) {
  bus(ctx);
  return ready;
}
function bus(ctx: AudioContext) {
  if (meter) return meter;
  const master = ctx.createGain(),
    split = ctx.createChannelSplitter(2),
    left = ctx.createAnalyser(),
    right = ctx.createAnalyser();
  master.channelCount = 2;
  master.channelCountMode = "explicit";
  const output = ctx.createGain();
  output.connect(ctx.destination);
  const connect = async () => {
    try {
      await ctx.audioWorklet.addModule("./transport-worklet.js");
      await prepareRack(ctx).catch(() =>
        useUI.setState({
          status: "Mixer worklet unavailable. Using basic audio monitoring.",
        }),
      );
      try {
        await ctx.audioWorklet.addModule("./voice-worklet.js");
        voiceModule = await WebAssembly.compile(
          await (await fetch("./voice.wasm")).arrayBuffer(),
        );
      } catch {
        voiceModule = undefined;
      }
      guard = new AudioWorkletNode(ctx, "mortar-transport", {
        channelCount: 2,
        channelCountMode: "explicit",
        outputChannelCount: [2],
      });
      guard.onprocessorerror = () => {
        master.disconnect(guard!);
        guard?.disconnect();
        guard = undefined;
        master.connect(output);
      };
      master.connect(guard).connect(output);
    } catch {
      // Older webviews still have the sample-scheduled GainNode ramps.
      master.connect(output);
    }
  };
  ready = connect();
  master.connect(split);
  split.connect(left, 0);
  split.connect(right, 1);
  left.fftSize = right.fftSize = 1024;
  return (meter = { master, left, right });
}
export function channelStrip(
  ctx: AudioContext,
  node: MediaElementAudioSourceNode,
  gain: GainNode,
) {
  const input = ctx.createGain();
  input.channelCount = 2;
  input.channelCountMode = "explicit";
  node.connect(input);
  let voice: AudioWorkletNode | undefined,
    strength = 0;
  const split = ctx.createChannelSplitter(2),
    merge = ctx.createChannelMerger(2);
  const insert = voiceInsert(ctx, input, split);
  const weights = [0, 1, 2, 3].map((i) => {
    const w = ctx.createGain();
    split.connect(w, Math.floor(i / 2));
    w.connect(merge, 0, i % 2);
    return w;
  });
  merge.connect(gain);
  let target: GainNode | undefined;
  let last = "";
  return {
    set(c: Clip, id: string, mix?: Strip, master?: Strip, frame = 0) {
      insert.set(c.voiceMaster);
      const amount = 1 - (1 - (c.isolation || 0)) * (1 - (mix?.isolation || 0));
      if (amount !== strength) {
        strength = amount;
        if (!amount && voice) {
          node.disconnect();
          voice.disconnect();
          voice = undefined;
          node.connect(input);
        } else if (voice) voice.port.postMessage(amount);
        else if (voiceModule) {
          voice = new AudioWorkletNode(ctx, "mortar-voice", {
            channelCount: 2,
            channelCountMode: "explicit",
            outputChannelCount: [2],
            processorOptions: { module: voiceModule, strength: amount },
          });
          voice.onprocessorerror = () => {
            node.disconnect();
            voice?.disconnect();
            node.connect(input);
            useUI.setState({
              status:
                "Voice preview unavailable. Export still uses local isolation.",
            });
          };
          node.disconnect();
          node.connect(voice).connect(input);
        } else
          useUI.setState({
            status:
              "Voice preview unavailable. Export still uses local isolation.",
          });
      }
      const dest = route(ctx, bus(ctx).master, id, mix, master, frame);
      if (target !== dest) {
        gain.disconnect();
        gain.connect(dest);
        target = dest;
      }
      const key = c.fill + "/" + c.pan;
      if (last === key) return;
      last = key;
      const levels =
        c.fill === "mono"
          ? [0.5, 0.5, 0.5, 0.5]
          : c.fill === "leftFromRight"
            ? [0, 0, 1, 1]
            : c.fill === "rightFromLeft"
              ? [1, 1, 0, 0]
              : [1, 0, 0, 1];
      weights.forEach(
        (w, i) =>
          (w.gain.value =
            levels[i] *
            (i % 2 ? 1 + Math.min(0, c.pan) : 1 - Math.max(0, c.pan))),
      );
    },
    disconnect() {
      voice?.disconnect();
      insert.disconnect();
      split.disconnect();
      merge.disconnect();
      weights.forEach((w) => w.disconnect());
    },
  };
}
export function VU() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!,
      g = c.getContext("2d")!,
      samples = new Float32Array(1024),
      hold = [0, 0];
    let raf = 0,
      then = 0;
    let settle = 0;
    const draw = (now: number) => {
      raf = 0;
      if (now - then > 32) {
        then = now;
        g.clearRect(0, 0, c.width, c.height);
        [meter?.left, meter?.right].forEach((an, i) => {
          let level = 0;
          if (an) {
            an.getFloatTimeDomainData(samples);
            for (const x of samples) level = Math.max(level, Math.abs(x));
          }
          if (level >= 1) hold[i] = now + 900;
          const v = Math.max(
            0,
            Math.min(1, (20 * Math.log10(level || 1e-9) + 54) / 54),
          );
          const y = i * 12;
          g.fillStyle =
            getComputedStyle(c).getPropertyValue("--meter-label").trim() ||
            getComputedStyle(c).color;
          g.font = "9px sans-serif";
          g.fillText(i ? "R" : "L", 0, y + 8);
          g.fillStyle = getComputedStyle(c).getPropertyValue("--meter-trough");
          g.fillRect(10, y + 2, 48, 6);
          g.fillStyle = v > 0.9 ? "#f3b055" : "#72bc92";
          g.fillRect(10, y + 2, 48 * v, 6);
          g.fillStyle = hold[i] > now ? "#ef5439" : "#443d3b";
          g.fillRect(61, y + 2, 4, 6);
        });
      }
      if (useUI.getState().playing || now < settle)
        raf = requestAnimationFrame(draw);
    };
    const off = useUI.subscribe((a, b) => {
      if (a.playing !== b.playing) {
        settle = performance.now() + 950;
        if (!raf) raf = requestAnimationFrame(draw);
      }
    });
    raf = requestAnimationFrame(draw);
    return () => {
      off();
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <canvas
      className="stereo-meter"
      width={66}
      height={22}
      ref={ref}
      aria-label="Stereo peak meter"
      title="Left and right peaks, -54 to 0 dBFS"
    />
  );
}
export function Grades({ clips }: { clips: Clip[] }) {
  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      style={{ position: "absolute" }}
    >
      <defs>
        {clips
          .filter(
            (c) =>
              c.exposure ||
              c.contrast !== 1 ||
              c.saturation !== 1 ||
              c.temperature,
          )
          .map((c) => {
            const a = 2 ** c.exposure * c.contrast,
              off = 0.5 * (1 - c.contrast),
              temp = (c.temperature * 32) / 255,
              s = c.saturation,
              l = (1 - s) * 0.2126,
              m = (1 - s) * 0.7152,
              n = (1 - s) * 0.0722;
            return (
              <filter
                key={c.id}
                id={"grade-" + c.id}
                colorInterpolationFilters="sRGB"
              >
                <feColorMatrix
                  values={[
                    a,
                    0,
                    0,
                    0,
                    off + temp,
                    0,
                    a,
                    0,
                    0,
                    off,
                    0,
                    0,
                    a,
                    0,
                    off - temp,
                    0,
                    0,
                    0,
                    1,
                    0,
                  ].join(" ")}
                />
                <feColorMatrix
                  values={[
                    l + s,
                    m,
                    n,
                    0,
                    0,
                    l,
                    m + s,
                    n,
                    0,
                    0,
                    l,
                    m,
                    n + s,
                    0,
                    0,
                    0,
                    0,
                    0,
                    1,
                    0,
                  ].join(" ")}
                />
              </filter>
            );
          })}
      </defs>
    </svg>
  );
}

export const rampSeconds = 0.008;
export const silence = 0.0001;
export function fadeBeforePause(gain: AudioParam, t: number) {
  gain.linearRampToValueAtTime(silence, t + rampSeconds);
  gain.setValueAtTime(0, t + rampSeconds + 0.0001);
}
