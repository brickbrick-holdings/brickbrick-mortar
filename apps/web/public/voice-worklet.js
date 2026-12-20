class VoiceIsolation extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.api = new WebAssembly.Instance(
      options.processorOptions.module,
    ).exports;
    this.ptr = this.api.init(sampleRate);
    this.pcm = new Float32Array(
      this.api.memory.buffer,
      this.api.buffer(this.ptr),
      256,
    );
    this.strength = options.processorOptions.strength;
    this.port.onmessage = (e) => (this.strength = e.data);
  }
  process([input], [output]) {
    if (!output?.[0]) return true;
    if (output[0].length !== 128) {
      for (let i = 0; i < output.length; i++)
        if (input?.[i]) output[i].set(input[i]);
      return true;
    }
    for (let i = 0; i < 2; i++) {
      const src = input?.[i] || input?.[0];
      if (src) this.pcm.set(src, i * 128);
      else this.pcm.fill(0, i * 128, i * 128 + 128);
    }
    this.api.process(this.ptr, this.strength);
    for (let i = 0; i < output.length; i++)
      for (let j = 0; j < 128; j++) output[i][j] = this.pcm[128 * i + j];
    return true;
  }
}
registerProcessor("mortar-voice", VoiceIsolation);
