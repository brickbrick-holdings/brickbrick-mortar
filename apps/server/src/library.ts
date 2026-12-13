import path from "node:path";
import {
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  copyFile,
  rm,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Resvg } from "@resvg/resvg-js";
import { SaxesParser } from "saxes";
import {
  assetSchema,
  blank,
  defaultClip,
  insertAsset,
  projectSchema,
  type Asset,
  type Project,
} from "@mortar/timeline-schema";
import { data, root, ff, native, inputFlags } from "./native.js";

export const library = new Map<string, Asset>();
export const assetsDir = path.join(data, "assets");
export const assetDir = (id: string) => path.join(assetsDir, id);
const extensions = new Set([
  ".mp4",
  ".mov",
  ".webm",
  ".wav",
  ".mp3",
  ".png",
  ".jpg",
  ".jpeg",
  ".svg",
]);
export const allowedFile = (name: string) =>
  extensions.has(path.extname(name).toLowerCase());
type Stream = {
  codec_type: string;
  width?: number;
  height?: number;
  duration?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
};
function rasterizeSVG(xml: string) {
  // This subset allows local shapes, gradients, and text. External loads are disabled.
  const parser = new SaxesParser();
  let count = 0;
  const tags = new Set(
    "svg g defs path rect circle ellipse line polyline polygon text tspan linearGradient radialGradient stop clipPath mask title desc".split(
      " ",
    ),
  );
  parser.on("doctype", () => {
    throw Error("SVG document types are unsupported");
  });
  parser.on("processinginstruction", () => {
    throw Error("Unsupported SVG instruction");
  });
  parser.on("opentag", (tag) => {
    if (!tags.has(tag.name) || ++count > 25000)
      throw Error("Unsupported SVG element");
    for (const [name, raw] of Object.entries(tag.attributes)) {
      const value = String(raw);
      if (
        /^on|href$|^style$|^xml:base$/i.test(name) ||
        /[\\]|@import/i.test(value) ||
        /url\s*\(/i.test(value.replace(/url\(#[\w.-]+\)/gi, ""))
      )
        throw Error("SVG contains unsupported styling or external references");
    }
  });
  parser.write(xml).close();
  const raster = new Resvg(xml, { fitTo: { mode: "width", value: 1280 } });
  if (raster.height / raster.width > 8 || raster.width / raster.height > 16)
    throw Error("SVG aspect ratio exceeds supported range");
  return raster.render().asPng();
}
export async function importMedia(
  input: string,
  name: string,
  id = randomUUID() as string,
) {
  if (!allowedFile(name)) throw Error("Unsupported file type");
  const dir = await mkdtemp(path.join(data, "tmp", "processing-"));
  try {
    let ext = path.extname(name).toLowerCase();
    if (ext === ".svg") {
      const raw = await readFile(input);
      if (raw.length > 5_000_000) throw Error("SVG exceeds 5 MB");
      await writeFile(
        path.join(dir, "source.png"),
        rasterizeSVG(raw.toString("utf8")),
      );
      ext = ".png";
    } else await copyFile(input, path.join(dir, "source" + ext));
    const file = path.join(dir, "source" + ext);
    const meta = JSON.parse(
      (
        await native("ffprobe", [
          "-v",
          "error",
          ...inputFlags,
          "-show_streams",
          "-show_format",
          "-of",
          "json",
          file,
        ])
      ).toString(),
    );
    const streams = meta.streams as Stream[];
    const v = streams.find(
        (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
      ),
      audio = streams.some((s) => s.codec_type === "audio");
    const still = [".png", ".jpg", ".jpeg"].includes(ext);
    if ((!v && !audio) || (still && !v))
      throw Error("No supported media streams");
    const kind = still ? "image" : v ? "video" : "audio";
    let duration = still ? 0 : Number(meta.format.duration ?? v?.duration);
    // Chromium MediaRecorder writes streaming WebM without a duration header.
    if (!still && !Number.isFinite(duration) && ext === ".webm") {
      const last = await native("ffprobe", [
        "-v",
        "error",
        ...inputFlags,
        "-show_entries",
        "packet=pts_time,duration_time",
        "-of",
        "csv=p=0",
        file,
      ]);
      for (const line of last.toString().trim().split(/\r?\n/)) {
        const [pts, len] = line.split(",").map(Number);
        if (Number.isFinite(pts))
          duration = Math.max(
            Number.isFinite(duration) ? duration : 0,
            pts + (Number.isFinite(len) ? len : 0),
          );
      }
    }
    if (
      !Number.isFinite(duration) ||
      (!still && duration < 1 / 30) ||
      duration > 7200
    )
      throw Error("Expected media between one frame and two hours");
    let w = v?.width || 0,
      h = v?.height || 0;
    if (w * h > 67108864) throw Error("Source frame is too large");
    if (
      Math.abs(
        v?.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? 0,
      ) %
        180 ===
      90
    )
      [w, h] = [h, w];
    if (v) {
      await ff([
        ...inputFlags,
        "-i",
        file,
        "-map",
        "0:v:0",
        "-vf",
        "scale=480:270:force_original_aspect_ratio=decrease",
        "-frames:v",
        "1",
        "-update",
        "1",
        path.join(dir, "thumb.jpg"),
      ]);
    }
    if (kind === "video")
      await ff([
        ...inputFlags,
        "-i",
        file,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        "scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-crf",
        "26",
        "-g",
        "15",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        path.join(dir, "proxy.mp4"),
      ]);
    if (kind === "audio")
      await ff([
        ...inputFlags,
        "-i",
        file,
        "-vn",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        path.join(dir, "proxy.m4a"),
      ]);
    let peaks: number[] = [];
    if (audio) {
      const samples = await native("ffmpeg", [
        "-v",
        "error",
        ...inputFlags,
        "-i",
        file,
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "1000",
        "-f",
        "s16le",
        "pipe:1",
      ]);
      const n = Math.floor(samples.length / 2);
      peaks = Array.from({ length: 160 }, (_, i) => {
        let peak = 0;
        for (
          let s = Math.floor((i * n) / 160);
          s < Math.floor(((i + 1) * n) / 160);
          s++
        )
          peak = Math.max(peak, Math.abs(samples.readInt16LE(s * 2)) / 32768);
        return Number(peak.toFixed(4));
      });
    }
    const asset = assetSchema.parse({
      id,
      name,
      kind,
      width: w,
      height: h,
      durationSec: duration,
      hasAudio: audio,
      peaks,
    });
    await writeFile(
      path.join(dir, "meta.json"),
      JSON.stringify({ asset, ext }),
    );
    await rename(dir, assetDir(id));
    library.set(id, asset);
    return asset;
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}
export async function source(id: string) {
  if (!library.has(id)) throw Error("Unknown asset");
  const { ext } = JSON.parse(
    await readFile(path.join(assetDir(id), "meta.json"), "utf8"),
  );
  if (!extensions.has(ext)) throw Error("Invalid media extension");
  return path.join(assetDir(id), "source" + ext);
}
export let saved: { revision: number; project: Project };
export async function persist(project: Project, revision: number) {
  const temp = path.join(data, "project-" + randomUUID() + ".tmp");
  await writeFile(temp, JSON.stringify({ revision, project }));
  await rename(temp, path.join(data, "project.json"));
  saved = { revision, project };
  return revision;
}
export async function init() {
  await mkdir(assetsDir, { recursive: true });
  await mkdir(path.join(data, "tmp"), { recursive: true });
  await mkdir(path.join(data, "renders"), { recursive: true });
  for (const ent of await readdir(assetsDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    try {
      const { asset } = JSON.parse(
        await readFile(path.join(assetsDir, ent.name, "meta.json"), "utf8"),
      );
      const a = assetSchema.parse(asset);
      if (a.id === ent.name) library.set(a.id, a);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  let content: string;
  try {
    content = await readFile(path.join(data, "project.json"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    await seed();
    return;
  }
  const stored = JSON.parse(content);
  if (!Number.isSafeInteger(stored.revision))
    throw Error("Invalid saved project revision");
  saved = {
    revision: stored.revision,
    project: projectSchema.parse(stored.project),
  };
}
async function seed() {
  const p = blank("Lunar field study");
  const shots = [
    ["traverse", "Traverse 01.mp4", "traverse.mp4"],
    ["portrait", "Surface portrait.jpg", "portrait.jpg"],
    ["rover", "Rover survey.jpg", "rover.jpg"],
    ["tone", "Field tone.wav", "room-tone.wav"],
  ];
  for (const [id, name, file] of shots) {
    const a =
      library.get(id) ||
      (await importMedia(
        path.join(root, "examples/lunar-study", file),
        name,
        id,
      ));
    p.assets.push(a);
    const role = a.kind === "audio" ? "music" : "video";
    const t = p.tracks.find((t) => t.role === role)!;
    const start = Math.max(0, ...t.clips.map((c) => c.start + c.duration));
    insertAsset(p, a, role, start);
  }
  const title = defaultClip("Field title", 0, 120);
  title.text = "LUNAR FIELD NOTES";
  title.x = 0.34;
  title.y = 0.78;
  title.fontSize = 87;
  title.box = true;
  p.tracks.find((t) => t.role === "graphics")!.clips.push(title);
  p.markers = [
    { id: "landing", frame: 150, label: "Portrait" },
    { id: "rover-pass", frame: 270, label: "Rover pass" },
  ];
  await persist(projectSchema.parse(p), 1);
}
