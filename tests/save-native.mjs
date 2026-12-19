import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";
import assert from "node:assert/strict";

export async function check({ page, pid, root, invoke }) {
  const ps = (...args) =>
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", ...args], {
      windowsHide: true,
      timeout: 30000,
      encoding: "utf8",
    }).trim();
  const dialog = (value, def = false) =>
    ps(
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve("tests/save-dialog.ps1"),
      "-OwnerProcess",
      String(pid),
      "-Destination",
      value,
      ...(def ? ["-AcceptDefault"] : []),
    );
  const title = page.getByLabel("Project title"),
    save = page.locator(".save9");
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const name = "Mortar QA " + randomUUID(),
    file = name + ".mortar",
    path = join(
      ps("-Command", "[Environment]::GetFolderPath('MyDocuments')"),
      "Mortar Projects",
      file,
    );
  const doc = async () => JSON.parse(await readFile(path, "utf8"));
  await expect(save).toBeVisible();
  await title.click();
  await btn("Duplicate").click();
  await page.getByLabel("Project name").fill(name);
  await btn("Duplicate project").click();
  await expect(title).toHaveText(name);
  await expect(save).toHaveAttribute("data-dirty", "true");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect
    .poll(async () => (await invoke("load_project")).project.name)
    .toBe(name);
  const id = (await invoke("load_project")).project.projectId;
  try {
    await page.keyboard.press("Control+s");
    await expect(save).toBeDisabled();
    dialog(file, true);
    await expect(save).toHaveAttribute("data-dirty", "false");
    assert.equal((await doc()).name, name);
    await expect(page.locator(".toast3")).toContainText("Saved " + file);
    await page.getByLabel("Add visual track").click();
    await expect(save).toHaveAttribute("data-dirty", "true");
    const n = (await doc()).tracks.length;
    await page.waitForTimeout(500);
    assert.equal((await doc()).tracks.length, n);
    await page.keyboard.press("Control+s");
    await expect(save).toHaveAttribute("data-dirty", "false");
    assert.equal((await doc()).tracks.length, n + 1);
    await page.reload();
    await expect(save).toHaveAttribute("title", new RegExp(name));
    await expect(save).toHaveAttribute("data-dirty", "false");
    const copy = join(root, "copy.mortar");
    await page.keyboard.press("Control+Shift+s");
    dialog(copy);
    await expect(save).toHaveAttribute("title", /copy\.mortar/);
    await page.keyboard.press("Control+o");
    dialog(path);
    await expect(save).toHaveAttribute("title", new RegExp(name));
    await page.keyboard.press("Control+k");
    for (const cmd of ["Save", "Save As .mortar", "Open .mortar"])
      await expect(btn(cmd)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    const external = { ...(await doc()), name: "Changed outside Mortar" };
    await writeFile(path, JSON.stringify(external));
    await page.getByLabel("Add visual track").click();
    await save.click();
    await expect(page.locator(".toast3")).toContainText("changed on disk");
    assert.equal((await doc()).name, external.name);
    await expect(save).toHaveAttribute("data-dirty", "true");
    console.log(
      "PASS native save suggestion, Documents path, autosave isolation, in-place overwrite, reload, Save As, Open, command palette, conflict protection",
    );
  } finally {
    if ((await doc().catch(() => null))?.projectId === id) await unlink(path);
  }
}
