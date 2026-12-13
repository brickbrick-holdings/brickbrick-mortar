class MicrophonePCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(2048);
    this.used = 0;
    this.finished = false;
    this.port.onmessage = () => {
      this.finished = true;
      this.flush();
      this.port.postMessage(null);
    };
  }
  flush() {
    if (this.used) {
      const packet = this.samples.slice(0, this.used);
      this.port.postMessage(packet, [packet.buffer]);
      this.used = 0;
    }
  }
  process(inputs) {
    if (this.finished) return false;
    const mono = inputs[0]?.[0];
    if (mono)
      for (const x of mono) {
        this.samples[this.used++] = Math.round(
          Math.max(-1, Math.min(1, x)) * (x < 0 ? 32768 : 32767),
        );
        if (this.used === this.samples.length) this.flush();
      }
    return true;
  }
}
registerProcessor("mortar-pcm", MicrophonePCM);
