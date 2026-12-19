// A media decoder can deliver silence for a whole render quantum or resume
// on a different phase while a scheduled AudioParam ramp is still in flight.
// Keep 8 ms of stereo lookahead so both sides of that seam can reach zero.
class TransportGuard extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.max(2, Math.round(sampleRate * 0.008));
    this.delay = [new Float32Array(this.size), new Float32Array(this.size)];
    this.head = 0;
    this.tail = [new Float32Array(17), new Float32Array(17)];
    this.attack = 0;
    this.arm = () => {
      this.window = Math.round(sampleRate * 0.25);
    };
    this.arm();
    this.port.onmessage = this.arm;
  }
  seam(input, ch, i) {
    // An AudioParam event may fall inside a quantum. Compare the raw step
    // with nearby raw samples, never with an already attenuated output.
    const prev = this.tail[ch];
    const a = i ? (input?.[i - 1] ?? 0) : prev[16];
    const b = input?.[i] ?? 0;
    const step = Math.abs(b - a);
    if (step < 0.0005) return false;
    let left = a,
      right = b;
    for (let d = 1; d <= 16; d++) {
      const x = i - 1 - d;
      const l = x < 0 ? prev[17 + x] : (input?.[x] ?? 0);
      const r = input?.[i + d] ?? right;
      if (step <= 2.5 * Math.max(Math.abs(left - l), Math.abs(right - r)))
        return false;
      left = l;
      right = r;
    }
    return true;
  }
  process(inputs, outputs) {
    const src = inputs[0],
      dst = outputs[0],
      n = this.size;
    const frames = dst[0].length;
    for (let i = 0; i < frames; i++) {
      if (
        this.window > 0 &&
        (this.seam(src[0], 0, i) || this.seam(src[1], 1, i))
      ) {
        for (let k = 0; k < n; k++) {
          const j = (this.head + k) % n,
            scale = 1 - k / (n - 1);
          this.delay[0][j] *= scale;
          this.delay[1][j] *= scale;
        }
        this.attack = n;
      }
      const gain = 1 - this.attack / n;
      for (let ch = 0; ch < 2; ch++) {
        dst[ch][i] = this.delay[ch][this.head];
        const input = src[ch];
        let value = input?.[i] ?? 0;
        // A one-sample gain dip has two opposing edges. Neither counts
        // as a seam. Interpolate only when both neighbors agree, leaving
        // real zero crossings and longer silent blocks to the normal path.
        if (
          this.window > 0 &&
          input &&
          i + 1 < frames &&
          Math.abs(value) <= 0.0001
        ) {
          const a = i ? input[i - 1] : this.tail[ch][16];
          const b = input[i + 1];
          const floor = Math.min(Math.abs(a), Math.abs(b));
          if (floor > 0.001 && Math.abs(a - b) < floor * 0.75)
            value = (a + b) * 0.5;
        }
        this.delay[ch][this.head] = value * gain;
      }
      if (++this.head === n) this.head = 0;
      if (this.attack) this.attack--;
    }
    this.window = Math.max(0, this.window - frames);
    for (let ch = 0; ch < 2; ch++)
      for (let k = 0; k < 17; k++)
        this.tail[ch][k] = src[ch]?.[frames - 17 + k] ?? 0;
    return true;
  }
}
registerProcessor("mortar-transport", TransportGuard);
