import { mkdtemp, realpath } from "node:fs/promises";
import { lstatSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
const owned = new Map();
export async function disposeRoot(root) {
  const clean = owned.get(root);
  if (!clean) throw Error("Not an isolated QA directory");
  for (let i = 0; ; i++) {
    try {
      clean();
      process.removeListener("exit", clean);
      owned.delete(root);
      return;
    } catch (e) {
      if (
        i === 12 ||
        !["ENOTEMPTY", "EBUSY", "EPERM", "EACCES"].includes(e.code)
      )
        throw e;
      await delay(150 + i * 60);
    }
  }
}
export async function qaRoot(name) {
  if (!/^mortar-[a-z]+-$/.test(name)) throw Error("Invalid QA prefix");
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, name));
  const initial = lstatSync(root, { bigint: true });
  const clean = () => {
    try {
      const actual = lstatSync(root, { bigint: true });
      if (
        actual.isSymbolicLink() ||
        !actual.isDirectory() ||
        actual.ino !== initial.ino ||
        actual.dev !== initial.dev ||
        dirname(root) !== parent ||
        realpathSync(root) !== root
      )
        throw Error("QA directory changed");
      rmSync(root, { recursive: true, maxRetries: 1, retryDelay: 50 });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  };
  owned.set(root, clean);
  process.once("exit", clean);
  return root;
}
