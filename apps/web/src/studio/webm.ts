import { ipc } from "./session";

type Packet = [number, boolean, boolean, string];
function pack(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 16384)
    s += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(s);
}
export async function webm([width, height, framerate]: [
  number,
  number,
  number,
]) {
  let failure = "",
    frame = 0,
    samples = 0;
  let v: VideoEncoder | undefined, a: AudioEncoder | undefined;
  const packets: Packet[] = [];
  let lastV = -Infinity,
    lastA = -Infinity;
  const output =
    (video: boolean) => (chunk: EncodedVideoChunk | EncodedAudioChunk) => {
      const b = new Uint8Array(chunk.byteLength);
      chunk.copyTo(b);
      const ms = Math.max(
        0,
        Math.round(chunk.timestamp / 1000) + (video ? 0 : 7),
      );
      if (video) lastV = ms;
      else lastA = ms;
      packets.push([ms, video, chunk.type === "key", pack(b)]);
    };
  const error = (e: DOMException) => {
    failure = e.message;
  };
  try {
    v = new VideoEncoder({ output: output(true), error });
    a = new AudioEncoder({ output: output(false), error });
    v.configure({
      codec: "vp8",
      width,
      height,
      framerate,
      bitrate: Math.max(
        500000,
        Math.min(80000000, width * height * framerate * 0.2),
      ),
      latencyMode: "realtime",
    });
    a.configure({
      codec: "opus",
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 160000,
    });
    for (;;) {
      if (failure) throw Error(failure);
      if (v.encodeQueueSize > 5 || a.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 3));
        continue;
      }
      const data = await ipc<ArrayBuffer>("webm_pull");
      if (data.byteLength === 0) {
        await new Promise((r) => setTimeout(r, 4));
        continue;
      }
      const done = data.byteLength === 1;
      if (done) {
        await Promise.all([v.flush(), a.flush()]);
      } else {
        const size = width * height * 4;
        const image = new VideoFrame(new Uint8Array(data, 0, size), {
          format: "RGBA",
          codedWidth: width,
          codedHeight: height,
          timestamp: Math.round((frame * 1000000) / framerate),
        });
        v.encode(image, { keyFrame: frame % Math.round(framerate) === 0 });
        image.close();
        frame++;
        const audio = new AudioData({
          format: "f32",
          numberOfChannels: 2,
          sampleRate: 48000,
          numberOfFrames: (data.byteLength - size) / 8,
          timestamp: Math.round((samples * 1000000) / 48000),
          data: new Uint8Array(data, size),
        });
        samples += audio.numberOfFrames;
        a.encode(audio);
        audio.close();
      }
      packets.sort((a, b) => a[0] - b[0] || Number(b[1]) - Number(a[1]));
      const firstFuture = done
        ? -1
        : packets.findIndex((p) => p[0] >= Math.min(lastA, lastV));
      const ready = packets.splice(
        0,
        firstFuture < 0 ? packets.length : firstFuture,
      );
      if (ready.length || done)
        await ipc("webm_packets", { packets: ready, done });
      if (done) break;
    }
  } catch (e) {
    await ipc("webm_packets", {
      packets: [],
      done: true,
      error: String(e),
    }).catch(() => {});
  } finally {
    if (v && v.state !== "closed") v.close();
    if (a && a.state !== "closed") a.close();
  }
}
