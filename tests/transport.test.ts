import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const code = readFileSync(
  new URL("../apps/web/public/transport-worklet.js", import.meta.url),
  "utf8",
);
function fixture(rate: number) {
  type Frame = Float32Array[][];
  interface Processor {
    process(input: Frame, output: Frame): boolean;
    port: { onmessage(): void };
  }
  let processor!: Processor;
  runInNewContext(code, {
    sampleRate: rate,
    AudioWorkletProcessor: class {
      port = {};
    },
    registerProcessor(name: string, Guard: new () => Processor) {
      assert.equal(name, "mortar-transport");
      processor = new Guard();
    },
  });
  return {
    arm: () => processor.port.onmessage(),
    block(left: Float32Array, right: Float32Array) {
      const out = [new Float32Array(128), new Float32Array(128)];
      assert(processor.process([[left, right]], [out]));
      return out;
    },
  };
}

test("transport preserves continuous stereo PCM with exactly 8 ms lookahead", () => {
  for (const rate of [44100, 48000, 96000]) {
    const guard = fixture(rate);
    const delay = Math.round(rate * 0.008);
    const sine = (i: number, hz: number) =>
      i < 0 ? 0 : Math.fround(0.7 * Math.sin((i * 2 * Math.PI * hz) / rate));
    const tone = (i: number, hz: number) =>
      Float32Array.from({ length: 128 }, (_, j) => sine(i + j, hz));
    for (let i = 0; i < 32768; i += 128) {
      const [left, right] = guard.block(tone(i, 440), tone(i, 5800));
      assert.deepEqual(left, tone(i - delay, 440));
      assert.deepEqual(right, tone(i - delay, 5800));
    }
  }
});

test("transport smooths silent decoder blocks and phase jumps on restart", () => {
  const guard = fixture(48000);
  const zero = new Float32Array(128);
  const last = [0, 0];
  let step = 0,
    peak = 0;
  for (let i = 0; i < 220; i++) {
    if (i === 150) guard.arm();
    const value =
      i < 150 || (i >= 174 && i < 181) || i >= 212 ? 0 : i < 192 ? 0.5 : -0.5;
    const input = new Float32Array(128).fill(value);
    if (i === 192) input[0] = 0.5;
    if (i === 212) input.fill(-0.5, 0, 65);
    const pcm = guard.block(input, zero);
    for (const [ch, samples] of pcm.entries())
      for (const sample of samples) {
        if (ch === 1) assert.equal(sample, 0);
        step = Math.max(step, Math.abs(sample - last[ch]));
        peak = Math.max(peak, Math.abs(sample));
        last[ch] = sample;
      }
  }
  assert.equal(peak, 0.5);
  assert(step < 0.002);
  assert.equal(last[0], 0);
});

test("transport bridges a one-sample gain dropout without fading the other channel", () => {
  for (const rate of [44100, 48000, 96000]) {
    const guard = fixture(rate);
    const delay = Math.round(rate * 0.008);
    const tone = (i: number) =>
      i < 0 ? 0 : Math.fround(0.088 * Math.sin((i * 2 * Math.PI * 440) / rate));
    const wave = (i: number) =>
      Float32Array.from({ length: 128 }, (_, j) => tone(i + j));
    let holes = 0;
    for (let i = 0; i < 8192; i += 128) {
      const input = wave(i);
      for (const j of [0, 43]) {
        if (Math.abs(input[j]) < 0.03) continue;
        input[j] *= j === 0 ? 0.0001 : 0;
        holes++;
      }
      const [left, right] = guard.block(input, wave(i));
      const expected = wave(i - delay);
      assert.deepEqual(right, expected);
      for (let j = 0; j < 128; j++)
        assert(
          Math.abs(left[j] - expected[j]) < 0.0002,
          "isolated sample lost",
        );
    }
    assert(holes > 40);
  }
});
