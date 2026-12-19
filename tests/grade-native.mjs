import assert from "node:assert/strict";
import { createServer } from "node:http";
import { expect } from "@playwright/test";
import { once } from "node:events";

export async function localGrade(invoke) {
  const requests = [];
  const delta = {
    exposure: 70,
    contrast: -70,
    saturation: 70,
    temperature: -70,
    wheels: [
      [20, -20, 0.04],
      [0.02, 0.05, -10],
      [0.1, 0.2, -1],
    ],
  };
  let reply = JSON.stringify(delta);
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      path: req.url,
      credential: !!(
        req.headers.authorization || req.headers["x-goog-api-key"]
      ),
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: reply }] } }],
      }),
    );
  });
  server.unref();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const settings = {
    provider: "local",
    localUrl: "http://127.0.0.1:" + server.address().port + "/v1beta",
    visionModel: "gemini-2.5-flash-lite",
    model: "local",
    speech: "local",
    speechModel: "tiny.en",
    keys: {},
    managed: false,
    thinkingBudget: -1,
  };
  await invoke("set_settings", { settings });
  return async function verify({ page, btn, current }) {
    const original = await current();
    assert.equal(requests.length, 0);
    await page.getByLabel("AI Refine Grade").check();
    await btn("Match Reference Frame").click();
    await expect
      .poll(async () => (await current()).exposure)
      .not.toEqual(original.exposure);
    const result = await current();
    assert.equal(requests.length, 1);
    const [{ path, credential, body }] = requests;
    assert.equal(credential, false);
    assert.equal(path, "/v1beta/models/gemini-2.5-flash-lite:generateContent");
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.deepEqual(
      body.generationConfig.responseSchema.required,
      Object.keys(delta),
    );
    const [prompt, a, b] = body.contents[0].parts;
    assert.match(prompt.text, /First image is reference/);
    assert.ok(
      a.inlineData.data !== b.inlineData.data,
      "Expected distinct reference and graded frame JPEGs",
    );
    for (const part of [a, b]) {
      assert.equal(part.inlineData.mimeType, "image/jpeg");
      const size = await page.evaluate(async (data) => {
        const image = new Image();
        image.src = "data:image/jpeg;base64," + data;
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      }, part.inlineData.data);
      assert.deepEqual(size, [384, 216]);
    }
    function check(v, x, d, min, max) {
      assert.ok(
        Math.abs(
          v -
            Math.max(min, Math.min(max, x + Math.max(-0.2, Math.min(0.2, d)))),
        ) < 1e-5,
        "bounded correction mismatch",
      );
    }
    for (const [key, min, max] of [
      ["exposure", -3, 3],
      ["contrast", 0, 3],
      ["saturation", 0, 3],
      ["temperature", -1, 1],
    ])
      check(result[key], original[key], delta[key], min, max);
    delta.wheels.forEach((row, i) =>
      row.forEach((d, j) =>
        check(result.wheels[i][j], original.wheels[i][j], d, -1, 1),
      ),
    );
    assert.equal(result.refinement, undefined);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await expect.poll(current).toEqual(original);
    await page.getByLabel("AI Refine Grade").uncheck();
    const match = (refine) =>
      invoke("match_grade", {
        clip: original,
        at: 0,
        fps: 30,
        reference: original,
        refAt: 24,
        lut: true,
        refine,
      });
    const offline = await match(false);
    assert.equal(requests.length, 1);
    for (const invalid of [
      "bad json",
      JSON.stringify({ ...delta, wheels: [[1]] }),
      JSON.stringify({ ...delta, exposure: "1" }),
      JSON.stringify({ ...delta, extra: true }),
      "{}",
    ]) {
      reply = invalid;
      assert.deepEqual(await match(true), {
        ...offline,
        refinement: "fallback",
      });
    }
    assert.equal(requests.length, 6);
    server.close();
    server.closeAllConnections();
    assert.deepEqual(await match(true), { ...offline, refinement: "fallback" });
    await invoke("set_settings", {
      settings: { ...settings, provider: "builtin" },
    });
    assert.deepEqual(await match(true), { ...offline, refinement: "fallback" });
    console.log(
      "PASS Gemini pair, schema, clamped wheels and controls, one undo, malformed, disconnected and unconfigured OKLab fallback",
    );
  };
}
