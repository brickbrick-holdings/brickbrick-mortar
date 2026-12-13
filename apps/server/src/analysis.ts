import path from "node:path";
import { readFile, writeFile, rename } from "node:fs/promises";
import { z } from "zod";
import { native, ff, inputFlags } from "./native.js";
import { source, assetDir, library } from "./library.js";
import { transcribe, vision, getSettings } from "./providers.js";
import type { Clip, Asset } from "@mortar/timeline-schema";
export async function speechWords(c: Clip, fps: number) {
  const file = await source(c.assetId!),
    len = (c.duration * c.speed) / fps,
    words = [];
  for (let offset = 0; offset < len; offset += 240) {
    const audio = await ff([
      "-ss",
      String(c.sourceIn + offset),
      ...inputFlags,
      "-i",
      file,
      "-t",
      String(Math.min(240, len - offset)),
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-f",
      "wav",
      "pipe:1",
    ]);
    for (const w of await transcribe(audio, "audio/wav")) {
      const first = c.start + Math.round(((offset + w.start) * fps) / c.speed),
        end = Math.min(
          c.start + c.duration,
          c.start + Math.round(((offset + w.end) * fps) / c.speed),
        );
      if (end > first) words.push({ text: w.word.trim(), start: first, end });
    }
  }
  return words;
}
async function frames(a: Asset, start: number, duration: number) {
  const file = await source(a.id);
  let times = [start];
  if (a.kind === "video" && duration > 0) {
    const out = await native("ffprobe", [
      "-v",
      "error",
      "-read_intervals",
      start + "%+" + duration,
      "-skip_frame",
      "nokey",
      "-select_streams",
      "v:0",
      "-show_frames",
      "-show_entries",
      "frame=best_effort_timestamp_time",
      "-of",
      "json",
      ...inputFlags,
      file,
    ]);
    const keys = (JSON.parse(out.toString()).frames || [])
      .map(
        (v: { best_effort_timestamp_time: string }) =>
          +v.best_effort_timestamp_time,
      )
      .filter(
        (n: number) => Number.isFinite(n) && n >= start && n < start + duration,
      );
    const count = Math.min(12, Math.max(2, Math.ceil(duration / 2)));
    for (let i = 0; i < count; i++) times.push(start + (duration * i) / count);
    for (let i = 0; i < Math.min(8, keys.length); i++)
      times.push(
        keys[Math.floor((i * keys.length) / Math.min(8, keys.length))],
      );
    times = [...new Set(times.map((n) => +n.toFixed(3)))].sort((a, b) => a - b);
  }
  const parts = [];
  for (const time of times) {
    const jpeg = await ff([
      "-ss",
      String(time),
      ...inputFlags,
      "-i",
      file,
      "-frames:v",
      "1",
      "-vf",
      "scale=448:448:force_original_aspect_ratio=decrease",
      "-c:v",
      "mjpeg",
      "-f",
      "image2pipe",
      "pipe:1",
    ]);
    if (jpeg.length)
      parts.push(
        { text: "Source seconds " + time },
        {
          inlineData: { mimeType: "image/jpeg", data: jpeg.toString("base64") },
        },
      );
  }
  return parts;
}
export async function visualEvents(c: Clip, fps: number, query: string) {
  const a = library.get(c.assetId!)!;
  const found: { start: number; end: number }[] = [];
  const duration = (c.duration * c.speed) / fps;
  for (let pos = 0; pos < duration; pos += 24) {
    const start = c.sourceIn + pos,
      len = Math.min(24, duration - pos);
    const parts = await frames(a, start, len);
    if (a.hasAudio) {
      const audio = await ff([
        "-ss",
        String(start),
        ...inputFlags,
        "-i",
        await source(a.id),
        "-t",
        String(len),
        "-vn",
        "-ar",
        "16000",
        "-ac",
        "1",
        "-f",
        "wav",
        "pipe:1",
      ]);
      parts.push({
        inlineData: { mimeType: "audio/wav", data: audio.toString("base64") },
      });
    }
    const hits = z
      .array(z.object({ start: z.number(), end: z.number() }))
      .max(100)
      .parse(
        await vision(
          "Find occurrences of " +
            JSON.stringify(query) +
            ". Return a JSON array of {start,end} in absolute source seconds within " +
            start +
            " to " +
            (start + len) +
            ". Audio starts at " +
            start +
            ". Empty array for no matches.",
          parts,
        ),
      );
    for (const hit of hits) {
      if (hit.start < start || hit.start >= start + len) continue;
      const first =
          c.start + Math.round(((hit.start - c.sourceIn) * fps) / c.speed),
        last = Math.min(
          c.start + c.duration,
          Math.max(
            first + 1,
            c.start + Math.round(((hit.end - c.sourceIn) * fps) / c.speed),
          ),
        );
      if (first < c.start + c.duration) found.push({ start: first, end: last });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
const pending = new Map<string, Promise<string>>();
export async function summary(a: Asset) {
  const f = path.join(assetDir(a.id), "visual-summary.json");
  try {
    return z.string().parse(JSON.parse(await readFile(f, "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const ongoing = pending.get(a.id);
  if (ongoing) return ongoing;
  const task = (async () => {
    const value = z
      .object({ summary: z.string().max(1200) })
      .parse(
        await vision(
          'Return {"summary":"one concise description of visible subjects, actions and setting"}',
          await frames(a, 0, a.durationSec),
        ),
      );
    const tmp = f + "." + crypto.randomUUID();
    await writeFile(tmp, JSON.stringify(value.summary));
    await rename(tmp, f);
    return value.summary;
  })().finally(() => pending.delete(a.id));
  pending.set(a.id, task);
  return task;
}
export function indexImported(a: Asset) {
  if (
    a.kind !== "audio" &&
    getSettings().indexMedia &&
    getSettings().keys?.gemini
  )
    void summary(a).catch(() => {});
}
