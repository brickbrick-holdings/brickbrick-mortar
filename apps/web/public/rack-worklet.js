class MortarRack extends AudioWorkletProcessor {
  constructor({ processorOptions: { module, params } }) {
    super();
    this.api = new WebAssembly.Instance(module).exports;
    this.speech = params.length === 4;
    this.ptr = this.speech ? this.api.speech() : this.api.create();
    this.render = this.speech ? this.api.render_voice : this.api.render;
    this.buf = this.api.samples();
    this.update(params);
    this.port.onmessage = (e) => {
      if (e.data === "close") this.done = true;
      else this.update(e.data);
    };
  }
  update(params) {
    new Float32Array(this.api.memory.buffer, this.ptr, params.length).set(
      params,
    );
    if (this.speech) this.api.set_voice(this.ptr);
    else this.api.configure(this.ptr);
    this.pcm = new Float32Array(this.api.memory.buffer, this.buf, 256);
  }
  process([input], [out]) {
    if (this.done) return false;
    const a = this.pcm;
    for (let i = 0; i < 128; i++) {
      a[2 * i] = input?.[0]?.[i] ?? 0;
      a[2 * i + 1] = input?.[1]?.[i] ?? a[2 * i];
    }
    this.render(this.ptr, this.buf);
    for (let i = 0; i < 128; i++) {
      out[0][i] = a[2 * i];
      out[1][i] = a[2 * i + 1];
    }
    return true;
  }
}
registerProcessor("mortar-rack", MortarRack);
