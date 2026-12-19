import type { Strip } from "./model";
export const flat: Strip = { db: 0, pan: 0, eq: false, compressor: false };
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
  const apply = (s = flat) => {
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
) {
  let bus = channels.get("");
  if (!bus) {
    bus = channel(ctx, destination);
    channels.set("", bus);
  }
  bus.apply(master);
  let track = channels.get(id);
  if (!track) {
    track = channel(ctx, bus.input);
    channels.set(id, track);
  }
  track.apply(mix);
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
