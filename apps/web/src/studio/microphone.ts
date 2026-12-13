export async function recordPCM(
  done: (bytes: Uint8Array) => void,
  fail: (e: unknown) => void,
) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true },
  });
  let ctx: AudioContext | undefined;
  const release = () => {
    stream.getTracks().forEach((t) => t.stop());
    void ctx?.close().catch(() => {});
  };
  try {
    ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule("./microphone-worklet.js");
    await ctx.resume();
    const source = ctx.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(ctx, "mortar-pcm", {
      channelCount: 1,
      channelCountMode: "explicit",
    });
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(tap).connect(mute).connect(ctx.destination);
    const chunks: Int16Array[] = [];
    let count = 0,
      stopped = false;
    const stop = () => {
      if (!stopped) {
        stopped = true;
        tap.port.postMessage("stop");
      }
    };
    const timer = setTimeout(stop, 60000);
    tap.onprocessorerror = () => {
      clearTimeout(timer);
      release();
      fail("Microphone capture failed");
    };
    tap.port.onmessage = (e: MessageEvent<Int16Array | null>) => {
      if (e.data) {
        chunks.push(e.data);
        count += e.data.length;
        return;
      }
      clearTimeout(timer);
      release();
      const wav = new Uint8Array(44 + count * 2),
        v = new DataView(wav.buffer);
      const tag = (at: number, t: string) =>
        wav.set(new TextEncoder().encode(t), at);
      tag(0, "RIFF");
      v.setUint32(4, wav.length - 8, true);
      tag(8, "WAVE");
      tag(12, "fmt ");
      v.setUint32(16, 16, true);
      v.setUint16(20, 1, true);
      v.setUint16(22, 1, true);
      v.setUint32(24, 16000, true);
      v.setUint32(28, 32000, true);
      v.setUint16(32, 2, true);
      v.setUint16(34, 16, true);
      tag(36, "data");
      v.setUint32(40, count * 2, true);
      let at = 44;
      for (const c of chunks) {
        for (const x of c) {
          v.setInt16(at, x, true);
          at += 2;
        }
      }
      done(wav);
    };
    return stop;
  } catch (e) {
    release();
    throw e;
  }
}
