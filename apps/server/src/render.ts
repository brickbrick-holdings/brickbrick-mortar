import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile, rm, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Resvg } from "@resvg/resvg-js";
import {
  endFrame,
  displayText,
  entrance,
  entranceSeconds,
  fonts,
  roles,
  type Clip,
  type Project,
} from "@mortar/timeline-schema";
import { library, source } from "./library.js";
import { data, ff, inputFlags } from "./native.js";

export type ExportOptions = {
  height: 1080 | 2160;
  format: "mp4" | "webm";
  captions: boolean;
  normalize: boolean;
};
type Job = {
  id: string;
  status: "rendering" | "done" | "failed";
  file: string;
  error?: string;
};
export const jobs = new Map<string, Job>();
const escape = (s: string) =>
  s.replace(
    /[<>&"]/g,
    (m) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[m]!,
  );
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
function textLayer(c: Clip, h: number) {
  const size = (c.fontSize * h) / 1080,
    lines = (c.text || " ").split(/\r?\n/);
  const width = Math.ceil(
    Math.min(
      8192,
      Math.max(30, ...lines.map((s) => s.length * size * 0.9)) + size,
    ),
  );
  const height = Math.ceil(size * (1.2 * lines.length + 0.4));
  const family = fonts[c.font];
  const texts = lines
    .map(
      (s, i) =>
        '<text x="50%" y="' +
        size * (0.99 + i * 1.2) +
        '" text-anchor="middle" font-family="' +
        family +
        '" font-weight="' +
        (c.bold ? "bold" : "normal") +
        '" font-size="' +
        size +
        '" fill="' +
        c.color +
        '">' +
        escape(s) +
        "</text>",
    )
    .join("");
  const fontFile = process.env.MORTAR_FONT_PATH;
  const opts = {
    font: {
      defaultFontFamily: family,
      fontFiles: fontFile && existsSync(fontFile) ? [fontFile] : [],
      loadSystemFonts: true,
    },
  };
  const svg = (body: string) =>
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '">' +
    body +
    "</svg>";
  const raw = new Resvg(svg(texts), opts);
  const bounds = raw.innerBBox();
  const bg =
    c.box && bounds
      ? '<rect x="' +
        (bounds.x - size * 0.12) +
        '" y="' +
        (bounds.y - size * 0.12) +
        '" width="' +
        (bounds.width + size * 0.24) +
        '" height="' +
        (bounds.height + size * 0.24) +
        '" fill="#111111" fill-opacity=".8"/>'
      : "";
  return {
    bytes: new Resvg(svg(bg + texts), opts).render().asPng(),
    width,
    height,
  };
}
async function animatedTextInput(
  c: Clip,
  h: number,
  fps: number,
  base: string,
) {
  const image = textLayer(c, h);
  if (c.animation === "none") {
    const file = base + ".png";
    await writeFile(file, image.bytes);
    return {
      image,
      args: [
        "-loop",
        "1",
        "-framerate",
        String(fps),
        "-t",
        String(c.duration / fps),
        "-i",
        file,
      ],
    };
  }
  const source = image.bytes.toString("base64"),
    frames = Math.min(c.duration, Math.ceil(fps * entranceSeconds) + 1);
  for (let i = 0; i < frames; i++) {
    const anim = entrance(c, i, fps);
    const x = (image.width * (1 - anim.scale)) / 2,
      y =
        (image.height * (1 - anim.scale)) / 2 +
        (anim.shift * c.fontSize * h) / 1080;
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' +
      image.width +
      '" height="' +
      image.height +
      '"><image opacity="' +
      anim.opacity +
      '" x="' +
      x +
      '" y="' +
      y +
      '" width="' +
      image.width * anim.scale +
      '" height="' +
      image.height * anim.scale +
      '" xlink:href="data:image/png;base64,' +
      source +
      '"/></svg>';
    await writeFile(
      base + "-" + String(i).padStart(3, "0") + ".png",
      new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng(),
    );
  }
  return { image, args: ["-framerate", String(fps), "-i", base + "-%03d.png"] };
}
export function exportProject(project: Project, options: ExportOptions) {
  if (!endFrame(project)) throw Error("Add a clip before exporting");
  if ([...jobs.values()].some((j) => j.status === "rendering"))
    throw Error("Another export is running");
  const id = randomUUID(),
    file = id + "." + options.format;
  const job: Job = { id, file, status: "rendering" };
  jobs.set(id, job);
  void render(project, options, file).then(
    () => {
      job.status = "done";
    },
    (e) => {
      job.status = "failed";
      job.error = String(e.message).slice(-1400);
    },
  );
  return job;
}
async function render(p: Project, opt: ExportOptions, file: string) {
  const temp = await mkdtemp(path.join(tmpdir(), "mortar-render-"));
  const target = path.join(data, "renders", file),
    pending = target + ".partial." + opt.format;
  try {
    const w = p.aspect === "16:9" ? even((opt.height * 16) / 9) : opt.height,
      h = p.aspect === "9:16" ? even((opt.height * 16) / 9) : opt.height;
    const full = endFrame(p) / p.fps;
    const args: string[] = [],
      filters: string[] = [
        "color=c=black:s=" +
          w +
          "x" +
          h +
          ":r=" +
          p.fps +
          ":d=" +
          full +
          "[base0]",
      ];
    const mix: string[] = [];
    let index = 0,
      layer = 0;
    for (const role of roles) {
      const t = p.tracks.find((t) => t.role === role)!;
      if (t.muted || (role === "captions" && !opt.captions)) continue;
      const layers = t.clips.flatMap((c) => {
        if (!c.counter) return [c];
        const end = c.start + c.duration;
        const points = [
          ...new Set([
            c.start,
            ...p.markers
              .filter(
                (m) =>
                  m.label.toLowerCase().includes(c.counter!.toLowerCase()) &&
                  m.frame > c.start &&
                  m.frame < end,
              )
              .map((m) => m.frame),
            end,
          ]),
        ].sort((a, b) => a - b);
        return points
          .slice(0, -1)
          .map((start, i) => ({
            ...c,
            start,
            duration: points[i + 1] - start,
            text: displayText(p, c, start),
          }));
      });
      for (const c of layers) {
        const a = c.assetId ? library.get(c.assetId) : null;
        const duration = c.duration / p.fps,
          start = c.start / p.fps;
        const crossfade =
          c.crossfadeOut && a?.hasAudio
            ? Math.max(
                0,
                Math.min(
                  0.03,
                  (a.durationSec - c.sourceIn) / c.speed - duration,
                ),
              )
            : 0;
        let sw = 0,
          sh = 0;
        if (c.text !== null) {
          const { image, args: input } = await animatedTextInput(
            c,
            h,
            p.fps,
            path.join(temp, String(index)),
          );
          sw = image.width;
          sh = image.height;
          args.push(...input);
        } else {
          if (!a) throw Error("An asset is missing");
          const input = await source(a.id);
          if (a.kind === "image")
            args.push(
              "-loop",
              "1",
              "-framerate",
              String(p.fps),
              "-t",
              String(duration),
            );
          else
            args.push(
              "-ss",
              String(c.sourceIn),
              "-t",
              String((duration + crossfade) * c.speed),
            );
          args.push(...inputFlags, "-i", input);
          const fit = Math.min(w / (a.width || 1), h / (a.height || 1));
          sw = a.width * fit;
          sh = a.height * fit;
        }
        if (c.text !== null || a?.kind !== "audio") {
          const chain = [
            "setpts=(PTS-STARTPTS)/" + (a && a.kind !== "image" ? c.speed : 1),
            "fps=" + p.fps,
            ...(c.text !== null && c.animation !== "none"
              ? [
                  "tpad=stop_mode=clone:stop_duration=" + duration,
                  "trim=duration=" + duration,
                ]
              : []),
            ...(c.crop > 0 && a
              ? ["crop=w=iw*" + (1 - 2 * c.crop) + ":h=ih*" + (1 - 2 * c.crop)]
              : []),
            "scale=" + even(sw * c.scale) + ":" + even(sh * c.scale),
            "setsar=1",
            ...(c.saturation !== undefined
              ? ["eq=saturation=" + c.saturation]
              : []),
            "format=rgba",
            ...(c.keyGreen ? ["colorkey=0x00ff00:0.35:0.12"] : []),
          ];
          if (c.rotation) {
            const ang = (c.rotation * Math.PI) / 180;
            chain.push(
              "rotate=" +
                ang +
                ":ow=rotw(" +
                ang +
                "):oh=roth(" +
                ang +
                "):c=none",
            );
          }
          if (c.opacity !== 1) chain.push("colorchannelmixer=aa=" + c.opacity);
          if (c.fadeIn)
            chain.push("fade=t=in:st=0:d=" + c.fadeIn / p.fps + ":alpha=1");
          if (c.fadeOut)
            chain.push(
              "fade=t=out:st=" +
                Math.max(0, (c.duration - c.fadeOut) / p.fps) +
                ":d=" +
                c.fadeOut / p.fps +
                ":alpha=1",
            );
          chain.push("setpts=PTS+" + start + "/TB");
          filters.push(
            "[" + index + ":v:0]" + chain.join(",") + "[v" + index + "]",
          );
          filters.push(
            "[base" +
              layer +
              "][v" +
              index +
              "]overlay=x=" +
              Math.round(w * c.x) +
              "-overlay_w/2:y=" +
              Math.round(h * c.y) +
              "-overlay_h/2:eof_action=pass:repeatlast=0:enable='gte(t," +
              start +
              ")*lt(t," +
              (start + duration) +
              ")'[base" +
              ++layer +
              "]",
          );
        }
        if (a?.hasAudio && c.gain > 0) {
          const chain = [
            "asetpts=PTS-STARTPTS",
            "aresample=48000",
            "aformat=channel_layouts=stereo",
            "atempo=" + Math.sqrt(c.speed),
            "atempo=" + Math.sqrt(c.speed),
            "volume=" + c.gain,
            ...(c.denoise ? ["afftdn"] : []),
          ];
          if (c.fadeIn) chain.push("afade=t=in:st=0:d=" + c.fadeIn / p.fps);
          if (crossfade)
            chain.push("afade=t=out:st=" + duration + ":d=" + crossfade);
          if (c.fadeOut)
            chain.push(
              "afade=t=out:st=" +
                Math.max(0, (c.duration - c.fadeOut) / p.fps) +
                ":d=" +
                c.fadeOut / p.fps,
            );
          chain.push(
            "atrim=duration=" + (duration + crossfade),
            "adelay=" + Math.round(start * 48000) + "S:all=1",
          );
          filters.push(
            "[" + index + ":a:0]" + chain.join(",") + "[a" + index + "]",
          );
          mix.push("[a" + index + "]");
        }
        index++;
      }
    }
    if (mix.length)
      filters.push(
        mix.join("") +
          "amix=inputs=" +
          mix.length +
          ":normalize=0,apad" +
          (opt.normalize ? ",loudnorm=I=-16:TP=-1.5:LRA=11" : "") +
          "[outa]",
      );
    else filters.push("anullsrc=r=48000:cl=stereo[outa]");
    const script = path.join(temp, "graph.txt");
    await writeFile(script, filters.join(";\n"));
    await ff([
      ...args,
      "-filter_complex_threads",
      "2",
      "-/filter_complex",
      script,
      "-map",
      "[base" + layer + "]",
      "-map",
      "[outa]",
      "-t",
      String(full),
      "-r",
      String(p.fps),
      "-pix_fmt",
      "yuv420p",
      "-threads",
      "4",
      ...(opt.format === "mp4"
        ? [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
          ]
        : [
            "-c:v",
            "libvpx-vp9",
            "-deadline",
            "realtime",
            "-cpu-used",
            "6",
            "-crf",
            "33",
            "-b:v",
            "0",
            "-c:a",
            "libopus",
          ]),
      pending,
    ]);
    await rename(pending, target);
  } finally {
    await rm(temp, { recursive: true, force: true });
    await rm(pending, { force: true });
  }
}
