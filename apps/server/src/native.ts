import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
export const root =
  process.env.CUTROOM_ROOT ||
  fileURLToPath(new URL("../../../", import.meta.url));
const children = new Set<ReturnType<typeof spawn>>();
export function stopMediaJobs() {
  for (const child of children) child.kill();
}
export const data = path.resolve(
  process.env.CUTROOM_DATA_DIR || path.join(root, ".cutroom"),
);
export function executable(tool: "ffmpeg" | "ffprobe") {
  const local = path.join(
    root,
    ".tools",
    tool + (process.platform === "win32" ? ".exe" : ""),
  );
  return (
    process.env[tool.toUpperCase() + "_PATH"] ||
    (existsSync(local) ? local : tool)
  );
}
export function native(
  tool: "ffmpeg" | "ffprobe",
  args: string[],
  cwd?: string,
  maxBytes = 16 * 1024 * 1024,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable(tool), args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.add(child);
    child.once("close", () => children.delete(child));
    const buffers: Buffer[] = [];
    let size = 0,
      err = "",
      timedOut = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill();
      },
      30 * 60 * 1000,
    );
    child.stdout.on("data", (b: Buffer) => {
      size += b.length;
      if (size <= maxBytes) buffers.push(b);
      else child.kill();
    });
    child.stderr.on("data", (b) => {
      err = (err + String(b)).slice(-3500);
    });
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(
        Error(tool + " could not start. Check the binary path. " + e.message),
      );
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || size > maxBytes)
        reject(
          Error(
            timedOut ? "Media job timed out" : tool + " failed: " + err.trim(),
          ),
        );
      else resolve(Buffer.concat(buffers));
    });
  });
}
export const ff = (args: string[], cwd?: string) =>
  native(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args],
    cwd,
  );
export const inputFlags = [
  "-protocol_whitelist",
  "file,pipe",
  "-format_whitelist",
  "mov,matroska,webm,mp3,wav,image2,png_pipe,jpeg_pipe",
];
