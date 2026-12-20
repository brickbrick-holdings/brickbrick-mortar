import type { Strip } from "./model";
export const flat: Strip = { db: 0, pan: 0, eq: false, compressor: false };
import { at } from "./animation";
export const bands = [
  [80, 0, Math.SQRT1_2],
  [160, 0, 1],
  [750, 0, 1],
  [2800, 0, 1],
  [8500, 0, 1],
];
let module: WebAssembly.Module | undefined;
export async function prepareRack(ctx: AudioContext) {
  await ctx.audioWorklet.addModule("./rack-worklet.js");
  module = await WebAssembly.compile(
    await (await fetch("./rack.wasm")).arrayBuffer(),
  );
}
export function rackParams(s: Strip, frame: number) {
  return [
    s.db + Math.max(-80, Math.min(24, at(s.curves?.gain ?? [], frame)[0])),
    s.pan,
    +!!s.mute,
    +!!s.eq,
    +!!s.compressor,
    +!!s.dynamics,
    +!!s.limiter,
    s.room ?? 0,
    s.delay ?? 0,
    s.bpm ?? 120,
    ...(s.bands ?? bands).flat(),
  ];
}
const curve = Float32Array.from({ length: 16385 }, (_, n) => {
  const x = (n - 8192) / 2048;
  return Math.abs(x) <= 0.25
    ? x
    : Math.sign(x) * 0.25 * Math.cbrt(Math.abs(x) * 4);
});
function channel(ctx: AudioContext, destination: AudioNode) {
  const input = ctx.createGain(),
    filter = ctx.createBiquadFilter(),
    makeUp = ctx.createGain(),
    shape = ctx.createWaveShaper(),
    split = ctx.createChannelSplitter(2),
    merge = ctx.createChannelMerger(2),
    volume = [ctx.createGain(), ctx.createGain()];
  input.channelCount = 2;
  input.channelCountMode = "explicit";
  filter.type = "highpass";
  filter.frequency.value = 80;
  filter.Q.value = -3.0103;
  makeUp.gain.value = 0.25;
  shape.curve = curve;
  makeUp.connect(shape).connect(split);
  const meters = volume.map((v, i) => {
    split.connect(v, i);
    v.connect(merge, 0, i);
    const peak = ctx.createAnalyser(),
      shelf = ctx.createBiquadFilter(),
      bass = ctx.createBiquadFilter(),
      weighted = ctx.createAnalyser();
    peak.fftSize = 1024;
    weighted.fftSize = 32768;
    shelf.type = "highshelf";
    shelf.frequency.value = 1682;
    shelf.gain.value = 4;
    bass.type = "highpass";
    bass.frequency.value = 38;
    bass.Q.value = -6;
    v.connect(peak);
    v.connect(shelf).connect(bass).connect(weighted);
    return { peak, weighted };
  });
  merge.connect(destination);
  let key = "",
    path = "";
  let rack: AudioWorkletNode | undefined;
  const apply = (s = flat, frame = 0) => {
    const params = rackParams(s, frame);
    // A flat strip is exactly unity in the Rust kernel. Keep it on the
    // direct path until a control or automation needs DSP. Once connected,
    // keep the same rack alive across edits to preserve delay and EQ state.
    if (
      module &&
      (rack || s.curves?.gain?.length || params.slice(0, 9).some(Boolean))
    ) {
      const k = params.join(":");
      if (k === key) return;
      if (!rack) {
        rack = new AudioWorkletNode(ctx, "mortar-rack", {
          channelCount: 2,
          channelCountMode: "explicit",
          outputChannelCount: [2],
          processorOptions: { module, params },
        });
        input.disconnect();
        input.connect(rack).connect(split);
        volume.forEach((v) => (v.gain.value = 1));
      } else rack.port.postMessage(params);
      key = k;
      return;
    }
    const next = [s.mute, s.db, s.pan, s.eq, s.compressor].join(":");
    if (key === next) return;
    const wiring = String(s.eq) + String(s.compressor);
    if (path !== wiring) {
      input.disconnect();
      filter.disconnect();
      (s.eq ? input.connect(filter) : input).connect(
        s.compressor ? makeUp : split,
      );
      path = wiring;
    }
    const amplitude = s.mute ? 0 : 10 ** (s.db / 20);
    volume.forEach((v, i) => {
      const target =
        amplitude * (i ? 1 + Math.min(0, s.pan) : 1 - Math.max(0, s.pan));
      if (!key) v.gain.value = target;
      else v.gain.setTargetAtTime(target, ctx.currentTime, 0.004);
    });
    key = next;
  };
  return {
    input,
    meters,
    apply,
    disconnect: () => {
      input.disconnect();
      rack?.port.postMessage("close");
      rack?.disconnect();
      merge.disconnect();
    },
  };
}
const channels = new Map<string, ReturnType<typeof channel>>();
export function route(
  ctx: AudioContext,
  destination: AudioNode,
  id: string,
  mix?: Strip,
  master?: Strip,
  frame = 0,
) {
  let bus = channels.get("");
  if (!bus) {
    bus = channel(ctx, destination);
    channels.set("", bus);
  }
  bus.apply(master, frame);
  let track = channels.get(id);
  if (!track) {
    track = channel(ctx, bus.input);
    channels.set(id, track);
  }
  track.apply(mix, frame);
  return track.input;
}
export function prune(active: string[]) {
  for (const [id, ch] of channels)
    if (id && !active.includes(id)) {
      ch.disconnect();
      channels.delete(id);
    }
}
export function readChannel(id: string, buf: Float32Array<ArrayBuffer>) {
  const data = channels.get(id)?.meters;
  let energy = 0;
  const peaks = (data || []).map(({ peak, weighted }) => {
    let max = 0,
      sum = 0;
    peak.getFloatTimeDomainData(buf);
    for (let i = 0; i < peak.fftSize; i++)
      max = Math.max(max, Math.abs(buf[i]));
    weighted.getFloatTimeDomainData(buf);
    const n = Math.min(
      buf.length,
      Math.round(weighted.context.sampleRate * 0.4),
    );
    for (let i = buf.length - n; i < buf.length; i++) sum += buf[i] * buf[i];
    energy += sum / n;
    return 20 * Math.log10(max);
  });
  return {
    peaks,
    loudness: energy > 0 ? (-0.691 + 10 * Math.log10(energy)).toFixed(1) : "−∞",
  };
}

// Place the clip processor before channel fill, pan and track effects.
export function voiceInsert(
  ctx: AudioContext,
  source: GainNode,
  dest: AudioNode,
) {
  let key = "";
  let worklet: AudioWorkletNode | undefined;
  let filter: BiquadFilterNode | undefined;
  let comp: DynamicsCompressorNode | undefined;
  const disconnect = () => {
    source.disconnect();
    worklet?.port.postMessage("close");
    worklet?.disconnect();
    filter?.disconnect();
    comp?.disconnect();
    worklet = filter = comp = undefined;
    key = "";
  };
  source.connect(dest);
  return {
    disconnect,
    set(v: import("./model").Clip["voiceMaster"]) {
      if (!v?.live) {
        if (key) {
          disconnect();
          source.connect(dest);
        }
        return;
      }
      const params = [v.hz, v.q, v.gain, v.threshold];
      const id = params.join(":") + (module ? ":wasm" : ":basic");
      if (id === key) return;
      if (module) {
        if (worklet) worklet.port.postMessage(params);
        else {
          disconnect();
          worklet = new AudioWorkletNode(ctx, "mortar-rack", {
            channelCount: 2,
            channelCountMode: "explicit",
            outputChannelCount: [2],
            processorOptions: { module, params },
          });
          source.connect(worklet).connect(dest);
        }
      } else {
        if (!filter || !comp) {
          disconnect();
          filter = ctx.createBiquadFilter();
          filter.type = "peaking";
          comp = ctx.createDynamicsCompressor();
          comp.ratio.value = 4;
          comp.attack.value = 0.005;
          comp.release.value = 0.1;
          comp.knee.value = 0;
          source.connect(filter).connect(comp).connect(dest);
        }
        filter.frequency.value = v.hz;
        filter.Q.value = v.q;
        filter.gain.value = v.gain;
        comp.threshold.value = v.threshold;
      }
      key = id;
    },
  };
}
