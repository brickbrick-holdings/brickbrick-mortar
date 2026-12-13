import Fastify from "fastify";
import multipart from "@fastify/multipart";
import serve from "@fastify/static";
import { pipeline } from "node:stream/promises";
import { createWriteStream, existsSync } from "node:fs";
import { mkdtemp, rm, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { projectSchema } from "@mortar/timeline-schema";
import { data, root, ff, inputFlags, stopMediaJobs } from "./native.js";
import {
  init,
  saved,
  persist,
  library,
  source,
  assetDir,
  importMedia,
  allowedFile,
} from "./library.js";
import { exportProject, jobs } from "./render.js";

import {
  loadSettings,
  publicSettings,
  saveSettings,
  transcribe,
} from "./providers.js";
import { plan } from "./assistant.js";
import { indexImported } from "./analysis.js";
const app = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024 });
const port = Number(process.env.MORTAR_PORT || 4617);
app.addHook("onRequest", async (req, reply) => {
  const port = req.raw.socket.localPort;
  if (
    process.env.MORTAR_SESSION &&
    req.headers["x-mortar-session"] !== process.env.MORTAR_SESSION
  )
    return reply.code(403).send({ error: "Desktop session required" });
  const host = req.headers.host?.toLowerCase();
  if (!["127.0.0.1:" + port, "localhost:" + port].includes(host || ""))
    return reply.code(403).send({ error: "Loopback requests only" });
  const origin = req.headers.origin;
  if (
    origin &&
    ![
      "http://127.0.0.1:" + port,
      "http://localhost:" + port,
      "http://127.0.0.1:5173",
      "http://localhost:5173",
    ].includes(origin)
  )
    return reply.code(403).send({ error: "Untrusted origin" });
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.headers["x-mortar-client"] !== "local"
  )
    return reply.code(403).send({ error: "Missing local client header" });
  reply.header("X-Content-Type-Options", "nosniff");
});
app.setErrorHandler((error: Error & { statusCode?: number }, req, reply) =>
  reply.code(error.statusCode || 400).send({
    error:
      error instanceof z.ZodError ? error.issues[0].message : error.message,
  }),
);
await app.register(multipart, {
  limits: { fileSize: 2 * 1024 ** 3, files: 1, fields: 0 },
});
await init();
await loadSettings();
const prefs = path.join(
  process.env.MORTAR_PREFERENCES_DIR || data,
  "theme.json",
);
app.get("/api/theme", async () => {
  try {
    return {
      theme: z
        .enum(["light", "dark"])
        .parse(JSON.parse(await readFile(prefs, "utf8"))),
    };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return { theme: null };
  }
});
app.put("/api/theme", async (req) => {
  const { theme } = z
    .object({ theme: z.enum(["light", "dark"]) })
    .parse(req.body);
  const tmp = prefs + "." + crypto.randomUUID();
  await writeFile(tmp, JSON.stringify(theme));
  await rename(tmp, prefs);
  return { theme };
});
app.post("/api/import-library", async () => {
  const picker = (
    globalThis as typeof globalThis & {
      mortarPickLibrary?: (validate: (s: unknown) => void) => Promise<boolean>;
    }
  ).mortarPickLibrary;
  if (!picker) throw Error("Open the Windows desktop app to import a library");
  if ([...jobs.values()].some((job) => job.status === "rendering"))
    throw Error("Finish the current render first");
  return {
    restarting: await picker((s) =>
      z.object({ revision: z.number().int(), project: projectSchema }).parse(s),
    ),
  };
});
app.get("/api/settings", async () => publicSettings());
app.put("/api/settings", async (req) => saveSettings(req.body));
app.post("/api/assistant", async (req) => {
  const v = z
    .object({
      revision: z.number().int(),
      message: z.string().trim().min(1).max(4000),
      selected: z.string().nullable(),
      at: z.number().int().nonnegative(),
      vibe: z.boolean(),
    })
    .parse(req.body);
  if (v.revision !== saved.revision)
    throw Error("Save the current sequence first");
  return plan(saved.project, v.message, v.selected, v.at, v.vibe);
});
app.post("/api/dictate", async (req) => {
  const part = await req.file({ limits: { fileSize: 12 * 1024 * 1024 } });
  if (!part) throw Error("Record a command first");
  const buf = await part.toBuffer();
  if (buf.length > 12 * 1024 * 1024) throw Error("Record a shorter command");
  return {
    text: (await transcribe(buf, part.mimetype))
      .map((w) => w.word)
      .join(" ")
      .trim(),
  };
});

await app.register(serve, { root: data, serve: false });
app.get("/api/project", async () => saved);
let saving = false;
app.put("/api/project", async (req, reply) => {
  const { revision, project } = z
    .object({ revision: z.number().int(), project: projectSchema })
    .parse(req.body);
  if (saving || revision !== saved.revision)
    return reply.code(409).send({
      error:
        "Project changed in another window. Reload to use the latest version.",
    });
  for (const asset of project.assets) {
    const canonical = library.get(asset.id);
    if (!canonical || JSON.stringify(canonical) !== JSON.stringify(asset))
      throw Error("Unknown or modified asset metadata");
  }
  saving = true;
  try {
    return { revision: await persist(project, revision + 1) };
  } finally {
    saving = false;
  }
});
app.post("/api/assets", async (req) => {
  const part = await req.file();
  if (!part) throw Error("Choose a media file");
  const name = path
    .basename(part.filename.replaceAll("\\", "/"))
    .trim()
    .slice(0, 180);
  if (!allowedFile(name)) throw Error("Unsupported media extension");
  const tmp = await mkdtemp(path.join(data, "tmp", "upload-"));
  try {
    const input = path.join(tmp, "upload");
    await pipeline(part.file, createWriteStream(input, { flags: "wx" }));
    if (part.file.truncated) throw Error("File exceeds 2 GB");
    const asset = await importMedia(input, name);
    indexImported(asset);
    return asset;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
app.get<{ Params: { id: string; kind: string }; Querystring: { at?: string } }>(
  "/api/assets/:id/:kind",
  async (req, reply) => {
    const { id, kind } = req.params;
    const a = library.get(id);
    if (!a) return reply.code(404).send({ error: "Asset not found" });
    if (kind === "waveform") return { peaks: a.peaks };
    if (kind === "frame") {
      if (a.kind === "audio") throw Error("Select visual media");
      const at = z.coerce
        .number()
        .min(0)
        .max(a.durationSec || 0)
        .parse(req.query.at || 0);
      const buf = await ff([
        "-ss",
        String(at),
        ...inputFlags,
        "-i",
        await source(id),
        "-frames:v",
        "1",
        "-vf",
        "scale=960:540:force_original_aspect_ratio=decrease",
        "-f",
        "image2pipe",
        "-c:v",
        "mjpeg",
        "pipe:1",
      ]);
      if (!buf.length) throw Error("No frame at that position");
      return reply.type("image/jpeg").send(buf);
    }
    if (kind === "thumb" && a.kind !== "audio")
      return reply.sendFile("thumb.jpg", assetDir(id));
    if (kind === "proxy") {
      const file =
        a.kind === "audio"
          ? "proxy.m4a"
          : a.kind === "video"
            ? "proxy.mp4"
            : path.basename(await source(id));
      return reply.sendFile(file, assetDir(id));
    }
    return reply.code(404).send({ error: "Unknown asset resource" });
  },
);
const settings = z.object({
  height: z.union([z.literal(1080), z.literal(2160)]),
  format: z.enum(["mp4", "webm"]),
  captions: z.boolean(),
  normalize: z.boolean(),
});
app.post("/api/exports", async (req, reply) => {
  const { revision, options } = z
    .object({ revision: z.number().int(), options: settings })
    .parse(req.body);
  if (revision !== saved.revision)
    return reply.code(409).send({ error: "Save your current edits first" });
  return reply.code(202).send(exportProject(saved.project, options));
});
app.get<{ Params: { id: string } }>(
  "/api/exports/:id",
  async (req, reply) =>
    jobs.get(req.params.id) ||
    reply.code(404).send({ error: "Unknown export" }),
);
app.get<{ Params: { id: string } }>(
  "/api/exports/:id/file",
  async (req, reply) => {
    const j = jobs.get(req.params.id);
    if (j?.status !== "done")
      return reply.code(404).send({ error: "Export is not ready" });
    return reply
      .header(
        "Content-Disposition",
        'attachment; filename="mortar-export.' + j.file.split(".").pop() + '"',
      )
      .sendFile(j.file, path.join(data, "renders"));
  },
);
const dist = path.join(root, "apps/web/dist");
if (existsSync(path.join(dist, "index.html")))
  await app.register(serve, { root: dist, decorateReply: false });
export const address = await app.listen({ host: "127.0.0.1", port });
export async function close() {
  stopMediaJobs();
  await app.close();
}
if (!process.env.MORTAR_SESSION) console.log("Mortar is ready at " + address);
