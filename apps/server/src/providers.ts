import { z } from "zod";
import { readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { data } from "./native.js";
export const providers = [
  "builtin",
  "local",
  "openai",
  "deepseek",
  "openrouter",
  "anthropic",
] as const;
const configSchema = z.object({
  provider: z.enum(providers).default("builtin"),
  model: z.string().max(180).default(""),
  localUrl: z.string().max(450).default("http://127.0.0.1:1234/v1"),
  speech: z.enum(["whisper", "deepgram"]).default("whisper"),
  visionModel: z
    .string()
    .regex(/^[\w.-]+$/)
    .default("gemini-2.5-flash"),
  indexMedia: z.boolean().default(false),
  keys: z
    .partialRecord(
      z.enum([
        "openai",
        "deepseek",
        "anthropic",
        "openrouter",
        "gemini",
        "deepgram",
        "local",
      ]),
      z.string().max(4000),
    )
    .optional(),
});
type Config = z.infer<typeof configSchema>;
type Vault = {
  encryptString: (s: string) => Buffer;
  decryptString: (b: Buffer) => string;
};
const vault = (globalThis as typeof globalThis & { mortarVault?: Vault })
  .mortarVault;
const file = path.join(
  process.env.MORTAR_PREFERENCES_DIR || data,
  "assistant-settings.bin",
);
let config = configSchema.parse({});
export async function loadSettings() {
  if (!vault) return;
  try {
    config = configSchema.parse(
      JSON.parse(vault.decryptString(await readFile(file))),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw Error("Could not unlock local assistant settings");
  }
}
export const getSettings = () => config;
export function publicSettings() {
  const { keys, ...rest } = config;
  return { ...rest, configured: Object.keys(keys || {}), persistent: !!vault };
}
let writing = false;
export async function saveSettings(input: unknown) {
  if (writing) throw Error("Settings are already saving");
  writing = true;
  try {
    return await persistSettings(input);
  } finally {
    writing = false;
  }
}
async function persistSettings(input: unknown) {
  const update = configSchema.parse(input);
  const url = new URL(update.localUrl);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error("Use a loopback URL for your local model");
  const keys = { ...config.keys, ...update.keys };
  for (const k of Object.keys(keys) as (keyof typeof keys)[])
    if (!keys[k]) delete keys[k];
  const next = { ...update, keys };
  if (vault) {
    const tmp = file + "." + crypto.randomUUID();
    await writeFile(tmp, vault.encryptString(JSON.stringify(next)), {
      mode: 0o600,
    });
    await rename(tmp, file);
  }
  config = next;
  return publicSettings();
}
export function key(name: string) {
  const k = (config.keys as Record<string, string> | undefined)?.[name];
  if (!k) throw Error("Add your " + name + " key in Settings / Keys");
  return k;
}
async function response(url: string, options: RequestInit) {
  const res = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok)
    throw Error(
      "Provider returned HTTP " +
        res.status +
        ". Check your key, model and quota in Settings.",
    );
  return res.json();
}
const json = (s: string) =>
  JSON.parse(
    s
      .trim()
      .replace(/^\x60\x60\x60(?:json)?\s*/i, "")
      .replace(/\s*\x60\x60\x60$/, ""),
  );
export async function reason(instruction: string, payload: unknown) {
  const { provider, model } = config;
  if (provider === "builtin")
    throw Error("Choose a reasoning provider in Settings for this request");
  if (!model) throw Error("Enter a reasoning model ID in Settings");
  const content = JSON.stringify(payload);
  if (provider === "anthropic") {
    const res = await response("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key(provider),
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 3200,
        system: instruction,
        messages: [{ role: "user", content }],
      }),
    });
    return json(
      res.content
        .filter((b: { type: string }) => b.type === "text")
        .map((b: { text: string }) => b.text)
        .join(""),
    );
  }
  const bases = {
    openai: "https://api.openai.com/v1",
    openrouter: "https://openrouter.ai/api/v1",
    deepseek: "https://api.deepseek.com",
    local: config.localUrl,
  };
  const token = provider === "local" ? config.keys?.local : key(provider);
  const res = await response(
    bases[provider].replace(/\/$/, "") + "/chat/completions",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: instruction },
          { role: "user", content },
        ],
      }),
    },
  );
  return json(res.choices[0].message.content);
}
export async function vision(prompt: string, parts: unknown[]) {
  const res = await response(
    "https://generativelanguage.googleapis.com/v1beta/models/" +
      config.visionModel +
      ":generateContent",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": key("gemini"),
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }, ...parts] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    },
  );
  return json(
    res.candidates?.[0]?.content?.parts
      ?.map((p: { text?: string }) => p.text || "")
      .join("") || "null",
  );
}
export const wordsSchema = z.array(
  z.object({
    word: z.string(),
    start: z.number().nonnegative(),
    end: z.number().nonnegative(),
  }),
);
export async function transcribe(bytes: Buffer, mime: string) {
  const { speech } = config;
  if (speech === "deepgram") {
    const out = await response(
      "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true",
      {
        method: "POST",
        headers: {
          Authorization: "Token " + key("deepgram"),
          "content-type": mime,
        },
        body: new Uint8Array(bytes),
      },
    );
    return wordsSchema.parse(out.results.channels[0].alternatives[0].words);
  }
  const body = new FormData();
  body.append(
    "file",
    new Blob([new Uint8Array(bytes)], { type: mime }),
    "speech." +
      (mime.includes("webm") ? "webm" : mime.includes("mp4") ? "m4a" : "wav"),
  );
  body.append("model", "whisper-1");
  body.append("response_format", "verbose_json");
  body.append("timestamp_granularities[]", "word");
  const out = await response("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: "Bearer " + key("openai") },
    body,
  });
  return wordsSchema.parse(out.words);
}
